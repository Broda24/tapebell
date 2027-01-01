import type { Context } from "../context";
import { sanitizeQuoteBook } from "../market/validate";
import {
  envValue,
  fetchJson,
  finiteNumber,
  isValidDateString,
  parseTime,
  stableId,
  SYMBOL_PATTERN,
} from "./http";
import { zonedParts } from "./calendar";
import type {
  CalendarEvent,
  EarningsEvent,
  FinancialPeriod,
  FundamentalsPayload,
  Gap,
  NewsItem,
  OptionContract,
  OptionsPayload,
  Quote,
  ResearchResult,
  StatementLine,
  YieldCurve,
  YieldPoint,
} from "./types";

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, max = 500): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}

function gapList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === "string") return item;
      const rec = asRecord(item);
      return rec ? text(rec.message ?? rec.msg, 300) : null;
    })
    .filter((item): item is string => Boolean(item));
}

/** Some proxy envelopes wrap the payload in {data: ...}. Unwrap only clear envelopes. */
function unwrapEnvelope(value: unknown): unknown {
  const record = asRecord(value);
  if (!record || !("data" in record)) return value;
  const keys = Object.keys(record);
  const envelopeKeys = new Set([
    "data",
    "ok",
    "source",
    "asOf",
    "gaps",
    "error",
    "status",
    "symbol",
    "kind",
    "fetchedAt",
    "delayed",
    "missing",
  ]);
  if (record.ok === false) return value;
  if (
    keys.every((k) => envelopeKeys.has(k)) &&
    (asRecord(record.data) || Array.isArray(record.data))
  ) {
    return record.data;
  }
  return value;
}

const COMPANION_BASE_URL = "http://market:8080";

type CompanionConfig = {
  token: string;
};

/**
 * Direct companion access only (research/earnings/options/news). The bearer
 * secret is only ever sent to the fixed internal Compose target
 * http://market:8080. Generic JSON sources never receive this token.
 */
function companionConfig(ctx: Context): CompanionConfig | null {
  const token = envValue(ctx, "MARKET_COMPANION_TOKEN");
  return token ? { token } : null;
}

function companionResearchUrl(params: Record<string, string>): string {
  const url = new URL("/v1/research", COMPANION_BASE_URL);
  for (const [key, value] of Object.entries(params)) {
    if (!url.searchParams.has(key)) url.searchParams.set(key, value);
  }
  return url.toString();
}

export function companionConfigured(ctx: Context): boolean {
  return companionConfig(ctx) !== null;
}

const COMPANION_ERROR_TEXT: Record<string, string> = {
  unauthorized:
    "yfinance Companion hat das Token abgelehnt (MARKET_COMPANION_TOKEN prüfen).",
  timeout: "yfinance Companion hat das Zeitlimit überschritten.",
  invalid_symbol: "Symbol ist für den yfinance Companion ungültig.",
  invalid_interval: "Intervall ist für den yfinance Companion ungültig.",
  invalid_range: "Zeitbereich ist für den yfinance Companion ungültig.",
  invalid_kind: "Diese Datenart wird vom yfinance Companion nicht unterstützt.",
  invalid_query: "Suchanfrage ist für den yfinance Companion ungültig.",
  not_found: "Symbol wurde vom yfinance Companion nicht gefunden.",
  upstream:
    "yfinance/Yahoo ist derzeit nicht erreichbar oder liefert unvollständige Daten.",
};

function companionFailureText(
  status: number | null,
  errorCode: string | undefined,
  detail: string | undefined,
  fallback: string,
): string {
  if (status === 401 || status === 403)
    return COMPANION_ERROR_TEXT.unauthorized!;
  if (status === 429)
    return "yfinance/Yahoo meldet ein Abruflimit (HTTP 429); bitte später erneut versuchen.";
  if (status === 504) return COMPANION_ERROR_TEXT.timeout!;
  const known = errorCode ? COMPANION_ERROR_TEXT[errorCode] : undefined;
  if (known) return known;
  if (status === 404) return COMPANION_ERROR_TEXT.not_found!;
  if (status === 422 && fallback.includes("HTTP 422"))
    return "Der yfinance Companion hat die Anfrage abgelehnt (HTTP 422).";
  return detail && detail !== `HTTP ${status}`
    ? `Companion ${fallback} (${detail}).`
    : `Companion ${fallback}.`;
}

/**
 * Call the yfinance companion's /v1/research endpoint directly. The target is
 * fixed to http://market:8080; redirects are rejected.
 */
export async function companionResearch(
  ctx: Context,
  params: Record<string, string>,
  timeoutMs = 9000,
): Promise<ResearchResult> {
  const config = companionConfig(ctx);
  if (!config) {
    return {
      ok: false,
      configured: false,
      code: "unconfigured",
      message:
        "yfinance Companion nicht konfiguriert (MARKET_COMPANION_TOKEN serverseitig setzen).",
    };
  }
  const url = companionResearchUrl(params);
  if (new URL(url).origin !== COMPANION_BASE_URL) {
    return {
      ok: false,
      configured: false,
      code: "unconfigured",
      message: "yfinance Companion-Ziel ist ungültig.",
    };
  }
  const result = await fetchJson(
    url,
    {
      headers: { Authorization: `Bearer ${config.token}` },
      redirect: "error",
    },
    timeoutMs,
  );
  if (!result.ok) {
    return {
      ok: false,
      configured: true,
      code: result.code,
      message: companionFailureText(
        result.status,
        result.errorCode,
        result.detail,
        result.message,
      ),
    };
  }
  const record = asRecord(result.parsed);
  if (record?.error) {
    const code = typeof record.error === "string" ? record.error : undefined;
    return {
      ok: false,
      configured: true,
      code: "unavailable",
      message:
        (code ? COMPANION_ERROR_TEXT[code] : undefined) ??
        "Companion hat die Anfrage abgelehnt.",
    };
  }
  const data = unwrapEnvelope(result.parsed);
  const gaps = new Set(
    [record, asRecord(data)].flatMap((payload) => [
      ...gapList(payload?.gaps),
      ...gapList(payload?.missing),
    ]),
  );
  return {
    ok: true,
    data,
    gaps: [...gaps],
    fetchedAt: Date.now(),
    source: "yfinance-companion",
    url,
  };
}

type SourceFetch =
  | { ok: true; data: unknown; fetchedAt: number; source: string }
  | {
      ok: false;
      configured: boolean;
      code: "unconfigured" | "unavailable" | "invalid_response" | "timeout";
      message: string;
    };

/** Call an operator-configured HTTPS JSON source. No user-supplied URLs are accepted. */
export async function configuredSource(
  ctx: Context,
  urlKey: string,
  tokenKeys: string[],
  params: Record<string, string> = {},
  timeoutMs = 9000,
): Promise<SourceFetch> {
  const raw = envValue(ctx, urlKey);
  if (!raw) {
    return {
      ok: false,
      configured: false,
      code: "unconfigured",
      message: `Quelle nicht konfiguriert (${urlKey}).`,
    };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return {
      ok: false,
      configured: true,
      code: "invalid_response",
      message: `${urlKey} ist keine gültige URL.`,
    };
  }
  if (
    url.protocol !== "https:" &&
    !["localhost", "127.0.0.1"].includes(url.hostname)
  ) {
    return {
      ok: false,
      configured: true,
      code: "invalid_response",
      message: `${urlKey} muss HTTPS verwenden.`,
    };
  }
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const token = envValue(ctx, ...tokenKeys, "INSIGHTS_SOURCE_TOKEN");
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const result = await fetchJson(url.toString(), { headers }, timeoutMs);
  if (!result.ok) {
    return {
      ok: false,
      configured: true,
      code: result.code,
      message: result.message,
    };
  }
  return {
    ok: true,
    data: unwrapEnvelope(result.parsed),
    fetchedAt: Date.now(),
    source: url.hostname,
  };
}

/* ------------------------------------------------------------------ */
/* News                                                                */
/* ------------------------------------------------------------------ */

const COMPANION_NEWS_GAPS = new Map([
  ["news:invalid_items", "Ungültige Nachrichten wurden ausgelassen."],
  [
    "news:no_items",
    "Die Quelle hat eine leere Nachrichtenliste nicht verlässlich bestätigt.",
  ],
  ["news:link_missing_partial", "Bei einigen Nachrichten fehlt der Link."],
  [
    "news:published_at_missing_partial",
    "Bei einigen Nachrichten fehlt der Veröffentlichungszeitpunkt.",
  ],
]);

