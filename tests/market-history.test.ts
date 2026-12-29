import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { openDatabase, type Database } from "../apps/api/src/database";
import type { Context } from "../apps/api/src/context";
import {
  backfillHistory,
  buildHistoryStatus,
  loadHistoryBars,
  type HistoryFetchWindow,
  type HistoryFetcher,
  type HistoryInterval,
  type HistorySource,
} from "../apps/api/src/market/history";

const enabled = process.env.TAPEBELL_TEST_DB === "1";
const DAY = 86_400_000;
const LISTED = Date.UTC(1998, 0, 2);
const LAST_DAY = Date.UTC(2025, 0, 15);
const NOW = Date.UTC(2025, 0, 15, 12);
const CHUNK_SPAN = Math.round(5 * 365.25 * DAY);

let db: Database;

function makeContext(now = NOW, env: Record<string, string | undefined> = {}): Context {
  const url = new URL("http://127.0.0.1:8080/api/market/history?symbol=TEST");
  return {
    request: new Request(url),
    url,
    owner: "tester",
    db,
    env: { MARKET_HISTORY_TAIL_TTL_SEC: "60", ...env },
  } as Context;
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

function barsForWindow(window: HistoryFetchWindow): {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}[] {
  if (window.to < LISTED) return [];
  const start = Math.max(window.from, LISTED);
  const times = businessDays(start, Math.min(window.to, LAST_DAY));
  const bars = times.map((time, index) => {
    const base = 20 + ((time - LISTED) / DAY / 7) * 0.01 + (index % 7) * 0.01;
    const close = Number(base.toFixed(4));
    return {
      time,
      open: close,
      high: close + 0.5,
      low: Math.max(0.1, close - 0.5),
      close,
      volume: 1000 + index,
    };
  });
  return bars.slice(Math.max(0, bars.length - window.limit));
}

function makeFetcher(options: {
  emptyBefore?: number;
  gapSymbol?: boolean;
} = {}) {
  const calls: HistoryFetchWindow[] = [];
  let fail = false;
  let failStatus = 429;
  const fetcher: HistoryFetcher = async (window) => {
    calls.push(window);
    if (fail) {
      return {
        ok: false,
        error: failStatus === 429 ? "rate_limit" : "unavailable",
        status: failStatus,
        reason: failStatus === 429 ? "upstream_rate_limit" : "upstream_unavailable",
        ...(failStatus === 429 ? { retryAfterSec: 30 } : {}),
      };
    }
    if (options.gapSymbol && window.symbol === "HGAP") {
      const base = Math.max(window.from, LISTED);
      const bars = [
        { time: base, open: 10, high: 11, low: 9, close: 10, volume: 10 },
        { time: base + DAY, open: 10, high: 11, low: 9, close: 11, volume: 10 },
        { time: base + 25 * DAY, open: 11, high: 12, low: 10, close: 12, volume: 10 },
      ].filter((bar) => bar.time >= window.from && bar.time <= window.to);
      return {
        ok: true,
        bars,
        currency: "USD",
        adjustment: "split",
        received: bars.length,
        invalidDropped: 0,
        duplicatesDropped: 0,
      };
    }
    const bars = barsForWindow(window).filter(
      (bar) =>
        !(options.gapSymbol && window.symbol === "HGAP") &&
        bar.time >= Math.max(window.from, options.emptyBefore ?? 0),
    );
    return {
      ok: true,
      bars,
      currency: "USD",
      adjustment: window.provider === "alpaca" ? "split" : "unverified",
      received: bars.length,
      invalidDropped: 0,
      duplicatesDropped: 0,
    };
  };
  return {
    fetcher,
    calls,
    setFailure(next: boolean, status = 429) {
      fail = next;
      failStatus = status;
    },
  };
}

function source(
  over: Partial<HistorySource> = {},
): HistorySource {
  return {
    provider: "alpaca",
    feed: "alpaca:iex",
    currency: "USD",
    adjustment: "split",
    ...over,
  };
}

async function clean(): Promise<void> {
  await db.prepare("DELETE FROM market_bars").run();
  await db.prepare("DELETE FROM market_history_state").run();
  await db.prepare("DELETE FROM market_history_windows").run();
  await db.prepare("DELETE FROM market_history_gaps").run();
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

test("history integration setup requires TAPEBELL_TEST_DB=1", { skip: !enabled }, () => {
  assert.ok(db);
});

test(
  "initial load, DB reuse, live tail, stale refresh and no false freshness on failure",
  { skip: !enabled },
  async () => {
    await clean();
    const ctx = makeContext();
    const fake = makeFetcher();
    const src = source();
    const initial = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H1",
      interval: "D",
      from: null,
      to: null,
      limit: 500,
      fetcher: fake.fetcher,
      now: NOW,
    });
    assert.equal(initial.ok, true);
    if (!initial.ok) return;
    assert.ok(initial.bars.length > 100);
    assert.equal(initial.meta.fetchedUpstream, true);
    assert.equal(initial.meta.stale, false);
    assert.equal(fake.calls.length, 1);
    const lastFetchAt = initial.meta.lastFetchAt;

    // Same request inside TTL comes from PostgreSQL without upstream traffic.
    const cached = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H1",
      interval: "D",
      from: null,
      to: null,
      limit: 500,
      fetcher: fake.fetcher,
      now: NOW + 5_000,
    });
    assert.equal(cached.ok, true);
    if (!cached.ok) return;
    assert.equal(cached.meta.fetchedUpstream, false);
    assert.equal(cached.meta.stale, false);
    assert.equal(cached.meta.lastFetchAt, lastFetchAt);
    assert.equal(fake.calls.length, 1);
    assert.deepEqual(cached.bars, initial.bars);

    // Live poll refreshes only the recent tail, not the whole initial window.
    const live = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H1",
      interval: "D",
      from: null,
      to: null,
      limit: 500,
      live: true,
      fetcher: fake.fetcher,
      now: NOW + 6_000,
    });
    assert.equal(live.ok, true);
    assert.equal(fake.calls.length, 2);
    const liveWindow = fake.calls.at(-1)!;
    assert.ok(liveWindow.to - liveWindow.from <= 12 * DAY);
    assert.ok(liveWindow.to >= NOW + 6_000 - DAY);

    // After TTL the stale tail is refreshed; older stored range stays untouched.
    const staleNow = NOW + 70_000;
    const refreshed = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H1",
      interval: "D",
      from: null,
      to: null,
      limit: 500,
      fetcher: fake.fetcher,
      now: staleNow,
    });
    assert.equal(refreshed.ok, true);
    assert.equal(fake.calls.length, 3);
    const staleWindow = fake.calls.at(-1)!;
    assert.ok(staleWindow.to - staleWindow.from <= 12 * DAY);

    // Failed refresh may serve explicit stale cache, but never advances freshness.
    const beforeFailure = await buildHistoryStatus(ctx, src, "H1", "D", staleNow);
    const successAt = beforeFailure.freshness.lastSuccessAt;
    fake.setFailure(true, 429);
    const degraded = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H1",
      interval: "D",
      from: null,
      to: null,
      limit: 500,
      fetcher: fake.fetcher,
      now: staleNow + 70_000,
    });
    assert.equal(degraded.ok, true);
    if (!degraded.ok) return;
    assert.equal(degraded.meta.stale, true);
    assert.equal(degraded.meta.fetchedUpstream, false);
    assert.match(degraded.meta.warning ?? "", /rate_limit|upstream/i);
    assert.equal(degraded.meta.lastFetchAt, successAt);
    const afterFailure = await buildHistoryStatus(
      ctx,
      src,
      "H1",
      "D",
      staleNow + 70_000,
    );
    assert.equal(afterFailure.freshness.lastSuccessAt, successAt);
    assert.equal(afterFailure.stale, true);
    assert.ok(afterFailure.freshness.lastError);

    // Without cache, the same upstream failure is returned as an error.
    const failedEmpty = await loadHistoryBars(ctx, {
      source: src,
      symbol: "HFAIL",
      interval: "D",
      from: null,
      to: null,
      limit: 500,
      fetcher: fake.fetcher,
      now: NOW,
    });
    assert.equal(failedEmpty.ok, false);
    if (failedEmpty.ok) return;
    assert.equal(failedEmpty.status, 429);
    assert.equal(failedEmpty.error, "rate_limit");
  },
);

