// @ts-check
import { createServer } from "node:http";
import { AlertApiClient } from "./api.js";
import { describeConfig, readConfig } from "./config.js";
import { deliverWebhook } from "./deliver.js";
import { errorResult, evaluateAlert } from "./evaluate.js";
import { createMarketFeed } from "./market.js";

/** @typedef {import("./types.js").LeasedAlert} LeasedAlert */
/** @typedef {import("./types.js").DeliveryJob} DeliveryJob */
/** @typedef {import("./types.js").TriggerCandidate} TriggerCandidate */
/**
 * @typedef {Object} LeaseResponse
 * @property {LeasedAlert[]} [alerts]
 * @property {DeliveryJob[]} [deliveries]
 */
/**
 * @typedef {Object} TriggerResponse
 * @property {string} [dedupeKey]
 * @property {boolean} [accepted]
 * @property {string} [eventId]
 * @property {string | null} [deliveryId]
 * @property {string} [reason]
 */
/**
 * @typedef {Object} CheckResponse
 * @property {boolean} [applied]
 * @property {{applied?: boolean, triggers?: TriggerResponse[]}[]} [results]
 */

/** @param {string} [event] @param {Record<string, unknown>} [fields] */
function log(event, fields = {}) {
  process.stdout.write(
    `${JSON.stringify({ time: new Date().toISOString(), service: "alerts", event, ...fields })}\n`,
  );
}

/** @param {unknown} error */
function errorText(error) {
  if (error instanceof Error) return error.message.slice(0, 300);
  return "Unbekannter Fehler.";
}

