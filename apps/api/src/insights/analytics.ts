import { clamp } from "./http";
import type {
  DailyBar,
  Quote,
  ScreenerCondition,
  ScreenerField,
  ScreenerOperator,
  ScreenerPine,
  ScreenerRow,
  ScreenerRule,
  Sentiment,
  WatchlistSort,
} from "./types";

export const SCREENER_FIELDS: {
  field: ScreenerField;
  label: string;
  kind: "number" | "boolean";
  unit: string | null;
  hint: string;
}[] = [
  {
    field: "price",
    label: "Kurs",
    kind: "number",
    unit: "Währung",
    hint: "Letzter Kurs oder Schlusskurs.",
  },
  {
    field: "changePercent",
    label: "Tagesänderung",
    kind: "number",
    unit: "%",
    hint: "Kurs gegen Vortagesschluss.",
  },
  {
    field: "volume",
    label: "Volumen",
    kind: "number",
    unit: "Stück",
    hint: "Volumen der letzten Tagesbar.",
  },
  {
    field: "avgVolume20",
    label: "Ø Volumen 20",
    kind: "number",
    unit: "Stück",
    hint: "Mittel der 20 abgeschlossenen Tage vor der letzten Bar.",
  },
  {
    field: "volumeRatio20",
    label: "Volumenverhältnis 20",
    kind: "number",
    unit: "x",
    hint: "Letztes Volumen geteilt durch Ø Volumen 20.",
  },
  {
    field: "dollarVolume",
    label: "Umsatz",
    kind: "number",
    unit: "Währung",
    hint: "Kurs mal letztes Volumen.",
  },
  {
    field: "rsi14",
    label: "RSI 14",
    kind: "number",
    unit: "Punkte",
    hint: "Wilder-RSI über Tagesschlusskurse.",
  },
  {
    field: "sma20",
    label: "SMA 20",
    kind: "number",
    unit: "Währung",
    hint: "Einfacher gleitender Durchschnitt der letzten 20 Schlusskurse.",
  },
  {
    field: "sma50",
    label: "SMA 50",
    kind: "number",
    unit: "Währung",
    hint: "Einfacher gleitender Durchschnitt der letzten 50 Schlusskurse.",
  },
  {
    field: "priceVsSma20Percent",
    label: "Kurs vs. SMA 20",
    kind: "number",
    unit: "%",
    hint: "Abstand des Kurses zum SMA 20.",
  },
  {
    field: "priceVsSma50Percent",
    label: "Kurs vs. SMA 50",
    kind: "number",
    unit: "%",
    hint: "Abstand des Kurses zum SMA 50.",
  },
  {
    field: "high20",
    label: "20-Tage-Hoch",
    kind: "number",
    unit: "Währung",
    hint: "Höchstes Hoch der 20 abgeschlossenen Tage vor der letzten Bar.",
  },
  {
    field: "distanceToHigh20Percent",
    label: "Abstand 20-Tage-Hoch",
    kind: "number",
    unit: "%",
    hint: "Kurs gegen 20-Tage-Hoch; positiv bedeutet darüber.",
  },
  {
    field: "breakout20",
    label: "Ausbruch über 20-Tage-Hoch",
    kind: "boolean",
    unit: null,
    hint: "Kurs liegt über dem 20-Tage-Hoch.",
  },
  {
    field: "momentum20Percent",
    label: "Momentum 20 Tage",
    kind: "number",
    unit: "%",
    hint: "Schlusskurs gegen Schlusskurs vor 20 Handelstagen.",
  },
  {
    field: "momentum60Percent",
    label: "Momentum 60 Tage",
    kind: "number",
    unit: "%",
    hint: "Schlusskurs gegen Schlusskurs vor 60 Handelstagen.",
  },
  {
    field: "atr14Percent",
    label: "ATR 14",
    kind: "number",
    unit: "%",
    hint: "Wilder-ATR 14 geteilt durch letzten Schlusskurs.",
  },
];

export const SCREENER_FIELD_SET = new Set(SCREENER_FIELDS.map((f) => f.field));
export const SCREENER_OPERATORS: ScreenerOperator[] = [
  "gt",
  "gte",
  "lt",
  "lte",
  "eq",
  "neq",
];

