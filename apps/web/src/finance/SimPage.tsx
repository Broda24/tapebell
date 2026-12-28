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
} from "./api";
import { EChart } from "./charts";
import {
  fmtClock,
  fmtMoney,
  fmtPrice,
  fmtQty,
  fmtQuoteTime,
  fmtSignedMoney,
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
  return <EChart option={option} height={300} label={label} />;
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
  }, [accountId]);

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
        `Kurse verarbeitet (${result.processed} Ereignis(se)): ${result.fills.length} neue(r) Fill(s).${used}${skipped}`,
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
        `Replay-Uhr: ${fmtClock(result.clock, p.locale, p.zone)} · ${result.processed} Bar(s) verarbeitet · ${result.fills.length} neue(r) Fill(s).`,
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
    return <FinLoading label="Konto und Simulation werden geladen …" />;
  if (state.error && !snapshot)
    return <FinErrorBox message={state.error} retry={state.reload} />;
  if (!snapshot || !account) return null;

  const openOrders = snapshot.orders.filter(
    (order) => order.state === "open" || order.state === "partial",
  );
  const lastVisible = visibleBars[visibleBars.length - 1] ?? null;

  return (
    <div className="fin-stack">
      <div className="fin-account-bar">
        <div className="fin-account-meta">
          <FinBadge tone={account.mode === "replay" ? "info" : "ok"}>
            {account.mode === "replay"
              ? "Replay-Konto (eigene Uhr)"
              : "Paper-Konto (Live-Kurse)"}
          </FinBadge>
          <span>
            {account.name} · {account.currency}
          </span>
          <small>
            Startkapital{" "}
            {fmtMoney(account.capital, account.currency, p.locale, p.privacy)} ·
            Gebühren {account.feeBps} bp · Slippage {account.slippageBps} bp ·
            Liquiditätsanteil {account.participationBps} bp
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

      <div className="fin-metrics">
        <div className="fin-metric">
          <span>Guthaben</span>
          <strong>
            {fmtMoney(snapshot.cash, account.currency, p.locale, p.privacy)}
          </strong>
          <small>Aus Fills abgeleitet (kein Doppelbuchen bei Neustart)</small>
        </div>
        <div className="fin-metric">
          <span>Realisierter Gewinn/Verlust</span>
          <strong>
            {fmtSignedMoney(
              snapshot.realizedPnl,
              account.currency,
              p.locale,
              p.privacy,
            )}
          </strong>
          <small>
            Average Cost inkl. Kaufgebühren, Verkaufsgebühren abgezogen
          </small>
        </div>
        <div className="fin-metric">
          <span>Offene Orders</span>
          <strong>{openOrders.length}</strong>
          <small>{snapshot.orders.length} Orders insgesamt</small>
        </div>
        <div className="fin-metric">
          <span>Fills im Journal</span>
          <strong>{snapshot.fills.length}</strong>
          <small>Idempotent je Order und Marktzeit</small>
        </div>
      </div>

      {account.mode === "paper" && (
        <Panel
          title="Live-Simulation (Paper)"
          action={
            <small>
              Nur aktuelle, unverzögerte Kurse; Slippage und Gebühren je Fill.
            </small>
          }
        >
          <div className="fin-sim-actions">
            <p className="fin-hint">
              Offene Market-, Limit-, Stop- und Bracket-Orders werden gegen
              aktuelle Kurse geprüft. Market-Orders werden beim Anlegen in D11
              sofort ausgeführt; offene Orders verarbeitet dieser Schritt mit
              echten Kursen des Marktdienstes, die die API serverseitig über die
              interne Marktroute (GET /api/market/quote) für die betroffenen
              Symbole lädt. Verzögerte, veraltete oder fehlende Kurse werden je
              Symbol ausgewiesen und nicht ausgeführt. Jede Marktzeit wird je
              Konto nur einmal verarbeitet (idempotent).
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
                  : `Offene Orders mit Kursen verarbeiten (${openOrders.length})`}
              </Button>
              <Button
                onClick={() => void loadPositionQuotes()}
                disabled={quotesBusy || snapshot.positions.length === 0}
              >
                <RefreshCw />
                {quotesBusy ? "Kurse werden geladen …" : "Positionskurse laden"}
              </Button>
              <Button onClick={() => go("D11", symbol, { accountId })}>
                Order in D11 prüfen
              </Button>
            </div>
            {quoteIssues.length > 0 && (
              <FinNotice tone="warn">
                Kurse nicht für alle Positionen verfügbar:{" "}
                {quoteIssues.join(" · ")}
              </FinNotice>
            )}
            {snapshot.positions.length > 0 &&
              Object.keys(positionQuotes).length > 0 && (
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
                            <td>{fmtQty(pos.quantity, p.locale, p.privacy)}</td>
                            <td>
                              {fmtPrice(quote.price, p.locale)} {quote.currency}{" "}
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
                  <small className="fin-hint">
                    Indikativ mit zuletzt geladenen Kursen; keine Ausführung und
                    keine Buchung durch diese Anzeige. Delayed Kennzeichnung
                    beachten.
                  </small>
                </div>
              )}
          </div>
        </Panel>
      )}

      {account.mode === "replay" && (
        <Panel
          title="Replay-Steuerung (eigene Uhr, getrennt vom Paper-Konto)"
          action={
            <small>
              Es werden nur Bars bis zur Replay-Uhrzeit angezeigt und
              verarbeitet.
            </small>
          }
        >
          <div className="fin-sim-actions">
            <p className="fin-hint">
              Replay nutzt historische Bars aus dem Marktdienst (GET
              /api/market/bars) und eine eigene Uhr in PostgreSQL.
              Bar-Zeitstempel sind Öffnungszeiten: Eine Bar gilt erst als
              geschlossen, wenn Öffnungszeit + Bardauer ≤ Replay-Uhr (Minuten
              exakt; D/W/M ohne Börsenkalender konservativ 24 h / 7 d / 31 d).
              „Nächster Bar“ rückt die Uhr auf die Schlusszeit der nächsten Bar
              vor; offene Bars werden weder angezeigt noch verarbeitet und von
              der API abgewiesen. Orders werden in D11 mit dem Replay-Konto
              angelegt und handeln nur in Bars, die nach dem Orderzeitpunkt
              öffneten. Teilfüllungen entstehen durch den Liquiditätsanteil
              (Anteil × Bar-Volumen). Das normale Paper-Konto bleibt unberührt.
              Bei einem Bar, der Take-Profit und Stop-Loss gleichzeitig berührt,
              wird konservativ zuerst der Stop-Loss ausgeführt.
            </p>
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
              <Button onClick={state.reload} disabled={state.loading}>
                Konto neu laden
              </Button>
            </div>
            {seriesError && <FinNotice tone="danger">{seriesError}</FinNotice>}
            {series && (
              <>
                <div className="fin-summary-strip">
                  <FinBadge tone="info">
                    {replaySymbol} · {intervalLabel(seriesInterval)}
                  </FinBadge>
                  <FinBadge tone="ok">Feed {series.feed}</FinBadge>
                  <FinBadge tone="ok">Währung {series.currency}</FinBadge>
                  <FinBadge tone={series.delayed ? "warn" : "muted"}>
                    {series.delayed ? "Historisch/verzögert" : "Unverzögert"}
                  </FinBadge>
                  <small>
                    {visibleBars.length} geschlossene(r) Bar(s) bis zur
                    Replay-Uhrzeit sichtbar
                    {lastVisible
                      ? ` · letzter sichtbarer Schluss ${fmtPrice(lastVisible.close, p.locale)}`
                      : ""}
                  </small>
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
                    Order in D11 prüfen
                  </Button>
                  {replayEnded && (
                    <FinBadge tone="muted">Replay-Endzeit erreicht</FinBadge>
                  )}
                </div>
                {visibleBars.length > 0 ? (
                  <ReplayChart
                    bars={visibleBars}
                    interval={seriesInterval}
                    locale={p.locale}
                    zone={p.zone}
                    label={`Replay-Kerzenchart ${replaySymbol} bis zur Replay-Uhrzeit`}
                  />
                ) : (
                  <FinEmpty>
                    Noch keine geschlossenen Bars bis zur Replay-Uhrzeit
                    sichtbar. Bars laden und mit „Nächster Bar“ die Replay-Uhr
                    auf die Schlusszeit der nächsten Bar vorrücken.
                  </FinEmpty>
                )}
                <small className="fin-hint">
                  Angezeigt und verarbeitet werden ausschließlich geschlossene
                  Bars mit Öffnungszeit + Bardauer ≤ Replay-Uhr. Offene oder
                  zukünftige Bars weist die API ab; Orders handeln nur in Bars,
                  die nach dem Orderzeitpunkt öffneten.
                </small>
              </>
            )}
          </div>
        </Panel>
      )}

      <Panel title="Offene Orders">
        <OpenOrdersTable
          snapshot={snapshot}
          locale={p.locale}
          zone={p.zone}
          busyId={busyOrderId}
          onCancel={cancel}
        />
      </Panel>

      <Panel title="Positionen">
        <PositionsTable
          snapshot={snapshot}
          locale={p.locale}
          privacy={p.privacy}
        />
      </Panel>

      <Panel title="Journal (Fills)">
        <FillsTable
          snapshot={snapshot}
          locale={p.locale}
          zone={p.zone}
          privacy={p.privacy}
        />
      </Panel>

      <Panel title="Orderhistorie">
        <OrderHistoryTable
          snapshot={snapshot}
          locale={p.locale}
          zone={p.zone}
        />
      </Panel>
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

  return (
    <div className="fin">
      <FinPageHead
        title="Paper Trading & Simulation"
        subtitle="D14 · Interne Paper-Engine mit Market, Limit, Stop, Bracket, Teilfüllungen, Gebühren, Slippage und getrenntem Replay. Ausschließlich Simulation – keine Verbindung zu einem Broker."
      >
        <Button onClick={accountsState.reload} disabled={accountsState.loading}>
          <RefreshCw />
          Konten neu laden
        </Button>
        <Button onClick={() => setCreating((value) => !value)}>
          {creating ? "Formular schließen" : "Konto anlegen"}
        </Button>
        <Button onClick={() => go("D10")}>Paper-Orders (D10)</Button>
        <Button
          className="primary"
          onClick={() =>
            go("D11", symbol, {
              accountId: selected,
              interval: simulation?.interval,
            })
          }
        >
          Order prüfen (D11)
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
        <FinLoading label="Paper-Konten werden geladen …" />
      )}

      {accountsState.data && accounts.length === 0 && !creating && (
        <FinEmpty>
          <p>
            Noch kein Paper- oder Replay-Konto vorhanden. Lege ein Paper-Konto
            für die Live-Simulation mit aktuellen Kursen oder ein Replay-Konto
            mit eigener Uhr und historischen Bars an. Beide Konten sind
            getrennt.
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
                : "Paper-Konto: Ausführung mit aktuellen, unverzögerten Kursen."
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
