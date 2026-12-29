import type { Context } from "../context";
import { envValue, fetchJson } from "./http";
import { aggregateBars, normalizeBars, rangeBars } from "./bars";
import { resolveAlpacaCredentials } from "./secrets";
import type { Bar } from "./types";
import type { ParsedInterval } from "./validate";

/**
 * Alpaca market-data client. Only https://data.alpaca.markets is ever contacted;
 * trading/paper hosts and order endpoints are intentionally unreachable from here.
 */
const ALPACA_DATA_HOST = "data.alpaca.markets";

export interface AlpacaConfig {
  key: string;
  secret: string;
  base: string;
}

export type AlpacaFailureReason =
  | "not_configured"
  | "missing_permission"
  | "rate_limit"
  | "timeout"
  | "unavailable"
  | "invalid_response"
  | "quote_incomplete"
  | "no_data";

export type AlpacaResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: AlpacaFailureReason; status: number };

/**
 * Builds the fixed Alpaca market-data config from resolved credentials.
 * Stored D20 credentials take precedence; ENV remains the fallback.
 */
export function buildAlpacaConfig(
  ctx: Context,
  credentials: { key: string; secret: string } | null,
): AlpacaConfig | null {
  if (!credentials) return null;
  const raw = envValue(ctx, "ALPACA_DATA_URL") ?? `https://${ALPACA_DATA_HOST}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.href !== `https://${ALPACA_DATA_HOST}/`) return null;
  return { key: credentials.key, secret: credentials.secret, base: url.origin };
}

export async function alpacaConfig(ctx: Context): Promise<AlpacaConfig | null> {
  const resolved = await resolveAlpacaCredentials(ctx);
  return buildAlpacaConfig(ctx, resolved.credentials);
}

export function alpacaDelayed(ctx: Context, feed: "iex" | "sip"): boolean {
  if (feed === "sip") return envValue(ctx, "ALPACA_SIP_REALTIME") !== "true";
  return envValue(ctx, "ALPACA_IEX_DELAYED") === "true";
}

interface AlpacaPlan {
  timeframe: string;
  /** Requested bucket width in minutes when aggregating, else null. */
  aggregateMinutes: number | null;
  /** Number of base bars needed per requested bar. */
  factor: number;
}

const NATIVE_MINUTES: Record<number, string> = {
  1: "1Min",
  5: "5Min",
  15: "15Min",
  30: "30Min",
  60: "1Hour",
  240: "4Hour",
};

export function alpacaPlan(interval: ParsedInterval): AlpacaPlan {
  if (interval.minutes === null) {
    const timeframe =
      interval.interval === "D"
        ? "1Day"
        : interval.interval === "W"
          ? "1Week"
          : "1Month";
    return { timeframe, aggregateMinutes: null, factor: 1 };
  }
  const minutes = interval.minutes;
  const native = NATIVE_MINUTES[minutes];
  if (native) return { timeframe: native, aggregateMinutes: null, factor: 1 };
  const base = [240, 60, 30, 15, 5, 1].find((n) => minutes % n === 0) ?? 1;
  return {
    timeframe: NATIVE_MINUTES[base]!,
    aggregateMinutes: minutes,
    factor: Math.ceil(minutes / base),
  };
}

function barsPerRegularDay(plan: AlpacaPlan): number {
  const tf = plan.timeframe;
  if (tf === "1Day") return 1;
  if (tf === "1Week") return 0.2;
  if (tf === "1Month") return 0.05;
  const perDay: Record<string, number> = {
    "1Min": 390,
    "5Min": 78,
    "15Min": 26,
    "30Min": 13,
    "1Hour": 6.5,
    "4Hour": 1.625,
  };
  return perDay[tf] ?? 1;
}

function estimateStart(
  plan: AlpacaPlan,
  endMs: number,
  requiredBars: number,
): number {
  const perDay = barsPerRegularDay(plan);
  const tradingDays = requiredBars / perDay;
  const calendarDays = Math.ceil(tradingDays * 1.45) + 3;
  return endMs - calendarDays * 86_400_000;
}

function num(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  return Number.isFinite(n) ? n : null;
}

function timeMs(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const ms = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

async function alpacaRequest(
  config: AlpacaConfig,
  path: string,
  params: URLSearchParams,
  timeoutMs: number,
): Promise<AlpacaResult<unknown>> {
  if (!path.startsWith("/v2/stocks/")) {
    return { ok: false, reason: "unavailable", status: 0 };
  }
  const url = `${config.base}${path}?${params.toString()}`;
  const result = await fetchJson(
    url,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        "APCA-API-KEY-ID": config.key,
        "APCA-API-SECRET-KEY": config.secret,
      },
    },
    timeoutMs,
  );
  if (!result.ok) {
    if (result.kind === "timeout")
      return { ok: false, reason: "timeout", status: 0 };
    if (result.status === 401 || result.status === 403) {
      return { ok: false, reason: "missing_permission", status: result.status };
    }
    if (result.status === 429) {
      return { ok: false, reason: "rate_limit", status: 429 };
    }
    return { ok: false, reason: "unavailable", status: result.status };
  }
  if (result.data === null || typeof result.data !== "object") {
    return { ok: false, reason: "invalid_response", status: result.status };
  }
  return { ok: true, data: result.data };
}

