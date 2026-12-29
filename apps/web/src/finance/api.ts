import { api, bars, type Bar, type Series } from "../feature";

export { bars };
export type { Bar, Series };

export type QuoteBookIssue = "missing" | "crossed" | "implausible_spread";

/** Rohwerte und Qualitätsurteil des Top-of-Book, auch wenn bid/ask verworfen wurden. */
export interface QuoteBook {
  rawBid: number | null;
  rawAsk: number | null;
  spread: number | null;
  spreadPercent: number | null;
  issue: QuoteBookIssue | null;
}

/** Antwort von GET /api/market/quote (Marktvertrag, Zahlen als JSON-Zahlen). */
export interface Quote {
  symbol: string;
  bid: number | null;
  ask: number | null;
  price: number;
  time: number;
  feed: string;
  delayed: boolean;
  currency: string;
  book?: QuoteBook | null;
}

export function loadQuote(
  symbol: string,
  signal?: AbortSignal,
): Promise<Quote> {
  return api<Quote>(
    "market/quote?" + new URLSearchParams({ symbol }),
    undefined,
    signal,
  );
}

export { newClientId } from "../feature";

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

/** Eigene Finance-API: GET/POST JSON, Fehlermeldungen der API werden lesbar weitergereicht. */
export async function fin<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch("/api/finance/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    throw new FinError(0, "network", "Keine Verbindung zur Finance-API.");
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json"))
    throw new FinError(
      response.status,
      "unavailable",
      `Dienst nicht verfügbar (${response.status}).`,
    );
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new FinError(
      response.status,
      "unavailable",
      "Antwort konnte nicht gelesen werden.",
    );
  }
  if (!response.ok) {
    const envelope = data as {
      error?: { code?: unknown; message?: unknown; details?: unknown };
    };
    const err = envelope?.error;
    throw new FinError(
      response.status,
      typeof err?.code === "string" ? err.code : "error",
      typeof err?.message === "string"
        ? err.message
        : `Anfrage fehlgeschlagen (${response.status}).`,
      err?.details,
    );
  }
  return data as T;
}

