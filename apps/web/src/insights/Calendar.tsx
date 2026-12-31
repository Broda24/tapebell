import { openGuide } from "../providerGuide";
import { useMemo, useState } from "react";
import {
  CalendarDays,
  ChevronRight,
  CircleAlert,
  Database,
  ExternalLink,
} from "lucide-react";
import { Button } from "@tapebell/ui";
import { api, type FeatureProps } from "../feature";
import { EChart, CHART_COLORS } from "./charts";
import {
  CALENDAR_TYPE_LABELS,
  IMPORTANCE_LABELS,
  fmtAge,
  fmtCount,
  fmtDate,
  fmtDateOnly,
  fmtNumber,
  type LocaleProfile,
} from "./format";
import {
  AsOf,
  Badge,
  Dash,
  EmptyState,
  ErrorNote,
  GapList,
  InsightsTabs,
  Loading,
  PanelHeader,
  RefreshButton,
  SourceList,
  useResource,
} from "./shared";
import type { CalendarEvent, CalendarResponse, YieldCurve } from "./types";

function localDateInput(ms: number, zone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

function defaultRange(zone: string): { from: string; to: string } {
  const now = Date.now();
  return {
    from: localDateInput(now - 7 * 86_400_000, zone),
    to: localDateInput(now + 30 * 86_400_000, zone),
  };
}

function validateRange(from: string, to: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return "Bitte gültige Daten (YYYY-MM-DD) wählen.";
  }
  const fromMs = Date.parse(`${from}T00:00:00Z`);
  const toMs = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs))
    return "Bitte gültige Daten wählen.";
  if (fromMs > toMs)
    return "Das Startdatum darf nicht nach dem Enddatum liegen.";
  if (toMs - fromMs > 400 * 86_400_000)
    return "Der Zeitraum ist auf 400 Tage begrenzt.";
  return null;
}

function formatValue(
  value: number | null,
  unit: string | null,
  locale: string,
  suffix = "",
): string {
  if (value === null) return "—";
  return `${fmtNumber(value, locale, 2)}${unit ? ` ${unit}` : ""}${suffix}`;
}

type CalendarIssue = {
  kind: "unconfigured" | "failed" | "empty";
  title: string;
  text: string;
  details: string[];
};

const PRIMARY_GAP_CODES = [
  "unconfigured",
  "unavailable",
  "timeout",
  "invalid_response",
];

function uniqueDetails(values: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const text = value?.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}

function calendarIssueFor(data: CalendarResponse): CalendarIssue | null {
  if (data.events.length > 0) return null;
  const calendarGaps = data.gaps.filter((gap) => gap.area === "calendar");
  const source = data.sources.find((item) => item.role === "Makrokalender");
  const primary = calendarGaps.find((gap) =>
    PRIMARY_GAP_CODES.includes(gap.code),
  );
  const details = uniqueDetails([
    ...calendarGaps.map((gap) => gap.message),
    source?.message,
  ]);
  const unconfigured =
    primary?.code === "unconfigured" ||
    (!primary && source?.configured === false);
  if (unconfigured) {
    return {
      kind: "unconfigured",
      title: "Kalenderquelle nicht eingerichtet",
      text: "Für Makro- und Zentralbanktermine ist noch keine Datenquelle hinterlegt. Die Anleitung beschreibt die Serverkonfiguration.",
      details,
    };
  }
  if (primary) {
    return {
      kind: "failed",
      title: "Kalenderdaten konnten nicht geladen werden",
      text: "Die Kalenderquelle hat nicht geantwortet oder ein unerwartetes Format geliefert. Prüfe die Datenquelle oder versuche es erneut.",
      details,
    };
  }
  return null;
}

