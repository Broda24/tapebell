import { useEffect, useMemo, useRef, useState } from "react";
import { Decimal } from "decimal.js";
import { Pause, Play, RefreshCw, SkipForward, StepForward } from "lucide-react";
import { Button, Field, Panel } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import { AccountCreator, AccountSelect } from "./accounts";
import {
  bars,
  fin,
  loadQuote,
  type AccountSettings,
  type AccountSnapshot,
  type AdvanceResult,
  type OrderView,
  type ProcessResult,
  type Quote,
  type Series,
  TICKET_DRAFT_KEY,
} from "./api";
import { EChart } from "./charts";
import {
  fmtClock,
  fmtDecimal,
  fmtMoney,
  fmtPrice,
  fmtQty,
  fmtQuoteTime,
  fmtSignedMoney,
  parseLocalDecimal,
} from "./format";
import { useLoad } from "./hooks";
import {
  FillsTable,
  OpenOrdersTable,
  OrderHistoryTable,
  PositionsTable,
} from "./paperUi";
import {
  FinBadge,
  FinEmpty,
  FinError as FinErrorBox,
  FinLoading,
  FinNotice,
  FinPageHead,
  FinTabs,
} from "./ui";

interface BarPoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const intervals = ["1", "5", "15", "30", "60", "240", "D", "W", "M"] as const;
const SYMBOL_RE = /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/;
const DAY_MS = 86_400_000;

/**
 * Bardauer laut Replay-Vertrag: Minuten 1–1440 exakt; D/W/M ohne Börsenkalender
 * konservativ 24 h / 7 d / 31 d. Bar-Zeitstempel ist die Öffnungszeit; eine Bar
 * ist erst geschlossen, wenn time + Dauer ≤ Replay-Uhrzeit.
 */
function intervalDurationMs(interval: string): number {
  if (interval === "D") return DAY_MS;
  if (interval === "W") return 7 * DAY_MS;
  if (interval === "M") return 31 * DAY_MS;
  const minutes = Number(interval);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : DAY_MS;
}

function barCloseMs(bar: { time: number }, interval: string): number {
  return bar.time + intervalDurationMs(interval);
}

function intervalLabel(interval: string): string {
  if (interval === "D") return "1 Tag";
  if (interval === "W") return "1 Woche";
  if (interval === "M") return "1 Monat (31 Tage konservativ)";
  return `${interval} Minuten`;
}

function chartLabel(
  timeMs: number,
  interval: string,
  locale: string,
  zone: string,
): string {
  const date = new Date(timeMs);
  if (interval === "D" || interval === "W" || interval === "M") {
    return new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
    }).format(date);
  }
  return new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function ReplayChart({
  bars: visible,
  interval,
  locale,
  zone,
  label,
}: {
  bars: BarPoint[];
  interval: string;
  locale: string;
  zone: string;
  label: string;
}) {
  const option = useMemo(() => {
    const labels = visible.map((bar) =>
      chartLabel(bar.time, interval, locale, zone),
    );
    const values = visible.map((bar) => [
      bar.open,
      bar.close,
      bar.low,
      bar.high,
    ]);
    return {
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 58, right: 16, top: 16, bottom: 30 },
      tooltip: {
        trigger: "axis",
        backgroundColor: "#1c1d20",
        borderColor: "#34353b",
        textStyle: { color: "#f0f1f4", fontSize: 12 },
      },
      xAxis: {
        type: "category",
        data: labels,
        boundaryGap: true,
        axisLabel: { color: "#a1a3ad", fontSize: 10, hideOverlap: true },
        axisLine: { lineStyle: { color: "#2a2b30" } },
      },
      yAxis: {
        scale: true,
        axisLabel: { color: "#a1a3ad", fontSize: 10 },
        splitLine: { lineStyle: { color: "#2a2b30" } },
      },
      series: [
        {
          type: "candlestick",
          name: "Replay-Bars bis Uhrzeit",
          data: values,
          itemStyle: {
            color: "#65dabc",
            color0: "#ff909c",
            borderColor: "#65dabc",
            borderColor0: "#ff909c",
          },
        },
      ],
    };
  }, [visible, interval, locale, zone]);
  return <EChart option={option} height={320} label={label} />;
}

