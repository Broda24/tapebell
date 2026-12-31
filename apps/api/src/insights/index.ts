import type { Context } from "../context";
import { validateScreenerRule } from "./analytics";
import { marketSessions } from "./calendar";
import {
  Diag,
  fail,
  finiteNumber,
  isValidDateString,
  json,
  parseSymbols,
  positiveInteger,
  readJsonBody,
  SYMBOL_PATTERN,
} from "./http";
import {
  alpacaConfig,
  internalBarsLimit,
  internalSymbolLimit,
  marketSettings,
  screenBatchCapacity,
} from "./market";
import {
  companionConfigured,
  fetchCalendar,
  fetchFundamentals,
  fetchNews,
  fetchOptions,
  fetchYieldCurve,
} from "./research";
import {
  buildDashboard,
  buildMarketOverview,
  buildOpportunities,
  buildPerformance,
  runScreen,
} from "./service";
import {
  dashboardUniverseLimit,
  heatmapUniverseLimit,
  loadUniverse,
  universeLimit,
} from "./universe";
import {
  createScreen,
  deleteScreen,
  EVENT_ID_PATTERN,
  getPreferences,
  getReadState,
  listScreens,
  markSeen,
  MODULE_IDS,
  putPreferences,
  SCREEN_ID_PATTERN,
  updateScreen,
  validatePreferences,
  validateScreenerName,
} from "./store";

function methodNotAllowed(allowed: string[]): Response {
  const response = fail(
    "invalid",
    405,
    `Methode nicht erlaubt; erlaubt: ${allowed.join(", ")}.`,
  );
  response.headers.set("Allow", allowed.join(", "));
  return response;
}

function queryList(value: string | null): string[] {
  return parseSymbols(value, 100).symbols;
}

function validateMarket(value: string | null): "USA" | "Europa" | "Global" {
  return value === "Europa" || value === "Global" ? value : "USA";
}

function validateZone(
  value: string | null,
): "Europe/Berlin" | "Europe/Zurich" | "America/New_York" | "UTC" {
  return value === "Europe/Zurich" ||
    value === "America/New_York" ||
    value === "UTC"
    ? value
    : "Europe/Berlin";
}