test(
  "explicit ranges fetch only missing sections and gaps stay source-aware",
  { skip: !enabled },
  async () => {
    await clean();
    const ctx = makeContext();
    const fake = makeFetcher();
    const src = source();
    const first = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H2",
      interval: "D",
      from: null,
      to: null,
      limit: 100,
      fetcher: fake.fetcher,
      now: NOW,
    });
    assert.equal(first.ok, true);
    assert.equal(fake.calls.length, 1);
    const from2020 = Date.UTC(2020, 0, 1);
    const to2020 = Date.UTC(2020, 11, 31);
    const range = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H2",
      interval: "D",
      from: from2020,
      to: to2020,
      limit: 300,
      fetcher: fake.fetcher,
      now: NOW,
    });
    assert.equal(range.ok, true);
    if (!range.ok) return;
    assert.ok(range.bars.length > 200);
    assert.ok(range.bars.every((bar) => bar.time >= from2020 && bar.time <= to2020));
    assert.equal(range.meta.fetchedUpstream, true);
    assert.equal(fake.calls.length, 2);
    // Repeated range request is served from the database.
    const rangeAgain = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H2",
      interval: "D",
      from: from2020,
      to: to2020,
      limit: 300,
      fetcher: fake.fetcher,
      now: NOW,
    });
    assert.equal(rangeAgain.ok, true);
    assert.equal(fake.calls.length, 2);

    // Gap detection is persisted and exposed as candidate gaps.
    const gapFetcher = makeFetcher({ gapSymbol: true });
    const gapLoad = await loadHistoryBars(ctx, {
      source: src,
      symbol: "HGAP",
      interval: "D",
      from: null,
      to: null,
      limit: 10,
      fetcher: gapFetcher.fetcher,
      now: NOW,
    });
    assert.equal(gapLoad.ok, true);
    if (!gapLoad.ok) return;
    assert.ok(gapLoad.meta.history.gaps.length >= 1);
    assert.equal(gapLoad.meta.history.gaps[0]?.kind, "candidate");
  },
);

