export const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/;
export const INTERVALS = [
  "1",
  "3",
  "5",
  "10",
  "15",
  "30",
  "45",
  "60",
  "120",
  "180",
  "240",
  "D",
  "W",
  "M",
] as const;
export const MAX_SOURCE_LENGTH = 100_000;
export const MAX_NAME_LENGTH = 80;
export const MAX_DESCRIPTION_LENGTH = 320;

export type ScriptKind = "indicator" | "strategy";
export type AlertKind = "price" | "pine";
export type AlertChecker = "browser" | "companion";
export type AlertSession = "any" | "regular" | "extended";
export type AlertEvaluation = "intrabar" | "bar_close";
export type AlertRepeat = "once" | "cooldown" | "every";
export type AlertChannelType = "inapp" | "browser" | "webhook";
export type InputValue = string | number | boolean;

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
  inputs: Record<string, InputValue>;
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

export interface ScriptRow {
  id: string;
  name: string;
  description: string;
  kind: ScriptKind;
  active_version: number;
  archived: number;
  created_at: number;
  updated_at: number;
  latest_version: number;
}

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

export interface ScriptVersionView {
  version: number;
  source: string;
  hash: string;
  createdAt: number;
  active: boolean;
}

export interface AlertRow {
  owner: string;
  id: string;
  revision: number;
  rule: string;
  last_check: number | null;
  name: string;
  kind: AlertKind;
  checker: AlertChecker;
  enabled: number;
  last_status: string | null;
  last_error: string | null;
  last_triggered_at: number | null;
  last_bar_time: number | null;
  last_value: number | null;
  state: string;
  next_check_at: number | null;
  locked_until: number | null;
  lock_owner: string | null;
  created_at: number;
  updated_at: number;
}

export interface NormalizedScriptInput {
  name: string;
  description: string;
  source: string;
  kind: ScriptKind;
}

export type Result<T> = { ok: true; value: T } | { ok: false; message: string };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > max) return null;
  return text;
}

export function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function asInteger(
  value: unknown,
  min: number,
  max: number,
): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : null;
}

export function validInterval(value: unknown): value is string {
  return (
    typeof value === "string" &&
    (INTERVALS as readonly string[]).includes(value)
  );
}

export function parseScriptInput(raw: unknown): Result<NormalizedScriptInput> {
  if (!isRecord(raw)) return { ok: false, message: "Skriptdaten fehlen." };
  const name = asString(raw.name, MAX_NAME_LENGTH);
  if (!name)
    return {
      ok: false,
      message: `Name muss 1 bis ${MAX_NAME_LENGTH} Zeichen lang sein.`,
    };
  const description =
    typeof raw.description === "string" ? raw.description.trim() : "";
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return {
      ok: false,
      message: `Beschreibung darf höchstens ${MAX_DESCRIPTION_LENGTH} Zeichen lang sein.`,
    };
  }
  const source =
    typeof raw.source === "string" ? raw.source.replace(/\r\n/g, "\n") : "";
  if (!source.trim()) return { ok: false, message: "Quelltext fehlt." };
  if (source.length > MAX_SOURCE_LENGTH) {
    return {
      ok: false,
      message: `Quelltext darf höchstens ${MAX_SOURCE_LENGTH} Zeichen lang sein.`,
    };
  }
  // Steuerzeichen außer Zeilenumbruch und Tabulator abweisen.
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if (code < 32 && code !== 9 && code !== 10) {
      return {
        ok: false,
        message: "Quelltext enthält unzulässige Steuerzeichen.",
      };
    }
  }
  const version = source.match(/\/\/\s*@version\s*=\s*(\d+)/);
  if (version && version[1] !== "5" && version[1] !== "6") {
    return {
      ok: false,
      message: "PineTS unterstützt hier nur //@version=5 oder //@version=6.",
    };
  }
  const indicatorAt = source.search(/(^|\n)[ \t]*indicator\s*\(/);
  const strategyAt = source.search(/(^|\n)[ \t]*strategy\s*\(/);
  if (indicatorAt < 0 && strategyAt < 0) {
    return {
      ok: false,
      message: "Pine-Deklaration indicator() oder strategy() fehlt.",
    };
  }
  const kind: ScriptKind =
    strategyAt >= 0 && (indicatorAt < 0 || strategyAt < indicatorAt)
      ? "strategy"
      : "indicator";
  return { ok: true, value: { name, description, source, kind } };
}

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (url.port && url.port !== "443") return null;
  return url.toString();
}

