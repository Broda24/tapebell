import type {
  BacktestParameters,
  BacktestReport,
  BacktestWarning,
  Bar,
  InputValues,
  PineError,
  StrategySummaryResult,
} from "./types";

export interface SeriesMeta {
  feed: string;
  currency: string;
  delayed: boolean;
}

export interface SecurityRequestInfo {
  symbol: string;
  interval: string;
  bars: number;
}

export interface EngineTimings {
  prepareMs: number;
  runMs: number;
  extractMs: number;
  totalMs: number;
}

export interface StrategySnapshot {
  equity: number | null;
  position: number | null;
  netProfit: number | null;
  openProfit: number | null;
}

export interface DebugResult {
  barIndex: number;
  barTime: number;
  availableBars: number;
  bar: {
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  };
  variables: Record<string, unknown>;
  plots: Array<{ key: string; value: unknown }>;
  strategy: StrategySnapshot | null;
  warnings: BacktestWarning[];
  alerts: number;
  securityRequests: SecurityRequestInfo[];
  timings: EngineTimings;
  scriptHash: string;
  declaration: "indicator" | "strategy";
}

export interface ProfileResult {
  bars: number;
  repeats: number;
  scriptHash: string;
  declaration: "indicator" | "strategy";
  timings: {
    prepareMs: number;
    runMs: number;
    extractMs: number;
    totalMs: number;
    minRunMs: number;
    avgRunMs: number;
    maxRunMs: number;
  };
  warnings: BacktestWarning[];
  alerts: number;
  securityRequests: SecurityRequestInfo[];
  summary: StrategySummaryResult | null;
}

export type EngineRequest =
  | {
      id: string;
      kind: "debug";
      source: string;
      symbol: string;
      interval: string;
      bars: Bar[];
      seriesMeta: SeriesMeta;
      barIndex: number;
      inputs: InputValues;
    }
  | {
      id: string;
      kind: "profile";
      source: string;
      symbol: string;
      interval: string;
      bars: Bar[];
      seriesMeta: SeriesMeta;
      inputs: InputValues;
      repeats: number;
    }
  | {
      id: string;
      kind: "backtest";
      source: string;
      symbol: string;
      interval: string;
      bars: Bar[];
      seriesMeta: SeriesMeta;
      scriptMeta: { id: string; version: number };
      parameters: BacktestParameters;
      range: { from: number | null; to: number | null };
      fetchedAt: number;
    };

export type EngineResponse =
  | { id: string; ok: true; kind: "debug"; result: DebugResult }
  | { id: string; ok: true; kind: "profile"; result: ProfileResult }
  | { id: string; ok: true; kind: "backtest"; result: BacktestReport }
  | { id: string; ok: false; kind: EngineRequest["kind"]; error: PineError };
