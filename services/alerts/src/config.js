// @ts-check
import { hostname } from "node:os";

/** @typedef {"worker" | "alpaca"} DataSource */
/**
 * @typedef {Object} SessionWindows
 * @property {string} timezone
 * @property {string} regular
 * @property {string} extended
 */
/**
 * @typedef {Object} Config
 * @property {string} apiUrl
 * @property {string} serviceToken
 * @property {string} workerId
 * @property {number} port
 * @property {string} host
 * @property {number} pollMs
 * @property {number} limit
 * @property {number} httpTimeoutMs
 * @property {number} pineTimeoutMs
 * @property {string} version
 * @property {DataSource} dataSource
 * @property {string} workerMarketUrl
 * @property {string} alpacaDataUrl
 * @property {string} alpacaApiKey
 * @property {string} alpacaApiSecret
 * @property {string} alpacaFeed
 * @property {string} alpacaAdjustment
 * @property {boolean} alpacaIexDelayed
 * @property {boolean} alpacaSipRealtime
 * @property {string[]} webhookHosts
 * @property {string} webhookSecret
 * @property {number} webhookTimeoutMs
 * @property {SessionWindows | null} session
 */

export const COMPANION_PATHS = [
  "/api/pine/companion/lease",
  "/api/pine/companion/checks",
  "/api/pine/companion/deliveries",
];
export const MARKET_BARS_PATH = "/api/market/bars";

/** @param {string} hostname */
function isLoopbackHost(hostname) {
  const value = hostname.toLowerCase();
  return (
    value === "localhost" ||
    value === "127.0.0.1" ||
    value === "[::1]" ||
    value === "::1"
  );
}

/**
 * Prüft eine Basis-URL: keine Zugangsdaten, kein Pfad/Query/Fragment, remote nur HTTPS.
 * @param {string} value
 * @param {string} name
 * @param {boolean} allowPath
 * @returns {URL}
 */
function parseBaseUrl(value, name, allowPath = false) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} ist keine gültige URL.`);
  }
  if (url.username || url.password)
    throw new Error(`${name} darf keine Zugangsdaten enthalten.`);
  if (url.search || url.hash)
    throw new Error(
      `${name} darf keine Query- oder Fragmentanteile enthalten.`,
    );
  if (!allowPath && url.pathname !== "/" && url.pathname !== "") {
    throw new Error(`${name} darf keinen Pfad enthalten.`);
  }
  if (url.protocol === "https:") return url;
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return url;
  throw new Error(`${name} muss HTTPS verwenden (HTTP nur für Loopback).`);
}

/**
 * Die interne App ist ausschließlich über Loopback erreichbar.
 * @param {string} value
 * @param {string} name
 * @returns {URL}
 */
function parseLoopbackBaseUrl(value, name) {
  const url = parseBaseUrl(value, name);
  if (!isLoopbackHost(url.hostname)) {
    throw new Error(
      `${name} muss auf Loopback zeigen (127.0.0.1, localhost oder ::1).`,
    );
  }
  return url;
}

/**
 * Header für Aufrufe der internen App: ausschließlich Diensttoken.
 * @param {Config} config
 * @param {boolean} [withJson]
 * @returns {Record<string, string>}
 */
export function serviceHeaders(config, withJson = false) {
  /** @type {Record<string, string>} */
  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${config.serviceToken}`,
    "X-Tapebell-Service": "alerts",
  };
  if (withJson) headers["Content-Type"] = "application/json";
  return headers;
}

/**
 * Baut eine ausschließlich erlaubte Companion-URL auf ALERT_API_URL.
 * @param {Config} config
 * @param {string} pathname
 * @returns {string}
 */
export function companionUrl(config, pathname) {
  if (!COMPANION_PATHS.includes(pathname))
    throw new Error("Nicht erlaubter Companion-Pfad.");
  const target = new URL(pathname, `${config.apiUrl}/`);
  if (
    target.origin !== config.apiUrl ||
    target.pathname !== pathname ||
    target.search ||
    target.hash
  ) {
    throw new Error("Companion-Ziel weicht von ALERT_API_URL ab.");
  }
  return target.toString();
}

/**
 * Baut die exakte Worker-Bars-URL auf ALERT_API_URL mit Symbol/Intervall-Query.
 * @param {Config} config
 * @param {string} symbol
 * @param {string} interval
 * @returns {string}
 */