function yieldIssueFor(
  curve: YieldCurve,
  data: CalendarResponse,
): CalendarIssue | null {
  if (curve.available) return null;
  const yieldGaps = data.gaps.filter((gap) => gap.area === "yieldCurve");
  const source = data.sources.find((item) => item.role === "Zinskurve");
  const primary = yieldGaps.find((gap) => PRIMARY_GAP_CODES.includes(gap.code));
  const details = uniqueDetails([
    ...yieldGaps.map((gap) => gap.message),
    curve.reason,
    source?.message,
  ]);
  const unconfigured =
    primary?.code === "unconfigured" ||
    (!primary && source?.configured === false);
  if (unconfigured) {
    return {
      kind: "unconfigured",
      title: "Zinsdatenquelle nicht eingerichtet",
      text: "Für die Zinskurve ist noch keine Datenquelle hinterlegt. Die Anleitung beschreibt die Serverkonfiguration.",
      details,
    };
  }
  if (primary) {
    return {
      kind: "failed",
      title: "Zinsdaten konnten nicht geladen werden",
      text: "Die Zinsdatenquelle hat nicht geantwortet oder ein unerwartetes Format geliefert. Prüfe die Datenquelle oder versuche es erneut.",
      details,
    };
  }
  return {
    kind: "empty",
    title: "Keine Zinsdaten verfügbar",
    text: "Die Quelle hat für den Abruf keine gültigen Laufzeiten geliefert.",
    details,
  };
}

