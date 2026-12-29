import type { ApiError } from "@tapebell/contracts";
import type { Context } from "../context";
import {
  alpacaBars,
  alpacaConfig,
  alpacaDelayed,
  alpacaQuote,
  type AlpacaConfig,
} from "./alpaca";
import {
  companionBars,
  companionConfig,
  companionConfigured,
  companionMeta,
  companionQuote,
  type CompanionConfig,
  type CompanionFailureReason,
} from "./companion";
import { rangeBars } from "./bars";
import {
  backfillHistory,
  buildHistoryStatus,
  loadHistoryBars,
  persistIntradayBars,
  type HistoryBackfillOutcome,
  type HistoryFetchFailure,
  type HistoryFetcher,
  type HistoryInterval,
  type HistorySource,
  type MarketAdjustment,
} from "./history";
import { loadSettings } from "./settings";
import type {
  InstrumentMeta,
  Preferred,
  ProviderId,
  Quote,
  Series,
} from "./types";
import { sanitizeQuoteBook, type ParsedInterval } from "./validate";

export interface ConfiguredProviders {
  alpaca: boolean;
  yfinance: boolean;
}

export async function configuredProviders(
  ctx: Context,
): Promise<ConfiguredProviders> {
  return {
    alpaca: (await alpacaConfig(ctx)) !== null,
    yfinance: companionConfigured(ctx),
  };
}

export function feedLabel(
  provider: ProviderId,
  replacement: boolean,
  alpacaFeed: "iex" | "sip",
): string {
  if (provider === "alpaca") {
    return replacement
      ? `alpaca:${alpacaFeed}:replacement`
      : `alpaca:${alpacaFeed}`;
  }
  return replacement ? "yfinance-replacement" : "yfinance";
}

export interface RoutePlan {
  provider: ProviderId;
  replacement: boolean;
  routeReason: string;
  feed: string;
  delayed: boolean;
}

export type PlanResult =
  | { ok: true; plan: RoutePlan }
  | { ok: false; error: ApiError; status: number; reason: string };

/** Plain US tickers without exchange suffix are eligible for Alpaca market data. */
export function isUsLike(symbol: string): boolean {
  return /^[A-Z]{1,5}$/.test(symbol);
}

export function planRoute(
  ctx: Context,
  settings: {
    preferred: Preferred;
    alpacaFeed: "iex" | "sip";
    alpacaEnabled: boolean;
    yfinanceEnabled: boolean;
  },
  configured: ConfiguredProviders,
  symbol: string,
  explicit: ProviderId | null,
): PlanResult {
  const usable: Record<ProviderId, boolean> = {
    alpaca: configured.alpaca && settings.alpacaEnabled,
    yfinance: configured.yfinance && settings.yfinanceEnabled,
  };
  const finish = (
    provider: ProviderId,
    replacement: boolean,
    routeReason: string,
  ): PlanResult => ({
    ok: true,
    plan: {
      provider,
      replacement,
      routeReason,
      feed: feedLabel(provider, replacement, settings.alpacaFeed),
      delayed:
        provider === "alpaca" ? alpacaDelayed(ctx, settings.alpacaFeed) : true,
    },
  });
  const automatic = (): { provider: ProviderId; reason: string } | null => {
    if (!isUsLike(symbol)) {
      if (usable.yfinance) {
        return {
          provider: "yfinance",
          reason: "international_coverage_yfinance",
        };
      }
      if (settings.preferred === "alpaca" && usable.alpaca) {
        return {
          provider: "alpaca",
          reason: "preferred_alpaca_outside_coverage",
        };
      }
      return null;
    }
    const order: ProviderId[] =
      settings.preferred === "alpaca"
        ? ["alpaca", "yfinance"]
        : settings.preferred === "yfinance"
          ? ["yfinance", "alpaca"]
          : ["alpaca", "yfinance"];
    for (const provider of order) {
      if (usable[provider]) {
        return {
          provider,
          reason:
            settings.preferred === "auto"
              ? `auto_us_${provider}`
              : `preferred_${settings.preferred}_${provider}`,
        };
      }
    }
    return null;
  };
  if (explicit) {
    if (!usable[explicit]) {
      const reason =
        explicit === "alpaca"
          ? configured.alpaca
            ? "alpaca_disabled"
            : "alpaca_not_configured"
          : configured.yfinance
            ? "yfinance_disabled"
            : "companion_not_configured";
      return { ok: false, error: "unavailable", status: 503, reason };
    }
    const fallback = automatic();
    const replacement = fallback !== null && fallback.provider !== explicit;
    return finish(explicit, replacement, "explicit_provider");
  }
  const auto = automatic();
  if (!auto) {
    return {
      ok: false,
      error: "unavailable",
      status: 503,
      reason:
        configured.alpaca || configured.yfinance
          ? "no_provider_enabled"
          : "no_provider_configured",
    };
  }
  return finish(auto.provider, false, auto.reason);
}

