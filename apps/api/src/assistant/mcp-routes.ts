import type { Context } from "../context";
import {
  auditStatement,
  loadSettings,
  MAX_ACTIVE_MCP_CLIENTS,
  MAX_CLIENT_NAME_CHARS,
  MAX_OUTBOUND_SERVERS,
  nowSeconds,
  randomId,
  randomToken,
  readConfig,
  reserveQuota,
  safeJsonParse,
  sha256Hex,
  writeAudit,
  type AuditEntry,
} from "./core";
import {
  HttpError,
  isRecord,
  json,
  onlyKeys,
  readJsonObject,
  utf8Length,
} from "./http";
import {
  callOutboundTool,
  discoverOutboundTools,
  isUsableSecretValue,
  McpOutboundError,
  outboundTargetViews,
  readOutboundTargets,
  validateOutboundUrl,
} from "./mcp-protocol";

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.:/-]{1,128}$/;

interface ClientRow {
  id: string;
  name: string;
  token_prefix: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

interface ClientView {
  id: string;
  name: string;
  tokenPrefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
  active: boolean;
  permissions: string[];
}

interface ServerRow {
  id: string;
  name: string;
  url: string;
  secret_env: string | null;
  enabled: number;
  protocol_version: string | null;
  server_name: string | null;
  last_error: string | null;
  last_connected_at: number | null;
  created_at: number;
  updated_at: number;
}

interface ServerToolRow {
  server_id?: string;
  name: string;
  title: string | null;
  description: string;
  input_schema: string;
  read_only: number;
  granted: number;
  discovered_at: number;
}

interface ServerToolView {
  name: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  granted: boolean;
  discoveredAt: number;
}

interface ServerView {
  id: string;
  name: string;
  url: string;
  targetAllowed: boolean;
  secretEnv: string | null;
  secretConfigured: boolean;
  enabled: boolean;
  protocolVersion: string | null;
  serverName: string | null;
  lastError: string | null;
  lastConnectedAt: number | null;
  createdAt: number;
  updatedAt: number;
  tools: ServerToolView[];
}

function safeAudit(
  ctx: Context,
  owner: string,
  entry: AuditEntry,
  now: number,
): Promise<void> {
  return writeAudit(ctx, owner, entry, now).catch(() => undefined);
}

async function assertMcpEnabled(ctx: Context, owner: string): Promise<void> {
  const settings = await loadSettings(ctx, owner);
  if (!settings.mcpEnabled)
    throw new HttpError(403, "mcp_disabled", "forbidden");
}

function validName(raw: unknown, field: string): string {
  if (typeof raw !== "string")
    throw new HttpError(400, `invalid_${field}`, "invalid");
  const name = raw.trim();
  if (
    !name ||
    name.length > MAX_CLIENT_NAME_CHARS ||
    /[<>\u0000-\u001f\u007f]/.test(name)
  )
    throw new HttpError(400, `invalid_${field}`, "invalid");
  return name;
}

function clientView(row: ClientRow, permissions: string[]): ClientView {
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.token_prefix,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    active: row.revoked_at === null,
    permissions,
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "unbekannt";
  }
}

interface OutboundRuntime {
  hosts: string[];
  targets: Map<string, string>;
}

interface OutboundTargetPolicy {
  ok: true;
  url: string;
  host: string;
  secretEnv: string | null;
}

type OutboundPolicyResult =
  | OutboundTargetPolicy
  | {
      ok: false;
      reason: "outbound_not_configured" | "host_not_allowed" | "invalid_url";
    };

interface ResolvedOutboundTarget {
  url: string;
  host: string;
  secretEnv: string | null;
  secret?: string;
}

function outboundRuntime(ctx: Context): OutboundRuntime {
  const hosts = readConfig(ctx.env).outboundHosts;
  return { hosts, targets: readOutboundTargets(ctx.env, hosts) };
}

function outboundPolicy(
  rawUrl: string,
  runtime: OutboundRuntime,
): OutboundPolicyResult {
  const checked = validateOutboundUrl(rawUrl, runtime.hosts);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  return {
    ok: true,
    url: checked.url,
    host: checked.host,
    secretEnv: runtime.targets.get(checked.url) ?? null,
  };
}