export function webhookAllowed(
  urlText: string,
  allowList: string | undefined,
): boolean {
  const url = safeHttpUrl(urlText);
  if (!url) return false;
  const hosts = (allowList ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (!hosts.length) return false;
  return hosts.includes(new URL(url).hostname.toLowerCase());
}

export function parseRule(
  raw: unknown,
  allowWebhookHosts: string | undefined,
): Result<AlertRule> {
  if (!isRecord(raw)) return { ok: false, message: "Alarmregel fehlt." };
  if (raw.version !== 1)
    return { ok: false, message: "Unbekannte Regelversion." };
  const name = asString(raw.name, MAX_NAME_LENGTH);
  if (!name) return { ok: false, message: "Alarmname fehlt oder ist zu lang." };
  const kind = raw.kind;
  if (kind !== "price" && kind !== "pine")
    return { ok: false, message: "Alarmart ungültig." };
  const checker = raw.checker;
  if (checker !== "companion")
    return {
      ok: false,
      message: "Nur Companion-Regeln werden serverseitig gespeichert.",
    };
  const symbol =
    typeof raw.symbol === "string" ? raw.symbol.trim().toUpperCase() : "";
  if (!SYMBOL_PATTERN.test(symbol))
    return { ok: false, message: "Symbol ungültig." };
  if (!validInterval(raw.interval))
    return { ok: false, message: "Intervall ungültig." };
  const interval = raw.interval;
  const session = raw.session;
  if (session !== "any" && session !== "regular" && session !== "extended") {
    return { ok: false, message: "Session ungültig." };
  }
  const evaluation = raw.evaluation;
  if (evaluation !== "intrabar" && evaluation !== "bar_close") {
    return { ok: false, message: "Auswertungszeitpunkt ungültig." };
  }
  const repeat = raw.repeat;
  if (repeat !== "once" && repeat !== "cooldown" && repeat !== "every") {
    return { ok: false, message: "Wiederholung ungültig." };
  }
  const cooldownMinutes = asInteger(raw.cooldownMinutes, 0, 43_200);
  if (repeat === "cooldown" && (!cooldownMinutes || cooldownMinutes < 1)) {
    return {
      ok: false,
      message: "Ruhezeit muss mindestens eine Minute betragen.",
    };
  }
  if (cooldownMinutes === null)
    return { ok: false, message: "Ruhezeit ungültig." };
  if (!isRecord(raw.channel)) return { ok: false, message: "Kanal fehlt." };
  const channelType = raw.channel.type;
  if (channelType !== "inapp" && channelType !== "webhook") {
    return { ok: false, message: "Kanal für serverseitige Alarme ungültig." };
  }
  let channel: AlertRule["channel"] = { type: channelType };
  if (channelType === "webhook") {
    const url = safeHttpUrl(raw.channel.url);
    if (!url)
      return {
        ok: false,
        message: "Webhook-URL muss eine HTTPS-Adresse ohne Zugangsdaten sein.",
      };
    if (!webhookAllowed(url, allowWebhookHosts)) {
      return {
        ok: false,
        message: "Webhook-Ziel ist nicht freigegeben (PINE_WEBHOOK_HOSTS).",
      };
    }
    channel = { type: "webhook", url };
  }
  if (typeof raw.enabled !== "boolean")
    return { ok: false, message: "Aktivstatus fehlt." };
  if (!isRecord(raw.condition))
    return { ok: false, message: "Bedingung fehlt." };
  let condition: PriceCondition | PineCondition;
  if (kind === "price") {
    const c = raw.condition;
    if (
      c.type !== "price" ||
      (c.mode !== "cross" && c.mode !== "level") ||
      (c.crossing !== "above" && c.crossing !== "below")
    ) {
      return { ok: false, message: "Preisbedingung ungültig." };
    }
    const threshold = asFiniteNumber(c.threshold);
    if (threshold === null || threshold <= 0)
      return { ok: false, message: "Schwelle muss größer als 0 sein." };
    condition = {
      type: "price",
      mode: c.mode,
      crossing: c.crossing,
      threshold,
    };
  } else {
    if (evaluation !== "bar_close") {
      return {
        ok: false,
        message:
          "Pine-Alarme werden ohne Tickfeed nur bei Kerzenschluss geprüft.",
      };
    }
    const c = raw.condition;
    if (c.type !== "pine")
      return { ok: false, message: "Pine-Bedingung fehlt." };
    const scriptId = asString(c.scriptId, 80);
    const scriptVersion = asInteger(c.scriptVersion, 1, 1_000_000);
    const scriptHash =
      typeof c.scriptHash === "string" && /^[a-f0-9]{64}$/.test(c.scriptHash)
        ? c.scriptHash
        : null;
    if (!scriptId || !scriptVersion || !scriptHash)
      return { ok: false, message: "Pine-Skriptbezug ungültig." };
    const inputs: Record<string, InputValue> = {};
    if (c.inputs !== undefined) {
      if (!isRecord(c.inputs))
        return { ok: false, message: "Pine-Eingaben müssen ein Objekt sein." };
      const entries = Object.entries(c.inputs);
      if (entries.length > 30)
        return { ok: false, message: "Zu viele Pine-Eingaben." };
      for (const [key, value] of entries) {
        if (
          key.length < 1 ||
          key.length > 80 ||
          ["__proto__", "prototype", "constructor"].includes(key)
        )
          return { ok: false, message: "Eingabename ungültig." };
        if (typeof value === "string" && value.length <= 200)
          inputs[key] = value;
        else if (typeof value === "boolean") inputs[key] = value;
        else if (typeof value === "number" && Number.isFinite(value))
          inputs[key] = value;
        else return { ok: false, message: "Eingabewert ungültig." };
      }
    }
    condition = { type: "pine", scriptId, scriptVersion, scriptHash, inputs };
  }
  return {
    ok: true,
    value: {
      version: 1,
      name,
      kind,
      checker,
      symbol,
      interval,
      session,
      evaluation,
      condition,
      repeat,
      cooldownMinutes,
      channel,
      enabled: raw.enabled,
    },
  };
}

export interface BacktestDocument {
  version: 1;
  engine: Record<string, unknown>;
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
    firstBarTime: number;
    lastBarTime: number;
    barCount: number;
    barsHash: string;
  };
  parameters: Record<string, unknown>;
  result: {
    summary: Record<string, unknown>;
    trades: unknown[];
    warnings: unknown[];
    securityRequests?: unknown[];
  };
  reportHash: string;
}

