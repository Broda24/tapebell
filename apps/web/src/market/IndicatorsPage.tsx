import { useCallback, useEffect, useRef, useState } from "react";
import { Eye, EyeOff, Plus, Search, Trash2 } from "lucide-react";
import type { InputValue, NativeIndicatorInfo } from "@luxalgo/vela";
import { Button, Panel, Tool } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  ALL_CHART_STYLES,
  DATA_BOUND_CHART_TYPES,
  NATIVE_CHART_STYLES,
  PLANNED_CHART_TYPE_COUNT,
  PLUGIN_CHART_STYLES,
} from "./chartTypes";
import { describeMarketError } from "./client";
import { FeedStatusPill, WorkspaceActions } from "./components";
import { bareSymbol } from "./provider";
import { useNavigationSymbol, useWorkspace } from "./useWorkspace";

const EMA_PRESET = `//@version=6
indicator("EMA 20", overlay=true)
length = input.int(20, "Länge")
plot(ta.ema(close, length), "EMA", color=color.orange, linewidth=2)`;

const RSI_PRESET = `//@version=6
indicator("RSI 14", overlay=false)
length = input.int(14, "RSI-Länge")
plot(ta.rsi(close, length), "RSI", color=color.aqua, linewidth=2)
hline(70, "Überkauft")
hline(30, "Überverkauft")`;

interface InputRow {
  key: string;
  title: string;
  type: string;
  defval: InputValue;
  options?: string[];
}

interface IndicatorRow {
  id: string;
  title: string;
  nativeType: string | null;
  language: string | null;
  visible: boolean;
  inputs: InputRow[];
  values: Record<string, InputValue>;
}