export function marketBarsUrl(config, symbol, interval) {
  const base = new URL(config.workerMarketUrl);
  if (
    base.origin !== config.apiUrl ||
    base.pathname !== MARKET_BARS_PATH ||
    base.search ||
    base.hash
  ) {
    throw new Error("Marktdaten-Ziel weicht von ALERT_API_URL ab.");
  }
  const target = new URL(config.workerMarketUrl);
  target.searchParams.set("symbol", symbol);
  target.searchParams.set("interval", interval);
  return target.toString();
}

/** @param {Record<string, string | undefined>} env */
export function readConfig(env = process.env) {
  /** @param {string} name @param {string} [fallback] */
  const text = (name, fallback = "") => (env[name] ?? fallback).trim();
  const apiUrlRaw = text("ALERT_API_URL").replace(/\/+$/, "");
  if (!apiUrlRaw) throw new Error("ALERT_API_URL fehlt.");
  const apiUrl = parseLoopbackBaseUrl(apiUrlRaw, "ALERT_API_URL");
  const normalizedApiUrl = apiUrl.origin;

  const serviceToken = text("PINE_SERVICE_TOKEN");
  if (serviceToken.length < 32)
    throw new Error("PINE_SERVICE_TOKEN fehlt oder ist kürzer als 32 Zeichen.");

  const host = text("ALERT_BIND_HOST", "127.0.0.1");
  if (
    host !== "127.0.0.1" &&
    host !== "::1" &&
    host.toLowerCase() !== "localhost"
  ) {
    throw new Error(
      "ALERT_BIND_HOST muss eine Loopback-Adresse sein (127.0.0.1, ::1 oder localhost).",
    );
  }

  /** @param {string} name @param {number} fallback @param {number} min @param {number} max */
  const integer = (name, fallback, min, max) => {
    const raw = text(name);
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(
        `${name} muss eine ganze Zahl zwischen ${min} und ${max} sein.`,
      );
    }
    return value;
  };
  /** @param {string} name @param {boolean} fallback */
  const boolean = (name, fallback) => {
    const raw = text(name).toLowerCase();
    if (!raw) return fallback;
    if (raw === "true") return true;
    if (raw === "false") return false;
    throw new Error(`${name} muss true oder false sein.`);
  };

  const dataSourceRaw = text("ALERT_DATA_SOURCE", "worker");
  if (dataSourceRaw !== "worker" && dataSourceRaw !== "alpaca") {
    throw new Error("ALERT_DATA_SOURCE muss worker oder alpaca sein.");
  }
  /** @type {DataSource} */
  const dataSource = dataSourceRaw;

  const defaultMarketUrl = `${normalizedApiUrl}${MARKET_BARS_PATH}`;
  const configuredMarketUrl = text("ALERT_MARKET_BARS_URL", defaultMarketUrl);
  const marketCheck = parseBaseUrl(
    configuredMarketUrl,
    "ALERT_MARKET_BARS_URL",
    true,
  );
  if (
    marketCheck.origin !== normalizedApiUrl ||
    marketCheck.pathname !== MARKET_BARS_PATH
  ) {
    throw new Error(
      `ALERT_MARKET_BARS_URL muss exakt ${defaultMarketUrl} entsprechen.`,
    );
  }
  const workerMarketUrl = defaultMarketUrl;

  const alpacaDataUrlParsed = parseBaseUrl(
    text("ALPACA_DATA_URL", "https://data.alpaca.markets"),
    "ALPACA_DATA_URL",
  );
  const alpacaDataUrl = alpacaDataUrlParsed.origin;
  if (alpacaDataUrl !== "https://data.alpaca.markets")
    throw new Error("Nur der Alpaca-Marktdatenhost ist zulässig.");

  const alpacaFeed = text("ALPACA_FEED", "iex").toLowerCase();
  if (!/^[a-z0-9_-]{1,20}$/.test(alpacaFeed))
    throw new Error("ALPACA_FEED ungültig.");
  const alpacaAdjustment = text("ALPACA_ADJUSTMENT", "split").toLowerCase();
  if (!["raw", "split", "all"].includes(alpacaAdjustment)) {
    throw new Error("ALPACA_ADJUSTMENT muss raw, split oder all sein.");
  }
  const alpacaIexDelayed = boolean("ALPACA_IEX_DELAYED", false);
  const alpacaSipRealtime = boolean("ALPACA_SIP_REALTIME", false);
  const alpacaApiKey = text("ALPACA_API_KEY");
  const alpacaApiSecret = text("ALPACA_API_SECRET");
  if (dataSource === "alpaca" && (!alpacaApiKey || !alpacaApiSecret)) {
    throw new Error(
      "ALPACA_API_KEY und ALPACA_API_SECRET sind für ALERT_DATA_SOURCE=alpaca erforderlich.",
    );
  }

  const webhookHosts = text("ALERT_WEBHOOK_HOSTS")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const webhookSecret = text("ALERT_WEBHOOK_SECRET");
  const sessionTimezone = text("ALERT_SESSION_TIMEZONE");
  const regular = text("ALERT_REGULAR_SESSION", "0930-1600");
  const extended = text("ALERT_EXTENDED_SESSION", "0400-2000");
  /** @type {SessionWindows | null} */
  let session = null;
  if (sessionTimezone) {
    if (!/^\d{4}-\d{4}$/.test(regular) || !/^\d{4}-\d{4}$/.test(extended)) {
      throw new Error("Sessionfenster müssen im Format HHMM-HHMM vorliegen.");
    }
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: sessionTimezone }).format(
        new Date(),
      );
    } catch {
      throw new Error(
        "ALERT_SESSION_TIMEZONE ist keine gültige IANA-Zeitzone.",
      );
    }
    session = { timezone: sessionTimezone, regular, extended };
  }

  const workerId = text("ALERT_WORKER_ID", `${hostname()}-${process.pid}`);
  if (workerId.length > 80) throw new Error("ALERT_WORKER_ID ist zu lang.");

  /** @type {Config} */
  const config = {
    apiUrl: normalizedApiUrl,
    serviceToken,
    workerId,
    port: integer("ALERT_PORT", 8788, 1, 65535),
    host,
    pollMs: integer("ALERT_POLL_MS", 30_000, 5_000, 3_600_000),
    limit: integer("ALERT_LEASE_LIMIT", 20, 1, 50),
    httpTimeoutMs: integer("ALERT_HTTP_TIMEOUT_MS", 15_000, 1_000, 60_000),
    pineTimeoutMs: integer("ALERT_PINE_TIMEOUT_MS", 5_000, 500, 60_000),
    version: "0.9.13",
    dataSource,
    workerMarketUrl,
    alpacaDataUrl,
    alpacaApiKey,
    alpacaApiSecret,
    alpacaFeed,
    alpacaAdjustment,
    alpacaIexDelayed,
    alpacaSipRealtime,
    webhookHosts,
    webhookSecret,
    webhookTimeoutMs: integer("ALERT_WEBHOOK_TIMEOUT_MS", 5_000, 1_000, 30_000),
    session,
  };
  return config;
}

