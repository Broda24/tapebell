// @ts-check
import { companionUrl, serviceHeaders } from "./config.js";
/** @typedef {import("./config.js").Config} Config */

export class AlertApiError extends Error {
  /** @param {string} message @param {number | null} [status] */
  constructor(message, status = null) {
    super(message);
    this.name = "AlertApiError";
    this.status = status;
  }
}

export class AlertApiClient {
  /** @param {Config} config */
  constructor(config) {
    this.config = config;
  }

  /**
   * @param {string} path
   * @param {unknown} body
   * @param {AbortSignal} [signal]
   */
  async post(path, body, signal) {
    let target;
    try {
      target = companionUrl(this.config, path);
    } catch {
      throw new AlertApiError("Alarm-API: Nicht erlaubter Companion-Pfad.");
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      this.config.httpTimeoutMs,
    );
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await fetch(target, {
        method: "POST",
        headers: serviceHeaders(this.config, true),
        body: JSON.stringify(body),
        redirect: "error",
        signal: controller.signal,
      });
      const text = await response.text();
      let parsed = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      if (!response.ok) {
        const message =
          parsed &&
          typeof parsed === "object" &&
          "message" in parsed &&
          typeof parsed.message === "string"
            ? parsed.message.slice(0, 200)
            : `HTTP ${response.status}`;
        throw new AlertApiError(`Alarm-API: ${message}`, response.status);
      }
      if (parsed === null || typeof parsed !== "object") {
        throw new AlertApiError(
          "Alarm-API lieferte keine JSON-Antwort.",
          response.status,
        );
      }
      return parsed;
    } catch (error) {
      if (error instanceof AlertApiError) throw error;
      if (controller.signal.aborted)
        throw new AlertApiError("Alarm-API: Zeitüberschreitung oder Abbruch.");
      throw new AlertApiError("Alarm-API nicht erreichbar.");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /** @param {{workerId: string, version: string, limit: number, monitoringIntervalMs: number}} body @param {AbortSignal} [signal] */
  lease(body, signal) {
    return this.post("/api/pine/companion/lease", body, signal);
  }

  /** @param {{workerId: string, results: unknown[]}} body @param {AbortSignal} [signal] */
  checks(body, signal) {
    return this.post("/api/pine/companion/checks", body, signal);
  }

  /** @param {{workerId: string, results: unknown[]}} body @param {AbortSignal} [signal] */
  deliveries(body, signal) {
    return this.post("/api/pine/companion/deliveries", body, signal);
  }
}
