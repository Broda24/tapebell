import type { Context } from "../context";
import type { Result } from "../database";
import { fail, json, objectBody } from "./http";
import { parseSymbol, WORKSPACE_ID_RE } from "./validate";
import { SYMBOL_RE } from "./validate";
import { upsertCatalogEntries } from "./search";

const MAX_DOCUMENT_BYTES = 524_288;
const TEMPLATE_LIMIT = 20;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

function documentSize(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function versionOf(value: unknown): string | null {
  return typeof value === "string" &&
    VERSION_RE.test(value) &&
    value.length <= 32
    ? value
    : null;
}

interface WorkspaceRow {
  revision: number;
  schema_version: number;
  vela_version: string;
  layout: string;
  updated_at: number;
}

function workspaceRecord(
  id: string,
  row: WorkspaceRow,
): Record<string, unknown> | null {
  try {
    return {
      id,
      revision: row.revision,
      schemaVersion: row.schema_version,
      velaVersion: row.vela_version,
      updatedAt: row.updated_at,
      state: JSON.parse(row.layout) as unknown,
    };
  } catch {
    return null;
  }
}

async function currentWorkspace(
  ctx: Context,
  id: string,
): Promise<WorkspaceRow | null> {
  return ctx.db
    .prepare(
      "SELECT revision, schema_version, vela_version, layout, updated_at FROM market_workspaces WHERE owner=? AND id=?",
    )
    .bind(ctx.owner, id)
    .first<WorkspaceRow>();
}

export async function getWorkspace(ctx: Context): Promise<Response> {
  const id = ctx.url.searchParams.get("id") ?? "desk";
  if (!WORKSPACE_ID_RE.test(id)) {
    return fail("invalid", 400, { reason: "workspace_id" });
  }
  const row = await currentWorkspace(ctx, id);
  if (!row) return fail("not_found", 404, { reason: "workspace" });
  const record = workspaceRecord(id, row);
  if (!record) return fail("unavailable", 503, { reason: "workspace_corrupt" });
  return json(record);
}

export async function saveWorkspace(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<Response> {
  const id = typeof body.id === "string" ? body.id : "desk";
  if (!WORKSPACE_ID_RE.test(id)) {
    return fail("invalid", 400, { reason: "workspace_id" });
  }
  const revision = body.revision;
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    revision > Number.MAX_SAFE_INTEGER - 1
  ) {
    return fail("invalid", 400, { reason: "revision" });
  }
  const schemaVersion = body.schemaVersion ?? 1;
  if (
    typeof schemaVersion !== "number" ||
    !Number.isInteger(schemaVersion) ||
    schemaVersion < 1 ||
    schemaVersion > 100
  ) {
    return fail("invalid", 400, { reason: "schema_version" });
  }
  const velaVersion = versionOf(body.velaVersion ?? "0.11.7");
  if (!velaVersion) return fail("invalid", 400, { reason: "vela_version" });
  const state = objectBody(body.state);
  const serialized = JSON.stringify(state);
  if (
    !state ||
    new TextEncoder().encode(serialized).length > MAX_DOCUMENT_BYTES
  ) {
    return fail("invalid", 413, { reason: "workspace_size" });
  }
  // market_workspaces has no FK to profiles: first save works before any profile upload,
  // and profiles rows/revisions are never touched as placeholders.
  const updatedAt = Date.now();
  if (revision === 0) {
    const inserted = await ctx.db
      .prepare(
        "INSERT INTO market_workspaces(owner, id, revision, schema_version, vela_version, layout, updated_at) VALUES(?,?,1,?,?,?,?) ON CONFLICT(owner, id) DO NOTHING",
      )
      .bind(ctx.owner, id, schemaVersion, velaVersion, serialized, updatedAt)
      .run();
    if (inserted.meta.changes === 1) {
      return json({
        id,
        revision: 1,
        schemaVersion,
        velaVersion,
        updatedAt,
        state,
      });
    }
  } else {
    const updated = await ctx.db
      .prepare(
        "UPDATE market_workspaces SET revision=revision+1, schema_version=?, vela_version=?, layout=?, updated_at=? WHERE owner=? AND id=? AND revision=?",
      )
      .bind(
        schemaVersion,
        velaVersion,
        serialized,
        updatedAt,
        ctx.owner,
        id,
        revision,
      )
      .run();
    if (updated.meta.changes === 1) {
      return json({
        id,
        revision: revision + 1,
        schemaVersion,
        velaVersion,
        updatedAt,
        state,
      });
    }
  }
  const row = await currentWorkspace(ctx, id);
  const current = row ? workspaceRecord(id, row) : null;
  return json({ error: "conflict", reason: "revision", current }, 409);
}

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */

interface TemplateRow {
  id: string;
  name: string;
  document: string;
  created_at: number;
  updated_at: number;
}

function parseTemplateDocument(
  document: string,
): { velaVersion: string | null; state: unknown } | null {
  try {
    const parsed: unknown = JSON.parse(document);
    const body = objectBody(parsed);
    if (!body) return null;
    if ("state" in body) {
      return {
        velaVersion: versionOf(body.velaVersion),
        state: body.state,
      };
    }
    return { velaVersion: null, state: parsed };
  } catch {
    return null;
  }
}

function templateRecord(row: TemplateRow): Record<string, unknown> | null {
  const parsed = parseTemplateDocument(row.document);
  if (!parsed) return null;
  return {
    id: row.id,
    name: row.name,
    state: parsed.state,
    velaVersion: parsed.velaVersion,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listTemplates(ctx: Context): Promise<Response> {
  const rows = await ctx.db
    .prepare(
      "SELECT id, name, document, created_at, updated_at FROM market_templates WHERE owner=? ORDER BY updated_at DESC LIMIT 50",
    )
    .bind(ctx.owner)
    .all<TemplateRow>();
  const templates = rows.results
    .map(templateRecord)
    .filter((item): item is Record<string, unknown> => item !== null);
  return json({ templates });
}

export async function saveTemplate(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<Response> {
  const action = body.action;
  if (action === "delete") {
    const id = body.id;
    if (typeof id !== "string" || !ID_RE.test(id)) {
      return fail("invalid", 400, { reason: "template_id" });
    }
    const deleted = await ctx.db
      .prepare("DELETE FROM market_templates WHERE owner=? AND id=?")
      .bind(ctx.owner, id)
      .run();
    return json({ deleted: deleted.meta.changes === 1 });
  }
  if (action !== "save") {
    return fail("invalid", 400, { reason: "action" });
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 64) {
    return fail("invalid", 400, { reason: "template_name" });
  }
  const velaVersion = versionOf(body.velaVersion ?? "0.11.7");
  if (!velaVersion) return fail("invalid", 400, { reason: "vela_version" });
  const state = objectBody(body.state);
  if (!state || documentSize(state) > MAX_DOCUMENT_BYTES) {
    return fail("invalid", 413, { reason: "workspace_size" });
  }
  const document = JSON.stringify({ velaVersion, state });
  const now = Date.now();
  const existing = await ctx.db
    .prepare(
      "SELECT id, name, document, created_at, updated_at FROM market_templates WHERE owner=? AND name=?",
    )
    .bind(ctx.owner, name)
    .first<TemplateRow>();
  if (existing) {
    await ctx.db
      .prepare(
        "UPDATE market_templates SET document=?, updated_at=? WHERE owner=? AND id=?",
      )
      .bind(document, now, ctx.owner, existing.id)
      .run();
    const record = templateRecord({
      ...existing,
      document,
      updated_at: now,
    });
    return json({ template: record });
  }
  const count = await ctx.db
    .prepare(
      "SELECT COUNT(*)::int AS count FROM market_templates WHERE owner=?",
    )
    .bind(ctx.owner)
    .first<{ count: number }>();
  if ((count?.count ?? 0) >= TEMPLATE_LIMIT) {
    return fail("conflict", 409, { reason: "template_limit" });
  }
  const id = crypto.randomUUID();
  await ctx.db
    .prepare(
      "INSERT INTO market_templates(owner, id, name, document, created_at, updated_at) VALUES(?,?,?,?,?,?)",
    )
    .bind(ctx.owner, id, name, document, now, now)
    .run();
  return json({
    template: {
      id,
      name,
      state,
      velaVersion,
      createdAt: now,
      updatedAt: now,
    },
  });
}

/* ------------------------------------------------------------------ */
/* Instruments (selected venue/currency/source per symbol)             */
/* ------------------------------------------------------------------ */

interface InstrumentRow {
  instrument_id: string;
  symbol: string;
  name: string | null;
  exchange: string | null;
  currency: string | null;
  asset_class: string | null;
  provider: string | null;
  provider_symbol: string | null;
  source: string;
  selected_at: number;
}

function instrumentRecord(row: InstrumentRow): Record<string, unknown> {
  return {
    instrumentId: row.instrument_id,
    symbol: row.symbol,
    name: row.name,
    exchange: row.exchange,
    currency: row.currency,
    assetClass: row.asset_class,
    provider: row.provider,
    providerSymbol: row.provider_symbol,
    source: row.source,
    selectedAt: row.selected_at,
  };
}

function optionalText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

export async function listInstruments(ctx: Context): Promise<Response> {
  const rawSymbol = ctx.url.searchParams.get("symbol");
  let rows: Result<InstrumentRow>;
  if (rawSymbol !== null) {
    const symbol = parseSymbol(ctx.url.searchParams);
    if (!symbol) return fail("invalid", 400, { reason: "symbol" });
    rows = await ctx.db
      .prepare(
        "SELECT instrument_id, symbol, name, exchange, currency, asset_class, provider, provider_symbol, source, selected_at FROM market_instruments WHERE owner=? AND symbol=? ORDER BY selected_at DESC LIMIT 50",
      )
      .bind(ctx.owner, symbol)
      .all<InstrumentRow>();
  } else {
    rows = await ctx.db
      .prepare(
        "SELECT instrument_id, symbol, name, exchange, currency, asset_class, provider, provider_symbol, source, selected_at FROM market_instruments WHERE owner=? ORDER BY selected_at DESC LIMIT 200",
      )
      .bind(ctx.owner)
      .all<InstrumentRow>();
  }
  return json({ instruments: rows.results.map(instrumentRecord) });
}

export async function saveInstrument(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<Response> {
  const symbol =
    typeof body.symbol === "string" ? body.symbol.trim().toUpperCase() : "";
  if (!SYMBOL_RE.test(symbol)) {
    return fail("invalid", 400, { reason: "symbol" });
  }
  const name = optionalText(body.name, 200);
  const exchange = optionalText(body.exchange, 80);
  const currency = optionalText(body.currency, 12)?.toUpperCase() ?? null;
  const assetClass = optionalText(body.assetClass, 40);
  const provider =
    body.provider === "alpaca" || body.provider === "yfinance"
      ? body.provider
      : null;
  const providerSymbol =
    optionalText(body.providerSymbol, 31)?.toUpperCase() ?? symbol;
  const source = body.source === "manual" ? "manual" : "search";
  const exchangeKey =
    (exchange ?? "unknown")
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, "")
      .slice(0, 24) || "UNKNOWN";
  const instrumentId = `${exchangeKey}:${symbol}`.slice(0, 80);
  const selectedAt = Date.now();
  await ctx.db
    .prepare(
      "INSERT INTO market_instruments(owner, instrument_id, symbol, name, exchange, currency, asset_class, provider, provider_symbol, source, selected_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner, instrument_id) DO UPDATE SET name=excluded.name, exchange=excluded.exchange, currency=excluded.currency, asset_class=excluded.asset_class, provider=excluded.provider, provider_symbol=excluded.provider_symbol, source=excluded.source, selected_at=excluded.selected_at",
    )
    .bind(
      ctx.owner,
      instrumentId,
      symbol,
      name,
      exchange,
      currency,
      assetClass,
      provider,
      providerSymbol,
      source,
      selectedAt,
    )
    .run();
  await upsertCatalogEntries(ctx, [
    {
      symbol,
      exchange: exchange ?? "",
      exchangeCode: exchange,
      name,
      currency,
      assetClass,
      quoteType: assetClass,
      provider,
      providerSymbol,
      source,
    },
  ]);
  return json({
    instrument: {
      instrumentId,
      symbol,
      name,
      exchange,
      currency,
      assetClass,
      provider,
      providerSymbol,
      source,
      selectedAt,
    },
  });
}
