import assert from "node:assert/strict";
import test from "node:test";
import type { Context } from "../apps/api/src/context";
import { handle } from "../apps/api/src/assistant/index";
import { resolveAssistantProvider } from "../apps/api/src/assistant/provider";
import { configurationPaths } from "../apps/api/src/market/configuration";

const MASTER_KEY = "11".repeat(32);
const BASE_ENV = { MARKET_MASTER_KEY: MASTER_KEY };
const URL_A = "https://api.example.com/v1/chat/completions";
const URL_B = "https://llm.example.org/openai/v1/chat/completions";
const URL_ENV = "https://env.example.net/v1/chat/completions";
const KEY_A = "sk-synthetic-provider-key-a";
const KEY_B = "sk-synthetic-provider-key-b";
const KEY_ENV = "sk-synthetic-env-key";

interface ProviderRow {
  envelope: string;
  version: number;
  created_at: number;
  updated_at: number;
}

class FakeDb {
  providers = new Map<string, ProviderRow>();
  settings = new Map<string, { ai_enabled: number; mcp_enabled: number }>();
  calls: string[] = [];

  prepare(sql: string) {
    const db = this;
    return {
      bind(...args: unknown[]) {
        return {
          async first<T>(): Promise<T | null> {
            db.calls.push(sql);
            if (sql.includes("FROM assistant_ai_provider")) {
              const row = db.providers.get(String(args[0]));
              return row ? ({ envelope: row.envelope } as T) : null;
            }
            if (sql.includes("FROM assistant_settings")) {
              const row = db.settings.get(String(args[0]));
              return row ? ({ ...row } as T) : null;
            }
            throw new Error(`Unexpected first SQL: ${sql}`);
          },
          async all<T>() {
            db.calls.push(sql);
            if (
              sql.includes("FROM assistant_usage") ||
              sql.includes("FROM assistant_permissions")
            )
              return {
                results: [] as T[],
                success: true,
                meta: { changes: 0 },
              };
            throw new Error(`Unexpected all SQL: ${sql}`);
          },
          async run() {
            db.calls.push(sql);
            if (sql.startsWith("INSERT INTO assistant_ai_provider")) {
              const owner = String(args[0]);
              const existing = db.providers.get(owner);
              db.providers.set(owner, {
                envelope: String(args[1]),
                version: (existing?.version ?? 0) + 1,
                created_at: existing?.created_at ?? Number(args[2]),
                updated_at: Number(args[3]),
              });
              return { results: [], success: true, meta: { changes: 1 } };
            }
            if (sql.startsWith("DELETE FROM assistant_ai_provider")) {
              const deleted = db.providers.delete(String(args[0]));
              return {
                results: [],
                success: true,
                meta: { changes: deleted ? 1 : 0 },
              };
            }
            throw new Error(`Unexpected run SQL: ${sql}`);
          },
        };
      },
    };
  }

  async batch() {
    throw new Error("Unexpected batch call");
  }
}

function makeCtx(
  db: FakeDb,
  env: Record<string, string | undefined>,
  method: "GET" | "POST" | "PUT",
  route: string,
  body?: unknown,
  owner = "user-1",
): Context {
  const url = new URL(`http://127.0.0.1:8080/api/assistant${route}`);
  const headers: Record<string, string> = {};
  let requestBody: string | undefined;
  if (method === "POST") {
    headers["Content-Type"] = "application/json";
    requestBody = typeof body === "string" ? body : JSON.stringify(body ?? {});
  }
  const request = new Request(url, {
    method,
    headers,
    body: requestBody,
  });
  return {
    request,
    url,
    owner,
    db: db as unknown as Context["db"],
    env,
  };
}

async function call(
  db: FakeDb,
  env: Record<string, string | undefined>,
  method: "GET" | "POST" | "PUT",
  route: string,
  body?: unknown,
  owner = "user-1",
) {
  const response = await handle(makeCtx(db, env, method, route, body, owner));
  const text = await response.text();
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: response.status, data, text, headers: response.headers };
}

test("GET provider returns none without saved or env configuration", async () => {
  const db = new FakeDb();
  const result = await call(db, BASE_ENV, "GET", "/provider");
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, {
    configured: false,
    source: "none",
    url: "",
    model: "",
  });
});

