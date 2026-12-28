import { ASSISTANT_VERSION } from "./core";
import { byteLength, isRecord } from "./http";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-06-18",
  "2025-03-26",
] as const;
export type SupportedProtocolVersion =
  (typeof SUPPORTED_PROTOCOL_VERSIONS)[number];

export const MAX_OUTBOUND_TOOLS = 35;
export const MAX_OUTBOUND_RESPONSE_BYTES = 524288;
export const MAX_OUTBOUND_SCHEMA_CHARS = 8192;
export const MAX_OUTBOUND_DESCRIPTION_CHARS = 2000;
export const MCP_SECRET_ENV_PATTERN = /^ASSISTANT_MCP_SECRET_[A-Z0-9_]{1,40}$/;

export type McpOutboundErrorCode =
  "timeout" | "network" | "http" | "protocol" | "rpc" | "too_large" | "invalid";

export class McpOutboundError extends Error {
  readonly code: McpOutboundErrorCode;

  constructor(code: McpOutboundErrorCode, message: string) {
    super(message);
    this.name = "McpOutboundError";
    this.code = code;
  }
}

export type UrlValidation =
  | { ok: true; url: string; host: string }
  | {
      ok: false;
      reason: "outbound_not_configured" | "host_not_allowed" | "invalid_url";
    };

function isIpv4(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

export function validateOutboundUrl(
  raw: unknown,
  allowedHosts: readonly string[],
): UrlValidation {
  if (typeof raw !== "string") return { ok: false, reason: "invalid_url" };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500)
    return { ok: false, reason: "invalid_url" };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  )
    return { ok: false, reason: "invalid_url" };
  if (url.port !== "" && url.port !== "443")
    return { ok: false, reason: "invalid_url" };
  const host = url.hostname.toLowerCase();
  if (
    !host ||
    host.length > 253 ||
    host.includes(":") ||
    host.startsWith("[") ||
    isIpv4(host) ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    !host.includes(".")
  )
    return { ok: false, reason: "invalid_url" };
  if (!allowedHosts.length)
    return { ok: false, reason: "outbound_not_configured" };
  if (!allowedHosts.includes(host))
    return { ok: false, reason: "host_not_allowed" };
  url.hostname = host;
  return { ok: true, url: url.toString(), host };
}

export function isValidSecretEnvName(raw: unknown): raw is string {
  return typeof raw === "string" && MCP_SECRET_ENV_PATTERN.test(raw);
}

export const OUTBOUND_TARGETS_ENV = "ASSISTANT_MCP_OUTBOUND_TARGETS";
export const MAX_OUTBOUND_TARGETS = 100;

export function isUsableSecretValue(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

// Serverseitige Zuordnung: exakte kanonische Ziel-URL (inklusive Pfad) →
// Secret-Name unter ASSISTANT_MCP_SECRET_*. Fehlerhafte, nicht allowlistete,
// doppeldeutige oder überzählige Konfigurationen werden geschlossen abgelehnt.
export function readOutboundTargets(
  env: Record<string, string | undefined>,
  allowedHosts: readonly string[],
): Map<string, string> {
  const targets = new Map<string, string>();
  if (!allowedHosts.length) return targets;
  const raw = env[OUTBOUND_TARGETS_ENV];
  if (!raw || !raw.trim()) return targets;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return targets;
  }
  if (!isRecord(parsed)) return targets;
  const entries = Object.entries(parsed);
  if (entries.length > MAX_OUTBOUND_TARGETS) return targets;
  const conflicts = new Set<string>();
  for (const [rawUrl, rawSecretEnv] of entries) {
    if (
      typeof rawSecretEnv !== "string" ||
      !MCP_SECRET_ENV_PATTERN.test(rawSecretEnv)
    )
      continue;
    const checked = validateOutboundUrl(rawUrl, allowedHosts);
    if (!checked.ok) continue;
    if (conflicts.has(checked.url)) continue;
    const existing = targets.get(checked.url);
    if (existing && existing !== rawSecretEnv) {
      targets.delete(checked.url);
      conflicts.add(checked.url);
      continue;
    }
    targets.set(checked.url, rawSecretEnv);
  }
  return targets;
}

export interface OutboundTargetView {
  url: string;
  secretConfigured: boolean;
}

export function outboundTargetViews(
  env: Record<string, string | undefined>,
  allowedHosts: readonly string[],
): OutboundTargetView[] {
  return [...readOutboundTargets(env, allowedHosts)]
    .map(([url, secretEnv]) => ({
      url,
      secretConfigured: isUsableSecretValue(env[secretEnv]),
    }))
    .sort((a, b) => a.url.localeCompare(b.url));
}

export interface McpServerConfig {
  url: string;
  secret?: string;
}

interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  result?: unknown;
  error?: unknown;
}

