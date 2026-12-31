import { postFeedEvent } from "./client";

export type FeedConnState = "idle" | "loading" | "ok" | "error" | "cache";

export interface TickerFeedState {
  symbol: string;
  state: FeedConnState;
  interval: string | null;
  lastFetch: number | null;
  lastError: string | null;
  feed: string | null;
  delayed: boolean | null;
  fromCache: boolean;
  cachedAt: number | null;
}

type LogEvent = (event: {
  symbol: string;
  kind: string;
  provider: string;
  feed: string;
  detail: string;
}) => Promise<unknown>;

/**
 * Per-symbol feed state for host status displays. Transitions are logged
 * best-effort to /api/market/feed-events (disconnect, reconnect, gap, replacement).
 */
export class MarketStatusStore {
  private entries = new Map<string, TickerFeedState>();
  private series = new Map<string, TickerFeedState>();
  private listeners = new Set<() => void>();

  constructor(private readonly logEvent: LogEvent = postFeedEvent) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ReadonlyMap<string, TickerFeedState> => this.entries;

  get(symbol: string): TickerFeedState | undefined {
    return this.entries.get(symbol.toUpperCase());
  }

  getSeries(symbol: string, interval: string) {
    return this.series.get(`${symbol.toUpperCase()}|${interval}`);
  }

  private set(symbol: string, next: TickerFeedState): void {
    this.series.set(`${symbol.toUpperCase()}|${next.interval}`, next);
    const copy = new Map(this.entries);
    copy.set(symbol.toUpperCase(), next);
    this.entries = copy;
    for (const listener of this.listeners) listener();
  }

  private log(
    symbol: string,
    kind: string,
    feed: string | null,
    detail: string,
  ): void {
    const provider = feed?.startsWith("alpaca")
      ? "alpaca"
      : feed?.startsWith("yfinance")
        ? "yfinance"
        : "route";
    void this.logEvent({
      symbol: symbol.toUpperCase(),
      kind,
      provider,
      feed: feed ?? "unknown",
      detail: detail.slice(0, 300),
    }).catch(() => undefined);
  }

  begin(symbol: string, interval: string): void {
    const key = symbol.toUpperCase();
    // A previous interval's feed does not confirm the requested series.
    const previous = this.entries.get(key);
    const prev = previous?.interval === interval ? previous : undefined;
    this.set(key, {
      symbol: key,
      state:
        prev && prev.state === "ok"
          ? "ok"
          : prev?.state === "cache"
            ? "cache"
            : "loading",
      interval,
      lastFetch: prev?.lastFetch ?? null,
      lastError: prev?.state === "error" ? (prev.lastError ?? null) : null,
      feed: prev?.feed ?? null,
      delayed: prev?.delayed ?? null,
      fromCache: prev?.fromCache ?? false,
      cachedAt: prev?.cachedAt ?? null,
    });
  }

  success(
    symbol: string,
    info: {
      feed: string;
      delayed: boolean;
      interval: string;
      fetchedAt: number;
    },
  ): void {
    const key = symbol.toUpperCase();
    const prev = this.entries.get(key);
    const next: TickerFeedState = {
      symbol: key,
      state: "ok",
      interval: info.interval,
      lastFetch: info.fetchedAt,
      lastError: null,
      feed: info.feed,
      delayed: info.delayed,
      fromCache: false,
      cachedAt: null,
    };
    this.set(key, next);
    if (
      prev?.state === "error" ||
      (prev?.state === "loading" && Boolean(prev.lastError))
    ) {
      this.log(
        key,
        "reconnect",
        info.feed,
        "Verbindung wiederhergestellt; fehlende Bars per Abruf ergänzt.",
      );
    }
    if (prev?.fromCache) {
      this.log(
        key,
        "reconnect",
        info.feed,
        "Zwischengespeicherter Stand durch frische Daten ersetzt.",
      );
    }
    if (
      prev?.feed &&
      prev.feed !== info.feed &&
      info.feed.includes("replacement")
    ) {
      this.log(
        key,
        "replacement",
        info.feed,
        `Ersatzhistorie aktiv (vorher ${prev.feed}).`,
      );
    }
  }

  cacheUsed(
    symbol: string,
    info: {
      feed: string;
      delayed: boolean;
      interval: string;
      cachedAt: number;
    },
  ): void {
    const key = symbol.toUpperCase();
    const prev = this.entries.get(key);
    this.set(key, {
      symbol: key,
      state: "cache",
      interval: info.interval,
      lastFetch: prev?.lastFetch ?? null,
      lastError: prev?.lastError ?? "Dienst nicht erreichbar",
      feed: info.feed,
      delayed: info.delayed,
      fromCache: true,
      cachedAt: info.cachedAt,
    });
    if (prev?.state !== "cache") {
      this.log(
        key,
        "gap",
        info.feed,
        "Livestand nicht erreichbar; zwischengespeicherten Stand mit Zeitstempel angezeigt.",
      );
    }
  }

  failure(symbol: string, interval: string, message: string): void {
    const key = symbol.toUpperCase();
    const prev = this.entries.get(key);
    this.set(key, {
      symbol: key,
      state: "error",
      interval,
      lastFetch: prev?.lastFetch ?? null,
      lastError: message,
      feed: prev?.feed ?? null,
      delayed: prev?.delayed ?? null,
      fromCache: false,
      cachedAt: prev?.cachedAt ?? null,
    });
    if (prev && (prev.state === "ok" || prev.state === "cache")) {
      this.log(key, "disconnect", prev.feed, message);
    }
  }
}
