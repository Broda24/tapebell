import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import type { Context } from "../apps/api/src/context";
import { handle } from "../apps/api/src/insights/index";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeContext(
  path: string,
  env: Record<string, string | undefined>,
): Context {
  const url = new URL(`http://127.0.0.1:8080${path}`);
  return {
    request: new Request(url),
    url,
    owner: "news-tester",
    db: {} as Context["db"],
    env,
  };
}

test("scope=market news uses a general market request without watchlist tags", async () => {
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    return Response.json({
      source: "Testwire",
      items: [
        {
          title: "Market headline",
          url: "https://example.com/market-headline",
          symbols: ["AAPL"],
          source: "Testwire",
          publishedAt: "2026-12-29T10:00:00Z",
        },
      ],
    });
  };
  const ctx = makeContext("/api/insights/news?scope=market&limit=20", {
    INSIGHTS_NEWS_URL: "http://127.0.0.1:9999/news",
  });
  const response = await handle(ctx);
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    items: Array<{
      title: string;
      relevance: {
        portfolio: boolean;
        watchlist: boolean;
        market: boolean;
      };
    }>;
    gaps: Array<{ message: string }>;
    source: { name: string; configured: boolean; ok: boolean };
  };
  assert.equal(requests.length, 1);
  const requested = new URL(requests[0]!);
  assert.equal(requested.searchParams.get("symbols"), "");
  assert.equal(requested.searchParams.get("limit"), "40");
  assert.equal(body.source.name, "INSIGHTS_NEWS_URL");
  assert.equal(body.source.configured, true);
  assert.equal(body.source.ok, true);
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0]?.title, "Market headline");
  assert.deepEqual(body.items[0]?.relevance, {
    score: 0.5,
    portfolio: false,
    watchlist: false,
    market: true,
  });
  assert.equal(body.gaps.length, 0);
});

test("personal news still requests watchlist and portfolio symbols", async () => {
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    return Response.json({ items: [], source: "Testwire" });
  };
  const ctx = makeContext(
    "/api/insights/news?watchlist=AAPL&portfolio=MSFT&limit=20",
    { INSIGHTS_NEWS_URL: "http://127.0.0.1:9999/news" },
  );
  const response = await handle(ctx);
  assert.equal(response.status, 200);
  const requested = new URL(requests[0]!);
  assert.deepEqual(
    (requested.searchParams.get("symbols") ?? "").split(",").sort(),
    ["AAPL", "MSFT"],
  );
});

test("scope=market companion fallback uses only the configured universe", async () => {
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requests.push(url.toString());
    if (url.origin === "http://market:8080") {
      const symbol = url.searchParams.get("symbol") ?? "";
      return Response.json({
        source: "yfinance Companion",
        items: [
          {
            title: `Market news ${symbol}`,
            url: `https://example.com/${symbol}`,
            publishedAt: "2026-12-29T10:00:00Z",
          },
        ],
      });
    }
    return new Response(null, { status: 404 });
  };
  const ctx = makeContext("/api/insights/news?scope=market&limit=20", {
    MARKET_COMPANION_TOKEN: "test-token",
    INSIGHTS_UNIVERSE: "NVDA,MSFT",
    INSIGHTS_WATCHLIST_UNUSED: "AAPL",
  });
  const response = await handle(ctx);
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    items: Array<{
      title: string;
      relevance: { portfolio: boolean; watchlist: boolean; market: boolean };
    }>;
    gaps: Array<{ message: string }>;
  };
  assert.equal(body.items.length, 2);
  assert.ok(body.items.every((item) => item.relevance.market));
  assert.ok(
    body.items.every(
      (item) => !item.relevance.portfolio && !item.relevance.watchlist,
    ),
  );
  const symbols = requests
    .map((raw) => new URL(raw).searchParams.get("symbol"))
    .filter(Boolean)
    .sort();
  assert.deepEqual(symbols, ["MSFT", "NVDA"]);
  assert.ok(body.gaps.every((gap) => !gap.message.includes("Watchlist")));
});

test("Companion news distinguishes malformed items from a confirmed empty list", async () => {
  for (const [symbol, news] of [["BAD", [{}]], ["EMPTY", []]] as const) {
    globalThis.fetch = async () => Response.json({news});
    const ctx = makeContext("/api/insights/news?scope=market", {
      MARKET_COMPANION_TOKEN: "fixture", INSIGHTS_UNIVERSE: symbol,
    });
    const body = await (await handle(ctx)).json();
    assert.deepEqual(body.items, []);
    assert.equal(body.source.ok, true);
    assert.deepEqual(body.gaps.map((gap: {code: string}) => gap.code), news.length ? ["partial"] : []);
  }
});

test("scope=market without source or universe returns a friendly gap", async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return new Response(null, { status: 500 });
  };
  const ctx = makeContext("/api/insights/news?scope=market&limit=20", {});
  const response = await handle(ctx);
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    items: unknown[];
    gaps: Array<{ code: string; message: string }>;
    source: { configured: boolean; ok: boolean };
  };
  assert.equal(called, false);
  assert.equal(body.items.length, 0);
  assert.equal(body.source.configured, false);
  assert.equal(body.source.ok, false);
  assert.equal(body.gaps[0]?.code, "unconfigured");
  assert.match(body.gaps[0]!.message, /Marktnachrichten|Marktuniversum/);
  assert.equal(/INSIGHTS_|Watchlist|Depot/.test(body.gaps[0]!.message), false);
});
