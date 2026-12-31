import type { Context } from "../context";
import {
  companionConfig,
  companionResearch,
  companionSearch,
  type CompanionFailureReason,
} from "./companion";
import { credentialWritePolicy, requestOriginAllowed } from "./configuration";
import { fail, json, objectBody, readJsonBody } from "./http";
import { feedStatus, probeProvider, providerHub } from "./providers";
import {
  historyBackfill,
  historyStatus,
  loadMeta,
  loadQuote,
  loadSeries,
} from "./routing";
import type { HistoryInterval } from "./history";
import {
  listingKey,
  searchLocalCatalog,
  upsertCatalogEntries,
  type CatalogEntry,
} from "./search";
import {
  deleteAlpacaCredentials,
  saveAlpacaCredentials,
  validateAlpacaKeyId,
  validateAlpacaSecret,
} from "./secrets";
import {
  listFeedEvents,
  loadSettings,
  recordFeedEvent,
  saveSettings,
} from "./settings";
import {
  getWorkspace,
  listInstruments,
  listTemplates,
  saveInstrument,
  saveTemplate,
  saveWorkspace,
} from "./storage";
import {
  FEED_EVENT_KINDS,
  RESEARCH_KINDS,
  type FeedEventKind,
  type ProviderId,
  type ResearchKind,
} from "./types";
import {
  parseBoundedInt,
  parseDateOnly,
  parseInterval,
  parsePreferred,
  parseProvider,
  parseSymbol,
} from "./validate";

function companionFailureResponse(reason: CompanionFailureReason): Response {
  switch (reason) {
    case "companion_not_configured":
      return fail("unavailable", 503, { reason });
    case "companion_timeout":
      return fail("unavailable", 503, { reason });
    case "companion_auth":
      return fail("unavailable", 503, { reason });
    case "companion_rate_limit":
      return fail("rate_limit", 429, { reason: "upstream_rate_limit" });
    case "companion_not_found":
      return fail("not_found", 404, { reason: "symbol_not_found" });
    case "companion_rejected":
      return fail("invalid", 400, { reason });
    case "companion_invalid_response":
      return fail("unavailable", 503, { reason });
    default:
      return fail("unavailable", 503, { reason: "companion_unavailable" });
  }
}

async function bars(ctx: Context): Promise<Response> {
  const params = ctx.url.searchParams;
  const symbol = parseSymbol(params);
  if (!symbol) return fail("invalid", 400, { reason: "symbol" });
  const interval = parseInterval(params.get("interval"));
  if (!interval) return fail("invalid", 400, { reason: "interval" });
  const provider = parseProvider(params.get("provider"));
  if (provider === "invalid")
    return fail("invalid", 400, { reason: "provider" });
  const from = parseBoundedInt(params.get("from"), 1, 4_102_444_800_000);
  if (from === "invalid") return fail("invalid", 400, { reason: "from" });
  const to = parseBoundedInt(params.get("to"), 1, 4_102_444_800_000);
  if (to === "invalid") return fail("invalid", 400, { reason: "to" });
  if (from !== null && to !== null && from > to) {
    return fail("invalid", 400, { reason: "range" });
  }
  const limit = parseBoundedInt(params.get("limit"), 1, 5000) ?? 500;
  if (limit === "invalid") return fail("invalid", 400, { reason: "limit" });
  const live = params.get("live") === "1";
  const full = params.get("full") === "1";
  const outcome = await loadSeries(ctx, symbol, interval, {
    from,
    to,
    limit,
    provider,
    live,
    full,
  });
  if (!outcome.ok) {
    return fail(outcome.error, outcome.status, {
      reason: outcome.reason,
      ...(outcome.provider ? { provider: outcome.provider } : {}),
      ...(outcome.feed ? { feed: outcome.feed } : {}),
    });
  }
  await upsertCatalogEntries(ctx, [
    {
      symbol,
      exchange: "",
      exchangeCode: null,
      name: null,
      currency: outcome.series.currency ?? null,
      assetClass: null,
      quoteType: null,
      provider: outcome.meta.provider,
      providerSymbol: symbol,
      source: "bars",
    },
  ]);
  return json(outcome.series);
}

function historyIntervalOf(value: unknown): HistoryInterval | null {
  return value === "D" || value === "W" || value === "M" ? value : null;
}

