import assert from "node:assert/strict";
import test from "node:test";
import {
  applyHandoffMark, chartFeedLabel, compareHandoffSource, consumeChartHandoff,
  handoffMatches, INSIGHTS_HANDOFF_KEY,
} from "../apps/web/src/market/handoff";

test("D00: watchlist and earnings arrive once, without a success diagnostic", () => {
  assert.equal(chartFeedLabel("alpaca:iex"), "Alpaca (IEX)");
  for (const feed of ["alpaca:iex", null]) {
    const items = new Map([[INSIGHTS_HANDOFF_KEY, JSON.stringify({
      symbol: "aapl", interval: "D", feed, markTime: 1700000000000,
    })]]);
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
      getItem: (key: string) => items.get(key) ?? null,
      removeItem: (key: string) => items.delete(key),
    } });
    const arrival = consumeChartHandoff()!;
    assert.equal(consumeChartHandoff(), null);
    assert.deepEqual(arrival.warnings, []);
    const handoff = arrival.handoff!;
    assert.ok(handoffMatches(handoff, "AAPL", "1D"));
    assert.ok(!handoffMatches(handoff, "MSFT", "D"));
    assert.ok(!handoffMatches(handoff, "AAPL", "W"));
    assert.deepEqual(compareHandoffSource(handoff, {
      known: true, provider: "alpaca", feed: "alpaca:iex", replacement: false,
    }).notes, []);
    const mismatch = compareHandoffSource(handoff, {
      known: true, provider: "yfinance", feed: "yfinance-replacement", replacement: true,
    });
    assert.equal(mismatch.diverges, Boolean(feed));
    assert.doesNotMatch(mismatch.notes.join(), /alpaca:|yfinance-replacement/);
    const marks: unknown[] = [];
    assert.ok(applyHandoffMark({ marks: {
      supported: true, defineGroup() {}, add: ({time}: {time: number}) => marks.push(time),
    }} as never, handoff));
    assert.deepEqual(marks, [1700000000000]);
    items.set(INSIGHTS_HANDOFF_KEY, '{"symbol":""}');
    assert.equal(consumeChartHandoff()?.status, "invalid");
    Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});
