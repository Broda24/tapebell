import type { Context } from "../context";
import {
  companionBars as companionBarsRequest,
  companionConfig as marketCompanionConfig,
  companionQuote as companionQuoteRequest,
  type CompanionFailureReason,
} from "../market/companion";
import { sanitizeQuoteBook } from "../market/validate";
import {
  envValue,
  fetchJson,
  finiteNumber,
  isoDate,
  parseSymbols,
  parseTime,
  positiveInteger,
  SYMBOL_PATTERN,
} from "./http";
import { asRecord } from "./research";
import type { BarsBatch, DailyBar, Quote, QuoteBatch } from "./types";

const DAY_MS = 86_400_000;

export type AlpacaConfig = {
  delayed: boolean;
  key: string;
  secret: string;
  base: string;
  feed: "iex" | "sip" | "delayed_sip" | "otc";
  adjustment: "raw" | "split" | "dividend" | "all";
};

export function alpacaConfig(ctx: Context): AlpacaConfig | null {
  if (envValue(ctx, "TAPEBELL_INSIGHTS_PREFER_YFINANCE") === "1") return null;
  const key = envValue(ctx, "ALPACA_API_KEY");
  const secret = envValue(ctx, "ALPACA_API_SECRET");
  if (!key || !secret) return null;
  const rawBase =
    envValue(ctx, "ALPACA_DATA_URL", "ALPACA_DATA_BASE_URL") ??
    "https://data.alpaca.markets";
  let base: string;
  try {
    const url = new URL(rawBase);
    if (url.href !== "https://data.alpaca.markets/") return null;
    base = url.origin;
  } catch {
    return null;
  }
  const rawFeed = (envValue(ctx, "ALPACA_FEED") ?? "iex").toLowerCase();
  const feed = (
    ["iex", "sip", "delayed_sip", "otc"].includes(rawFeed) ? rawFeed : "iex"
  ) as AlpacaConfig["feed"];
  // Default to split-adjusted prices, matching the market chart route. An
  // explicit ALPACA_ADJUSTMENT still overrides and is named in the source.
  const rawAdjustment = (
    envValue(ctx, "ALPACA_ADJUSTMENT") ?? "split"
  ).toLowerCase();
  const adjustment = (
    ["raw", "split", "dividend", "all"].includes(rawAdjustment)
      ? rawAdjustment
      : "split"
  ) as AlpacaConfig["adjustment"];
  const delayed =
    feed === "iex"
      ? envValue(ctx, "ALPACA_IEX_DELAYED") === "true"
      : feed !== "sip" || envValue(ctx, "ALPACA_SIP_REALTIME") !== "true";
  return { key, secret, base, feed, adjustment, delayed };
}

export type MarketSettings = {
  indexSymbols: string[];
  volatilitySymbol: string;
  benchmark: string;
};

const INDEX_LABELS: Record<string, string> = {
  SPY: "S&P 500 (SPY)",
  QQQ: "Nasdaq 100 (QQQ)",
  DIA: "Dow Jones (DIA)",
  IWM: "Russell 2000 (IWM)",
  "^GSPC": "S&P 500",
  "^NDX": "Nasdaq 100",
  "^DJI": "Dow Jones",
  "^RUT": "Russell 2000",
  "^VIX": "VIX",
};

export function indexLabel(symbol: string): string {
  return INDEX_LABELS[symbol] ?? symbol;
}

// Standard benchmarks also work on a fresh installation with an empty catalog.
const ETF_BENCHMARKS = new Set(["SPY", "QQQ", "DIA", "IWM", "VOO", "IVV", "VTI"]);

export async function benchmarkClasses(ctx: Context, symbols: string[]) {
  const classes = new Map<string, string>();
  const custom: string[] = [];
  for (const symbol of symbols) {
    if (symbol.startsWith("^")) classes.set(symbol, "INDEX");
    else if (ETF_BENCHMARKS.has(symbol)) classes.set(symbol, "ETF");
    else custom.push(symbol);
  }
  if (!custom.length) return classes;

  // Only use unambiguous types across listings. Never infer ETF from the name.
  try {
    const { results } = await ctx.db
      .prepare(
        `SELECT symbol, MIN(kind) AS kind FROM (
           SELECT symbol, UPPER(COALESCE(NULLIF(TRIM(quote_type), ''), NULLIF(TRIM(asset_class), ''))) AS kind
           FROM market_instrument_catalog WHERE symbol IN (${custom.map(() => "?").join(",")})
         ) AS listings GROUP BY symbol HAVING COUNT(DISTINCT kind) = 1`,
      )
      .bind(...custom)
      .all<{ symbol: string; kind: string }>();
    for (const { symbol, kind } of results) classes.set(symbol, kind);
  } catch {
    // Missing optional catalog metadata must not suppress the quotes.
  }
  return classes;
}

export function marketSettings(ctx: Context): MarketSettings {
  const rawIndexes = envValue(ctx, "INSIGHTS_INDEX_SYMBOLS");
  let indexSymbols: string[];
  if (rawIndexes === "none") indexSymbols = [];
  else indexSymbols = parseSymbols(rawIndexes ?? "SPY,QQQ,DIA,IWM", 8).symbols;
  const rawVol = (
    envValue(ctx, "INSIGHTS_VOLATILITY_SYMBOL") ?? "^VIX"
  ).toUpperCase();
  const volatilitySymbol = SYMBOL_PATTERN.test(rawVol) ? rawVol : "^VIX";
  const rawBenchmark = (
    envValue(ctx, "INSIGHTS_BENCHMARK") ?? "SPY"
  ).toUpperCase();
  const benchmark = SYMBOL_PATTERN.test(rawBenchmark) ? rawBenchmark : "SPY";
  return { indexSymbols, volatilitySymbol, benchmark };
}

export function internalSymbolLimit(ctx: Context): number {
  return positiveInteger(
    envValue(ctx, "INSIGHTS_INTERNAL_SYMBOL_LIMIT"),
    20,
    1,
    40,
  );
}

export function internalBarsLimit(ctx: Context): number {
  return positiveInteger(
    envValue(ctx, "INSIGHTS_INTERNAL_BARS_LIMIT"),
    12,
    1,
    40,
  );
}

