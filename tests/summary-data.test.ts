import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { openDatabase, type Database } from "../apps/api/src/database";
import type { Context } from "../apps/api/src/context";
import { fetchPortfolioPerformance } from "../apps/api/src/insights/market";
import { summaryData as summaryDataDirect } from "../apps/api/src/finance/analytics";
import { utcDayStartSec as dayStart } from "../apps/api/src/finance/shared";

const enabled = process.env.TAPEBELL_TEST_DB === "1";
let db: Database;
const OWNER = "summary-tester";

before(async () => {
  if (!enabled) return;
  db = await openDatabase();
});

after(async () => {
  if (!enabled) return;
  await cleanup();
  await db.close();
});

async function cleanup() {
  for (const table of [
    "bookings",
    "portfolios",
    "finance_valuations",
  ]) {
    await db.prepare(`DELETE FROM ${table} WHERE owner=?`).bind(OWNER).run();
  }
  await db.prepare("DELETE FROM profiles WHERE owner=?").bind(OWNER).run();
}

async function seedOwner() {
  await db
    .prepare(
      "INSERT INTO profiles(owner, revision, document) VALUES(?,?,?) ON CONFLICT(owner) DO NOTHING",
    )
    .bind(OWNER, 1, JSON.stringify({ currency: "EUR" }))
    .run();
}

function baseContext(env: Record<string, string | undefined> = {}): Context {
  const url = new URL("http://127.0.0.1:8080/api/finance/summary");
  return {
    request: new Request(url),
    url,
    owner: OWNER,
    db,
    env,
  } as Context;
}

test(
  "summaryData never keeps an old valuation after all bookings were removed",
  { skip: !enabled },
  async () => {
    await cleanup();
    await seedOwner();
    const first = await summaryDataDirect(baseContext()) as {portfolioCount:number;hasBookings:boolean};
    assert.equal(first.portfolioCount, 0);
    assert.equal(first.hasBookings, false);
    const today = dayStart(Math.floor(Date.now() / 1000));
    await db
      .prepare(
        "INSERT INTO portfolios(owner, id, name, currency) VALUES(?,?,?,?)",
      )
      .bind(OWNER, "p1", "Test", "EUR")
      .run();
    await db
      .prepare(
        "INSERT INTO finance_valuations(owner, as_of, currency, value, recorded_at) VALUES(?,?,?,?,?)",
      )
      .bind(OWNER, today - 86_400, "EUR", "1234.56", today)
      .run();
    const summary = (await summaryDataDirect(baseContext())) as {
      portfolioCount: number;
      hasBookings: boolean;
      value: number | null;
      day: number | null;
      notes: string[];
    };
    assert.equal(summary.portfolioCount, 1);
    assert.equal(summary.hasBookings, false);
    assert.equal(summary.value, null);
    assert.equal(summary.day, null);
    assert.ok(summary.notes.some((note) => note.includes("Keine Buchungen")));
  },
);

test(
  "summaryData labels day as prior-valuation difference including cash flows",
  { skip: !enabled },
  async () => {
    await cleanup();
    await seedOwner();
    const now = Math.floor(Date.now() / 1000);
    const today = dayStart(now);
    await db
      .prepare(
        "INSERT INTO portfolios(owner, id, name, currency) VALUES(?,?,?,?)",
      )
      .bind(OWNER, "p1", "Test", "EUR")
      .run();
    await db
      .prepare(
        "INSERT INTO bookings(owner, portfolio, id, source, kind, instrument, quantity, amount, currency, fee, booked_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        OWNER,
        "p1",
        "b1",
        "manual",
        "deposit",
        null,
        null,
        "1000",
        "EUR",
        "0",
        today - 5 * 86_400,
      )
      .run();
    await db
      .prepare(
        "INSERT INTO bookings(owner, portfolio, id, source, kind, instrument, quantity, amount, currency, fee, booked_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        OWNER,
        "p1",
        "b2",
        "manual",
        "buy",
        "TEST",
        "10",
        "100",
        "EUR",
        "0",
        today - 4 * 86_400,
      )
      .run();
    await db
      .prepare(
        "INSERT INTO finance_valuations(owner, as_of, currency, value, recorded_at) VALUES(?,?,?,?,?)",
      )
      .bind(OWNER, today - 86_400, "EUR", "800.00", today)
      .run();
    const ctx = baseContext();
    ctx.readInternal = async (target) => {
      if (target.pathname === "/api/market/quote") {
        const symbol = target.searchParams.get("symbol") ?? "TEST";
        return Response.json({
          symbol,
          bid: 9.9,
          ask: 10.1,
          price: 10,
          time: Date.now(),
          feed: "alpaca:iex",
          delayed: false,
          currency: "EUR",
        });
      }
      return new Response(null, { status: 404 });
    };
    const summary = (await summaryDataDirect(ctx)) as {
      value: number | null;
      day: number | null;
      dayBaseAsOf: number | null;
      dayBaseValue: number | null;
      dayIncludesCashflows: boolean;
      currency: string;
    };
    // Cash 900 + position 100 = 1000; previous stored valuation 800.
    assert.equal(summary.currency, "EUR");
    assert.equal(summary.value, 1000);
    assert.equal(summary.dayBaseValue, 800);
    assert.equal(summary.dayBaseAsOf, today - 86_400);
    assert.equal(summary.day, 200);
    assert.equal(summary.dayIncludesCashflows, true);
  },
);

