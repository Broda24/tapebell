import {
  Indicator,
  PineTS,
  type IProvider,
  type ISymbolInfo,
  type Kline,
} from "pinets";
import {
  comparePineValue,
  type PineFilterSymbolInput,
  type PineFilterSymbolResult,
  type PineFilterWorkerRequest,
  type PineFilterWorkerResponse,
} from "./pineFilterProtocol";

/**
 * Dedicated PineTS screener worker. It is bundled by Vite under /compute/ and
 * inherits the strict /compute/* CSP (script-src 'self' 'unsafe-eval',
 * connect-src 'none'). This file intentionally performs no fetch, no import,
 * no dynamic script loading and no postMessage except its single response.
 * All market data arrives from the UI through the request message.
 */
interface WorkerScope {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: PineFilterWorkerResponse): void;
}

const scope = self as unknown as WorkerScope;
const DAY_MS = 86_400_000;
const MAX_BARS_PER_SYMBOL = 260;
const MAX_SYMBOLS_PER_JOB = 40;

type CleanBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cleanBars(input: PineFilterSymbolInput["bars"]): CleanBar[] {
  if (!Array.isArray(input)) return [];
  const byTime = new Map<number, CleanBar>();
  for (const raw of input) {
    if (!isRecord(raw)) continue;
    const time = Number(raw.time);
    const open = Number(raw.open);
    const high = Number(raw.high);
    const low = Number(raw.low);
    const close = Number(raw.close);
    const volume = Number(raw.volume ?? 0);
    if (![time, open, high, low, close, volume].every(Number.isFinite))
      continue;
    if (time <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0) continue;
    if (
      high < low ||
      high < Math.max(open, close) ||
      low > Math.min(open, close)
    ) {
      continue;
    }
    byTime.set(time, {
      time,
      open,
      high,
      low,
      close,
      volume: Math.max(0, volume),
    });
  }
  return [...byTime.values()]
    .sort((a, b) => a.time - b.time)
    .slice(-MAX_BARS_PER_SYMBOL);
}

function buildKlines(bars: CleanBar[]): Kline[] {
  return bars.map((bar) => ({
    openTime: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    closeTime: bar.time + DAY_MS,
    quoteAssetVolume: 0,
    numberOfTrades: 0,
    takerBuyBaseAssetVolume: 0,
    takerBuyQuoteAssetVolume: 0,
    ignore: 0,
  }));
}

