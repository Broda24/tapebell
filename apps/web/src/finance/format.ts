import { Decimal } from "decimal.js";
import type {
  BookingKind,
  ImportRowResult,
  OrderLeg,
  OrderState,
  OrderType,
  TimeInForce,
} from "./api";

export const kindLabels: Record<BookingKind, string> = {
  buy: "Kauf",
  sell: "Verkauf",
  deposit: "Einzahlung",
  withdrawal: "Auszahlung",
  dividend: "Dividende",
  fee: "Gebühr",
};

export const orderStateLabels: Record<OrderState, string> = {
  open: "Offen",
  partial: "Teilweise ausgeführt",
  filled: "Ausgeführt",
  cancelled: "Storniert",
  expired: "Abgelaufen",
};

export const orderTypeLabels: Record<OrderType, string> = {
  market: "Market",
  limit: "Limit",
  stop: "Stop",
};

export const sideLabels = { buy: "Kauf", sell: "Verkauf" } as const;

export const legLabels: Record<OrderLeg, string> = {
  entry: "Einstieg",
  takeProfit: "Take-Profit",
  stopLoss: "Stop-Loss",
};

export const tifLabels: Record<TimeInForce, string> = {
  gtc: "GTC",
  day: "Tag (UTC)",
};

export const actionLabels: Record<ImportRowResult["action"], string> = {
  import: "Importieren",
  skip_existing: "Dublette (im Depot vorhanden)",
  skip_file: "Dublette in Datei",
  reject: "Fehler",
};

export function stateTone(
  state: OrderState,
): "ok" | "warn" | "danger" | "muted" {
  switch (state) {
    case "filled":
      return "ok";
    case "open":
    case "partial":
      return "warn";
    case "cancelled":
    case "expired":
      return "muted";
  }
}

export function trimDecimal(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  try {
    const d = new Decimal(value);
    if (!d.isFinite()) return "—";
    return d.toFixed();
  } catch {
    return "—";
  }
}

export function toNumber(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined || value === "") return null;
  try {
    const d = new Decimal(value);
    if (!d.isFinite()) return null;
    return d.toNumber();
  } catch {
    return null;
  }
}

export function fmtDecimal(
  value: string | number | null | undefined,
  locale: string,
  minDp = 2,
  maxDp = 6,
): string {
  const n = toNumber(value);
  if (n === null) return "—";
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: minDp,
    maximumFractionDigits: maxDp,
  }).format(n);
}

export function fmtMoney(
  value: string | number | null | undefined,
  currency: string,
  locale: string,
  privacy = false,
): string {
  if (privacy) return "••••";
  const n = toNumber(value);
  if (n === null) return "—";
  return `${new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n)} ${currency}`;
}

export function fmtSignedMoney(
  value: string | number | null | undefined,
  currency: string,
  locale: string,
  privacy = false,
): string {
  if (privacy) return "••••";
  const n = toNumber(value);
  if (n === null) return "—";
  const abs = fmtMoney(Math.abs(n), currency, locale, false);
  return n > 0 ? `+${abs}` : n < 0 ? `−${abs}` : abs;
}

export function fmtQty(
  value: string | number | null | undefined,
  locale: string,
  privacy = false,
): string {
  if (privacy) return "••••";
  return fmtDecimal(value, locale, 0, 6);
}

export function fmtPrice(
  value: string | number | null | undefined,
  locale: string,
): string {
  return fmtDecimal(value, locale, 2, 6);
}

/** Gewicht als Bruchteil (z. B. "0.25") → "25,00 %". */
export function fmtWeight(
  fraction: string | number | null | undefined,
  locale: string,
): string {
  const n = toNumber(fraction);
  if (n === null) return "—";
  return `${new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2,
  }).format(n * 100)} %`;
}

export function fmtPctValue(
  percent: string | number | null | undefined,
  locale: string,
): string {
  const n = toNumber(percent);
  if (n === null) return "—";
  return `${new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2,
  }).format(n)} %`;
}

export function fmtDateTime(
  ms: number | null | undefined,
  locale: string,
  zone: string,
): string {
  if (ms === null || ms === undefined) return "—";
  return new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));
}

export function fmtClock(
  ms: number | null | undefined,
  locale: string,
  zone: string,
): string {
  if (ms === null || ms === undefined) return "—";
  return new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(ms));
}

export function fmtQuoteTime(
  ms: number | null | undefined,
  locale: string,
  zone: string,
): string {
  if (ms === null || ms === undefined) return "—";
  return new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(ms));
}

export function fmtBookedDay(day: string, locale: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12),
  );
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

export type DecimalFormat = "auto" | "comma" | "dot";
export type DecimalMode = "money" | "quantity" | "price";

/**
 * Wandelt lokale Zahleneingaben (Dezimalkomma, Dezimalpunkt, Tausendertrenner)
 * in einen normalisierten Dezimalstring mit Punkt um. Gibt null bei ungültiger
 * Eingabe zurück.
 */