async function historyStatusRoute(ctx: Context): Promise<Response> {
  const params = ctx.url.searchParams;
  const symbol = parseSymbol(params);
  if (!symbol) return fail("invalid", 400, { reason: "symbol" });
  const parsed = parseInterval(params.get("interval"));
  if (!parsed || parsed.minutes !== null) {
    return fail("invalid", 400, { reason: "interval" });
  }
  const provider = parseProvider(params.get("provider"));
  if (provider === "invalid") {
    return fail("invalid", 400, { reason: "provider" });
  }
  const outcome = await historyStatus(
    ctx,
    symbol,
    historyIntervalOf(parsed.interval)!,
    provider,
  );
  if (!outcome.ok) {
    return fail(outcome.error, outcome.status, {
      reason: outcome.reason,
      ...(outcome.provider ? { provider: outcome.provider } : {}),
      ...(outcome.feed ? { feed: outcome.feed } : {}),
    });
  }
  return json(outcome.status);
}

async function historyBackfillRoute(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx, 4096);
  if (!body.ok) return body.response;
  const input = objectBody(body.value);
  if (!input) return fail("invalid", 400, { reason: "body" });
  const rawSymbol =
    typeof input.symbol === "string" ? input.symbol.trim().toUpperCase() : "";
  if (!/^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/.test(rawSymbol)) {
    return fail("invalid", 400, { reason: "symbol" });
  }
  const parsed = parseInterval(
    typeof input.interval === "string" ? input.interval : "D",
  );
  if (!parsed || parsed.minutes !== null) {
    return fail("invalid", 400, { reason: "interval" });
  }
  const provider =
    input.provider === undefined
      ? null
      : parseProvider(String(input.provider));
  if (provider === "invalid") {
    return fail("invalid", 400, { reason: "provider" });
  }
  const outcome = await historyBackfill(
    ctx,
    rawSymbol,
    historyIntervalOf(parsed.interval)!,
    provider,
  );
  if (!outcome.ok) {
    const response = fail(outcome.error, outcome.status, {
      reason: outcome.reason,
      ...(outcome.provider ? { provider: outcome.provider } : {}),
      ...(outcome.feed ? { feed: outcome.feed } : {}),
    });
    if (outcome.status === 429) response.headers.set("Retry-After", "30");
    return response;
  }
  return json(outcome);
}

async function quote(ctx: Context): Promise<Response> {
  const params = ctx.url.searchParams;
  const symbol = parseSymbol(params);
  if (!symbol) return fail("invalid", 400, { reason: "symbol" });
  const provider = parseProvider(params.get("provider"));
  if (provider === "invalid")
    return fail("invalid", 400, { reason: "provider" });
  const outcome = await loadQuote(ctx, symbol, provider);
  if (!outcome.ok) {
    return fail(outcome.error, outcome.status, {
      reason: outcome.reason,
      ...(outcome.provider ? { provider: outcome.provider } : {}),
      ...(outcome.feed ? { feed: outcome.feed } : {}),
    });
  }
  return json(outcome.quote);
}

async function meta(ctx: Context): Promise<Response> {
  const params = ctx.url.searchParams;
  const symbol = parseSymbol(params);
  if (!symbol) return fail("invalid", 400, { reason: "symbol" });
  const provider = parseProvider(params.get("provider"));
  if (provider === "invalid")
    return fail("invalid", 400, { reason: "provider" });
  const outcome = await loadMeta(ctx, symbol, provider);
  if (!outcome.ok) {
    return fail(outcome.error, outcome.status, { reason: outcome.reason });
  }
  if (params.get("preview") === "1") return json(outcome.meta);
  await upsertCatalogEntries(ctx, [
    {
      symbol,
      exchange: outcome.meta.exchange ?? "",
      exchangeCode: outcome.meta.exchange ?? null,
      name: outcome.meta.name,
      currency: outcome.meta.currency,
      assetClass: outcome.meta.assetClass,
      quoteType: outcome.meta.assetClass,
      provider: outcome.meta.provider,
      providerSymbol: symbol,
      timezone: outcome.meta.timezone,
      source: "meta",
    },
  ]);
  return json(outcome.meta);
}

