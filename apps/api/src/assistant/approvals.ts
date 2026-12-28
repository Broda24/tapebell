import type { Context } from "../context";
import {
  activePermissions,
  APPROVAL_COLUMNS,
  APPROVAL_FROM,
  canonicalJson,
  effectiveApprovalStatus,
  loadApproval,
  loadSettings,
  MAX_APPROVAL_REASON_CHARS,
  nowSeconds,
  randomId,
  readConfig,
  safeJsonParse,
  sha256Hex,
  toApprovalView,
  transitionAuditStatement,
  type ApprovalRow,
} from "./core";
import {
  HttpError,
  isIntegerInRange,
  isRecord,
  json,
  onlyKeys,
  readJsonObject,
} from "./http";
import {
  getTool,
  summarizeOrderParameters,
  validateToolArguments,
} from "./tools";

const HANDOFF_KEY = "tapebell.assistant.paperOrderDraft.v1";
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function parseLimit(url: URL, fallback: number, max: number): number {
  const raw = url.searchParams.get("limit");
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new HttpError(400, "invalid_limit", "invalid");
  return value;
}

export async function listApprovals(
  ctx: Context,
  owner: string,
  url: URL,
): Promise<Response> {
  const limit = parseLimit(url, 100, 100);
  const now = nowSeconds();
  const rows = await ctx.db
    .prepare(
      `SELECT ${APPROVAL_COLUMNS} FROM ${APPROVAL_FROM}
       WHERE a.owner = ? ORDER BY a.created_at DESC LIMIT ?`,
    )
    .bind(owner, limit)
    .all<ApprovalRow>();
  return json({
    items: rows.results.map((row) => toApprovalView(row, now)),
    now,
  });
}

export async function decideApproval(
  ctx: Context,
  owner: string,
  id: string,
): Promise<Response> {
  if (!ID_PATTERN.test(id)) throw new HttpError(404, "not_found", "not_found");
  const body = await readJsonObject(ctx.request, 8192);
  const extra = onlyKeys(body, ["decision", "revision", "reason"]);
  if (extra.length) throw new HttpError(400, "invalid_body", "invalid");
  const decision = body.decision;
  if (decision !== "approve" && decision !== "reject")
    throw new HttpError(400, "invalid_decision", "invalid");
  if (!isIntegerInRange(body.revision, 1, 1_000_000))
    throw new HttpError(400, "invalid_revision", "invalid");
  let reason: string | null = null;
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== "string")
      throw new HttpError(400, "invalid_reason", "invalid");
    const trimmed = body.reason.trim();
    if (trimmed.length > MAX_APPROVAL_REASON_CHARS)
      throw new HttpError(400, "invalid_reason", "invalid");
    if (trimmed.includes("\u0000"))
      throw new HttpError(400, "invalid_reason", "invalid");
    reason = trimmed || null;
  }
  const now = nowSeconds();
  const row = await loadApproval(ctx, owner, id);
  if (!row) throw new HttpError(404, "not_found", "not_found");
  if (effectiveApprovalStatus(row, now) !== "pending")
    throw new HttpError(409, "approval_not_pending", "conflict");
  if (row.revision !== body.revision)
    throw new HttpError(409, "stale_approval", "conflict");

  const status = decision === "approve" ? "approved" : "rejected";
  const transitionId = randomId();
  const update = ctx.db
    .prepare(
      `UPDATE assistant_approvals
       SET status = ?, decided_at = ?, updated_at = ?, decision_reason = ?, transition_id = ?
       WHERE owner = ? AND id = ? AND revision = ? AND status = 'pending' AND expires_at > ?`,
    )
    .bind(
      status,
      now,
      now,
      reason,
      transitionId,
      owner,
      id,
      body.revision,
      now,
    );
  const log = transitionAuditStatement(
    ctx,
    owner,
    transitionId,
    id,
    {
      action: `approval.${status}`,
      decision: status,
      actor: owner,
      tool: row.tool,
      approvalId: id,
      detail: {
        revision: row.revision,
        parametersHashPrefix: row.parameters_hash.slice(0, 16),
        source: row.source_principal,
        reasonProvided: reason !== null,
      },
    },
    now,
  );
  const results = await ctx.db.batch([update, log]);
  if (results[0]?.meta.changes !== 1)
    throw new HttpError(409, "stale_approval", "conflict");

  const updated: ApprovalRow = {
    ...row,
    status,
    decided_at: now,
    updated_at: now,
    decision_reason: reason,
  };
  return json({ item: toApprovalView(updated, now) });
}

