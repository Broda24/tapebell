import type { Profile, Screen } from "@tapebell/contracts";
import type {
  FeedEvent,
  FeedStatus,
  HistoryBackfillResponse,
  HistoryStatusResponse,
  InstrumentMeta,
  InstrumentRecord,
  ProbeResult,
  ProvidersResponse,
  Quote,
  ResearchResponse,
  SearchResponse,
  TemplateRecord,
  WorkspaceRecord,
} from "./types";

export class MarketError extends Error {
  readonly status: number;
  readonly code: string;
  readonly reason: string;
  readonly body: Record<string, unknown> | null;
  readonly retryAfterSec: number | null;

  constructor(
    status: number,
    code: string,
    reason: string,
    message: string,
    body: Record<string, unknown> | null = null,
    retryAfterSec: number | null = null,
  ) {
    super(message);
    this.name = "MarketError";
    this.status = status;
    this.code = code;
    this.reason = reason;
    this.body = body;
    this.retryAfterSec = retryAfterSec;
  }
}

const DEFAULT_MESSAGES: Record<string, string> = {
  unauthorized: "Sitzung abgelaufen oder nicht angemeldet.",
  forbidden: "Zugriff verweigert.",
  invalid: "Eingabe ungültig.",
  conflict: "Konflikt mit dem gespeicherten Stand.",
  unavailable: "Dienst nicht verfügbar.",
  rate_limit: "Zu viele Abfragen. Bitte kurz warten.",
  not_found: "Nicht gefunden.",
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Like the shared api() helper, but keeps the server's error code and reason. */
export async function marketRequest<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, {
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
    throw new MarketError(
      0,
      "network",
      "network",
      "Keine Verbindung zum Dienst.",
    );
  }
  const json = response.headers
    .get("content-type")
    ?.includes("application/json");
  let parsed: unknown = null;
  if (json) parsed = await response.json().catch(() => null);
  if (!response.ok || !json) {
    const payload = asRecord(parsed);
    const code =
      typeof payload?.error === "string" ? payload.error : "unavailable";
    const reason = typeof payload?.reason === "string" ? payload.reason : "";
    const message =
      DEFAULT_MESSAGES[code] ?? `Dienst nicht verfügbar (${response.status})`;
    const retryRaw = Number(response.headers.get("Retry-After"));
    const retryAfterSec =
      response.status === 429 && Number.isFinite(retryRaw) && retryRaw > 0
        ? Math.min(3600, Math.ceil(retryRaw))
        : null;
    throw new MarketError(
      response.status,
      code,
      reason,
      `${message}${reason ? ` (${reason})` : ""}`,
      payload,
      retryAfterSec,
    );
  }
  return parsed as T;
}

export function describeMarketError(error: unknown): string {
  if (error instanceof MarketError) return error.message;
  if (error instanceof Error) return error.message;
  return "Unbekannter Fehler";
}

function symbolParam(symbol: string): string {
  return new URLSearchParams({
    symbol: symbol.trim().toUpperCase(),
  }).toString();
}

export function getQuote(symbol: string, signal?: AbortSignal) {
  return marketRequest<Quote>(
    `market/quote?${symbolParam(symbol)}`,
    undefined,
    signal,
  );
}

export function getMeta(
  symbol: string,
  provider?: string,
  signal?: AbortSignal,
  preview = false,
) {
  const params = new URLSearchParams({ symbol: symbol.trim().toUpperCase() });
  if (provider) params.set("provider", provider);
  if (preview) params.set("preview", "1");
  return marketRequest<InstrumentMeta>(
    `market/meta?${params.toString()}`,
    undefined,
    signal,
  );
}

export function searchSymbols(query: string, limit = 10, signal?: AbortSignal) {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  return marketRequest<SearchResponse>(
    `market/search?${params.toString()}`,
    undefined,
    signal,
  );
}

export function getProviders() {
  return marketRequest<ProvidersResponse>("market/providers");
}

export function saveProviders(body: {
  preferred: "auto" | "alpaca" | "yfinance";
  alpacaFeed: "iex" | "sip";
  alpacaEnabled: boolean;
  yfinanceEnabled: boolean;
}) {
  return marketRequest<ProvidersResponse>("market/providers", body);
}

export function probeProvider(provider: "alpaca" | "yfinance") {
  return marketRequest<ProbeResult>("market/providers/probe", { provider });
}

