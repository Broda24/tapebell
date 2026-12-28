// @ts-check
import { marketBarsUrl, serviceHeaders } from "./config.js";
import { INTERVAL_MINUTES, normalizeInterval } from "./intervals.js";
export { normalizeInterval };
/** @typedef {import("./config.js").Config} Config */
/**
 * @typedef {Object} MarketBar
 * @property {number} time
 * @property {number} open
 * @property {number} high
 * @property {number} low
 * @property {number} close
 * @property {number} volume
 */
/**
 * @typedef {Object} MarketResult
 * @property {MarketBar[]} bars
 * @property {string} feed
 * @property {string} currency
 * @property {boolean | null} delayed
 */
/**
 * @typedef {Object} MarketFeed
 * @property {(symbol: string, interval: string) => Promise<MarketResult>} getBars
 */

const ALPACA_TIMEFRAMES = new Map([
  ["1", "1Min"],
  ["3", "3Min"],
  ["5", "5Min"],
  ["15", "15Min"],
  ["30", "30Min"],
  ["60", "1Hour"],
  ["120", "2Hour"],
  ["240", "4Hour"],
  ["D", "1Day"],
  ["W", "1Week"],
  ["M", "1Month"],
]);

/** @param {string} interval */
export function intervalMs(interval) {
  const upper = interval.toUpperCase();
  if (upper === "D" || upper === "1D") return 86_400_000;
  if (upper === "W" || upper === "1W") return 7 * 86_400_000;
  if (upper === "M" || upper === "1M") return 30 * 86_400_000;
  if (/^\d+$/.test(interval)) {
    const numeric = Number(interval);
    if (Number.isInteger(numeric) && numeric >= 1 && numeric <= 1440)
      return numeric * 60_000;
  }
  const minutes = INTERVAL_MINUTES.get(interval);
  return minutes ? minutes * 60_000 : null;
}

/**
 * @param {unknown} raw
 * @returns {MarketBar[]}
 */
export function normalizeBars(raw) {
  if (!Array.isArray(raw)) throw new Error("Marktantwort enthält keine Bars.");
  /** @type {Map<number, MarketBar>} */
  const byTime = new Map();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const value = /** @type {Record<string, unknown>} */ (entry);
    const time = Number(value.time);
    const open = Number(value.open);
    const high = Number(value.high);
    const low = Number(value.low);
    const close = Number(value.close);
    const volume = Number(value.volume ?? 0);
    if (![time, open, high, low, close, volume].every(Number.isFinite))
      continue;
    if (time <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0) continue;
    if (
      high < low ||
      high < Math.max(open, close) ||
      low > Math.min(open, close)
    )
      continue;
    byTime.set(time, {
      time,
      open,
      high,
      low,
      close,
      volume: Math.max(0, volume),
    });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/**
 * @param {string} symbol
 * @param {string} interval
 * @param {Config} config
 * @param {AbortSignal} [signal]
 * @returns {Promise<MarketResult>}
 */
async function fetchWorkerBars(symbol, interval, config, signal) {
  const target = marketBarsUrl(config, symbol, interval);
  const response = await fetchWithTimeout(
    target,
    {
      headers: serviceHeaders(config),
      redirect: "error",
    },
    config.httpTimeoutMs,
    signal,
  );
  if (!response.ok) throw new Error(`Marktdienst HTTP ${response.status}.`);
  let parsed;
  try {
    parsed = await response.json();
  } catch {
    throw new Error("Marktdienst lieferte kein JSON.");
  }
  if (!parsed || typeof parsed !== "object")
    throw new Error("Marktdienst-Antwort ungültig.");
  const series = /** @type {Record<string, unknown>} */ (parsed);
  return {
    bars: normalizeBars(series.bars),
    feed: typeof series.feed === "string" ? series.feed.trim() : "",
    currency:
      typeof series.currency === "string" && series.currency
        ? series.currency
        : "—",
    delayed: typeof series.delayed === "boolean" ? series.delayed : null,
  };
}

/**
 * @param {string} symbol
 * @param {string} interval
 * @param {Config} config
 * @param {AbortSignal} [signal]
 * @returns {Promise<MarketResult>}
 */
async function fetchAlpacaBars(symbol, interval, config, signal) {
  const timeframe = ALPACA_TIMEFRAMES.get(interval);
  if (!timeframe)
    throw new Error(`Alpaca-Zeitrahmen ${interval} wird nicht unterstützt.`);
  /** @type {MarketBar[]} */
  const collected = [];
  let pageToken = null;
  const duration = intervalMs(interval) ?? 86_400_000;
  const start = new Date(Date.now() - duration * 750).toISOString();
  for (let page = 0; page < 3; page++) {
    const url = new URL(`${config.alpacaDataUrl}/v2/stocks/bars`);
    url.searchParams.set("symbols", symbol);
    url.searchParams.set("timeframe", timeframe);
    url.searchParams.set("start", start);
    url.searchParams.set("limit", "1000");
    url.searchParams.set("adjustment", config.alpacaAdjustment);
    url.searchParams.set("feed", config.alpacaFeed);
    url.searchParams.set("sort", "asc");
    if (pageToken) url.searchParams.set("page_token", pageToken);
    const response = await fetchWithTimeout(
      url.toString(),
      {
        headers: {
          Accept: "application/json",
          "APCA-API-KEY-ID": config.alpacaApiKey,
          "APCA-API-SECRET-KEY": config.alpacaApiSecret,
        },
        redirect: "error",
      },
      config.httpTimeoutMs,
      signal,
    );
    if (!response.ok)
      throw new Error(`Alpaca-Marktdaten HTTP ${response.status}.`);
    let parsed;
    try {
      parsed = await response.json();
    } catch {
      throw new Error("Alpaca lieferte kein JSON.");
    }
    if (!parsed || typeof parsed !== "object")
      throw new Error("Alpaca-Antwort ungültig.");
    const payload =
      /** @type {{bars?: Record<string, unknown[]>, next_page_token?: string | null}} */ (
        parsed
      );
    const rows =
      payload.bars?.[symbol] ??
      (payload.bars ? Object.values(payload.bars)[0] : null) ??
      [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || typeof row !== "object") continue;
      const bar = /** @type {Record<string, unknown>} */ (row);
      const time = Date.parse(String(bar.t ?? ""));
      collected.push({
        time,
        open: Number(bar.o),
        high: Number(bar.h),
        low: Number(bar.l),
        close: Number(bar.c),
        volume: Number(bar.v ?? 0),
      });
    }
    pageToken =
      typeof payload.next_page_token === "string" && payload.next_page_token
        ? payload.next_page_token
        : null;
    if (!pageToken) break;
  }
  const delayed =
    config.alpacaFeed === "sip"
      ? !config.alpacaSipRealtime
      : config.alpacaFeed === "iex"
        ? config.alpacaIexDelayed
        : true;
  return {
    bars: normalizeBars(collected),
    feed: `alpaca:${config.alpacaFeed}:${config.alpacaAdjustment}`,
    currency: "USD",
    delayed,
  };
}