export async function editApproval(
  ctx: Context,
  owner: string,
  id: string,
): Promise<Response> {
  if (!ID_PATTERN.test(id)) throw new HttpError(404, "not_found", "not_found");
  const cfg = readConfig(ctx.env);
  const body = await readJsonObject(ctx.request, 32768);
  const extra = onlyKeys(body, ["parameters", "expectedRevision"]);
  if (extra.length) throw new HttpError(400, "invalid_body", "invalid");
  if (!isRecord(body.parameters))
    throw new HttpError(400, "invalid_parameters", "invalid");
  if (!isIntegerInRange(body.expectedRevision, 1, 1_000_000))
    throw new HttpError(400, "invalid_revision", "invalid");
  const now = nowSeconds();
  const row = await loadApproval(ctx, owner, id);
  if (!row) throw new HttpError(404, "not_found", "not_found");
  const effective = effectiveApprovalStatus(row, now);
  if (effective !== "pending" && effective !== "approved")
    throw new HttpError(409, "approval_not_editable", "conflict");
  if (row.revision !== body.expectedRevision)
    throw new HttpError(409, "stale_approval", "conflict");
  const tool = getTool(row.tool);
  if (!tool) throw new HttpError(400, "tool_unavailable", "invalid");
  const validation = validateToolArguments(tool.name, body.parameters);
  if (!validation.ok)
    throw new HttpError(400, "invalid_parameters", "invalid", {
      issues: validation.issues.slice(0, 8),
    });
  const canonical = canonicalJson(validation.value);
  const newHash = await sha256Hex(canonical);
  const newRevision = row.revision + 1;
  const expiresAt = now + cfg.approvalTtl;
  const transitionId = randomId();
  const update = ctx.db
    .prepare(
      `UPDATE assistant_approvals
       SET parameters = ?, parameters_hash = ?, revision = revision + 1,
           status = 'pending', expires_at = ?, updated_at = ?,
           decided_at = NULL, decision_reason = NULL, transition_id = ?
       WHERE owner = ? AND id = ? AND revision = ?
         AND status IN ('pending', 'approved') AND used_at IS NULL
         AND expires_at > ?`,
    )
    .bind(
      canonical,
      newHash,
      expiresAt,
      now,
      transitionId,
      owner,
      id,
      body.expectedRevision,
      now,
    );
  const editLog = transitionAuditStatement(
    ctx,
    owner,
    transitionId,
    id,
    {
      action: "approval.edited",
      decision: "pending",
      actor: owner,
      tool: row.tool,
      approvalId: id,
      detail: {
        previousRevision: row.revision,
        newRevision,
        previousHashPrefix: row.parameters_hash.slice(0, 16),
        newHashPrefix: newHash.slice(0, 16),
        previousStatus: row.status,
        invalidatedApproval: row.status === "approved",
        expiresAt,
      },
    },
    now,
  );
  const statements = [update, editLog];
  if (row.status === "approved") {
    statements.push(
      transitionAuditStatement(
        ctx,
        owner,
        transitionId,
        id,
        {
          action: "approval.invalidated",
          decision: "invalidated",
          actor: owner,
          tool: row.tool,
          approvalId: id,
          detail: {
            revision: row.revision,
            parametersHashPrefix: row.parameters_hash.slice(0, 16),
            reason: "edited",
          },
        },
        now,
      ),
    );
  }
  const results = await ctx.db.batch(statements);
  if (results[0]?.meta.changes !== 1)
    throw new HttpError(409, "stale_approval", "conflict");
  const updated = await loadApproval(ctx, owner, id);
  if (!updated) throw new HttpError(404, "not_found", "not_found");
  return json({ item: toApprovalView(updated, now) });
}

