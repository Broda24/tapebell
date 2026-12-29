import {
  DataUnavailableError,
  type BarRange,
  type DataProvider,
  type OHLCV,
  type ProviderInfo,
  type SymbolDescriptor,
  type SymbolInfo,
} from "@luxalgo/vela";
import { bars as sharedBars } from "../feature";
import {
  backfillHistory,
  describeMarketError,
  getMeta,
  marketRequest,
  toApiInterval,
} from "./client";
import { cacheSeries, readCachedSeries } from "./storage";
import type { MarketStatusStore } from "./status";
import type {
  Bar,
  HistoryLimits,
  InstrumentMeta,
  Series,
} from "./types";

export const PROVIDER_NAME = "tapebell";
export const VELA_VERSION = "0.11.7";
/** Live polling cadence for active bars (Vela's own poll cadence without subscribe). */
export const LIVE_POLL_MS = 3000;
export const LIVE_POLL_LIMIT = 2;
export const LIVE_POLL_RANGE_LIMIT = 100;
/** Multiple callers inside one cycle share the same poll response. */
const POLL_CACHE_MS = 1200;
const POLL_LIMIT_MAX = 50;
const REQUEST_LIMIT_MAX = 5000;

export const SUPPORTED_TIMEFRAMES = [
  "1",
  "5",
  "15",
  "30",
  "60",
  "240",
  "D",
  "W",
  "M",
];

export function bareSymbol(symbol: string): string {
  return symbol
    .trim()
    .replace(/^tapebell:/i, "")
    .toUpperCase();
}

/** Prefix that pins the TAPEBELL provider and keeps symbols with ':' unambiguous. */
export function velaSymbol(symbol: string): string {
  return `TAPEBELL:${bareSymbol(symbol)}`;
}

// Honest server-side history warnings (truncation/incomplete backfill) are
// kept per symbol+interval so chart chrome can surface them instead of
// swallowing Series.warning.
interface SeriesHistoryMeta {
  warning: string | null;
  limits: HistoryLimits | null;
}
const seriesMeta = new Map<string, SeriesHistoryMeta>();
const warningListeners = new Set<() => void>();

function warningKey(symbol: string, interval: string): string {
  return `${bareSymbol(symbol)}|${interval}`;
}

export function getSeriesWarning(
  symbol: string | null | undefined,
  interval: string | null | undefined,
): string | null {
  if (!symbol || !interval) return null;
  return seriesMeta.get(warningKey(symbol, interval))?.warning ?? null;
}

export function getSeriesLimits(
  symbol: string | null | undefined,
  interval: string | null | undefined,
): HistoryLimits | null {
  if (!symbol || !interval) return null;
  return seriesMeta.get(warningKey(symbol, interval))?.limits ?? null;
}

export function subscribeSeriesWarnings(listener: () => void): () => void {
  warningListeners.add(listener);
  return () => warningListeners.delete(listener);
}

/** Clear a stale incomplete-history hint once the server backfill finished. */
export function clearSeriesWarning(
  symbol: string | null | undefined,
  interval: string | null | undefined,
): void {
  if (!symbol || !interval) return;
  const key = warningKey(symbol, interval);
  const previous = seriesMeta.get(key);
  if (!previous || (!previous.warning && !previous.limits)) return;
  seriesMeta.set(key, { warning: null, limits: null });
  for (const listener of warningListeners) listener();
}

function recordSeriesMeta(
  symbol: string,
  interval: string,
  warning: string | null | undefined,
  history: unknown,
  authoritative = false,
): void {
  const key = warningKey(symbol, interval);
  const previous = seriesMeta.get(key);
  const hasWarning = warning !== undefined;
  const incomingLimits =
    history &&
    typeof history === "object" &&
    "limits" in history &&
    (history as { limits?: HistoryLimits | null }).limits &&
    typeof (history as { limits?: HistoryLimits | null }).limits === "object"
      ? ((history as { limits?: HistoryLimits | null }).limits ?? null)
      : null;
  // Only full-history responses describe the complete history. Poll/ranged
  // responses carry small limits (e.g. 1 bar) and must never downgrade the
  // full-history hint.
  const fullLimits =
    incomingLimits &&
    (incomingLimits.fullRequested === true ||
      incomingLimits.requestedLimit === null)
      ? incomingLimits
      : null;
  if (!previous && !hasWarning && !fullLimits) return;

  let nextWarning = previous?.warning ?? null;
  if (hasWarning) {
    const cleaned = warning?.trim() || null;
    if (cleaned || authoritative) nextWarning = cleaned;
  }

  let nextLimits = previous?.limits ?? null;
  if (fullLimits) {
    const prev = previous?.limits ?? null;
    nextLimits = {
      fullRequested: fullLimits.fullRequested || Boolean(prev?.fullRequested),
      requestedLimit: fullLimits.fullRequested
        ? null
        : fullLimits.requestedLimit,
      returnedBars: Math.max(
        prev?.returnedBars ?? 0,
        fullLimits.returnedBars,
      ),
      truncatedByLimit: fullLimits.truncatedByLimit,
      historyComplete: Boolean(prev?.historyComplete) || fullLimits.historyComplete,
    };
  }

  if (
    (previous?.warning ?? null) === nextWarning &&
    (previous?.limits ?? null) === nextLimits
  ) {
    return;
  }
  seriesMeta.set(key, { warning: nextWarning, limits: nextLimits });
  for (const listener of warningListeners) listener();
}