async function readBounded(
  response: Response,
  maxBytes: number,
): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new McpOutboundError("too_large", "Antwort zu groß");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Reader kann nach cancel bereits freigegeben sein.
    }
  }
}

function parseSseResponse(
  text: string,
  expectedId: number | string,
): RpcMessage | null {
  for (const block of text.split(/\r?\n\r?\n/)) {
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) continue;
    const data = dataLines.join("\n").trim();
    if (!data || data === "[DONE]") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data) as unknown;
    } catch {
      continue;
    }
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    for (const message of messages) {
      if (isRecord(message) && message.id === expectedId)
        return message as RpcMessage;
    }
  }
  return null;
}

function parseRpcMessage(
  parsed: unknown,
  expectedId: number | string,
): RpcMessage {
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  const message = messages.find(
    (entry): entry is Record<string, unknown> =>
      isRecord(entry) && entry.id === expectedId,
  );
  if (!message || message.jsonrpc !== "2.0")
    throw new McpOutboundError("protocol", "Ungültige MCP-Antwort");
  const rpc = message as RpcMessage;
  if (rpc.error !== undefined) {
    const code =
      isRecord(rpc.error) && typeof rpc.error.code === "number"
        ? rpc.error.code
        : 0;
    throw new McpOutboundError("rpc", `JSON-RPC-Fehler ${code}`);
  }
  if (!("result" in rpc))
    throw new McpOutboundError("protocol", "Ungültige MCP-Antwort");
  return rpc;
}

interface PostOptions {
  sessionId?: string | null;
  protocolVersion?: string | null;
  expectId?: number;
  timeoutMs?: number;
}

async function postRpc(
  server: McpServerConfig,
  payload: Record<string, unknown>,
  options: PostOptions,
): Promise<{ result: unknown; sessionId: string | null }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (server.secret) headers.Authorization = `Bearer ${server.secret}`;
  if (options.sessionId) headers["Mcp-Session-Id"] = options.sessionId;
  if (options.protocolVersion)
    headers["MCP-Protocol-Version"] = options.protocolVersion;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
  try {
    let response: Response;
    try {
      response = await fetch(server.url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        redirect: "error",
        signal: controller.signal,
      });
    } catch {
      throw new McpOutboundError(
        controller.signal.aborted ? "timeout" : "network",
        controller.signal.aborted
          ? "Zeitüberschreitung"
          : "Verbindung fehlgeschlagen",
      );
    }
    const sessionId = response.headers.get("mcp-session-id");
    if (options.expectId === undefined) {
      if (!response.ok)
        throw new McpOutboundError("http", `HTTP ${response.status}`);
      return { result: null, sessionId };
    }
    if (!response.ok)
      throw new McpOutboundError("http", `HTTP ${response.status}`);
    const contentType =
      response.headers.get("content-type")?.toLowerCase() ?? "";
    let text: string;
    try {
      text = await readBounded(response, MAX_OUTBOUND_RESPONSE_BYTES);
    } catch (error) {
      if (error instanceof McpOutboundError) throw error;
      throw new McpOutboundError(
        controller.signal.aborted ? "timeout" : "network",
        controller.signal.aborted
          ? "Zeitüberschreitung"
          : "Verbindung fehlgeschlagen",
      );
    }
    if (byteLength(text) > MAX_OUTBOUND_RESPONSE_BYTES)
      throw new McpOutboundError("too_large", "Antwort zu groß");
    let message: RpcMessage | null;
    if (contentType.includes("text/event-stream")) {
      message = parseSseResponse(text, options.expectId);
      if (!message)
        throw new McpOutboundError("protocol", "Ungültige MCP-Antwort");
      if (message.jsonrpc !== "2.0")
        throw new McpOutboundError("protocol", "Ungültige MCP-Antwort");
      if (message.error !== undefined) {
        const code =
          isRecord(message.error) && typeof message.error.code === "number"
            ? message.error.code
            : 0;
        throw new McpOutboundError("rpc", `JSON-RPC-Fehler ${code}`);
      }
      if (!("result" in message))
        throw new McpOutboundError("protocol", "Ungültige MCP-Antwort");
    } else if (contentType.includes("application/json")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        throw new McpOutboundError("protocol", "Ungültige MCP-Antwort");
      }
      message = parseRpcMessage(parsed, options.expectId);
    } else {
      throw new McpOutboundError("protocol", "Ungültige MCP-Antwort");
    }
    return { result: message.result, sessionId };
  } finally {
    clearTimeout(timer);
  }
}

interface Session {
  sessionId: string | null;
  protocolVersion: SupportedProtocolVersion;
  serverName: string | null;
}

