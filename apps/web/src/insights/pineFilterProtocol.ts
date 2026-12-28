import type { ScreenerOperator } from "./types";

export const PINE_FILTER_LIMITS = {
  minSourceLength: 20,
  maxSourceLength: 10_000,
  maxLines: 300,
  maxPlotLength: 80,
} as const;

export type PineFilterPreset = {
  id: string;
  label: string;
  description: string;
  source: string;
  plot: string;
  operator: ScreenerOperator;
  value: number;
};

/**
 * Own reviewed filter scripts. They only use built-in daily OHLCV and a single
 * numeric plot ("Signal": 1 = match, 0 = no match). Users can still edit the
 * script and must explicitly attest it as their own reviewed script.
 */
export const PINE_FILTER_PRESETS: PineFilterPreset[] = [
  {
    id: "trend-momentum",
    label: "Trend + Momentum (EMA 20/50, RSI 14)",
    description:
      "Signal = 1, wenn EMA 20 über EMA 50 liegt, der Kurs über der EMA 20 schließt und RSI 14 über 50 liegt.",
    plot: "Signal",
    operator: "gt",
    value: 0,
    source: `//@version=6
indicator("Trend + Momentum Filter", overlay=true)

emaFast = ta.ema(close, 20)
emaSlow = ta.ema(close, 50)
rsiValue = ta.rsi(close, 14)
signal = emaFast > emaSlow and close > emaFast and rsiValue > 50 ? 1 : 0
plot(signal, "Signal")
`,
  },
  {
    id: "high20-volume",
    label: "20-Tage-Hoch mit Volumen",
    description:
      "Signal = 1, wenn der Schlusskurs das 20-Tage-Hoch erreicht und das Volumen über dem 1,2-fachen 20-Tage-Durchschnitt liegt.",
    plot: "Signal",
    operator: "gt",
    value: 0,
    source: `//@version=6
indicator("20-Tage-Hoch mit Volumen", overlay=true)

high20 = ta.highest(high, 20)
avgVolume = ta.sma(volume, 20)
signal = close >= high20 and avgVolume > 0 and volume > avgVolume * 1.2 ? 1 : 0
plot(signal, "Signal")
`,
  },
  {
    id: "rsi-rebound",
    label: "RSI-Erholung über 50",
    description:
      "Signal = 1, wenn RSI 14 über 50 liegt und der Kurs über dem SMA 20 schließt.",
    plot: "Signal",
    operator: "gt",
    value: 0,
    source: `//@version=6
indicator("RSI-Erholung Filter", overlay=true)

rsiValue = ta.rsi(close, 14)
avgClose = ta.sma(close, 20)
signal = rsiValue > 50 and close > avgClose ? 1 : 0
plot(signal, "Signal")
`,
  },
];

function stripPineNoise(source: string): string {
  return source
    .replace(/\/\/[^\n]*/g, " ")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
}

/** Mirrors the server guard; the server remains authoritative for saved/running rules. */
export function validatePineFilterSourceClient(raw: string): string | null {
  const source = raw.replace(/\r\n?/g, "\n").trim();
  if (source.length < PINE_FILTER_LIMITS.minSourceLength) {
    return "Pine-Skript ist zu kurz.";
  }
  if (source.length > PINE_FILTER_LIMITS.maxSourceLength) {
    return `Pine-Skript überschreitet ${PINE_FILTER_LIMITS.maxSourceLength} Zeichen.`;
  }
  if (source.split("\n").length > PINE_FILTER_LIMITS.maxLines) {
    return `Pine-Skript überschreitet ${PINE_FILTER_LIMITS.maxLines} Zeilen.`;
  }
  if (!/(?:^|\n)\s*\/\/@version=[56]\b/.test(source)) {
    return "Pine-Skript braucht //@version=5 oder //@version=6.";
  }
  const code = stripPineNoise(source);
  if (!/\bindicator\s*\(/.test(code)) {
    return "Pine-Filter muss ein indicator()-Skript sein.";
  }
  if (!/\bplot\s*\(/.test(code)) {
    return "Pine-Filter braucht mindestens ein plot() als Ergebnis.";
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
      return `Pine-Filter enthält nicht erlaubte Muster: ${item.label}.`;
    }
  }
  return null;
}

export function comparePineValue(
  value: number,
  operator: ScreenerOperator,
  threshold: number,
): boolean {
  switch (operator) {
    case "gt":
      return value > threshold;
    case "gte":
      return value >= threshold;
    case "lt":
      return value < threshold;
    case "lte":
      return value <= threshold;
    case "eq":
      return Math.abs(value - threshold) <= 1e-9;
    case "neq":
      return Math.abs(value - threshold) > 1e-9;
  }
}

export type PineFilterSymbolInput = {
  symbol: string;
  bars: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }[];
};

export type PineFilterWorkerRequest = {
  id: string;
  source: string;
  plot: string | null;
  operator: ScreenerOperator;
  value: number;
  symbols: PineFilterSymbolInput[];
};

export type PineFilterSymbolResult = {
  symbol: string;
  value: number | null;
  matched: boolean;
  plotKey: string | null;
  bars: number;
  error: string | null;
};

export type PineFilterWorkerResponse =
  | { id: string; ok: true; results: PineFilterSymbolResult[] }
  | { id: string; ok: false; error: string };