test("POST provider stores encrypted per-owner config and never returns the key", async () => {
  const db = new FakeDb();
  const result = await call(db, BASE_ENV, "POST", "/provider", {
    url: URL_A,
    model: "model-a",
    apiKey: KEY_A,
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, {
    configured: true,
    source: "saved",
    url: URL_A,
    model: "model-a",
  });
  assert.equal(result.text.includes(KEY_A), false);
  assert.equal("apiKey" in (result.data as object), false);
  assert.equal(result.headers.get("Cache-Control"), "private, no-store");
  const row = db.providers.get("user-1");
  assert.ok(row);
  assert.equal(row.envelope.includes(KEY_A), false);
  assert.equal(row.envelope.includes(URL_A), false);
  assert.equal(row.envelope.includes("model-a"), false);
  assert.equal(db.settings.size, 0, "opt-in settings must stay untouched");
  const parsed = JSON.parse(row.envelope) as Record<string, unknown>;
  assert.equal(parsed.alg, "A256GCM");
  assert.equal(parsed.kdf, "HKDF-SHA256");

  const resolved = await resolveAssistantProvider(
    makeCtx(db, BASE_ENV, "GET", "/provider"),
    "user-1",
  );
  assert.equal(resolved.credentials?.apiKey, KEY_A);
  assert.equal(resolved.credentials?.url, URL_A);
  assert.equal(resolved.credentials?.model, "model-a");

  const get = await call(db, BASE_ENV, "GET", "/provider");
  assert.deepEqual(get.data, result.data);
});

test("saved config wins over env; reset falls back to complete env; no field mixing", async () => {
  const db = new FakeDb();
  const env = {
    ...BASE_ENV,
    ASSISTANT_API_URL: URL_ENV,
    ASSISTANT_AI_MODEL: "env-model",
    ASSISTANT_API_KEY: KEY_ENV,
  };
  const saved = await call(db, env, "POST", "/provider", {
    url: URL_A,
    model: "model-a",
    apiKey: KEY_A,
  });
  assert.deepEqual(saved.data, {
    configured: true,
    source: "saved",
    url: URL_A,
    model: "model-a",
  });
  const resolvedSaved = await resolveAssistantProvider(
    makeCtx(db, env, "GET", "/provider"),
    "user-1",
  );
  assert.equal(resolvedSaved.credentials?.url, URL_A);
  assert.equal(resolvedSaved.credentials?.apiKey, KEY_A);
  assert.equal(resolvedSaved.credentials?.model, "model-a");

  const reset = await call(db, env, "POST", "/provider", { reset: true });
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.data, {
    configured: true,
    source: "environment",
    url: URL_ENV,
    model: "env-model",
  });
  const resolvedEnv = await resolveAssistantProvider(
    makeCtx(db, env, "GET", "/provider"),
    "user-1",
  );
  assert.equal(resolvedEnv.credentials?.url, URL_ENV);
  assert.equal(resolvedEnv.credentials?.apiKey, KEY_ENV);
  assert.equal(db.providers.size, 0);

  const partial = await call(
    db,
    { ...BASE_ENV, ASSISTANT_API_URL: URL_A, ASSISTANT_AI_MODEL: "model-a" },
    "GET",
    "/provider",
  );
  assert.deepEqual(partial.data, {
    configured: false,
    source: "none",
    url: "",
    model: "",
  });
});

test("unreadable saved entry falls back to env without redirecting env key to saved URL", async () => {
  const db = new FakeDb();
  db.providers.set("user-1", {
    envelope: JSON.stringify({
      v: 1,
      alg: "A256GCM",
      kdf: "HKDF-SHA256",
      salt: "x",
    }),
    version: 1,
    created_at: 1,
    updated_at: 1,
  });
  const env = {
    ...BASE_ENV,
    ASSISTANT_API_URL: URL_ENV,
    ASSISTANT_AI_MODEL: "env-model",
    ASSISTANT_API_KEY: KEY_ENV,
  };
  const result = await call(db, env, "GET", "/provider");
  assert.deepEqual(result.data, {
    configured: true,
    source: "environment",
    url: URL_ENV,
    model: "env-model",
  });
  const resolved = await resolveAssistantProvider(
    makeCtx(db, env, "GET", "/provider"),
    "user-1",
  );
  assert.equal(resolved.credentials?.apiKey, KEY_ENV);
  assert.equal(resolved.credentials?.url, URL_ENV);
});

