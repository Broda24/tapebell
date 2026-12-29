import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeQuoteBook } from "../apps/api/src/market/validate";
import { normalizeContracts } from "../apps/api/src/insights/research";
import {
  assertExecutableQuote,
  FinError,
  parseQuote,
} from "../apps/api/src/finance/shared";
import { executeReadTool } from "../apps/api/src/assistant/tools";
import type { Context } from "../apps/api/src/context";

function askForSpreadRatio(ratio: number, bid = 100): number {
  return (bid * (2 + ratio)) / (2 - ratio);
}

test("crossed quotes are discarded instead of showing bid above ask", () => {
  const result = sanitizeQuoteBook(463.73, 470, 460);
  assert.equal(result.bid, null);
  assert.equal(result.ask, null);
  assert.equal(result.issue, "crossed");
  assert.equal(result.book.issue, "crossed");
  assert.equal(result.book.rawBid, 470);
  assert.equal(result.book.rawAsk, 460);
  assert.ok((result.book.spread ?? 0) < 0);
});

test("obviously implausible top-of-book spreads are discarded", () => {
  const result = sanitizeQuoteBook(463.73, 442.25, 489.36);
  assert.equal(result.bid, null);
  assert.equal(result.ask, null);
  assert.equal(result.issue, "implausible_spread");
  assert.equal(result.book.issue, "implausible_spread");
  assert.ok((result.book.spreadPercent ?? 0) > 10);
});

test("spread threshold boundaries: 5%, 9.9% and 10% pass, 10.1% fails", () => {
  for (const ratio of [0.05, 0.099, 0.1]) {
    const result = sanitizeQuoteBook(100, 100, askForSpreadRatio(ratio));
    assert.equal(result.issue, null, `ratio ${ratio}`);
    assert.equal(result.book.issue, null, `book ratio ${ratio}`);
    assert.equal(result.bid, 100);
  }
  const above = sanitizeQuoteBook(100, 100, askForSpreadRatio(0.101));
  assert.equal(above.issue, "implausible_spread");
  assert.equal(above.book.issue, "implausible_spread");
  const crossed = sanitizeQuoteBook(100, 100.02, 100);
  assert.equal(crossed.issue, "crossed");
});

test("missing or invalid book sides are reported as missing", () => {
  const missing = sanitizeQuoteBook(100, 99.5, null);
  assert.equal(missing.bid, null);
  assert.equal(missing.ask, null);
  assert.equal(missing.issue, "missing");
  assert.equal(missing.book.issue, "missing");
  assert.equal(missing.book.spread, null);
  assert.equal(missing.book.rawBid, 99.5);
  assert.equal(missing.book.rawAsk, null);
});

test("plausible top-of-book quotes stay intact", () => {
  const result = sanitizeQuoteBook(463.73, 463.7, 463.76);
  assert.equal(result.bid, 463.7);
  assert.equal(result.ask, 463.76);
  assert.equal(result.issue, null);
  assert.equal(result.book.issue, null);
  assert.ok(result.book.spread !== null);
});

test("parseQuote accepts nullable bid/ask and preserves book tolerantly", () => {
  const quote = parseQuote({
    symbol: "MSFT",
    bid: null,
    ask: null,
    price: 463.73,
    time: Date.now(),
    feed: "alpaca:iex",
    delayed: false,
    currency: "USD",
    book: {
      rawBid: "442.25",
      rawAsk: 489.36,
      spread: "47.11",
      spreadPercent: "10.11",
      issue: "implausible_spread",
    },
  });
  assert.equal(quote.bid, null);
  assert.equal(quote.ask, null);
  assert.deepEqual(quote.book, {
    rawBid: 442.25,
    rawAsk: 489.36,
    spread: 47.11,
    spreadPercent: 10.11,
    issue: "implausible_spread",
  });
  assert.throws(
    () => assertExecutableQuote(quote, "MSFT", {}),
    (error: unknown) =>
      error instanceof FinError &&
      error.code === "invalid_book" &&
      /Spread|unplausibel/i.test(error.message),
  );
});

