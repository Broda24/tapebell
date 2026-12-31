import assert from "node:assert/strict";
import test from "node:test";
import type { Context } from "../apps/api/src/context";
import { buildMarketOverview } from "../apps/api/src/insights/service";
import type { DailyBar } from "../apps/api/src/insights/types";
import type { MarketData } from "../apps/web/src/insights/types";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 29, 22);
const makeBar = (time: number, close: number): DailyBar => ({
  time, open: close, high: close, low: close, close, volume: 200_000,
});
const bars: DailyBar[] = [];
for (let time = NOW - 1.5 * DAY; bars.length < 23; time -= DAY) {
  const day = new Date(time).getUTCDay();
  if (day > 0 && day < 6) bars.unshift(makeBar(time, 135 - bars.length));
}
const latest = bars.at(-1)!;
const previous = bars.at(-2)!;
const staleTime = bars.at(-7)!.time;

function context(quote: { price: number; time: number | null; previousClose?: number }, history = bars): Context {
  const url = new URL("https://tapebell.test/api/insights/market");
  return {
    url, request: new Request(url), owner: "fixture", db: {} as Context["db"],
    env: { INSIGHTS_UNIVERSE: "TEST", INSIGHTS_INDEX_SYMBOLS: "TEST", INSIGHTS_BENCHMARK: "TEST" },
    readInternal: async (target) => new URL(target, url).pathname.endsWith("/quote")
      ? Response.json({ ...quote, currency: "USD", delayed: true })
      : Response.json({ bars: history }),
  };
}

async function overview(ctx: Context, period: MarketData["period"]) {
  const result = await buildMarketOverview(ctx, { watchlist: [], market: "USA", period });
  const { indices, sectors } = result as unknown as MarketData;
  return { index: indices[0]!, cell: sectors[0]!.cells[0]! };
}

const gain = (price: number, base: number) => ((price - base) / base) * 100;
function assertPercent(value: number | null, expected: number, label: string) {
  assert.ok(value !== null && Math.abs(value - expected) < 1e-10, `${label}: ${value} statt ${expected}`);
}

test("D08: older quotes never override the newest bar in 1W, 1M or 1D", async t => {
  t.mock.method(Date, "now", () => NOW);
  const ctx = context({ price: 129, time: staleTime, previousClose: 128 });
  for (const [period, base] of [["1W", 130], ["1M", 114], ["1D", 134]] as const) {
    const { index, cell } = await overview(ctx, period);
    assertPercent(cell.changePercent, gain(135, base), period);
    assertPercent(index.periodChangePercent, gain(135, base), period);
    assertPercent(cell.dailyChangePercent, gain(135, 134), `${period} daily`);
    for (const point of [index, cell]) {
      assert.equal(point.price, 135);
      assert.equal(point.time, latest.time);
      assert.match(point.source ?? "", /Tagesbar/);
      assert.equal(point.currency, "USD");
    }
  }
});

test("D08: quotes from the same or a later exchange session keep their price and correct base", async t => {
  t.mock.method(Date, "now", () => NOW);
  const duplicate = makeBar(latest.time - 60_000, 133);
  // 00:30 UTC is still the latest bar's trading day in New York.
  for (const [time, bases] of [
    [Date.UTC(2026, 11, 29, 0, 30), [134, 130, 114]],
    [Date.UTC(2026, 11, 29, 15), [135, 131, 115]],
  ] as const) {
    for (const [i, period] of (["1D", "1W", "1M"] as const).entries()) {
      const { cell, index } = await overview(
        context({ price: 140, time }, [...bars, duplicate]), period,
      );
      assert.equal(cell.price, 140);
      assert.equal(cell.time, time);
      assert.equal(cell.delayed, true);
      assertPercent(cell.changePercent, gain(140, bases[i]!), period);
      assertPercent(index.periodChangePercent, gain(140, bases[i]!), period);
    }
  }
  const { cell } = await overview(context({ price: 140, time: NOW, previousClose: 132 }, [latest]), "1D");
  assertPercent(cell.changePercent, gain(140, 132), "provider previous close");
});

test("D08: unavailable comparison bases stay unknown", async t => {
  t.mock.method(Date, "now", () => NOW);
  const ctx = context({ price: 129, time: null }, [latest]);
  const { cell } = await overview(ctx, "1D");
  assert.equal(cell.price, 135);
  assert.equal(cell.changePercent, null);
  assert.equal((await overview(ctx, "1W")).cell.changePercent, null);
  const newer = (await overview(context({ price: 139, time: NOW }, [previous]), "1D")).cell;
  assert.equal(newer.price, 139);
  assertPercent(newer.changePercent, gain(139, previous.close), "newer quote with only one bar");
});