// Das Secret wird ausschließlich über die serverseitige Zuordnung der exakten
// Ziel-URL (inklusive Pfad) bestimmt. Ein gespeicherter secret_env-Wert einer
// bestehenden Zeile wird ignoriert und kann kein fremdes Ziel authentifizieren.
function resolveOutboundTarget(
  ctx: Context,
  row: ServerRow,
): ResolvedOutboundTarget {
  const policy = outboundPolicy(row.url, outboundRuntime(ctx));
  if (!policy.ok) {
    const code =
      policy.reason === "invalid_url" ? "invalid_target_url" : policy.reason;
    throw new HttpError(403, code, "forbidden");
  }
  if (!policy.secretEnv)
    return { url: policy.url, host: policy.host, secretEnv: null };
  const value = ctx.env[policy.secretEnv];
  if (!isUsableSecretValue(value))
    throw new HttpError(503, "secret_not_configured", "unavailable");
  return {
    url: policy.url,
    host: policy.host,
    secretEnv: policy.secretEnv,
    secret: value.trim(),
  };
}

function toolView(row: ServerToolRow): ServerToolView {
  return {
    name: row.name,
    title: row.title,
    description: row.description,
    inputSchema: safeJsonParse(row.input_schema) ?? { type: "object" },
    readOnly: row.read_only === 1,
    granted: row.granted === 1,
    discoveredAt: row.discovered_at,
  };
}

function serverView(
  ctx: Context,
  row: ServerRow,
  tools: ServerToolRow[],
  runtime: OutboundRuntime = outboundRuntime(ctx),
): ServerView {
  const policy = outboundPolicy(row.url, runtime);
  const secretEnv = policy.ok ? policy.secretEnv : null;
  const secretConfigured = policy.ok
    ? secretEnv === null || isUsableSecretValue(ctx.env[secretEnv])
    : false;
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    targetAllowed: policy.ok,
    secretEnv,
    secretConfigured,
    enabled: row.enabled === 1,
    protocolVersion: row.protocol_version,
    serverName: row.server_name,
    lastError: row.last_error,
    lastConnectedAt: row.last_connected_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    tools: tools.map(toolView),
  };
}

async function loadClient(
  ctx: Context,
  owner: string,
  id: string,
): Promise<ClientRow | null> {
  return ctx.db
    .prepare(
      `SELECT id, name, token_prefix, created_at, last_used_at, revoked_at
       FROM assistant_mcp_clients WHERE owner = ? AND id = ?`,
    )
    .bind(owner, id)
    .first<ClientRow>();
}

async function loadServer(
  ctx: Context,
  owner: string,
  id: string,
): Promise<ServerRow | null> {
  return ctx.db
    .prepare(
      `SELECT id, name, url, secret_env, enabled, protocol_version, server_name,
              last_error, last_connected_at, created_at, updated_at
       FROM assistant_mcp_servers WHERE owner = ? AND id = ?`,
    )
    .bind(owner, id)
    .first<ServerRow>();
}

async function loadServerTools(
  ctx: Context,
  owner: string,
  serverId: string,
): Promise<ServerToolRow[]> {
  const result = await ctx.db
    .prepare(
      `SELECT name, title, description, input_schema, read_only, granted, discovered_at
       FROM assistant_mcp_server_tools
       WHERE owner = ? AND server_id = ?
       ORDER BY name`,
    )
    .bind(owner, serverId)
    .all<ServerToolRow>();
  return result.results;
}

async function loadServerView(
  ctx: Context,
  owner: string,
  row: ServerRow,
): Promise<ServerView> {
  return serverView(
    ctx,
    row,
    await loadServerTools(ctx, owner, row.id),
    outboundRuntime(ctx),
  );
}

async function readEmptyBody(ctx: Context): Promise<void> {
  const body = await readJsonObject(ctx.request, 2048);
  if (Object.keys(body).length)
    throw new HttpError(400, "invalid_body", "invalid");
}