export interface AlpacaBars {
  bars: Bar[];
  received: number;
  invalidDropped: number;
  duplicatesDropped: number;
  adjustment: "split";
  currency: "USD";
}

interface AlpacaBarRow {
  t?: unknown;
  o?: unknown;
  h?: unknown;
  l?: unknown;
  c?: unknown;
  v?: unknown;
}

export async function alpacaBars(
  config: AlpacaConfig,
  symbol: string,
  interval: ParsedInterval,
  opts: { from: number | null; to: number | null; limit: number },
  feed: "iex" | "sip",
): Promise<AlpacaResult<AlpacaBars>> {
  const plan = alpacaPlan(interval);
  const required = Math.min(10_000, opts.limit * plan.factor);
  const end = opts.to ?? Date.now();
  const start = opts.from ?? estimateStart(plan, end, required);
  const raw: Bar[] = [];
  let pageToken: string | null = null;
  for (let page = 0; page < 3; page += 1) {
    const params = new URLSearchParams({
      timeframe: plan.timeframe,
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      limit: "10000",
      adjustment: "split",
      feed,
      currency: "USD",
      sort: "asc",
    });
    if (pageToken) params.set("page_token", pageToken);
    const result = await alpacaRequest(
      config,
      `/v2/stocks/${encodeURIComponent(symbol)}/bars`,
      params,
      12_000,
    );
    if (!result.ok) return result;
    const payload = result.data as Record<string, unknown>;
    const rows = Array.isArray(payload.bars) ? payload.bars : [];
    for (const row of rows) {
      const item = row as AlpacaBarRow;
      const time = timeMs(item.t);
      const open = num(item.o);
      const high = num(item.h);
      const low = num(item.l);
      const close = num(item.c);
      const volume = num(item.v) ?? 0;
      if (
        time !== null &&
        open !== null &&
        high !== null &&
        low !== null &&
        close !== null
      ) {
        raw.push({ time, open, high, low, close, volume });
      }
    }
    pageToken =
      typeof payload.next_page_token === "string" && payload.next_page_token
        ? payload.next_page_token
        : null;
    if (!pageToken) break;
  }
  const base = normalizeBars(raw);
  const aggregated =
    plan.aggregateMinutes !== null
      ? normalizeBars(aggregateBars(base.bars, plan.aggregateMinutes * 60_000))
          .bars
      : base.bars;
  const bars = rangeBars(aggregated, opts.from, opts.to, opts.limit);
  return {
    ok: true,
    data: {
      bars,
      received: base.received,
      invalidDropped: base.invalidDropped,
      duplicatesDropped: base.duplicatesDropped,
      adjustment: "split",
      currency: "USD",
    },
  };
}

export interface AlpacaQuoteData {
  bid: number;
  ask: number;
  price: number;
  previousClose: number | null;
  time: number;
  currency: "USD";
}

export async function alpacaQuote(
  config: AlpacaConfig,
  symbol: string,
  feed: "iex" | "sip",
): Promise<AlpacaResult<AlpacaQuoteData>> {
  const params = new URLSearchParams({ feed });
  const result = await alpacaRequest(
    config,
    `/v2/stocks/${encodeURIComponent(symbol)}/snapshot`,
    params,
    8_000,
  );
  if (!result.ok) return result;
  const payload = result.data as Record<string, unknown>;
  const trade = (
    payload.latestTrade && typeof payload.latestTrade === "object"
      ? payload.latestTrade
      : null
  ) as Record<string, unknown> | null;
  const quote = (
    payload.latestQuote && typeof payload.latestQuote === "object"
      ? payload.latestQuote
      : null
  ) as Record<string, unknown> | null;
  const prevDailyBar = (
    payload.prevDailyBar && typeof payload.prevDailyBar === "object"
      ? payload.prevDailyBar
      : null
  ) as Record<string, unknown> | null;
  const tradePrice = trade ? num(trade.p) : null;
  const bid = quote ? num(quote.bp) : null;
  const ask = quote ? num(quote.ap) : null;
  const previousCloseRaw = prevDailyBar ? num(prevDailyBar.c) : null;
  const previousClose =
    previousCloseRaw !== null && previousCloseRaw > 0 ? previousCloseRaw : null;
  if (bid === null || ask === null || bid <= 0 || ask <= 0) {
    return { ok: false, reason: "quote_incomplete", status: 0 };
  }
  const mid = (bid + ask) / 2;
  const price = tradePrice !== null && tradePrice > 0 ? tradePrice : mid;
  const time =
    (trade ? timeMs(trade.t) : null) ??
    (quote ? timeMs(quote.t) : null) ??
    timeMs(
      payload.minuteBar && (payload.minuteBar as Record<string, unknown>).t,
    );
  if (time === null)
    return { ok: false, reason: "quote_incomplete", status: 0 };
  return {
    ok: true,
    data: { bid, ask, price, previousClose, time, currency: "USD" },
  };
}
