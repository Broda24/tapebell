import type { Context } from "../context";
import type { Database } from "../database";

export const json = (data: unknown, status = 200): Response =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });

export const fail = (
  error:
    | "unauthorized"
    | "forbidden"
    | "invalid"
    | "conflict"
    | "unavailable"
    | "rate_limit"
    | "not_found",
  status: number,
  message?: string,
): Response => json(message ? { error, message } : { error }, status);

export type BodyResult =
  { ok: true; data: unknown } | { ok: false; response: Response };

export async function readJsonBody(
  request: Request,
  maxBytes: number,
): Promise<BodyResult> {
  if (
    request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    return {
      ok: false,
      response: fail("invalid", 415, "JSON-Inhalt erwartet."),
    };
  }
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return {
      ok: false,
      response: fail("invalid", 413, "Anfrage ist zu groß."),
    };
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    return {
      ok: false,
      response: fail("invalid", 400, "Anfrage konnte nicht gelesen werden."),
    };
  }
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    return {
      ok: false,
      response: fail("invalid", 413, "Anfrage ist zu groß."),
    };
  }
  try {
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: fail("invalid", 400, "Ungültiges JSON.") };
  }
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

const encoder = new TextEncoder();

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(value)),
  );
}

/** Vergleicht zwei Zeichenketten über ihre SHA-256-Digests in konstanter Laufzeit. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const left = await digest(a);
  const right = await digest(b);
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i]! ^ right[i]!;
  return diff === 0 && a.length === b.length;
}

export async function companionTokenState(
  ctx: Context,
): Promise<"ok" | "denied" | "unconfigured"> {
  const expected = ctx.env.PINE_SERVICE_TOKEN;
  if (!expected || expected.length < 32) return "unconfigured";
  const header = ctx.request.headers.get("Authorization");
  if (!header || !header.startsWith("Bearer ")) return "denied";
  const provided = header.slice(7).trim();
  if (!provided) return "denied";
  return (await safeEqual(provided, expected)) ? "ok" : "denied";
}

/** Prüft den Service-Token für Companion-Routen und liefert bei Fehler direkt eine Antwort. */
export async function requireCompanion(ctx: Context): Promise<Response | null> {
  const state = await companionTokenState(ctx);
  if (state === "ok") return null;
  if (state === "unconfigured")
    return fail("unavailable", 503, "Companion-Dienst ist nicht konfiguriert.");
  return fail("unauthorized", 401, "Service-Token ungültig.");
}

export async function companionStatus(db: Database): Promise<{
  configured: boolean;
  lastSeenAt: number | null;
  workerId: string | null;
  version: string | null;
}> {
  const row = await db
    .prepare(
      "SELECT worker_id, version, last_seen_at FROM pine_companion WHERE id=1",
    )
    .first<{
      worker_id: string | null;
      version: string | null;
      last_seen_at: number | null;
    }>();
  return {
    configured: true,
    lastSeenAt: row?.last_seen_at ?? null,
    workerId: row?.worker_id ?? null,
    version: row?.version ?? null,
  };
}

export function parseJsonObject(text: string | null): Record<string, unknown> {
  if (!text) return {};
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
