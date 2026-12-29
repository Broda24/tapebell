import assert from "node:assert/strict";
import test from "node:test";
import { watchSummary, watchTargets } from "../apps/web/src/insights/dashboardView";
import type { WatchlistRow } from "../apps/web/src/insights/types";

test("D00: source, delay, time and currency must agree independently", () => {
  const us = { symbol: "AAPL", price: 180, currency: "USD", time: 100, source: "A", delayed: false } as WatchlistRow;
  const de = { ...us, symbol: "SAP.DE", currency: "EUR", source: "B", time: 120 };
  const symbols = [us.symbol, de.symbol];
  for (const order of [symbols, [...symbols].reverse()]) {
    for (const quotes of [[us, de], [us], [de], []]) {
      assert.deepEqual(watchSummary(watchTargets(order, quotes)), {currency:null, common:null});
    }
  }
  const same = {...us, symbol: de.symbol};
  const summary = (row: WatchlistRow) => watchSummary(watchTargets(symbols, [us, row]));
  assert.deepEqual(summary(same), {currency:"USD", common:us});
  assert.equal(summary({...same, currency:null}).currency, null);
  for (const change of [{time:120}, {source:"B"}, {delayed:true}, {feed:"sip"}]) {
    assert.deepEqual(summary({...same,...change}), {currency:"USD", common:null});
  }
});
