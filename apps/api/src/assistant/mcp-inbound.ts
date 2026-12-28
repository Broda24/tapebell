import type { Context } from "../context";
import {
  ASSISTANT_VERSION,
  createApproval,
  hasPermission,
  loadSettings,
  MAX_MCP_BODY_BYTES,
  MAX_MCP_TOOL_RESULT_BYTES,
  nowSeconds,
  readConfig,
  reserveQuota,
  sha256Hex,
  utcDay,
  writeAudit,
  type AuditEntry,
  type Config,
} from "./core";
import {
  fail,
  hasJsonContentType,
  HttpError,
  isRecord,
  json,
  parseJson,
  readLimitedText,
  utf8Length,
} from "./http";
import {
  MCP_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "./mcp-protocol";
import {
  executeReadTool,
  getTool,
  isOpenWorldTool,
  TOOL_DEFINITIONS,
  validateToolArguments,
} from "./tools";

type RpcId = string | number;

interface McpClientRow {
  id: string;
  name: string;
  revoked_at: number | null;
}

const ACCEPTED_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

function rpcError(
  id: RpcId | null,
  code: number,
  message: string,
  data?: Record<string, unknown>,
  status = 200,
): Response {
  return json(
    {
      jsonrpc: "2.0",
      id,
      error: { code, message, ...(data ? { data } : {}) },
    },
    status,
  );
}

function rpcResult(id: RpcId, result: unknown): Response {
  return json({ jsonrpc: "2.0", id, result });
}

async function authenticateClient(
  ctx: Context,
  owner: string,
  now: number,
): Promise<McpClientRow | null> {
  const header = ctx.request.headers.get("Authorization");
  if (!header) return null;
  const match = /^Bearer ([A-Za-z0-9._~-]{20,512})$/i.exec(header.trim());
  if (!match) return null;
  const hash = await sha256Hex(match[1]);
  const row = await ctx.db
    .prepare(
      "SELECT id, name, revoked_at FROM assistant_mcp_clients WHERE owner = ? AND token_hash = ?",
    )
    .bind(owner, hash)
    .first<McpClientRow>();
  if (!row || row.revoked_at !== null) return null;
  await ctx.db
    .prepare(
      `UPDATE assistant_mcp_clients SET last_used_at = ?
       WHERE owner = ? AND id = ? AND (last_used_at IS NULL OR last_used_at < ?)`,
    )
    .bind(now, owner, row.id, now - 60)
    .run()
    .catch(() => undefined);
  return row;
}

async function safeAudit(
  ctx: Context,
  owner: string,
  entry: AuditEntry,
  now: number,
): Promise<void> {
  await writeAudit(ctx, owner, entry, now).catch(() => undefined);
}

function toolResult(
  data: Record<string, unknown>,
  isError: boolean,
): Record<string, unknown> {
  const text = JSON.stringify(data);
  if (utf8Length(text) > MAX_MCP_TOOL_RESULT_BYTES) {
    const fallback = {
      error: "result_too_large",
      message: "Das Werkzeugergebnis überschreitet das Größenlimit.",
    };
    return {
      content: [{ type: "text", text: JSON.stringify(fallback) }],
      structuredContent: fallback,
      isError: true,
    };
  }
  return {
    content: [{ type: "text", text }],
    structuredContent: data,
    isError,
  };
}

function instructions(): string {
  return [
    "TAPEBELL MCP-Server, ausschließlich Paper Trading.",
    "Es sind nur ausdrücklich freigegebene Werkzeuge sichtbar und aufrufbar.",
    "Lesende Werkzeuge liefern Daten oder einen klaren Fehler; fehlende Daten werden nicht erfunden.",
    "paper_order.draft erzeugt ausschließlich einen unverbindlichen Freigabevorschlag in TAPEBELL D16 und führt niemals eine Order oder Simulation aus.",
    "Kein Live-Trading, kein Brokerzugriff, keine automatische Orderausführung.",
  ].join(" ");
}

async function callTool(
  ctx: Context,
  owner: string,
  client: McpClientRow,
  cfg: Config,
  id: RpcId,
  params: unknown,
  now: number,
): Promise<Response> {
  if (!isRecord(params) || typeof params.name !== "string")
    return rpcError(id, -32602, "Ungültige Werkzeugparameter.");
  const tool = getTool(params.name);
  if (!tool) return rpcError(id, -32602, "Unbekanntes Werkzeug.");
  let rawArgs: unknown = params.arguments ?? {};
  if (rawArgs === undefined || rawArgs === null) rawArgs = {};
  if (!isRecord(rawArgs))
    return rpcError(id, -32602, "arguments muss ein JSON-Objekt sein.");
  const principal = `mcp:${client.id}`;
  const allowed = await hasPermission(ctx, owner, principal, tool.name);
  if (!allowed) {
    await safeAudit(
      ctx,
      owner,
      {
        action: "mcp.tool.call",
        decision: "denied",
        actor: principal,
        tool: tool.name,
        detail: { clientId: client.id, reason: "permission_required" },
      },
      now,
    );
    return rpcError(id, -32003, "Werkzeug nicht freigegeben.", {
      code: "permission_required",
    });
  }
  const validation = validateToolArguments(tool.name, rawArgs);
  if (!validation.ok) {
    await safeAudit(
      ctx,
      owner,
      {
        action: "mcp.tool.call",
        decision: "denied",
        actor: principal,
        tool: tool.name,
        detail: { clientId: client.id, reason: "invalid_parameters" },
      },
      now,
    );
    return rpcError(id, -32602, "Ungültige Werkzeugargumente.", {
      code: "invalid_parameters",
      issues: validation.issues.slice(0, 5),
    });
  }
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
        action: "mcp.tool.call",
        decision: "denied",
        actor: principal,
        tool: tool.name,
        detail: { clientId: client.id, reason: "quota_exhausted" },
      },
      now,
    );
    return rpcError(id, -32002, "Tageskontingent erschöpft.", {
      code: "quota_exhausted",
      limit: reservation.limit,
      used: reservation.used,
      remaining: 0,
    });
  }
  if (tool.access === "draft") {
    const created = await createApproval(
      ctx,
      owner,
      tool.name,
      validation.value,
      principal,
      `MCP-Client ${client.name}`,
      cfg,
      now,
    );
    const structured: Record<string, unknown> = {
      status: "approval_required",
      message:
        "Freigabe in TAPEBELL D16 erforderlich. Es wurde keine Order ausgeführt.",
      approval: {
        id: created.id,
        tool: created.tool,
        revision: created.revision,
        status: created.status,
        expiresAt: created.expiresAt,
        parametersHash: created.parametersHash,
        parameters: created.parameters,
      },
    };
    return rpcResult(id, toolResult(structured, false));
  }
  const execution = await executeReadTool(
    ctx,
    owner,
    tool.name,
    validation.value,
    now,
  );
  if (execution.ok) {
    await safeAudit(
      ctx,
      owner,
      {
        action: "mcp.tool.call",
        decision: "success",
        actor: principal,
        tool: tool.name,
        detail: {
          clientId: client.id,
          day: utcDay(now),
          used: reservation.used,
          limit: reservation.limit,
        },
      },
      now,
    );
    return rpcResult(id, toolResult(execution.data, false));
  }
  await safeAudit(
    ctx,
    owner,
    {
      action: "mcp.tool.call",
      decision: "error",
      actor: principal,
      tool: tool.name,
      detail: {
        clientId: client.id,
        reason: execution.code,
        day: utcDay(now),
      },
    },
    now,
  );
  return rpcResult(
    id,
    toolResult({ error: execution.code, message: execution.message }, true),
  );
}

