import type { Context } from "../context";
import { SYMBOL_RE } from "./validate";

export interface CatalogEntry {
  symbol: string;
  exchange: string;
  exchangeCode: string | null;
  name: string | null;
  currency: string | null;
  assetClass: string | null;
  quoteType: string | null;
  provider: string | null;
  providerSymbol: string | null;
  timezone?: string | null;
  sector?: string | null;
  source: "search" | "manual" | "meta" | "bars";
  updatedAt?: number;
}

export interface RankedCatalogResult {
  symbol: string;
  name: string | null;
  exchange: string | null;
  exchangeCode: string | null;
  currency: string | null;
  assetClass: string | null;
  quoteType: string | null;
  provider: string | null;
  source: string;
  score: number;
}

export function listingKey(item: Pick<RankedCatalogResult, "symbol" | "exchange" | "exchangeCode">) {
  const venue = item.exchangeCode?.trim() || item.exchange?.trim() || "";
  return `${item.symbol}|${venue.toUpperCase()}`;
}

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9^]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0]!;
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = previous[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      previous[j] = Math.min(
        previous[j]! + 1,
        previous[j - 1]! + 1,
        diagonal + cost,
      );
      diagonal = temp;
    }
  }
  return previous[b.length]!;
}

function fuzzyDistanceLimit(length: number): number {
  if (length <= 2) return 0;
  if (length <= 4) return 1;
  return 2;
}

function scoreText(query: string, rawTarget: string | null): number {
  if (!rawTarget) return 0;
  const target = normalize(rawTarget);
  if (!target) return 0;
  if (target === query) return 1000;
  if (target.startsWith(query)) {
    return 820 - Math.min(60, target.length - query.length);
  }
  const tokens = target.split(" ");
  for (const token of tokens) {
    if (token === query) return 900;
    if (token.startsWith(query)) {
      return 760 - Math.min(60, token.length - query.length);
    }
  }
  if (target.includes(` ${query}`)) return 700;
  if (target.includes(query)) return 620;
  // Typo-tolerant prefix / token comparison (e.g. "nvida" -> "nvidia").
  if (query.length >= 3) {
    const limit = fuzzyDistanceLimit(query.length);
    if (limit > 0) {
      const symbolPrefix = target.slice(0, Math.max(query.length, 4));
      const prefixDistance = levenshtein(query, symbolPrefix);
      if (prefixDistance <= limit) return 480 - prefixDistance * 40;
      for (const token of tokens) {
        if (Math.abs(token.length - query.length) > limit) continue;
        if (token.length <= 2 || query.length <= 2) continue;
        const distance = levenshtein(query, token);
        if (distance <= limit) return 460 - distance * 40;
      }
    }
  }
  return 0;
}

/** Pure relevance ranking for local SQL catalog instruments. */
export function scoreCatalogEntry(query: string, entry: CatalogEntry): number {
  const clean = normalize(query);
  if (!clean) return 0;
  const tokens = clean.split(" ").filter(Boolean);
  const symbolScore = scoreText(clean, entry.symbol);
  const nameScore = scoreText(clean, entry.name);
  let score = Math.max(symbolScore, nameScore);
  if (score === 0) return 0;
  // Multi-word company name queries: all tokens must occur somewhere.
  if (tokens.length > 1) {
    const haystack = `${normalize(entry.symbol)} ${normalize(entry.name ?? "")}`;
    const everyTokenPresent = tokens.every((token) => haystack.includes(token));
    if (!everyTokenPresent && nameScore === 0 && symbolScore === 0) return 0;
    if (nameScore > 0 && everyTokenPresent) score += 80;
  }
  // Prefer names/tickers when the entry has richer metadata.
  if (entry.currency) score += 3;
  if (entry.exchangeCode || entry.exchange) score += 2;
  return score;
}

export function rankCatalogEntries(
  query: string,
  entries: readonly CatalogEntry[],
  limit: number,
): RankedCatalogResult[] {
  const seen = new Set<string>();
  const ranked: RankedCatalogResult[] = [];
  for (const entry of entries) {
    const score = scoreCatalogEntry(query, entry);
    if (score <= 0) continue;
    const key = listingKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    ranked.push({
      symbol: entry.symbol,
      name: entry.name,
      exchange: entry.exchange || null,
      exchangeCode: entry.exchangeCode,
      currency: entry.currency,
      assetClass: entry.assetClass,
      quoteType: entry.quoteType,
      provider: entry.provider,
      source: "local",
      score,
    });
  }
  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.symbol.length !== b.symbol.length) {
      return a.symbol.length - b.symbol.length;
    }
    return a.symbol.localeCompare(b.symbol);
  });
  return ranked.slice(0, Math.max(0, limit));
}