function setup() {
  const config = readConfig();
  const api = new AlertApiClient(config);
  const marketFeed = createMarketFeed(config);
  const shutdown = new AbortController();
  const startedAt = new Date().toISOString();
  /** @type {{startedAt: string, lastPollStartedAt: string | null, lastPollFinishedAt: string | null, lastSuccessfulContactAt: number | null, lastError: string | null, cycle: {checks: number, deliverySent: number, deliveryFailed: number, pendingDeliveries: number}}} */
  const state = {
    startedAt,
    lastPollStartedAt: null,
    lastPollFinishedAt: null,
    lastSuccessfulContactAt: null,
    lastError: null,
    cycle: {
      checks: 0,
      deliverySent: 0,
      deliveryFailed: 0,
      pendingDeliveries: 0,
    },
  };
  let stopped = false;
  let running = false;
  /** @type {NodeJS.Timeout | null} */
  let timer = null;

  const isReady = () => {
    const last = state.lastSuccessfulContactAt;
    return Boolean(
      last && Date.now() - last <= Math.max(config.pollMs * 3, 60_000),
    );
  };

  const healthServer = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (
      request.method === "GET" &&
      (url.pathname === "/healthz" || url.pathname === "/readyz")
    ) {
      const ready = isReady();
      const statusCode = url.pathname === "/readyz" && !ready ? 503 : 200;
      response.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(
        JSON.stringify({
          status: ready ? "ok" : "degraded",
          ready,
          workerId: config.workerId,
          version: config.version,
          startedAt: state.startedAt,
          lastPollStartedAt: state.lastPollStartedAt,
          lastPollFinishedAt: state.lastPollFinishedAt,
          lastSuccessfulContactAt: state.lastSuccessfulContactAt,
          lastError: state.lastError,
          cycle: state.cycle,
        }),
      );
      return;
    }
    response.writeHead(404, {
      "Content-Type": "application/json; charset=utf-8",
    });
    response.end(JSON.stringify({ error: "not_found" }));
  });

  async function cycle() {
    if (running || stopped) return;
    running = true;
    state.lastPollStartedAt = new Date().toISOString();
    state.cycle = {
      checks: 0,
      deliverySent: 0,
      deliveryFailed: 0,
      pendingDeliveries: 0,
    };
    let cycleError = null;
    try {
      const lease = /** @type {LeaseResponse} */ (
        await api.lease(
          {
            workerId: config.workerId,
            version: config.version,
            limit: config.limit,
            monitoringIntervalMs: config.pollMs,
          },
          shutdown.signal,
        )
      );
      state.lastSuccessfulContactAt = Date.now();
      const leasedAlerts = Array.isArray(lease.alerts) ? lease.alerts : [];
      const pendingLeases = Array.isArray(lease.deliveries)
        ? lease.deliveries
        : [];
      state.cycle.pendingDeliveries = pendingLeases.length;

      /** @type {import("./types.js").CheckResult[]} */
      const checkResults = [];
      /** @type {Map<string, DeliveryJob>} */
      const deliveryJobs = new Map();
      const jobKey = (/** @type {DeliveryJob} */ job) =>
        `${job.owner}|${job.alertId}|${job.eventId}|${job.deliveryId}`;
      for (const pending of pendingLeases) {
        deliveryJobs.set(jobKey(pending), pending);
      }

      for (const leased of leasedAlerts) {
        if (shutdown.signal.aborted) throw new Error("Dienst wird beendet.");
        const nowSec = Math.floor(Date.now() / 1000);
        try {
          const result = await evaluateAlert(
            leased,
            config,
            marketFeed,
            nowSec,
            shutdown.signal,
          );
          checkResults.push(result);
        } catch (error) {
          if (shutdown.signal.aborted) throw new Error("Dienst wird beendet.");
          checkResults.push(errorResult(leased, error, config, nowSec));
        }
      }
      if (shutdown.signal.aborted) throw new Error("Dienst wird beendet.");
      state.cycle.checks = checkResults.length;

      if (checkResults.length) {
        const response = /** @type {CheckResponse} */ (
          await api.checks(
            { workerId: config.workerId, results: checkResults },
            shutdown.signal,
          )
        );
        state.lastSuccessfulContactAt = Date.now();
        const responses = Array.isArray(response.results)
          ? response.results
          : [];
        for (let index = 0; index < checkResults.length; index++) {
          const check = checkResults[index];
          const applied = responses[index];
          const leased = leasedAlerts.find(
            (entry) =>
              entry.owner === check.owner && entry.id === check.alertId,
          );
          if (!applied || !applied.applied || !leased || !leased.rule) continue;
          const candidates = check.triggers ?? [];
          for (const triggerResponse of applied.triggers ?? []) {
            if (
              !triggerResponse.accepted ||
              !triggerResponse.deliveryId ||
              !triggerResponse.eventId
            )
              continue;
            const candidate = candidates.find(
              (item) => item.dedupeKey === triggerResponse.dedupeKey,
            );
            const eventId = triggerResponse.eventId;
            const deliveryId = triggerResponse.deliveryId;
            if (!candidate) continue;
            const job = {
              owner: check.owner,
              alertId: check.alertId,
              eventId,
              deliveryId,
              rule: leased.rule,
              event: {
                id: eventId,
                occurredAt: candidate.occurredAt,
                type: candidate.eventType,
                message: candidate.message,
                value: candidate.value,
                payload: candidate.payload,
              },
            };
            deliveryJobs.set(jobKey(job), job);
          }
        }
      }

      /** @type {unknown[]} */
      const deliveryResults = [];
      for (const job of deliveryJobs.values()) {
        const outcome = await deliverWebhook(job, config, shutdown.signal);
        if (outcome.status === "sent") state.cycle.deliverySent++;
        else state.cycle.deliveryFailed++;
        deliveryResults.push({
          owner: job.owner,
          alertId: job.alertId,
          eventId: job.eventId,
          deliveryId: job.deliveryId,
          ...outcome,
        });
      }
      if (deliveryResults.length) {
        await api.deliveries(
          { workerId: config.workerId, results: deliveryResults },
          shutdown.signal,
        );
        state.lastSuccessfulContactAt = Date.now();
      }
    } catch (error) {
      cycleError = errorText(error);
      state.lastError = cycleError;
    } finally {
      running = false;
      state.lastPollFinishedAt = new Date().toISOString();
      if (!cycleError) state.lastError = null;
      log(cycleError ? "cycle_error" : "cycle", {
        checks: state.cycle.checks,
        deliveriesSent: state.cycle.deliverySent,
        deliveriesFailed: state.cycle.deliveryFailed,
        error: cycleError,
      });
      if (!stopped) {
        timer = setTimeout(() => void cycle(), config.pollMs);
      }
    }
  }

  /** @param {string} signal */
  function stop(signal) {
    if (stopped) return;
    stopped = true;
    shutdown.abort();
    if (timer) clearTimeout(timer);
    healthServer.close(() => {
      log("stopped", { signal });
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5_000).unref();
  }

  healthServer.listen(config.port, config.host, () => {
    log("started", { config: describeConfig(config) });
    void cycle();
  });
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}

setup();