export async function consumeApproval(
  ctx: Context,
  owner: string,
  id: string,
): Promise<Response> {
  if (!ID_PATTERN.test(id)) throw new HttpError(404, "not_found", "not_found");
  const body = await readJsonObject(ctx.request, 4096);
  const extra = onlyKeys(body, ["revision", "parametersHash"]);
  if (extra.length) throw new HttpError(400, "invalid_body", "invalid");
  if (!isIntegerInRange(body.revision, 1, 1_000_000))
    throw new HttpError(400, "invalid_revision", "invalid");
  if (
    typeof body.parametersHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(body.parametersHash)
  )
    throw new HttpError(400, "invalid_parameters_hash", "invalid");
  const now = nowSeconds();
  const row = await loadApproval(ctx, owner, id);
  if (!row) throw new HttpError(404, "not_found", "not_found");
  const tool = getTool(row.tool);
  if (!tool || tool.access !== "draft")
    throw new HttpError(409, "not_consumable", "conflict");
  if (
    row.status !== "approved" ||
    row.used_at !== null ||
    row.expires_at <= now
  )
    throw new HttpError(409, "approval_not_ready", "conflict");
  if (
    row.revision !== body.revision ||
    row.parameters_hash !== body.parametersHash
  )
    throw new HttpError(409, "stale_approval", "conflict");

  const parameters = safeJsonParse(row.parameters) ?? {};
  const transitionId = randomId();
  const update = ctx.db
    .prepare(
      `UPDATE assistant_approvals
       SET status = 'consumed', used_at = ?, updated_at = ?, transition_id = ?
       WHERE owner = ? AND id = ? AND revision = ? AND parameters_hash = ?
         AND status = 'approved' AND used_at IS NULL AND expires_at > ?`,
    )
    .bind(
      now,
      now,
      transitionId,
      owner,
      id,
      row.revision,
      row.parameters_hash,
      now,
    );
  const log = transitionAuditStatement(
    ctx,
    owner,
    transitionId,
    id,
    {
      action: "paper_order.handoff",
      decision: "consumed",
      actor: owner,
      tool: row.tool,
      approvalId: id,
      detail: {
        approvalId: id,
        tool: row.tool,
        revision: row.revision,
        parametersHashPrefix: row.parameters_hash.slice(0, 16),
        mode: "paper",
        execution: "draft_only",
        ...summarizeOrderParameters(parameters),
      },
    },
    now,
  );
  const results = await ctx.db.batch([update, log]);
  if (results[0]?.meta.changes !== 1)
    throw new HttpError(409, "approval_not_ready", "conflict");

  const updated: ApprovalRow = {
    ...row,
    status: "consumed",
    used_at: now,
    updated_at: now,
  };
  return json({
    handoff: {
      key: HANDOFF_KEY,
      payload: {
        approvalId: row.id,
        revision: row.revision,
        parametersHash: row.parameters_hash,
        tool: row.tool,
        mode: "paper",
        execution: "draft_only",
        parameters,
        handedOffAt: now,
      },
    },
    item: toApprovalView(updated, now),
  });
}

export async function listPermissions(
  ctx: Context,
  owner: string,
): Promise<Response> {
  return json({ items: await activePermissions(ctx, owner) });
}