function AccountSimulation({
  accountId,
  symbol,
  simulation,
  p,
  go,
}: {
  accountId: string;
  symbol: string;
  simulation?: FeatureProps["simulation"];
  p: FeatureProps["p"];
  go: FeatureProps["go"];
}) {
  const state = useLoad(
    (signal) =>
      fin<AccountSnapshot>(
        `paper/accounts/${encodeURIComponent(accountId)}`,
        undefined,
        signal,
      ),
    [accountId],
  );
  const snapshot = state.data;
  const account = snapshot?.account ?? null;

  const [busyAction, setBusyAction] = useState(false);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyOrderId, setBusyOrderId] = useState("");

  // Paper: indikative Positionsbewertung mit echten Kursen (nur Paper-Konten).
  const [positionQuotes, setPositionQuotes] = useState<Record<string, Quote>>(
    {},
  );
  const [quoteIssues, setQuoteIssues] = useState<string[]>([]);
  const [quotesBusy, setQuotesBusy] = useState(false);

  // Replay-Zustand
  const [replayInput, setReplayInput] = useState(
    (symbol || p.watchlist[0] || "").toUpperCase(),
  );
  const [replaySymbol, setReplaySymbol] = useState("");
  const [interval, setInterval] = useState<string>(simulation?.interval ?? "5");
  const [series, setSeries] = useState<Series | null>(null);
  const [seriesInterval, setSeriesInterval] = useState<string>("5");
  const [seriesBusy, setSeriesBusy] = useState(false);
  const [seriesError, setSeriesError] = useState("");
  const [stepping, setStepping] = useState(false);
  const [playing, setPlaying] = useState(false);
  const steppingRef = useRef(false);
  const [chartSymbol, setChartSymbol] = useState(
    (symbol || p.watchlist[0] || "").toUpperCase(),
  );
  const [chartInterval, setChartInterval] = useState("5");
  const [chartSeries, setChartSeries] = useState<Series | null>(null);
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError] = useState("");
  const [orderTab, setOrderTab] = useState<"orders" | "journal" | "history">(
    "orders",
  );
  const [ticketSide, setTicketSide] = useState<"buy" | "sell">("buy");
  const [ticketType, setTicketType] = useState<"market" | "limit" | "stop">(
    "market",
  );
  const [ticketQty, setTicketQty] = useState("");
  const [ticketLimit, setTicketLimit] = useState("");
  const [ticketStop, setTicketStop] = useState("");
  const [ticketTif, setTicketTif] = useState<"gtc" | "day">("gtc");
  const [ticketError, setTicketError] = useState("");
  const accountMode = account?.mode ?? null;

  const clock = account?.clock ?? null;
  const replayEnd = account?.replayEnd ?? null;
  const replayEnded =
    replayEnd !== null && clock !== null && clock >= replayEnd;

  // Nur geschlossene Bars (Öffnungszeit + Bardauer ≤ Replay-Uhr) sind sichtbar.
  const visibleBars = useMemo<BarPoint[]>(() => {
    if (!series || clock === null) return [];
    return series.bars.filter(
      (bar) => barCloseMs(bar, seriesInterval) <= clock,
    );
  }, [series, seriesInterval, clock]);

  // Nächste Bar, die durch Vorrücken der Uhr auf ihre Schlusszeit geschlossen wird.
  const nextBar = useMemo(() => {
    if (!series || clock === null) return null;
    return (
      series.bars.find((bar) => {
        const close = barCloseMs(bar, seriesInterval);
        return close > clock && (replayEnd === null || close <= replayEnd);
      }) ?? null
    );
  }, [series, seriesInterval, clock, replayEnd]);

  useEffect(() => {
    if (playing && (nextBar === null || replayEnded)) setPlaying(false);
  }, [playing, nextBar, replayEnded]);

  useEffect(() => {
    if (!playing || !nextBar || stepping) return;
    const timer = setTimeout(() => {
      void stepReplay(barCloseMs(nextBar, seriesInterval));
    }, 1500);
    return () => clearTimeout(timer);
  }, [playing, nextBar, stepping, seriesInterval]);

  useEffect(() => {
    setPositionQuotes({});
    setQuoteIssues([]);
    setNotice("");
    setActionError("");
    setSeries(null);
    setReplaySymbol("");
    setPlaying(false);
    setStepping(false);
    setTicketError("");
  }, [accountId]);

  useEffect(() => {
    if (accountMode !== "paper") {
      setChartSeries(null);
      setChartError("");
      setChartLoading(false);
      return;
    }
    const clean = chartSymbol.trim().toUpperCase();
    if (!SYMBOL_RE.test(clean)) {
      setChartSeries(null);
      setChartError("Symbol ungültig.");
      setChartLoading(false);
      return;
    }
    const controller = new AbortController();
    setChartLoading(true);
    setChartError("");
    bars(clean, chartInterval, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setChartSeries(result);
        if (!result.bars.length)
          setChartError("Der Marktdienst lieferte keine Bars.");
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setChartSeries(null);
        setChartError(
          cause instanceof Error
            ? cause.message
            : "Chartdaten nicht verfügbar.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setChartLoading(false);
      });
    return () => controller.abort();
  }, [accountMode, chartInterval, chartSymbol]);

  function openTicket() {
    if (!account) return;
    setTicketError("");
    const symbolForOrder =
      account.mode === "replay"
        ? (replaySymbol || replayInput).trim().toUpperCase()
        : chartSymbol.trim().toUpperCase();
    if (!SYMBOL_RE.test(symbolForOrder)) {
      setTicketError("Symbol ungültig.");
      return;
    }
    const quantity = parseLocalDecimal(ticketQty, "quantity");
    if (!quantity || quantity.startsWith("-") || quantity === "0") {
      setTicketError("Stückzahl muss eine positive Dezimalzahl sein.");
      return;
    }
    const draft: Record<string, unknown> = {
      symbol: symbolForOrder,
      side: ticketSide,
      type: ticketType,
      quantity,
      timeInForce: ticketTif,
    };
    if (ticketType === "limit") {
      const limit = parseLocalDecimal(ticketLimit, "price");
      if (!limit || limit.startsWith("-") || limit === "0") {
        setTicketError("Limitpreis muss eine positive Dezimalzahl sein.");
        return;
      }
      draft.limitPrice = limit;
    }
    if (ticketType === "stop") {
      const stop = parseLocalDecimal(ticketStop, "price");
      if (!stop || stop.startsWith("-") || stop === "0") {
        setTicketError("Stopppreis muss eine positive Dezimalzahl sein.");
        return;
      }
      draft.stopPrice = stop;
    }
    try {
      sessionStorage.setItem(TICKET_DRAFT_KEY, JSON.stringify(draft));
    } catch {
      setTicketError(
        "Ticket konnte nicht an die Orderprüfung übergeben werden.",
      );
      return;
    }
    go("D11", symbolForOrder, {
      accountId,
      interval:
        account.mode === "replay"
          ? series
            ? seriesInterval
            : interval
          : chartInterval,
    });
  }

  async function cancel(order: OrderView) {
    if (
      !confirm(
        `Order ${order.id} (${order.symbol}) im Paper-Konto stornieren? Offene Bracket-Kinder werden ebenfalls storniert.`,
      )
    )
      return;
    setBusyOrderId(order.id);
    setActionError("");
    setNotice("");
    try {
      const result = await fin<{
        snapshot: AccountSnapshot;
        cancelledChildren: number;
      }>(`paper/orders/${encodeURIComponent(order.id)}/cancel`, { accountId });
      state.update(result.snapshot);
      setNotice(
        result.cancelledChildren > 0
          ? `Order storniert; ${result.cancelledChildren} Bracket-Order(s) ebenfalls storniert.`
          : "Order storniert.",
      );
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "Stornierung fehlgeschlagen.",
      );
    } finally {
      setBusyOrderId("");
    }
  }

  async function loadPositionQuotes() {
    if (!snapshot || snapshot.account.mode !== "paper") return;
    const symbols = snapshot.positions.map((pos) => pos.symbol);
    if (!symbols.length) {
      setQuoteIssues(["Keine offenen Positionen für eine Kursabfrage."]);
      return;
    }
    setQuotesBusy(true);
    setQuoteIssues([]);
    const loaded: Record<string, Quote> = {};
    const issues: string[] = [];
    for (const symbol of symbols) {
      try {
        loaded[symbol] = await loadQuote(symbol);
      } catch (cause) {
        issues.push(
          `${symbol}: ${cause instanceof Error ? cause.message : "Kurs nicht verfügbar"}`,
        );
      }
    }
    setPositionQuotes(loaded);
    setQuoteIssues(issues);
    setQuotesBusy(false);
  }

  async function processOpenOrders() {
    if (!snapshot || snapshot.account.mode !== "paper") return;
    const open = snapshot.orders.filter(
      (order) => order.state === "open" || order.state === "partial",
    );
    if (!open.length) {
      setActionError("Keine offenen Orders zum Verarbeiten.");
      return;
    }
    setBusyAction(true);
    setNotice("");
    setActionError("");
    try {
      // Die API lädt fehlende Kurse serverseitig über die interne Marktroute
      // (GET /api/market/quote) und lehnt verzögerte/veraltete Kurse ab.
      const result = await fin<ProcessResult>("paper/process", { accountId });
      state.update(result.snapshot);
      const used =
        result.quotesUsed && result.quotesUsed.length
          ? ` Verwendete Kurse: ${result.quotesUsed
              .map((quote) => `${quote.symbol} (${quote.feed})`)
              .join(", ")}.`
          : "";
      const skipped =
        result.skipped && result.skipped.length
          ? ` Nicht verarbeitet: ${result.skipped
              .map((item) => `${item.symbol}: ${item.reason}`)
              .join(" · ")}`
          : "";
      setNotice(
        `Kurse verarbeitet (${result.processed} Ereignis(se)): ${result.fills.length} neue Ausführung(en).${used}${skipped}`,
      );
    } catch (cause) {
      setActionError(
        cause instanceof Error
          ? cause.message
          : "Verarbeitung fehlgeschlagen. Es wurde keine Order ausgeführt.",
      );
    } finally {
      setBusyAction(false);
    }
  }

  async function loadReplaySeries() {
    const symbol = replayInput.trim().toUpperCase();
    setSeriesError("");
    setNotice("");
    if (!SYMBOL_RE.test(symbol)) {
      setSeriesError("Bitte ein gültiges Symbol eingeben.");
      return;
    }
    setSeriesBusy(true);
    setPlaying(false);
    try {
      const result = await bars(symbol, interval);
      if (
        result.symbol !== symbol ||
        !Array.isArray(result.bars) ||
        result.bars.length === 0
      ) {
        setSeries(null);
        setSeriesError(
          "Der Marktdienst liefert für dieses Symbol/Intervall keine Bars.",
        );
        return;
      }
      setSeries(result);
      setSeriesInterval(interval);
      setReplaySymbol(symbol);
      setNotice(
        `Replay-Bars geladen: ${result.feed}, ${result.currency}${result.delayed ? " (verzögert)" : ""}. Sichtbar sind ausschließlich geschlossene Bars bis zur Replay-Uhrzeit (Öffnungszeit + Bardauer ≤ Uhr).`,
      );
    } catch (cause) {
      setSeries(null);
      setSeriesError(
        cause instanceof Error
          ? cause.message
          : "Replay-Bars konnten nicht geladen werden.",
      );
    } finally {
      setSeriesBusy(false);
    }
  }

  async function stepReplay(nextTime: number) {
    if (!series || clock === null || steppingRef.current) return;
    if (replayEnd !== null && nextTime > replayEnd) {
      setPlaying(false);
      return;
    }
    steppingRef.current = true;
    setStepping(true);
    setActionError("");
    setNotice("");
    try {
      // Nur Bars, die bis zur neuen Uhrzeit geschlossen sind (Schlusszeit ≤ nextTime).
      const windowBars = series.bars.filter((bar) => {
        const close = barCloseMs(bar, seriesInterval);
        return close > clock && close <= nextTime;
      });
      if (!windowBars.length) {
        setPlaying(false);
        setActionError(
          "Kein neuer geschlossener Bar bis zur gewählten Replay-Zeit verfügbar.",
        );
        return;
      }
      const result = await fin<AdvanceResult>("paper/replay", {
        accountId,
        clock: nextTime,
        series: [
          {
            symbol: series.symbol,
            feed: series.feed,
            currency: series.currency,
            delayed: series.delayed,
            interval: seriesInterval,
            bars: windowBars,
          },
        ],
      });
      state.update(result.snapshot);
      setNotice(
        `Replay-Uhr: ${fmtClock(result.clock, p.locale, p.zone)} · ${result.processed} Bar(s) verarbeitet · ${result.fills.length} neue Ausführung(en).`,
      );
    } catch (cause) {
      setPlaying(false);
      setActionError(
        cause instanceof Error
          ? cause.message
          : "Replay-Schritt fehlgeschlagen.",
      );
    } finally {
      steppingRef.current = false;
      setStepping(false);
    }
  }

  if (state.loading && !snapshot)
    return <FinLoading label="Konto und Marktdaten werden geladen …" />;
  if (state.error && !snapshot)
    return <FinErrorBox message={state.error} retry={state.reload} />;
  if (!snapshot || !account) return null;

  const openOrders = snapshot.orders.filter(
    (order) => order.state === "open" || order.state === "partial",
  );
  const lastVisible = visibleBars[visibleBars.length - 1] ?? null;

  return (
    <div className="fin-stack">
      <div className="fin-account-bar fin-account-bar-compact">
        <div className="fin-account-meta">
          <FinBadge tone={account.mode === "replay" ? "info" : "ok"}>
            {account.mode === "replay"
              ? "Replay-Konto (eigene Uhr)"
              : "Paper-Konto (interne Simulation)"}
          </FinBadge>
          <span>
            {account.name} · {account.currency}
          </span>
          <small>
            Startkapital{" "}
            {fmtMoney(account.capital, account.currency, p.locale, p.privacy)} ·
            Gebühren {fmtDecimal(account.feeBps, p.locale, 0, 2)} bp · Slippage{" "}
            {fmtDecimal(account.slippageBps, p.locale, 0, 2)} bp · Liquidität{" "}
            {fmtDecimal(account.participationBps, p.locale, 0, 2)} bp
          </small>
          {account.mode === "replay" && account.clock !== null && (
            <small>
              Replay-Uhr: {fmtClock(account.clock, p.locale, p.zone)}
              {account.replayEnd !== null
                ? ` · Ende ${fmtClock(account.replayEnd, p.locale, p.zone)}`
                : ""}
            </small>
          )}
        </div>
        <Button onClick={state.reload} disabled={state.loading}>
          <RefreshCw />
          {state.loading ? "Lädt …" : "Neu laden"}
        </Button>
      </div>

      {state.error && (
        <FinErrorBox message={state.error} retry={state.reload} />
      )}
      {actionError && <FinNotice tone="danger">{actionError}</FinNotice>}
      {notice && <FinNotice tone="info">{notice}</FinNotice>}

      <div className="fin-metrics fin-kpi-row">
        <div className="fin-metric">
          <span>Guthaben</span>
          <strong>
            {fmtMoney(snapshot.cash, account.currency, p.locale, p.privacy)}
          </strong>
          <small>Aus Ausführungen abgeleitet</small>
        </div>
        <div className="fin-metric">
          <span>Realisiert</span>
          <strong>
            {fmtSignedMoney(
              snapshot.realizedPnl,
              account.currency,
              p.locale,
              p.privacy,
            )}
          </strong>
          <small>Average Cost inkl. Gebühren</small>
        </div>
        <div className="fin-metric">
          <span>Offene Orders</span>
          <strong>{openOrders.length}</strong>
          <small>{snapshot.orders.length} Orders insgesamt</small>
        </div>
        <div className="fin-metric">
          <span>Ausführungen</span>
          <strong>{snapshot.fills.length}</strong>
          <small>inkl. Teilausführungen · idempotent je Order und Marktzeit</small>
        </div>
      </div>

      <div className="fin-sim-layout">
        <div className="fin-stack fin-sim-main">
          <Panel
            title={`Chart · ${account.mode === "replay" ? replaySymbol || replayInput || "—" : chartSymbol || "—"}`}
            action={
              account.mode === "paper" ? (
                <div className="fin-row fin-wrap fin-chart-controls">
                  <input
                    className="fin-inline-input"
                    list="sim-symbols"
                    value={chartSymbol}
                    onChange={(event) =>
                      setChartSymbol(event.target.value.trim().toUpperCase())
                    }
                    placeholder="Symbol"
                    aria-label="Chart-Symbol"
                  />
                  <datalist id="sim-symbols">
                    {[...new Set([symbol, ...p.watchlist].filter(Boolean))].map(
                      (entry) => (
                        <option key={entry} value={entry} />
                      ),
                    )}
                  </datalist>
                  <select
                    className="fin-inline-select"
                    value={chartInterval}
                    onChange={(event) => setChartInterval(event.target.value)}
                    aria-label="Chart-Intervall"
                  >
                    {intervals.map((item) => (
                      <option key={item} value={item}>
                        {intervalLabel(item)}
                      </option>
                    ))}
                  </select>
                  {chartSeries && (
                    <FinBadge tone={chartSeries.delayed ? "warn" : "ok"}>
                      {chartSeries.feed}
                      {chartSeries.delayed ? " · verzögert" : ""}
                    </FinBadge>
                  )}
                </div>
              ) : series ? (
                <FinBadge tone="info">
                  {visibleBars.length} geschlossene Bars sichtbar
                </FinBadge>
              ) : undefined
            }
          >
            <div className="fin-sim-chart-body">
              {account.mode === "paper" ? (
                <>
                  {chartLoading && !chartSeries && (
                    <FinLoading label="Chartdaten werden geladen …" />
                  )}
                  {chartError && (
                    <FinNotice tone="warn">
                      Chartdaten nicht verfügbar: {chartError}
                    </FinNotice>
                  )}
                  {chartSeries && chartSeries.bars.length > 0 ? (
                    <>
                      <ReplayChart
                        bars={chartSeries.bars}
                        interval={chartInterval}
                        locale={p.locale}
                        zone={p.zone}
                        label={`Kerzenchart ${chartSymbol} ${chartInterval}`}
                      />
                      <small className="fin-hint">
                        {chartSeries.bars.length} Bars · {chartSeries.currency}{" "}
                        · Marktdaten für Chart und Ticket-Symbol.
                      </small>
                    </>
                  ) : (
                    !chartLoading &&
                    !chartError && (
                      <FinEmpty>
                        Keine Bars für {chartSymbol || "dieses Symbol"} im
                        gewählten Intervall.
                      </FinEmpty>
                    )
                  )}
                </>
              ) : series ? (
                visibleBars.length > 0 ? (
                  <>
                    <ReplayChart
                      bars={visibleBars}
                      interval={seriesInterval}
                      locale={p.locale}
                      zone={p.zone}
                      label={`Replay-Kerzenchart ${replaySymbol} bis zur Replay-Uhrzeit`}
                    />
                    <small className="fin-hint">
                      {visibleBars.length} geschlossene Bars bis zur Replay-Uhr
                      · Feed {series.feed}
                      {lastVisible
                        ? ` · letzter Schluss ${fmtPrice(lastVisible.close, p.locale)}`
                        : ""}
                    </small>
                  </>
                ) : (
                  <FinEmpty>
                    Noch keine geschlossenen Bars bis zur Replay-Uhrzeit
                    sichtbar. Rechts Bars laden und „Nächster Bar“ verwenden.
                  </FinEmpty>
                )
              ) : (
                <FinEmpty>
                  Replay-Bars rechts laden, um den Chart bis zur Replay-Uhrzeit
                  anzuzeigen.
                </FinEmpty>
              )}
            </div>
          </Panel>

          <Panel
            title={`Positionen (${snapshot.positions.length})`}
            action={<small>Average Cost inkl. Kaufgebühren</small>}
          >
            <PositionsTable
              snapshot={snapshot}
              locale={p.locale}
              privacy={p.privacy}
            />
            {account.mode === "paper" && quoteIssues.length > 0 && (
              <div className="fin-inline-note">
                <FinNotice tone="warn">
                  Kurse nicht für alle Positionen verfügbar:{" "}
                  {quoteIssues.join(" · ")}
                </FinNotice>
              </div>
            )}
            {account.mode === "paper" &&
              snapshot.positions.length > 0 &&
              Object.keys(positionQuotes).length > 0 && (
                <div className="fin-valuation-block">
                  <h3 className="fin-depth-title">Indikative Bewertung</h3>
                  <div className="fin-table-wrap">
                    <table className="fin-table">
                      <thead>
                        <tr>
                          <th>Symbol</th>
                          <th>Stückzahl</th>
                          <th>Kurs</th>
                          <th>Kurszeit · Feed</th>
                          <th>Indikativer Marktwert</th>
                          <th>Unrealisiert (indikativ)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {snapshot.positions.map((pos) => {
                          const quote = positionQuotes[pos.symbol];
                          if (!quote) {
                            return (
                              <tr key={pos.symbol}>
                                <td>
                                  <strong>{pos.symbol}</strong>
                                </td>
                                <td>
                                  {fmtQty(pos.quantity, p.locale, p.privacy)}
                                </td>
                                <td colSpan={4}>
                                  <FinBadge tone="warn">
                                    Kurs nicht verfügbar
                                  </FinBadge>
                                </td>
                              </tr>
                            );
                          }
                          const qty = new Decimal(pos.quantity);
                          const marketValue = qty.mul(quote.price);
                          const unrealized = marketValue.minus(pos.costBasis);
                          return (
                            <tr key={pos.symbol}>
                              <td>
                                <strong>{pos.symbol}</strong>
                              </td>
                              <td>
                                {fmtQty(pos.quantity, p.locale, p.privacy)}
                              </td>
                              <td>
                                {fmtPrice(quote.price, p.locale)}{" "}
                                {quote.currency}{" "}
                                {quote.delayed && (
                                  <FinBadge tone="warn">Verzögert</FinBadge>
                                )}
                              </td>
                              <td>
                                {fmtQuoteTime(quote.time, p.locale, p.zone)} ·{" "}
                                {quote.feed}
                              </td>
                              <td>
                                {fmtMoney(
                                  marketValue.toFixed(2),
                                  account.currency,
                                  p.locale,
                                  p.privacy,
                                )}
                              </td>
                              <td>
                                {fmtSignedMoney(
                                  unrealized.toFixed(2),
                                  account.currency,
                                  p.locale,
                                  p.privacy,
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <small className="fin-hint">
                    Indikativ; keine Ausführung und keine Buchung durch diese
                    Anzeige. Delayed Kennzeichnung beachten.
                  </small>
                </div>
              )}
          </Panel>

          <Panel
            title="Orders & Journal"
            action={
              <FinTabs
                label="Kontodetails"
                active={orderTab}
                onChange={setOrderTab}
                items={[
                  {
                    id: "orders",
                    label: `Offene Orders (${openOrders.length})`,
                  },
                  {
                    id: "journal",
                    label: `Journal (${snapshot.fills.length})`,
                  },
                  { id: "history", label: "Orderhistorie" },
                ]}
              />
            }
          >
            {orderTab === "orders" && (
              <OpenOrdersTable
                snapshot={snapshot}
                locale={p.locale}
                zone={p.zone}
                busyId={busyOrderId}
                onCancel={cancel}
              />
            )}
            {orderTab === "journal" && (
              <FillsTable
                snapshot={snapshot}
                locale={p.locale}
                zone={p.zone}
                privacy={p.privacy}
              />
            )}
            {orderTab === "history" && (
              <OrderHistoryTable
                snapshot={snapshot}
                locale={p.locale}
                zone={p.zone}
              />
            )}
          </Panel>
        </div>

        <aside className="fin-stack fin-sim-side">
          <Panel
            title="Ticket"

          >
            <div className="fin-ticket-panel">
              {account.mode === "paper" ? (
                <Field label="Symbol">
                  <input
                    list="sim-symbols"
                    value={chartSymbol}
                    onChange={(event) =>
                      setChartSymbol(event.target.value.trim().toUpperCase())
                    }
                    placeholder="z. B. AAPL"
                  />
                </Field>
              ) : (
                <div className="fin-ticket-symbol">
                  <span>Symbol (Replay)</span>
                  <strong>{replaySymbol || replayInput || "—"}</strong>
                </div>
              )}
              <div className="fin-grid fin-grid-2">
                <Field label="Seite">
                  <select
                    value={ticketSide}
                    onChange={(event) =>
                      setTicketSide(event.target.value as "buy" | "sell")
                    }
                  >
                    <option value="buy">Kauf</option>
                    <option value="sell">Verkauf</option>
                  </select>
                </Field>
                <Field label="Ordertyp">
                  <select
                    value={ticketType}
                    onChange={(event) =>
                      setTicketType(
                        event.target.value as "market" | "limit" | "stop",
                      )
                    }
                  >
                    <option value="market">Market</option>
                    <option value="limit">Limit</option>
                    <option value="stop">Stop</option>
                  </select>
                </Field>
                <Field label="Stückzahl">
                  <input
                    inputMode="decimal"
                    value={ticketQty}
                    placeholder="z. B. 10"
                    onChange={(event) => setTicketQty(event.target.value)}
                  />
                </Field>
                <Field label="Gültigkeit">
                  <select
                    value={ticketTif}
                    onChange={(event) =>
                      setTicketTif(event.target.value as "gtc" | "day")
                    }
                  >
                    <option value="gtc">GTC (bis Storno)</option>
                    <option value="day">Tag (bis 00:00 UTC)</option>
                  </select>
                </Field>
                {ticketType === "limit" && (
                  <Field label="Limitpreis">
                    <input
                      inputMode="decimal"
                      value={ticketLimit}
                      onChange={(event) => setTicketLimit(event.target.value)}
                    />
                  </Field>
                )}
                {ticketType === "stop" && (
                  <Field label="Stopppreis">
                    <input
                      inputMode="decimal"
                      value={ticketStop}
                      onChange={(event) => setTicketStop(event.target.value)}
                    />
                  </Field>
                )}
              </div>
              {ticketError && (
                <FinNotice tone="danger">{ticketError}</FinNotice>
              )}
              <Button className="primary" onClick={openTicket}>
                Weiter zur Orderprüfung
              </Button>
              <p className="fin-hint">
                Unverbindlich: Im nächsten Schritt folgen Kursprüfung, Kaufkraftprüfung und
                die ausdrückliche Orderbestätigung. Kein automatisches Absenden.
              </p>
            </div>
          </Panel>

          {account.mode === "paper" ? (
            <Panel
              title="Paper-Simulation (Live-Kurse)"
              action={<small>nur aktuelle, unverzögerte Kurse</small>}
            >
              <div className="fin-sim-actions fin-sim-actions-compact">
                <p className="fin-hint">
                  Interne Paper-Simulation ohne Broker-Anbindung: Es werden keine
                  echten Orders gesendet oder ausgeführt. Offene Market-, Limit-,
                  Stop- und Bracket-Orders werden gegen aktuelle Kurse geprüft;
                  verzögerte oder fehlende Kurse werden nicht ausgeführt.
                </p>
                <div className="fin-row fin-wrap">
                  <Button
                    className="primary"
                    onClick={() => void processOpenOrders()}
                    disabled={busyAction || openOrders.length === 0}
                  >
                    <StepForward />
                    {busyAction
                      ? "Kurse werden verarbeitet …"
                      : `Offene Orders verarbeiten (${openOrders.length})`}
                  </Button>
                  <Button
                    onClick={() => void loadPositionQuotes()}
                    disabled={quotesBusy || snapshot.positions.length === 0}
                  >
                    <RefreshCw />
                    {quotesBusy
                      ? "Kurse werden geladen …"
                      : "Positionskurse laden"}
                  </Button>
                </div>
              </div>
            </Panel>
          ) : (
            <Panel
              title="Replay-Steuerung"
              action={<small>nur geschlossene Bars bis zur Replay-Uhr</small>}
            >
              <div className="fin-sim-actions fin-sim-actions-compact">
                <div className="fin-row fin-wrap fin-replay-loader">
                  <Field label="Symbol">
                    <input
                      value={replayInput}
                      maxLength={31}
                      placeholder="z. B. AAPL"
                      onChange={(event) =>
                        setReplayInput(event.target.value.toUpperCase())
                      }
                    />
                  </Field>
                  <Field label="Intervall">
                    <select
                      value={interval}
                      onChange={(event) => setInterval(event.target.value)}
                    >
                      {intervals.map((item) => (
                        <option key={item} value={item}>
                          {intervalLabel(item)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Button
                    onClick={() => void loadReplaySeries()}
                    disabled={seriesBusy || stepping}
                  >
                    {seriesBusy ? "Bars werden geladen …" : "Replay-Bars laden"}
                  </Button>
                </div>
                {seriesError && (
                  <FinNotice tone="danger">{seriesError}</FinNotice>
                )}
                {series && (
                  <>
                    <div className="fin-summary-strip">
                      <FinBadge tone="info">
                        {replaySymbol} · {intervalLabel(seriesInterval)}
                      </FinBadge>
                      <FinBadge tone="ok">Feed {series.feed}</FinBadge>
                      <FinBadge tone="ok">Währung {series.currency}</FinBadge>
                      <FinBadge tone={series.delayed ? "warn" : "muted"}>
                        {series.delayed
                          ? "Historisch/verzögert"
                          : "Unverzögert"}
                      </FinBadge>
                    </div>
                    <div className="fin-row fin-wrap">
                      <Button
                        className="primary"
                        onClick={() =>
                          nextBar &&
                          void stepReplay(barCloseMs(nextBar, seriesInterval))
                        }
                        disabled={!nextBar || stepping || replayEnded}
                      >
                        <SkipForward />
                        {stepping ? "Bar wird verarbeitet …" : "Nächster Bar"}
                      </Button>
                      <Button
                        onClick={() => setPlaying((value) => !value)}
                        disabled={!nextBar || replayEnded}
                      >
                        {playing ? <Pause /> : <Play />}
                        {playing ? "Pause" : "Abspielen"}
                      </Button>
                      <Button
                        onClick={() =>
                          go("D11", replaySymbol || replayInput, {
                            accountId,
                            interval: series ? seriesInterval : interval,
                          })
                        }
                      >
                        Zur Orderprüfung
                      </Button>
                      {replayEnded && (
                        <FinBadge tone="muted">
                          Replay-Endzeit erreicht
                        </FinBadge>
                      )}
                    </div>
                    <small className="fin-hint">
                      Orders handeln nur in Bars, die nach dem Orderzeitpunkt
                      öffneten; Teilausführungen über den Liquiditätsanteil. Offene
                      oder zukünftige Bars weist die API ab.
                    </small>
                  </>
                )}
              </div>
            </Panel>
          )}
        </aside>
      </div>
    </div>
  );
}

export function SimPage({ p, go, symbol, simulation }: FeatureProps) {
  const accountsState = useLoad(
    (signal) =>
      fin<{ accounts: AccountSettings[] }>("paper/accounts", undefined, signal),
    [],
  );
  const accounts = accountsState.data?.accounts ?? [];
  const [selected, setSelected] = useState("");
  const [pending, setPending] = useState(simulation?.accountId ?? "");
  const [creating, setCreating] = useState(!!simulation?.start);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!accounts.length) {
      setSelected("");
      return;
    }
    if (pending && accounts.some((item) => item.id === pending)) {
      setSelected(pending);
      setPending("");
      return;
    }
    if (!accounts.some((item) => item.id === selected))
      setSelected(accounts[0].id);
  }, [accounts, selected, pending]);

  const current = accounts.find((item) => item.id === selected) ?? null;
  const hasAccounts = accounts.length > 0;

  return (
    <div className="fin">
      <FinPageHead
        title="Handel & Replay"
        subtitle="Interne Paper-Simulation ohne Broker mit Market, Limit, Stop, Bracket, Teilausführungen, Gebühren, Slippage und getrenntem Replay."
      >
        <Button onClick={accountsState.reload} disabled={accountsState.loading}>
          <RefreshCw />
          Konten neu laden
        </Button>
        {(hasAccounts || creating) && (
          <Button onClick={() => setCreating((value) => !value)}>
            {creating ? "Formular schließen" : "Konto anlegen"}
          </Button>
        )}
        <Button onClick={() => go("D10")}>Orders</Button>
        <Button
          className={hasAccounts ? "primary" : undefined}
          onClick={() =>
            go("D11", symbol, {
              accountId: selected,
              interval: simulation?.interval,
            })
          }
          disabled={accountsState.loading || !hasAccounts}
          title={
            accountsState.loading
              ? "Konten werden geladen …"
              : !hasAccounts
                ? "Zuerst ein Paper- oder Replay-Konto anlegen"
                : undefined
          }
        >
          Orderprüfung
        </Button>
      </FinPageHead>

      {accountsState.error && (
        <FinErrorBox
          message={accountsState.error}
          retry={accountsState.reload}
        />
      )}

      {creating && (
        <AccountCreator
          symbol={symbol}
          start={simulation?.start}
          defaultCapital={p.capital}
          defaultCurrency={p.currency}
          onCreated={(snapshot) => {
            setCreating(false);
            setNotice(`Konto „${snapshot.account.name}“ wurde angelegt.`);
            accountsState.reload();
            setPending(snapshot.account.id);
            setSelected(snapshot.account.id);
          }}
        />
      )}

      {notice && <FinNotice tone="ok">{notice}</FinNotice>}
      {accountsState.loading && !accountsState.data && (
        <FinLoading label="Konten werden geladen …" />
      )}

      {accountsState.data && accounts.length === 0 && !creating && (
        <FinEmpty title="Noch kein Paper- oder Replay-Konto">
          <p>
            Lege ein Paper-Konto für die interne Simulation mit aktuellen Kursen
            (ohne Broker) oder ein Replay-Konto mit eigener Uhr und historischen
            Bars an. Beide Konten sind getrennt.
          </p>
          <Button className="primary" onClick={() => setCreating(true)}>
            Konto anlegen
          </Button>
        </FinEmpty>
      )}

      {accounts.length > 0 && (
        <div className="fin-toolbar">
          <AccountSelect
            accounts={accounts}
            value={selected}
            onChange={(value) => {
              setSelected(value);
              setNotice("");
            }}
          />
          <small>
            {current
              ? current.mode === "replay"
                ? "Replay-Konto: eigene Uhr, keine Live-Kurse, keine Änderung am Paper-Konto."
                : "Paper-Konto: interne Simulation mit aktuellen, unverzögerten Kursen – kein Broker."
              : ""}
          </small>
        </div>
      )}

      {selected && (
        <AccountSimulation
          key={selected}
          accountId={selected}
          symbol={symbol}
          simulation={simulation}
          p={p}
          go={go}
        />
      )}
    </div>
  );
}