export function isBooleanField(field: ScreenerField): boolean {
  return field === "breakout20";
}

export const PINE_FILTER_LIMITS = {
  minSourceLength: 20,
  maxSourceLength: 10_000,
  maxLines: 300,
  maxPlotLength: 80,
} as const;

function stripPineNoise(source: string): string {
  return source
    .replace(/\/\/[^\n]*/g, " ")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
}

/**
 * Static guard for own, reviewed screener scripts. It does not prove Pine
 * semantics (PineTS compiles in the browser worker), but it keeps the worker
 * free of imports, secondary-data requests, alerts and network/JS escape
 * patterns. The client worker also has connect-src 'none' and no fetch code.
 */
export function validatePineFilterSource(
  raw: unknown,
): { ok: true; source: string } | { ok: false; message: string } {
  if (typeof raw !== "string") {
    return { ok: false, message: "Pine-Quelltext muss Text sein." };
  }
  const source = raw.replace(/\r\n?/g, "\n").trim();
  if (source.length < PINE_FILTER_LIMITS.minSourceLength) {
    return { ok: false, message: "Pine-Skript ist zu kurz." };
  }
  if (source.length > PINE_FILTER_LIMITS.maxSourceLength) {
    return {
      ok: false,
      message: `Pine-Skript überschreitet ${PINE_FILTER_LIMITS.maxSourceLength} Zeichen.`,
    };
  }
  if (source.split("\n").length > PINE_FILTER_LIMITS.maxLines) {
    return {
      ok: false,
      message: `Pine-Skript überschreitet ${PINE_FILTER_LIMITS.maxLines} Zeilen.`,
    };
  }
  if (!/(?:^|\n)\s*\/\/@version=[56]\b/.test(source)) {
    return {
      ok: false,
      message: "Pine-Skript braucht //@version=5 oder //@version=6.",
    };
  }
  const code = stripPineNoise(source);
  if (!/\bindicator\s*\(/.test(code)) {
    return {
      ok: false,
      message: "Pine-Filter muss ein indicator()-Skript sein.",
    };
  }
  if (!/\bplot\s*\(/.test(code)) {
    return {
      ok: false,
      message: "Pine-Filter braucht mindestens ein plot() als Ergebnis.",
    };
  }
  const forbidden: { pattern: RegExp; label: string }[] = [
    { pattern: /\b(?:strategy|library)\s*\(/, label: "strategy()/library()" },
    { pattern: /\bimport\b/, label: "import" },
    { pattern: /\brequest\s*\./, label: "request.*" },
    {
      pattern: /\balert(?:condition)?\s*\(/,
      label: "alert()/alertcondition()",
    },
    {
      pattern:
        /\b(?:fetch|eval|importScripts|XMLHttpRequest|WebAssembly|postMessage|globalThis)\b/,
      label: "Netzwerk-/JS-Zugriff",
    },
    { pattern: /\bnew\s+Function\b/, label: "new Function" },
  ];
  for (const item of forbidden) {
    if (item.pattern.test(code)) {
      return {
        ok: false,
        message: `Pine-Filter enthält nicht erlaubte Muster: ${item.label}.`,
      };
    }
  }
  return { ok: true, source };
}

function validatePineFilter(
  raw: unknown,
): { ok: true; pine: ScreenerPine | null } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, pine: null };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "pine muss ein Objekt oder null sein." };
  }
  const rec = raw as Record<string, unknown>;
  if (rec.attested !== true) {
    return {
      ok: false,
      message:
        "Pine-Filter benötigt die Bestätigung, dass es ein eigenes geprüftes Skript ist.",
    };
  }
  const source = validatePineFilterSource(rec.source);
  if (!source.ok) return source;
  let plot: string | null = null;
  if (rec.plot !== undefined && rec.plot !== null) {
    if (typeof rec.plot !== "string") {
      return { ok: false, message: "pine.plot muss Text oder null sein." };
    }
    const clean = rec.plot.trim();
    if (clean.length > PINE_FILTER_LIMITS.maxPlotLength) {
      return { ok: false, message: "pine.plot ist zu lang." };
    }
    plot = clean || null;
  }
  const operator = rec.operator as ScreenerOperator;
  if (typeof operator !== "string" || !SCREENER_OPERATORS.includes(operator)) {
    return { ok: false, message: "pine.operator ist ungültig." };
  }
  if (typeof rec.value !== "number" || !Number.isFinite(rec.value)) {
    return { ok: false, message: "pine.value muss eine endliche Zahl sein." };
  }
  return {
    ok: true,
    pine: {
      source: source.source,
      plot,
      operator,
      value: rec.value,
      attested: true,
    },
  };
}