/** DELETE auf die Finance-API (nur für manuelle Buchungen und leere Depots). */
export async function finDelete<T>(
  path: string,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch("/api/finance/" + path, {
      method: "DELETE",
      cache: "no-store",
      redirect: "error",
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    throw new FinError(0, "network", "Keine Verbindung zur Finance-API.");
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json"))
    throw new FinError(
      response.status,
      "unavailable",
      `Dienst nicht verfügbar (${response.status}).`,
    );
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const envelope = data as {
      error?: { code?: unknown; message?: unknown; details?: unknown };
    };
    const err = envelope?.error;
    throw new FinError(
      response.status,
      typeof err?.code === "string" ? err.code : "error",
      typeof err?.message === "string"
        ? err.message
        : `Anfrage fehlgeschlagen (${response.status}).`,
      err?.details,
    );
  }
  return data as T;
}

export type BookingKind =
  "buy" | "sell" | "deposit" | "withdrawal" | "dividend" | "fee";

export interface PortfolioSummary {
  id: string;
  name: string;
  currency: string;
  createdAt: number;
  bookingCount: number;
  importCount: number;
}

export interface Booking {
  id: string;
  kind: BookingKind;
  instrument: string | null;
  quantity: string | null;
  amount: string;
  currency: string;
  fee: string;
  bookedAt: string;
  source: "manual" | "csv";
  importId: string | null;
}

export interface ImportGroup {
  id: string;
  fileName: string;
  rowCount: number;
  importedCount: number;
  skippedCount: number;
  createdAt: number;
  revertedAt: number | null;
}

export interface PortfolioDetail {
  portfolio: { id: string; name: string; currency: string; createdAt: number };
  bookings: Booking[];
  imports: ImportGroup[];
}

export interface NormalizedBooking {
  kind: BookingKind;
  instrument?: string;
  quantity?: string;
  amount: string;
  currency: string;
  fee: string;
  bookedAt: string;
}

export interface ImportRowResult {
  index: number;
  booking: NormalizedBooking | null;
  fingerprint: string | null;
  action: "import" | "skip_existing" | "skip_file" | "reject";
  errors: string[];
}

export interface ImportPlan {
  ok: boolean;
  rows: ImportRowResult[];
  summary: {
    total: number;
    toImport: number;
    existingDuplicates: number;
    fileDuplicates: number;
    invalid: number;
  };
}

export interface FxRate {
  base: string;
  quote: string;
  rate: string;
  asOf: string;
  source: string;
  createdAt: number;
}

export type AccountMode = "paper" | "replay";
export type OrderSide = "buy" | "sell";
export type OrderType = "market" | "limit" | "stop";
export type TimeInForce = "gtc" | "day";
export type OrderState =
  "open" | "partial" | "filled" | "cancelled" | "expired";
export type OrderLeg = "entry" | "takeProfit" | "stopLoss";

export interface AccountSettings {
  id: string;
  name: string;
  mode: AccountMode;
  capital: string;
  currency: string;
  feeBps: string;
  slippageBps: string;
  participationBps: string;
  clock: number | null;
  replayStart: number | null;
  replayEnd: number | null;
  createdAt: number;
}

export interface FillView {
  id: string;
  orderId: string;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  leg: OrderLeg;
  price: string;
  quantity: string;
  fee: string;
  amount: string;
  filledAt: number;
}

export interface OrderView {
  id: string;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  state: OrderState;
  quantity: string;
  filledQty: string;
  voidedQty: string;
  remainingQty: string;
  limitPrice: string | null;
  stopPrice: string | null;
  bracket: { takeProfit: string; stopLoss: string } | null;
  timeInForce: TimeInForce;
  currency: string;
  leg: OrderLeg;
  parentId: string | null;
  ocoSibling: string | null;
  feeBps: string;
  slippageBps: string;
  quoteTime: number | null;
  quotePrice: string | null;
  placedClock: number | null;
  placedDay: string;
  reason: string | null;
  createdAt: number;
  updatedAt: number;
  fills: {
    id: string;
    price: string;
    quantity: string;
    fee: string;
    filledAt: number;
  }[];
}

export interface AccountSnapshot {
  account: AccountSettings;
  cash: string;
  realizedPnl: string;
  positions: {
    symbol: string;
    quantity: string;
    avgCost: string;
    costBasis: string;
    realizedPnl: string;
  }[];
  orders: OrderView[];
  fills: FillView[];
}

export const TICKET_DRAFT_KEY = "tapebell.finance.ticketDraft.v1";

export interface TicketDraft {
  symbol: string;
  side: OrderSide;
  type: OrderType;
  quantity: string;
  limitPrice?: string;
  stopPrice?: string;
  timeInForce: TimeInForce;
}

export interface DraftInput {
  symbol: string;
  side: OrderSide;
  type: OrderType;
  quantity: string;
  limitPrice?: string | null;
  stopPrice?: string | null;
  bracket?: { takeProfit: string; stopLoss: string } | null;
  timeInForce: TimeInForce;
  currency?: string | null;
  draftId?: string | null;
}

export interface ReviewCheck {
  id: string;
  label: string;
  status: "ok" | "warn" | "error";
  detail: string;
}

export interface ReviewEstimate {
  referencePrice: string;
  referenceBasis: string;
  estimatedPrice: string;
  notional: string;
  fee: string;
  total: string;
}

export interface ReviewQuote {
  symbol: string;
  bid: string | null;
  ask: string | null;
  price: string;
  time: number;
  feed: string;
  delayed: boolean;
  currency: string;
  book?: QuoteBook | null;
}

export interface ReviewHandoffRef {
  approvalId: string;
  revision: number;
  parametersHash: string;
  expiresAt: number;
}

export interface VerifiedHandoff {
  approvalId: string;
  revision: number;
  parametersHash: string;
  parametersHashPrefix: string;
  expiresAt: number;
  tool: string;
  mode: string;
  execution: string;
  verifiedAt: number;
  expiresInSec: number;
  rationale: string | null;
  parameters: {
    symbol: string;
    side: OrderSide;
    type: OrderType;
    quantity: string;
    limitPrice: string | null;
    stopPrice: string | null;
    timeInForce: TimeInForce;
  };
}

export interface PriceProtection {
  referencePrice: string;
  referenceBasis: string;
  toleranceBps: string;
  maxPrice: string | null;
  minPrice: string | null;
}

export interface Review {
  valid: boolean;
  reviewId: string | null;
  orderId: string | null;
  expiresAt: number | null;
  draft: {
    symbol: string;
    side: OrderSide;
    type: OrderType;
    quantity: string;
    limitPrice: string | null;
    stopPrice: string | null;
    bracket: { takeProfit: string; stopLoss: string } | null;
    timeInForce: TimeInForce;
    currency: string;
    draftId: string | null;
  };
  checks: ReviewCheck[];
  estimate: ReviewEstimate | null;
  execution: "marketable" | "resting" | "replay";
  quoteTime: number | null;
  quote: ReviewQuote | null;
  priceProtection: PriceProtection | null;
  handoff: ReviewHandoffRef | null;
  reviewedAt: number;
}

export interface HandoffResultInfo {
  approvalId: string;
  revision: number;
  parametersHash: string;
  parametersHashPrefix: string;
  expiresAt: number;
  orderId: string | null;
}

export interface PlaceOrderResult {
  duplicate: boolean;
  orderId: string;
  handoff?: HandoffResultInfo;
  fills?: {
    orderId: string;
    id: string;
    price: string;
    quantity: string;
    fee: string;
    atSec: number;
  }[];
  snapshot: AccountSnapshot;
}

export interface ProcessResult {
  processed: number;
  fills: {
    orderId: string;
    id: string;
    price: string;
    quantity: string;
    fee: string;
    atSec: number;
  }[];
  skipped?: { symbol: string; reason: string }[];
  quotesUsed?: {
    symbol: string;
    time: number;
    feed: string;
    currency: string;
  }[];
  snapshot: AccountSnapshot;
}

export interface AdvanceResult {
  processed: number;
  clock: number;
  fills: ProcessResult["fills"];
  snapshot: AccountSnapshot;
}

export interface RiskPosition {
  symbol: string;
  currency: string;
  quantity: string;
  avgCost: string;
  costBasis: string;
  costBasisBase: string | null;
  price: string | null;
  quoteTime: number | null;
  quoteFeed: string | null;
  quoteDelayed: boolean | null;
  marketValue: string | null;
  marketValueBase: string | null;
  unrealizedPnl: string | null;
  unrealizedPnlBase: string | null;
  priceEffectBase: string | null;
  fxEffectBase: string | null;
  fxRateCurrent: string | null;
}

export interface RiskAnalytics {
  baseCurrency: string;
  cash: { currency: string; amount: string; baseValue: string | null }[];
  cashBase: string | null;
  positions: RiskPosition[];
  marketValueBase: string | null;
  totalValueBase: string | null;
  investedCostBase: string | null;
  unrealizedPnlBase: string | null;
  realizedPnl: { currency: string; amount: string }[];
  realizedPnlBase: string | null;
  dividends: { currency: string; amount: string }[];
  dividendsBase: string | null;
  fees: { currency: string; amount: string }[];
  feesBase: string | null;
  fxExposure: {
    currency: string;
    valueBase: string | null;
    weight: string | null;
  }[];
  weights:
    { key: string; label: string; valueBase: string; weight: string }[] | null;
  concentration: {
    hhi: string;
    topWeight: string | null;
    topKey: string | null;
    topLabel: string | null;
    count: number;
  } | null;
  stress: {
    totalValueBase: string;
    stressedValueBase: string;
    deltaBase: string;
    deltaPct: string | null;
    positions: {
      symbol: string;
      currency: string;
      valueBase: string;
      positionShockPct: string;
      currencyShockPct: string;
      stressedValueBase: string;
      deltaBase: string;
    }[];
    cash: {
      currency: string;
      valueBase: string;
      currencyShockPct: string;
      stressedValueBase: string;
      deltaBase: string;
    }[];
  } | null;
  missing: string[];
  notes: string[];
}

export interface RiskResult {
  baseCurrency: string;
  computedAt: number;
  portfolios: { id: string; name: string; currency: string }[];
  quotesReceived: string[];
  quotesFetched?: string[];
  analytics: RiskAnalytics;
}

export interface Summary {
  value: number | null;
  day: number | null;
  currency: string;
  positions: { symbol: string; quantity: number }[];
}

export interface DepthLevel {
  price: number;
  size: number;
}

export interface DepthTrade {
  time: number;
  price: number;
  size: number;
  exchange: string | null;
  conditions: string[];
}

export interface DepthResponse {
  symbol: string;
  generatedAt: number;
  quote: ReviewQuote | null;
  quoteError: string | null;
  depth: {
    available: boolean;
    configured: boolean;
    feed: string | null;
    time: number | null;
    delayed: boolean | null;
    stale: boolean | null;
    bids: DepthLevel[];
    asks: DepthLevel[];
    error: string | null;
  };
  trades: {
    available: boolean;
    configured: boolean;
    source: string;
    feed: string | null;
    delayed: boolean | null;
    trades: DepthTrade[];
    error: string | null;
  };
}

export interface ValuationResult {
  asOf: string;
  currency: string;
  value: string;
  day: string | null;
  recordedAt: number;
  quotesFetched?: string[];
}
