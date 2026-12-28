// @ts-check
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
/** @typedef {import("./config.js").Config} Config */
/** @typedef {import("./types.js").LeasedAlert} LeasedAlert */
/** @typedef {import("./types.js").AlertRule} AlertRule */
/** @typedef {import("./types.js").TriggerCandidate} TriggerCandidate */
/** @typedef {import("./types.js").CheckResult} CheckResult */
/** @typedef {import("./market.js").MarketFeed} MarketFeed */
/** @typedef {import("./market.js").MarketBar} MarketBar */
/** @typedef {import("./market.js").MarketResult} MarketResult */
/**
 * @typedef {Object} PineWorkerAlert
 * @property {string} type
 * @property {string} id
 * @property {string} message
 * @property {number} bar_index
 * @property {number | null} time
 */
/**
 * @typedef {Object} PineWorkerResult
 * @property {PineWorkerAlert[]} alerts
 */
import {
  applySessionFilter,
  approximateCloseTime,
  barsToKlines,
  intervalMs,
  normalizeInterval,
} from "./market.js";

const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/;

/**
 * @param {Record<string, unknown>} state
 * @param {string} key
 * @returns {number | null}
 */
function numberField(state, key) {
  const value = state[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * @param {AlertRule} rule
 * @param {Record<string, unknown>} state
 * @param {number} occurredAt
 */
function canTrigger(rule, state, occurredAt) {
  if (rule.repeat === "once" && state.triggered === true) return false;
  if (rule.repeat === "cooldown") {
    const last = numberField(state, "lastTriggeredAt");
    const cooldownMs = rule.cooldownMinutes * 60_000;
    if (last !== null && occurredAt - last < cooldownMs) return false;
  }
  return true;
}

/**
 * @param {AlertRule} rule
 * @param {Record<string, unknown>} state
 * @param {number} occurredAt
 */
function markTriggered(rule, state, occurredAt) {
  if (rule.repeat === "once") state.triggered = true;
  const previous = numberField(state, "lastTriggeredAt") ?? 0;
  state.lastTriggeredAt = Math.max(previous, occurredAt);
}

/**
 * @param {import("./types.js").PriceCondition} condition
 * @param {number} price
 * @param {number | null} previous
 */
function priceSignal(condition, price, previous) {
  const above = condition.crossing === "above";
  if (condition.mode === "level") {
    return above ? price > condition.threshold : price < condition.threshold;
  }
  if (previous === null) return false;
  return above
    ? previous <= condition.threshold && price > condition.threshold
    : previous >= condition.threshold && price < condition.threshold;
}

/**
 * Keine verzögerten, unbekannten oder Ersatz-Feeds für Alarme zulassen.
 * @param {MarketResult} market
 * @param {string} label
 */
function assertRealtimeMarket(market, label) {
  const feed =
    typeof market.feed === "string" ? market.feed.trim().toLowerCase() : "";
  if (!feed)
    throw new Error(
      `${label}: Feed nicht spezifiziert; Alarme benötigen Echtzeitdaten.`,
    );
  if (
    feed.includes("replacement") ||
    feed.startsWith("yfinance") ||
    feed.includes("fallback")
  ) {
    throw new Error(
      `${label}: Ersatz- oder verzögerter Feed (${market.feed}) ist für Alarme nicht zulässig.`,
    );
  }
  if (market.delayed !== false) {
    throw new Error(
      `${label}: Feed ist verzögert oder der Verzögerungsstatus ist unbekannt (${market.feed}); Alarme benötigen Echtzeitdaten ohne Ersatz.`,
    );
  }
}

/**
 * @param {LeasedAlert} leased
 * @param {AlertRule} rule
 * @param {MarketResult} market
 * @param {Config} config
 * @param {number} nowSec
 * @returns {CheckResult}
 */
function evaluatePrice(leased, rule, market, config, nowSec) {
  if (rule.condition.type !== "price") throw new Error("Preisbedingung fehlt.");
  const condition = rule.condition;
  const bars = applySessionFilter(market.bars, rule.session, config);
  if (!bars.length) {
    throw new Error(
      rule.session === "any"
        ? "Keine Marktdaten verfügbar."
        : "Keine Marktdaten in der gewählten Session verfügbar.",
    );
  }
  const state = { ...leased.state };
  /** @type {TriggerCandidate[]} */
  const triggers = [];
  const lastBar = bars[bars.length - 1];
  const lastPrice = lastBar.close;

  if (rule.evaluation === "intrabar") {
    const previous =
      numberField(state, "lastPrice") ??
      (bars.length >= 2 ? bars[bars.length - 2].close : null);
    if (
      priceSignal(condition, lastPrice, previous) &&
      canTrigger(rule, state, nowSec)
    ) {
      // Laufende Sequenznummer: wiederholte Kreuzungen in derselben Bar bleiben
      // unterscheidbar, ein Retry mit altem Zustand erzeugt aber denselben Schlüssel.
      const sequence = (numberField(state, "intrabarSeq") ?? 0) + 1;
      state.intrabarSeq = sequence;
      const baseKey = `${rule.symbol}|${rule.interval}|intrabar|${lastBar.time}|${condition.mode}|${condition.crossing}|${condition.threshold}|${sequence}`;
      const dedupeKey = `${baseKey}|${rule.repeat}`;
      triggers.push({
        occurredAt: nowSec,
        value: lastPrice,
        message: `Preis ${lastPrice} ${condition.crossing === "above" ? "über" : "unter"} Schwelle ${condition.threshold} (Intrabar).`,
        dedupeKey: dedupeKey.slice(0, 250),
        eventType: "price",
        payload: {
          symbol: rule.symbol,
          interval: rule.interval,
          feed: market.feed,
          evaluation: "intrabar",
          barTime: lastBar.time,
          price: lastPrice,
          threshold: condition.threshold,
          crossing: condition.crossing,
          mode: condition.mode,
        },
      });
      markTriggered(rule, state, nowSec);
    }
    state.lastPrice = lastPrice;
    state.lastBarTime = lastBar.time;
    return {
      owner: leased.owner,
      alertId: leased.id,
      revision: leased.revision,
      checkedAt: nowSec,
      status: "ok",
      lastValue: lastPrice,
      lastBarTime: lastBar.time,
      state,
      triggers,
    };
  }

  // Kerzenschluss: Eine Bar gilt als abgeschlossen, sobald ihre Näherungsschlusszeit
  // (Öffnungszeit + Intervall) erreicht ist. Sonst gilt die letzte gelieferte Bar als laufend.
  const duration = intervalMs(rule.interval);
  const closed =
    duration && bars[bars.length - 1].time + duration <= nowSec * 1000
      ? bars
      : bars.slice(0, -1);
  if (!closed.length) {
    throw new Error(
      "Noch keine abgeschlossene Kerze verfügbar (die letzte Bar gilt als laufend).",
    );
  }
  const lastClosed = closed[closed.length - 1];
  const knownBarTime = numberField(state, "lastBarTime");
  if (knownBarTime !== null && knownBarTime >= lastClosed.time) {
    state.lastPrice = lastPrice;
    return {
      owner: leased.owner,
      alertId: leased.id,
      revision: leased.revision,
      checkedAt: nowSec,
      status: "ok",
      lastValue: lastPrice,
      lastBarTime: knownBarTime,
      state,
      triggers,
    };
  }

  /** @type {{bar: MarketBar, index: number}[]} */
  let pending;
  if (knownBarTime !== null) {
    pending = bubbles(closed, knownBarTime);
  } else {
    pending = [{ bar: closed[closed.length - 1], index: closed.length - 1 }];
  }
  const storedClose = numberField(state, "lastClose");
  let previousClose =
    storedClose !== null
      ? storedClose
      : pending[0] && pending[0].index > 0
        ? closed[pending[0].index - 1].close
        : null;
  for (const entry of pending) {
    const bar = entry.bar;
    const occurredAt =
      bars[entry.index + 1]?.time ??
      approximateCloseTime(bar.time, rule.interval);
    if (
      priceSignal(condition, bar.close, previousClose) &&
      canTrigger(rule, state, occurredAt)
    ) {
      if (triggers.length < 20) {
        const dedupeKey = `${rule.symbol}|${rule.interval}|${bar.time}|${condition.mode}|${condition.crossing}|${condition.threshold}|${rule.repeat}`;
        triggers.push({
          occurredAt,
          value: bar.close,
          message: `Kurs ${bar.close} ${condition.crossing === "above" ? "über" : "unter"} Schwelle ${condition.threshold} (Kerzenschluss).`,
          dedupeKey: dedupeKey.slice(0, 250),
          eventType: "price",
          payload: {
            symbol: rule.symbol,
            interval: rule.interval,
            feed: market.feed,
            evaluation: "bar_close",
            barTime: bar.time,
            closeTime: occurredAt,
            close: bar.close,
            threshold: condition.threshold,
            crossing: condition.crossing,
            mode: condition.mode,
          },
        });
        markTriggered(rule, state, occurredAt);
      }
    }
    previousClose = bar.close;
    state.lastClose = bar.close;
    state.lastBarTime = bar.time;
  }
  state.lastPrice = lastPrice;
  return {
    owner: leased.owner,
    alertId: leased.id,
    revision: leased.revision,
    checkedAt: nowSec,
    status: "ok",
    lastValue: lastPrice,
    lastBarTime: numberField(state, "lastBarTime") ?? lastClosed.time,
    state,
    triggers,
  };
}

/**
 * @param {MarketBar[]} closed
 * @param {number} lastBarTime
 */
function bubbles(closed, lastBarTime) {
  return closed
    .map((bar, index) => ({ bar, index }))
    .filter((entry) => entry.bar.time > lastBarTime);
}

/**
 * @param {string} source
 */
function validateAlertSource(source) {
  if (/(^|\n)[ \t]*import[ \t]+[A-Za-z0-9_]+[/\\]/.test(source)) {
    throw new Error(
      "Pine-Bibliotheksimporte werden im Alarmdienst nicht aufgelöst.",
    );
  }
  if (!/(^|[^A-Za-z0-9_.])(alert|alertcondition)[ \t]*\(/.test(source)) {
    throw new Error(
      "Pine-Alarmregel benötigt alert() oder alertcondition() im Skript.",
    );
  }
}

/**
 * Lädt eine Sekundärreihe für request.security über den Hauptthread. Die Grenze
 * ist immer endlich (maxTime bzw. eDate, auf maxTime geklemmt) – nie Infinity.
 * @param {unknown} raw
 * @param {AlertRule} rule
 * @param {Config} config
 * @param {MarketFeed} marketFeed
 * @param {number} maxTime
 * @returns {Promise<import("pinets").Kline[]>}
 */
async function loadSecondaryKlines(raw, rule, config, marketFeed, maxTime) {
  if (!raw || typeof raw !== "object")
    throw new Error("Ungültige Sekundärdaten-Anfrage.");
  const message = /** @type {Record<string, unknown>} */ (raw);
  const ticker =
    typeof message.ticker === "string"
      ? message.ticker.trim().toUpperCase()
      : "";
  if (!SYMBOL_PATTERN.test(ticker))
    throw new Error("Symbol für request.security ungültig.");
  if (typeof message.timeframe !== "string")
    throw new Error("Zeitrahmen für request.security fehlt.");
  const timeframe = normalizeInterval(message.timeframe);
  const limit =
    typeof message.limit === "number" &&
    Number.isInteger(message.limit) &&
    message.limit > 0 &&
    message.limit <= 50_000
      ? message.limit
      : undefined;
  const sDate =
    typeof message.sDate === "number" && Number.isFinite(message.sDate)
      ? message.sDate
      : undefined;
  const requestedEnd =
    typeof message.eDate === "number" && Number.isFinite(message.eDate)
      ? message.eDate
      : maxTime;
  const end = Math.min(maxTime, requestedEnd);
  if (!Number.isFinite(end))
    throw new Error("Simulationszeit für request.security ungültig.");
  const fetched = await marketFeed.getBars(ticker, timeframe);
  assertRealtimeMarket(fetched, "Sekundärreihe request.security");
  const filteredBars = applySessionFilter(fetched.bars, rule.session, config);
  const klines = barsToKlines(filteredBars, timeframe);
  let allowed = klines.filter(
    (entry) =>
      Number.isFinite(entry.closeTime) &&
      entry.closeTime <= end &&
      (sDate === undefined || entry.openTime >= sDate),
  );
  if (limit) allowed = allowed.slice(-limit);
  return allowed;
}

/**
 * @param {unknown} raw
 * @returns {PineWorkerResult}
 */
function parseWorkerResult(raw) {
  if (!raw || typeof raw !== "object") return { alerts: [] };
  const source = /** @type {{alerts?: unknown}} */ (raw);
  if (!Array.isArray(source.alerts)) return { alerts: [] };
  /** @type {PineWorkerAlert[]} */
  const alerts = [];
  for (const entry of source.alerts.slice(0, 500)) {
    if (!entry || typeof entry !== "object") continue;
    const item = /** @type {Record<string, unknown>} */ (entry);
    if (typeof item.bar_index !== "number" || !Number.isInteger(item.bar_index))
      continue;
    alerts.push({
      type: typeof item.type === "string" ? item.type : "alert",
      id: typeof item.id === "string" ? item.id : "alert",
      message: typeof item.message === "string" ? item.message : "",
      bar_index: item.bar_index,
      time:
        typeof item.time === "number" && Number.isFinite(item.time)
          ? item.time
          : null,
    });
  }
  return { alerts };
}

/**
 * @typedef {Object} PineRuntime
 * @property {string} workerPath
 * @property {string} sourceDir
 * @property {string} packageJsonPath
 * @property {string} pinetsEntryUrl
 * @property {string} pinetsDir
 * @property {string} serviceDir
 */

/** @type {PineRuntime | null} */
let pineRuntime = null;

/**
 * @param {string | URL} value
 * @returns {string}
 */
function realPath(value) {
  return realpathSync(fileURLToPath(value));
}

/**
 * Ermittelt die schmalen Leserechte für den Pine-Kindprozess. Der Elternprozess
 * löst Pinets einmal auf; der Kindprozess importiert die Datei direkt, damit die
 * Modulsuche keine Verzeichnisse außerhalb der Allowlist lesen muss.
 * @returns {PineRuntime}
 */
function getPineRuntime() {
  if (pineRuntime) return pineRuntime;
  const workerPath = realPath(new URL("./pine-worker.js", import.meta.url));
  const packageJsonPath = realPath(new URL("../package.json", import.meta.url));
  const pinetsEntryPath = realPath(import.meta.resolve("pinets"));
  let pinetsDir = dirname(pinetsEntryPath);
  while (!existsSync(join(pinetsDir, "package.json"))) {
    const parent = dirname(pinetsDir);
    if (parent === pinetsDir)
      throw new Error("PineTS-Paketverzeichnis nicht gefunden.");
    pinetsDir = parent;
  }
  pineRuntime = {
    workerPath,
    sourceDir: dirname(workerPath),
    packageJsonPath,
    pinetsEntryUrl: pathToFileURL(pinetsEntryPath).href,
    pinetsDir: realpathSync(pinetsDir),
    serviceDir: dirname(packageJsonPath),
  };
  return pineRuntime;
}

/**
 * Führt PineTS isoliert in einem abbrechbaren Kindprozess mit Node Permission
 * Model, minimierter Umgebung und Ressourcengrenzen aus. Der Prozess darf nur
 * die Dienstquellen, die Paketdatei und das Pinets-Paket lesen; Schreiben,
 * Netzwerk, Worker Threads, Kindprozesse und Addons sind gesperrt. Marktdaten
 * werden über IPC vom Elternprozess angefordert; der Kindprozess sieht keine
 * Tokens.
 * @param {{source: string, symbol: string, interval: string, inputs: Record<string, string | number | boolean>, primaryKlines: import("pinets").Kline[], maxTime: number, currency: string}} workerInput
 * @param {AlertRule} rule
 * @param {Config} config
 * @param {MarketFeed} marketFeed
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<PineWorkerResult>}
 */
function runPineWorker(workerInput, rule, config, marketFeed, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Pine-Berechnung abgebrochen (Dienst wird beendet)."));
      return;
    }
    /** @type {PineRuntime} */
    let runtime;
    try {
      runtime = getPineRuntime();
    } catch (error) {
      reject(
        error instanceof Error
          ? error
          : new Error("Pine-Laufzeit nicht verfügbar."),
      );
      return;
    }
    const timeoutMs = config.pineTimeoutMs;
    const permissionArgs = [
      "--permission",
      `--allow-fs-read=${runtime.sourceDir}`,
      `--allow-fs-read=${runtime.packageJsonPath}`,
      `--allow-fs-read=${runtime.pinetsDir}`,
      "--max-old-space-size=128",
      "--max-semi-space-size=16",
    ];
    const child = spawn(
      process.execPath,
      [...permissionArgs, runtime.workerPath],
      {
        cwd: runtime.serviceDir,
        env: { TZ: "UTC" },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    let settled = false;
    /** @type {NodeJS.Timeout | null} */
    let timer = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      child.removeAllListeners();
      child.on("error", () => undefined);
    };
    /**
     * @param {Error | null} error
     * @param {PineWorkerResult} [result]
     */
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Der Kindprozess ist bereits beendet.
        }
      }
      child.unref();
      if (error) reject(error);
      else resolve(result ?? { alerts: [] });
    };
    /** @param {import("node:child_process").Serializable} message @returns {boolean} */
    const sendToChild = (message) => {
      if (settled || !child.connected) return false;
      try {
        child.send(message);
        return true;
      } catch {
        return false;
      }
    };
    const onAbort = () =>
      finish(new Error("Pine-Berechnung abgebrochen (Dienst wird beendet)."));
    timer = setTimeout(
      () =>
        finish(
          new Error(
            `Pine-Alarm überschritt das Zeitlimit von ${timeoutMs} ms und wurde abgebrochen.`,
          ),
        ),
      timeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("spawn", () => {
      if (settled) return;
      if (
        !sendToChild({
          type: "init",
          input: workerInput,
          pinetsUrl: runtime.pinetsEntryUrl,
        })
      ) {
        finish(new Error("Pine-Worker konnte nicht initialisiert werden."));
      }
    });
    child.on("message", (raw) => {
      void (async () => {
        if (!raw || typeof raw !== "object" || settled) return;
        const message = /** @type {Record<string, unknown>} */ (raw);
        if (message.type === "market-request") {
          const requestId =
            typeof message.requestId === "number" ? message.requestId : -1;
          try {
            const klines = await loadSecondaryKlines(
              message,
              rule,
              config,
              marketFeed,
              workerInput.maxTime,
            );
            if (settled) return;
            sendToChild({
              type: "market-response",
              requestId,
              ok: true,
              klines,
            });
          } catch (error) {
            if (settled) return;
            sendToChild({
              type: "market-response",
              requestId,
              ok: false,
              error:
                error instanceof Error
                  ? error.message
                  : "Marktdaten nicht verfügbar.",
            });
          }
          return;
        }
        if (message.type === "done") {
          finish(null, parseWorkerResult(message.result));
          return;
        }
        if (message.type === "error") {
          finish(
            new Error(
              typeof message.message === "string" && message.message
                ? message.message
                : "Pine-Berechnung fehlgeschlagen.",
            ),
          );
        }
      })();
    });
    child.on("error", (error) =>
      finish(error instanceof Error ? error : new Error("Pine-Worker-Fehler.")),
    );
    child.on("exit", (code, exitSignal) => {
      if (!settled)
        finish(
          new Error(
            `Pine-Worker wurde ohne Ergebnis beendet (Code ${code ?? "unbekannt"}${exitSignal ? `, Signal ${exitSignal}` : ""}).`,
          ),
        );
    });
  });
}

