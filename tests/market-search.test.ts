import assert from "node:assert/strict";
import test from "node:test";
import type { Context } from "../apps/api/src/context";
import { route } from "../apps/api/src/market/handlers";
import {
  rankCatalogEntries,
  scoreCatalogEntry,
  type CatalogEntry,
} from "../apps/api/src/market/search";

const entries: CatalogEntry[] = [
  {
    symbol: "AAPL",
    exchange: "NasdaqGS",
    exchangeCode: "NMS",
    name: "Apple Inc.",
    currency: "USD",
    assetClass: "EQUITY",
    quoteType: "EQUITY",
    provider: "yfinance",
    providerSymbol: "AAPL",
    source: "search",
  },
  {
    symbol: "NVDA",
    exchange: "NasdaqGS",
    exchangeCode: "NMS",
    name: "NVIDIA Corporation",
    currency: "USD",
    assetClass: "EQUITY",
    quoteType: "EQUITY",
    provider: "yfinance",
    providerSymbol: "NVDA",
    source: "search",
  },
  {
    symbol: "SPY",
    exchange: "NYSEArca",
    exchangeCode: "PCX",
    name: "SPDR S&P 500 ETF Trust",
    currency: "USD",
    assetClass: "ETF",
    quoteType: "ETF",
    provider: "yfinance",
    providerSymbol: "SPY",
    source: "search",
  },
  {
    symbol: "SAP.DE",
    exchange: "XETRA",
    exchangeCode: "GER",
    name: "SAP SE",
    currency: "EUR",
    assetClass: "EQUITY",
    quoteType: "EQUITY",
    provider: "yfinance",
    providerSymbol: "SAP.DE",
    source: "manual",
  },
];

test("partial ticker prefixes and company names rank usefully", () => {
  assert.equal(rankCatalogEntries("nv", entries, 5)[0]?.symbol, "NVDA");
  assert.equal(rankCatalogEntries("apple", entries, 5)[0]?.symbol, "AAPL");
  assert.equal(rankCatalogEntries("nvidia", entries, 5)[0]?.symbol, "NVDA");
  assert.equal(rankCatalogEntries("spdr", entries, 5)[0]?.symbol, "SPY");
  assert.equal(rankCatalogEntries("sap", entries, 5)[0]?.symbol, "SAP.DE");
});

test("fuzzy prefixes catch small typos without inventing unrelated hits", () => {
  assert.ok(scoreCatalogEntry("nvdia", entries[1]!) > 0);
  assert.equal(rankCatalogEntries("nvdia", entries, 5)[0]?.symbol, "NVDA");
  assert.ok(scoreCatalogEntry("appl", entries[0]!) > 0);
  assert.equal(rankCatalogEntries("zzzz", entries, 5).length, 0);
});

test("ETF metadata is preserved and visible in the result", () => {
  const result = rankCatalogEntries("etf", entries, 5)[0];
  assert.equal(result?.symbol, "SPY");
  assert.equal(result?.assetClass, "ETF");
  assert.equal(result?.quoteType, "ETF");
  assert.equal(result?.source, "local");
  assert.equal(result?.currency, "USD");
});

test("D03: preview reads keep distinct external and local venues without updating the catalog", async (t) => {
  const statements: string[] = [];
  const db = {
    prepare(sql: string) {
      statements.push(sql);
      return {
        bind() { return this; },
        first: async () => null,
        all: async () => ({
          results: ["XLON", "XBER"].map(exchange_code => ({
            symbol: "ABC", exchange: exchange_code, exchange_code, name: "ABC",
          })),
        }),
      };
    },
  } as unknown as Context["db"];
  t.mock.method(globalThis, "fetch", async (path: string) =>
    Response.json(path.includes("/search?") ? {
      results: ["XLON", "xlon", "XNYS"].map(exchangeCode => ({
        symbol: "ABC", exchange: "Market", exchangeCode,
      })),
    } : { symbol: "ABC", exchange: "Market", currency: "GBP" }),
  );
  async function get(path: string) {
    const url = new URL(`https://test.invalid/api/market/${path}&preview=1`);
    const response = await route({
      url, request: new Request(url), db, owner: "fixture",
      env: { MARKET_COMPANION_TOKEN: "fixture" },
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const { results } = await get("search?q=ABC");
  assert.deepEqual(results.map((hit: { exchangeCode: string }) => hit.exchangeCode),
    ["XLON", "XNYS", "XBER"]);
  const meta = await get("meta?symbol=ABC");
  assert.equal(meta.currency, "GBP");
  assert.ok(statements.every(sql => /^\s*SELECT\b/i.test(sql)));
});