/**
 * Maximum symbols per screener batch that both quote and daily-bar fetching can
 * actually serve without hitting an internal symbol/bar cap. Alpaca handles 40
 * (API batch ceiling); without Alpaca the effective capacity is the smaller of
 * the internal quote and bar limits (default min(20, 12) = 12).
 */
export function screenBatchCapacity(ctx: Context): number {
  if (alpacaConfig(ctx)) return 40;
  return Math.max(
    1,
    Math.min(40, Math.min(internalSymbolLimit(ctx), internalBarsLimit(ctx))),
  );
}

export type InternalResult =
  | { ok: true; data: unknown }
  | { ok: false; status: number | null; message: string };

const INTERNAL_REASON_TEXT: Record<string, string> = {
  companion_not_configured:
    "yfinance Companion ist nicht konfiguriert (MARKET_COMPANION_TOKEN fehlt).",
  companion_auth:
    "yfinance Companion hat das Token abgelehnt (MARKET_COMPANION_TOKEN prüfen).",
  companion_unavailable:
    "yfinance Companion ist nicht erreichbar (Dienst market/Netzwerk prüfen).",
  companion_timeout:
    "yfinance Companion hat nicht rechtzeitig geantwortet (Zeitlimit).",
  companion_rejected:
    "yfinance Companion hat die Anfrage abgelehnt (HTTP 400/422, z. B. ungültiges Symbol oder nicht unterstützter Zeitraum).",
  companion_invalid_response:
    "yfinance Companion lieferte eine ungültige Antwort.",
  upstream_rate_limit:
    "yfinance/Yahoo meldet ein Abruflimit (HTTP 429); bitte später erneut versuchen.",
  symbol_not_found: "Symbol wurde von der Datenquelle nicht gefunden.",
  quote_missing: "Die Datenquelle lieferte keinen verwertbaren Kurs.",
  quote_incomplete:
    "Die Datenquelle lieferte keinen vollständigen Kurs (Zeitstempel fehlt).",
  no_provider_configured:
    "Kein Marktdatenanbieter konfiguriert (Alpaca-Schlüssel fehlen und yfinance Companion nicht konfiguriert).",
  no_provider_enabled:
    "Kein Marktdatenanbieter aktiviert (Anbietereinstellungen prüfen).",
  yfinance_disabled:
    "yfinance Companion ist in den Anbietereinstellungen deaktiviert.",
  alpaca_not_configured:
    "Alpaca ist nicht konfiguriert (ALPACA_API_KEY/ALPACA_API_SECRET fehlen).",
  alpaca_disabled: "Alpaca ist in den Anbietereinstellungen deaktiviert.",
};

function internalFailureMessage(
  status: number | null,
  payload: unknown,
  fallback: string,
): string {
  const rec = asRecord(payload);
  const reason =
    rec && typeof rec.reason === "string" ? rec.reason.trim() : undefined;
  const message =
    rec && typeof rec.message === "string" ? rec.message.trim() : undefined;
  if (reason && INTERNAL_REASON_TEXT[reason])
    return INTERNAL_REASON_TEXT[reason]!;
  if (reason) return `Marktroute lehnte ab (${reason}, HTTP ${status ?? "?"}).`;
  if (message) return message.slice(0, 240);
  return status !== null
    ? `Marktroute nicht verfügbar (HTTP ${status}).`
    : fallback;
}

function companionFailureText(
  reason: CompanionFailureReason,
  status: number,
): string {
  switch (reason) {
    case "companion_not_configured":
      return "yfinance Companion ist nicht konfiguriert (MARKET_COMPANION_TOKEN fehlt).";
    case "companion_timeout":
      return "yfinance Companion hat nicht rechtzeitig geantwortet (Zeitlimit).";
    case "companion_auth":
      return "yfinance Companion hat das Token abgelehnt (MARKET_COMPANION_TOKEN prüfen).";
    case "companion_not_found":
      return "Symbol wurde vom yfinance Companion nicht gefunden.";
    case "companion_rate_limit":
      return "yfinance/Yahoo meldet ein Abruflimit (HTTP 429); bitte später erneut versuchen.";
    case "companion_rejected":
      return "yfinance Companion hat die Anfrage abgelehnt (HTTP 400/422).";
    case "companion_invalid_response":
      return "yfinance Companion lieferte eine ungültige Antwort.";
    default:
      return status > 0
        ? `yfinance Companion ist nicht erreichbar (HTTP ${status}).`
        : "yfinance Companion ist nicht erreichbar (Dienst market/Netzwerk prüfen).";
  }
}

/**
 * Call another module's API exclusively through the shell's in-process
 * `ctx.readInternal` route. There is no same-origin network fallback and no
 * forwarding of auth/JWT headers; missing readInternal fails closed.
 */
