import type { ApiError } from "@tapebell/contracts";
import type { Context } from "../context";
import type { Bar, ProviderId } from "./types";

const DAY_MS = 86_400_000;
/** Earliest supported history window. Earlier listings are requested from 1970. */
const DEFAULT_FLOOR = Date.UTC(1970, 0, 1);
const DEFAULT_TAIL_TTL_SEC = 60;
const PROVIDER_WINDOW_LIMIT = 5000;
/** Backfill window width. Kept well below provider per-request limits. */
const CHUNK_SPAN_MS: Record<HistoryInterval, number> = {
  D: Math.round(5 * 365.25 * DAY_MS),
  W: Math.round(10 * 365.25 * DAY_MS),
  M: Math.round(20 * 365.25 * DAY_MS),
};
const OVERLAP_MS: Record<HistoryInterval, number> = {
  D: 10 * DAY_MS,
  W: 28 * DAY_MS,
  M: 92 * DAY_MS,
};
const GAP_THRESHOLD_MS: Record<HistoryInterval, number> = {
  D: 4 * DAY_MS,
  W: 14 * DAY_MS,
  M: 45 * DAY_MS,
};

export type HistoryInterval = "D" | "W" | "M";
export type BackfillStatus = "pending" | "complete" | "error";
export type MarketAdjustment = "raw" | "split" | "unverified";

export interface HistorySource {
  provider: ProviderId;
  feed: string;
  currency: string | null;
  adjustment: MarketAdjustment;
}

export interface HistoryFetchWindow {
  provider: ProviderId;
  feed: string;
  symbol: string;
  interval: HistoryInterval;
  from: number;
  to: number;
  /** Per-request bar limit honoured by upstream clients. */
  limit: number;
}

export interface HistoryFetchSuccess {
  ok: true;
  bars: Bar[];
  currency: string | null;
  adjustment: MarketAdjustment;
  received: number;
  invalidDropped: number;
  duplicatesDropped: number;
}

export interface HistoryFetchFailure {
  ok: false;
  error: ApiError;
  status: number;
  reason: string;
  provider?: ProviderId;
  feed?: string;
  message?: string;
  retryAfterSec?: number;
}

export type HistoryFetchResult = HistoryFetchSuccess | HistoryFetchFailure;
export type HistoryFetcher = (
  window: HistoryFetchWindow,
) => Promise<HistoryFetchResult>;

interface StateRow {
  provider: string;
  feed: string;
  symbol: string;
  interval: string;
  currency: string | null;
  adjustment: string | null;
  covered_from: number | null;
  covered_to: number | null;
  tail_fetched_at: number | null;
  last_success_at: number | null;
  last_attempt_at: number | null;
  last_error: string | null;
  backfill_status: string;
  backfill_floor: number;
  backfill_chunks: number;
  earliest_available: number | null;
  history_complete: number;
  created_at: number;
  updated_at: number;
}

export interface HistoryGap {
  from: number;
  to: number;
  kind: "candidate";
}

export interface HistoryStatus {
  symbol: string;
  interval: HistoryInterval;
  provider: ProviderId;
  feed: string;
  source: string;
  currency: string | null;
  adjustment: string | null;
  barCount: number;
  earliestBar: number | null;
  latestBar: number | null;
  earliestAvailable: number | null;
  historyComplete: boolean;
  stale: boolean;
  coverage: {
    from: number | null;
    to: number | null;
    fetchedAt: number | null;
    fresh: boolean;
    staleAfter: number | null;
  };
  freshness: {
    tailFetchedAt: number | null;
    tailTtlMs: number;
    lastSuccessAt: number | null;
    lastAttemptAt: number | null;
    lastError: string | null;
  };
  backfill: {
    status: BackfillStatus;
    cursor: number | null;
    floor: number;
    chunks: number;
    nextFrom: number | null;
    nextTo: number | null;
  };
  gaps: HistoryGap[];
  /** Request-specific limits of the last bars response (honest truncation info). */
  limits?: {
    fullRequested: boolean;
    requestedLimit: number | null;
    returnedBars: number;
    truncatedByLimit: boolean;
    historyComplete: boolean;
  };
}

export interface HistoryLoadSuccess {
  ok: true;
  bars: Bar[];
  meta: {
    provider: ProviderId;
    feed: string;
    currency: string;
    adjustment: MarketAdjustment;
    received: number;
    invalidDropped: number;
    duplicatesDropped: number;
    lastFetchAt: number;
    stale: boolean;
    fetchedUpstream: boolean;
    warning: string | null;
    history: HistoryStatus;
  };
}

export type HistoryLoadOutcome = HistoryLoadSuccess | HistoryFetchFailure;

export interface HistoryBackfillSuccess {
  ok: true;
  status: HistoryStatus;
  fetchedUpstream: boolean;
  window: { from: number; to: number; bars: number } | null;
  warning: string | null;
}

export type HistoryBackfillOutcome =
  | HistoryBackfillSuccess
  | HistoryFetchFailure;

function asHistoryInterval(value: string): HistoryInterval {
  return value === "W" || value === "M" ? value : "D";
}

