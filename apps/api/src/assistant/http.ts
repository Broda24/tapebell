export type ApiErrorCode =
  | "unauthorized"
  | "forbidden"
  | "invalid"
  | "conflict"
  | "unavailable"
  | "rate_limit"
  | "not_found";

export class HttpError extends Error {
  readonly status: number;
  readonly error: ApiErrorCode;
  readonly code?: string;
  readonly extra?: Record<string, unknown>;
  readonly headers?: Record<string, string>;

  constructor(
    status: number,
    code: string,
    error: ApiErrorCode = statusToError(status),
    extra?: Record<string, unknown>,
    headers?: Record<string, string>,
  ) {
    super(code);
    this.name = "HttpError";
    this.status = status;
    this.error = error;
    this.code = code;
    this.extra = extra;
    this.headers = headers;
  }
}

function statusToError(status: number): ApiErrorCode {
  if (status === 400 || status === 406 || status === 413 || status === 415)
    return "invalid";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limit";
  if (status === 503) return "unavailable";
  return "unavailable";
}

const baseHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export function json(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return Response.json(data, {
    status,
    headers: { ...baseHeaders, ...headers },
  });
}

export function fail(
  status: number,
  error: ApiErrorCode,
  code?: string,
  extra?: Record<string, unknown>,
  headers?: Record<string, string>,
): Response {
  const body: Record<string, unknown> = { error };
  if (code) body.code = code;
  if (extra) Object.assign(body, extra);
  return json(body, status, headers);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

export function onlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
): string[] {
  return Object.keys(value).filter((key) => !allowed.includes(key));
}

export function hasJsonContentType(request: Request): boolean {
  const type = request.headers.get("Content-Type");
  return type?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

export function contentLength(request: Request): number | null {
  const raw = request.headers.get("Content-Length");
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export async function readLimitedText(
  request: Request,
  maxBytes: number,
): Promise<string> {
  const declared = contentLength(request);
  if (declared !== null && declared > maxBytes)
    throw new HttpError(413, "too_large", "invalid");
  if (!request.body) return "";
  const reader = request.body.getReader();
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
        throw new HttpError(413, "too_large", "invalid");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Der Reader kann nach cancel bereits freigegeben sein.
    }
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "invalid_json", "invalid");
  }
}

export async function readJsonObject(
  request: Request,
  maxBytes = 65536,
): Promise<Record<string, unknown>> {
  if (!hasJsonContentType(request))
    throw new HttpError(415, "unsupported_media_type", "invalid");
  const text = await readLimitedText(request, maxBytes);
  if (!text.trim()) throw new HttpError(400, "invalid_json", "invalid");
  const value = parseJson(text);
  if (!isRecord(value)) throw new HttpError(400, "invalid_body", "invalid");
  return value;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isIntegerInRange(
  value: unknown,
  min: number,
  max: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function utf8Length(value: string): number {
  return byteLength(value);
}
