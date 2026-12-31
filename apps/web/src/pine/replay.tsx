import { useCallback, useEffect, useRef, useState } from "react";
import {
  FastForward,
  Pause,
  Play,
  RotateCcw,
  Square,
  StepForward,
} from "lucide-react";
import { Vela, type ReplayState } from "@luxalgo/vela";
import type { PineWorkerEngine } from "@luxalgo/vela-pinets";
import { createVelaPineEngine } from "./velaWorker";
import { velaLocale } from "./pineLocale";
import { Button } from "@tapebell/ui";
import { bars as fetchBars, type FeatureProps } from "../feature";
import {
  VELA_VERSION,
  errorMessage,
  formatDateTime,
  formatNumber,
  formatPrice,
  intervalLabel,
  INTERVAL_OPTIONS,
  SYMBOL_PATTERN,
  type Bar,
} from "./types";

const REPLAY_SCRIPT = `//@version=6
indicator("EMA 20 (Replay)", overlay=true)
plot(ta.ema(close, 20), "EMA 20", color=color.orange, linewidth=2)
`;

interface SimFill {
  id: number;
  side: "buy" | "sell";
  time: number;
  price: number;
  qty: number;
  value: number;
  realized: number | null;
  note: string;
}

interface SimState {
  cash: number;
  position: number;
  avgPrice: number;
  realized: number;
  fills: SimFill[];
  lastPrice: number | null;
}

