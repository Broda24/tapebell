import { Decimal } from "decimal.js";
import type { Context } from "../context";
import { sanitizeQuoteBook } from "../market/validate";
import type { QuoteBook, QuoteBookIssue } from "../market/types";

Decimal.set({ precision: 48, rounding: Decimal.ROUND_HALF_UP });

export { Decimal };

export const MONEY_DP = 2;
export const PRICE_DP = 6;
export const QTY_DP = 6;
export const MAX_BODY_BYTES = 1_000_000;
export const DAY_SECONDS = 86_400;

/** Fachlicher Fehler mit HTTP-Status und maschinenlesbarem Code. */
export class FinError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = "FinError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function fail(
  status: number,
  code: string,
  message: string,
  details?: unknown,
): never {
  throw new FinError(status, code, message, details);
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof FinError) {
    return json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      },
      error.status,
    );
  }
  return json(
    {
      error: {
        code: "unavailable",
        message: "Finanzdienst nicht verfügbar.",
      },
    },
    500,
  );
}

export async function readJson(ctx: Context): Promise<Record<string, unknown>> {
  const contentType = ctx.request.headers
    .get("Content-Type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json")
    fail(415, "invalid_content_type", "Anfrage muss als JSON gesendet werden.");
  const length = Number(ctx.request.headers.get("Content-Length"));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES)
    fail(413, "payload_too_large", "Anfrage ist zu groß.");
  const text = await ctx.request.text();
  if (text.length > MAX_BODY_BYTES)
    fail(413, "payload_too_large", "Anfrage ist zu groß.");
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    fail(400, "invalid_json", "JSON ist ungültig.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    fail(400, "invalid_input", "JSON-Objekt erwartet.");
  return data as Record<string, unknown>;
}

export function obj(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(400, "invalid_input", `${label}: Objekt erwartet.`);
  return value as Record<string, unknown>;
}

export function arr(
  value: unknown,
  label: string,
  min: number,
  max: number,
): unknown[] {
  if (!Array.isArray(value))
    fail(400, "invalid_input", `${label}: Liste erwartet.`);
  if (value.length < min || value.length > max)
    fail(
      400,
      "invalid_input",
      `${label}: ${min} bis ${max} Einträge zulässig.`,
    );
  return value;
}

export function text(
  value: unknown,
  label: string,
  opts: { min?: number; max?: number } = {},
): string {
  if (typeof value !== "string")
    fail(400, "invalid_input", `${label}: Text erwartet.`);
  const s = value.trim();
  const min = opts.min ?? 1;
  const max = opts.max ?? 200;
  if (s.length < min || s.length > max)
    fail(
      400,
      "invalid_input",
      `${label}: Länge muss zwischen ${min} und ${max} liegen.`,
    );
  return s;
}

export function optionalText(
  value: unknown,
  label: string,
  opts: { min?: number; max?: number } = {},
): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return text(value, label, opts);
}

export function bool(value: unknown, label: string): boolean {
  if (typeof value !== "boolean")
    fail(400, "invalid_input", `${label}: Wahrheitswert erwartet.`);
  return value;
}

export function int(
  value: unknown,
  label: string,
  min: number,
  max: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  )
    fail(400, "invalid_input", `${label}: Ganzzahl erwartet.`);
  return value;
}

const DECIMAL_RE = /^-?(?:0|[1-9]\d{0,21})(?:\.\d{1,12})?$/;

export interface DecRule {
  label: string;
  min?: string;
  max?: string;
  dp?: number;
  /** true verbietet 0; false erlaubt 0 (Standard: erlaubt). */
  positive?: boolean;
  /** true erlaubt negative Werte (Standard: verbietet). */
  signed?: boolean;
}

/** Liest einen Dezimalstring (Punkt als Dezimaltrenner) und prüft Grenzen. */
export function parseDec(value: unknown, rule: DecRule): Decimal {
  if (typeof value !== "string")
    fail(400, "invalid_input", `${rule.label}: Dezimalstring erwartet.`);
  const raw = value.trim();
  if (!DECIMAL_RE.test(raw))
    fail(400, "invalid_input", `${rule.label}: ungültige Dezimalzahl.`);
  let d: Decimal;
  try {
    d = new Decimal(raw);
  } catch {
    fail(400, "invalid_input", `${rule.label}: ungültige Dezimalzahl.`);
  }
  if (!d.isFinite())
    fail(400, "invalid_input", `${rule.label}: ungültige Dezimalzahl.`);
  if (!rule.signed && d.isNegative())
    fail(400, "invalid_input", `${rule.label}: darf nicht negativ sein.`);
  if (rule.positive && d.lte(0))
    fail(400, "invalid_input", `${rule.label}: muss größer als 0 sein.`);
  if (rule.dp !== undefined && d.decimalPlaces() > rule.dp)
    fail(
      400,
      "invalid_input",
      `${rule.label}: höchstens ${rule.dp} Nachkommastellen.`,
    );
  if (rule.min !== undefined && d.lt(rule.min))
    fail(
      400,
      "invalid_input",
      `${rule.label}: muss mindestens ${rule.min} sein.`,
    );
  if (rule.max !== undefined && d.gt(rule.max))
    fail(
      400,
      "invalid_input",
      `${rule.label}: darf höchstens ${rule.max} sein.`,
    );
  return d;
}