async function dispatchRpc(
  ctx: Context,
  owner: string,
  client: McpClientRow,
  cfg: Config,
  id: RpcId,
  method: string,
  params: unknown,
  now: number,
): Promise<Response> {
  if (method === "initialize") {
    if (params !== undefined && !isRecord(params))
      return rpcError(id, -32602, "Ungültige Initialisierungsparameter.");
    const requested =
      isRecord(params) && typeof params.protocolVersion === "string"
        ? params.protocolVersion
        : null;
    const negotiated =
      SUPPORTED_PROTOCOL_VERSIONS.find((version) => version === requested) ??
      MCP_PROTOCOL_VERSION;
    return rpcResult(id, {
      protocolVersion: negotiated,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "tapebell-assistant", version: ASSISTANT_VERSION },
      instructions: instructions(),
    });
  }
  if (method === "ping") return rpcResult(id, {});
  if (method === "tools/list") {
    if (params !== undefined && !isRecord(params))
      return rpcError(id, -32602, "Ungültige Parameter.");
    if (
      isRecord(params) &&
      params.cursor !== undefined &&
      params.cursor !== null &&
      params.cursor !== ""
    )
      return rpcError(id, -32602, "Cursor wird nicht unterstützt.");
    const principal = `mcp:${client.id}`;
    const rows = await ctx.db
      .prepare(
        `SELECT tool FROM assistant_permissions
         WHERE owner = ? AND principal = ? AND revoked_at IS NULL`,
      )
      .bind(owner, principal)
      .all<{ tool: string }>();
    const granted = new Set(rows.results.map((row) => row.tool));
    const tools = TOOL_DEFINITIONS.filter((tool) => granted.has(tool.name)).map(
      (tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: {
          readOnlyHint: tool.access === "read",
          destructiveHint: false,
          idempotentHint: tool.access === "read",
          openWorldHint: isOpenWorldTool(tool.name),
        },
      }),
    );
    return rpcResult(id, { tools });
  }
  if (method === "tools/call")
    return callTool(ctx, owner, client, cfg, id, params, now);
  return rpcError(id, -32601, "Methode nicht gefunden.");
}

