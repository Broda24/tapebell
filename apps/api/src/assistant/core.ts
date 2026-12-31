import type { Context } from "../context";

export const ASSISTANT_VERSION = "0.9.16";
export const MAX_PROMPT_CHARS = 2000;
export const MAX_CONTEXT_BARS = 80;
export const MAX_CONTEXT_BYTES = 24000;
export const MAX_CHAT_BODY_BYTES = 65536;
export const MAX_APPROVAL_REASON_CHARS = 500;
export const MAX_CLIENT_NAME_CHARS = 60;
export const MAX_ACTIVE_MCP_CLIENTS = 20;
export const MAX_OUTBOUND_SERVERS = 10;
export const MAX_MCP_TOOL_RESULT_BYTES = 65536;
export const MAX_MCP_BODY_BYTES = 65536;
export const AI_TIMEOUT_MS = 30000;
export const MAX_AI_REQUEST_BYTES = 131072;
export const MAX_AI_RESPONSE_BYTES = 262144;

export interface Settings {
  aiEnabled: boolean;
  mcpEnabled: boolean;
}

export interface Config {
  aiApiUrl: string | null;
  aiApiKey: string | null;
  aiModel: string | null;
  aiDailyLimit: number;
  aiMaxTokens: number;
  mcpDailyLimit: number;
  approvalTtl: number;
  outboundHosts: string[];
}

export type QuotaKind = "ai" | "mcp";

export interface AuditDetail {
  [key: string]: string | number | boolean | null;
}

export interface AuditEntry {
  action: string;
  decision: string;
  actor: string;
  tool?: string | null;
  approvalId?: string | null;
  detail?: AuditDetail;
}

export interface PermissionView {
  principal: string;
  principalName: string;
  tool: string;
  grantedAt: number;
}

export type ApprovalStatus =
  "pending" | "approved" | "rejected" | "consumed" | "expired" | "superseded";

export interface ApprovalRow {
  id: string;
  tool: string;
  parameters: string;
  parameters_hash: string;
  revision: number;
  status: string;
  source_principal: string;
  created_at: number;
  updated_at: number;
  expires_at: number;
  decided_at: number | null;
  used_at: number | null;
  decision_reason: string | null;
  client_name?: string | null;
}

export interface ApprovalView {
  id: string;
  tool: string;
  sourcePrincipal: string;
  sourceName: string;
  parameters: Record<string, unknown>;
  parametersHash: string;
  revision: number;
  status: ApprovalStatus;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  decidedAt: number | null;
  usedAt: number | null;
  decisionReason: string | null;
}

function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}

export function parseModel(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  return /^[A-Za-z0-9@._:/-]{1,120}$/.test(value) ? value : null;
}

function isIpv4Host(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/** Blocks IP literals, localhost and local/internal names (SSRF guard). */
export function isBlockedAiHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host.length > 253 || host.endsWith(".")) return true;
  if (host.includes(":")) return true;
  if (isIpv4Host(host) || /^[0-9.]+$/.test(host)) return true;
  // Single-label hostnames are intranet names.
  if (!host.includes(".")) return true;
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    host === "metadata.google.internal"
  );
}

export function parseAiApiUrl(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  )
    return null;
  if (url.port !== "" && url.port !== "443") return null;
  if (isBlockedAiHost(url.hostname)) return null;
  if (!url.pathname.endsWith("/chat/completions")) return null;
  return url.toString();
}

export function parseAiApiKey(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value || value.length > 4096) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

export function isAiConfigured(cfg: Config): boolean {
  return Boolean(cfg.aiApiUrl && cfg.aiApiKey && cfg.aiModel);
}

function parseOutboundHosts(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const host = part.trim().toLowerCase();
    if (host.length > 253) continue;
    if (
      !/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
        host,
      )
    )
      continue;
    seen.add(host);
    if (seen.size >= 50) break;
  }
  return [...seen];
}

