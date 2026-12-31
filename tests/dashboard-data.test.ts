import assert from "node:assert/strict";
import test from "node:test";
import { Decimal } from "decimal.js";
import {
  computeAnalytics,
  FxBook,
  type BookingRow,
} from "../apps/api/src/finance/analytics";
import { finalizeQuotes, tradingDate } from "../apps/api/src/insights/market";
import { computeSentiment } from "../apps/api/src/insights/analytics";
import { normalizeContracts } from "../apps/api/src/insights/research";
import { heatVolumeWeights, listCoverage, sentimentView } from "../apps/web/src/insights/dashboardView";
import { optionLegPrice } from "../apps/web/src/insights/optionsMath";
import { searchResultProvider } from "../apps/web/src/symbolSearch";
import type { Quote, QuoteBatch, BarsBatch } from "../apps/api/src/insights/types";

test("D00: actual sentiment calculation distinguishes neutral, watchlist and unavailable", () => {
  const quote = (symbol: string): Quote => ({
    symbol, price: 20, change: 0, changePercent: 0, previousClose: 20,
    bid: null, ask: null, time: 1000, feed: null, delayed: false, currency: "USD", source: "test",
  });
  const input = {
    now: 1000, indexSymbols: ["I"], volatilitySymbol: "V", watchlistSymbols: ["A"],
    universe: { configured: false, totalKnown: false, total: 0, changes: [] },
  };
  const view = (quotes: Record<string, Quote>) => sentimentView(computeSentiment({ ...input, quotes }));
  assert.equal(view({ I: quote("I") }), null);
  assert.deepEqual(view({ I: quote("I"), V: quote("V") }), {
    title: "Marktstimmung", value: "neutral", basis: "Indizes, Volatilität",
  });
  assert.deepEqual(view({ A: quote("A") }), {
    title: "Watchlist-Stimmung", value: "neutral", basis: "Nur Watchlist-Kurse",
  });
});

test("D00: a cached empty list never implies fresh zero during refresh or failure", () => {
  const ready = { loading: false, error: null };
  const ok = { configured: true, ok: true };
  assert.equal(listCoverage(ready, ok, [], []), "covered");
  assert.equal(listCoverage(ready, ok, [], undefined), "unknown");
  assert.equal(listCoverage(ready, undefined, [], []), "unknown");
  assert.equal(listCoverage({ ...ready, loading: true }, ok, [], []), "loading");
  assert.equal(listCoverage({ ...ready, error: "timeout" }, ok, [], []), "error");
  assert.equal(listCoverage(ready, { ...ok, ok: false }, [], []), "error");
  assert.equal(listCoverage(ready, { configured: false, ok: false }, [], []), "unconfigured");
  assert.equal(listCoverage(ready, ok, [{ area: "earnings", code: "omitted", message: "Limit" }], []), "partial");
});

test("D00: invalid volumes keep the minimum heatmap weight and outliers do not flatten the scale", () => {
  const volumes = [null, 0, -1, NaN, Infinity, 200_000, 10_000_000, 2_000_000_000];
  const weights = heatVolumeWeights(volumes.map(volume => ({ volume })));
  assert.deepEqual(weights.slice(0, 6), [1, 1, 1, 1, 1, 1]);
  assert.ok(weights[6]! > 2);
  assert.ok(weights[7]! > weights[6]! && weights[7]! < 5);
});

function booking(over: Partial<BookingRow> & Pick<BookingRow, "id" | "kind" | "amount" | "currency">): BookingRow {
  return {
    instrument: null,
    quantity: null,
    fee: "0",
    booked_at: 1_700_000_000,
    source: "manual",
    import_id: null,
    fingerprint: null,
    ...over,
  };
}

test("FX book prefers a newer inverse quote over an older direct quote", () => {
  const fx = new FxBook([
    {
      base: "USD",
      quote: "EUR",
      as_of: 19_700,
      rate: "0.90",
      source: "test",
      created_at: 1,
    },
    {
      base: "EUR",
      quote: "USD",
      as_of: 19_800,
      rate: "1.25",
      source: "test",
      created_at: 2,
    },
  ]);
  const rate = fx.lookup("USD", "EUR", 19_900 * 86_400);
  assert.ok(rate);
  assert.ok(rate!.minus(new Decimal(1).div("1.25")).abs().lt("0.0000001"));
  // Same-day direct quote keeps precedence.
  const sameDay = new FxBook([
    { base: "USD", quote: "EUR", as_of: 19_700, rate: "0.92", source: "t", created_at: 1 },
    { base: "EUR", quote: "USD", as_of: 19_700, rate: "1.25", source: "t", created_at: 2 },
  ]);
  assert.equal(sameDay.lookup("USD", "EUR", 19_900 * 86_400)?.toString(), "0.92");
});

