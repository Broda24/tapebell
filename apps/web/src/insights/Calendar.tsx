import { useMemo, useState } from "react";
import { ArrowUpRight, CalendarDays, ExternalLink } from "lucide-react";
import { Button } from "@tapebell/ui";
import { api, type FeatureProps } from "../feature";
import { EChart, CHART_COLORS } from "./charts";
import {
  CALENDAR_TYPE_LABELS,
  IMPORTANCE_LABELS,
  fmtAge,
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

function YieldCurveCard({
  curve,
  profile,
}: {
  curve: YieldCurve;
  profile: LocaleProfile;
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
      grid: { left: 48, right: 20, top: 16, bottom: 30 },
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
          symbolSize: 6,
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
            : (curve.reason ?? "Keine Zinskurve geladen")
        }
        actions={
          curve.revision !== null ? (
            <Badge tone={curve.revision > 1 ? "warn" : "neutral"}>
              Rev. {curve.revision}
            </Badge>
          ) : undefined
        }
      />
      <div className="insights-card-body">
        {!curve.available ? (
          <EmptyState title="Zinskurve nicht verfügbar">
            {curve.reason ?? "Keine Zinsdaten geliefert."} Die Zinsquelle wird
            über INSIGHTS_YIELD_CURVE_URL konfiguriert; der yfinance Companion
            unterstützt keine Zinskurvendaten (kind=yields). Laufzeiten und
            Stand werden nicht geschätzt.
          </EmptyState>
        ) : (
          <>
            {option && (
              <EChart
                option={option}
                height={250}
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
              <table className="insights-table">
                <thead>
                  <tr>
                    <th scope="col">Laufzeit</th>
                    <th scope="col">Rendite</th>
                    <th scope="col">Stand der Laufzeit</th>
                    <th scope="col">Quelle</th>
                  </tr>
                </thead>
                <tbody>
                  {curve.points.map((point) => (
                    <tr key={point.maturityMonths}>
                      <td>
                        {point.label}{" "}
                        <small className="insights-cell-sub">
                          {point.maturityMonths} Monate
                        </small>
                      </td>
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
              Darstellung ohne Interpolation oder Glättung zwischen Laufzeiten.
              As-of der Kurve:{" "}
              {curve.asOf ? fmtDate(curve.asOf, profile) : "unbekannt"};
              Revision {curve.revision ?? "nicht angegeben"}. Fehlende
              Laufzeiten bleiben leer.
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function EventRow({
  event,
  profile,
}: {
  event: CalendarEvent;
  profile: LocaleProfile;
}) {
  return (
    <tr>
      <td>
        <Badge tone={event.type === "centralbank" ? "info" : "neutral"}>
          {CALENDAR_TYPE_LABELS[event.type] ?? event.type}
        </Badge>
        <small className="insights-cell-sub">
          {event.country ?? "Region unbekannt"}
          {event.currency ? ` · ${event.currency}` : ""}
        </small>
      </td>
      <td>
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
      </td>
      <td className="insights-calendar-title">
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
        <small className="insights-cell-sub">
          {event.period ? `Periode ${event.period} · ` : ""}
          {event.status === "confirmed"
            ? "bestätigt"
            : event.status === "estimated"
              ? "geschätzt"
              : "Status unbekannt"}
        </small>
      </td>
      <td>
        {event.allDay || event.time === null ? (
          <>
            {event.date
              ? fmtDateOnly(event.date, profile.locale)
              : "Datum unbekannt"}
            <small className="insights-cell-sub">
              ganztägig / ohne Uhrzeit
            </small>
          </>
        ) : (
          <>
            {fmtDate(event.time, profile)}
            <small className="insights-cell-sub">
              {profile.zone} · UTC 24h:{" "}
              {fmtDate(event.time, {
                locale: profile.locale,
                zone: "UTC",
                clock24: true,
              })}
            </small>
          </>
        )}
      </td>
      <td>{formatValue(event.actual, event.unit, profile.locale)}</td>
      <td>{formatValue(event.estimate, event.unit, profile.locale)}</td>
      <td>{formatValue(event.previous, event.unit, profile.locale)}</td>
      <td>
        <Badge tone={event.revision > 1 ? "warn" : "neutral"}>
          Rev. {event.revision}
        </Badge>
        {event.revisedAt && (
          <small className="insights-cell-sub">
            geändert {fmtDate(event.revisedAt, profile)}
          </small>
        )}
      </td>
      <td>
        {event.source}
        <small className="insights-cell-sub">
          {event.updatedAt
            ? `Stand ${fmtDate(event.updatedAt, profile)}`
            : "Stand unbekannt"}
        </small>
      </td>
    </tr>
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
  const [range, setRange] = useState(initial);
  const [draftRange, setDraftRange] = useState(initial);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [importanceFilter, setImportanceFilter] = useState<string>("all");
  const [countryFilter, setCountryFilter] = useState<string>("all");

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

  const revisions = (data?.events ?? []).filter(
    (event) => event.revision > 1,
  ).length;

  function applyRange() {
    const problem = validateRange(draftRange.from, draftRange.to);
    setRangeError(problem);
    if (problem) return;
    setCountryFilter("all");
    setRange(draftRange);
  }

  return (
    <div className="insights-root insights-page insights-calendar">
      <header className="insights-page-head">
        <div>
          <h1>Kalender</h1>
          <p>
            Makro- und Zentralbanktermine mit lokaler Zeit ({p.zone}),
            Revisionen, Quellenständen und Zinskurve. Zeiten werden als UTC
            gespeichert und über IANA-Zeitzonen inklusive Sommerzeit angezeigt.
          </p>
        </div>
        <div className="insights-page-actions">
          <RefreshButton onClick={resource.reload} loading={resource.loading} />
          <Button type="button" onClick={() => go("D26")}>
            Fundamentaldaten <ArrowUpRight aria-hidden="true" />
          </Button>
          <Button type="button" onClick={() => go("D00")}>
            Dashboard <ArrowUpRight aria-hidden="true" />
          </Button>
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
          <Button type="button" className="primary" onClick={applyRange}>
            Zeitraum anwenden
          </Button>
          <Button
            type="button"
            onClick={() => {
              const next = defaultRange(p.zone);
              setDraftRange(next);
              setRange(next);
              setRangeError(null);
            }}
          >
            Zurücksetzen (-7 / +30 Tage)
          </Button>
          <span className="insights-muted">
            Angewendet: {fmtDateOnly(range.from, p.locale)} bis{" "}
            {fmtDateOnly(range.to, p.locale)} · Zeitzone {p.zone}
          </span>
        </div>
        {rangeError && (
          <p className="insights-inline-gap" role="alert">
            {rangeError}
          </p>
        )}
        <div className="insights-filter-row">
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
          <span className="insights-muted">
            {data
              ? `${filteredEvents.length} von ${data.events.length} Terminen · ${revisions} mit Revision > 1 · Stand ${fmtDate(data.generatedAt, profile)}`
              : "Termine werden geladen …"}
          </span>
        </div>
      </section>

      <div className="insights-calendar-layout">
        <section
          className="insights-card insights-calendar-events"
          aria-label="Makrotermine"
        >
          <PanelHeader
            title="Termine"
            subtitle={
              data
                ? `${data.range.from} bis ${data.range.to} · lokale Zeit ${p.zone}`
                : "Kalenderdaten werden geladen"
            }
            actions={
              data ? (
                <AsOf ms={data.generatedAt} profile={profile} label="Abruf" />
              ) : undefined
            }
          />
          <div className="insights-card-body">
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
            {data && data.events.length === 0 && (
              <EmptyState
                icon={<CalendarDays aria-hidden="true" />}
                title="Keine Termine im Zeitraum geladen."
              >
                Die Kalenderquelle lieferte für {data.range.from} bis{" "}
                {data.range.to} keine Einträge. Konfiguriere
                INSIGHTS_CALENDAR_URL; der yfinance Companion unterstützt keine
                Kalenderdaten (kind=calendar). Es werden keine Termine erfunden.
              </EmptyState>
            )}
            {data && data.events.length > 0 && filteredEvents.length === 0 && (
              <EmptyState title="Keine Termine für diese Filter.">
                {data.events.length} Termine sind geladen, aber keiner passt zu
                Typ, Bedeutung und Region. Filter zurücksetzen, um alle zu
                sehen.
              </EmptyState>
            )}
            {data && filteredEvents.length > 0 && (
              <div className="insights-table-scroll">
                <table className="insights-table insights-calendar-table">
                  <thead>
                    <tr>
                      <th scope="col">Typ / Region</th>
                      <th scope="col">Bedeutung</th>
                      <th scope="col">Termin</th>
                      <th scope="col">Lokale Zeit ({p.zone})</th>
                      <th scope="col">Aktuell</th>
                      <th scope="col">Schätzung</th>
                      <th scope="col">Vorperiode</th>
                      <th scope="col">Revision</th>
                      <th scope="col">Quelle / Stand</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredEvents.map((event) => (
                      <EventRow
                        key={event.id}
                        event={event}
                        profile={profile}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data && (
              <p className="insights-fineprint">
                Status: „bestätigt“, „geschätzt“ und „unbekannt“ werden aus der
                Quelle übernommen. Ganztägige Termine haben keine Uhrzeit und
                werden nicht in eine Zeitzone verschoben. Revisionsnummern und
                Änderungszeiten stammen aus der Quelle; fehlende Werte bleiben
                „—“.
              </p>
            )}
          </div>
        </section>

        {data && <YieldCurveCard curve={data.yieldCurve} profile={profile} />}
      </div>

      {data && (
        <GapList gaps={data.gaps} title="Datenlücken & Hinweise (Kalender)" />
      )}
      {data && <SourceList sources={data.sources} profile={profile} />}
    </div>
  );
}