export interface DataFailure {
  ok: false;
  error: ApiError;
  status: number;
  reason: string;
  provider?: ProviderId;
  feed?: string;
}

function alpacaFailure(
  reason: string,
  plan: { provider: ProviderId; feed: string },
): DataFailure {
  switch (reason) {
    case "missing_permission":
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "alpaca_missing_permission",
        ...plan,
      };
    case "rate_limit":
      return {
        ok: false,
        error: "rate_limit",
        status: 429,
        reason: "upstream_rate_limit",
        ...plan,
      };
    case "timeout":
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "upstream_timeout",
        ...plan,
      };
    case "not_configured":
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "alpaca_not_configured",
        ...plan,
      };
    case "quote_incomplete":
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "quote_incomplete",
        ...plan,
      };
    case "invalid_response":
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "alpaca_invalid_response",
        ...plan,
      };
    default:
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "alpaca_unavailable",
        ...plan,
      };
  }
}

function companionFailure(
  reason: CompanionFailureReason,
  plan: { provider: ProviderId; feed: string },
): DataFailure {
  switch (reason) {
    case "companion_not_configured":
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "companion_not_configured",
        ...plan,
      };
    case "companion_timeout":
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "companion_timeout",
        ...plan,
      };
    case "companion_rate_limit":
      return {
        ok: false,
        error: "rate_limit",
        status: 429,
        reason: "upstream_rate_limit",
        ...plan,
      };
    case "companion_not_found":
      return {
        ok: false,
        error: "not_found",
        status: 404,
        reason: "symbol_not_found",
        ...plan,
      };
    case "companion_auth":
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "companion_auth",
        ...plan,
      };
    case "companion_rejected":
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "companion_rejected",
        ...plan,
      };
    case "companion_invalid_response":
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "companion_invalid_response",
        ...plan,
      };
    default:
      return {
        ok: false,
        error: "unavailable",
        status: 503,
        reason: "companion_unavailable",
        ...plan,
      };
  }
}

export interface SeriesMeta {
  provider: ProviderId;
  feed: string;
  replacement: boolean;
  routeReason: string;
  delayed: boolean;
  currency: string;
  adjustment: MarketAdjustment;
  received: number;
  invalidDropped: number;
  duplicatesDropped: number;
  lastFetchAt: number;
}

export type SeriesOutcome =
  { ok: true; series: Series; meta: SeriesMeta } | DataFailure;

function historySourceFor(plan: RoutePlan): HistorySource {
  return {
    provider: plan.provider,
    feed: plan.feed,
    currency: plan.provider === "alpaca" ? "USD" : null,
    // yfinance auto_adjust=False is not proof that splits are unadjusted; label
    // the source honestly instead of claiming verified raw prices.
    adjustment: plan.provider === "alpaca" ? "split" : "unverified",
  };
}

function historyFailure(failure: HistoryFetchFailure): DataFailure {
  return {
    ok: false,
    error: failure.error,
    status: failure.status,
    reason: failure.reason,
    ...(failure.provider ? { provider: failure.provider } : {}),
    ...(failure.feed ? { feed: failure.feed } : {}),
  };
}

