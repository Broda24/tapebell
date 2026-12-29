import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DraftContext } from "../drafts";
import { Archive, Play, Plus, RefreshCw, Save, RotateCcw } from "lucide-react";
import type { ScriptRun } from "@luxalgo/vela";
import { Button } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import { PineChart, type AppliedMeta, type PineChartHandle } from "./chart";
import { PineEditor, type PineEditorApi } from "./Editor";
import { SCRIPT_TEMPLATES, templateById } from "./samples";
import {
  errorMessage,
  formatDateTime,
  formatNumber,
  formatPrice,
  intervalLabel,
  INTERVAL_OPTIONS,
  normalizeSource,
  parseInputsJson,
  pineScriptsApi,
  SYMBOL_PATTERN,
  type BacktestWarning,
  type PineError,
  type ScriptDetail,
  type ScriptSummary,
  type StrategySummaryResult,
} from "./types";

interface PreviewTrade {
  id: string;
  side: "long" | "short";
  qty: number;
  entryTime: number;
  entryPrice: number;
  exitTime?: number;
  exitPrice?: number;
  open: boolean;
  pnl: number | null;
}

interface PreviewData {
  meta: AppliedMeta;
  title: string;
  kind: "indicator" | "strategy";
  plots: Array<{ key: string; value: number | null }>;
  inputSchema: AppliedMeta["inputSchema"];
  varsCount: number;
  strategy: StrategySummaryResult | null;
  trades: PreviewTrade[];
  warnings: BacktestWarning[];
  ranAt: number;
}

function summaryFromRun(run: ScriptRun): StrategySummaryResult | null {
  if (!run.strategy) return null;
  const s = run.strategy;
  return {
    initialCapital: s.initialCapital,
    equity: s.equity,
    netProfit: s.netPnl,
    openProfit: s.openPnl,
    grossProfit: s.grossProfit,
    grossLoss: s.grossLoss,
    maxDrawdown: s.maxDrawdown,
    maxDrawdownPercent: null,
    maxRunup: s.maxRunup,
    closedTrades: s.wins + s.losses + s.even,
    openTrades: s.position === 0 ? 0 : 1,
    wins: s.wins,
    losses: s.losses,
    even: s.even,
    cagr: s.cagr ?? null,
    sharpe: s.sharpe ?? null,
    sortino: s.sortino ?? null,
    buyHoldPnl: s.buyHoldPnl ?? null,
    buyHoldPct: s.buyHoldPct ?? null,
    outperformance: s.outperformance ?? null,
    accountCurrency: "",
  };
}

