import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  Indicator,
  PineTS,
  type IProvider,
  type ISymbolInfo,
  type Kline,
} from "pinets";
import {
  PINETS_VERSION,
  VELA_PINETS_VERSION,
  VELA_VERSION,
  normalizeSource,
  type BacktestReport,
  type BacktestTrade,
  type BacktestWarning,
  type Bar,
  type InputValues,
  type PineError,
  type StrategySummaryResult,
} from "./types";
import type {
  DebugResult,
  EngineRequest,
  EngineResponse,
  ProfileResult,
  SecurityRequestInfo,
  SeriesMeta,
  StrategySnapshot,
} from "./workerProtocol";

interface WorkerScope {
  onmessage: ((event: MessageEvent<EngineRequest>) => void) | null;
  postMessage(message: EngineResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

function now(): number {
  return performance.now();
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function toPineError(error: unknown, source: string): PineError {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Unbekannter Pine-Fehler";
  const message = raw.trim() || "Unbekannter Pine-Fehler";
  const lineCount = Math.max(1, source.split("\n").length);
  const clampLine = (value: number) => Math.min(lineCount, Math.max(1, value));
  const lineMatch = message.match(/(?:line|Line|Zeile)\s*[:#]?\s*(\d+)/);
  if (lineMatch) {
    const columnMatch = message.match(
      /(?:column|Column|Spalte|col)\s*[:#]?\s*(\d+)/,
    );
    return {
      message,
      line: clampLine(Number(lineMatch[1])),
      column: columnMatch ? Number(columnMatch[1]) : undefined,
    };
  }
  const pairMatch =
    message.match(/\((\d+):(\d+)\)/) ??
    message.match(/\[(\d+):(\d+)\]/) ??
    message.match(/\bat\s+(\d+):(\d+)/);
  if (pairMatch)
    return {
      message,
      line: clampLine(Number(pairMatch[1])),
      column: Number(pairMatch[2]),
    };
  return { message };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => canonical(entry));
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const entry = source[key];
      if (entry !== undefined) result[key] = canonical(entry);
    }
    return result;
  }
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  return value;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(canonical(value));
}

async function sha256Hex(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle)
    return bytesToHex(sha256(new TextEncoder().encode(text)));
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function intervalDurationMs(interval: string): number {
  const numeric = Number(interval);
  if (Number.isInteger(numeric) && numeric > 0) return numeric * 60_000;
  if (interval === "D") return 86_400_000;
  if (interval === "W") return 7 * 86_400_000;
  if (interval === "M") return 30 * 86_400_000;
  throw new Error(`Intervall ${interval} wird nicht unterstützt.`);
}

function normalizeInterval(timeframe: string): string {
  const raw = String(timeframe ?? "").trim();
  const upper = raw.toUpperCase();
  if (upper === "D" || upper === "1D") return "D";
  if (upper === "W" || upper === "1W") return "W";
  if (upper === "M" || upper === "1M") return "M";
  if (/^\d+$/.test(raw)) {
    const numeric = Number(raw);
    if (Number.isInteger(numeric) && numeric > 0 && numeric <= 1440)
      return String(numeric);
  }
  const hours = upper.match(/^(\d+)H$/);
  if (hours) {
    const minutes = Number(hours[1]) * 60;
    if (Number.isInteger(minutes) && minutes > 0 && minutes <= 1440)
      return String(minutes);
  }
  throw new Error(
    `Zeitrahmen ${timeframe} wird von der Markt-API nicht unterstützt.`,
  );
}

function normalizeBars(raw: Bar[]): Bar[] {
  if (!Array.isArray(raw)) throw new Error("Keine Marktdaten übergeben.");
  const byTime = new Map<number, Bar>();
  for (const bar of raw) {
    if (!bar || typeof bar !== "object") continue;
    const time = Number(bar.time);
    const open = Number(bar.open);
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    const volume = Number(bar.volume ?? 0);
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

function buildKlines(bars: Bar[], interval: string): Kline[] {
  const duration = intervalDurationMs(interval);
  return bars.map((bar) => ({
    openTime: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    closeTime: bar.time + duration,
    quoteAssetVolume: 0,
    numberOfTrades: 0,
    takerBuyBaseAssetVolume: 0,
    takerBuyQuoteAssetVolume: 0,
    ignore: 0,
  }));
}

function makeSymbolInfo(tickerId: string, currency: string): ISymbolInfo {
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

async function fetchSeriesBars(
  symbol: string,
  interval: string,
): Promise<{ bars: Bar[]; feed: string; currency: string; delayed: boolean }> {
  const params = new URLSearchParams({ symbol, interval });
  let response: Response;
  try {
    response = await fetch(`/api/market/bars?${params.toString()}`, {
      cache: "no-store",
      redirect: "error",
      headers: { Accept: "application/json" },
    });
  } catch {
    throw new Error(`Marktdaten für ${symbol} (${interval}) nicht erreichbar.`);
  }
  if (
    !response.ok ||
    !response.headers.get("content-type")?.includes("application/json")
  ) {
    throw new Error(
      `Marktdaten für ${symbol} (${interval}) nicht verfügbar (HTTP ${response.status}).`,
    );
  }
  const data = (await response.json()) as unknown;
  if (!data || typeof data !== "object")
    throw new Error("Ungültige Marktantwort.");
  const series = data as Record<string, unknown>;
  if (!Array.isArray(series.bars))
    throw new Error("Marktantwort enthält keine Bars.");
  return {
    bars: normalizeBars(series.bars as Bar[]),
    feed: typeof series.feed === "string" ? series.feed : "unbekannt",
    currency: typeof series.currency === "string" ? series.currency : "USD",
    delayed: Boolean(series.delayed),
  };
}

/**
 * Datenprovider für PineTS: die Hauptserie ist die übergebene, bereits
 * abgeschnittene Barfolge. Sekundärserien (request.security) werden über die
 * Markt-API geladen und strikt auf den Simulationszeitpunkt beschnitten.
 */
class CutoffProvider implements IProvider {
  private readonly primaryKey: string;
  private readonly primary: Kline[];
  private readonly cutoff: number;
  private readonly meta: SeriesMeta;
  private readonly cache = new Map<string, Kline[]>();
  readonly securityRequests: SecurityRequestInfo[] = [];

  constructor(
    symbol: string,
    interval: string,
    primaryBars: Bar[],
    cutoff: number,
    meta: SeriesMeta,
  ) {
    this.primaryKey = `${symbol}|${interval}`;
    this.primary = buildKlines(primaryBars, interval);
    this.cutoff = cutoff;
    this.meta = meta;
    this.cache.set(this.primaryKey, this.primary);
  }

  configure(): void {
    return undefined;
  }

  async getSymbolInfo(tickerId: string): Promise<ISymbolInfo> {
    const ticker = tickerId.includes(":")
      ? tickerId.slice(tickerId.lastIndexOf(":") + 1)
      : tickerId;
    return makeSymbolInfo(ticker, this.meta.currency);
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
    const seriesInterval = normalizeInterval(timeframe);
    const key = `${cleanTicker}|${seriesInterval}`;
    if (key === this.primaryKey) {
      return typeof limit === "number" && limit > 0
        ? this.primary.slice(-limit)
        : this.primary;
    }
    let klines = this.cache.get(key);
    if (!klines) {
      const fetched = await fetchSeriesBars(cleanTicker, seriesInterval);
      klines = buildKlines(fetched.bars, seriesInterval);
      this.cache.set(key, klines);
      this.securityRequests.push({
        symbol: cleanTicker,
        interval: seriesInterval,
        bars: fetched.bars.length,
      });
    }
    let end = this.cutoff;
    if (typeof eDate === "number" && Number.isFinite(eDate))
      end = Math.min(end, eDate);
    let filtered = klines.filter(
      (entry) =>
        entry.closeTime <= end &&
        (sDate === undefined || entry.openTime >= sDate),
    );
    if (typeof limit === "number" && limit > 0)
      filtered = filtered.slice(-limit);
    return filtered;
  }
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function rootContext(raw: unknown): Record<string, unknown> {
  const ctx =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return ctx.fullContext && typeof ctx.fullContext === "object"
    ? (ctx.fullContext as Record<string, unknown>)
    : ctx;
}

function cloneSafe(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null
    )
      return value;
    return undefined;
  }
}

function currentValue(value: unknown): unknown {
  if (Array.isArray(value)) return cloneSafe(value[value.length - 1]);
  if (
    value &&
    typeof value === "object" &&
    Array.isArray((value as { data?: unknown }).data)
  ) {
    const data = (value as { data: unknown[] }).data;
    return cloneSafe(data[data.length - 1]);
  }
  return cloneSafe(value);
}

function sourceName(key: string): string {
  return key.replace(/^glb\d+_/, "");
}

function extractVariables(
  ctx: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  let count = 0;
  for (const bucketName of ["const", "var", "let"] as const) {
    const bucket = ctx[bucketName];
    if (!bucket || typeof bucket !== "object") continue;
    for (const [key, value] of Object.entries(
      bucket as Record<string, unknown>,
    )) {
      if (count >= 200) return result;
      if (key.startsWith("_")) continue;
      const current = currentValue(value);
      if (current !== undefined) {
        result[sourceName(key)] = current;
        count++;
      }
    }
  }
  return result;
}

function extractPlots(
  ctx: Record<string, unknown>,
): Array<{ key: string; value: unknown }> {
  const plots = ctx.plots;
  if (!plots || typeof plots !== "object") return [];
  const result: Array<{ key: string; value: unknown }> = [];
  for (const [key, entry] of Object.entries(plots as Record<string, unknown>)) {
    if (result.length >= 50) break;
    if (key.startsWith("__") || key.startsWith("_")) continue;
    if (!entry || typeof entry !== "object") continue;
    const data = (entry as { data?: unknown }).data;
    if (!Array.isArray(data) || !data.length) continue;
    const last = data[data.length - 1] as { value?: unknown };
    const value = cloneSafe(last?.value);
    if (value !== undefined) result.push({ key, value });
  }
  return result;
}

function extractWarnings(ctx: Record<string, unknown>): BacktestWarning[] {
  const warnings = ctx.warnings;
  if (!Array.isArray(warnings)) return [];
  return warnings.slice(0, 200).map((entry) => {
    const item = (entry && typeof entry === "object" ? entry : {}) as Record<
      string,
      unknown
    >;
    return {
      message: String(item.message ?? ""),
      ...(typeof item.method === "string" ? { method: item.method } : {}),
      bar: typeof item.bar === "number" ? item.bar : 0,
    };
  });
}

function extractTrades(
  strategy: Record<string, unknown> | null,
): BacktestTrade[] {
  if (!strategy) return [];
  const closed = Array.isArray(strategy.closedtrades)
    ? (strategy.closedtrades as Record<string, unknown>[])
    : [];
  const open = Array.isArray(strategy.opentrades)
    ? (strategy.opentrades as Record<string, unknown>[])
    : [];
  const trades: BacktestTrade[] = [];
  let index = 0;
  for (const [entries, isOpen] of [
    [closed, false],
    [open, true],
  ] as const) {
    for (const entry of entries) {
      if (trades.length >= 5000) break;
      const item = (entry && typeof entry === "object" ? entry : {}) as Record<
        string,
        unknown
      >;
      const entryPrice = numberOrNull(item.entry_price);
      const entryTime = numberOrNull(item.entry_time);
      const size = numberOrNull(item.size);
      if (
        entryPrice === null ||
        entryTime === null ||
        size === null ||
        size === 0
      )
        continue;
      const exitPrice = numberOrNull(item.exit_price);
      const exitTime = numberOrNull(item.exit_time);
      const trade: BacktestTrade = {
        id: typeof item.id === "string" ? item.id : `trade_${index}`,
        side: size > 0 ? "long" : "short",
        qty: Math.abs(size),
        entryId: typeof item.entry_id === "string" ? item.entry_id : "",
        entryTime,
        entryPrice,
        open:
          isOpen ||
          item.status !== "closed" ||
          exitPrice === null ||
          exitTime === null,
        pnl: numberOrNull(item.profit),
        commission: numberOrNull(item.commission),
        maxDrawdown: numberOrNull(item.max_drawdown),
        maxRunup: numberOrNull(item.max_runup),
      };
      if (typeof item.entry_comment === "string" && item.entry_comment)
        trade.entryComment = item.entry_comment;
      if (exitPrice !== null && exitTime !== null) {
        trade.exitPrice = exitPrice;
        trade.exitTime = exitTime;
        if (typeof item.exit_id === "string") trade.exitId = item.exit_id;
        if (typeof item.exit_comment === "string" && item.exit_comment)
          trade.exitComment = item.exit_comment;
      }
      trades.push(trade);
      index++;
    }
  }
  return trades;
}

function extractSummary(
  strategy: Record<string, unknown> | null | undefined,
): StrategySummaryResult | null {
  if (!strategy) return null;
  const config = (
    strategy.config && typeof strategy.config === "object"
      ? strategy.config
      : {}
  ) as Record<string, unknown>;
  const closedTrades = Array.isArray(strategy.closedtrades)
    ? strategy.closedtrades.length
    : 0;
  const openTrades = Array.isArray(strategy.opentrades)
    ? strategy.opentrades.length
    : 0;
  return {
    initialCapital: numberOrNull(strategy.initial_capital),
    equity: numberOrNull(strategy.equity),
    netProfit: numberOrNull(strategy.netprofit),
    openProfit: numberOrNull(strategy.openprofit),
    grossProfit: numberOrNull(strategy.grossprofit),
    grossLoss: numberOrNull(strategy.grossloss),
    maxDrawdown: numberOrNull(strategy.max_drawdown),
    maxDrawdownPercent: numberOrNull(strategy.max_drawdown_percent_value),
    maxRunup: numberOrNull(strategy.max_runup),
    closedTrades,
    openTrades,
    wins: typeof strategy.wintrades === "number" ? strategy.wintrades : 0,
    losses: typeof strategy.losstrades === "number" ? strategy.losstrades : 0,
    even: typeof strategy.eventrades === "number" ? strategy.eventrades : 0,
    cagr: numberOrNull(strategy.cagr),
    sharpe: numberOrNull(strategy.sharpe_ratio),
    sortino: numberOrNull(strategy.sortino_ratio),
    buyHoldPnl: numberOrNull(strategy.buy_and_hold_pnl),
    buyHoldPct: numberOrNull(strategy.buy_and_hold_per_gain),
    outperformance: numberOrNull(strategy.strategy_outperformance),
    accountCurrency:
      typeof strategy.account_currency === "string" && strategy.account_currency
        ? strategy.account_currency
        : typeof config.currency === "string" && config.currency
          ? config.currency
          : "unbekannt",
  };
}

function strategyObject(
  ctx: Record<string, unknown>,
): Record<string, unknown> | null {
  return ctx.strategy && typeof ctx.strategy === "object"
    ? (ctx.strategy as Record<string, unknown>)
    : null;
}

function strategySnapshot(
  strategy: Record<string, unknown> | null,
): StrategySnapshot | null {
  if (!strategy) return null;
  const position = numberOrNull(strategy.position_size);
  return {
    equity: numberOrNull(strategy.equity),
    position,
    netProfit: numberOrNull(strategy.netprofit),
    openProfit: numberOrNull(strategy.openprofit),
  };
}

function validateInputs(inputs: unknown): InputValues {
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) return {};
  const result: InputValues = {};
  const entries = Object.entries(inputs as Record<string, unknown>);
  if (entries.length > 30)
    throw new Error("Zu viele Eingabewerte (maximal 30).");
  for (const [key, value] of entries) {
    if (
      !key ||
      key.length > 80 ||
      ["__proto__", "prototype", "constructor"].includes(key)
    )
      throw new Error("Eingabename ungültig.");
    if (typeof value === "string" && value.length <= 200) result[key] = value;
    else if (typeof value === "boolean") result[key] = value;
    else if (typeof value === "number" && Number.isFinite(value))
      result[key] = value;
    else throw new Error(`Eingabewert für ${key} ist ungültig.`);
  }
  return result;
}

async function runBacktest(
  request: Extract<EngineRequest, { kind: "backtest" }>,
): Promise<BacktestReport> {
  const source = normalizeSource(request.source);
  const allBars = normalizeBars(request.bars);
  const from = request.range.from;
  const to = request.range.to;
  const selected = allBars.filter(
    (bar) =>
      (from === null || bar.time >= from) && (to === null || bar.time <= to),
  );
  if (selected.length < 2)
    throw new Error(
      "Zu wenige Bars im gewählten Zeitraum (mindestens 2 erforderlich).",
    );
  if (selected.length > 200_000)
    throw new Error("Zu viele Bars für einen Backtest (maximal 200.000).");

  const parameters = request.parameters;
  const inputs = validateInputs(parameters.inputs);
  if (
    !Number.isFinite(parameters.initialCapital) ||
    parameters.initialCapital <= 0
  ) {
    throw new Error("Startkapital muss größer als 0 sein.");
  }
  if (
    !["percent", "cash_per_order", "cash_per_contract"].includes(
      parameters.commissionType,
    )
  ) {
    throw new Error("Gebührentyp ungültig.");
  }
  if (
    !Number.isFinite(parameters.commissionValue) ||
    parameters.commissionValue < 0
  ) {
    throw new Error("Gebührenwert muss mindestens 0 sein.");
  }
  if (
    !Number.isInteger(parameters.slippageTicks) ||
    parameters.slippageTicks < 0 ||
    parameters.slippageTicks > 100_000
  ) {
    throw new Error(
      "Slippage in Ticks muss eine ganze Zahl zwischen 0 und 100000 sein.",
    );
  }
  if (
    parameters.executionModel !== "next_open" &&
    parameters.executionModel !== "signal_close"
  ) {
    throw new Error("Ausführungsmodell ungültig.");
  }
  if (
    !Number.isFinite(request.range.from ?? 0) ||
    !Number.isFinite(request.range.to ?? 0)
  ) {
    throw new Error("Zeitraum ungültig.");
  }
  // range null ist erlaubt; Number.isFinite(null ?? 0) bleibt endlich.
  if (
    typeof request.range.from === "number" &&
    !Number.isFinite(request.range.from)
  )
    throw new Error("Startzeit ungültig.");
  if (
    typeof request.range.to === "number" &&
    !Number.isFinite(request.range.to)
  )
    throw new Error("Endzeit ungültig.");

  const interval = request.interval;
  const lastBar = selected[selected.length - 1];
  const cutoff = lastBar.time + intervalDurationMs(interval);
  const meta: SeriesMeta = {
    ...request.seriesMeta,
    currency: request.seriesMeta.currency || "USD",
  };
  const provider = new CutoffProvider(
    request.symbol,
    interval,
    selected,
    cutoff,
    meta,
  );

  const indicator = new Indicator(source, inputs);
  const declaration = indicator.getDeclarationType();
  if (declaration !== "strategy")
    throw new Error("Backtest benötigt ein strategy()-Skript.");
  indicator.prepare({ debug: false });
  indicator.prop.initial_capital = parameters.initialCapital;
  indicator.prop.commission_type = parameters.commissionType;
  indicator.prop.commission_value = parameters.commissionValue;
  indicator.prop.slippage = parameters.slippageTicks;
  indicator.prop.process_orders_on_close =
    parameters.executionModel === "signal_close";

  const pine = new PineTS(provider, request.symbol, interval);
  pine.setMaxLoops(200_000);
  const context = await pine.run(indicator);
  const ctx = rootContext(context);
  const strategy = strategyObject(ctx);
  const trades = extractTrades(strategy);
  const summary = extractSummary(strategy);
  if (!summary) throw new Error("PineTS lieferte keinen Strategiezustand.");
  const warnings = extractWarnings(ctx);
  const title =
    ctx.indicator &&
    typeof ctx.indicator === "object" &&
    typeof (ctx.indicator as { title?: unknown }).title === "string"
      ? String((ctx.indicator as { title?: unknown }).title)
      : undefined;

  const scriptHash = await sha256Hex(source);
  const barsHash = await sha256Hex(
    stableStringify(
      selected.map((bar) => [
        bar.time,
        bar.open,
        bar.high,
        bar.low,
        bar.close,
        bar.volume,
      ]),
    ),
  );
  const inputsHash = await sha256Hex(stableStringify(inputs));
  const firstBarTime = selected[0].time;
  const lastBarTime = lastBar.time;
  const engine = {
    pinets: PINETS_VERSION,
    vela: VELA_VERSION,
    velaPinets: VELA_PINETS_VERSION,
    runtime: "web-worker" as const,
    noLookahead: true as const,
    securityCutoff: "eDate-clamped" as const,
  };
  const result = {
    summary,
    trades,
    warnings,
    securityRequests: [...provider.securityRequests],
  };
  const deterministic = {
    engine,
    script: {
      id: request.scriptMeta.id,
      version: request.scriptMeta.version,
      hash: scriptHash,
      declaration: "strategy" as const,
      ...(title ? { title } : {}),
    },
    data: {
      symbol: request.symbol,
      interval,
      feed: meta.feed,
      currency: meta.currency,
      delayed: meta.delayed,
      requestedFrom: request.range.from,
      requestedTo: request.range.to,
      firstBarTime,
      lastBarTime,
      barCount: selected.length,
      barsHash,
    },
    parameters: {
      initialCapital: parameters.initialCapital,
      commissionType: parameters.commissionType,
      commissionValue: parameters.commissionValue,
      slippageTicks: parameters.slippageTicks,
      executionModel: parameters.executionModel,
      inputs,
      inputsHash,
    },
    result,
  };
  const reportHash = await sha256Hex(stableStringify(deterministic));
  return {
    version: 1,
    engine,
    script: deterministic.script,
    data: { ...deterministic.data, fetchedAt: request.fetchedAt },
    parameters: deterministic.parameters,
    result,
    reportHash,
  };
}

async function runDebug(
  request: Extract<EngineRequest, { kind: "debug" }>,
): Promise<DebugResult> {
  const source = normalizeSource(request.source);
  const allBars = normalizeBars(request.bars);
  if (
    !Number.isInteger(request.barIndex) ||
    request.barIndex < 0 ||
    request.barIndex >= allBars.length
  ) {
    throw new Error("Haltepunkt-Bar liegt außerhalb der geladenen Bars.");
  }
  const inputs = validateInputs(request.inputs);
  const primaryBars = allBars.slice(0, request.barIndex + 1);
  const last = primaryBars[primaryBars.length - 1];
  const cutoff = last.time + intervalDurationMs(request.interval);
  const provider = new CutoffProvider(
    request.symbol,
    request.interval,
    primaryBars,
    cutoff,
    request.seriesMeta,
  );
  const indicator = new Indicator(source, inputs);
  const declaration = indicator.getDeclarationType();
  if (!declaration)
    throw new Error("Pine-Deklaration indicator() oder strategy() fehlt.");
  const totalStart = now();
  const prepareStart = now();
  const scriptHash = await sha256Hex(source);
  indicator.prepare({ debug: false });
  const prepareMs = now() - prepareStart;
  const pine = new PineTS(provider, request.symbol, request.interval);
  pine.setMaxLoops(200_000);
  const runStart = now();
  const context = await pine.run(indicator);
  const runMs = now() - runStart;
  const extractStart = now();
  const ctx = rootContext(context);
  const strategy = strategyObject(ctx);
  const variables = extractVariables(ctx);
  const plots = extractPlots(ctx);
  const warnings = extractWarnings(ctx);
  const alerts = Array.isArray(ctx.alerts) ? ctx.alerts.length : 0;
  const strategyInfo = strategySnapshot(strategy);
  const extractMs = now() - extractStart;
  return {
    barIndex: request.barIndex,
    barTime: last.time,
    availableBars: allBars.length,
    bar: {
      open: last.open,
      high: last.high,
      low: last.low,
      close: last.close,
      volume: last.volume,
    },
    variables,
    plots,
    strategy: strategyInfo,
    warnings,
    alerts,
    securityRequests: [...provider.securityRequests],
    timings: {
      prepareMs: roundMs(prepareMs),
      runMs: roundMs(runMs),
      extractMs: roundMs(extractMs),
      totalMs: roundMs(now() - totalStart),
    },
    scriptHash,
    declaration,
  };
}

async function runProfile(
  request: Extract<EngineRequest, { kind: "profile" }>,
): Promise<ProfileResult> {
  const source = normalizeSource(request.source);
  const bars = normalizeBars(request.bars);
  if (bars.length < 2)
    throw new Error("Für ein Profil werden mindestens 2 Bars benötigt.");
  const repeats = Math.min(5, Math.max(1, Math.round(request.repeats)));
  const inputs = validateInputs(request.inputs);
  const last = bars[bars.length - 1];
  const cutoff = last.time + intervalDurationMs(request.interval);
  const provider = new CutoffProvider(
    request.symbol,
    request.interval,
    bars,
    cutoff,
    request.seriesMeta,
  );
  const totalStart = now();
  const indicator = new Indicator(source, inputs);
  const declaration = indicator.getDeclarationType();
  if (!declaration)
    throw new Error("Pine-Deklaration indicator() oder strategy() fehlt.");
  const prepareStart = now();
  indicator.prepare({ debug: false });
  const prepareMs = now() - prepareStart;
  const runTimes: number[] = [];
  let lastContext: unknown = null;
  for (let run = 0; run < repeats; run++) {
    const pine = new PineTS(provider, request.symbol, request.interval);
    pine.setMaxLoops(200_000);
    const runStart = now();
    lastContext = await pine.run(indicator);
    runTimes.push(now() - runStart);
  }
  const extractStart = now();
  const ctx = rootContext(lastContext);
  const strategy = strategyObject(ctx);
  const summary = extractSummary(strategy);
  const warnings = extractWarnings(ctx);
  const alerts = Array.isArray(ctx.alerts) ? ctx.alerts.length : 0;
  const extractMs = now() - extractStart;
  const runMs = runTimes.reduce((sum, value) => sum + value, 0);
  return {
    bars: bars.length,
    repeats,
    scriptHash: await sha256Hex(source),
    declaration,
    timings: {
      prepareMs: roundMs(prepareMs),
      runMs: roundMs(runMs),
      extractMs: roundMs(extractMs),
      totalMs: roundMs(now() - totalStart),
      minRunMs: roundMs(Math.min(...runTimes)),
      avgRunMs: roundMs(runMs / repeats),
      maxRunMs: roundMs(Math.max(...runTimes)),
    },
    warnings,
    alerts,
    securityRequests: [...provider.securityRequests],
    summary,
  };
}

scope.onmessage = async (event) => {
  const request = event.data;
  if (!request || typeof request !== "object" || typeof request.id !== "string")
    return;
  const kind = request.kind;
  try {
    if (kind === "backtest") {
      const result = await runBacktest(request);
      scope.postMessage({ id: request.id, ok: true, kind, result });
      return;
    }
    if (kind === "debug") {
      const result = await runDebug(request);
      scope.postMessage({ id: request.id, ok: true, kind, result });
      return;
    }
    if (kind === "profile") {
      const result = await runProfile(request);
      scope.postMessage({ id: request.id, ok: true, kind, result });
      return;
    }
    throw new Error("Unbekannte Worker-Anfrage.");
  } catch (error) {
    const source =
      "source" in request && typeof request.source === "string"
        ? normalizeSource(request.source)
        : "";
    scope.postMessage({
      id: request.id,
      ok: false,
      kind:
        kind === "backtest" || kind === "debug" || kind === "profile"
          ? kind
          : "debug",
      error: toPineError(error, source),
    });
  }
};
