import assert from "node:assert/strict";
import test from "node:test";
import { screenIds } from "../packages/contracts/index";
import {
  parseHash,
  routeFor,
  screenRoutes,
} from "../apps/web/src/routes";

test("every view has a readable hash route without Dxx", () => {
  for (const screen of screenIds) {
    const hash = routeFor(screen);
    assert.match(hash, /^#\/[a-z0-9/-]+$/, hash);
    assert.equal(hash.includes("D"), false, `Dxx in route for ${screen}`);
  }
});

test("D08 is merged into the dashboard canonical route", () => {
  assert.equal(routeFor("D08"), "#/dashboard");
  assert.equal(routeFor("D00"), "#/dashboard");
  assert.equal(screenRoutes.D08, "/dashboard");
});

test("legacy hash links are accepted and canonicalised in place", () => {
  const legacy = parseHash("#D01");
  assert.equal(legacy.screen, "D01");
  assert.equal(legacy.canonical, "#/charts");
  assert.equal(legacy.legacy, true);

  const merged = parseHash("#D08");
  assert.equal(merged.screen, "D00");
  assert.equal(merged.canonical, "#/dashboard");

  const setup = parseHash("#D23");
  assert.equal(setup.screen, "D23");
  assert.equal(setup.canonical, "#/setup");

  const readable = parseHash("#/orders/review");
  assert.equal(readable.screen, "D11");
  assert.equal(readable.canonical, "#/orders/review");
  assert.equal(readable.legacy, false);
});

test("aliases resolve to canonical dashboard/chart routes", () => {
  assert.deepEqual(parseHash("#/heute").screen, "D00");
  assert.equal(parseHash("#/heute").canonical, "#/dashboard");
  assert.equal(parseHash("#/maerkte").canonical, "#/dashboard");
  assert.equal(parseHash("#/markets").canonical, "#/dashboard");
  assert.equal(parseHash("#/multi-chart").screen, "D02");
  assert.equal(parseHash("#/multi-chart").canonical, "#/charts/multi");
  assert.equal(parseHash("#/unknown").screen, null);
  assert.equal(parseHash("").screen, null);
});

test("canonical readable routes are stable and unique per view", () => {
  const paths = new Map<string, string>();
  for (const screen of screenIds) {
    const path = screenRoutes[screen];
    if (screen === "D08") continue;
    assert.equal(paths.has(path), false, `duplicate path ${path}`);
    paths.set(path, screen);
    const parsed = parseHash(`#${path}`);
    assert.equal(parsed.screen, screen);
    assert.equal(parsed.canonical, `#${path}`);
  }
});
