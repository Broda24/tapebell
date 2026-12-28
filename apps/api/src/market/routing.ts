import type { ApiError } from "@tapebell/contracts";
import type { Context } from "../context";
import { alpacaBars, alpacaConfig, alpacaDelayed, alpacaQuote } from "./alpaca";
import {
  companionBars,
  companionConfig,
  companionConfigured,
  companionMeta,
  companionQuote,
  type CompanionFailureReason,
} from "./companion";
import { rangeBars } from "./bars";
import { loadSettings } from "./settings";
import type {
  InstrumentMeta,
  Preferred,
  ProviderId,
  Quote,
  Series,
} from "./types";
import type { ParsedInterval } from "./validate";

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
  adjustment: "raw" | "split";
  received: number;
  invalidDropped: number;
  duplicatesDropped: number;
  lastFetchAt: number;
}

export type SeriesOutcome =
  { ok: true; series: Series; meta: SeriesMeta } | DataFailure;

export async function loadSeries(
  ctx: Context,
  symbol: string,
  interval: ParsedInterval,
  opts: {
    from: number | null;
    to: number | null;
    limit: number;
    provider: ProviderId | null;
  },
): Promise<SeriesOutcome> {
  const settings = await loadSettings(ctx);
  const configured = await configuredProviders(ctx);
  const resolved = planRoute(ctx, settings, configured, symbol, opts.provider);
  if (!resolved.ok) return resolved;
  const plan = resolved.plan;
  const brief = { provider: plan.provider, feed: plan.feed };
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
    return {
      ok: true,
      quote: {
        symbol,
        bid: data.bid,
        ask: data.ask,
        price: data.price,
        time: data.time,
        feed: plan.feed,
        delayed: plan.delayed,
        currency: data.currency,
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
  const bid = data.bid !== null && data.bid > 0 ? data.bid : data.price;
  const ask = data.ask !== null && data.ask > 0 ? data.ask : data.price;
  return {
    ok: true,
    quote: {
      symbol,
      bid,
      ask,
      price: data.price,
      time: data.time,
      feed: plan.feed,
      delayed: true,
      currency: data.currency ?? "UNKNOWN",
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
    return {
      ok: true,
      meta: {
        symbol,
        provider: "alpaca",
        feed: plan.feed,
        replacement: plan.replacement,
        routeReason: plan.routeReason,
        currency: "USD",
        exchange: null,
        name: null,
        assetClass: "stock",
        timezone: "America/New_York",
        session: {
          regular: "0930-1600",
          extended: "0400-2000",
          timezone: "America/New_York",
        },
        delayed: plan.delayed,
        fetchedAt: Date.now(),
        missing: ["exchange", "name"],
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