test("provider storage is separated per owner", async () => {
  const db = new FakeDb();
  await call(
    db,
    BASE_ENV,
    "POST",
    "/provider",
    { url: URL_A, model: "model-a", apiKey: KEY_A },
    "owner-a",
  );
  const otherGet = await call(
    db,
    BASE_ENV,
    "GET",
    "/provider",
    undefined,
    "owner-b",
  );
  assert.deepEqual(otherGet.data, {
    configured: false,
    source: "none",
    url: "",
    model: "",
  });
  await call(
    db,
    BASE_ENV,
    "POST",
    "/provider",
    { url: URL_B, model: "model-b", apiKey: KEY_B },
    "owner-b",
  );
  const a = await resolveAssistantProvider(
    makeCtx(db, BASE_ENV, "GET", "/provider", undefined, "owner-a"),
    "owner-a",
  );
  const b = await resolveAssistantProvider(
    makeCtx(db, BASE_ENV, "GET", "/provider", undefined, "owner-b"),
    "owner-b",
  );
  assert.equal(a.credentials?.apiKey, KEY_A);
  assert.equal(b.credentials?.apiKey, KEY_B);
});

test("update replaces URL, model and key together", async () => {
  const db = new FakeDb();
  await call(db, BASE_ENV, "POST", "/provider", {
    url: URL_A,
    model: "model-a",
    apiKey: KEY_A,
  });
  const firstEnvelope = db.providers.get("user-1")?.envelope;
  const updated = await call(db, BASE_ENV, "POST", "/provider", {
    url: URL_B,
    model: "model-b",
    apiKey: KEY_B,
  });
  assert.deepEqual(updated.data, {
    configured: true,
    source: "saved",
    url: URL_B,
    model: "model-b",
  });
  const row = db.providers.get("user-1");
  assert.notEqual(row?.envelope, firstEnvelope);
  assert.equal(row?.envelope.includes(KEY_B), false);
  const resolved = await resolveAssistantProvider(
    makeCtx(db, BASE_ENV, "GET", "/provider"),
    "user-1",
  );
  assert.equal(resolved.credentials?.url, URL_B);
  assert.equal(resolved.credentials?.model, "model-b");
  assert.equal(resolved.credentials?.apiKey, KEY_B);
});

test("rejects invalid URLs (HTTPS and SSRF guard), models, keys, shapes", async () => {
  const db = new FakeDb();
  const invalidUrls = [
    "http://api.example.com/v1/chat/completions",
    "https://localhost/v1/chat/completions",
    "https://127.0.0.1/v1/chat/completions",
    "https://10.0.0.1/v1/chat/completions",
    "https://192.168.1.5/v1/chat/completions",
    "https://169.254.169.254/v1/chat/completions",
    "https://[::1]/v1/chat/completions",
    "https://metadata.google.internal/v1/chat/completions",
    "https://intranet/v1/chat/completions",
    "https://foo.local/v1/chat/completions",
    "https://foo.internal/v1/chat/completions",
    "https://foo.home.arpa/v1/chat/completions",
    "https://api.example.com./v1/chat/completions",
    "https://api.example.com/v1/models",
    "https://user:pass@api.example.com/v1/chat/completions",
    "https://api.example.com:8443/v1/chat/completions",
    "https://api.example.com/v1/chat/completions?x=1",
    "https://api.example.com/v1/chat/completions#x",
  ];
  for (const url of invalidUrls) {
    const result = await call(db, BASE_ENV, "POST", "/provider", {
      url,
      model: "model-a",
      apiKey: KEY_A,
    });
    assert.equal(result.status, 400, url);
    assert.equal((result.data as { code?: string }).code, "invalid_url", url);
  }
  assert.equal(db.providers.size, 0);

  const badModel = await call(db, BASE_ENV, "POST", "/provider", {
    url: URL_A,
    model: "bad model",
    apiKey: KEY_A,
  });
  assert.equal(badModel.status, 400);
  assert.equal((badModel.data as { code?: string }).code, "invalid_model");

  const badKey = await call(db, BASE_ENV, "POST", "/provider", {
    url: URL_A,
    model: "model-a",
    apiKey: "bad\nkey",
  });
  assert.equal(badKey.status, 400);
  assert.equal((badKey.data as { code?: string }).code, "invalid_api_key");

  const missingKey = await call(db, BASE_ENV, "POST", "/provider", {
    url: URL_A,
    model: "model-a",
  });
  assert.equal(missingKey.status, 400);

  const extra = await call(db, BASE_ENV, "POST", "/provider", {
    url: URL_A,
    model: "model-a",
    apiKey: KEY_A,
    extra: true,
  });
  assert.equal(extra.status, 400);
  assert.equal((extra.data as { code?: string }).code, "invalid_body");

  const resetExtra = await call(db, BASE_ENV, "POST", "/provider", {
    reset: true,
    url: URL_A,
  });
  assert.equal(resetExtra.status, 400);

  const resetFalse = await call(db, BASE_ENV, "POST", "/provider", {
    reset: false,
  });
  assert.equal(resetFalse.status, 400);
});