export async function listClients(
  ctx: Context,
  owner: string,
): Promise<Response> {
  const clients = await ctx.db
    .prepare(
      `SELECT id, name, token_prefix, created_at, last_used_at, revoked_at
       FROM assistant_mcp_clients WHERE owner = ?
       ORDER BY created_at DESC LIMIT 50`,
    )
    .bind(owner)
    .all<ClientRow>();
  const permissions = await ctx.db
    .prepare(
      `SELECT principal, tool FROM assistant_permissions
       WHERE owner = ? AND revoked_at IS NULL AND principal LIKE 'mcp:%'`,
    )
    .bind(owner)
    .all<{ principal: string; tool: string }>();
  const byPrincipal = new Map<string, string[]>();
  for (const permission of permissions.results) {
    const list = byPrincipal.get(permission.principal) ?? [];
    list.push(permission.tool);
    byPrincipal.set(permission.principal, list);
  }
  return json({
    items: clients.results.map((row) =>
      clientView(row, byPrincipal.get(`mcp:${row.id}`) ?? []),
    ),
  });
}

export async function createClient(
  ctx: Context,
  owner: string,
): Promise<Response> {
  await assertMcpEnabled(ctx, owner);
  const body = await readJsonObject(ctx.request, 4096);
  const extra = onlyKeys(body, ["name"]);
  if (extra.length) throw new HttpError(400, "invalid_body", "invalid");
  const name = validName(body.name, "name");
  const count = await ctx.db
    .prepare(
      "SELECT CAST(COUNT(*) AS INTEGER) AS total FROM assistant_mcp_clients WHERE owner = ? AND revoked_at IS NULL",
    )
    .bind(owner)
    .first<{ total: number }>();
  if ((count?.total ?? 0) >= MAX_ACTIVE_MCP_CLIENTS)
    throw new HttpError(409, "client_limit", "conflict");
  const now = nowSeconds();
  const id = randomId();
  const token = `tbmcp_${randomToken(32)}`;
  const prefix = token.slice(0, 12);
  const hash = await sha256Hex(token);
  const insert = ctx.db
    .prepare(
      `INSERT INTO assistant_mcp_clients
        (owner, id, name, token_prefix, token_hash, created_at, last_used_at, revoked_at)
       VALUES(?, ?, ?, ?, ?, ?, NULL, NULL)`,
    )
    .bind(owner, id, name, prefix, hash, now);
  const log = auditStatement(
    ctx,
    owner,
    {
      action: "mcp.client.create",
      decision: "created",
      actor: owner,
      detail: { clientId: id, name },
    },
    now,
  );
  await ctx.db.batch([insert, log]);
  const view = clientView(
    {
      id,
      name,
      token_prefix: prefix,
      created_at: now,
      last_used_at: null,
      revoked_at: null,
    },
    [],
  );
  return json({ client: view, token }, 201);
}

export async function revokeClient(
  ctx: Context,
  owner: string,
  id: string,
): Promise<Response> {
  if (!ID_PATTERN.test(id)) throw new HttpError(404, "not_found", "not_found");
  await readEmptyBody(ctx);
  const row = await loadClient(ctx, owner, id);
  if (!row) throw new HttpError(404, "not_found", "not_found");
  if (row.revoked_at !== null) return json({ client: clientView(row, []) });
  const now = nowSeconds();
  const transition = ctx.db
    .prepare(
      "UPDATE assistant_mcp_clients SET revoked_at = ? WHERE owner = ? AND id = ? AND revoked_at IS NULL",
    )
    .bind(now, owner, id);
  const permissions = ctx.db
    .prepare(
      "UPDATE assistant_permissions SET revoked_at = ? WHERE owner = ? AND principal = ? AND revoked_at IS NULL",
    )
    .bind(now, owner, `mcp:${id}`);
  const log = auditStatement(
    ctx,
    owner,
    {
      action: "mcp.client.revoke",
      decision: "revoked",
      actor: owner,
      detail: { clientId: id, name: row.name },
    },
    now,
  );
  await ctx.db.batch([transition, permissions, log]);
  return json({
    client: clientView({ ...row, revoked_at: now }, []),
  });
}

