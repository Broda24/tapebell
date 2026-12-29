import assert from "node:assert/strict";
import test from "node:test";
import { chartTarget, confirmedTicker } from "../apps/web/src/market/chartContext";

test("D01: delayed and failed loads do not replace the last confirmed ticker", () => {
  let active = confirmedTicker("AAPL", "AAPL", 50);
  active = confirmedTicker("NVDA", "NVDA", 0) || active;
  assert.equal(active, "AAPL");
  active = confirmedTicker("NVDA", "NVDA", 50) || active;
  active = confirmedTicker("AAPL", "NVDA", 20) || active;
  assert.equal(active, "NVDA");
  assert.equal(chartTarget(undefined, active), "NVDA"); // Back
  assert.equal(chartTarget("aapl", active), "AAPL"); // explicit link
  assert.equal(chartTarget(undefined, ""), ""); // direct visit: restore workspace
});
