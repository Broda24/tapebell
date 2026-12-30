import type { Context } from "../context";
import {
  computeScreenerRow,
  computeSentiment,
  evaluateCondition,
  portfolioDayPercent,
  ruleMatches,
  SCREENER_FIELDS,
  sortScreenerRows,
} from "./analytics";
import { marketSessions } from "./calendar";
import { Diag, positiveInteger, SYMBOL_PATTERN } from "./http";
import { buildMarketEarnings } from "./marketEarnings";
import {
  alpacaConfig,
  benchmarkClasses,
  fetchDailyBars,
  fetchFinanceSummary,
  fetchQuotes,
  fetchPortfolioPerformance,
  finalizeQuotes,
  indexLabel,
  tradingDate,
  internalBarsLimit,
  internalSymbolLimit,
  marketSettings,
  mergeBarsBatches,
  mergeQuoteBatches,
  screenBatchCapacity,
} from "./market";
import { fetchEarnings, upcomingEarnings } from "./research";
import { getReadState, listScreens, loadTodayItems } from "./store";
import type {
  BarsBatch,
  DailyBar,
  Gap,
  IndexQuote,
  Quote,
  QuoteBatch,
  RiskItem,
  ScreenerRow,
  ScreenerRule,
  ScreenerSeries,
  Sentiment,
} from "./types";
import {
  dashboardUniverseLimit,
  heatmapUniverseLimit,
  loadUniverse,
  loadUniverseBatch,
  universeLimit,
  type UniverseEntry,
} from "./universe";

export type DashboardResult = Record<string, unknown>;
export type MarketResult = Record<string, unknown>;
export type OpportunityResult = Record<string, unknown>;
export type ScreenRunResult = Record<string, unknown>;

export function emptyQuote(symbol: string, source: string): Quote {
  return {
    symbol,
    price: null,
    previousClose: null,
    change: null,
    changePercent: null,
    bid: null,
    ask: null,
    time: null,
    feed: null,
    delayed: null,
    currency: null,
    source,
  };
}

function addQuoteGaps(
  diag: Diag,
  quoteGaps: { symbol: string; message: string }[],
  area = "quotes",
) {
  const grouped = new Map<string, string[]>();
  for (const item of quoteGaps) {
    const list = grouped.get(item.message) ?? [];
    list.push(item.symbol);
    grouped.set(item.message, list);
  }
  for (const [message, symbols] of grouped) {
    diag.gap(
      area,
      "partial",
      `Keine Kursdaten für ${symbols.length} Symbol(e): ${message}`,
      symbols.slice(0, 60),
    );
  }
}

function addBatchGaps(
  diag: Diag,
  area: string,
  failed: { symbol: string; message: string }[],
  omitted: string[],
  total: number,
) {
  if (!failed.length && !omitted.length) return;
  const grouped = new Map<string, string[]>();
  for (const item of failed) {
    const list = grouped.get(item.message) ?? [];
    list.push(item.symbol);
    grouped.set(item.message, list);
  }
  if (omitted.length)
    grouped.set("Limit der internen Marktroute erreicht.", omitted);
  for (const [message, symbols] of grouped) {
    const missingCount = symbols.length;
    diag.gap(
      area,
      omitted.length === missingCount ? "omitted" : "partial",
      `${missingCount} von ${total} Symbolen ohne vollständige Daten: ${message}`,
      symbols.slice(0, 60),
    );
  }
}

/**
 * Fetch more user symbols than one internal-route call may serve by issuing
 * bounded sequential waves, each within the configured per-call limit. Symbols
 * beyond the wave budget stay explicitly omitted (never silently dropped).
 */
async function fetchQuotesInWaves(
  ctx: Context,
  symbols: string[],
  chunkSize: number,
  maxWaves: number,
): Promise<QuoteBatch> {
  const size = Math.max(1, Math.trunc(chunkSize));
  const capped = symbols.slice(0, size * Math.max(1, Math.trunc(maxWaves)));
  const skipped = symbols.slice(capped.length);
  let merged: QuoteBatch | null = null;
  for (let index = 0; index < capped.length; index += size) {
    const chunk = capped.slice(index, index + size);
    const batch = await fetchQuotes(ctx, chunk, chunk.length);
    merged = merged ? mergeQuoteBatches(merged, batch) : batch;
  }
  if (!merged) {
    return {
      quotes: {},
      failed: [],
      omitted: skipped,
      source: "market.quote",
      configured: true,
      ok: false,
      asOf: null,
    };
  }
  return { ...merged, omitted: [...merged.omitted, ...skipped] };
}

async function fetchDailyBarsInWaves(
  ctx: Context,
  symbols: string[],
  lookbackDays: number,
  chunkSize: number,
  maxWaves: number,
): Promise<BarsBatch> {
  const size = Math.max(1, Math.trunc(chunkSize));
  const capped = symbols.slice(0, size * Math.max(1, Math.trunc(maxWaves)));
  const skipped = symbols.slice(capped.length);
  let merged: BarsBatch | null = null;
  for (let index = 0; index < capped.length; index += size) {
    const chunk = capped.slice(index, index + size);
    const batch = await fetchDailyBars(ctx, chunk, lookbackDays, chunk.length);
    merged = merged ? mergeBarsBatches(merged, batch) : batch;
  }
  if (!merged) {
    return {
      bars: {},
      failed: [],
      omitted: skipped,
      source: "market.bars",
      configured: true,
      ok: false,
      asOf: null,
    };
  }
  return { ...merged, omitted: [...merged.omitted, ...skipped] };
}

function quoteMetaMap(
  universe: UniverseEntry[],
): Map<string, { name: string | null; sector: string | null }> {
  return new Map(
    universe.map((e) => [e.symbol, { name: e.name, sector: e.sector }]),
  );
}

function riskItems(
  positions: {
    symbol: string;
    quantity: number;
    value: number | null;
    price: number | null;
    currency: string | null;
  }[],
  portfolioValue: number | null,
  portfolioCurrency: string | null,
): RiskItem[] {
  const risks: RiskItem[] = [];
  const missing = positions.filter((p) => p.price === null || p.value === null);
  if (missing.length) {
    risks.push({
      id: "risk-missing-valuation",
      severity: "warning",
      title: "Bewertung unvollständig",
      detail: `Für ${missing.map((p) => p.symbol).join(", ")} fehlt ein passender Kurs oder eine gleiche Währung; Positionswerte bleiben offen.`,
    });
  }
  if (portfolioValue !== null && portfolioValue > 0) {
    const weighted = positions
      .filter((p) => p.value !== null)
      .map((p) => ({
        symbol: p.symbol,
        weight: (p.value as number) / portfolioValue,
      }))
      .sort((a, b) => b.weight - a.weight);
    const top = weighted[0];
    if (top && top.weight > 0.25) {
      risks.push({
        id: `risk-concentration-${top.symbol}`,
        severity: top.weight > 0.4 ? "warning" : "info",
        title: `Konzentration ${top.symbol}`,
        detail: `${top.symbol} bindet ${(top.weight * 100).toFixed(1)} % des gemeldeten Depotwerts (${portfolioCurrency ?? "Währung unbekannt"}). Einfache Berechnung aus Positionswerten, keine vollständige Risikokennzahl.`,
      });
    }
  }
  return risks;
}

/* ------------------------------------------------------------------ */
/* D00 dashboard                                                       */
/* ------------------------------------------------------------------ */