test(
  "staged backfill loads full IPO history beyond 5000 bars without duplicates",
  { skip: !enabled },
  async () => {
    await clean();
    const ctx = makeContext();
    const fake = makeFetcher();
    const src = source();
    const initial = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H4",
      interval: "D",
      from: null,
      to: null,
      limit: 500,
      fetcher: fake.fetcher,
      now: NOW,
    });
    assert.equal(initial.ok, true);
    const callsAfterInitial = fake.calls.length;
    let steps = 0;
    let complete = false;
    let status = await buildHistoryStatus(ctx, src, "H4", "D", NOW);
    while (!complete && steps < 40) {
      const step = await backfillHistory(ctx, {
        source: src,
        symbol: "H4",
        interval: "D",
        fetcher: fake.fetcher,
        now: NOW,
      });
      assert.equal(step.ok, true);
      if (!step.ok) return;
      status = step.status;
      complete = status.historyComplete;
      steps += 1;
      if (step.window) {
        assert.ok(step.window.to - step.window.from <= CHUNK_SPAN);
      }
    }
    assert.equal(complete, true);
    assert.ok(steps >= 3, `expected staged chunks, got ${steps}`);
    assert.equal(status.backfill.status, "complete");
    assert.ok(status.barCount > 5000, `only ${status.barCount} bars`);
    assert.ok((status.earliestBar ?? Date.now()) <= Date.UTC(1998, 0, 3));
    assert.ok(fake.calls.length > callsAfterInitial);
    for (const window of fake.calls) {
      assert.ok(window.to - window.from <= CHUNK_SPAN + 1);
    }

    const count = await db
      .prepare(
        "SELECT COUNT(*)::int AS count, COUNT(DISTINCT time)::int AS unique_times FROM market_bars WHERE provider=? AND feed=? AND adjustment=? AND symbol=? AND interval=?",
      )
      .bind(src.provider, src.feed, src.adjustment, "H4", "D")
      .first<{ count: number; unique_times: number }>();
    assert.equal(count?.count, count?.unique_times);
    assert.equal(count?.count, status.barCount);

    const full = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H4",
      interval: "D",
      from: null,
      to: null,
      limit: 500,
      full: true,
      fetcher: fake.fetcher,
      now: NOW,
    });
    assert.equal(full.ok, true);
    if (!full.ok) return;
    assert.equal(full.bars.length, status.barCount);
    const callsAfterFull = fake.calls.length;
    const oldRange = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H4",
      interval: "D",
      from: Date.UTC(1999, 0, 1),
      to: Date.UTC(1999, 11, 31),
      limit: 400,
      fetcher: fake.fetcher,
      now: NOW,
    });
    assert.equal(oldRange.ok, true);
    if (oldRange.ok) assert.ok(oldRange.bars.length > 200);
    assert.equal(fake.calls.length, callsAfterFull);

    const repeatedBackfill = await backfillHistory(ctx, {
      source: src,
      symbol: "H4",
      interval: "D",
      fetcher: fake.fetcher,
      now: NOW + 1_000,
    });
    assert.equal(repeatedBackfill.ok, true);
    if (!repeatedBackfill.ok) return;
    assert.equal(repeatedBackfill.fetchedUpstream, false);
    assert.equal(fake.calls.length, callsAfterFull);
  },
);

