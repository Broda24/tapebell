import type { Context } from "../context";
import { envValue, fetchJson, objectBody } from "./http";
import { normalizeBars } from "./bars";
import { listingKey } from "./search";
import type { Bar, SessionWindow } from "./types";
import { SYMBOL_RE } from "./validate";

/**
 * Client for the server-side yfinance companion (services/market-python).
 * The bearer token is only ever sent to the fixed internal Compose target
 * http://market:8080 and never leaves the Node.js backend.
 */
const COMPANION_BASE_URL = "http://market:8080";

export interface CompanionConfig {
  token: string;
}

export type CompanionFailureReason =
  | "companion_not_configured"
  | "companion_timeout"
  | "companion_auth"
  | "companion_not_found"
  | "companion_rate_limit"
  | "companion_rejected"
  | "companion_unavailable"
  | "companion_invalid_response";

export type CompanionResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: CompanionFailureReason; status: number };

export function companionConfig(ctx: Context): CompanionConfig | null {
  const token = envValue(ctx, "MARKET_COMPANION_TOKEN");
  return token ? { token } : null;
}

export function companionConfigured(ctx: Context): boolean {
  return companionConfig(ctx) !== null;
}

export function companionEndpoint(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${COMPANION_BASE_URL}/v1${normalized}`;
}

export async function companionGet(
  config: CompanionConfig,
  path: string,
  params: Record<string, string>,
  timeoutMs = 10_000,
): Promise<CompanionResult<unknown>> {
  const url = new URL(companionEndpoint(path));
  if (url.origin !== COMPANION_BASE_URL) {
    return { ok: false, reason: "companion_not_configured", status: 0 };
  }
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  const result = await fetchJson(
    url.toString(),
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${config.token}`,
      },
    },
    timeoutMs,
  );
  if (!result.ok) {
    if (result.kind === "timeout" || result.status === 504) {
      return { ok: false, reason: "companion_timeout", status: result.status };
    }
    const status = result.status;
    if (status === 401 || status === 403) {
      return { ok: false, reason: "companion_auth", status };
    }
    if (status === 404) {
      return { ok: false, reason: "companion_not_found", status };
    }
    if (status === 429) {
      return { ok: false, reason: "companion_rate_limit", status };
    }
    if (status === 400 || status === 422) {
      return { ok: false, reason: "companion_rejected", status };
    }
    return { ok: false, reason: "companion_unavailable", status };
  }
  if (result.data === null) {
    return {
      ok: false,
      reason: "companion_invalid_response",
      status: result.status,
    };
  }
  return { ok: true, data: result.data };
}

