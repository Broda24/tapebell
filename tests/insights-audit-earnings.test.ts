import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import type { Context } from "../apps/api/src/context";
import { buildMarketEarnings } from "../apps/api/src/insights/marketEarnings";
import { fetchCalendar } from "../apps/api/src/insights/research";
import { listCoverage } from "../apps/web/src/insights/dashboardView";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeContext(env: Record<string, string | undefined>): Context {
  const url = new URL("http://127.0.0.1:8080/api/insights/dashboard");
  return {
    request: new Request(url),
    url,
    owner: "earnings-tester",
    db: {} as Context["db"],
    env,
  };
}

const NOW = Date.UTC(2026, 11, 29, 12, 0);

test("empty earnings distinguish successful, incomplete and malformed coverage", async () => {
  const ctx = makeContext({ MARKET_COMPANION_TOKEN: "fixture" });
  globalThis.fetch = async input => {
    const params = new URL(String(input)).searchParams;
    if (params.get("kind") === "calendar") return new Response(null, { status: 422 });
    return Response.json({ earnings: params.get("symbol") === "BAD" ? [{ date: null }] : [] });
  };
  for (const [symbol, complete] of [["EMPTY", true], ["SAMPLE", false], ["BAD", true]] as const) {
    const result = await buildMarketEarnings(ctx, {
      now: NOW, zone: "Europe/Berlin",
      universe: { configured: true, complete, entries: [{ symbol, name: null }] },
    });
    assert.deepEqual(result.events, []);
    assert.ok(result.asOf);
    assert.deepEqual(result.gaps.map(gap => gap.code), symbol === "EMPTY" ? [] : ["partial"]);
  }
});

test("a successful empty earnings response alongside HTTP 503 means partial coverage", async () => {
  globalThis.fetch = async input => {
    const params = new URL(String(input)).searchParams;
    if (params.get("kind") === "calendar") return new Response(null, { status: 422 });
    if (params.get("symbol") === "NOEVENTS") return Response.json({ earnings: [] });
    return new Response(null, { status: 503 });
  };
  const ctx = makeContext({ MARKET_COMPANION_TOKEN: "mixed-fixture" });
  for (const [symbols, expected] of [
    [["NOEVENTS", "FAILED"], "partial"],
    [["FAILED", "ALSODOWN"], "error"],
    [["NOEVENTS"], "covered"],
  ] as const) {
    const result = await buildMarketEarnings(ctx, {
      now: NOW, zone: "Europe/Berlin",
      universe: {
        configured: true, complete: true,
        entries: symbols.map(symbol => ({ symbol, name: null })),
      },
    });
    assert.deepEqual(result.events, []);
    assert.equal(result.configured, true);
    assert.equal(result.asOf !== null, expected !== "error");
    assert.equal(result.gaps.some(gap => gap.code === "unavailable"), expected !== "covered");
    assert.equal(listCoverage(
      { loading: false, error: null },
      { configured: result.configured, ok: result.asOf !== null },
      result.gaps, result.events,
    ), expected);
  }
});

test("calendar selects today's earnings after hundreds of other entries, before the event limit", async () => {
  const today = "2026-12-29";
  const tomorrow = "2026-12-30";
  const earnings = { type: "earning", title: "Test Co.", symbol: "TEST", date: today };
  const macro = Array.from({ length: 600 }, (_, i) => ({ type: "macro", title: `Fixture ${i}`, date: today }));
  const otherDay = Array.from({ length: 600 }, (_, i) => ({ ...earnings, title: `Other ${i}`, date: tomorrow }));
  const ctx = makeContext({ INSIGHTS_CALENDAR_URL: "https://calendar.test" });
  for (const preceding of [macro, otherDay]) {
    globalThis.fetch = async () => Response.json({ events: [...preceding, earnings] });
    const result = await buildMarketEarnings(ctx, { now: NOW, zone: "Europe/Berlin" });
    assert.deepEqual(result.events.map(event => event.symbol), ["TEST"]);
    assert.deepEqual(result.gaps, []);
  }

  globalThis.fetch = async () => Response.json({ events: [
    ...macro, { ...earnings, title: "" },
    ...Array.from({ length: 602 }, (_, i) => ({ ...earnings, title: `Report ${i}` })),
  ] });
  const result = await fetchCalendar(ctx, today, today, ["earnings"]);
  assert.equal(result.events.length, 600);
  assert.deepEqual(result.gaps.map(gap => gap.code).sort(), ["omitted", "partial"]);
  assert.match(result.gaps.find(gap => gap.code === "omitted")?.message ?? "", /\b2\b.*\b600\b/);

  // Preserve the day boundary of a timestamp without an explicit date.
  globalThis.fetch = async () => Response.json({ events: [
    { type: "earnings", title: "Before midnight in New York", symbol: "NIGHT", time: "2026-12-30T01:00:00Z" },
    { type: "earnings", title: "After midnight in New York", symbol: "NEXT", time: Date.UTC(2026, 11, 30, 5, 1) },
  ] });
  const zoned = await buildMarketEarnings(ctx, { now: NOW, zone: "America/New_York" });
  assert.deepEqual(zoned.events.map(event => event.symbol), ["NIGHT"]);
});