export function readConfig(env: Record<string, string | undefined>): Config {
  return {
    aiApiUrl: parseAiApiUrl(env.ASSISTANT_API_URL),
    aiApiKey: parseAiApiKey(env.ASSISTANT_API_KEY),
    aiModel: parseModel(env.ASSISTANT_AI_MODEL),
    aiDailyLimit: parseBoundedInt(env.ASSISTANT_DAILY_REQUESTS, 0, 0, 10000),
    aiMaxTokens: parseBoundedInt(env.ASSISTANT_MAX_TOKENS, 700, 64, 2048),
    mcpDailyLimit: parseBoundedInt(env.ASSISTANT_DAILY_MCP_CALLS, 0, 0, 100000),
    approvalTtl: parseBoundedInt(
      env.ASSISTANT_APPROVAL_TTL_SECONDS,
      900,
      60,
      86400,
    ),
    outboundHosts: parseOutboundHosts(env.ASSISTANT_MCP_OUTBOUND_HOSTS),
  };
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function utcDay(now: number): string {
  return new Date(now * 1000).toISOString().slice(0, 10);
}

export function randomId(): string {
  return crypto.randomUUID();
}

const BASE64URL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function randomToken(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  let output = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    output += BASE64URL[a >> 2];
    output += BASE64URL[((a & 3) << 4) | ((b ?? 0) >> 4)];
    if (b !== undefined) {
      output += BASE64URL[((b & 15) << 2) | ((c ?? 0) >> 6)];
      if (c !== undefined) output += BASE64URL[c & 63];
    }
  }
  return output;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function safeJsonParse(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {
    // Ungültiges JSON wird als leerer Datensatz behandelt.
  }
  return null;
}

export async function loadSettings(
  ctx: Context,
  owner: string,
): Promise<Settings> {
  const row = await ctx.db
    .prepare(
      "SELECT ai_enabled, mcp_enabled FROM assistant_settings WHERE owner = ?",
    )
    .bind(owner)
    .first<{ ai_enabled: number; mcp_enabled: number }>();
  return row
    ? { aiEnabled: row.ai_enabled === 1, mcpEnabled: row.mcp_enabled === 1 }
    : { aiEnabled: false, mcpEnabled: false };
}

export async function saveSettings(
  ctx: Context,
  owner: string,
  settings: Settings,
  now: number,
): Promise<void> {
  await ctx.db
    .prepare(
      `INSERT INTO assistant_settings(owner, ai_enabled, mcp_enabled, updated_at)
       VALUES(?, ?, ?, ?)
       ON CONFLICT(owner) DO UPDATE SET
         ai_enabled = excluded.ai_enabled,
         mcp_enabled = excluded.mcp_enabled,
         updated_at = excluded.updated_at`,
    )
    .bind(owner, settings.aiEnabled ? 1 : 0, settings.mcpEnabled ? 1 : 0, now)
    .run();
}

export async function getUsage(
  ctx: Context,
  owner: string,
  now: number,
): Promise<Record<QuotaKind, number>> {
  const result = await ctx.db
    .prepare(
      "SELECT kind, used FROM assistant_usage WHERE owner = ? AND day = ?",
    )
    .bind(owner, utcDay(now))
    .all<{ kind: string; used: number }>();
  const usage: Record<QuotaKind, number> = { ai: 0, mcp: 0 };
  for (const row of result.results) {
    if (row.kind === "ai" || row.kind === "mcp") {
      usage[row.kind] = Math.max(0, row.used);
    }
  }
  return usage;
}

export type QuotaReservation =
  | { ok: true; used: number; limit: number }
  | { ok: false; used: number; limit: number };

export async function reserveQuota(
  ctx: Context,
  owner: string,
  kind: QuotaKind,
  limit: number,
  now: number,
): Promise<QuotaReservation> {
  if (limit <= 0) return { ok: false, used: 0, limit };
  const day = utcDay(now);
  const row = await ctx.db
    .prepare(
      `INSERT INTO assistant_usage(owner, day, kind, used, updated_at)
       VALUES(?, ?, ?, 1, ?)
       ON CONFLICT(owner, day, kind) DO UPDATE SET
         used = assistant_usage.used + 1,
         updated_at = excluded.updated_at
       WHERE assistant_usage.used < ?
       RETURNING used`,
    )
    .bind(owner, day, kind, now, limit)
    .first<{ used: number }>();
  if (row) return { ok: true, used: row.used, limit };
  const usage = await getUsage(ctx, owner, now);
  return { ok: false, used: usage[kind], limit };
}

export async function refundQuota(
  ctx: Context,
  owner: string,
  kind: QuotaKind,
  now: number,
): Promise<void> {
  await ctx.db
    .prepare(
      `UPDATE assistant_usage
       SET used = CASE WHEN used > 0 THEN used - 1 ELSE 0 END, updated_at = ?
       WHERE owner = ? AND day = ? AND kind = ?`,
    )
    .bind(now, owner, utcDay(now), kind)
    .run();
}

export async function hasPermission(
  ctx: Context,
  owner: string,
  principal: string,
  tool: string,
): Promise<boolean> {
  const row = await ctx.db
    .prepare(
      `SELECT 1 AS ok FROM assistant_permissions
       WHERE owner = ? AND principal = ? AND tool = ? AND revoked_at IS NULL`,
    )
    .bind(owner, principal, tool)
    .first<{ ok: number }>();
  return row !== null;
}

export async function activePermissions(
  ctx: Context,
  owner: string,
): Promise<PermissionView[]> {
  const result = await ctx.db
    .prepare(
      `SELECT p.principal, p.tool, p.granted_at,
              CASE WHEN p.principal = 'ai' THEN 'KI-Copilot'
                   ELSE COALESCE(c.name, p.principal) END AS principal_name
       FROM assistant_permissions p
       LEFT JOIN assistant_mcp_clients c
         ON c.owner = p.owner AND p.principal = 'mcp:' || c.id
       WHERE p.owner = ? AND p.revoked_at IS NULL
       ORDER BY p.principal, p.tool`,
    )
    .bind(owner)
    .all<{
      principal: string;
      tool: string;
      granted_at: number;
      principal_name: string;
    }>();
  return result.results.map((row) => ({
    principal: row.principal,
    principalName: row.principal_name,
    tool: row.tool,
    grantedAt: row.granted_at,
  }));
}

export function auditStatement(
  ctx: Context,
  owner: string,
  entry: AuditEntry,
  now: number,
) {
  return ctx.db
    .prepare(
      `INSERT INTO assistant_audit_events
        (owner, id, action, decision, actor, tool, approval_id, detail, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      owner,
      randomId(),
      entry.action,
      entry.decision,
      entry.actor,
      entry.tool ?? null,
      entry.approvalId ?? null,
      JSON.stringify(entry.detail ?? {}),
      now,
    );
}

export async function writeAudit(
  ctx: Context,
  owner: string,
  entry: AuditEntry,
  now: number,
): Promise<void> {
  await auditStatement(ctx, owner, entry, now).run();
}

export function transitionAuditStatement(
  ctx: Context,
  owner: string,
  transitionId: string,
  approvalId: string,
  entry: AuditEntry,
  now: number,
) {
  return ctx.db
    .prepare(
      `INSERT INTO assistant_audit_events
        (owner, id, action, decision, actor, tool, approval_id, detail, created_at)
       SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT),
              CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT),
              CAST(? AS BIGINT)
       WHERE EXISTS (
         SELECT 1 FROM assistant_approvals
         WHERE owner = ? AND id = ? AND transition_id = ?
       )`,
    )
    .bind(
      owner,
      randomId(),
      entry.action,
      entry.decision,
      entry.actor,
      entry.tool ?? null,
      entry.approvalId ?? approvalId,
      JSON.stringify(entry.detail ?? {}),
      now,
      owner,
      approvalId,
      transitionId,
    );
}

export const APPROVAL_COLUMNS = `a.id, a.tool, a.parameters, a.parameters_hash, a.revision,
  a.status, a.source_principal, a.created_at, a.updated_at, a.expires_at,
  a.decided_at, a.used_at, a.decision_reason, c.name AS client_name`;

export const APPROVAL_FROM = `assistant_approvals a
  LEFT JOIN assistant_mcp_clients c
    ON c.owner = a.owner AND a.source_principal = 'mcp:' || c.id`;

export function effectiveApprovalStatus(
  row: Pick<ApprovalRow, "status" | "expires_at">,
  now: number,
): ApprovalStatus {
  if (
    (row.status === "pending" || row.status === "approved") &&
    row.expires_at <= now
  )
    return "expired";
  switch (row.status) {
    case "pending":
    case "approved":
    case "rejected":
    case "consumed":
    case "expired":
    case "superseded":
      return row.status;
    default:
      return "expired";
  }
}

export function approvalSourceName(row: ApprovalRow): string {
  if (row.source_principal === "ai") return "KI-Copilot";
  if (row.client_name) return `MCP-Client ${row.client_name}`;
  return row.source_principal;
}

export function toApprovalView(row: ApprovalRow, now: number): ApprovalView {
  return {
    id: row.id,
    tool: row.tool,
    sourcePrincipal: row.source_principal,
    sourceName: approvalSourceName(row),
    parameters: safeJsonParse(row.parameters) ?? {},
    parametersHash: row.parameters_hash,
    revision: row.revision,
    status: effectiveApprovalStatus(row, now),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
    decidedAt: row.decided_at,
    usedAt: row.used_at,
    decisionReason: row.decision_reason,
  };
}

export async function loadApproval(
  ctx: Context,
  owner: string,
  id: string,
): Promise<ApprovalRow | null> {
  return ctx.db
    .prepare(
      `SELECT ${APPROVAL_COLUMNS} FROM ${APPROVAL_FROM}
       WHERE a.owner = ? AND a.id = ?`,
    )
    .bind(owner, id)
    .first<ApprovalRow>();
}

export interface CreatedApproval {
  id: string;
  tool: string;
  revision: number;
  status: "pending";
  expiresAt: number;
  parametersHash: string;
  parameters: Record<string, unknown>;
}

export async function createApproval(
  ctx: Context,
  owner: string,
  tool: string,
  parameters: Record<string, unknown>,
  sourcePrincipal: string,
  sourceName: string,
  cfg: Config,
  now: number,
): Promise<CreatedApproval> {
  const id = randomId();
  const canonical = canonicalJson(parameters);
  const hash = await sha256Hex(canonical);
  const expiresAt = now + cfg.approvalTtl;
  const insert = ctx.db
    .prepare(
      `INSERT INTO assistant_approvals
        (owner, id, tool, parameters, parameters_hash, revision, status,
         source_principal, created_at, updated_at, expires_at, decided_at,
         used_at, decision_reason, transition_id)
       VALUES(?, ?, ?, ?, ?, 1, 'pending', ?, ?, ?, ?, NULL, NULL, NULL, NULL)`,
    )
    .bind(
      owner,
      id,
      tool,
      canonical,
      hash,
      sourcePrincipal,
      now,
      now,
      expiresAt,
    );
  const log = auditStatement(
    ctx,
    owner,
    {
      action: "approval.created",
      decision: "pending",
      actor: sourcePrincipal,
      tool,
      approvalId: id,
      detail: {
        sourceName,
        revision: 1,
        expiresAt,
        parametersHashPrefix: hash.slice(0, 16),
      },
    },
    now,
  );
  await ctx.db.batch([insert, log]);
  return {
    id,
    tool,
    revision: 1,
    status: "pending",
    expiresAt,
    parametersHash: hash,
    parameters,
  };
}