test("price-based risk quotes accept invalid books and keep issue metadata", () => {
  const quote = parseQuote(
    {
      symbol: "MSFT",
      bid: null,
      ask: null,
      price: 463.73,
      time: Date.now(),
      feed: "alpaca:iex",
      delayed: false,
      currency: "USD",
      book: {
        rawBid: 442.25,
        rawAsk: 489.36,
        spread: 47.11,
        spreadPercent: 10.11,
        issue: "implausible_spread",
      },
    },
    "Kurse[0]",
  );
  assert.equal(quote.price, "463.73");
  assert.equal(quote.bid, null);
  assert.equal(quote.ask, null);
  assert.equal(quote.book?.issue, "implausible_spread");
  assert.throws(
    () => assertExecutableQuote(quote, "MSFT", {}),
    (error: unknown) =>
      error instanceof FinError && error.code === "invalid_book",
  );
});

test("parseQuote derives book and execution rejects crossed/missing books", () => {
  const missing = parseQuote({
    symbol: "AAPL",
    bid: null,
    ask: null,
    price: 200,
    time: Date.now(),
    feed: "alpaca:iex",
    delayed: false,
    currency: "USD",
  });
  assert.equal(missing.book?.issue, "missing");
  assert.throws(
    () => assertExecutableQuote(missing, "AAPL", {}),
    (error: unknown) =>
      error instanceof FinError &&
      error.code === "invalid_book" &&
      /Geld- oder Briefkurs fehlt/i.test(error.message),
  );
  const crossed = parseQuote({
    symbol: "AAPL",
    bid: null,
    ask: null,
    price: 200,
    time: Date.now(),
    feed: "alpaca:iex",
    delayed: false,
    currency: "USD",
    book: {
      rawBid: 201,
      rawAsk: 200,
      spread: -1,
      spreadPercent: -0.5,
      issue: "crossed",
    },
  });
  assert.throws(
    () => assertExecutableQuote(crossed, "AAPL", {}),
    (error: unknown) =>
      error instanceof FinError &&
      error.code === "invalid_book" &&
      /gekreuzt/i.test(error.message),
  );
});

test("assistant quote tool accepts nullable bid/ask and passes book through", async () => {
  const url = new URL("http://127.0.0.1:8080/api/assistant/tools");
  const ctx = {
    request: new Request(url),
    url,
    owner: "quote-tester",
    db: {} as Context["db"],
    env: {},
    readInternal: async () =>
      Response.json({
        symbol: "MSFT",
        bid: null,
        ask: null,
        price: 463.73,
        time: Date.now(),
        feed: "alpaca:iex",
        delayed: false,
        currency: "USD",
        book: {
          rawBid: "442.25",
          rawAsk: 489.36,
          spread: 47.11,
          spreadPercent: 10.11,
          issue: "implausible_spread",
        },
      }),
  } as Context;
  const result = await executeReadTool(
    ctx,
    "quote-tester",
    "market.quote.read",
    { symbol: "MSFT" },
    Date.now(),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.bid, null);
  assert.equal(result.data.ask, null);
  assert.deepEqual(result.data.book, {
    rawBid: 442.25,
    rawAsk: 489.36,
    spread: 47.11,
    spreadPercent: 10.11,
    issue: "implausible_spread",
  });
});

test("options discard crossed quotes and hide IV when marks are missing", () => {
  const contracts = normalizeContracts(
    [
      {
        contractSymbol: "TEST-CROSS",
        strike: 100,
        bid: 5,
        ask: 4,
        mark: 4.5,
        impliedVolatility: 0.5,
      },
      {
        contractSymbol: "TEST-NOMARK",
        strike: 110,
        bid: 0,
        ask: 0,
        impliedVolatility: 0.008,
      },
      {
        contractSymbol: "TEST-VALID",
        strike: 120,
        bid: 2,
        ask: 3,
        impliedVolatility: 0.25,
      },
    ],
    "call",
    "2026-12-29",
    "USD",
  );
  const crossed = contracts.find((c) => c.strike === 100)!;
  assert.equal(crossed.bid, null);
  assert.equal(crossed.ask, null);
  assert.equal(crossed.mark, null);
  assert.equal(crossed.impliedVolatility, null);
  const noMark = contracts.find((c) => c.strike === 110)!;
  assert.equal(noMark.bid, null);
  assert.equal(noMark.ask, null);
  assert.equal(noMark.mark, null);
  assert.equal(noMark.impliedVolatility, null);
  const valid = contracts.find((c) => c.strike === 120)!;
  assert.equal(valid.mark, 2.5);
  assert.equal(valid.impliedVolatility, 0.25);
});
