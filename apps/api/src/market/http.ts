import type { ApiError } from "@tapebell/contracts";
import type { Context } from "../context";

const HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: HEADERS });
}

export function fail(
  error: ApiError,
  status: number,
  extra?: Record<string, unknown>,
): Response {
  return json({ error, ...extra }, status);
}

export type BodyResult =
  { ok: true; value: unknown } | { ok: false; response: Response };

/** Read a bounded JSON body. Mutations must be application/json. */
export async function readJsonBody(
  ctx: Context,
  maxBytes: number,
): Promise<BodyResult> {
  const contentType = ctx.request.headers
    .get("Content-Type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    return {
      ok: false,
      response: fail("invalid", 415, { reason: "content_type" }),
    };
  }
  const declared = Number(ctx.request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return {
      ok: false,
      response: fail("invalid", 413, { reason: "too_large" }),
    };
  }
  let text: string;
  try {
    text = await ctx.request.text();
  } catch {
    return { ok: false, response: fail("invalid", 400, { reason: "body" }) };
  }
  if (new TextEncoder().encode(text).length > maxBytes) {
    return {
      ok: false,
      response: fail("invalid", 413, { reason: "too_large" }),
    };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, response: fail("invalid", 400, { reason: "json" }) };
  }
}

export function objectBody(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function envValue(ctx: Context, ...keys: string[]): string | null {
  for (const key of keys) {
    const raw = ctx.env[key];
    if (typeof raw === "string" && raw.trim() !== "") return raw.trim();
  }
  return null;
}

/** Fetch with a hard timeout. Never throws; callers map the failure. */
export async function fetchJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<
  | { ok: true; status: number; data: unknown }
  | { ok: false; kind: "timeout" | "network"; status: number }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      // Authenticated calls (Alpaca, companion) must never follow redirects.
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) {
      // Drain the body so the connection can be reused without reading it.
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, kind: "network", status: response.status };
    }
    const data: unknown = await response.json().catch(() => null);
    return { ok: true, status: response.status, data };
  } catch (error) {
    const aborted =
      error instanceof Error &&
      (error.name === "AbortError" || error.name === "TimeoutError");
    return { ok: false, kind: aborted ? "timeout" : "network", status: 0 };
  } finally {
    clearTimeout(timer);
  }
}
