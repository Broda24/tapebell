import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Context } from "../context";
import { envValue } from "./http";
import { loadSettings } from "./settings";

/**
 * Server-side storage for the Alpaca market-data credentials configured in D20.
 *
 * - Plaintext credentials only live in request/process memory and are sent only
 *   to https://data.alpaca.markets (existing alpaca.ts host guard).
 * - PostgreSQL stores only an AES-256-GCM envelope bound to owner/provider/version.
 * - The random 32-byte master key is separate from PostgreSQL: either the
 *   explicit stack secret MARKET_MASTER_KEY or a 0600 file in the persistent
 *   Docker volume (MARKET_MASTER_KEY_FILE). Environment variables
 *   ALPACA_API_KEY/ALPACA_API_SECRET remain the fallback if nothing is stored.
 */

const DEFAULT_KEY_FILE = "/home/node/.tapebell-secrets/master.key";
const KEY_BYTES = 32;
const ENVELOPE_VERSION = 1;
const KDF_INFO = "tapebell:market:alpaca-credentials:v1";
const AAD_PREFIX = "tapebell:market:alpaca:v1:";
const ASSISTANT_PROVIDER_KDF_INFO = "tapebell:assistant:ai-provider:v1";
const ASSISTANT_PROVIDER_AAD_PREFIX = "tapebell:assistant:ai-provider:v1:";

interface SecretScope {
  kdfInfo: string;
  aadPrefix: string;
  maxCtBytes: number;
}

const ALPACA_SCOPE: SecretScope = {
  kdfInfo: KDF_INFO,
  aadPrefix: AAD_PREFIX,
  maxCtBytes: 1024,
};

const ASSISTANT_PROVIDER_SCOPE: SecretScope = {
  kdfInfo: ASSISTANT_PROVIDER_KDF_INFO,
  aadPrefix: ASSISTANT_PROVIDER_AAD_PREFIX,
  maxCtBytes: 16384,
};
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

export type MasterKeySource =
  | "stack_secret"
  | "volume_file"
  | "volume_file_pending"
  | "invalid"
  | "unavailable";

export interface MasterKeyInfo {
  source: MasterKeySource;
  /** True when the key is currently usable for decrypting stored credentials. */
  ready: boolean;
  /** True when a new credential can be encrypted (file may be created lazily). */
  writable: boolean;
  detail: string;
}

export interface AlpacaCredentialStatus {
  configured: boolean;
  source: "stored" | "env" | "none";
  stored: boolean;
  storedReadable: boolean;
  storedUpdatedAt: number | null;
  envAvailable: boolean;
  envPartial: boolean;
  storageError: boolean;
  masterKey: MasterKeyInfo;
}

export interface ResolvedAlpacaCredentials {
  status: AlpacaCredentialStatus;
  credentials: {
    key: string;
    secret: string;
    source: "stored" | "env";
  } | null;
}

interface MasterKeyState extends MasterKeyInfo {
  key: Buffer | null;
}

interface SecretRow {
  envelope: string;
  updated_at: number;
}

interface Envelope {
  v: number;
  alg: string;
  kdf: string;
  salt: string;
  iv: string;
  tag: string;
  ct: string;
}

type KeyFileResult =
  | { state: "ok"; key: Buffer }
  | { state: "missing" }
  | { state: "invalid" | "unavailable"; detail: string };

/** Accepts 64 hex characters or 32 bytes as Base64/Base64url. */
export function parseMasterKey(raw: string): Buffer | null {
  const value = raw.trim();
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    key = Buffer.from(value, "hex");
  } else if (
    /^[A-Za-z0-9+/]{43}=?$/.test(value) ||
    /^[A-Za-z0-9_-]{43}=?$/.test(value)
  ) {
    key =
      value.includes("-") || value.includes("_")
        ? Buffer.from(value.replace(/=+$/, ""), "base64url")
        : Buffer.from(value, "base64");
  }
  if (!key || key.length !== KEY_BYTES) {
    key?.fill(0);
    return null;
  }
  return key;
}

/** API Key ID: trimmed visible ASCII, 8–128 characters, no whitespace/control. */
export function validateAlpacaKeyId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length < 8 || trimmed.length > 128) return null;
  return /^[\x21-\x7e]+$/.test(trimmed) ? trimmed : null;
}

