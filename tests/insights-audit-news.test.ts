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

test("Alpaca News requests headlines with include_content=false", async () => {
  const requests: { url: URL; headers: Headers }[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push({ url, headers: new Headers(init?.headers) });
    if (url.searchParams.get("include_content") !== "false" ||
        url.searchParams.has("exclude_content") ||
        url.searchParams.has("exclude_contentless")) {
      return Response.json({ message: "Invalid news parameters" }, { status: 400 });
    }
    return Response.json({
      news: [{ headline: "Synthetic Alpaca headline", symbols: ["AAPL"] }],
    });
  };
  const response = await handle(makeContext("/api/insights/news?watchlist=AAPL", {
    ALPACA_API_KEY: "fixture-key",
    ALPACA_API_SECRET: "fixture-secret",
  }));
  assert.equal(response.status, 200);
  assert.equal(requests.length, 1);
  const request = requests[0]!;
  assert.equal(request.url.origin, "https://data.alpaca.markets");
  assert.equal(request.url.pathname, "/v1beta1/news");
  assert.equal(request.url.searchParams.get("symbols"), "AAPL");
  assert.equal(request.headers.get("APCA-Api-Key-Id"), "fixture-key");
  assert.equal(request.headers.get("APCA-Api-Secret-Key"), "fixture-secret");
  const body = await response.json();
  assert.equal(body.source.name, "Alpaca News");
  assert.equal(body.source.ok, true);
  assert.equal(body.items[0]?.title, "Synthetic Alpaca headline");
  assert.deepEqual(body.gaps, []);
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

test("Companion news preserves coverage gaps from envelopes and older responses", async () => {
  globalThis.fetch = async () => Response.json({
    data: { items: [], gaps: ["news:no_items"] },
    missing: ["news:no_items", "news:published_at_missing_partial"],
  });
  const ctx = makeContext("/api/insights/news?watchlist=AAPL", {
    MARKET_COMPANION_TOKEN: "fixture",
  });
  const body = await (await handle(ctx)).json();
  assert.deepEqual(body.items, []);
  assert.equal(body.source.ok, true);
  assert.deepEqual(body.gaps, [
    { area: "news", code: "partial", message: "Die Quelle hat eine leere Nachrichtenliste nicht verlässlich bestätigt.", symbols: ["AAPL"] },
    { area: "news", code: "partial", message: "Bei einigen Nachrichten fehlt der Veröffentlichungszeitpunkt.", symbols: ["AAPL"] },
  ]);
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
