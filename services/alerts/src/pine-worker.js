// @ts-check
import { normalizeInterval } from "./intervals.js";

/**
 * @typedef {Object} WorkerInput
 * @property {string} source
 * @property {string} symbol
 * @property {string} interval
 * @property {Record<string, string | number | boolean>} inputs
 * @property {import("pinets").Kline[]} primaryKlines
 * @property {number} maxTime
 * @property {string} currency
 */
/**
 * @typedef {Object} InitMessage
 * @property {"init"} type
 * @property {WorkerInput} input
 * @property {string} pinetsUrl
 */
/**
 * @typedef {Object} MarketRequestMessage
 * @property {"market-request"} type
 * @property {number} requestId
 * @property {string} ticker
 * @property {string} timeframe
 * @property {number | null} limit
 * @property {number | null} sDate
 * @property {number} eDate
 */
/**
 * @typedef {Object} MarketResponseMessage
 * @property {"market-response"} type
 * @property {number} requestId
 * @property {boolean} ok
 * @property {import("pinets").Kline[]} [klines]
 * @property {string} [error]
 */
/**
 * @typedef {Object} PendingRequest
 * @property {(klines: import("pinets").Kline[]) => void} resolve
 * @property {(error: Error) => void} reject
 */

if (typeof process.send !== "function") {
  throw new Error("pine-worker benötigt einen IPC-Kanal.");
}
const sendToParent = process.send.bind(process);

/** @param {unknown} message */
function send(message) {
  if (process.connected) sendToParent(message);
}

/** @param {unknown} error */
function reportError(error) {
  const message =
    error instanceof Error ? error.message : "Unbekannter Pine-Fehler.";
  send({ type: "error", message: message.slice(0, 500) });
}

/** @type {Map<number, PendingRequest>} */
const pendingRequests = new Map();
let requestSequence = 0;
let started = false;

process.on("message", (raw) => {
  if (!raw || typeof raw !== "object") return;
  const message = /** @type {Record<string, unknown>} */ (raw);
  if (message.type === "init") {
    if (started) {
      reportError(new Error("Pine-Worker wurde bereits initialisiert."));
      return;
    }
    started = true;
    void run(/** @type {InitMessage} */ (message)).catch(reportError);
    return;
  }
  if (message.type === "market-response") {
    const response = /** @type {MarketResponseMessage} */ (message);
    const pending = pendingRequests.get(response.requestId);
    if (!pending) return;
    pendingRequests.delete(response.requestId);
    if (response.ok && Array.isArray(response.klines))
      pending.resolve(response.klines);
    else
      pending.reject(
        new Error(response.error || "Marktdaten nicht verfügbar."),
      );
  }
});

process.on("disconnect", () => {
  process.exit(0);
});

/**
 * Fragt Sekundärmarktdaten über den Elternprozess an. Der Kindprozess erhält
 * keine Zugangsdaten, keine Secrets und keine Netzwerkfreigabe.
 * @param {Omit<MarketRequestMessage, "type" | "requestId">} payload
 * @returns {Promise<import("pinets").Kline[]>}
 */
function requestMarketData(payload) {
  return new Promise((resolve, reject) => {
    if (!process.connected) {
      reject(new Error("Marktdatenkanal nicht verfügbar."));
      return;
    }
    const requestId = ++requestSequence;
    pendingRequests.set(requestId, { resolve, reject });
    const message = /** @type {MarketRequestMessage} */ ({
      type: "market-request",
      requestId,
      ...payload,
    });
    try {
      sendToParent(message);
    } catch (error) {
      pendingRequests.delete(requestId);
      reject(
        error instanceof Error
          ? error
          : new Error("Marktdatenanfrage fehlgeschlagen."),
      );
    }
  });
}

/**
 * Minimale Symbolinformation; Börsenzeitzone/Session sind nicht Teil des Marktvertrags.
 * @param {string} tickerId
 * @param {string} currency
 * @returns {import("pinets").ISymbolInfo}
 */
function symbolInfo(tickerId, currency) {
  const ticker = tickerId.includes(":")
    ? tickerId.slice(tickerId.lastIndexOf(":") + 1)
    : tickerId;
  return {
    current_contract: "",
    description: ticker,
    isin: "",
    main_tickerid: tickerId,
    prefix: "",
    root: ticker,
    ticker,
    tickerid: ticker,
    type: "",
    basecurrency: "",
    country: "",
    currency,
    timezone: "UTC",
    employees: NaN,
    industry: "",
    sector: "",
    shareholders: NaN,
    shares_outstanding_float: NaN,
    shares_outstanding_total: NaN,
    expiration_date: NaN,
    session: "",
    volumetype: "base",
    mincontract: 0,
    minmove: 0,
    mintick: 0.01,
    pointvalue: 1,
    pricescale: 100,
    recommendations_buy: NaN,
    recommendations_buy_strong: NaN,
    recommendations_date: NaN,
    recommendations_hold: NaN,
    recommendations_sell: NaN,
    recommendations_sell_strong: NaN,
    recommendations_total: NaN,
    target_price_average: NaN,
    target_price_date: NaN,
    target_price_estimates: NaN,
    target_price_high: NaN,
    target_price_low: NaN,
    target_price_median: NaN,
  };
}