/** API Secret: trimmed visible ASCII, 16–256 characters, no whitespace/control. */
export function validateAlpacaSecret(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length < 16 || trimmed.length > 256) return null;
  return /^[\x21-\x7e]+$/.test(trimmed) ? trimmed : null;
}

function keyFilePath(ctx: Context): string {
  return resolve(envValue(ctx, "MARKET_MASTER_KEY_FILE") ?? DEFAULT_KEY_FILE);
}

async function readKeyFile(path: string): Promise<KeyFileResult> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { state: "missing" };
    if (code === "ELOOP") {
      return {
        state: "invalid",
        detail: "Masterkey-Datei ist ein symbolischer Link und wird abgelehnt.",
      };
    }
    return {
      state: "unavailable",
      detail:
        "Masterkey-Datei kann nicht gelesen werden (Volume/Rechte prüfen).",
    };
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      return {
        state: "invalid",
        detail: "Masterkey-Pfad ist keine reguläre Datei.",
      };
    }
    if (info.size <= 0 || info.size > 512) {
      return {
        state: "invalid",
        detail: "Masterkey-Datei hat ein ungültiges Format.",
      };
    }
    if ((info.mode & 0o077) !== 0) {
      return {
        state: "invalid",
        detail:
          "Masterkey-Datei ist für Gruppe oder Andere zugänglich; Rechte auf 0600 setzen.",
      };
    }
    const raw = await handle.readFile("utf8");
    const key = parseMasterKey(raw);
    if (!key) {
      return {
        state: "invalid",
        detail: "Masterkey-Datei enthält keinen gültigen 32-Byte-Schlüssel.",
      };
    }
    return { state: "ok", key };
  } catch {
    return {
      state: "unavailable",
      detail:
        "Masterkey-Datei kann nicht gelesen werden (Volume/Rechte prüfen).",
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function createKeyFile(path: string): Promise<KeyFileResult> {
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  } catch {
    return {
      state: "unavailable",
      detail:
        "Masterkey-Verzeichnis kann nicht angelegt werden (beschreibbares Volume prüfen).",
    };
  }
  const key = randomBytes(KEY_BYTES);
  let handle;
  try {
    handle = await open(
      path,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
  } catch (error) {
    key.fill(0);
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return readKeyFile(path);
    return {
      state: "unavailable",
      detail:
        "Masterkey-Datei kann im persistenten Volume nicht angelegt werden (Schreibrechte/Volume prüfen).",
    };
  }
  try {
    await handle.writeFile(`${key.toString("base64url")}\n`, "utf8");
    await handle.chmod(0o600);
    await handle.sync();
    return { state: "ok", key };
  } catch {
    key.fill(0);
    await unlink(path).catch(() => undefined);
    return {
      state: "unavailable",
      detail: "Masterkey-Datei kann nicht geschrieben werden.",
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function loadMasterKey(
  ctx: Context,
  create: boolean,
): Promise<MasterKeyState> {
  const explicit = envValue(ctx, "MARKET_MASTER_KEY");
  if (explicit) {
    const key = parseMasterKey(explicit);
    if (!key) {
      return {
        source: "invalid",
        ready: false,
        writable: false,
        key: null,
        detail:
          "MARKET_MASTER_KEY ist ungültig. Erwartet werden 32 Byte als 64 Hexzeichen oder Base64/Base64url.",
      };
    }
    return {
      source: "stack_secret",
      ready: true,
      writable: true,
      key,
      detail: "Explizites Stack-Secret MARKET_MASTER_KEY ist aktiv.",
    };
  }
  const path = keyFilePath(ctx);
  let result = await readKeyFile(path);
  if (result.state === "missing") {
    if (!create) {
      return {
        source: "volume_file_pending",
        ready: false,
        writable: true,
        key: null,
        detail: `Zufälliger Masterkey wird beim ersten Speichern im persistenten Volume erzeugt (${path}).`,
      };
    }
    result = await createKeyFile(path);
  }
  if (result.state === "ok") {
    return {
      source: "volume_file",
      ready: true,
      writable: true,
      key: result.key,
      detail: `Zufälliger Masterkey im persistenten Volume (${path}).`,
    };
  }
  if (result.state === "missing") {
    return {
      source: "unavailable",
      ready: false,
      writable: false,
      key: null,
      detail:
        "Masterkey-Datei fehlt und konnte im persistenten Volume nicht angelegt werden.",
    };
  }
  return {
    source: result.state === "invalid" ? "invalid" : "unavailable",
    ready: false,
    writable: false,
    key: null,
    detail: result.detail,
  };
}

function aadFor(owner: string, prefix = AAD_PREFIX): Buffer {
  return Buffer.from(`${prefix}${owner}`, "utf8");
}

function deriveKey(master: Buffer, salt: Buffer, info = KDF_INFO): Buffer {
  return Buffer.from(
    hkdfSync("sha256", master, salt, Buffer.from(info, "utf8"), KEY_BYTES),
  );
}

function encodeB64Url(value: Buffer): string {
  return value.toString("base64url");
}

function decodeB64Url(value: unknown, min: number, max: number): Buffer | null {
  if (typeof value !== "string" || !B64URL_RE.test(value)) return null;
  const buffer = Buffer.from(value, "base64url");
  if (buffer.length < min || buffer.length > max) return null;
  if (encodeB64Url(buffer) !== value) return null;
  return buffer;
}

function encryptEnvelope(
  owner: string,
  payload: Record<string, unknown>,
  master: Buffer,
  scope: SecretScope = ALPACA_SCOPE,
): Envelope {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(master, salt, scope.kdfInfo);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv, {
      authTagLength: 16,
    });
    cipher.setAAD(aadFor(owner, scope.aadPrefix));
    const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      v: ENVELOPE_VERSION,
      alg: "A256GCM",
      kdf: "HKDF-SHA256",
      salt: encodeB64Url(salt),
      iv: encodeB64Url(iv),
      tag: encodeB64Url(tag),
      ct: encodeB64Url(ct),
    };
  } finally {
    plaintext.fill(0);
    key.fill(0);
  }
}

function decryptEnvelope(
  owner: string,
  raw: unknown,
  master: Buffer,
  scope: SecretScope = ALPACA_SCOPE,
): Record<string, unknown> | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    return null;
  const envelope = raw as Partial<Envelope>;
  if (
    envelope.v !== ENVELOPE_VERSION ||
    envelope.alg !== "A256GCM" ||
    envelope.kdf !== "HKDF-SHA256"
  ) {
    return null;
  }
  const salt = decodeB64Url(envelope.salt, 16, 16);
  const iv = decodeB64Url(envelope.iv, 12, 12);
  const tag = decodeB64Url(envelope.tag, 16, 16);
  const ct = decodeB64Url(envelope.ct, 2, scope.maxCtBytes);
  if (!salt || !iv || !tag || !ct) return null;
  const key = deriveKey(master, salt, scope.kdfInfo);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv, {
      authTagLength: 16,
    });
    decipher.setAAD(aadFor(owner, scope.aadPrefix));
    decipher.setAuthTag(tag);
    const output = Buffer.concat([decipher.update(ct), decipher.final()]);
    try {
      const parsed: unknown = JSON.parse(output.toString("utf8"));
      if (
        parsed === null ||
        typeof parsed !== "object" ||
        Array.isArray(parsed)
      ) {
        return null;
      }
      return parsed as Record<string, unknown>;
    } catch {
      return null;
    } finally {
      output.fill(0);
    }
  } catch {
    return null;
  } finally {
    key.fill(0);
    salt.fill(0);
    iv.fill(0);
    tag.fill(0);
    ct.fill(0);
  }
}