export function parseBacktestDocument(raw: unknown): Result<BacktestDocument> {
  if (!isRecord(raw)) return { ok: false, message: "Backtest-Bericht fehlt." };
  if (raw.version !== 1)
    return { ok: false, message: "Unbekannte Berichtsversion." };
  if (
    !isRecord(raw.script) ||
    !isRecord(raw.data) ||
    !isRecord(raw.parameters) ||
    !isRecord(raw.result)
  ) {
    return { ok: false, message: "Berichtstruktur unvollständig." };
  }
  if (!isRecord(raw.engine))
    return { ok: false, message: "Engine-Angaben fehlen." };
  const script = raw.script;
  const data = raw.data;
  const result = raw.result;
  const scriptId = asString(script.id, 80);
  const scriptVersion = asInteger(script.version, 1, 1_000_000);
  const scriptHash =
    typeof script.hash === "string" && /^[a-f0-9]{64}$/.test(script.hash)
      ? script.hash
      : null;
  const reportHash =
    typeof raw.reportHash === "string" && /^[a-f0-9]{64}$/.test(raw.reportHash)
      ? raw.reportHash
      : null;
  if (!scriptId || !scriptVersion || !scriptHash || !reportHash) {
    return { ok: false, message: "Skript- oder Berichtshash ungültig." };
  }
  if (script.declaration !== "strategy")
    return { ok: false, message: "Nur Strategieberichte sind speicherbar." };
  const symbol =
    typeof data.symbol === "string" ? data.symbol.trim().toUpperCase() : "";
  if (!SYMBOL_PATTERN.test(symbol))
    return { ok: false, message: "Symbol im Bericht ungültig." };
  if (!validInterval(data.interval))
    return { ok: false, message: "Intervall im Bericht ungültig." };
  const feed = asString(data.feed, 80);
  const currency = asString(data.currency, 12);
  if (typeof data.feed !== "string" || data.feed.length > 80)
    return { ok: false, message: "Feed im Bericht ungültig." };
  if (typeof data.currency !== "string" || data.currency.length > 12)
    return { ok: false, message: "Währung im Bericht ungültig." };
  if (typeof data.delayed !== "boolean")
    return { ok: false, message: "Verzögerungsangabe im Bericht ungültig." };
  const firstBarTime = asFiniteNumber(data.firstBarTime);
  const lastBarTime = asFiniteNumber(data.lastBarTime);
  const barCount = asInteger(data.barCount, 1, 10_000_000);
  const barsHash =
    typeof data.barsHash === "string" && /^[a-f0-9]{64}$/.test(data.barsHash)
      ? data.barsHash
      : null;
  if (firstBarTime === null || lastBarTime === null || !barCount || !barsHash) {
    return { ok: false, message: "Datenangaben im Bericht unvollständig." };
  }
  if (
    !isRecord(result.summary) ||
    !Array.isArray(result.trades) ||
    !Array.isArray(result.warnings)
  ) {
    return { ok: false, message: "Ergebnisstruktur unvollständig." };
  }
  if (result.trades.length > 5000)
    return { ok: false, message: "Zu viele Trades im Bericht." };
  if (result.warnings.length > 200)
    return { ok: false, message: "Zu viele Warnungen im Bericht." };
  void feed;
  void currency;
  return {
    ok: true,
    value: {
      version: 1,
      engine: raw.engine,
      script: {
        id: scriptId,
        version: scriptVersion,
        hash: scriptHash,
        declaration: "strategy",
        title:
          typeof script.title === "string"
            ? script.title.slice(0, 160)
            : undefined,
      },
      data: {
        symbol,
        interval: data.interval,
        feed: data.feed,
        currency: data.currency,
        delayed: data.delayed,
        firstBarTime,
        lastBarTime,
        barCount,
        barsHash,
      },
      parameters: raw.parameters,
      result: {
        summary: result.summary,
        trades: result.trades,
        warnings: result.warnings,
        securityRequests: Array.isArray(result.securityRequests)
          ? result.securityRequests.slice(0, 200)
          : [],
      },
      reportHash,
    },
  };
}
