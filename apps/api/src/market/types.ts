export type ProviderId = "alpaca" | "yfinance";
export type Preferred = "auto" | ProviderId;

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Series {
  symbol: string;
  feed: string;
  currency: string;
  delayed: boolean;
  bars: Bar[];
  /** True when cached history is served because the refresh failed. */
  stale?: boolean;
  /** Coverage/backfill metadata for daily, weekly and monthly history. */
  history?: unknown;
  /** Honest warning when a request could not serve all requested history. */
  warning?: string | null;
}

export type QuoteBookIssue = "missing" | "crossed" | "implausible_spread";

export interface QuoteBook {
  rawBid: number | null;
  rawAsk: number | null;
  spread: number | null;
  spreadPercent: number | null;
  issue: QuoteBookIssue | null;
}

export interface Quote {
  symbol: string;
  bid: number | null;
  ask: number | null;
  price: number;
  time: number;
  feed: string;
  delayed: boolean;
  currency: string;
  previousClose?: number | null;
  change?: number | null;
  changePercent?: number | null;
  book?: QuoteBook | null;
}

export type ProviderStatus =
  | "not_configured"
  | "not_checked"
  | "ok"
  | "missing_permission"
  | "rate_limited"
  | "unavailable";

export interface MarketSettings {
  preferred: Preferred;
  alpacaFeed: "iex" | "sip";
  alpacaEnabled: boolean;
  yfinanceEnabled: boolean;
  updatedAt: number | null;
}

export interface ProviderState {
  provider: ProviderId;
  status: ProviderStatus;
  detail: string;
  checkedAt: number;
}

export interface FeedEvent {
  id: string;
  symbol: string;
  provider: string;
  feed: string;
  kind: string;
  detail: string;
  occurredAt: number;
}

export interface SessionWindow {
  regular: string | null;
  extended: string | null;
  timezone: string | null;
}

export interface InstrumentMeta {
  symbol: string;
  provider: ProviderId;
  feed: string;
  replacement: boolean;
  routeReason: string;
  currency: string | null;
  exchange: string | null;
  name: string | null;
  assetClass: string | null;
  timezone: string | null;
  session: SessionWindow | null;
  delayed: boolean;
  fetchedAt: number;
  missing: string[];
}

export const FEED_EVENT_KINDS = [
  "disconnect",
  "reconnect",
  "gap",
  "replacement",
  "error",
  "probe",
] as const;
export type FeedEventKind = (typeof FEED_EVENT_KINDS)[number];

export const RESEARCH_KINDS = [
  "financials",
  "earnings",
  "options",
  "news",
] as const;
export type ResearchKind = (typeof RESEARCH_KINDS)[number];