export async function internalGetJson(
  ctx: Context,
  path: string,
  timeoutMs = 8000,
): Promise<InternalResult> {
  if (!ctx.readInternal) {
    return {
      ok: false,
      status: null,
      message: "Interne Modulroute (ctx.readInternal) ist nicht verfügbar.",
    };
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const target = new URL(path, ctx.url.origin);
    if (target.origin !== ctx.url.origin) {
      return {
        ok: false,
        status: null,
        message: "Interner Pfad verlässt den API-Ursprung.",
      };
    }
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("insights-internal-timeout"));
      }, timeoutMs);
    });
    const response = await Promise.race([
      ctx.readInternal(target, controller.signal),
      timeout,
    ]);
    const text = await response.text();
    if (!response.ok) {
      let payload: unknown = null;
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
      return {
        ok: false,
        status: response.status,
        message: internalFailureMessage(response.status, payload, text),
      };
    }
    if (
      !(response.headers.get("content-type") ?? "")
        .toLowerCase()
        .includes("json")
    ) {
      return {
        ok: false,
        status: response.status,
        message: "Interne Antwort ist kein JSON.",
      };
    }
    try {
      return { ok: true, data: JSON.parse(text) };
    } catch {
      return {
        ok: false,
        status: response.status,
        message: "Interne Antwort enthält ungültiges JSON.",
      };
    }
  } catch (error) {
    const timedOut =
      error instanceof Error && error.message === "insights-internal-timeout";
    return {
      ok: false,
      status: null,
      message: timedOut
        ? "Zeitlimit überschritten."
        : "Interner Aufruf fehlgeschlagen.",
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function mapLimit<T, R>(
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
/* Quotes                                                              */
/* ------------------------------------------------------------------ */

/** Exchange-local time zone for trading-day comparisons (no UTC day drift). */
export function exchangeTimeZoneForSymbol(symbol: string): string {
  const s = symbol.trim().toUpperCase();
  if (/\.(DE|F|SG|MI|PA|AS|BR|MC|VI|BE)$/.test(s)) return "Europe/Berlin";
  if (s.endsWith(".LS")) return "Europe/Lisbon";
  if (s.endsWith(".L")) return "Europe/London";
  if (s.endsWith(".SW") || s.endsWith(".VX")) return "Europe/Zurich";
  if (s.endsWith(".TO")) return "America/Toronto";
  if (s.endsWith(".NS") || s.endsWith(".BO")) return "Asia/Kolkata";
  if (s.endsWith(".KS")) return "Asia/Seoul";
  if (s.endsWith(".TW")) return "Asia/Taipei";
  if (s.endsWith(".SS") || s.endsWith(".SZ")) return "Asia/Shanghai";
  if (s.endsWith(".HK")) return "Asia/Hong_Kong";
  if (s.endsWith(".T")) return "Asia/Tokyo";
  if (s.endsWith(".AX")) return "Australia/Sydney";
  return "America/New_York";
}

export function tradingDate(ms: number, symbol: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: exchangeTimeZoneForSymbol(symbol),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

export function parseAlpacaSnapshotQuote(
  symbol: string,
  raw: Record<string, unknown>,
  cfg: AlpacaConfig,
): Quote | null {
  const latestTrade = asRecord(raw.latestTrade);
  const dailyBar = asRecord(raw.dailyBar);
  const minuteBar = asRecord(raw.minuteBar);
  const prevDailyBar = asRecord(raw.prevDailyBar);
  const latestQuote = asRecord(raw.latestQuote);
  const price =
    finiteNumber(latestTrade?.p) ??
    finiteNumber(dailyBar?.c) ??
    finiteNumber(minuteBar?.c) ??
    finiteNumber(latestQuote?.ap);
  if (price === null) return null;
  const previousClose = finiteNumber(prevDailyBar?.c);
  const change = previousClose !== null ? price - previousClose : null;
  const changePercent =
    change !== null && previousClose !== null && previousClose !== 0
      ? (change / previousClose) * 100
      : null;
  const time =
    parseTime(latestTrade?.t) ??
    parseTime(dailyBar?.t) ??
    parseTime(minuteBar?.t) ??
    parseTime(latestQuote?.t);
  const book = sanitizeQuoteBook(
    price,
    finiteNumber(latestQuote?.bp),
    finiteNumber(latestQuote?.ap),
  );
  return {
    symbol,
    price,
    previousClose,
    change,
    changePercent,
    bid: book.bid,
    ask: book.ask,
    time,
    feed: cfg.feed,
    delayed: cfg.delayed,
    currency: "USD",
    source: `Alpaca (${cfg.feed}, ${cfg.adjustment})`,
    book: book.book,
  };
}

async function alpacaSnapshots(
  cfg: AlpacaConfig,
  symbols: string[],
): Promise<{
  quotes: Record<string, Quote>;
  failed: { symbol: string; message: string }[];
  asOf: number | null;
}> {
  const quotes: Record<string, Quote> = {};
  const failed: { symbol: string; message: string }[] = [];
  const url = `${cfg.base}/v2/stocks/snapshots?symbols=${encodeURIComponent(symbols.join(","))}&feed=${cfg.feed}`;
  const result = await fetchJson(url, {
    headers: {
      "APCA-Api-Key-Id": cfg.key,
      "APCA-Api-Secret-Key": cfg.secret,
    },
  });
  if (!result.ok) {
    for (const symbol of symbols)
      failed.push({ symbol, message: result.message });
    return { quotes, failed, asOf: null };
  }
  const root = asRecord(result.parsed);
  const container = asRecord(root?.snapshots) ?? root;
  if (!container) {
    for (const symbol of symbols)
      failed.push({ symbol, message: "Ungültige Snapshot-Antwort." });
    return { quotes, failed, asOf: null };
  }
  let latestTime: number | null = null;
  for (const symbol of symbols) {
    const item = asRecord(container[symbol]);
    if (!item) {
      failed.push({ symbol, message: "Symbol nicht im Snapshot enthalten." });
      continue;
    }
    const quote = parseAlpacaSnapshotQuote(symbol, item, cfg);
    if (!quote) {
      failed.push({
        symbol,
        message: "Snapshot enthält keinen gültigen Kurs.",
      });
      continue;
    }
    quotes[symbol] = quote;
    if (quote.time !== null) latestTime = Math.max(latestTime ?? 0, quote.time);
  }
  return { quotes, failed, asOf: latestTime };
}

function quoteFromValues(
  symbol: string,
  values: {
    price: number;
    previousClose: number | null;
    bid: number | null;
    ask: number | null;
    time: number | null;
    feed: string | null;
    delayed: boolean | null;
    currency: string | null;
    source: string;
  },
): Quote {
  const previousClose =
    values.previousClose !== null && values.previousClose > 0
      ? values.previousClose
      : null;
  const change = previousClose !== null ? values.price - previousClose : null;
  const changePercent =
    change !== null && previousClose !== null
      ? (change / previousClose) * 100
      : null;
  const book = sanitizeQuoteBook(values.price, values.bid, values.ask);
  return {
    symbol,
    price: values.price,
    previousClose,
    change,
    changePercent,
    bid: book.bid,
    ask: book.ask,
    time: values.time,
    feed: values.feed,
    delayed: values.delayed,
    currency: values.currency,
    source: values.source,
    book: book.book,
  };
}

/**
 * The shared market route rejects leading-caret symbols at its HTTP boundary
 * (index grammar), while yfinance supports them. For those symbols only, read
 * the quote directly from the fixed internal companion target.
 */
async function companionQuoteForSymbol(
  ctx: Context,
  symbol: string,
): Promise<{ quote: Quote | null; message?: string }> {
  const config = marketCompanionConfig(ctx);
  if (!config)
    return {
      quote: null,
      message:
        "yfinance Companion ist nicht konfiguriert (MARKET_COMPANION_TOKEN fehlt).",
    };
  const result = await companionQuoteRequest(config, symbol);
  if (!result.ok)
    return {
      quote: null,
      message: companionFailureText(result.reason, result.status),
    };
  const data = result.data;
  if (data.price === null || data.price <= 0)
    return { quote: null, message: "yfinance Companion lieferte keinen Kurs." };
  return {
    quote: quoteFromValues(symbol, {
      price: data.price,
      previousClose: data.previousClose,
      bid: data.bid,
      ask: data.ask,
      time: data.time,
      feed: "yfinance",
      delayed: true,
      currency: data.currency,
      source: "yfinance Companion",
    }),
  };
}

async function internalQuote(
  ctx: Context,
  symbol: string,
): Promise<{ quote: Quote | null; message?: string }> {
  if (symbol.startsWith("^")) return companionQuoteForSymbol(ctx, symbol);
  const result = await internalGetJson(
    ctx,
    `/api/market/quote?symbol=${encodeURIComponent(symbol)}`,
    10_000,
  );
  if (!result.ok) return { quote: null, message: result.message };
  const rec = asRecord(result.data);
  if (!rec) return { quote: null, message: "Ungültige Kursantwort." };
  const price = finiteNumber(rec.price);
  if (price === null)
    return { quote: null, message: "Kursantwort enthält keinen Preis." };
  const time = parseTime(rec.time);
  const feed = typeof rec.feed === "string" ? rec.feed.slice(0, 40) : null;
  const currency =
    typeof rec.currency === "string"
      ? rec.currency.toUpperCase().slice(0, 12)
      : null;
  const rawPreviousClose = finiteNumber(rec.previousClose);
  const previousClose =
    rawPreviousClose !== null && rawPreviousClose > 0
      ? rawPreviousClose
      : null;
  const change = previousClose !== null ? price - previousClose : null;
  const changePercent =
    change !== null && previousClose !== null && previousClose > 0
      ? (change / previousClose) * 100
      : null;
  const rawBook = asRecord(rec.book);
  const rawBid =
    finiteNumber(rawBook?.rawBid) ?? finiteNumber(rec.bid);
  const rawAsk =
    finiteNumber(rawBook?.rawAsk) ?? finiteNumber(rec.ask);
  const book = sanitizeQuoteBook(price, rawBid, rawAsk);
  return {
    quote: {
      symbol,
      price,
      previousClose,
      change,
      changePercent,
      bid: book.bid,
      ask: book.ask,
      time,
      feed,
      delayed: typeof rec.delayed === "boolean" ? rec.delayed : null,
      currency,
      source: `market.quote${feed ? ` (${feed})` : ""}`,
      book: book.book,
    },
  };
}

/**
 * Fetch quotes for symbols. If Alpaca credentials exist, snapshots are the primary
 * source and failures are reported, not silently re-routed. Index-style symbols with
 * a leading caret are not served by Alpaca snapshots and use the shared market quote
 * route explicitly. Without Alpaca, the shared market quote route is used with a
 * bounded symbol count.
 */
export async function fetchQuotes(
  ctx: Context,
  requestedSymbols: string[],
  maxSymbols = 100,
): Promise<QuoteBatch> {
  const symbols = [...new Set(requestedSymbols.map((s) => s.toUpperCase()))]
    .filter((s) => SYMBOL_PATTERN.test(s))
    .slice(0, maxSymbols);
  const cfg = alpacaConfig(ctx);
  const quotes: Record<string, Quote> = {};
  const failed: { symbol: string; message: string }[] = [];
  const omitted: string[] = [];
  let asOf: number | null = null;

  if (cfg) {
    const regular = symbols.filter((s) => !s.startsWith("^"));
    const special = symbols.filter((s) => s.startsWith("^"));
    for (let i = 0; i < regular.length; i += 50) {
      const batch = await alpacaSnapshots(cfg, regular.slice(i, i + 50));
      Object.assign(quotes, batch.quotes);
      failed.push(...batch.failed);
      if (batch.asOf !== null) asOf = Math.max(asOf ?? 0, batch.asOf);
    }
    if (special.length) {
      const results = await mapLimit(special, 4, async (symbol) => ({
        symbol,
        ...(await internalQuote(ctx, symbol)),
      }));
      for (const item of results) {
        if (item.quote) {
          item.quote.source = `${item.quote.source} · Indexroute`;
          quotes[item.symbol] = item.quote;
          if (item.quote.time !== null)
            asOf = Math.max(asOf ?? 0, item.quote.time);
        } else {
          failed.push({
            symbol: item.symbol,
            message: `Indexsymbol wird nicht über Alpaca geladen; yfinance Companion: ${item.message ?? "nicht verfügbar"}`,
          });
        }
      }
    }
    return {
      quotes,
      failed,
      omitted,
      source: `Alpaca (${cfg.feed}, ${cfg.adjustment})`,
      configured: true,
      ok: Object.keys(quotes).length > 0,
      asOf,
    };
  }

  const limit = Math.min(maxSymbols, internalSymbolLimit(ctx));
  const selected = symbols.slice(0, limit);
  omitted.push(...symbols.slice(limit));
  const results = await mapLimit(selected, 8, async (symbol) => ({
    symbol,
    ...(await internalQuote(ctx, symbol)),
  }));
  for (const item of results) {
    if (item.quote) {
      quotes[item.symbol] = item.quote;
      if (item.quote.time !== null) asOf = Math.max(asOf ?? 0, item.quote.time);
    } else {
      failed.push({
        symbol: item.symbol,
        message: item.message ?? "Kurs nicht verfügbar.",
      });
    }
  }
  return {
    quotes,
    failed,
    omitted,
    source: "market.quote",
    configured: true,
    ok: Object.keys(quotes).length > 0,
    asOf,
  };
}

/** Merge a supplementary quote batch (e.g. indices/volatility) into a main batch. */
export function mergeQuoteBatches(
  base: QuoteBatch,
  extra: QuoteBatch,
): QuoteBatch {
  return {
    quotes: { ...extra.quotes, ...base.quotes },
    failed: [...base.failed, ...extra.failed],
    omitted: [...new Set([...base.omitted, ...extra.omitted])],
    source:
      base.source === extra.source
        ? base.source
        : `${base.source} + ${extra.source}`,
    configured: base.configured || extra.configured,
    ok: base.ok || extra.ok,
    asOf:
      base.asOf === null
        ? extra.asOf
        : extra.asOf === null
          ? base.asOf
          : Math.max(base.asOf, extra.asOf),
  };
}

/** Merge supplementary daily bars (e.g. index/benchmark or universe bars). */
export function mergeBarsBatches(base: BarsBatch, extra: BarsBatch): BarsBatch {
  return {
    bars: { ...extra.bars, ...base.bars },
    failed: [...base.failed, ...extra.failed],
    omitted: [...new Set([...base.omitted, ...extra.omitted])],
    source:
      base.source === extra.source
        ? base.source
        : `${base.source} + ${extra.source}`,
    configured: base.configured || extra.configured,
    ok: base.ok || extra.ok,
    asOf:
      base.asOf === null
        ? extra.asOf
        : extra.asOf === null
          ? base.asOf
          : Math.max(base.asOf, extra.asOf),
  };
}

/* ------------------------------------------------------------------ */
/* Daily bars                                                          */
/* ------------------------------------------------------------------ */

function parseAlpacaBars(raw: unknown): DailyBar[] {
  if (!Array.isArray(raw)) return [];
  const bars: DailyBar[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const time = parseTime(rec.t);
    const open = finiteNumber(rec.o);
    const high = finiteNumber(rec.h);
    const low = finiteNumber(rec.l);
    const close = finiteNumber(rec.c);
    if (
      time === null ||
      open === null ||
      high === null ||
      low === null ||
      close === null
    )
      continue;
    bars.push({
      time,
      open,
      high,
      low,
      close,
      volume: finiteNumber(rec.v) ?? 0,
    });
  }
  bars.sort((a, b) => a.time - b.time);
  return bars.filter((bar, i) => i === 0 || bar.time !== bars[i - 1].time);
}

async function alpacaBars(
  cfg: AlpacaConfig,
  symbols: string[],
  lookbackDays: number,
): Promise<{
  bars: Record<string, DailyBar[]>;
  failed: { symbol: string; message: string }[];
  asOf: number | null;
}> {
  const bars: Record<string, DailyBar[]> = {};
  const failed: { symbol: string; message: string }[] = [];
  let asOf: number | null = null;
  const start = isoDate(Date.now() - Math.max(1, lookbackDays) * DAY_MS);
  const chunks: string[][] = [];
  for (let i = 0; i < symbols.length; i += 20)
    chunks.push(symbols.slice(i, i + 20));
  for (const chunk of chunks) {
    let pageToken: string | null = null;
    const collected: Record<string, DailyBar[]> = {};
    let chunkOk = true;
    let chunkError = "";
    for (let page = 0; page < 3; page += 1) {
      const params = new URLSearchParams({
        symbols: chunk.join(","),
        timeframe: "1Day",
        start,
        limit: "10000",
        adjustment: cfg.adjustment,
        feed: cfg.feed,
      });
      if (pageToken) params.set("page_token", pageToken);
      const result = await fetchJson(
        `${cfg.base}/v2/stocks/bars?${params.toString()}`,
        {
          headers: {
            "APCA-Api-Key-Id": cfg.key,
            "APCA-Api-Secret-Key": cfg.secret,
          },
        },
      );
      if (!result.ok) {
        chunkOk = false;
        chunkError = result.message;
        break;
      }
      const root = asRecord(result.parsed);
      const map = asRecord(root?.bars);
      if (!map) {
        chunkOk = false;
        chunkError = "Ungültige Bars-Antwort.";
        break;
      }
      for (const symbol of chunk) {
        const parsed = parseAlpacaBars(map[symbol]);
        if (parsed.length)
          collected[symbol] = [...(collected[symbol] ?? []), ...parsed];
      }
      const next = root?.next_page_token;
      pageToken = typeof next === "string" && next ? next : null;
      if (!pageToken) break;
    }
    if (!chunkOk) {
      for (const symbol of chunk) failed.push({ symbol, message: chunkError });
      continue;
    }
    for (const symbol of chunk) {
      const parsed = collected[symbol];
      if (!parsed?.length) {
        failed.push({
          symbol,
          message: "Keine Tagesbars im Zeitraum geliefert.",
        });
        continue;
      }
      parsed.sort((a, b) => a.time - b.time);
      bars[symbol] = parsed.filter(
        (bar, i) => i === 0 || bar.time !== parsed[i - 1].time,
      );
      asOf = Math.max(asOf ?? 0, parsed[parsed.length - 1].time);
    }
  }
  return { bars, failed, asOf };
}

async function companionDailyBarsForSymbol(
  ctx: Context,
  symbol: string,
): Promise<{ bars: DailyBar[]; message?: string; currency?: string | null }> {
  const config = marketCompanionConfig(ctx);
  if (!config)
    return {
      bars: [],
      message:
        "yfinance Companion ist nicht konfiguriert (MARKET_COMPANION_TOKEN fehlt).",
    };
  const result = await companionBarsRequest(
    config,
    { symbol, interval: "D", limit: "500" },
    18_000,
  );
  if (!result.ok)
    return {
      bars: [],
      message: companionFailureText(result.reason, result.status),
    };
  const bars: DailyBar[] = result.data.bars.map((bar) => ({
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
  }));
  return bars.length
    ? { bars, currency: result.data.currency }
    : { bars: [], message: "Keine Tagesbars geliefert." };
}

async function internalDailyBars(
  ctx: Context,
  symbol: string,
): Promise<{ bars: DailyBar[]; message?: string; currency?: string | null }> {
  if (symbol.startsWith("^")) return companionDailyBarsForSymbol(ctx, symbol);
  const result = await internalGetJson(
    ctx,
    `/api/market/bars?symbol=${encodeURIComponent(symbol)}&interval=D`,
    15_000,
  );
  if (!result.ok) return { bars: [], message: result.message };
  const root = asRecord(result.data);
  if (!root || !Array.isArray(root.bars))
    return { bars: [], message: "Ungültige Bars-Antwort." };
  const currency =
    typeof root.currency === "string"
      ? root.currency.toUpperCase().slice(0, 12)
      : null;
  const bars: DailyBar[] = [];
  for (const entry of root.bars) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const time = parseTime(rec.time);
    const open = finiteNumber(rec.open);
    const high = finiteNumber(rec.high);
    const low = finiteNumber(rec.low);
    const close = finiteNumber(rec.close);
    if (
      time === null ||
      open === null ||
      high === null ||
      low === null ||
      close === null
    )
      continue;
    bars.push({
      time,
      open,
      high,
      low,
      close,
      volume: finiteNumber(rec.volume) ?? 0,
    });
  }
  bars.sort((a, b) => a.time - b.time);
  return {
    bars: bars.filter((bar, i) => i === 0 || bar.time !== bars[i - 1].time),
    currency,
  };
}

/**
 * Fetch daily OHLCV bars, oldest first. Alpaca multi-symbol bars are chunked to
 * 20 symbols. Without Alpaca the shared market bars route is limited to a
 * configurable number of symbols; omitted symbols are returned explicitly.
 */
function boundedDailyBars(bars: DailyBar[], lookbackDays: number): DailyBar[] {
  const cutoff = Date.now() - Math.max(1, lookbackDays) * DAY_MS;
  // A few extra sessions keep indicator warm-up intact when the window boundary is a weekend.
  return bars.filter((bar) => bar.time >= cutoff - 10 * DAY_MS).slice(-260);
}

export async function fetchDailyBars(
  ctx: Context,
  requestedSymbols: string[],
  lookbackDays = 160,
  maxSymbols = 60,
): Promise<BarsBatch> {
  const symbols = [...new Set(requestedSymbols.map((s) => s.toUpperCase()))]
    .filter((s) => SYMBOL_PATTERN.test(s))
    .slice(0, maxSymbols);
  const cfg = alpacaConfig(ctx);
  if (cfg) {
    const regular = symbols.filter((s) => !s.startsWith("^"));
    const special = symbols.filter((s) => s.startsWith("^"));
    const failed: { symbol: string; message: string }[] = [];
    const bars: Record<string, DailyBar[]> = {};
    let asOf: number | null = null;
    if (regular.length) {
      const batch = await alpacaBars(cfg, regular, lookbackDays);
      Object.assign(bars, batch.bars);
      failed.push(...batch.failed);
      asOf = batch.asOf;
    }
    if (special.length) {
      const specialResults = await mapLimit(special, 4, async (symbol) => ({
        symbol,
        ...(await internalDailyBars(ctx, symbol)),
      }));
      for (const item of specialResults) {
        if (!item.bars.length) {
          failed.push({
            symbol: item.symbol,
            message: `Indexsymbol wird nicht über Alpaca geladen; yfinance Companion: ${item.message ?? "keine Tagesbars"}`,
          });
          continue;
        }
        const filtered = boundedDailyBars(item.bars, lookbackDays);
        if (!filtered.length) {
          failed.push({
            symbol: item.symbol,
            message: "Keine Tagesbars im Zeitraum geliefert.",
          });
          continue;
        }
        bars[item.symbol] = filtered;
        asOf = Math.max(asOf ?? 0, filtered[filtered.length - 1]!.time);
      }
    }
    return {
      bars,
      failed,
      source: `Alpaca (${cfg.feed}, ${cfg.adjustment})`,
      configured: true,
      ok: Object.keys(bars).length > 0,
      asOf,
      omitted: [],
    };
  }
  const limit = internalBarsLimit(ctx);
  const selected = symbols.slice(0, limit);
  const omitted = symbols.slice(limit);
  const bars: Record<string, DailyBar[]> = {};
  const failed: { symbol: string; message: string }[] = [];
  let asOf: number | null = null;
  const results = await mapLimit(selected, 6, async (symbol) => ({
    symbol,
    ...(await internalDailyBars(ctx, symbol)),
  }));
  for (const item of results) {
    if (!item.bars.length) {
      failed.push({
        symbol: item.symbol,
        message: item.message ?? "Keine Tagesbars geliefert.",
      });
      continue;
    }
    const filtered = boundedDailyBars(item.bars, lookbackDays);
    if (!filtered.length) {
      failed.push({
        symbol: item.symbol,
        message: "Keine Tagesbars im Zeitraum geliefert.",
      });
      continue;
    }
    bars[item.symbol] = filtered;
    asOf = Math.max(asOf ?? 0, filtered[filtered.length - 1]?.time ?? 0);
  }
  return {
    bars,
    failed,
    source: "market.bars",
    configured: true,
    ok: Object.keys(bars).length > 0,
    asOf,
    omitted,
  };
}

/* ------------------------------------------------------------------ */
/* Quote finalization                                                  */
/* ------------------------------------------------------------------ */

/**
 * Previous close for a live quote. If the newest daily bar is from an earlier
 * session than the quote (pre-market, delayed daily bars), that bar already IS
 * the previous close; only when the newest bar belongs to the quote's session
 * do we step back to the bar before it.
 */
function previousCloseForQuote(
  symbol: string,
  quoteTime: number | null,
  bars: DailyBar[],
): number | null {
  if (!bars.length) return null;
  if (quoteTime !== null) {
    const quoteDay = tradingDate(quoteTime, symbol);
    for (let index = bars.length - 1; index >= 0; index -= 1) {
      if (tradingDate(bars[index]!.time, symbol) < quoteDay)
        return bars[index]!.close;
    }
  }
  return bars.length >= 2 ? bars[bars.length - 2]!.close : null;
}

/**
 * Fill missing previous-close data from daily bars and add bar-derived quotes
 * only where the quote route delivered nothing. Each fallback stays visible in
 * `source`; nothing is invented.
 */
export function finalizeQuotes(
  symbols: string[],
  quoteBatch: QuoteBatch,
  barsBatch: BarsBatch | null,
): {
  quotes: Record<string, Quote>;
  gaps: { symbol: string; message: string }[];
} {
  const quotes: Record<string, Quote> = {};
  const gaps: { symbol: string; message: string }[] = [];
  const failedBySymbol = new Map(
    quoteBatch.failed.map((f) => [f.symbol, f.message]),
  );
  const barsSource = barsBatch?.source ?? "market.bars";
  const barsCurrency = barsBatch?.source.startsWith("Alpaca") ? "USD" : null;
  for (const symbol of symbols) {
    const existing = quoteBatch.quotes[symbol];
    const bars = barsBatch?.bars[symbol] ?? [];
    if (existing) {
      const quote: Quote = { ...existing };
      if (!quote.book) {
        const book = sanitizeQuoteBook(quote.price, quote.bid, quote.ask);
        quote.bid = book.bid;
        quote.ask = book.ask;
        quote.book = book.book;
      }
      if (quote.previousClose === null && bars.length > 0) {
        const previousClose = previousCloseForQuote(symbol, quote.time, bars);
        const price = quote.price;
        if (price !== null && previousClose !== null && previousClose > 0) {
          quote.previousClose = previousClose;
          quote.change = price - previousClose;
          quote.changePercent = (quote.change / previousClose) * 100;
          quote.source = `${quote.source} · Vortag aus Tagesbars`;
        }
      }
      if (quote.price === null && bars.length) {
        const last = bars[bars.length - 1];
        const prev = bars.length >= 2 ? bars[bars.length - 2] : null;
        quote.price = last.close;
        quote.previousClose = prev?.close ?? null;
        quote.change = prev ? last.close - prev.close : null;
        quote.changePercent =
          prev && prev.close > 0
            ? ((last.close - prev.close) / prev.close) * 100
            : null;
        quote.time = quote.time ?? last.time;
        quote.source = `${quote.source} · Tagesbar`;
      }
      quotes[symbol] = quote;
      continue;
    }
    if (bars.length) {
      const last = bars[bars.length - 1];
      const prev = bars.length >= 2 ? bars[bars.length - 2] : null;
      const change = prev ? last.close - prev.close : null;
      quotes[symbol] = {
        symbol,
        price: last.close,
        previousClose: prev?.close ?? null,
        change,
        changePercent:
          change !== null && prev && prev.close > 0
            ? (change / prev.close) * 100
            : null,
        bid: null,
        ask: null,
        time: last.time,
        feed: null,
        delayed: null,
        currency: barsCurrency,
        source: `${barsSource} (Tagesbar)`,
      };
      continue;
    }
    const reason =
      failedBySymbol.get(symbol) ??
      (quoteBatch.omitted.includes(symbol)
        ? "Nicht abgefragt: SymbolLimit der internen Marktroute erreicht."
        : (barsBatch?.failed.find((f) => f.symbol === symbol)?.message ??
          "Keine Kursdaten geliefert."));
    gaps.push({ symbol, message: reason });
  }
  return { quotes, gaps };
}

/* ------------------------------------------------------------------ */
/* Portfolio contracts                                                 */
/* ------------------------------------------------------------------ */

export type FinanceSummary = {
  value: number | null;
  day: number | null;
  currency: string;
  positions: { symbol: string; quantity: number }[];
  asOf: number | null;
  dayBaseAsOf: number | null;
  dayBaseValue: number | null;
  source: string | null;
  stale: boolean;
  missing: string[];
  notes: string[];
  dayIncludesCashflows: boolean;
};

export async function fetchFinanceSummary(
  ctx: Context,
): Promise<
  { ok: true; summary: FinanceSummary } | { ok: false; message: string }
> {
  const result = await internalGetJson(ctx, "/api/finance/summary", 8000);
  if (!result.ok) {
    return {
      ok: false,
      message:
        result.status === 404
          ? "Finance-Modul nicht erreichbar (/api/finance/summary)."
          : `Finance-Summary nicht verfügbar (${result.message}).`,
    };
  }
  const rec = asRecord(result.data);
  if (!rec)
    return { ok: false, message: "Finance-Summary liefert kein Objekt." };
  const positionsRaw = Array.isArray(rec.positions) ? rec.positions : null;
  const currency =
    typeof rec.currency === "string" ? rec.currency.trim().toUpperCase() : "";
  if (!positionsRaw || !currency)
    return { ok: false, message: "Finance-Summary verletzt den Vertrag." };
  const positions: FinanceSummary["positions"] = [];
  for (const item of positionsRaw) {
    const p = asRecord(item);
    const symbol =
      p && typeof p.symbol === "string" ? p.symbol.trim().toUpperCase() : "";
    const quantity = p ? finiteNumber(p.quantity) : null;
    if (SYMBOL_PATTERN.test(symbol) && quantity !== null)
      positions.push({ symbol, quantity });
  }
  const value = finiteNumber(rec.value);
  const day = finiteNumber(rec.day);
  const stringList = (raw: unknown): string[] =>
    Array.isArray(raw)
      ? raw.filter((item): item is string => typeof item === "string").slice(0, 50)
      : [];
  return {
    ok: true,
    summary: {
      value: rec.value === null ? null : value,
      day: rec.day === null ? null : day,
      currency,
      positions,
      asOf: finiteNumber(rec.asOf),
      dayBaseAsOf: finiteNumber(rec.dayBaseAsOf),
      dayBaseValue: finiteNumber(rec.dayBaseValue),
      source: typeof rec.source === "string" ? rec.source : null,
      stale: rec.stale === true,
      missing: stringList(rec.missing),
      notes: stringList(rec.notes),
      dayIncludesCashflows: rec.dayIncludesCashflows === true,
    },
  };
}

export type PerformancePoint = {
  time: number;
  portfolio: number | null;
  benchmark: number | null;
};

export type PerformancePayload = {
  available: boolean;
  range: string;
  currency: string | null;
  benchmark: string;
  benchmarkCurrency: string | null;
  benchmarkComparable: boolean | null;
  benchmarkNote: string | null;
  method: string | null;
  unit: "percent" | "value" | null;
  series: PerformancePoint[];
  source: string | null;
  reason: string | null;
};

const RANGE_DAYS: Record<string, number> = {
  "1W": 7,
  "1M": 31,
  "3M": 92,
  "6M": 183,
  "1Y": 366,
};

type BenchmarkBar = { time: number; close: number };

async function benchmarkSeries(
  ctx: Context,
  benchmark: string,
  fromMs: number,
): Promise<
  | { ok: true; bars: BenchmarkBar[]; currency: string | null }
  | { ok: false; reason: string }
> {
  const result = await internalDailyBars(ctx, benchmark);
  if (!result.bars.length) {
    return {
      ok: false,
      reason: `Benchmark-Bars ${benchmark} nicht verfügbar (${result.message ?? "keine Bars"}).`,
    };
  }
  const bars: BenchmarkBar[] = result.bars
    .filter((bar) => bar.close > 0 && bar.time >= fromMs - 10 * DAY_MS)
    .map((bar) => ({ time: bar.time, close: bar.close }))
    .sort((a, b) => a.time - b.time);
  if (!bars.length) {
    return {
      ok: false,
      reason: `Benchmark-Bars ${benchmark} enthalten keine Kurse im Zeitraum.`,
    };
  }
  return { ok: true, bars, currency: result.currency ?? null };
}

/**
 * Portfolio performance is computed from owner-scoped daily valuations in
 * finance_valuations (finance migration 0004) and real benchmark daily bars
 * from /api/market/bars via ctx.readInternal. No optional finance performance
 * endpoint is called and no curve is estimated from current holdings.
 */
export async function fetchPortfolioPerformance(
  ctx: Context,
  range: string,
  benchmark: string,
  currency: string,
): Promise<PerformancePayload> {
  const base: PerformancePayload = {
    available: false,
    range,
    currency: null,
    benchmark,
    benchmarkCurrency: null,
    benchmarkComparable: null,
    benchmarkNote: null,
    method: null,
    unit: "percent",
    series: [],
    source: "finance_valuations + market.bars",
    reason: null,
  };
  const now = Date.now();
  const fromMs =
    range === "YTD"
      ? Date.UTC(new Date(now).getUTCFullYear(), 0, 1)
      : now - (RANGE_DAYS[range] ?? 31) * DAY_MS;
  let rows: { as_of: number; currency: string; value: string }[] = [];
  try {
    const query = await ctx.db
      .prepare(
        "SELECT as_of, currency, value FROM finance_valuations WHERE owner=? AND currency=? ORDER BY as_of DESC LIMIT 2000",
      )
      .bind(ctx.owner, currency)
      .all<{ as_of: number; currency: string; value: string }>();
    rows = query.results ?? [];
  } catch {
    return {
      ...base,
      reason:
        "finance_valuations ist nicht lesbar; keine Depotentwicklung verfügbar.",
    };
  }
  const valuations: { time: number; value: number }[] = [];
  for (const row of rows) {
    const time = row.as_of < 100_000_000_000 ? row.as_of * 1000 : row.as_of;
    const value = finiteNumber(row.value);
    if (time < fromMs || value === null || value <= 0) continue;
    valuations.push({ time, value });
  }
  valuations.sort((a, b) => a.time - b.time);
  const deduped = valuations.filter(
    (item, index) =>
      index === 0 || isoDate(item.time) !== isoDate(valuations[index - 1].time),
  );
  if (deduped.length < 2) {
    return {
      ...base,
      reason: `Für ${range} liegen weniger als zwei Depotbewertungen in ${currency} vor (finance_valuations); eine Kurve aus aktuellen Positionen wird nicht geschätzt.`,
    };
  }
  const bench = await benchmarkSeries(ctx, benchmark, fromMs);
  if (!bench.ok) {
    return {
      ...base,
      reason: bench.reason,
    };
  }
  const benchmarkCurrency = bench.currency
    ? bench.currency.toUpperCase()
    : null;
  const benchmarkComparable =
    benchmarkCurrency !== null &&
    benchmarkCurrency === currency.toUpperCase();
  const benchmarkNote = benchmarkComparable
    ? null
    : `Benchmark ${benchmark} notiert in ${benchmarkCurrency ?? "unbekannter Währung"}, Depotbasis ist ${currency}; der Benchmark ist nicht währungsbereinigt und daher nicht vergleichbar (Reihe ausgeblendet).`;
  // Benchmark closes are matched by exact trading day only. Carrying an older
  // close forward across missing intermediate bars would display a false flat
  // development; such points stay null instead.
  const benchmarkCloseByDay = new Map<string, number>();
  for (const bar of bench.bars) {
    benchmarkCloseByDay.set(tradingDate(bar.time, benchmark), bar.close);
  }
  const closeOnDay = (time: number): number | null =>
    benchmarkCloseByDay.get(new Date(time).toISOString().slice(0, 10)) ?? null;
  const baseValue = deduped[0].value;
  const baseBench = closeOnDay(deduped[0].time);
  if (benchmarkComparable && baseBench === null) {
    return {
      ...base,
      benchmarkCurrency,
      benchmarkComparable,
      benchmarkNote,
      method:
        "Veränderung der Depotbewertung inkl. Zahlungsflüsse, keine Rendite.",
      reason: `Benchmark ${benchmark} hat am ersten Bewertungstag (${new Date(deduped[0].time).toISOString().slice(0, 10)}) keinen Kurs; fehlende Bars werden nicht als flache Entwicklung dargestellt.`,
    };
  }
  const series: PerformancePoint[] = deduped.map((item) => {
    const benchClose = closeOnDay(item.time);
    return {
      time: item.time,
      portfolio: (item.value / baseValue - 1) * 100,
      benchmark:
        benchmarkComparable && baseBench !== null && benchClose !== null
          ? (benchClose / baseBench - 1) * 100
          : null,
    };
  });
  return {
    available: true,
    range,
    currency,
    benchmark,
    benchmarkCurrency,
    benchmarkComparable,
    benchmarkNote,
    method: `Veränderung der Depotbewertung inkl. Zahlungsflüsse, keine Rendite (Indexiert in %, Start = 0 %): ${deduped.length} Depotbewertungen aus finance_valuations${
      benchmarkComparable
        ? ` gegen ${benchmark}-Schlusskurse`
        : `; Benchmark ${benchmark} wegen Währungsabweichung nicht dargestellt`
    }; keine Dividenden-/Cash-Anpassung, keine Schätzung aus aktuellen Positionen.`,
    unit: "percent",
    series,
    source: "finance_valuations + market.bars",
    reason: null,
  };
}