function applyRange(bars: Bar[], range: BarRange): OHLCV[] {
  let result = bars;
  if (range.from !== undefined) {
    result = result.filter((bar) => bar.time >= range.from!);
  }
  if (range.to !== undefined) {
    result = result.filter((bar) => bar.time <= range.to!);
  }
  const limit = range.limit;
  if (limit !== undefined && result.length > limit) {
    result = result.slice(result.length - limit);
  }
  return result.map((bar) => ({
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
  }));
}

function metaFor(ticker: string, meta: InstrumentMeta): SymbolInfo {
  const info: SymbolInfo = {
    ticker,
    timeframes: { finest: "1", default: "D" },
    volume: true,
    name: meta.name ?? undefined,
    currency: meta.currency ?? undefined,
    exchange: meta.exchange ?? undefined,
    assetClass: meta.assetClass ?? undefined,
    provider: meta.provider,
    feed: meta.feed,
    delayed: meta.delayed,
    replacement: meta.replacement,
  };
  if (meta.timezone) info.timezone = meta.timezone;
  if (meta.session?.regular) info.session = meta.session.regular;
  if (meta.session?.extended) info.session_extended = meta.session.extended;
  return info;
}

interface StreamEntry {
  listeners: Set<(bar: OHLCV) => void>;
  stop: () => void;
}

/**
 * Vela DataProvider backed by /api/market/bars.
 *
 * - Deep initial loads request the full stored history via bars(..., { full: true })
 *   (bounded by the API's per-request limit); Vela backfills older chunks through
 *   ranged getBars calls. Polls stay small (limit=2) so live updates do not
 *   re-download the whole history every 3 seconds.
 * - One live poll timer exists per resolved symbol+interval+session inside this
 *   provider (one provider per workspace); Vela's feed additionally shares one
 *   stream per resolved series across cells, so identical cells never poll twice.
 * - Identical in-flight requests are coalesced, and poll responses are reused
 *   for 1.2 s within one poll cycle.
 */
export class TapebellProvider implements DataProvider {
  private symbols: SymbolDescriptor[] = [];
  private metaCache = new Map<
    string,
    { at: number; info: SymbolInfo | undefined }
  >();
  private inflight = new Map<string, Promise<Series>>();
  private pollCache = new Map<string, { at: number; series: Series }>();
  private backfillAttempts = new Map<string, number>();
  private streams = new Map<string, StreamEntry>();
  private lastBarTime = new Map<string, number>();

  constructor(
    private readonly store: MarketStatusStore,
    symbols: string[] = [],
  ) {
    this.setSymbols(symbols);
  }

  setSymbols(symbols: string[]): void {
    const unique = [...new Set(symbols.map(bareSymbol).filter(Boolean))].slice(
      0,
      100,
    );
    this.symbols = unique.map((ticker) => ({
      ticker,
      description: ticker,
      type: "stock",
    }));
    // Vela bootstraps empty chart cells with the empty ticker. Advertise it as
    // a resolvable placeholder so an intentionally empty workspace does not
    // surface the upstream "No registered provider serves" toast. Bars for
    // the placeholder stay empty and never hit the API.
    this.symbols.push({ ticker: "", description: "", type: "stock" });
  }

  info(): ProviderInfo {
    return {
      name: PROVIDER_NAME,
      displayName: "TAPEBELL",
      requiresApiKey: false,
      supportedTimeframes: SUPPORTED_TIMEFRAMES,
      capabilities: { enumerate: true, stream: true, symbolInfo: true },
    };
  }

  async listSymbols(): Promise<SymbolDescriptor[]> {
    return this.symbols;
  }

  async getSymbolInfo(ticker: string): Promise<SymbolInfo | undefined> {
    const symbol = bareSymbol(ticker);
    if (!symbol) return undefined;
    const cached = this.metaCache.get(symbol);
    const now = Date.now();
    if (cached && now - cached.at < 5 * 60_000) return cached.info;
    try {
      const meta = await getMeta(symbol);
      const info = metaFor(symbol, meta);
      this.metaCache.set(symbol, { at: now, info });
      return info;
    } catch {
      this.metaCache.set(symbol, { at: now, info: undefined });
      return undefined;
    }
  }