/**
 * Marktdaten (Quote/Bars) kommen laut Marktvertrag als JSON-Zahlen. Für die
 * interne Rechnung werden sie in Dezimalwerte überführt; Strings mit
 * Dezimalpunkt bleiben zulässig. Nachkommastellen werden bei Messwerten nicht
 * künstlich begrenzt, wohl aber Vorzeichen und Grenzen geprüft.
 */
export function parseMarketDec(value: unknown, rule: DecRule): Decimal {
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      fail(400, "invalid_input", `${rule.label}: ungültige Zahl.`);
    const d = new Decimal(value);
    if (!rule.signed && d.isNegative())
      fail(400, "invalid_input", `${rule.label}: darf nicht negativ sein.`);
    if (rule.positive && d.lte(0))
      fail(400, "invalid_input", `${rule.label}: muss größer als 0 sein.`);
    if (rule.min !== undefined && d.lt(rule.min))
      fail(
        400,
        "invalid_input",
        `${rule.label}: muss mindestens ${rule.min} sein.`,
      );
    if (rule.max !== undefined && d.gt(rule.max))
      fail(
        400,
        "invalid_input",
        `${rule.label}: darf höchstens ${rule.max} sein.`,
      );
    return d;
  }
  return parseDec(value, rule);
}

export function trimZeros(d: Decimal): string {
  const fixed = d.toFixed();
  if (fixed === "-0") return "0";
  if (!fixed.includes(".")) return fixed;
  const trimmed = fixed.replace(/0+$/, "").replace(/\.$/, "");
  return trimmed === "-0" || trimmed === "" ? "0" : trimmed;
}

export function fmtDec(d: Decimal): string {
  return trimZeros(d);
}

export function moneyValue(d: Decimal): Decimal {
  return d.toDecimalPlaces(MONEY_DP, Decimal.ROUND_HALF_UP);
}

export function moneyStr(d: Decimal): string {
  return moneyValue(d).toFixed(MONEY_DP);
}

export function qtyStr(d: Decimal): string {
  return trimZeros(d.toDecimalPlaces(QTY_DP, Decimal.ROUND_HALF_UP));
}

export function priceValue(d: Decimal): Decimal {
  return d.toDecimalPlaces(PRICE_DP, Decimal.ROUND_HALF_UP);
}

export function priceStr(d: Decimal): string {
  return trimZeros(priceValue(d));
}

export function rateStr(d: Decimal): string {
  return trimZeros(d.toDecimalPlaces(10, Decimal.ROUND_HALF_UP));
}

