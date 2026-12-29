import assert from "node:assert/strict";
import test from "node:test";
import { tradingStatus } from "../apps/web/src/insights/dashboardView";
import type { VenueSession } from "../apps/web/src/insights/types";

test("D00: awaiting a session and losing both sources stay neutral", () => {
  assert.equal(tradingStatus("USA", true).headline, "Handelsstatus wird geladen");
  const missing = tradingStatus("USA", false, {state:"closed", nextClose:200} as VenueSession);
  assert.equal(missing.headline, "Status unbekannt");
  assert.equal(missing.close, null);
  assert.equal(missing.state, "unknown");
});

test("D00: latest confirmed session wins, including early close", () => {
  const open = {state:"open", source:"Calendar", nextClose:200, asOf:100} as VenueSession;
  const closed = {...open, asOf:90, state:"closed" as const};
  assert.equal(tradingStatus("USA", false, closed).headline, "US-Handel geschlossen");
  assert.equal(tradingStatus("USA", false, closed).close, null);
  assert.equal(tradingStatus("USA", true, closed, open).headline, "US-Handel geöffnet");
  const short = tradingStatus("USA", false, {...open, earlyClose:true, nextClose:150});
  assert.equal(short.early, true);
  assert.equal(short.close, 150);
});
