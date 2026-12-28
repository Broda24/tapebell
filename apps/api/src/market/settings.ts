import type { Context } from "../context";
import { envValue } from "./http";
import type {
  FeedEvent,
  FeedEventKind,
  MarketSettings,
  Preferred,
  ProviderId,
  ProviderState,
  ProviderStatus,
} from "./types";

interface SettingsRow {
  preferred: string;
  alpaca_feed: string;
  alpaca_enabled: number;
  yfinance_enabled: number;
  updated_at: number;
}

interface ProviderStateRow {
  provider: string;
  status: string;
  detail: string;
  checked_at: number;
}

interface FeedEventRow {
  id: string;
  symbol: string;
  provider: string;
  feed: string;
  kind: string;
  detail: string;
  occurred_at: number;
}

const PROVIDER_STATUSES: readonly ProviderStatus[] = [
  "not_configured",
  "not_checked",
  "ok",
  "missing_permission",
  "rate_limited",
  "unavailable",
];

export function defaultAlpacaFeed(ctx: Context): "iex" | "sip" {
  return envValue(ctx, "ALPACA_FEED") === "sip" ? "sip" : "iex";
}

export function defaultSettings(ctx: Context): MarketSettings {
  return {
    preferred: "auto",
    alpacaFeed: defaultAlpacaFeed(ctx),
    alpacaEnabled: true,
    yfinanceEnabled: true,
    updatedAt: null,
  };
}

export async function loadSettings(ctx: Context): Promise<MarketSettings> {
  try {
    const row = await ctx.db
      .prepare(
        "SELECT preferred, alpaca_feed, alpaca_enabled, yfinance_enabled, updated_at FROM market_settings WHERE owner=?",
      )
      .bind(ctx.owner)
      .first<SettingsRow>();
    if (!row) return defaultSettings(ctx);
    const preferred: Preferred =
      row.preferred === "alpaca" || row.preferred === "yfinance"
        ? row.preferred
        : "auto";
    return {
      preferred,
      alpacaFeed: row.alpaca_feed === "sip" ? "sip" : "iex",
      alpacaEnabled: row.alpaca_enabled === 1,
      yfinanceEnabled: row.yfinance_enabled === 1,
      updatedAt: row.updated_at > 0 ? row.updated_at : null,
    };
  } catch {
    return defaultSettings(ctx);
  }
}

export async function saveSettings(
  ctx: Context,
  next: MarketSettings,
): Promise<MarketSettings> {
  const updatedAt = Date.now();
  await ctx.db
    .prepare(
      "INSERT INTO market_settings(owner, preferred, alpaca_feed, alpaca_enabled, yfinance_enabled, updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET preferred=excluded.preferred, alpaca_feed=excluded.alpaca_feed, alpaca_enabled=excluded.alpaca_enabled, yfinance_enabled=excluded.yfinance_enabled, updated_at=excluded.updated_at",
    )
    .bind(
      ctx.owner,
      next.preferred,
      next.alpacaFeed,
      next.alpacaEnabled ? 1 : 0,
      next.yfinanceEnabled ? 1 : 0,
      updatedAt,
    )
    .run();
  return { ...next, updatedAt };
}

export async function loadProviderStates(
  ctx: Context,
): Promise<Partial<Record<ProviderId, ProviderState>>> {
  const states: Partial<Record<ProviderId, ProviderState>> = {};
  try {
    const rows = await ctx.db
      .prepare(
        "SELECT provider, status, detail, checked_at FROM market_provider_state WHERE owner=?",
      )
      .bind(ctx.owner)
      .all<ProviderStateRow>();
    for (const row of rows.results) {
      if (row.provider !== "alpaca" && row.provider !== "yfinance") continue;
      const status =
        PROVIDER_STATUSES.find((s) => s === row.status) ?? "unavailable";
      states[row.provider] = {
        provider: row.provider,
        status,
        detail: row.detail,
        checkedAt: row.checked_at,
      };
    }
  } catch {
    // Provider state is diagnostic only; missing storage must not block data calls.
  }
  return states;
}

export async function saveProviderState(
  ctx: Context,
  provider: ProviderId,
  status: ProviderStatus,
  detail: string,
): Promise<ProviderState> {
  const checkedAt = Date.now();
  const safeDetail = detail.slice(0, 300);
  await ctx.db
    .prepare(
      "INSERT INTO market_provider_state(owner, provider, status, detail, checked_at) VALUES(?,?,?,?,?) ON CONFLICT(owner, provider) DO UPDATE SET status=excluded.status, detail=excluded.detail, checked_at=excluded.checked_at",
    )
    .bind(ctx.owner, provider, status, safeDetail, checkedAt)
    .run();
  return { provider, status, detail: safeDetail, checkedAt };
}

export async function recordFeedEvent(
  ctx: Context,
  input: {
    symbol: string;
    provider: string;
    feed: string;
    kind: FeedEventKind;
    detail: string;
  },
): Promise<FeedEvent> {
  const event: FeedEvent = {
    id: crypto.randomUUID(),
    symbol: input.symbol,
    provider: input.provider.slice(0, 32),
    feed: input.feed.slice(0, 48),
    kind: input.kind,
    detail: input.detail.slice(0, 300),
    occurredAt: Date.now(),
  };
  await ctx.db
    .prepare(
      "INSERT INTO market_feed_events(owner, id, symbol, provider, feed, kind, detail, occurred_at) VALUES(?,?,?,?,?,?,?,?)",
    )
    .bind(
      ctx.owner,
      event.id,
      event.symbol,
      event.provider,
      event.feed,
      event.kind,
      event.detail,
      event.occurredAt,
    )
    .run();
  // Keep the per-owner log bounded; old events are not part of the contract.
  await ctx.db
    .prepare(
      "DELETE FROM market_feed_events WHERE owner=? AND id NOT IN (SELECT id FROM market_feed_events WHERE owner=? ORDER BY occurred_at DESC LIMIT 200)",
    )
    .bind(ctx.owner, ctx.owner)
    .run();
  return event;
}

export async function listFeedEvents(
  ctx: Context,
  symbol: string | null,
  limit: number,
): Promise<FeedEvent[]> {
  const rows = symbol
    ? await ctx.db
        .prepare(
          "SELECT id, symbol, provider, feed, kind, detail, occurred_at FROM market_feed_events WHERE owner=? AND symbol=? ORDER BY occurred_at DESC LIMIT ?",
        )
        .bind(ctx.owner, symbol, limit)
        .all<FeedEventRow>()
    : await ctx.db
        .prepare(
          "SELECT id, symbol, provider, feed, kind, detail, occurred_at FROM market_feed_events WHERE owner=? ORDER BY occurred_at DESC LIMIT ?",
        )
        .bind(ctx.owner, limit)
        .all<FeedEventRow>();
  return rows.results.map((row) => ({
    id: row.id,
    symbol: row.symbol,
    provider: row.provider,
    feed: row.feed,
    kind: row.kind,
    detail: row.detail,
    occurredAt: row.occurred_at,
  }));
}