function cleanBars(raw: Bar[]): Bar[] {
  const byTime = new Map<number, Bar>();
  for (const bar of raw) {
    if (!bar || typeof bar !== "object") continue;
    const time = Number(bar.time);
    const open = Number(bar.open);
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    const volume = Number(bar.volume ?? 0);
    if (![time, open, high, low, close, volume].every(Number.isFinite))
      continue;
    if (time <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0) continue;
    byTime.set(time, { time, open, high, low, close, volume });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

const EMPTY_REPLAY: ReplayState = {
  active: false,
  playing: false,
  cursorTime: null,
  remaining: 0,
  nextTime: null,
  intervalMs: 1000,
};

export function PineReplay({ p, symbol: activeSymbol, go }: FeatureProps) {
  const [symbol, setSymbol] = useState(() =>
    (activeSymbol || p.watchlist[0] || "").toUpperCase(),
  );
  const [interval, setInterval] = useState("15");
  const [barsData, setBarsData] = useState<{
    bars: Bar[];
    fetchedAt: number;
    feed: string;
    currency: string;
    delayed: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [dataError, setDataError] = useState("");
  const [chartError, setChartError] = useState("");
  const [replay, setReplay] = useState<ReplayState>(EMPTY_REPLAY);
  const [startIndex, setStartIndex] = useState("0");
  const [speedMs, setSpeedMs] = useState("1000");
  const [startingCapital, setStartingCapital] = useState(String(p.capital));
  const [sim, setSim] = useState<SimState>(() => ({
    cash: p.capital,
    position: 0,
    avgPrice: 0,
    realized: 0,
    fills: [],
    lastPrice: null,
  }));
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [qty, setQty] = useState("10");
  const [orderMessage, setOrderMessage] = useState("");
  const [actionMessage, setActionMessage] = useState("");

  const canvasRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<Vela | null>(null);
  const engineRef = useRef<PineWorkerEngine | null>(null);
  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const fillIdRef = useRef(0);
  const validSymbol = SYMBOL_PATTERN.test(symbol);

  const fetchData = useCallback((nextSymbol: string, nextInterval: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setDataError("");
    setBarsData(null);
    void (async () => {
      try {
        const series = await fetchBars(
          nextSymbol,
          nextInterval,
          controller.signal,
        );
        if (controller.signal.aborted || !mountedRef.current) return;
        const cleaned = cleanBars(
          Array.isArray(series.bars) ? series.bars : [],
        );
        setBarsData({
          bars: cleaned,
          fetchedAt: Date.now(),
          feed: series.feed || "unbekannt",
          currency: series.currency || "—",
          delayed: Boolean(series.delayed),
        });
        if (cleaned.length > 1) {
          setStartIndex(
            String(
              Math.min(
                cleaned.length - 2,
                Math.max(0, Math.floor(cleaned.length * 0.7)),
              ),
            ),
          );
        }
        if (!cleaned.length) setDataError("Die Markt-API lieferte keine Bars.");
      } catch (error) {
        if (!controller.signal.aborted && mountedRef.current)
          setDataError(errorMessage(error, "Marktdaten nicht verfügbar."));
      } finally {
        if (!controller.signal.aborted && mountedRef.current) setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!validSymbol) {
      abortRef.current?.abort();
      setBarsData(null);
      setDataError("");
      setLoading(false);
      return;
    }
    fetchData(symbol, interval);
    return () => abortRef.current?.abort();
  }, [symbol, interval, validSymbol, fetchData]);

  useEffect(() => {
    const capital = Number(startingCapital);
    fillIdRef.current = 0;
    setSim({
      cash: Number.isFinite(capital) && capital > 0 ? capital : p.capital,
      position: 0,
      avgPrice: 0,
      realized: 0,
      fills: [],
      lastPrice: null,
    });
    setReplay(EMPTY_REPLAY);
    setOrderMessage("");
    setActionMessage("");
  }, [symbol, interval, p.capital]);

  useEffect(() => {
    if (!barsData || !barsData.bars.length || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const engine = createVelaPineEngine();
    let chart: Vela;
    try {
      chart = new Vela(canvas, {
        data: barsData.bars.map((bar) => ({ ...bar })),
        symbol: `${symbol}`,
        timeframe: interval,
        live: false,
        drawings: false,
        theme: "dark",
        defaultLanguage: "pine",
        locale: velaLocale(p.locale),
      });
    } catch (error) {
      setChartError(
        errorMessage(error, "Chart konnte nicht gestartet werden."),
      );
      engine.terminate();
      return;
    }
    chartRef.current = chart;
    engineRef.current = engine;
    let cancelled = false;
    chart.registerEngine("pine", engine);
    const sync = () => {
      if (!cancelled) setReplay(chart.replay.state);
    };
    const off = [
      chart.on("replay:start", sync),
      chart.on("replay:step", sync),
      chart.on("replay:tick", sync),
      chart.on("replay:play", sync),
      chart.on("replay:pause", sync),
      chart.on("replay:end", sync),
      chart.on("market:changed", sync),
    ];
    setChartError("");
    setReplay(EMPTY_REPLAY);
    void (async () => {
      try {
        await chart.ready();
        if (cancelled) return;
        const result = await chart.runIndicator(REPLAY_SCRIPT);
        if (cancelled) return;
        if (!result.ok)
          setChartError(
            result.error?.message ?? "EMA 20 konnte nicht geladen werden.",
          );
      } catch (error) {
        if (!cancelled)
          setChartError(
            errorMessage(error, "Chart konnte nicht geladen werden."),
          );
      }
    })();
    return () => {
      cancelled = true;
      for (const unsubscribe of off) unsubscribe();
      chartRef.current = null;
      engineRef.current = null;
      try {
        chart.destroy();
      } catch {
        // Bereits zerstört.
      }
      engine.terminate();
    };
  }, [barsData, interval, p.locale, symbol]);

  const bars = barsData?.bars ?? [];
  const currentCursor =
    replay.active && replay.cursorTime !== null ? replay.cursorTime : null;
  const currentBar =
    currentCursor !== null
      ? (bars.find((bar) => bar.time === currentCursor) ?? null)
      : null;
  const markPrice = currentBar?.close ?? sim.lastPrice;
  const equity =
    markPrice !== null ? sim.cash + sim.position * markPrice : null;

  useEffect(() => {
    if (currentCursor === null || !currentBar) return;
    setSim((current) =>
      current.lastPrice === currentBar.close
        ? current
        : { ...current, lastPrice: currentBar.close },
    );
  }, [currentBar, currentCursor]);

  function resetSimulation(capital = Number(startingCapital)) {
    fillIdRef.current = 0;
    setSim({
      cash: capital,
      position: 0,
      avgPrice: 0,
      realized: 0,
      fills: [],
      lastPrice: null,
    });
    setOrderMessage("");
  }

  async function startReplay() {
    const chart = chartRef.current;
    if (!chart) {
      setActionMessage("Chart ist noch nicht bereit.");
      return;
    }
    if (!bars.length) {
      setActionMessage("Keine Bars für Replay geladen.");
      return;
    }
    const capital = Number(startingCapital);
    if (!Number.isFinite(capital) || capital <= 0) {
      setActionMessage("Simulationskapital muss größer als 0 sein.");
      return;
    }
    const index = startIndex.trim() ? Number(startIndex) : NaN;
    if (!Number.isInteger(index) || index < 0 || index >= bars.length - 1) {
      setActionMessage(
        `Start-Bar muss zwischen 0 und ${Math.max(0, bars.length - 2)} liegen (es muss mindestens eine Bar verborgen sein).`,
      );
      return;
    }
    setActionMessage("");
    resetSimulation(capital);
    try {
      await chart.replay.start({ from: bars[index]!.time });
      setReplay(chart.replay.state);
    } catch (error) {
      setActionMessage(
        errorMessage(error, "Replay konnte nicht gestartet werden."),
      );
    }
  }

  function togglePlay() {
    const chart = chartRef.current;
    if (!chart) return;
    if (chart.replay.state.playing) {
      chart.replay.pause();
    } else {
      const pace = Number(speedMs);
      chart.replay.play(Number.isFinite(pace) && pace >= 50 ? pace : 1000);
    }
    setReplay(chart.replay.state);
  }

  function stepOnce() {
    const chart = chartRef.current;
    if (!chart) return;
    chart.replay.pause();
    chart.replay.step();
    setReplay(chart.replay.state);
  }

  function stepMany(count: number) {
    const chart = chartRef.current;
    if (!chart) return;
    chart.replay.pause();
    for (let index = 0; index < count; index++) {
      if (!chart.replay.step()) break;
    }
    setReplay(chart.replay.state);
  }

  function stopReplay() {
    const chart = chartRef.current;
    if (!chart) return;
    chart.replay.stop();
    setReplay(chart.replay.state);
  }

  function submitOrder() {
    setOrderMessage("");
    if (!replay.active || !currentBar || currentCursor === null) {
      setOrderMessage(
        "Order nur möglich, während Replay aktiv ist und eine Replay-Bar sichtbar ist.",
      );
      return;
    }
    const amount = Number(qty);
    if (!Number.isFinite(amount) || amount <= 0) {
      setOrderMessage("Menge muss größer als 0 sein.");
      return;
    }
    const price = currentBar.close;
    const value = amount * price;
    if (side === "buy") {
      if (value > sim.cash + 1e-9) {
        setOrderMessage(
          "Nicht genügend Simulationskapital (keine Hebel, kein Margin).",
        );
        return;
      }
      const newPosition = sim.position + amount;
      const newAvg =
        newPosition > 0
          ? (sim.position * sim.avgPrice + value) / newPosition
          : 0;
      fillIdRef.current++;
      setSim({
        cash: sim.cash - value,
        position: newPosition,
        avgPrice: newAvg,
        realized: sim.realized,
        lastPrice: price,
        fills: [
          {
            id: fillIdRef.current,
            side: "buy",
            time: currentCursor,
            price,
            qty: amount,
            value,
            realized: null,
            note: "Kauf zum Schlusskurs der aktuellen Replay-Bar",
          },
          ...sim.fills,
        ],
      });
    } else {
      if (amount > sim.position + 1e-9) {
        setOrderMessage(
          "Verkauf übersteigt die simulierte Position (keine Leerverkäufe in dieser Replay-Simulation).",
        );
        return;
      }
      const realized = (price - sim.avgPrice) * amount;
      const newPosition = sim.position - amount;
      fillIdRef.current++;
      setSim({
        cash: sim.cash + value,
        position: Math.abs(newPosition) < 1e-9 ? 0 : newPosition,
        avgPrice: Math.abs(newPosition) < 1e-9 ? 0 : sim.avgPrice,
        realized: sim.realized + realized,
        lastPrice: price,
        fills: [
          {
            id: fillIdRef.current,
            side: "sell",
            time: currentCursor,
            price,
            qty: amount,
            value,
            realized,
            note: "Verkauf zum Schlusskurs der aktuellen Replay-Bar",
          },
          ...sim.fills,
        ],
      });
    }
  }

  const cursorIndex =
    currentCursor !== null
      ? bars.findIndex((bar) => bar.time === currentCursor)
      : -1;
  const startIndexNumber = startIndex.trim() ? Number(startIndex) : NaN;
  const maxStartIndex = Math.max(0, bars.length - 2);
  const startIndexInvalid =
    bars.length > 1 &&
    (!Number.isInteger(startIndexNumber) ||
      startIndexNumber < 0 ||
      startIndexNumber > maxStartIndex);
  const timelineProgress =
    bars.length > 0
      ? replay.active
        ? ((cursorIndex >= 0 ? cursorIndex + 1 : 0) / bars.length) * 100
        : 0
      : 0;
  const timelineStart =
    bars.length > 1 &&
    Number.isInteger(startIndexNumber) &&
    startIndexNumber >= 0 &&
    startIndexNumber <= maxStartIndex
      ? (startIndexNumber / bars.length) * 100
      : 0;

  return (
    <div className="pine-module pine-replay">
      <header className="pine-head pine-head-compact">
        <div>
          <h1>Bar Replay</h1>
          <p>Vela-Replay über geladene Bars mit getrennter Simulation.</p>
        </div>
        <div className="pine-head-tags">
          <span className="pine-tag">Vela Replay</span>
        </div>
      </header>

      <div className="pine-panel pine-replay-transport">
        <div className="pine-replay-fields">
          <label className="pine-field pine-replay-symbol">
            <span>Symbol</span>
            <input
              list="pine-replay-symbols"
              value={symbol}
              onChange={(event) =>
                setSymbol(event.target.value.trim().toUpperCase())
              }
              aria-label="Symbol"
            />
            <datalist id="pine-replay-symbols">
              {[...new Set([activeSymbol, ...p.watchlist].filter(Boolean))].map(
                (entry) => (
                  <option key={entry} value={entry} />
                ),
              )}
            </datalist>
          </label>
          <label className="pine-field pine-replay-interval">
            <span>Intervall</span>
            <select
              value={interval}
              onChange={(event) => setInterval(event.target.value)}
              aria-label="Intervall"
            >
              {INTERVAL_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {intervalLabel(option)}
                </option>
              ))}
            </select>
          </label>
          <label className="pine-field pine-replay-start-index">
            <span>
              Start-Bar{bars.length > 1 ? ` (0–${maxStartIndex})` : ""}
            </span>
            <input
              type="number"
              min={0}
              max={maxStartIndex}
              value={startIndex}
              onChange={(event) => setStartIndex(event.target.value)}
              disabled={replay.active || loading || bars.length < 2}
              aria-label="Start-Bar Index"
              aria-invalid={startIndexInvalid}
              aria-describedby={startIndexInvalid ? "start-error" : undefined}
              title={
                bars.length > 1
                  ? `Gültiger Index: 0 bis ${maxStartIndex} (mindestens eine Bar bleibt verborgen).`
                  : "Erst Marktdaten laden."
              }
            />
          </label>
          <label className="pine-field pine-replay-speed">
            <span>Tempo</span>
            <select
              value={speedMs}
              onChange={(event) => setSpeedMs(event.target.value)}
              aria-label="Replay-Tempo"
            >
              <option value="250">4 Bars/s</option>
              <option value="1000">1 Bar/s</option>
              <option value="2000">0,5 Bars/s</option>
            </select>
          </label>
        </div>
        <div className="pine-actions pine-replay-controls">
          <Button
            onClick={() => void startReplay()}
            disabled={!barsData || bars.length < 2 || startIndexInvalid || loading || replay.active}
            className="primary"
          >
            <Play />
            Replay starten
          </Button>
          <Button
            onClick={togglePlay}
            disabled={
              !replay.active || (replay.remaining === 0 && !replay.playing)
            }
          >
            {replay.playing ? <Pause /> : <Play />}
            {replay.playing ? "Pause" : "Abspielen"}
          </Button>
          <Button
            onClick={stepOnce}
            disabled={!replay.active || replay.remaining === 0}
          >
            <StepForward />
            Schritt
          </Button>
          <Button
            onClick={() => stepMany(5)}
            disabled={!replay.active || replay.remaining === 0}
          >
            <FastForward />5 Bars
          </Button>
          <Button onClick={stopReplay} disabled={!replay.active}>
            <Square />
            Beenden
          </Button>
        </div>
        <div
          className="pine-replay-state pine-replay-state-inline"
          role="status"
        >
          <strong>
            {replay.active
              ? replay.playing
                ? "Replay läuft"
                : "Replay pausiert"
              : "Replay inaktiv"}
          </strong>
          <span>
            {currentCursor !== null
              ? formatDateTime(currentCursor, p.locale, p.zone)
              : "—"}{" "}
            {replay.active
              ? `· verbleibend: ${replay.remaining} Bars`
              : "· Replay nicht gestartet"}
          </span>
        </div>
        <div className="pine-replay-subline">
          <span>
            {loading
              ? "Marktdaten werden geladen …"
              : dataError
                ? dataError
                : barsData
                  ? `${bars.length} Bars · ${barsData.feed} · ${barsData.currency} · ${barsData.delayed ? "verzögert" : "nicht als verzögert markiert"} · ${formatDateTime(barsData.fetchedAt, p.locale, p.zone)}`
                  : !validSymbol
                    ? "Symbol ungültig. Keine Kursdaten."
                    : "Keine Marktdaten."}
          </span>
          {startIndexInvalid ? (
            <span id="start-error" className="pine-error-inline">
              Gültige Start-Bar eingeben (0–{maxStartIndex}).
            </span>
          ) : (
            bars.length > 1 &&
            Number.isInteger(startIndexNumber) &&
            startIndexNumber >= 0 &&
            startIndexNumber <= maxStartIndex && (
              <span>
                {replay.active ? "Ursprünglicher Start" : "Startvorschau"}: {" "}
                {formatDateTime(bars[startIndexNumber]?.time, p.locale, p.zone)}{" "}
                · {replay.active ? `${replay.remaining} Bars verborgen` : `${bars.length - 1 - startIndexNumber} Schritte ab Start`}
              </span>
            )
          )}
        </div>
      </div>
      {actionMessage && (
        <div className="pine-error-box" role="alert">
          <span>{actionMessage}</span>
        </div>
      )}

      <div className="pine-replay-body">
        <section className="pine-panel pine-replay-chart">
          {validSymbol && barsData && barsData.bars.length > 0 ? (
            <div className="pine-replay-chart-wrap">
              <div ref={canvasRef} className="pine-replay-canvas" />
              <div className="pine-chart-foot">
                <span>
                  Chart: Vela {VELA_VERSION} · {intervalLabel(interval)}
                </span>
                <span>{barsData.feed}</span>
                <span>{barsData.currency}</span>
                <span>
                  {barsData.delayed
                    ? "verzögert"
                    : "nicht als verzögert markiert"}
                </span>
                <span>EMA 20 · Vela</span>
              </div>
            </div>
          ) : (
            <div className="pine-empty">
              <p>
                {loading
                  ? "Marktdaten werden geladen …"
                  : dataError
                    ? `${dataError} Es werden keine Kurse erfunden.`
                    : !validSymbol
                      ? "Symbol ungültig. Keine Kursdaten."
                      : "Keine Bars für Replay verfügbar."}
              </p>
            </div>
          )}
          {chartError && (
            <div
              className="pine-chart-note pine-chart-note-bottom"
              role="alert"
            >
              <span>{chartError}</span>
            </div>
          )}
          {barsData && replay.active && replay.remaining === 0 && (
            <div
              className="pine-chart-note pine-chart-note-bottom"
              role="status"
            >
              <span>
                Letzte Bar erreicht. Replay beenden, um wieder die volle
                Historie zu sehen.
              </span>
            </div>
          )}
          <div className="pine-replay-timeline">
            <div className="pine-replay-timeline-head">
              <strong>Timeline</strong>
              <span>
                {bars.length
                  ? replay.active && cursorIndex >= 0
                    ? `Bar ${cursorIndex + 1} von ${bars.length} · ${replay.playing ? "läuft" : "pausiert"}`
                    : replay.active
                      ? `Bar — von ${bars.length} · pausiert`
                      : `${bars.length} Bars geladen · Replay nicht gestartet`
                  : "Keine Bars"}
              </span>
            </div>
            <div
              className="pine-replay-track"
              role="img"
              aria-label={
                bars.length
                  ? `Replay-Timeline: ${replay.active && cursorIndex >= 0 ? `Bar ${cursorIndex + 1} von ${bars.length}` : `${bars.length} Bars geladen`}`
                  : "Replay-Timeline: keine Bars"
              }
            >
              <div
                className="pine-replay-track-start"
                style={{ left: `${timelineStart}%` }}
                title="Start-Bar"
              />
              <div
                className="pine-replay-track-fill"
                style={{ width: `${timelineProgress}%` }}
              />
              {replay.active && cursorIndex >= 0 && (
                <div
                  className="pine-replay-track-cursor"
                  style={{
                    left: `${((cursorIndex + 0.5) / bars.length) * 100}%`,
                  }}
                  title={`Cursor: ${formatDateTime(currentCursor!, p.locale, p.zone)}`}
                />
              )}
            </div>
            <div className="pine-replay-timeline-axis">
              <span>
                {bars.length
                  ? formatDateTime(bars[0]!.time, p.locale, p.zone)
                  : "—"}
              </span>
              <span className="pine-replay-timeline-bar">
                {currentBar
                  ? `O ${formatPrice(currentBar.open, p.locale)} · H ${formatPrice(currentBar.high, p.locale)} · L ${formatPrice(currentBar.low, p.locale)} · C ${formatPrice(currentBar.close, p.locale)}`
                  : "Cursor: —"}
              </span>
              <span>
                {bars.length
                  ? formatDateTime(
                      bars[bars.length - 1]!.time,
                      p.locale,
                      p.zone,
                    )
                  : "—"}
              </span>
            </div>
          </div>
        </section>

        <aside className="pine-panel pine-replay-side">
          <section className="pine-result-section">
            <header className="pine-panel-head">
              <h2>Replay-Simulation</h2>
              <span className="pine-tag">lokal · keine Speicherung</span>
            </header>
            <Button
              disabled={!currentBar || replay.playing}
              onClick={() => {
                if (!currentBar) return;
                const days =
                  interval === "D"
                    ? 1
                    : interval === "W"
                      ? 7
                      : interval === "M"
                        ? 31
                        : 0;
                const start =
                  currentBar.time +
                  (days ? days * 86400000 : Number(interval) * 60000);
                go("D14", symbol, { interval, start });
              }}
            >
              Replay-Konto ab Kerzenschluss vorbereiten
            </Button>
            <p className="pine-muted pine-small">
              Pausiere das Replay. Der Handel übernimmt Symbol, Intervall und
              Startzeit; das Konto entsteht erst nach Bestätigung.
            </p>
            <p className="pine-muted pine-small">
              Lokale Sitzung ohne Gebühren, Slippage, Leerverkäufe oder Hebel.
              Ausführung zum Schlusskurs der aktuellen Replay-Bar. Nichts wird
              gespeichert oder an einen Broker gesendet.
            </p>
            <div className="pine-field-row">
              <label className="pine-field pine-grow">
                <span>Simulationskapital</span>
                <input
                  type="number"
                  min="1"
                  step="any"
                  value={startingCapital}
                  onChange={(event) => setStartingCapital(event.target.value)}
                  disabled={replay.active}
                  aria-label="Simulationskapital"
                />
              </label>
              <Button
                onClick={() => resetSimulation()}
                disabled={
                  !Number.isFinite(Number(startingCapital)) ||
                  Number(startingCapital) <= 0
                }
              >
                <RotateCcw />
                Zurücksetzen
              </Button>
            </div>
            <div className="pine-order-row">
              <label className="pine-field">
                <span>Seite</span>
                <select
                  value={side}
                  onChange={(event) =>
                    setSide(event.target.value as "buy" | "sell")
                  }
                  aria-label="Order-Seite"
                >
                  <option value="buy">Kauf</option>
                  <option value="sell">Verkauf</option>
                </select>
              </label>
              <label className="pine-field pine-grow">
                <span>Menge</span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={qty}
                  onChange={(event) => setQty(event.target.value)}
                  aria-label="Order-Menge"
                />
              </label>
              <Button
                onClick={submitOrder}
                disabled={!replay.active || !currentBar}
                className="primary"
                title={
                  !replay.active
                    ? "Replay zuerst starten."
                    : !currentBar
                      ? "Keine Replay-Bar aktiv."
                      : undefined
                }
              >
                Simulieren
              </Button>
            </div>
            {orderMessage && (
              <div className="pine-error-box" role="alert">
                <span>{orderMessage}</span>
              </div>
            )}
            <div className="pine-sim-grid">
              <div>
                <span>Cash</span>
                <strong>{formatNumber(sim.cash, 2, p.locale)}</strong>
              </div>
              <div>
                <span>Position</span>
                <strong>{formatNumber(sim.position, 4, p.locale)}</strong>
              </div>
              <div>
                <span>Ø Einstieg</span>
                <strong>
                  {sim.position > 0 ? formatPrice(sim.avgPrice, p.locale) : "—"}
                </strong>
              </div>
              <div>
                <span>Kurs (Cursor)</span>
                <strong>{formatPrice(markPrice, p.locale)}</strong>
              </div>
              <div>
                <span>Equity</span>
                <strong>{formatNumber(equity, 2, p.locale)}</strong>
              </div>
              <div>
                <span>Realisiert</span>
                <strong className={sim.realized < 0 ? "pine-neg" : ""}>
                  {formatNumber(sim.realized, 2, p.locale)}
                </strong>
              </div>
            </div>
            <div className="pine-table-wrap pine-table-tall">
              <table className="pine-table">
                <thead>
                  <tr>
                    <th>Zeit</th>
                    <th>Seite</th>
                    <th>Menge</th>
                    <th>Kurs</th>
                    <th>Realisiert</th>
                  </tr>
                </thead>
                <tbody>
                  {sim.fills.map((fill) => (
                    <tr key={fill.id} title={fill.note}>
                      <td>{formatDateTime(fill.time, p.locale, p.zone)}</td>
                      <td>{fill.side === "buy" ? "Kauf" : "Verkauf"}</td>
                      <td>{formatNumber(fill.qty, 4, p.locale)}</td>
                      <td>{formatPrice(fill.price, p.locale)}</td>
                      <td
                        className={
                          fill.realized !== null && fill.realized < 0
                            ? "pine-neg"
                            : ""
                        }
                      >
                        {fill.realized === null
                          ? "—"
                          : formatNumber(fill.realized, 2, p.locale)}
                      </td>
                    </tr>
                  ))}
                  {!sim.fills.length && (
                    <tr>
                      <td colSpan={5}>Noch keine simulierten Orders.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
