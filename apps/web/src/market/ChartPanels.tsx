import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  NativeIndicatorInfo,
  SerializedDrawing,
} from "@luxalgo/vela";
import {
  Bell,
  BellOff,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import type { Profile } from "@tapebell/contracts";
import { Button, Tool } from "@tapebell/ui";
import { api, bars, type FeatureProps } from "../feature";
import type {
  CalendarResponse,
  Gap,
  YieldCurve,
} from "../insights/types";
import {
  pineAlertsApi,
  type AlertRecord,
  type AlertRule,
  type AlertsResponse,
} from "../pine/types";
import type { ChatResponse } from "../assistant/shared";
import {
  describeMarketError,
  formatNumber,
  formatTime,
  getFeedEvents,
  getFeedStatus,
  getHistory,
  reasonLabel,
  toApiInterval,
} from "./client";
import {
  getSeriesLimits,
  getSeriesWarning,
  subscribeSeriesWarnings,
} from "./provider";
import type {
  FeedEvent,
  FeedStatus,
  HistoryStatusResponse,
} from "./types";
import { WorkspaceActions } from "./components";
import type { WorkspaceController } from "./useWorkspace";
import {
  CALENDAR_TYPE_LABELS,
  IMPORTANCE_LABELS,
  fmtCount,
  fmtDate as fmtLocaleDate,
} from "../insights/format";

export type ChartPanelId =
  | "alerts"
  | "objects"
  | "layout"
  | "calendar"
  | "notes"
  | "chat"
  | "connections"
  | "settings"
  | "help";

type ProfileInput = Omit<Profile, "ready">;

interface PanelProps {
  p: Profile;
  symbol: string;
  interval: string;
  controller: WorkspaceController;
  commit: (profile: Profile) => Promise<boolean>;
  showNotice: (message: string) => void;
  onPanel: (panel: ChartPanelId | null) => void;
  go: FeatureProps["go"];
  onScreenshotStudio: () => void;
}

/* ------------------------------------------------------------------ */
/* Shared state hook                                                   */
/* ------------------------------------------------------------------ */

function usePanelResource<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    loadRef
      .current(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        if (caught instanceof DOMException && caught.name === "AbortError")
          return;
        setError(
          caught instanceof Error
            ? caught.message
            : "Daten konnten nicht geladen werden.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [key, tick]);
  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { data, loading, error, reload };
}

function PanelMessage({
  error,
  loading,
  loadingText = "Wird geladen …",
  onRetry,
  children,
}: {
  error?: string | null;
  loading?: boolean;
  loadingText?: string;
  onRetry?: () => void;
  children?: React.ReactNode;
}) {
  if (loading && !error) {
    return (
      <p className="market-muted market-small" role="status">
        {loadingText}
      </p>
    );
  }
  if (error) {
    return (
      <div className="market-error market-search-error" role="alert">
        <span>{error}</span>
        {onRetry && (
          <Button type="button" onClick={onRetry}>
            Erneut versuchen
          </Button>
        )}
      </div>
    );
  }
  return <>{children}</>;
}

/* ------------------------------------------------------------------ */
/* Alerts                                                              */
/* ------------------------------------------------------------------ */

function ruleText(alert: AlertRecord): string {
  const rule = alert.rule;
  if (!rule) return "Regel nicht lesbar";
  if (rule.condition.type === "price") {
    const mode = rule.condition.mode === "cross" ? "kreuzt" : "ist";
    const op = rule.condition.crossing === "above" ? "über" : "unter";
    return `${rule.symbol} · ${rule.interval} · Preis ${mode} ${rule.condition.threshold} ${op}`;
  }
  return `${rule.symbol} · Pine-Signal`;
}

function AlertsPanel({
  p,
  symbol,
  showNotice,
}: {
  p: Profile;
  symbol: string;
  showNotice: (message: string) => void;
}) {
  const resource = usePanelResource<AlertsResponse>("chart-alerts", (signal) =>
    pineAlertsApi.list(signal),
  );
  const [threshold, setThreshold] = useState("");
  const [crossing, setCrossing] = useState<"above" | "below">("above");
  const [mode, setMode] = useState<"cross" | "level">("cross");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formNotice, setFormNotice] = useState<string | null>(null);
  const [draftSymbol, setDraftSymbol] = useState("");
  const symbolSafe = draftSymbol || symbol.trim().toUpperCase();

  async function createAlert() {
    setFormError(null);
    setFormNotice(null);
    const value = Number(threshold.replace(",", "."));
    if (!/^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/.test(symbolSafe)) {
      setFormError("Kein gültiges Symbol im aktiven Chart.");
      return;
    }
    if (!Number.isFinite(value) || value <= 0) {
      setFormError("Schwelle muss größer als 0 sein.");
      return;
    }
    const rule: AlertRule = {
      version: 1,
      name: `Preisalarm ${symbolSafe}`,
      kind: "price",
      checker: "companion",
      symbol: symbolSafe,
      interval: "D",
      session: "any",
      evaluation: "bar_close",
      condition: { type: "price", mode, crossing, threshold: value },
      repeat: "once",
      cooldownMinutes: 0,
      channel: { type: "inapp" },
      enabled: true,
    };
    setBusy(true);
    try {
      const response = await pineAlertsApi.save({ rule });
      setFormNotice(`Alarm gespeichert (Stand ${response.alert.revision}).`);
      setThreshold("");
      setDraftSymbol("");
      resource.reload();
      showNotice("Preisalarm gespeichert.");
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : "Alarm konnte nicht gespeichert werden.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function toggle(alert: AlertRecord) {
    if (!alert.rule) return;
    setFormError(null);
    setFormNotice(null);
    setBusy(true);
    try {
      await pineAlertsApi.save({
        id: alert.id,
        rule: { ...alert.rule, enabled: !alert.rule.enabled },
      });
      resource.reload();
      showNotice(
        alert.rule.enabled ? "Alarm pausiert." : "Alarm wieder aktiviert.",
      );
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : "Alarm konnte nicht geändert werden.",
      );
    } finally {
      setBusy(false);
    }
  }

  const alerts = resource.data?.alerts ?? [];
  const events = resource.data?.events ?? [];
  return (
    <div className="market-rail-section">
      <div className="market-row market-between">
        <span className="market-muted market-small">
          {p.zone}{resource.data && ` · ${fmtCount(alerts.length, "Alarm", "Alarme")}`}
        </span>
        <Tool label="Alarme neu laden" onClick={resource.reload}>
          <RefreshCw />
        </Tool>
      </div>
      <PanelMessage
        error={resource.error}
        loading={resource.loading && !resource.data}
        onRetry={resource.reload}
      >
        <div className="market-rail-form">
          {draftSymbol && draftSymbol !== symbol && (
            <p role="status">Dieser Entwurf gilt weiterhin für {draftSymbol}.</p>
          )}
          <label className="market-inline-field">
            <span>Schwelle ({symbolSafe || "Kein Symbol"})</span>
            <input
              inputMode="decimal"
              value={threshold}
              placeholder="z. B. 180,00"
              onChange={(event) => {
                setDraftSymbol(event.target.value ? symbolSafe : "");
                setThreshold(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !busy) void createAlert();
              }}
            />
          </label>
          <div className="market-rail-form-row">
            <label className="market-inline-field">
              <span>Richtung</span>
              <select
                value={crossing}
                onChange={(event) => {
                  setDraftSymbol(symbolSafe);
                  setCrossing(event.target.value as "above" | "below");
                }}
              >
                <option value="above">über</option>
                <option value="below">unter</option>
              </select>
            </label>
            <label className="market-inline-field">
              <span>Auslöser</span>
              <select
                value={mode}
                onChange={(event) => {
                  setDraftSymbol(symbolSafe);
                  setMode(event.target.value as "cross" | "level");
                }}
              >
                <option value="cross">kreuzt</option>
                <option value="level">ist</option>
              </select>
            </label>
          </div>
          <Button
            className="primary"
            disabled={busy || !symbolSafe || !threshold.trim()}
            onClick={() => void createAlert()}
          >
            <Plus /> Preisalarm anlegen
          </Button>
          {formError && (
            <p className="market-error market-small" role="alert">
              {formError}
            </p>
          )}
          {formNotice && (
            <p className="market-muted market-small" role="status">
              {formNotice}
            </p>
          )}
        </div>
        {alerts.length === 0 ? (
          <p className="market-muted market-small">
            Noch keine Alarme gespeichert. Lege oben einen Preisalarm für das
            aktive Chart-Symbol an.
          </p>
        ) : (
          <ul className="market-rail-list">
            {alerts.map((alert) => (
              <li key={alert.id} className="market-rail-list-item">
                <div>
                  <strong>{alert.name}</strong>
                  <small className="market-muted">
                    {ruleText(alert)}
                  </small>
                  <small className="market-muted">
                    {alert.rule?.enabled ? "aktiv" : "pausiert"}
                    {alert.lastStatus ? ` · ${alert.lastStatus}` : ""}
                    {alert.lastCheck
                      ? ` · ${formatTime(alert.lastCheck, p.zone, p.locale)}`
                      : ""}
                  </small>
                  {alert.lastError && (
                    <small className="market-error">{alert.lastError}</small>
                  )}
                </div>
                <Tool
                  label={
                    alert.rule?.enabled
                      ? `${alert.name} pausieren`
                      : `${alert.name} aktivieren`
                  }
                  disabled={busy || !alert.rule}
                  onClick={() => void toggle(alert)}
                >
                  {alert.rule?.enabled ? <BellOff /> : <Bell />}
                </Tool>
              </li>
            ))}
          </ul>
        )}
        {events.length > 0 && (
          <div>
            <p className="market-muted market-small">
              Letzte Auslösungen ({events.length})
            </p>
            <ul className="market-rail-list">
              {events.slice(0, 5).map((event) => (
                <li key={event.id} className="market-rail-list-item">
                  <div>
                    <strong>{event.alertName}</strong>
                    <small className="market-muted">
                      {formatTime(event.occurredAt, p.zone, p.locale)} ·{" "}
                      {event.message ?? event.status}
                      {event.value !== null ? ` · ${event.value}` : ""}
                    </small>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </PanelMessage>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Objects (drawings + indicators)                                     */
/* ------------------------------------------------------------------ */

function ObjectsPanel({
  controller,
  p,
}: {
  controller: WorkspaceController;
  p: Profile;
}) {
  const { ws, ready } = controller;
  const [drawings, setDrawings] = useState<SerializedDrawing[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [indicators, setIndicators] = useState<
    Array<{
      id: string;
      title: string;
      visible: boolean;
      nativeType: string | null;
    }>
  >([]);
  const [catalog, setCatalog] = useState<NativeIndicatorInfo[]>([]);
  const [nativeType, setNativeType] = useState("");
  const [tool, setTool] = useState<string | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!ws) return;
    try {
      const chart = ws.chart;
      const list = chart.drawings.all();
      setDrawings(list);
      setTool(chart.drawings.getTool());
      setCanUndo(chart.drawings.canUndo());
      setCanRedo(chart.drawings.canRedo());
      setSelectedId((current) =>
        current && list.some((item) => item.id === current) ? current : null,
      );
      setIndicators(
        chart.indicators().map((handle) => ({
          id: handle.id,
          title: handle.title,
          visible: handle.visible,
          nativeType: handle.nativeType ?? null,
        })),
      );
      const nativeCatalog = await chart.availableNativeIndicators();
      setCatalog(nativeCatalog);
      setNativeType((current) =>
        current || nativeCatalog[0]?.type || "",
      );
    } catch {
      // Renderer may be replaced while a workspace state is applied.
    }
  }, [ws]);

  useEffect(() => {
    if (!ws || !ready) return;
    let disposed = false;
    let offs: Array<() => void> = [];
    const bind = () => {
      for (const off of offs) off();
      offs = [];
      try {
        const chart = ws.chart;
        const events = [
          "drawing:created",
          "drawing:edited",
          "drawing:removed",
          "drawing:replaced",
          "drawing:selected",
          "indicator:added",
          "indicator:removed",
          "indicator:visibility",
          "indicator:error",
          "market:changed",
        ] as const;
        for (const event of events) {
          offs.push(chart.on(event, () => void refresh()));
        }
      } catch {
        // Chart not ready.
      }
      void refresh();
    };
    bind();
    const wsOffs = [
      ws.on("cell:created", bind),
      ws.on("cell:destroyed", bind),
      ws.on("cell:active", bind),
      ws.on("state:changed", () => void refresh()),
    ];
    return () => {
      disposed = true;
      void disposed;
      for (const off of offs) off();
      for (const off of wsOffs) off();
    };
  }, [ws, ready, refresh]);

  const selected = drawings.find((item) => item.id === selectedId) ?? null;
  function armTool(type: string | null) {
    if (!ws) return;
    try {
      if (type !== null) ws.chart.drawings.setMode(null);
      ws.chart.drawings.setTool(type);
      setMessage(
        type ? `Zeichenwerkzeug aktiv: ${type}. Escape beendet es.` : "Auswahlmodus aktiv.",
      );
      void refresh();
    } catch (error) {
      setMessage(describeMarketError(error));
    }
  }
  async function addIndicator() {
    if (!ws || !nativeType) return;
    setBusy(true);
    setMessage(null);
    try {
      await ws.chart.addNativeIndicator(nativeType);
      setMessage("Indikator hinzugefügt.");
      await refresh();
    } catch (error) {
      setMessage(`Indikator konnte nicht hinzugefügt werden: ${describeMarketError(error)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="market-rail-section">
      <div className="market-row market-between">
        <strong className="market-small">Zeichnungen ({drawings.length})</strong>
        <Tool label="Objekte neu lesen" onClick={() => void refresh()}>
          <RefreshCw />
        </Tool>
      </div>
      <div className="market-row market-wrap">
        <Button
          className={tool === "trendline" ? "primary" : ""}
          onClick={() => armTool("trendline")}
        >
          Trendlinie
        </Button>
        <Button onClick={() => armTool("hline")}>Horizontale</Button>
        <Button
          className={tool === "fibretracement" ? "primary" : ""}
          onClick={() => armTool("fibretracement")}
        >
          Fibonacci
        </Button>
        <Button onClick={() => armTool(null)}>Auswahl</Button>
        <Button
          disabled={!ws || !canUndo}
          onClick={() => {
            ws?.chart.drawings.undo();
            void refresh();
          }}
        >
          Rückgängig
        </Button>
        <Button
          disabled={!ws || !canRedo}
          onClick={() => {
            ws?.chart.drawings.redo();
            void refresh();
          }}
        >
          Wiederholen
        </Button>
      </div>
      {selected && ws && (
        <div className="market-row market-wrap">
          <Button
            onClick={() => {
              ws.chart.drawings.duplicate([selected.id]);
              void refresh();
            }}
          >
            Duplizieren
          </Button>
          <Button
            onClick={() => {
              ws.chart.drawings.bringToFront(selected.id);
              void refresh();
            }}
          >
            Nach vorn
          </Button>
          <Button
            onClick={() => {
              ws.chart.drawings.sendToBack(selected.id);
              void refresh();
            }}
          >
            Nach hinten
          </Button>
        </div>
      )}
      {message && (
        <p className="market-muted market-small" role="status">
          {message}
        </p>
      )}
      {drawings.length === 0 ? (
        <p className="market-muted market-small">
          Noch keine Zeichnungen im Chart. Wähle ein Werkzeug und setze Anker.
        </p>
      ) : (
        <ul className="market-rail-list market-tree">
          {drawings.map((drawing) => {
            const locked = Boolean(drawing.locked);
            const visible = drawing.visible !== false;
            return (
              <li
                key={drawing.id}
                className={
                  selectedId === drawing.id
                    ? "market-rail-list-item market-tree-row market-tree-row-selected"
                    : "market-rail-list-item market-tree-row"
                }
              >
                <button
                  type="button"
                  className="market-tree-title"
                  onClick={() => {
                    setSelectedId(drawing.id);
                    try {
                      ws?.chart.drawings.select([drawing.id]);
                    } catch {
                      // Selection stays inspectable.
                    }
                  }}
                >
                  <strong>{drawing.type}</strong>
                  <small className="market-muted">
                    {visible ? "sichtbar" : "ausgeblendet"} ·{" "}
                    {locked ? "gesperrt" : "bearbeitbar"}
                  </small>
                </button>
                <div className="market-row">
                  <Tool
                    label={locked ? "Entsperren" : "Sperren"}
                    disabled={!ws}
                    onClick={() => {
                      ws?.chart.drawings.lock(drawing.id, !locked);
                      void refresh();
                    }}
                  >
                    {locked ? <Lock /> : <LockOpen />}
                  </Tool>
                  <Tool
                    label={visible ? "Ausblenden" : "Einblenden"}
                    disabled={!ws}
                    onClick={() => {
                      ws?.chart.drawings.show(drawing.id, !visible);
                      void refresh();
                    }}
                  >
                    {visible ? <Eye /> : <EyeOff />}
                  </Tool>
                  <Tool
                    label={`${drawing.type} löschen`}
                    disabled={!ws}
                    onClick={() => {
                      ws?.chart.drawings.remove(drawing.id);
                      void refresh();
                    }}
                  >
                    <Trash2 />
                  </Tool>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="market-rail-divider" />
      <strong className="market-small">Indikatoren ({indicators.length})</strong>
      {indicators.length === 0 ? (
        <p className="market-muted market-small">
          Keine Indikatoren aktiv.
        </p>
      ) : (
        <ul className="market-rail-list">
          {indicators.map((indicator) => (
            <li key={indicator.id} className="market-rail-list-item">
              <div>
                <strong>{indicator.title}</strong>
                <small className="market-muted">
                  {indicator.nativeType
                    ? `Vela nativ · ${indicator.nativeType}`
                    : "Pine"}
                </small>
              </div>
              <div className="market-row">
                <Tool
                  label={indicator.visible ? "Ausblenden" : "Einblenden"}
                  disabled={!ws}
                  onClick={() => {
                    const handle = ws?.chart
                      .indicators()
                      .find((item) => item.id === indicator.id);
                    handle?.setVisible(!indicator.visible);
                    void refresh();
                  }}
                >
                  {indicator.visible ? <Eye /> : <EyeOff />}
                </Tool>
                <Tool
                  label={`${indicator.title} entfernen`}
                  disabled={!ws}
                  onClick={() => {
                    const handle = ws?.chart
                      .indicators()
                      .find((item) => item.id === indicator.id);
                    handle?.remove();
                    void refresh();
                  }}
                >
                  <Trash2 />
                </Tool>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="market-rail-form-row">
        <label className="market-inline-field market-grow">
          <span>Indikator hinzufügen</span>
          <select
            value={nativeType}
            onChange={(event) => setNativeType(event.target.value)}
          >
            {catalog.map((item) => (
              <option key={item.type} value={item.type}>
                {item.title}
              </option>
            ))}
          </select>
        </label>
        <Button
          className="primary"
          disabled={busy || !nativeType || !ws}
          onClick={() => void addIndicator()}
        >
          <Plus /> Hinzufügen
        </Button>
      </div>
      <p className="market-muted market-small">
        Zeitraum {p.zone} · Zeichnungen und Indikatoren bleiben im Workspace
        gespeichert.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Calendar                                                             */
/* ------------------------------------------------------------------ */

const DAY_MS = 86_400_000;

function calendarGapTitle(gap: Gap): string {
  switch (gap.code) {
    case "unconfigured":
      return "Keine Kalenderquelle eingerichtet. Makro- und Unternehmensereignisse sind derzeit nicht verfügbar.";
    case "invalid_response":
      return "Die Kalenderquelle liefert derzeit kein lesbares Format.";
    case "timeout":
      return "Die Kalenderquelle hat nicht rechtzeitig geantwortet.";
    case "unavailable":
      return "Die Kalenderquelle ist derzeit nicht erreichbar.";
    case "partial":
      return "Einige Kalendereinträge waren unvollständig oder wurden ausgelassen.";
    case "omitted":
      return "Einige Kalendereinträge wurden nicht übernommen.";
    default:
      return gap.message;
  }
}

function yieldCurveStatus(
  curve: YieldCurve,
  data: CalendarResponse,
): { text: string; details: string[] } {
  if (curve.available) {
    const count = curve.points.filter(
      (point) => point.yieldPercent !== null,
    ).length;
    return {
      text: `${count} Laufzeiten · Quelle ${curve.source ?? "unbekannt"}`,
      details: [],
    };
  }
  const yieldGaps = data.gaps.filter((gap) => gap.area === "yieldCurve");
  const source = data.sources.find((item) => item.role === "Zinskurve");
  const details = [
    ...new Set(
      [
        ...yieldGaps.map((gap) => gap.message?.trim()),
        curve.reason?.trim(),
        source?.message?.trim(),
      ].filter((item): item is string => Boolean(item)),
    ),
  ];
  const unconfigured =
    yieldGaps.some((gap) => gap.code === "unconfigured") ||
    source?.configured === false ||
    /nicht konfiguriert|not_configured|nicht eingerichtet|keine datenquelle/i.test(
      curve.reason ?? "",
    );
  const failed =
    yieldGaps.some((gap) =>
      ["unavailable", "timeout", "invalid_response", "partial"].includes(
        gap.code,
      ),
    ) || Boolean(curve.reason);
  const text = unconfigured
    ? "Zinsdatenquelle nicht eingerichtet – Einrichtung in den Datenquellen."
    : failed
      ? "Zinsdaten konnten nicht geladen werden. Datenquelle prüfen oder erneut versuchen."
      : "Keine Zinsdaten verfügbar – die Quelle lieferte keine gültigen Laufzeiten.";
  return { text, details };
}

function CalendarPanel({
  p,
  go,
}: {
  p: Profile;
  go: FeatureProps["go"];
}) {
  const resource = usePanelResource<CalendarResponse>(
    `chart-calendar:${p.zone}`,
    (signal) => {
      const now = Date.now();
      const from = new Date(now - 2 * DAY_MS).toISOString().slice(0, 10);
      const to = new Date(now + 30 * DAY_MS).toISOString().slice(0, 10);
      return api<CalendarResponse>(
        `insights/calendar?${new URLSearchParams({ from, to, types: "macro,centralbank,earnings,dividend" })}`,
        undefined,
        signal,
      );
    },
  );
  const events = resource.data?.events ?? [];
  const calendarGaps = useMemo(
    () =>
      (resource.data?.gaps ?? []).filter((gap) => gap.area === "calendar"),
    [resource.data?.gaps],
  );
  const gaps = useMemo(() => {
    const seenFriendly = new Set<string>();
    const seenTechnical = new Set<string>();
    const friendly: string[] = [];
    const technical: string[] = [];
    for (const gap of calendarGaps) {
      const title = calendarGapTitle(gap);
      if (title && !seenFriendly.has(title)) {
        seenFriendly.add(title);
        friendly.push(title);
      }
      const detail = gap.message?.trim();
      if (detail && detail !== title && !seenTechnical.has(detail)) {
        seenTechnical.add(detail);
        technical.push(detail);
      }
    }
    return { friendly, technical };
  }, [calendarGaps]);
  const yieldStatus = useMemo(
    () =>
      resource.data
        ? yieldCurveStatus(resource.data.yieldCurve, resource.data)
        : null,
    [resource.data],
  );
  const technicalDetails = useMemo(
    () => [
      ...new Set([...gaps.technical, ...(yieldStatus?.details ?? [])]),
    ],
    [gaps.technical, yieldStatus],
  );
  const hasUnconfiguredSource =
    calendarGaps.some((gap) => gap.code === "unconfigured") ||
    (resource.data?.gaps ?? []).some(
      (gap) => gap.area === "yieldCurve" && gap.code === "unconfigured",
    );
  return (
    <div className="market-rail-section">
      <div className="market-row market-between">
        <span className="market-muted market-small">
          Makro, Zentralbanken, Earnings, Dividenden · 30 Tage
        </span>
        <Tool label="Kalender neu laden" onClick={resource.reload}>
          <RefreshCw />
        </Tool>
      </div>
      <PanelMessage
        error={resource.error}
        loading={resource.loading && !resource.data}
        onRetry={resource.reload}
      >
        {resource.data && events.length === 0 && gaps.friendly.length === 0 && (
          <p className="market-muted market-small">
            Keine Kalendereinträge im Zeitraum.
          </p>
        )}
        {events.length > 0 && (
          <ul className="market-rail-list">
            {events.slice(0, 20).map((event) => (
              <li key={event.id} className="market-rail-list-item">
                <div>
                  <strong>{event.title}</strong>
                  <small className="market-muted">
                    {event.date
                      ? fmtLocaleDate(
                          Date.parse(`${event.date}T12:00:00Z`),
                          { locale: p.locale, zone: p.zone, clock24: p.clock24 },
                          false,
                        )
                      : event.time
                        ? fmtLocaleDate(
                            event.time,
                            {
                              locale: p.locale,
                              zone: p.zone,
                              clock24: p.clock24,
                            },
                            true,
                          )
                        : "Zeit unbekannt"}{" "}
                    · {CALENDAR_TYPE_LABELS[event.type] ?? event.type}
                    {event.country ? ` · ${event.country}` : ""}
                  </small>
                  <small className="market-muted">
                    Relevanz:{" "}
                    {IMPORTANCE_LABELS[event.importance] ?? event.importance}
                    {event.estimate !== null
                      ? ` · Erwartung ${formatNumber(event.estimate, 2)}${event.unit ? ` ${event.unit}` : ""}`
                      : ""}
                    {event.actual !== null
                      ? ` · Ist ${formatNumber(event.actual, 2)}${event.unit ? ` ${event.unit}` : ""}`
                      : ""}{" "}
                    · Quelle {event.source}
                  </small>
                </div>
              </li>
            ))}
          </ul>
        )}
        {resource.data?.yieldCurve && yieldStatus && (
          <p
            className="market-muted market-small"
            title={
              yieldStatus.details.length
                ? yieldStatus.details.join(" · ")
                : undefined
            }
          >
            Zinskurve: {yieldStatus.text}
          </p>
        )}
        {gaps.friendly.map((message) => (
          <p key={message} className="market-muted market-small" role="status">
            {message}
          </p>
        ))}
        {hasUnconfiguredSource && (
          <button
            type="button"
            className="market-inline-link"
            onClick={() => go("D20")}
          >
            Datenquellen öffnen
          </button>
        )}
        {technicalDetails.length > 0 && (
          <details className="market-calendar-details">
            <summary>Technische Details</summary>
            {technicalDetails.map((message) => (
              <p key={message} className="market-muted market-small">
                {message}
              </p>
            ))}
          </details>
        )}
      </PanelMessage>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Notes                                                                */
/* ------------------------------------------------------------------ */

function NotesPanel({
  p,
  symbol,
  showNotice,
}: {
  p: Profile;
  symbol: string;
  showNotice: (message: string) => void;
}) {
  const storageKey = `tapebell:chart-notes:v1:${p.locale}:${symbol.trim().toUpperCase() || "workspace"}`;
  const [text, setText] = useState("");
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const latestRef = useRef("");
  const savedValueRef = useRef<string | null>(null);
  useEffect(() => {
    setError(null);
    setSavedAt(null);
    let loaded = "";
    try {
      loaded = window.localStorage.getItem(storageKey) ?? "";
    } catch {
      setError("Lokaler Speicher ist nicht verfügbar.");
    }
    latestRef.current = loaded;
    savedValueRef.current = loaded;
    setText(loaded);
    return () => {
      if (timer.current) {
        window.clearTimeout(timer.current);
        timer.current = undefined;
      }
      // Flush pending edits synchronously when the panel closes quickly
      // (Escape, X or symbol change) before the debounce timer or blur runs.
      if (latestRef.current !== savedValueRef.current) {
        try {
          if (latestRef.current.trim() === "")
            window.localStorage.removeItem(storageKey);
          else window.localStorage.setItem(storageKey, latestRef.current);
          savedValueRef.current = latestRef.current;
        } catch {
          // Storage errors were already surfaced by persist().
        }
      }
    };
  }, [storageKey]);
  const persist = useCallback(
    (value: string) => {
      latestRef.current = value;
      try {
        if (value.trim() === "") window.localStorage.removeItem(storageKey);
        else window.localStorage.setItem(storageKey, value);
        savedValueRef.current = value;
        setSavedAt(Date.now());
        setError(null);
      } catch {
        setError("Notiz konnte nicht lokal gespeichert werden.");
      }
    },
    [storageKey],
  );
  return (
    <div className="market-rail-section">
      <p className="market-muted market-small">
        Persönliche Notizen zu {symbol.trim().toUpperCase() || "diesem Arbeitsbereich"}
        . Nur lokal in diesem Browser gespeichert.
      </p>
      <label className="market-inline-field">
        <span>Notiz</span>
        <textarea
          className="market-notes-input"
          rows={10}
          value={text}
          placeholder="Beobachtung, These, Kursmarken …"
          onChange={(event) => {
            const next = event.target.value;
            latestRef.current = next;
            setText(next);
            if (timer.current) window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => {
              timer.current = undefined;
              persist(next);
            }, 350);
          }}
          onBlur={(event) => {
            if (timer.current) {
              window.clearTimeout(timer.current);
              timer.current = undefined;
            }
            persist(event.currentTarget.value);
          }}
        />
      </label>
      <div className="market-row market-between">
        <span className="market-muted market-small" role="status">
          {error
            ? error
            : savedAt
              ? `Gespeichert ${formatTime(savedAt, p.zone, p.locale)}`
              : "Noch keine Änderung gespeichert"}
        </span>
        <Button
          onClick={() => {
            if (!text.trim()) return;
            if (!window.confirm("Notiz für dieses Symbol leeren?")) return;
            setText("");
            persist("");
            showNotice("Notiz geleert.");
          }}
          disabled={!text.trim()}
        >
          Leeren
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Chat                                                                 */
/* ------------------------------------------------------------------ */

function ChatPanel({
  p,
  symbol,
  interval,
  showNotice,
  go,
  onPanel,
}: {
  p: Profile;
  symbol: string;
  interval: string;
  showNotice: (message: string) => void;
  go: FeatureProps["go"];
  onPanel: (panel: ChartPanelId | null) => void;
}) {
  const [status, setStatus] = useState<{
    settings: { aiEnabled: boolean };
    ai: {
      available: boolean;
      dailyLimit: number;
      used: number;
      remaining: number;
      model: string | null;
    };
  } | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [attach, setAttach] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<
    Array<{ id: number; question: string; response: ChatResponse }>
  >([]);
  const [optInChecked, setOptInChecked] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const counter = useRef(1);

  const loadStatus = useCallback(async () => {
    setStatusError(null);
    try {
      const data = await api<{
        settings: { aiEnabled: boolean };
        ai: {
          available: boolean;
          dailyLimit: number;
          used: number;
          remaining: number;
          model: string | null;
        };
      }>("assistant/status");
      setStatus(data);
    } catch (caught) {
      setStatusError(
        caught instanceof Error
          ? caught.message
          : "Assistentenstatus nicht verfügbar.",
      );
    }
  }, []);
  useEffect(() => {
    void loadStatus();
    return () => abortRef.current?.abort();
  }, [loadStatus]);

  const aiReady = Boolean(
    status &&
      status.settings.aiEnabled &&
      status.ai.available &&
      status.ai.remaining > 0,
  );

  async function enable() {
    if (!optInChecked) return;
    setStatusError(null);
    try {
      await api("assistant/settings", { aiEnabled: true });
      await loadStatus();
      showNotice("KI ausdrücklich aktiviert.");
    } catch (caught) {
      setStatusError(
        caught instanceof Error
          ? caught.message
          : "Aktivierung fehlgeschlagen.",
      );
    }
  }

  async function send() {
    const text = prompt.trim();
    if (!text || busy || !aiReady) return;
    if (text.length > 2000) {
      setError("Die Eingabe darf höchstens 2000 Zeichen enthalten.");
      return;
    }
    setBusy(true);
    setError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const body: Record<string, unknown> = {
        mode: "explain",
        prompt: text,
        allowContext: attach,
      };
      if (attach) {
        const series = await bars(symbol, interval || "D", controller.signal);
        const selected = series.bars.slice(-60);
        if (!selected.length) {
          throw new Error(
            "Keine Kursdaten für den Chartkontext verfügbar.",
          );
        }
        body.context = {
          symbol: symbol.toUpperCase(),
          interval: interval || "D",
          bars: selected.map((bar) => ({
            time: bar.time,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            volume: bar.volume,
          })),
        };
      }
      const response = await api<ChatResponse>(
        "assistant/chat",
        body,
        controller.signal,
      );
      setAnswers((previous) =>
        [
          { id: counter.current++, question: text, response },
          ...previous,
        ].slice(0, 4),
      );
      setPrompt("");
      await loadStatus();
    } catch (caught) {
      if (controller.signal.aborted) {
        setError("Anfrage abgebrochen.");
      } else {
        setError(
          caught instanceof Error
            ? caught.message
            : "KI-Anfrage fehlgeschlagen.",
        );
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
    }
  }

  return (
    <div className="market-rail-section">
      <div className="market-row market-between">
        <span className="market-muted market-small">
          KI-Chat · nur Erklärung, keine Orderausführung
        </span>
        <Tool label="Assistentenstatus neu laden" onClick={() => void loadStatus()}>
          <RefreshCw />
        </Tool>
      </div>
      {statusError && (
        <p className="market-error market-small" role="alert">
          {statusError}
        </p>
      )}
      {!status && !statusError && (
        <p className="market-muted market-small" role="status">
          Assistentenstatus wird geladen …
        </p>
      )}
      {status && !status.ai.available && (
        <div className="market-rail-form">
          <p className="market-muted market-small">
            Kein KI-Anbieter eingerichtet. Richte einen Anbieter im
            Copilot-Bereich ein, um den Chart-Chat zu nutzen; der Chart bleibt
            unabhängig bedienbar.
          </p>
          <Button
            className="primary"
            onClick={() => {
              onPanel(null);
              go("D15");
            }}
          >
            Copilot-Einrichtung öffnen
          </Button>
        </div>
      )}
      {status && status.ai.available && !status.settings.aiEnabled && (
        <div className="market-rail-form">
          <p className="market-muted market-small">
            KI ist deaktiviert (Opt-in erforderlich). Ohne Aktivierung werden
            keine Eingaben oder Chartdaten an einen KI-Dienst gesendet.
          </p>
          <label className="market-check-line">
            <input
              type="checkbox"
              checked={optInChecked}
              onChange={(event) => setOptInChecked(event.target.checked)}
            />
            <span>
              KI ausdrücklich aktivieren und Daten an den konfigurierten
              KI-Dienst senden
            </span>
          </label>
          <Button
            className="primary"
            disabled={!optInChecked}
            onClick={() => void enable()}
          >
            KI aktivieren
          </Button>
        </div>
      )}
      {status && status.settings.aiEnabled && status.ai.available && (
        <>
          {status.ai.dailyLimit === 0 && (
            <p className="market-muted market-small">
              Tageskontingent ist 0; KI-Anfragen sind gesperrt.
            </p>
          )}
          {status.ai.dailyLimit > 0 && (
            <p className="market-muted market-small">
              Modell {status.ai.model ?? "unbekannt"} · Kontingent{" "}
              {status.ai.used}/{status.ai.dailyLimit}
            </p>
          )}
          <label className="market-inline-field">
            <span>Frage zum Chart ({symbol || "kein Symbol"})</span>
            <textarea
              className="market-notes-input"
              rows={4}
              value={prompt}
              maxLength={2000}
              placeholder="z. B. Erkläre den aktuellen Verlauf …"
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
          </label>
          <label className="market-check-line">
            <input
              type="checkbox"
              checked={attach}
              onChange={(event) => setAttach(event.target.checked)}
              disabled={!symbol}
            />
            <span>
              Chartkontext anhängen (Symbol, Intervall, bis zu 60 Kerzen)
            </span>
          </label>
          <div className="market-row">
            <Button
              className="primary"
              disabled={busy || !aiReady || !prompt.trim()}
              onClick={() => void send()}
            >
              {busy ? "Anfrage läuft …" : "Senden"}
            </Button>
            {busy && (
              <Button onClick={() => abortRef.current?.abort()}>Abbrechen</Button>
            )}
          </div>
          {error && (
            <p className="market-error market-small" role="alert">
              {error}
            </p>
          )}
          {answers.map((entry) => (
            <article key={entry.id} className="market-rail-answer">
              <small className="market-muted">Frage: {entry.question}</small>
              <p>{entry.response.answer}</p>
              {entry.response.pine && (
                <pre className="market-rail-code">{entry.response.pine}</pre>
              )}
              {entry.response.warning && (
                <small className="market-muted">{entry.response.warning}</small>
              )}
            </article>
          ))}
        </>
      )}
      <p className="market-muted market-small">
        Zeitzone {p.zone}
        {status && !status.ai.available
          ? " · Kein KI-Dienst konfiguriert."
          : " · Antworten stammen ausschließlich vom konfigurierten KI-Dienst."}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Connections                                                          */
/* ------------------------------------------------------------------ */

function ConnectionsPanel({
  p,
  symbol,
  interval,
}: {
  p: Profile;
  symbol: string;
  interval: string;
}) {
  const resource = usePanelResource<{
    status: FeedStatus;
    history: HistoryStatusResponse | null;
    historyError: string | null;
    events: FeedEvent[];
  }>(`chart-connections:${symbol}:${interval}`, async (signal) => {
    const [status, events] = await Promise.all([
      getFeedStatus(symbol, interval || "D", undefined, signal),
      getFeedEvents(symbol, 12).catch(() => ({ events: [] as FeedEvent[] })),
    ]);
    let history: HistoryStatusResponse | null = null;
    let historyError: string | null = null;
    if (interval === "D" || interval === "W" || interval === "M" || !interval) {
      try {
        history = await getHistory(symbol, interval || "D", undefined, signal);
      } catch (caught) {
        historyError = describeMarketError(caught);
      }
    }
    return { status, history, historyError, events: events.events };
  });
  const data = resource.data;
  const warningInterval = toApiInterval(interval || "D") ?? (interval || "D");
  const seriesWarning = useSyncExternalStore(
    subscribeSeriesWarnings,
    () => getSeriesWarning(symbol, warningInterval),
  );
  const seriesLimits = useSyncExternalStore(
    subscribeSeriesWarnings,
    () => getSeriesLimits(symbol, warningInterval),
  );
  const historyLimits = seriesLimits ?? data?.history?.limits;
  const limitHint = historyLimits
    ? historyLimits.truncatedByLimit
      ? `Historie begrenzt: ${historyLimits.returnedBars} von ${data?.history?.barCount ?? historyLimits.returnedBars} gespeicherten Bars geladen.`
      : !historyLimits.historyComplete
        ? `Historie noch unvollständig: ${historyLimits.returnedBars} Bars geladen; ältere Bars werden nachgeladen.`
        : null
    : null;
  return (
    <div className="market-rail-section">
      <div className="market-row market-between">
        <span className="market-muted market-small">
          Route, Feed und Historie für {symbol}
        </span>
        <Tool label="Verbindungen neu laden" onClick={resource.reload}>
          <RefreshCw />
        </Tool>
      </div>
      <PanelMessage
        error={resource.error}
        loading={resource.loading && !data}
        onRetry={resource.reload}
      >
        {data && (
          <>
            <dl className="market-rail-facts">
              <div>
                <dt>Provider</dt>
                <dd>{data.status.provider ?? "keiner"}</dd>
              </div>
              <div>
                <dt>Feed</dt>
                <dd>{data.status.feed ?? "—"}</dd>
              </div>
              <div>
                <dt>Verzögerung</dt>
                <dd>
                  {data.status.delayed === null
                    ? "unbekannt"
                    : data.status.delayed
                      ? "verzögert"
                      : "nicht verzögert"}
                </dd>
              </div>
              <div>
                <dt>Route</dt>
                <dd>{data.status.routeReason}</dd>
              </div>
              <div>
                <dt>Bars</dt>
                <dd>
                  {data.status.barsCount} · {data.status.currency ?? "Währung unbekannt"}
                </dd>
              </div>
              <div>
                <dt>Abruf</dt>
                <dd>
                  {formatTime(data.status.lastFetchAt, p.zone, p.locale)} ·{" "}
                  {data.status.status}
                </dd>
              </div>
              <div>
                <dt>Lücken</dt>
                <dd>
                  {data.status.gaps.length
                    ? `${data.status.gaps.length} Kandidaten`
                    : "keine erkannt"}
                </dd>
              </div>
              {data.history && (
                <>
                  <div>
                    <dt>Historie</dt>
                    <dd>
                      {data.history.barCount} Bars · ab{" "}
                      {data.history.earliestBar
                        ? formatTime(data.history.earliestBar, p.zone, p.locale)
                        : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt>Nachladen</dt>
                    <dd>
                      {data.history.backfill.status}
                      {data.history.historyComplete
                        ? " · vollständig"
                        : ` · ${data.history.backfill.chunks} Abschnitte`}
                    </dd>
                  </div>
                  <div>
                    <dt>Abdeckung</dt>
                    <dd>
                      {data.history.coverage.fresh ? "aktuell" : "veraltet"}
                      {data.history.stale ? " (Cache)" : ""}
                    </dd>
                  </div>
                </>
              )}
            </dl>
            {data.historyError && (
              <p className="market-muted market-small">{data.historyError}</p>
            )}
            {limitHint && (
              <p className="market-banner market-banner-warn market-small" role="status">
                {limitHint}
              </p>
            )}
            {seriesWarning && (
              <p className="market-banner market-banner-warn market-small" role="status">
                {seriesWarning}
              </p>
            )}
            {data.status.status === "error" && data.status.reason && (
              <p className="market-error market-small">
                {reasonLabel(data.status.reason) || data.status.reason}
              </p>
            )}
            <strong className="market-small">
              Ereignisprotokoll ({data.events.length})
            </strong>
            {data.events.length === 0 ? (
              <p className="market-muted market-small">
                Keine Feed-Ereignisse protokolliert.
              </p>
            ) : (
              <ul className="market-rail-list">
                {data.events.slice(0, 8).map((event) => (
                  <li key={event.id} className="market-rail-list-item">
                    <div>
                      <strong>{event.kind}</strong>
                      <small className="market-muted">
                        {formatTime(event.occurredAt, p.zone, p.locale)} ·{" "}
                        {event.feed} · {event.detail}
                      </small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </PanelMessage>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Settings                                                             */
/* ------------------------------------------------------------------ */

function SettingsPanel({
  p,
  commit,
  showNotice,
}: {
  p: Profile;
  commit: (profile: Profile) => Promise<boolean>;
  showNotice: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  async function update(patch: Partial<ProfileInput>) {
    setBusy(true);
    const ok = await commit({ ...p, ...patch });
    if (ok) showNotice("Einstellungen lokal gespeichert.");
    setBusy(false);
  }
  return (
    <div className="market-rail-section">
      <p className="market-muted market-small">
        Schnelleinstellungen für den Arbeitsbereich. Änderungen werden lokal
        im Profil gespeichert.
      </p>
      <dl className="market-rail-facts">
        <div>
          <dt>Zeitzone</dt>
          <dd>
            <select
              aria-label="Zeitzone"
              value={p.zone}
              disabled={busy}
              onChange={(event) =>
                void update({ zone: event.target.value as Profile["zone"] })
              }
            >
              <option value="Europe/Berlin">Europe/Berlin</option>
              <option value="Europe/Zurich">Europe/Zurich</option>
              <option value="America/New_York">America/New_York</option>
              <option value="UTC">UTC</option>
            </select>
          </dd>
        </div>
        <div>
          <dt>Sprache</dt>
          <dd>
            <select
              aria-label="Sprache und Zahlenformat"
              value={p.locale}
              disabled={busy}
              onChange={(event) =>
                void update({ locale: event.target.value as Profile["locale"] })
              }
            >
              <option value="de-DE">Deutsch (de-DE)</option>
              <option value="de-CH">Deutsch (de-CH)</option>
              <option value="en-US">English (en-US)</option>
            </select>
          </dd>
        </div>
        <div>
          <dt>Uhrzeit</dt>
          <dd>
            <select
              aria-label="Uhrzeitformat"
              value={p.clock24 ? "24" : "12"}
              disabled={busy}
              onChange={(event) =>
                void update({ clock24: event.target.value === "24" })
              }
            >
              <option value="24">24-Stunden</option>
              <option value="12">12-Stunden</option>
            </select>
          </dd>
        </div>
        <div>
          <dt>Ansicht</dt>
          <dd>
            <select
              aria-label="Darstellung"
              value={p.compact ? "compact" : "normal"}
              disabled={busy}
              onChange={(event) =>
                void update({ compact: event.target.value === "compact" })
              }
            >
              <option value="normal">Normal</option>
              <option value="compact">Kompakt</option>
            </select>
          </dd>
        </div>
        <div>
          <dt>Beträge</dt>
          <dd>
            <Button
              disabled={busy}
              onClick={() => void update({ privacy: !p.privacy })}
            >
              {p.privacy ? "Beträge zeigen" : "Beträge verbergen"}
            </Button>
          </dd>
        </div>
      </dl>
      <p className="market-muted market-small">
        Aktive Shortcut-Taste: Alt + {p.shortcut.toUpperCase()} · Profil und
        Server-Sync bleiben in den Einstellungen verfügbar.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Help                                                                 */
/* ------------------------------------------------------------------ */

function HelpPanel({ p }: { p: Profile }) {
  return (
    <div className="market-help-panel">
      <p>
        Mit der Symbolsuche wechselst du das Instrument, mit den Werkzeugen
        links im Chart zeichnest und analysierst du. Die Werkzeugleiste rechts
        öffnet kontextuelle Panels, ohne den Chart neu zu laden.
      </p>
      <dl>
        <div>
          <dt>Alle Ansichten / Suche</dt>
          <dd>Alt + {p.shortcut.toUpperCase()}</dd>
        </div>
        <div>
          <dt>Watchlist</dt>
          <dd>
            Werkzeugleiste rechts: „Watchlist ausblenden“ oder „Watchlist
            einblenden“
          </dd>
        </div>
        <div>
          <dt>Alarme, Objekte, Layout</dt>
          <dd>Werkzeugleiste rechts, Panels schließen mit Esc</dd>
        </div>
        <div>
          <dt>Notizen, Chat, Kalender</dt>
          <dd>Eigene Panels ohne Seitenwechsel</dd>
        </div>
        <div>
          <dt>Speichern</dt>
          <dd>Direkte lokale Sicherung des Arbeitsbereichs</dd>
        </div>
        <div>
          <dt>Handelspanel</dt>
          <dd>Pfeil rechts im Panel-Kopf</dd>
        </div>
      </dl>
      <p className="market-muted market-small">
        Charts: Original Vela 0.11.7 · Zeitzone {p.zone} · alle Angaben ohne
        Gewähr, keine Orderausführung.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Dispatcher                                                           */
/* ------------------------------------------------------------------ */

export function ChartPanel({
  panel,
  onClose,
  ...props
}: PanelProps & {
  panel: ChartPanelId;
  onClose: () => void;
}) {
  const titles: Record<ChartPanelId, string> = {
    alerts: "Alarme",
    objects: "Objekte",
    layout: "Layout & Vorlagen",
    calendar: "Kalender",
    notes: "Notizen",
    chat: "Chat",
    connections: "Verbindungen",
    settings: "Schnelleinstellungen",
    help: "Hilfe & Shortcuts",
  };
  const region = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    region.current?.focus({ preventScroll: true });
  }, [panel]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      // Vela keeps hidden dialogs mounted. A dialog that just handled this
      // keystroke may already be hidden by the time it bubbles to window.
      const modal = "dialog[open], [aria-modal=true]";
      if (event.composedPath().some(node => node instanceof Element && node.matches(modal))) return;
      for (const dialog of document.querySelectorAll(modal)) {
        if (dialog.checkVisibility({ visibilityProperty: true })) return;
      }
      onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const content = useMemo(() => {
    switch (panel) {
      case "alerts":
        return (
          <AlertsPanel
            p={props.p}
            symbol={props.symbol}
            showNotice={props.showNotice}
          />
        );
      case "objects":
        return <ObjectsPanel controller={props.controller} p={props.p} />;
      case "layout":
        return (
          <WorkspaceActions
            controller={props.controller}
            p={props.p}
            onScreenshotStudio={props.onScreenshotStudio}
          />
        );
      case "calendar":
        return <CalendarPanel p={props.p} go={props.go} />;
      case "notes":
        return (
          <NotesPanel
            p={props.p}
            symbol={props.symbol}
            showNotice={props.showNotice}
          />
        );
      case "chat":
        return (
          <ChatPanel
            p={props.p}
            symbol={props.symbol}
            interval={props.interval}
            showNotice={props.showNotice}
            go={props.go}
            onPanel={props.onPanel}
          />
        );
      case "connections":
        return (
          <ConnectionsPanel
            p={props.p}
            symbol={props.symbol}
            interval={props.interval}
          />
        );
      case "settings":
        return (
          <SettingsPanel
            p={props.p}
            commit={props.commit}
            showNotice={props.showNotice}
          />
        );
      case "help":
        return <HelpPanel p={props.p} />;
      default:
        return null;
    }
  }, [panel, props]);
  return (
    <section
      ref={region}
      tabIndex={-1}
      className="market-rail-panel market-chart-panel"
      aria-label={titles[panel]}
    >
      <header>
        <strong>{titles[panel]}</strong>
        <Tool label="Panel schließen" onClick={onClose}>
          <X />
        </Tool>
      </header>
      {content}
    </section>
  );
}
