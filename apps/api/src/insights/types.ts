/** Shared server-side contracts for the insights module. All times are UTC milliseconds. */

import type { QuoteBook } from "../market/types";

export type GapCode =
  | "unconfigured"
  | "unavailable"
  | "invalid_response"
  | "timeout"
  | "partial"
  | "omitted";

export type Gap = {
  area: string;
  code: GapCode;
  message: string;
  symbols?: string[];
};

export type SourceStatus = {
  name: string;
  role: string;
  configured: boolean;
  ok: boolean;
  asOf: number | null;
  message?: string;
};

export type Diagnostics = {
  gaps: Gap[];
  sources: SourceStatus[];
};

export type SessionState = "open" | "pre" | "post" | "closed";

export type VenueSession = {
  exchange: string;
  timezone: string;
  state: SessionState;
  nextOpen: number | null;
  nextClose: number | null;
  asOf: number;
  earlyClose: boolean;
  holiday: string | null;
  source: string;
  coverage: string;
};

export type Quote = {
  symbol: string;
  price: number | null;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  bid: number | null;
  ask: number | null;
  time: number | null;
  feed: string | null;
  delayed: boolean | null;
  currency: string | null;
  source: string;
  name?: string | null;
  book?: QuoteBook | null;
};

export type DailyBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type ResearchResult =
  | {
      ok: true;
      data: unknown;
      gaps: string[];
      fetchedAt: number;
      source: string;
      url: string;
    }
  | {
      ok: false;
      configured: boolean;
      code: "unconfigured" | "unavailable" | "invalid_response" | "timeout";
      message: string;
    };

export type QuoteBatch = {
  quotes: Record<string, Quote>;
  failed: { symbol: string; message: string }[];
  omitted: string[];
  source: string;
  configured: boolean;
  ok: boolean;
  asOf: number | null;
};

export type BarsBatch = {
  bars: Record<string, DailyBar[]>;
  failed: { symbol: string; message: string }[];
  source: string;
  configured: boolean;
  ok: boolean;
  asOf: number | null;
  omitted: string[];
};

export type Sentiment = {
  basis: "market" | "watchlist" | "unavailable";
  score: number | null;
  label: string;
  method: string;
  components: {
    indices: {
      available: boolean;
      score: number | null;
      averageChangePercent: number | null;
      coverage: number;
      total: number;
      missing: string[];
    };
    breadth: {
      available: boolean;
      score: number | null;
      advancers: number;
      decliners: number;
      unchanged: number;
      coverage: number;
      total: number;
      reason: string | null;
    };
    volatility: {
      available: boolean;
      score: number | null;
      level: number | null;
      changePercent: number | null;
      symbol: string;
      reason: string | null;
    };
  };
  asOf: number | null;
  sources: string[];
};

export type IndexQuote = Quote & { label: string; assetClass: string | null };

export type EarningsEvent = {
  symbol: string;
  date: string | null;
  time: number | null;
  session: "before" | "after" | "during" | "unknown";
  status: "confirmed" | "estimated" | "unknown";
  fiscalPeriod: string | null;
  epsEstimate: number | null;
  epsActual: number | null;
  revenueEstimate: number | null;
  revenueActual: number | null;
  source: string;
  updatedAt: number | null;
  name?: string | null;
};

export type MarketEarningsBlock = {
  date: string;
  events: EarningsEvent[];
  source: string;
  configured: boolean;
  asOf: number | null;
  gaps: Gap[];
};

export type AlertItem = {
  id: string;
  title: string;
  symbol: string | null;
  kind: "price" | "pine" | null;
  checker: string | null;
  enabled: boolean | null;
  status: string | null;
  error: string | null;
  lastCheck: number | null;
  lastEventAt: number | null;
  lastMessage: string | null;
  lastValue: number | null;
  rule: unknown;
};

export type PaperOrderItem = {
  id: string;
  account: string;
  accountName: string | null;
  accountMode: string | null;
  instrument: string;
  state: string;
  parameters: unknown;
  createdAt: number;
  updatedAt: number | null;
  voidedQuantity: string | null;
};

export type RiskItem = {
  id: string;
  severity: "info" | "warning";
  title: string;
  detail: string;
};

export type NewsItem = {
  id: string;
  title: string;
  summary: string | null;
  url: string | null;
  source: string;
  publishedAt: number | null;
  symbols: string[];
  relevance: {
    score: number;
    portfolio: boolean;
    watchlist: boolean;
    market: boolean;
  };
  aiSummary: { text: string; model: string | null } | null;
  duplicates: number;
  duplicateSources: string[];
};

export type ScreenerOperator = "gt" | "gte" | "lt" | "lte" | "eq" | "neq";

