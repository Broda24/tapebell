import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { watchTargets } from "../apps/web/src/insights/dashboardView";

test("D00: the same watchlist position targets AAPL throughout a delayed refresh", async () => {
  const symbols = ["NVDA", "AAPL", "MSFT"];
  for (const response of [undefined, ["MSFT"], ["MSFT", "AAPL", "NVDA"], []]) {
    const quotes = await Promise.resolve(response?.map((symbol) => ({ symbol })));
    const targets = watchTargets(symbols, quotes as Parameters<typeof watchTargets>[1]);
    assert.equal(targets[1].symbol, "AAPL");
    if (targets[1].row) assert.equal(targets[1].row.symbol, "AAPL");
  }
});

test("D00: asynchronous content above the hit targets has reserved space", () => {
  const css = readFileSync("apps/web/src/insights/dashboardHome.css", "utf8");
  for (const block of ["dh-top", "dh-load-status", "dh-metrics"]) {
    const rules = css.match(new RegExp(`\\.${block} \\{([^}]+)\\}`))![1];
    assert.match(rules, /flex: none/);
    assert.match(rules, /(?:height|grid-auto-rows): [\d.]+rem/);
  }
  assert.match(css, /\.dh-watch-table td \{\s*height: 41px/);
});
