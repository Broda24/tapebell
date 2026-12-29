import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, CheckCircle2, Plus, Search } from "lucide-react";
import { symbols as symbolList } from "@tapebell/contracts";
import { Button, Panel } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  describeMarketError,
  formatTime,
  getInstruments,
  getMeta,
  MarketError,
  openMarketPage,
  reasonLabel,
  saveInstrument,
} from "./client";
import { assetLabel, SymbolSearchPanel, WatchlistEditor } from "./components";
import { searchResultProvider } from "../symbolSearch";
import type { InstrumentMeta, InstrumentRecord, SearchResult } from "./types";
import { useNavigationSymbol } from "./useWorkspace";
import { addSymbolToActive, readWatchlists } from "./watchlists";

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
  const prefetched = useRef<{
    symbol: string;
    meta: InstrumentMeta;
    instruments: InstrumentRecord[];
  } | null>(null);

  useEffect(() => {
    if (!selectedSymbol) return;
    if (prefetched.current?.symbol === selectedSymbol) {
      const cached = prefetched.current;
      prefetched.current = null;
      setMeta(cached.meta);
      setMetaError(null);
      setInstruments(cached.instruments);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setMetaError(null);
    void Promise.all([
      getMeta(selectedSymbol, undefined, controller.signal).catch(
        (error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError")
            return null;
          return error instanceof Error
            ? error
            : new Error("Instrumentdaten nicht verfügbar");
        },
      ),
      getInstruments(selectedSymbol).catch(() => ({
        instruments: [] as InstrumentRecord[],
      })),
    ]).then(([metaResult, instrumentResult]) => {
      if (controller.signal.aborted) return;
      if (metaResult && "provider" in metaResult) {
        setMeta(metaResult);
      } else {
        setMeta(null);
        setMetaError(
          metaResult instanceof MarketError
            ? reasonLabel(metaResult.reason) || metaResult.message
            : metaResult
              ? describeMarketError(metaResult)
              : "Instrumentdaten nicht verfügbar",
        );
      }
      setInstruments(instrumentResult.instruments);
      setLoading(false);
    });
    return () => controller.abort();
  }, [selectedSymbol]);

  const merged = useMemo(() => {
    const tracked = instruments[0] ?? null;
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
        (meta
          ? `${meta.provider} · ${meta.feed}`
          : (tracked?.source ?? null)),
    };
  }, [instruments, meta, picked]);

  const inWatchlist =
    selectedSymbol !== "" && p.watchlist.includes(selectedSymbol);
  const canAdd = useCallback(
    (candidate: string) =>
      symbolList.safeParse([...p.watchlist, candidate.trim().toUpperCase()])
        .success,
    [p.watchlist],
  );

  async function add(symbolToAdd: string, fromSearch: boolean) {
    const clean = symbolToAdd.trim().toUpperCase();
    if (!canAdd(clean)) {
      setMessage(
        "Symbol ungültig, bereits in der Watchlist oder Liste voll (100).",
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
      const record = picked?.symbol === clean && fromSearch ? picked : null;
      if (record) {
        await saveInstrument({
          symbol: clean,
          name: record.name,
          exchange: record.exchange,
          currency: record.currency,
          assetClass: record.assetClass,
          provider: searchResultProvider(record),
          providerSymbol: clean,
          source: "search",
        }).catch(() => undefined);
      } else if (meta) {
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
  }

  async function manualCheck() {
    const clean = manual.trim().toUpperCase();
    if (!clean) return;
    if (!symbolList.safeParse([...p.watchlist, clean]).success) {
      setMessage(
        "Symbol ungültig, bereits in der Watchlist oder Liste voll (100).",
      );
      return;
    }
    setManualBusy(true);
    setMessage(null);
    try {
      const [result, instrumentResult] = await Promise.all([
        getMeta(clean),
        getInstruments(clean).catch(() => ({
          instruments: [] as InstrumentRecord[],
        })),
      ]);
      prefetched.current = {
        symbol: clean,
        meta: result,
        instruments: instrumentResult.instruments,
      };
      setSelectedSymbol(clean);
      setPicked(null);
      setMeta(result);
      setMetaError(null);
      setInstruments(instrumentResult.instruments);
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
                onAdd={(result) => void add(result.symbol, true)}
                canAdd={(result) => canAdd(result.symbol)}
                addLabel="Zur Watchlist"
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
                      <dt>Quelle / Route</dt>
                      <dd>{merged.source ?? "unbekannt"}</dd>
                    </div>
                    <div>
                      <dt>Datenquelle</dt>
                      <dd>
                        {meta
                          ? `${meta.provider} · ${meta.feed}${meta.replacement ? " (Ersatzhistorie)" : ""}`
                          : (metaError ?? "—")}
                      </dd>
                    </div>
                    <div>
                      <dt>Verzögerung</dt>
                      <dd>
                        {meta
                          ? meta.delayed
                            ? "verzögert / nicht echtzeitfähig"
                            : "laut Quelle-Konfiguration nicht verzögert"
                          : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt>Zeitzone / Sitzung</dt>
                      <dd>
                        {meta?.timezone ?? "unbekannt"}
                        {meta?.session?.regular
                          ? ` · ${meta.session.regular}${meta.session.extended ? ` (erweitert ${meta.session.extended})` : ""}`
                          : " · Sitzung unbekannt"}
                      </dd>
                    </div>
                    <div>
                      <dt>Abruffrisches</dt>
                      <dd>
                        {meta
                          ? formatTime(meta.fetchedAt, p.zone, p.locale)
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
                          picked?.symbol === selectedSymbol,
                        )
                      }
                    >
                      {inWatchlist ? <CheckCircle2 /> : <Plus />}
                      {inWatchlist ? "In Watchlist" : "Zur Watchlist"}
                    </Button>
                    <Button
                      onClick={() => openMarketPage(go, "D01", selectedSymbol)}
                    >
                      <ArrowUpRight />
                      Im Chart öffnen
                    </Button>
                    <Button
                      onClick={() => openMarketPage(go, "D02", selectedSymbol)}
                    >
                      <ArrowUpRight />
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
          {instruments.length > 0 && (
            <Panel title="Gespeicherte Instrumentzuordnung">
              <div className="market-panel-body">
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
                    {instruments.map((item) => (
                      <tr key={item.instrumentId}>
                        <td>{item.symbol}</td>
                        <td>{item.exchange ?? "unbekannt"}</td>
                        <td>{item.currency ?? "unbekannt"}</td>
                        <td>{item.provider ?? "unbekannt"}</td>
                        <td>
                          {item.source === "manual"
                            ? "manuelle Prüfung"
                            : "Suche"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="market-muted market-small">
                  Instrumentdaten stammen aus der letzten Auswahl oder Prüfung.
                  Weitere Watchlists und ihre Reihenfolge werden lokal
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