export async function buildDashboard(
  ctx: Context,
  params: {
    symbols: string[];
    invalidSymbols: string[];
    omittedSymbols: string[];
    market: string;
    zone: string;
  },
): Promise<DashboardResult> {
  const now = Date.now();
  const diag = new Diag();
  const watchlistSymbols = params.symbols.slice(0, 100);
  if (params.invalidSymbols.length) {
    diag.gap(
      "watchlist",
      "partial",
      "Ungültige Symbole wurden ignoriert.",
      params.invalidSymbols,
    );
  }
  if (params.omittedSymbols.length) {
    diag.gap(
      "watchlist",
      "omitted",
      "Watchlist überschreitet 100 Symbole; weitere Symbole wurden nicht geladen.",
      params.omittedSymbols,
    );
  }
  const sessions = marketSessions(params.market, now);
  const zone = [
    "Europe/Berlin",
    "Europe/Zurich",
    "America/New_York",
    "UTC",
  ].includes(params.zone)
    ? params.zone
    : "Europe/Berlin";
  const settings = marketSettings(ctx);
  // D00 breadth uses a bounded sample of the universe; the full total is kept
  // in universe.total so partial coverage is reported honestly.
  const sampleUniverseLimit = dashboardUniverseLimit(ctx);
  const earningsLimit = positiveInteger(
    ctx.env.INSIGHTS_EARNINGS_SYMBOL_LIMIT,
    10,
    1,
    20,
  );

  const [finance, universe, todayItems, readState, classes] = await Promise.all([
    fetchFinanceSummary(ctx),
    loadUniverse(ctx, sampleUniverseLimit),
    loadTodayItems(ctx.db, ctx.owner),
    getReadState(ctx.db, ctx.owner),
    benchmarkClasses(ctx, settings.indexSymbols),
  ]);
  for (const gap of universe.gaps)
    diag.gap(gap.area, gap.code, gap.message, gap.symbols);
  for (const message of todayItems.gaps)
    diag.gap("today", "unavailable", message);
  if (!finance.ok) diag.gap("portfolio", "unavailable", finance.message);

  const portfolioSymbols = finance.ok
    ? [
        ...new Set(
          finance.summary.positions
            .map((p) => p.symbol)
            .filter((s) => SYMBOL_PATTERN.test(s)),
        ),
      ]
    : [];
  const targetSymbols: string[] = [];
  const seen = new Set<string>();
  for (const symbol of [
    ...watchlistSymbols,
    ...portfolioSymbols,
    ...settings.indexSymbols,
    settings.volatilitySymbol,
    settings.benchmark,
    ...universe.entries.map((e) => e.symbol),
  ]) {
    if (!symbol || seen.has(symbol)) continue;
    seen.add(symbol);
    targetSymbols.push(symbol);
  }

  const allUserSymbols = [
    ...new Set([...watchlistSymbols, ...portfolioSymbols]),
  ];
  const barSymbols = allUserSymbols.slice(0, 60);
  const alpaca = Boolean(alpacaConfig(ctx));
  const marketRefSymbols = [
    ...new Set([
      ...settings.indexSymbols,
      settings.benchmark,
      settings.volatilitySymbol,
    ]),
  ];
  const indexBarSymbols = [
    ...new Set([...settings.indexSymbols, settings.benchmark]),
  ];
  const symbolLimit = internalSymbolLimit(ctx);
  const barLimit = internalBarsLimit(ctx);
  // Without Alpaca snapshots the shared quote route returns no previousClose
  // and enforces the small internal symbol/bar budgets. Fetch indices,
  // benchmark and volatility separately so watchlist symbols cannot starve
  // them; load user symbols in bounded waves (default up to 60) and index /
  // benchmark daily bars for their previous close. Universe entries without
  // daily bars are not quoted here because their daily change would stay null.
  const [coreQuoteBatch, refQuoteBatch, baseBarsBatch, indexBarsBatch] =
    await Promise.all([
      alpaca
        ? fetchQuotes(ctx, targetSymbols, 220)
        : fetchQuotesInWaves(ctx, barSymbols, symbolLimit, 3),
      !alpaca && marketRefSymbols.length
        ? fetchQuotes(ctx, marketRefSymbols, marketRefSymbols.length)
        : Promise.resolve(null),
      alpaca
        ? fetchDailyBars(ctx, barSymbols, 45, 60)
        : fetchDailyBarsInWaves(ctx, barSymbols, 45, barLimit, 5),
      !alpaca && indexBarSymbols.length
        ? fetchDailyBars(ctx, indexBarSymbols, 45, indexBarSymbols.length)
        : Promise.resolve(null),
    ]);
  const quoteBatch = refQuoteBatch
    ? mergeQuoteBatches(coreQuoteBatch, refQuoteBatch)
    : coreQuoteBatch;
  const barsBatch = indexBarsBatch
    ? mergeBarsBatches(baseBarsBatch, indexBarsBatch)
    : baseBarsBatch;
  const allBarSymbols = [
    ...new Set([...barSymbols, ...(indexBarsBatch ? indexBarSymbols : [])]),
  ];
  const evaluationSymbols = alpaca
    ? targetSymbols
    : [...new Set([...barSymbols, ...marketRefSymbols])];
  diag.source({
    name: quoteBatch.source,
    role: "Kurse",
    configured: true,
    ok: quoteBatch.ok,
    asOf: quoteBatch.asOf,
    ...(quoteBatch.failed.length
      ? { message: `${quoteBatch.failed.length} Symbole ohne Kurs` }
      : {}),
  });
  diag.source({
    name: barsBatch.source,
    role: "Tagesbars (Sparklines, Vortag)",
    configured: true,
    ok: barsBatch.ok,
    asOf: barsBatch.asOf,
    ...(barsBatch.failed.length || barsBatch.omitted.length
      ? {
          message: `${barsBatch.failed.length + barsBatch.omitted.length} Symbole unvollständig`,
        }
      : {}),
  });
  diag.source({
    name: universe.source,
    role: "Marktuniversum",
    configured: universe.configured,
    ok: universe.entries.length > 0,
    asOf: universe.asOf,
  });
  diag.source({
    name: "finance.summary (/api/finance/summary)",
    role: "Depot",
    configured: true,
    ok: finance.ok,
    asOf: finance.ok ? now : null,
    ...(finance.ok ? {} : { message: finance.message }),
  });

  const finalized = finalizeQuotes(evaluationSymbols, quoteBatch, barsBatch);
  const quotes = finalized.quotes;
  addQuoteGaps(diag, finalized.gaps);
  if (quoteBatch.omitted.length) {
    diag.gap(
      "quotes",
      "omitted",
      `${quoteBatch.omitted.length} Symbole überschreiten das Kurslimit der internen Marktroute (INSIGHTS_INTERNAL_SYMBOL_LIMIT=${symbolLimit}${alpaca ? "" : ", Alpaca nicht konfiguriert"}) und wurden nicht abgefragt.`,
      quoteBatch.omitted.slice(0, 60),
    );
  }
  addBatchGaps(
    diag,
    "bars",
    barsBatch.failed,
    barsBatch.omitted,
    allBarSymbols.length,
  );
  if (!alpaca && allUserSymbols.length > barSymbols.length) {
    const omittedUserSymbols = allUserSymbols.slice(barSymbols.length);
    diag.gap(
      "quotes",
      "omitted",
      `${omittedUserSymbols.length} weitere Watchlist-/Depot-Symbole überschreiten das Dashboard-Limit von 60 (Alpaca nicht konfiguriert) und wurden nicht geladen.`,
      omittedUserSymbols.slice(0, 60),
    );
  }
  if (!alpaca && universe.configured && universe.entries.length > 0) {
    const userSet = new Set(barSymbols);
    const uncoveredUniverse = universe.entries
      .map((entry) => entry.symbol)
      .filter(
        (symbol) => !userSet.has(symbol) && !marketRefSymbols.includes(symbol),
      );
    if (uncoveredUniverse.length > 0) {
      diag.gap(
        "universe",
        "partial",
        `Alpaca ist nicht konfiguriert: Für ${uncoveredUniverse.length} Universumstitel werden im Dashboard keine Tagesbars geladen; die Marktbreite nutzt daher nur Titel mit Kurs und Tagesbar (z. B. aus Watchlist/Depot). Für die volle Universumsabdeckung Alpaca konfigurieren.`,
        uncoveredUniverse.slice(0, 60),
      );
    }
  }
  if (targetSymbols.length > 220) {
    diag.gap(
      "quotes",
      "omitted",
      "Symbolbudget von 220 überschritten; weitere Symbole wurden nicht geladen.",
    );
  }

  // Indices and volatility.
  const indices: IndexQuote[] = settings.indexSymbols.map((symbol) => {
    const quote = quotes[symbol];
    const assetClass = classes.get(symbol) ?? null;
    if (!quote || quote.price === null) {
      diag.gap(
        "indices",
        "unavailable",
        `Index ${symbol} ohne belastbaren Kurs.`,
        [symbol],
      );
      return {
        ...emptyQuote(symbol, "nicht verfügbar"),
        label: indexLabel(symbol),
        assetClass,
      };
    }
    if (quote.changePercent === null) {
      diag.gap(
        "indices",
        "partial",
        `Index ${symbol}: Vortagesschluss fehlt, Tagesänderung nicht berechenbar.`,
        [symbol],
      );
    }
    return { ...quote, label: indexLabel(symbol), assetClass };
  });
  const volatilityQuote = quotes[settings.volatilitySymbol] ?? null;
  if (!volatilityQuote || volatilityQuote.price === null) {
    diag.gap(
      "volatility",
      "unavailable",
      `Volatilitätsreihe ${settings.volatilitySymbol} nicht verfügbar.`,
      [settings.volatilitySymbol],
    );
  }

  // Watchlist rows with sparklines and alert context.
  const alertBySymbol = new Map<
    string,
    { active: number; lastEventAt: number | null }
  >();
  for (const alert of todayItems.alerts) {
    if (!alert.symbol) continue;
    const current = alertBySymbol.get(alert.symbol) ?? {
      active: 0,
      lastEventAt: null,
    };
    if (alert.enabled !== false) current.active += 1;
    if (alert.lastEventAt !== null)
      current.lastEventAt = Math.max(
        current.lastEventAt ?? 0,
        alert.lastEventAt,
      );
    alertBySymbol.set(alert.symbol, current);
  }
  const watchlist = watchlistSymbols.map((symbol) => {
    const quote = quotes[symbol] ?? null;
    const bars = barsBatch.bars[symbol] ?? [];
    const alert = alertBySymbol.get(symbol) ?? { active: 0, lastEventAt: null };
    return {
      symbol,
      price: quote?.price ?? null,
      previousClose: quote?.previousClose ?? null,
      change: quote?.change ?? null,
      changePercent: quote?.changePercent ?? null,
      currency: quote?.currency ?? null,
      time: quote?.time ?? null,
      feed: quote?.feed ?? null,
      delayed: quote?.delayed ?? null,
      source: quote?.source ?? null,
      sparkline: bars.length ? bars.slice(-20).map((b) => b.close) : null,
      alerts: alert,
    };
  });

  // Portfolio enrichment and simple risks.
  let portfolio: Record<string, unknown>;
  const risks: RiskItem[] = [];
  if (finance.ok) {
    const summary = finance.summary;
    const dayPercent = portfolioDayPercent(summary.value, summary.day);
    const positions = summary.positions.map((position) => {
      const quote = quotes[position.symbol] ?? null;
      const sameCurrency =
        quote?.currency !== null &&
        quote?.currency !== undefined &&
        quote.currency.toUpperCase() === summary.currency.toUpperCase();
      const value =
        quote?.price !== null && quote?.price !== undefined && sameCurrency
          ? quote.price * position.quantity
          : null;
      if (quote && quote.price !== null && !sameCurrency) {
        diag.gap(
          "portfolio",
          "partial",
          `Position ${position.symbol}: Kurswährung ${quote.currency ?? "unbekannt"} weicht von Depotwährung ${summary.currency} ab; Umrechnung (FX) fehlt.`,
        );
      }
      return {
        symbol: position.symbol,
        quantity: position.quantity,
        price: quote?.price ?? null,
        currency: quote?.currency ?? null,
        changePercent: quote?.changePercent ?? null,
        value,
        time: quote?.time ?? null,
        source: quote?.source ?? null,
      };
    });
    risks.push(...riskItems(positions, summary.value, summary.currency));
    portfolio = {
      available: true,
      value: summary.value,
      day: summary.day,
      dayPercent,
      currency: summary.currency,
      positions,
      source: summary.source ?? "finance.summary",
      asOf: summary.asOf ?? now,
      gap: null,
      dayBaseAsOf: summary.dayBaseAsOf,
      dayBaseValue: summary.dayBaseValue,
      dayIncludesCashflows: summary.dayIncludesCashflows,
      stale: summary.stale,
      missing: summary.missing,
      notes: summary.notes,
    };
  } else {
    portfolio = {
      available: false,
      value: null,
      day: null,
      dayPercent: null,
      currency: null,
      positions: [],
      source: null,
      asOf: null,
      gap: finance.message,
      dayBaseAsOf: null,
      dayBaseValue: null,
      dayIncludesCashflows: false,
      stale: false,
      missing: [],
      notes: [],
    };
  }

  // Upcoming earnings for portfolio and watchlist symbols.
  const earningsSymbols = [
    ...new Set([...portfolioSymbols, ...watchlistSymbols]),
  ];
  const selectedEarningsSymbols = earningsSymbols.slice(0, earningsLimit);
  if (earningsSymbols.length > selectedEarningsSymbols.length) {
    diag.gap(
      "earnings",
      "omitted",
      `${earningsSymbols.length - selectedEarningsSymbols.length} Symbole überschreiten das Earnings-Limit von ${earningsLimit} (INSIGHTS_EARNINGS_SYMBOL_LIMIT).`,
      earningsSymbols.slice(earningsLimit),
    );
  }
  const earnings: Record<string, unknown>[] = [];
  const earningsNames = new Map(
    universe.entries.map((entry) => [entry.symbol, entry.name]),
  );
  let earningsOk = false;
  let earningsConfigured = false;
  const withoutUpcoming: string[] = [];
  if (selectedEarningsSymbols.length) {
    const results = await mapWithConcurrency(
      selectedEarningsSymbols,
      5,
      (symbol) => fetchEarnings(ctx, symbol),
    );
    for (let index = 0; index < results.length; index += 1) {
      const result = results[index];
      const requestedSymbol = selectedEarningsSymbols[index];
      if (result.configured) earningsConfigured = true;
      if (result.ok) {
        earningsOk = true;
        const next = upcomingEarnings(result.events, now, zone).slice(0, 2);
        if (!next.length) withoutUpcoming.push(requestedSymbol);
        for (const event of next)
          earnings.push({
            ...event,
            name: earningsNames.get(requestedSymbol) ?? null,
          });
      }
      for (const gap of result.gaps)
        diag.gap(gap.area, gap.code, gap.message, gap.symbols);
    }
    if (withoutUpcoming.length && earningsOk) {
      diag.gap(
        "earnings",
        "partial",
        `Keine kommenden Earnings-Termine geliefert für: ${withoutUpcoming.join(", ")}.`,
      );
    }
  }
  diag.source({
    name: "yfinance Companion (earnings)",
    role: "Earnings-Termine",
    configured: earningsConfigured,
    ok: earningsOk,
    asOf: earningsOk ? now : null,
  });
  earnings.sort((a, b) => {
    const at =
      typeof a.time === "number"
        ? a.time
        : a.date
          ? Date.parse(`${String(a.date)}T12:00:00Z`)
          : 0;
    const bt =
      typeof b.time === "number"
        ? b.time
        : b.date
          ? Date.parse(`${String(b.date)}T12:00:00Z`)
          : 0;
    return at - bt;
  });

  const marketEarnings = await buildMarketEarnings(ctx, {
    now,
    zone,
    universe: {
      configured: universe.configured,
      entries: universe.entries.map((entry) => ({
        symbol: entry.symbol,
        name: entry.name,
      })),
    },
  });

  const sentiment = computeSentiment({
    indexSymbols: settings.indexSymbols,
    quotes,
    universe: {
      total: universe.total,
      totalKnown: universe.totalKnown,
      configured: universe.configured,
      changes: universe.entries.map((e) => ({
        symbol: e.symbol,
        changePercent: quotes[e.symbol]?.changePercent ?? null,
      })),
    },
    volatilitySymbol: settings.volatilitySymbol,
    watchlistSymbols,
    now,
  });

  const anySuccess = quoteBatch.ok || barsBatch.ok || earningsOk || finance.ok;
  const lastSuccessAt = anySuccess ? now : null;

  const allowedTabs = ["alerts", "orders", "risks", "feed"];
  const feedFailures: Gap[] = diag.gaps
    .filter((g) => !["universe", "watchlist"].includes(g.area))
    .slice(0, 12);

  return {
    generatedAt: now,
    lastSuccessAt,
    market: params.market,
    zone,
    sessions,
    session: sessions[0],
    portfolio,
    watchlist,
    indices,
    volatility: {
      symbol: settings.volatilitySymbol,
      label: indexLabel(settings.volatilitySymbol),
      quote: volatilityQuote,
    },
    sentiment,
    benchmark: settings.benchmark,
    today: {
      alerts: todayItems.alerts,
      orders: todayItems.orders,
      risks,
      feedFailures,
      tabs: allowedTabs,
    },
    earnings: earnings.slice(0, 20),
    marketEarnings,
    readState: {
      lastSeenAt: readState.lastSeenAt,
      seenCount: readState.seenCount,
      seenIds: readState.seenIds,
    },
    universe: {
      name: universe.name,
      source: universe.source,
      configured: universe.configured,
      entriesLoaded: universe.entries.length,
      total: universe.total,
      totalKnown: universe.totalKnown,
    },
    ...diag.toJSON(),
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await run(items[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
}

/* ------------------------------------------------------------------ */
/* D08 market overview                                                 */
/* ------------------------------------------------------------------ */

function periodReturnPercent(
  symbol: string,
  bars: DailyBar[],
  quote: Quote | null,
  sessionsBack: number,
): number | null {
  if (bars.length < 2) return null;
  // Collapse duplicate trading days (exchange-local) and sort ascending before
  // counting sessions; UTC dates must not shift Xetra or US closing sessions.
  const byDay = new Map<string, DailyBar>();
  for (const bar of bars) {
    if (Number.isFinite(bar.close) && bar.close > 0) {
      byDay.set(tradingDate(bar.time, symbol), bar);
    }
  }
  const sessions = [...byDay.entries()]
    .map(([day, bar]) => ({ day, close: bar.close, time: bar.time }))
    .sort((a, b) => a.day.localeCompare(b.day));
  if (sessions.length < 2) return null;
  const lastBar = sessions[sessions.length - 1]!;
  const current = quote?.price ?? lastBar.close;
  if (current === null || current <= 0) return null;
  const quoteDay =
    quote?.time !== null && quote?.time !== undefined
      ? tradingDate(quote.time, symbol)
      : null;
  const quoteLater = quoteDay !== null && quoteDay > lastBar.day;
  const shift = quoteLater ? sessionsBack - 1 : sessionsBack;
  if (shift < 0) return null;
  const baseIndex = sessions.length - 1 - shift;
  if (baseIndex < 0) return null;
  const base = sessions[baseIndex]!.close;
  return base > 0 ? (current / base - 1) * 100 : null;
}

export async function buildMarketOverview(
  ctx: Context,
  params: { watchlist: string[]; period: "1D" | "1W" | "1M"; market: string },
): Promise<MarketResult> {
  const now = Date.now();
  const diag = new Diag();
  const settings = marketSettings(ctx);
  const configuredHeatmapLimit = heatmapUniverseLimit(ctx);
  const sessions = marketSessions(params.market, now);
  const alpaca = Boolean(alpacaConfig(ctx));
  const barLimit = internalBarsLimit(ctx);
  const symbolLimit = internalSymbolLimit(ctx);
  const marketRefSymbols = [
    ...new Set([
      ...settings.indexSymbols,
      settings.benchmark,
      settings.volatilitySymbol,
    ]),
  ];
  // Without Alpaca, quotes/bars go through the bounded internal yfinance route.
  // Loading a 250-title sample into a 12-bar budget would mark almost every
  // heatmap tile as "keine Daten"; cap the sample to what can be fully valued
  // and say so explicitly instead.
  const heatmapLimit = alpaca
    ? configuredHeatmapLimit
    : Math.max(
        1,
        Math.min(
          configuredHeatmapLimit,
          barLimit,
          Math.max(1, symbolLimit - marketRefSymbols.length),
        ),
      );

  const universe = await loadUniverse(ctx, heatmapLimit);
  for (const gap of universe.gaps)
    diag.gap(gap.area, gap.code, gap.message, gap.symbols);
  if (
    !alpaca &&
    heatmapLimit < configuredHeatmapLimit &&
    universe.configured &&
    (universe.total > universe.entries.length ||
      (!universe.totalKnown && universe.entries.length >= heatmapLimit))
  ) {
    diag.gap(
      "universe",
      "omitted",
      `Alpaca ist nicht konfiguriert: yfinance wird einzeln geladen. Die Heatmap ist deshalb auf ${heatmapLimit} vollständig bewertbare Titel begrenzt (INSIGHTS_INTERNAL_BARS_LIMIT=${barLimit}, INSIGHTS_INTERNAL_SYMBOL_LIMIT=${symbolLimit}). Für mehr Titel Alpaca konfigurieren oder Limits erhöhen (max. 40).`,
    );
  }
  const watchlistSymbols = params.watchlist.slice(0, 100);
  const universeSymbols = universe.entries.map((e) => e.symbol);
  const targetSymbols: string[] = [];
  const seen = new Set<string>();
  for (const symbol of [
    ...settings.indexSymbols,
    settings.volatilitySymbol,
    settings.benchmark,
    ...universeSymbols,
    ...watchlistSymbols,
  ]) {
    if (!symbol || seen.has(symbol)) continue;
    seen.add(symbol);
    targetSymbols.push(symbol);
  }
  const allBarSymbols = targetSymbols.filter(
    (s) => s !== settings.volatilitySymbol,
  );
  const barSymbols = allBarSymbols.slice(0, 180);
  if (allBarSymbols.length > barSymbols.length) {
    diag.gap(
      "bars",
      "omitted",
      `${allBarSymbols.length - barSymbols.length} Symbole überschreiten das Tagesbar-Limit von 180.`,
      allBarSymbols.slice(180, 220),
    );
  }
  const lookbackDays =
    params.period === "1M" ? 100 : params.period === "1W" ? 50 : 14;
  const referenceBarSymbols = [
    ...new Set([
      ...settings.indexSymbols.filter((s) => s !== settings.volatilitySymbol),
      ...(settings.benchmark !== settings.volatilitySymbol
        ? [settings.benchmark]
        : []),
      ...watchlistSymbols.filter(
        (s) => s !== settings.volatilitySymbol && !universeSymbols.includes(s),
      ),
    ]),
  ];
  const [quoteBatch, baseBarsBatch, universeBarsBatch, classes] = await Promise.all([
    fetchQuotes(ctx, targetSymbols, 240),
    fetchDailyBars(
      ctx,
      alpaca ? barSymbols : referenceBarSymbols,
      lookbackDays,
      alpaca ? 180 : referenceBarSymbols.length,
    ),
    !alpaca && universeSymbols.length
      ? fetchDailyBars(
          ctx,
          universeSymbols,
          lookbackDays,
          universeSymbols.length,
        )
      : Promise.resolve(null),
    benchmarkClasses(ctx, settings.indexSymbols),
  ]);
  const barsBatch = universeBarsBatch
    ? mergeBarsBatches(baseBarsBatch, universeBarsBatch)
    : baseBarsBatch;
  const allBarSymbolsForGaps = [
    ...new Set([...barSymbols, ...(!alpaca ? universeSymbols : [])]),
  ];
  diag.source({
    name: quoteBatch.source,
    role: "Kurse",
    configured: true,
    ok: quoteBatch.ok,
    asOf: quoteBatch.asOf,
    ...(quoteBatch.failed.length
      ? { message: `${quoteBatch.failed.length} Symbole ohne Kurs` }
      : {}),
  });
  diag.source({
    name: barsBatch.source,
    role: "Tagesbars",
    configured: true,
    ok: barsBatch.ok,
    asOf: barsBatch.asOf,
    ...(barsBatch.failed.length || barsBatch.omitted.length
      ? {
          message: `${barsBatch.failed.length + barsBatch.omitted.length} Symbole unvollständig`,
        }
      : {}),
  });
  diag.source({
    name: universe.source,
    role: "Marktuniversum",
    configured: universe.configured,
    ok: universe.entries.length > 0,
    asOf: universe.asOf,
  });

  const finalized = finalizeQuotes(targetSymbols, quoteBatch, barsBatch);
  const quotes = finalized.quotes;
  addQuoteGaps(diag, finalized.gaps);
  if (quoteBatch.omitted.length) {
    diag.gap(
      "quotes",
      "omitted",
      `${quoteBatch.omitted.length} Symbole überschreiten das Kurslimit der internen Marktroute (INSIGHTS_INTERNAL_SYMBOL_LIMIT=${symbolLimit}${alpaca ? "" : ", Alpaca nicht konfiguriert"}) und wurden nicht abgefragt.`,
      quoteBatch.omitted.slice(0, 60),
    );
  }
  addBatchGaps(
    diag,
    "bars",
    barsBatch.failed,
    barsBatch.omitted,
    allBarSymbolsForGaps.length,
  );
  if (targetSymbols.length > 240) {
    diag.gap(
      "quotes",
      "omitted",
      "Symbolbudget von 240 überschritten; weitere Symbole wurden nicht geladen.",
    );
  }

  const metaMap = quoteMetaMap(universe.entries);
  const metaFor = (symbol: string) => {
    const existing = metaMap.get(symbol);
    if (existing) return existing;
    const quote = quotes[symbol];
    return { name: quote?.name ?? null, sector: null };
  };

  const sessionsBack =
    params.period === "1M" ? 21 : params.period === "1W" ? 5 : 0;
  const periodLabel =
    params.period === "1M"
      ? "1 Monat (21 Handelstage)"
      : params.period === "1W"
        ? "1 Woche (5 Handelstage)"
        : "1 Tag (letzter Kurs gegen Vortagesschluss)";

  const metricFor = (symbol: string): ScreenerRow => {
    const meta = metaFor(symbol);
    return computeScreenerRow(
      symbol,
      barsBatch.bars[symbol] ?? [],
      quotes[symbol] ?? null,
      meta,
    );
  };

  // Daily changes remain the basis of sentiment even when the heatmap shows a longer period.
  const dailyQuotes: Record<string, Quote> = {};
  for (const symbol of targetSymbols) {
    const quote = quotes[symbol];
    if (!quote) continue;
    const row = metricFor(symbol);
    const daily = row.metrics.changePercent;
    dailyQuotes[symbol] = {
      ...quote,
      changePercent: typeof daily === "number" ? daily : quote.changePercent,
    };
  }

  const indices: (IndexQuote & { periodChangePercent: number | null })[] =
    settings.indexSymbols.map((symbol) => {
      const quote = quotes[symbol];
      const assetClass = classes.get(symbol) ?? null;
      if (!quote || quote.price === null) {
        diag.gap(
          "indices",
          "unavailable",
          `Index ${symbol} ohne belastbaren Kurs.`,
          [symbol],
        );
        return {
          ...emptyQuote(symbol, "nicht verfügbar"),
          label: indexLabel(symbol),
          assetClass,
          periodChangePercent: null,
        };
      }
      const periodChangePercent =
        params.period === "1D"
          ? quote.changePercent
          : periodReturnPercent(
              symbol,
              barsBatch.bars[symbol] ?? [],
              quote,
              sessionsBack,
            );
      if (periodChangePercent === null) {
        diag.gap(
          "indices",
          "partial",
          `Index ${symbol}: Vergleichswert für ${params.period} fehlt.`,
          [symbol],
        );
      }
      return { ...quote, label: indexLabel(symbol), assetClass, periodChangePercent };
    });

  const cells = universe.entries.map((entry) => {
    const quote = quotes[entry.symbol] ?? null;
    const bars = barsBatch.bars[entry.symbol] ?? [];
    const row = computeScreenerRow(entry.symbol, bars, quote, {
      name: entry.name,
      sector: entry.sector,
    });
    const periodChangePercent =
      params.period === "1D"
        ? (row.metrics.changePercent as number | null)
        : periodReturnPercent(entry.symbol, bars, quote, sessionsBack);
    const price =
      quote?.price ?? (bars.length ? bars[bars.length - 1].close : null);
    return {
      symbol: entry.symbol,
      name: entry.name,
      sector: entry.sector,
      sectorKnown: Boolean(entry.sector),
      price,
      changePercent: periodChangePercent,
      dailyChangePercent:
        typeof row.metrics.changePercent === "number"
          ? row.metrics.changePercent
          : null,
      currency: quote?.currency ?? null,
      volume:
        typeof row.metrics.volume === "number" ? row.metrics.volume : null,
      source:
        quote?.source ??
        (bars.length ? `${barsBatch.source} (Tagesbar)` : null),
      delayed: quote?.delayed ?? null,
      time: row.time,
    };
  });
  const missingUniverse = cells.filter(
    (c) => c.price === null || c.changePercent === null,
  );
  if (universe.entries.length && missingUniverse.length) {
    diag.gap(
      "universe",
      "partial",
      `${missingUniverse.length} von ${universe.entries.length} geladenen Universumstiteln ohne vollständige Bewertung für ${periodLabel}.`,
      missingUniverse.map((c) => c.symbol),
    );
  }
  const unknownSectorCount = cells.filter((c) => !c.sectorKnown).length;
  if (
    unknownSectorCount > 0 &&
    universe.entries.length > 0 &&
    !universe.gaps.some((g) => g.message.includes("Sektorzuordnung"))
  ) {
    diag.gap(
      "universe",
      "partial",
      `Für ${unknownSectorCount} von ${cells.length} Symbolen fehlt die Sektorzuordnung.`,
    );
  }

  const sectorNames = [...new Set(cells.map((c) => c.sector ?? "__unknown__"))];
  const sectors = sectorNames
    .map((sectorKey) => {
      const members = cells.filter(
        (c) => (c.sector ?? "__unknown__") === sectorKey,
      );
      const valid = members.filter(
        (m) => m.changePercent !== null && m.changePercent !== undefined,
      );
      const avg =
        valid.length > 0
          ? valid.reduce((sum, m) => sum + (m.changePercent as number), 0) /
            valid.length
          : null;
      return {
        sector: sectorKey === "__unknown__" ? "Sektor unbekannt" : sectorKey,
        sectorKnown: sectorKey !== "__unknown__",
        averageChangePercent: avg,
        advancers: valid.filter((m) => (m.changePercent as number) > 0.000001)
          .length,
        decliners: valid.filter((m) => (m.changePercent as number) < -0.000001)
          .length,
        unchanged: valid.filter(
          (m) => Math.abs(m.changePercent as number) <= 0.000001,
        ).length,
        coverage: { covered: valid.length, total: members.length },
        cells: members.sort((a, b) => {
          const av = a.changePercent;
          const bv = b.changePercent;
          if (av === null && bv === null)
            return a.symbol.localeCompare(b.symbol);
          if (av === null) return 1;
          if (bv === null) return -1;
          return bv - av;
        }),
      };
    })
    .sort((a, b) => {
      if (a.averageChangePercent === null && b.averageChangePercent === null)
        return a.sector.localeCompare(b.sector);
      if (a.averageChangePercent === null) return 1;
      if (b.averageChangePercent === null) return -1;
      return b.averageChangePercent - a.averageChangePercent;
    });

  const sentiment: Sentiment = computeSentiment({
    indexSymbols: settings.indexSymbols,
    quotes: dailyQuotes,
    universe: {
      total: universe.total,
      totalKnown: universe.totalKnown,
      configured: universe.configured,
      changes: universe.entries.map((e) => ({
        symbol: e.symbol,
        changePercent: dailyQuotes[e.symbol]?.changePercent ?? null,
      })),
    },
    volatilitySymbol: settings.volatilitySymbol,
    watchlistSymbols,
    now,
  });
  const volatilityQuote = quotes[settings.volatilitySymbol] ?? null;
  if (!volatilityQuote || volatilityQuote.price === null) {
    diag.gap(
      "volatility",
      "unavailable",
      `Volatilitätsreihe ${settings.volatilitySymbol} nicht verfügbar.`,
      [settings.volatilitySymbol],
    );
  }

  const coveredUniverse = cells.filter((c) => c.changePercent !== null).length;
  const watchlistInUniverse = watchlistSymbols.filter((s) =>
    universe.entries.some((e) => e.symbol === s),
  ).length;
  const asOfValues = cells
    .map((c) => c.time)
    .filter((t): t is number => t !== null);
  const lastSuccessAt = quoteBatch.ok || barsBatch.ok ? now : null;

  return {
    generatedAt: now,
    lastSuccessAt,
    market: params.market,
    period: params.period,
    comparison: {
      period: params.period,
      label: periodLabel,
      sessionsBack,
      asOf: asOfValues.length ? Math.max(...asOfValues) : null,
    },
    session: sessions[0],
    sessions,
    universe: {
      name: universe.name,
      source: universe.source,
      configured: universe.configured,
      total: universe.total,
      totalKnown: universe.totalKnown,
      loaded: universe.entries.length,
      covered: coveredUniverse,
      complete: universe.complete,
      asOf: asOfValues.length ? Math.max(...asOfValues) : null,
    },
    sectors,
    indices,
    volatility: {
      symbol: settings.volatilitySymbol,
      label: indexLabel(settings.volatilitySymbol),
      quote: volatilityQuote,
    },
    sentiment,
    watchlistCoverage: {
      total: watchlistSymbols.length,
      inUniverse: watchlistInUniverse,
    },
    ...diag.toJSON(),
  };
}

/* ------------------------------------------------------------------ */
/* D09 screener                                                        */
/* ------------------------------------------------------------------ */

function watchlistFromQuery(raw: string[]): string[] {
  return [
    ...new Set(
      raw.map((s) => s.toUpperCase()).filter((s) => SYMBOL_PATTERN.test(s)),
    ),
  ].slice(0, 100);
}

function buildScopeResult(
  diag: Diag,
  symbols: string[],
  quotes: Record<string, Quote>,
  barsBatch: {
    bars: Record<string, DailyBar[]>;
    source: string;
    failed: { symbol: string; message: string }[];
    omitted: string[];
    ok: boolean;
    asOf: number | null;
  },
  metaMap: Map<string, { name: string | null; sector: string | null }>,
  quoteBatch: QuoteBatch,
): { rows: ScreenerRow[]; gaps: string[] } {
  const rows: ScreenerRow[] = [];
  const barMissing: string[] = [];
  for (const symbol of symbols) {
    const bars = barsBatch.bars[symbol] ?? [];
    const quote = quotes[symbol] ?? null;
    if (!bars.length) barMissing.push(symbol);
    const meta = metaMap.get(symbol) ?? {
      name: quote?.name ?? null,
      sector: null,
    };
    rows.push(computeScreenerRow(symbol, bars, quote, meta));
  }
  if (barMissing.length) {
    diag.gap(
      "screener",
      "partial",
      `Technische Historie fehlt für ${barMissing.length} von ${symbols.length} Symbolen; Indikatoren bleiben dort leer.`,
      barMissing.slice(0, 60),
    );
  }
  const shortHistory = symbols.filter((symbol) => {
    const length = barsBatch.bars[symbol]?.length ?? 0;
    return length > 0 && length < 61;
  });
  if (shortHistory.length) {
    diag.gap(
      "screener",
      "partial",
      `Historienlänge unter 61 Tagesbars für ${shortHistory.length} Symbole; längere Indikatoren (z. B. Momentum 60) bleiben dort leer.`,
      shortHistory.slice(0, 60),
    );
  }
  const noData = rows
    .filter((r) => r.metrics.price === null && r.sparkline.length === 0)
    .map((r) => r.symbol);
  if (noData.length) {
    diag.gap(
      "screener",
      "partial",
      `Keine verwertbaren Daten für ${noData.length} Symbole.`,
      noData.slice(0, 60),
    );
  }
  if (quoteBatch.omitted.length) {
    diag.gap(
      "screener",
      "omitted",
      "Nicht alle Symbole wurden über die interne Marktroute abgefragt.",
      quoteBatch.omitted.slice(0, 60),
    );
  }
  return { rows, gaps: barMissing };
}

export async function runScreen(
  ctx: Context,
  options: {
    rule: ScreenerRule;
    watchlistInput: string[];
    batchSize: number;
    offset: number;
    cursor: string | null;
  },
): Promise<ScreenRunResult> {
  const now = Date.now();
  const diag = new Diag();
  const rule = options.rule;
  const watchlist = watchlistFromQuery(options.watchlistInput);
  // Never request more symbols per batch than quote and daily-bar retrieval can
  // actually serve (without Alpaca: min(internalSymbolLimit, internalBarsLimit),
  // default min(20, 12) = 12; with Alpaca: 40). The response reports the real
  // batchSize and advances nextOffset by the symbols actually loaded, so a
  // client requesting 20 never skips the remaining 8 per batch.
  const capacity = screenBatchCapacity(ctx);
  const batchSize = Math.max(
    1,
    Math.min(capacity, 40, Math.trunc(options.batchSize)),
  );
  const requestedOffset = Math.max(0, Math.trunc(options.offset));
  const requestedCursor = options.cursor;
  let selected: string[] = [];
  let metaMap = new Map<
    string,
    { name: string | null; sector: string | null }
  >();
  let universeLabel =
    rule.universe === "watchlist" ? "Watchlist" : "Marktuniversum";
  let batchTotal: number | null = null;
  let nextOffset: number | null = null;
  let nextCursor: string | null = null;
  let offsetUsed = requestedOffset;
  let cursorUsed: string | null =
    rule.universe === "market" ? requestedCursor : null;

  if (rule.universe === "watchlist") {
    const total = watchlist.length;
    if (!total) {
      diag.gap(
        "screener",
        "unconfigured",
        "Watchlist ist leer; keine Symbole zum Filtern.",
      );
      batchTotal = 0;
    } else {
      offsetUsed = Math.min(requestedOffset, total);
      selected = watchlist.slice(offsetUsed, offsetUsed + batchSize);
      const end = offsetUsed + selected.length;
      nextOffset = end < total ? end : null;
      batchTotal = total;
    }
  } else {
    const universe = await loadUniverseBatch(ctx, {
      offset: requestedOffset,
      cursor: requestedCursor,
      limit: batchSize,
      maxTotal: universeLimit(ctx),
    });
    for (const gap of universe.gaps)
      diag.gap(gap.area, gap.code, gap.message, gap.symbols);
    offsetUsed = universe.batch.offset;
    cursorUsed = universe.batch.cursor;
    nextOffset = universe.batch.nextOffset;
    nextCursor = universe.batch.nextCursor;
    let loadedEntries = universe.entries;
    if (loadedEntries.length > batchSize) {
      // Defensive clamp: never let an overfull universe page exceed capacity.
      // Continue by offset so the omitted tail is evaluated in the next batch.
      loadedEntries = loadedEntries.slice(0, batchSize);
      nextCursor = null;
      nextOffset = offsetUsed + loadedEntries.length;
      diag.gap(
        "universe",
        "partial",
        `Universumsquelle lieferte mehr als ${batchSize} Titel; Batch wurde auf die tatsächliche Kapazität begrenzt und wird per offset fortgesetzt.`,
      );
    }
    selected = loadedEntries.map((entry) => entry.symbol);
    metaMap = quoteMetaMap(loadedEntries);
    universeLabel = universe.source;
    batchTotal = universe.total;
    diag.source({
      name: universe.source,
      role: "Marktuniversum",
      configured: universe.configured,
      ok: universe.entries.length > 0,
      asOf: universe.asOf,
    });
  }

  const batch = {
    scope: rule.universe,
    offset: offsetUsed,
    cursor: cursorUsed,
    batchSize,
    loaded: selected.length,
    nextOffset,
    nextCursor,
    total: batchTotal,
    done: nextOffset === null && nextCursor === null,
  };

  if (!selected.length) {
    return {
      generatedAt: now,
      asOf: null,
      rule,
      universe: universeLabel,
      batch,
      rows: [],
      series: [],
      coverage: {
        requested: 0,
        evaluated: 0,
        matched: 0,
        returned: 0,
        missing: 0,
      },
      ...diag.toJSON(),
    };
  }

  if (ctx.request.signal.aborted) {
    diag.gap(
      "screener",
      "partial",
      "Anfrage wurde vor der Berechnung abgebrochen.",
    );
    return {
      generatedAt: now,
      asOf: null,
      rule,
      universe: universeLabel,
      batch,
      rows: [],
      series: [],
      coverage: {
        requested: selected.length,
        evaluated: 0,
        matched: 0,
        returned: 0,
        missing: 0,
      },
      ...diag.toJSON(),
    };
  }

  const [quoteBatch, barsBatch] = await Promise.all([
    fetchQuotes(ctx, selected, selected.length),
    fetchDailyBars(ctx, selected, 160, selected.length),
  ]);
  diag.source({
    name: quoteBatch.source,
    role: "Kurse",
    configured: true,
    ok: quoteBatch.ok,
    asOf: quoteBatch.asOf,
    ...(quoteBatch.failed.length
      ? { message: `${quoteBatch.failed.length} Symbole ohne Kurs` }
      : {}),
  });
  diag.source({
    name: barsBatch.source,
    role: "Tagesbars (Indikatoren/Pine)",
    configured: true,
    ok: barsBatch.ok,
    asOf: barsBatch.asOf,
    ...(barsBatch.failed.length || barsBatch.omitted.length
      ? {
          message: `${barsBatch.failed.length + barsBatch.omitted.length} Symbole unvollständig`,
        }
      : {}),
  });
  const finalized = finalizeQuotes(selected, quoteBatch, barsBatch);
  addQuoteGaps(diag, finalized.gaps, "screener");
  addBatchGaps(
    diag,
    "screener",
    barsBatch.failed,
    barsBatch.omitted,
    selected.length,
  );
  if (ctx.request.signal.aborted) {
    diag.gap(
      "screener",
      "partial",
      "Anfrage wurde während des Datenabrufs abgebrochen.",
    );
  }

  const { rows } = buildScopeResult(
    diag,
    selected,
    finalized.quotes,
    barsBatch,
    metaMap,
    quoteBatch,
  );
  // Declarative part: with a Pine filter this is only the candidate set for
  // the browser worker; without Pine it is the final candidate set that the
  // client globally sorts and limits across all batches.
  const candidateRows =
    rule.conditions.length === 0
      ? sortScreenerRows(rows, rule)
      : sortScreenerRows(
          rows.filter((row) => ruleMatches(rule, row)),
          rule,
        );
  const series: ScreenerSeries[] = [];
  if (rule.pine) {
    const missingSeries: string[] = [];
    for (const row of candidateRows) {
      const bars = barsBatch.bars[row.symbol] ?? [];
      if (!bars.length) {
        missingSeries.push(row.symbol);
        continue;
      }
      series.push({
        symbol: row.symbol,
        bars,
        source: row.source,
        time: row.time,
        delayed: row.delayed,
      });
    }
    if (missingSeries.length) {
      diag.gap(
        "pine",
        "partial",
        `Keine Tagesbars für ${missingSeries.length} Pine-Kandidaten; PineTS kann sie nicht auswerten.`,
        missingSeries.slice(0, 60),
      );
    }
  }
  const evaluated = rows.filter(
    (row) => row.sparkline.length > 0 || row.metrics.price !== null,
  ).length;
  const missing = rows.filter(
    (row) => row.sparkline.length === 0 && row.metrics.price === null,
  ).length;
  const asOfValues = rows
    .map((row) => row.time)
    .filter((time): time is number => time !== null);

  return {
    generatedAt: now,
    asOf: asOfValues.length ? Math.max(...asOfValues) : null,
    rule,
    universe: universeLabel,
    batch,
    rows: candidateRows,
    series,
    coverage: {
      requested: selected.length,
      evaluated,
      matched: candidateRows.length,
      returned: candidateRows.length,
      missing,
    },
    ...diag.toJSON(),
  };
}

/* ------------------------------------------------------------------ */
/* D00 opportunities from saved D09 rules                              */
/* ------------------------------------------------------------------ */

export async function buildOpportunities(
  ctx: Context,
  params: { portfolio: string[]; watchlist: string[] },
): Promise<OpportunityResult> {
  const now = Date.now();
  const diag = new Diag();
  const scope = new Map<string, "portfolio" | "watchlist">();
  for (const raw of params.watchlist) {
    const symbol = raw.toUpperCase();
    if (SYMBOL_PATTERN.test(symbol) && !scope.has(symbol))
      scope.set(symbol, "watchlist");
  }
  for (const raw of params.portfolio) {
    const symbol = raw.toUpperCase();
    if (SYMBOL_PATTERN.test(symbol)) scope.set(symbol, "portfolio");
  }
  const scopeSymbols = [...scope.keys()].slice(0, 60);
  if (scope.size > scopeSymbols.length) {
    diag.gap(
      "opportunities",
      "omitted",
      `Weitere ${scope.size - scopeSymbols.length} Symbole überschreiten das Chancen-Prüflimit von 60.`,
    );
  }
  let screens;
  try {
    screens = await listScreens(ctx.db, ctx.owner);
  } catch {
    return {
      generatedAt: now,
      rules: 0,
      hits: [],
      gaps: [
        {
          area: "opportunities",
          code: "unavailable",
          message: "Gespeicherte Screener-Regeln konnten nicht gelesen werden.",
        },
      ],
      sources: [],
    };
  }
  if (!screens.length) {
    return {
      generatedAt: now,
      rules: 0,
      hits: [],
      ...diag.toJSON(),
    };
  }
  if (!scopeSymbols.length) {
    diag.gap(
      "opportunities",
      "unconfigured",
      "Weder Depot noch Watchlist enthalten Symbole für die Regelprüfung.",
    );
  }

  let quotes: Record<string, Quote> = {};
  const barsMap: Record<string, DailyBar[]> = {};
  if (scopeSymbols.length) {
    // Only metadata enrichment for names/sectors; scope is portfolio+watchlist.
    const universe = await loadUniverse(ctx, 200);
    const metaMap = quoteMetaMap(universe.entries);
    const [quoteBatch, barsBatch] = await Promise.all([
      fetchQuotes(ctx, scopeSymbols, 60),
      fetchDailyBars(ctx, scopeSymbols, 160, 60),
    ]);
    const finalized = finalizeQuotes(scopeSymbols, quoteBatch, barsBatch);
    quotes = finalized.quotes;
    Object.assign(barsMap, barsBatch.bars);
    addQuoteGaps(diag, finalized.gaps, "opportunities");
    addBatchGaps(
      diag,
      "opportunities",
      barsBatch.failed,
      barsBatch.omitted,
      scopeSymbols.length,
    );
    diag.source({
      name: quoteBatch.source,
      role: "Kurse",
      configured: true,
      ok: quoteBatch.ok,
      asOf: quoteBatch.asOf,
    });
    diag.source({
      name: barsBatch.source,
      role: "Tagesbars (Regeln)",
      configured: true,
      ok: barsBatch.ok,
      asOf: barsBatch.asOf,
      ...(barsBatch.failed.length || barsBatch.omitted.length
        ? {
            message: `${barsBatch.failed.length + barsBatch.omitted.length} Symbole unvollständig`,
          }
        : {}),
    });
    const rows = new Map<string, ScreenerRow>();
    for (const symbol of scopeSymbols) {
      rows.set(
        symbol,
        computeScreenerRow(
          symbol,
          barsMap[symbol] ?? [],
          quotes[symbol] ?? null,
          metaMap.get(symbol) ?? { name: null, sector: null },
        ),
      );
    }
    const hits: Record<string, unknown>[] = [];
    const fieldDefs = new Map(SCREENER_FIELDS.map((f) => [f.field, f]));
    const skippedPine: string[] = [];
    for (const screen of screens) {
      if (screen.rule.pine) {
        skippedPine.push(screen.name);
        continue;
      }
      if (screen.rule.conditions.length === 0) continue;
      for (const symbol of scopeSymbols) {
        const row = rows.get(symbol)!;
        if (!ruleMatches(screen.rule, row)) continue;
        const evaluated = screen.rule.conditions.map((c) => ({
          ...c,
          passed: evaluateCondition(row.metrics[c.field], c),
          observed: row.metrics[c.field],
          label: fieldDefs.get(c.field)?.label ?? c.field,
          unit: fieldDefs.get(c.field)?.unit ?? null,
        }));
        const matchedConditions = evaluated.filter((c) => c.passed);
        const primary = matchedConditions[0] ?? evaluated[0];
        if (!primary) continue;
        const time = row.time;
        hits.push({
          id: `opp-${screen.id}-${symbol}`,
          ruleId: screen.id,
          ruleName: screen.name,
          ruleRevision: screen.revision,
          symbol,
          name: row.name,
          sector: row.sector,
          scope: scope.get(symbol) ?? "watchlist",
          time,
          dataAgeMs: time !== null ? Math.max(0, now - time) : null,
          source: row.source,
          trigger: {
            field: primary.field,
            label: primary.label,
            operator: primary.operator,
            threshold: primary.value,
            observed: primary.observed,
            unit: primary.unit,
          },
          matchedConditionCount: matchedConditions.length,
          conditionCount: evaluated.length,
          conditions: evaluated,
        });
      }
    }
    if (skippedPine.length) {
      diag.gap(
        "opportunities",
        "unconfigured",
        `Pine-Filterregeln werden nicht serverseitig ausgewertet; das Dashboard kann sie auf ausdrückliche Anforderung für die Watchlist im Browser-Worker berechnen (Screener-Logik): ${skippedPine.slice(0, 10).join(", ")}.`,
      );
    }
    hits.sort((a, b) => {
      const aScope = a.scope === "portfolio" ? 0 : 1;
      const bScope = b.scope === "portfolio" ? 0 : 1;
      if (aScope !== bScope) return aScope - bScope;
      return (
        String(a.symbol).localeCompare(String(b.symbol)) ||
        String(a.ruleName).localeCompare(String(b.ruleName))
      );
    });
    return {
      generatedAt: now,
      rules: screens.length,
      hits: hits.slice(0, 60),
      ...diag.toJSON(),
    };
  }

  return {
    generatedAt: now,
    rules: screens.length,
    hits: [],
    ...diag.toJSON(),
  };
}

/* ------------------------------------------------------------------ */
/* D00 optional portfolio performance                                  */
/* ------------------------------------------------------------------ */

export async function buildPerformance(
  ctx: Context,
  range: string,
  benchmark: string,
  currency: string,
): Promise<Record<string, unknown>> {
  const result = await fetchPortfolioPerformance(
    ctx,
    range,
    benchmark,
    currency,
  );
  return { ...result };
}