function makeHistoryFetcher(
  ctx: Context,
  plan: RoutePlan,
  settings: { alpacaFeed: "iex" | "sip" },
): HistoryFetcher {
  const brief = { provider: plan.provider, feed: plan.feed };
  let alpacaPromise: Promise<AlpacaConfig | null> | null = null;
  let companionPromise: Promise<CompanionConfig | null> | null = null;
  return async (window) => {
    if (plan.provider === "alpaca") {
      alpacaPromise ??= alpacaConfig(ctx);
      const config = await alpacaPromise;
      if (!config) {
        return alpacaFailure("not_configured", brief) as HistoryFetchFailure;
      }
      const parsed: ParsedInterval =
        window.interval === "D"
          ? { interval: "D", minutes: null }
          : window.interval === "W"
            ? { interval: "W", minutes: null }
            : { interval: "M", minutes: null };
      const result = await alpacaBars(
        config,
        window.symbol,
        parsed,
        { from: window.from, to: window.to, limit: window.limit },
        settings.alpacaFeed,
      );
      if (!result.ok) {
        return alpacaFailure(result.reason, brief) as HistoryFetchFailure;
      }
      const data = result.data;
      return {
        ok: true,
        bars: data.bars,
        currency: data.currency,
        adjustment: data.adjustment,
        received: data.received,
        invalidDropped: data.invalidDropped,
        duplicatesDropped: data.duplicatesDropped,
      };
    }
    companionPromise ??= Promise.resolve(companionConfig(ctx));
    const config = await companionPromise;
    if (!config) {
      return companionFailure(
        "companion_not_configured",
        brief,
      ) as HistoryFetchFailure;
    }
    const result = await companionBars(
      config,
      {
        symbol: window.symbol,
        interval: window.interval,
        limit: String(window.limit),
        from: String(window.from),
        to: String(window.to),
      },
      20_000,
    );
    if (!result.ok) {
      return companionFailure(result.reason, brief) as HistoryFetchFailure;
    }
    const data = result.data;
    return {
      ok: true,
      bars: data.bars,
      currency: data.currency,
      adjustment: data.adjustment,
      received: data.received,
      invalidDropped: data.invalidDropped,
      duplicatesDropped: data.duplicatesDropped,
    };
  };
}

export async function loadSeries(
  ctx: Context,
  symbol: string,
  interval: ParsedInterval,
  opts: {
    from: number | null;
    to: number | null;
    limit: number;
    provider: ProviderId | null;
    live?: boolean;
    full?: boolean;
  },
): Promise<SeriesOutcome> {
  const settings = await loadSettings(ctx);
  const configured = await configuredProviders(ctx);
  const resolved = planRoute(ctx, settings, configured, symbol, opts.provider);
  if (!resolved.ok) return resolved;
  const plan = resolved.plan;
  const brief = { provider: plan.provider, feed: plan.feed };
  if (interval.minutes === null) {
    const source = historySourceFor(plan);
    const outcome = await loadHistoryBars(ctx, {
      source,
      symbol,
      interval: interval.interval as HistoryInterval,
      from: opts.from,
      to: opts.to,
      limit: opts.limit,
      live: opts.live,
      full: opts.full,
      fetcher: makeHistoryFetcher(ctx, plan, settings),
    });
    if (!outcome.ok) return historyFailure(outcome);
    const data = outcome.meta;
    return {
      ok: true,
      series: {
        symbol,
        feed: plan.feed,
        currency: data.currency,
        delayed: plan.delayed,
        bars: outcome.bars,
        stale: data.stale,
        history: data.history,
        ...(data.warning ? { warning: data.warning } : {}),
      },
      meta: {
        provider: plan.provider,
        feed: plan.feed,
        replacement: plan.replacement,
        routeReason: plan.routeReason,
        delayed: plan.delayed,
        currency: data.currency,
        adjustment: data.adjustment,
        received: data.received,
        invalidDropped: data.invalidDropped,
        duplicatesDropped: data.duplicatesDropped,
        lastFetchAt: data.lastFetchAt || Date.now(),
      },
    };
  }
  if (plan.provider === "alpaca") {
    const config = await alpacaConfig(ctx);
    if (!config) return alpacaFailure("not_configured", brief);
    const result = await alpacaBars(
      config,
      symbol,
      interval,
      { from: opts.from, to: opts.to, limit: opts.limit },
      settings.alpacaFeed,
    );
    if (!result.ok) return alpacaFailure(result.reason, brief);
    const data = result.data;
    await persistIntradayBars(
      ctx,
      historySourceFor(plan),
      symbol,
      interval.interval,
      data.bars,
    );
    return {
      ok: true,
      series: {
        symbol,
        feed: plan.feed,
        currency: data.currency,
        delayed: plan.delayed,
        bars: data.bars,
      },
      meta: {
        provider: plan.provider,
        feed: plan.feed,
        replacement: plan.replacement,
        routeReason: plan.routeReason,
        delayed: plan.delayed,
        currency: data.currency,
        adjustment: data.adjustment,
        received: data.received,
        invalidDropped: data.invalidDropped,
        duplicatesDropped: data.duplicatesDropped,
        lastFetchAt: Date.now(),
      },
    };
  }
  const config = companionConfig(ctx);
  if (!config) return companionFailure("companion_not_configured", brief);
  const params: Record<string, string> = {
    symbol,
    interval: interval.interval,
    limit: String(opts.limit),
  };
  if (opts.from !== null) params.from = String(opts.from);
  if (opts.to !== null) params.to = String(opts.to);
  const result = await companionBars(config, params, 15_000);
  if (!result.ok) return companionFailure(result.reason, brief);
  const data = result.data;
  const bars = rangeBars(data.bars, opts.from, opts.to, opts.limit);
  const currency = data.currency ?? "UNKNOWN";
  await persistIntradayBars(
    ctx,
    historySourceFor(plan),
    symbol,
    interval.interval,
    bars,
  );
  return {
    ok: true,
    series: {
      symbol,
      feed: plan.feed,
      currency,
      delayed: true,
      bars,
    },
    meta: {
      provider: plan.provider,
      feed: plan.feed,
      replacement: plan.replacement,
      routeReason: plan.routeReason,
      delayed: true,
      currency,
      adjustment: data.adjustment,
      received: data.received,
      invalidDropped: data.invalidDropped,
      duplicatesDropped: data.duplicatesDropped,
      lastFetchAt: Date.now(),
    },
  };
}