function safeHttpUrl(value: unknown): string | null {
  const raw = text(value, 2000);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function canonicalUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_)/i.test(key)) url.searchParams.delete(key);
    }
    return url.toString().replace(/\/$/, "").toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

function normalizeNews(
  parsed: unknown,
  fallbackSource: string,
): { items: NewsItem[]; source: string | null; skipped: number } | null {
  const record = asRecord(unwrapEnvelope(parsed));
  const rawItems = Array.isArray(parsed)
    ? parsed
    : record && Array.isArray(record.items)
      ? record.items
      : record && Array.isArray(record.news)
        ? record.news
        : record && Array.isArray(record.articles)
          ? record.articles
          : null;
  if (!rawItems) return null;
  const sourceName = record ? text(record.source, 120) : null;
  const items: NewsItem[] = [];
  let skipped = 0;
  for (const raw of rawItems.slice(0, 200)) {
    const item = asRecord(raw);
    if (!item) {
      skipped += 1;
      continue;
    }
    const title = text(item.title ?? item.headline, 300);
    if (!title) {
      skipped += 1;
      continue;
    }
    const url = safeHttpUrl(item.url ?? item.link);
    const source =
      text(item.source ?? item.publisher, 120) ?? sourceName ?? fallbackSource;
    const publishedAt = parseTime(
      item.publishedAt ??
        item.published_at ??
        item.created_at ??
        item.datetime ??
        item.published,
    );
    const symbols = stringList(item.symbols)
      .map((s) => s.trim().toUpperCase())
      .filter((s) => SYMBOL_PATTERN.test(s));
    const summary = text(item.summary ?? item.description, 1500);
    let aiSummary: NewsItem["aiSummary"] = null;
    const aiRaw = item.aiSummary ?? item.ai_summary;
    if (typeof aiRaw === "string" && aiRaw.trim()) {
      aiSummary = { text: aiRaw.trim().slice(0, 1500), model: null };
    } else {
      const aiRecord = asRecord(aiRaw);
      const aiText = aiRecord
        ? text(aiRecord.text ?? aiRecord.summary, 1500)
        : null;
      if (aiText)
        aiSummary = { text: aiText, model: text(aiRecord?.model, 80) };
    }
    const rawId =
      text(item.id ?? item.articleId, 120) ??
      stableId(["news", url ?? "", title.toLowerCase()]);
    const id = rawId.replace(/[^a-zA-Z0-9:_.-]/g, "_").slice(0, 100);
    items.push({
      id: `news-${id}`,
      title,
      summary,
      url,
      source,
      publishedAt,
      symbols: [...new Set(symbols)].slice(0, 12),
      relevance: { score: 0, portfolio: false, watchlist: false, market: true },
      aiSummary,
      duplicates: 0,
      duplicateSources: [],
    });
  }
  return { items, source: sourceName, skipped };
}

/** Bundle duplicates and order deterministically: portfolio, watchlist, then market; recency tie-break. */
export function rankNews(
  items: NewsItem[],
  portfolioSymbols: Set<string>,
  watchlistSymbols: Set<string>,
  limit: number,
): NewsItem[] {
  const groups = new Map<string, NewsItem>();
  for (const item of items) {
    const key = item.url
      ? `url:${canonicalUrl(item.url)}`
      : `title:${item.title.toLowerCase().replace(/\s+/g, " ")}`;
    const existing = groups.get(key);
    if (existing) {
      existing.duplicates += 1;
      if (!existing.duplicateSources.includes(item.source)) {
        existing.duplicateSources.push(item.source);
      }
      existing.symbols = [...new Set([...existing.symbols, ...item.symbols])];
      if (!existing.summary && item.summary) existing.summary = item.summary;
      if (!existing.aiSummary && item.aiSummary)
        existing.aiSummary = item.aiSummary;
      if (existing.publishedAt === null && item.publishedAt !== null) {
        existing.publishedAt = item.publishedAt;
      }
    } else {
      groups.set(key, {
        ...item,
        symbols: [...item.symbols],
        duplicateSources: [],
      });
    }
  }
  const merged = [...groups.values()].map((item) => {
    const portfolio = item.symbols.some((s) => portfolioSymbols.has(s));
    const watchlist = item.symbols.some((s) => watchlistSymbols.has(s));
    const market = item.symbols.length === 0 || (!portfolio && !watchlist);
    const score =
      (portfolio ? 3 : 0) +
      (watchlist ? 2 : 0) +
      (market ? 0.5 : 0) +
      (item.aiSummary ? 0.1 : 0);
    return {
      ...item,
      relevance: { score, portfolio, watchlist, market },
    };
  });
  merged.sort((a, b) => {
    if (b.relevance.score !== a.relevance.score)
      return b.relevance.score - a.relevance.score;
    const at = a.publishedAt ?? 0;
    const bt = b.publishedAt ?? 0;
    if (bt !== at) return bt - at;
    return a.id.localeCompare(b.id);
  });
  return merged.slice(0, limit);
}