export async function listServers(
  ctx: Context,
  owner: string,
): Promise<Response> {
  const runtime = outboundRuntime(ctx);
  const servers = await ctx.db
    .prepare(
      `SELECT id, name, url, secret_env, enabled, protocol_version, server_name,
              last_error, last_connected_at, created_at, updated_at
       FROM assistant_mcp_servers WHERE owner = ?
       ORDER BY created_at DESC LIMIT 20`,
    )
    .bind(owner)
    .all<ServerRow>();
  const tools = await ctx.db
    .prepare(
      `SELECT server_id, name, title, description, input_schema, read_only, granted, discovered_at
       FROM assistant_mcp_server_tools WHERE owner = ?
       ORDER BY server_id, name`,
    )
    .bind(owner)
    .all<ServerToolRow>();
  const byServer = new Map<string, ServerToolRow[]>();
  for (const tool of tools.results) {
    if (!tool.server_id) continue;
    const list = byServer.get(tool.server_id) ?? [];
    list.push(tool);
    byServer.set(tool.server_id, list);
  }
  return json({
    items: servers.results.map((row) =>
      serverView(ctx, row, byServer.get(row.id) ?? [], runtime),
    ),
    outbound: {
      configured: runtime.hosts.length > 0,
      allowedHosts: runtime.hosts,
      targets: outboundTargetViews(ctx.env, runtime.hosts),
    },
  });
}

export async function createServer(
  ctx: Context,
  owner: string,
): Promise<Response> {
  await assertMcpEnabled(ctx, owner);
  const runtime = outboundRuntime(ctx);
  const body = await readJsonObject(ctx.request, 8192);
  const extra = onlyKeys(body, ["name", "url"]);
  if (extra.length) throw new HttpError(400, "invalid_body", "invalid");
  const name = validName(body.name, "name");
  const urlCheck = validateOutboundUrl(body.url, runtime.hosts);
  if (!urlCheck.ok) {
    if (urlCheck.reason === "invalid_url")
      throw new HttpError(400, "invalid_url", "invalid");
    throw new HttpError(403, urlCheck.reason, "forbidden");
  }
  // Secret ausschließlich serverseitig über die exakte Ziel-URL zuordnen.
  const secretEnv = runtime.targets.get(urlCheck.url) ?? null;
  const count = await ctx.db
    .prepare(
      "SELECT CAST(COUNT(*) AS INTEGER) AS total FROM assistant_mcp_servers WHERE owner = ?",
    )
    .bind(owner)
    .first<{ total: number }>();
  if ((count?.total ?? 0) >= MAX_OUTBOUND_SERVERS)
    throw new HttpError(409, "server_limit", "conflict");
  const now = nowSeconds();
  const id = randomId();
  const insert = ctx.db
    .prepare(
      `INSERT INTO assistant_mcp_servers
        (owner, id, name, url, secret_env, enabled, protocol_version, server_name,
         last_error, last_connected_at, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, 1, NULL, NULL, NULL, NULL, ?, ?)`,
    )
    .bind(owner, id, name, urlCheck.url, secretEnv, now, now);
  const log = auditStatement(
    ctx,
    owner,
    {
      action: "mcp.server.create",
      decision: "created",
      actor: owner,
      detail: {
        serverId: id,
        host: urlCheck.host,
        auth: secretEnv ? "target_mapped_secret" : "none",
      },
    },
    now,
  );
  await ctx.db.batch([insert, log]);
  return json(
    {
      server: serverView(
        ctx,
        {
          id,
          name,
          url: urlCheck.url,
          secret_env: secretEnv,
          enabled: 1,
          protocol_version: null,
          server_name: null,
          last_error: null,
          last_connected_at: null,
          created_at: now,
          updated_at: now,
        },
        [],
      ),
    },
    201,
  );
}

export async function toggleServer(
  ctx: Context,
  owner: string,
  id: string,
): Promise<Response> {
  if (!ID_PATTERN.test(id)) throw new HttpError(404, "not_found", "not_found");
  const body = await readJsonObject(ctx.request, 2048);
  const extra = onlyKeys(body, ["enabled"]);
  if (extra.length || typeof body.enabled !== "boolean")
    throw new HttpError(400, "invalid_body", "invalid");
  const row = await loadServer(ctx, owner, id);
  if (!row) throw new HttpError(404, "not_found", "not_found");
  if (body.enabled) await assertMcpEnabled(ctx, owner);
  const now = nowSeconds();
  const update = ctx.db
    .prepare(
      "UPDATE assistant_mcp_servers SET enabled = ?, updated_at = ? WHERE owner = ? AND id = ?",
    )
    .bind(body.enabled ? 1 : 0, now, owner, id);
  const log = auditStatement(
    ctx,
    owner,
    {
      action: "mcp.server.toggle",
      decision: body.enabled ? "enabled" : "disabled",
      actor: owner,
      detail: { serverId: id, host: hostOf(row.url) },
    },
    now,
  );
  await ctx.db.batch([update, log]);
  return json({
    server: await loadServerView(ctx, owner, {
      ...row,
      enabled: body.enabled ? 1 : 0,
      updated_at: now,
    }),
  });
}