async function readSecretRow(
  ctx: Context,
): Promise<{ ok: true; row: SecretRow | null } | { ok: false }> {
  try {
    const row = await ctx.db
      .prepare(
        "SELECT envelope, updated_at FROM market_secrets WHERE owner=? AND provider='alpaca'",
      )
      .bind(ctx.owner)
      .first<SecretRow>();
    return { ok: true, row: row ?? null };
  } catch {
    return { ok: false };
  }
}

/**
 * Reads stored ciphertext (if any), decrypts it when the master key allows it,
 * and falls back to ALPACA_API_KEY/ALPACA_API_SECRET in the environment.
 * Never returns ciphertext or key material in `status`.
 */
export async function resolveAlpacaCredentials(
  ctx: Context,
): Promise<ResolvedAlpacaCredentials> {
  const envKey = envValue(ctx, "ALPACA_API_KEY");
  const envSecret = envValue(ctx, "ALPACA_API_SECRET");
  const envAvailable = Boolean(envKey && envSecret);
  const envPartial = Boolean(envKey) !== Boolean(envSecret);
  const rowResult = await readSecretRow(ctx);
  const master = await loadMasterKey(ctx, false);
  let stored = false;
  let storedReadable = false;
  let storedUpdatedAt: number | null = null;
  let credentials: ResolvedAlpacaCredentials["credentials"] = null;

  if (rowResult.ok && rowResult.row) {
    stored = true;
    storedUpdatedAt = rowResult.row.updated_at;
    if (master.key) {
      try {
        const parsed: unknown = JSON.parse(rowResult.row.envelope);
        const payload = decryptEnvelope(ctx.owner, parsed, master.key);
        const parsedKey = payload ? validateAlpacaKeyId(payload.key) : null;
        const parsedSecret = payload
          ? validateAlpacaSecret(payload.secret)
          : null;
        if (parsedKey && parsedSecret) {
          storedReadable = true;
          credentials = {
            key: parsedKey,
            secret: parsedSecret,
            source: "stored",
          };
        }
      } catch {
        storedReadable = false;
      }
    }
  }
  if (!credentials && envAvailable && envKey && envSecret) {
    credentials = { key: envKey, secret: envSecret, source: "env" };
  }
  master.key?.fill(0);

  const status: AlpacaCredentialStatus = {
    configured: credentials !== null,
    source: credentials?.source ?? "none",
    stored,
    storedReadable,
    storedUpdatedAt,
    envAvailable,
    envPartial,
    storageError: !rowResult.ok,
    masterKey: {
      source: master.source,
      ready: master.ready,
      writable: master.writable,
      detail: master.detail,
    },
  };
  return { status, credentials };
}