test("negative cash is included in weights and HHI stays defined", () => {
  const quotes = new Map([
    [
      "TEST",
      {
        symbol: "TEST",
        bid: "15",
        ask: "15",
        price: "15",
        time: 1_700_000_000_000,
        feed: "test",
        delayed: false,
        currency: "EUR",
      },
    ],
  ]);
  const analytics = computeAnalytics(
    [{ id: "p1", name: "Test", currency: "EUR" }],
    [
      { ...booking({ id: "d", kind: "deposit", amount: "100", currency: "EUR" }), portfolio: "p1" },
      {
        ...booking({
          id: "b",
          kind: "buy",
          instrument: "TEST",
          quantity: "100",
          amount: "1000",
          currency: "EUR",
        }),
        portfolio: "p1",
      },
    ],
    { baseCurrency: "EUR", quotes, fx: new FxBook([]), now: 1_700_000_100 },
  );
  assert.equal(analytics.totalValueBase, "600.00");
  assert.ok(analytics.weights);
  const sum = analytics.weights!.reduce(
    (acc, item) => acc.plus(item.weight),
    new Decimal(0),
  );
  assert.ok(sum.minus(1).abs().lt("0.00001"), `weights sum ${sum.toString()}`);
  const cash = analytics.weights!.find((item) => item.key === "CASH");
  assert.ok(cash);
  assert.equal(cash!.weight.startsWith("-"), true);
  assert.ok(analytics.concentration);
  assert.ok(new Decimal(analytics.concentration!.hhi).gt(0));
});

test("base currency shock does not move base-currency positions or cash", () => {
  const quotes = new Map([
    [
      "TEST",
      {
        symbol: "TEST",
        bid: "10",
        ask: "10",
        price: "10",
        time: 1_700_000_000_000,
        feed: "test",
        delayed: false,
        currency: "EUR",
      },
    ],
  ]);
  const analytics = computeAnalytics(
    [{ id: "p1", name: "Test", currency: "EUR" }],
    [
      { ...booking({ id: "d", kind: "deposit", amount: "100", currency: "EUR" }), portfolio: "p1" },
      {
        ...booking({
          id: "b",
          kind: "buy",
          instrument: "TEST",
          quantity: "10",
          amount: "100",
          currency: "EUR",
        }),
        portfolio: "p1",
      },
    ],
    {
      baseCurrency: "EUR",
      quotes,
      fx: new FxBook([]),
      now: 1_700_000_100,
      shocks: {
        marketPct: new Decimal(0),
        positions: new Map(),
        currencies: new Map([["EUR", new Decimal(-10)]]),
      },
    },
  );
  assert.equal(analytics.totalValueBase, "100.00");
  assert.ok(analytics.stress);
  assert.equal(analytics.stress!.stressedValueBase, analytics.stress!.totalValueBase);
  assert.equal(analytics.stress!.deltaBase, "0.00");
  assert.equal(analytics.stress!.positions[0]!.currencyShockPct, "0.00");
});

test("incomplete FX keeps valuation and concentration unavailable", () => {
  const quotes = new Map([
    [
      "US",
      {
        symbol: "US",
        bid: "10",
        ask: "10",
        price: "10",
        time: 1_700_000_000_000,
        feed: "test",
        delayed: false,
        currency: "USD",
      },
    ],
  ]);
  const analytics = computeAnalytics(
    [{ id: "p1", name: "Test", currency: "EUR" }],
    [
      { ...booking({ id: "d", kind: "deposit", amount: "1000", currency: "EUR" }), portfolio: "p1" },
      {
        ...booking({
          id: "b",
          kind: "buy",
          instrument: "US",
          quantity: "10",
          amount: "100",
          currency: "USD",
        }),
        portfolio: "p1",
      },
    ],
    { baseCurrency: "EUR", quotes, fx: new FxBook([]), now: 1_700_000_100 },
  );
  assert.equal(analytics.totalValueBase, null);
  assert.equal(analytics.concentration, null);
  assert.ok(analytics.missing.some((item) => item.includes("USD")));
});

test("Xetra and Asian/Lisbon listings use their exchange time zones", () => {
  // 2024-01-05T23:00Z is 2024-01-06 00:00 in Berlin (Xetra).
  assert.equal(tradingDate(Date.UTC(2024, 0, 5, 23, 0), "SAP.DE"), "2024-01-06");
  // 2024-01-05T05:00Z is 2024-01-05 00:00 in New York.
  assert.equal(tradingDate(Date.UTC(2024, 0, 5, 5, 0), "AAPL"), "2024-01-05");
  // Lisbon is UTC+0 in winter, not Europe/Berlin.
  assert.equal(tradingDate(Date.UTC(2024, 0, 5, 23, 30), "EDP.LS"), "2024-01-05");
  // India (NSE/BSE), Seoul, Taipei and Shanghai/Shenzhen are ahead of UTC.
  assert.equal(tradingDate(Date.UTC(2024, 0, 5, 20, 0), "RELIANCE.NS"), "2024-01-06");
  assert.equal(tradingDate(Date.UTC(2024, 0, 5, 20, 0), "500325.BO"), "2024-01-06");
  assert.equal(tradingDate(Date.UTC(2024, 0, 5, 16, 0), "005930.KS"), "2024-01-06");
  assert.equal(tradingDate(Date.UTC(2024, 0, 5, 17, 0), "2330.TW"), "2024-01-06");
  assert.equal(tradingDate(Date.UTC(2024, 0, 5, 17, 0), "600519.SS"), "2024-01-06");
  assert.equal(tradingDate(Date.UTC(2024, 0, 5, 17, 0), "000001.SZ"), "2024-01-06");
});