test(
  "parallel identical requests coalesce and backfill honours rate limits",
  { skip: !enabled },
  async () => {
    await clean();
    const ctx = makeContext();
    const fake = makeFetcher();
    const src = source();
    const [a, b] = await Promise.all([
      loadHistoryBars(ctx, {
        source: src,
        symbol: "H5",
        interval: "D",
        from: null,
        to: null,
        limit: 200,
        fetcher: fake.fetcher,
        now: NOW,
      }),
      loadHistoryBars(ctx, {
        source: src,
        symbol: "H5",
        interval: "D",
        from: null,
        to: null,
        limit: 200,
        fetcher: fake.fetcher,
        now: NOW,
      }),
    ]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(fake.calls.length, 1);

    const initial = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H6",
      interval: "D",
      from: null,
      to: null,
      limit: 200,
      fetcher: fake.fetcher,
      now: NOW,
    });
    assert.equal(initial.ok, true);
    if (!initial.ok) return;
    const successAt = initial.meta.lastFetchAt;
    const callsBefore = fake.calls.length;
    fake.setFailure(true, 429);
    const limited = await backfillHistory(ctx, {
      source: src,
      symbol: "H6",
      interval: "D",
      fetcher: fake.fetcher,
      now: NOW + 1_000,
    });
    assert.equal(limited.ok, false);
    if (limited.ok) return;
    assert.equal(limited.status, 429);
    assert.equal(limited.error, "rate_limit");
    const afterLimit = await buildHistoryStatus(ctx, src, "H6", "D", NOW + 1_000);
    assert.equal(afterLimit.backfill.status, "error");
    assert.equal(afterLimit.freshness.lastSuccessAt, successAt);
    assert.ok(afterLimit.freshness.lastError);

    fake.setFailure(false);
    const retry = await backfillHistory(ctx, {
      source: src,
      symbol: "H6",
      interval: "D",
      fetcher: fake.fetcher,
      now: NOW + 2_000,
    });
    assert.equal(retry.ok, true);
    if (!retry.ok) return;
    assert.equal(retry.fetchedUpstream, true);
    assert.ok(fake.calls.length > callsBefore);
    const afterRetry = await buildHistoryStatus(ctx, src, "H6", "D", NOW + 2_000);
    assert.equal(afterRetry.freshness.lastError, null);
    assert.notEqual(afterRetry.freshness.lastSuccessAt, successAt);
  },
);

test(
  "cache identity separates feed, adjustment and interval",
  { skip: !enabled },
  async () => {
    await clean();
    const ctx = makeContext();
    const fake = makeFetcher();
    const base = source();
    const variants: HistorySource[] = [
      base,
      { ...base, feed: "alpaca:sip" },
      { ...base, adjustment: "raw" },
      { ...base, provider: "yfinance", feed: "yfinance", adjustment: "unverified" },
    ];
    let expectedCalls = 0;
    for (const variant of variants) {
      const result = await loadHistoryBars(ctx, {
        source: variant,
        symbol: "H7",
        interval: "D",
        from: null,
        to: null,
        limit: 120,
        fetcher: fake.fetcher,
        now: NOW,
      });
      assert.equal(result.ok, true);
      expectedCalls += 1;
      assert.equal(fake.calls.length, expectedCalls);
    }
    const weekly = await loadHistoryBars(ctx, {
      source: base,
      symbol: "H7",
      interval: "W",
      from: null,
      to: null,
      limit: 60,
      fetcher: fake.fetcher,
      now: NOW,
    });
    assert.equal(weekly.ok, true);
    expectedCalls += 1;
    assert.equal(fake.calls.length, expectedCalls);

    // Re-reading the first variant is still a DB hit.
    const cached = await loadHistoryBars(ctx, {
      source: base,
      symbol: "H7",
      interval: "D",
      from: null,
      to: null,
      limit: 120,
      fetcher: fake.fetcher,
      now: NOW + 1_000,
    });
    assert.equal(cached.ok, true);
    assert.equal(fake.calls.length, expectedCalls);
    const states = await db
      .prepare(
        "SELECT COUNT(*)::int AS count FROM market_history_state WHERE symbol=?",
      )
      .bind("H7")
      .first<{ count: number }>();
    assert.equal(states?.count, variants.length + 1);
  },
);

