// @ts-check
import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
/** @typedef {import("./config.js").Config} Config */
/** @typedef {import("./types.js").AlertRule} AlertRule */
/** @typedef {import("./types.js").DeliveryJob} DeliveryJob */

/**
 * @param {string} address
 * @returns {boolean}
 */
export function isPrivateAddress(address) {
  const version = isIP(address);
  if (version === 4) {
    const parts = address.split(".").map(Number);
    if (
      parts.length !== 4 ||
      parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
    )
      return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
    if (a === 192 && b === 88 && parts[2] === 99) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && parts[2] === 100) return true;
    if (a === 203 && b === 0 && parts[2] === 113) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const normalized = address.toLowerCase();
    if (normalized === "::" || normalized === "::1") return true;
    if (normalized.startsWith("::ffff:")) {
      const mapped = normalized.slice(7);
      return isIP(mapped) === 4 ? isPrivateAddress(mapped) : true;
    }
    const first = normalized.split(":")[0] ?? "";
    if (first.startsWith("fc") || first.startsWith("fd")) return true;
    if (
      first.startsWith("fe8") ||
      first.startsWith("fe9") ||
      first.startsWith("fea") ||
      first.startsWith("feb")
    )
      return true;
    if (first.startsWith("ff")) return true;
    if (normalized.startsWith("2001:db8:")) return true;
    return false;
  }
  return true;
}

/**
 * @param {string} value
 * @param {Config} config
 * @returns {URL}
 */
export function validateWebhookTarget(value, config) {
  /** @type {URL} */
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Webhook-URL ungültig.");
  }
  if (url.protocol !== "https:")
    throw new Error("Webhook muss HTTPS verwenden.");
  if (url.username || url.password)
    throw new Error("Webhook-URL darf keine Zugangsdaten enthalten.");
  if (url.port && url.port !== "443")
    throw new Error("Webhook darf nur Port 443 verwenden.");
  const hostname = url.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new Error("Webhook-Ziel ist lokal oder intern.");
  }
  if (!config.webhookHosts.includes(hostname)) {
    throw new Error(
      "Webhook-Ziel ist nicht freigegeben (ALERT_WEBHOOK_HOSTS).",
    );
  }
  if (isIP(hostname) && isPrivateAddress(hostname)) {
    throw new Error("Webhook-Ziel ist eine private Adresse.");
  }
  return url;
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function numericOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * @param {DeliveryJob} job
 * @returns {Record<string, unknown>}
 */
function buildPayload(job) {
  const event = job.event;
  /** @type {Record<string, unknown>} */
  const payload = {
    eventId: event.id,
    alertId: job.alertId,
    alertName: job.rule?.name ?? "",
    symbol: job.rule?.symbol ?? "",
    interval: job.rule?.interval ?? "",
    occurredAt: event.occurredAt,
    type: event.type ?? "alert",
    message: event.message ?? "",
    value: numericOrNull(event.value),
  };
  if (event.payload && typeof event.payload === "object") {
    for (const [key, value] of Object.entries(event.payload)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype")
        continue;
      if (
        !(key in payload) &&
        (value === null ||
          ["string", "number", "boolean"].includes(typeof value))
      ) {
        payload[key] = value;
      }
    }
  }
  return payload;
}

/**
 * @param {DeliveryJob} job
 * @param {Config} config
 * @param {AbortSignal} [signal]
 * @returns {Promise<{status: "sent" | "failed", httpStatus: number | null, error: string | null, attemptedAt: number}>}
 */
export async function deliverWebhook(job, config, signal) {
  const attemptedAt = Math.floor(Date.now() / 1000);
  /** @param {string} error @param {number | null} [httpStatus] */
  const failed = (error, httpStatus = null) => ({
    status: /** @type {"failed"} */ ("failed"),
    httpStatus,
    error: error.slice(0, 500),
    attemptedAt,
  });
  if (
    !job.rule ||
    job.rule.channel.type !== "webhook" ||
    !job.rule.channel.url
  ) {
    return failed("Webhook-Ziel fehlt in der Regel.");
  }
  if (config.webhookSecret.length < 16) {
    return failed(
      "Webhook-Signatur nicht konfiguriert (ALERT_WEBHOOK_SECRET).",
    );
  }
  let url;
  try {
    url = validateWebhookTarget(job.rule.channel.url, config);
  } catch (error) {
    return failed(
      error instanceof Error ? error.message : "Webhook-Ziel ungültig.",
    );
  }
  const hostname = url.hostname;
  if (!isIP(hostname)) {
    try {
      const addresses = await lookup(hostname, { all: true, verbatim: true });
      if (!addresses.length) return failed("Webhook-Host nicht auflösbar.");
      if (addresses.some((entry) => isPrivateAddress(entry.address))) {
        return failed("Webhook-Host löst auf eine private Adresse auf.");
      }
    } catch {
      return failed("Webhook-Host nicht auflösbar.");
    }
  } else if (isPrivateAddress(hostname)) {
    return failed("Webhook-Ziel ist eine private Adresse.");
  }

  const body = JSON.stringify(buildPayload(job));
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", config.webhookSecret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.webhookTimeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetch(url.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": `tapebell-alerts/${config.version}`,
        "X-Tapebell-Event": job.event.id,
        "X-Tapebell-Delivery": job.deliveryId,
        "X-Tapebell-Timestamp": String(timestamp),
        "X-Tapebell-Signature": `sha256=${signature}`,
      },
      body,
      redirect: "error",
      signal: controller.signal,
    });
    // Antwortkörper wird nicht gespeichert oder geloggt (kann fremde Daten enthalten).
    await response.body?.cancel().catch(() => undefined);
    if (response.ok) {
      return {
        status: /** @type {"sent"} */ ("sent"),
        httpStatus: response.status,
        error: null,
        attemptedAt,
      };
    }
    return failed(`Webhook HTTP ${response.status}.`, response.status);
  } catch (error) {
    if (controller.signal.aborted)
      return failed("Webhook-Zeitüberschreitung oder Abbruch.");
    return failed(
      error instanceof Error && error.name === "TypeError"
        ? "Webhook nicht erreichbar."
        : "Webhook-Zustellung fehlgeschlagen.",
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
