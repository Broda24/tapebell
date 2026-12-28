import { api, type Bar, type Series } from "../feature";

export type { Bar, Series };

/**
 * Marktvertrag aus docs/market.md: `/api/market/bars` akzeptiert optional
 * `limit` (1..5000). Für tiefere Backtests/Debugger wird der gemeinsame
 * API-Helfer mit explizitem Limit genutzt; der Standard bleibt 500.
 */
export function loadSeries(
  symbol: string,
  interval: string,
  limit: number,
  signal?: AbortSignal,
): Promise<Series> {
  const clamped = Math.min(5000, Math.max(1, Math.round(limit)));
  return api<Series>(
    "market/bars?" +
      new URLSearchParams({
        symbol,
        interval,
        limit: String(clamped),
      }).toString(),
    undefined,
    signal,
  );
}

export const PINETS_VERSION = "0.13.2";
export const VELA_VERSION = "0.11.7";
export const VELA_PINETS_VERSION = "0.3.8";

export const INTERVAL_OPTIONS = [
  "1",
  "5",
  "15",
  "30",
  "60",
  "240",
  "D",
  "W",
  "M",
] as const;
export type IntervalOption = (typeof INTERVAL_OPTIONS)[number];

export const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/;

export function intervalLabel(interval: string): string {
  const map: Record<string, string> = {
    "1": "1 Min",
    "5": "5 Min",
    "15": "15 Min",
    "30": "30 Min",
    "60": "1 Std",
    "240": "4 Std",
    D: "1 Tag",
    W: "1 Woche",
    M: "1 Monat",
  };
  return map[interval] ?? interval;
}

export function formatNumber(
  value: number | null | undefined,
  digits = 2,
  locale = "de-DE",
): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toLocaleString(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatPrice(
  value: number | null | undefined,
  locale = "de-DE",
): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 3 : 5;
  return value.toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  });
}