export type HistoryStatusOutcome =
  | { ok: true; status: Awaited<ReturnType<typeof buildHistoryStatus>> }
  | DataFailure;

export async function historyStatus(
  ctx: Context,
  symbol: string,
  interval: HistoryInterval,
  provider: ProviderId | null,
): Promise<HistoryStatusOutcome> {
  const settings = await loadSettings(ctx);
  const configured = await configuredProviders(ctx);
  const resolved = planRoute(ctx, settings, configured, symbol, provider);
  if (!resolved.ok) return resolved;
  return {
    ok: true,
    status: await buildHistoryStatus(
      ctx,
      historySourceFor(resolved.plan),
      symbol,
      interval,
    ),
  };
}

export type HistoryBackfillOutcomeRoute =
  | {
      ok: true;
      status: Awaited<ReturnType<typeof buildHistoryStatus>>;
      fetchedUpstream: boolean;
      window: { from: number; to: number; bars: number } | null;
      warning: string | null;
    }
  | DataFailure;

export async function historyBackfill(
  ctx: Context,
  symbol: string,
  interval: HistoryInterval,
  provider: ProviderId | null,
): Promise<HistoryBackfillOutcomeRoute> {
  const settings = await loadSettings(ctx);
  const configured = await configuredProviders(ctx);
  const resolved = planRoute(ctx, settings, configured, symbol, provider);
  if (!resolved.ok) return resolved;
  const outcome: HistoryBackfillOutcome = await backfillHistory(ctx, {
    source: historySourceFor(resolved.plan),
    symbol,
    interval,
    fetcher: makeHistoryFetcher(ctx, resolved.plan, settings),
  });
  if (!outcome.ok) return historyFailure(outcome);
  return {
    ok: true,
    status: outcome.status,
    fetchedUpstream: outcome.fetchedUpstream,
    window: outcome.window,
    warning: outcome.warning,
  };
}

export type QuoteOutcome =
  | {
      ok: true;
      quote: Quote;
      meta: {
        provider: ProviderId;
        feed: string;
        replacement: boolean;
        routeReason: string;
        delayed: boolean;
      };
    }
  | DataFailure;