export async function setPermission(
  ctx: Context,
  owner: string,
): Promise<Response> {
  const body = await readJsonObject(ctx.request, 8192);
  const extra = onlyKeys(body, ["principal", "tool", "grant"]);
  if (extra.length) throw new HttpError(400, "invalid_body", "invalid");
  if (typeof body.principal !== "string" || body.principal.length > 80)
    throw new HttpError(400, "invalid_principal", "invalid");
  if (typeof body.tool !== "string" || body.tool.length > 80)
    throw new HttpError(400, "invalid_tool", "invalid");
  if (typeof body.grant !== "boolean")
    throw new HttpError(400, "invalid_grant", "invalid");
  const principal = body.principal;
  const tool = getTool(body.tool);
  if (!tool) throw new HttpError(400, "unknown_tool", "invalid");
  const now = nowSeconds();

  let principalName = "KI-Copilot";
  if (principal === "ai") {
    if (!tool.aiUsable)
      throw new HttpError(400, "tool_not_available_for_ai", "invalid");
  } else {
    const match = /^mcp:([A-Za-z0-9_-]{1,64})$/.exec(principal);
    if (!match) throw new HttpError(400, "invalid_principal", "invalid");
    const client = await ctx.db
      .prepare(
        "SELECT id, name, revoked_at FROM assistant_mcp_clients WHERE owner = ? AND id = ?",
      )
      .bind(owner, match[1])
      .first<{ id: string; name: string; revoked_at: number | null }>();
    if (!client) throw new HttpError(404, "client_not_found", "not_found");
    if (client.revoked_at !== null)
      throw new HttpError(409, "client_revoked", "conflict");
    principalName = client.name;
    if (body.grant) {
      const settings = await loadSettings(ctx, owner);
      if (!settings.mcpEnabled)
        throw new HttpError(403, "mcp_disabled", "forbidden");
    }
  }

  const upsert = body.grant
    ? ctx.db
        .prepare(
          `INSERT INTO assistant_permissions(owner, principal, tool, granted_at, revoked_at)
           VALUES(?, ?, ?, ?, NULL)
           ON CONFLICT(owner, principal, tool) DO UPDATE SET
             granted_at = CASE WHEN revoked_at IS NULL
                               THEN granted_at
                               ELSE excluded.granted_at END,
             revoked_at = NULL`,
        )
        .bind(owner, principal, tool.name, now)
    : ctx.db
        .prepare(
          `INSERT INTO assistant_permissions(owner, principal, tool, granted_at, revoked_at)
           VALUES(?, ?, ?, ?, ?)
           ON CONFLICT(owner, principal, tool) DO UPDATE SET
             revoked_at = excluded.revoked_at`,
        )
        .bind(owner, principal, tool.name, now, now);
  const log = ctx.db
    .prepare(
      `INSERT INTO assistant_audit_events
        (owner, id, action, decision, actor, tool, approval_id, detail, created_at)
       VALUES(?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    )
    .bind(
      owner,
      randomId(),
      body.grant ? "permission.grant" : "permission.revoke",
      body.grant ? "granted" : "revoked",
      owner,
      tool.name,
      JSON.stringify({ principal, principalName, tool: tool.name }),
      now,
    );
  await ctx.db.batch([upsert, log]);
  return json({
    ok: true,
    principal,
    tool: tool.name,
    granted: body.grant,
  });
}

export async function listAudit(
  ctx: Context,
  owner: string,
  url: URL,
): Promise<Response> {
  const limit = parseLimit(url, 100, 200);
  const rows = await ctx.db
    .prepare(
      `SELECT id, action, decision, actor, tool, approval_id, detail, created_at
       FROM assistant_audit_events
       WHERE owner = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
    )
    .bind(owner, limit)
    .all<{
      id: string;
      action: string;
      decision: string;
      actor: string;
      tool: string | null;
      approval_id: string | null;
      detail: string;
      created_at: number;
    }>();
  return json({
    items: rows.results.map((row) => ({
      id: row.id,
      action: row.action,
      decision: row.decision,
      actor: row.actor,
      tool: row.tool,
      approvalId: row.approval_id,
      detail: safeJsonParse(row.detail) ?? {},
      createdAt: row.created_at,
    })),
  });
}