function symbolInfo(symbol: string): ISymbolInfo {
  const ticker = symbol.includes(":")
    ? symbol.slice(symbol.lastIndexOf(":") + 1)
    : symbol;
  return {
    current_contract: "",
    description: ticker,
    isin: "",
    main_tickerid: symbol,
    prefix: "",
    root: ticker,
    ticker,
    tickerid: symbol,
    type: "",
    basecurrency: "",
    country: "",
    currency: "USD",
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

/** Primary daily series only; any secondary-data request returns an empty set. */
class OfflineDailyProvider implements IProvider {
  readonly symbol: string;
  private readonly primary: Kline[];

  constructor(symbol: string, bars: CleanBar[]) {
    this.symbol = symbol.toUpperCase();
    this.primary = buildKlines(bars);
  }

  configure(): void {
    return undefined;
  }

  async getSymbolInfo(tickerId: string): Promise<ISymbolInfo> {
    return symbolInfo(tickerId);
  }

  async getMarketData(
    tickerId: string,
    timeframe: string,
    limit?: number,
    sDate?: number,
    eDate?: number,
  ): Promise<Kline[]> {
    const cleanTicker = tickerId.includes(":")
      ? tickerId.slice(tickerId.lastIndexOf(":") + 1)
      : tickerId;
    const cleanTimeframe = String(timeframe).trim().toUpperCase();
    const daily =
      cleanTimeframe === "D" ||
      cleanTimeframe === "1D" ||
      cleanTimeframe === "1440";
    if (cleanTicker.toUpperCase() !== this.symbol || !daily) return [];
    let result = this.primary.filter(
      (entry) =>
        (sDate === undefined || entry.openTime >= sDate) &&
        (eDate === undefined || entry.closeTime <= eDate),
    );
    if (typeof limit === "number" && limit > 0) result = result.slice(-limit);
    return result;
  }
}

function rootContext(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  return isRecord(raw.fullContext) ? raw.fullContext : raw;
}

function plotValue(raw: unknown): number | null {
  const value = isRecord(raw) && "value" in raw ? raw.value : raw;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  return null;
}

async function evaluateSymbol(
  request: PineFilterWorkerRequest,
  input: PineFilterSymbolInput,
): Promise<PineFilterSymbolResult> {
  const symbol = input.symbol;
  const bars = cleanBars(input.bars);
  if (bars.length < 2) {
    return {
      symbol,
      value: null,
      matched: false,
      plotKey: null,
      bars: bars.length,
      error: "Zu wenige Tagesbars für PineTS (mindestens 2 erforderlich).",
    };
  }
  try {
    const provider = new OfflineDailyProvider(symbol, bars);
    const indicator = new Indicator(request.source, {});
    const declaration = indicator.getDeclarationType();
    if (declaration === "strategy") {
      throw new Error("Nur indicator()-Skripte sind als Filter erlaubt.");
    }
    if (declaration !== "indicator") {
      throw new Error("Pine-Filter braucht eine indicator()-Deklaration.");
    }
    indicator.prepare({ debug: false });
    const pine = new PineTS(provider, symbol, "D");
    pine.setMaxLoops(20_000);
    const context = await pine.run(indicator);
    const ctx = rootContext(context);
    const plots = isRecord(ctx.plots) ? ctx.plots : null;
    if (!plots) throw new Error("Skript liefert keine Plots.");
    const keys = Object.keys(plots).filter((key) => {
      if (key.startsWith("__") || key.startsWith("_")) return false;
      const entry = plots[key];
      return isRecord(entry) && Array.isArray(entry.data);
    });
    if (!keys.length) throw new Error("Skript liefert keine benannten Plots.");
    let key: string | undefined;
    if (request.plot) {
      key = keys.find((candidate) => candidate === request.plot);
      if (!key) {
        throw new Error(
          `Plot „${request.plot}“ nicht gefunden. Vorhandene Plots: ${keys.join(", ")}.`,
        );
      }
    } else {
      key = keys[0];
    }
    const entry = plots[key];
    const data = isRecord(entry) && Array.isArray(entry.data) ? entry.data : [];
    if (!data.length) throw new Error(`Plot „${key}“ enthält keine Werte.`);
    const value = plotValue(data[data.length - 1]);
    const matched =
      value !== null &&
      comparePineValue(value, request.operator, request.value);
    return {
      symbol,
      value,
      matched,
      plotKey: key,
      bars: bars.length,
      error: null,
    };
  } catch (caught) {
    const message =
      caught instanceof Error
        ? caught.message
        : String(caught ?? "Unbekannter Pine-Fehler");
    return {
      symbol,
      value: null,
      matched: false,
      plotKey: null,
      bars: bars.length,
      error: message.trim().slice(0, 500) || "Unbekannter Pine-Fehler.",
    };
  }
}

async function handle(raw: unknown): Promise<void> {
  if (!isRecord(raw) || typeof raw.id !== "string") return;
  const id = raw.id;
  try {
    const request = raw as unknown as PineFilterWorkerRequest;
    if (
      typeof request.source !== "string" ||
      !Array.isArray(request.symbols) ||
      request.symbols.length === 0 ||
      request.symbols.length > MAX_SYMBOLS_PER_JOB ||
      !Number.isFinite(request.value) ||
      !["gt", "gte", "lt", "lte", "eq", "neq"].includes(request.operator)
    ) {
      scope.postMessage({
        id,
        ok: false,
        error: "Ungültige Pine-Filter-Anfrage.",
      });
      return;
    }
    const results: PineFilterSymbolResult[] = [];
    for (const input of request.symbols) {
      if (!isRecord(input) || typeof input.symbol !== "string") {
        results.push({
          symbol: String(isRecord(input) ? input.symbol : "?"),
          value: null,
          matched: false,
          plotKey: null,
          bars: 0,
          error: "Ungültiger Symbol-Eintrag.",
        });
        continue;
      }
      results.push(
        await evaluateSymbol(request, {
          symbol: input.symbol,
          bars: Array.isArray(input.bars)
            ? (input.bars as PineFilterSymbolInput["bars"])
            : [],
        }),
      );
    }
    scope.postMessage({ id, ok: true, results });
  } catch (caught) {
    scope.postMessage({
      id,
      ok: false,
      error: (caught instanceof Error
        ? caught.message
        : "PineTS-Lauf fehlgeschlagen."
      ).slice(0, 500),
    });
  }
}

scope.onmessage = (event) => {
  void handle(event.data);
};
