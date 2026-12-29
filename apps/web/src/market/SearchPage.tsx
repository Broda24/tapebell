import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, Plus, Search } from "lucide-react";
import { symbols as symbolList } from "@tapebell/contracts";
import { Button, Panel } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  describeMarketError,
  getInstruments,
  getMeta,
  MarketError,
  openMarketPage,
  reasonLabel,
  saveInstrument,
} from "./client";
import {
  assetLabel,
  formatFullTimestamp,
  SymbolSearchPanel,
  WatchlistEditor,
} from "./components";
import { searchResultProvider } from "../symbolSearch";
import type { InstrumentMeta, InstrumentRecord, SearchResult } from "./types";
import { useNavigationSymbol } from "./useWorkspace";
import { addSymbolToActive, readWatchlists } from "./watchlists";

function providerLabel(provider: string | null | undefined): string {
  const key = (provider ?? "").trim().toLowerCase();
  if (key === "yfinance") return "Yahoo Finance";
  if (key === "alpaca") return "Alpaca";
  if (key === "local") return "lokale Instrumente";
  return provider?.trim() || "unbekannt";
}

function sourceText(
  source: string | null | undefined,
  provider?: string | null,
): string {
  const raw = (source ?? "").trim();
  if (!raw) return providerLabel(provider);
  const parts = raw
    .split("+")
    .map((item) => providerLabel(item))
    .filter(Boolean);
  return [...new Set(parts)].join(" + ");
}

function feedDetail(feed: string | null | undefined, provider?: string | null): string | null {
  const value = (feed ?? "").trim();
  if (!value) return null;
  const lower = value.toLowerCase();
  if (provider && lower === provider.toLowerCase()) return null;
  if (lower === "alpaca_iex" || lower === "iex") return "IEX";
  if (lower === "alpaca_sip" || lower === "sip" || lower === "delayed_sip")
    return "SIP";
  return value;
}

function zoneLabel(zone: string | null | undefined): string {
  const value = (zone ?? "").trim();
  if (!value) return "unbekannt";
  if (/^utc$/i.test(value)) return "UTC";
  const city = value.split("/").pop()?.replace(/_/g, " ").trim();
  return city || value;
}

function sessionRange(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  return raw.replace(
    /(\d{1,2}:\d{2})\s*[-–—]\s*(\d{1,2}:\d{2})/,
    "$1–$2",
  );
}

