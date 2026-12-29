import type { Context } from "../context";
import { fail, json, nowSec, readJsonBody, sha256Hex } from "./http";
import {
  asInteger,
  asString,
  isRecord,
  parseBacktestDocument,
  parseScriptInput,
  type Result,
  type ScriptRow,
  type ScriptSummary,
  type ScriptVersionView,
} from "./types";

const MAX_SCRIPT_BODY = 140_000;
const MAX_BACKTEST_BODY = 600_000;

function summaryOf(row: ScriptRow): ScriptSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    kind: row.kind,
    activeVersion: row.active_version,
    latestVersion: row.latest_version,
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function profileExists(ctx: Context): Promise<boolean> {
  const row = await ctx.db
    .prepare("SELECT 1 AS present FROM profiles WHERE owner=?")
    .bind(ctx.owner)
    .first<{ present: number }>();
  return row?.present === 1;
}

async function scriptRow(ctx: Context, id: string): Promise<ScriptRow | null> {
  return ctx.db
    .prepare(
      `SELECT s.id, s.name, s.description, s.kind, s.active_version, s.archived, s.created_at, s.updated_at,
        COALESCE((SELECT MAX(v.version) FROM script_versions v WHERE v.owner=s.owner AND v.script=s.id), s.active_version) AS latest_version
       FROM pine_scripts s WHERE s.owner=? AND s.id=?`,
    )
    .bind(ctx.owner, id)
    .first<ScriptRow>();
}

async function detail(ctx: Context, id: string) {
  const row = await scriptRow(ctx, id);
  if (!row) return null;
  const versions = await ctx.db
    .prepare(
      "SELECT version, source, created_at FROM script_versions WHERE owner=? AND script=? ORDER BY version DESC LIMIT 50",
    )
    .bind(ctx.owner, id)
    .all<{ version: number; source: string; created_at: number }>();
  const views: ScriptVersionView[] = await Promise.all(
    (versions.results ?? []).map(async (entry) => ({
      version: entry.version,
      source: entry.source,
      hash: await sha256Hex(entry.source),
      createdAt: entry.created_at,
      active: entry.version === row.active_version,
    })),
  );
  return { script: summaryOf(row), versions: views };
}

async function nextVersion(ctx: Context, id: string): Promise<Result<number>> {
  const max = await ctx.db
    .prepare(
      "SELECT COALESCE(MAX(version), 0) AS latest FROM script_versions WHERE owner=? AND script=?",
    )
    .bind(ctx.owner, id)
    .first<{ latest: number }>();
  const next = (max?.latest ?? 0) + 1;
  if (next > 1_000_000)
    return { ok: false, message: "Versionsgrenze erreicht." };
  return { ok: true, value: next };
}

export async function listScripts(ctx: Context): Promise<Response> {
  const rows = await ctx.db
    .prepare(
      `SELECT s.id, s.name, s.description, s.kind, s.active_version, s.archived, s.created_at, s.updated_at,
        COALESCE((SELECT MAX(v.version) FROM script_versions v WHERE v.owner=s.owner AND v.script=s.id), s.active_version) AS latest_version
       FROM pine_scripts s WHERE s.owner=? ORDER BY s.archived ASC, s.updated_at DESC, s.id ASC LIMIT 200`,
    )
    .bind(ctx.owner)
    .all<ScriptRow>();
  return json({ scripts: (rows.results ?? []).map(summaryOf) });
}

export async function createScript(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx.request, MAX_SCRIPT_BODY);
  if (!body.ok) return body.response;
  const parsed = parseScriptInput(body.data);
  if (!parsed.ok) return fail("invalid", 400, parsed.message);
  if (!(await profileExists(ctx))) {
    return fail(
      "conflict",
      409,
      "Profil zuerst synchronisieren, bevor Skripte gespeichert werden.",
    );
  }
  const id = crypto.randomUUID();
  const now = nowSec();
  const input = parsed.value;
  await ctx.db.batch([
    ctx.db
      .prepare(
        "INSERT INTO pine_scripts(owner, id, name, description, kind, active_version, archived, created_at, updated_at) VALUES(?,?,?,?,?,1,0,?,?)",
      )
      .bind(ctx.owner, id, input.name, input.description, input.kind, now, now),
    ctx.db
      .prepare(
        "INSERT INTO script_versions(owner, script, version, source, created_at) VALUES(?,?,1,?,?)",
      )
      .bind(ctx.owner, id, input.source, now),
  ]);
  const result = await detail(ctx, id);
  return result ? json(result, 201) : fail("unavailable", 503);
}

export async function getScript(ctx: Context, id: string): Promise<Response> {
  if (!id || id.length > 80) return fail("invalid", 400, "Skript-ID ungültig.");
  const result = await detail(ctx, id);
  return result
    ? json(result)
    : fail("not_found", 404, "Skript nicht gefunden.");
}

