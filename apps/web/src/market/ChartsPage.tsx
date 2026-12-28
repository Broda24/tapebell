import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Search, Star, X } from "lucide-react";
import { Button, Tool } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  describeMarketError,
  formatTime,
  getMeta,
  saveInstrument,
} from "./client";
import {
  FeedStatusPill,
  SymbolSearchModal,
  useTickerFeed,
  WorkspaceActions,
} from "./components";
import {
  applyHandoffMark,
  compareHandoffSource,
  consumeChartHandoff,
  handoffFocusSpanMs,
  removeHandoffMark,
  type ActualSource,
  type ChartHandoffConsume,
} from "./handoff";
import { bareSymbol, velaSymbol } from "./provider";
import { ScreenshotStudio } from "./ScreenshotStudio";
import { SessionStats } from "./SessionStats";
import type { InstrumentMeta, SearchResult } from "./types";
import { useNavigationSymbol, useWorkspace } from "./useWorkspace";
import { addSymbolToActive, readWatchlists } from "./watchlists";

/** D01 – Charts: original Vela workspace with tools, drawings and persistence. */
export function ChartsPage({ p, symbol, commit }: FeatureProps) {
  // D00 handoff is read and removed once per mount; invalid fields never switch
  // anything silently and stay visible in the handoff banner.
  const [handoffResult] = useState<ChartHandoffConsume>(() =>
    consumeChartHandoff(),
  );
  const handoff = handoffResult?.handoff ?? null;
  const consumedNavigation = useNavigationSymbol(symbol, p);
  // An invalid handoff never falls back to the shell's navigation symbol for
  // this arrival; the banner explains why nothing was switched.
  const navigationSymbol =
    handoffResult?.status === "invalid" ? "" : consumedNavigation;
  const explicitSymbol = handoff?.symbol ?? navigationSymbol;
  const seedSymbol = explicitSymbol || p.watchlist[0] || "";
  const seedTimeframe = handoff?.interval || "D";
  const controller = useWorkspace({
    id: "desk",
    layout: false,
    seedSymbol: seedSymbol || undefined,
    symbol: explicitSymbol || undefined,
    followSymbol: explicitSymbol !== "",
    followTimeframe: handoff?.interval || undefined,
    timeframe: seedTimeframe,
    p,
    drawingToolbar: true,
  });
  const { containerRef, ws, store, ready, initError, showNotice, saveNow } =
    controller;
  const [selected, setSelected] = useState(seedSymbol);
  const [selectedTimeframe, setSelectedTimeframe] = useState(
    handoff?.interval ?? "",
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [handoffMeta, setHandoffMeta] = useState<InstrumentMeta | null>(null);
  const [handoffMetaError, setHandoffMetaError] = useState<string | null>(null);
  const [handoffDismissed, setHandoffDismissed] = useState(false);
  const [markState, setMarkState] = useState<"none" | "applied" | "failed">(
    "none",
  );
  const framedRef = useRef(false);
  const savedHandoffRef = useRef(false);
  const handoffFeed = useTickerFeed(store, handoff?.symbol ?? null);
  const selectedFeed = useTickerFeed(store, selected || null);
  const [studioOpen, setStudioOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);

  useEffect(() => {
    if (!ws) return;
    let disposed = false;
    let chartOffs: Array<() => void> = [];
    const refresh = () => {
      if (disposed) return;
      try {
        const active = ws.active;
        setSelected(bareSymbol(active.chart.market.symbol ?? ""));
        setSelectedTimeframe(active.timeframe ?? "");
      } catch {
        // Chart replaced during applyState; the next bind refreshes.
      }
    };
    const bind = () => {
      for (const off of chartOffs) off();
      chartOffs = [];
      try {
        chartOffs.push(ws.chart.on("market:changed", refresh));
        chartOffs.push(ws.chart.on("data:unavailable", refresh));
      } catch {
        // Chart not ready yet.
      }
      refresh();
    };
    bind();
    const wsOffs = [
      ws.on("state:changed", refresh),
      ws.on("cell:created", bind),
      ws.on("cell:destroyed", bind),
      ws.on("cell:active", bind),
      ws.on("layout:changed", bind),
    ];
    return () => {
      disposed = true;
      for (const off of chartOffs) off();
      for (const off of wsOffs) off();
    };
  }, [ws, ready]);

  // Resolve the current route/feed once for deviation display (never switches it silently).
  useEffect(() => {
    if (!handoff) return;
    const abort = new AbortController();
    setHandoffMeta(null);
    setHandoffMetaError(null);
    void getMeta(handoff.symbol, undefined, abort.signal)
      .then((meta) => {
        if (!abort.signal.aborted) setHandoffMeta(meta);
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        if (error instanceof DOMException && error.name === "AbortError")
          return;
        setHandoffMetaError(describeMarketError(error));
      });
    return () => abort.abort();
  }, [handoff]);

  // Show the handoff timestamp as a timeline mark and frame it once.
  useEffect(() => {
    if (!ws || !ready || !handoff || handoff.markTime === null) return;
    if (selected !== handoff.symbol) {
      removeHandoffMark(ws.chart);
      setMarkState("none");
      return;
    }
    let disposed = false;
    const sync = () => {
      if (disposed) return;
      const chart = ws.chart;
      const ok = applyHandoffMark(chart, handoff);
      setMarkState(ok ? "applied" : "failed");
      if (
        !framedRef.current &&
        chart.market.symbol &&
        bareSymbol(chart.market.symbol) === handoff.symbol
      ) {
        framedRef.current = true;
        const span = handoffFocusSpanMs(handoff.interval || "D");
        const markTime = handoff.markTime!;
        void chart.historyComplete().then(() => {
          if (disposed) return;
          try {
            chart.setVisibleRange({
              from: markTime - span,
              to: markTime + span,
            });
          } catch {
            // Framing is best effort; the mark remains on the time axis.
          }
        });
      }
    };
    sync();
    let off: (() => void) | null = null;
    try {
      off = ws.chart.on("market:changed", sync);
    } catch {
      off = null;
    }
    return () => {
      disposed = true;
      off?.();
    };
  }, [ws, ready, handoff, selected]);

  // Persist the applied handoff state locally even if Vela emits no state:changed.
  useEffect(() => {
    if (
      !handoff ||
      !ready ||
      savedHandoffRef.current ||
      selected !== handoff.symbol ||
      (handoff.interval && selectedTimeframe !== handoff.interval)
    ) {
      return;
    }
    savedHandoffRef.current = true;
    void saveNow();
  }, [handoff, ready, selected, selectedTimeframe, saveNow]);

  function openSymbol(next: string) {
    const clean = next.trim().toUpperCase();
    if (!clean) return;
    setSelected(clean);
    if (ws)
      void ws.chart
        .setMarket({ symbol: velaSymbol(clean) })
        .catch(() => undefined);
  }

  function pickResult(result: SearchResult) {
    setSearchOpen(false);
    openSymbol(result.symbol);
    void saveInstrument({
      symbol: result.symbol,
      name: result.name,
      exchange: result.exchange,
      currency: result.currency,
      assetClass: result.assetClass,
      provider: "yfinance",
      providerSymbol: result.symbol,
      source: "search",
    }).catch(() => undefined);
  }

  async function addToWatchlist() {
    if (!selected) return;
    const built = addSymbolToActive(p, selected);
    if (!built.ok) {
      showNotice(built.error);
      return;
    }
    const ok = await commit(built.profile);
    showNotice(
      ok
        ? `${selected} zur Watchlist „${readWatchlists(p).active}“ hinzugefügt.`
        : "Lokales Speichern der Watchlist fehlgeschlagen.",
    );
  }

  const inWatchlist = p.watchlist.includes(selected);
  const activeWatchlistName = readWatchlists(p).active;

  const feedName = handoffMeta?.feed ?? handoffFeed?.feed ?? null;
  const actualSource: ActualSource = {
    known: Boolean(handoffMeta) || Boolean(handoffFeed?.feed),
    provider:
      handoffMeta?.provider ??
      (feedName?.startsWith("alpaca")
        ? "alpaca"
        : feedName?.startsWith("yfinance")
          ? "yfinance"
          : null),
    feed: feedName,
    replacement:
      handoffMeta?.replacement ??
      (handoffMeta === null && feedName?.includes("replacement") === true),
  };
  const sourceComparison = handoff
    ? compareHandoffSource(handoff, actualSource)
    : null;

  const deviations: string[] = [];
  if (handoffResult && handoffResult.status !== "ok") {
    deviations.push(...handoffResult.warnings);
  }
  if (handoff && sourceComparison?.diverges) {
    deviations.push(...sourceComparison.notes);
  }
  if (handoff && ready && selected && selected !== handoff.symbol) {
    deviations.push(
      `Symbol-Abweichung: D00 wünscht ${handoff.symbol}, der Chart zeigt ${selected}.`,
    );
  }
  if (
    handoff &&
    ready &&
    handoff.interval &&
    selected === handoff.symbol &&
    selectedTimeframe &&
    selectedTimeframe !== handoff.interval
  ) {
    deviations.push(
      `Intervall-Abweichung: D00 wünscht ${handoff.interval}, der Chart läuft mit ${selectedTimeframe}.`,
    );
  }
  if (handoff && markState === "failed") {
    deviations.push(
      "Zeitpunkt konnte nicht als Markierung gesetzt werden (Renderer ohne Markierungsunterstützung).",
    );
  }
  if (handoffMetaError) {
    deviations.push(`Quelle konnte nicht geprüft werden: ${handoffMetaError}`);
  }

  return (
    <div className="market-root market-charts">
      <div className="market-toolbar">
        <div className="market-row market-grow">
          <h1>Charts</h1>
          <span className="market-symbol-badge">
            {selected || "Kein Symbol"}
          </span>
          <Button onClick={() => setSearchOpen(true)}>
            <Search />
            Symbolsuche
          </Button>
          <label className="market-inline-field">
            <span>Watchlist · {activeWatchlistName}</span>
            <select
              aria-label="Symbol aus Watchlist wählen"
              value={p.watchlist.includes(selected) ? selected : ""}
              onChange={(event) => openSymbol(event.target.value)}
              disabled={p.watchlist.length === 0}
            >
              <option value="">
                {p.watchlist.length ? "Symbol wählen …" : "Watchlist leer"}
              </option>
              {p.watchlist.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <Button
            disabled={!selected || inWatchlist}
            onClick={() => void addToWatchlist()}
          >
            <Star />
            {inWatchlist ? "In Watchlist" : "Zur Watchlist"}
          </Button>
          <Button
            disabled={!selected}
            onClick={() => setStatsOpen(true)}
            title="Session-Statistiken aus echten Bars (Zeitzone, Handelsfenster, Abdeckung)"
          >
            Session-Statistiken
          </Button>
        </div>
        <FeedStatusPill store={store} symbol={selected || null} p={p} />
      </div>

      {handoffResult && !handoffDismissed && (
        <div
          className={
            deviations.length
              ? "market-banner market-banner-warn market-handoff"
              : "market-banner market-handoff"
          }
          role={deviations.length ? "alert" : "status"}
        >
          <div className="market-handoff-text market-grow">
            <div className="market-row market-wrap">
              <strong>Übergabe aus Heute (D00)</strong>
              {handoff ? (
                <span className="market-small">
                  Symbol <span className="market-mono">{handoff.symbol}</span> ·
                  Intervall{" "}
                  <span className="market-mono">
                    {handoff.interval ||
                      handoffResult.requestedInterval ||
                      "unverändert"}
                  </span>
                  {handoff.markTime !== null && (
                    <>
                      {" "}
                      · Zeitpunkt{" "}
                      <span className="market-mono">
                        {formatTime(handoff.markTime, p.zone, p.locale)}
                      </span>
                      {handoff.markLabel ? ` (${handoff.markLabel})` : ""}
                    </>
                  )}{" "}
                  · Quelle D00:{" "}
                  <span className="market-mono">
                    {sourceComparison?.expectedLabel ?? "nicht angegeben"}
                  </span>{" "}
                  · Chart:{" "}
                  <span className="market-mono">
                    {selected || "—"} · {selectedTimeframe || "—"} ·{" "}
                    {sourceComparison?.actualLabel ?? "—"}
                  </span>
                </span>
              ) : (
                <span className="market-small">
                  Die Übergabe war ungültig; es wurde nichts umgestellt.
                </span>
              )}
            </div>
            {handoff && markState === "applied" && (
              <small className="market-muted market-small">
                Zeitpunkt als Markierung im Chart gesetzt; Ansicht einmalig um
                den Zeitpunkt ausgerichtet.
              </small>
            )}
            {sourceComparison?.pending && handoff && (
              <small className="market-muted market-small">
                Tatsächliche Chart-Quelle wird ermittelt …
              </small>
            )}
            {deviations.length > 0 && (
              <ul className="market-handoff-deviations">
                {deviations.map((item) => (
                  <li key={item}>
                    <AlertTriangle />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <Tool
            label="Übergabehinweis schließen"
            onClick={() => setHandoffDismissed(true)}
          >
            <X />
          </Tool>
        </div>
      )}

      {initError && (
        <p className="market-error" role="alert">
          Chart konnte nicht gestartet werden: {initError}
        </p>
      )}

      <div className="market-chart-frame">
        <div
          className="market-vela market-vela-single"
          ref={containerRef}
          aria-label="Vela-Chart"
        />
        {!selected && !explicitSymbol && p.watchlist.length === 0 && (
          <div className="market-chart-overlay">
            <h2>Noch kein Instrument gewählt</h2>
            <p className="market-muted">
              Suche ein Symbol über den yfinance Companion oder nimm ein
              Instrument in deine Watchlist auf. Ohne Datenquelle bleibt der
              Chart leer.
            </p>
            <Button className="primary" onClick={() => setSearchOpen(true)}>
              <Search />
              Symbol suchen
            </Button>
          </div>
        )}
      </div>

      <WorkspaceActions
        controller={controller}
        p={p}
        onScreenshotStudio={() => setStudioOpen(true)}
      />
      <p className="market-foot market-muted market-small">
        Original Vela 0.11.7 · Provider TAPEBELL · Zeichnungen, Indikatoren,
        Layout und Vorlagen werden lokal (IndexedDB) und optional im
        Server-Workspace gespeichert. Nur Datenabruf, keine Orders.
      </p>

      {searchOpen && (
        <SymbolSearchModal
          p={p}
          title="Symbolsuche"
          onClose={() => setSearchOpen(false)}
          onPick={pickResult}
        />
      )}
      {studioOpen && (
        <ScreenshotStudio
          ws={ws}
          p={p}
          symbol={selected}
          timeframe={selectedTimeframe}
          feed={selectedFeed?.feed ?? null}
          delayed={selectedFeed?.delayed ?? null}
          currency={
            handoffMeta && handoffMeta.symbol === selected
              ? handoffMeta.currency
              : null
          }
          onClose={() => setStudioOpen(false)}
        />
      )}
      {statsOpen && selected && (
        <SessionStats
          p={p}
          symbol={selected}
          onClose={() => setStatsOpen(false)}
        />
      )}
    </div>
  );
}
