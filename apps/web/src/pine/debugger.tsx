import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Bug,
  CircleStop,
  Play,
  Plus,
  StepForward,
  Trash2,
} from "lucide-react";
import { Button } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import { PineChart, type PineChartHandle } from "./chart";
import { PineEditor, type PineEditorApi } from "./Editor";
import {
  errorMessage,
  formatDateTime,
  formatNumber,
  formatPrice,
  intervalLabel,
  INTERVAL_OPTIONS,
  loadSeries,
  normalizeSource,
  pineScriptsApi,
  SYMBOL_PATTERN,
  type Bar,
  type PineError,
  type ScriptSummary,
} from "./types";
import { PineEngineClient, PineJobError, isAbortError } from "./workerClient";
import type { DebugResult, ProfileResult, SeriesMeta } from "./workerProtocol";

type JobKind = "idle" | "debug" | "profile";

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

function showValue(value: unknown, locale: string): string {
  if (typeof value === "number") {
    return Number.isFinite(value) ? formatNumber(value, 4, locale) : "na";
  }
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === null) return "null";
  try {
    const text = JSON.stringify(value);
    return text.length > 160 ? `${text.slice(0, 157)}…` : text;
  } catch {
    return String(value);
  }
}

export function PineDebugger({ p, symbol: activeSymbol, go }: FeatureProps) {
  const [scripts, setScripts] = useState<ScriptSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [pendingId, setPendingId] = useState("");
  const scriptRequest = useRef<AbortController | null>(null);
  const [source, setSource] = useState("");
  const [loadedSource, setLoadedSource] = useState("");
  const [scriptName, setScriptName] = useState("");
  const [scriptError, setScriptError] = useState("");
  const [noScripts, setNoScripts] = useState(false);
  const [symbol, setSymbol] = useState(() =>
    (activeSymbol || p.watchlist[0] || "").toUpperCase(),
  );
  const [interval, setInterval] = useState("D");
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [seriesMeta, setSeriesMeta] = useState<SeriesMeta | null>(null);
  const [barsLoading, setBarsLoading] = useState(false);
  const [barsError, setBarsError] = useState("");
  const [barsFetchedAt, setBarsFetchedAt] = useState<number | null>(null);
  const [breakpointInput, setBreakpointInput] = useState("");
  const [breakpoints, setBreakpoints] = useState<number[]>([]);
  const [currentBar, setCurrentBar] = useState<number | null>(null);
  const [debugData, setDebugData] = useState<DebugResult | null>(null);
  const [debugError, setDebugError] = useState<PineError | null>(null);
  const [profile, setProfile] = useState<ProfileResult | null>(null);
  const [profileError, setProfileError] = useState<PineError | null>(null);
  const [job, setJob] = useState<JobKind>("idle");
  const [jobMessage, setJobMessage] = useState("");
  const [chartApplying, setChartApplying] = useState(false);
  const [chartMessage, setChartMessage] = useState("");

  const chartRef = useRef<PineChartHandle>(null);
  const editorRef = useRef<PineEditorApi | null>(null);
  const clientRef = useRef<PineEngineClient | null>(null);
  const jobTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const barsAbortRef = useRef<AbortController | null>(null);
  const lastKeyRef = useRef("");
  const validSymbol = SYMBOL_PATTERN.test(symbol);
  const dirty = source !== loadedSource;

  const getClient = useCallback(() => {
    if (!clientRef.current) clientRef.current = new PineEngineClient();
    return clientRef.current;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    scriptRequest.current = controller;
    void (async () => {
      try {
        const response = await pineScriptsApi.list(controller.signal);
        if (controller.signal.aborted || !mountedRef.current) return;
        setScripts(response.scripts);
        if (!response.scripts.length) {
          setNoScripts(true);
          return;
        }
        setNoScripts(false);
        const preferred = localStorage.getItem("tapebell.pine.selected");
        const found =
          response.scripts.find((entry) => entry.id === preferred) ??
          response.scripts.find((entry) => !entry.archived) ??
          response.scripts[0];
        if (found && !controller.signal.aborted) {
          setPendingId(found.id);
          const detail = await pineScriptsApi.get(found.id, controller.signal);
          if (controller.signal.aborted || !mountedRef.current) return;
          const active =
            detail.versions.find((entry) => entry.active) ?? detail.versions[0];
          setSelectedId(found.id);
          setScriptName(detail.script.name);
          setSource(active?.source ?? "");
          setLoadedSource(active?.source ?? "");
        }
      } catch (error) {
        if (!controller.signal.aborted && mountedRef.current)
          setScriptError(
            errorMessage(error, "Skripte konnten nicht geladen werden."),
          );
      } finally {
        if (!controller.signal.aborted) setPendingId("");
      }
    })();
    return () => {
      mountedRef.current = false;
      scriptRequest.current?.abort();
      controller.abort();
      barsAbortRef.current?.abort();
      jobTokenRef.current++;
      clientRef.current?.dispose();
      clientRef.current = null;
    };
  }, []);

  useEffect(() => {
    const key = `${symbol}|${interval}`;
    if (!validSymbol) {
      barsAbortRef.current?.abort();
      setBars(null);
      setBarsError("");
      setSeriesMeta(null);
      return;
    }
    if (lastKeyRef.current !== key) {
      lastKeyRef.current = key;
      setBreakpoints([]);
      setCurrentBar(null);
      setDebugData(null);
      setDebugError(null);
      setProfile(null);
      setProfileError(null);
      setJobMessage("");
    }
    barsAbortRef.current?.abort();
    const controller = new AbortController();
    barsAbortRef.current = controller;
    setBarsLoading(true);
    setBarsError("");
    void (async () => {
      try {
        const series = await loadSeries(
          symbol,
          interval,
          2000,
          controller.signal,
        );
        if (controller.signal.aborted || !mountedRef.current) return;
        const cleaned = cleanBars(
          Array.isArray(series.bars) ? series.bars : [],
        );
        setBars(cleaned);
        setSeriesMeta({
          feed: series.feed || "unbekannt",
          currency: series.currency || "—",
          delayed: Boolean(series.delayed),
        });
        setBarsFetchedAt(Date.now());
        if (!cleaned.length) setBarsError("Die Markt-API lieferte keine Bars.");
      } catch (error) {
        if (!controller.signal.aborted && mountedRef.current) {
          setBars(null);
          setBarsError(errorMessage(error, "Marktdaten nicht verfügbar."));
        }
      } finally {
        if (!controller.signal.aborted && mountedRef.current)
          setBarsLoading(false);
      }
    })();
    return () => controller.abort();
  }, [symbol, interval, validSymbol]);

  async function selectScript(id: string) {
    scriptRequest.current?.abort();
    const controller = new AbortController();
    scriptRequest.current = controller;
    setPendingId(id);
    setScriptError("");
    try {
      const detail = await pineScriptsApi.get(id, controller.signal);
      if (controller.signal.aborted) return;
      const active =
        detail.versions.find((entry) => entry.active) ?? detail.versions[0];
      setSelectedId(id);
      setBreakpoints([]);
      setBreakpointInput("");
      setScriptName(detail.script.name);
      setSource(active?.source ?? "");
      setLoadedSource(active?.source ?? "");
      setDebugData(null);
      setDebugError(null);
      setProfile(null);
      setProfileError(null);
      setCurrentBar(null);
      setJobMessage("");
      try {
        localStorage.setItem("tapebell.pine.selected", id);
      } catch {
        // optional
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setScriptError(
        errorMessage(error, "Skript konnte nicht geladen werden."),
      );
    } finally {
      if (!controller.signal.aborted) setPendingId("");
    }
  }

  function addBreakpoint() {
    if (!source.trim() || busy || pendingId) return;
    if (!bars) {
      setJobMessage("Zuerst Marktdaten laden.");
      return;
    }
    const value = breakpointInput.trim() ? Number(breakpointInput) : NaN;
    if (!Number.isInteger(value) || value < 0 || value >= bars.length) {
      setJobMessage(
        `Bar-Index muss eine ganze Zahl zwischen 0 und ${Math.max(0, bars.length - 1)} sein.`,
      );
      return;
    }
    setBreakpoints((current) =>
      [...new Set([...current, value])].sort((a, b) => a - b),
    );
    setBreakpointInput("");
    setJobMessage("");
  }

  async function runAtBar(barIndex: number) {
    if (
      !bars ||
      !seriesMeta ||
      !source.trim() ||
      job !== "idle" ||
      !validSymbol
    )
      return;
    if (
      !Number.isInteger(barIndex) ||
      barIndex < 0 ||
      barIndex >= bars.length
    ) {
      setDebugError({
        message: "Bar-Index liegt außerhalb der geladenen Bars.",
      });
      return;
    }
    const token = ++jobTokenRef.current;
    setJob("debug");
    setJobMessage("");
    setDebugError(null);
    try {
      const result = await getClient().runDebug({
        kind: "debug",
        source: normalizeSource(source),
        symbol,
        interval,
        bars,
        seriesMeta,
        barIndex,
        inputs: {},
      });
      if (token !== jobTokenRef.current || !mountedRef.current) return;
      setDebugData(result);
      setCurrentBar(result.barIndex);
    } catch (error) {
      if (token !== jobTokenRef.current || !mountedRef.current) return;
      if (isAbortError(error)) {
        setJobMessage("Berechnung abgebrochen.");
      } else if (error instanceof PineJobError) {
        setDebugError(error.pine);
        if (error.pine.line)
          editorRef.current?.focusPosition(error.pine.line, error.pine.column);
      } else {
        setDebugError({
          message: errorMessage(error, "Debugger-Lauf fehlgeschlagen."),
        });
      }
    } finally {
      if (token === jobTokenRef.current && mountedRef.current) setJob("idle");
    }
  }

  async function runProfile() {
    if (
      !bars ||
      !seriesMeta ||
      !source.trim() ||
      job !== "idle" ||
      !validSymbol
    )
      return;
    const token = ++jobTokenRef.current;
    setJob("profile");
    setJobMessage("");
    setProfileError(null);
    try {
      const result = await getClient().runProfile({
        kind: "profile",
        source: normalizeSource(source),
        symbol,
        interval,
        bars,
        seriesMeta,
        inputs: {},
        repeats: 3,
      });
      if (token !== jobTokenRef.current || !mountedRef.current) return;
      setProfile(result);
      setCurrentBar(null);
      setDebugData(null);
    } catch (error) {
      if (token !== jobTokenRef.current || !mountedRef.current) return;
      if (isAbortError(error)) {
        setJobMessage("Berechnung abgebrochen.");
      } else if (error instanceof PineJobError) {
        setProfileError(error.pine);
      } else {
        setProfileError({
          message: errorMessage(error, "Profilierung fehlgeschlagen."),
        });
      }
    } finally {
      if (token === jobTokenRef.current && mountedRef.current) setJob("idle");
    }
  }

  function cancelJob() {
    jobTokenRef.current++;
    clientRef.current?.cancel();
    setJob("idle");
    setJobMessage("Berechnung abgebrochen. UI bleibt bedienbar.");
  }

  async function applyChartPreview() {
    const chart = chartRef.current;
    if (!chart) {
      setChartMessage("Chart ist noch nicht bereit.");
      return;
    }
    setChartApplying(true);
    setChartMessage("");
    const result = await chart.apply(normalizeSource(source), {});
    if (!mountedRef.current) return;
    setChartApplying(false);
    if (!result.ok) {
      setChartMessage(
        `Chart-Vorschau nicht aktualisiert: ${result.error?.message ?? "Pine-Fehler"}`,
      );
    } else {
      setChartMessage("Letzte gültige Chart-Vorschau aktiv.");
    }
  }

  const sortedBreakpoints = breakpoints;
  const nextBreakpoint =
    currentBar === null
      ? null
      : (sortedBreakpoints.find((value) => value > currentBar) ?? null);
  const lastBarIndex = bars ? bars.length - 1 : null;
  const currentBarInfo = currentBar !== null && bars ? bars[currentBar] : null;
  const busy = job !== "idle";
  const canStart = Boolean(
    bars && bars.length && seriesMeta && source.trim() && validSymbol && !busy && !pendingId,
  );
  const firstBreakpoint = sortedBreakpoints[0] ?? null;

  return (
    <div className="pine-module pine-debugger">
      <header className="pine-head pine-head-compact">
        <div>
          <h1>Pine Debugger</h1>
          <p>
            Bar-Haltepunkte, Variablen je Bar, Profilierung und harter Abbruch.
          </p>
        </div>
        <div className="pine-head-tags">
          <span className="pine-tag">Pine</span>
          <span className="pine-tag">Bar-Haltepunkt</span>
          <span className="pine-tag">Berechnung</span>
        </div>
      </header>

      {scriptError && (
        <div className="pine-banner pine-banner-error" role="alert">
          <span>{scriptError}</span>
        </div>
      )}
      {noScripts && !scriptError && (
        <div className="pine-banner pine-banner-info" role="status">
          <span>
            Noch keine Skripte gespeichert. Lege im Pine Studio ein Skript an –
            danach kannst du es hier Schritt für Schritt debuggen.
          </span>
          <Button onClick={() => go("D18")}>Zum Pine Studio</Button>
        </div>
      )}

      <div className="pine-debug-body">
        <aside className="pine-panel pine-debug-side">
          <section className="pine-result-section">
            <h2>Skript &amp; Daten</h2>
            <label className="pine-field">
              <span>Gespeichertes Skript</span>
              <select
                value={pendingId || selectedId}
                aria-busy={Boolean(pendingId)}
                onChange={(event) => void selectScript(event.target.value)}
                disabled={busy}
              >
                {!selectedId && !pendingId && <option disabled value="">{scripts.length ? "Skript wählen" : "Keine Skripte"}</option>}
                {scripts.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name} · V{entry.activeVersion}
                    {entry.archived ? " (archiviert)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <div className="pine-field-row">
              <label className="pine-field pine-grow">
                <span>Symbol</span>
                <input
                  list="pine-debug-symbols"
                  value={symbol}
                  onChange={(event) =>
                    setSymbol(event.target.value.trim().toUpperCase())
                  }
                  aria-label="Symbol"
                />
                <datalist id="pine-debug-symbols">
                  {[
                    ...new Set([activeSymbol, ...p.watchlist].filter(Boolean)),
                  ].map((entry) => (
                    <option key={entry} value={entry} />
                  ))}
                </datalist>
              </label>
              <label className="pine-field">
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
            </div>
            <p className="pine-muted pine-small">
              {barsLoading
                ? "Marktdaten werden geladen …"
                : barsError
                  ? barsError
                  : bars
                    ? `${bars.length} Bars geladen (Debugger) · ${seriesMeta?.feed ?? "—"} · ${seriesMeta?.currency ?? "—"} · geladen ${formatDateTime(barsFetchedAt, p.locale, p.zone)}`
                    : "Keine Marktdaten."}
            </p>
          </section>

          <section className="pine-result-section">
            <h2>Haltepunkte (Bar-Index)</h2>
            <p className="pine-muted pine-small">
              Pine führt Skripte barschrittweise aus. Ein Haltepunkt hält bei
              der gewählten Bar an; gerechnet wird ausschließlich mit Bars bis
              zu diesem Index. Beim Skriptwechsel werden Haltepunkte gelöscht.
            </p>
            <div className="pine-field-row">
              <label className="pine-field pine-grow">
                <span>Bar</span>
                <input
                  type="number"
                  min={0}
                  max={lastBarIndex ?? 0}
                  value={breakpointInput}
                  disabled={!source.trim() || !bars || busy || Boolean(pendingId)}
                  onChange={(event) => setBreakpointInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addBreakpoint();
                    }
                  }}
                  placeholder={
                    lastBarIndex !== null
                      ? `0 … ${lastBarIndex}`
                      : "erst Daten laden"
                  }
                  aria-label="Bar-Index für Haltepunkt"
                />
              </label>
              <Button onClick={addBreakpoint} disabled={!source.trim() || !bars || busy || Boolean(pendingId)}>
                <Plus />
                Setzen
              </Button>
            </div>
            <ul className="pine-breakpoints">
              {sortedBreakpoints.map((value) => (
                <li key={value}>
                  <span>
                    Bar #{value}
                    {bars?.[value]
                      ? ` · ${formatDateTime(bars[value]!.time, p.locale, p.zone)}`
                      : ""}
                  </span>
                  <button
                    type="button"
                    className="pine-icon-button"
                    aria-label={`Haltepunkt Bar ${value} entfernen`}
                    onClick={() =>
                      setBreakpoints((current) =>
                        current.filter((entry) => entry !== value),
                      )
                    }
                    disabled={busy}
                  >
                    <Trash2 />
                  </button>
                </li>
              ))}
              {!sortedBreakpoints.length && (
                <li className="pine-muted">Noch kein Haltepunkt gesetzt.</li>
              )}
            </ul>
            <div className="pine-actions pine-actions-wrap">
              <Button
                onClick={() =>
                  firstBreakpoint !== null && void runAtBar(firstBreakpoint)
                }
                disabled={!canStart || firstBreakpoint === null}
                className="primary"
              >
                <Bug />
                Debug starten
              </Button>
              <Button
                onClick={() =>
                  currentBar !== null && void runAtBar(currentBar + 1)
                }
                disabled={
                  !canStart ||
                  currentBar === null ||
                  lastBarIndex === null ||
                  currentBar >= lastBarIndex
                }
              >
                <StepForward />
                Nächster Bar
              </Button>
              <Button
                onClick={() =>
                  nextBreakpoint !== null && void runAtBar(nextBreakpoint)
                }
                disabled={!canStart || nextBreakpoint === null}
              >
                <Play />
                Nächster Haltepunkt
              </Button>
              <Button
                onClick={() =>
                  lastBarIndex !== null && void runAtBar(lastBarIndex)
                }
                disabled={!canStart || lastBarIndex === null}
              >
                Letzte Bar
              </Button>
            </div>
          </section>
        </aside>

        <div className="pine-panel pine-editor-panel">
          <div className="pine-editor-head">
            <div className="pine-field-row">
              <div className="pine-grow">
                <strong>{scriptName || "Kein Skript geladen"}</strong>
                {pendingId && <span role="status">Skript wird geladen …</span>}
                <span className="pine-muted pine-small">
                  {" "}
                  {!source.trim() ? "· leerer Editor" : !loadedSource
                    ? "· lokaler Entwurf (nicht gespeichert)"
                    : dirty ? "· lokale Änderungen (nicht gespeichert)"
                    : "· entspricht der geladenen gespeicherten Version"}
                </span>
              </div>
              <div className="pine-actions">
                <Button
                  onClick={() => void applyChartPreview()}
                  disabled={
                    !validSymbol || !source.trim() || chartApplying || busy || Boolean(pendingId)
                  }
                >
                  <Play />
                  {chartApplying ? "Lädt …" : "Im Chart anwenden"}
                </Button>
              </div>
            </div>
          </div>
          <PineEditor
            value={source}
            onChange={(value) => {
              if (pendingId) {
                scriptRequest.current?.abort();
                setPendingId("");
              }
              setSource(value);
            }}
            onReady={(api) => {
              editorRef.current = api;
            }}
            ariaLabel="Pine-Quelltext für Debugger"
            className="pine-editor-debug"
          />
          <div className="pine-editor-foot">
            {debugError?.line !== undefined && debugError && (
              <span className="pine-error-inline" role="alert">
                Fehler in Zeile {debugError.line}
                {debugError.column ? `, Spalte ${debugError.column}` : ""}
              </span>
            )}
            {chartMessage && <span>{chartMessage}</span>}
            {!dirty && !chartMessage && (
              <span className="pine-muted">
                Debugger ändert keine gespeicherten Versionen.
              </span>
            )}
          </div>
        </div>

        <aside className="pine-debug-right">
          <div className="pine-panel pine-chart-panel">
            {validSymbol ? (
              <PineChart
                ref={chartRef}
                symbol={symbol}
                interval={interval}
                locale={p.locale}
                zone={p.zone}
                availableBars={bars?.length}
                onRun={(run) => {
                  if (mountedRef.current)
                    setChartMessage(
                      `Chart-Vorschau: ${run.title || "Skript"} (${run.kind})`,
                    );
                }}
                className="pine-chart-fill"
              />
            ) : (
              <div className="pine-empty">
                <p>Symbol ungültig. Keine Kursdaten.</p>
              </div>
            )}
          </div>

          <section className="pine-panel pine-debug-result">
            <div className="pine-debug-result-scroll">
              <section className="pine-result-section">
                <header className="pine-panel-head">
                  <h2>Haltepunkt &amp; Variablen</h2>
                  {currentBar !== null && (
                    <span className="pine-tag">Bar #{currentBar}</span>
                  )}
                </header>
                {debugError && (
                  <div className="pine-error-box" role="alert">
                    <strong>Debug-Lauf nicht möglich</strong>
                    <span>{debugError.message}</span>
                    {debugError.line !== undefined && (
                      <small>
                        Zeile {debugError.line}
                        {debugError.column !== undefined
                          ? `, Spalte ${debugError.column}`
                          : ""}
                      </small>
                    )}
                  </div>
                )}
                {!debugData && !debugError && (
                  <p className="pine-muted">
                    Haltepunkt setzen und „Debug starten“. Die letzte gültige
                    Ansicht bleibt bei Fehlern stehen.
                  </p>
                )}
                {debugData && (
                  <>
                    <div className="pine-bar-facts">
                      <span>Index #{debugData.barIndex}</span>
                      <span>
                        {formatDateTime(debugData.barTime, p.locale, p.zone)}
                      </span>
                      <span>O {formatPrice(debugData.bar.open, p.locale)}</span>
                      <span>H {formatPrice(debugData.bar.high, p.locale)}</span>
                      <span>L {formatPrice(debugData.bar.low, p.locale)}</span>
                      <span>
                        C {formatPrice(debugData.bar.close, p.locale)}
                      </span>
                      <span>
                        Volumen{" "}
                        {formatNumber(debugData.bar.volume, 0, p.locale)}
                      </span>
                    </div>
                    <div className="pine-table-wrap pine-table-tall">
                      <table className="pine-table">
                        <thead>
                          <tr>
                            <th>Variable</th>
                            <th>Wert bei Bar #{debugData.barIndex}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {Object.entries(debugData.variables).map(
                            ([key, value]) => (
                              <tr key={key}>
                                <td>{key}</td>
                                <td title={showValue(value, p.locale)}>
                                  {showValue(value, p.locale)}
                                </td>
                              </tr>
                            ),
                          )}
                          {!Object.keys(debugData.variables).length && (
                            <tr>
                              <td colSpan={2}>Keine Variablen extrahiert.</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    <small className="pine-muted">
                      Laufzeit{" "}
                      {formatNumber(debugData.timings.runMs, 2, p.locale)} ms ·
                      Prepare{" "}
                      {formatNumber(debugData.timings.prepareMs, 2, p.locale)}{" "}
                      ms · Bars 0…{debugData.barIndex} von{" "}
                      {debugData.availableBars} · Prüfsumme{" "}
                      {debugData.scriptHash.slice(0, 12)}…
                    </small>
                  </>
                )}
              </section>

              {debugData && (
                <section className="pine-result-section">
                  <h2>Plots &amp; Strategie</h2>
                  <div className="pine-table-wrap">
                    <table className="pine-table">
                      <thead>
                        <tr>
                          <th>Plot</th>
                          <th>Wert</th>
                        </tr>
                      </thead>
                      <tbody>
                        {debugData.plots.map((plot) => (
                          <tr key={plot.key}>
                            <td>{plot.key}</td>
                            <td>{showValue(plot.value, p.locale)}</td>
                          </tr>
                        ))}
                        {!debugData.plots.length && (
                          <tr>
                            <td colSpan={2}>Keine Plots.</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {debugData.strategy && (
                    <div className="pine-metric-grid pine-metric-grid-compact">
                      <div>
                        <span>Equity</span>
                        <strong>
                          {formatNumber(debugData.strategy.equity, 2, p.locale)}
                        </strong>
                      </div>
                      <div>
                        <span>Position</span>
                        <strong>
                          {formatNumber(
                            debugData.strategy.position,
                            2,
                            p.locale,
                          )}
                        </strong>
                      </div>
                      <div>
                        <span>Netto</span>
                        <strong>
                          {formatNumber(
                            debugData.strategy.netProfit,
                            2,
                            p.locale,
                          )}
                        </strong>
                      </div>
                      <div>
                        <span>Offen</span>
                        <strong>
                          {formatNumber(
                            debugData.strategy.openProfit,
                            2,
                            p.locale,
                          )}
                        </strong>
                      </div>
                    </div>
                  )}
                  {debugData.warnings.length > 0 && (
                    <div className="pine-warning-box">
                      <strong>Warnungen ({debugData.warnings.length})</strong>
                      <ul>
                        {debugData.warnings
                          .slice(0, 5)
                          .map((warning, index) => (
                            <li key={`${warning.bar}-${index}`}>
                              Bar {warning.bar}: {warning.message}
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}
              {currentBarInfo && (
                <section className="pine-result-section">
                  <h2>Grenzen dieser Ansicht</h2>
                  <ul className="pine-notes">
                    <li>
                      Haltepunkte gelten je Bar, nicht je Quellzeile. Pine
                      bietet keine Zeilen-Instrumentierung.
                    </li>
                    <li>
                      request.security wird auf den Simulationszeitpunkt der
                      jeweiligen Bar beschnitten.
                    </li>
                    <li>
                      Börsenzeitzone und Handelskalender liefert die Markt-API
                      nicht; Schlusszeiten sind Näherungen.
                    </li>
                  </ul>
                </section>
              )}
              <section className="pine-result-section">
                <h2>Profiler &amp; Abbruch</h2>
                <div className="pine-actions pine-actions-wrap">
                  <Button
                    onClick={() => void runProfile()}
                    disabled={!canStart || !bars || bars.length < 2}
                  >
                    <Activity />
                    Profil erstellen
                  </Button>
                  <Button
                    className="danger"
                    onClick={cancelJob}
                    disabled={!busy}
                  >
                    <CircleStop />
                    Berechnung abbrechen
                  </Button>
                </div>
                <p className="pine-status" role="status">
                  {job === "debug"
                    ? "Debugger rechnet …"
                    : job === "profile"
                      ? "Profilierung rechnet …"
                      : jobMessage || "Bereit."}
                </p>
                {profileError && (
                  <div className="pine-error-box" role="alert">
                    <strong>Profilierung nicht möglich</strong>
                    <span>{profileError.message}</span>
                  </div>
                )}
                {profile && (
                  <div className="pine-profile-box">
                    <div>
                      <span>Bars</span>
                      <strong>{profile.bars}</strong>
                    </div>
                    <div>
                      <span>Durchläufe</span>
                      <strong>{profile.repeats}</strong>
                    </div>
                    <div>
                      <span>Prepare</span>
                      <strong>
                        {formatNumber(profile.timings.prepareMs, 2, p.locale)}{" "}
                        ms
                      </strong>
                    </div>
                    <div>
                      <span>Lauf min / Ø / max</span>
                      <strong>
                        {formatNumber(profile.timings.minRunMs, 2, p.locale)} /{" "}
                        {formatNumber(profile.timings.avgRunMs, 2, p.locale)} /{" "}
                        {formatNumber(profile.timings.maxRunMs, 2, p.locale)} ms
                      </strong>
                    </div>
                    <div>
                      <span>Extraktion</span>
                      <strong>
                        {formatNumber(profile.timings.extractMs, 2, p.locale)}{" "}
                        ms
                      </strong>
                    </div>
                    <div>
                      <span>Gesamt</span>
                      <strong>
                        {formatNumber(profile.timings.totalMs, 2, p.locale)} ms
                      </strong>
                    </div>
                    <small className="pine-muted">
                      Gemessen mit performance.now() im Berechnung; drei
                      Durchläufe ab dem zweiten mit warmem Datenprovider. Keine
                      Quellzeilen-Instrumentierung. Alerts: {profile.alerts} ·{" "}
                      {profile.declaration}
                    </small>
                  </div>
                )}
              </section>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
