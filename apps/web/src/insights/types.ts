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

export type VenueSession = {
  exchange: string;
  timezone: string;
  state: "open" | "pre" | "post" | "closed";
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
};

export type IndexQuote = Quote & { label: string; assetClass?: string | null };

export type WatchlistRow = {
  symbol: string;
  price: number | null;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  currency: string | null;
  time: number | null;
  feed: string | null;
  delayed: boolean | null;
  source: string | null;
  sparkline: number[] | null;
  alerts: { active: number; lastEventAt: number | null };
};

export type PortfolioPosition = {
  symbol: string;
  quantity: number;
  price: number | null;
  currency: string | null;
  changePercent: number | null;
  value: number | null;
  time: number | null;
  source: string | null;
};

export type PortfolioBlock = {
  available: boolean;
  value: number | null;
  day: number | null;
  dayPercent: number | null;
  currency: string | null;
  positions: PortfolioPosition[];
  source: string | null;
  asOf: number | null;
  gap: string | null;
  dayBaseAsOf?: number | null;
  dayBaseValue?: number | null;
  dayIncludesCashflows?: boolean;
  stale?: boolean;
  missing?: string[];
  notes?: string[];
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

export type DashboardData = {
  generatedAt: number;
  lastSuccessAt: number | null;
  market: string;
  zone: string;
  sessions: VenueSession[];
  session: VenueSession;
  portfolio: PortfolioBlock;
  watchlist: WatchlistRow[];
  indices: IndexQuote[];
  volatility: { symbol: string; label: string; quote: Quote | null };
  sentiment: Sentiment;
  benchmark: string;
  today: {
    alerts: AlertItem[];
    orders: PaperOrderItem[];
    risks: RiskItem[];
    feedFailures: Gap[];
  };
  earnings: EarningsEvent[];
  readState: {
    lastSeenAt: number | null;
    seenCount: number;
    seenIds: string[];
  };
  universe: {
    name: string;
    source: string;
    configured: boolean;
    entriesLoaded: number;
    total: number;
    totalKnown: boolean;
  };
  gaps: Gap[];
  sources: SourceStatus[];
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

export type NewsResponse = {
  generatedAt: number;
  items: NewsItem[];
  gaps: Gap[];
  source: {
    name: string;
    configured: boolean;
    ok: boolean;
    asOf: number | null;
    message?: string;
  };
};

export type OpportunityHit = {
  id: string;
  ruleId: string;
  ruleName: string;
  ruleRevision: number;
  symbol: string;
  name: string | null;
  sector: string | null;
  scope: "portfolio" | "watchlist";
  time: number | null;
  dataAgeMs: number | null;
  source: string;
  trigger: {
    field: string;
    label: string;
    operator: string;
    threshold: number | boolean;
    observed: number | boolean | null;
    unit: string | null;
  };
  matchedConditionCount: number;
  conditionCount: number;
  conditions: {
    field: string;
    operator: string;
    value: number | boolean;
    passed: boolean;
    observed: number | boolean | null;
    label: string;
    unit: string | null;
  }[];
};

export type OpportunitiesResponse = {
  generatedAt: number;
  rules: number;
  hits: OpportunityHit[];
  gaps: Gap[];
  sources?: SourceStatus[];
};

export type PerformanceResponse = {
  generatedAt: number;
  available: boolean;
  range: string;
  currency: string | null;
  benchmark: string;
  benchmarkCurrency?: string | null;
  benchmarkComparable?: boolean | null;
  benchmarkNote?: string | null;
  method: string | null;
  unit: "percent" | "value" | null;
  series: {
    time: number;
    portfolio: number | null;
    benchmark: number | null;
  }[];
  source: string | null;
  reason: string | null;
};

export type MarketCell = {
  symbol: string;
  name: string | null;
  sector: string | null;
  sectorKnown: boolean;
  price: number | null;
  changePercent: number | null;
  dailyChangePercent: number | null;
  currency?: string | null;
  volume: number | null;
  source: string | null;
  delayed: boolean | null;
  time: number | null;
};

export type MarketSector = {
  sector: string;
  sectorKnown: boolean;
  averageChangePercent: number | null;
  advancers: number;
  decliners: number;
  unchanged: number;
  coverage: { covered: number; total: number };
  cells: MarketCell[];
};

export type MarketData = {
  generatedAt: number;
  lastSuccessAt: number | null;
  market: string;
  period: "1D" | "1W" | "1M";
  comparison: {
    period: string;
    label: string;
    sessionsBack: number;
    asOf: number | null;
  };
  session: VenueSession;
  sessions: VenueSession[];
  universe: {
    name: string;
    source: string;
    configured: boolean;
    total: number;
    totalKnown: boolean;
    loaded: number;
    covered: number;
    complete: boolean;
    asOf: number | null;
  };
  sectors: MarketSector[];
  indices: (IndexQuote & { periodChangePercent: number | null })[];
  volatility: { symbol: string; label: string; quote: Quote | null };
  sentiment: Sentiment;
  watchlistCoverage: { total: number; inUniverse: number };
  gaps: Gap[];
  sources: SourceStatus[];
};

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

export type ScreenerOperator = "gt" | "gte" | "lt" | "lte" | "eq" | "neq";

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

export type ScreenerPineValue = {
  value: number | null;
  plotKey: string | null;
  matched: boolean;
  error: string | null;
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
  /** Client-side PineTS result attached after worker evaluation. */
  pine?: ScreenerPineValue;
};

export type ScreenerBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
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
  bars: ScreenerBar[];
  source: string;
  time: number | null;
  delayed: boolean | null;
};

export type SavedScreen = {
  id: string;
  name: string;
  rule: ScreenerRule;
  revision: number;
  createdAt: number;
  updatedAt: number;
};

export type ScreenRunResponse = {
  generatedAt: number;
  asOf: number | null;
  rule: ScreenerRule;
  universe?: string;
  batch: ScreenerBatch;
  rows: ScreenerRow[];
  series: ScreenerSeries[];
  coverage: {
    requested: number;
    evaluated: number;
    matched: number;
    returned: number;
    missing: number;
  };
  gaps: Gap[];
  sources: SourceStatus[];
  omittedWatchlistSymbols?: string[];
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

export type PreferencesResponse = {
  prefs: DashboardPreferences;
  revision: number;
  updatedAt: number | null;
};

export type SeenResponse = {
  lastSeenAt: number | null;
  seenCount?: number;
  seenIds?: string[];
  marked?: number;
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

export type CalendarResponse = {
  generatedAt: number;
  range: { from: string; to: string };
  events: CalendarEvent[];
  yieldCurve: YieldCurve;
  gaps: Gap[];
  sources: SourceStatus[];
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

export type FundamentalsResponse = {
  generatedAt: number;
  symbol: string;
  name: string | null;
  currency: string | null;
  source: string | null;
  asOf: number | null;
  periods: FinancialPeriod[];
  earnings: EarningsEvent[];
  gaps: Gap[];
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

export type OptionActivityItem = {
  id: string;
  symbol: string;
  type: "call" | "put";
  contract: string;
  strike: number;
  expiration: string;
  premium: number;
  currency: string | null;
  volume: number;
  openInterest: number | null;
  price: number;
  priceBasis: "mark" | "last";
  asOf: number | null;
  delayed: boolean | null;
  source: string;
  feed: string | null;
};

export type OptionActivityResponse = {
  generatedAt: number;
  basis: "option-chain-snapshot";
  successfulSymbols?: string[];
  items: OptionActivityItem[];
  gaps: Gap[];
  sources: SourceStatus[];
};

export type OptionsResponse = {
  generatedAt: number;
  symbol: string;
  underlying: Quote | null;
  expirations: { date: string; daysToExpiry: number | null }[];
  chain: {
    expiration: string;
    asOf: number | null;
    delayed: boolean | null;
    feed: string | null;
    source: string;
    calls: OptionContract[];
    puts: OptionContract[];
  } | null;
  gaps: Gap[];
  source: string | null;
};