export async function discoverServer(
  ctx: Context,
  owner: string,
  id: string,
): Promise<Response> {
  if (!ID_PATTERN.test(id)) throw new HttpError(404, "not_found", "not_found");
  await readEmptyBody(ctx);
  await assertMcpEnabled(ctx, owner);
  const row = await loadServer(ctx, owner, id);
  if (!row) throw new HttpError(404, "not_found", "not_found");
  if (row.enabled !== 1)
    throw new HttpError(409, "server_disabled", "conflict");
  const now = nowSeconds();
  const target = resolveOutboundTarget(ctx, row);
  let discovered;
  try {
    discovered = await discoverOutboundTools({
      url: target.url,
      ...(target.secret ? { secret: target.secret } : {}),
    });
  } catch (error) {
    const outboundError =
      error instanceof McpOutboundError
        ? error
        : new McpOutboundError("network", "Verbindung fehlgeschlagen");
    const message = outboundError.message.slice(0, 200);
    await ctx.db
      .prepare(
        "UPDATE assistant_mcp_servers SET last_error = ?, updated_at = ? WHERE owner = ? AND id = ?",
      )
      .bind(message, now, owner, id)
      .run()
      .catch(() => undefined);
    await safeAudit(
      ctx,
      owner,
      {
        action: "mcp.server.discover",
        decision: "error",
        actor: owner,
        detail: { serverId: id, code: outboundError.code, error: message },
      },
      now,
    );
    throw new HttpError(502, "mcp_upstream", "unavailable");
  }

  const existingRows = await loadServerTools(ctx, owner, id);
  const existingNames = new Set(existingRows.map((tool) => tool.name));
  const discoveredNames = new Set(discovered.tools.map((tool) => tool.name));
  const statements = [];
  for (const tool of discovered.tools) {
    statements.push(
      ctx.db
        .prepare(
          `INSERT INTO assistant_mcp_server_tools
            (owner, server_id, name, title, description, input_schema, read_only, granted, discovered_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, 0, ?)
           ON CONFLICT(owner, server_id, name) DO UPDATE SET
             title = excluded.title,
             description = excluded.description,
             input_schema = excluded.input_schema,
             read_only = excluded.read_only,
             granted = CASE WHEN excluded.read_only = 1 AND granted = 1
                            THEN 1 ELSE 0 END,
             discovered_at = excluded.discovered_at`,
        )
        .bind(
          owner,
          id,
          tool.name,
          tool.title,
          tool.description,
          JSON.stringify(tool.inputSchema),
          tool.readOnly ? 1 : 0,
          now,
        ),
    );
  }
  const obsolete = [...existingNames].filter(
    (name) => !discoveredNames.has(name),
  );
  if (obsolete.length) {
    statements.push(
      ctx.db
        .prepare(
          `DELETE FROM assistant_mcp_server_tools
           WHERE owner = ? AND server_id = ? AND name IN (${obsolete
             .map(() => "?")
             .join(",")})`,
        )
        .bind(owner, id, ...obsolete),
    );
  }
  const readOnlyCount = discovered.tools.filter((tool) => tool.readOnly).length;
  statements.push(
    ctx.db
      .prepare(
        `UPDATE assistant_mcp_servers
         SET secret_env = ?, protocol_version = ?, server_name = ?, last_error = NULL,
             last_connected_at = ?, updated_at = ?
         WHERE owner = ? AND id = ?`,
      )
      .bind(
        target.secretEnv,
        discovered.session.protocolVersion,
        discovered.session.serverName,
        now,
        now,
        owner,
        id,
      ),
  );
  statements.push(
    auditStatement(
      ctx,
      owner,
      {
        action: "mcp.server.discover",
        decision: "success",
        actor: owner,
        detail: {
          serverId: id,
          host: target.host,
          toolCount: discovered.tools.length,
          readOnlyCount,
        },
      },
      now,
    ),
  );
  await ctx.db.batch(statements);
  const updated = await loadServer(ctx, owner, id);
  if (!updated) throw new HttpError(404, "not_found", "not_found");
  return json({ server: await loadServerView(ctx, owner, updated) });
}