/** @param {Config} config */
export function describeConfig(config) {
  return {
    apiUrl: config.apiUrl,
    workerId: config.workerId,
    port: config.port,
    host: config.host,
    pollMs: config.pollMs,
    limit: config.limit,
    pineTimeoutMs: config.pineTimeoutMs,
    dataSource: config.dataSource,
    workerMarketUrl: config.workerMarketUrl,
    alpacaDataUrl: config.dataSource === "alpaca" ? config.alpacaDataUrl : null,
    alpacaFeed: config.dataSource === "alpaca" ? config.alpacaFeed : null,
    alpacaAdjustment:
      config.dataSource === "alpaca" ? config.alpacaAdjustment : null,
    alpacaDelayed:
      config.dataSource === "alpaca"
        ? config.alpacaFeed === "sip"
          ? !config.alpacaSipRealtime
          : config.alpacaFeed === "iex"
            ? config.alpacaIexDelayed
            : true
        : null,
    webhookHosts: config.webhookHosts.length,
    webhookSigningConfigured: config.webhookSecret.length >= 16,
    sessionFilterConfigured: Boolean(config.session),
    serviceTokenConfigured: true,
    alpacaKeysConfigured: Boolean(
      config.alpacaApiKey && config.alpacaApiSecret,
    ),
  };
}
