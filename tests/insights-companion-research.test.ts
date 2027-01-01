import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test, { beforeEach, afterEach } from "node:test";
import type { Context } from "../apps/api/src/context";
import { handle } from "../apps/api/src/insights/index";
import type { NewsResponse, OptionActivityResponse, OptionsResponse } from "../apps/web/src/insights/types";
import { listCoverage } from "../apps/web/src/insights/dashboardView";

type CompanionPayload = { gaps: string[]; missing: string[] };

const fixtures = JSON.parse(execFileSync(
  "python3",
  ["-B", "tests/fixtures/market-research.py"],
  { encoding: "utf8" },
)) as {
  news: Record<string, CompanionPayload>;
  options: Record<string, CompanionPayload>;
  laterChain: CompanionPayload;
};
const firstExpiration = "2030-01-18";
const laterExpiration = "2030-02-15";
const realFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const kind = url.searchParams.get("kind");
    const symbol = url.searchParams.get("symbol") ?? "";
    const table = kind === "news" ? fixtures.news : fixtures.options;
    const payload = url.searchParams.get("expiration") === laterExpiration
      ? fixtures.laterChain
      : table[symbol];
    if (url.origin !== "http://market:8080" || url.pathname !== "/v1/research" ||
        (kind !== "news" && kind !== "options") || !payload) {
      return Response.json({ error: "unexpected fixture request" }, { status: 500 });
    }
    return Response.json(payload);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function insights<T>(path: string): Promise<T> {
  const url = new URL(`https://test.invalid/api/insights/${path}`);
  const ctx: Context = {
    request: new Request(url),
    url,
    owner: "fixture",
    db: {} as Context["db"],
    env: { MARKET_COMPANION_TOKEN: "fixture" },
  };
  const response = await handle(ctx);
  assert.equal(response.status, 200);
  return response.json() as Promise<T>;
}

test("#15: Python news gaps reach Node and Dashboard coverage without losing usable articles", async () => {
  const ready = { loading: false, error: null };
  for (const [symbol, count, coverage, reasonCount, expectedMessage] of [
    ["EMPTY", 0, "covered", 0, null],
    ["MISSING", 0, "error", 1, /keine gültige Nachrichtenliste/],
    ["INVALID", 0, "partial", 1, /Ungültige Nachrichten/],
    ["MIXED", 1, "partial", 1, /Ungültige Nachrichten/],
    ["METADATA", 1, "partial", 2, /Veröffentlichungszeitpunkt/],
  ] as const) {
    const body = await insights<NewsResponse>(`news?watchlist=${symbol}`);
    assert.equal(body.items.length, count, symbol);
    assert.equal(body.source.ok, coverage !== "error", symbol);
    assert.equal(body.gaps.length, reasonCount, symbol);
    if (expectedMessage) {
      assert.match(body.gaps.map((gap) => gap.message).join(" "), expectedMessage);
    }
    if (coverage === "error") assert.equal(body.gaps[0]?.code, "invalid_response");
    assert.equal(listCoverage(ready, body.source, body.gaps, body.items), coverage, symbol);
    assert.deepEqual(fixtures.news[symbol]!.gaps, fixtures.news[symbol]!.missing);
  }
  const mixed = await insights<NewsResponse>("news?watchlist=MIXED,MISSING,EMPTY");
  assert.deepEqual(mixed.items.map((item) => item.title), ["Synthetic headline"]);
  assert.equal(mixed.source.ok, true);
  assert.deepEqual(mixed.gaps.map((gap) => gap.code), ["partial", "partial"]);
  assert.deepEqual(mixed.gaps.map((gap) => gap.symbols), [["MIXED"], ["MISSING"]]);
  assert.equal(listCoverage(ready, mixed.source, mixed.gaps, mixed.items), "partial");
});

test("#42: activity counts only usable Python chains and reports mixed chain gaps", async () => {
  const batch = await insights<OptionActivityResponse>("options-activity?symbols=EMPTY,MISSING,INVALID");
  assert.deepEqual(batch.items, []);
  assert.deepEqual(batch.successfulSymbols, ["EMPTY"]);
  assert.deepEqual(batch.gaps.filter((gap) => gap.code !== "partial").map((gap) => [gap.code, gap.symbols]), [
    ["unavailable", ["MISSING"]],
    ["invalid_response", ["INVALID"]],
  ]);
  assert.equal(batch.sources[0]?.ok, true);

  const unusable = await insights<OptionActivityResponse>("options-activity?symbols=ONEEMPTY,NOFIELDS");
  assert.deepEqual(unusable.successfulSymbols, []);
  assert.equal(unusable.sources[0]?.ok, false);

  const mixed = await insights<OptionActivityResponse>("options-activity?symbols=MIXED");
  assert.deepEqual(mixed.successfulSymbols, ["MIXED"]);
  assert.equal(mixed.items[0]?.premium, 1000);
  assert.deepEqual(mixed.gaps.map((gap) => [gap.code, gap.symbols]), [
    ["invalid_response", ["MIXED"]],
    ["unavailable", ["MIXED"]],
  ]);
});

test("D27: a valid empty Python chain leaves other expirations available", async () => {
  const empty = await insights<OptionsResponse>(`options?symbol=EMPTY&expiration=${firstExpiration}`);
  assert.equal(empty.chain, null);
  assert.deepEqual(empty.expirations.map((entry) => entry.date), [firstExpiration, laterExpiration]);
  assert.equal(empty.underlying?.price, 100);
  assert.ok(empty.gaps.length > 0);
  const later = await insights<OptionsResponse>(`options?symbol=EMPTY&expiration=${laterExpiration}`);
  assert.equal(later.chain?.expiration, laterExpiration);
  assert.equal(later.chain?.calls[0]?.mark, 2.5);
  assert.equal(later.chain?.delayed, true);
});
