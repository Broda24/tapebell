import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  BarChart3,
  Bell,
  CalendarDays,
  Camera,
  CheckCircle2,
  CircleHelp,
  Layers,
  LayoutGrid,
  MessageSquare,
  NotebookText,
  PanelRightClose,
  PanelRightOpen,
  Plug,
  Save,
  Search,
  Settings as SettingsIcon,
  X,
} from "lucide-react";
import { Button, Modal, Tool } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  backfillHistory,
  describeMarketError,
  formatTime,
  getHistory,
  getMeta,
  MarketError,
  saveInstrument,
} from "./client";
import type { HistoryStatusResponse } from "./types";
import {
  SymbolSearchPanel,
  useTickerFeed,
  WatchlistEditor,
} from "./components";
import { ChartPanel, type ChartPanelId } from "./ChartPanels";
import { changeDock } from "./chartDock";
import { HostSearchModal } from "./HostSearch";
import {
  addSearchResultToWatchlist,
  ChartSidebar,
  sideStatusLabel,
  TradingPanel,
  type SearchIntent,
} from "./ChartDesk";
import {
  applyHandoffMark,
  compareHandoffSource,
  consumeChartHandoff,
  handoffFocusSpanMs,
  removeHandoffMark,
  type ActualSource,
  type ChartHandoffConsume,
} from "./handoff";
import {
  bareSymbol,
  clearSeriesWarning,
  getSeriesLimits,
  getSeriesWarning,
  subscribeSeriesWarnings,
  velaSymbol,
} from "./provider";
import { searchResultProvider } from "../symbolSearch";
import { ScreenshotStudio } from "./ScreenshotStudio";
import { SessionStats } from "./SessionStats";
import type { InstrumentMeta, SearchResult } from "./types";
import { useNavigationSymbol, useWorkspace } from "./useWorkspace";
import { CHART_HISTORY_BARS } from "./vela";