export type SaveCredentialsResult =
  | { ok: true }
  | {
      ok: false;
      reason: "master_key_invalid" | "master_key_unavailable" | "storage";
    };

export async function saveAlpacaCredentials(
  ctx: Context,
  key: string,
  secret: string,
  feed?: "iex" | "sip",
): Promise<SaveCredentialsResult> {
  const master = await loadMasterKey(ctx, true);
  if (!master.key) {
    return {
      ok: false,
      reason:
        master.source === "invalid"
          ? "master_key_invalid"
          : "master_key_unavailable",
    };
  }
  try {
    const envelope = encryptEnvelope(ctx.owner, { key, secret }, master.key);
    const now = Date.now();
    const statements = [
      ctx.db
        .prepare(
          "INSERT INTO market_secrets(owner, provider, envelope, version, created_at, updated_at) VALUES(?, 'alpaca', ?, 1, ?, ?) ON CONFLICT(owner, provider) DO UPDATE SET envelope=excluded.envelope, version=market_secrets.version+1, updated_at=excluded.updated_at",
        )
        .bind(ctx.owner, JSON.stringify(envelope), now, now),
    ];
    if (feed) {
      statements.push(
        ctx.db
          .prepare(
            "INSERT INTO market_settings(owner, preferred, alpaca_feed, alpaca_enabled, yfinance_enabled, updated_at) VALUES(?, 'auto', ?, 1, 1, ?) ON CONFLICT(owner) DO UPDATE SET alpaca_feed=excluded.alpaca_feed, updated_at=excluded.updated_at",
          )
          .bind(ctx.owner, feed, now),
      );
    }
    await ctx.db.batch(statements);
    return { ok: true };
  } catch {
    return { ok: false, reason: "storage" };
  } finally {
    master.key.fill(0);
  }
}

export async function deleteAlpacaCredentials(
  ctx: Context,
): Promise<{ ok: true } | { ok: false; reason: "storage" }> {
  try {
    await ctx.db
      .prepare("DELETE FROM market_secrets WHERE owner=? AND provider='alpaca'")
      .bind(ctx.owner)
      .run();
    return { ok: true };
  } catch {
    return { ok: false, reason: "storage" };
  }
}

