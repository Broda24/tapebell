import type { Context } from "../context";
import { handleChat } from "./ai";
import {
  consumeApproval,
  decideApproval,
  editApproval,
  listApprovals,
  listAudit,
  listPermissions,
  setPermission,
} from "./approvals";
import {
  activePermissions,
  auditStatement,
  getUsage,
  isAiConfigured,
  loadSettings,
  MAX_CONTEXT_BARS,
  MAX_PROMPT_CHARS,
  nowSeconds,
  readConfig,
  type Settings,
} from "./core";
import { fail, HttpError, json, onlyKeys, readJsonObject } from "./http";
import { handleMcpEndpoint } from "./mcp-inbound";
import { MCP_PROTOCOL_VERSION, outboundTargetViews } from "./mcp-protocol";
import {
  callServerTool,
  createClient,
  createServer,
  discoverServer,
  listClients,
  listServers,
  removeServer,
  revokeClient,
  setServerToolPermission,
  toggleServer,
} from "./mcp-routes";
import {
  getProvider,
  resolveAssistantProvider,
  updateProvider,
  withProviderConfig,
} from "./provider";
import { publicToolInfo, TOOL_DEFINITIONS } from "./tools";

function normalizePath(pathname: string): string {
  let path = pathname;
  while (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path;
}

async function getStatus(ctx: Context, owner: string): Promise<Response> {
  const baseCfg = readConfig(ctx.env);
  const provider = await resolveAssistantProvider(ctx, owner);
  const cfg = withProviderConfig(baseCfg, provider);
  const now = nowSeconds();
  const settings = await loadSettings(ctx, owner);
  const usage = await getUsage(ctx, owner, now);
  const permissions = await activePermissions(ctx, owner);
  return json({
    settings,
    ai: {
      available: isAiConfigured(cfg),
      model: cfg.aiModel,
      dailyLimit: cfg.aiDailyLimit,
      used: usage.ai,
      remaining: Math.max(0, cfg.aiDailyLimit - usage.ai),
      maxPromptChars: MAX_PROMPT_CHARS,
      maxBars: MAX_CONTEXT_BARS,
      maxTokens: cfg.aiMaxTokens,
    },
    mcp: {
      enabled: settings.mcpEnabled,
      endpoint: "/api/assistant/mcp",
      protocolVersion: MCP_PROTOCOL_VERSION,
      dailyLimit: cfg.mcpDailyLimit,
      used: usage.mcp,
      remaining: Math.max(0, cfg.mcpDailyLimit - usage.mcp),
      outbound: {
        configured: cfg.outboundHosts.length > 0,
        allowedHosts: cfg.outboundHosts,
        targets: outboundTargetViews(ctx.env, cfg.outboundHosts),
      },
    },
    tools: TOOL_DEFINITIONS.map(publicToolInfo),
    permissions,
    now,
  });
}

async function updateSettings(ctx: Context, owner: string): Promise<Response> {
  const body = await readJsonObject(ctx.request, 4096);
  const extra = onlyKeys(body, ["aiEnabled", "mcpEnabled"]);
  if (extra.length) throw new HttpError(400, "invalid_body", "invalid");
  const hasAi = Object.prototype.hasOwnProperty.call(body, "aiEnabled");
  const hasMcp = Object.prototype.hasOwnProperty.call(body, "mcpEnabled");
  if (!hasAi && !hasMcp) throw new HttpError(400, "no_settings", "invalid");
  if (hasAi && typeof body.aiEnabled !== "boolean")
    throw new HttpError(400, "invalid_ai_enabled", "invalid");
  if (hasMcp && typeof body.mcpEnabled !== "boolean")
    throw new HttpError(400, "invalid_mcp_enabled", "invalid");
  const current = await loadSettings(ctx, owner);
  const next: Settings = {
    aiEnabled: hasAi ? body.aiEnabled === true : current.aiEnabled,
    mcpEnabled: hasMcp ? body.mcpEnabled === true : current.mcpEnabled,
  };
  const now = nowSeconds();
  const upsert = ctx.db
    .prepare(
      `INSERT INTO assistant_settings(owner, ai_enabled, mcp_enabled, updated_at)
       VALUES(?, ?, ?, ?)
       ON CONFLICT(owner) DO UPDATE SET
         ai_enabled = excluded.ai_enabled,
         mcp_enabled = excluded.mcp_enabled,
         updated_at = excluded.updated_at`,
    )
    .bind(owner, next.aiEnabled ? 1 : 0, next.mcpEnabled ? 1 : 0, now);
  const changed = [hasAi ? "aiEnabled" : "", hasMcp ? "mcpEnabled" : ""]
    .filter(Boolean)
    .join(",");
  let decision = "updated";
  if (hasAi && !hasMcp) decision = next.aiEnabled ? "enabled" : "disabled";
  else if (hasMcp && !hasAi)
    decision = next.mcpEnabled ? "enabled" : "disabled";
  const log = auditStatement(
    ctx,
    owner,
    {
      action: "settings.update",
      decision,
      actor: owner,
      detail: {
        aiEnabled: next.aiEnabled,
        mcpEnabled: next.mcpEnabled,
        changed,
      },
    },
    now,
  );
  await ctx.db.batch([upsert, log]);
  return json({ settings: next });
}

export async function handle(ctx: Context): Promise<Response> {
  try {
    if (!ctx || !ctx.db || !ctx.url || !ctx.request)
      return fail(503, "unavailable");
    if (
      typeof ctx.owner !== "string" ||
      ctx.owner.length === 0 ||
      ctx.owner.length > 256
    )
      return fail(503, "unavailable");
    const owner = ctx.owner;
    const path = normalizePath(ctx.url.pathname);
    if (!path.startsWith("/api/assistant")) return fail(404, "not_found");
    const route = path.slice("/api/assistant".length) || "/";
    if (route === "/mcp") return await handleMcpEndpoint(ctx, owner);

    const method = ctx.request.method.toUpperCase();
    if (method !== "GET" && method !== "POST")
      return fail(405, "invalid", "method_not_allowed", undefined, {
        Allow: "GET, POST",
      });

    if (method === "GET") {
      if (route === "/status") return await getStatus(ctx, owner);
      if (route === "/provider") return await getProvider(ctx, owner);
      if (route === "/approvals")
        return await listApprovals(ctx, owner, ctx.url);
      if (route === "/permissions") return await listPermissions(ctx, owner);
      if (route === "/audit") return await listAudit(ctx, owner, ctx.url);
      if (route === "/mcp/clients") return await listClients(ctx, owner);
      if (route === "/mcp/servers") return await listServers(ctx, owner);
      return fail(404, "not_found");
    }

    if (route === "/settings") return await updateSettings(ctx, owner);
    if (route === "/provider") return await updateProvider(ctx, owner);
    if (route === "/chat") return await handleChat(ctx, owner);
    if (route === "/permissions") return await setPermission(ctx, owner);
    if (route === "/mcp/clients") return await createClient(ctx, owner);
    if (route === "/mcp/servers") return await createServer(ctx, owner);

    const approvalRoute =
      /^\/approvals\/([A-Za-z0-9_-]{1,64})\/(decision|edit|consume)$/.exec(
        route,
      );
    if (approvalRoute) {
      const id = approvalRoute[1];
      const action = approvalRoute[2];
      if (action === "decision") return await decideApproval(ctx, owner, id);
      if (action === "edit") return await editApproval(ctx, owner, id);
      return await consumeApproval(ctx, owner, id);
    }
    const revokeRoute = /^\/mcp\/clients\/([A-Za-z0-9_-]{1,64})\/revoke$/.exec(
      route,
    );
    if (revokeRoute) return await revokeClient(ctx, owner, revokeRoute[1]);

    const serverRoute =
      /^\/mcp\/servers\/([A-Za-z0-9_-]{1,64})\/(toggle|discover|permission|call|remove)$/.exec(
        route,
      );
    if (serverRoute) {
      const id = serverRoute[1];
      switch (serverRoute[2]) {
        case "toggle":
          return await toggleServer(ctx, owner, id);
        case "discover":
          return await discoverServer(ctx, owner, id);
        case "permission":
          return await setServerToolPermission(ctx, owner, id);
        case "call":
          return await callServerTool(ctx, owner, id);
        case "remove":
          return await removeServer(ctx, owner, id);
      }
    }
    return fail(404, "not_found");
  } catch (error) {
    if (error instanceof HttpError)
      return fail(
        error.status,
        error.error,
        error.code,
        error.extra,
        error.headers,
      );
    return fail(503, "unavailable");
  }
}