export async function addScriptVersion(
  ctx: Context,
  id: string,
): Promise<Response> {
  if (!id || id.length > 80) return fail("invalid", 400, "Skript-ID ungültig.");
  const existing = await scriptRow(ctx, id);
  if (!existing) return fail("not_found", 404, "Skript nicht gefunden.");
  const body = await readJsonBody(ctx.request, MAX_SCRIPT_BODY);
  if (!body.ok) return body.response;
  if (!isRecord(body.data)) return fail("invalid", 400, "Skriptdaten fehlen.");
  const name =
    body.data.name === undefined ? existing.name : asString(body.data.name, 80);
  const description =
    body.data.description === undefined
      ? existing.description
      : typeof body.data.description === "string"
        ? body.data.description.trim()
        : null;
  if (!name) return fail("invalid", 400, "Name ungültig.");
  if (description === null || description.length > 320)
    return fail("invalid", 400, "Beschreibung ungültig.");
  const parsed = parseScriptInput({
    name,
    description,
    source: body.data.source,
  });
  if (!parsed.ok) return fail("invalid", 400, parsed.message);
  const next = await nextVersion(ctx, id);
  if (!next.ok) return fail("conflict", 409, next.message);
  const now = nowSec();
  try {
    await ctx.db.batch([
      ctx.db
        .prepare(
          "INSERT INTO script_versions(owner, script, version, source, created_at) VALUES(?,?,?,?,?)",
        )
        .bind(ctx.owner, id, next.value, parsed.value.source, now),
      ctx.db
        .prepare(
          "UPDATE pine_scripts SET name=?, description=?, active_version=?, updated_at=? WHERE owner=? AND id=?",
        )
        .bind(
          parsed.value.name,
          parsed.value.description,
          next.value,
          now,
          ctx.owner,
          id,
        ),
    ]);
  } catch {
    return fail(
      "conflict",
      409,
      "Version konnte nicht gespeichert werden. Bitte erneut versuchen.",
    );
  }
  const result = await detail(ctx, id);
  return result ? json(result, 201) : fail("unavailable", 503);
}

export async function restoreScriptVersion(
  ctx: Context,
  id: string,
): Promise<Response> {
  if (!id || id.length > 80) return fail("invalid", 400, "Skript-ID ungültig.");
  const existing = await scriptRow(ctx, id);
  if (!existing) return fail("not_found", 404, "Skript nicht gefunden.");
  const body = await readJsonBody(ctx.request, 8_192);
  if (!body.ok) return body.response;
  const version = isRecord(body.data)
    ? asInteger(body.data.version, 1, 1_000_000)
    : null;
  if (!version) return fail("invalid", 400, "Version ungültig.");
  const sourceRow = await ctx.db
    .prepare(
      "SELECT source FROM script_versions WHERE owner=? AND script=? AND version=?",
    )
    .bind(ctx.owner, id, version)
    .first<{ source: string }>();
  if (!sourceRow) return fail("not_found", 404, "Version nicht gefunden.");
  const next = await nextVersion(ctx, id);
  if (!next.ok) return fail("conflict", 409, next.message);
  const now = nowSec();
  try {
    await ctx.db.batch([
      ctx.db
        .prepare(
          "INSERT INTO script_versions(owner, script, version, source, created_at) VALUES(?,?,?,?,?)",
        )
        .bind(ctx.owner, id, next.value, sourceRow.source, now),
      ctx.db
        .prepare(
          "UPDATE pine_scripts SET active_version=?, updated_at=? WHERE owner=? AND id=?",
        )
        .bind(next.value, now, ctx.owner, id),
    ]);
  } catch {
    return fail(
      "conflict",
      409,
      "Version konnte nicht wiederhergestellt werden.",
    );
  }
  const result = await detail(ctx, id);
  return result ? json(result, 201) : fail("unavailable", 503);
}

export async function archiveScript(
  ctx: Context,
  id: string,
): Promise<Response> {
  if (!id || id.length > 80) return fail("invalid", 400, "Skript-ID ungültig.");
  const body = await readJsonBody(ctx.request, 8_192);
  if (!body.ok) return body.response;
  const archived =
    isRecord(body.data) && typeof body.data.archived === "boolean"
      ? body.data.archived
      : null;
  if (archived === null) return fail("invalid", 400, "Archivstatus fehlt.");
  const result = await ctx.db
    .prepare(
      "UPDATE pine_scripts SET archived=?, updated_at=? WHERE owner=? AND id=?",
    )
    .bind(archived ? 1 : 0, nowSec(), ctx.owner, id)
    .run();
  if (result.meta.changes !== 1)
    return fail("not_found", 404, "Skript nicht gefunden.");
  const detailResult = await detail(ctx, id);
  return detailResult ? json(detailResult) : fail("unavailable", 503);
}

