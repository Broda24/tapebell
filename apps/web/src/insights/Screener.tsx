import { useEffect, useMemo, useRef, useState } from "react";
import { ListFilter, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { Button, Tool } from "@tapebell/ui";
import { api, type FeatureProps } from "../feature";
import { Sparkline } from "./charts";
import {
  clearScreenerRuleHandoff,
  fmtAge,
  fmtCompact,
  fmtDate,
  fmtNumber,
  fmtSignedPercent,
  displayError,
  messageOf,
  openChart,
  operatorLabel,
  readScreenerRuleHandoff,
  type LocaleProfile,
} from "./format";
import { PineFilterClient } from "./pineFilterClient";
import {
  PINE_FILTER_LIMITS,
  PINE_FILTER_PRESETS,
  validatePineFilterSourceClient,
  type PineFilterPreset,
} from "./pineFilterProtocol";
import {
  runBatchedScreen,
  SCREENER_BATCH_SIZE,
  type ScreenResumePoint,
  type ScreenRunProgress,
  type ScreenRunResult,
} from "./screenRun";
import {
  Badge,
  Dash,
  ErrorNote,
  EmptyState,
  GapList,
  InsightsTabs,
  Loading,
  PanelHeader,
  SourceList,
  useResource,
} from "./shared";
import type {
  SavedScreen,
  ScreenerCondition,
  ScreenerField,
  ScreenerOperator,
  ScreenerRow,
  ScreenerRule,
} from "./types";

const FIELD_DEFS: {
  field: ScreenerField;
  label: string;
  kind: "number" | "boolean";
  unit: string | null;
}[] = [
  { field: "price", label: "Kurs", kind: "number", unit: "Währung" },
  { field: "changePercent", label: "Tagesänderung", kind: "number", unit: "%" },
  { field: "volume", label: "Volumen", kind: "number", unit: "Stück" },
  {
    field: "avgVolume20",
    label: "Ø Volumen 20",
    kind: "number",
    unit: "Stück",
  },
  {
    field: "volumeRatio20",
    label: "Volumenverhältnis 20",
    kind: "number",
    unit: "x",
  },
  { field: "dollarVolume", label: "Umsatz", kind: "number", unit: "Währung" },
  { field: "rsi14", label: "RSI 14", kind: "number", unit: "Punkte" },
  { field: "sma20", label: "SMA 20", kind: "number", unit: "Währung" },
  { field: "sma50", label: "SMA 50", kind: "number", unit: "Währung" },
  {
    field: "priceVsSma20Percent",
    label: "Kurs vs. SMA 20",
    kind: "number",
    unit: "%",
  },
  {
    field: "priceVsSma50Percent",
    label: "Kurs vs. SMA 50",
    kind: "number",
    unit: "%",
  },
  { field: "high20", label: "20-Tage-Hoch", kind: "number", unit: "Währung" },
  {
    field: "distanceToHigh20Percent",
    label: "Abstand 20-Tage-Hoch",
    kind: "number",
    unit: "%",
  },
  {
    field: "breakout20",
    label: "Ausbruch über 20-Tage-Hoch",
    kind: "boolean",
    unit: null,
  },
  {
    field: "momentum20Percent",
    label: "Momentum 20 Tage",
    kind: "number",
    unit: "%",
  },
  {
    field: "momentum60Percent",
    label: "Momentum 60 Tage",
    kind: "number",
    unit: "%",
  },
  { field: "atr14Percent", label: "ATR 14", kind: "number", unit: "%" },
];

const FIELD_MAP = new Map(FIELD_DEFS.map((def) => [def.field, def]));
const OPERATORS: ScreenerOperator[] = ["gt", "gte", "lt", "lte", "eq", "neq"];

function batchLabel(count: number): string {
  return `${count} ${count === 1 ? "Charge" : "Chargen"}`;
}

function polishBatchText(message: string): string {
  return message
    .replace(/\b(\d+)\s+Batches\b/g, (_match, count: string) =>
      batchLabel(Number(count)),
    )
    .replace(/\bBatches\b/g, "Chargen")
    .replace(/\bBatchlimit\b/g, "Chargenlimit")
    .replace(/\bBatch-Antwort\b/g, "Chargenantwort")
    .replace(/\bBatch\b/g, "Charge");
}

function resultSummary(result: ScreenRunResult): string {
  const coverage = result.coverage;
  const universe =
    result.rule.universe === "market" ? "Marktuniversum" : "Watchlist";
  const hitText =
    coverage.matched === 0
      ? `0 Treffer (Limit ${result.rule.limit})`
      : coverage.returned < coverage.matched
        ? `${coverage.returned} von ${coverage.matched} Treffern angezeigt (Limit ${result.rule.limit})`
        : `${coverage.matched} Treffer (Limit ${result.rule.limit})`;
  const titles =
    coverage.total !== null
      ? `${coverage.processed} von ${coverage.total} ${coverage.total === 1 ? "Titel" : "Titeln"}`
      : `${coverage.processed} Titel`;
  const batches =
    coverage.batches > 0
      ? ` in ${batchLabel(coverage.batches)} (Größe ${coverage.batchSize})`
      : "";
  return `${universe} · ${hitText} · ${titles}${batches} · ${coverage.evaluated} bewertet · ${coverage.missing} ohne Daten`;
}

function conditionChipText(
  condition: ScreenerCondition,
  locale: string,
): string {
  const def = FIELD_MAP.get(condition.field);
  const label = def?.label ?? condition.field;
  const numeric = Number(condition.value);
  const value =
    typeof condition.value === "boolean"
      ? condition.value
        ? "ja"
        : "nein"
      : `${fmtNumber(numeric, locale, Number.isInteger(numeric) ? 0 : 2)}${def?.unit && def.unit !== "Währung" ? ` ${def.unit}` : ""}`;
  return `${label} ${operatorLabel(condition.operator)} ${value}`;
}

function defaultRule(): ScreenerRule {
  return {
    version: 1,
    universe: "watchlist",
    match: "all",
    conditions: [{ field: "breakout20", operator: "eq", value: true }],
    pine: null,
    sort: { field: "changePercent", direction: "desc" },
    limit: 50,
  };
}

function cloneRule(rule: ScreenerRule): ScreenerRule {
  return {
    ...rule,
    conditions: rule.conditions.map((condition) => ({ ...condition })),
    pine: rule.pine ? { ...rule.pine } : null,
    sort: { ...rule.sort },
  };
}

type PineUi = {
  enabled: boolean;
  presetId: string;
  source: string;
  plot: string;
  operator: ScreenerOperator;
  value: number;
  attested: boolean;
};

const EMPTY_PINE_UI: PineUi = {
  enabled: false,
  presetId: "",
  source: "",
  plot: "",
  operator: "gt",
  value: 0,
  attested: false,
};

function presetIdForSource(source: string): string {
  const clean = source.replace(/\r\n?/g, "\n").trim();
  const match = PINE_FILTER_PRESETS.find(
    (preset) => preset.source.trim() === clean,
  );
  return match ? match.id : "custom";
}

function pineUiFromRule(rule: ScreenerRule): PineUi {
  if (!rule.pine) return { ...EMPTY_PINE_UI };
  return {
    enabled: true,
    presetId: presetIdForSource(rule.pine.source),
    source: rule.pine.source,
    plot: rule.pine.plot ?? "",
    operator: rule.pine.operator,
    value: rule.pine.value,
    attested: rule.pine.attested === true,
  };
}

function buildRule(draft: ScreenerRule, pine: PineUi): ScreenerRule {
  return {
    ...draft,
    conditions: draft.conditions.map((condition) => ({ ...condition })),
    pine: pine.enabled
      ? {
          source: pine.source.replace(/\r\n?/g, "\n").trim(),
          plot: pine.plot.trim() || null,
          operator: pine.operator,
          value: pine.value,
          attested: pine.attested,
        }
      : null,
    sort: { ...draft.sort },
  };
}

function validateClientRule(rule: ScreenerRule, name: string): string | null {
  const cleanName = name.trim();
  if (cleanName.length < 1 || cleanName.length > 80)
    return "Name muss 1 bis 80 Zeichen lang sein.";
  if (!Array.isArray(rule.conditions) || rule.conditions.length > 8)
    return "Regel erlaubt höchstens 8 Bedingungen.";
  if (rule.conditions.length === 0 && !rule.pine)
    return "Regel braucht 1 bis 8 Bedingungen oder einen Pine-Filter.";
  for (const condition of rule.conditions) {
    const def = FIELD_MAP.get(condition.field);
    if (!def) return "Unbekanntes Feld.";
    if (def.kind === "boolean") {
      if (typeof condition.value !== "boolean")
        return `${def.label} erwartet ja oder nein.`;
      if (condition.operator !== "eq" && condition.operator !== "neq")
        return `${def.label} unterstützt nur = oder ≠.`;
    } else if (
      typeof condition.value !== "number" ||
      !Number.isFinite(condition.value)
    ) {
      return `${def.label} braucht einen gültigen Zahlenwert.`;
    }
  }
  if (rule.pine) {
    if (!rule.pine.attested)
      return "Pine-Filter: Bitte bestätigen, dass das Skript dein eigenes, geprüftes Skript ist.";
    const sourceProblem = validatePineFilterSourceClient(rule.pine.source);
    if (sourceProblem) return sourceProblem;
    if ((rule.pine.plot ?? "").length > PINE_FILTER_LIMITS.maxPlotLength)
      return "Pine-Filter: Plot-Titel ist zu lang.";
    if (
      typeof rule.pine.value !== "number" ||
      !Number.isFinite(rule.pine.value)
    )
      return "Pine-Filter: Schwellenwert muss eine endliche Zahl sein.";
  }
  if (!Number.isInteger(rule.limit) || rule.limit < 1 || rule.limit > 200)
    return "Limit muss eine ganze Zahl von 1 bis 200 sein.";
  return null;
}

function MetricValue({
  field,
  value,
  locale,
}: {
  field: ScreenerField;
  value: number | boolean | null;
  locale: string;
}) {
  if (value === null) return <Dash />;
  if (typeof value === "boolean") return <>{value ? "ja" : "nein"}</>;
  if (field === "rsi14") return <>{fmtNumber(value, locale, 1)}</>;
  if (field === "volume" || field === "avgVolume20")
    return <>{fmtCompact(value, locale)}</>;
  if (field === "dollarVolume") return <>{fmtCompact(value, locale)}</>;
  if (field === "volumeRatio20") return <>{fmtNumber(value, locale, 2)}×</>;
  if (field === "atr14Percent") return <>{fmtNumber(value, locale, 2)} %</>;
  if (
    field === "changePercent" ||
    field === "priceVsSma20Percent" ||
    field === "priceVsSma50Percent" ||
    field === "distanceToHigh20Percent" ||
    field === "momentum20Percent" ||
    field === "momentum60Percent"
  ) {
    return (
      <span
        className={
          value > 0
            ? "insights-tone-up"
            : value < 0
              ? "insights-tone-down"
              : "insights-tone-flat"
        }
      >
        {fmtSignedPercent(value, locale)}
      </span>
    );
  }
  return <>{fmtNumber(value, locale, 2)}</>;
}

export function ScreenerResults({
  result,
  running,
  progress,
  error,
  staleDraft,
  profile,
  go,
  watchlistLength,
  universumConfigured,
  onRetry,
  onCancel,
  onResume,
}: {
  result: ScreenRunResult | null;
  running: boolean;
  progress: ScreenRunProgress | null;
  error: string | null;
  staleDraft: boolean;
  profile: LocaleProfile;
  go: FeatureProps["go"];
  watchlistLength: number;
  universumConfigured: boolean;
  onRetry: () => void;
  onCancel: () => void;
  onResume: () => void;
}) {
  const columns: ScreenerField[] = [
    "price",
    "changePercent",
    "volumeRatio20",
    "rsi14",
    "priceVsSma20Percent",
    "distanceToHigh20Percent",
    "momentum20Percent",
    "atr14Percent",
  ];
  const pineRule = result?.rule.pine ?? null;
  const percent =
    running && progress && progress.total !== null && progress.total > 0
      ? Math.min(100, Math.round((progress.processed / progress.total) * 100))
      : null;
  const displayGaps = (result?.gaps ?? [])
    .filter((gap) => {
      if (!result) return false;
      if (
        result.status === "failed" &&
        gap.area === "screener" &&
        gap.code === "unavailable" &&
        gap.message.startsWith("Lauf nach")
      )
        return false;
      if (
        result.status === "cancelled" &&
        gap.area === "screener" &&
        gap.message.startsWith("Lauf abgebrochen")
      )
        return false;
      if (
        result.status === "time_limited" &&
        gap.area === "screener" &&
        gap.message.startsWith("Zeitlimit von")
      )
        return false;
      return true;
    })
    .map((gap) => ({ ...gap, message: polishBatchText(gap.message) }));
  return (
    <section
      className="insights-card insights-screener-results"
      aria-label="Screener-Ergebnisse"
    >
      <PanelHeader
        title="Ergebnisse"
        subtitle={
          result
            ? resultSummary(result)
            : "Regel ausführen, um Treffer zu laden"
        }
        actions={
          running ? (
            <div className="insights-btn-row">
              <Loading label="Regel läuft …" />
              <Button
                type="button"
                className="insights-small-btn insights-danger-quiet"
                onClick={onCancel}
              >
                Abbrechen
              </Button>
            </div>
          ) : result?.partial ? (
            <Badge tone="warn">Teilergebnis</Badge>
          ) : undefined
        }
      />
      <div className="insights-card-body">
        {running && progress && (
          <div
            className="insights-run-progress"
            role="status"
            aria-live="polite"
          >
            <div className="insights-run-progress-head">
              <strong>
                {progress.phase === "pine"
                  ? "Pine-Filter"
                  : "Datenabruf / Auswertung"}
              </strong>
              <span>
                {progress.processed}
                {progress.total !== null
                  ? ` / ${progress.total}`
                  : " (Gesamtzahl unbekannt)"}{" "}
                Titel · Charge {progress.batches} (Größe {progress.batchSize}) ·{" "}
                {progress.candidates} Kandidaten · {progress.matched} Treffer
              </span>
            </div>
            <div
              className={
                percent === null
                  ? "insights-run-bar insights-run-bar-indeterminate"
                  : "insights-run-bar"
              }
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent ?? undefined}
              aria-label="Screener-Fortschritt"
            >
              {percent !== null && <span style={{ width: `${percent}%` }} />}
            </div>
          </div>
        )}
        {staleDraft && result && (
          <p className="insights-inline-gap" role="note">
            Die Regel wurde bearbeitet, seit dieses Ergebnis geladen wurde.
            „Ausführen“ startet einen neuen Chargenlauf über das gewählte
            Universum.
          </p>
        )}
        {(error || (result?.status === "failed" && result.error)) && (
          <ErrorNote
            message={polishBatchText(
              error ??
                `Lauf nach ${batchLabel(result?.coverage.batches ?? 0)} fehlgeschlagen: ${result?.error ?? ""}`,
            )}
            onRetry={onRetry}
            stale={Boolean(result?.partial)}
          />
        )}
        {result?.status === "cancelled" && (
          <p className="insights-inline-gap" role="note">
            Lauf abgebrochen: {result.coverage.processed}
            {result.coverage.total !== null
              ? ` von ${result.coverage.total}`
              : ""}{" "}
            Titel in {batchLabel(result.coverage.batches)} geprüft.
            Teilergebnisse, Abdeckung und Datenlücken bleiben sichtbar; die
            Pine-Berechnung wurde beendet.
          </p>
        )}
        {result?.status === "time_limited" && (
          <div className="insights-inline-gap" role="note">
            <strong>Zeitbudget erreicht:</strong> {result.coverage.processed}
            {result.coverage.total !== null
              ? ` von ${result.coverage.total}`
              : ""}{" "}
            Titel in {batchLabel(result.coverage.batches)} geprüft. Es läuft
            keine automatische Fortsetzung.{" "}
            {result.resume && !staleDraft ? (
              <Button
                type="button"
                className="insights-small-btn"
                disabled={running}
                onClick={onResume}
              >
                Fortsetzen ab {result.resume.nextOffset} (nächster Abschnitt)
              </Button>
            ) : (
              <span>
                {staleDraft
                  ? "Regel wurde geändert; bitte neu ausführen."
                  : "Kein Fortsetzungspunkt verfügbar."}
              </span>
            )}
          </div>
        )}
        {!result && running && <Loading label="Screener wird ausgeführt …" />}
        {!result && !running && !error && (
          <EmptyState
            icon={<ListFilter aria-hidden="true" />}
            title="Noch kein Ergebnis."
          >
            Wähle eine gespeicherte Regel oder baue Bedingungen und starte
            „Ausführen“.
          </EmptyState>
        )}
        {result && result.rows.length === 0 && (
          <EmptyState
            icon={<ListFilter aria-hidden="true" />}
            title="Keine Treffer."
          >
            {result.status === "cancelled"
              ? `Der Lauf wurde nach ${result.coverage.processed} Titeln abgebrochen, bevor Treffer gefunden wurden. Hinweise und Abdeckung beachten.`
              : result.status === "time_limited"
                ? `Das Zeitbudget wurde nach ${result.coverage.processed} Titeln erreicht, bevor Treffer gefunden wurden. Mit „Fortsetzen“ wird der nächste Abschnitt ausdrücklich gestartet.`
                : result.status === "failed"
                  ? "Der Lauf ist fehlgeschlagen; siehe Fehlermeldung und Hinweise. Es werden keine Treffer erfunden."
                  : result.rule.universe === "watchlist" &&
                      watchlistLength === 0
                    ? "Die Watchlist ist leer. Füge im Dashboard Symbole hinzu oder wechsle das Universum auf Markt."
                    : result.rule.universe === "market" && !universumConfigured
                      ? "Kein Marktuniversum verfügbar. Die Watchlist-Prüfung bleibt möglich; Beispielwerte werden nicht erzeugt."
                      : result.rule.pine
                        ? `Keiner der ${result.coverage.candidates} deklarativen Kandidaten hat den Pine-Filter bestanden (oder die Auswertung schlug fehl; siehe Hinweise).`
                        : `Keine der ${result.coverage.evaluated} bewerteten Positionen erfüllt die Bedingungen. Fehlende Historie ist in den Hinweisen ausgewiesen.`}
          </EmptyState>
        )}
        {result && result.rows.length > 0 && (
          <div className="insights-table-scroll screener-results" role="region" aria-label="Treffer horizontal und vertikal scrollen" tabIndex={0}>
            <table className="insights-table insights-screener-table">
              <thead>
                <tr>
                  <th scope="col">Symbol</th>
                  <th scope="col">Name / Sektor</th>
                  {columns.map((field) => (
                    <th key={field} scope="col">
                      {FIELD_MAP.get(field)?.label ?? field}
                    </th>
                  ))}
                  {pineRule && (
                    <th scope="col">
                      Pine-Filter
                      {pineRule.plot ? ` (${pineRule.plot})` : ""}
                    </th>
                  )}
                  <th scope="col">Verlauf</th>
                  <th scope="col">Quelle / Stand</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row: ScreenerRow) => (
                  <tr key={row.symbol}>
                    <td>
                      <button
                        type="button"
                        className="insights-symbol-btn"
                        onClick={() =>
                          openChart(go, row.symbol, {
                            interval: "D",
                            source: row.source,
                          })
                        }
                        title="Chart öffnen"
                      >
                        {row.symbol}
                      </button>
                    </td>
                    <td>
                      {row.name ?? <Dash label="Name fehlt" />}
                      <small className="insights-cell-sub">
                        {row.sector ?? "Sektor unbekannt"}
                      </small>
                    </td>
                    {columns.map((field) => (
                      <td key={field}>
                        <MetricValue
                          field={field}
                          value={row.metrics[field]}
                          locale={profile.locale}
                        />
                      </td>
                    ))}
                    {pineRule && (
                      <td>
                        {row.pine?.value !== null &&
                        row.pine?.value !== undefined
                          ? fmtNumber(row.pine.value, profile.locale, 4)
                          : "—"}
                        <small className="insights-cell-sub">
                          {operatorLabel(pineRule.operator)}{" "}
                          {fmtNumber(pineRule.value, profile.locale, 2)}
                          {row.pine?.plotKey ? ` · ${row.pine.plotKey}` : ""}
                        </small>
                      </td>
                    )}
                    <td>
                      <Sparkline
                        values={row.sparkline}
                        width={64}
                        height={20}
                        label={`${row.symbol} Verlauf`}
                      />
                    </td>
                    <td>
                      {row.source}
                      <small className="insights-cell-sub">
                        {row.time
                          ? `${fmtDate(row.time, profile)} · ${fmtAge(row.time)}`
                          : "Stand unbekannt"}
                        {row.delayed === true
                          ? " · verzögert"
                          : row.delayed === null
                            ? " · Verzögerung unbekannt"
                            : ""}
                      </small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {result && (
          <>
            <p className="insights-fineprint">
              Kennzahlen aus Tagesschlusskursen: 20-Tage-Hoch, Ø Volumen 20 und
              Volumenverhältnis nutzen die 20 abgeschlossenen Tage vor der
              letzten Bar; RSI 14 und ATR 14 nach Wilder. Ein Klick auf ein
              Symbol öffnet den Chart. Läufe arbeiten in Abschnitten von{" "}
              {result.coverage.batchSize} Titeln und lassen sich jederzeit
              abbrechen.{" "}
              {pineRule
                ? `Pine-Filter: Plot ${pineRule.plot ? `„${pineRule.plot}“` : "erster Plot"}, Schwelle ${operatorLabel(pineRule.operator)} ${fmtNumber(pineRule.value, profile.locale, 2)}. ${result.coverage.candidates} Kandidaten, ${result.coverage.matched} Treffer.`
                : "Dashboard-Chancen verwenden gespeicherte Regeln ohne Pine-Filter auf Depot- und Watchlist-Symbole."}
            </p>
            <GapList gaps={displayGaps} title="Hinweise zum Screener-Lauf" />
            <SourceList sources={result.sources} profile={profile} />
          </>
        )}
      </div>
    </section>
  );
}

export function InsightsScreener({ p, go }: FeatureProps) {
  const profile: LocaleProfile = {
    locale: p.locale,
    zone: p.zone,
    clock24: p.clock24,
    currency: p.currency,
    privacy: p.privacy,
  };
  const watchlistKey = p.watchlist.join(",");
  const [draft, setDraft] = useState<ScreenerRule>(defaultRule);
  const [pineUi, setPineUi] = useState<PineUi>({ ...EMPTY_PINE_UI });
  const [name, setName] = useState("Neue Regel");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeRevision, setActiveRevision] = useState<number | null>(null);
  const [runResult, setRunResult] = useState<ScreenRunResult | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ScreenRunProgress | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [formMessage, setFormMessage] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const runSeq = useRef(0);
  const runAbortRef = useRef<AbortController | null>(null);
  const pineClientRef = useRef<PineFilterClient | null>(null);

  const screensResource = useResource<{ screens: SavedScreen[] }>(
    "insights:screens",
    (signal) =>
      api<{ screens: SavedScreen[] }>("insights/screens", undefined, signal),
    10_000,
  );
  const savedScreens = screensResource.data?.screens ?? [];

  function currentRule(): ScreenerRule {
    return buildRule(draft, pineUi);
  }

  function getPineClient(): PineFilterClient {
    if (!pineClientRef.current) pineClientRef.current = new PineFilterClient();
    return pineClientRef.current;
  }

  function stopActiveRun(): void {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    try {
      pineClientRef.current?.cancel();
    } catch {
      // Worker may already be terminated.
    }
  }

  async function runRule(
    ruleToRun: ScreenerRule,
    resume?: ScreenResumePoint | null,
  ): Promise<void> {
    stopActiveRun();
    const seq = runSeq.current + 1;
    runSeq.current = seq;
    const controller = new AbortController();
    runAbortRef.current = controller;
    setRunning(true);
    setRunError(null);
    setProgress({
      processed: resume?.processed ?? 0,
      total: resume?.total ?? null,
      batches: resume?.batches ?? 0,
      candidates: resume?.candidates ?? 0,
      matched: resume?.rows.length ?? 0,
      batchSize: resume?.batchSize ?? SCREENER_BATCH_SIZE,
      phase: "fetch",
    });
    const result = await runBatchedScreen({
      rule: ruleToRun,
      watchlist: p.watchlist,
      pineClient: ruleToRun.pine ? getPineClient() : null,
      signal: controller.signal,
      batchSize: SCREENER_BATCH_SIZE,
      resume: resume ?? null,
      onProgress: (next) => {
        if (runSeq.current === seq) setProgress(next);
      },
    });
    if (runSeq.current !== seq) return;
    runAbortRef.current = null;
    setRunning(false);
    setProgress(null);
    setRunResult(result);
  }

  function cancelRun(): void {
    stopActiveRun();
  }

  function resumeRun(): void {
    if (!runResult?.resume || staleDraft) return;
    void runRule(runResult.rule, runResult.resume);
  }

  // Load a saved rule from the D00 handoff, otherwise run the default once.
  const handoffApplied = useRef(false);
  useEffect(() => {
    if (handoffApplied.current) return;
    const handoffId = readScreenerRuleHandoff();
    if (!handoffId) return;
    if (!screensResource.data && !screensResource.error) return;
    handoffApplied.current = true;
    clearScreenerRuleHandoff();
    const found = savedScreens.find((screen) => screen.id === handoffId);
    if (found) {
      const next = cloneRule(found.rule);
      setDraft(next);
      setPineUi(pineUiFromRule(next));
      setName(found.name);
      setActiveId(found.id);
      setActiveRevision(found.revision);
      void runRule(next);
    } else if (screensResource.error) {
      setFormError(
        "Gespeicherte Screens konnten nicht geladen werden; die Übergabe aus dem Dashboard ist nicht verfügbar.",
      );
      void runRule(buildRule(defaultRule(), { ...EMPTY_PINE_UI }));
    } else {
      setFormError(
        "Die übergebene Regel wurde nicht gefunden. Standardregel wird verwendet.",
      );
      void runRule(buildRule(defaultRule(), { ...EMPTY_PINE_UI }));
    }
    // Only react to screens loading; runRule is intentionally read from this render.
  }, [screensResource.data, screensResource.error]);

  useEffect(() => {
    if (readScreenerRuleHandoff()) return;
    void runRule(buildRule(defaultRule(), { ...EMPTY_PINE_UI }));
    // Re-run the default rule only when the watchlist scope changes.
  }, [watchlistKey]);

  useEffect(
    () => () => {
      runSeq.current += 1;
      runAbortRef.current?.abort();
      runAbortRef.current = null;
      pineClientRef.current?.dispose();
      pineClientRef.current = null;
    },
    [],
  );

  function loadScreen(screen: SavedScreen) {
    const next = cloneRule(screen.rule);
    setDraft(next);
    setPineUi(pineUiFromRule(next));
    setName(screen.name);
    setActiveId(screen.id);
    setActiveRevision(screen.revision);
    setFormError(null);
    setFormMessage("");
    setEditorOpen(false);
    void runRule(next);
  }

  function startNew() {
    setDraft(defaultRule());
    setPineUi({ ...EMPTY_PINE_UI });
    setName("Neue Regel");
    setActiveId(null);
    setActiveRevision(null);
    setFormError(null);
    setRunError(null);
    setFormMessage("");
    setEditorOpen(true);
  }

  function patchCondition(index: number, patch: Partial<ScreenerCondition>) {
    setDraft((previous) => ({
      ...previous,
      conditions: previous.conditions.map((condition, i) => {
        if (i !== index) return condition;
        const merged = { ...condition, ...patch };
        if (patch.field) {
          const def = FIELD_MAP.get(patch.field);
          if (def?.kind === "boolean") {
            merged.operator = "eq";
            merged.value = true;
          } else if (def) {
            if (merged.operator === "eq" || merged.operator === "neq")
              merged.operator = "gt";
            merged.value = 1;
          }
        }
        if (
          patch.operator !== undefined &&
          FIELD_MAP.get(merged.field)?.kind === "boolean"
        ) {
          merged.value =
            typeof merged.value === "boolean" ? merged.value : true;
        }
        return merged;
      }),
    }));
  }

  function addCondition() {
    setDraft((previous) => {
      if (previous.conditions.length >= 8) return previous;
      return {
        ...previous,
        conditions: [
          ...previous.conditions,
          { field: "volumeRatio20", operator: "gt", value: 1.5 },
        ],
      };
    });
  }

  function removeCondition(index: number) {
    setDraft((previous) => {
      if (previous.conditions.length <= 1 && !pineUi.enabled) return previous;
      return {
        ...previous,
        conditions: previous.conditions.filter((_, i) => i !== index),
      };
    });
  }

  function applyPreset(preset: PineFilterPreset) {
    setPineUi({
      enabled: true,
      presetId: preset.id,
      source: preset.source,
      plot: preset.plot,
      operator: preset.operator,
      value: preset.value,
      attested: false,
    });
  }

  function togglePine(enabled: boolean) {
    if (enabled) {
      if (!pineUi.source.trim()) {
        applyPreset(PINE_FILTER_PRESETS[0]);
      } else {
        setPineUi({ ...pineUi, enabled: true, attested: false });
      }
    } else {
      setPineUi({ ...pineUi, enabled: false, attested: false });
      if (draft.conditions.length === 0) {
        setDraft((previous) => ({
          ...previous,
          conditions: [{ field: "breakout20", operator: "eq", value: true }],
        }));
      }
    }
  }

  async function execute() {
    const rule = currentRule();
    const problem = validateClientRule(rule, name || "Regel");
    if (problem) {
      setRunError(problem);
      return;
    }
    setEditorOpen(false);
    await runRule(rule);
  }

  async function saveScreen() {
    setFormError(null);
    setFormMessage("");
    const cleanName = name.trim().replace(/\s+/g, " ");
    const rule = currentRule();
    const problem = validateClientRule(rule, cleanName);
    if (problem) {
      setFormError(problem);
      return;
    }
    setSaving(true);
    try {
      let saved: SavedScreen;
      if (activeId && activeRevision !== null) {
        const response = await api<{ screen: SavedScreen }>(
          `insights/screens/${activeId}`,
          { name: cleanName, rule, revision: activeRevision },
        );
        saved = response.screen;
      } else {
        const response = await api<{ screen: SavedScreen }>(
          "insights/screens",
          { name: cleanName, rule },
        );
        saved = response.screen;
      }
      setActiveId(saved.id);
      setActiveRevision(saved.revision);
      setName(saved.name);
      setDraft(cloneRule(saved.rule));
      setPineUi(pineUiFromRule(saved.rule));
      setFormMessage(
        saved.rule.pine
          ? activeId
            ? "Änderungen gespeichert. Pine-Regeln gelten nur im Screener, nicht für Dashboard-Chancen."
            : "Pine-Regel gespeichert. Sie gilt nur im Screener; Dashboard-Chancen werten nur deklarative Regeln ohne Pine aus."
          : activeId
            ? "Änderungen gespeichert."
            : "Regel gespeichert. Das Dashboard nutzt sie für Chancen aus Depot und Watchlist.",
      );
      screensResource.reload();
    } catch (caught) {
      const message = messageOf(caught);
      if (message.includes("(409)")) {
        setFormError(
          "Konflikt: Die Regel wurde inzwischen geändert oder das Limit von 50 Screens ist erreicht. Gespeicherte Screens wurden neu geladen; bitte erneut prüfen.",
        );
        screensResource.reload();
      } else if (message.includes("(400)")) {
        setFormError(
          "Der Server hat die Regel abgelehnt. Bitte Bedingungen, Pine-Skript, Bestätigung, Sortierung und Limit prüfen.",
        );
      } else {
        setFormError(`Speichern fehlgeschlagen: ${displayError(message)}`);
      }
    } finally {
      setSaving(false);
    }
  }

  async function deleteScreen() {
    if (!activeId || activeRevision === null) return;
    if (!window.confirm(`Gespeicherten Screen „${name}“ endgültig löschen?`))
      return;
    setDeleting(true);
    setFormError(null);
    setFormMessage("");
    try {
      await api<{ ok: true }>(`insights/screens/${activeId}/delete`, {
        revision: activeRevision,
      });
      startNew();
      setFormMessage("Screen gelöscht.");
      screensResource.reload();
    } catch (caught) {
      const message = messageOf(caught);
      setFormError(
        message.includes("(409)")
          ? "Löschen wegen Konflikt abgelehnt: Der Screen wurde inzwischen geändert. Liste wurde neu geladen."
          : `Löschen fehlgeschlagen: ${displayError(message)}`,
      );
      if (message.includes("(409)") || message.includes("(404)"))
        screensResource.reload();
    } finally {
      setDeleting(false);
    }
  }

  const staleDraft = useMemo(
    () =>
      Boolean(
        runResult &&
        JSON.stringify(runResult.rule) !== JSON.stringify(currentRule()),
      ),
    // currentRule is derived from draft and pineUi.
    [runResult, draft, pineUi],
  );

  const universumConfigured = runResult
    ? !runResult.gaps.some(
        (gap) => gap.area === "universe" && gap.code === "unconfigured",
      )
    : true;

  const pineSourceProblem =
    pineUi.enabled && pineUi.source.trim().length > 0
      ? validatePineFilterSourceClient(pineUi.source)
      : null;

  const activeScreen = savedScreens.find((screen) => screen.id === activeId);
  const draftChanged = useMemo(() => {
    if (!activeScreen) return false;
    return (
      name.trim() !== activeScreen.name ||
      JSON.stringify(currentRule()) !== JSON.stringify(activeScreen.rule)
    );
    // currentRule is derived from draft and pineUi.
  }, [activeScreen, name, draft, pineUi]);

  return (
    <div className="insights-root insights-page insights-screener">
      <InsightsTabs page="D09" go={go} />
      <header className="insights-page-head insights-compact-head">
        <div className="insights-headline">
          <h1>Screener</h1>
          <span className="insights-head-meta">
            Regeln auf Watchlist oder Marktuniversum anwenden
          </span>
        </div>
        <div className="insights-page-actions">
          {activeScreen ? (
            <Badge tone={draftChanged ? "warn" : "info"}>
              {draftChanged
                ? "Geändert · nicht gespeichert"
                : `Gespeichert · Revision ${activeScreen.revision}`}
            </Badge>
          ) : activeId ? (
            <Badge tone="info">Gespeichert</Badge>
          ) : (
            <Badge tone="warn">Entwurf (nicht gespeichert)</Badge>
          )}
          <Button type="button" onClick={() => go("D00")}>
            Zum Dashboard
          </Button>
        </div>
      </header>

      <div className="insights-screener-layout">
        <aside
          className="insights-card insights-saved-screens"
          aria-label="Gespeicherte Strategien"
        >
          <PanelHeader
            title="Strategien"
            subtitle={`${savedScreens.length} gespeichert`}
            actions={
              <Button
                type="button"
                className="insights-small-btn"
                onClick={startNew}
              >
                <Plus aria-hidden="true" /> Neue Regel
              </Button>
            }
          />
          <div className="insights-card-body insights-saved-list">
            {screensResource.loading && !screensResource.data && (
              <Loading label="Screens werden geladen …" />
            )}
            {screensResource.error && (
              <p className="insights-inline-gap" role="note">
                Gespeicherte Screens nicht verfügbar:{" "}
                {displayError(screensResource.error)}{" "}
                <Button
                  type="button"
                  className="insights-small-btn"
                  onClick={screensResource.reload}
                >
                  Neu laden
                </Button>
              </p>
            )}
            {!screensResource.loading &&
              !screensResource.error &&
              savedScreens.length === 0 && (
                <EmptyState
                  icon={<ListFilter aria-hidden="true" />}
                  title="Noch keine Strategien."
                >
                  Speichere eine Regel, damit sie hier erscheint und im
                  Dashboard Chancen liefert.
                </EmptyState>
              )}
            {savedScreens.length > 0 && (
              <ul className="insights-saved-ul">
                {savedScreens.map((screen) => {
                  const rule = screen.rule;
                  const active = screen.id === activeId;
                  return (
                    <li key={screen.id}>
                      <button
                        type="button"
                        className={
                          active
                            ? "insights-saved-item insights-saved-item-active"
                            : "insights-saved-item"
                        }
                        onClick={() => loadScreen(screen)}
                        aria-current={active ? "true" : undefined}
                      >
                        <span className="insights-saved-name">
                          {screen.name}
                        </span>
                        <span className="insights-saved-meta">
                          {rule.universe === "market" ? "Markt" : "Watchlist"}{" "}
                          ·{" "}
                          {rule.pine
                            ? "Pine-Filter"
                            : `${rule.conditions.length} Bedingung${rule.conditions.length === 1 ? "" : "en"}`}{" "}
                          · Rev. {screen.revision}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        <div className="insights-screener-main">
          <section
            className="insights-card insights-screener-chips"
            aria-label="Aktive Filter"
          >
            <div className="insights-chip-row">
              <span className="insights-chip-label">Filter</span>
              <Badge tone="info">
                {draft.universe === "market" ? "Marktuniversum" : "Watchlist"}
              </Badge>
              <Badge tone="neutral">
                {draft.match === "all" ? "alle Bedingungen" : "mindestens eine"}
              </Badge>
              {draft.conditions.map((condition, index) => (
                <span
                  className="insights-filter-chip"
                  key={`${index}-${condition.field}`}
                >
                  {conditionChipText(condition, profile.locale)}
                  <button
                    type="button"
                    aria-label={`${conditionChipText(condition, profile.locale)} entfernen`}
                    disabled={
                      draft.conditions.length <= 1 && !pineUi.enabled
                    }
                    onClick={() => removeCondition(index)}
                  >
                    <X aria-hidden="true" />
                  </button>
                </span>
              ))}
              {pineUi.enabled && (
                <span className="insights-filter-chip insights-filter-chip-pine">
                  Pine
                  {pineUi.plot ? ` „${pineUi.plot}“` : ""}{" "}
                  {operatorLabel(pineUi.operator)}{" "}
                  {fmtNumber(pineUi.value, profile.locale, 2)}
                  {!pineUi.attested ? " · unbestätigt" : ""}
                </span>
              )}
              <button
                type="button"
                className="insights-chip-add"
                disabled={draft.conditions.length >= 8}
                onClick={() => {
                  addCondition();
                  setEditorOpen(true);
                }}
              >
                <Plus aria-hidden="true" /> Filter
              </button>
              <span className="insights-chip-spacer" />
              <span className="insights-chip-sort">
                Sortierung:{" "}
                {FIELD_MAP.get(draft.sort.field)?.label ?? draft.sort.field}{" "}
                {draft.sort.direction === "desc" ? "↓" : "↑"} · Limit{" "}
                {Number.isFinite(draft.limit) ? draft.limit : "—"}
              </span>
              <Button
                type="button"
                className="insights-small-btn"
                onClick={() => setEditorOpen((value) => !value)}
                aria-expanded={editorOpen}
              >
                <Pencil aria-hidden="true" />{" "}
                {editorOpen ? "Editor schließen" : "Filter bearbeiten"}
              </Button>
              <Button
                type="button"
                className="primary insights-small-btn"
                disabled={running}
                onClick={() => void execute()}
              >
                {running ? "Läuft …" : "Ausführen"}
              </Button>
              {running && (
                <Button
                  type="button"
                  className="insights-small-btn insights-danger-quiet"
                  onClick={cancelRun}
                >
                  Abbrechen
                </Button>
              )}
            </div>
            {formError && (
              <p className="insights-inline-gap insights-chip-message" role="alert">
                {displayError(formError)}
              </p>
            )}
            {formMessage && (
              <p className="insights-inline-ok insights-chip-message" role="status">
                {formMessage}
              </p>
            )}
          </section>

          {editorOpen && (
            <section
              className="insights-card insights-screener-builder"
              aria-label="Regel bearbeiten"
            >
              <PanelHeader
                title="Regel bearbeiten"
                subtitle={
                  activeScreen
                    ? activeScreen.name
                    : name || "Entwurf (nicht gespeichert)"
                }
                actions={
                  activeScreen ? (
                    <Badge tone={draftChanged ? "warn" : "info"}>
                      {draftChanged
                        ? "Geändert · nicht gespeichert"
                        : `Revision ${activeScreen.revision}`}
                    </Badge>
                  ) : activeId ? (
                    <Badge tone="info">Revision {activeRevision}</Badge>
                  ) : (
                    <Badge tone="warn">Entwurf (nicht gespeichert)</Badge>
                  )
                }
              />
              <div className="insights-card-body insights-form">
                <div className="insights-form-grid insights-form-grid-3">
                  <label className="insights-field">
                    <span>Name</span>
                    <input
                      type="text"
                      value={name}
                      maxLength={80}
                      onChange={(event) => setName(event.target.value)}
                      placeholder="z. B. Ausbruch mit Volumen"
                    />
                  </label>
                  <label className="insights-field">
                    <span>Universum</span>
                    <select
                      value={draft.universe}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          universe: event.target
                            .value as ScreenerRule["universe"],
                        })
                      }
                    >
                      <option value="watchlist">
                        Watchlist ({p.watchlist.length} Symbole)
                      </option>
                      <option value="market">
                        Marktuniversum (alle Titel, paginiert)
                      </option>
                    </select>
                  </label>
                  <label className="insights-field">
                    <span>Verknüpfung</span>
                    <select
                      value={draft.match}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          match: event.target.value as ScreenerRule["match"],
                        })
                      }
                    >
                      <option value="all">Alle Bedingungen (UND)</option>
                      <option value="any">Mindestens eine (ODER)</option>
                    </select>
                  </label>
                </div>

                <fieldset className="insights-conditions">
                  <legend>
                    Bedingungen ({draft.conditions.length}/8
                    {pineUi.enabled ? " · mit Pine optional" : ""})
                  </legend>
                  {draft.conditions.map((condition, index) => {
                    const def = FIELD_MAP.get(condition.field);
                    const booleanField = def?.kind === "boolean";
                    return (
                      <div
                        className="insights-condition-row"
                        key={`${index}-${condition.field}`}
                      >
                        <label className="insights-field">
                          <span className="insights-sr">
                            Feld {index + 1}
                          </span>
                          <select
                            value={condition.field}
                            onChange={(event) =>
                              patchCondition(index, {
                                field: event.target.value as ScreenerField,
                              })
                            }
                            aria-label={`Feld der Bedingung ${index + 1}`}
                          >
                            {FIELD_DEFS.map((option) => (
                              <option key={option.field} value={option.field}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="insights-field insights-condition-op">
                          <span className="insights-sr">
                            Operator {index + 1}
                          </span>
                          <select
                            value={condition.operator}
                            onChange={(event) =>
                              patchCondition(index, {
                                operator: event.target
                                  .value as ScreenerOperator,
                              })
                            }
                            aria-label={`Operator der Bedingung ${index + 1}`}
                          >
                            {(booleanField
                              ? (["eq", "neq"] as ScreenerOperator[])
                              : OPERATORS
                            ).map((op) => (
                              <option key={op} value={op}>
                                {operatorLabel(op)}
                              </option>
                            ))}
                          </select>
                        </label>
                        {booleanField ? (
                          <label className="insights-field">
                            <span className="insights-sr">
                              Wert {index + 1}
                            </span>
                            <select
                              value={
                                condition.value === true ? "true" : "false"
                              }
                              onChange={(event) =>
                                patchCondition(index, {
                                  value: event.target.value === "true",
                                })
                              }
                              aria-label={`Wert der Bedingung ${index + 1}`}
                            >
                              <option value="true">ja</option>
                              <option value="false">nein</option>
                            </select>
                          </label>
                        ) : (
                          <label className="insights-field">
                            <span className="insights-sr">
                              Wert {index + 1}
                            </span>
                            <input
                              type="number"
                              step="any"
                              inputMode="decimal"
                              value={
                                Number.isFinite(Number(condition.value))
                                  ? Number(condition.value)
                                  : ""
                              }
                              onChange={(event) =>
                                patchCondition(index, {
                                  value:
                                    event.target.value === ""
                                      ? Number.NaN
                                      : Number(event.target.value),
                                })
                              }
                              aria-label={`Wert der Bedingung ${index + 1}`}
                            />
                          </label>
                        )}
                        <Tool
                          label={`Bedingung ${index + 1} entfernen`}
                          disabled={
                            draft.conditions.length <= 1 && !pineUi.enabled
                          }
                          onClick={() => removeCondition(index)}
                        >
                          <Trash2 aria-hidden="true" />
                        </Tool>
                      </div>
                    );
                  })}
                  <div className="insights-btn-row">
                    <Button
                      type="button"
                      className="insights-small-btn"
                      disabled={draft.conditions.length >= 8}
                      onClick={addCondition}
                    >
                      <Plus aria-hidden="true" /> Bedingung hinzufügen
                    </Button>
                  </div>
                  <p className="insights-fineprint">
                    Prozentwerte als Zahl eingeben (z. B. 2 für 2 %).
                  </p>
                </fieldset>

                <fieldset className="insights-pine-box">
                  <legend>Eigener Pine-Filter</legend>
                  <label className="insights-check">
                    <input
                      type="checkbox"
                      checked={pineUi.enabled}
                      onChange={(event) =>
                        togglePine(event.target.checked)
                      }
                    />
                    <span>Pine-Filter aktivieren (optional)</span>
                  </label>
                  {pineUi.enabled && (
                    <>
                      <label className="insights-field">
                        <span>Vorlage oder eigenes Skript</span>
                        <select
                          value={pineUi.presetId || "custom"}
                          onChange={(event) => {
                            const value = event.target.value;
                            if (value === "custom") {
                              setPineUi({ ...pineUi, presetId: "custom" });
                              return;
                            }
                            const preset = PINE_FILTER_PRESETS.find(
                              (item) => item.id === value,
                            );
                            if (preset) applyPreset(preset);
                          }}
                          aria-label="Pine-Filter-Vorlage wählen"
                        >
                          <option value="custom">Eigenes Skript</option>
                          {PINE_FILTER_PRESETS.map((preset) => (
                            <option key={preset.id} value={preset.id}>
                              {preset.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p className="insights-fineprint">
                        {PINE_FILTER_PRESETS.find(
                          (preset) => preset.id === pineUi.presetId,
                        )?.description ??
                          "Eigenes indicator()-Skript mit plot(); keine imports, kein request.*, keine Alerts, kein Netzwerk."}
                      </p>
                      <label className="insights-field">
                        <span>Pine-Quelltext (eigenes, geprüftes Skript)</span>
                        <textarea
                          className="insights-pine-source"
                          value={pineUi.source}
                          rows={9}
                          spellCheck={false}
                          autoComplete="off"
                          onChange={(event) => {
                            const next = event.target.value;
                            setPineUi({
                              ...pineUi,
                              source: next,
                              presetId: presetIdForSource(next),
                              attested: false,
                            });
                          }}
                          aria-label="Pine-Filter-Quelltext"
                        />
                      </label>
                      <div className="insights-form-grid insights-form-grid-3">
                        <label className="insights-field">
                          <span>Plot-Titel (optional)</span>
                          <input
                            type="text"
                            value={pineUi.plot}
                            maxLength={PINE_FILTER_LIMITS.maxPlotLength}
                            placeholder="z. B. Signal"
                            onChange={(event) =>
                              setPineUi({
                                ...pineUi,
                                plot: event.target.value,
                              })
                            }
                          />
                        </label>
                        <label className="insights-field">
                          <span>Ausgabe</span>
                          <select
                            value={pineUi.operator}
                            onChange={(event) =>
                              setPineUi({
                                ...pineUi,
                                operator: event.target
                                  .value as ScreenerOperator,
                              })
                            }
                          >
                            {OPERATORS.map((op) => (
                              <option key={op} value={op}>
                                {operatorLabel(op)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="insights-field">
                          <span>Schwelle</span>
                          <input
                            type="number"
                            step="any"
                            value={
                              Number.isFinite(pineUi.value)
                                ? pineUi.value
                                : ""
                            }
                            onChange={(event) =>
                              setPineUi({
                                ...pineUi,
                                value:
                                  event.target.value === ""
                                    ? Number.NaN
                                    : Number(event.target.value),
                              })
                            }
                          />
                        </label>
                      </div>
                      <label className="insights-check insights-pine-attest">
                        <input
                          type="checkbox"
                          checked={pineUi.attested}
                          onChange={(event) =>
                            setPineUi({
                              ...pineUi,
                              attested: event.target.checked,
                            })
                          }
                        />
                        <span>
                          Ich bestätige: Das Skript ist mein eigenes oder von
                          mir geprüft; keine fremden oder ungeprüften
                          KI-Skripte, keine Zugriffe auf andere
                          Symbole/Timeframes.
                        </span>
                      </label>
                      {pineSourceProblem && (
                        <p className="insights-inline-gap" role="alert">
                          {pineSourceProblem}
                        </p>
                      )}
                      <p className="insights-fineprint">
                        Berechnung je Kandidat auf Tagesbars; Fehler und
                        Timeouts erscheinen als Datenlücken.
                      </p>
                    </>
                  )}
                </fieldset>

                <div className="insights-form-grid insights-form-grid-3">
                  <label className="insights-field">
                    <span>Sortierung</span>
                    <select
                      value={draft.sort.field}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          sort: {
                            ...draft.sort,
                            field: event.target.value as ScreenerField,
                          },
                        })
                      }
                    >
                      {FIELD_DEFS.map((option) => (
                        <option key={option.field} value={option.field}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="insights-field">
                    <span>Richtung</span>
                    <select
                      value={draft.sort.direction}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          sort: {
                            ...draft.sort,
                            direction: event.target.value as "asc" | "desc",
                          },
                        })
                      }
                    >
                      <option value="desc">absteigend</option>
                      <option value="asc">aufsteigend</option>
                    </select>
                  </label>
                  <label className="insights-field">
                    <span>Limit</span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      step={1}
                      value={Number.isFinite(draft.limit) ? draft.limit : ""}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          limit:
                            event.target.value === ""
                              ? Number.NaN
                              : Math.trunc(Number(event.target.value)),
                        })
                      }
                    />
                  </label>
                </div>

                <div className="insights-item-actions">
                  <Button
                    type="button"
                    className="primary"
                    disabled={running}
                    onClick={() => void execute()}
                  >
                    {running ? "Läuft …" : "Ausführen"}
                  </Button>
                  <Button
                    type="button"
                    disabled={saving}
                    onClick={() => void saveScreen()}
                  >
                    <Save aria-hidden="true" />{" "}
                    {saving
                      ? "Wird gespeichert …"
                      : activeId
                        ? "Änderung speichern"
                        : "Regel speichern"}
                  </Button>
                  {activeId && (
                    <Button
                      type="button"
                      className="insights-danger-quiet"
                      disabled={deleting || saving}
                      onClick={() => void deleteScreen()}
                    >
                      <Trash2 aria-hidden="true" />{" "}
                      {deleting ? "Wird gelöscht …" : "Löschen"}
                    </Button>
                  )}
                </div>
                <p className="insights-fineprint">
                  Vollmarkt wird in Abschnitten gelesen; nach 5 Minuten stoppt
                  der Lauf mit ausdrücklichem „Fortsetzen“. Pine-Regeln gelten
                  nur im Screener.
                </p>
              </div>
            </section>
          )}

          <ScreenerResults
            result={runResult}
            running={running}
            progress={progress}
            error={runError}
            staleDraft={staleDraft}
            profile={profile}
            go={go}
            watchlistLength={p.watchlist.length}
            universumConfigured={universumConfigured}
            onRetry={() => void execute()}
            onCancel={cancelRun}
            onResume={resumeRun}
          />
        </div>
      </div>
    </div>
  );
}
