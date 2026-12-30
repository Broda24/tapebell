import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { Context } from "../apps/api/src/context";
import { benchmarkClasses, indexLabel } from "../apps/api/src/insights/market";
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

test("D00: custom benchmark types come from the catalog, including absent quotes", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE market_instrument_catalog(symbol TEXT, asset_class TEXT, quote_type TEXT);
    INSERT INTO market_instrument_catalog VALUES
      ('FUND.DE','etf',NULL), ('FUND.DE',NULL,'ETF'), ('CUSTOM',NULL,'INDEX'),
      ('AMB','ETF',NULL), ('AMB','EQUITY',NULL), ('STOCK','EQUITY',NULL)`);
  const ctx = { db: { prepare: (sql: string) => ({
    bind: (...symbols: string[]) => ({ all: async () => ({results: db.prepare(sql).all(...symbols)}) }),
  }) } } as unknown as Context;
  const symbols = ["VOO","VTI","IVV","FUND.DE","CUSTOM","AMB","STOCK","UNKNOWN"];
  const classes = await benchmarkClasses(ctx, symbols);
  for (const symbol of symbols) {
    const quote = { symbol, label:indexLabel(symbol), price:null, currency:"USD",
      assetClass:classes.get(symbol) ?? null } as IndexQuote;
    const {label,unit} = benchmarkInfo(quote);
    assert.equal(label, ["VOO","VTI","IVV","FUND.DE"].includes(symbol) ? `${symbol} ETF` : symbol);
    assert.equal(unit, symbol === "CUSTOM" ? "Punkte" : "USD");
  }
  assert.equal(classes.has("AMB"), false);
  assert.equal(classes.has("UNKNOWN"), false);
});
