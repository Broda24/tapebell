import type { Bar, Series } from "../feature";

export type { Bar, Series };

export interface Quote {
  symbol: string;
  bid: number;
  ask: number;
  price: number;
  time: number;
  feed: string;
  delayed: boolean;
  currency: string;
}

export interface SessionWindow {
  regular: string | null;
  extended: string | null;
  timezone: string | null;
}

export interface InstrumentMeta {
  symbol: string;
  provider: "alpaca" | "yfinance";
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

export interface SearchResult {
  symbol: string;
  name: string | null;
  exchange: string | null;
  exchangeCode: string | null;
  currency: string | null;
  assetClass: string | null;
  quoteType: string | null;
  source: string;
}

export interface SearchResponse {
  query: string;
  source: string;
  fetchedAt: number;
  results: SearchResult[];
  missing: string[];
}

export interface ProviderFeed {
  id: string;
  label: string;
  delayed: boolean;
  note: string;
}

export type ProviderStatus =
  | "not_configured"
  | "not_checked"
  | "ok"
  | "missing_permission"
  | "rate_limited"
  | "unavailable";

export interface ProviderCard {
  id: "alpaca" | "yfinance";
  name: string;
  role: string;
  configured: boolean;
  enabled: boolean;
  feed: string;
  feeds: ProviderFeed[];
  requiredEnv: string[];
  requiredPermissions: string[];
  endpoints: string[];
  tradingAccess: false;
  plan: string | null;
  planNote: string;
  status: ProviderStatus;
  statusDetail: string | null;
  checkedAt: number | null;
  notes: string[];
}

export interface ProvidersResponse {
  preferred: "auto" | "alpaca" | "yfinance";
  updatedAt: number | null;
  providers: ProviderCard[];
  futureModules: Array<{
    id: string;
    label: string;
    status: string;
    reason: string;
  }>;
}

export interface ProbeResult {
  provider: "alpaca" | "yfinance";
  status: ProviderStatus;
  detail: string;
  checkedAt: number;
  latencyMs: number;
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

export interface FeedStatus {
  symbol: string;
  interval: string;
  preferred: "auto" | "alpaca" | "yfinance";
  providers: {
    alpaca: {
      configured: boolean;
      enabled: boolean;
      feed: string;
      delayed: boolean;
    };
    yfinance: {
      configured: boolean;
      enabled: boolean;
      feed: string;
      delayed: boolean;
    };
  };
  provider: "alpaca" | "yfinance" | null;
  feed: string | null;
  replacement: boolean;
  routeReason: string;
  delayed: boolean | null;
  currency: string | null;
  exchange: string | null;
  name: string | null;
  timezone: string | null;
  session: SessionWindow | null;
  adjustment: "raw" | "split" | null;
  barsCount: number;
  duplicatesDropped: number;
  invalidDropped: number;
  firstBarTime: number | null;
  lastBarTime: number | null;
  ageMs: number | null;
  lastFetchAt: number;
  status: "ok" | "error";
  reason: string | null;
  gaps: Array<{ from: number; to: number }>;
  gapsAreCandidates: boolean;
  events: FeedEvent[];
}

export interface WorkspaceRecord {
  id: string;
  revision: number;
  schemaVersion: number;
  velaVersion: string;
  updatedAt?: number;
  state: unknown;
}

export interface TemplateRecord {
  id: string;
  name: string;
  state: unknown;
  velaVersion: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface InstrumentRecord {
  instrumentId: string;
  symbol: string;
  name: string | null;
  exchange: string | null;
  currency: string | null;
  assetClass: string | null;
  provider: string | null;
  providerSymbol: string | null;
  source: string;
  selectedAt: number;
}

export interface ResearchResponse {
  symbol: string;
  kind: "financials" | "earnings" | "options" | "news";
  source: "yfinance";
  fetchedAt: number;
  delayed: true;
  data: Record<string, unknown>;
  missing: string[];
}
