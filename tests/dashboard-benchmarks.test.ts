import assert from "node:assert/strict";
import test from "node:test";
import { benchmarkInfo } from "../apps/web/src/insights/dashboardView";
import type { IndexQuote } from "../apps/web/src/insights/types";

test("D00: ETF prices are distinct from index points even for missing quotes", () => {
  for (const [symbol, name, label, unit] of [
    ["SPY", "S&P 500 (SPY)", "SPY · S&P 500 ETF", "USD"],
    ["QQQ", "Nasdaq 100 (QQQ)", "QQQ · Nasdaq 100 ETF", "USD"],
    ["^GSPC", "S&P 500", "^GSPC · S&P 500", "Punkte"],
    ["ABC", "Benchmark (Class A)", "ABC · Benchmark (Class A)", "USD"],
    ["XYZ", "XYZ", "XYZ", "USD"],
  ]) {
    for (const price of [null, 100]) {
      const quote = { symbol, label: name, currency: "USD", price } as IndexQuote;
      assert.deepEqual(benchmarkInfo(quote), {label, unit});
    }
  }
});