export async function handleMcpEndpoint(
  ctx: Context,
  owner: string,
): Promise<Response> {
  const origin = ctx.request.headers.get("Origin");
  if (origin !== null && origin !== ctx.url.origin)
    return fail(403, "forbidden", "origin_not_allowed");
  const now = nowSeconds();
  const cfg = readConfig(ctx.env);
  const client = await authenticateClient(ctx, owner, now);
  if (!client)
    return fail(401, "unauthorized", "invalid_token", undefined, {
      "WWW-Authenticate": 'Bearer realm="tapebell-mcp"',
    });
  const settings = await loadSettings(ctx, owner);
  if (!settings.mcpEnabled) return fail(403, "forbidden", "mcp_disabled");
  const method = ctx.request.method.toUpperCase();
  if (method !== "POST")
    return fail(405, "invalid", "method_not_allowed", undefined, {
      Allow: "POST",
    });
  if (!hasJsonContentType(ctx.request))
    return fail(415, "invalid", "unsupported_media_type");
  const accept = (ctx.request.headers.get("Accept") ?? "").toLowerCase();
  if (
    !accept.includes("application/json") ||
    !accept.includes("text/event-stream")
  )
    return rpcError(
      null,
      -32600,
      "Accept muss application/json und text/event-stream enthalten.",
      undefined,
      406,
    );

  let text: string;
  try {
    text = await readLimitedText(ctx.request, MAX_MCP_BODY_BYTES);
  } catch (error) {
    if (error instanceof HttpError)
      return fail(error.status, error.error, error.code);
    throw error;
  }
  if (!text.trim())
    return rpcError(null, -32700, "Ungültiges JSON.", undefined, 400);
  let parsed: unknown;
  try {
    parsed = parseJson(text);
  } catch {
    return rpcError(null, -32700, "Ungültiges JSON.", undefined, 400);
  }
  if (
    !isRecord(parsed) ||
    parsed.jsonrpc !== "2.0" ||
    typeof parsed.method !== "string" ||
    !parsed.method
  )
    return rpcError(
      null,
      -32600,
      "Ungültige JSON-RPC-Anfrage.",
      undefined,
      400,
    );

  const rawId = parsed.id;
  const hasId = Object.prototype.hasOwnProperty.call(parsed, "id");
  let id: RpcId | null = null;
  if (hasId) {
    if (
      (typeof rawId !== "string" && typeof rawId !== "number") ||
      (typeof rawId === "number" && !Number.isFinite(rawId))
    )
      return rpcError(null, -32600, "Ungültige Anfrage-ID.", undefined, 400);
    id = rawId;
  }

  const protocolHeader = ctx.request.headers.get("MCP-Protocol-Version");
  if (
    protocolHeader !== null &&
    !SUPPORTED_PROTOCOL_VERSIONS.some((version) => version === protocolHeader)
  )
    return rpcError(
      id,
      -32600,
      "Nicht unterstützte MCP-Protokollversion.",
      undefined,
      400,
    );

  if (!hasId) {
    // Benachrichtigungen werden angenommen, aber nicht beantwortet.
    return new Response(null, { status: 202, headers: ACCEPTED_HEADERS });
  }
  if (id === null)
    return rpcError(null, -32600, "Ungültige Anfrage-ID.", undefined, 400);
  return dispatchRpc(
    ctx,
    owner,
    client,
    cfg,
    id,
    parsed.method,
    parsed.params,
    now,
  );
}