async function search(ctx: Context): Promise<Response> {
  const params = ctx.url.searchParams;
  const query = (params.get("q") ?? "").trim();
  if (
    query.length < 1 ||
    query.length > 64 ||
    /[\u0000-\u001f\u007f]/.test(query)
  ) {
    return fail("invalid", 400, { reason: "query" });
  }
  const limitRaw = parseBoundedInt(params.get("limit"), 1, 20);
  if (limitRaw === "invalid") return fail("invalid", 400, { reason: "limit" });
  const limit = limitRaw ?? 10;
  const config = companionConfig(ctx);
  const localPromise = searchLocalCatalog(ctx, query, 20);
  const externalPromise = config
    ? companionSearch(config, query, Math.max(limit, 10))
    : Promise.resolve({
        ok: false as const,
        reason: "companion_not_configured" as const,
        status: 0,
      });
  const [local, result] = await Promise.all([localPromise, externalPromise]);
  const externalResults = result.ok
    ? result.data.map((item) => ({
        symbol: item.symbol,
        name: item.name,
        exchange: item.exchange,
        exchangeCode: item.exchangeCode,
        currency: item.currency,
        assetClass: item.assetClass,
        quoteType: item.quoteType,
        source: "yfinance",
      }))
    : [];
  if (result.ok && externalResults.length && params.get("preview") !== "1") {
    const catalogEntries: CatalogEntry[] = externalResults.map((item) => ({
      symbol: item.symbol,
      exchange: item.exchange ?? "",
      exchangeCode: item.exchangeCode,
      name: item.name,
      currency: item.currency,
      assetClass: item.assetClass,
      quoteType: item.quoteType,
      provider: "yfinance",
      providerSymbol: item.symbol,
      source: "search",
    }));
    await upsertCatalogEntries(ctx, catalogEntries);
  }
  if (!result.ok && local.entries.length === 0) {
    return companionFailureResponse(result.reason);
  }
  const externalListings = new Set(externalResults.map(listingKey));
  const localOnly = local.entries
    .filter((item) => !externalListings.has(listingKey(item)))
    .map((item) => ({
      symbol: item.symbol,
      name: item.name,
      exchange: item.exchange,
      exchangeCode: item.exchangeCode,
      currency: item.currency,
      assetClass: item.assetClass,
      quoteType: item.quoteType,
      source: "local",
    }));
  const results = [...externalResults, ...localOnly].slice(0, limit);
  const missing = results
    .filter((item) => item.currency === null)
    .map((item) => `currency:${item.symbol}`);
  const degraded = !result.ok;
  const sources = [
    ...(result.ok ? ["yfinance"] : []),
    ...(localOnly.length ? ["local"] : []),
  ];
  if (!sources.length && local.catalogSize > 0) sources.push("local");
  return json({
    query,
    source: result.ok
      ? localOnly.length
        ? "yfinance+local"
        : "yfinance"
      : "local",
    fetchedAt: Date.now(),
    results,
    missing,
    degraded,
    sources,
    localCount: localOnly.length,
    catalogSize: local.catalogSize,
    ...(degraded
      ? {
          degradedReason: result.reason,
          message:
            "Externe Symbolsuche nicht verfügbar; lokale SQL-Instrumente als Fallback.",
        }
      : {}),
  });
}

async function research(ctx: Context): Promise<Response> {
  const params = ctx.url.searchParams;
  const symbol = parseSymbol(params);
  if (!symbol) return fail("invalid", 400, { reason: "symbol" });
  const kindRaw = params.get("kind") ?? "";
  const kind = RESEARCH_KINDS.find((k) => k === kindRaw) as
    ResearchKind | undefined;
  if (!kind) return fail("invalid", 400, { reason: "kind" });
  const expirationRaw = params.get("expiration");
  let expiration: string | null = null;
  if (expirationRaw !== null && expirationRaw !== "") {
    expiration = parseDateOnly(expirationRaw);
    if (!expiration) return fail("invalid", 400, { reason: "expiration" });
  }
  const config = companionConfig(ctx);
  if (!config) {
    return fail("unavailable", 503, { reason: "companion_not_configured" });
  }
  const result = await companionResearch(config, symbol, kind, expiration);
  if (!result.ok) return companionFailureResponse(result.reason);
  return json(result.data);
}

async function getProviders(ctx: Context): Promise<Response> {
  return json(await providerHub(ctx));
}

