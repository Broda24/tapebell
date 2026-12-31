import { useCallback, useEffect, useRef, useState } from "react";
import type { SearchResult } from "./market/types";

export interface SymbolSearchResponse {
  query: string;
  source: string;
  fetchedAt: number;
  results: SearchResult[];
  missing: string[];
  degraded?: boolean;
  degradedReason?: string;
  message?: string;
  sources?: string[];
  localCount?: number;
  catalogSize?: number;
}

export function exchangeLabel({ exchange, exchangeCode }: SearchResult) {
  return exchange && exchangeCode && exchange !== exchangeCode
    ? `${exchange} (${exchangeCode})`
    : exchange || exchangeCode || "Handelsplatz unbekannt";
}

// A chart supplies a ticker only. It cannot identify one of several venues.
export function uniqueSymbolHit(results: SearchResult[], symbol?: string | null) {
  const hits = results.filter((result) => result.symbol === symbol);
  return hits.length === 1 ? hits[0] : undefined;
}

/** Map a search hit's origin to the instrument provider saved with it. */
export function searchResultProvider(
  result: Pick<SearchResult, "source">,
): "alpaca" | "yfinance" | null {
  const source = result.source.trim().toLowerCase();
  if (source === "yfinance") return "yfinance";
  if (source === "alpaca") return "alpaca";
  return null;
}

export class SymbolSearchError extends Error {
  readonly status: number;
  readonly code: string;
  readonly reason: string;

  constructor(status: number, code: string, reason: string, message: string) {
    super(message);
    this.name = "SymbolSearchError";
    this.status = status;
    this.code = code;
    this.reason = reason;
  }
}

export function symbolSearchMessage(error: unknown): string {
  if (error instanceof SymbolSearchError) {
    if (
      error.status === 429 ||
      error.code === "rate_limit" ||
      error.reason === "upstream_rate_limit" ||
      error.reason === "companion_rate_limit"
    ) {
      return "Zu viele Suchanfragen. Bitte kurz warten und erneut versuchen.";
    }
    if (error.status === 503 || error.code === "unavailable") {
      return "Symbolsuche derzeit nicht verfügbar. Lokale Instrumente werden verwendet, sobald vorhanden.";
    }
    if (error.code === "invalid" || error.reason === "query") {
      return "Sucheingabe ungültig (1 bis 64 Zeichen).";
    }
    if (error.status === 0) {
      return "Keine Verbindung zur Symbolsuche.";
    }
  }
  return "Symbolsuche derzeit nicht verfügbar.";
}