export type ScreenerField =
  | "price"
  | "changePercent"
  | "volume"
  | "avgVolume20"
  | "volumeRatio20"
  | "dollarVolume"
  | "rsi14"
  | "sma20"
  | "sma50"
  | "priceVsSma20Percent"
  | "priceVsSma50Percent"
  | "high20"
  | "distanceToHigh20Percent"
  | "breakout20"
  | "momentum20Percent"
  | "momentum60Percent"
  | "atr14Percent";

export type ScreenerCondition = {
  field: ScreenerField;
  operator: ScreenerOperator;
  value: number | boolean;
};

export type ScreenerPine = {
  source: string;
  plot: string | null;
  operator: ScreenerOperator;
  value: number;
  attested: boolean;
};

export type ScreenerRule = {
  version: 1;
  universe: "watchlist" | "market";
  match: "all" | "any";
  conditions: ScreenerCondition[];
  pine: ScreenerPine | null;
  sort: { field: ScreenerField; direction: "asc" | "desc" };
  limit: number;
};

export type ScreenerRow = {
  symbol: string;
  name: string | null;
  sector: string | null;
  metrics: Record<ScreenerField, number | boolean | null>;
  sparkline: number[];
  time: number | null;
  source: string;
  delayed: boolean | null;
};

export type ScreenerBatch = {
  scope: "watchlist" | "market";
  offset: number;
  cursor: string | null;
  batchSize: number;
  loaded: number;
  nextOffset: number | null;
  nextCursor: string | null;
  total: number | null;
  done: boolean;
};

export type ScreenerSeries = {
  symbol: string;
  bars: DailyBar[];
  source: string;
  time: number | null;
  delayed: boolean | null;
};

export type ModuleId =
  "metrics" | "watchlist" | "chart" | "today" | "opportunities" | "news";

export type WatchlistSort = "custom" | "change-desc" | "change-asc";

export type DashboardPreferences = {
  version: 1;
  moduleOrder: ModuleId[];
  hiddenModules: ModuleId[];
  watchlistSort: WatchlistSort;
};

export type CalendarEvent = {
  id: string;
  type: "macro" | "centralbank" | "dividend" | "earnings" | "other";
  title: string;
  country: string | null;
  currency: string | null;
  importance: "high" | "medium" | "low" | "unknown";
  time: number | null;
  date: string | null;
  allDay: boolean;
  status: "confirmed" | "estimated" | "unknown";
  period: string | null;
  actual: number | null;
  estimate: number | null;
  previous: number | null;
  unit: string | null;
  revision: number;
  revisedAt: number | null;
  source: string;
  url: string | null;
  updatedAt: number | null;
  symbol?: string | null;
  name?: string | null;
  session?: "before" | "after" | "during" | "unknown";
  epsEstimate?: number | null;
  epsActual?: number | null;
  revenueEstimate?: number | null;
  revenueActual?: number | null;
};

export type YieldPoint = {
  maturityMonths: number;
  label: string;
  yieldPercent: number | null;
  updatedAt: number | null;
  source: string;
};

export type YieldCurve = {
  available: boolean;
  source: string | null;
  asOf: number | null;
  currency: string | null;
  revision: number | null;
  points: YieldPoint[];
  reason: string | null;
};

export type StatementLine =
  | "revenue"
  | "grossProfit"
  | "operatingIncome"
  | "netIncome"
  | "epsDiluted"
  | "totalAssets"
  | "totalLiabilities"
  | "totalEquity"
  | "operatingCashFlow"
  | "capitalExpenditure"
  | "freeCashFlow"
  | "dividendsPerShare";

export type FinancialPeriod = {
  periodEnd: string;
  fiscalPeriod: string | null;
  periodType: "quarter" | "annual";
  reportedAt: number | null;
  currency: string | null;
  unit: string;
  values: Record<StatementLine, number | null>;
};

export type OptionContract = {
  contractSymbol: string | null;
  type: "call" | "put";
  strike: number;
  expiration: string;
  bid: number | null;
  ask: number | null;
  last: number | null;
  mark: number | null;
  impliedVolatility: number | null;
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
  rho: number | null;
  openInterest: number | null;
  volume: number | null;
  inTheMoney: boolean | null;
  multiplier: number;
  currency: string | null;
};

export type OptionsChain = {
  expiration: string;
  asOf: number | null;
  delayed: boolean | null;
  feed: string | null;
  source: string;
  calls: OptionContract[];
  puts: OptionContract[];
};

export type OptionsPayload = {
  symbol: string;
  underlying: Quote | null;
  expirations: { date: string; daysToExpiry: number | null }[];
  chain: OptionsChain | null;
  gaps: Gap[];
  source: string | null;
};

export type FundamentalsPayload = {
  symbol: string;
  name: string | null;
  currency: string | null;
  source: string | null;
  asOf: number | null;
  periods: FinancialPeriod[];
  earnings: EarningsEvent[];
  gaps: Gap[];
};