async function updateProviders(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx, 4096);
  if (!body.ok) return body.response;
  const input = objectBody(body.value);
  if (!input) return fail("invalid", 400, { reason: "body" });
  const current = await loadSettings(ctx);
  const preferred =
    input.preferred === undefined
      ? current.preferred
      : parsePreferred(input.preferred);
  if (!preferred) return fail("invalid", 400, { reason: "preferred" });
  const alpacaFeed =
    input.alpacaFeed === undefined ? current.alpacaFeed : input.alpacaFeed;
  if (alpacaFeed !== "iex" && alpacaFeed !== "sip") {
    return fail("invalid", 400, { reason: "alpaca_feed" });
  }
  const alpacaEnabled =
    input.alpacaEnabled === undefined
      ? current.alpacaEnabled
      : input.alpacaEnabled;
  const yfinanceEnabled =
    input.yfinanceEnabled === undefined
      ? current.yfinanceEnabled
      : input.yfinanceEnabled;
  if (
    typeof alpacaEnabled !== "boolean" ||
    typeof yfinanceEnabled !== "boolean"
  ) {
    return fail("invalid", 400, { reason: "enabled" });
  }
  try {
    await saveSettings(ctx, {
      preferred,
      alpacaFeed,
      alpacaEnabled,
      yfinanceEnabled,
      updatedAt: current.updatedAt,
    });
  } catch {
    return fail("unavailable", 503, { reason: "storage" });
  }
  return json(await providerHub(ctx));
}

async function probe(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx, 2048);
  if (!body.ok) return body.response;
  const input = objectBody(body.value);
  const provider: ProviderId | null =
    input?.provider === "alpaca" || input?.provider === "yfinance"
      ? input.provider
      : null;
  if (!provider) return fail("invalid", 400, { reason: "provider" });
  return json(await probeProvider(ctx, provider));
}

/**
 * Store, replace or delete the encrypted Alpaca credentials (D20).
 * Only accepts writes over HTTPS, localhost or private networks (see credentialWritePolicy) and
 * never echoes key/secret or the ciphertext in any response.
 */
async function credentials(ctx: Context): Promise<Response> {
  const policy = credentialWritePolicy(ctx);
  if (!policy.allowed) {
    return fail("forbidden", 403, {
      reason: policy.reason ?? "https_required",
      message: policy.message,
    });
  }
  if (!requestOriginAllowed(ctx)) {
    return fail("forbidden", 403, { reason: "origin" });
  }
  const body = await readJsonBody(ctx, 4096);
  if (!body.ok) return body.response;
  const input = objectBody(body.value);
  if (!input) return fail("invalid", 400, { reason: "body" });
  if (input.action === "delete") {
    const deleted = await deleteAlpacaCredentials(ctx);
    if (!deleted.ok) return fail("unavailable", 503, { reason: "storage" });
    return json(await providerHub(ctx));
  }
  if (input.action !== "save") {
    return fail("invalid", 400, { reason: "action" });
  }
  const key = validateAlpacaKeyId(input.apiKey);
  if (!key) return fail("invalid", 400, { reason: "api_key" });
  const secret = validateAlpacaSecret(input.apiSecret);
  if (!secret) return fail("invalid", 400, { reason: "api_secret" });
  let feed: "iex" | "sip" | undefined;
  if (input.feed !== undefined) {
    if (input.feed !== "iex" && input.feed !== "sip") {
      return fail("invalid", 400, { reason: "alpaca_feed" });
    }
    feed = input.feed;
  }
  const saved = await saveAlpacaCredentials(ctx, key, secret, feed);
  if (!saved.ok) {
    return fail("unavailable", 503, { reason: saved.reason });
  }
  return json(await providerHub(ctx));
}

async function status(ctx: Context): Promise<Response> {
  const params = ctx.url.searchParams;
  const symbol = parseSymbol(params);
  if (!symbol) return fail("invalid", 400, { reason: "symbol" });
  const interval = parseInterval(params.get("interval"));
  if (!interval) return fail("invalid", 400, { reason: "interval" });
  const provider = parseProvider(params.get("provider"));
  if (provider === "invalid")
    return fail("invalid", 400, { reason: "provider" });
  return json(await feedStatus(ctx, symbol, interval, provider));
}

