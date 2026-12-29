import type { ProviderId, QuoteBook, QuoteBookIssue } from "./types";

export type { QuoteBook, QuoteBookIssue };

/** Same symbol grammar as `symbols` in @tapebell/contracts. */
export const SYMBOL_RE = /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/;
export const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseSymbol(params: URLSearchParams): string | null {
  const raw = params.get("symbol");
  if (raw === null) return null;
  const symbol = raw.trim().toUpperCase();
  return SYMBOL_RE.test(symbol) ? symbol : null;
}

export type ParsedInterval = {
  /** Normalized contract interval: minutes as decimal string, or D / W / M. */
  interval: string;
  /** Whole minutes for intraday intervals, null for D / W / M. */
  minutes: number | null;
};

/**
 * Contract intervals: Vela minutes as a decimal string ("1" … "1440") or
 * D / W / M. "1D", "1W" and "1M" are accepted aliases; lowercase "m" is
 * rejected so that month and minute can never be confused.
 */
export function parseInterval(raw: string | null): ParsedInterval | null {
  if (raw === null || raw.trim() === "")
    return { interval: "D", minutes: null };
  const value = raw.trim();
  if (value === "D" || value === "1D") return { interval: "D", minutes: null };
  if (value === "W" || value === "1W") return { interval: "W", minutes: null };
  if (value === "M" || value === "1M") return { interval: "M", minutes: null };
  if (/^[1-9][0-9]{0,3}$/.test(value)) {
    const minutes = Number(value);
    if (minutes >= 1 && minutes <= 1440) return { interval: value, minutes };
  }
  return null;
}

export function parseProvider(
  raw: string | null,
): ProviderId | null | "invalid" {
  if (raw === null || raw.trim() === "" || raw === "auto") return null;
  const value = raw.trim().toLowerCase();
  if (value === "alpaca" || value === "yfinance") return value;
  return "invalid";
}

export function parsePreferred(value: unknown): "auto" | ProviderId | null {
  return value === "auto" || value === "alpaca" || value === "yfinance"
    ? value
    : null;
}

export function parseBoundedInt(
  raw: string | null,
  min: number,
  max: number,
): number | null | "invalid" {
  if (raw === null || raw.trim() === "") return null;
  if (!/^-?\d+$/.test(raw.trim())) return "invalid";
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < min || value > max)
    return "invalid";
  return value;
}

export function parseEpochMs(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value < 4102444800000
    ? value
    : null;
}

export function parseDateOnly(value: unknown): string | null {
  return typeof value === "string" && DATE_RE.test(value) ? value : null;
}

export const MAX_PLAUSIBLE_SPREAD_RATIO = 0.1;

/**
 * Validate the top of book of a quote. Crossed quotes (bid above ask),
 * missing/invalid sides and spreads above the plausibility threshold are
 * discarded as a pair so consumers show "not available" instead of presenting
 * a misleading tight or inverted book. `book` keeps the raw observation and
 * the reason so diagnostics and depth views can explain the state.
 */
export function sanitizeQuoteBook(
  _price: number | null,
  bid: number | null,
  ask: number | null,
  maxSpreadRatio = MAX_PLAUSIBLE_SPREAD_RATIO,
): { bid: number | null; ask: number | null; issue: QuoteBookIssue | null; book: QuoteBook } {
  const rawBid = bid !== null && Number.isFinite(bid) ? bid : null;
  const rawAsk = ask !== null && Number.isFinite(ask) ? ask : null;
  const cleanBid = rawBid !== null && rawBid > 0 ? rawBid : null;
  const cleanAsk = rawAsk !== null && rawAsk > 0 ? rawAsk : null;
  if (cleanBid === null || cleanAsk === null) {
    const book: QuoteBook = {
      rawBid,
      rawAsk,
      spread: null,
      spreadPercent: null,
      issue: "missing",
    };
    return { bid: null, ask: null, issue: "missing", book };
  }
  const mid = (cleanBid + cleanAsk) / 2;
  const spread = cleanAsk - cleanBid;
  const spreadPercent = mid > 0 ? (spread / mid) * 100 : null;
  if (cleanBid > cleanAsk) {
    const book: QuoteBook = {
      rawBid,
      rawAsk,
      spread,
      spreadPercent,
      issue: "crossed",
    };
    return { bid: null, ask: null, issue: "crossed", book };
  }
  if (
    spreadPercent === null ||
    spreadPercent / 100 > maxSpreadRatio + 1e-9
  ) {
    const book: QuoteBook = {
      rawBid,
      rawAsk,
      spread,
      spreadPercent,
      issue: "implausible_spread",
    };
    return { bid: null, ask: null, issue: "implausible_spread", book };
  }
  const book: QuoteBook = {
    rawBid,
    rawAsk,
    spread,
    spreadPercent,
    issue: null,
  };
  return { bid: cleanBid, ask: cleanAsk, issue: null, book };
}