export function ratioStr(d: Decimal, dp = 6): string {
  return d.toDecimalPlaces(dp, Decimal.ROUND_HALF_UP).toFixed(dp);
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

export function parseId(value: unknown, label: string): string {
  if (typeof value !== "string")
    fail(400, "invalid_input", `${label}: Kennung erwartet.`);
  const s = value.trim();
  if (!ID_RE.test(s))
    fail(
      400,
      "invalid_input",
      `${label}: 8 bis 64 Zeichen aus Buchstaben, Ziffern, Bindestrich oder Unterstrich.`,
    );
  return s;
}

export function optionalId(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return parseId(value, label);
}

export function newId(): string {
  return crypto.randomUUID();
}

const CCY_RE = /^[A-Z]{3}$/;

export function parseCurrency(value: unknown, label = "Währung"): string {
  if (typeof value !== "string")
    fail(400, "invalid_input", `${label}: Drei-Buchstaben-Code erwartet.`);
  const s = value.trim().toUpperCase();
  if (!CCY_RE.test(s))
    fail(400, "invalid_input", `${label}: Drei-Buchstaben-Code erwartet.`);
  return s;
}

const SYMBOL_RE = /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/;

export function parseSymbol(value: unknown, label = "Symbol"): string {
  if (typeof value !== "string")
    fail(400, "invalid_input", `${label}: Symbol erwartet.`);
  const s = value.trim().toUpperCase();
  if (!SYMBOL_RE.test(s))
    fail(400, "invalid_input", `${label}: ungültiges Symbol.`);
  return s;
}

export function pathId(segment: string, label: string): string {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    fail(400, "invalid_input", `${label}: ungültige Kennung.`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(decoded))
    fail(400, "invalid_input", `${label}: ungültige Kennung.`);
  return decoded;
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export function nowMs(): number {
  return Date.now();
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Prüft ein UTC-Datum JJJJ-MM-TT und liefert den Tagesbeginn in Sekunden. */
export function dayStartSec(value: unknown, label: string): number {
  if (typeof value !== "string")
    fail(400, "invalid_input", `${label}: Datum JJJJ-MM-TT erwartet.`);
  const match = DATE_RE.exec(value.trim());
  if (!match)
    fail(400, "invalid_input", `${label}: Datum JJJJ-MM-TT erwartet.`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(ms))
    fail(400, "invalid_input", `${label}: ungültiges Datum.`);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  )
    fail(400, "invalid_input", `${label}: ungültiges Datum.`);
  return Math.floor(ms / 1000);
}

export function dayStr(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

export function utcDayFromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function utcDayStartSec(seconds: number): number {
  return Math.floor(seconds / DAY_SECONDS) * DAY_SECONDS;
}

export interface MarketQuote {
  symbol: string;
  /**
   * Finance keeps the Decimal-string contract for valuation and serialization.
   * At runtime bid/ask are null when the top of book is missing or invalid;
   * executable paths must call assertExecutableQuote before converting them.
   */
  bid: string;
  ask: string;
  price: string;
  time: number;
  feed: string;
  delayed: boolean;
  currency: string;
  book: QuoteBook | null;
}

const QUOTE_BOOK_ISSUES: readonly QuoteBookIssue[] = [
  "missing",
  "crossed",
  "implausible_spread",
];

function looseNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** String/Number-tolerant parsing of the optional `book` contract. */
function parseQuoteBookField(raw: unknown): QuoteBook | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const issue =
    typeof o.issue === "string" &&
    (QUOTE_BOOK_ISSUES as readonly string[]).includes(o.issue)
      ? (o.issue as QuoteBookIssue)
      : null;
  return {
    rawBid: looseNumber(o.rawBid),
    rawAsk: looseNumber(o.rawAsk),
    spread: looseNumber(o.spread),
    spreadPercent: looseNumber(o.spreadPercent),
    issue,
  };
}

function parseOptionalPositiveDec(
  value: unknown,
  label: string,
): Decimal | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  return parseMarketDec(value, { label, positive: true });
}

/** Prüft die Antwortform von GET /api/market/quote. */
export function parseQuote(value: unknown, label = "Kurs"): MarketQuote {
  const o = obj(value, label);
  const symbol = parseSymbol(o.symbol, `${label}.symbol`);
  const bidD = parseOptionalPositiveDec(o.bid, `${label}.bid`);
  const askD = parseOptionalPositiveDec(o.ask, `${label}.ask`);
  const priceD = parseMarketDec(o.price, {
    label: `${label}.price`,
    positive: true,
  });
  if (bidD !== null && askD !== null && askD.lt(bidD))
    fail(400, "invalid_input", `${label}: Briefkurs liegt unter Geldkurs.`);
  const time = int(o.time, `${label}.time`, 1, Number.MAX_SAFE_INTEGER);
  if (time > nowMs() + 5000)
    fail(400, "invalid_input", `${label}.time liegt in der Zukunft.`);
  const feed = text(o.feed, `${label}.feed`, { min: 1, max: 40 });
  const delayed = bool(o.delayed, `${label}.delayed`);
  const currency = parseCurrency(o.currency, `${label}.currency`);
  let book = parseQuoteBookField(o.book);
  if (!book) {
    const derived = sanitizeQuoteBook(
      priceD.toNumber(),
      bidD === null ? null : bidD.toNumber(),
      askD === null ? null : askD.toNumber(),
    );
    book = derived.book;
  }
  // Price-based valuation and risk paths (label "Kurse[i]") only need price;
  // an invalid/missing top-of-book is carried as `book` metadata instead of
  // rejecting the whole request. Only executable paths reject it loudly in
  // assertExecutableQuote.
  return {
    symbol,
    bid: bidD === null ? (null as unknown as string) : fmtDec(bidD),
    ask: askD === null ? (null as unknown as string) : fmtDec(askD),
    price: fmtDec(priceD),
    time,
    feed,
    delayed,
    currency,
    book,
  };
}

export function maxQuoteAgeSec(
  env: Record<string, string | undefined>,
): number {
  const raw = env.FINANCE_MAX_QUOTE_AGE_SEC;
  const parsed = raw === undefined ? 60 : Number(raw);
  if (!Number.isFinite(parsed)) return 60;
  return Math.min(600, Math.max(5, Math.floor(parsed)));
}

/** Gültigkeit eines serverseitigen Order-Reviews in Sekunden (Standard 60, 10–300). */
export function reviewTtlSec(env: Record<string, string | undefined>): number {
  const raw = env.FINANCE_REVIEW_TTL_SEC;
  const parsed = raw === undefined || raw === "" ? 60 : Number(raw);
  if (!Number.isFinite(parsed)) return 60;
  return Math.min(300, Math.max(10, Math.floor(parsed)));
}

/** Ohne explizite Konfiguration keine nachteilige Kursabweichung zulassen. */
export function priceToleranceBps(
  env: Record<string, string | undefined>,
): number {
  const raw = env.FINANCE_PRICE_TOLERANCE_BPS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(1000, Math.max(0, Math.floor(parsed)));
}

export function isReplacementFeed(feed: string): boolean {
  const normalized = feed.trim().toLowerCase();
  return (
    normalized.includes("replacement") ||
    normalized.startsWith("yfinance") ||
    normalized.includes("fallback") ||
    normalized.includes("ersatz")
  );
}

/** Live-Paper-Ausführungen: Kurs muss passen, aktuell, unverzögert und Originalquelle sein. */
export function assertExecutableQuote(
  quote: MarketQuote,
  symbol: string,
  env: Record<string, string | undefined>,
): void {
  if (quote.symbol !== symbol)
    fail(400, "invalid_input", "Kurs passt nicht zum Symbol.");
  const issue = quote.book?.issue ?? null;
  const bid = quote.bid as unknown as string | null;
  const ask = quote.ask as unknown as string | null;
  if (bid === null || ask === null || issue !== null) {
    const details = {
      book: quote.book,
      bid,
      ask,
    };
    if (issue === "crossed") {
      fail(
        422,
        "invalid_book",
        "Gekreuzter Geld-/Briefkurs (Brief unter Geld) – Quote ist nicht ausführbar.",
        details,
      );
    }
    if (issue === "implausible_spread") {
      const pct = quote.book?.spreadPercent;
      const suffix =
        typeof pct === "number" && Number.isFinite(pct)
          ? ` (${pct.toFixed(2)} %)`
          : "";
      fail(
        422,
        "invalid_book",
        `Unplausibler Geld-/Brief-Spread${suffix} – Quote ist nicht ausführbar.`,
        details,
      );
    }
    fail(
      422,
      "invalid_book",
      "Geld- oder Briefkurs fehlt – Quote ist nicht ausführbar.",
      details,
    );
  }
  if (quote.delayed)
    fail(
      422,
      "delayed_quote",
      "Verzögerte Kurse sind für Paper-Ausführungen nicht zulässig.",
    );
  if (isReplacementFeed(quote.feed))
    fail(
      422,
      "replacement_quote",
      "Ersatzkurse sind für Paper-Ausführungen nicht zulässig.",
    );
  const ageMs = nowMs() - quote.time;
  if (ageMs > maxQuoteAgeSec(env) * 1000)
    fail(
      409,
      "stale_quote",
      "Kursstand ist veraltet. Kurs aktualisieren und Prüfung wiederholen.",
    );
  if (ageMs < -5000)
    fail(409, "stale_quote", "Kursstand liegt in der Zukunft.");
}

export async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export interface MarketBar {
  time: number;
  open: Decimal;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  volume: Decimal;
}

export interface MarketSeries {
  symbol: string;
  feed: string;
  currency: string;
  delayed: boolean;
  bars: MarketBar[];
}

const MIN_BAR_TIME = Date.UTC(2000, 0, 1);
const MAX_BAR_TIME_OFFSET = 2 * DAY_SECONDS * 1000;

export function parseBar(value: unknown, label: string): MarketBar {
  const o = obj(value, label);
  const time = int(
    o.time,
    `${label}.time`,
    MIN_BAR_TIME,
    nowMs() + MAX_BAR_TIME_OFFSET,
  );
  const open = parseMarketDec(o.open, {
    label: `${label}.open`,
    positive: true,
  });
  const high = parseMarketDec(o.high, {
    label: `${label}.high`,
    positive: true,
  });
  const low = parseMarketDec(o.low, { label: `${label}.low`, positive: true });
  const close = parseMarketDec(o.close, {
    label: `${label}.close`,
    positive: true,
  });
  const volume = parseMarketDec(o.volume, {
    label: `${label}.volume`,
    min: "0",
  });
  if (high.lt(open) || high.lt(close) || high.lt(low))
    fail(
      400,
      "invalid_input",
      `${label}: Hoch liegt unter einem anderen Wert.`,
    );
  if (low.gt(open) || low.gt(close) || low.gt(high))
    fail(400, "invalid_input", `${label}: Tief liegt über einem anderen Wert.`);
  return { time, open, high, low, close, volume };
}

/** Prüft die Antwortform von GET /api/market/bars (Series aus feature.ts). */
export function parseSeries(
  value: unknown,
  label: string,
  maxBars = 500,
): MarketSeries {
  const o = obj(value, label);
  const symbol = parseSymbol(o.symbol, `${label}.symbol`);
  const feed = text(o.feed, `${label}.feed`, { min: 1, max: 40 });
  const currency = parseCurrency(o.currency, `${label}.currency`);
  const delayed = bool(o.delayed, `${label}.delayed`);
  const rawBars = arr(o.bars, `${label}.bars`, 0, maxBars);
  const bars: MarketBar[] = [];
  let previous = -Infinity;
  rawBars.forEach((raw, index) => {
    const bar = parseBar(raw, `${label}.bars[${index}]`);
    if (bar.time <= previous)
      fail(
        400,
        "invalid_input",
        `${label}.bars: Zeiten müssen streng aufsteigend sein.`,
      );
    previous = bar.time;
    bars.push(bar);
  });
  return { symbol, feed, currency, delayed, bars };
}

/**
 * Lädt echte Kurse über die interne Shell-Route ctx.readInternal
 * (GET /api/market/quote) für die serverseitige Verarbeitung offener Orders,
 * Risikobewertung, D00-Summary und Bewertung. Fehlt readInternal oder
 * antwortet der Marktdienst nicht, bleiben die Symbole ungeladen (fehlend).
 * Höchstens 40 Symbole je Aufruf, Chunks zu 4 mit 6 s Zeitlimit.
 */
export async function fetchInternalQuotes(
  ctx: Context,
  symbols: string[],
): Promise<Map<string, MarketQuote>> {
  const result = new Map<string, MarketQuote>();
  if (!ctx.readInternal || symbols.length === 0) return result;
  const unique = [...new Set(symbols)].slice(0, 40);
  const fetchOne = async (
    symbol: string,
  ): Promise<[string, MarketQuote] | null> => {
    try {
      const target = new URL("/api/market/quote", ctx.url.origin);
      target.searchParams.set("symbol", symbol);
      const response = await ctx.readInternal!(
        target,
        AbortSignal.timeout(6000),
      );
      if (!response.ok) return null;
      const data: unknown = await response.json();
      const quote = parseQuote(data, `Kurs ${symbol}`);
      if (quote.symbol !== symbol) return null;
      return [symbol, quote];
    } catch {
      return null;
    }
  };
  for (let offset = 0; offset < unique.length; offset += 4) {
    const chunk = unique.slice(offset, offset + 4);
    const settled = await Promise.all(chunk.map((symbol) => fetchOne(symbol)));
    for (const item of settled) if (item) result.set(item[0], item[1]);
  }
  return result;
}

export async function requireProfile(ctx: Context): Promise<void> {
  const row = await ctx.db
    .prepare("SELECT 1 AS ok FROM profiles WHERE owner=?")
    .bind(ctx.owner)
    .first<{ ok: number }>();
  if (!row)
    fail(
      409,
      "profile_required",
      "Öffne die Einstellungen und wähle „Profil hochladen“. Danach kannst du hier fortfahren.",
    );
}

export async function profileCurrency(ctx: Context): Promise<string | null> {
  const row = await ctx.db
    .prepare("SELECT document FROM profiles WHERE owner=?")
    .bind(ctx.owner)
    .first<{ document: string }>();
  if (!row) return null;
  try {
    const doc = JSON.parse(row.document) as { currency?: unknown };
    if (typeof doc.currency === "string" && CCY_RE.test(doc.currency))
      return doc.currency;
  } catch {
    return null;
  }
  return null;
}