export function parseLocalDecimal(
  raw: string,
  mode: DecimalMode = "money",
  format: DecimalFormat = "auto",
): string | null {
  let s = raw
    .trim()
    .replace(/[\s\u00a0\u202f']/g, "")
    .replace(/[−–]/g, "-");
  if (!s) return null;
  if (!/^[-+]?[0-9.,]+$/.test(s)) return null;
  if (s.startsWith("+")) s = s.slice(1);
  const negative = s.startsWith("-");
  if (negative) s = s.slice(1);
  if (!s || !/[0-9]/.test(s)) return null;

  let normalized = "";
  if (format === "comma") {
    if ((s.match(/,/g) ?? []).length > 1) return null;
    if (!/^\d[\d.]*(,\d+)?$/.test(s)) return null;
    normalized = s.replace(/\./g, "").replace(",", ".");
  } else if (format === "dot") {
    if ((s.match(/\./g) ?? []).length > 1) return null;
    if (!/^\d[\d,]*(\.\d+)?$/.test(s)) return null;
    normalized = s.replace(/,/g, "");
  } else {
    const dots = (s.match(/\./g) ?? []).length;
    const commas = (s.match(/,/g) ?? []).length;
    if (dots > 0 && commas > 0) {
      const lastDot = s.lastIndexOf(".");
      const lastComma = s.lastIndexOf(",");
      const decimalSep = lastDot > lastComma ? "." : ",";
      const other = decimalSep === "." ? "," : ".";
      const parts = s.split(decimalSep);
      if (parts.length !== 2 || parts[1].length === 0) return null;
      const integer = parts[0].replaceAll(other, "");
      if (!/^\d+$/.test(integer) || !/^\d+$/.test(parts[1])) return null;
      normalized = `${integer}.${parts[1]}`;
    } else if (dots > 0) {
      if (dots === 1) {
        const [intPart, frac] = s.split(".");
        if (!/^\d+$/.test(intPart) || !/^\d+$/.test(frac)) return null;
        if (mode === "money" && frac.length === 3 && intPart.length <= 3) {
          normalized = intPart + frac;
        } else {
          normalized = `${intPart}.${frac}`;
        }
      } else {
        if (!/^\d{1,3}(\.\d{3})+$/.test(s)) return null;
        normalized = s.replaceAll(".", "");
      }
    } else if (commas > 0) {
      if (commas === 1) {
        const [intPart, frac] = s.split(",");
        if (!/^\d+$/.test(intPart) || !/^\d+$/.test(frac)) return null;
        if (mode === "money" && frac.length === 3 && intPart.length <= 3) {
          normalized = intPart + frac;
        } else {
          normalized = `${intPart}.${frac}`;
        }
      } else {
        if (!/^\d{1,3}(,\d{3})+$/.test(s)) return null;
        normalized = s.replaceAll(",", "");
      }
    } else {
      if (!/^\d+$/.test(s)) return null;
      normalized = s;
    }
  }
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  try {
    const d = new Decimal(normalized);
    if (!d.isFinite()) return null;
    return `${negative ? "-" : ""}${d.toFixed()}`;
  } catch {
    return null;
  }
}

function validDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2200) return null;
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  )
    return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Akzeptierte Datumsformate: JJJJ-MM-TT (auch mit Uhrzeit), TT.MM.JJJJ,
 * TT/MM/JJJJ (en-US: MM/TT/JJJJ), JJJJ/MM/TT, JJJJMMTT. Ergebnis immer UTC-Datum.
 */
export function parseLocalDate(raw: string, locale = "de-DE"): string | null {
  const s = raw.trim();
  if (!s) return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (iso) return validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (german)
    return validDate(Number(german[3]), Number(german[2]), Number(german[1]));
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (slash) {
    const a = Number(slash[1]);
    const b = Number(slash[2]);
    if (locale === "en-US") return validDate(Number(slash[3]), a, b);
    return validDate(Number(slash[3]), b, a);
  }
  const ymdSlash = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (ymdSlash)
    return validDate(
      Number(ymdSlash[1]),
      Number(ymdSlash[2]),
      Number(ymdSlash[3]),
    );
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (compact)
    return validDate(
      Number(compact[1]),
      Number(compact[2]),
      Number(compact[3]),
    );
  return null;
}

const KIND_ALIASES: Record<string, BookingKind> = {
  buy: "buy",
  kauf: "buy",
  purchase: "buy",
  sell: "sell",
  verkauf: "sell",
  sale: "sell",
  deposit: "deposit",
  einzahlung: "deposit",
  einlage: "deposit",
  withdrawal: "withdrawal",
  auszahlung: "withdrawal",
  dividend: "dividend",
  dividende: "dividend",
  fee: "fee",
  gebühr: "fee",
  gebuehr: "fee",
  gebuehren: "fee",
  kosten: "fee",
};

export function kindFromCsv(raw: string): BookingKind | null {
  const key = raw.trim().toLowerCase();
  return KIND_ALIASES[key] ?? null;
}

export function todayInputValue(zone: string): string {
  // ISO-Datum in der Profil-Zeitzone für das Standarddatum neuer Buchungen.
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  return parts;
}