export async function setServerToolPermission(
  ctx: Context,
  owner: string,
  id: string,
): Promise<Response> {
  if (!ID_PATTERN.test(id)) throw new HttpError(404, "not_found", "not_found");
  const body = await readJsonObject(ctx.request, 4096);
  const extra = onlyKeys(body, ["tool", "grant"]);
  if (
    extra.length ||
    typeof body.tool !== "string" ||
    !TOOL_NAME_PATTERN.test(body.tool) ||
    typeof body.grant !== "boolean"
  )
    throw new HttpError(400, "invalid_body", "invalid");
  const row = await loadServer(ctx, owner, id);
  if (!row) throw new HttpError(404, "not_found", "not_found");
  const tool = await ctx.db
    .prepare(
      `SELECT name, title, description, input_schema, read_only, granted, discovered_at
       FROM assistant_mcp_server_tools
       WHERE owner = ? AND server_id = ? AND name = ?`,
    )
    .bind(owner, id, body.tool)
    .first<ServerToolRow>();
  if (!tool) throw new HttpError(404, "tool_not_found", "not_found");
  const now = nowSeconds();
  if (body.grant && tool.read_only !== 1) {
    await safeAudit(
      ctx,
      owner,
      {
        action: "mcp.server.permission",
        decision: "denied",
        actor: owner,
        tool: tool.name,
        detail: { serverId: id, reason: "tool_not_read_only" },
      },
      now,
    );
    throw new HttpError(403, "tool_not_read_only", "forbidden");
  }
  if (body.grant) await assertMcpEnabled(ctx, owner);
  const update = ctx.db
    .prepare(
      `UPDATE assistant_mcp_server_tools SET granted = ?
       WHERE owner = ? AND server_id = ? AND name = ?`,
    )
    .bind(body.grant ? 1 : 0, owner, id, tool.name);
  const log = auditStatement(
    ctx,
    owner,
    {
      action: "mcp.server.permission",
      decision: body.grant ? "granted" : "revoked",
      actor: owner,
      tool: tool.name,
      detail: { serverId: id, server: row.name, host: hostOf(row.url) },
    },
    now,
  );
  await ctx.db.batch([update, log]);
  return json({
    tool: { ...toolView(tool), granted: body.grant },
  });
}