export type SecretPayloadPurpose = "assistant-ai-provider";

function scopeForPurpose(purpose: SecretPayloadPurpose): SecretScope {
  return purpose === "assistant-ai-provider"
    ? ASSISTANT_PROVIDER_SCOPE
    : ALPACA_SCOPE;
}

/**
 * Encrypts a small string-only payload with the existing server master key
 * (MARKET_MASTER_KEY or the 0600 file in the persistent volume). Ciphertext is
 * bound to purpose and owner; no plaintext or key material leaves this module.
 */
export async function encryptSecretPayload(
  ctx: Context,
  purpose: SecretPayloadPurpose,
  payload: Record<string, string>,
): Promise<
  | { ok: true; envelope: string }
  | { ok: false; reason: "master_key_invalid" | "master_key_unavailable" }
> {
  const master = await loadMasterKey(ctx, true);
  if (!master.key) {
    return {
      ok: false,
      reason:
        master.source === "invalid"
          ? "master_key_invalid"
          : "master_key_unavailable",
    };
  }
  try {
    const envelope = encryptEnvelope(
      ctx.owner,
      payload,
      master.key,
      scopeForPurpose(purpose),
    );
    return { ok: true, envelope: JSON.stringify(envelope) };
  } finally {
    master.key.fill(0);
  }
}

/** Decrypts a string-only payload; returns null on any key/format mismatch. */
export async function decryptSecretPayload(
  ctx: Context,
  purpose: SecretPayloadPurpose,
  envelopeText: string,
): Promise<Record<string, string> | null> {
  const master = await loadMasterKey(ctx, false);
  if (!master.key) return null;
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(envelopeText);
    } catch {
      return null;
    }
    const record = decryptEnvelope(
      ctx.owner,
      parsed,
      master.key,
      scopeForPurpose(purpose),
    );
    if (!record) return null;
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(record)) {
      if (typeof value !== "string") return null;
      result[key] = value;
    }
    return result;
  } finally {
    master.key.fill(0);
  }
}

/**
 * Request-scoped environment overlay for modules that still read ALPACA_* from
 * Context.env (finance D12, insights). Stored D20 credentials take precedence
 * over ENV; a feed saved in D20 takes precedence over ALPACA_FEED. The overlay
 * is a fresh object per request and is never serialized or logged.
 */
export async function alpacaEnvForRequest(
  ctx: Context,
  moduleName: "finance" | "insights" = "finance",
): Promise<Record<string, string | undefined>> {
  try {
    let overlay: Record<string, string | undefined> | null = null;
    const resolved = await resolveAlpacaCredentials(ctx);
    if (resolved.credentials?.source === "stored") {
      overlay = {
        ...ctx.env,
        ALPACA_API_KEY: resolved.credentials.key,
        ALPACA_API_SECRET: resolved.credentials.secret,
      };
    }
    const settings = await loadSettings(ctx);
    if (settings.updatedAt !== null) {
      overlay ??= { ...ctx.env };
      overlay.ALPACA_FEED = settings.alpacaFeed;
      // D20 provider toggles are authoritative for the request-scoped
      // environment of modules that read ALPACA_*/MARKET_COMPANION_TOKEN
      // directly (insights, finance). Module calls via readInternal inherit
      // this overlay and therefore observe the same disabled provider.
      if (!settings.alpacaEnabled) {
        overlay.ALPACA_API_KEY = "";
        overlay.ALPACA_API_SECRET = "";
      }
      if (!settings.yfinanceEnabled) {
        overlay.MARKET_COMPANION_TOKEN = "";
      }
      if (moduleName === "insights") {
        // Routing preference: when yfinance is preferred, insights must not
        // take the direct Alpaca snapshot/bars shortcut. It uses the shared
        // market route instead, which applies the full routing policy and
        // fallback order.
        overlay.TAPEBELL_INSIGHTS_PREFER_YFINANCE =
          settings.preferred === "yfinance" ? "1" : "";
      }
    }
    return overlay ?? ctx.env;
  } catch {
    return ctx.env;
  }
}
