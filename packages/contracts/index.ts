import { z } from "zod";

export const screens = {
  D00: "Dashboard",
  D01: "Charts",
  D02: "Multi-Chart",
  D03: "Symbolsuche",
  D04: "Indikatoren",
  D05: "Zeichnungen",
  D06: "Alarme",
  D07: "Bar Replay",
  D08: "Märkte",
  D09: "Screener",
  D10: "Orders",
  D11: "Orderprüfung",
  D12: "Orderbuch",
  D13: "Portfolio",
  D14: "Handel & Replay",
  D15: "KI-Copilot",
  D16: "Freigaben",
  D17: "MCP",
  D18: "Pine Studio",
  D19: "Debugger",
  D20: "Datenanbieter",
  D21: "Datenrouting",
  D22: "Einstellungen",
  D23: "Einrichtung",
  D24: "Risiko",
  D25: "Kalender",
  D26: "Fundamentaldaten",
  D27: "Optionen",
  D28: "Backtests",
} as const;
export type Screen = keyof typeof screens;
export const screenIds = Object.keys(screens) as Screen[];
export const tickerSymbol = z.string().regex(/^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/);
export const symbols = z
  .array(tickerSymbol)
  .max(100)
  .refine((a) => new Set(a).size === a.length);
/** Name einer Watchlist: 1–32 Zeichen, keine Quotes/Steuerzeichen (JSON-größenstabil). */
export const watchlistName = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9ÄÖÜäöüß][A-Za-z0-9ÄÖÜäöüß ._-]{0,31}$/);
export const namedWatchlist = z.strictObject({
  name: watchlistName,
  symbols,
});
/**
 * Alle benannten Watchlists in Anzeigereihenfolge. Die aktive Liste ist in
 * `activeWatchlist` benannt und ihre Symbole stehen zusätzlich (maßgeblich) in
 * `watchlist`, damit alle Module weiterhin nur `p.watchlist` lesen müssen.
 * Maximal 4 Listen und 300 Symbole gesamt halten das Profil mit 16-KB-Grenze
 * (schlechtester Fall inkl. aktiver Kopie rund 14,2 KB) unter dem API-Limit.
 */
export const watchlists = z
  .array(namedWatchlist)
  .max(4)
  .refine(
    (lists) =>
      lists.reduce((total, list) => total + list.symbols.length, 0) <= 300,
    "Höchstens 300 Symbole über alle Watchlists",
  )
  .refine(
    (lists) =>
      new Set(lists.map((list) => list.name.trim().toLowerCase())).size ===
      lists.length,
    "Watchlist-Namen müssen eindeutig sein",
  );
export const profile = z.strictObject({
  ready: z.boolean(),
  setupStep: z.number().int().min(0).max(4).optional(),
  locale: z.enum(["de-DE", "de-CH", "en-US"]),
  zone: z.enum(["Europe/Berlin", "Europe/Zurich", "America/New_York", "UTC"]),
  currency: z.enum(["EUR", "CHF", "USD", "GBP"]),
  clock24: z.boolean(),
  start: z.enum(screenIds as [Screen, ...Screen[]]),
  compact: z.boolean(),
  privacy: z.boolean(),
  shortcut: z.enum(["k", "j", "p"]),
  market: z.enum(["USA", "Europa", "Global"]),
  provider: z.enum(["Alpaca", "yfinance"]),
  capital: z.number().int().positive().max(1000000000),
  // Aktive Watchlist: bleibt für alle Module die maßgebliche Symbolquelle.
  watchlist: symbols,
  activeWatchlist: watchlistName.optional(),
  watchlists: watchlists.optional(),
  left: z.number().int().min(240).max(420),
  right: z.number().int().min(260).max(460),
});
export type Profile = z.infer<typeof profile>;
export const defaults: Profile = {
  ready: false,
  locale: "de-DE",
  zone: "Europe/Berlin",
  currency: "EUR",
  clock24: true,
  start: "D00",
  compact: false,
  privacy: false,
  shortcut: "k",
  market: "USA",
  provider: "Alpaca",
  capital: 100000,
  watchlist: [],
  left: 336,
  right: 376,
};
export const snapshot = z.strictObject({
  revision: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER - 1),
  profile,
});
export type Snapshot = z.infer<typeof snapshot>;
export type ApiError =
  | "unauthorized"
  | "forbidden"
  | "invalid"
  | "conflict"
  | "unavailable"
  | "rate_limit"
  | "not_found";