export function formatDateTime(
  ms: number | null | undefined,
  locale = "de-DE",
  zone?: string,
): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleString(locale, {
    timeZone: zone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatDate(
  ms: number | null | undefined,
  locale = "de-DE",
  zone?: string,
): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleDateString(locale, {
    timeZone: zone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

export function formatTime(
  ms: number | null | undefined,
  locale = "de-DE",
  zone?: string,
): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleTimeString(locale, {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface PineError {
  message: string;
  line?: number;
  column?: number;
}

export function parsePineError(error: unknown, source: string): PineError {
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
    const line = clampLine(Number(lineMatch[1]));
    const columnMatch = message.match(
      /(?:column|Column|Spalte|col)\s*[:#]?\s*(\d+)/,
    );
    return {
      message,
      line,
      column: columnMatch ? Number(columnMatch[1]) : undefined,
    };
  }
  const pairMatch =
    message.match(/\((\d+):(\d+)\)/) ??
    message.match(/\[(\d+):(\d+)\]/) ??
    message.match(/\bat\s+(\d+):(\d+)/);
  if (pairMatch) {
    return {
      message,
      line: clampLine(Number(pairMatch[1])),
      column: Number(pairMatch[2]),
    };
  }
  return { message };
}

export function normalizeSource(source: string): string {
  return source.replace(/\r\n/g, "\n");
}

export function parseInputsJson(
  text: string,
):
  | { ok: true; value: Record<string, string | number | boolean> }
  | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Eingaben sind kein gültiges JSON." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "Eingaben müssen ein JSON-Objekt sein." };
  }
  const entries = Object.entries(parsed);
  if (entries.length > 30)
    return { ok: false, error: "Höchstens 30 Eingaben erlaubt." };
  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of entries) {
    if (
      !key ||
      key.length > 80 ||
      ["__proto__", "prototype", "constructor"].includes(key)
    )
      return { ok: false, error: "Eingabename ungültig." };
    if (typeof value === "string" && value.length <= 200) result[key] = value;
    else if (typeof value === "boolean") result[key] = value;
    else if (typeof value === "number" && Number.isFinite(value))
      result[key] = value;
    else
      return {
        ok: false,
        error: `Eingabewert für ${key} ist ungültig (nur Text, Zahl, Wahrheitswert).`,
      };
  }
  return { ok: true, value: result };
}

/* ------------------------------------------------------------------ */
/* Script-Bibliothek                                                   */
/* ------------------------------------------------------------------ */

export type ScriptKind = "indicator" | "strategy";

export interface ScriptSummary {
  id: string;
  name: string;
  description: string;
  kind: ScriptKind;
  activeVersion: number;
  latestVersion: number;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ScriptVersion {
  version: number;
  source: string;
  hash: string;
  createdAt: number;
  active: boolean;
}

export interface ScriptDetail {
  script: ScriptSummary;
  versions: ScriptVersion[];
}

export interface ScriptListResponse {
  scripts: ScriptSummary[];
}

export interface CreateScriptRequest {
  name: string;
  description?: string;
  source: string;
}

export interface AddVersionRequest {
  source: string;
  name?: string;
  description?: string;
}

export interface RestoreVersionRequest {
  version: number;
}

export interface ArchiveScriptRequest {
  archived: boolean;
}

export const pineScriptsApi = {
  list: (signal?: AbortSignal) =>
    api<ScriptListResponse>("pine/scripts", undefined, signal),
  create: (body: CreateScriptRequest, signal?: AbortSignal) =>
    api<ScriptDetail>("pine/scripts", body, signal),
  get: (id: string, signal?: AbortSignal) =>
    api<ScriptDetail>(
      `pine/scripts/${encodeURIComponent(id)}`,
      undefined,
      signal,
    ),
  addVersion: (id: string, body: AddVersionRequest, signal?: AbortSignal) =>
    api<ScriptDetail>(
      `pine/scripts/${encodeURIComponent(id)}/versions`,
      body,
      signal,
    ),
  restore: (id: string, body: RestoreVersionRequest, signal?: AbortSignal) =>
    api<ScriptDetail>(
      `pine/scripts/${encodeURIComponent(id)}/restore`,
      body,
      signal,
    ),
  archive: (id: string, body: ArchiveScriptRequest, signal?: AbortSignal) =>
    api<ScriptDetail>(
      `pine/scripts/${encodeURIComponent(id)}/archive`,
      body,
      signal,
    ),
};

/* ------------------------------------------------------------------ */
/* Backtests                                                           */
/* ------------------------------------------------------------------ */

export type CommissionType = "percent" | "cash_per_order" | "cash_per_contract";
export type ExecutionModel = "next_open" | "signal_close";
export type InputValues = Record<string, string | number | boolean>;

export interface BacktestParameters {
  initialCapital: number;
  commissionType: CommissionType;
  commissionValue: number;
  slippageTicks: number;
  executionModel: ExecutionModel;
  inputs: InputValues;
}

export interface BacktestTrade {
  id: string;
  side: "long" | "short";
  qty: number;
  entryId: string;
  entryTime: number;
  entryPrice: number;
  entryComment?: string;
  exitId?: string;
  exitTime?: number;
  exitPrice?: number;
  exitComment?: string;
  open: boolean;
  pnl?: number | null;
  commission?: number | null;
  maxDrawdown?: number | null;
  maxRunup?: number | null;
}

export interface StrategySummaryResult {
  initialCapital: number | null;
  equity: number | null;
  netProfit: number | null;
  openProfit: number | null;
  grossProfit: number | null;
  grossLoss: number | null;
  maxDrawdown: number | null;
  maxDrawdownPercent: number | null;
  maxRunup: number | null;
  closedTrades: number;
  openTrades: number;
  wins: number;
  losses: number;
  even: number;
  cagr: number | null;
  sharpe: number | null;
  sortino: number | null;
  buyHoldPnl: number | null;
  buyHoldPct: number | null;
  outperformance: number | null;
  accountCurrency: string;
}

export interface BacktestWarning {
  message: string;
  method?: string;
  bar: number;
}

export interface BacktestReport {
  version: 1;
  engine: {
    pinets: string;
    vela: string;
    velaPinets: string;
    runtime: "web-worker";
    noLookahead: true;
    securityCutoff: "eDate-clamped";
  };
  script: {
    id: string;
    version: number;
    hash: string;
    declaration: "strategy";
    title?: string;
  };
  data: {
    symbol: string;
    interval: string;
    feed: string;
    currency: string;
    delayed: boolean;
    requestedFrom: number | null;
    requestedTo: number | null;
    firstBarTime: number;
    lastBarTime: number;
    barCount: number;
    barsHash: string;
    fetchedAt: number;
  };
  parameters: BacktestParameters & { inputsHash: string };
  result: {
    summary: StrategySummaryResult;
    trades: BacktestTrade[];
    warnings: BacktestWarning[];
    securityRequests: { symbol: string; interval: string; bars: number }[];
  };
  reportHash: string;
}

export interface SavedBacktest extends BacktestReport {
  id: string;
  createdAt: number;
}

export interface BacktestListResponse {
  reports: Array<{
    id: string;
    createdAt: number;
    scriptId: string;
    scriptVersion: number;
    scriptHash: string;
    symbol: string;
    interval: string;
    reportHash: string;
    netProfit: number | null;
    equity: number | null;
  }>;
}

export const pineBacktestsApi = {
  list: (signal?: AbortSignal) =>
    api<BacktestListResponse>("pine/backtests", undefined, signal),
  save: (report: BacktestReport, signal?: AbortSignal) =>
    api<{ report: SavedBacktest }>("pine/backtests", report, signal),
  get: (id: string, signal?: AbortSignal) =>
    api<{ report: SavedBacktest }>(
      `pine/backtests/${encodeURIComponent(id)}`,
      undefined,
      signal,
    ),
};

/* ------------------------------------------------------------------ */
/* Alarme                                                              */
/* ------------------------------------------------------------------ */

export type AlertKind = "price" | "pine";
export type AlertChecker = "browser" | "companion";
export type AlertSession = "any" | "regular" | "extended";
export type AlertEvaluation = "intrabar" | "bar_close";
export type AlertRepeat = "once" | "cooldown" | "every";
export type AlertChannelType = "inapp" | "browser" | "webhook";

export interface PriceCondition {
  type: "price";
  mode: "cross" | "level";
  crossing: "above" | "below";
  threshold: number;
}

export interface PineCondition {
  type: "pine";
  scriptId: string;
  scriptVersion: number;
  scriptHash: string;
  inputs: InputValues;
}

export interface AlertRule {
  version: 1;
  name: string;
  kind: AlertKind;
  checker: AlertChecker;
  symbol: string;
  interval: string;
  session: AlertSession;
  evaluation: AlertEvaluation;
  condition: PriceCondition | PineCondition;
  repeat: AlertRepeat;
  cooldownMinutes: number;
  channel: { type: AlertChannelType; url?: string };
  enabled: boolean;
}

export interface AlertRecord {
  id: string;
  revision: number;
  name: string;
  kind: AlertKind;
  checker: "companion";
  enabled: boolean;
  rule: AlertRule | null;
  lastCheck: number | null;
  lastStatus: string | null;
  lastError: string | null;
  lastTriggeredAt: number | null;
  lastValue: number | null;
  createdAt: number;
  updatedAt: number;
  state: Record<string, unknown>;
}

export interface AlertDelivery {
  id: string;
  channel: string;
  status: "pending" | "sent" | "failed" | "skipped";
  attempts: number;
  httpStatus: number | null;
  error: string | null;
  createdAt: number;
  attemptedAt: number | null;
}

export interface AlertEventRecord {
  id: string;
  alertId: string;
  alertName: string;
  occurredAt: number;
  status: string;
  type: string | null;
  message: string | null;
  value: number | null;
  ruleRevision: number | null;
  deliveries: AlertDelivery[];
}

export interface AlertsResponse {
  alerts: AlertRecord[];
  events: AlertEventRecord[];
  companion: {
    configured: boolean;
    lastSeenAt: number | null;
    workerId: string | null;
    version: string | null;
  };
  webhookConfigured: boolean;
  serverTime: number;
}

export interface SaveAlertRequest {
  id?: string;
  rule: AlertRule;
}

export interface SaveAlertResponse {
  alert: AlertRecord;
}

export const pineAlertsApi = {
  list: (signal?: AbortSignal) =>
    api<AlertsResponse>("pine/alerts", undefined, signal),
  save: (body: SaveAlertRequest, signal?: AbortSignal) =>
    api<SaveAlertResponse>("pine/alerts", body, signal),
};

export interface LocalBrowserAlert {
  id: string;
  rule: AlertRule;
  lastCheck: number | null;
  lastError: string | null;
  lastTriggeredAt: number | null;
  state: {
    lastPrice?: number;
    lastBarTime?: number;
    lastClose?: number;
    triggered?: boolean;
    lastTriggeredAt?: number;
  };
}

export interface LocalBrowserEvent {
  id: string;
  alertId: string;
  alertName: string;
  occurredAt: number;
  message: string;
  value: number | null;
  eventType: string;
  channel: string;
  dedupeKey: string;
  notification:
    "granted" | "denied" | "default" | "unsupported" | "not_requested";
}

export const BROWSER_ALERTS_KEY = "tapebell.pine.browserAlerts.v1";
export const BROWSER_EVENTS_KEY = "tapebell.pine.browserEvents.v1";

export function loadLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function saveLocalJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Speicher voll oder gesperrt: UI meldet den Fehler über den Aufrufer, falls nötig.
  }
}

export function downloadJson(fileName: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function errorMessage(
  error: unknown,
  fallback = "Dienst nicht verfügbar.",
): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