export async function fetchSymbolSearch(
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<SymbolSearchResponse> {
  const params = new URLSearchParams({ q: query, limit: String(limit), preview: "1" });
  let response: Response;
  try {
    response = await fetch(`/api/market/search?${params.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    throw new SymbolSearchError(0, "network", "network", "Keine Verbindung.");
  }
  const isJson = response.headers
    .get("content-type")
    ?.includes("application/json");
  const payload = isJson
    ? ((await response.json().catch(() => null)) as Record<string, unknown> | null)
    : null;
  if (!response.ok || !payload) {
    const code =
      typeof payload?.error === "string" ? payload.error : "unavailable";
    const reason =
      typeof payload?.reason === "string"
        ? payload.reason
        : typeof payload?.message === "string"
          ? payload.message
          : "";
    throw new SymbolSearchError(
      response.status,
      code,
      reason,
      "Suche nicht verfügbar.",
    );
  }
  const rawResults = Array.isArray(payload.results) ? payload.results : [];
  const results: SearchResult[] = [];
  for (const entry of rawResults) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.symbol !== "string" || !item.symbol.trim()) continue;
    results.push({
      symbol: item.symbol.trim().toUpperCase(),
      name: typeof item.name === "string" ? item.name : null,
      exchange: typeof item.exchange === "string" ? item.exchange : null,
      exchangeCode:
        typeof item.exchangeCode === "string" ? item.exchangeCode : null,
      currency: typeof item.currency === "string" ? item.currency : null,
      assetClass: typeof item.assetClass === "string" ? item.assetClass : null,
      quoteType: typeof item.quoteType === "string" ? item.quoteType : null,
      source: typeof item.source === "string" ? item.source : "unknown",
    });
  }
  return {
    query: typeof payload.query === "string" ? payload.query : query,
    source: typeof payload.source === "string" ? payload.source : "unknown",
    fetchedAt:
      typeof payload.fetchedAt === "number" ? payload.fetchedAt : Date.now(),
    results,
    missing: Array.isArray(payload.missing)
      ? payload.missing.filter((item): item is string => typeof item === "string")
      : [],
    degraded: payload.degraded === true,
    ...(typeof payload.degradedReason === "string"
      ? { degradedReason: payload.degradedReason }
      : {}),
    ...(typeof payload.message === "string" ? { message: payload.message } : {}),
    ...(Array.isArray(payload.sources)
      ? {
          sources: payload.sources.filter(
            (item): item is string => typeof item === "string",
          ),
        }
      : {}),
    ...(typeof payload.localCount === "number"
      ? { localCount: payload.localCount }
      : {}),
    ...(typeof payload.catalogSize === "number"
      ? { catalogSize: payload.catalogSize }
      : {}),
  };
}

export interface SymbolSearchState {
  results: SearchResult[];
  missing: string[];
  fetchedAt: number | null;
  loading: boolean;
  error: string | null;
  degraded: boolean;
  degradedReason: string | null;
  message: string | null;
  source: string;
  sources: string[];
  localCount: number;
  catalogSize: number;
  searchedQuery: string;
  retry: () => void;
}

/**
 * Shared, race-safe symbol search for header, Vela, watchlist, compare and
 * search pages. Partial queries are sent after a short debounce; stale
 * responses are discarded via AbortController + request sequence.
 */
export function useSymbolSearch(
  query: string,
  limit = 10,
  debounceMs = 180,
): SymbolSearchState {
  const clean = query.trim();
  const [nonce, setNonce] = useState(0);
  const seq = useRef(0);
  const [state, setState] = useState<{
    query: string;
    results: SearchResult[];
    missing: string[];
    fetchedAt: number | null;
    loading: boolean;
    error: string | null;
    degraded: boolean;
    degradedReason: string | null;
    message: string | null;
    source: string;
    sources: string[];
    localCount: number;
    catalogSize: number;
  }>({
    query: "",
    results: [],
    missing: [],
    fetchedAt: null,
    loading: false,
    error: null,
    degraded: false,
    degradedReason: null,
    message: null,
    source: "",
    sources: [],
    localCount: 0,
    catalogSize: 0,
  });

  useEffect(() => {
    if (!clean) {
      seq.current += 1;
      setState({
        query: "",
        results: [],
        missing: [],
        fetchedAt: null,
        loading: false,
        error: null,
        degraded: false,
        degradedReason: null,
        message: null,
        source: "",
        sources: [],
        localCount: 0,
        catalogSize: 0,
      });
      return;
    }
    const requestId = ++seq.current;
    const controller = new AbortController();
    setState((previous) => ({
      ...previous,
      query: clean,
      results: [],
      missing: [],
      fetchedAt: null,
      loading: true,
      error: null,
      degraded: false,
      degradedReason: null,
      message: null,
    }));
    const timer = window.setTimeout(() => {
      void fetchSymbolSearch(clean, limit, controller.signal)
        .then((response) => {
          if (controller.signal.aborted || seq.current !== requestId) return;
          setState({
            query: clean,
            results: response.results,
            missing: response.missing,
            fetchedAt: response.fetchedAt,
            loading: false,
            error: null,
            degraded: Boolean(response.degraded),
            degradedReason: response.degradedReason ?? null,
            message: response.message ?? null,
            source: response.source,
            sources: response.sources ?? [],
            localCount: response.localCount ?? 0,
            catalogSize: response.catalogSize ?? 0,
          });
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted || seq.current !== requestId) return;
          if (error instanceof DOMException && error.name === "AbortError")
            return;
          setState((previous) => ({
            ...previous,
            query: clean,
            results: [],
            missing: [],
            fetchedAt: null,
            loading: false,
            error: symbolSearchMessage(error),
            degraded: false,
            degradedReason: null,
            message: null,
            source: "",
            sources: [],
            localCount: 0,
            catalogSize: 0,
          }));
        });
    }, debounceMs);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [clean, limit, debounceMs, nonce]);

  const retry = useCallback(() => {
    setState((previous) =>
      previous.query === clean
        ? {
            ...previous,
            results: [],
            missing: [],
            fetchedAt: null,
            loading: Boolean(clean),
            error: null,
          }
        : previous,
    );
    setNonce((value) => value + 1);
  }, [clean]);

  const current = state.query === clean;
  const loading = Boolean(clean) && (!current || state.loading);
  return {
    results: current ? state.results : [],
    missing: current ? state.missing : [],
    fetchedAt: current ? state.fetchedAt : null,
    loading,
    error: current ? state.error : null,
    degraded: current ? state.degraded : false,
    degradedReason: current ? state.degradedReason : null,
    message: current ? state.message : null,
    source: current ? state.source : "",
    sources: current ? state.sources : [],
    localCount: current ? state.localCount : 0,
    catalogSize: current ? state.catalogSize : 0,
    searchedQuery:
      current && !state.loading && state.error === null ? clean : "",
    retry,
  };
}