interface CatalogRow {
  symbol: string;
  exchange: string;
  exchange_code: string | null;
  name: string | null;
  currency: string | null;
  asset_class: string | null;
  quote_type: string | null;
  provider: string | null;
  provider_symbol: string | null;
  timezone: string | null;
  sector: string | null;
  source: string;
  updated_at: number;
}

function rowToEntry(row: CatalogRow): CatalogEntry {
  const source =
    row.source === "manual" ||
    row.source === "meta" ||
    row.source === "bars"
      ? row.source
      : "search";
  return {
    symbol: row.symbol,
    exchange: row.exchange,
    exchangeCode: row.exchange_code,
    name: row.name,
    currency: row.currency,
    assetClass: row.asset_class,
    quoteType: row.quote_type,
    provider: row.provider,
    providerSymbol: row.provider_symbol,
    timezone: row.timezone,
    sector: row.sector,
    source,
    updatedAt: row.updated_at,
  };
}

export async function upsertCatalogEntries(
  ctx: Context,
  entries: readonly CatalogEntry[],
  now = Date.now(),
): Promise<void> {
  const unique = new Map<string, CatalogEntry>();
  for (const entry of entries) {
    const symbol = entry.symbol.trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol)) continue;
    const exchange = (entry.exchange ?? "").trim().slice(0, 80);
    const key = `${symbol}|${exchange.toUpperCase()}`;
    if (!unique.has(key)) {
      unique.set(key, {
        ...entry,
        symbol,
        exchange,
        exchangeCode: entry.exchangeCode?.trim().slice(0, 40) || null,
        name: entry.name?.trim().slice(0, 200) || null,
        currency: entry.currency?.trim().toUpperCase().slice(0, 12) || null,
        assetClass: entry.assetClass?.trim().slice(0, 40) || null,
        quoteType: entry.quoteType?.trim().slice(0, 40) || null,
        provider: entry.provider?.trim().slice(0, 32) || null,
        providerSymbol: entry.providerSymbol?.trim().toUpperCase().slice(0, 40) || symbol,
        timezone: entry.timezone?.trim().slice(0, 64) || null,
        sector: entry.sector?.trim().slice(0, 80) || null,
      });
    }
  }
  const list = [...unique.values()];
  if (!list.length) return;
  try {
    const statements = list.slice(0, 200).map((entry) =>
      ctx.db
        .prepare(
          `INSERT INTO market_instrument_catalog(
            symbol, exchange, exchange_code, name, currency, asset_class, quote_type,
            provider, provider_symbol, timezone, sector, source, updated_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(symbol, exchange) DO UPDATE SET
            exchange_code=COALESCE(excluded.exchange_code, market_instrument_catalog.exchange_code),
            name=COALESCE(excluded.name, market_instrument_catalog.name),
            currency=COALESCE(excluded.currency, market_instrument_catalog.currency),
            asset_class=COALESCE(excluded.asset_class, market_instrument_catalog.asset_class),
            quote_type=COALESCE(excluded.quote_type, market_instrument_catalog.quote_type),
            provider=COALESCE(excluded.provider, market_instrument_catalog.provider),
            provider_symbol=COALESCE(excluded.provider_symbol, market_instrument_catalog.provider_symbol),
            timezone=COALESCE(excluded.timezone, market_instrument_catalog.timezone),
            sector=COALESCE(excluded.sector, market_instrument_catalog.sector),
            source=excluded.source,
            updated_at=excluded.updated_at`,
        )
        .bind(
          entry.symbol,
          entry.exchange,
          entry.exchangeCode,
          entry.name,
          entry.currency,
          entry.assetClass,
          entry.quoteType,
          entry.provider,
          entry.providerSymbol,
          entry.timezone,
          entry.sector,
          entry.source,
          now,
        ),
    );
    for (let offset = 0; offset < statements.length; offset += 100) {
      await ctx.db.batch(statements.slice(offset, offset + 100));
    }
  } catch {
    // Catalog updates are a local fallback index; never fail the primary data call.
  }
}

export interface LocalSearchResult {
  entries: RankedCatalogResult[];
  catalogSize: number;
}

export async function searchLocalCatalog(
  ctx: Context,
  query: string,
  limit: number,
): Promise<LocalSearchResult> {
  const q = query.trim();
  try {
    // The catalog is a local fallback index. Read all entries (not only the
    // most recent 500) so fuzzy matches for older instruments stay reachable.
    const all = await ctx.db
      .prepare(
        `SELECT symbol, exchange, exchange_code, name, currency, asset_class, quote_type,
          provider, provider_symbol, timezone, sector, source, updated_at
         FROM market_instrument_catalog`,
      )
      .all<CatalogRow>();
    const entries = all.results.map(rowToEntry);
    return {
      entries: rankCatalogEntries(q, entries, limit),
      catalogSize: entries.length,
    };
  } catch {
    return { entries: [], catalogSize: 0 };
  }
}