export function getHistory(
  symbol: string,
  interval = "D",
  provider?: string,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    symbol: symbol.trim().toUpperCase(),
    interval,
  });
  if (provider) params.set("provider", provider);
  return marketRequest<HistoryStatusResponse>(
    `market/history?${params.toString()}`,
    undefined,
    signal,
  );
}

export function backfillHistory(
  symbol: string,
  interval = "D",
  provider?: string,
  signal?: AbortSignal,
) {
  return marketRequest<HistoryBackfillResponse>(
    "market/history/backfill",
    {
      symbol: symbol.trim().toUpperCase(),
      interval,
      ...(provider ? { provider } : {}),
    },
    signal,
  );
}

export function getFeedStatus(
  symbol: string,
  interval: string,
  provider?: string,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    symbol: symbol.trim().toUpperCase(),
    interval,
  });
  if (provider) params.set("provider", provider);
  return marketRequest<FeedStatus>(
    `market/feed-status?${params.toString()}`,
    undefined,
    signal,
  );
}

export function getFeedEvents(symbol?: string, limit = 30, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (symbol) params.set("symbol", symbol.trim().toUpperCase());
  return marketRequest<{ events: FeedEvent[] }>(
    `market/feed-events?${params.toString()}`,
    undefined,
    signal,
  );
}

export function postFeedEvent(event: {
  symbol: string;
  kind: string;
  provider: string;
  feed: string;
  detail: string;
}) {
  return marketRequest<{ event: FeedEvent }>("market/feed-events", event);
}

export function getWorkspace(id: string) {
  return marketRequest<WorkspaceRecord>(
    `market/workspace?${new URLSearchParams({ id }).toString()}`,
  );
}

export function saveWorkspace(record: {
  id: string;
  revision: number;
  schemaVersion: number;
  velaVersion: string;
  state: unknown;
}) {
  return marketRequest<WorkspaceRecord>("market/workspace", record);
}

export function getTemplates() {
  return marketRequest<{ templates: TemplateRecord[] }>("market/templates");
}

export function saveTemplate(name: string, state: unknown) {
  return marketRequest<{ template: TemplateRecord }>("market/templates", {
    action: "save",
    name,
    state,
    velaVersion: "0.11.7",
  });
}

export function deleteTemplate(id: string) {
  return marketRequest<{ deleted: boolean }>("market/templates", {
    action: "delete",
    id,
  });
}

export function getInstruments(symbol?: string) {
  const params = symbol
    ? `?${new URLSearchParams({ symbol: symbol.trim().toUpperCase() }).toString()}`
    : "";
  return marketRequest<{ instruments: InstrumentRecord[] }>(
    `market/instruments${params}`,
  );
}

export function saveInstrument(record: {
  symbol: string;
  name?: string | null;
  exchange?: string | null;
  currency?: string | null;
  assetClass?: string | null;
  provider?: string | null;
  providerSymbol?: string | null;
  source: "search" | "manual";
}) {
  return marketRequest<{ instrument: InstrumentRecord }>(
    "market/instruments",
    record,
  );
}

export function getResearch(
  symbol: string,
  kind: "financials" | "earnings" | "options" | "news",
  expiration?: string,
) {
  const params = new URLSearchParams({
    symbol: symbol.trim().toUpperCase(),
    kind,
  });
  if (expiration) params.set("expiration", expiration);
  return marketRequest<ResearchResponse>(
    `market/research?${params.toString()}`,
  );
}

/**
 * Map a Vela timeframe string to the contract interval of /api/market/bars.
 * Returns null for timeframes the contract does not define (e.g. 3M, 12M).
 */
export function toApiInterval(timeframe: string): string | null {
  const value = timeframe.trim();
  if (value === "D" || value === "1D") return "D";
  if (value === "W" || value === "1W") return "W";
  if (value === "M" || value === "1M") return "M";
  if (/^[1-9][0-9]{0,3}$/.test(value)) {
    const minutes = Number(value);
    return minutes >= 1 && minutes <= 1440 ? String(minutes) : null;
  }
  const hours = /^([1-9][0-9]?)H$/i.exec(value);
  if (hours) {
    const minutes = Number(hours[1]) * 60;
    return minutes <= 1440 ? String(minutes) : null;
  }
  const minutes = /^([1-9][0-9]{0,3})m$/.exec(value);
  if (minutes) {
    const n = Number(minutes[1]);
    return n >= 1 && n <= 1440 ? String(n) : null;
  }
  return null;
}

