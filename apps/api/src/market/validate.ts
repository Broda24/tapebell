import type { ProviderId } from "./types";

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
