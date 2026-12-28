import type { Context } from "../context";
import {
  FinError,
  fail,
  fetchInternalQuotes,
  nowMs,
  parseSymbol,
  type MarketQuote,
} from "./shared";

const FETCH_TIMEOUT_MS = 6000;
const MAX_RESPONSE_CHARS = 300_000;
const ALPACA_DATA_HOST = "data.alpaca.markets";
const ALPACA_TRADE_LIMIT = 50;
const MAX_DEPTH_LEVELS = 50;
const L2_STALE_AFTER_MS = 30_000;

interface TradeRow {
  time: number;
  price: number;
  size: number;
  exchange: string | null;
  conditions: string[];
}

interface DepthLevel {
  price: number;
  size: number;
}

interface TradesFeed {
  available: boolean;
  configured: boolean;
  source: string;
  feed: string | null;
  delayed: boolean | null;
  trades: TradeRow[];
  error: string | null;
}

interface DepthFeed {
  available: boolean;
  configured: boolean;
  feed: string | null;
  time: number | null;
  delayed: boolean | null;
  stale: boolean | null;
  bids: DepthLevel[];
  asks: DepthLevel[];
  error: string | null;
}

function envText(ctx: Context, key: string): string | null {
  const raw = ctx.env[key];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

// ---------------------------------------------------------------------------
// Alpaca Time & Sales (nur Marktdatenendpunkt /v2/stocks/{symbol}/trades)
// ---------------------------------------------------------------------------

interface AlpacaConfig {
  key: string;
  secret: string;
  baseUrl: string;
  feed: "iex" | "sip";
  delayed: boolean;
}

function alpacaConfig(ctx: Context): AlpacaConfig | null {
  const key = envText(ctx, "ALPACA_API_KEY");
  const secret = envText(ctx, "ALPACA_API_SECRET");
  if (!key || !secret) return null;
  const rawUrl =
    envText(ctx, "ALPACA_DATA_URL") ?? `https://${ALPACA_DATA_HOST}`;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== ALPACA_DATA_HOST ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    (parsed.pathname !== "/" && parsed.pathname !== "") ||
    parsed.search !== "" ||
    parsed.hash !== ""
  )
    return null;
  const feed: "iex" | "sip" =
    envText(ctx, "ALPACA_FEED")?.toLowerCase() === "sip" ? "sip" : "iex";
  const delayed =
    feed === "sip"
      ? envText(ctx, "ALPACA_SIP_REALTIME")?.toLowerCase() !== "true"
      : envText(ctx, "ALPACA_IEX_DELAYED")?.toLowerCase() === "true";
  return {
    key,
    secret,
    baseUrl: `https://${ALPACA_DATA_HOST}`,
    feed,
    delayed,
  };
}

function finitePositive(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseTrade(raw: unknown): TradeRow | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  let time: number | null = null;
  if (typeof o.t === "string") {
    const ms = Date.parse(o.t);
    if (Number.isFinite(ms) && ms > 0) time = ms;
  } else if (typeof o.t === "number" && Number.isFinite(o.t) && o.t > 0) {
    time = o.t > 1e12 ? o.t : o.t * 1000;
  }
  const price = finitePositive(o.p);
  const size = finitePositive(o.s);
  if (time === null || price === null || size === null) return null;
  if (time > nowMs() + 5000) return null;
  const exchange =
    typeof o.x === "string" && o.x.trim() ? o.x.trim().slice(0, 24) : null;
  const conditions = Array.isArray(o.c)
    ? o.c
        .filter((item): item is string => typeof item === "string")
        .slice(0, 8)
        .map((item) => item.slice(0, 16))
    : [];
  return { time, price, size, exchange, conditions };
}