/** D03 – Symbolsuche: equal tickers with venue, currency and source; named profile watchlists. */
export function SearchPage({ p, symbol, go, commit }: FeatureProps) {
  const navigationSymbol = useNavigationSymbol(symbol, p);
  const initial = navigationSymbol || p.watchlist[0] || "";
  const [selectedSymbol, setSelectedSymbol] = useState(initial);
  const [picked, setPicked] = useState<SearchResult | null>(null);
  const [meta, setMeta] = useState<InstrumentMeta | null>(null);
  const [instruments, setInstruments] = useState<InstrumentRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [manual, setManual] = useState("");
  const [manualBusy, setManualBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [instrumentsTick, setInstrumentsTick] = useState(0);
  const [justAdded, setJustAdded] = useState<string[]>([]);
  const prefetched = useRef<{
    symbol: string;
    meta: InstrumentMeta;
  } | null>(null);

  useEffect(() => {
    if (!selectedSymbol) return;
    if (prefetched.current?.symbol === selectedSymbol) {
      const cached = prefetched.current;
      prefetched.current = null;
      setMeta(cached.meta);
      setMetaError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setMetaError(null);
    void getMeta(selectedSymbol, undefined, controller.signal)
      .then((metaResult) => {
        if (controller.signal.aborted) return;
        setMeta(metaResult);
        setMetaError(null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof DOMException && error.name === "AbortError")
          return;
        setMeta(null);
        setMetaError(
          error instanceof MarketError
            ? reasonLabel(error.reason) || error.message
            : describeMarketError(error),
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [selectedSymbol]);

  const watchlistKey = p.watchlist.join(",");
  useEffect(() => {
    const controller = new AbortController();
    void getInstruments()
      .then((result) => {
        if (!controller.signal.aborted) setInstruments(result.instruments);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [instrumentsTick, watchlistKey]);

  useEffect(() => {
    setJustAdded((previous) =>
      previous.filter((item) => !p.watchlist.includes(item)),
    );
  }, [p.watchlist]);

  const watchlistNow = useMemo(
    () => [...new Set([...p.watchlist, ...justAdded])],
    [p.watchlist, justAdded],
  );

  const tracked = useMemo(
    () =>
      instruments.find(
        (item) =>
          item.symbol.trim().toUpperCase() === selectedSymbol.toUpperCase(),
      ) ?? null,
    [instruments, selectedSymbol],
  );

  const merged = useMemo(() => {
    return {
      name: picked?.name ?? tracked?.name ?? meta?.name ?? null,
      exchange: picked?.exchange ?? tracked?.exchange ?? meta?.exchange ?? null,
      exchangeCode: picked?.exchangeCode ?? null,
      currency: picked?.currency ?? tracked?.currency ?? meta?.currency ?? null,
      assetClass:
        picked?.quoteType ??
        picked?.assetClass ??
        tracked?.assetClass ??
        meta?.assetClass ??
        null,
      source:
        picked?.source ??
        tracked?.provider ??
        meta?.provider ??
        null,
    };
  }, [instruments, meta, picked, tracked]);

  const inWatchlist =
    selectedSymbol !== "" &&
    watchlistNow.includes(selectedSymbol.trim().toUpperCase());
  const canAdd = useCallback(
    (candidate: string) =>
      symbolList.safeParse([...watchlistNow, candidate.trim().toUpperCase()])
        .success,
    [watchlistNow],
  );

  async function add(
    symbolToAdd: string,
    record: SearchResult | null = null,
  ) {
    const clean = symbolToAdd.trim().toUpperCase();
    if (watchlistNow.includes(clean)) {
      setMessage(`${clean} ist bereits in der Watchlist.`);
      return false;
    }
    if (!canAdd(clean)) {
      setMessage(
        "Symbol ungültig oder Liste voll (max. 100 Symbole je Liste).",
      );
      return false;
    }
    const built = addSymbolToActive(p, clean);
    if (!built.ok) {
      setMessage(built.error);
      return false;
    }
    setBusy(true);
    try {
      const ok = await commit(built.profile);
      if (!ok) {
        setMessage("Lokales Speichern der Watchlist fehlgeschlagen.");
        return false;
      }
      setJustAdded((previous) =>
        previous.includes(clean) ? previous : [...previous, clean],
      );
      const searchRecord =
        record?.symbol.trim().toUpperCase() === clean
          ? record
          : picked?.symbol.trim().toUpperCase() === clean
            ? picked
            : null;
      if (searchRecord) {
        await saveInstrument({
          symbol: clean,
          name: searchRecord.name,
          exchange: searchRecord.exchange,
          currency: searchRecord.currency,
          assetClass: searchRecord.assetClass,
          provider: searchResultProvider(searchRecord),
          providerSymbol: clean,
          source: "search",
        }).catch(() => undefined);
      } else if (meta && selectedSymbol.trim().toUpperCase() === clean) {
        await saveInstrument({
          symbol: clean,
          name: meta.name,
          exchange: meta.exchange,
          currency: meta.currency,
          assetClass: meta.assetClass,
          provider: meta.provider,
          providerSymbol: clean,
          source: "manual",
        }).catch(() => undefined);
      }
      setInstrumentsTick((value) => value + 1);
      setMessage(`${clean} zur Watchlist hinzugefügt.`);
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function pickResult(result: SearchResult) {
    setSelectedSymbol(result.symbol);
    setPicked(result);
    setMessage(null);
    await saveInstrument({
      symbol: result.symbol,
      name: result.name,
      exchange: result.exchange,
      currency: result.currency,
      assetClass: result.assetClass,
      provider: searchResultProvider(result),
      providerSymbol: result.symbol,
      source: "search",
    }).catch(() => undefined);
    setInstrumentsTick((value) => value + 1);
  }

  async function manualCheck() {
    const clean = manual.trim().toUpperCase();
    if (!clean) return;
    if (!symbolList.safeParse([...watchlistNow, clean]).success) {
      setMessage(
        "Symbol ungültig, bereits in der Watchlist oder Liste voll (100).",
      );
      return;
    }
    setManualBusy(true);
    setMessage(null);
    try {
      const result = await getMeta(clean);
      prefetched.current = { symbol: clean, meta: result };
      setSelectedSymbol(clean);
      setPicked(null);
      setMeta(result);
      setMetaError(null);
      setLoading(false);
      await saveInstrument({
        symbol: clean,
        name: result.name,
        exchange: result.exchange,
        currency: result.currency,
        assetClass: result.assetClass,
        provider: result.provider,
        providerSymbol: clean,
        source: "manual",
      }).catch(() => undefined);
      setInstrumentsTick((value) => value + 1);
      setMessage(
        `${clean} wurde mit Handelsplatz und Währung aufgelöst.`,
      );
    } catch (error) {
      setMessage(
        error instanceof MarketError
          ? `Prüfung fehlgeschlagen: ${reasonLabel(error.reason) || error.message}`
          : `Prüfung fehlgeschlagen: ${describeMarketError(error)}`,
      );
    } finally {
      setManualBusy(false);
    }
  }

  const savedRows = useMemo(() => {
    const order = new Map(
      [...p.watchlist, ...(selectedSymbol ? [selectedSymbol] : [])].map(
        (item, index) => [item.toUpperCase(), index],
      ),
    );
    return instruments
      .filter((item) => order.has(item.symbol.trim().toUpperCase()))
      .sort(
        (a, b) =>
          (order.get(a.symbol.trim().toUpperCase()) ?? 0) -
          (order.get(b.symbol.trim().toUpperCase()) ?? 0),
      );
  }, [instruments, p.watchlist, selectedSymbol]);

  const dataSource = meta
    ? [
        providerLabel(meta.provider),
        feedDetail(meta.feed, meta.provider),
        meta.replacement ? "Ersatzhistorie" : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : metaError
      ? "nicht verfügbar"
      : sourceText(
          picked?.source ?? tracked?.provider ?? null,
          tracked?.provider ?? null,
        );
  const regularSession = sessionRange(meta?.session?.regular);
  const extendedSession = sessionRange(meta?.session?.extended);
  const sessionValue = meta
    ? [
        zoneLabel(meta.timezone ?? meta.session?.timezone),
        regularSession ?? (meta.session ? null : "Sitzung unbekannt"),
        extendedSession ? `erweitert ${extendedSession}` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "unbekannt";

  return (
    <div className="market-root market-search-page">
      <div className="market-toolbar">
        <div className="market-row market-grow">
          <h1>Symbolsuche</h1>
          <span className="market-muted">
            Handelsplatz, Währung und Quelle je Instrument · benannte Watchlists
          </span>
        </div>
      </div>

      {message && (
        <div className="market-banner" role="status">
          <span>{message}</span>
        </div>
      )}

      <div className="market-two-column">
        <div className="market-column">
          <Panel title="Instrumente suchen">
            <div className="market-panel-body">
              <SymbolSearchPanel
                p={p}
                selectedSymbol={selectedSymbol}
                onPick={(result) => void pickResult(result)}
                onAdd={(result) => void add(result.symbol, result)}
                canAdd={(result) => canAdd(result.symbol)}
                addLabel="Zur Watchlist"
                watchlistSymbols={watchlistNow}
              />
              <div className="market-manual">
                <h2>Symbol direkt prüfen</h2>
                <p className="market-muted market-small">
                  Exaktes Tickerkürzel (z. B. SAP.DE oder AAPL). Die Prüfung fragt die
                  Instrumentdaten der Datenquelle ab; ohne Datenquelle wird
                  nichts aufgenommen.
                </p>
                <div className="market-row">
                  <input
                    aria-label="Symbol exakt eingeben"
                    placeholder="z. B. SAP.DE"
                    maxLength={31}
                    value={manual}
                    onChange={(event) =>
                      setManual(event.target.value.toUpperCase())
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void manualCheck();
                    }}
                  />
                  <Button
                    disabled={manualBusy || !manual.trim()}
                    onClick={() => void manualCheck()}
                  >
                    <Search />
                    Prüfen
                  </Button>
                </div>
              </div>
            </div>
          </Panel>

          <Panel title="Ausgewähltes Instrument">
            <div className="market-panel-body">
              {!selectedSymbol && (
                <p className="market-muted">
                  Wähle einen Suchtreffer oder ein Symbol aus der Watchlist.
                </p>
              )}
              {selectedSymbol && (
                <>
                  <div className="market-detail-head">
                    <span className="market-symbol-badge market-symbol-badge-large">
                      {selectedSymbol}
                    </span>
                    <strong>{merged.name ?? "Name unbekannt"}</strong>
                    {loading && (
                      <span className="market-muted">
                        Instrumentdaten werden geladen …
                      </span>
                    )}
                  </div>
                  <dl className="market-facts">
                    <div>
                      <dt>Handelsplatz</dt>
                      <dd>
                        {merged.exchange ?? "unbekannt"}
                        {merged.exchangeCode ? ` (${merged.exchangeCode})` : ""}
                      </dd>
                    </div>
                    <div>
                      <dt>Währung</dt>
                      <dd>{merged.currency ?? "unbekannt"}</dd>
                    </div>
                    <div>
                      <dt>Anlageklasse</dt>
                      <dd>{assetLabel(merged.assetClass)}</dd>
                    </div>
                    <div>
                      <dt>Datenquelle</dt>
                      <dd title={dataSource}>{dataSource}</dd>
                    </div>
                    <div>
                      <dt>Verzögerung</dt>
                      <dd>
                        {meta
                          ? meta.delayed
                            ? "verzögert"
                            : "nicht verzögert"
                          : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt>Zeitzone / Sitzung</dt>
                      <dd title={sessionValue}>{sessionValue}</dd>
                    </div>
                    <div>
                      <dt>Abrufstand</dt>
                      <dd>
                        {meta
                          ? formatFullTimestamp(meta.fetchedAt, p)
                          : "—"}
                      </dd>
                    </div>
                  </dl>
                  {meta && meta.missing.length > 0 && (
                    <p className="market-muted market-small">
                      Fehlende Angaben der Quelle: {meta.missing.join(", ")}
                    </p>
                  )}
                  {metaError && (
                    <p className="market-error" role="alert">
                      Instrumentdaten nicht verfügbar: {metaError}
                    </p>
                  )}
                  <div className="market-row">
                    <Button
                      className="primary"
                      disabled={busy || inWatchlist}
                      onClick={() =>
                        void add(
                          selectedSymbol,
                          picked?.symbol === selectedSymbol ? picked : null,
                        )
                      }
                    >
                      {inWatchlist ? <CheckCircle2 /> : <Plus />}
                      {inWatchlist ? "In Watchlist" : "Zur Watchlist"}
                    </Button>
                    <Button
                      onClick={() => openMarketPage(go, "D01", selectedSymbol)}
                    >
                      <ArrowRight />
                      Im Chart öffnen
                    </Button>
                    <Button
                      onClick={() => openMarketPage(go, "D02", selectedSymbol)}
                    >
                      <ArrowRight />
                      Im Multi-Chart
                    </Button>
                  </div>
                </>
              )}
            </div>
          </Panel>
        </div>

        <div className="market-column">
          <Panel
            title={`Watchlist „${readWatchlists(p).active}“ (${p.watchlist.length}/100)`}
          >
            <div className="market-panel-body">
              <WatchlistEditor
                p={p}
                commit={commit}
                activeSymbol={selectedSymbol}
                busy={busy}
                onSelect={(item) => {
                  setSelectedSymbol(item);
                  setPicked(null);
                  setMessage(null);
                }}
                onOpenChart={(item) => openMarketPage(go, "D01", item)}
              />
            </div>
          </Panel>
          {savedRows.length > 0 && (
            <Panel
              title={`Gespeicherte Instrumentzuordnung (${savedRows.length})`}
            >
              <div className="market-panel-body">
                <div className="market-table-scroll">
                  <table className="market-table">
                    <thead>
                      <tr>
                        <th>Instrument</th>
                        <th>Handelsplatz</th>
                        <th>Währung</th>
                        <th>Quelle</th>
                        <th>Herkunft</th>
                      </tr>
                    </thead>
                    <tbody>
                      {savedRows.map((item) => (
                        <tr key={item.instrumentId}>
                          <td>{item.symbol}</td>
                          <td>{item.exchange ?? "unbekannt"}</td>
                          <td>{item.currency ?? "unbekannt"}</td>
                          <td>{providerLabel(item.provider)}</td>
                          <td>
                            {item.source === "manual"
                              ? "manuelle Prüfung"
                              : "Suche"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="market-muted market-small">
                  Zuordnung der Watchlist-Symbole aus der letzten Auswahl oder
                  Prüfung. Weitere Listen und ihre Reihenfolge werden lokal
                  gespeichert.
                </p>
              </div>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
