import type { Screen } from "@tapebell/contracts";

export type LocaleProfile = {
  locale: string;
  zone: string;
  clock24: boolean;
  currency: string;
  privacy: boolean;
};

export function fmtNumber(
  value: number | null | undefined,
  locale: string,
  digits = 2,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

export function fmtCompact(
  value: number | null | undefined,
  locale: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  return new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

/**
 * Compact German-style large-number format for financial statements.
 * Values below one million keep the caller's plain precision.
 */
export function fmtFinancialCompact(
  value: number | null | undefined,
  locale: string,
  currency?: string | null,
  plainDigits = 2,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  const abs = Math.abs(value);
  let text: string;
  if (abs >= 1e12) {
    text = `${fmtNumber(value / 1e12, locale, 2)} Bio.`;
  } else if (abs >= 1e9) {
    text = `${fmtNumber(value / 1e9, locale, 2)} Mrd.`;
  } else if (abs >= 1e6) {
    text = `${fmtNumber(value / 1e6, locale, 2)} Mio.`;
  } else {
    text = fmtNumber(value, locale, plainDigits);
  }
  return currency ? `${text} ${currency}` : text;
}

/** Full-precision number for tooltips next to a compact financial value. */
export function fmtFinancialExact(
  value: number | null | undefined,
  locale: string,
  currency?: string | null,
  digits?: number,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  const places =
    digits ??
    (Math.abs(value) < 100 ? 4 : Number.isInteger(value) ? 0 : 2);
  const text = fmtNumber(value, locale, places);
  return currency ? `${text} ${currency}` : text;
}

export function fmtSignedPercent(
  value: number | null | undefined,
  locale: string,
  digits = 2,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  const abs = fmtNumber(Math.abs(value), locale, digits);
  const sign = value > 0 ? "+" : value < 0 ? "−" : "±";
  return `${sign}${abs} %`;
}

export function fmtPercent(
  value: number | null | undefined,
  locale: string,
  digits = 2,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  return `${fmtNumber(value, locale, digits)} %`;
}

export function fmtPrice(
  value: number | null | undefined,
  currency: string | null | undefined,
  locale: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  return (
    fmtNumber(value, locale, Math.abs(value) < 10 ? 4 : 2) +
    (currency ? ` ${currency}` : "")
  );
}

export function fmtMoney(
  value: number | null | undefined,
  currency: string | null | undefined,
  profile: Pick<LocaleProfile, "locale" | "privacy">,
  digits = 2,
): string {
  if (profile.privacy)
    return value === null || value === undefined ? "—" : "••••";
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  if (currency && /^[A-Z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat(profile.locale, {
        style: "currency",
        currency,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(value);
    } catch {
      // Fall through to plain number formatting for non-ISO currencies.
    }
  }
  return `${fmtNumber(value, profile.locale, digits)}${currency ? ` ${currency}` : ""}`;
}

export function fmtQuantity(
  value: number | null | undefined,
  locale: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(
    value,
  );
}

/** German count phrase with explicit singular/plural and optional zero form. */
export function fmtCount(
  count: number,
  singular: string,
  plural: string,
  zero?: string,
): string {
  if (!Number.isFinite(count)) return "—";
  if (count === 0 && zero !== undefined) return zero;
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Locale-formatted option price retaining meaningful sub-cent midpoints. */
export function fmtOptionPrice(
  value: number | null | undefined,
  currency: string | null | undefined,
  locale: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  const text = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(value);
  return `${text} ${currency?.trim() || "(Währung unbekannt)"}`;
}

/** Tooltip/accessible description for estimated option-chain activity. */
export function optionActivityTooltip(
  item: {
    volume: number | null;
    price: number | null;
    priceBasis: "mark" | "last";
    currency: string | null;
  },
  locale: string,
): string {
  const basis = item.priceBasis === "last" ? "Letzter Kurs" : "Markpreis";
  return `Geschätzt aus Kettensnapshot (kein Tick-Handel): Volumen ${fmtNumber(item.volume, locale, 0)} × ${basis} ${fmtOptionPrice(item.price, item.currency, locale)} × Multiplikator.`;
}

export function fmtDate(
  ms: number | null | undefined,
  profile: Pick<LocaleProfile, "locale" | "zone" | "clock24">,
  withTime = true,
): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  try {
    return new Intl.DateTimeFormat(profile.locale, {
      timeZone: profile.zone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
      hourCycle: profile.clock24 ? "h23" : "h12",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

export function fmtTime(
  ms: number | null | undefined,
  profile: Pick<LocaleProfile, "locale" | "zone" | "clock24">,
): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  try {
    return new Intl.DateTimeFormat(profile.locale, {
      timeZone: profile.zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: profile.clock24 ? "h23" : "h12",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

/** Format a calendar date without shifting it through the viewer's time zone. */
export function fmtDateOnly(
  date: string | null | undefined,
  locale: string,
): string {
  if (!date) return "—";
  const parsed = Date.parse(`${date}T12:00:00Z`);
  if (!Number.isFinite(parsed)) return date;
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone: "UTC",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(new Date(parsed));
  } catch {
    return date;
  }
}

export function fmtAge(
  ms: number | null | undefined,
  now = Date.now(),
): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms))
    return "Alter unbekannt";
  const diff = now - ms;
  const abs = Math.abs(diff);
  if (abs < 45_000) return "gerade eben";
  if (abs < 3_600_000) {
    const mins = Math.round(abs / 60_000);
    return diff >= 0 ? `vor ${mins} Min.` : `in ${mins} Min.`;
  }
  if (abs < 86_400_000) {
    const hours = Math.round(abs / 3_600_000);
    return diff >= 0 ? `vor ${hours} Std.` : `in ${hours} Std.`;
  }
  const days = Math.round(abs / 86_400_000);
  return diff >= 0 ? `vor ${days} Tg.` : `in ${days} Tg.`;
}

export function toneClass(value: number | null | undefined): string {
  if (
    value === null ||
    value === undefined ||
    !Number.isFinite(value) ||
    Math.abs(value) < 0.000001
  ) {
    return "insights-tone-flat";
  }
  return value > 0 ? "insights-tone-up" : "insights-tone-down";
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "AbortError") return "Zeitlimit oder Abbruch.";
    return error.message;
  }
  return "Dienst nicht verfügbar.";
}

export type TimedSignal = { signal: AbortSignal; done: () => void };

/** Combine a caller abort signal with a hard timeout. */
export function timedSignal(
  outer: AbortSignal | undefined,
  timeoutMs: number,
): TimedSignal {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onAbort);
    },
  };
}

export type ChartHandoff = {
  symbol: string;
  interval: string;
  feed: string | null;
  source: string | null;
  markTime: number | null;
  markLabel: string | null;
  createdAt: number;
};

const HANDOFF_KEY = "tapebell:insights:chart-handoff";

export function openChart(
  go: (page: Screen, symbol?: string) => void,
  symbol: string,
  options: {
    interval?: string;
    feed?: string | null;
    source?: string | null;
    markTime?: number | null;
    markLabel?: string | null;
  } = {},
) {
  const payload: ChartHandoff = {
    symbol,
    interval: options.interval ?? "D",
    feed: options.feed ?? null,
    source: options.source ?? null,
    markTime: options.markTime ?? null,
    markLabel: options.markLabel ?? null,
    createdAt: Date.now(),
  };
  try {
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(payload));
  } catch {
    // Navigation still works without the handoff.
  }
  go("D01", symbol);
}

export function readChartHandoff(symbol?: string): ChartHandoff | null {
  try {
    const raw = sessionStorage.getItem(HANDOFF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChartHandoff>;
    if (typeof parsed.symbol !== "string") return null;
    if (symbol && parsed.symbol !== symbol) return null;
    return {
      symbol: parsed.symbol,
      interval: typeof parsed.interval === "string" ? parsed.interval : "D",
      feed: typeof parsed.feed === "string" ? parsed.feed : null,
      source: typeof parsed.source === "string" ? parsed.source : null,
      markTime: typeof parsed.markTime === "number" ? parsed.markTime : null,
      markLabel: typeof parsed.markLabel === "string" ? parsed.markLabel : null,
      createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : 0,
    };
  } catch {
    return null;
  }
}

const SCREENER_KEY = "tapebell:insights:screener-handoff";

export function openScreenerRule(go: (page: Screen) => void, ruleId: string) {
  try {
    sessionStorage.setItem(SCREENER_KEY, ruleId);
  } catch {
    // Navigation remains possible.
  }
  go("D09");
}

export function readScreenerRuleHandoff(): string | null {
  try {
    return sessionStorage.getItem(SCREENER_KEY);
  } catch {
    return null;
  }
}

export function clearScreenerRuleHandoff() {
  try {
    sessionStorage.removeItem(SCREENER_KEY);
  } catch {
    // Ignore storage denial.
  }
}

export function sessionStateKey(page: string): string {
  return `tapebell:insights:state:${page}`;
}

export function loadSessionState<T>(page: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(sessionStateKey(page));
    if (!raw) return fallback;
    return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
  } catch {
    return fallback;
  }
}

export function saveSessionState<T>(page: string, state: T) {
  try {
    sessionStorage.setItem(sessionStateKey(page), JSON.stringify(state));
  } catch {
    // Session persistence is best-effort.
  }
}

export const SESSION_STATE_LABELS: Record<VenueSessionState, string> = {
  open: "Geöffnet",
  pre: "Vorbörslich",
  post: "Nachbörslich",
  closed: "Geschlossen",
};

export type VenueSessionState = "open" | "pre" | "post" | "closed";

export const EARNINGS_SESSION_LABELS: Record<string, string> = {
  before: "vor Börsenschluss",
  after: "nach Börsenschluss",
  during: "während der Sitzung",
  unknown: "Zeitlage unbekannt",
};

export const EARNINGS_STATUS_LABELS: Record<string, string> = {
  confirmed: "bestätigt",
  estimated: "geschätzt",
  unknown: "unbekannt",
};

export const CALENDAR_TYPE_LABELS: Record<string, string> = {
  macro: "Makro",
  centralbank: "Zentralbank",
  dividend: "Dividende",
  earnings: "Earnings",
  other: "Sonstiges",
};

export const CALENDAR_STATUS_LABELS: Record<string, string> = {
  confirmed: "bestätigt",
  estimated: "geschätzt",
  unknown: "unbekannt",
};

export const IMPORTANCE_LABELS: Record<string, string> = {
  high: "hoch",
  medium: "mittel",
  low: "niedrig",
  unknown: "unbekannt",
};

export function operatorLabel(operator: string): string {
  switch (operator) {
    case "gt":
      return ">";
    case "gte":
      return "≥";
    case "lt":
      return "<";
    case "lte":
      return "≤";
    case "eq":
      return "=";
    case "neq":
      return "≠";
    default:
      return operator;
  }
}

const GAP_AREA_LABELS: Record<string, string> = {
  calendar: "Kalender",
  earnings: "Earnings",
  fundamentals: "Fundamentaldaten",
  options: "Optionen",
  pine: "Pine-Filter",
  screener: "Screener",
  universe: "Marktuniversum",
  yieldCurve: "Zinskurve",
};

export function gapAreaLabel(area: string): string {
  return GAP_AREA_LABELS[area] ?? area;
}

const GAP_TOKEN_LABELS: Record<string, string> = {
  time_of_day_unknown: "Uhrzeit des Termins unbekannt",
  time_of_day: "Uhrzeit des Termins",
  session_unknown: "Zeitlage unbekannt",
  stale: "Daten sind veraltet",
  partial: "Daten unvollständig",
  unavailable: "nicht verfügbar",
  unconfigured: "nicht eingerichtet",
};

function humanizeGapToken(token: string): string {
  const known = GAP_TOKEN_LABELS[token.toLowerCase()];
  if (known) return known;
  return token
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function displayError(message: string): string {
  const cleaned = message
    .replace(/\s*\(HTTP \d{3}\)\s*/gi, " ")
    .replace(/\s*\(\d{3}\)\s*/g, " ")
    .replace(/\bHTTP\s+\d{3}\b/gi, " ")
    .replace(/\bDienstfehler\b/gi, "Dienst nicht verfügbar")
    .replace(/\bRequest failed\b/gi, "Anfrage fehlgeschlagen")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "Dienst nicht verfügbar.";
}

export function detailMessage(message: string): string {
  let cleaned = displayError(message)
    .replace(
      /Der yfinance Companion unterstützt keine Kalenderdaten[^.]*\.?/gi,
      "Kalenderquelle nicht eingerichtet.",
    )
    .replace(
      /Der yfinance Companion unterstützt keine Zinskurvendaten[^.]*\.?/gi,
      "Zinsdatenquelle nicht eingerichtet.",
    )
    .replace(
      /Keine Kalenderquelle konfiguriert[^.]*\.?/gi,
      "Kalenderquelle nicht eingerichtet.",
    )
    .replace(
      /Keine Zinskurvenquelle konfiguriert[^.]*\.?/gi,
      "Zinsdatenquelle nicht eingerichtet.",
    )
    .replace(/\bQuelle nicht konfiguriert\b[^.]*\.?/gi, "Datenquelle nicht eingerichtet.")
    .replace(
      /\b(?:INSIGHTS|COMPANION|MARKET|ALPACA|APP)_[A-Z0-9_]+\b/g,
      "Konfiguration",
    )
    .replace(/\(kind=[^)]+\)/gi, "")
    .replace(/\byfinance Companion\b/gi, "Datenquelle")
    .replace(/\bCompanion\b/g, "Datenquelle")
    .replace(
      /\b(earnings|fundamentals|options|calendar|yieldCurve|screener|pine):([a-z][a-z0-9_]*)\b/gi,
      (_match, area: string, token: string) =>
        `${gapAreaLabel(area)}: ${humanizeGapToken(token)}`,
    )
    .replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g, (token) =>
      humanizeGapToken(token),
    )
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Hinweis ohne Beschreibung.";
  if (!/[.!?]$/.test(cleaned)) cleaned += ".";
  return cleaned;
}

export function sentimentToneClass(
  label: string | null | undefined,
  score: number | null | undefined,
): string {
  if (!label) return "insights-tone-flat";
  const lowered = label.toLocaleLowerCase("de");
  if (lowered.includes("neutral")) return "insights-tone-flat";
  if (lowered.includes("nicht verfügbar") || lowered.includes("keine daten"))
    return "insights-muted";
  if (score === null || score === undefined || !Number.isFinite(score))
    return "insights-muted";
  return toneClass(score);
}