export function defaultRule(): ScreenerRule {
  return {
    version: 1,
    universe: "watchlist",
    match: "all",
    conditions: [{ field: "breakout20", operator: "eq", value: true }],
    pine: null,
    sort: { field: "changePercent", direction: "desc" },
    limit: 50,
  };
}

export function validateScreenerRule(
  input: unknown,
): { ok: true; rule: ScreenerRule } | { ok: false; message: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, message: "Regel muss ein Objekt sein." };
  }
  const rec = input as Record<string, unknown>;
  if (rec.version !== 1)
    return { ok: false, message: "Regelversion muss 1 sein." };
  if (rec.universe !== "watchlist" && rec.universe !== "market") {
    return { ok: false, message: "Universum muss watchlist oder market sein." };
  }
  if (rec.match !== "all" && rec.match !== "any") {
    return { ok: false, message: "Verknüpfung muss all oder any sein." };
  }
  const pineResult = validatePineFilter(rec.pine);
  if (!pineResult.ok) return pineResult;
  const pine = pineResult.pine;
  if (!Array.isArray(rec.conditions) || rec.conditions.length > 8) {
    return { ok: false, message: "Regel erlaubt höchstens 8 Bedingungen." };
  }
  if (rec.conditions.length === 0 && !pine) {
    return {
      ok: false,
      message: "Regel braucht 1 bis 8 Bedingungen oder einen Pine-Filter.",
    };
  }
  const conditions: ScreenerCondition[] = [];
  for (const raw of rec.conditions) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, message: "Bedingung muss ein Objekt sein." };
    }
    const item = raw as Record<string, unknown>;
    const field = item.field as ScreenerField;
    const operator = item.operator as ScreenerOperator;
    if (typeof field !== "string" || !SCREENER_FIELD_SET.has(field)) {
      return { ok: false, message: `Unbekanntes Feld: ${String(item.field)}.` };
    }
    if (
      typeof operator !== "string" ||
      !SCREENER_OPERATORS.includes(operator)
    ) {
      return {
        ok: false,
        message: `Unbekannter Operator: ${String(item.operator)}.`,
      };
    }
    if (isBooleanField(field)) {
      if (typeof item.value !== "boolean") {
        return { ok: false, message: `${field} erwartet true oder false.` };
      }
      if (operator !== "eq" && operator !== "neq") {
        return { ok: false, message: `${field} unterstützt nur eq oder neq.` };
      }
      conditions.push({ field, operator, value: item.value });
    } else {
      if (typeof item.value !== "number" || !Number.isFinite(item.value)) {
        return { ok: false, message: `${field} erwartet eine endliche Zahl.` };
      }
      conditions.push({ field, operator, value: item.value });
    }
  }
  const sortRaw = rec.sort;
  if (!sortRaw || typeof sortRaw !== "object" || Array.isArray(sortRaw)) {
    return { ok: false, message: "Sortierung fehlt." };
  }
  const sortRec = sortRaw as Record<string, unknown>;
  const sortField = sortRec.field as ScreenerField;
  if (typeof sortField !== "string" || !SCREENER_FIELD_SET.has(sortField)) {
    return { ok: false, message: "Unbekanntes Sortierfeld." };
  }
  if (sortRec.direction !== "asc" && sortRec.direction !== "desc") {
    return { ok: false, message: "Sortierrichtung muss asc oder desc sein." };
  }
  const limit =
    typeof rec.limit === "number" && Number.isInteger(rec.limit)
      ? rec.limit
      : NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    return {
      ok: false,
      message: "Limit muss eine ganze Zahl von 1 bis 200 sein.",
    };
  }
  return {
    ok: true,
    rule: {
      version: 1,
      universe: rec.universe,
      match: rec.match,
      conditions,
      pine,
      sort: { field: sortField, direction: sortRec.direction },
      limit,
    },
  };
}