export async function callServerTool(
  ctx: Context,
  owner: string,
  id: string,
): Promise<Response> {
  if (!ID_PATTERN.test(id)) throw new HttpError(404, "not_found", "not_found");
  const cfg = readConfig(ctx.env);
  const body = await readJsonObject(ctx.request, 16384);
  const extra = onlyKeys(body, ["tool", "arguments"]);
  if (
    extra.length ||
    typeof body.tool !== "string" ||
    !TOOL_NAME_PATTERN.test(body.tool)
  )
    throw new HttpError(400, "invalid_body", "invalid");
  const args = body.arguments === undefined ? {} : body.arguments;
  if (!isRecord(args)) throw new HttpError(400, "invalid_arguments", "invalid");
  if (utf8Length(JSON.stringify(args)) > 8192)
    throw new HttpError(413, "arguments_too_large", "invalid");
  const now = nowSeconds();
  await assertMcpEnabled(ctx, owner);
  const row = await loadServer(ctx, owner, id);
  if (!row) throw new HttpError(404, "not_found", "not_found");
  if (row.enabled !== 1)
    throw new HttpError(409, "server_disabled", "conflict");
  const tool = await ctx.db
    .prepare(
      `SELECT name, title, description, input_schema, read_only, granted, discovered_at
       FROM assistant_mcp_server_tools
       WHERE owner = ? AND server_id = ? AND name = ?`,
    )
    .bind(owner, id, body.tool)
    .first<ServerToolRow>();
  if (!tool) throw new HttpError(404, "tool_not_found", "not_found");
  if (tool.read_only !== 1) {
    await safeAudit(
      ctx,
      owner,
      {
        action: "mcp.server.tool.call",
        decision: "denied",
        actor: owner,
        tool: tool.name,
        detail: { serverId: id, reason: "tool_not_read_only" },
      },
      now,
    );
    throw new HttpError(403, "tool_not_read_only", "forbidden");
  }
  if (tool.granted !== 1) {
    await safeAudit(
      ctx,
      owner,
      {
        action: "mcp.server.tool.call",
        decision: "denied",
        actor: owner,
        tool: tool.name,
        detail: { serverId: id, reason: "permission_required" },
      },
      now,
    );
    throw new HttpError(403, "permission_required", "forbidden");
  }
  const target = resolveOutboundTarget(ctx, row);
  const reservation = await reserveQuota(
    ctx,
    owner,
    "mcp",
    cfg.mcpDailyLimit,
    now,
  );
  if (!reservation.ok) {
    await safeAudit(
      ctx,
      owner,
      {
        action: "mcp.server.tool.call",
        decision: "denied",
        actor: owner,
        tool: tool.name,
        detail: { serverId: id, reason: "quota_exhausted" },
      },
      now,
    );
    throw new HttpError(429, "quota_exhausted", "rate_limit", {
      limit: reservation.limit,
      used: reservation.used,
      remaining: 0,
    });
  }
  try {
    const result = await callOutboundTool(
      { url: target.url, ...(target.secret ? { secret: target.secret } : {}) },
      tool.name,
      args,
    );
    await ctx.db
      .prepare(
        "UPDATE assistant_mcp_servers SET secret_env = ?, last_error = NULL, updated_at = ? WHERE owner = ? AND id = ?",
      )
      .bind(target.secretEnv, now, owner, id)
      .run()
      .catch(() => undefined);
    await safeAudit(
      ctx,
      owner,
      {
        action: "mcp.server.tool.call",
        decision: result.isError ? "tool_error" : "success",
        actor: owner,
        tool: tool.name,
        detail: {
          serverId: id,
          host: target.host,
          used: reservation.used,
          limit: reservation.limit,
        },
      },
      now,
    );
    return json({ serverId: id, tool: tool.name, result });
  } catch (error) {
    const outboundError =
      error instanceof McpOutboundError
        ? error
        : new McpOutboundError("network", "Verbindung fehlgeschlagen");
    await ctx.db
      .prepare(
        "UPDATE assistant_mcp_servers SET last_error = ?, updated_at = ? WHERE owner = ? AND id = ?",
      )
      .bind(outboundError.message.slice(0, 200), now, owner, id)
      .run()
      .catch(() => undefined);
    await safeAudit(
      ctx,
      owner,
      {
        action: "mcp.server.tool.call",
        decision: "error",
        actor: owner,
        tool: tool.name,
        detail: {
          serverId: id,
          code: outboundError.code,
          error: outboundError.message.slice(0, 120),
        },
      },
      now,
    );
    throw new HttpError(502, "mcp_upstream", "unavailable");
  }
}

export async function removeServer(
  ctx: Context,
  owner: string,
  id: string,
): Promise<Response> {
  if (!ID_PATTERN.test(id)) throw new HttpError(404, "not_found", "not_found");
  await readEmptyBody(ctx);
  const row = await loadServer(ctx, owner, id);
  if (!row) throw new HttpError(404, "not_found", "not_found");
  const now = nowSeconds();
  const deleteTools = ctx.db
    .prepare(
      "DELETE FROM assistant_mcp_server_tools WHERE owner = ? AND server_id = ?",
    )
    .bind(owner, id);
  const deleteServer = ctx.db
    .prepare("DELETE FROM assistant_mcp_servers WHERE owner = ? AND id = ?")
    .bind(owner, id);
  const log = auditStatement(
    ctx,
    owner,
    {
      action: "mcp.server.remove",
      decision: "removed",
      actor: owner,
      detail: { serverId: id, host: hostOf(row.url) },
    },
    now,
  );
  await ctx.db.batch([deleteTools, deleteServer, log]);
  return json({ removed: true });
}