export function positiveIntegerEnv(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function tailTtlMs(env: Record<string, string | undefined>): number {
  const raw = env.MARKET_HISTORY_TAIL_TTL_SEC;
  if (raw === undefined || raw.trim() === "") return DEFAULT_TAIL_TTL_SEC * 1000;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_TAIL_TTL_SEC * 1000;
  return Math.min(86_400, Math.max(0, Math.floor(parsed))) * 1000;
}

function floorFor(requestedFrom: number | null): number {
  if (requestedFrom !== null && requestedFrom > 0 && requestedFrom < DEFAULT_FLOOR) {
    return requestedFrom;
  }
  return DEFAULT_FLOOR;
}

function initialSpanMs(interval: HistoryInterval, limit: number): number {
  // Generous calendar estimate to cover weekends/holidays for the requested
  // bar count. Provider requests stay below PROVIDER_WINDOW_LIMIT because
  // fetchRange splits larger windows into provider-safe chunks.
  const bars = Math.max(1, Math.min(limit, PROVIDER_WINDOW_LIMIT));
  if (interval === "D") return (bars * 1.6 + 30) * DAY_MS;
  if (interval === "W") return (bars * 7 * 1.2 + 60) * DAY_MS;
  return (bars * 31 * 1.2 + 90) * DAY_MS;
}

function sourceKey(
  source: { provider: string; feed: string; adjustment: string },
  symbol: string,
  interval: HistoryInterval,
): string {
  return `${source.provider}|${source.feed}|${source.adjustment}|${symbol}|${interval}`;
}

async function readState(
  ctx: Context,
  source: HistorySource,
  symbol: string,
  interval: HistoryInterval,
): Promise<StateRow | null> {
  return ctx.db
    .prepare(
      `SELECT provider, feed, symbol, interval, currency, adjustment, covered_from, covered_to,
        tail_fetched_at, last_success_at, last_attempt_at, last_error, backfill_status,
        backfill_floor, backfill_chunks, earliest_available, history_complete, created_at, updated_at
       FROM market_history_state
       WHERE provider=? AND feed=? AND adjustment=? AND symbol=? AND interval=?`,
    )
    .bind(source.provider, source.feed, source.adjustment, symbol, interval)
    .first<StateRow>();
}

async function saveState(
  ctx: Context,
  source: HistorySource,
  symbol: string,
  interval: HistoryInterval,
  state: StateRow,
): Promise<void> {
  await ctx.db
    .prepare(
      `INSERT INTO market_history_state(
        provider, feed, adjustment, symbol, interval, currency, covered_from, covered_to,
        tail_fetched_at, last_success_at, last_attempt_at, last_error, backfill_status,
        backfill_floor, backfill_chunks, earliest_available, history_complete, created_at, updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(provider, feed, adjustment, symbol, interval) DO UPDATE SET
        currency=excluded.currency,
        covered_from=excluded.covered_from, covered_to=excluded.covered_to,
        tail_fetched_at=excluded.tail_fetched_at, last_success_at=excluded.last_success_at,
        last_attempt_at=excluded.last_attempt_at, last_error=excluded.last_error,
        backfill_status=excluded.backfill_status, backfill_floor=excluded.backfill_floor,
        backfill_chunks=excluded.backfill_chunks, earliest_available=excluded.earliest_available,
        history_complete=excluded.history_complete, updated_at=excluded.updated_at`,
    )
    .bind(
      source.provider,
      source.feed,
      source.adjustment,
      symbol,
      interval,
      state.currency,
      state.covered_from,
      state.covered_to,
      state.tail_fetched_at,
      state.last_success_at,
      state.last_attempt_at,
      state.last_error,
      state.backfill_status,
      state.backfill_floor,
      state.backfill_chunks,
      state.earliest_available,
      state.history_complete,
      state.created_at,
      state.updated_at,
    )
    .run();
}

function newState(
  source: HistorySource,
  symbol: string,
  interval: HistoryInterval,
  floor: number,
  now: number,
): StateRow {
  return {
    provider: source.provider,
    feed: source.feed,
    symbol,
    interval,
    currency: source.currency,
    adjustment: source.adjustment,
    covered_from: null,
    covered_to: null,
    tail_fetched_at: null,
    last_success_at: null,
    last_attempt_at: null,
    last_error: null,
    backfill_status: "pending",
    backfill_floor: floor,
    backfill_chunks: 0,
    earliest_available: null,
    history_complete: 0,
    created_at: now,
    updated_at: now,
  };
}

interface BarStats {
  count: number;
  earliest: number | null;
  latest: number | null;
}

async function barStats(
  ctx: Context,
  source: { provider: string; feed: string; adjustment: string },
  symbol: string,
  interval: string,
): Promise<BarStats> {
  const row = await ctx.db
    .prepare(
      "SELECT COUNT(*)::int AS count, MIN(time) AS earliest, MAX(time) AS latest FROM market_bars WHERE provider=? AND feed=? AND adjustment=? AND symbol=? AND interval=?",
    )
    .bind(source.provider, source.feed, source.adjustment, symbol, interval)
    .first<{ count: number; earliest: number | null; latest: number | null }>();
  return {
    count: row?.count ?? 0,
    earliest: row?.earliest ?? null,
    latest: row?.latest ?? null,
  };
}

async function readBars(
  ctx: Context,
  source: { provider: string; feed: string; adjustment: string },
  symbol: string,
  interval: string,
  from: number | null,
  to: number | null,
  limit: number | null,
): Promise<Bar[]> {
  const where = [
    "provider=?",
    "feed=?",
    "adjustment=?",
    "symbol=?",
    "interval=?",
  ];
  const values: unknown[] = [
    source.provider,
    source.feed,
    source.adjustment,
    symbol,
    interval,
  ];
  if (from !== null) {
    where.push("time>=?");
    values.push(from);
  }
  if (to !== null) {
    where.push("time<=?");
    values.push(to);
  }
  const order = limit !== null ? "DESC" : "ASC";
  let sql = `SELECT time, open, high, low, close, volume FROM market_bars WHERE ${where.join(" AND ")} ORDER BY time ${order}`;
  if (limit !== null) {
    sql += " LIMIT ?";
    values.push(Math.max(1, limit));
  }
  const result = await ctx.db
    .prepare(sql)
    .bind(...values)
    .all<Bar>();
  const bars = result.results.map((row) => ({
    time: Number(row.time),
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: Number(row.volume),
  }));
  return limit !== null ? bars.reverse() : bars;
}

async function writeBars(
  ctx: Context,
  source: HistorySource,
  symbol: string,
  interval: string,
  bars: readonly Bar[],
  fetchedAt: number,
): Promise<void> {
  if (!bars.length) return;
  const size = 400;
  for (let offset = 0; offset < bars.length; offset += size) {
    const chunk = bars.slice(offset, offset + size);
    const statements = chunk.map((bar) =>
      ctx.db
        .prepare(
          `INSERT INTO market_bars(
            provider, feed, adjustment, symbol, interval, time, open, high, low, close, volume, fetched_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(provider, feed, adjustment, symbol, interval, time) DO UPDATE SET
            open=excluded.open, high=excluded.high, low=excluded.low, close=excluded.close,
            volume=excluded.volume, fetched_at=excluded.fetched_at`,
        )
        .bind(
          source.provider,
          source.feed,
          source.adjustment,
          symbol,
          interval,
          bar.time,
          bar.open,
          bar.high,
          bar.low,
          bar.close,
          bar.volume,
          fetchedAt,
        ),
    );
    await ctx.db.batch(statements);
  }
}

async function recordWindow(
  ctx: Context,
  source: HistorySource,
  symbol: string,
  interval: HistoryInterval,
  from: number,
  to: number,
  fetchedAt: number,
  status: "ok" | "empty" | "partial" | "error",
  barsCount: number,
  error: string | null,
): Promise<void> {
  await ctx.db
    .prepare(
      `INSERT INTO market_history_windows(
        provider, feed, adjustment, symbol, interval, requested_from, requested_to, fetched_at, status, bars_count, error
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      source.provider,
      source.feed,
      source.adjustment,
      symbol,
      interval,
      from,
      to,
      fetchedAt,
      status,
      barsCount,
      error ? error.slice(0, 300) : null,
    )
    .run();
}

async function refreshGaps(
  ctx: Context,
  source: HistorySource,
  symbol: string,
  interval: HistoryInterval,
  now: number,
): Promise<void> {
  const rows = await ctx.db
    .prepare(
      "SELECT time FROM market_bars WHERE provider=? AND feed=? AND adjustment=? AND symbol=? AND interval=? ORDER BY time ASC",
    )
    .bind(source.provider, source.feed, source.adjustment, symbol, interval)
    .all<{ time: number }>();
  const threshold = GAP_THRESHOLD_MS[interval];
  const gaps: Array<{ from: number; to: number }> = [];
  let previous: number | null = null;
  for (const row of rows.results) {
    const time = Number(row.time);
    if (previous !== null && time - previous > threshold && gaps.length < 100) {
      gaps.push({ from: previous, to: time });
    }
    previous = time;
  }
  const statements = [
    ctx.db
      .prepare(
        "DELETE FROM market_history_gaps WHERE provider=? AND feed=? AND adjustment=? AND symbol=? AND interval=?",
      )
      .bind(source.provider, source.feed, source.adjustment, symbol, interval),
    ...gaps.map((gap) =>
      ctx.db
        .prepare(
          "INSERT INTO market_history_gaps(provider, feed, adjustment, symbol, interval, from_time, to_time, detected_at, kind) VALUES(?,?,?,?,?,?,?,?,?)",
        )
        .bind(
          source.provider,
          source.feed,
          source.adjustment,
          symbol,
          interval,
          gap.from,
          gap.to,
          now,
          "candidate",
        ),
    ),
  ];
  await ctx.db.batch(statements);
}

async function readGaps(
  ctx: Context,
  source: { provider: string; feed: string; adjustment: string },
  symbol: string,
  interval: HistoryInterval,
): Promise<HistoryGap[]> {
  const rows = await ctx.db
    .prepare(
      "SELECT from_time, to_time, kind FROM market_history_gaps WHERE provider=? AND feed=? AND adjustment=? AND symbol=? AND interval=? ORDER BY from_time ASC LIMIT 100",
    )
    .bind(source.provider, source.feed, source.adjustment, symbol, interval)
    .all<{ from_time: number; to_time: number; kind: string }>();
  return rows.results.map((row) => ({
    from: Number(row.from_time),
    to: Number(row.to_time),
    kind: "candidate" as const,
  }));
}

export async function buildHistoryStatus(
  ctx: Context,
  source: HistorySource,
  symbol: string,
  interval: HistoryInterval,
  now = Date.now(),
): Promise<HistoryStatus> {
  const state = await readState(ctx, source, symbol, interval);
  const stats = await barStats(ctx, source, symbol, interval);
  const gaps = await readGaps(ctx, source, symbol, interval);
  const ttl = tailTtlMs(ctx.env);
  const tailFetchedAt = state?.tail_fetched_at ?? null;
  const fresh =
    tailFetchedAt !== null && now - tailFetchedAt >= 0 && now - tailFetchedAt <= ttl;
  const floor = state?.backfill_floor ?? DEFAULT_FLOOR;
  const cursor = state?.covered_from ?? null;
  const complete = state?.history_complete === 1;
  const span = CHUNK_SPAN_MS[interval];
  const nextFrom =
    cursor === null || complete ? null : Math.max(floor, cursor - span);
  const nextTo = cursor;
  return {
    symbol,
    interval,
    provider: source.provider,
    feed: source.feed,
    source: `${source.provider}:${source.feed}`,
    currency: state?.currency ?? source.currency ?? null,
    adjustment: state?.adjustment ?? source.adjustment ?? null,
    barCount: stats.count,
    earliestBar: stats.earliest,
    latestBar: stats.latest,
    earliestAvailable: state?.earliest_available ?? stats.earliest,
    historyComplete: complete,
    stale: !fresh,
    coverage: {
      from: state?.covered_from ?? null,
      to: state?.covered_to ?? null,
      fetchedAt: tailFetchedAt,
      fresh,
      staleAfter: tailFetchedAt !== null ? tailFetchedAt + ttl : null,
    },
    freshness: {
      tailFetchedAt,
      tailTtlMs: ttl,
      lastSuccessAt: state?.last_success_at ?? null,
      lastAttemptAt: state?.last_attempt_at ?? null,
      lastError: state?.last_error ?? null,
    },
    backfill: {
      status: (state?.backfill_status ?? "pending") as BackfillStatus,
      cursor,
      floor,
      chunks: state?.backfill_chunks ?? 0,
      nextFrom,
      nextTo,
    },
    gaps,
  };
}

/* ------------------------------------------------------------------ */
/* Single-flight + per-source serialisation                            */
/* ------------------------------------------------------------------ */

const sourceQueues = new Map<string, Promise<unknown>>();
const inflightLoads = new Map<string, Promise<HistoryLoadOutcome>>();
const inflightBackfills = new Map<string, Promise<HistoryBackfillOutcome>>();

async function runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = sourceQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => gate, () => gate);
  sourceQueues.set(key, chained);
  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    release();
    if (sourceQueues.get(key) === chained) sourceQueues.delete(key);
  }
}

/* ------------------------------------------------------------------ */
/* Window fetch                                                        */
/* ------------------------------------------------------------------ */

interface FetchContext {
  ctx: Context;
  source: HistorySource;
  symbol: string;
  interval: HistoryInterval;
  fetcher: HistoryFetcher;
  now: number;
  state: StateRow;
  context: "load" | "backfill";
  live: boolean;
}

function isRecent(requestedTo: number, now: number): boolean {
  return requestedTo >= now - 2 * DAY_MS;
}

function failureSummary(failure: HistoryFetchFailure): string {
  return failure.message?.trim() || failure.reason || failure.error;
}

async function fetchWindow(
  options: FetchContext,
  requestedFrom: number,
  requestedTo: number,
): Promise<
  | {
      ok: true;
      bars: Bar[];
      received: number;
      invalidDropped: number;
      duplicatesDropped: number;
      status: "ok" | "empty";
      truncatedAtStart: boolean;
    }
  | HistoryFetchFailure
> {
  const { ctx, source, symbol, interval, fetcher, now, state } = options;
  const from = Math.min(requestedFrom, requestedTo);
  const to = Math.max(requestedFrom, requestedTo);
  const fetchedAt = now;
  if (from >= to) {
    return {
      ok: true,
      bars: [],
      received: 0,
      invalidDropped: 0,
      duplicatesDropped: 0,
      status: "empty",
      truncatedAtStart: false,
    };
  }
  let result: HistoryFetchResult;
  try {
    result = await fetcher({
      provider: source.provider,
      feed: source.feed,
      symbol,
      interval,
      from,
      to,
      limit: PROVIDER_WINDOW_LIMIT,
    });
  } catch (error) {
    result = {
      ok: false,
      error: "unavailable",
      status: 503,
      reason: "upstream_fetch_failed",
      message: error instanceof Error ? error.name : "fetch_failed",
    };
  }
  state.last_attempt_at = now;
  state.updated_at = now;
  if (!result.ok) {
    const message = failureSummary(result);
    state.last_error = message;
    if (options.context === "backfill") state.backfill_status = "error";
    await recordWindow(
      ctx,
      source,
      symbol,
      interval,
      from,
      to,
      fetchedAt,
      "error",
      0,
      message,
    );
    await saveState(ctx, source, symbol, interval, state);
    return result;
  }
  const filteredBars = result.bars
    .filter(
      (bar) =>
        Number.isFinite(bar.time) &&
        bar.time >= from &&
        bar.time <= to &&
        Number.isFinite(bar.open) &&
        Number.isFinite(bar.high) &&
        Number.isFinite(bar.low) &&
        Number.isFinite(bar.close),
    )
    .sort((a, b) => a.time - b.time);
  // Respect the provider's per-request bar cap even if an upstream ignores the
  // requested limit. The oldest delivered bar then defines the verified start.
  const bars =
    filteredBars.length > PROVIDER_WINDOW_LIMIT
      ? filteredBars.slice(filteredBars.length - PROVIDER_WINDOW_LIMIT)
      : filteredBars;
  const truncatedAtStart =
    bars.length >= PROVIDER_WINDOW_LIMIT &&
    bars.length > 0 &&
    bars[0]!.time > from;
  await writeBars(ctx, source, symbol, interval, bars, fetchedAt);
  await recordWindow(
    ctx,
    source,
    symbol,
    interval,
    from,
    to,
    fetchedAt,
    bars.length ? "ok" : "empty",
    bars.length,
    null,
  );
  await refreshGaps(ctx, source, symbol, interval, now);

  // Extend coverage only over data actually verified. If the provider capped
  // the window and omitted older bars, the first delivered bar (not the
  // requested start) is the verified lower boundary; backfill continues from
  // that bar so no gap is hidden.
  const verifiedFrom =
    truncatedAtStart && bars.length > 0 ? bars[0]!.time : from;
  state.covered_from =
    state.covered_from === null
      ? verifiedFrom
      : Math.min(state.covered_from, verifiedFrom);
  state.covered_to =
    state.covered_to === null ? to : Math.max(state.covered_to, to);
  if (isRecent(to, now) || to >= now - 2 * DAY_MS) {
    state.tail_fetched_at = fetchedAt;
  }
  state.last_success_at = fetchedAt;
  state.last_error = null;
  if (result.currency) state.currency = result.currency;
  // Adjustment is part of the cache identity; keep the source's label.
  state.adjustment = source.adjustment;
  if (bars.length > 0) {
    const first = bars[0]!.time;
    state.earliest_available =
      state.earliest_available === null
        ? first
        : Math.min(state.earliest_available, first);
  }
  if (state.backfill_status === "error") state.backfill_status = "pending";
  await saveState(ctx, source, symbol, interval, state);
  return {
    ok: true,
    bars,
    received: result.received,
    invalidDropped: result.invalidDropped,
    duplicatesDropped: result.duplicatesDropped,
    status: bars.length ? "ok" : "empty",
    truncatedAtStart,
  };
}

interface RangeFetchOutcome {
  ok: boolean;
  received: number;
  invalidDropped: number;
  duplicatesDropped: number;
  failure: HistoryFetchFailure | null;
}

/**
 * Fetch a potentially large range in provider-friendly chunks (sequential,
 * each within the provider's per-request limits). Chunks already fetched stay
 * stored even if a later chunk fails; the failure is reported honestly.
 */
async function fetchRange(
  options: FetchContext,
  from: number,
  to: number,
): Promise<RangeFetchOutcome> {
  const span = CHUNK_SPAN_MS[options.interval];
  const totals: RangeFetchOutcome = {
    ok: true,
    received: 0,
    invalidDropped: 0,
    duplicatesDropped: 0,
    failure: null,
  };
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  if (end - start <= span) {
    const single = await fetchWindow(options, start, end);
    if (!single.ok) {
      return { ...totals, ok: false, failure: single };
    }
    totals.received += single.received;
    totals.invalidDropped += single.invalidDropped;
    totals.duplicatesDropped += single.duplicatesDropped;
    return totals;
  }
  for (let cursor = start; cursor < end; cursor += span) {
    const chunkEnd = Math.min(end, cursor + span);
    const chunk = await fetchWindow(options, cursor, chunkEnd);
    if (!chunk.ok) {
      return { ...totals, ok: false, failure: chunk };
    }
    totals.received += chunk.received;
    totals.invalidDropped += chunk.invalidDropped;
    totals.duplicatesDropped += chunk.duplicatesDropped;
  }
  return totals;
}

interface LoadOptions {
  source: HistorySource;
  symbol: string;
  interval: HistoryInterval;
  from: number | null;
  to: number | null;
  limit: number;
  live?: boolean;
  /** Return every stored bar instead of applying the request limit. */
  full?: boolean;
  fetcher: HistoryFetcher;
  now?: number;
}

async function loadHistoryBarsInner(
  options: LoadOptions & { ctx: Context },
): Promise<HistoryLoadOutcome> {
  const { ctx, source, symbol, interval, fetcher, limit } = options;
  const now = options.now ?? Date.now();
  const from = options.from;
  const to = options.to;
  const live = options.live === true;
  // full=1 reads the complete stored history but keeps any initial upstream
  // fetch to one bounded chunk; older bars are loaded through the existing
  // staged backfill endpoint/status instead of fanning out in one request.
  const fullInitialLimit: Record<HistoryInterval, number> = {
    D: 750,
    W: 300,
    M: 150,
  };
  const effectiveLimit = options.full
    ? Math.max(1, Math.min(limit, fullInitialLimit[interval]))
    : limit;
  const ttl = tailTtlMs(ctx.env);
  const floor = floorFor(from);
  let state = await readState(ctx, source, symbol, interval);
  let fetchedUpstream = false;
  let warning: string | null = null;
  let received = 0;
  let invalidDropped = 0;
  let duplicatesDropped = 0;
  let failed: HistoryFetchFailure | null = null;

  const makeState = () => {
    if (!state) {
      state = newState(source, symbol, interval, floor, now);
    }
    return state;
  };
  const fetchContext = (context: "load" | "backfill"): FetchContext => ({
    ctx,
    source,
    symbol,
    interval,
    fetcher,
    now,
    state: makeState(),
    context,
    live,
  });

  const runFetch = async (fetchFrom: number, fetchTo: number) => {
    const outcome = await fetchRange(fetchContext("load"), fetchFrom, fetchTo);
    received += outcome.received;
    invalidDropped += outcome.invalidDropped;
    duplicatesDropped += outcome.duplicatesDropped;
    if (outcome.failure) {
      failed = outcome.failure;
      warning = failureSummary(outcome.failure);
    } else {
      fetchedUpstream = true;
    }
    return outcome.ok;
  };

  if (from === null && to === null) {
    // Explainable initial window: enough calendar span to cover the requested
    // number of bars, capped to the supported history floor.
    const current = state as StateRow | null;
    const end = now;
    // May span >5000 calendar-estimated bars for limit=5000; fetchRange
    // chunks each upstream call and fetchWindow guards provider-capped windows.
    const estimateStart = Math.max(
      floor,
      end - initialSpanMs(interval, effectiveLimit),
    );
    let needsFetch = false;
    let fetchFrom = estimateStart;
    if (!current || current.covered_to === null) {
      needsFetch = true;
    } else {
      const tailFresh =
        current.tail_fetched_at !== null &&
        now - current.tail_fetched_at >= 0 &&
        now - current.tail_fetched_at <= ttl;
      if (live || !tailFresh) {
        // A live request or stale tail refreshes only the recent tail; older
        // ranges are deliberately handled by staged backfill.
        needsFetch = true;
        fetchFrom = Math.max(
          floor,
          current.covered_to - OVERLAP_MS[interval],
        );
      } else if (
        current.history_complete !== 1 &&
        estimateStart < (current.covered_from ?? estimateStart)
      ) {
        // The request asks for more bars than the stored coverage: fetch only
        // the missing older section.
        const missingTo = Math.min(end, current.covered_from!);
        if (missingTo > estimateStart) {
          const outcome = await fetchRange(
            fetchContext("load"),
            Math.max(floor, estimateStart),
            missingTo,
          );
          received += outcome.received;
          invalidDropped += outcome.invalidDropped;
          duplicatesDropped += outcome.duplicatesDropped;
          if (outcome.failure) {
            failed = outcome.failure;
            warning = failureSummary(outcome.failure);
          } else {
            fetchedUpstream = true;
          }
        }
      }
    }
    if (needsFetch) {
      await runFetch(fetchFrom, end);
    }
  } else if (from !== null) {
    const end = to ?? now;
    const current = state as StateRow | null;
    const complete = current?.history_complete === 1;
    const earliest = current?.earliest_available ?? null;
    let needFrom = Math.max(floor, Math.min(from, end));
    let needTo = Math.max(from, end);
    if (complete && earliest !== null && needTo < earliest) {
      // Entirely before the first available bar: verified complete.
      needTo = needFrom - 1;
    } else if (complete && earliest !== null && needFrom < earliest) {
      needFrom = earliest;
    }
    if (needFrom <= needTo) {
      const recent = isRecent(needTo, now);
      const tailFresh =
        current?.tail_fetched_at !== null &&
        current?.tail_fetched_at !== undefined &&
        now - current.tail_fetched_at >= 0 &&
        now - current.tail_fetched_at <= ttl;
      const coveredFrom = current?.covered_from ?? null;
      const coveredTo = current?.covered_to ?? null;
      const windows: Array<{ from: number; to: number }> = [];
      if (
        coveredFrom !== null &&
        needFrom < coveredFrom &&
        !complete
      ) {
        windows.push({
          from: Math.max(floor, needFrom),
          to: Math.min(needTo, coveredFrom),
        });
      }
      const effectiveFrom =
        windows.length > 0 ? Math.max(needFrom, windows[0]!.to) : needFrom;
      if (coveredTo !== null && effectiveFrom <= coveredTo) {
        // Range starts inside known coverage.
        if (needTo > coveredTo) {
          const recentEnd = isRecent(needTo, now);
          if (!(recentEnd && !live && tailFresh)) {
            const refreshFrom =
              recentEnd && (live || !tailFresh)
                ? Math.max(effectiveFrom, coveredTo - OVERLAP_MS[interval])
                : Math.max(effectiveFrom, coveredTo + 1);
            if (refreshFrom <= needTo) {
              windows.push({ from: refreshFrom, to: needTo });
            }
          }
        } else if (
          recent &&
          (live || !tailFresh) &&
          Math.min(needTo, coveredTo) >= now - 2 * DAY_MS
        ) {
          windows.push({
            from: Math.max(effectiveFrom, coveredTo - OVERLAP_MS[interval]),
            to: Math.max(needTo, Math.min(coveredTo, now)),
          });
        }
      } else if (coveredTo === null || effectiveFrom > coveredTo) {
        const recentEnd = isRecent(needTo, now);
        const refreshFrom =
          recentEnd && coveredTo !== null && (live || !tailFresh)
            ? Math.max(effectiveFrom, coveredTo - OVERLAP_MS[interval])
            : effectiveFrom;
        windows.push({ from: refreshFrom, to: needTo });
      }
      // Merge overlapping/adjacent windows and fetch sequentially.
      const merged: Array<{ from: number; to: number }> = [];
      for (const win of windows
        .filter((item) => item.from <= item.to)
        .sort((a, b) => a.from - b.from)) {
        const last = merged[merged.length - 1];
        if (last && win.from <= last.to + 1) {
          last.to = Math.max(last.to, win.to);
        } else {
          merged.push({ ...win });
        }
      }
      for (const win of merged) {
        const ok = await runFetch(win.from, win.to);
        if (!ok) break;
      }
    }
  } else {
    // to given without from: initial window ending at `to`.
    const end = Math.max(floor, to ?? now);
    const estimateStart = Math.max(
      floor,
      end - initialSpanMs(interval, effectiveLimit),
    );
    await runFetch(estimateStart, end);
  }

  if (options.full && from === null && to === null) {
    // Optional opt-in only: default 0 keeps full=1 as a read of stored bars
    // plus at most one bounded initial/tail fetch. Staged backfill stays on
    // the dedicated backfill endpoint/history status.
    const maxChunks = positiveIntegerEnv(
      ctx.env.MARKET_HISTORY_FULL_BACKFILL_CHUNKS,
      0,
      0,
      4,
    );
    for (let chunk = 0; chunk < maxChunks; chunk += 1) {
      const fresh = await readState(ctx, source, symbol, interval);
      if (!fresh || fresh.history_complete === 1) break;
      const outcome = await runBackfillChunk(ctx, {
        source,
        symbol,
        interval,
        fetcher,
        now,
      });
      if (!outcome.ok) {
        failed = outcome;
        warning = warning ?? failureSummary(outcome);
        break;
      }
      if (outcome.fetchedUpstream) fetchedUpstream = true;
      if (outcome.warning) warning = outcome.warning;
      if (!outcome.fetchedUpstream) break;
    }
    state = (await readState(ctx, source, symbol, interval)) ?? state;
  }

  const rows = await readBars(
    ctx,
    source,
    symbol,
    interval,
    from,
    to,
    options.full ? null : limit > 0 ? Math.min(limit, 50_000) : null,
  );
  const active = state as StateRow | null;
  const baseStatus = await buildHistoryStatus(ctx, source, symbol, interval, now);
  const status: HistoryStatus = {
    ...baseStatus,
    limits: {
      fullRequested: options.full === true,
      requestedLimit: options.full ? null : limit,
      returnedBars: rows.length,
      truncatedByLimit:
        !options.full &&
        from === null &&
        to === null &&
        rows.length < baseStatus.barCount,
      historyComplete: baseStatus.historyComplete,
    },
  };
  if (options.full && !status.historyComplete && !warning) {
    warning =
      "Ältere Historie ist noch nicht vollständig geladen; weitere Bars werden über den gestaffelten Backfill nachgeladen (history.backfill.nextFrom/nextTo).";
  }
  const couldServeCache =
    rows.length > 0 || (active?.history_complete === 1 && rows.length === 0);
  if (failed && !fetchedUpstream) {
    if (!couldServeCache || (from === null && to === null && rows.length === 0)) {
      return failed;
    }
    return {
      ok: true,
      bars: rows,
      meta: {
        provider: source.provider,
        feed: source.feed,
        currency:
          active?.currency ?? source.currency ?? "UNKNOWN",
        adjustment:
          (active?.adjustment as MarketAdjustment | null) ??
          source.adjustment,
        received,
        invalidDropped,
        duplicatesDropped,
        lastFetchAt: active?.last_success_at ?? 0,
        stale: true,
        fetchedUpstream: false,
        warning,
        history: status,
      },
    };
  }
  if (failed && fetchedUpstream) {
    warning = warning ?? "Teilweise Aktualisierung fehlgeschlagen.";
  }
  const recent = to === null || to >= now - 2 * DAY_MS;
  const tailFresh =
    active?.tail_fetched_at !== null &&
    active?.tail_fetched_at !== undefined &&
    now - active.tail_fetched_at >= 0 &&
    now - active.tail_fetched_at <= ttl;
  const stale = recent ? !tailFresh || Boolean(failed) : Boolean(failed);
  return {
    ok: true,
    bars: rows,
    meta: {
      provider: source.provider,
      feed: source.feed,
      currency: active?.currency ?? source.currency ?? "UNKNOWN",
      adjustment:
        (active?.adjustment as MarketAdjustment | null) ?? source.adjustment,
      received,
      invalidDropped,
      duplicatesDropped,
      lastFetchAt: active?.last_success_at ?? 0,
      stale,
      fetchedUpstream,
      warning,
      history: status,
    },
  };
}

export function loadHistoryBars(
  ctx: Context,
  options: LoadOptions,
): Promise<HistoryLoadOutcome> {
  const signature = `${sourceKey(options.source, options.symbol, options.interval)}|${options.from ?? ""}|${options.to ?? ""}|${options.limit}|${options.live ? 1 : 0}|${options.full ? 1 : 0}`;
  const pending = inflightLoads.get(signature);
  if (pending) return pending;
  const promise = runExclusive(
    sourceKey(options.source, options.symbol, options.interval),
    () => loadHistoryBarsInner({ ...options, ctx }),
  ).finally(() => {
    if (inflightLoads.get(signature) === promise) inflightLoads.delete(signature);
  });
  inflightLoads.set(signature, promise);
  return promise;
}

async function runBackfillChunk(
  ctx: Context,
  options: {
    source: HistorySource;
    symbol: string;
    interval: HistoryInterval;
    fetcher: HistoryFetcher;
    now?: number;
  },
): Promise<HistoryBackfillOutcome> {
  const { source, symbol, interval, fetcher } = options;
  const now = options.now ?? Date.now();
  let state = await readState(ctx, source, symbol, interval);
  if (!state || state.covered_to === null || state.covered_from === null) {
    return {
      ok: false,
      error: "unavailable",
      status: 503,
      reason: "history_state_missing",
    };
  }
  if (state.history_complete === 1) {
    const status = await buildHistoryStatus(ctx, source, symbol, interval, now);
    return {
      ok: true,
      status,
      fetchedUpstream: false,
      window: null,
      warning: null,
    };
  }
  const cursor = state.covered_from;
  if (cursor === null || cursor <= state.backfill_floor) {
    state.history_complete = 1;
    state.backfill_status = "complete";
    state.earliest_available =
      state.earliest_available ??
      (await barStats(ctx, source, symbol, interval)).earliest;
    state.updated_at = now;
    await saveState(ctx, source, symbol, interval, state);
    const status = await buildHistoryStatus(ctx, source, symbol, interval, now);
    return {
      ok: true,
      status,
      fetchedUpstream: false,
      window: null,
      warning: null,
    };
  }
  const span = CHUNK_SPAN_MS[interval];
  const windowFrom = Math.max(state.backfill_floor, cursor - span);
  const windowTo = cursor;
  const fetchContext: FetchContext = {
    ctx,
    source,
    symbol,
    interval,
    fetcher,
    now,
    state,
    context: "backfill",
    live: false,
  };
  const result = await fetchWindow(fetchContext, windowFrom, windowTo);
  if (!result.ok) return result;
  // fetchWindow already saved the state object in place.
  state = (await readState(ctx, source, symbol, interval)) ?? state;
  state.backfill_chunks += 1;
  state.updated_at = now;
  const stats = await barStats(ctx, source, symbol, interval);
  if (result.bars.length === 0) {
    state.history_complete = 1;
    state.backfill_status = "complete";
    state.backfill_floor = Math.min(state.backfill_floor, windowFrom);
    state.earliest_available =
      state.earliest_available ?? stats.earliest ?? cursor;
  } else if (
    result.truncatedAtStart &&
    result.bars[0]!.time > state.backfill_floor
  ) {
    // Provider capped this backfill window: keep the cursor at the first
    // delivered bar and continue with the next older window instead of
    // declaring history complete and leaving an invisible gap.
    state.backfill_status = "pending";
    state.earliest_available =
      state.earliest_available === null
        ? result.bars[0]!.time
        : Math.min(state.earliest_available, result.bars[0]!.time);
  } else if (windowFrom <= state.backfill_floor) {
    state.history_complete = 1;
    state.backfill_status = "complete";
    state.earliest_available =
      state.earliest_available === null
        ? result.bars[0]!.time
        : Math.min(state.earliest_available, result.bars[0]!.time);
  } else {
    state.backfill_status = "pending";
    state.earliest_available =
      state.earliest_available === null
        ? result.bars[0]!.time
        : Math.min(state.earliest_available, result.bars[0]!.time);
  }
  await saveState(ctx, source, symbol, interval, state);
  const status = await buildHistoryStatus(ctx, source, symbol, interval, now);
  return {
    ok: true,
    status,
    fetchedUpstream: true,
    window: {
      from: windowFrom,
      to: windowTo,
      bars: result.bars.length,
    },
    warning: null,
  };
}

async function backfillInner(
  ctx: Context,
  options: {
    source: HistorySource;
    symbol: string;
    interval: HistoryInterval;
    fetcher: HistoryFetcher;
    now?: number;
  },
): Promise<HistoryBackfillOutcome> {
  const { source, symbol, interval, fetcher } = options;
  const now = options.now ?? Date.now();
  let state = await readState(ctx, source, symbol, interval);
  if (!state || state.covered_to === null || state.covered_from === null) {
    const initial = await loadHistoryBarsInner({
      ctx,
      source,
      symbol,
      interval,
      from: null,
      to: null,
      limit: 500,
      fetcher,
      now,
    });
    if (!initial.ok) return initial;
    state = await readState(ctx, source, symbol, interval);
    if (!state) {
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "history_state_missing",
      };
    }
    if (state.history_complete !== 1) {
      const status = await buildHistoryStatus(ctx, source, symbol, interval, now);
      return {
        ok: true,
        status,
        fetchedUpstream: initial.meta.fetchedUpstream,
        window: null,
        warning: initial.meta.warning,
      };
    }
  }
  return runBackfillChunk(ctx, { source, symbol, interval, fetcher, now });
}

export function backfillHistory(
  ctx: Context,
  options: {
    source: HistorySource;
    symbol: string;
    interval: HistoryInterval;
    fetcher: HistoryFetcher;
    now?: number;
  },
): Promise<HistoryBackfillOutcome> {
  const key = sourceKey(options.source, options.symbol, options.interval);
  const pending = inflightBackfills.get(key);
  if (pending) return pending;
  const promise = runExclusive(key, () =>
    backfillInner(ctx, options),
  ).finally(() => {
    if (inflightBackfills.get(key) === promise) inflightBackfills.delete(key);
  });
  inflightBackfills.set(key, promise);
  return promise;
}

/** Persist bars for non-history intervals (intraday) as a best-effort audit trail. */
export async function persistIntradayBars(
  ctx: Context,
  source: HistorySource,
  symbol: string,
  interval: string,
  bars: readonly Bar[],
  now = Date.now(),
): Promise<void> {
  if (!/^[1-9]\d{0,3}$/.test(interval) || !bars.length) return;
  try {
    await writeBars(ctx, source, symbol, interval, bars, now);
  } catch {
    // Intraday persistence must never break live chart delivery.
  }
}

export { asHistoryInterval };