function IssueEmpty({
  issue,
  onOpenSources,
  onRetry,
}: {
  issue: CalendarIssue;
  onOpenSources: () => void;
  onRetry?: () => void;
}) {
  return (
    <div className="insights-empty insights-issue-empty">
      {issue.kind === "unconfigured" ? (
        <Database aria-hidden="true" />
      ) : (
        <CircleAlert aria-hidden="true" />
      )}
      <strong>{issue.title}</strong>
      <p>{issue.text}</p>
      <div className="insights-issue-actions">
        <Button
          type="button"
          className="insights-small-btn"
          onClick={onOpenSources}
        >
          Anleitung zur Serverkonfiguration
        </Button>
        {issue.kind === "failed" && onRetry && (
          <Button
            type="button"
            className="insights-small-btn"
            onClick={onRetry}
          >
            Erneut versuchen
          </Button>
        )}
      </div>
      {issue.details.length > 0 && (
        <details className="insights-tech-details">
          <summary>Technische Details</summary>
          <ul>
            {issue.details.map((detail, index) => (
              <li key={`${index}-${detail}`}>
                <code>{detail}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function YieldCurveCard({
  curve,
  profile,
  issue,
  onOpenSources,
  onRetry,
}: {
  curve: YieldCurve;
  profile: LocaleProfile;
  issue: CalendarIssue | null;
  onOpenSources: () => void;
  onRetry: () => void;
}) {
  const option = useMemo(() => {
    const valid = curve.points.filter(
      (point): point is typeof point & { yieldPercent: number } =>
        point.yieldPercent !== null,
    );
    if (!valid.length) return null;
    return {
      backgroundColor: "transparent",
      tooltip: { trigger: "axis" as const },
      grid: { left: 44, right: 14, top: 12, bottom: 26 },
      xAxis: {
        type: "category" as const,
        data: valid.map((point) => point.label),
        axisLabel: { color: CHART_COLORS.muted, fontSize: 10 },
        axisLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      yAxis: {
        type: "value" as const,
        scale: true,
        axisLabel: {
          color: CHART_COLORS.muted,
          fontSize: 10,
          formatter: (value: number) => fmtNumber(value, profile.locale, 2),
        },
        splitLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      series: [
        {
          name: "Rendite",
          type: "line" as const,
          smooth: false,
          symbolSize: 5,
          data: valid.map((point) => Number(point.yieldPercent.toFixed(4))),
          lineStyle: { color: CHART_COLORS.accent, width: 2 },
          itemStyle: { color: CHART_COLORS.accent },
          areaStyle: { color: "rgba(134, 172, 255, 0.12)" },
        },
      ],
    };
  }, [curve, profile.locale]);

  return (
    <section
      className="insights-card insights-yield-card"
      aria-label="Zinskurve"
    >
      <PanelHeader
        title="Zinskurve"
        subtitle={
          curve.available
            ? `${curve.source ?? "Quelle unbekannt"} · ${curve.currency ?? "Währung unbekannt"} · Stand ${fmtDate(curve.asOf, profile)} (${fmtAge(curve.asOf)})`
            : issue
              ? issue.kind === "unconfigured"
                ? "Nicht eingerichtet"
                : "Derzeit nicht verfügbar"
              : "Keine Zinskurve geladen"
        }
        actions={
          curve.revision !== null && curve.revision > 1 ? (
            <Badge tone="warn" title="Quelle meldet eine überarbeitete Fassung">
              Überarbeitet
            </Badge>
          ) : undefined
        }
      />
      <div className="insights-card-body">
        {!curve.available ? (
          issue ? (
            <IssueEmpty
              issue={issue}
              onOpenSources={onOpenSources}
              onRetry={onRetry}
            />
          ) : (
            <EmptyState title="Keine Zinsdaten verfügbar">
              Die Quelle hat für den Abruf keine gültigen Laufzeiten geliefert.
            </EmptyState>
          )
        ) : (
          <>
            {option && (
              <EChart
                option={option}
                height={170}
                ariaLabel={`Zinskurve: ${curve.points
                  .filter((p) => p.yieldPercent !== null)
                  .map(
                    (p) =>
                      `${p.label} ${fmtNumber(p.yieldPercent, profile.locale, 2)} %`,
                  )
                  .join(", ")}`}
              />
            )}
            <div className="insights-table-scroll">
              <table className="insights-table insights-table-compact">
                <thead>
                  <tr>
                    <th scope="col">Laufzeit</th>
                    <th scope="col">Rendite</th>
                    <th scope="col">Stand</th>
                    <th scope="col">Quelle</th>
                  </tr>
                </thead>
                <tbody>
                  {curve.points.map((point) => (
                    <tr key={point.maturityMonths}>
                      <td>{point.label}</td>
                      <td>
                        {point.yieldPercent === null ? (
                          <Dash label="Rendite fehlt" />
                        ) : (
                          `${fmtNumber(point.yieldPercent, profile.locale, 3)} %`
                        )}
                      </td>
                      <td>
                        {point.updatedAt ? (
                          fmtDate(point.updatedAt, profile)
                        ) : (
                          <Dash label="Laufzeit-Stand fehlt" />
                        )}
                      </td>
                      <td>{point.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="insights-fineprint">
              Ohne Interpolation; fehlende Laufzeiten bleiben leer.
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function eventWhen(event: CalendarEvent, profile: LocaleProfile): string {
  if (event.allDay || event.time === null) {
    return event.date ? fmtDateOnly(event.date, profile.locale) : "Datum unbekannt";
  }
  return fmtDate(event.time, profile);
}

function EventDetail({
  event,
  profile,
}: {
  event: CalendarEvent;
  profile: LocaleProfile;
}) {
  return (
    <section
      className="insights-card insights-calendar-detail"
      aria-label="Termindetails"
    >
      <PanelHeader
        title="Termindetails"
        subtitle={`${CALENDAR_TYPE_LABELS[event.type] ?? event.type}${event.country ? ` · ${event.country}` : ""}${event.currency ? ` · ${event.currency}` : ""}`}
        actions={
          <Badge
            tone={
              event.importance === "high"
                ? "warn"
                : event.importance === "medium"
                  ? "info"
                  : "muted"
            }
          >
            {IMPORTANCE_LABELS[event.importance] ?? event.importance}
          </Badge>
        }
      />
      <div className="insights-card-body">
        <h3 className="insights-calendar-detail-title">
          {event.url ? (
            <a
              className="insights-news-title"
              href={event.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {event.title} <ExternalLink aria-hidden="true" />
            </a>
          ) : (
            <strong>{event.title}</strong>
          )}
        </h3>
        <div className="insights-detail-grid">
          <div>
            <span className="insights-meta-label">Lokale Zeit ({profile.zone})</span>
            <strong>
              {eventWhen(event, profile)}
            </strong>
            {event.time !== null && !event.allDay && (
              <small>
                UTC:{" "}
                {fmtDate(event.time, {
                  locale: profile.locale,
                  zone: "UTC",
                  clock24: true,
                })}
              </small>
            )}
            {event.allDay && <small>ganztägig / ohne Uhrzeit</small>}
          </div>
          <div>
            <span className="insights-meta-label">Status</span>
            <strong>
              {event.status === "confirmed"
                ? "bestätigt"
                : event.status === "estimated"
                  ? "geschätzt"
                  : "unbekannt"}
            </strong>
            <small>{event.period ? `Periode ${event.period}` : "ohne Periode"}</small>
          </div>
          <div>
            <span className="insights-meta-label">Aktuell</span>
            <strong>{formatValue(event.actual, event.unit, profile.locale)}</strong>
          </div>
          <div>
            <span className="insights-meta-label">Schätzung</span>
            <strong>{formatValue(event.estimate, event.unit, profile.locale)}</strong>
          </div>
          <div>
            <span className="insights-meta-label">Vorperiode</span>
            <strong>{formatValue(event.previous, event.unit, profile.locale)}</strong>
          </div>
          <div>
            <span className="insights-meta-label">Fassung</span>
            <strong>
              {event.revision > 1 ? "Überarbeitet" : "Erstfassung"}
            </strong>
            {event.revisedAt ? (
              <small>geändert {fmtDate(event.revisedAt, profile)}</small>
            ) : event.revision > 1 ? (
              <small>nachträglich geändert</small>
            ) : null}
          </div>
        </div>
        <p className="insights-item-meta">
          Quelle: {event.source}
          {event.updatedAt
            ? ` · Stand ${fmtDate(event.updatedAt, profile)}`
            : " · Stand unbekannt"}
        </p>
      </div>
    </section>
  );
}

export function InsightsCalendar({ p, go }: FeatureProps) {
  const profile: LocaleProfile = {
    locale: p.locale,
    zone: p.zone,
    clock24: p.clock24,
    currency: p.currency,
    privacy: p.privacy,
  };
  const initial = useMemo(() => defaultRange(p.zone), [p.zone]);
  const [range, setRange] = useState<typeof initial>(history.state?.filters?.range ?? initial);
  const [draftRange, setDraftRange] = useState(range);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<string>(history.state?.filters?.typeFilter ?? "all");
  const [importanceFilter, setImportanceFilter] = useState<string>(history.state?.filters?.importanceFilter ?? "all");
  const [countryFilter, setCountryFilter] = useState<string>(history.state?.filters?.countryFilter ?? "all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const resource = useResource<CalendarResponse>(
    `insights:calendar:${range.from}:${range.to}`,
    (signal) =>
      api<CalendarResponse>(
        `insights/calendar?${new URLSearchParams({ from: range.from, to: range.to, types: "macro,centralbank,dividend,earnings,other" }).toString()}`,
        undefined,
        signal,
      ),
    26_000,
  );
  const data = resource.data;

  const countries = useMemo(() => {
    const set = new Set<string>();
    for (const event of data?.events ?? [])
      if (event.country) set.add(event.country);
    return [...set].sort((a, b) => a.localeCompare(b, p.locale));
  }, [data, p.locale]);

  const filteredEvents = useMemo(() => {
    return (data?.events ?? []).filter((event) => {
      if (typeFilter !== "all" && event.type !== typeFilter) return false;
      if (importanceFilter !== "all" && event.importance !== importanceFilter)
        return false;
      if (countryFilter !== "all" && (event.country ?? "") !== countryFilter)
        return false;
      return true;
    });
  }, [data, typeFilter, importanceFilter, countryFilter]);

  const selectedEvent =
    filteredEvents.find((event) => event.id === selectedId) ??
    filteredEvents[0] ??
    null;
  const revisions = (data?.events ?? []).filter(
    (event) => event.revision > 1,
  ).length;
  const calendarIssue = useMemo(
    () => (data ? calendarIssueFor(data) : null),
    [data],
  );
  const yieldIssue = useMemo(
    () => (data ? yieldIssueFor(data.yieldCurve, data) : null),
    [data],
  );
  const displayedGaps = useMemo(() => {
    if (!data) return [];
    return data.gaps.filter((gap) => {
      if (yieldIssue && gap.area === "yieldCurve") return false;
      if (
        calendarIssue &&
        gap.area === "calendar" &&
        PRIMARY_GAP_CODES.includes(gap.code)
      )
        return false;
      return true;
    });
  }, [data, calendarIssue, yieldIssue]);
  const rangeText = `${fmtDateOnly(range.from, p.locale)} bis ${fmtDateOnly(range.to, p.locale)}`;
  const revisionText =
    revisions > 0
      ? ` · ${revisions} ${revisions === 1 ? "Termin" : "Termine"} überarbeitet`
      : "";
  const countText = !data
    ? "Termine werden geladen …"
    : data.events.length === 0
      ? calendarIssue?.kind === "unconfigured"
        ? `Kalenderquelle nicht eingerichtet · ${rangeText}`
        : calendarIssue
          ? `Termine nicht verfügbar · ${rangeText}`
          : `Keine Termine · ${rangeText}`
      : filteredEvents.length === data.events.length
        ? `${data.events.length} ${data.events.length === 1 ? "Termin" : "Termine"} · ${rangeText}${revisionText}`
        : `${filteredEvents.length} von ${fmtCount(data.events.length, "Termin", "Terminen")} · ${rangeText}${revisionText}`;

  function applyRange() {
    const problem = validateRange(draftRange.from, draftRange.to);
    setRangeError(problem);
    if (problem) return;
    setCountryFilter("all");
    setRange(draftRange);
  }

  return (
    <div className="insights-root insights-page insights-calendar">
      <InsightsTabs page="D25" go={go} />
      <header className="insights-page-head insights-compact-head">
        <div className="insights-headline">
          <h1>Kalender</h1>
          <span className="insights-head-meta">
            Makro- und Zentralbanktermine · lokale Zeit {p.zone} · Zinskurve
          </span>
        </div>
        <div className="insights-page-actions">
          <RefreshButton onClick={resource.reload} loading={resource.loading} />
        </div>
      </header>

      <section
        className="insights-card insights-calendar-controls"
        aria-label="Zeitraum und Filter"
      >
        <div className="insights-filter-row">
          <label className="insights-inline-field">
            <span>Von</span>
            <input
              type="date"
              value={draftRange.from}
              onChange={(event) =>
                setDraftRange({ ...draftRange, from: event.target.value })
              }
            />
          </label>
          <label className="insights-inline-field">
            <span>Bis</span>
            <input
              type="date"
              value={draftRange.to}
              onChange={(event) =>
                setDraftRange({ ...draftRange, to: event.target.value })
              }
            />
          </label>
          <Button type="button" className="primary insights-small-btn" onClick={applyRange}>
            Anwenden
          </Button>
          <Button
            type="button"
            className="insights-small-btn"
            onClick={() => {
              const next = defaultRange(p.zone);
              setDraftRange(next);
              setRange(next);
              setRangeError(null);
            }}
          >
            Zurücksetzen
          </Button>
          <span className="insights-filter-sep" aria-hidden="true" />
          <label className="insights-inline-field">
            <span>Typ</span>
            <select
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value)}
              aria-label="Kalendertyp filtern"
            >
              <option value="all">Alle Typen</option>
              {Object.entries(CALENDAR_TYPE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="insights-inline-field">
            <span>Bedeutung</span>
            <select
              value={importanceFilter}
              onChange={(event) => setImportanceFilter(event.target.value)}
              aria-label="Bedeutung filtern"
            >
              <option value="all">Alle</option>
              <option value="high">hoch</option>
              <option value="medium">mittel</option>
              <option value="low">niedrig</option>
              <option value="unknown">unbekannt</option>
            </select>
          </label>
          <label className="insights-inline-field">
            <span>Region</span>
            <select
              value={countryFilter}
              onChange={(event) => setCountryFilter(event.target.value)}
              aria-label="Region filtern"
            >
              <option value="all">Alle Regionen</option>
              {countries.map((country) => (
                <option key={country} value={country}>
                  {country}
                </option>
              ))}
            </select>
          </label>
          <span className="insights-muted insights-filter-count">
            {countText}
          </span>
        </div>
        {rangeError && (
          <p className="insights-inline-gap" role="alert">
            {rangeError}
          </p>
        )}
      </section>

      {resource.loading && !data && (
        <Loading label="Kalender wird geladen …" />
      )}
      {resource.error && (
        <ErrorNote
          message={resource.error}
          onRetry={resource.reload}
          stale={Boolean(data)}
        />
      )}

      {data && (
        <>
          <div className="insights-calendar-layout">
            <section
              className="insights-card insights-calendar-events"
              aria-label="Makrotermine"
            >
              <PanelHeader
                title="Termine"
                subtitle={`${fmtDateOnly(data.range.from, p.locale)} bis ${fmtDateOnly(data.range.to, p.locale)} · lokale Zeit ${p.zone}`}
                actions={
                  <AsOf ms={data.generatedAt} profile={profile} label="Abruf" />
                }
              />
              <div className="insights-card-body insights-calendar-list-body">
                {data.events.length === 0 &&
                  (calendarIssue ? (
                    <IssueEmpty
                      issue={calendarIssue}
                      onOpenSources={() => openGuide(go, "insights-calendar", "Kalender", {range, typeFilter, importanceFilter, countryFilter})}
                      onRetry={resource.reload}
                    />
                  ) : (
                    <EmptyState
                      icon={<CalendarDays aria-hidden="true" />}
                      title="Keine Termine im Zeitraum"
                    >
                      Für {fmtDateOnly(data.range.from, p.locale)} bis{" "}
                      {fmtDateOnly(data.range.to, p.locale)} liegen keine
                      Termine vor.
                    </EmptyState>
                  ))}
                {data.events.length > 0 && filteredEvents.length === 0 && (
                  <EmptyState
                    title="Keine Termine für diese Filter."
                    action={
                      <Button
                        type="button"
                        className="insights-small-btn"
                        onClick={() => {
                          setTypeFilter("all");
                          setImportanceFilter("all");
                          setCountryFilter("all");
                        }}
                      >
                        Filter zurücksetzen
                      </Button>
                    }
                  >
                    {fmtCount(data.events.length, "Termin ist", "Termine sind")}{" "}
                    geladen, aber keiner passt zu Typ, Bedeutung und Region.
                  </EmptyState>
                )}
                {filteredEvents.length > 0 && (
                  <ul className="insights-event-list">
                    {filteredEvents.map((event) => {
                      const active = selectedEvent?.id === event.id;
                      return (
                        <li key={event.id}>
                          <button
                            type="button"
                            className={
                              active
                                ? "insights-event-item insights-event-item-active"
                                : "insights-event-item"
                            }
                            onClick={() => setSelectedId(event.id)}
                            aria-current={active ? "true" : undefined}
                          >
                            <span className="insights-event-when">
                              <strong>{eventWhen(event, profile)}</strong>
                              <small>
                                {event.allDay || event.time === null
                                  ? "ganztägig"
                                  : p.zone}
                              </small>
                            </span>
                            <span className="insights-event-main">
                              <span className="insights-event-title">
                                {event.title}
                              </span>
                              <span className="insights-event-meta">
                                <Badge
                                  tone={
                                    event.type === "centralbank"
                                      ? "info"
                                      : "neutral"
                                  }
                                >
                                  {CALENDAR_TYPE_LABELS[event.type] ??
                                    event.type}
                                </Badge>
                                <Badge
                                  tone={
                                    event.importance === "high"
                                      ? "warn"
                                      : event.importance === "medium"
                                        ? "info"
                                        : "muted"
                                  }
                                >
                                  {IMPORTANCE_LABELS[event.importance] ??
                                    event.importance}
                                </Badge>
                                <span>
                                  {event.country ?? "Region unbekannt"}
                                  {event.currency ? ` · ${event.currency}` : ""}
                                  {event.revision > 1
                                    ? " · überarbeitet"
                                    : ""}
                                </span>
                              </span>
                            </span>
                            <ChevronRight
                              className="insights-event-chevron"
                              aria-hidden="true"
                            />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </section>

            <aside className="insights-calendar-side">
              {selectedEvent ? (
                <EventDetail event={selectedEvent} profile={profile} />
              ) : (
                <section className="insights-card insights-calendar-detail">
                  <PanelHeader title="Termindetails" />
                  <div className="insights-card-body">
                    <EmptyState title="Kein Termin ausgewählt.">
                      Wähle links einen Termin aus, um Details zu Status,
                      Werten und Änderungen zu sehen.
                    </EmptyState>
                  </div>
                </section>
              )}
              <YieldCurveCard
                curve={data.yieldCurve}
                profile={profile}
                issue={yieldIssue}
                onOpenSources={() => openGuide(go, "insights-yields", "Kalender", {range, typeFilter, importanceFilter, countryFilter})}
                onRetry={resource.reload}
              />
            </aside>
          </div>

          <GapList
            gaps={displayedGaps}
            title="Weitere Hinweise zum Kalender"
          />
          <SourceList
            sources={data.sources}
            profile={profile}
            showMessages={false}
          />
        </>
      )}
    </div>
  );
}