/** D04 – Indikatoren und Chartarten auf dem Original-Vela-Chart. */
export function IndicatorsPage({ p, symbol }: FeatureProps) {
  const navigationSymbol = useNavigationSymbol(symbol, p);
  const seedSymbol = navigationSymbol || p.watchlist[0] || "";
  const controller = useWorkspace({
    id: "desk",
    layout: false,
    seedSymbol: seedSymbol || undefined,
    symbol: navigationSymbol || undefined,
    timeframe: "D",
    p,
    followSymbol: navigationSymbol !== "",
    drawingToolbar: true,
  });
  const { containerRef, ws, store, ready, initError } = controller;
  const [style, setStyle] = useState("candles");
  const [active, setActive] = useState<IndicatorRow[]>([]);
  const [catalog, setCatalog] = useState<NativeIndicatorInfo[]>([]);
  const [chartSymbol, setChartSymbol] = useState(seedSymbol);
  const [filter, setFilter] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const refreshRef = useRef<() => Promise<void>>(async () => undefined);

  useEffect(() => {
    if (!ws || !ready) return;
    let disposed = false;
    let chartOffs: Array<() => void> = [];

    const refresh = async () => {
      try {
        const chart = ws.chart;
        const [nativeCatalog, handles] = await Promise.all([
          chart.availableNativeIndicators(),
          Promise.resolve(chart.indicators()),
        ]);
        if (disposed) return;
        setCatalog(nativeCatalog);
        setActive(
          handles.map((handle) => ({
            id: handle.id,
            title: handle.title,
            nativeType: handle.nativeType ?? null,
            language: handle.language ?? null,
            visible: handle.visible,
            inputs: handle.inputs.map((input) => ({
              key: input.key,
              title: input.title,
              type: input.type,
              defval: input.defval,
              options: input.options ? [...input.options] : undefined,
            })),
            values: handle.inputValues(),
          })),
        );
        setStyle(String(chart.renderer.get("priceStyle") ?? "candles"));
        setChartSymbol(bareSymbol(chart.market.symbol ?? ""));
      } catch {
        // The chart may have been replaced by applyState; the next bind retries.
      }
    };
    refreshRef.current = refresh;

    const bind = () => {
      for (const off of chartOffs) off();
      chartOffs = [];
      try {
        const chart = ws.chart;
        const events = [
          "ready",
          "indicator:added",
          "indicator:removed",
          "indicator:inputs",
          "indicator:visibility",
          "indicator:error",
          "symbol:facts",
          "pane:changed",
        ] as const;
        for (const event of events) {
          chartOffs.push(chart.on(event, () => void refresh()));
        }
        chartOffs.push(
          chart.on("market:changed", () => {
            void refresh();
          }),
        );
      } catch {
        // Chart not ready yet; cell:created/ready triggers bind again.
      }
      void refresh();
    };
    bind();

    const wsOffs = [
      ws.on("cell:created", bind),
      ws.on("cell:destroyed", bind),
      ws.on("cell:active", bind),
      ws.on("cell:priceStyle", ({ to }) => setStyle(to)),
      ws.on("state:changed", () => void refresh()),
    ];
    return () => {
      disposed = true;
      for (const off of chartOffs) off();
      for (const off of wsOffs) off();
      refreshRef.current = async () => undefined;
    };
  }, [ws, ready]);

  const handleById = useCallback(
    (id: string) => ws?.chart.indicators().find((handle) => handle.id === id),
    [ws],
  );

  const refresh = useCallback(() => {
    void refreshRef.current();
  }, []);

  function addNative(type: string) {
    if (!ws) return;
    try {
      const handle = ws.chart.addNativeIndicator(type, {
        presetDefault: true,
      });
      handle.on("ready", refresh);
      handle.on("error", ({ error }) =>
        setMessage(`${handle.title}: ${error.message}`),
      );
      setMessage(`${handle.title} hinzugefügt.`);
      window.setTimeout(refresh, 120);
      refresh();
    } catch (error) {
      setMessage(
        `Indikator konnte nicht hinzugefügt werden: ${describeMarketError(error)}`,
      );
    }
  }

  function addScript(source: string) {
    if (!ws) return;
    try {
      const handle = ws.chart.addIndicator(source, {
        language: "pine",
        presetDefault: true,
      });
      handle.on("ready", refresh);
      handle.on("error", ({ error }) =>
        setMessage(`${handle.title}: ${error.message}`),
      );
      setMessage(`${handle.title} (PineTS, Web Worker) hinzugefügt.`);
      window.setTimeout(refresh, 120);
      refresh();
    } catch (error) {
      setMessage(
        `Pine-Indikator konnte nicht gestartet werden: ${describeMarketError(error)}`,
      );
    }
  }

  function resetIndicatorInputs(indicator: IndicatorRow) {
    const handle = handleById(indicator.id);
    if (!handle) return;
    const defaults: Record<string, InputValue> = {};
    for (const input of indicator.inputs) defaults[input.key] = input.defval;
    handle.setInputs(defaults);
    setMessage(
      `Parameter von ${indicator.title} auf Standardwerte zurückgesetzt.`,
    );
    refresh();
  }

  function saveIndicatorDefault(indicator: IndicatorRow) {
    const chart = ws?.chart;
    const handle = handleById(indicator.id);
    if (!chart || !handle) return;
    const key = chart.indicatorPresets.keyOf(handle);
    if (!key) {
      setMessage(
        `Für ${indicator.title} kann noch kein Standard gespeichert werden (Indikator nicht bereit).`,
      );
      return;
    }
    const values = chart.indicatorPresets.capture(handle.id);
    if (!values) {
      setMessage(
        `Parameter von ${indicator.title} konnten nicht gelesen werden.`,
      );
      return;
    }
    chart.indicatorPresets.setDefault(key, values);
    setMessage(
      `Aktuelle Parameter von ${indicator.title} als Standard für neue Kopien gespeichert (im Workspace).`,
    );
  }

  function changeInput(id: string, input: InputRow, raw: string | boolean) {
    const handle = handleById(id);
    if (!handle) return;
    let value: InputValue;
    if (typeof raw === "boolean") value = raw;
    else if (input.type === "int" || input.type === "float") {
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return;
      value = input.type === "int" ? Math.round(parsed) : parsed;
    } else value = raw;
    handle.setInput(input.key, value);
    refresh();
  }

  function chooseStyle(next: string) {
    if (!ws) return;
    ws.chart.renderer.set("priceStyle", next);
    setStyle(next);
  }

  const filteredCatalog = catalog.filter((item) =>
    `${item.title} ${item.type}`
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );

  return (
    <div className="market-root market-indicators">
      <div className="market-toolbar">
        <div className="market-row market-grow">
          <h1>Indikatoren</h1>
          <span className="market-symbol-badge">
            {chartSymbol || "Kein Symbol"}
          </span>
          <span className="market-muted market-small">
            Original Vela 0.11.7 · {active.length} Indikatoren aktiv
          </span>
        </div>
        <FeedStatusPill store={store} symbol={chartSymbol || null} p={p} />
      </div>

      {initError && (
        <p className="market-error" role="alert">
          Chart konnte nicht gestartet werden: {initError}
        </p>
      )}
      {message && (
        <div className="market-banner" role="status">
          <span>{message}</span>
        </div>
      )}

      <div className="market-split">
        <div className="market-chart-frame">
          <div
            className="market-vela market-vela-single"
            ref={containerRef}
            aria-label="Vela-Chart mit Indikatoren"
          />
        </div>
        <aside className="market-side">
          <Panel title="Chartart">
            <div className="market-panel-body">
              <div className="market-style-grid">
                {ALL_CHART_STYLES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    title={`${item.description}${item.kind === "plugin" ? " · Vela-SDK-Erweiterung" : " · Vela nativ"}`}
                    className={
                      style === item.id
                        ? "market-segment market-segment-active"
                        : "market-segment"
                    }
                    aria-pressed={style === item.id}
                    onClick={() => chooseStyle(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <p className="market-muted market-small">
                {ALL_CHART_STYLES.length} von {PLANNED_CHART_TYPE_COUNT}{" "}
                geplanten Chartarten verfügbar: {NATIVE_CHART_STYLES.length}{" "}
                nativ in Vela 0.11.7 und {PLUGIN_CHART_STYLES.length} über das
                öffentliche Vela-SDK aus echten OHLCV-Bars (Hohlkerzen, Renko,
                Kagi, Linienbruch, Point &amp; Figure, geglättete Kerzen; teils
                ATR- und Prozent-Varianten). Die gewählte Chartart wird im
                Workspace gespeichert. Nicht angeboten, weil ohne Tick-/
                Intrabar-Daten nicht datenwahr:
              </p>
              <ul className="market-list market-small market-muted">
                {DATA_BOUND_CHART_TYPES.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          </Panel>

          <Panel title="Aktive Indikatoren">
            <div className="market-panel-body">
              {active.length === 0 && (
                <p className="market-muted">
                  Noch keine Indikatoren auf dem Chart.
                </p>
              )}
              {active.map((indicator) => (
                <div key={indicator.id} className="market-indicator-card">
                  <div className="market-row market-grow">
                    <strong>{indicator.title}</strong>
                    <small className="market-muted">
                      {indicator.nativeType
                        ? `Vela nativ · ${indicator.nativeType}`
                        : `PineTS · ${indicator.language ?? "pine"}`}
                    </small>
                  </div>
                  <div className="market-row">
                    <Tool
                      label={indicator.visible ? "Ausblenden" : "Einblenden"}
                      onClick={() => {
                        const handle = handleById(indicator.id);
                        if (!handle) return;
                        handle.setVisible(!handle.visible);
                        refresh();
                      }}
                    >
                      {indicator.visible ? <Eye /> : <EyeOff />}
                    </Tool>
                    <Tool
                      label={`${indicator.title} entfernen`}
                      onClick={() => {
                        handleById(indicator.id)?.remove();
                        refresh();
                      }}
                    >
                      <Trash2 />
                    </Tool>
                    {indicator.inputs.length > 0 && (
                      <>
                        <Button
                          onClick={() => resetIndicatorInputs(indicator)}
                          title="Alle Parameter auf die Standardwerte des Indikators zurücksetzen"
                        >
                          Zurücksetzen
                        </Button>
                        <Button
                          onClick={() => saveIndicatorDefault(indicator)}
                          title="Aktuelle Parameter als Standard für neue Kopien speichern"
                        >
                          Als Standard
                        </Button>
                      </>
                    )}
                  </div>
                  {indicator.inputs.length > 0 && (
                    <div className="market-inputs">
                      {indicator.inputs.map((input) => {
                        const value =
                          indicator.values[input.key] ?? input.defval;
                        if (input.type === "bool") {
                          return (
                            <label key={input.key} className="market-check">
                              <input
                                type="checkbox"
                                checked={Boolean(value)}
                                onChange={(event) =>
                                  changeInput(
                                    indicator.id,
                                    input,
                                    event.target.checked,
                                  )
                                }
                              />
                              {input.title}
                            </label>
                          );
                        }
                        if (input.options && input.options.length > 0) {
                          return (
                            <label key={input.key} className="market-field">
                              <span>{input.title}</span>
                              <select
                                value={String(value)}
                                onChange={(event) =>
                                  changeInput(
                                    indicator.id,
                                    input,
                                    event.target.value,
                                  )
                                }
                              >
                                {input.options.map((option) => (
                                  <option key={option} value={option}>
                                    {option}
                                  </option>
                                ))}
                              </select>
                            </label>
                          );
                        }
                        const numeric =
                          input.type === "int" || input.type === "float";
                        return (
                          <label key={input.key} className="market-field">
                            <span>{input.title}</span>
                            <input
                              type={numeric ? "number" : "text"}
                              value={String(value)}
                              step={input.type === "int" ? 1 : "any"}
                              onChange={(event) =>
                                changeInput(
                                  indicator.id,
                                  input,
                                  event.target.value,
                                )
                              }
                            />
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
              <div className="market-row market-wrap">
                <Button onClick={() => addScript(EMA_PRESET)}>
                  <Plus />
                  EMA 20 (Pine)
                </Button>
                <Button onClick={() => addScript(RSI_PRESET)}>
                  <Plus />
                  RSI 14 (Pine)
                </Button>
              </div>
            </div>
          </Panel>

          <Panel
            title={`Indikatoren hinzufügen (${catalog.length})`}
            action={
              <div className="market-mini-search">
                <Search />
                <input
                  aria-label="Indikatoren filtern"
                  placeholder="Suchen"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                />
              </div>
            }
          >
            <div className="market-panel-body market-catalog">
              {filteredCatalog.length === 0 && (
                <p className="market-muted">Keine passenden Indikatoren.</p>
              )}
              {filteredCatalog.map((item) => (
                <div key={item.type} className="market-catalog-row">
                  <div>
                    <strong>{item.title}</strong>
                    <small className="market-muted">
                      {item.type}
                      {item.beta ? " · Beta" : ""}
                      {item.multiInstance ? " · mehrfach" : ""}
                    </small>
                  </div>
                  <Button
                    disabled={!item.supported || item.present}
                    title={
                      !item.supported
                        ? "Für dieses Symbol nicht unterstützt"
                        : item.present
                          ? "Bereits auf dem Chart"
                          : "Hinzufügen"
                    }
                    onClick={() => addNative(item.type)}
                  >
                    <Plus />
                    {item.present ? "Aktiv" : "Hinzufügen"}
                  </Button>
                </div>
              ))}
            </div>
          </Panel>

          <WorkspaceActions controller={controller} p={p} screenshot={false} />
        </aside>
      </div>
      <p className="market-foot market-muted market-small">
        Indikatorparameter werden im Workspace gespeichert und sind über
        Vorlagen übertragbar. Pine-Beispiele verwenden die geladenen Kerzen.
        Prüfe eigene Skripte vor der Ausführung.
      </p>
    </div>
  );
}