export async function fetchNews(
  ctx: Context,
  symbols: string[],
  portfolioSymbols: Set<string>,
  watchlistSymbols: Set<string>,
  limit: number,
  options: {
    scope?: "personal" | "market";
    marketUniverseSymbols?: string[];
  } = {},
): Promise<{
  items: NewsItem[];
  gaps: Gap[];
  source: {
    name: string;
    configured: boolean;
    ok: boolean;
    asOf: number | null;
    message?: string;
  };
}> {
  const gaps: Gap[] = [];
  const marketScope = options.scope === "market";
  const rankPortfolio = marketScope ? new Set<string>() : portfolioSymbols;
  const rankWatchlist = marketScope ? new Set<string>() : watchlistSymbols;
  const rank = (list: NewsItem[]) =>
    rankNews(list, rankPortfolio, rankWatchlist, limit);
  const hasDedicated = Boolean(envValue(ctx, "INSIGHTS_NEWS_URL"));
  const hasAlpaca = Boolean(
    envValue(ctx, "ALPACA_API_KEY") && envValue(ctx, "ALPACA_API_SECRET"),
  );
  const source = {
    name: marketScope ? "Marktnachrichten" : "news",
    configured: hasDedicated || hasAlpaca || companionConfigured(ctx),
    ok: false,
    asOf: null as number | null,
    message: undefined as string | undefined,
  };
  const items: NewsItem[] = [];

  if (hasDedicated) {
    const result = await configuredSource(
      ctx,
      "INSIGHTS_NEWS_URL",
      ["INSIGHTS_NEWS_TOKEN"],
      {
        symbols: marketScope ? "" : symbols.join(","),
        limit: String(Math.min(100, Math.max(limit * 2, 20))),
      },
      9000,
    );
    if (!result.ok) {
      gaps.push({
        area: "news",
        code: result.configured ? result.code : "unconfigured",
        message: `Nachrichtenquelle: ${result.message}`,
      });
      if (!companionConfigured(ctx)) {
        return { items, gaps, source: { ...source, message: result.message } };
      }
    } else {
      const normalized = normalizeNews(result.data, "INSIGHTS_NEWS_URL");
      if (!normalized) {
        gaps.push({
          area: "news",
          code: "invalid_response",
          message:
            "Nachrichtenquelle liefert kein erwartetes Format (items/news).",
        });
        if (!companionConfigured(ctx)) {
          return {
            items,
            gaps,
            source: { ...source, ok: false, message: "Ungültiges Format" },
          };
        }
      } else {
        source.name = "INSIGHTS_NEWS_URL";
        source.ok = true;
        source.asOf = result.fetchedAt;
        if (normalized.skipped) {
          gaps.push({
            area: "news",
            code: "partial",
            message: `${normalized.skipped} Nachrichten ohne Titel wurden ausgelassen.`,
          });
        }
        items.push(...normalized.items);
        return {
          items: rank(items),
          gaps,
          source,
        };
      }
    }
  }

  let alpacaNewsFailure: string | null = null;
  if (hasAlpaca) {
    let base: string | null = null;
    try {
      const url = new URL(
        envValue(ctx, "ALPACA_DATA_URL", "ALPACA_DATA_BASE_URL") ??
          "https://data.alpaca.markets",
      );
      if (url.href === "https://data.alpaca.markets/") base = url.origin;
    } catch {
      base = null;
    }
    if (!base) {
      alpacaNewsFailure =
        "ALPACA_DATA_URL ist ungültig (erlaubt ist nur https://data.alpaca.markets).";
    } else {
      const params = new URLSearchParams({
        limit: String(Math.min(50, Math.max(limit, 10))),
        include_content: "false",
        sort: "desc",
      });
      if (symbols.length) params.set("symbols", symbols.slice(0, 50).join(","));
      const result = await fetchJson(
        `${base}/v1beta1/news?${params.toString()}`,
        {
          headers: {
            "APCA-Api-Key-Id": envValue(ctx, "ALPACA_API_KEY") ?? "",
            "APCA-Api-Secret-Key": envValue(ctx, "ALPACA_API_SECRET") ?? "",
          },
        },
        9000,
      );
      if (!result.ok) {
        alpacaNewsFailure = result.message;
      } else {
        const normalized = normalizeNews(result.parsed, "Alpaca News");
        if (!normalized) {
          alpacaNewsFailure = "Alpaca News liefert kein erwartetes Format.";
        } else {
          source.name = "Alpaca News";
          source.ok = true;
          source.asOf =
            (result.parsed && asRecord(result.parsed)
              ? parseTime(asRecord(result.parsed)?.asof)
              : null) ?? Date.now();
          items.push(...normalized.items);
          if (normalized.skipped) {
            gaps.push({
              area: "news",
              code: "partial",
              message: `${normalized.skipped} Nachrichten ohne Titel wurden ausgelassen.`,
            });
          }
          return {
            items: rank(items),
            gaps,
            source,
          };
        }
      }
    }
    if (alpacaNewsFailure) {
      gaps.push({
        area: "news",
        code: "unavailable",
        message: `Alpaca News: ${alpacaNewsFailure}`,
      });
      if (!companionConfigured(ctx)) {
        return {
          items,
          gaps,
          source: {
            ...source,
            name: "Alpaca News",
            message: alpacaNewsFailure,
          },
        };
      }
    }
  }

  if (companionConfigured(ctx)) {
    const targetSource = marketScope
      ? (options.marketUniverseSymbols ?? [])
      : symbols;
    const targets = targetSource.slice(0, 6);
    if (targetSource.length > targets.length) {
      gaps.push({
        area: "news",
        code: "omitted",
        message: marketScope
          ? `Weitere ${targetSource.length - targets.length} Universumssymbole überschreiten das Companion-Nachrichtenlimit von 6 und wurden nicht abgefragt.`
          : `Weitere ${targetSource.length - targets.length} Symbole überschreiten das Companion-Nachrichtenlimit von 6 und wurden nicht abgefragt.`,
        symbols: targetSource.slice(6, 76),
      });
    }
    if (!targets.length) {
      const message = marketScope
        ? "Für Marktnachrichten ist eine allgemeine Nachrichtenquelle oder ein konfiguriertes Marktuniversum nötig."
        : "Keine Symbole für die Companion-Nachrichtensuche übergeben (Watchlist und Depot sind leer).";
      gaps.push({
        area: "news",
        code: "unconfigured",
        message,
      });
      return {
        items,
        gaps,
        source: {
          ...source,
          name: marketScope
            ? "Marktnachrichten"
            : "yfinance Companion (news)",
          configured: marketScope ? false : source.configured,
          ok: false,
          message,
        },
      };
    }
    const failedSymbols: string[] = [];
    let allFailuresInvalid = true;
    let lastError = "";
    const perSymbol = await Promise.all(
      targets.map(async (symbol) => {
        const result = await companionResearch(
          ctx,
          { symbol, kind: "news" },
          10_000,
        );
        if (!result.ok)
          return {
            ok: false as const,
            symbol,
            code: result.code,
            message: result.message,
          };
        const normalized = normalizeNews(result.data, "yfinance Companion");
        if (!normalized || result.gaps.includes("news:invalid_response")) {
          return {
            ok: false as const,
            symbol,
            code: "invalid_response" as const,
            message: "Die Quelle lieferte keine gültige Nachrichtenliste.",
          };
        }
        return {
          ok: true as const,
          symbol,
          normalized,
          gaps: result.gaps,
          fetchedAt: result.fetchedAt,
        };
      }),
    );
    for (const outcome of perSymbol) {
      if (!outcome.ok) {
        failedSymbols.push(outcome.symbol);
        allFailuresInvalid &&= outcome.code === "invalid_response";
        lastError = outcome.message;
        continue;
      }
      source.ok = true;
      source.asOf = Math.max(source.asOf ?? 0, outcome.fetchedAt);
      source.name = "yfinance Companion (news)";
      if (outcome.normalized.skipped) {
        gaps.push({
          area: "news",
          code: "partial",
          message: `${outcome.normalized.skipped} Nachrichten ohne Titel wurden ausgelassen.`,
          symbols: [outcome.symbol],
        });
      }
      for (const reason of outcome.gaps) {
        gaps.push({
          area: "news",
          code: "partial",
          message: COMPANION_NEWS_GAPS.get(reason) ?? reason,
          symbols: [outcome.symbol],
        });
      }
      for (const item of outcome.normalized.items) {
        if (item.symbols.length === 0) item.symbols = [outcome.symbol];
        items.push(item);
      }
    }
    if (!source.ok) {
      const message = `Companion News: ${lastError || "keine Antwort"}`;
      source.name = "yfinance Companion (news)";
      source.message = message;
      gaps.push({
        area: "news",
        code: allFailuresInvalid ? "invalid_response" : "unavailable",
        message,
        symbols: failedSymbols,
      });
    } else if (failedSymbols.length) {
      gaps.push({
        area: "news",
        code: "partial",
        message: `Companion News für ${failedSymbols.length} von ${targets.length} Symbolen nicht verfügbar.`,
        symbols: failedSymbols,
      });
    }
    return {
      items: rank(items),
      gaps,
      source,
    };
  }

  gaps.push({
    area: "news",
    code: "unconfigured",
    message: marketScope
      ? "Für Marktnachrichten ist eine allgemeine Nachrichtenquelle oder ein konfiguriertes Marktuniversum nötig."
      : "Keine Nachrichtenquelle konfiguriert (INSIGHTS_NEWS_URL, Alpaca oder Companion).",
  });
  return { items, gaps, source };
}

/* ------------------------------------------------------------------ */
/* Earnings                                                            */
/* ------------------------------------------------------------------ */

export function normalizeSession(value: unknown): EarningsEvent["session"] {
  const v =
    typeof value === "string"
      ? value
          .trim()
          .toLowerCase()
          .replace(/[\s_]+/g, "-")
      : "";
  if (["before", "pre", "pre-market", "bmo", "before-market"].includes(v))
    return "before";
  if (["after", "post", "post-market", "amc", "after-market"].includes(v))
    return "after";
  if (["during", "market", "intraday", "regular"].includes(v)) return "during";
  return "unknown";
}

export function normalizeStatus(
  value: unknown,
  isEstimate?: unknown,
): EarningsEvent["status"] {
  if (isEstimate === true) return "estimated";
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (["confirmed", "bestätigt", "bestaetigt", "actual"].includes(v))
    return "confirmed";
  if (
    [
      "estimated",
      "estimate",
      "projekted",
      "projected",
      "expected",
      "geschätzt",
      "geschaetzt",
      "unconfirmed",
    ].includes(v)
  )
    return "estimated";
  if (["unknown", "unbekannt", ""].includes(v)) return "unknown";
  return "unknown";
}

function dateOnly(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (isValidDateString(trimmed)) return trimmed;
    if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed))
        return new Date(parsed).toISOString().slice(0, 10);
    }
  }
  return null;
}