test("request conventions: content type, invalid JSON and method", async () => {
  const db = new FakeDb();
  const wrongType = await handle({
    ...makeCtx(db, BASE_ENV, "GET", "/provider"),
    request: new Request("http://127.0.0.1:8080/api/assistant/provider", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    }),
    url: new URL("http://127.0.0.1:8080/api/assistant/provider"),
  });
  assert.equal(wrongType.status, 415);

  const invalidJson = await call(db, BASE_ENV, "POST", "/provider", "{");
  assert.equal(invalidJson.status, 400);

  const method = await call(db, BASE_ENV, "PUT", "/provider");
  assert.equal(method.status, 405);
});

test("master key errors fail closed without saving plaintext", async () => {
  const db = new FakeDb();
  const invalid = await call(
    db,
    { MARKET_MASTER_KEY: "not-a-valid-master-key" },
    "POST",
    "/provider",
    { url: URL_A, model: "model-a", apiKey: KEY_A },
  );
  assert.equal(invalid.status, 503);
  assert.equal((invalid.data as { code?: string }).code, "master_key_invalid");
  assert.equal(db.providers.size, 0);

  const unavailable = await call(
    db,
    { MARKET_MASTER_KEY_FILE: "/proc/tapebell-no-such-dir/master.key" },
    "POST",
    "/provider",
    { url: URL_A, model: "model-a", apiKey: KEY_A },
  );
  assert.equal(unavailable.status, 503);
  assert.equal(
    (unavailable.data as { code?: string }).code,
    "master_key_unavailable",
  );
  assert.equal(db.providers.size, 0);
});

test("assistant status and data source paths stay in sync with provider", async () => {
  const db = new FakeDb();
  await call(db, BASE_ENV, "POST", "/provider", {
    url: URL_A,
    model: "model-a",
    apiKey: KEY_A,
  });
  const status = await call(db, BASE_ENV, "GET", "/status");
  assert.equal(status.status, 200);
  const statusData = status.data as {
    settings: { aiEnabled: boolean; mcpEnabled: boolean };
    ai: { available: boolean; model: string | null };
  };
  assert.equal(statusData.settings.aiEnabled, false);
  assert.equal(statusData.ai.available, true);
  assert.equal(statusData.ai.model, "model-a");

  const resolved = await resolveAssistantProvider(
    makeCtx(db, BASE_ENV, "GET", "/provider"),
    "user-1",
  );
  const ctx = makeCtx(db, BASE_ENV, "GET", "/provider");
  const paths = configurationPaths(
    ctx,
    {
      configured: false,
      source: "none",
      stored: false,
      storedReadable: false,
      storedUpdatedAt: null,
      envAvailable: false,
      envPartial: false,
      storageError: false,
      masterKey: {
        source: "stack_secret",
        ready: true,
        writable: true,
        detail: "test",
      },
    },
    {
      preferred: "auto",
      alpacaFeed: "iex",
      alpacaEnabled: true,
      yfinanceEnabled: true,
      updatedAt: null,
    },
    resolved.status,
  );
  const aiPath = paths.find((entry) => entry.id === "assistant-ai");
  assert.ok(aiPath);
  assert.equal(aiPath.status, "configured");
  assert.match(aiPath.statusDetail, /gespeichert/);
  assert.equal(/D\d\d/.test(aiPath.label), false);
  assert.equal(/D\d\d/.test(aiPath.statusDetail), false);
});