/** D01 – Charts: original Vela workspace with tools, drawings and persistence. */
export function ChartsPage({
  p,
  symbol,
  commit,
  go,
  chartRequest,
  onActiveSymbol,
}: FeatureProps) {
  // D00 handoff is read and removed once per mount; invalid fields never switch
  // anything silently and stay visible in the handoff banner.
  const [arrival] = useState<ChartHandoffConsume>(() =>
    consumeChartHandoff(),
  );
  const initialRequest = useRef(chartRequest);
  const sameVisit = initialRequest.current === chartRequest;
  const handoffResult = sameVisit ? arrival : null;
  const handoff = handoffResult?.handoff ?? null;
  const consumedNavigation = useNavigationSymbol(symbol, p);
  // An invalid handoff never falls back to the shell's navigation symbol for
  // this arrival; the banner explains why nothing was switched.
  const navigationSymbol =
    handoffResult?.status === "invalid"
      ? ""
      : (chartRequest?.symbol ?? consumedNavigation);
  const explicitSymbol = handoff?.symbol ?? navigationSymbol;
  const seedSymbol = explicitSymbol || p.watchlist[0] || "";
  const seedTimeframe = handoff?.interval || "D";
  const controller = useWorkspace({
    id: "desk",
    layout: false,
    seedSymbol: seedSymbol || undefined,
    symbol: explicitSymbol || undefined,
    followSymbol: explicitSymbol !== "",
    chartRequest,
    followTimeframe: handoff?.interval || undefined,
    timeframe: seedTimeframe,
    p,
    drawingToolbar: true,
  });
  const {
    containerRef,
    ws,
    store,
    ready,
    initError,
    notice,
    dismissNotice,
    showNotice,
    saveNow,
  } = controller;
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
  const deepenedHistoryRef = useRef("");
  const handoffFeed = useTickerFeed(store, handoff?.symbol ?? null);
  const selectedFeed = useTickerFeed(store, selected || null);
  const [studioOpen, setStudioOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [{ watchlist, panel: railPanel }, togglePanel] = useReducer(changeDock, {
    watchlist: true,
    panel: null,
  });
  const sidebarOpen = watchlist || Boolean(railPanel);
  const watchVisible = watchlist && !railPanel;
  const dockTrigger = useRef<HTMLButtonElement | null>(null);
  const watchPane = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (railPanel || !dockTrigger.current) return;
    if (watchVisible && dockTrigger.current.dataset.watchlist) {
      watchPane.current?.querySelector("select")?.focus();
    } else {
      dockTrigger.current.focus();
      dockTrigger.current = null;
    }
  }, [railPanel, watchVisible]);
  const [manageOpen, setManageOpen] = useState(false);
  const [searchIntent, setSearchIntent] = useState<SearchIntent>("open");
  const [historyNonce, setHistoryNonce] = useState(0);
  const [history, setHistory] = useState<{
    symbol: string;
    interval: string;
    status: HistoryStatusResponse | null;
    loading: boolean;
    error: string | null;
    retryAt: number | null;
  }>({
    symbol: "",
    interval: "",
    status: null,
    loading: false,
    error: null,
    retryAt: null,
  });
  // Keep year boundaries readable on the X axis (Vela's built-in day/month ticks omit
  // the year) without touching library files. The locale message supplement lives in
  // vela.ts; this formatter is applied to the live workspace only.
  useEffect(() => {
    if (!ws || !ready) return;
    try {
      ws.setLocale({
        formatters: {
          timeTick(ms, ctx) {
            const date = new Date(ms + (ctx.offsetMs ?? 0));
            const year = date.getUTCFullYear();
            const month = date.getUTCMonth();
            const day = date.getUTCDate();
            if (ctx.unit === "year") return String(year);
            if (ctx.unit === "month" && month === 0) {
              const monthLabel = new Intl.DateTimeFormat(ctx.locale || "de-DE", {
                month: "short",
                timeZone: "UTC",
              }).format(date);
              return `${monthLabel} ${year}`;
            }
            if (ctx.unit === "day" && month === 0 && day === 1) {
              const monthLabel = new Intl.DateTimeFormat(ctx.locale || "de-DE", {
                month: "short",
                timeZone: "UTC",
              }).format(date);
              return `${day}. ${monthLabel} ${year}`;
            }
            return ctx.fallback();
          },
        },
      });
    } catch {
      // Keep Vela's built-in tick formatter when the host override is rejected.
    }
  }, [ws, ready]);

  const timeframeKey = selectedTimeframe.toUpperCase();
  const historyInterval: "D" | "W" | "M" | null =
    timeframeKey === "W" || timeframeKey === "1W"
      ? "W"
      : timeframeKey === "M" || timeframeKey === "1M"
        ? "M"
        : timeframeKey === "D" || timeframeKey === "1D" || timeframeKey === ""
          ? "D"
          : null;
  const warningInterval =
    historyInterval ?? (selectedTimeframe || timeframeKey || "D");
  const seriesWarning = useSyncExternalStore(
    subscribeSeriesWarnings,
    () => getSeriesWarning(selected, warningInterval),
  );
  const seriesLimits = useSyncExternalStore(
    subscribeSeriesWarnings,
    () => getSeriesLimits(selected, warningInterval),
  );
  useEffect(() => {
    if (!ready || !selected || !historyInterval) return;
    if (selectedFeed?.state !== "ok" && selectedFeed?.state !== "cache") return;
    let cancelled = false;
    const controller = new AbortController();
    setHistory({
      symbol: selected,
      interval: historyInterval,
      status: null,
      loading: true,
      error: null,
      retryAt: null,
    });
    void (async () => {
      try {
        let current = await getHistory(
          selected,
          historyInterval,
          undefined,
          controller.signal,
        );
        if (cancelled) return;
        setHistory({
          symbol: selected,
          interval: historyInterval,
          status: current,
          loading: !current.historyComplete,
          error: null,
          retryAt: null,
        });
        const MAX_BACKFILL_ATTEMPTS = 30;
        const BASE_DELAY_MS = 400;
        const MAX_DELAY_MS = 5000;
        let attempts = 0;
        let delayMs = BASE_DELAY_MS;
        let stagnant = 0;
        while (!cancelled && !current.historyComplete) {
          if (attempts >= MAX_BACKFILL_ATTEMPTS) {
            setHistory((previous) =>
              previous.symbol === selected
                ? {
                    ...previous,
                    loading: false,
                    error: `Historie noch nicht vollständig (${current.barCount} Bars geladen). Ältere Bars können über „Erneut versuchen“ nachgeladen werden.`,
                    retryAt: null,
                  }
                : previous,
            );
            break;
          }
          await new Promise((resolve) => window.setTimeout(resolve, delayMs));
          if (cancelled) return;
          attempts += 1;
          const beforeCount = current.barCount;
          const beforeEarliest = current.earliestBar;
          const response = await backfillHistory(
            selected,
            historyInterval,
            undefined,
            controller.signal,
          );
          if (cancelled) return;
          current = response.status;
          const progressed =
            response.fetchedUpstream ||
            (response.window?.bars ?? 0) > 0 ||
            current.barCount > beforeCount ||
            current.earliestBar !== beforeEarliest ||
            current.historyComplete;
          setHistory({
            symbol: selected,
            interval: historyInterval,
            status: current,
            loading: !current.historyComplete,
            error: null,
            retryAt: null,
          });
          if (progressed) {
            stagnant = 0;
            delayMs = BASE_DELAY_MS;
          } else {
            stagnant += 1;
            delayMs = Math.min(MAX_DELAY_MS, delayMs * 2);
            if (stagnant >= 3) {
              setHistory((previous) =>
                previous.symbol === selected
                  ? {
                      ...previous,
                      loading: false,
                      error:
                        "Weitere Historie ist derzeit nicht verfügbar. Erneut versuchen prüft ältere Bars.",
                      retryAt: null,
                    }
                  : previous,
              );
              break;
            }
          }
        }
        if (!cancelled && current.historyComplete) {
          clearSeriesWarning(selected, historyInterval);
        }
        // Once the server has the full stored history, make sure the live chart
        // also exposes the older bars (Vela may have finished early while the
        // server cache was still backfilling). A depth-only setMarket prepends
        // older real bars through ranged getBars and preserves the viewport.
        if (!cancelled && ws && current.historyComplete) {
          const key = `${selected}|${historyInterval}`;
          if (deepenedHistoryRef.current !== key) {
            deepenedHistoryRef.current = key;
            const target = Math.max(CHART_HISTORY_BARS, current.barCount) + 1;
            void ws.chart
              .setMarket({ bars: target })
              .catch(() => undefined);
          }
        }
      } catch (error) {
        if (cancelled) return;
        if (error instanceof DOMException && error.name === "AbortError")
          return;
        const retryAfter = error instanceof MarketError ? error.retryAfterSec : null;
        setHistory((previous) => ({
          symbol: selected,
          interval: historyInterval,
          status:
            previous.symbol === selected ? previous.status : null,
          loading: false,
          error:
            error instanceof MarketError && error.status === 429
              ? `Anbieter-Ratelimit${retryAfter ? ` – erneut in ${retryAfter} s` : " – bitte kurz warten"}.`
              : `Historie: ${describeMarketError(error)}`,
          retryAt: retryAfter ? Date.now() + retryAfter * 1000 : null,
        }));
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [ready, ws, selected, historyInterval, selectedFeed?.state, historyNonce]);
  const activeHistory = history.symbol === selected ? history : null;
  const historyLimits = seriesLimits ?? activeHistory?.status?.limits;
  const historyLimitHint = historyLimits
    ? historyLimits.truncatedByLimit
      ? `Historie begrenzt: ${historyLimits.returnedBars} von ${activeHistory?.status?.barCount ?? historyLimits.returnedBars} gespeicherten Bars geladen.`
      : !historyLimits.historyComplete
        ? `Historie noch unvollständig: ${historyLimits.returnedBars} Bars geladen; ältere Bars werden nachgeladen.`
        : null
    : null;
  const historyRetryAt = activeHistory?.error
    ? activeHistory.retryAt
    : null;
  useEffect(() => {
    if (historyRetryAt === null || historyRetryAt === undefined) return;
    const delay = historyRetryAt - Date.now();
    if (delay <= 0) return;
    const timer = window.setTimeout(
      () => setHistoryNonce((value) => value + 1),
      Math.min(delay + 25, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [historyRetryAt]);
  const historyDate = (value: number | null | undefined) =>
    value
      ? new Intl.DateTimeFormat(p.locale, {
          timeZone: p.zone,
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
        }).format(new Date(value))
      : "—";
  const handleScreenshot = () => {
    setStudioOpen(true);
  };
  const handleLocalSave = () => {
    void saveNow().then(() => showNotice("Arbeitsbereich lokal gespeichert."));
  };

  useEffect(() => {
    if (selected) onActiveSymbol?.(selected);
  }, [selected, onActiveSymbol]);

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

  async function pickResult(result: SearchResult) {
    setSearchOpen(false);
    const intent = searchIntent;
    setSearchIntent("open");
    if (intent === "add") {
      await addSearchResultToWatchlist(p, result, commit, showNotice);
    }
    openSymbol(result.symbol);
    if (intent !== "add") {
      void saveInstrument({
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
  }

  function openSearch(intent: SearchIntent = "open") {
    setSearchIntent(intent);
    setSearchOpen(true);
  }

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
      `Symbol-Abweichung: Heute wünscht ${handoff.symbol}, der Chart zeigt ${selected}.`,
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
      `Intervall-Abweichung: Heute wünscht ${handoff.interval}, der Chart läuft mit ${selectedTimeframe}.`,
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

  const status = sideStatusLabel(selectedFeed, p);
  type RailTool = {
    label: string;
    icon: ReactNode;
    onClick?: () => void;
    dock?: ChartPanelId | "watchlist";
    active?: boolean;
    disabled?: boolean;
  };
  const railToolGroups: { label: string; tools: RailTool[] }[] = [
    {
      label: "Chart",
      tools: [
        {
          label: watchVisible ? "Watchlist ausblenden" : "Watchlist einblenden",
          icon: watchVisible ? <PanelRightClose /> : <PanelRightOpen />,
          active: watchVisible,
          dock: "watchlist",
        },
        {
          label: "Symbolsuche",
          icon: <Search />,
          active: searchOpen,
          onClick: () => openSearch("open"),
        },
        {
          label: "Alarme",
          icon: <Bell />,
          active: railPanel === "alerts",
          dock: "alerts",
        },
        {
          label: "Objekte",
          icon: <Layers />,
          active: railPanel === "objects",
          dock: "objects",
        },
        {
          label: "Layout",
          icon: <LayoutGrid />,
          active: railPanel === "layout",
          dock: "layout",
        },
      ],
    },
    {
      label: "Analyse",
      tools: [
        {
          label: "Kalender",
          icon: <CalendarDays />,
          active: railPanel === "calendar",
          dock: "calendar",
        },
        {
          label: "Notizen",
          icon: <NotebookText />,
          active: railPanel === "notes",
          dock: "notes",
        },
        {
          label: "Chat",
          icon: <MessageSquare />,
          active: railPanel === "chat",
          dock: "chat",
        },
        {
          label: "Statistik",
          icon: <BarChart3 />,
          disabled: !selected,
          active: statsOpen,
          onClick: () => setStatsOpen(true),
        },
        {
          label: "Kamera",
          icon: <Camera />,
          disabled: !ready,
          active: studioOpen,
          onClick: handleScreenshot,
        },
      ],
    },
    {
      label: "System",
      tools: [
        {
          label: "Verbindungen",
          icon: <Plug />,
          active: railPanel === "connections",
          dock: "connections",
        },
        {
          label: "Schnelleinstellungen",
          icon: <SettingsIcon />,
          active: railPanel === "settings",
          dock: "settings",
        },
        {
          label: "Speichern",
          icon: <Save />,
          disabled: !ready,
          onClick: handleLocalSave,
        },
        {
          label: "Hilfe",
          icon: <CircleHelp />,
          active: railPanel === "help",
          dock: "help",
        },
      ],
    },
  ];

  return (
    <div
      className={
        sidebarOpen
          ? "market-root market-charts market-desk-root"
          : "market-root market-charts market-desk-root sidebar-closed"
      }
    >
      <div className="market-desk">
        <div className="market-desk-left">
          <div className="market-desk-chart">
            {handoffResult && !handoffDismissed && (
              <div className="market-desk-banners">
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
                      <strong>Übergabe aus Heute</strong>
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
                          · Quelle Heute:{" "}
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
              </div>
            )}

            {initError && (
              <p className="market-desk-error" role="alert">
                Chart konnte nicht gestartet werden: {initError}
              </p>
            )}

            <div className="market-chart-frame">
              <div
                className="market-vela market-vela-single"
                ref={containerRef}
                aria-label="Vela-Chart"
              />
              {selected && (
                <div className="market-chart-loader-layer" aria-live="polite">
                  {(selectedFeed?.state === "loading" ||
                    (!selectedFeed && ready)) &&
                    !selectedFeed?.lastFetch && (
                      <div
                        className="market-chart-loader market-chart-loader-initial"
                        role="status"
                      >
                        <span
                          className="market-loader-line"
                          aria-hidden="true"
                        />
                        <span>Kurshistorie wird geladen …</span>
                      </div>
                    )}
                  {selectedFeed?.state === "error" && (
                    <div
                      className="market-chart-loader market-chart-loader-error"
                      role="alert"
                    >
                      <span>
                        Kursdaten konnten nicht geladen werden
                        {selectedFeed.lastError
                          ? `: ${selectedFeed.lastError}`
                          : "."}
                      </span>
                      <button
                        type="button"
                        className="market-inline-link"
                        onClick={() => {
                          if (ws && selected) {
                            void ws.chart
                              .setMarket({ symbol: velaSymbol(selected) })
                              .catch(() => undefined);
                          }
                        }}
                      >
                        Erneut versuchen
                      </button>
                    </div>
                  )}
                  {activeHistory?.loading && (
                    <div
                      className="market-chart-loader market-chart-loader-history"
                      role="status"
                    >
                      <span
                        className="market-loader-line"
                        aria-hidden="true"
                      />
                      <span>
                        {activeHistory.status
                          ? `Historie wird nachgeladen · ${activeHistory.status.barCount} Bars${
                              activeHistory.status.earliestBar
                                ? ` ab ${historyDate(activeHistory.status.earliestBar)}`
                                : ""
                            }`
                          : "Verfügbare Historie wird geprüft …"}
                      </span>
                    </div>
                  )}
                  {activeHistory?.error && (
                    <div
                      className="market-chart-loader market-chart-loader-error"
                      role="alert"
                    >
                      <span>{activeHistory.error}</span>
                      <button
                        type="button"
                        className="market-inline-link"
                        disabled={
                          activeHistory.retryAt !== null &&
                          Date.now() < activeHistory.retryAt
                        }
                        onClick={() => setHistoryNonce((value) => value + 1)}
                      >
                        Erneut versuchen
                      </button>
                    </div>
                  )}
                  {activeHistory?.status &&
                    activeHistory.status.historyComplete &&
                    activeHistory.status.stale &&
                    !activeHistory.loading && (
                      <div
                        className="market-chart-loader market-chart-loader-stale"
                        role="status"
                      >
                        Zwischengespeicherter Stand ·{" "}
                        {activeHistory.status.freshness.lastSuccessAt
                          ? `Abruf ${formatTime(
                              activeHistory.status.freshness.lastSuccessAt,
                              p.zone,
                              p.locale,
                            )}`
                          : "Abrufzeit unbekannt"}
                      </div>
                    )}
                  {seriesWarning && (
                    <div
                      className="market-chart-loader market-chart-loader-warn"
                      role="status"
                      title={seriesWarning}
                    >
                      <AlertTriangle aria-hidden="true" />
                      <span>{seriesWarning}</span>
                    </div>
                  )}
                  {historyLimitHint && !activeHistory?.loading && (
                    <div
                      className="market-chart-loader market-chart-loader-warn"
                      role="status"
                    >
                      <span>{historyLimitHint}</span>
                    </div>
                  )}
                </div>
              )}
              {!selected && !explicitSymbol && p.watchlist.length === 0 && (
                <div className="market-chart-overlay">
                  <h2>Noch kein Instrument gewählt</h2>
                  <p className="market-muted">
                    Suche ein Symbol über die Symbolsuche oder nimm ein Instrument
                    in deine Watchlist auf.
                  </p>
                  <Button className="primary" onClick={() => openSearch("open")}>
                    <Search />
                    Symbol suchen
                  </Button>
                </div>
              )}
            </div>
          </div>

          <TradingPanel p={p} onOpenSymbol={openSymbol} go={go} />
        </div>

        <aside className="market-desk-side" aria-label="Watchlist und Werkzeuge">
          <div className="market-side-status" title={status.title}>
            <div className="market-status-row">
              <span className="market-status-heading">Arbeitsbereich</span>
              <span className="market-status-local">Lokal gespeichert</span>
              <span className="market-status-workspace">
                {p.market} · Desk 01
              </span>
            </div>
            <div className="market-status-row">
              <span
                className={`market-status-dot ${status.dot}`}
                aria-hidden="true"
              />
              <span className="market-status-text">{status.text}</span>
              <span className="market-status-source">
                <CheckCircle2 aria-hidden="true" /> {p.provider}
              </span>
            </div>
          </div>
          <div className="market-side-body">
            <div
              ref={watchPane}
              className="market-dock-watch"
              hidden={!watchVisible}
              onKeyDown={(event) => {
                if (event.key === "Escape" && dockTrigger.current?.dataset.watchlist)
                  togglePanel("watchlist");
              }}
            >
              <ChartSidebar
                p={p}
                selected={selected}
                onOpenSymbol={openSymbol}
                onOpenSearch={openSearch}
                onManage={() => setManageOpen(true)}
                commit={commit}
                go={go}
                showNotice={showNotice}
                feed={selectedFeed}
              />
            </div>
            {railPanel && (
              <ChartPanel
                key={railPanel}
                panel={railPanel}
                onClose={() => togglePanel("close")}
                onPanel={(panel) => togglePanel(panel ?? "close")}
                p={p}
                symbol={selected}
                interval={selectedTimeframe || "D"}
                controller={controller}
                commit={commit}
                go={go}
                showNotice={showNotice}
                onScreenshotStudio={handleScreenshot}
              />
            )}
            <nav className="market-tool-rail" aria-label="Werkzeuge">
              {railToolGroups.map((group) => (
                <div
                  key={group.label}
                  className="market-tool-group"
                  role="group"
                  aria-label={group.label}
                >
                  {group.tools.map((tool) => (
                    <Tool
                      key={tool.dock ?? tool.label}
                      label={tool.label}
                      data-watchlist={tool.dock === "watchlist" || undefined}
                      aria-pressed={tool.active}
                      disabled={tool.disabled}
                      onClick={(event) => {
                        if (tool.dock) {
                          dockTrigger.current = event.currentTarget;
                          togglePanel(tool.dock);
                        } else tool.onClick?.();
                      }}
                    >
                      {tool.icon}
                    </Tool>
                  ))}
                </div>
              ))}
            </nav>
          </div>
        </aside>

      </div>
      {manageOpen && (
        <Modal
          title="Watchlisten verwalten"
          close={() => setManageOpen(false)}
        >
          <WatchlistEditor
            p={p}
            commit={commit}
            activeSymbol={selected}
            onSelect={(item) => {
              setManageOpen(false);
              openSymbol(item);
            }}
            onOpenChart={(item) => {
              setManageOpen(false);
              openSymbol(item);
            }}
          />
        </Modal>
      )}

      <HostSearchModal controller={controller} p={p} />
      {searchOpen && (
        <Modal
          title={
            searchIntent === "add"
              ? "Symbol zur Watchlist hinzufügen"
              : "Symbolsuche"
          }
          close={() => {
            setSearchOpen(false);
            setSearchIntent("open");
          }}
        >
          <SymbolSearchPanel
            p={p}
            selectedSymbol={selected}
            onPick={(result) => void pickResult(result)}
          />
        </Modal>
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
      {notice && (
        <div className="toast market-toast" role="status">
          <span>{notice}</span>
          <Tool label="Meldung schließen" onClick={dismissNotice}>
            <X />
          </Tool>
        </div>
      )}
    </div>
  );
}