function normalizeEarnings(
  parsed: unknown,
  symbol: string,
  fallbackSource: string,
  fetchedAt: number,
): {
  events: EarningsEvent[];
  source: string;
  asOf: number;
  gaps: string[];
} | null {
  const record = asRecord(unwrapEnvelope(parsed));
  const raw = Array.isArray(parsed)
    ? parsed
    : record && Array.isArray(record.earnings)
      ? record.earnings
      : record && Array.isArray(record.events)
        ? record.events
        : record && Array.isArray(record.items)
          ? record.items
          : null;
  if (!raw) return null;
  const rootSource = (record && text(record.source, 120)) ?? fallbackSource;
  const asOf = (record && parseTime(record.asOf)) ?? fetchedAt;
  const events: EarningsEvent[] = [];
  for (const entry of raw.slice(0, 120)) {
    const item = asRecord(entry);
    if (!item) continue;
    const timeRaw = item.time ?? item.dateTime ?? item.scheduledAt;
    const hasExplicitTime =
      typeof timeRaw === "number" ||
      (typeof timeRaw === "string" &&
        (timeRaw.includes("T") || /^\d+$/.test(timeRaw)));
    const time = hasExplicitTime ? parseTime(timeRaw) : null;
    const date =
      dateOnly(item.date ?? (hasExplicitTime ? timeRaw : null)) ??
      (time !== null ? new Date(time).toISOString().slice(0, 10) : null);
    if (date === null && time === null) continue;
    let status = normalizeStatus(item.status, item.isEstimate);
    if (status === "unknown" && item.confirmed === true) status = "confirmed";
    if (status === "unknown" && item.estimated === true) status = "estimated";
    const session = normalizeSession(
      item.session ?? item.timeOfDay ?? item.when,
    );
    events.push({
      symbol,
      date,
      time,
      session,
      status,
      fiscalPeriod: text(item.fiscalPeriod ?? item.period, 40),
      epsEstimate: finiteNumber(item.epsEstimate ?? item.eps_estimate),
      epsActual: finiteNumber(item.epsActual ?? item.eps_actual),
      revenueEstimate: finiteNumber(
        item.revenueEstimate ?? item.revenue_estimate,
      ),
      revenueActual: finiteNumber(item.revenueActual ?? item.revenue_actual),
      source: text(item.source, 120) ?? rootSource,
      updatedAt: parseTime(item.updatedAt ?? item.updated_at) ?? asOf,
    });
  }
  for (const item of events) {
    item.source = item.source || rootSource;
  }
  events.sort((a, b) => {
    const at = a.time ?? (a.date ? Date.parse(`${a.date}T12:00:00Z`) : 0);
    const bt = b.time ?? (b.date ? Date.parse(`${b.date}T12:00:00Z`) : 0);
    return at - bt;
  });
  const gaps = gapList(record?.gaps);
  if (events.length < raw.length)
    gaps.push(`${raw.length - events.length} Earnings-Einträge konnten nicht ausgewertet werden.`);
  return { events, source: rootSource, asOf, gaps };
}

type EarningsOutcome = {
  events: EarningsEvent[];
  gaps: Gap[];
  source: string;
  configured: boolean;
  ok: boolean;
  asOf: number | null;
};

const earningsCache = new Map<
  string,
  { expiresAt: number; day: string; value: EarningsOutcome }
>();
const earningsInflight = new Map<string, Promise<EarningsOutcome>>();
const earningsScopeIds = new WeakMap<object, number>();
let earningsScopeCounter = 1;

function earningsCacheTtlMs(ctx: Context): number {
  const raw = envValue(ctx, "INSIGHTS_EARNINGS_CACHE_TTL_SEC");
  const seconds =
    raw === undefined || raw.trim() === "" ? 600 : Number(raw);
  if (!Number.isFinite(seconds)) return 600_000;
  return Math.min(3_600, Math.max(0, Math.floor(seconds))) * 1000;
}

function earningsScopeId(ctx: Context): number {
  const scope = ctx.db as unknown;
  if (scope && (typeof scope === "object" || typeof scope === "function")) {
    const key = scope as object;
    let id = earningsScopeIds.get(key);
    if (id === undefined) {
      id = earningsScopeCounter;
      earningsScopeCounter += 1;
      earningsScopeIds.set(key, id);
    }
    return id;
  }
  return 0;
}

function earningsCacheKey(ctx: Context, symbol: string, day: string): string {
  // Hash environment markers instead of storing token material in keys.
  const tokenHash = stableId([
    envValue(ctx, "MARKET_COMPANION_TOKEN") ?? "",
    envValue(ctx, "MARKET_COMPANION_URL") ?? "",
  ]);
  return `${earningsScopeId(ctx)}|${tokenHash}|${day}|${symbol}`;
}

function cloneEarningsOutcome(value: EarningsOutcome): EarningsOutcome {
  return {
    ...value,
    events: value.events.map((event) => ({ ...event })),
    gaps: value.gaps.map((gap) => ({
      ...gap,
      ...(gap.symbols ? { symbols: [...gap.symbols] } : {}),
    })),
  };
}

export function clearEarningsCache(): void {
  earningsCache.clear();
  earningsInflight.clear();
}

export async function fetchEarnings(
  ctx: Context,
  symbol: string,
): Promise<EarningsOutcome> {
  const ttlMs = earningsCacheTtlMs(ctx);
  if (ttlMs <= 0) return fetchEarningsUncached(ctx, symbol);
  const day = new Date().toISOString().slice(0, 10);
  const key = earningsCacheKey(ctx, symbol, day);
  const now = Date.now();
  const cached = earningsCache.get(key);
  if (cached && cached.day === day && cached.expiresAt > now) {
    return cloneEarningsOutcome(cached.value);
  }
  if (cached) earningsCache.delete(key);
  const pending = earningsInflight.get(key);
  if (pending) return pending.then(cloneEarningsOutcome);
  const promise = fetchEarningsUncached(ctx, symbol)
    .then((outcome) => {
      if (outcome.ok && ttlMs > 0) {
        if (earningsCache.size >= 500) {
          const oldest = earningsCache.keys().next().value;
          if (oldest !== undefined) earningsCache.delete(oldest);
        }
        earningsCache.set(key, {
          expiresAt: Date.now() + ttlMs,
          day,
          value: cloneEarningsOutcome(outcome),
        });
      }
      return outcome;
    })
    .finally(() => {
      if (earningsInflight.get(key) === promise) earningsInflight.delete(key);
    });
  earningsInflight.set(key, promise);
  return promise.then(cloneEarningsOutcome);
}

async function fetchEarningsUncached(
  ctx: Context,
  symbol: string,
): Promise<EarningsOutcome> {
  const result = await companionResearch(ctx, { symbol, kind: "earnings" });
  if (!result.ok) {
    return {
      events: [],
      gaps: [
        {
          area: "earnings",
          code: result.configured ? result.code : "unconfigured",
          message: result.message,
        },
      ],
      source: "yfinance Companion (earnings)",
      configured: result.configured,
      ok: false,
      asOf: null,
    };
  }
  const normalized = normalizeEarnings(
    result.data,
    symbol,
    "yfinance Companion",
    result.fetchedAt,
  );
  if (!normalized) {
    return {
      events: [],
      gaps: [
        {
          area: "earnings",
          code: "invalid_response",
          message: `Earnings-Antwort für ${symbol} hat kein erwartetes Format.`,
        },
      ],
      source: "yfinance Companion (earnings)",
      configured: true,
      ok: false,
      asOf: null,
    };
  }
  return {
    events: normalized.events,
    gaps: normalized.gaps.map((message) => ({
      area: "earnings",
      code: "partial" as const,
      message: `${symbol}: ${message}`,
    })),
    source: normalized.source,
    configured: true,
    ok: true,
    asOf: normalized.asOf,
  };
}

/** Upcoming events in a specific time zone; date-only entries are compared as local calendar dates. */
export function upcomingEarnings(
  events: EarningsEvent[],
  now: number,
  zone: string,
): EarningsEvent[] {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));
  return events
    .filter((event) => {
      if (event.time !== null) return event.time >= now - 6 * 3600_000;
      return event.date !== null && event.date >= today;
    })
    .sort((a, b) => {
      const at = a.time ?? Date.parse(`${a.date}T12:00:00Z`);
      const bt = b.time ?? Date.parse(`${b.date}T12:00:00Z`);
      return at - bt;
    });
}

/* ------------------------------------------------------------------ */
/* Fundamentals                                                        */
/* ------------------------------------------------------------------ */