export function validateSort(value: unknown): WatchlistSort | null {
  return value === "custom" || value === "change-desc" || value === "change-asc"
    ? value
    : null;
}

/* ------------------------------------------------------------------ */
/* Technical indicators                                                */
/* ------------------------------------------------------------------ */

function sma(values: number[], period: number, offsetEnd = 0): number | null {
  const end = values.length - offsetEnd;
  if (period <= 0 || end < period) return null;
  let sum = 0;
  for (let i = end - period; i < end; i += 1) sum += values[i];
  return sum / period;
}

function wilderRsi(closes: number[], period = 14): number | null {
  if (closes.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const delta = closes[i] - closes[i - 1];
    if (delta >= 0) gain += delta;
    else loss -= delta;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  for (let i = period + 1; i < closes.length; i += 1) {
    const delta = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(delta, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-delta, 0)) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function wilderAtr(bars: DailyBar[], period = 14): number | null {
  if (bars.length < period + 1) return null;
  const trueRanges: number[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const prev = bars[i - 1];
    const bar = bars[i];
    trueRanges.push(
      Math.max(
        bar.high - bar.low,
        Math.abs(bar.high - prev.close),
        Math.abs(bar.low - prev.close),
      ),
    );
  }
  if (trueRanges.length < period) return null;
  let atr = trueRanges.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trueRanges.length; i += 1) {
    atr = (atr * (period - 1) + trueRanges[i]) / period;
  }
  return atr;
}

export function emptyMetrics(): Record<ScreenerField, number | boolean | null> {
  const metrics = {} as Record<ScreenerField, number | boolean | null>;
  for (const def of SCREENER_FIELDS) metrics[def.field] = null;
  return metrics;
}

export function computeScreenerRow(
  symbol: string,
  bars: DailyBar[],
  quote: Quote | null,
  meta: { name: string | null; sector: string | null },
): ScreenerRow {
  const metrics = emptyMetrics();
  const closes = bars.map((b) => b.close);
  const lastBar = bars.length ? bars[bars.length - 1] : null;
  const price = quote?.price ?? lastBar?.close ?? null;
  const priorBars = bars.slice(0, -1);
  const prior20Bars = priorBars.slice(-20);

  metrics.price = price;
  if (quote?.changePercent !== null && quote?.changePercent !== undefined) {
    metrics.changePercent = quote.changePercent;
  } else if (bars.length >= 2) {
    const prev = bars[bars.length - 2];
    const last = bars[bars.length - 1];
    metrics.changePercent =
      prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : null;
  }
  metrics.volume = lastBar ? lastBar.volume : null;
  metrics.avgVolume20 =
    prior20Bars.length >= 20
      ? prior20Bars.reduce((sum, b) => sum + b.volume, 0) / 20
      : null;
  metrics.volumeRatio20 =
    metrics.avgVolume20 !== null && lastBar && metrics.avgVolume20 > 0
      ? lastBar.volume / metrics.avgVolume20
      : null;
  metrics.dollarVolume =
    price !== null && lastBar ? price * lastBar.volume : null;
  metrics.rsi14 = wilderRsi(closes, 14);
  metrics.sma20 = sma(closes, 20);
  metrics.sma50 = sma(closes, 50);
  metrics.priceVsSma20Percent =
    price !== null && metrics.sma20 !== null && metrics.sma20 > 0
      ? (price / metrics.sma20 - 1) * 100
      : null;
  metrics.priceVsSma50Percent =
    price !== null && metrics.sma50 !== null && metrics.sma50 > 0
      ? (price / metrics.sma50 - 1) * 100
      : null;
  metrics.high20 =
    prior20Bars.length >= 20
      ? Math.max(...prior20Bars.map((b) => b.high))
      : null;
  metrics.distanceToHigh20Percent =
    price !== null && metrics.high20 !== null && metrics.high20 > 0
      ? (price / metrics.high20 - 1) * 100
      : null;
  metrics.breakout20 =
    price !== null && metrics.high20 !== null ? price > metrics.high20 : null;
  metrics.momentum20Percent =
    closes.length >= 21 && closes[closes.length - 21] > 0
      ? (closes[closes.length - 1] / closes[closes.length - 21] - 1) * 100
      : null;
  metrics.momentum60Percent =
    closes.length >= 61 && closes[closes.length - 61] > 0
      ? (closes[closes.length - 1] / closes[closes.length - 61] - 1) * 100
      : null;
  const atr = wilderAtr(bars, 14);
  metrics.atr14Percent =
    atr !== null && lastBar && lastBar.close > 0
      ? (atr / lastBar.close) * 100
      : null;

  const times = [
    quote?.time ?? null,
    lastBar?.time ?? null,
    bars.length >= 2 ? bars[bars.length - 2].time : null,
  ].filter((t): t is number => t !== null);
  // Use the freshest observation. If the quote time is newest, keep it; otherwise the last bar date.
  const latest = times.length ? Math.max(...times) : null;
  let sparkline = closes.slice(-20);
  if (sparkline.length < 2 && price !== null) sparkline = [...sparkline, price];
  return {
    symbol,
    name: meta.name,
    sector: meta.sector,
    metrics,
    sparkline,
    time: latest,
    source: quote?.source ?? "Tagesbars",
    delayed: quote?.delayed ?? null,
  };
}

export function evaluateCondition(
  actual: number | boolean | null,
  condition: ScreenerCondition,
): boolean {
  if (actual === null) return false;
  if (typeof actual === "boolean" || typeof condition.value === "boolean") {
    if (typeof actual !== "boolean" || typeof condition.value !== "boolean")
      return false;
    return condition.operator === "eq"
      ? actual === condition.value
      : actual !== condition.value;
  }
  const a = actual;
  const b = condition.value;
  switch (condition.operator) {
    case "gt":
      return a > b;
    case "gte":
      return a >= b;
    case "lt":
      return a < b;
    case "lte":
      return a <= b;
    case "eq":
      return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
    case "neq":
      return Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  }
}

export function ruleMatches(rule: ScreenerRule, row: ScreenerRow): boolean {
  // Zero declarative conditions are allowed only together with a Pine filter;
  // PineTS then decides in the browser worker. An empty declarative part is a
  // pure candidate pre-filter, never a final match by itself.
  if (rule.conditions.length === 0) return true;
  const results = rule.conditions.map((condition) =>
    evaluateCondition(row.metrics[condition.field], condition),
  );
  return rule.match === "all" ? results.every(Boolean) : results.some(Boolean);
}

export function sortScreenerRows(
  rows: ScreenerRow[],
  rule: ScreenerRule,
): ScreenerRow[] {
  const { field, direction } = rule.sort;
  const factor = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = a.metrics[field];
    const bv = b.metrics[field];
    if (av === null && bv === null) return a.symbol.localeCompare(b.symbol);
    if (av === null) return 1;
    if (bv === null) return -1;
    if (typeof av === "boolean" || typeof bv === "boolean") {
      const diff = Number(av) - Number(bv);
      return diff !== 0 ? diff * factor : a.symbol.localeCompare(b.symbol);
    }
    if (av !== bv) return (av - bv) * factor;
    return a.symbol.localeCompare(b.symbol);
  });
}