async function events(ctx: Context): Promise<Response> {
  const params = ctx.url.searchParams;
  let symbol: string | null = null;
  if (params.has("symbol") && params.get("symbol") !== "") {
    symbol = parseSymbol(params);
    if (!symbol) return fail("invalid", 400, { reason: "symbol" });
  }
  const limitRaw = parseBoundedInt(params.get("limit"), 1, 100);
  if (limitRaw === "invalid") return fail("invalid", 400, { reason: "limit" });
  const limit = limitRaw ?? 30;
  try {
    return json({ events: await listFeedEvents(ctx, symbol, limit) });
  } catch {
    return fail("unavailable", 503, { reason: "storage" });
  }
}

async function addEvent(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx, 4096);
  if (!body.ok) return body.response;
  const input = objectBody(body.value);
  if (!input) return fail("invalid", 400, { reason: "body" });
  const symbol =
    typeof input.symbol === "string" ? input.symbol.trim().toUpperCase() : "";
  if (!/^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/.test(symbol)) {
    return fail("invalid", 400, { reason: "symbol" });
  }
  const kind = FEED_EVENT_KINDS.find((k) => k === input.kind) as
    FeedEventKind | undefined;
  if (!kind) return fail("invalid", 400, { reason: "kind" });
  const provider =
    typeof input.provider === "string" &&
    /^[a-z0-9:_-]{1,32}$/.test(input.provider)
      ? input.provider
      : "route";
  const feed =
    typeof input.feed === "string" && /^[a-z0-9:_.-]{1,48}$/i.test(input.feed)
      ? input.feed
      : "unknown";
  const detail =
    typeof input.detail === "string" && input.detail.trim()
      ? input.detail.trim().slice(0, 300)
      : "";
  try {
    const event = await recordFeedEvent(ctx, {
      symbol,
      provider,
      feed,
      kind,
      detail: detail || kind,
    });
    return json({ event }, 201);
  } catch {
    return fail("unavailable", 503, { reason: "storage" });
  }
}

async function workspaceGet(ctx: Context): Promise<Response> {
  return getWorkspace(ctx);
}

async function workspacePost(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx, 600_000);
  if (!body.ok) return body.response;
  const input = objectBody(body.value);
  if (!input) return fail("invalid", 400, { reason: "body" });
  return saveWorkspace(ctx, input);
}

async function templatesGet(ctx: Context): Promise<Response> {
  return listTemplates(ctx);
}

async function templatesPost(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx, 600_000);
  if (!body.ok) return body.response;
  const input = objectBody(body.value);
  if (!input) return fail("invalid", 400, { reason: "body" });
  return saveTemplate(ctx, input);
}

async function instrumentsGet(ctx: Context): Promise<Response> {
  return listInstruments(ctx);
}

async function instrumentsPost(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx, 8192);
  if (!body.ok) return body.response;
  const input = objectBody(body.value);
  if (!input) return fail("invalid", 400, { reason: "body" });
  return saveInstrument(ctx, input);
}

interface Route {
  GET?: (ctx: Context) => Promise<Response>;
  POST?: (ctx: Context) => Promise<Response>;
}

const ROUTES: Record<string, Route> = {
  "/bars": { GET: bars },
  "/quote": { GET: quote },
  "/meta": { GET: meta },
  "/search": { GET: search },
  "/history": { GET: historyStatusRoute },
  "/history/backfill": { POST: historyBackfillRoute },
  "/research": { GET: research },
  "/providers": { GET: getProviders, POST: updateProviders },
  "/providers/credentials": { POST: credentials },
  "/providers/probe": { POST: probe },
  "/feed-status": { GET: status },
  "/feed-events": { GET: events, POST: addEvent },
  "/workspace": { GET: workspaceGet, POST: workspacePost },
  "/templates": { GET: templatesGet, POST: templatesPost },
  "/instruments": { GET: instrumentsGet, POST: instrumentsPost },
};

export async function route(ctx: Context): Promise<Response> {
  const prefix = "/api/market";
  let path = ctx.url.pathname;
  if (!path.startsWith(prefix)) return fail("not_found", 404);
  path = path.slice(prefix.length);
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  const entry = ROUTES[path];
  if (!entry) return fail("not_found", 404);
  const handler =
    ctx.request.method === "GET" || ctx.request.method === "POST"
      ? entry[ctx.request.method]
      : undefined;
  if (!handler) return fail("invalid", 405, { reason: "method" });
  return handler(ctx);
}