async function fetchAlpacaTrades(
  ctx: Context,
  symbol: string,
): Promise<TradesFeed> {
  const base: TradesFeed = {
    available: false,
    configured: false,
    source: "alpaca",
    feed: null,
    delayed: null,
    trades: [],
    error: null,
  };
  const config = alpacaConfig(ctx);
  if (!config) {
    return {
      ...base,
      error:
        "Alpaca-Marktdaten nicht konfiguriert (ALPACA_API_KEY und ALPACA_API_SECRET serverseitig setzen; optional ALPACA_FEED=iex|sip).",
    };
  }
  const feedLabel = `alpaca:${config.feed}`;
  base.configured = true;
  base.feed = feedLabel;
  base.delayed = config.delayed;
  const url = `${config.baseUrl}/v2/stocks/${encodeURIComponent(symbol)}/trades?limit=${ALPACA_TRADE_LIMIT}&feed=${config.feed}&sort=desc`;
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "APCA-API-KEY-ID": config.key,
        "APCA-API-SECRET-KEY": config.secret,
      },
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      const message =
        response.status === 401 || response.status === 403
          ? `Alpaca hat den Marktdatenabruf für Trades abgelehnt (HTTP ${response.status}; Berechtigung und Feed ${config.feed} prüfen).`
          : response.status === 429
            ? "Alpaca meldet das Abruflimit für Marktdaten (HTTP 429)."
            : `Alpaca-Trades nicht verfügbar (HTTP ${response.status}).`;
      return { ...base, error: message };
    }
    const text = await response.text();
    if (text.length > MAX_RESPONSE_CHARS)
      return { ...base, error: "Alpaca-Trades-Antwort ist zu groß." };
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return {
        ...base,
        error: "Alpaca-Trades-Antwort ist kein gültiges JSON.",
      };
    }
    if (!data || typeof data !== "object" || Array.isArray(data))
      return {
        ...base,
        error: "Alpaca-Trades-Antwort hat ein unerwartetes Format.",
      };
    const rawTrades = (data as Record<string, unknown>).trades;
    if (!Array.isArray(rawTrades))
      return {
        ...base,
        error: "Alpaca-Trades-Antwort enthält keine Trade-Liste.",
      };
    const trades: TradeRow[] = [];
    for (const item of rawTrades) {
      const trade = parseTrade(item);
      if (trade) trades.push(trade);
    }
    if (rawTrades.length > 0 && trades.length === 0)
      return {
        ...base,
        error: "Alpaca-Trades-Antwort enthält keine gültigen Trades.",
      };
    trades.sort((a, b) => b.time - a.time);
    return {
      ...base,
      available: true,
      trades: trades.slice(0, ALPACA_TRADE_LIMIT),
    };
  } catch {
    return {
      ...base,
      error:
        "Alpaca-Trades nicht erreichbar (Zeitüberschreitung oder Netzwerkfehler).",
    };
  }
}

// ---------------------------------------------------------------------------
// Optionaler fester HTTPS-L2-Feed (FINANCE_L2_FEED_URL)
// ---------------------------------------------------------------------------

function blockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  )
    return true;
  if (host.includes(":")) {
    if (host === "::1" || host === "::" || host.startsWith("::ffff:"))
      return true;
    if (
      host.startsWith("fe80:") ||
      host.startsWith("fc") ||
      host.startsWith("fd")
    )
      return true;
    return false;
  }
  // Einzelne Hostnamen (Intranet) sowie Dezimal-/Hex-IP-Schreibweisen blockieren.
  if (!host.includes(".")) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const parts = ipv4.slice(1).map(Number);
    if (parts.some((part) => part > 255)) return true;
    const [a, b] = parts;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    )
      return true;
  }
  return false;
}

interface L2Config {
  url: URL;
  token: string | null;
}

function l2Config(ctx: Context): L2Config | null {
  const raw = envText(ctx, "FINANCE_L2_FEED_URL");
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    !url.hostname ||
    blockedHost(url.hostname)
  )
    return null;
  if (url.hash) url.hash = "";
  const token = envText(ctx, "FINANCE_L2_FEED_TOKEN");
  return { url, token: token && token.length <= 4096 ? token : null };
}

function parseLevel(raw: unknown, label: string): DepthLevel {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    fail(422, "invalid_contract", `${label}: Objekt erwartet.`);
  const o = raw as Record<string, unknown>;
  const price = finitePositive(o.price);
  const size = finitePositive(o.size);
  if (price === null || size === null)
    fail(
      422,
      "invalid_contract",
      `${label}: price/size müssen positive Zahlen sein.`,
    );
  return { price, size };
}

function parseLevels(raw: unknown, side: "bids" | "asks"): DepthLevel[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_DEPTH_LEVELS)
    fail(
      422,
      "invalid_contract",
      `${side}: 1 bis ${MAX_DEPTH_LEVELS} Preisstufen erforderlich.`,
    );
  const levels = raw.map((item, index) =>
    parseLevel(item, `${side}[${index}]`),
  );
  for (let i = 1; i < levels.length; i++) {
    if (side === "bids" && levels[i].price >= levels[i - 1].price)
      fail(
        422,
        "invalid_contract",
        "bids müssen streng absteigend sortiert sein.",
      );
    if (side === "asks" && levels[i].price <= levels[i - 1].price)
      fail(
        422,
        "invalid_contract",
        "asks müssen streng aufsteigend sortiert sein.",
      );
  }
  return levels;
}