export async function listBacktests(ctx: Context): Promise<Response> {
  const rows = await ctx.db
    .prepare(
      "SELECT id, created_at, script_id, script_version, script_hash, symbol, interval, report_hash, document FROM pine_backtests WHERE owner=? ORDER BY created_at DESC LIMIT 100",
    )
    .bind(ctx.owner)
    .all<{
      id: string;
      created_at: number;
      script_id: string;
      script_version: number;
      script_hash: string;
      symbol: string;
      interval: string;
      report_hash: string;
      document: string;
    }>();
  const seenHashes = new Set<string>();
  const reports = [];
  for (const row of rows.results ?? []) {
    if (seenHashes.has(row.report_hash)) continue;
    seenHashes.add(row.report_hash);
    let netProfit: number | null = null;
    let equity: number | null = null;
    try {
      const doc = JSON.parse(row.document) as {
        result?: { summary?: Record<string, unknown> };
      };
      const summary = doc.result?.summary ?? {};
      if (
        typeof summary.netProfit === "number" &&
        Number.isFinite(summary.netProfit)
      )
        netProfit = summary.netProfit;
      if (typeof summary.equity === "number" && Number.isFinite(summary.equity))
        equity = summary.equity;
    } catch {
      // Beschädigte Dokumente bleiben in der Liste sichtbar, ohne Kennzahlen zu erfinden.
    }
    reports.push({
      id: row.id,
      createdAt: row.created_at,
      scriptId: row.script_id,
      scriptVersion: row.script_version,
      scriptHash: row.script_hash,
      symbol: row.symbol,
      interval: row.interval,
      reportHash: row.report_hash,
      netProfit,
      equity,
    });
  }
  return json({ reports });
}

export async function saveBacktest(ctx: Context): Promise<Response> {
  const body = await readJsonBody(ctx.request, MAX_BACKTEST_BODY);
  if (!body.ok) return body.response;
  const parsed = parseBacktestDocument(body.data);
  if (!parsed.ok) return fail("invalid", 400, parsed.message);
  const doc = parsed.value;
  const versionRow = await ctx.db
    .prepare(
      "SELECT source FROM script_versions WHERE owner=? AND script=? AND version=?",
    )
    .bind(ctx.owner, doc.script.id, doc.script.version)
    .first<{ source: string }>();
  if (!versionRow) return fail("invalid", 400, "Skriptversion nicht gefunden.");
  const expectedHash = await sha256Hex(versionRow.source);
  if (expectedHash !== doc.script.hash)
    return fail(
      "invalid",
      400,
      "Skript-Hash passt nicht zur gespeicherten Version.",
    );
  const existingRow = await ctx.db
    .prepare(
      "SELECT document FROM pine_backtests WHERE owner=? AND report_hash=? ORDER BY created_at ASC LIMIT 1",
    )
    .bind(ctx.owner, doc.reportHash)
    .first<{ document: string }>();
  if (existingRow) {
    try {
      const existing = JSON.parse(existingRow.document) as unknown;
      return json({ report: existing, duplicate: true }, 200);
    } catch {
      return fail(
        "conflict",
        409,
        "Bericht mit identischer Prüfsumme ist bereits gespeichert, aber beschädigt.",
      );
    }
  }
  const id = crypto.randomUUID();
  const createdAt = nowSec();
  const report = { ...doc, id, createdAt };
  try {
    await ctx.db
      .prepare(
        "INSERT INTO pine_backtests(owner, id, script_id, script_version, script_hash, symbol, interval, report_hash, document, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        ctx.owner,
        id,
        doc.script.id,
        doc.script.version,
        doc.script.hash,
        doc.data.symbol,
        doc.data.interval,
        doc.reportHash,
        JSON.stringify(report),
        createdAt,
      )
      .run();
  } catch {
    return fail(
      "conflict",
      409,
      "Bericht konnte nicht gespeichert werden. Profil eventuell zuerst synchronisieren.",
    );
  }
  return json({ report }, 201);
}

export async function getBacktest(ctx: Context, id: string): Promise<Response> {
  if (!id || id.length > 80)
    return fail("invalid", 400, "Berichts-ID ungültig.");
  const row = await ctx.db
    .prepare("SELECT document FROM pine_backtests WHERE owner=? AND id=?")
    .bind(ctx.owner, id)
    .first<{ document: string }>();
  if (!row) return fail("not_found", 404, "Bericht nicht gefunden.");
  try {
    return json({ report: JSON.parse(row.document) as unknown });
  } catch {
    return fail("unavailable", 503, "Gespeicherter Bericht ist beschädigt.");
  }
}