/**
 * @param {unknown} raw
 * @returns {WorkerInput}
 */
function parseInput(raw) {
  const input = /** @type {WorkerInput} */ (raw ?? {});
  if (
    !input ||
    typeof input.source !== "string" ||
    !input.source.trim() ||
    typeof input.symbol !== "string" ||
    !input.symbol ||
    typeof input.interval !== "string" ||
    !input.interval ||
    typeof input.currency !== "string" ||
    !Array.isArray(input.primaryKlines) ||
    !Number.isFinite(input.maxTime) ||
    input.maxTime <= 0 ||
    !input.inputs ||
    typeof input.inputs !== "object" ||
    Array.isArray(input.inputs)
  ) {
    throw new Error("Ungültige Worker-Eingaben für Pine-Berechnung.");
  }
  return input;
}

/**
 * @param {InitMessage} init
 */
async function run(init) {
  const input = parseInput(init.input);
  if (
    typeof init.pinetsUrl !== "string" ||
    !init.pinetsUrl.startsWith("file://")
  ) {
    throw new Error("PineTS-Modulpfad ungültig.");
  }
  const pinets = /** @type {typeof import("pinets")} */ (
    await import(init.pinetsUrl)
  );
  if (
    typeof pinets.Indicator !== "function" ||
    typeof pinets.PineTS !== "function"
  ) {
    throw new Error("PineTS ist nicht verfügbar.");
  }

  const primaryKey = `${input.symbol}|${input.interval}`;
  /** @type {Map<string, import("pinets").Kline[]>} */
  const seriesCache = new Map([[primaryKey, input.primaryKlines]]);

  /** @type {import("pinets").IProvider} */
  const provider = {
    configure() {
      return undefined;
    },
    async getSymbolInfo(/** @type {string} */ tickerId) {
      return symbolInfo(tickerId, input.currency || "—");
    },
    async getMarketData(
      /** @type {string} */ tickerId,
      /** @type {string} */ timeframe,
      /** @type {number | undefined} */ limit,
      /** @type {number | undefined} */ sDate,
      /** @type {number | undefined} */ eDate,
    ) {
      const cleanTicker = tickerId.includes(":")
        ? tickerId.slice(tickerId.lastIndexOf(":") + 1)
        : tickerId;
      const seriesInterval = normalizeInterval(timeframe);
      const key = `${cleanTicker}|${seriesInterval}`;
      if (key === primaryKey) {
        const primary =
          typeof limit === "number" && limit > 0
            ? input.primaryKlines.slice(-limit)
            : input.primaryKlines;
        return primary;
      }
      // Niemals Infinity: ohne eDate gilt die Simulationsgrenze maxTime.
      const end =
        typeof eDate === "number" && Number.isFinite(eDate)
          ? Math.min(input.maxTime, eDate)
          : input.maxTime;
      let klines = seriesCache.get(key);
      if (!klines) {
        klines = await requestMarketData({
          ticker: cleanTicker,
          timeframe: seriesInterval,
          limit: typeof limit === "number" && limit > 0 ? limit : null,
          sDate:
            typeof sDate === "number" && Number.isFinite(sDate) ? sDate : null,
          eDate: end,
        });
        if (!Array.isArray(klines))
          throw new Error("Sekundärmarktdaten ungültig.");
        seriesCache.set(key, klines);
      }
      let filtered = klines.filter(
        (entry) =>
          entry.closeTime <= end &&
          (typeof sDate !== "number" ||
            !Number.isFinite(sDate) ||
            entry.openTime >= sDate),
      );
      if (typeof limit === "number" && limit > 0) {
        filtered = filtered.slice(-limit);
      }
      return filtered;
    },
  };

  const indicator = new pinets.Indicator(input.source, input.inputs);
  const declaration = indicator.getDeclarationType();
  if (!declaration)
    throw new Error("Pine-Deklaration indicator() oder strategy() fehlt.");
  indicator.prepare({ debug: false });
  const pine = new pinets.PineTS(provider, input.symbol, input.interval);
  pine.setAlertMode("all");
  pine.setMaxLoops(200_000);
  const context = await pine.run(indicator);
  const rawAlerts = Array.isArray(context.alerts)
    ? /** @type {{type?: unknown, id?: unknown, message?: unknown, bar_index?: unknown, time?: unknown}[]} */ (
        context.alerts
      )
    : [];
  const alerts = rawAlerts.slice(0, 500).map((event) => ({
    type: String(event.type ?? "alert").slice(0, 40),
    id: String(event.id ?? "alert").slice(0, 80),
    message: String(event.message ?? "").slice(0, 500),
    bar_index: typeof event.bar_index === "number" ? event.bar_index : -1,
    time: typeof event.time === "number" ? event.time : null,
  }));
  send({ type: "done", result: { alerts } });
}