  private async tryBackfillOlder(
    symbol: string,
    interval: "D" | "W" | "M",
  ): Promise<boolean> {
    const key = `${symbol}|${interval}`;
    const attempts = this.backfillAttempts.get(key) ?? 0;
    if (attempts >= 20) return false;
    this.backfillAttempts.set(key, attempts + 1);
    if (attempts > 0) {
      const backoff = Math.min(8000, 500 * 2 ** Math.min(attempts - 1, 4));
      await new Promise((resolve) => window.setTimeout(resolve, backoff));
    }
    try {
      const outcome = await backfillHistory(symbol, interval);
      if (outcome.warning) {
        recordSeriesMeta(
          symbol,
          interval,
          outcome.warning,
          outcome.status,
          false,
        );
      }
      const progressed =
        outcome.fetchedUpstream || (outcome.window?.bars ?? 0) > 0;
      return progressed;
    } catch {
      return false;
    }
  }

  private async fetchSeries(
    symbol: string,
    interval: string,
    range: BarRange,
  ): Promise<Series> {
    const hasWindow = range.from !== undefined || range.to !== undefined;
    const rawLimit =
      range.limit !== undefined
        ? Math.max(1, Math.round(range.limit))
        : undefined;
    const limit =
      rawLimit !== undefined
        ? Math.min(rawLimit, REQUEST_LIMIT_MAX)
        : undefined;
    const ranged =
      hasWindow || (limit !== undefined && limit <= POLL_LIMIT_MAX);
    const fullLoad = !ranged;
    const pollRequest = !hasWindow && limit !== undefined && limit <= 20;
    const key = fullLoad
      ? `${symbol}|${interval}|full`
      : `${symbol}|${interval}|${range.from ?? ""}|${range.to ?? ""}|${limit ?? ""}`;
    if (pollRequest) {
      const cached = this.pollCache.get(key);
      if (cached && Date.now() - cached.at < POLL_CACHE_MS) {
        return cached.series;
      }
    }
    const pending = this.inflight.get(key);
    if (pending) return pending;

    let request: Promise<Series>;
    if (fullLoad) {
      // Deep single-chart loads ask for the complete stored history. Lighter
      // initial loads (e.g. multi-chart cells) stay on the normal limit.
      // Use the unclamped request depth: Vela's single-chart head requests
      // 10,000 bars, which must still trigger full=1 although the API limit
      // itself is capped at 5,000 per request.
      const deepFull = rawLimit === undefined || rawLimit > REQUEST_LIMIT_MAX;
      request = sharedBars(
        symbol,
        interval,
        undefined,
        deepFull
          ? {
              full: true,
              limit: Math.min(limit ?? REQUEST_LIMIT_MAX, REQUEST_LIMIT_MAX),
            }
          : { limit: Math.min(limit ?? POLL_LIMIT_MAX, REQUEST_LIMIT_MAX) },
      );
    } else {
      const params = new URLSearchParams({ symbol, interval });
      if (limit !== undefined) params.set("limit", String(limit));
      if (range.from !== undefined) {
        params.set("from", String(Math.floor(range.from)));
      }
      if (range.to !== undefined) params.set("to", String(Math.floor(range.to)));
      const livePoll =
        pollRequest ||
        (range.from !== undefined &&
          limit !== undefined &&
          limit <= LIVE_POLL_RANGE_LIMIT);
      if (livePoll) params.set("live", "1");
      const url = `market/bars?${params.toString()}`;
      request = marketRequest<Series>(url).then(async (first) => {
        let series = first;
        // A chunk request returning nothing older can mean the server has not
        // backfilled its stored history yet. Advance the existing backfill once
        // and retry the same chunk so Vela can keep prepending real bars.
        if (
          !livePoll &&
          range.to !== undefined &&
          range.from === undefined &&
          (interval === "D" || interval === "W" || interval === "M") &&
          series.bars.length === 0
        ) {
          const progressed = await this.tryBackfillOlder(
            symbol,
            interval as "D" | "W" | "M",
          );
          if (progressed) {
            series = await marketRequest<Series>(url);
          }
        }
        return series;
      });
    }
    const wrapped: Promise<Series> = request
      .then((series) => {
        recordSeriesMeta(
          symbol,
          interval,
          series.warning,
          series.history,
          fullLoad,
        );
        if (pollRequest) {
          this.pollCache.set(key, { at: Date.now(), series });
          if (this.pollCache.size > 100) {
            const oldest = [...this.pollCache.entries()].sort(
              (a, b) => a[1].at - b[1].at,
            )[0];
            if (oldest) this.pollCache.delete(oldest[0]);
          }
        }
        return series;
      })
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, wrapped);
    return wrapped;
  }

  private async loadBars(
    symbol: string,
    interval: string,
    range: BarRange,
    allowCache: boolean,
  ): Promise<OHLCV[]> {
    this.store.begin(symbol, interval);
    const ranged =
      range.from !== undefined ||
      range.to !== undefined ||
      (range.limit !== undefined && range.limit <= POLL_LIMIT_MAX);
    try {
      const series = await this.fetchSeries(symbol, interval, range);
      if (series.bars.length) {
        this.lastBarTime.set(
          `${symbol}|${interval}`,
          Math.max(
            this.lastBarTime.get(`${symbol}|${interval}`) ?? 0,
            series.bars[series.bars.length - 1]!.time,
          ),
        );
      }
      if (!ranged) {
        await cacheSeries(symbol, interval, series).catch(() => undefined);
      }
      this.store.success(symbol, {
        feed: series.feed,
        delayed: series.delayed,
        interval,
        fetchedAt: Date.now(),
      });
      return applyRange(series.bars, range);
    } catch (error) {
      const message = describeMarketError(error);
      if (allowCache) {
        const cached = await readCachedSeries(symbol, interval).catch(
          () => null,
        );
        if (cached && cached.series.bars.length) {
          this.store.cacheUsed(symbol, {
            feed: cached.series.feed,
            delayed: cached.series.delayed,
            interval,
            cachedAt: cached.fetchedAt,
          });
          return applyRange(cached.series.bars, range);
        }
      }
      this.store.failure(symbol, interval, message);
      throw error instanceof Error ? error : new Error(message);
    }
  }

  async getBars(
    ticker: string,
    timeframe: string,
    range: BarRange,
  ): Promise<OHLCV[]> {
    const symbol = bareSymbol(ticker);
    if (!symbol) return [];
    const interval = toApiInterval(timeframe);
    if (!interval) {
      throw new DataUnavailableError({
        reason: "timeframe",
        symbol,
        timeframe,
        finest: "1",
        default: "D",
      });
    }
    return this.loadBars(symbol, interval, range, true);
  }

  /**
   * One live poll timer per resolved series inside this workspace. Polls only
   * while visible. Four independent series share a budget of 40 polls/minute.
   */
  subscribe(
    ticker: string,
    timeframe: string,
    onBar: (bar: OHLCV) => void,
    opts?: { session?: string },
  ): () => void {
    const symbol = bareSymbol(ticker);
    if (!symbol) return () => undefined;
    const interval = toApiInterval(timeframe);
    if (!interval) return () => undefined;
    const key = `${symbol}|${interval}|${opts?.session ?? ""}`;
    let entry = this.streams.get(key);
    if (!entry) {
      const listeners = new Set<(bar: OHLCV) => void>();
      let stopped = false;
      let timer: number | undefined;
      let failures = 0;
      const schedule = () => {
        if (stopped) return;
        const cadence = Math.max(LIVE_POLL_MS, this.streams.size * 1500);
        timer = window.setTimeout(
          () => void poll(),
          Math.min(60000, cadence * 2 ** failures),
        );
      };
      const poll = async () => {
        if (stopped) return;
        if (document.hidden) {
          schedule();
          return;
        }
        try {
          // Poll from the last observed bar so only new/updated bars are fetched;
          // without a predecessor only the two newest bars are requested.
          const last = this.lastBarTime.get(`${symbol}|${interval}`);
          const range =
            last !== undefined
              ? { from: last, limit: LIVE_POLL_RANGE_LIMIT }
              : { limit: LIVE_POLL_LIMIT };
          const bars = await this.loadBars(symbol, interval, range, false);
          failures = 0;
          if (!stopped) {
            const tail = bars.slice(-LIVE_POLL_RANGE_LIMIT);
            for (const listener of [...listeners]) {
              for (const bar of tail) listener({ ...bar });
            }
          }
        } catch {
          failures = Math.min(5, failures + 1);
        }
        schedule();
      };
      const created: StreamEntry = {
        listeners,
        stop: () => {
          stopped = true;
          if (timer !== undefined) {
            window.clearTimeout(timer);
            timer = undefined;
          }
        },
      };
      entry = created;
      this.streams.set(key, created);
      schedule();
    }
    entry.listeners.add(onBar);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.streams.get(key);
      if (!current) return;
      current.listeners.delete(onBar);
      if (current.listeners.size === 0) {
        current.stop();
        this.streams.delete(key);
      }
    };
  }

  /** Stop every live poll timer (workspace teardown). */
  dispose(): void {
    for (const stream of this.streams.values()) stream.stop();
    this.streams.clear();
    this.inflight.clear();
    this.pollCache.clear();
    this.lastBarTime.clear();
    this.backfillAttempts.clear();
  }
}
