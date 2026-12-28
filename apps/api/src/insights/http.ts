import type { Context } from "../context";
import type { Diagnostics, GapCode } from "./types";

export const SYMBOL_PATTERN =
  /^(?:[A-Z0-9][A-Z0-9.:^/-]{0,30}|\^[A-Z0-9][A-Z0-9.:^/-]{0,29})$/;
export const MAX_BODY_BYTES = 32768;

export function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function fail(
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
): Response {
  return json(message ? { error, message } : { error }, status);
}

export async function readJsonBody(
  request: Request,
): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  if (
    request.headers.get("Content-Type")?.split(";")[0]?.trim() !==
    "application/json"
  ) {
    return {
      ok: false,
      response: fail("invalid", 415, "JSON-Inhalt erwartet."),
    };
  }
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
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
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
    return {
      ok: false,
      response: fail("invalid", 413, "Anfrage ist zu groß."),
    };
  }
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return {
      ok: false,
      response: fail("invalid", 400, "Ungültiges JSON."),
    };
  }
}

export type FetchResult =
  | { ok: true; response: Response; text: string; parsed: unknown }
  | {
      ok: false;
      code: "unavailable" | "timeout" | "invalid_response";
      message: string;
      status: number | null;
      /** Machine-readable code from a JSON error body (e.g. companion "invalid_kind"). */
      errorCode?: string;
      /** Short, bounded detail from the error body; never includes credentials. */
      detail?: string;
    };

async function readErrorDetail(response: Response): Promise<{
  errorCode?: string;
  detail?: string;
}> {
  try {
    const text = (await response.text()).slice(0, 4096);
    if (!text.trim()) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { detail: text.trim().slice(0, 200) };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    const record = parsed as Record<string, unknown>;
    const pick = (key: string): string | undefined => {
      const value = record[key];
      if (typeof value === "string" && value.trim())
        return value.trim().slice(0, 160);
      if (key === "detail" && Array.isArray(value)) {
        const messages = value
          .map((item) => {
            if (!item || typeof item !== "object" || Array.isArray(item))
              return null;
            const msg = (item as Record<string, unknown>).msg;
            return typeof msg === "string" && msg.trim() ? msg.trim() : null;
          })
          .filter((item): item is string => Boolean(item));
        if (messages.length) return messages.join("; ").slice(0, 200);
      }
      return undefined;
    };
    const errorCode = pick("error") ?? pick("reason");
    const detail = pick("message") ?? pick("detail") ?? pick("reason");
    return {
      ...(errorCode ? { errorCode: errorCode.slice(0, 80) } : {}),
      ...(detail ? { detail: detail.slice(0, 200) } : {}),
    };
  } catch {
    return {};
  }
}

/** Fetch a JSON document with a hard timeout and a response size ceiling. */
export async function fetchJson(
  url: string,
  init: RequestInit = {},
  timeoutMs = 8000,
  maxBytes = 2_000_000,
): Promise<FetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = new Headers(init.headers);
    if (!headers.has("Accept")) headers.set("Accept", "application/json");
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: "error",
      headers,
    });
    const contentType = response.headers.get("content-type") ?? "";
    if (!response.ok) {
      const info = await readErrorDetail(response);
      return {
        ok: false,
        code: "unavailable",
        message: `HTTP ${response.status}`,
        status: response.status,
        ...info,
      };
    }
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let bytes = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        break;
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    if (bytes > maxBytes) {
      return {
        ok: false,
        code: "invalid_response",
        message: "Antwort überschreitet die Größengrenze.",
        status: response.status,
      };
    }
    if (!contentType.toLowerCase().includes("json")) {
      return {
        ok: false,
        code: "invalid_response",
        message: "Antwort ist kein JSON.",
        status: response.status,
      };
    }
    try {
      return { ok: true, response, text, parsed: JSON.parse(text) };
    } catch {
      return {
        ok: false,
        code: "invalid_response",
        message: "Antwort enthält ungültiges JSON.",
        status: response.status,
      };
    }
  } catch (error) {
    const aborted =
      error instanceof Error &&
      (error.name === "AbortError" || error.name === "TimeoutError");
    return {
      ok: false,
      code: aborted ? "timeout" : "unavailable",
      message: aborted ? "Zeitlimit überschritten." : "Netzwerkfehler.",
      status: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function envValue(ctx: Context, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = ctx.env[key]?.trim();
    if (value) return value;
  }
  return undefined;
}

export function parseSymbols(
  raw: string | null | undefined,
  limit = 100,
): { symbols: string[]; invalid: string[]; omitted: string[] } {
  const seen = new Set<string>();
  const symbols: string[] = [];
  const invalid: string[] = [];
  const omitted: string[] = [];
  for (const part of (raw ?? "").split(",")) {
    const value = part.trim().toUpperCase();
    if (!value) continue;
    if (!SYMBOL_PATTERN.test(value)) {
      if (invalid.length < 20) invalid.push(value.slice(0, 40));
      continue;
    }
    if (seen.has(value)) continue;
    seen.add(value);
    if (symbols.length < limit) symbols.push(value);
    else if (omitted.length < 50) omitted.push(value);
  }
  return { symbols, invalid, omitted };
}

export function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function positiveInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = finiteNumber(value);
  if (n === null) return fallback;
  const int = Math.trunc(n);
  return Math.min(max, Math.max(min, int));
}

export function parseTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    // Accept seconds as well as milliseconds for numeric provider fields.
    return value < 100_000_000_000
      ? Math.round(value * 1000)
      : Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && /^\d+(\.\d+)?$/.test(value.trim())) {
      return numeric < 100_000_000_000
        ? Math.round(numeric * 1000)
        : Math.round(numeric);
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function isValidDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return (
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
  );
}

export function stableId(
  parts: (string | number | null | undefined)[],
): string {
  const text = parts
    .map((p) => (p === null || p === undefined ? "" : String(p)))
    .join("|");
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class Diag implements Diagnostics {
  gaps: Diagnostics["gaps"] = [];
  sources: Diagnostics["sources"] = [];

  gap(area: string, code: GapCode, message: string, symbols?: string[]) {
    if (this.gaps.length >= 60) return;
    const exists = this.gaps.some(
      (g) =>
        g.area === area &&
        g.code === code &&
        g.message === message &&
        (g.symbols ?? []).join(",") === (symbols ?? []).join(","),
    );
    if (exists) return;
    this.gaps.push(
      symbols?.length
        ? { area, code, message, symbols }
        : { area, code, message },
    );
  }

  source(source: Diagnostics["sources"][number]) {
    const index = this.sources.findIndex(
      (s) => s.name === source.name && s.role === source.role,
    );
    if (index >= 0) this.sources[index] = source;
    else this.sources.push(source);
  }

  toJSON(): Diagnostics {
    return { gaps: this.gaps, sources: this.sources };
  }
}