/* ------------------------------------------------------------------ */
/* Sentiment                                                           */
/* ------------------------------------------------------------------ */

function sentimentLabel(score: number, prefix: string): string {
  if (score >= 0.45) return `${prefix}: überwiegend positiv`;
  if (score >= 0.15) return `${prefix}: leicht positiv`;
  if (score > -0.15) return `${prefix}: neutral`;
  if (score > -0.45) return `${prefix}: leicht negativ`;
  return `${prefix}: überwiegend negativ`;
}

const INDEX_SENTIMENT_METHOD =
  "Indexkomponente: tanh(Ø Tagesänderung / 1,2 %) aus verfügbaren Indizes; Marktbreite: (Gewinner − Verlierer) / gültige Titel bei Abdeckung ≥ 60 % und ≥ 3 Titeln; Volatilität: 0,5·clamp((20 − Stand)/10) + 0,5·clamp(−Tagesänderung/8 %). Gewichte 45 % / 35 % / 20 %, fehlende Komponenten werden nur bei mindestens zwei verfügbaren Komponenten umgewichtet. Fehlende Daten sind kein neutrales Signal.";

export function computeSentiment(input: {
  indexSymbols: string[];
  quotes: Record<string, Quote>;
  universe: {
    total: number;
    totalKnown: boolean;
    configured: boolean;
    changes: { symbol: string; changePercent: number | null }[];
  };
  volatilitySymbol: string;
  watchlistSymbols: string[];
  now: number;
}): Sentiment {
  const indexValid: {
    symbol: string;
    changePercent: number;
    time: number | null;
    source: string;
  }[] = [];
  const indexMissing: string[] = [];
  for (const symbol of input.indexSymbols) {
    const quote = input.quotes[symbol];
    if (
      quote?.changePercent !== null &&
      quote?.changePercent !== undefined &&
      Number.isFinite(quote.changePercent)
    ) {
      indexValid.push({
        symbol,
        changePercent: quote.changePercent,
        time: quote.time,
        source: quote.source,
      });
    } else {
      indexMissing.push(symbol);
    }
  }
  const averageIndexChange = indexValid.length
    ? indexValid.reduce((sum, item) => sum + item.changePercent, 0) /
      indexValid.length
    : null;
  const indexAvailable = indexValid.length > 0;
  const indexScore =
    averageIndexChange !== null ? Math.tanh(averageIndexChange / 1.2) : null;

  const validChanges = input.universe.changes.filter(
    (c): c is { symbol: string; changePercent: number } =>
      c.changePercent !== null && Number.isFinite(c.changePercent),
  );
  let advancers = 0;
  let decliners = 0;
  let unchanged = 0;
  for (const c of validChanges) {
    if (c.changePercent > 0.000001) advancers += 1;
    else if (c.changePercent < -0.000001) decliners += 1;
    else unchanged += 1;
  }
  const coverage =
    input.universe.total > 0 ? validChanges.length / input.universe.total : 0;
  let breadthReason: string | null = null;
  if (!input.universe.configured) {
    breadthReason = "Kein Marktuniversum konfiguriert.";
  } else if (!input.universe.totalKnown) {
    breadthReason =
      "Gesamtzahl des Universums unbekannt (Stichprobe wegen Limit oder offener Pagination); Marktbreite nicht belastbar.";
  } else if (input.universe.total === 0) {
    breadthReason = "Marktuniversum enthält keine bewertbaren Titel.";
  } else if (input.universe.total < 3) {
    breadthReason = "Marktuniversum hat weniger als 3 Titel.";
  } else if (coverage < 0.6) {
    breadthReason = `Abdeckung ${(coverage * 100).toFixed(1)} % liegt unter 60 %.`;
  }
  const breadthAvailable = breadthReason === null && validChanges.length > 0;
  const breadthScore = breadthAvailable
    ? (advancers - decliners) / validChanges.length
    : null;

  const volatilityQuote = input.quotes[input.volatilitySymbol];
  const volLevel = volatilityQuote?.price ?? null;
  const volChange = volatilityQuote?.changePercent ?? null;
  let volScore: number | null = null;
  let volReason: string | null = null;
  if (volLevel === null) {
    volReason = "Kein Volatilitätsstand verfügbar.";
  } else if (volLevel <= 0) {
    volReason = "Ungültiger Volatilitätsstand.";
  } else {
    const levelPart = clamp((20 - volLevel) / 10, -1, 1);
    volScore =
      volChange !== null
        ? 0.5 * levelPart + 0.5 * clamp(-volChange / 8, -1, 1)
        : levelPart;
  }

  const availableComponents: {
    key: "indices" | "breadth" | "volatility";
    score: number;
    weight: number;
  }[] = [];
  if (indexScore !== null)
    availableComponents.push({
      key: "indices",
      score: indexScore,
      weight: 0.45,
    });
  if (breadthScore !== null)
    availableComponents.push({
      key: "breadth",
      score: breadthScore,
      weight: 0.35,
    });
  if (volScore !== null)
    availableComponents.push({
      key: "volatility",
      score: volScore,
      weight: 0.2,
    });

  const base = {
    components: {
      indices: {
        available: indexAvailable,
        score: indexScore,
        averageChangePercent: averageIndexChange,
        coverage: indexValid.length,
        total: input.indexSymbols.length,
        missing: indexMissing,
      },
      breadth: {
        available: breadthAvailable,
        score: breadthScore,
        advancers,
        decliners,
        unchanged,
        coverage,
        total: input.universe.total,
        reason: breadthReason,
      },
      volatility: {
        available: volScore !== null,
        score: volScore,
        level: volLevel,
        changePercent: volChange,
        symbol: input.volatilitySymbol,
        reason: volReason,
      },
    },
    asOf: input.now,
    sources: [
      ...new Set(
        indexValid
          .map((i) => i.source)
          .concat(volatilityQuote ? [volatilityQuote.source] : []),
      ),
    ],
  };

  const explanatory: string[] = [];
  if (indexAvailable) {
    explanatory.push(
      `Indizes Ø ${(averageIndexChange ?? 0) >= 0 ? "+" : ""}${(averageIndexChange ?? 0).toFixed(2)} % (${indexValid.length}/${input.indexSymbols.length})`,
    );
  }
  if (breadthAvailable) {
    explanatory.push(
      `Marktbreite ${advancers} Gewinner / ${decliners} Verlierer bei ${(coverage * 100).toFixed(0)} % Abdeckung`,
    );
  }
  if (volScore !== null && volLevel !== null) {
    explanatory.push(
      `Volatilität ${input.volatilitySymbol} ${volLevel.toFixed(2)}${volChange !== null ? ` (${volChange >= 0 ? "+" : ""}${volChange.toFixed(2)} % Tag)` : ""}`,
    );
  }
  const methodSuffix = explanatory.length
    ? ` Aktuell: ${explanatory.join("; ")}.`
    : "";

  if (availableComponents.length >= 2) {
    const totalWeight = availableComponents.reduce(
      (sum, c) => sum + c.weight,
      0,
    );
    const score = availableComponents.reduce(
      (sum, c) => sum + (c.score * c.weight) / totalWeight,
      0,
    );
    return {
      basis: "market",
      score,
      label: sentimentLabel(score, "Marktstimmung"),
      method: INDEX_SENTIMENT_METHOD + methodSuffix,
      ...base,
    };
  }

  // Fallback: only the user's watchlist has enough data.
  const watchQuotes = input.watchlistSymbols
    .map((s) => input.quotes[s])
    .filter((q): q is Quote => Boolean(q))
    .map((q) => {
      if (q.changePercent !== null) return q.changePercent;
      if (q.change !== null && q.previousClose && q.previousClose > 0) {
        return (q.change / q.previousClose) * 100;
      }
      return null;
    })
    .filter((v): v is number => v !== null && Number.isFinite(v));
  if (watchQuotes.length > 0) {
    const avg = watchQuotes.reduce((a, b) => a + b, 0) / watchQuotes.length;
    const up = watchQuotes.filter((v) => v > 0.000001).length;
    const down = watchQuotes.filter((v) => v < -0.000001).length;
    const score =
      0.5 * Math.tanh(avg / 1.2) + 0.5 * ((up - down) / watchQuotes.length);
    const marketReasons = [
      !indexAvailable ? "keine Indexdaten" : null,
      !breadthAvailable ? breadthReason : null,
      volScore === null ? volReason : null,
    ].filter(Boolean);
    return {
      basis: "watchlist",
      score,
      label: sentimentLabel(score, "Stimmung meiner Liste"),
      method: `Nur Watchlist-Daten (${watchQuotes.length} Titel): 0,5·tanh(Ø Tagesänderung / 1,2 %) + 0,5·(Gewinner − Verlierer)/Titel. Kein vollständiger Marktvergleich, weil ${marketReasons.join("; ") || "Marktkomponenten fehlen"}.${methodSuffix}`,
      ...base,
    };
  }

  return {
    basis: "unavailable",
    score: null,
    label: "Marktstimmung nicht verfügbar",
    method: `Keine ausreichende Datenbasis (mindestens zwei von drei Marktkomponenten oder Watchlist-Kurse nötig); fehlende Daten werden nicht als neutral gewertet.${methodSuffix}`,
    ...base,
  };
}

export function portfolioDayPercent(
  value: number | null,
  day: number | null,
): number | null {
  if (value === null || day === null) return null;
  const previous = value - day;
  if (!Number.isFinite(previous) || previous <= 0) return null;
  return (day / previous) * 100;
}
