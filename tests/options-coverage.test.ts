import assert from "node:assert/strict";
import test from "node:test";
import type { Context } from "../apps/api/src/context";
import { handle } from "../apps/api/src/insights/index";

test("D00: successful option chains include zero-volume results but exclude failed requests", async t => {
  const url = new URL("https://test.invalid/api/insights/options-activity?symbols=AAA,BBB,CCC");
  const ctx: Context = {
    request: new Request(url),
    url,
    owner: "fixture",
    db: {} as Context["db"],
    env: { MARKET_COMPANION_TOKEN: "fixture" },
  };
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async input => {
    const symbol = new URL(String(input)).searchParams.get("symbol");
    if (symbol === "BBB") return Response.json({}, {status:503});
    return Response.json({
      symbol,
      currency: "USD",
      chain: {
        expiration: "2030-01-18",
        calls: [{strike: 100, bid: 2, ask: 3, volume: symbol === "AAA" ? 0 : 4}],
        puts: [],
      },
    });
  };
  const response = await handle(ctx);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.successfulSymbols, ["AAA", "CCC"]);
  assert.deepEqual(data.items.map((row: {symbol:string}) => row.symbol), ["CCC"]);
  globalThis.fetch = async input => {
    const symbol = new URL(String(input)).searchParams.get("symbol");
    if (symbol === "BBB") return Response.json({
      symbol,
      chain: { expiration: "2030-01-18", calls: [], puts: [] },
      gaps: ["options:empty_chain"],
    });
    return Response.json({symbol, chain:{
      expiration:"2030-01-18",calls:symbol === "AAA" ? [] : [{}],puts:[],
    }});
  };
  const mixed = await (await handle(ctx)).json();
  assert.deepEqual(mixed.successfulSymbols, ["AAA"]);
  assert.deepEqual(mixed.items, []);
  assert.equal(mixed.sources[0].ok, true);
  assert.ok(mixed.gaps.some((gap: { code: string }) => gap.code === "invalid_response"));
});
