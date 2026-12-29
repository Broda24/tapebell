import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { openDatabase, type Database } from "../apps/api/src/database";
import type { Context } from "../apps/api/src/context";
import {
  loadHistoryBars,
  type HistoryFetchWindow,
  type HistoryFetcher,
  type HistorySource,
} from "../apps/api/src/market/history";

const enabled = process.env.TAPEBELL_TEST_DB === "1";
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 29, 12);
let db: Database;

function source(): HistorySource {
  return {
    provider: "alpaca",
    feed: "alpaca:iex",
    currency: "USD",
    adjustment: "split",
  };
}

function makeContext(env: Record<string, string | undefined> = {}): Context {
  const url = new URL("http://127.0.0.1:8080/api/market/bars?symbol=FULL");
  return {
    request: new Request(url),
    url,
    owner: "history-full-tester",
    db,
    env: { MARKET_HISTORY_TAIL_TTL_SEC: "60", ...env },
  } as Context;
}

async function clean(): Promise<void> {
  await db.prepare("DELETE FROM market_bars").run();
  await db.prepare("DELETE FROM market_history_state").run();
  await db.prepare("DELETE FROM market_history_windows").run();
  await db.prepare("DELETE FROM market_history_gaps").run();
}

function businessDays(from: number, to: number): number[] {
  const result: number[] = [];
  let cursor = Math.ceil(from / DAY) * DAY;
  const end = Math.floor(to / DAY) * DAY;
  for (; cursor <= end; cursor += DAY) {
    const day = new Date(cursor).getUTCDay();
    if (day === 0 || day === 6) continue;
    result.push(cursor + 21 * 3_600_000);
    if (result.length >= 10_000) break;
  }
  return result;
}

before(async () => {
  if (!enabled) return;
  db = await openDatabase();
});

after(async () => {
  if (!enabled) return;
  await clean();
  await db.close();
});

test(
  "full=1 reads stored history without extra fan-out and bounds an initial fetch",
  { skip: !enabled },
  async () => {
    await clean();
    const times = businessDays(Date.UTC(2019, 0, 2), NOW);
    const allBars = times.map((time, index) => ({
      time,
      open: 10 + index * 0.001,
      high: 10.5 + index * 0.001,
      low: 9.5 + index * 0.001,
      close: 10.1 + index * 0.001,
      volume: 100,
    }));
    const calls: HistoryFetchWindow[] = [];
    const fetcher: HistoryFetcher = async (window) => {
      calls.push(window);
      const bars = allBars
        .filter((bar) => bar.time >= window.from && bar.time <= window.to)
        .slice(-window.limit);
      return {
        ok: true,
        bars,
        currency: "USD",
        adjustment: "split",
        received: bars.length,
        invalidDropped: 0,
        duplicatesDropped: 0,
      };
    };
    const ctx = makeContext();
    const seeded = await loadHistoryBars(ctx, {
      source: source(),
      symbol: "FULL",
      interval: "D",
      from: Date.UTC(2019, 0, 2),
      to: NOW,
      limit: 5000,
      fetcher,
      now: NOW,
    });
    assert.equal(seeded.ok, true);
    if (!seeded.ok) return;
    assert.equal(seeded.bars.length, allBars.length);
    const callsBeforeFull = calls.length;
    const result = await loadHistoryBars(ctx, {
      source: source(),
      symbol: "FULL",
      interval: "D",
      from: null,
      to: null,
      limit: 500,
      full: true,
      fetcher,
      now: NOW + 1_000,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.bars.length, allBars.length);
    assert.equal(calls.length, callsBeforeFull, "stored history needs no upstream calls");
    assert.equal(result.meta.history.limits?.fullRequested, true);
    assert.equal(result.meta.history.limits?.requestedLimit, null);
    assert.equal(result.meta.history.limits?.returnedBars, allBars.length);
    assert.equal(result.meta.history.limits?.historyComplete, false);
    assert.match(result.meta.warning ?? "", /Historie/);

    // Without stored bars, full=1 uses one bounded initial chunk, never 17.
    const initialCalls: HistoryFetchWindow[] = [];
    const initialFetcher: HistoryFetcher = async (window) => {
      initialCalls.push(window);
      const bars = allBars
        .filter((bar) => bar.time >= window.from && bar.time <= window.to)
        .slice(-window.limit);
      return {
        ok: true,
        bars,
        currency: "USD",
        adjustment: "split",
        received: bars.length,
        invalidDropped: 0,
        duplicatesDropped: 0,
      };
    };
    const initial = await loadHistoryBars(ctx, {
      source: source(),
      symbol: "FULLNEW",
      interval: "D",
      from: null,
      to: null,
      limit: 500,
      full: true,
      fetcher: initialFetcher,
      now: NOW,
    });
    assert.equal(initial.ok, true);
    if (!initial.ok) return;
    assert.ok(initialCalls.length <= 1, `calls ${initialCalls.length}`);
    assert.ok(initial.bars.length < allBars.length);
    assert.equal(initial.bars.length, initial.meta.history.limits?.returnedBars);
    assert.equal(initial.meta.history.limits?.fullRequested, true);
    assert.equal(initial.meta.history.limits?.returnedBars, initial.bars.length);
    assert.equal(initial.meta.history.limits?.historyComplete, false);
    assert.match(initial.meta.warning ?? "", /Historie/);
  },
);

test(
  "full=1 reports provider-capped and incomplete history honestly",
  { skip: !enabled },
  async () => {
    await clean();
    const fetcher: HistoryFetcher = async (window) => {
      const start = window.from;
      const points = 5000;
      const bars = Array.from({ length: points }, (_, index) => {
        const time = Math.round(
          start + ((window.to - start) * index) / Math.max(1, points - 1),
        );
        return {
          time,
          open: 10,
          high: 11,
          low: 9,
          close: 10.5,
          volume: 100,
        };
      });
      return {
        ok: true,
        bars,
        currency: "USD",
        adjustment: "split",
        received: bars.length,
        invalidDropped: 0,
        duplicatesDropped: 0,
      };
    };
    const result = await loadHistoryBars(
      makeContext({ MARKET_HISTORY_FULL_BACKFILL_CHUNKS: "0" }),
      {
        source: source(),
        symbol: "FULL",
        interval: "D",
        from: null,
        to: null,
        limit: 500,
        full: true,
        fetcher,
        now: NOW,
      },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.bars.length, 5000);
    assert.equal(result.meta.history.limits?.fullRequested, true);
    assert.equal(result.meta.history.limits?.requestedLimit, null);
    assert.equal(result.meta.history.limits?.returnedBars, 5000);
    assert.equal(result.meta.history.limits?.historyComplete, false);
    assert.equal(result.meta.history.historyComplete, false);
    assert.equal(result.meta.history.backfill.status, "pending");
    assert.ok(result.meta.history.backfill.nextFrom !== null);
    assert.match(result.meta.warning ?? "", /Historie/);
  },
);