const LINE_ALIASES: Record<StatementLine, string[]> = {
  revenue: ["revenue", "totalRevenue", "total_revenue"],
  grossProfit: ["grossProfit", "gross_profit"],
  operatingIncome: ["operatingIncome", "operating_income"],
  netIncome: ["netIncome", "net_income"],
  epsDiluted: ["epsDiluted", "dilutedEPS", "eps_diluted", "diluted_eps"],
  totalAssets: ["totalAssets", "total_assets"],
  totalLiabilities: ["totalLiabilities", "total_liabilities"],
  totalEquity: [
    "totalEquity",
    "stockholdersEquity",
    "total_equity",
    "stockholders_equity",
  ],
  operatingCashFlow: [
    "operatingCashFlow",
    "operating_cash_flow",
    "totalCashFromOperatingActivities",
  ],
  capitalExpenditure: [
    "capitalExpenditure",
    "capital_expenditure",
    "capitalExpenditures",
  ],
  freeCashFlow: ["freeCashFlow", "free_cash_flow"],
  dividendsPerShare: ["dividendsPerShare", "dividends_per_share"],
};

const STATEMENT_LINES = Object.keys(LINE_ALIASES) as StatementLine[];

function emptyValues(): Record<StatementLine, number | null> {
  return {
    revenue: null,
    grossProfit: null,
    operatingIncome: null,
    netIncome: null,
    epsDiluted: null,
    totalAssets: null,
    totalLiabilities: null,
    totalEquity: null,
    operatingCashFlow: null,
    capitalExpenditure: null,
    freeCashFlow: null,
    dividendsPerShare: null,
  };
}

function normalizePeriodType(
  value: unknown,
): FinancialPeriod["periodType"] | null {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (["quarter", "quarterly", "q", "3m", "q1", "q2", "q3", "q4"].includes(v))
    return "quarter";
  if (["annual", "yearly", "year", "a", "fy", "12m"].includes(v))
    return "annual";
  return null;
}