export function formatTime(
  ms: number | null,
  zone: string,
  locale: string,
): string {
  if (ms === null) return "—";
  try {
    return new Date(ms).toLocaleString(locale, {
      timeZone: zone,
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return new Date(ms).toISOString();
  }
}

export function formatAge(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} h`;
  return `${Math.round(ms / 86_400_000)} d`;
}

export function formatNumber(
  value: number | null | undefined,
  digits = 2,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  return value.toLocaleString("de-DE", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export const REASON_LABELS: Record<string, string> = {
  symbol: "Symbol ungültig",
  interval: "Intervall ungültig (erlaubt: Minuten 1–1440 oder D/W/M)",
  provider: "Provider ungültig",
  alpaca_missing_permission:
    "Alpaca hat den Marktdatenzugriff abgelehnt (Rechte/Feed prüfen)",
  alpaca_unavailable: "Alpaca-Marktdaten nicht erreichbar",
  alpaca_invalid_response: "Alpaca lieferte ein unerwartetes Format",
  alpaca_not_configured: "Alpaca ist serverseitig nicht konfiguriert",
  alpaca_disabled: "Alpaca ist in der Routing-Konfiguration deaktiviert",
  companion_not_configured:
    "yfinance Companion ist serverseitig nicht konfiguriert",
  companion_timeout: "yfinance Companion hat nicht rechtzeitig geantwortet",
  companion_auth: "Companion-Token wurde abgelehnt",
  companion_unavailable: "yfinance Companion nicht erreichbar",
  companion_invalid_response:
    "yfinance Companion lieferte ein unerwartetes Format",
  companion_rejected:
    "Companion hat die Anfrage abgelehnt (Zeitraum oder Eingabe)",
  companion_rejected_range: "Zeitraum wird von yfinance nicht unterstützt",
  upstream_rate_limit: "Anbieter meldet ein Abruflimit (429)",
  upstream_timeout: "Zeitüberschreitung beim Anbieter",
  quote_incomplete: "Kein vollständiger Kurs (Geld/Brief/Zeit fehlen)",
  quote_missing: "Kein aktueller Kurs verfügbar",
  no_provider_configured: "Kein Marktdaten-Provider konfiguriert",
  no_provider_enabled: "Kein Marktdaten-Provider aktiviert",
  yfinance_disabled: "yfinance ist in der Routing-Konfiguration deaktiviert",
  revision: "Serverstand wurde inzwischen geändert",
  template_limit: "Maximal 20 Vorlagen gespeichert",
  workspace_size: "Workspace-Dokument ist zu groß",
  symbol_not_found: "Symbol nicht gefunden",
};

export function reasonLabel(reason: string | null | undefined): string {
  if (!reason) return "";
  return REASON_LABELS[reason] ?? reason;
}

const NAV_KEY = "tapebell:market:nav";

/** Open a market page and mark the symbol as an explicit navigation for its mount. */
export function openMarketPage(
  go: (page: Screen, symbol?: string) => void,
  page: Screen,
  symbol?: string,
): void {
  if (symbol) {
    try {
      sessionStorage.setItem(NAV_KEY, symbol.trim().toUpperCase());
    } catch {
      // Storage may be blocked; go() still receives the symbol.
    }
  }
  go(page, symbol);
}

/**
 * The shell passes chosen || watchlist[0] || "AAPL" as symbol, so a value equal
 * to that default cannot be told apart from explicit navigation. Our own go()
 * calls leave a one-shot marker; everything else that differs from the default
 * is treated as navigation. Without either, restored workspaces and an empty
 * watchlist keep their state (no invented AAPL chart).
 */
export function consumeNavigationSymbol(symbol: string, p: Profile): string {
  let marked = "";
  try {
    marked = sessionStorage.getItem(NAV_KEY)?.trim().toUpperCase() ?? "";
    if (marked) sessionStorage.removeItem(NAV_KEY);
  } catch {
    marked = "";
  }
  const clean = symbol.trim().toUpperCase();
  // A marker set by our own explicit go(page, symbol) always wins — also when
  // the symbol is identical to the shell's watchlist[0]/"AAPL" default.
  if (marked) return marked;
  if (!clean) return "";
  const fallback = (p.watchlist[0] || "AAPL").toUpperCase();
  return clean === fallback ? "" : clean;
}