function routeSegments(pathname: string): string[] | null {
  let rest: string | null = null;
  if (pathname === "/api/insights" || pathname === "/insights") rest = "";
  else if (pathname.startsWith("/api/insights/"))
    rest = pathname.slice("/api/insights/".length);
  else if (pathname.startsWith("/insights/"))
    rest = pathname.slice("/insights/".length);
  if (rest === null) return null;
  try {
    return rest.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
}

async function configResponse(ctx: Context): Promise<Response> {
  const settings = marketSettings(ctx);
  return json({
    module: "insights",
    version: 1,
    settings: {
      indexSymbols: settings.indexSymbols,
      volatilitySymbol: settings.volatilitySymbol,
      benchmark: settings.benchmark,
    },
    sources: {
      alpacaConfigured: Boolean(alpacaConfig(ctx)),
      companionConfigured: companionConfigured(ctx),
      calendarConfigured: Boolean(ctx.env.INSIGHTS_CALENDAR_URL?.trim()),
      yieldCurveConfigured: Boolean(ctx.env.INSIGHTS_YIELD_CURVE_URL?.trim()),
      // The Phase-2 companion rejects kind=calendar/yields with 422; D25 needs
      // INSIGHTS_CALENDAR_URL / INSIGHTS_YIELD_CURVE_URL.
      companionCalendarFallbackAvailable: false,
      universeConfigured: Boolean(
        ctx.env.INSIGHTS_UNIVERSE_URL?.trim() ||
        ctx.env.INSIGHTS_UNIVERSE?.trim(),
      ),
      dedicatedNewsConfigured: Boolean(ctx.env.INSIGHTS_NEWS_URL?.trim()),
    },
    limits: {
      universe: universeLimit(ctx),
      dashboardUniverse: dashboardUniverseLimit(ctx),
      heatmapUniverse: heatmapUniverseLimit(ctx),
      screenBatchSize: Math.min(20, screenBatchCapacity(ctx)),
      screenBatchMax: screenBatchCapacity(ctx),
      internalSymbols: internalSymbolLimit(ctx),
      internalBars: internalBarsLimit(ctx),
      maxSavedScreens: 50,
      maxSeenEventsPerRequest: 200,
    },
    modules: MODULE_IDS,
    generatedAt: Date.now(),
  });
}

export async function handle(ctx: Context): Promise<Response> {
  const segments = routeSegments(ctx.url.pathname);
  if (!segments) return fail("not_found", 404, "Unbekannter Insights-Pfad.");
  const method = ctx.request.method.toUpperCase();
  const [head, id, tail] = segments;
  try {
    if (!head) {
      if (method !== "GET") return methodNotAllowed(["GET"]);
      return json({
        module: "insights",
        endpoints: [
          "GET /api/insights/config",
          "GET /api/insights/dashboard",
          "GET /api/insights/market",
          "GET /api/insights/opportunities",
          "GET /api/insights/news",
          "GET /api/insights/performance",
          "GET /api/insights/preferences",
          "PUT /api/insights/preferences",
          "GET /api/insights/seen",
          "POST /api/insights/seen",
          "GET /api/insights/screens",
          "POST /api/insights/screens",
          "PUT /api/insights/screens/:id",
          "DELETE /api/insights/screens/:id",
          "POST /api/insights/screens/run",
          "GET /api/insights/calendar",
          "GET /api/insights/fundamentals",
          "GET /api/insights/options",
        ],
      });
    }

    if (head === "config") {
      if (method !== "GET") return methodNotAllowed(["GET"]);
      return configResponse(ctx);
    }

    if (head === "dashboard") {
      if (method !== "GET") return methodNotAllowed(["GET"]);
      const parsed = parseSymbols(ctx.url.searchParams.get("symbols"), 100);
      const result = await buildDashboard(ctx, {
        symbols: parsed.symbols,
        invalidSymbols: parsed.invalid,
        omittedSymbols: parsed.omitted,
        market: validateMarket(ctx.url.searchParams.get("market")),
        zone: validateZone(ctx.url.searchParams.get("zone")),
      });
      return json(result);
    }

    if (head === "market") {
      if (method !== "GET") return methodNotAllowed(["GET"]);
      const periodRaw = ctx.url.searchParams.get("period") ?? "1D";
      if (!["1D", "1W", "1M"].includes(periodRaw)) {
        return fail("invalid", 400, "period muss 1D, 1W oder 1M sein.");
      }
      const result = await buildMarketOverview(ctx, {
        watchlist: queryList(ctx.url.searchParams.get("symbols")),
        period: periodRaw as "1D" | "1W" | "1M",
        market: validateMarket(ctx.url.searchParams.get("market")),
      });
      return json(result);
    }

    if (head === "opportunities") {
      if (method !== "GET") return methodNotAllowed(["GET"]);
      const result = await buildOpportunities(ctx, {
        portfolio: queryList(ctx.url.searchParams.get("portfolio")),
        watchlist: queryList(ctx.url.searchParams.get("watchlist")),
      });
      return json(result);
    }

    if (head === "news") {
      if (method !== "GET") return methodNotAllowed(["GET"]);
      const scope =
        ctx.url.searchParams.get("scope") === "market" ? "market" : "personal";
      const limit = positiveInteger(
        ctx.url.searchParams.get("limit"),
        30,
        1,
        60,
      );
      if (scope === "market") {
        let marketUniverseSymbols: string[] = [];
        if (companionConfigured(ctx)) {
          const universe = await loadUniverse(ctx, 50);
          marketUniverseSymbols = universe.entries.map((entry) => entry.symbol);
        }
        const result = await fetchNews(ctx, [], new Set(), new Set(), limit, {
          scope: "market",
          marketUniverseSymbols,
        });
        return json({ generatedAt: Date.now(), ...result });
      }
      const portfolio = new Set(
        queryList(ctx.url.searchParams.get("portfolio")),
      );
      const watchlist = new Set(
        queryList(ctx.url.searchParams.get("watchlist")),
      );
      const allSymbols = [...new Set([...portfolio, ...watchlist])];
      const symbols = allSymbols.slice(0, 50);
      const result = await fetchNews(
        ctx,
        symbols,
        portfolio,
        watchlist,
        limit,
        { scope: "personal" },
      );
      if (allSymbols.length > symbols.length) {
        result.gaps.push({
          area: "news",
          code: "omitted",
          message:
            "Weitere Symbole überschreiten das Nachrichten-Symbollimit von 50 und wurden nicht für die Suche verwendet.",
          symbols: allSymbols.slice(50, 70),
        });
      }
      return json({ generatedAt: Date.now(), ...result });
    }

    if (head === "performance") {
      if (method !== "GET") return methodNotAllowed(["GET"]);
      const rangeRaw = ctx.url.searchParams.get("range") ?? "1M";
      const range = ["1W", "1M", "3M", "6M", "1Y", "YTD"].includes(rangeRaw)
        ? rangeRaw
        : "1M";
      const benchmarkRaw = (
        ctx.url.searchParams.get("benchmark") ?? marketSettings(ctx).benchmark
      ).toUpperCase();
      const benchmark = SYMBOL_PATTERN.test(benchmarkRaw)
        ? benchmarkRaw
        : marketSettings(ctx).benchmark;
      const currencyRaw = (
        ctx.url.searchParams.get("currency") ?? "EUR"
      ).toUpperCase();
      const currency = ["EUR", "CHF", "USD", "GBP"].includes(currencyRaw)
        ? currencyRaw
        : "EUR";
      const result = await buildPerformance(ctx, range, benchmark, currency);
      return json({ generatedAt: Date.now(), ...result });
    }

    if (head === "preferences") {
      if (method === "GET") {
        const current = await getPreferences(ctx.db, ctx.owner);
        return json(current);
      }
      if (method === "PUT" || method === "POST") {
        const body = await readJsonBody(ctx.request);
        if (!body.ok) return body.response;
        const rec =
          body.data &&
          typeof body.data === "object" &&
          !Array.isArray(body.data)
            ? (body.data as Record<string, unknown>)
            : null;
        if (!rec)
          return fail(
            "invalid",
            400,
            "Objekt mit prefs und revision erwartet.",
          );
        const valid = validatePreferences(rec.prefs);
        if (!valid.ok) return fail("invalid", 400, valid.message);
        const revision = rec.revision;
        if (
          typeof revision !== "number" ||
          !Number.isInteger(revision) ||
          revision < 0
        ) {
          return fail(
            "invalid",
            400,
            "revision muss eine ganze Zahl ab 0 sein.",
          );
        }
        const saved = await putPreferences(
          ctx.db,
          ctx.owner,
          valid.prefs,
          revision,
        );
        if (!saved.ok) {
          return json(
            {
              error: "conflict",
              message: "Präferenzen wurden inzwischen geändert.",
              currentRevision: saved.currentRevision,
            },
            409,
          );
        }
        return json({
          prefs: valid.prefs,
          revision: saved.revision,
          updatedAt: saved.updatedAt,
        });
      }
      return methodNotAllowed(["GET", "PUT", "POST"]);
    }

    if (head === "seen") {
      if (method === "GET") {
        return json(await getReadState(ctx.db, ctx.owner));
      }
      if (method === "POST") {
        const body = await readJsonBody(ctx.request);
        if (!body.ok) return body.response;
        const rec =
          body.data &&
          typeof body.data === "object" &&
          !Array.isArray(body.data)
            ? (body.data as Record<string, unknown>)
            : null;
        if (!rec || !Array.isArray(rec.events)) {
          return fail("invalid", 400, "events-Liste erwartet.");
        }
        if (rec.events.length > 200)
          return fail("invalid", 400, "Höchstens 200 Ereignisse pro Anfrage.");
        if (rec.advance !== undefined && typeof rec.advance !== "boolean") {
          return fail("invalid", 400, "advance muss ein Wahrheitswert sein.");
        }
        const advance = rec.advance === true;
        const now = Date.now();
        const events: { id: string; time: number }[] = [];
        const seenIds = new Set<string>();
        for (const raw of rec.events) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            return fail("invalid", 400, "Jedes Ereignis braucht id und time.");
          }
          const item = raw as Record<string, unknown>;
          const idValue = item.id;
          const timeValue = finiteNumber(item.time);
          if (
            typeof idValue !== "string" ||
            !EVENT_ID_PATTERN.test(idValue) ||
            timeValue === null
          ) {
            return fail("invalid", 400, "Ungültige Ereignis-ID oder Zeit.");
          }
          if (seenIds.has(idValue)) continue;
          seenIds.add(idValue);
          events.push({
            id: idValue,
            time: Math.max(0, Math.min(now, Math.round(timeValue))),
          });
        }
        const result = await markSeen(ctx.db, ctx.owner, events, now, advance);
        const state = await getReadState(ctx.db, ctx.owner);
        return json({
          lastSeenAt: result.lastSeenAt,
          marked: result.marked,
          seenCount: state.seenCount,
          seenIds: state.seenIds,
        });
      }
      return methodNotAllowed(["GET", "POST"]);
    }

    if (head === "screens") {
      if (!id) {
        if (method === "GET") {
          return json({ screens: await listScreens(ctx.db, ctx.owner) });
        }
        if (method === "POST") {
          const body = await readJsonBody(ctx.request);
          if (!body.ok) return body.response;
          const rec =
            body.data &&
            typeof body.data === "object" &&
            !Array.isArray(body.data)
              ? (body.data as Record<string, unknown>)
              : null;
          if (!rec)
            return fail("invalid", 400, "Objekt mit name und rule erwartet.");
          const name = validateScreenerName(rec.name);
          if (!name)
            return fail(
              "invalid",
              400,
              "Name muss 1 bis 80 Zeichen lang sein.",
            );
          const valid = validateScreenerRule(rec.rule);
          if (!valid.ok) return fail("invalid", 400, valid.message);
          const created = await createScreen(
            ctx.db,
            ctx.owner,
            name,
            valid.rule,
          );
          if (!created.ok)
            return fail("conflict", 409, "Maximal 50 gespeicherte Screens.");
          return json({ screen: created.screen }, 201);
        }
        return methodNotAllowed(["GET", "POST"]);
      }
      if (id === "run") {
        if (tail?.length) return fail("not_found", 404);
        if (method !== "POST") return methodNotAllowed(["POST"]);
        const body = await readJsonBody(ctx.request);
        if (!body.ok) return body.response;
        const rec =
          body.data &&
          typeof body.data === "object" &&
          !Array.isArray(body.data)
            ? (body.data as Record<string, unknown>)
            : null;
        if (!rec)
          return fail("invalid", 400, "Objekt mit rule und symbols erwartet.");
        const valid = validateScreenerRule(rec.rule);
        if (!valid.ok) return fail("invalid", 400, valid.message);
        if (rec.symbols !== undefined && !Array.isArray(rec.symbols)) {
          return fail("invalid", 400, "symbols muss eine Liste sein.");
        }
        const rawSymbols = Array.isArray(rec.symbols)
          ? rec.symbols.filter((s): s is string => typeof s === "string")
          : [];
        const parsed = parseSymbols(rawSymbols.join(","), 100);
        if (parsed.invalid.length)
          return fail("invalid", 400, "symbols enthält ungültige Symbole.");
        const batchRaw = rec.batchSize;
        if (
          batchRaw !== undefined &&
          (typeof batchRaw !== "number" ||
            !Number.isInteger(batchRaw) ||
            batchRaw < 1 ||
            batchRaw > 40)
        ) {
          return fail(
            "invalid",
            400,
            "batchSize muss eine ganze Zahl von 1 bis 40 sein.",
          );
        }
        const batchSize = batchRaw === undefined ? 20 : batchRaw;
        const offsetRaw = rec.offset;
        if (
          offsetRaw !== undefined &&
          (typeof offsetRaw !== "number" ||
            !Number.isInteger(offsetRaw) ||
            offsetRaw < 0 ||
            offsetRaw > 1_000_000)
        ) {
          return fail(
            "invalid",
            400,
            "offset muss eine ganze Zahl von 0 bis 1000000 sein.",
          );
        }
        const offset = offsetRaw === undefined ? 0 : offsetRaw;
        const cursorRaw = rec.cursor;
        if (
          cursorRaw !== undefined &&
          cursorRaw !== null &&
          (typeof cursorRaw !== "string" ||
            cursorRaw.length > 300 ||
            /[\u0000-\u001f\u007f]/.test(cursorRaw))
        ) {
          return fail("invalid", 400, "cursor ist ungültig.");
        }
        const cursor =
          typeof cursorRaw === "string" && cursorRaw.trim()
            ? cursorRaw.trim()
            : null;
        const result = await runScreen(ctx, {
          rule: valid.rule,
          watchlistInput: parsed.symbols,
          batchSize,
          offset,
          cursor,
        });
        return json({ ...result, omittedWatchlistSymbols: parsed.omitted });
      }
      if (tail && tail.length > 0) {
        if (tail.length === 1 && tail[0] === "delete") {
          if (method !== "POST") return methodNotAllowed(["POST"]);
          if (!SCREEN_ID_PATTERN.test(id))
            return fail("invalid", 400, "Ungültige Screen-ID.");
          const body = await readJsonBody(ctx.request);
          if (!body.ok) return body.response;
          const rec =
            body.data &&
            typeof body.data === "object" &&
            !Array.isArray(body.data)
              ? (body.data as Record<string, unknown>)
              : null;
          const revision = rec ? rec.revision : null;
          if (
            typeof revision !== "number" ||
            !Number.isInteger(revision) ||
            revision < 1
          ) {
            return fail(
              "invalid",
              400,
              "revision muss eine positive ganze Zahl sein.",
            );
          }
          const deleted = await deleteScreen(ctx.db, ctx.owner, id, revision);
          if (!deleted.ok) {
            if (deleted.reason === "not_found")
              return fail("not_found", 404, "Screen nicht gefunden.");
            return fail("conflict", 409, "Screen wurde inzwischen geändert.");
          }
          return json({ ok: true });
        }
        return fail("not_found", 404);
      }
      if (!SCREEN_ID_PATTERN.test(id))
        return fail("invalid", 400, "Ungültige Screen-ID.");
      if (method === "PUT" || method === "POST") {
        const body = await readJsonBody(ctx.request);
        if (!body.ok) return body.response;
        const rec =
          body.data &&
          typeof body.data === "object" &&
          !Array.isArray(body.data)
            ? (body.data as Record<string, unknown>)
            : null;
        if (!rec)
          return fail(
            "invalid",
            400,
            "Objekt mit name, rule und revision erwartet.",
          );
        const name = validateScreenerName(rec.name);
        if (!name)
          return fail("invalid", 400, "Name muss 1 bis 80 Zeichen lang sein.");
        const valid = validateScreenerRule(rec.rule);
        if (!valid.ok) return fail("invalid", 400, valid.message);
        const revision = rec.revision;
        if (
          typeof revision !== "number" ||
          !Number.isInteger(revision) ||
          revision < 1
        ) {
          return fail(
            "invalid",
            400,
            "revision muss eine positive ganze Zahl sein.",
          );
        }
        const updated = await updateScreen(
          ctx.db,
          ctx.owner,
          id,
          name,
          valid.rule,
          revision,
        );
        if (!updated.ok) {
          if (updated.reason === "not_found")
            return fail("not_found", 404, "Screen nicht gefunden.");
          return json(
            {
              error: "conflict",
              message: "Screen wurde inzwischen geändert.",
              currentRevision: updated.currentRevision ?? null,
            },
            409,
          );
        }
        return json({ screen: updated.screen });
      }
      if (method === "DELETE") {
        const revision = Number(ctx.url.searchParams.get("revision"));
        if (!Number.isInteger(revision) || revision < 1) {
          return fail(
            "invalid",
            400,
            "Query-Parameter revision (positive ganze Zahl) erforderlich.",
          );
        }
        const deleted = await deleteScreen(ctx.db, ctx.owner, id, revision);
        if (!deleted.ok) {
          if (deleted.reason === "not_found")
            return fail("not_found", 404, "Screen nicht gefunden.");
          return fail("conflict", 409, "Screen wurde inzwischen geändert.");
        }
        return json({ ok: true });
      }
      return methodNotAllowed(["PUT", "DELETE", "POST"]);
    }

    if (head === "calendar") {
      if (method !== "GET") return methodNotAllowed(["GET"]);
      const now = Date.now();
      const defaultFrom = new Date(now - 7 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const defaultTo = new Date(now + 30 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const from = ctx.url.searchParams.get("from") ?? defaultFrom;
      const to = ctx.url.searchParams.get("to") ?? defaultTo;
      if (!isValidDateString(from) || !isValidDateString(to)) {
        return fail(
          "invalid",
          400,
          "from und to müssen gültige Daten im Format YYYY-MM-DD sein.",
        );
      }
      const fromMs = Date.parse(`${from}T00:00:00Z`);
      const toMs = Date.parse(`${to}T00:00:00Z`);
      if (fromMs > toMs)
        return fail("invalid", 400, "from darf nicht nach to liegen.");
      if (toMs - fromMs > 400 * 86_400_000)
        return fail("invalid", 400, "Zeitraum höchstens 400 Tage.");
      const allowedTypes = [
        "macro",
        "centralbank",
        "dividend",
        "earnings",
        "other",
      ];
      const typesRaw = (
        ctx.url.searchParams.get("types") ?? allowedTypes.join(",")
      )
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      const invalidTypes = typesRaw.filter((t) => !allowedTypes.includes(t));
      if (invalidTypes.length)
        return fail(
          "invalid",
          400,
          `Unbekannte Kalendertypen: ${invalidTypes.join(", ")}.`,
        );
      const [calendar, yields] = await Promise.all([
        fetchCalendar(ctx, from, to, typesRaw),
        fetchYieldCurve(ctx),
      ]);
      const diag = new Diag();
      for (const gap of [...calendar.gaps, ...yields.gaps])
        diag.gap(gap.area, gap.code, gap.message, gap.symbols);
      diag.source({
        name: calendar.source,
        role: "Makrokalender",
        configured: calendar.configured,
        ok: calendar.asOf !== null,
        asOf: calendar.asOf,
      });
      diag.source({
        name: yields.curve.source ?? "Zinskurve",
        role: "Zinskurve",
        configured: yields.configured,
        ok: yields.curve.available,
        asOf: yields.curve.asOf,
        ...(yields.curve.reason ? { message: yields.curve.reason } : {}),
      });
      return json({
        generatedAt: now,
        range: { from, to },
        events: calendar.events,
        yieldCurve: yields.curve,
        ...diag.toJSON(),
      });
    }

    if (head === "fundamentals") {
      if (method !== "GET") return methodNotAllowed(["GET"]);
      const symbol = (ctx.url.searchParams.get("symbol") ?? "")
        .trim()
        .toUpperCase();
      if (!SYMBOL_PATTERN.test(symbol))
        return fail("invalid", 400, "Gültiges Symbol erforderlich.");
      const result = await fetchFundamentals(ctx, symbol);
      return json({ generatedAt: Date.now(), ...result });
    }

    if (head === "options-activity") {
      if (method !== "GET") return methodNotAllowed(["GET"]);
      const now = Date.now();
      const symbols = queryList(ctx.url.searchParams.get("symbols")).slice(0, 3);
      const diag = new Diag();
      if (!symbols.length) {
        diag.gap(
          "options",
          "unconfigured",
          "Keine Symbole für die Optionsaktivität übergeben (Watchlist leer).",
        );
        return json({
          generatedAt: now,
          items: [],
          ...diag.toJSON(),
        });
      }
      const results = await Promise.all(
        symbols.map((symbol) => fetchOptions(ctx, symbol, null, "activity")),
      );
      const items: Array<Record<string, unknown>> = [];
      let ok = false;
      let asOf: number | null = null;
      for (const result of results) {
        for (const gap of result.gaps)
          diag.gap(gap.area, gap.code, gap.message, gap.symbols);
        if (!result.chain) continue;
        ok = true;
        if (result.chain.asOf !== null)
          asOf = asOf === null ? result.chain.asOf : Math.max(asOf, result.chain.asOf);
        for (const contract of [...result.chain.calls, ...result.chain.puts]) {
          const volume = contract.volume;
          const price =
            contract.mark !== null && contract.mark > 0
              ? contract.mark
              : contract.last !== null && contract.last > 0
                ? contract.last
                : null;
          if (
            volume === null ||
            volume <= 0 ||
            price === null ||
            contract.multiplier <= 0
          )
            continue;
          const premium = volume * price * contract.multiplier;
          if (!Number.isFinite(premium) || premium <= 0) continue;
          items.push({
            id: `${result.symbol}:${contract.contractSymbol ?? `${contract.type}:${contract.expiration}:${contract.strike}`}`,
            symbol: result.symbol,
            type: contract.type,
            contract: `${contract.strike} ${contract.type === "call" ? "Call" : "Put"}`,
            strike: contract.strike,
            expiration: contract.expiration,
            premium,
            currency: contract.currency,
            volume,
            openInterest: contract.openInterest,
            price,
            priceBasis:
              contract.mark !== null && contract.mark > 0 ? "mark" : "last",
            asOf: result.chain.asOf,
            delayed: result.chain.delayed,
            source: result.chain.source,
            feed: result.chain.feed,
          });
        }
      }
      items.sort(
        (a, b) => Number(b.premium) - Number(a.premium),
      );
      diag.source({
        name: "yfinance Companion (options)",
        role: "Optionsketten-Aktivität (geschätzt: Volumen × Preis aus Kettensnapshot, kein Tick-Handel)",
        configured: !results.some((result) =>
          result.gaps.some((gap) => gap.code === "unconfigured"),
        ),
        ok,
        asOf,
      });
      return json({
        generatedAt: now,
        basis: "option-chain-snapshot",
        successfulSymbols: symbols.filter((_, index) => results[index]?.chain),
        items: items.slice(0, 8),
        ...diag.toJSON(),
      });
    }

    if (head === "options") {
      if (method !== "GET") return methodNotAllowed(["GET"]);
      const symbol = (ctx.url.searchParams.get("symbol") ?? "")
        .trim()
        .toUpperCase();
      if (!SYMBOL_PATTERN.test(symbol))
        return fail("invalid", 400, "Gültiges Symbol erforderlich.");
      const expirationRaw = ctx.url.searchParams.get("expiration");
      let expiration: string | null = null;
      if (expirationRaw !== null && expirationRaw !== "") {
        if (!isValidDateString(expirationRaw))
          return fail("invalid", 400, "expiration muss YYYY-MM-DD sein.");
        expiration = expirationRaw;
      }
      const result = await fetchOptions(ctx, symbol, expiration);
      return json({ generatedAt: Date.now(), ...result });
    }

    return fail("not_found", 404, "Unbekannter Insights-Pfad.");
  } catch (error) {
    console.error(
      "Insights-Anfrage fehlgeschlagen:",
      error instanceof Error ? error.name : "Fehler",
    );
    return fail(
      "unavailable",
      503,
      "Insights-Dienst vorübergehend nicht verfügbar.",
    );
  }
}

// Keep the side-effect free import of marketSessions available for tests of the documented session helper.
export { marketSessions };