export function normalizeFinancials(
  parsed: unknown,
  _symbol: string,
  fetchedAt: number,
): {
  periods: FinancialPeriod[];
  name: string | null;
  currency: string | null;
  source: string;
  asOf: number;
  gaps: string[];
} | null {
  const record = asRecord(unwrapEnvelope(parsed));
  const raw = Array.isArray(parsed)
    ? parsed
    : record && Array.isArray(record.periods)
      ? record.periods
      : record && Array.isArray(record.statements)
        ? record.statements
        : null;
  if (!raw) return null;
  const rootCurrency = record
    ? (text(record.currency ?? record.reportingCurrency, 12)?.toUpperCase() ??
      null)
    : null;
  const rootSource =
    (record && text(record.source, 120)) ?? "yfinance Companion";
  const periods: FinancialPeriod[] = [];
  const seen = new Set<string>();
  for (const entry of raw.slice(0, 80)) {
    const item = asRecord(entry);
    if (!item) continue;
    const periodEnd = dateOnly(
      item.periodEnd ?? item.period_end ?? item.endDate ?? item.date,
    );
    if (!periodEnd) continue;
    const periodType =
      normalizePeriodType(item.periodType ?? item.period_type ?? item.type) ??
      "quarter";
    const dedupe = `${periodType}:${periodEnd}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const values = emptyValues();
    const sourceValues = asRecord(item.values) ?? asRecord(item.lines) ?? item;
    for (const line of STATEMENT_LINES) {
      for (const alias of LINE_ALIASES[line]) {
        const value = finiteNumber(sourceValues[alias]);
        if (value !== null) {
          values[line] = value;
          break;
        }
      }
    }
    const currency = text(item.currency, 12)?.toUpperCase() ?? rootCurrency;
    const unit = text(item.unit, 24) ?? currency ?? "unbekannt";
    periods.push({
      periodEnd,
      fiscalPeriod: text(
        item.fiscalPeriod ?? item.fiscal_period ?? item.period,
        40,
      ),
      periodType,
      reportedAt: parseTime(
        item.reportedAt ?? item.reported_at ?? item.filedAt,
      ),
      currency,
      unit,
      values,
    });
  }
  periods.sort(
    (a, b) =>
      b.periodEnd.localeCompare(a.periodEnd) ||
      (a.periodType === b.periodType ? 0 : a.periodType === "quarter" ? -1 : 1),
  );
  return {
    periods,
    name: record ? text(record.name ?? record.longName, 160) : null,
    currency: rootCurrency,
    source: rootSource,
    asOf: (record && parseTime(record.asOf)) ?? fetchedAt,
    gaps: gapList(record?.gaps),
  };
}

export async function fetchFundamentals(
  ctx: Context,
  symbol: string,
): Promise<FundamentalsPayload> {
  const gaps: Gap[] = [];
  let periods: FinancialPeriod[] = [];
  let name: string | null = null;
  let currency: string | null = null;
  let source: string | null = null;
  let asOf: number | null = null;
  // Both companion calls are independent; run them in parallel.
  const earningsPromise = fetchEarnings(ctx, symbol);
  const financials = await companionResearch(
    ctx,
    { symbol, kind: "financials" },
    15_000,
  );
  if (!financials.ok) {
    gaps.push({
      area: "fundamentals",
      code: financials.configured ? financials.code : "unconfigured",
      message: financials.message,
    });
  } else {
    const normalized = normalizeFinancials(
      financials.data,
      symbol,
      financials.fetchedAt,
    );
    if (!normalized) {
      gaps.push({
        area: "fundamentals",
        code: "invalid_response",
        message:
          "Financials-Antwort hat kein erwartetes Format (periods/statements).",
      });
    } else {
      periods = normalized.periods;
      name = normalized.name;
      currency = normalized.currency;
      source = normalized.source;
      asOf = normalized.asOf;
      if (!periods.length) {
        gaps.push({
          area: "fundamentals",
          code: "partial",
          message: `Keine Berichtsperioden für ${symbol} geliefert.`,
        });
      }
      for (const message of normalized.gaps) {
        gaps.push({ area: "fundamentals", code: "partial", message });
      }
      const incomplete = periods.filter((p) =>
        STATEMENT_LINES.every((line) => p.values[line] === null),
      ).length;
      if (incomplete > 0) {
        gaps.push({
          area: "fundamentals",
          code: "partial",
          message: `${incomplete} Perioden enthalten keine der unterstützten Kennzahlen.`,
        });
      }
    }
  }
  const earningsResult = await earningsPromise;
  gaps.push(...earningsResult.gaps);
  return {
    symbol,
    name,
    currency,
    source,
    asOf,
    periods,
    earnings: earningsResult.events,
    gaps,
  };
}

/* ------------------------------------------------------------------ */
/* Options                                                             */
/* ------------------------------------------------------------------ */

const OPTION_UNDERLYING_KEYS = ["underlying", "quote"];
const OPTION_CONTRACT_LIMIT = 800;
const OPTION_CHAIN_GAPS = new Map<string, Pick<Gap, "code" | "message">>([
  [
    "options:empty_chain",
    {
      code: "partial",
      message: "Die Quelle hat eine leere Optionskette nicht verlässlich bestätigt.",
    },
  ],
  [
    "options:chain_unavailable",
    {
      code: "unavailable",
      message: "Optionskette konnte nicht abgerufen werden.",
    },
  ],
  [
    "options:chain_side_unavailable",
    {
      code: "unavailable",
      message: "Call- oder Put-Tabelle fehlt in der Optionskette.",
    },
  ],
  [
    "options:invalid_contracts",
    {
      code: "invalid_response",
      message: "Optionskontrakte mit ungültigem Strike wurden ausgelassen.",
    },
  ],
]);

function normalizeUnderlying(
  record: Record<string, unknown>,
  symbol: string,
  fallbackSource: string,
): Quote | null {
  for (const key of OPTION_UNDERLYING_KEYS) {
    const raw = asRecord(record[key]);
    if (!raw) continue;
    const price = finiteNumber(raw.price ?? raw.last ?? raw.regularMarketPrice);
    const previousClose = finiteNumber(
      raw.previousClose ?? raw.prevClose ?? raw.regularMarketPreviousClose,
    );
    const change =
      price !== null && previousClose !== null
        ? price - previousClose
        : finiteNumber(raw.change);
    const changePercent =
      change !== null && previousClose
        ? (change / previousClose) * 100
        : finiteNumber(raw.changePercent);
    const book = sanitizeQuoteBook(
      price,
      finiteNumber(raw.bid),
      finiteNumber(raw.ask),
    );
    return {
      symbol,
      price,
      previousClose,
      change,
      changePercent,
      bid: book.bid,
      ask: book.ask,
      time: parseTime(raw.time ?? raw.timestamp ?? raw.asOf),
      feed: text(raw.feed, 40),
      delayed: typeof raw.delayed === "boolean" ? raw.delayed : null,
      currency: text(raw.currency, 12)?.toUpperCase() ?? null,
      source: text(raw.source, 120) ?? fallbackSource,
      book: book.book,
    };
  }
  return null;
}

export function normalizeContracts(
  raw: unknown,
  type: "call" | "put",
  expiration: string,
  currency: string | null,
): OptionContract[] {
  if (!Array.isArray(raw)) return [];
  const contracts: OptionContract[] = [];
  for (const entry of raw.slice(0, OPTION_CONTRACT_LIMIT)) {
    const item = asRecord(entry);
    if (!item) continue;
    const strike = finiteNumber(item.strike ?? item.strikePrice);
    if (strike === null || strike <= 0) continue;
    const expiry =
      dateOnly(item.expiration ?? item.expirationDate) ?? expiration;
    const rawBid = finiteNumber(item.bid);
    const rawAsk = finiteNumber(item.ask);
    const rawLast = finiteNumber(item.last ?? item.lastPrice);
    let bid = rawBid !== null && rawBid > 0 ? rawBid : null;
    let ask = rawAsk !== null && rawAsk > 0 ? rawAsk : null;
    const last = rawLast !== null && rawLast > 0 ? rawLast : null;
    const rawMark = finiteNumber(item.mark ?? item.mid);
    let mark = rawMark !== null && rawMark > 0 ? rawMark : null;
    // Crossed quotes are invalid as a market price and as a basis for marks.
    const crossed = bid !== null && ask !== null && bid > ask;
    if (crossed) {
      bid = null;
      ask = null;
      mark = null;
    } else if (mark === null && bid !== null && ask !== null && ask >= bid) {
      // Never derive a phantom mid price from a zero/negative bid or ask.
      mark = (bid + ask) / 2;
    }
    const rawIv = finiteNumber(
      item.impliedVolatility ?? item.implied_volatility ?? item.iv,
    );
    // Without a usable mark an implied volatility is meaningless; show it as
    // unavailable instead of printing misleading 0.0 % / 0.8 % values.
    const impliedVolatility =
      mark === null || rawIv === null || rawIv <= 0 ? null : rawIv;
    contracts.push({
      contractSymbol: text(
        item.contractSymbol ?? item.contract_symbol ?? item.symbol,
        60,
      ),
      type,
      strike,
      expiration: expiry,
      bid,
      ask,
      last,
      mark,
      impliedVolatility,
      delta: finiteNumber(item.delta),
      gamma: finiteNumber(item.gamma),
      theta: finiteNumber(item.theta),
      vega: finiteNumber(item.vega),
      rho: finiteNumber(item.rho),
      openInterest: finiteNumber(item.openInterest ?? item.open_interest),
      volume: finiteNumber(item.volume),
      inTheMoney:
        typeof item.inTheMoney === "boolean"
          ? item.inTheMoney
          : typeof item.in_the_money === "boolean"
            ? item.in_the_money
            : null,
      multiplier:
        finiteNumber(item.multiplier) !== null &&
        (finiteNumber(item.multiplier) as number) > 0
          ? (finiteNumber(item.multiplier) as number)
          : 100,
      currency: text(item.currency, 12)?.toUpperCase() ?? currency,
    });
  }
  contracts.sort((a, b) => a.strike - b.strike);
  return contracts;
}

function normalizeExpirations(
  raw: unknown,
): { date: string; daysToExpiry: number | null }[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: { date: string; daysToExpiry: number | null }[] = [];
  for (const entry of raw.slice(0, 80)) {
    let date: string | null = null;
    let days: number | null = null;
    if (typeof entry === "string") date = dateOnly(entry);
    else {
      const rec = asRecord(entry);
      if (rec) {
        date = dateOnly(rec.date ?? rec.expiration ?? rec.expirationDate);
        days = finiteNumber(rec.daysToExpiry ?? rec.days);
      }
    }
    if (!date || seen.has(date)) continue;
    seen.add(date);
    result.push({ date, daysToExpiry: days });
  }
  result.sort((a, b) => a.date.localeCompare(b.date));
  return result;
}

export async function fetchOptions(
  ctx: Context,
  symbol: string,
  expiration: string | null,
  purpose: "analysis" | "activity" = "analysis",
): Promise<OptionsPayload> {
  const gaps: Gap[] = [];
  const params: Record<string, string> = { symbol, kind: "options" };
  if (expiration) params.expiration = expiration;
  const result = await companionResearch(ctx, params, 15_000);
  if (!result.ok) {
    gaps.push({
      area: "options",
      code: result.configured ? result.code : "unconfigured",
      message: result.message,
    });
    return {
      symbol,
      underlying: null,
      expirations: [],
      chain: null,
      gaps,
      source: null,
    };
  }
  const record = asRecord(result.data);
  if (!record) {
    gaps.push({
      area: "options",
      code: "invalid_response",
      message: "Options-Antwort ist kein Objekt.",
    });
    return {
      symbol,
      underlying: null,
      expirations: [],
      chain: null,
      gaps,
      source: null,
    };
  }
  const source = text(record.source, 120) ?? "yfinance Companion";
  const sourceGaps = new Set(result.gaps);
  const underlying = normalizeUnderlying(record, symbol, source);
  if (!underlying)
    gaps.push({
      area: "options",
      code: "partial",
      message: "Kein Basiswertkurs in der Optionsantwort enthalten.",
    });
  const expirations = normalizeExpirations(
    record.expirations ?? record.expirationDates,
  );
  const chainRaw = asRecord(record.chain);
  const currencies =
    text(record.currency, 12)?.toUpperCase() ?? underlying?.currency ?? null;
  let chain: OptionsPayload["chain"] = null;
  if (!chainRaw) {
    gaps.push({
      area: "options",
      code: "partial",
      message: "Keine Optionskette in der Antwort enthalten.",
    });
  } else {
    const chainExpiration =
      dateOnly(chainRaw.expiration ?? chainRaw.expirationDate) ?? expiration;
    if (!chainExpiration) {
      gaps.push({
        area: "options",
        code: "invalid_response",
        message: "Optionskette ohne gültigen Verfall.",
      });
    } else if (expiration && chainExpiration !== expiration) {
      gaps.push({
        area: "options",
        code: "partial",
        message: `Quelle lieferte Kette für ${chainExpiration} statt ${expiration}.`,
      });
    } else {
      const calls = normalizeContracts(
        chainRaw.calls,
        "call",
        chainExpiration,
        currencies,
      );
      const puts = normalizeContracts(
        chainRaw.puts,
        "put",
        chainExpiration,
        currencies,
      );
      const rawCallCount = Array.isArray(chainRaw.calls)
        ? chainRaw.calls.length
        : null;
      const rawPutCount = Array.isArray(chainRaw.puts)
        ? chainRaw.puts.length
        : null;
      if (rawCallCount === null || rawPutCount === null) {
        sourceGaps.add("options:chain_side_unavailable");
      }
      if (
        calls.length < Math.min(rawCallCount ?? 0, OPTION_CONTRACT_LIMIT) ||
        puts.length < Math.min(rawPutCount ?? 0, OPTION_CONTRACT_LIMIT)
      ) {
        sourceGaps.add("options:invalid_contracts");
      }
      if (chainRaw.truncated === true) {
        gaps.push({
          area: "options",
          code: "omitted",
          message:
            "Optionskette wurde von der Quelle gekürzt (truncated); nicht alle Kontrakte sind enthalten.",
        });
      }
      const contracts = [...calls, ...puts];
      const withoutMark = contracts.filter((contract) => contract.mark === null).length;
      if (withoutMark > 0) {
        gaps.push({
          area: "options",
          code: "partial",
          message: `Für ${withoutMark} Kontrakte fehlt ein belastbarer Markpreis; IV und ATM-Straddle sind dort nicht verfügbar.`,
        });
      }
      // An explicitly empty snapshot is a successful activity check. Missing or
      // rejected contracts do not prove zero activity. Analysis needs a contract.
      const emptySnapshot =
        purpose === "activity" &&
        rawCallCount === 0 &&
        rawPutCount === 0 &&
        chainRaw.truncated !== true &&
        ![...sourceGaps].some((reason) => OPTION_CHAIN_GAPS.has(reason));
      if (!calls.length && !puts.length && !emptySnapshot) {
        gaps.push({
          area: "options",
          code: "partial",
          message: `Optionskette für ${chainExpiration} enthält keine Kontrakte.`,
        });
      } else {
        chain = {
          expiration: chainExpiration,
          asOf:
            parseTime(chainRaw.asOf ?? chainRaw.timestamp) ??
            parseTime(record.asOf) ??
            result.fetchedAt,
          delayed:
            typeof chainRaw.delayed === "boolean" ? chainRaw.delayed : null,
          feed: text(chainRaw.feed, 40),
          source: text(chainRaw.source, 120) ?? source,
          calls,
          puts,
        };
        if (!expirations.some((e) => e.date === chainExpiration)) {
          expirations.push({ date: chainExpiration, daysToExpiry: null });
          expirations.sort((a, b) => a.date.localeCompare(b.date));
        }
      }
    }
  }
  gaps.unshift(
    ...Array.from(sourceGaps, (reason): Gap => ({
      area: "options",
      ...(OPTION_CHAIN_GAPS.get(reason) ?? { code: "partial", message: reason }),
      symbols: [symbol],
    })),
  );
  return { symbol, underlying, expirations, chain, gaps, source };
}

/* ------------------------------------------------------------------ */
/* Macro calendar and yield curve                                      */
/* ------------------------------------------------------------------ */

function normalizeCalendarType(value: unknown): CalendarEvent["type"] {
  const v = typeof value === "string" ? value.toLowerCase() : "";
  if (["macro", "economic", "economy", "data"].includes(v)) return "macro";
  if (
    [
      "centralbank",
      "central-bank",
      "central_bank",
      "rate",
      "rates",
      "monetary",
    ].includes(v)
  )
    return "centralbank";
  if (["dividend", "dividends"].includes(v)) return "dividend";
  if (["earnings", "earning"].includes(v)) return "earnings";
  return "other";
}

function normalizeImportance(value: unknown): CalendarEvent["importance"] {
  const v = typeof value === "string" ? value.toLowerCase() : "";
  if (["high", "hoch", "3"].includes(v)) return "high";
  if (["medium", "mittel", "2"].includes(v)) return "medium";
  if (["low", "niedrig", "1"].includes(v)) return "low";
  return "unknown";
}

const CALENDAR_EVENT_LIMIT = 600;

function normalizeCalendarPayload(
  parsed: unknown,
  fetchedAt: number,
  range: { from: string; to: string; types: string[]; zone: string },
): {
  events: CalendarEvent[];
  source: string;
  asOf: number;
  gaps: string[];
  skipped: number;
  omitted: number;
} | null {
  const record = asRecord(unwrapEnvelope(parsed));
  const raw = Array.isArray(parsed)
    ? parsed
    : record && Array.isArray(record.events)
      ? record.events
      : record && Array.isArray(record.items)
        ? record.items
        : null;
  if (!raw) return null;
  const rootSource = (record && text(record.source, 120)) ?? "Kalenderquelle";
  const wanted = new Set(range.types);
  const dateFormat = new Intl.DateTimeFormat("en-CA", {
    timeZone: range.zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const events: CalendarEvent[] = [];
  let skipped = 0;
  let omitted = 0;
  // The upstream body is size-bounded by fetchJson. Scan it for matches,
  // but fully normalize and retain at most CALENDAR_EVENT_LIMIT events.
  for (const entry of raw) {
    const item = asRecord(entry);
    if (!item) {
      skipped += 1;
      continue;
    }
    const type = normalizeCalendarType(item.type);
    if (wanted.size && !wanted.has(type)) continue;
    const explicitTime = item.time ?? item.timestamp ?? item.dateTime;
    const allDay =
      item.allDay === true ||
      item.all_day === true ||
      explicitTime === undefined ||
      explicitTime === null;
    const timestamp = allDay ? null : parseTime(explicitTime);
    const time =
      timestamp !== null && Number.isFinite(new Date(timestamp).getTime())
        ? timestamp
        : null;
    const date = dateOnly(item.date);
    const day = date ?? (time === null ? null : dateFormat.format(time));
    if (day !== null && (day < range.from || day > range.to)) continue;
    const title = text(item.title ?? item.name ?? item.event, 240);
    if (!title || day === null) {
      skipped += 1;
      continue;
    }
    if (events.length === CALENDAR_EVENT_LIMIT) {
      omitted += 1;
      continue;
    }
    const source = text(item.source, 120) ?? rootSource;
    const revisionRaw = finiteNumber(item.revision ?? item.version);
    const revision =
      revisionRaw !== null && revisionRaw >= 1 ? Math.trunc(revisionRaw) : 1;
    const rawSymbol = text(item.symbol ?? item.ticker, 31)?.toUpperCase();
    const symbol =
      rawSymbol && SYMBOL_PATTERN.test(rawSymbol) ? rawSymbol : null;
    const rawId =
      text(item.id, 100) ??
      stableId([
        "calendar",
        type,
        title,
        date ?? "",
        time ?? "",
        text(item.country ?? item.region, 60) ?? "",
      ]);
    const id = rawId.replace(/[^a-zA-Z0-9:_.-]/g, "_").slice(0, 100);
    events.push({
      id: `cal-${id}`,
      type,
      title,
      country: text(item.country ?? item.region, 60),
      currency: text(item.currency, 12)?.toUpperCase() ?? null,
      importance: normalizeImportance(item.importance),
      time,
      date,
      allDay: allDay || time === null,
      status: normalizeStatus(item.status, item.isEstimate),
      period: text(item.period ?? item.referencePeriod, 60),
      actual: finiteNumber(item.actual),
      estimate: finiteNumber(item.estimate ?? item.consensus),
      previous: finiteNumber(item.previous ?? item.prior),
      unit: text(item.unit, 24),
      revision,
      revisedAt: parseTime(item.revisedAt ?? item.updatedAt),
      source,
      url: safeHttpUrl(item.url),
      updatedAt:
        parseTime(item.updatedAt ?? item.updated_at) ??
        parseTime(record?.asOf) ??
        fetchedAt,
      symbol,
      name: text(item.name ?? item.company ?? item.companyName, 160),
      session: normalizeSession(
        item.session ?? item.timeOfDay ?? item.time_of_day ?? item.when,
      ),
      epsEstimate: finiteNumber(item.epsEstimate ?? item.eps_estimate),
      epsActual: finiteNumber(item.epsActual ?? item.eps_actual),
      revenueEstimate: finiteNumber(
        item.revenueEstimate ?? item.revenue_estimate,
      ),
      revenueActual: finiteNumber(item.revenueActual ?? item.revenue_actual),
    });
  }
  events.sort((a, b) => {
    const at = a.time ?? (a.date ? Date.parse(`${a.date}T00:00:00Z`) : 0);
    const bt = b.time ?? (b.date ? Date.parse(`${b.date}T00:00:00Z`) : 0);
    return at - bt || a.id.localeCompare(b.id);
  });
  return {
    events,
    source: rootSource,
    asOf: (record && parseTime(record.asOf)) ?? fetchedAt,
    gaps: gapList(record?.gaps),
    skipped,
    omitted,
  };
}

export async function fetchCalendar(
  ctx: Context,
  from: string,
  to: string,
  types: string[],
  zone = "UTC",
): Promise<{
  events: CalendarEvent[];
  source: string;
  asOf: number | null;
  gaps: Gap[];
  configured: boolean;
}> {
  const gaps: Gap[] = [];
  let result:
    | { ok: true; data: unknown; fetchedAt: number; source: string }
    | { ok: false; configured: boolean; code: string; message: string };
  if (envValue(ctx, "INSIGHTS_CALENDAR_URL")) {
    const fetched = await configuredSource(
      ctx,
      "INSIGHTS_CALENDAR_URL",
      ["INSIGHTS_CALENDAR_TOKEN"],
      { from, to },
      10_000,
    );
    if (!fetched.ok) {
      gaps.push({
        area: "calendar",
        code: fetched.configured
          ? (fetched.code as Gap["code"])
          : "unconfigured",
        message: `Kalenderquelle: ${fetched.message}`,
      });
      return {
        events: [],
        source: "INSIGHTS_CALENDAR_URL",
        asOf: null,
        gaps,
        configured: fetched.configured,
      };
    }
    result = fetched;
  } else if (companionConfigured(ctx)) {
    const fetched = await companionResearch(
      ctx,
      { kind: "calendar", from, to },
      10_000,
    );
    if (!fetched.ok) {
      const unsupported =
        fetched.message.includes("HTTP 422") ||
        fetched.message.includes("nicht unterstützt");
      const message = unsupported
        ? "Der yfinance Companion unterstützt keine Kalenderdaten (kind=calendar, HTTP 422). Bitte INSIGHTS_CALENDAR_URL als dedizierte Kalenderquelle konfigurieren."
        : `Companion-Kalender: ${fetched.message}`;
      gaps.push({
        area: "calendar",
        code: unsupported
          ? "unconfigured"
          : fetched.configured
            ? fetched.code
            : "unconfigured",
        message,
      });
      return {
        events: [],
        source: "yfinance Companion (calendar)",
        asOf: null,
        gaps,
        configured: unsupported ? false : fetched.configured,
      };
    }
    result = fetched;
  } else {
    gaps.push({
      area: "calendar",
      code: "unconfigured",
      message:
        "Keine Kalenderquelle konfiguriert (INSIGHTS_CALENDAR_URL oder Companion).",
    });
    return {
      events: [],
      source: "Kalender",
      asOf: null,
      gaps,
      configured: false,
    };
  }
  const normalized = normalizeCalendarPayload(result.data, result.fetchedAt, {
    from, to, types, zone,
  });
  if (!normalized) {
    gaps.push({
      area: "calendar",
      code: "invalid_response",
      message: "Kalenderquelle liefert kein erwartetes Format (events/items).",
    });
    return {
      events: [],
      source: result.source,
      asOf: null,
      gaps,
      configured: true,
    };
  }
  if (normalized.skipped) {
    gaps.push({
      area: "calendar",
      code: "partial",
      message: `${normalized.skipped} Kalendereinträge ohne Titel, Datum oder Zeit wurden ausgelassen.`,
    });
  }
  if (normalized.omitted) {
    gaps.push({
      area: "calendar",
      code: "omitted",
      message: `${normalized.omitted} passende Kalendereinträge fehlen wegen des Limits von ${CALENDAR_EVENT_LIMIT} Terminen.`,
    });
  }
  for (const message of normalized.gaps)
    gaps.push({ area: "calendar", code: "partial", message });
  return {
    events: normalized.events,
    source: normalized.source,
    asOf: normalized.asOf,
    gaps,
    configured: true,
  };
}

const MATURITY_LABELS: Record<number, string> = {
  1: "1M",
  2: "2M",
  3: "3M",
  6: "6M",
  12: "1J",
  24: "2J",
  36: "3J",
  60: "5J",
  84: "7J",
  120: "10J",
  240: "20J",
  360: "30J",
};

function maturityLabel(months: number): string {
  if (MATURITY_LABELS[months]) return MATURITY_LABELS[months];
  if (months % 12 === 0) return `${months / 12}J`;
  return `${months}M`;
}

function normalizeYieldPayload(
  parsed: unknown,
  fetchedAt: number,
): YieldCurve | null {
  const record = asRecord(unwrapEnvelope(parsed));
  const raw = Array.isArray(parsed)
    ? parsed
    : record && Array.isArray(record.points)
      ? record.points
      : record && Array.isArray(record.yields)
        ? record.yields
        : null;
  if (!raw) return null;
  const source = (record && text(record.source, 120)) ?? "Zinsquelle";
  const points: YieldPoint[] = [];
  const seen = new Set<number>();
  for (const entry of raw.slice(0, 60)) {
    const item = asRecord(entry);
    if (!item) continue;
    const months = finiteNumber(
      item.maturityMonths ?? item.months ?? item.maturity,
    );
    if (months === null || months <= 0 || months > 600) continue;
    const mm = Math.round(months);
    if (seen.has(mm)) continue;
    seen.add(mm);
    points.push({
      maturityMonths: mm,
      label: text(item.label, 20) ?? maturityLabel(mm),
      yieldPercent: finiteNumber(item.yieldPercent ?? item.yield ?? item.rate),
      updatedAt: parseTime(item.updatedAt ?? item.updated_at ?? item.time),
      source: text(item.source, 120) ?? source,
    });
  }
  points.sort((a, b) => a.maturityMonths - b.maturityMonths);
  const revision = finiteNumber(record?.revision);
  return {
    available: points.length > 0,
    source,
    asOf: (record && parseTime(record.asOf)) ?? fetchedAt,
    currency: record
      ? (text(record.currency, 12)?.toUpperCase() ?? null)
      : null,
    revision: revision !== null && revision >= 1 ? Math.trunc(revision) : null,
    points,
    reason: points.length ? null : "Quelle lieferte keine gültigen Laufzeiten.",
  };
}

export async function fetchYieldCurve(
  ctx: Context,
): Promise<{ curve: YieldCurve; gaps: Gap[]; configured: boolean }> {
  const gaps: Gap[] = [];
  let result:
    | { ok: true; data: unknown; fetchedAt: number; source: string }
    | { ok: false; configured: boolean; code: string; message: string };
  if (envValue(ctx, "INSIGHTS_YIELD_CURVE_URL")) {
    const fetched = await configuredSource(
      ctx,
      "INSIGHTS_YIELD_CURVE_URL",
      ["INSIGHTS_YIELD_CURVE_TOKEN"],
      {},
      9000,
    );
    if (!fetched.ok) {
      const message = `Zinskurve: ${fetched.message}`;
      gaps.push({
        area: "yieldCurve",
        code: fetched.configured
          ? (fetched.code as Gap["code"])
          : "unconfigured",
        message,
      });
      return {
        curve: {
          available: false,
          source: envValue(ctx, "INSIGHTS_YIELD_CURVE_URL")
            ? "INSIGHTS_YIELD_CURVE_URL"
            : null,
          asOf: null,
          currency: null,
          revision: null,
          points: [],
          reason: message,
        },
        gaps,
        configured: fetched.configured,
      };
    }
    result = fetched;
  } else if (companionConfigured(ctx)) {
    const fetched = await companionResearch(ctx, { kind: "yields" }, 9000);
    if (!fetched.ok) {
      const unsupported =
        fetched.message.includes("HTTP 422") ||
        fetched.message.includes("nicht unterstützt");
      const message = unsupported
        ? "Der yfinance Companion unterstützt keine Zinskurvendaten (kind=yields, HTTP 422). Bitte INSIGHTS_YIELD_CURVE_URL als dedizierte Quelle konfigurieren."
        : `Companion-Zinskurve: ${fetched.message}`;
      gaps.push({
        area: "yieldCurve",
        code: unsupported
          ? "unconfigured"
          : fetched.configured
            ? fetched.code
            : "unconfigured",
        message,
      });
      return {
        curve: {
          available: false,
          source: "yfinance Companion (yields)",
          asOf: null,
          currency: null,
          revision: null,
          points: [],
          reason: message,
        },
        gaps,
        configured: unsupported ? false : fetched.configured,
      };
    }
    result = fetched;
  } else {
    const message =
      "Keine Zinskurvenquelle konfiguriert (INSIGHTS_YIELD_CURVE_URL oder Companion).";
    gaps.push({ area: "yieldCurve", code: "unconfigured", message });
    return {
      curve: {
        available: false,
        source: null,
        asOf: null,
        currency: null,
        revision: null,
        points: [],
        reason: message,
      },
      gaps,
      configured: false,
    };
  }
  const curve = normalizeYieldPayload(result.data, result.fetchedAt);
  if (!curve) {
    const message =
      "Zinsquelle liefert kein erwartetes Format (points/yields).";
    gaps.push({ area: "yieldCurve", code: "invalid_response", message });
    return {
      curve: {
        available: false,
        source: result.source,
        asOf: null,
        currency: null,
        revision: null,
        points: [],
        reason: message,
      },
      gaps,
      configured: true,
    };
  }
  if (!curve.available) {
    gaps.push({
      area: "yieldCurve",
      code: "partial",
      message: curve.reason ?? "Zinskurve unvollständig.",
    });
  }
  return { curve, gaps, configured: true };
}

/* ------------------------------------------------------------------ */
/* Configured market universe                                          */
/* ------------------------------------------------------------------ */

export { zonedParts };