/**
 * @param {LeasedAlert} leased
 * @param {AlertRule} rule
 * @param {MarketResult} market
 * @param {Config} config
 * @param {MarketFeed} marketFeed
 * @param {number} nowSec
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<CheckResult>}
 */
async function evaluatePine(
  leased,
  rule,
  market,
  config,
  marketFeed,
  nowSec,
  signal,
) {
  if (rule.condition.type !== "pine") throw new Error("Pine-Bedingung fehlt.");
  if (!leased.script || !leased.script.verified) {
    throw new Error(leased.scriptError ?? "Gebundenes Pine-Skript fehlt.");
  }
  const source = leased.script.source;
  validateAlertSource(source);
  const bars = applySessionFilter(market.bars, rule.session, config);
  if (!bars.length) throw new Error("Keine Marktdaten verfügbar.");
  const duration = intervalMs(rule.interval);
  const closed =
    duration && bars[bars.length - 1].time + duration <= nowSec * 1000
      ? bars
      : bars.slice(0, -1);
  if (!closed.length)
    throw new Error(
      "Noch keine abgeschlossene Kerze verfügbar (die letzte Bar gilt als laufend).",
    );
  const forming = bars[bars.length - 1];
  const lastClosed = closed[closed.length - 1];
  const lastClosedCloseTime =
    closed.length === bars.length
      ? approximateCloseTime(lastClosed.time, rule.interval)
      : bars[closed.length].time;
  if (!Number.isFinite(lastClosedCloseTime))
    throw new Error("Schlusszeit der letzten Kerze ist ungültig.");
  const state = { ...leased.state };
  const knownBarTime = numberField(state, "lastBarTime");
  if (knownBarTime !== null && knownBarTime >= lastClosed.time) {
    return {
      owner: leased.owner,
      alertId: leased.id,
      revision: leased.revision,
      checkedAt: nowSec,
      status: "ok",
      lastValue: forming.close,
      lastBarTime: knownBarTime,
      state,
      triggers: [],
    };
  }

  const primaryKlines = barsToKlines(
    closed,
    rule.interval,
    lastClosedCloseTime,
  );
  const workerResult = await runPineWorker(
    {
      source,
      symbol: rule.symbol,
      interval: rule.interval,
      inputs: rule.condition.inputs,
      primaryKlines,
      maxTime: lastClosedCloseTime,
      currency: market.currency,
    },
    rule,
    config,
    marketFeed,
    signal,
  );

  const events = workerResult.alerts;
  const baseline =
    knownBarTime !== null
      ? knownBarTime
      : closed.length >= 2
        ? closed[closed.length - 2].time
        : Number.NEGATIVE_INFINITY;
  /** @type {{event: PineWorkerAlert, index: number, bar: MarketBar}[]} */
  const relevant = [];
  for (const event of events) {
    const index = event.bar_index;
    const bar = closed[index];
    if (!bar) continue;
    if (bar.time > baseline && bar.time <= lastClosed.time)
      relevant.push({ event, index, bar });
  }
  relevant.sort((a, b) => a.index - b.index);

  /** @type {TriggerCandidate[]} */
  const triggers = [];
  for (const item of relevant) {
    const occurredAt =
      primaryKlines[item.index]?.closeTime ??
      approximateCloseTime(item.bar.time, rule.interval);
    if (!canTrigger(rule, state, occurredAt)) continue;
    if (triggers.length >= 20) continue;
    const alertId = String(item.event.id ?? "alert").slice(0, 80);
    const eventType = String(item.event.type ?? "alert").slice(0, 40);
    const message =
      String(item.event.message ?? "").trim() || `Pine-Alarm ${alertId}`;
    const dedupeKey =
      `${rule.symbol}|${rule.interval}|${item.bar.time}|${alertId}|${message}`
        .replace(/\s+/g, " ")
        .slice(0, 250);
    triggers.push({
      occurredAt,
      value: item.bar.close,
      message: message.slice(0, 500),
      dedupeKey,
      eventType: `pine:${eventType}`.slice(0, 60),
      payload: {
        symbol: rule.symbol,
        interval: rule.interval,
        feed: market.feed,
        evaluation: "bar_close",
        barTime: item.bar.time,
        closeTime: occurredAt,
        price: item.bar.close,
        scriptId: rule.condition.scriptId,
        scriptVersion: rule.condition.scriptVersion,
        scriptHash: rule.condition.scriptHash,
        alertId,
        alertMessage: message.slice(0, 300),
      },
    });
    markTriggered(rule, state, occurredAt);
  }

  state.lastBarTime = lastClosed.time;
  state.lastClose = lastClosed.close;
  state.lastPrice = forming.close;
  return {
    owner: leased.owner,
    alertId: leased.id,
    revision: leased.revision,
    checkedAt: nowSec,
    status: "ok",
    lastValue: forming.close,
    lastBarTime: lastClosed.time,
    state,
    triggers,
  };
}