test("local search hits keep their local origin instead of becoming yfinance", () => {
  assert.equal(searchResultProvider({ source: "local" }), null);
  assert.equal(searchResultProvider({ source: "yfinance" }), "yfinance");
  assert.equal(searchResultProvider({ source: "alpaca" }), "alpaca");
});

test("previous close uses exchange trading days, not UTC calendar days", () => {
  const bar = (time: number, close: number) => ({
    time,
    open: close,
    high: close,
    low: close,
    close,
    volume: 100,
  });
  const quote: Quote = {
    symbol: "SAP.DE",
    price: 115,
    previousClose: null,
    change: null,
    changePercent: null,
    bid: 114.9,
    ask: 115.1,
    time: Date.UTC(2024, 0, 6, 10, 0),
    feed: "alpaca",
    delayed: false,
    currency: "EUR",
    source: "test",
  };
  const quoteBatch: QuoteBatch = {
    quotes: { "SAP.DE": quote },
    failed: [],
    omitted: [],
    source: "test",
    configured: true,
    ok: true,
    asOf: quote.time,
  };
  const barsBatch: BarsBatch = {
    bars: {
      "SAP.DE": [
        bar(Date.UTC(2024, 0, 4, 23), 100), // local 2024-01-05
        bar(Date.UTC(2024, 0, 5, 23), 110), // local 2024-01-06 (quote day)
      ],
    },
    failed: [],
    omitted: [],
    source: "Alpaca (iex)",
    configured: true,
    ok: true,
    asOf: null,
  };
  const result = finalizeQuotes(["SAP.DE"], quoteBatch, barsBatch);
  const finalized = result.quotes["SAP.DE"]!;
  assert.equal(finalized.previousClose, 100);
  assert.equal(finalized.change, 15);
  assert.ok(finalized.source.includes("Vortag aus Tagesbars"));
});

test("bar fallback without a previous bar stays null instead of flat zero", () => {
  const quoteBatch: QuoteBatch = {
    quotes: {},
    failed: [{ symbol: "NEW", message: "not found" }],
    omitted: [],
    source: "test",
    configured: true,
    ok: false,
    asOf: null,
  };
  const barsBatch: BarsBatch = {
    bars: {
      NEW: [
        {
          time: Date.UTC(2024, 0, 5),
          open: 10,
          high: 10,
          low: 10,
          close: 10,
          volume: 1,
        },
      ],
    },
    failed: [],
    omitted: [],
    source: "test",
    configured: true,
    ok: true,
    asOf: null,
  };
  const result = finalizeQuotes(["NEW"], quoteBatch, barsBatch);
  assert.equal(result.quotes.NEW?.previousClose, null);
  assert.equal(result.quotes.NEW?.change, null);
  assert.equal(result.quotes.NEW?.changePercent, null);
});

test("option contracts never derive a phantom mid from bid 0", () => {
  const contracts = normalizeContracts(
    [
      {
        contractSymbol: "TEST240119C00100000",
        strike: 100,
        bid: 0,
        ask: 5,
        last: 0,
        volume: 10,
        openInterest: 10,
        expiration: "2024-01-19",
      },
      {
        contractSymbol: "TEST240119C00110000",
        strike: 110,
        bid: 0,
        ask: 5,
        mark: 2.5,
        volume: 10,
      },
      {
        contractSymbol: "TEST240119C00120000",
        strike: 120,
        bid: 3,
        ask: 5,
      },
    ],
    "call",
    "2024-01-19",
    "USD",
  );
  assert.equal(contracts[0]?.bid, null);
  assert.equal(contracts[0]?.ask, 5);
  assert.equal(contracts[0]?.last, null);
  assert.equal(contracts[0]?.mark, null);
  assert.equal(contracts[1]?.mark, 2.5);
  assert.equal(contracts[2]?.mark, 4);
});

test("sell leg without a positive bid is rejected (no phantom short credit)", () => {
  assert.equal(
    optionLegPrice({ bid: 0, ask: 5, mark: 2.5 }, "sell"),
    null,
  );
  assert.equal(optionLegPrice({ bid: null, ask: 5, mark: 2.5 }, "sell"), null);
  assert.deepEqual(optionLegPrice({ bid: 3, ask: 5, mark: 4 }, "sell"), {
    price: 3,
    source: "Bid",
  });
  assert.deepEqual(optionLegPrice({ bid: 0, ask: 5, mark: 2.5 }, "buy"), {
    price: 5,
    source: "Ask",
  });
});