test("market earnings without calendar or universe reports a clear gap", async () => {
  const result = await buildMarketEarnings(makeContext({}), {
    now: NOW,
    zone: "Europe/Berlin",
    universe: { configured: false, entries: [] },
  });
  assert.equal(result.date, "2026-12-29");
  assert.equal(result.configured, false);
  assert.equal(result.asOf, null);
  assert.deepEqual(result.events, []);
  assert.equal(result.gaps.length, 1);
  assert.equal(result.gaps[0]?.code, "unconfigured");
  assert.equal(
    result.gaps[0]?.message,
    "Für alle Earnings heute ist eine Kalenderquelle oder ein Marktuniversum nötig.",
  );
});

test("failure of a configured universe is not reported as missing setup", async () => {
  const result = await buildMarketEarnings(makeContext({}), {
    now: NOW, zone: "Europe/Berlin",
    universe: { configured: true, entries: [], gapCode: "timeout" },
  });
  assert.equal(result.configured, true);
  assert.equal(result.asOf, null);
  assert.equal(result.gaps[0]?.code, "timeout");
});

test("market earnings prefer the earnings calendar for today", async () => {
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requests.push(url.toString());
    return Response.json({
      source: "Test Calendar",
      events: [
        {
          id: "acme",
          type: "earnings",
          title: "Acme Corp",
          symbol: "ACME",
          name: "Acme Corp",
          date: "2026-12-29",
          time: Date.UTC(2026, 11, 29, 21, 30),
          session: "after",
          status: "confirmed",
          epsEstimate: 1.25,
          revenueEstimate: 500_000_000,
        },
        {
          id: "tomorrow",
          type: "earnings",
          title: "Other Corp",
          symbol: "OTHR",
          date: "2026-12-30",
        },
        {
          id: "macro",
          type: "macro",
          title: "Consumer confidence",
          date: "2026-12-29",
        },
      ],
    });
  };
  const result = await buildMarketEarnings(
    makeContext({
      INSIGHTS_CALENDAR_URL: "http://127.0.0.1:9999/calendar",
    }),
    {
      now: NOW,
      zone: "Europe/Berlin",
      universe: {
        configured: true,
        entries: [{ symbol: "ACME", name: "Acme Corporation" }],
      },
    },
  );
  assert.equal(requests.length, 1);
  const requested = new URL(requests[0]!);
  assert.equal(requested.searchParams.get("from"), "2026-12-29");
  assert.equal(requested.searchParams.get("to"), "2026-12-29");
  assert.equal(result.configured, true);
  assert.equal(result.source, "Test Calendar");
  assert.ok(result.asOf !== null);
  assert.equal(result.events.length, 1);
  const event = result.events[0]!;
  assert.equal(event.symbol, "ACME");
  assert.equal(event.name, "Acme Corp");
  assert.equal(event.date, "2026-12-29");
  assert.equal(event.time, Date.UTC(2026, 11, 29, 21, 30));
  assert.equal(event.session, "after");
  assert.equal(event.status, "confirmed");
  assert.equal(event.epsEstimate, 1.25);
  assert.equal(event.revenueEstimate, 500_000_000);
});

test("market earnings fall back to bounded universe symbols with an honest gap", async () => {
  const requests: URL[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.origin === "http://market:8080") {
      if (url.searchParams.get("kind") === "calendar") {
        return new Response(JSON.stringify({ error: "invalid_kind" }), {
          status: 422,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.searchParams.get("kind") === "earnings") {
        const symbol = url.searchParams.get("symbol");
        return Response.json({
          symbol,
          earnings: [
            {
              date: "2026-12-29",
              time: Date.UTC(2026, 11, 29, 20, 0),
              session: "after",
              status: "estimated",
              epsEstimate: 2.1,
            },
            {
              date: "2027-01-15",
              epsEstimate: 3.0,
            },
          ],
        });
      }
    }
    return new Response(null, { status: 404 });
  };
  const ctx = makeContext({
    MARKET_COMPANION_TOKEN: "test-token",
    INSIGHTS_MARKET_EARNINGS_SYMBOL_LIMIT: "1",
  });
  const result = await buildMarketEarnings(ctx, {
    now: NOW,
    zone: "Europe/Berlin",
    universe: {
      configured: true,
      entries: [
        { symbol: "AAPL", name: "Apple Inc." },
        { symbol: "MSFT", name: "Microsoft Corp." },
      ],
    },
  });
  const earningsCalls = requests.filter(
    (url) => url.searchParams.get("kind") === "earnings",
  );
  assert.equal(earningsCalls.length, 1);
  assert.equal(earningsCalls[0]?.searchParams.get("symbol"), "AAPL");
  // Repeated dashboard refresh inside the short TTL reuses the cached result.
  await buildMarketEarnings(ctx, {
    now: NOW + 30_000,
    zone: "Europe/Berlin",
    universe: {
      configured: true,
      entries: [
        { symbol: "AAPL", name: "Apple Inc." },
        { symbol: "MSFT", name: "Microsoft Corp." },
      ],
    },
  });
  assert.equal(
    requests.filter((url) => url.searchParams.get("kind") === "earnings")
      .length,
    1,
  );
  assert.equal(result.configured, true);
  assert.match(result.source, /Marktuniversum/);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0]?.symbol, "AAPL");
  assert.equal(result.events[0]?.name, "Apple Inc.");
  assert.equal(result.events[0]?.date, "2026-12-29");
  assert.equal(result.events[0]?.session, "after");
  assert.equal(result.events[0]?.epsEstimate, 2.1);
  assert.ok(
    result.gaps.some(
      (gap) =>
        gap.code === "omitted" &&
        gap.message.includes("Markt-Earnings-Limit von 1"),
    ),
  );
});