/**
 * @param {LeasedAlert} leased
 * @param {Config} config
 * @param {MarketFeed} marketFeed
 * @param {number} nowSec
 * @param {AbortSignal} [signal]
 * @returns {Promise<CheckResult>}
 */
export async function evaluateAlert(
  leased,
  config,
  marketFeed,
  nowSec,
  signal,
) {
  if (!leased.rule)
    throw new Error(leased.ruleError ?? "Alarmregel ist ungültig.");
  const rule = leased.rule;
  if (!rule.enabled) throw new Error("Alarm ist deaktiviert.");
  const market = await marketFeed.getBars(rule.symbol, rule.interval);
  assertRealtimeMarket(market, "Hauptreihe");
  if (rule.kind === "price")
    return evaluatePrice(leased, rule, market, config, nowSec);
  return evaluatePine(leased, rule, market, config, marketFeed, nowSec, signal);
}

/**
 * @param {LeasedAlert} leased
 * @param {unknown} error
 * @param {Config} config
 * @param {number} nowSec
 * @returns {CheckResult}
 */
export function errorResult(leased, error, config, nowSec) {
  const message =
    error instanceof Error ? error.message : "Unbekannter Prüffehler.";
  const retrySeconds = Math.min(
    300,
    Math.max(5, Math.ceil((config.pollMs * 3) / 1000)),
  );
  return {
    owner: leased.owner,
    alertId: leased.id,
    revision: leased.revision,
    checkedAt: nowSec,
    status: "error",
    error: message.slice(0, 500),
    nextCheckAt: nowSec + retrySeconds,
  };
}