function parseL2Payload(
  raw: unknown,
  symbol: string,
): {
  feed: string;
  time: number;
  delayed: boolean;
  bids: DepthLevel[];
  asks: DepthLevel[];
  stale: boolean;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    fail(422, "invalid_contract", "Antwort ist kein JSON-Objekt.");
  const o = raw as Record<string, unknown>;
  if (typeof o.symbol !== "string" || o.symbol.trim().toUpperCase() !== symbol)
    fail(422, "invalid_contract", "Antwort-Symbol passt nicht zur Anfrage.");
  if (
    typeof o.time !== "number" ||
    !Number.isInteger(o.time) ||
    o.time <= 0 ||
    o.time > nowMs() + 5000
  )
    fail(
      422,
      "invalid_contract",
      "time muss eine gültige Zeit in ms UTC sein.",
    );
  if (typeof o.feed !== "string" || !o.feed.trim() || o.feed.length > 80)
    fail(422, "invalid_contract", "feed muss ein nicht leerer Text sein.");
  if (o.delayed !== undefined && typeof o.delayed !== "boolean")
    fail(422, "invalid_contract", "delayed muss ein Wahrheitswert sein.");
  const bids = parseLevels(o.bids, "bids");
  const asks = parseLevels(o.asks, "asks");
  if (bids[0].price >= asks[0].price)
    fail(
      422,
      "invalid_contract",
      "Orderbuch ist überkreuzt (bestes Geld ≥ bester Brief).",
    );
  const time = o.time;
  return {
    feed: o.feed.trim(),
    time,
    delayed: o.delayed === true,
    bids,
    asks,
    stale: nowMs() - time > L2_STALE_AFTER_MS,
  };
}

async function fetchL2Depth(ctx: Context, symbol: string): Promise<DepthFeed> {
  const empty: DepthFeed = {
    available: false,
    configured: false,
    feed: null,
    time: null,
    delayed: null,
    stale: null,
    bids: [],
    asks: [],
    error: null,
  };
  const configured = envText(ctx, "FINANCE_L2_FEED_URL") !== null;
  if (!configured)
    return {
      ...empty,
      error:
        "L2-Feed nicht konfiguriert (optional FINANCE_L2_FEED_URL als feste HTTPS-Adresse setzen).",
    };
  const config = l2Config(ctx);
  if (!config)
    return {
      ...empty,
      configured: true,
      error:
        "L2-Feed-Konfiguration ungültig: FINANCE_L2_FEED_URL muss eine feste HTTPS-Adresse ohne Zugangsdaten und ohne lokale/private Ziele sein.",
    };
  const target = new URL(config.url.href);
  target.searchParams.set("symbol", symbol);
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (config.token) headers.Authorization = `Bearer ${config.token}`;
    const response = await fetch(target.href, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      const message =
        response.status === 401 || response.status === 403
          ? `L2-Feed hat den Zugriff abgelehnt (HTTP ${response.status}).`
          : response.status === 429
            ? "L2-Feed meldet ein Abruflimit (HTTP 429)."
            : `L2-Feed nicht verfügbar (HTTP ${response.status}).`;
      return { ...empty, configured: true, error: message };
    }
    const text = await response.text();
    if (text.length > MAX_RESPONSE_CHARS)
      return {
        ...empty,
        configured: true,
        error: "L2-Feed-Antwort ist zu groß.",
      };
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return {
        ...empty,
        configured: true,
        error: "L2-Feed-Antwort ist kein gültiges JSON.",
      };
    }
    const parsed = parseL2Payload(data, symbol);
    return {
      available: true,
      configured: true,
      feed: parsed.feed,
      time: parsed.time,
      delayed: parsed.delayed,
      stale: parsed.stale,
      bids: parsed.bids,
      asks: parsed.asks,
      error: null,
    };
  } catch (error) {
    if (error instanceof FinError && error.code === "invalid_contract")
      return {
        ...empty,
        configured: true,
        error: `L2-Feed antwortet nicht vertragsgemäß: ${error.message}`,
      };
    return {
      ...empty,
      configured: true,
      error:
        "L2-Feed nicht erreichbar (Zeitüberschreitung oder Netzwerkfehler).",
    };
  }
}

async function loadTopOfBook(
  ctx: Context,
  symbol: string,
): Promise<{ quote: MarketQuote | null; error: string | null }> {
  if (!ctx.readInternal)
    return {
      quote: null,
      error: "Marktroute nicht verfügbar (ctx.readInternal fehlt).",
    };
  const quotes = await fetchInternalQuotes(ctx, [symbol]);
  const quote = quotes.get(symbol);
  if (!quote)
    return {
      quote: null,
      error: "Kein aktueller Geld-/Briefkurs verfügbar (Marktmodul).",
    };
  return { quote, error: null };
}

export async function getDepthData(
  ctx: Context,
  rawSymbol: string | null,
): Promise<unknown> {
  const symbol = parseSymbol(rawSymbol, "Symbol");
  const [top, trades, depth] = await Promise.all([
    loadTopOfBook(ctx, symbol),
    fetchAlpacaTrades(ctx, symbol),
    fetchL2Depth(ctx, symbol),
  ]);
  return {
    symbol,
    generatedAt: nowMs(),
    quote: top.quote,
    quoteError: top.error,
    depth,
    trades,
  };
}
