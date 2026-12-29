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
  describeMarketError,
  getMeta,
  marketRequest,
  toApiInterval,
} from "./client";
import { cacheSeries, readCachedSeries } from "./storage";
import type { MarketStatusStore } from "./status";
import type { Bar, InstrumentMeta, Series } from "./types";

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
 * - Initial 500-bar loads use the shared bars() helper; poll and ranged calls
 *   use /api/market/bars?limit=… (poll: limit=2) so live updates do not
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

  private async fetchSeries(
    symbol: string,
    interval: string,
    range: BarRange,
  ): Promise<Series> {
    const hasWindow = range.from !== undefined || range.to !== undefined;
    const limit =
      range.limit !== undefined
        ? Math.max(1, Math.min(Math.round(range.limit), REQUEST_LIMIT_MAX))
        : undefined;
    const ranged =
      hasWindow || (limit !== undefined && limit <= POLL_LIMIT_MAX);
    if (!ranged) {
      // Full history load through the shared contract helper (GET ?symbol&interval).
      return sharedBars(symbol, interval);
    }
    const pollRequest = !hasWindow && limit !== undefined && limit <= 20;
    const key = `${symbol}|${interval}|${range.from ?? ""}|${range.to ?? ""}|${limit ?? ""}`;
    if (pollRequest) {
      const cached = this.pollCache.get(key);
      if (cached && Date.now() - cached.at < POLL_CACHE_MS) {
        return cached.series;
      }
    }
    const pending = this.inflight.get(key);
    if (pending) return pending;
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
    const wrapped: Promise<Series> = marketRequest<Series>(
      `market/bars?${params.toString()}`,
    )
      .then((series) => {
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
  }
}