/**
 * @param {string} url
 * @param {RequestInit} init
 * @param {number} timeoutMs
 * @param {AbortSignal} [signal]
 */
async function fetchWithTimeout(url, init, timeoutMs, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted)
      throw new Error("Marktdienst: Zeitüberschreitung oder Abbruch.");
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Erstellt einen Marktdatenfeed mit kurzem Cache je Prüfzyklus.
 * @param {Config} config
 * @returns {MarketFeed}
 */
export function createMarketFeed(config) {
  /** @type {Map<string, {at: number, result: MarketResult}>} */
  const cache = new Map();
  const cacheTtlMs = 10_000;
  return {
    async getBars(symbol, interval) {
      const key = `${symbol}|${interval}`;
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < cacheTtlMs) return hit.result;
      const result =
        config.dataSource === "alpaca"
          ? await fetchAlpacaBars(symbol, interval, config)
          : await fetchWorkerBars(symbol, interval, config);
      cache.set(key, { at: Date.now(), result });
      return result;
    },
  };
}

/**
 * @param {string} hhmm
 * @returns {number}
 */
function parseHhmm(hhmm) {
  const match = /^(\d{2})(\d{2})$/.exec(hhmm);
  if (!match) throw new Error("Sessionfenster ungültig.");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new Error("Sessionfenster ungültig.");
  return hour * 60 + minute;
}

/**
 * Filtert Bars anhand eines optional konfigurierten Sessionfensters.
 * Ohne konfigurierte Zeitzone wird ein Fehler geworfen, statt still ungefiltert zu prüfen.
 * @param {MarketBar[]} bars
 * @param {"any" | "regular" | "extended"} session
 * @param {Config} config
 * @returns {MarketBar[]}
 */
export function applySessionFilter(bars, session, config) {
  if (session === "any") return bars;
  if (!config.session)
    throw new Error(
      "Sessionfilter nicht konfiguriert (ALERT_SESSION_TIMEZONE).",
    );
  const windows = config.session;
  const start = parseHhmm(
    session === "regular"
      ? windows.regular.split("-")[0]
      : windows.extended.split("-")[0],
  );
  const end = parseHhmm(
    session === "regular"
      ? windows.regular.split("-")[1]
      : windows.extended.split("-")[1],
  );
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: windows.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return bars.filter((bar) => {
    const parts = formatter.formatToParts(new Date(bar.time));
    const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
    const minute = Number(
      parts.find((part) => part.type === "minute")?.value ?? 0,
    );
    const minutes = hour * 60 + minute;
    if (start <= end) return minutes >= start && minutes < end;
    return minutes >= start || minutes < end;
  });
}

/**
 * Ungefähre Schlusszeit einer Bar, wenn keine Folgebar vorliegt. Börsenkalender
 * und verkürzte Handelstage werden bewusst nicht erfunden.
 * @param {number} openTime
 * @param {string} interval
 */
export function approximateCloseTime(openTime, interval) {
  const duration = intervalMs(interval);
  if (!duration) throw new Error(`Intervall ${interval} ungültig.`);
  return openTime + duration;
}

/**
 * @param {import("pinets").Kline} bar
 * @returns {import("pinets").Kline}
 */
export function asKline(bar) {
  return {
    openTime: bar.openTime,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    closeTime: bar.closeTime,
    quoteAssetVolume: 0,
    numberOfTrades: 0,
    takerBuyBaseAssetVolume: 0,
    takerBuyQuoteAssetVolume: 0,
    ignore: 0,
  };
}

/**
 * Wandelt Markt-Bars in PineTS-Klines. Die letzte Bar schließt zur übergebenen
 * nächsten Öffnungszeit (oder ungefähr nach Intervalllänge).
 * @param {MarketBar[]} bars
 * @param {string} interval
 * @param {number} [lastCloseTime]
 * @returns {import("pinets").Kline[]}
 */
export function barsToKlines(bars, interval, lastCloseTime) {
  return bars.map((bar, index) => {
    const next = bars[index + 1];
    const closeTime = next
      ? next.time
      : (lastCloseTime ?? approximateCloseTime(bar.time, interval));
    return asKline({ ...bar, openTime: bar.time, closeTime });
  });
}
