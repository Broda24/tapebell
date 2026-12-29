import type { Context } from "../context";
import { decryptSecretPayload, encryptSecretPayload } from "../market/secrets";
import {
  nowSeconds,
  parseAiApiKey,
  parseAiApiUrl,
  parseModel,
  type Config,
} from "./core";
import { HttpError, json, onlyKeys, readJsonObject } from "./http";

export type AssistantProviderSource = "environment" | "saved" | "none";

export interface AssistantProviderStatus {
  configured: boolean;
  source: AssistantProviderSource;
  url: string;
  model: string;
}

interface ProviderCredentials {
  url: string;
  model: string;
  apiKey: string;
}

export interface ResolvedAssistantProvider {
  status: AssistantProviderStatus;
  credentials: ProviderCredentials | null;
  stored: boolean;
  storedReadable: boolean;
}

interface ProviderRow {
  envelope: string;
}

const PROVIDER_BODY_BYTES = 16384;
const PROVIDER_PURPOSE = "assistant-ai-provider" as const;

function envCredentials(
  env: Record<string, string | undefined>,
): ProviderCredentials | null {
  const url = parseAiApiUrl(env.ASSISTANT_API_URL);
  const model = parseModel(env.ASSISTANT_AI_MODEL);
  const apiKey = parseAiApiKey(env.ASSISTANT_API_KEY);
  if (!url || !model || !apiKey) return null;
  return { url, model, apiKey };
}

async function readProviderRow(
  ctx: Context,
  owner: string,
): Promise<{ ok: true; row: ProviderRow | null } | { ok: false }> {
  try {
    const row = await ctx.db
      .prepare("SELECT envelope FROM assistant_ai_provider WHERE owner=?")
      .bind(owner)
      .first<ProviderRow>();
    return { ok: true, row: row ?? null };
  } catch {
    return { ok: false };
  }
}

/**
 * Resolves the effective AI provider: a valid encrypted saved entry first,
 * otherwise the complete server environment fallback. Saved and environment
 * fields are never mixed, so an old/environment key is never sent to a stored
 * URL (and vice versa).
 */
export async function resolveAssistantProvider(
  ctx: Context,
  owner: string,
): Promise<ResolvedAssistantProvider> {
  const fallback = envCredentials(ctx.env);
  const rowResult = await readProviderRow(ctx, owner);
  let stored = false;
  let storedReadable = false;
  let saved: ProviderCredentials | null = null;

  if (rowResult.ok && rowResult.row) {
    stored = true;
    const payload = await decryptSecretPayload(
      ctx,
      PROVIDER_PURPOSE,
      rowResult.row.envelope,
    );
    if (payload) {
      const url = parseAiApiUrl(payload.url);
      const model = parseModel(payload.model);
      const apiKey = parseAiApiKey(payload.apiKey);
      if (url && model && apiKey) {
        saved = { url, model, apiKey };
        storedReadable = true;
      }
    }
  }

  const credentials = saved ?? fallback;
  const source: AssistantProviderSource = saved
    ? "saved"
    : fallback
      ? "environment"
      : "none";
  const status: AssistantProviderStatus = credentials
    ? {
        configured: true,
        source,
        url: credentials.url,
        model: credentials.model,
      }
    : { configured: false, source: "none", url: "", model: "" };
  return { status, credentials, stored, storedReadable };
}

/** Applies the resolved provider to a config; budgets and limits stay untouched. */
export function withProviderConfig(
  cfg: Config,
  resolved: ResolvedAssistantProvider,
): Config {
  return {
    ...cfg,
    aiApiUrl: resolved.credentials?.url ?? null,
    aiApiKey: resolved.credentials?.apiKey ?? null,
    aiModel: resolved.credentials?.model ?? null,
  };
}

export async function getProvider(
  ctx: Context,
  owner: string,
): Promise<Response> {
  const resolved = await resolveAssistantProvider(ctx, owner);
  return json(resolved.status);
}

export async function updateProvider(
  ctx: Context,
  owner: string,
): Promise<Response> {
  const body = await readJsonObject(ctx.request, PROVIDER_BODY_BYTES);
  if (Object.prototype.hasOwnProperty.call(body, "reset")) {
    if (onlyKeys(body, ["reset"]).length || body.reset !== true)
      throw new HttpError(400, "invalid_body", "invalid");
    try {
      await ctx.db
        .prepare("DELETE FROM assistant_ai_provider WHERE owner=?")
        .bind(owner)
        .run();
    } catch {
      throw new HttpError(503, "storage", "unavailable");
    }
    const resolved = await resolveAssistantProvider(ctx, owner);
    return json(resolved.status);
  }

  if (onlyKeys(body, ["url", "model", "apiKey"]).length)
    throw new HttpError(400, "invalid_body", "invalid");
  if (typeof body.url !== "string")
    throw new HttpError(400, "invalid_url", "invalid");
  const url = parseAiApiUrl(body.url);
  if (!url) throw new HttpError(400, "invalid_url", "invalid");
  if (typeof body.model !== "string")
    throw new HttpError(400, "invalid_model", "invalid");
  const model = parseModel(body.model);
  if (!model) throw new HttpError(400, "invalid_model", "invalid");
  if (typeof body.apiKey !== "string")
    throw new HttpError(400, "invalid_api_key", "invalid");
  const apiKey = parseAiApiKey(body.apiKey);
  if (!apiKey) throw new HttpError(400, "invalid_api_key", "invalid");

  const encrypted = await encryptSecretPayload(ctx, PROVIDER_PURPOSE, {
    url,
    model,
    apiKey,
  });
  if (!encrypted.ok) throw new HttpError(503, encrypted.reason, "unavailable");
  const now = nowSeconds();
  try {
    await ctx.db
      .prepare(
        "INSERT INTO assistant_ai_provider(owner, envelope, version, created_at, updated_at) VALUES(?, ?, 1, ?, ?) ON CONFLICT(owner) DO UPDATE SET envelope=excluded.envelope, version=assistant_ai_provider.version+1, updated_at=excluded.updated_at",
      )
      .bind(owner, encrypted.envelope, now, now)
      .run();
  } catch {
    throw new HttpError(503, "storage", "unavailable");
  }
  const resolved = await resolveAssistantProvider(ctx, owner);
  return json(resolved.status);
}