test(
  "weekly history backfill also respects interval identity",
  { skip: !enabled },
  async () => {
    await clean();
    const ctx = makeContext();
    const fake = makeFetcher();
    const src = source();
    const load = await loadHistoryBars(ctx, {
      source: src,
      symbol: "H8",
      interval: "W",
      from: Date.UTC(2020, 0, 1),
      to: Date.UTC(2020, 11, 31),
      limit: 100,
      fetcher: fake.fetcher,
      now: NOW,
    });
    assert.equal(load.ok, true);
    if (!load.ok) return;
    assert.equal(fake.calls.at(-1)?.interval, "W");
    assert.equal(load.bars.length, 100);
    const status = await buildHistoryStatus(
      ctx,
      src,
      "H8",
      "W" as HistoryInterval,
      NOW,
    );
    assert.equal(status.interval, "W");
    assert.ok(status.barCount > load.bars.length);
  },
);

test(
  "provider-capped window keeps coverage at first delivered bar and backfills without skipping",
  { skip: !enabled },
  async () => {
    await clean();
    const ctx = makeContext();
    const src = source();
    const from = Date.UTC(2020, 0, 1);
    const to = Date.UTC(2024, 0, 1);
    const linearBars = (
      window: HistoryFetchWindow,
      startRatio: number,
      count: number,
    ) => {
      const start = Math.floor(
        window.from + (window.to - window.from) * startRatio,
      );
      const bars = Array.from({ length: count }, (_, index) => {
        const time = Math.round(
          start + ((window.to - start) * index) / Math.max(1, count - 1),
        );
        return {
          time,
          open: 10 + index * 0.001,
          high: 10.5 + index * 0.001,
          low: 9.5 + index * 0.001,
          close: 10.1 + index * 0.001,
          volume: 100,
        };
      });
      return { start, bars };
    };
    const calls: HistoryFetchWindow[] = [];
    const firstFetcher: HistoryFetcher = async (window) => {
      calls.push(window);
      const { bars } = linearBars(window, 0.12, 5000);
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
    const first = await loadHistoryBars(ctx, {
      source: src,
      symbol: "HCAP",
      interval: "D",
      from,
      to,
      limit: 5000,
      fetcher: firstFetcher,
      now: NOW,
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    const firstBarTime = first.bars[0]!.time;
    assert.ok(firstBarTime > from, "synthetic provider cap must omit older bars");
    assert.equal(first.bars.length, 5000);
    assert.equal(first.meta.history.coverage.from, firstBarTime);
    assert.equal(first.meta.fetchedUpstream, true);
    assert.equal(calls.at(-1)?.limit, 5000);

    // Backfill must start exactly at the first delivered bar (no skipped gap).
    const cappedFetcher: HistoryFetcher = async (window) => {
      calls.push(window);
      const { bars } = linearBars(window, 0.12, 5000);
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
    const second = await backfillHistory(ctx, {
      source: src,
      symbol: "HCAP",
      interval: "D",
      fetcher: cappedFetcher,
      now: NOW,
    });
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.window?.to, firstBarTime);
    assert.equal(second.status.historyComplete, false);
    assert.equal(second.status.backfill.status, "pending");
    const secondFirst = second.status.coverage.from;
    assert.ok(secondFirst !== null && secondFirst < firstBarTime);

    const thirdCalls: HistoryFetchWindow[] = [];
    const emptyOlder: HistoryFetcher = async (window) => {
      thirdCalls.push(window);
      return {
        ok: true,
        bars: [],
        currency: "USD",
        adjustment: "split",
        received: 0,
        invalidDropped: 0,
        duplicatesDropped: 0,
      };
    };
    const third = await backfillHistory(ctx, {
      source: src,
      symbol: "HCAP",
      interval: "D",
      fetcher: emptyOlder,
      now: NOW,
    });
    assert.equal(third.ok, true);
    if (!third.ok) return;
    assert.equal(thirdCalls[0]?.to, secondFirst);
    assert.equal(third.status.historyComplete, true);

    const distinct = await db
      .prepare(
        "SELECT COUNT(*)::int AS count, COUNT(DISTINCT time)::int AS unique_times FROM market_bars WHERE symbol=? AND interval=?",
      )
      .bind("HCAP", "D")
      .first<{ count: number; unique_times: number }>();
    assert.equal(distinct?.count, distinct?.unique_times);
    assert.ok((distinct?.count ?? 0) > 5000);
  },
);