export function PineStudio({ p, symbol: activeSymbol }: FeatureProps) {
  const drafts = useContext(DraftContext);
  const [resume] = useState(() => drafts?.current.studio);
  const [scripts, setScripts] = useState<ScriptSummary[]>([]);
  const [loadingScripts, setLoadingScripts] = useState(true);
  const [scriptError, setScriptError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(resume?.detail?.script.id ?? null);
  const [detail, setDetail] = useState<ScriptDetail | null>(resume?.detail ?? null);
  const [isNew, setIsNew] = useState(Boolean(resume && !resume.detail));
  const [templateId, setTemplateId] = useState(resume?.templateId ?? SCRIPT_TEMPLATES[0]!.id);
  const [name, setName] = useState(resume?.name ?? SCRIPT_TEMPLATES[0]!.label);
  const [description, setDescription] = useState(
    resume?.description ?? SCRIPT_TEMPLATES[0]!.description,
  );
  const [source, setSource] = useState(resume?.source ?? SCRIPT_TEMPLATES[0]!.source);
  const [inputsJson, setInputsJson] = useState(resume?.inputsJson ?? "{}");
  const [dirty, setDirty] = useState(resume?.dirty ?? false);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [error, setError] = useState<PineError | null>(null);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [symbol, setSymbol] = useState(() => {
    const initial = resume?.symbol ?? (activeSymbol || p.watchlist[0] || "");
    return initial.toUpperCase();
  });
  const [interval, setInterval] = useState(resume?.interval ?? "D");
  const [rightTab, setRightTab] = useState<"preview" | "versions">("preview");

  const chartRef = useRef<PineChartHandle>(null);
  const editorRef = useRef<PineEditorApi | null>(null);
  const runTokenRef = useRef(0);
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    if (!drafts) return;
    drafts.current.studio = dirty || inputsJson !== "{}" ? {
      detail, templateId, name, description, source, inputsJson, symbol, interval, dirty,
    } : undefined;
  }, [drafts, detail, templateId, name, description, source, inputsJson, symbol, interval, dirty]);

  const validSymbol = SYMBOL_PATTERN.test(symbol);
  const activeVersion = detail?.versions.find((entry) => entry.active) ?? null;

  useEffect(() => {
    if (error) setRightTab("preview");
  }, [error]);

  const refreshList = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await pineScriptsApi.list(signal);
      if (signal?.aborted) return [];
      const list = response.scripts;
      setScripts(list);
      setScriptError("");
      return list;
    } catch (err) {
      if (!signal?.aborted)
        setScriptError(errorMessage(err, "Skriptbibliothek nicht verfügbar."));
      return [];
    } finally {
      if (!signal?.aborted) setLoadingScripts(false);
    }
  }, []);

  const updateSummary = useCallback((next: ScriptDetail) => {
    setScripts((current) => {
      const exists = current.some((entry) => entry.id === next.script.id);
      const merged = exists
        ? current.map((entry) =>
            entry.id === next.script.id ? next.script : entry,
          )
        : [next.script, ...current];
      return merged.sort(
        (a, b) =>
          Number(a.archived) - Number(b.archived) || b.updatedAt - a.updatedAt,
      );
    });
  }, []);

  const applyToChart = useCallback(
    async (
      nextSource: string,
      inputs: Record<string, string | number | boolean> = {},
    ) => {
      const chart = chartRef.current;
      if (!chart) {
        setError({
          message:
            "Kein Chart verfügbar. Bitte zuerst ein gültiges Symbol wählen.",
        });
        return false;
      }
      setApplying(true);
      setPreviewLoading(true);
      setActionMessage("");
      const result = await chart.apply(nextSource, inputs);
      if (!mountedRef.current) return false;
      setApplying(false);
      if (!result.ok) {
        const parsed = result.error ?? {
          message: "Pine-Skript fehlgeschlagen.",
        };
        setPreviewLoading(false);
        setError(parsed);
        if (parsed.line)
          editorRef.current?.focusPosition(parsed.line, parsed.column);
        return false;
      }
      setError(null);
      return true;
    },
    [],
  );

  const loadScript = useCallback(
    async (id: string, initialLoad = false) => {
      setLoadingScripts(true);
      try {
        const next = await pineScriptsApi.get(id);
        if (!mountedRef.current || (initialLoad && drafts?.current.studio)) return;
        const active =
          next.versions.find((entry) => entry.active) ?? next.versions[0];
        if (!active) throw new Error("Skript hat keine Version.");
        setDetail(next);
        setIsNew(false);
        setSelectedId(next.script.id);
        try {
          localStorage.setItem("tapebell.pine.selected", next.script.id);
        } catch {
          // optional
        }
        setName(next.script.name);
        setDescription(next.script.description);
        setSource(active.source);
        setInputsJson("{}");
        setDirty(false);
        setError(null);
        setActionMessage("");
        updateSummary(next);
        void applyToChart(active.source, {});
      } catch (err) {
        if (mountedRef.current)
          setScriptError(
            errorMessage(err, "Skript konnte nicht geladen werden."),
          );
      } finally {
        if (mountedRef.current) setLoadingScripts(false);
      }
    },
    [applyToChart, updateSummary, drafts],
  );

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    void (async () => {
      const list = await refreshList(controller.signal);
      if (controller.signal.aborted || resume || drafts?.current.studio) return;
      let preferred: string | null = null;
      try {
        preferred = localStorage.getItem("tapebell.pine.selected");
      } catch {
        preferred = null;
      }
      const found =
        list.find((entry) => entry.id === preferred) ??
        list.find((entry) => !entry.archived) ??
        null;
      if (found) void loadScript(found.id, true);
      else setIsNew(true);
    })();
    return () => {
      mountedRef.current = false;
      controller.abort();
    };
  }, [loadScript, refreshList, resume, drafts]);

  const handleRun = useCallback(async (run: ScriptRun, meta: AppliedMeta) => {
    const token = ++runTokenRef.current;
    const strategy = summaryFromRun(run);
    let trades: PreviewTrade[] = [];
    if (run.kind === "strategy") {
      try {
        const rawTrades = await run.trades();
        trades = rawTrades.slice(0, 500).map((trade) => ({
          id: trade.id,
          side: trade.side,
          qty: trade.qty,
          entryTime: trade.entry.time,
          entryPrice: trade.entry.price,
          exitTime: trade.exit?.time,
          exitPrice: trade.exit?.price,
          open: trade.open,
          pnl:
            typeof trade.pnl === "number" && Number.isFinite(trade.pnl)
              ? trade.pnl
              : null,
        }));
      } catch {
        trades = [];
      }
    }
    if (!mountedRef.current || token !== runTokenRef.current) return;
    const plots = Object.entries(run.plots)
      .slice(0, 30)
      .map(([key, value]) => ({
        key,
        value:
          typeof value === "number" && Number.isFinite(value) ? value : null,
      }));
    setPreview({
      meta,
      title: run.title || "Ohne Titel",
      kind: run.kind,
      plots,
      inputSchema: meta.inputSchema,
      varsCount: Object.keys(run.vars).length,
      strategy,
      trades,
      warnings: run.warnings.slice(0, 20).map((warning) => ({
        message: warning.message,
        method: warning.method,
        bar: warning.bar,
      })),
      ranAt: Date.now(),
    });
    setPreviewLoading(false);
    setError(null);
  }, []);

  function startNew(template = templateById(templateId)) {
    chartRef.current?.removeScript();
    setDetail(null);
    setSelectedId(null);
    setIsNew(true);
    setTemplateId(template.id);
    setName(template.label);
    setDescription(template.description);
    setSource(template.source);
    setInputsJson("{}");
    setDirty(false);
    setError(null);
    setPreview(null);
    setPreviewLoading(false);
    setActionMessage("");
    runTokenRef.current++;
  }

  function chooseTemplate(nextId: string) {
    const template = templateById(nextId);
    setTemplateId(template.id);
    setName(template.label);
    setDescription(template.description);
    setSource(template.source);
    setInputsJson("{}");
    setDirty(true);
    setError(null);
  }

  function validateDraft(): string | null {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 80)
      return "Name muss 1 bis 80 Zeichen lang sein.";
    if (description.trim().length > 320)
      return "Beschreibung darf höchstens 320 Zeichen lang sein.";
    const normalized = normalizeSource(source);
    if (!normalized.trim()) return "Quelltext fehlt.";
    if (normalized.length > 100_000)
      return "Quelltext ist zu lang (maximal 100.000 Zeichen).";
    if (!/(^|\n)[ \t]*(indicator|strategy)\s*\(/.test(normalized)) {
      return "Pine-Deklaration indicator() oder strategy() fehlt.";
    }
    return null;
  }

  async function save() {
    const validation = validateDraft();
    if (validation) {
      setError({ message: validation });
      return;
    }
    if (!isNew && detail && !dirty) {
      setActionMessage("Keine Änderungen zum Speichern.");
      return;
    }
    setSaving(true);
    setActionMessage("");
    try {
      const normalized = normalizeSource(source);
      let next: ScriptDetail;
      if (isNew) {
        next = await pineScriptsApi.create({
          name: name.trim(),
          description: description.trim(),
          source: normalized,
        });
      } else if (detail) {
        next = await pineScriptsApi.addVersion(detail.script.id, {
          name: name.trim(),
          description: description.trim(),
          source: normalized,
        });
      } else {
        throw new Error("Kein Skript ausgewählt.");
      }
      if (!mountedRef.current) return;
      setDetail(next);
      setIsNew(false);
      setSelectedId(next.script.id);
      try {
        localStorage.setItem("tapebell.pine.selected", next.script.id);
      } catch {
        // optional
      }
      setName(next.script.name);
      setDescription(next.script.description);
      const active = next.versions.find((entry) => entry.active);
      if (active) setSource(active.source);
      setDirty(false);
      updateSummary(next);
      setActionMessage(`Version ${next.script.activeVersion} gespeichert.`);
    } catch (err) {
      if (mountedRef.current) {
        setError({
          message: `Speichern fehlgeschlagen: ${errorMessage(err)}. Profil eventuell zuerst synchronisieren oder Eingaben prüfen.`,
        });
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  async function restore(version: number) {
    if (!detail) return;
    setSaving(true);
    setActionMessage("");
    try {
      const next = await pineScriptsApi.restore(detail.script.id, { version });
      if (!mountedRef.current) return;
      const active = next.versions.find((entry) => entry.active);
      setDetail(next);
      setName(next.script.name);
      setDescription(next.script.description);
      if (active) setSource(active.source);
      setDirty(false);
      setError(null);
      updateSummary(next);
      setActionMessage(
        `Version ${version} als neue Version ${next.script.activeVersion} wiederhergestellt.`,
      );
      if (active) {
        const parsedInputs = parseInputsJson(inputsJson);
        void applyToChart(
          active.source,
          parsedInputs.ok ? parsedInputs.value : {},
        );
      }
    } catch (err) {
      if (mountedRef.current)
        setError({
          message: `Wiederherstellen fehlgeschlagen: ${errorMessage(err)}`,
        });
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  async function archive() {
    if (!detail || isNew) return;
    setSaving(true);
    try {
      const next = await pineScriptsApi.archive(detail.script.id, {
        archived: !detail.script.archived,
      });
      if (!mountedRef.current) return;
      setDetail(next);
      updateSummary(next);
      setActionMessage(
        next.script.archived ? "Skript archiviert." : "Skript reaktiviert.",
      );
    } catch (err) {
      if (mountedRef.current)
        setError({
          message: `Archivieren fehlgeschlagen: ${errorMessage(err)}`,
        });
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  function useCurrentSource() {
    const parsedInputs = parseInputsJson(inputsJson);
    if (!parsedInputs.ok) {
      setError({ message: `Eingaben: ${parsedInputs.error}` });
      return;
    }
    void applyToChart(source, parsedInputs.value);
  }

  const currentInputs = parseInputsJson(inputsJson);
  const previewStale =
    preview !== null &&
    (preview.meta.source !== normalizeSource(source) ||
      !currentInputs.ok ||
      JSON.stringify(preview.meta.inputs) !==
        JSON.stringify(currentInputs.value));
  const editorErrorLine = error?.line ?? null;
  const statusText = applying
    ? "Pine-Berechnung läuft …"
    : dirty
      ? "Ungespeicherte Änderungen"
      : isNew
        ? "Neuer Entwurf (noch nicht gespeichert)"
        : detail
          ? `Aktive Version ${detail.script.activeVersion}${activeVersion ? ` · ${activeVersion.hash.slice(0, 12)}` : ""}`
          : "Bereit";

  return (
    <div className="pine-module pine-studio">
      <header className="pine-head pine-head-compact">
        <div>
          <h1>Pine Studio</h1>
          <p>
            Pine-Skripte bearbeiten, versionieren und auf Marktdaten ausführen.
          </p>
        </div>
        <div className="pine-head-tags">
          <span className="pine-tag">Pine</span>
          <span className="pine-tag">Editor</span>
        </div>
      </header>

      {scriptError && (
        <div className="pine-banner pine-banner-error" role="alert">
          <span>{scriptError}</span>
          <Button onClick={() => void refreshList()}>
            <RefreshCw />
            Erneut laden
          </Button>
        </div>
      )}

      <div className="pine-studio-toolbar">
        <label className="pine-field pine-studio-name">
          <span>Name</span>
          <input
            value={name}
            maxLength={80}
            onChange={(event) => {
              setName(event.target.value);
              setDirty(true);
            }}
            aria-label="Skriptname"
          />
        </label>
        {isNew && (
          <label className="pine-field pine-studio-template">
            <span>Vorlage</span>
            <select
              value={templateId}
              onChange={(event) => chooseTemplate(event.target.value)}
              aria-label="Skriptvorlage"
              title={templateById(templateId).label}
            >
              {SCRIPT_TEMPLATES.map((template) => (
                <option
                  key={template.id}
                  value={template.id}
                  title={`${template.label} – ${template.description}`}
                >
                  {template.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="pine-field pine-studio-symbol">
          <span>Symbol</span>
          <input
            list="pine-studio-symbols"
            value={symbol}
            onChange={(event) =>
              setSymbol(event.target.value.trim().toUpperCase())
            }
            placeholder="z. B. AAPL"
            aria-label="Symbol"
          />
          <datalist id="pine-studio-symbols">
            {[...new Set([activeSymbol, ...p.watchlist].filter(Boolean))].map(
              (entry) => (
                <option key={entry} value={entry} />
              ),
            )}
          </datalist>
        </label>
        <label className="pine-field pine-studio-interval">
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
        <span
          className={`pine-kind-badge ${isStrategySource(source) ? "pine-kind-strategy" : ""}`}
          title="Skriptart aus der Deklaration"
        >
          {isStrategySource(source) ? "Strategie" : "Indikator"}
        </span>
        <div className="pine-actions pine-studio-actions">
          <Button
            onClick={useCurrentSource}
            disabled={applying || saving || !validSymbol}
            className="primary"
          >
            <Play />
            {applying ? "Rechnet …" : "Anwenden"}
          </Button>
          <Button
            onClick={() => void save()}
            disabled={saving || applying || (!isNew && !dirty)}
          >
            <Save />
            {saving ? "Speichert …" : isNew ? "Speichern" : "Neue Version"}
          </Button>
          {!isNew && detail && (
            <Button
              onClick={() => void archive()}
              disabled={saving}
              title={
                detail.script.archived
                  ? "Skript reaktivieren"
                  : "Skript archivieren"
              }
            >
              <Archive />
              {detail.script.archived ? "Reaktivieren" : "Archivieren"}
            </Button>
          )}
        </div>
        <details className="pine-studio-more">
          <summary>Beschreibung &amp; Eingaben</summary>
          <div className="pine-more-body">
            <label className="pine-field">
              <span>Beschreibung</span>
              <input
                value={description}
                maxLength={320}
                onChange={(event) => {
                  setDescription(event.target.value);
                  setDirty(true);
                }}
                aria-label="Beschreibung"
              />
            </label>
            <label className="pine-field">
              <span>
                Eingaben für Vorschau (Titel → Wert; nur für die Vorschau)
              </span>
              <input
                value={inputsJson}
                onChange={(event) => setInputsJson(event.target.value)}
                spellCheck={false}
                placeholder='{"Laenge": 14}'
                aria-label="Eingaben für Vorschau"
              />
            </label>
            <div className="pine-more-foot">
              <span
                className={`pine-kind-badge ${
                  !currentInputs.ok ? "pine-kind-error" : ""
                }`}
                title={
                  currentInputs.ok
                    ? "Wird bei „Anwenden“ für die Vorschau übernommen."
                    : currentInputs.error
                }
              >
                {currentInputs.ok
                  ? `${Object.keys(currentInputs.value).length} Override(s)`
                  : "Eingabe ungültig"}
              </span>
              {!validSymbol && (
                <span className="pine-error-inline">
                  Symbol ungültig: erlaubt sind A–Z, 0–9 und . : ^ / -
                </span>
              )}
            </div>
          </div>
        </details>
      </div>

      <div className="pine-studio-body">
        <aside className="pine-panel pine-library">
          <header className="pine-panel-head">
            <h2>Skriptbibliothek</h2>
            <Button onClick={() => startNew()} disabled={saving}>
              <Plus />
              Neu
            </Button>
          </header>
          <div className="pine-library-list">
            {loadingScripts && !scripts.length && (
              <p className="pine-muted">Skripte werden geladen …</p>
            )}
            {!loadingScripts && !scripts.length && (
              <p className="pine-muted">
                Noch keine Skripte. Lege über „Neu“ ein Skript aus einer Vorlage
                an.
              </p>
            )}
            {scripts.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`pine-script-item ${selectedId === entry.id ? "pine-selected" : ""}`}
                onClick={() => void loadScript(entry.id)}
                disabled={saving}
                title={entry.description || entry.name}
              >
                <strong>{entry.name}</strong>
                <span>
                  {entry.kind === "strategy" ? "Strategie" : "Indikator"} · V
                  {entry.activeVersion}
                  {entry.archived ? " · archiviert" : ""}
                </span>
              </button>
            ))}
          </div>
          <footer className="pine-library-foot">
            <p>Nur eigene vertrauenswürdige Skripte ausführen.</p>
          </footer>
        </aside>

        <section className="pine-panel pine-editor-panel">
          <div className="pine-editor-head pine-editor-head-compact">
            <div className="pine-editor-title">
              <strong>Quelltext</strong>
              <span className="pine-muted pine-small">
                {detail
                  ? `${detail.script.name} · V${detail.script.activeVersion}`
                  : isNew
                    ? "Neuer Entwurf"
                    : "Kein Skript"}
              </span>
            </div>
            {!validSymbol && (
              <span className="pine-error-inline">Symbol ungültig</span>
            )}
          </div>
          <PineEditor
            value={source}
            onChange={(next) => {
              setSource(next);
              setDirty(true);
            }}
            onReady={(api) => {
              editorRef.current = api;
            }}
            ariaLabel="Pine-Quelltext"
            className="pine-editor-studio"
          />
          <div className="pine-editor-foot">
            <span className={`pine-status ${dirty ? "pine-status-dirty" : ""}`}>
              {statusText}
            </span>
            {editorErrorLine !== null && error && (
              <span className="pine-error-inline" role="alert">
                Fehler in Zeile {editorErrorLine}
                {error.column ? `, Spalte ${error.column}` : ""}
              </span>
            )}
            {actionMessage && <span role="status">{actionMessage}</span>}
          </div>
        </section>

        <aside className="pine-studio-right">
          <section className="pine-panel pine-chart-panel">
            <header className="pine-panel-head">
              <h2>Chartvorschau</h2>
              <span className="pine-muted pine-small">
                {validSymbol
                  ? `${symbol} · ${intervalLabel(interval)} · geladene Marktdaten`
                  : "Kein gültiges Symbol"}
              </span>
            </header>
            {validSymbol ? (
              <PineChart
                ref={chartRef}
                symbol={symbol}
                interval={interval}
                locale={p.locale}
                zone={p.zone}
                onRun={(run, meta) => void handleRun(run, meta)}
                className="pine-chart-fill"
              />
            ) : (
              <div className="pine-empty">
                <p>
                  Kein gültiges Symbol gewählt. Es werden keine Kursdaten
                  dargestellt.
                </p>
              </div>
            )}
          </section>

          <section className="pine-panel pine-result-panel pine-studio-results">
            <header className="pine-panel-head pine-result-tabs">
              <div className="pine-seg" role="tablist" aria-label="Ergebnis">
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === "preview"}
                  className={rightTab === "preview" ? "pine-seg-active" : ""}
                  onClick={() => setRightTab("preview")}
                >
                  Ergebnis
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === "versions"}
                  className={rightTab === "versions" ? "pine-seg-active" : ""}
                  onClick={() => setRightTab("versions")}
                >
                  Versionen ({detail?.versions.length ?? 0})
                </button>
              </div>
              {previewLoading && <span className="pine-status">Lädt …</span>}
            </header>
            <div className="pine-result-scroll">
              {rightTab === "preview" && (
                <section className="pine-result-section">
                  {error && (
                    <div className="pine-error-box" role="alert">
                      <strong>Pine-/Eingabefehler</strong>
                      <span>{error.message}</span>
                      {error.line !== undefined && (
                        <small>
                          Zeile {error.line}
                          {error.column !== undefined
                            ? `, Spalte ${error.column}`
                            : ""}
                        </small>
                      )}
                      {preview && (
                        <small>
                          Die letzte gültige Vorschau bleibt im Chart und in
                          dieser Liste erhalten.
                        </small>
                      )}
                    </div>
                  )}
                  {!preview && !error && !previewLoading && (
                    <p className="pine-muted pine-small">
                      Noch keine gültige Vorschau. Symbol wählen und Skript
                      anwenden; fehlerhafte Skripte liefern keine erfundenen
                      Ergebnisse.
                    </p>
                  )}
                  {preview && (
                    <div className="pine-preview">
                      <div className="pine-preview-head">
                        <strong>{preview.title}</strong>
                        <span
                          className={`pine-tag ${preview.kind === "strategy" ? "pine-tag-strategy" : ""}`}
                        >
                          {preview.kind === "strategy"
                            ? "Strategie"
                            : "Indikator"}
                        </span>
                        {previewStale && (
                          <span className="pine-tag pine-tag-warn">
                            Letzte gültige Vorschau · Entwurf geändert
                          </span>
                        )}
                      </div>
                      <small className="pine-muted">
                        Angewendet{" "}
                        {formatDateTime(preview.ranAt, p.locale, p.zone)} ·{" "}
                        {preview.inputSchema.length === 1
                          ? "1 Eingabe im Skript"
                          : `${preview.inputSchema.length} Eingaben im Skript`}
                        {Object.keys(preview.meta.inputs).length > 0 &&
                          ` · ${Object.keys(preview.meta.inputs).length} Override(s)`}{" "}
                        · {preview.varsCount} Variablen
                      </small>
                      {preview.inputSchema.length > 0 && (
                        <details className="pine-input-details">
                          <summary>
                            Skript-Eingaben ({preview.inputSchema.length})
                          </summary>
                          <ul>
                            {preview.inputSchema.map((input) => {
                              const overrideKey =
                                input.key in preview.meta.inputs
                                  ? input.key
                                  : input.title in preview.meta.inputs
                                    ? input.title
                                    : null;
                              return (
                                <li key={input.key}>
                                  <code>{input.key}</code>{" "}
                                  {input.title !== input.key
                                    ? `${input.title} · `
                                    : ""}
                                  Standard{" "}
                                  {formatInputValue(input.defval, p.locale)}
                                  {overrideKey
                                    ? ` · Override ${formatInputValue(preview.meta.inputs[overrideKey]!, p.locale)}`
                                    : ""}
                                </li>
                              );
                            })}
                          </ul>
                        </details>
                      )}

                      {preview.strategy && (
                        <div className="pine-metric-grid">
                          <div>
                            <span>Equity</span>
                            <strong>
                              {formatNumber(
                                preview.strategy.equity,
                                2,
                                p.locale,
                              )}
                            </strong>
                          </div>
                          <div>
                            <span>Netto-P&amp;L</span>
                            <strong
                              className={
                                preview.strategy.netProfit !== null &&
                                preview.strategy.netProfit < 0
                                  ? "pine-neg"
                                  : ""
                              }
                            >
                              {formatNumber(
                                preview.strategy.netProfit,
                                2,
                                p.locale,
                              )}
                            </strong>
                          </div>
                          <div>
                            <span>Offen</span>
                            <strong>
                              {formatNumber(
                                preview.strategy.openProfit,
                                2,
                                p.locale,
                              )}
                            </strong>
                          </div>
                          <div>
                            <span>Max. Drawdown</span>
                            <strong>
                              {formatNumber(
                                preview.strategy.maxDrawdown,
                                2,
                                p.locale,
                              )}
                            </strong>
                          </div>
                          <div>
                            <span>Abgeschlossen</span>
                            <strong>{preview.strategy.closedTrades}</strong>
                          </div>
                          <div>
                            <span>Gewinn / Verlust</span>
                            <strong>
                              {preview.strategy.wins} /{" "}
                              {preview.strategy.losses}
                            </strong>
                          </div>
                        </div>
                      )}

                      {preview.kind === "indicator" && (
                        <div className="pine-table-wrap">
                          <table className="pine-table">
                            <thead>
                              <tr>
                                <th>Plot</th>
                                <th>Aktueller Wert</th>
                              </tr>
                            </thead>
                            <tbody>
                              {preview.plots.map((plot) => (
                                <tr key={plot.key}>
                                  <td>{plot.key}</td>
                                  <td>{formatPrice(plot.value, p.locale)}</td>
                                </tr>
                              ))}
                              {!preview.plots.length && (
                                <tr>
                                  <td colSpan={2}>
                                    Skript liefert keine benannten Plots.
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {preview.kind === "strategy" && (
                        <>
                          <h3 className="pine-subhead">
                            Handelsliste ({preview.trades.length})
                          </h3>
                          <div className="pine-table-wrap pine-table-tall">
                            <table className="pine-table">
                              <thead>
                                <tr>
                                  <th>Seite</th>
                                  <th>Menge</th>
                                  <th>Einstieg</th>
                                  <th>Ausstieg</th>
                                  <th>P&amp;L</th>
                                </tr>
                              </thead>
                              <tbody>
                                {preview.trades.map((trade) => (
                                  <tr key={trade.id}>
                                    <td>
                                      {trade.side === "long" ? "Long" : "Short"}
                                    </td>
                                    <td>
                                      {formatNumber(trade.qty, 2, p.locale)}
                                    </td>
                                    <td>
                                      {formatPrice(trade.entryPrice, p.locale)}
                                      <small>
                                        {formatDateTime(
                                          trade.entryTime,
                                          p.locale,
                                          p.zone,
                                        )}
                                      </small>
                                    </td>
                                    <td>
                                      {trade.open
                                        ? "offen"
                                        : formatPrice(
                                            trade.exitPrice,
                                            p.locale,
                                          )}
                                      {!trade.open && (
                                        <small>
                                          {formatDateTime(
                                            trade.exitTime,
                                            p.locale,
                                            p.zone,
                                          )}
                                        </small>
                                      )}
                                    </td>
                                    <td
                                      className={
                                        trade.pnl !== null && trade.pnl < 0
                                          ? "pine-neg"
                                          : ""
                                      }
                                    >
                                      {formatNumber(trade.pnl, 2, p.locale)}
                                    </td>
                                  </tr>
                                ))}
                                {!preview.trades.length && (
                                  <tr>
                                    <td colSpan={5}>
                                      Keine Trades in den geladenen Bars.
                                    </td>
                                  </tr>
                                )}
                              </tbody>
                            </table>
                          </div>
                        </>
                      )}

                      {preview.warnings.length > 0 && (
                        <div className="pine-warning-box">
                          <strong>
                            Hinweise der Engine ({preview.warnings.length})
                          </strong>
                          <ul>
                            {preview.warnings
                              .slice(0, 5)
                              .map((warning, index) => (
                                <li key={`${warning.bar}-${index}`}>
                                  Bar {warning.bar}: {warning.message}
                                </li>
                              ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              )}

              {rightTab === "versions" && (
                <section className="pine-result-section pine-versions">
                  {!detail && (
                    <p className="pine-muted pine-small">
                      Noch keine gespeicherte Version.
                    </p>
                  )}
                  {detail && (
                    <ul className="pine-version-list">
                      {detail.versions.map((version) => (
                        <li
                          key={version.version}
                          className={
                            version.active ? "pine-active-version" : ""
                          }
                        >
                          <div>
                            <strong>V{version.version}</strong>
                            {version.active && (
                              <span className="pine-tag">aktiv</span>
                            )}
                            <small>
                              {formatDateTime(
                                version.createdAt * 1000,
                                p.locale,
                                p.zone,
                              )}
                            </small>
                            <code title={version.hash}>
                              {version.hash.slice(0, 16)}…
                            </code>
                          </div>
                          {!version.active && (
                            <Button
                              onClick={() => void restore(version.version)}
                              disabled={saving || applying}
                            >
                              <RotateCcw />
                              Wiederherstellen
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="pine-muted pine-small">
                    Wiederherstellen kopiert eine frühere Version als neue
                    aktive Version; frühere Versionen bleiben unverändert.
                  </p>
                </section>
              )}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

function formatInputValue(
  value: string | number | boolean,
  locale: string,
): string {
  if (typeof value === "number")
    return value.toLocaleString(locale || "de-DE", {
      maximumFractionDigits: 6,
    });
  if (typeof value === "boolean") return value ? "true" : "false";
  return value;
}

function isStrategySource(value: string): boolean {
  const indicatorAt = value.search(/(^|\n)[ \t]*indicator\s*\(/);
  const strategyAt = value.search(/(^|\n)[ \t]*strategy\s*\(/);
  return strategyAt >= 0 && (indicatorAt < 0 || strategyAt < indicatorAt);
}