test(
  "performance is labelled as value development and hides a foreign-currency benchmark",
  { skip: !enabled },
  async () => {
    await cleanup();
    await seedOwner();
    const now = Math.floor(Date.now() / 1000);
    const today = dayStart(now);
    await db
      .prepare(
        "INSERT INTO portfolios(owner, id, name, currency) VALUES(?,?,?,?)",
      )
      .bind(OWNER, "p1", "Test", "EUR")
      .run();
    await db
      .prepare(
        "INSERT INTO finance_valuations(owner, as_of, currency, value, recorded_at) VALUES(?,?,?,?,?)",
      )
      .bind(OWNER, today - 3 * 86_400, "EUR", "1000", today)
      .run();
    await db
      .prepare(
        "INSERT INTO finance_valuations(owner, as_of, currency, value, recorded_at) VALUES(?,?,?,?,?)",
      )
      .bind(OWNER, today - 2 * 86_400, "EUR", "1050", today)
      .run();
    await db
      .prepare(
        "INSERT INTO finance_valuations(owner, as_of, currency, value, recorded_at) VALUES(?,?,?,?,?)",
      )
      .bind(OWNER, today - 86_400, "EUR", "1100", today)
      .run();
    const makeCtx = (benchmarkCurrency: string): Context => {
      const ctx = baseContext();
      const start = Date.UTC(new Date().getUTCFullYear(), 0, 1, 15, 0);
      // The middle valuation day (today - 2 days) deliberately has no bar:
      // no previous-day close may be carried forward as a flat point.
      const bars = [
        { time: start, open: 100, high: 100, low: 100, close: 100, volume: 1 },
        {
          time: (today - 3 * 86_400) * 1000 + 15 * 3_600_000,
          open: 102,
          high: 102,
          low: 102,
          close: 102,
          volume: 1,
        },
        {
          time: (today - 86_400) * 1000 + 15 * 3_600_000,
          open: 110,
          high: 110,
          low: 110,
          close: 110,
          volume: 1,
        },
      ];
      ctx.readInternal = async (target) => {
        if (target.pathname === "/api/market/bars") {
          return Response.json({
            symbol: target.searchParams.get("symbol") ?? "SPY",
            feed: "test",
            currency: benchmarkCurrency,
            delayed: false,
            bars,
          });
        }
        return new Response(null, { status: 404 });
      };
      return ctx;
    };
    const foreign = await fetchPortfolioPerformance(
      makeCtx("USD"),
      "YTD",
      "SPY",
      "EUR",
    );
    assert.equal(foreign.available, true);
    assert.equal(foreign.benchmarkComparable, false);
    assert.equal(foreign.benchmarkCurrency, "USD");
    assert.ok(foreign.benchmarkNote?.includes("USD"));
    assert.ok(foreign.benchmarkNote?.includes("EUR"));
    assert.ok(foreign.series.every((point) => point.benchmark === null));
    assert.match(foreign.method ?? "", /keine Rendite/);
    assert.match(foreign.method ?? "", /Zahlungsflüsse/);

    const same = await fetchPortfolioPerformance(
      makeCtx("EUR"),
      "YTD",
      "SPY",
      "EUR",
    );
    assert.equal(same.available, true);
    assert.equal(same.benchmarkComparable, true);
    // The first valuation day has an exact benchmark bar (0 % base).
    assert.equal(same.series[0]?.benchmark, 0);
    // The middle valuation day has no benchmark bar: null, never a carried
    // forward previous close (which would appear as a flat/0 % move).
    assert.equal(same.series[1]?.benchmark, null);
    assert.ok(
      same.series[2]?.benchmark !== null &&
        same.series[2]!.benchmark! > 0,
    );
  },
);
