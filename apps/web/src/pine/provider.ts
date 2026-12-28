import type { DataProvider, OHLCV, ProviderInfo } from "@luxalgo/vela";
import { bars, type Bar, type Series } from "../feature";
import { errorMessage } from "./types";

export const TAPE_PROVIDER = "tapebell";

export interface FeedStatus {
  ticker: string;
  interval: string;
  state: "loading" | "ready" | "error";
  message?: string;
  series?: Series;
}

interface CacheEntry {
  series: Series;
  at: number;
  ohlcv: OHLCV[];
}

export function toApiInterval(timeframe: string): string {
  const raw = String(timeframe ?? "").trim();
  const upper = raw.toUpperCase();
  if (upper === "D" || upper === "1D") return "D";
  if (upper === "W" || upper === "1W") return "W";
  if (upper === "M" || upper === "1M") return "M";
  if (/^\d+$/.test(raw)) return String(Number(raw));
  const hourMatch = upper.match(/^(\d+)H$/);
  if (hourMatch) return String(Number(hourMatch[1]) * 60);
  return raw;
}

function normalizeSeries(raw: Series): Series {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.bars)) {
    throw new Error("Marktantwort enthält keine Bars.");
  }
  const byTime = new Map<number, Bar>();
  for (const bar of raw.bars) {
    if (!bar || typeof bar !== "object") continue;
    const time = Number(bar.time);
    const open = Number(bar.open);
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    const volume = Number(bar.volume ?? 0);
    if (![time, open, high, low, close, volume].every(Number.isFinite))
      continue;
    if (time <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0) continue;
    if (
      high < low ||
      high < Math.max(open, close) ||
      low > Math.min(open, close)
    )
      continue;
    byTime.set(time, {
      time,
      open,
      high,
      low,
      close,
      volume: Math.max(0, volume),
    });
  }
  return {
    symbol: typeof raw.symbol === "string" ? raw.symbol : "",
    feed: typeof raw.feed === "string" ? raw.feed : "unbekannt",
    currency: typeof raw.currency === "string" ? raw.currency : "—",
    delayed: Boolean(raw.delayed),
    bars: [...byTime.values()].sort((a, b) => a.time - b.time),
  };
}

/**
 * Vela-Datenprovider für die TAPEBELL-Markt-API. Es werden ausschließlich
 * geladene Bars der Markt-API ausgeliefert; Fehler werden sichtbar gemeldet,
 * nie durch erfundene Kurse ersetzt.
 */
export class TapebellProvider implements DataProvider {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly listeners = new Set<(status: FeedStatus) => void>();
  private readonly ttlMs: number;

  constructor(ttlMs = 15_000) {
    this.ttlMs = ttlMs;
  }

  onStatus(listener: (status: FeedStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(status: FeedStatus): void {
    for (const listener of this.listeners) listener(status);
  }

  info(): ProviderInfo {
    return {
      name: TAPE_PROVIDER,
      displayName: "TAPEBELL",
      requiresApiKey: false,
      supportedTimeframes: ["1", "5", "15", "30", "60", "240", "D", "W", "M"],
      capabilities: { enumerate: false, stream: false, symbolInfo: false },
    };
  }

  async getBars(
    ticker: string,
    timeframe: string,
    range: { from?: number; to?: number; limit?: number } = {},
  ): Promise<OHLCV[]> {
    const interval = toApiInterval(timeframe);
    const key = `${ticker}|${interval}`;
    let entry = this.cache.get(key);
    if (!entry || Date.now() - entry.at > this.ttlMs) {
      this.emit({ ticker, interval, state: "loading" });
      try {
        const series = normalizeSeries(await bars(ticker, interval));
        const ohlcv = series.bars.map((bar) => ({ ...bar }));
        entry = { series, at: Date.now(), ohlcv };
        this.cache.set(key, entry);
        this.emit({ ticker, interval, state: "ready", series });
      } catch (error) {
        const message = errorMessage(error, "Marktdaten nicht verfügbar.");
        this.emit({ ticker, interval, state: "error", message });
        throw new Error(message);
      }
    }
    let result = entry.ohlcv;
    if (typeof range.from === "number")
      result = result.filter((bar) => bar.time >= range.from!);
    if (typeof range.to === "number")
      result = result.filter((bar) => bar.time <= range.to!);
    if (
      typeof range.limit === "number" &&
      range.limit > 0 &&
      result.length > range.limit
    ) {
      result = result.slice(-range.limit);
    }
    return result.map((bar) => ({ ...bar }));
  }

  peek(ticker: string, interval: string): Series | undefined {
    return this.cache.get(`${ticker}|${toApiInterval(interval)}`)?.series;
  }

  peekBars(ticker: string, interval: string): Bar[] {
    const entry = this.cache.get(`${ticker}|${toApiInterval(interval)}`);
    return entry ? entry.series.bars : [];
  }
}