export async function loadQuote(
  ctx: Context,
  symbol: string,
  provider: ProviderId | null,
): Promise<QuoteOutcome> {
  const settings = await loadSettings(ctx);
  const configured = await configuredProviders(ctx);
  const resolved = planRoute(ctx, settings, configured, symbol, provider);
  if (!resolved.ok) return resolved;
  const plan = resolved.plan;
  const brief = { provider: plan.provider, feed: plan.feed };
  if (plan.provider === "alpaca") {
    const config = await alpacaConfig(ctx);
    if (!config) return alpacaFailure("not_configured", brief);
    const result = await alpacaQuote(config, symbol, settings.alpacaFeed);
    if (!result.ok) return alpacaFailure(result.reason, brief);
    const data = result.data;
    const book = sanitizeQuoteBook(data.price, data.bid, data.ask);
    const change =
      data.previousClose !== null ? data.price - data.previousClose : null;
    return {
      ok: true,
      quote: {
        symbol,
        bid: book.bid,
        ask: book.ask,
        price: data.price,
        previousClose: data.previousClose,
        change,
        changePercent:
          change !== null && data.previousClose
            ? (change / data.previousClose) * 100
            : null,
        time: data.time,
        feed: plan.feed,
        delayed: plan.delayed,
        currency: data.currency,
        book: book.book,
      },
      meta: {
        provider: plan.provider,
        feed: plan.feed,
        replacement: plan.replacement,
        routeReason: plan.routeReason,
        delayed: plan.delayed,
      },
    };
  }
  const config = companionConfig(ctx);
  if (!config) return companionFailure("companion_not_configured", brief);
  const result = await companionQuote(config, symbol);
  if (!result.ok) return companionFailure(result.reason, brief);
  const data = result.data;
  if (data.price === null || data.price <= 0) {
    return {
      ok: false,
      error: "unavailable",
      status: 503,
      reason: "quote_missing",
      ...brief,
    };
  }
  if (data.time === null) {
    return {
      ok: false,
      error: "unavailable",
      status: 503,
      reason: "quote_incomplete",
      ...brief,
    };
  }
  const book = sanitizeQuoteBook(data.price, data.bid, data.ask);
  // Preserve the provider's previous close instead of dropping it here; the
  // insights quote finalizer can then show day changes without a bar lookup.
  const previousClose =
    data.previousClose !== null && data.previousClose > 0
      ? data.previousClose
      : null;
  const change = previousClose !== null ? data.price - previousClose : null;
  return {
    ok: true,
    quote: {
      symbol,
      bid: book.bid,
      ask: book.ask,
      price: data.price,
      previousClose,
      change,
      changePercent:
        change !== null && previousClose
          ? (change / previousClose) * 100
          : null,
      time: data.time,
      feed: plan.feed,
      delayed: true,
      currency: data.currency ?? "UNKNOWN",
      book: book.book,
    },
    meta: {
      provider: plan.provider,
      feed: plan.feed,
      replacement: plan.replacement,
      routeReason: plan.routeReason,
      delayed: true,
    },
  };
}

export type MetaOutcome = { ok: true; meta: InstrumentMeta } | DataFailure;

export async function loadMeta(
  ctx: Context,
  symbol: string,
  provider: ProviderId | null,
): Promise<MetaOutcome> {
  const settings = await loadSettings(ctx);
  const configured = await configuredProviders(ctx);
  const resolved = planRoute(ctx, settings, configured, symbol, provider);
  if (!resolved.ok) return resolved;
  const plan = resolved.plan;
  const brief = { provider: plan.provider, feed: plan.feed };
  if (plan.provider === "alpaca") {
    // Alpaca's data API does not classify instruments; use the local catalog
    // (filled by search/meta/saved instruments) instead of guessing "stock"
    // for every symbol (which mislabels ETFs and funds).
    let known:
      | {
          name: string | null;
          exchange: string | null;
          currency: string | null;
          asset_class: string | null;
        }
      | null = null;
    try {
      known = await ctx.db
        .prepare(
          "SELECT name, exchange, currency, asset_class FROM market_instrument_catalog WHERE symbol=? ORDER BY CASE WHEN exchange<>'' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1",
        )
        .bind(symbol)
        .first<{
          name: string | null;
          exchange: string | null;
          currency: string | null;
          asset_class: string | null;
        }>();
    } catch {
      known = null;
    }
    const missing: string[] = [];
    if (!known?.exchange) missing.push("exchange");
    if (!known?.name) missing.push("name");
    if (!known?.asset_class) missing.push("assetClass");
    return {
      ok: true,
      meta: {
        symbol,
        provider: "alpaca",
        feed: plan.feed,
        replacement: plan.replacement,
        routeReason: plan.routeReason,
        currency: known?.currency ?? "USD",
        exchange: known?.exchange || null,
        name: known?.name ?? null,
        assetClass: known?.asset_class ?? null,
        timezone: "America/New_York",
        session: {
          regular: "0930-1600",
          extended: "0400-2000",
          timezone: "America/New_York",
        },
        delayed: plan.delayed,
        fetchedAt: Date.now(),
        missing,
      },
    };
  }
  const config = companionConfig(ctx);
  if (!config) return companionFailure("companion_not_configured", brief);
  const result = await companionMeta(config, symbol);
  if (!result.ok) return companionFailure(result.reason, brief);
  const data = result.data;
  const missing: string[] = [];
  if (data.exchange === null) missing.push("exchange");
  if (data.name === null) missing.push("name");
  if (data.currency === null) missing.push("currency");
  if (data.session === null) missing.push("session");
  return {
    ok: true,
    meta: {
      symbol,
      provider: "yfinance",
      feed: plan.feed,
      replacement: plan.replacement,
      routeReason: plan.routeReason,
      currency: data.currency,
      exchange: data.exchange,
      name: data.name,
      assetClass: data.assetClass,
      timezone: data.session?.timezone ?? data.timezone,
      session: data.session,
      delayed: true,
      fetchedAt: Date.now(),
      missing,
    },
  };
}