async function initializeSession(server: McpServerConfig): Promise<Session> {
  const initialized = await postRpc(
    server,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "tapebell-assistant", version: ASSISTANT_VERSION },
      },
    },
    { expectId: 1 },
  );
  const result = initialized.result;
  if (!isRecord(result) || typeof result.protocolVersion !== "string")
    throw new McpOutboundError("protocol", "Ungültige MCP-Antwort");
  const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.find(
    (version) => version === result.protocolVersion,
  );
  if (!protocolVersion)
    throw new McpOutboundError(
      "protocol",
      "Nicht unterstützte MCP-Protokollversion",
    );
  let serverName: string | null = null;
  if (isRecord(result.serverInfo) && typeof result.serverInfo.name === "string")
    serverName = result.serverInfo.name.slice(0, 120) || null;

  await postRpc(
    server,
    { jsonrpc: "2.0", method: "notifications/initialized" },
    {
      sessionId: initialized.sessionId,
      protocolVersion,
      timeoutMs: 5000,
    },
  );
  return {
    sessionId: initialized.sessionId,
    protocolVersion,
    serverName,
  };
}

export interface DiscoveredTool {
  name: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
}

function parseDiscoveredTool(raw: unknown): DiscoveredTool | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.name !== "string" ||
    !/^[A-Za-z0-9_.:/-]{1,128}$/.test(raw.name)
  )
    return null;
  if (!isRecord(raw.inputSchema)) return null;
  const inputSchemaJson = JSON.stringify(raw.inputSchema);
  if (inputSchemaJson.length > MAX_OUTBOUND_SCHEMA_CHARS) return null;
  const annotations = isRecord(raw.annotations) ? raw.annotations : null;
  const readOnly =
    annotations?.readOnlyHint === true && annotations.destructiveHint !== true;
  let title: string | null = null;
  if (typeof raw.title === "string")
    title = raw.title.trim().slice(0, 200) || null;
  else if (annotations && typeof annotations.title === "string")
    title = annotations.title.trim().slice(0, 200) || null;
  const description =
    typeof raw.description === "string"
      ? raw.description.slice(0, MAX_OUTBOUND_DESCRIPTION_CHARS)
      : "";
  return {
    name: raw.name,
    title,
    description,
    inputSchema: raw.inputSchema,
    readOnly,
  };
}

export interface DiscoveryResult {
  session: Session;
  tools: DiscoveredTool[];
}

export async function discoverOutboundTools(
  server: McpServerConfig,
): Promise<DiscoveryResult> {
  const session = await initializeSession(server);
  const tools: DiscoveredTool[] = [];
  const names = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 5 && tools.length < MAX_OUTBOUND_TOOLS; page++) {
    const params: Record<string, unknown> = {};
    if (cursor) params.cursor = cursor;
    const response = await postRpc(
      server,
      {
        jsonrpc: "2.0",
        id: 2 + page,
        method: "tools/list",
        params,
      },
      {
        sessionId: session.sessionId,
        protocolVersion: session.protocolVersion,
        expectId: 2 + page,
      },
    );
    const result = response.result;
    if (!isRecord(result) || !Array.isArray(result.tools))
      throw new McpOutboundError("protocol", "Ungültige MCP-Antwort");
    for (const rawTool of result.tools) {
      if (tools.length >= MAX_OUTBOUND_TOOLS) break;
      const tool = parseDiscoveredTool(rawTool);
      if (!tool || names.has(tool.name)) continue;
      names.add(tool.name);
      tools.push(tool);
    }
    if (tools.length >= MAX_OUTBOUND_TOOLS) break;
    const next = result.nextCursor;
    if (typeof next !== "string" || !next) break;
    if (seenCursors.has(next)) break;
    seenCursors.add(next);
    cursor = next;
  }
  return { session, tools };
}

export interface OutboundToolResult {
  content: unknown[];
  structuredContent?: unknown;
  isError?: boolean;
}

export async function callOutboundTool(
  server: McpServerConfig,
  name: string,
  args: Record<string, unknown>,
): Promise<OutboundToolResult> {
  const session = await initializeSession(server);
  const response = await postRpc(
    server,
    {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name, arguments: args },
    },
    {
      sessionId: session.sessionId,
      protocolVersion: session.protocolVersion,
      expectId: 10,
    },
  );
  const result = response.result;
  if (!isRecord(result) || !Array.isArray(result.content))
    throw new McpOutboundError("protocol", "Ungültige MCP-Antwort");
  const sanitized: OutboundToolResult = { content: result.content };
  if (result.isError !== undefined) {
    if (typeof result.isError !== "boolean")
      throw new McpOutboundError("protocol", "Ungültige MCP-Antwort");
    sanitized.isError = result.isError;
  }
  if (result.structuredContent !== undefined)
    sanitized.structuredContent = result.structuredContent;
  if (byteLength(JSON.stringify(sanitized)) > 65536)
    throw new McpOutboundError("too_large", "Antwort zu groß");
  return sanitized;
}