function text(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function failed<T>(result: CompanionResult<unknown>): CompanionResult<T> {
  return result as CompanionResult<T>;
}

/* ------------------------------------------------------------------ */
/* Health                                                              */
/* ------------------------------------------------------------------ */

export async function companionHealth(
  config: CompanionConfig,
): Promise<
  CompanionResult<{ status: string; yfinanceVersion: string | null }>
> {
  const result = await companionGet(config, "/health", {}, 5_000);
  if (!result.ok) return failed(result);
  const body = objectBody(result.data);
  if (!body)
    return { ok: false, reason: "companion_invalid_response", status: 0 };
  return {
    ok: true,
    data: {
      status: typeof body.status === "string" ? body.status : "unknown",
      yfinanceVersion: text(body.yfinanceVersion, 40),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Bars                                                                */
/* ------------------------------------------------------------------ */

export interface CompanionBars {
  bars: Bar[];
  currency: string | null;
  adjustment: "raw" | "split" | "unverified";
  received: number;
  invalidDropped: number;
  duplicatesDropped: number;
}

export async function companionBars(
  config: CompanionConfig,
  params: Record<string, string>,
  timeoutMs = 15_000,
): Promise<CompanionResult<CompanionBars>> {
  const result = await companionGet(config, "/bars", params, timeoutMs);
  if (!result.ok) return failed(result);
  const body = objectBody(result.data);
  if (!body || !Array.isArray(body.bars)) {
    return { ok: false, reason: "companion_invalid_response", status: 0 };
  }
  const rows: Bar[] = [];
  for (const entry of body.bars) {
    const item = objectBody(entry);
    if (!item) continue;
    const time = finite(item.time);
    const open = finite(item.open);
    const high = finite(item.high);
    const low = finite(item.low);
    const close = finite(item.close);
    const volume = finite(item.volume) ?? 0;
    if (
      time !== null &&
      open !== null &&
      high !== null &&
      low !== null &&
      close !== null
    ) {
      rows.push({ time, open, high, low, close, volume });
    }
  }
  const normalized = normalizeBars(rows);
  return {
    ok: true,
    data: {
      bars: normalized.bars,
      currency: text(body.currency, 12)?.toUpperCase() ?? null,
      adjustment:
        body.adjustment === "split"
          ? "split"
          : body.adjustment === "raw"
            ? "raw"
            : "unverified",
      received: normalized.received,
      invalidDropped: normalized.invalidDropped,
      duplicatesDropped: normalized.duplicatesDropped,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Quote                                                               */
/* ------------------------------------------------------------------ */

export interface CompanionQuote {
  bid: number | null;
  ask: number | null;
  price: number | null;
  previousClose: number | null;
  time: number | null;
  currency: string | null;
}

export async function companionQuote(
  config: CompanionConfig,
  symbol: string,
): Promise<CompanionResult<CompanionQuote>> {
  const result = await companionGet(config, "/quote", { symbol }, 10_000);
  if (!result.ok) return failed(result);
  const body = objectBody(result.data);
  if (!body)
    return { ok: false, reason: "companion_invalid_response", status: 0 };
  return {
    ok: true,
    data: {
      bid: finite(body.bid),
      ask: finite(body.ask),
      price: finite(body.price),
      previousClose: finite(body.previousClose),
      time: finite(body.time),
      currency: text(body.currency, 12)?.toUpperCase() ?? null,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Meta                                                                */
/* ------------------------------------------------------------------ */

export interface CompanionMeta {
  name: string | null;
  exchange: string | null;
  exchangeCode: string | null;
  currency: string | null;
  timezone: string | null;
  assetClass: string | null;
  session: SessionWindow | null;
}

export async function companionMeta(
  config: CompanionConfig,
  symbol: string,
): Promise<CompanionResult<CompanionMeta>> {
  const result = await companionGet(config, "/meta", { symbol }, 10_000);
  if (!result.ok) return failed(result);
  const body = objectBody(result.data);
  if (!body)
    return { ok: false, reason: "companion_invalid_response", status: 0 };
  const rawSession = objectBody(body.session);
  const session: SessionWindow | null = rawSession
    ? {
        regular: text(rawSession.regular, 16),
        extended: text(rawSession.extended, 16),
        timezone: text(rawSession.timezone, 64),
      }
    : null;
  return {
    ok: true,
    data: {
      name: text(body.name, 200),
      exchange: text(body.exchange, 80),
      exchangeCode: text(body.exchangeCode, 40),
      currency: text(body.currency, 12)?.toUpperCase() ?? null,
      timezone: text(body.timezone, 64),
      assetClass: text(body.assetClass, 40),
      session,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

export interface CompanionSearchItem {
  symbol: string;
  name: string | null;
  exchange: string | null;
  exchangeCode: string | null;
  currency: string | null;
  assetClass: string | null;
  quoteType: string | null;
}

export async function companionSearch(
  config: CompanionConfig,
  query: string,
  limit: number,
): Promise<CompanionResult<CompanionSearchItem[]>> {
  const result = await companionGet(
    config,
    "/search",
    { q: query, limit: String(limit) },
    15_000,
  );
  if (!result.ok) return failed(result);
  const body = objectBody(result.data);
  if (!body || !Array.isArray(body.results)) {
    return { ok: false, reason: "companion_invalid_response", status: 0 };
  }
  const items: CompanionSearchItem[] = [];
  const seen = new Set<string>();
  for (const entry of body.results) {
    const raw = objectBody(entry);
    if (!raw) continue;
    const symbol = text(raw.symbol, 31)?.toUpperCase();
    if (!symbol || !SYMBOL_RE.test(symbol)) continue;
    const exchange = text(raw.exchange, 80);
    const exchangeCode = text(raw.exchangeCode, 40);
    const key = listingKey({ symbol, exchange, exchangeCode });
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      symbol,
      name: text(raw.name, 200),
      exchange,
      exchangeCode,
      currency: text(raw.currency, 12)?.toUpperCase() ?? null,
      assetClass: text(raw.assetClass, 40),
      quoteType: text(raw.quoteType, 40),
    });
    if (items.length >= limit) break;
  }
  return { ok: true, data: items };
}

/* ------------------------------------------------------------------ */
/* Research                                                            */
/* ------------------------------------------------------------------ */

export interface CompanionResearch {
  symbol: string;
  kind: string;
  source: string;
  fetchedAt: number;
  delayed: true;
  data: unknown;
  missing: string[];
}

export async function companionResearch(
  config: CompanionConfig,
  symbol: string,
  kind: string,
  expiration: string | null,
): Promise<CompanionResult<CompanionResearch>> {
  const params: Record<string, string> = { symbol, kind };
  if (expiration) params.expiration = expiration;
  const result = await companionGet(config, "/research", params, 20_000);
  if (!result.ok) return failed(result);
  const body = objectBody(result.data);
  if (!body) {
    return { ok: false, reason: "companion_invalid_response", status: 0 };
  }
  // Accept the companion's direct payload and a {data: ...} envelope alike.
  const wrapped = objectBody(body.data);
  const data = wrapped ?? body;
  const rawMissing = [
    ...(Array.isArray(body.missing) ? body.missing : []),
    ...(wrapped && Array.isArray(data.missing) ? data.missing : []),
    ...(wrapped && Array.isArray(data.gaps) ? data.gaps : []),
    ...(Array.isArray(body.gaps) ? body.gaps : []),
  ];
  const missing = [
    ...new Set(
      rawMissing
        .filter((entry): entry is string => typeof entry === "string")
        .slice(0, 50),
    ),
  ];
  return {
    ok: true,
    data: {
      symbol: text(body.symbol, 31)?.toUpperCase() ?? symbol,
      kind: text(body.kind, 20) ?? kind,
      source: "yfinance",
      fetchedAt:
        finite(body.fetchedAt) ??
        finite(body.asOf) ??
        finite(data.asOf) ??
        Date.now(),
      delayed: true,
      data,
      missing,
    },
  };
}
