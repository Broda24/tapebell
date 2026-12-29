import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, RefreshCw, X } from "lucide-react";
import type { Profile } from "@tapebell/contracts";
import { Button, Tool } from "@tapebell/ui";
import { bars as fetchKursdaten } from "../feature";
import {
  describeMarketError,
  formatAge,
  formatNumber,
  formatTime,
  getMeta,
} from "./client";
import type { Bar, InstrumentMeta } from "./types";

export interface ParsedWindow {
  start: number;
  end: number;
  label: string;
  minutes: number;
}

export interface SessionRow {
  date: string;
  weekday: string;
  bars: number;
  regularKursdaten: number;
  extendedKursdaten: number;
  outsideKursdaten: number;
  unclassifiedKursdaten: number;
  firstLocal: string;
  lastLocal: string;
  open: number;
  close: number;
  high: number;
  low: number;
  volume: number;
  changePct: number | null;
  vwap: number | null;
}

export interface SessionStatsResult {
  zone: string;
  zoneSource: "exchange" | "profile-fallback";
  regularWindow: ParsedWindow | null;
  extendedWindow: ParsedWindow | null;
  sessions: SessionRow[];
  totals: {
    bars: number;
    regularKursdaten: number;
    extendedKursdaten: number;
    outsideKursdaten: number;
    unclassifiedKursdaten: number;
    sessions: number;
    expectedRegularPerSession: number | null;
    expectedRegularTotal: number | null;
    coverageRegularPct: number | null;
    expectedExtendedPerSession: number | null;
    expectedExtendedTotal: number | null;
    coverageExtendedPct: number | null;
  };
  firstBarTime: number | null;
  lastBarTime: number | null;
  notes: string[];
}

export function parseSessionWindow(
  value: string | null | undefined,
): ParsedWindow | null {
  if (!value) return null;
  const raw = value.trim();
  if (!raw) return null;
  if (raw.toLowerCase() === "24x7" || raw === "0000-2400") {
    return { start: 0, end: 1440, label: "24×7", minutes: 1440 };
  }
  const match = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(raw);
  if (!match) return null;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  if (
    start < 0 ||
    start >= 1440 ||
    end <= 0 ||
    end > 1440 ||
    end === start ||
    Number(match[2]) >= 60 ||
    Number(match[4]) >= 60
  ) {
    return null;
  }
  const minutes = end > start ? end - start : 1440 - start + end;
  return {
    start,
    end,
    label: `${match[1]}:${match[2]}–${match[3]}:${match[4]}`,
    minutes,
  };
}

export function windowContains(window: ParsedWindow, minutes: number): boolean {
  if (window.start === 0 && window.end === 1440) return true;
  if (window.start < window.end) {
    return minutes >= window.start && minutes < window.end;
  }
  return minutes >= window.start || minutes < window.end;
}

const partsFormatCache = new Map<string, Intl.DateTimeFormat>();
const weekdayFormatCache = new Map<string, Intl.DateTimeFormat>();

export function zonedClock(
  ms: number,
  zone: string,
  locale: string,
): { date: string; minutes: number; time: string; weekday: string } {
  const key = zone;
  let formatter = partsFormatCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    partsFormatCache.set(key, formatter);
  }
  const parts = formatter.formatToParts(new Date(ms));
  const part = (type: string) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  let hour = Number(part("hour"));
  if (hour === 24) hour = 0;
  const minute = Number(part("minute"));
  const weekdayKey = `${zone}|${locale}`;
  let weekdayFormatter = weekdayFormatCache.get(weekdayKey);
  if (!weekdayFormatter) {
    weekdayFormatter = new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      weekday: "short",
    });
    weekdayFormatCache.set(weekdayKey, weekdayFormatter);
  }
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    minutes: hour * 60 + minute,
    time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    weekday: weekdayFormatter.format(new Date(ms)),
  };
}

/**
 * Compute session statistics strictly from real bars. Missing exchange
 * session windows stay unclassified; a missing exchange zone falls back to the
 * profile zone and is flagged as such.
 */
export function computeSessionStats(
  bars: readonly Bar[],
  meta: InstrumentMeta | null,
  intervalMinutes: number,
  locale: string,
  fallbackZone: string,
): SessionStatsResult {
  const zone = meta?.timezone ?? fallbackZone;
  const zoneSource: "exchange" | "profile-fallback" = meta?.timezone
    ? "exchange"
    : "profile-fallback";
  const regularWindow = parseSessionWindow(meta?.session?.regular);
  const extendedWindow = parseSessionWindow(meta?.session?.extended);
  const notes: string[] = [];
  if (zoneSource === "profile-fallback") {
    notes.push(
      `Börsenzeitzone nicht geliefert; ersatzweise Profilzeitzone ${fallbackZone} verwendet.`,
    );
  }
  if (!regularWindow) {
    notes.push(
      "Reguläres Handelsfenster unbekannt (Quelle liefert keine Sitzungszeiten); Kursdaten bleiben je Kalendertag unklassifiziert.",
    );
  } else if (!extendedWindow) {
    notes.push(
      "Erweitertes Handelsfenster unbekannt; Klassifikation nur regulär/außerhalb.",
    );
  }

  const byDate = new Map<
    string,
    {
      weekday: string;
      bars: number;
      regularKursdaten: number;
      extendedKursdaten: number;
      outsideKursdaten: number;
      unclassifiedKursdaten: number;
      firstTime: number;
      lastTime: number;
      firstLocal: string;
      lastLocal: string;
      open: number;
      close: number;
      high: number;
      low: number;
      volume: number;
      turnover: number;
    }
  >();
  let regularKursdaten = 0;
  let extendedKursdaten = 0;
  let outsideKursdaten = 0;
  let unclassifiedKursdaten = 0;

  for (const bar of bars) {
    const clock = zonedClock(bar.time, zone, locale);
    let bucket = byDate.get(clock.date);
    if (!bucket) {
      bucket = {
        weekday: clock.weekday,
        bars: 0,
        regularKursdaten: 0,
        extendedKursdaten: 0,
        outsideKursdaten: 0,
        unclassifiedKursdaten: 0,
        firstTime: bar.time,
        lastTime: bar.time,
        firstLocal: clock.time,
        lastLocal: clock.time,
        open: bar.open,
        close: bar.close,
        high: bar.high,
        low: bar.low,
        volume: 0,
        turnover: 0,
      };
      byDate.set(clock.date, bucket);
    }
    if (bar.time < bucket.firstTime) {
      bucket.firstTime = bar.time;
      bucket.firstLocal = clock.time;
      bucket.open = bar.open;
    }
    if (bar.time > bucket.lastTime) {
      bucket.lastTime = bar.time;
      bucket.lastLocal = clock.time;
      bucket.close = bar.close;
    }
    bucket.bars += 1;
    bucket.high = Math.max(bucket.high, bar.high);
    bucket.low = Math.min(bucket.low, bar.low);
    bucket.volume += bar.volume;
    bucket.turnover += ((bar.high + bar.low + bar.close) / 3) * bar.volume;
    if (!regularWindow) {
      bucket.unclassifiedKursdaten += 1;
      unclassifiedKursdaten += 1;
    } else if (windowContains(regularWindow, clock.minutes)) {
      bucket.regularKursdaten += 1;
      regularKursdaten += 1;
    } else if (
      extendedWindow &&
      windowContains(extendedWindow, clock.minutes)
    ) {
      bucket.extendedKursdaten += 1;
      extendedKursdaten += 1;
    } else {
      bucket.outsideKursdaten += 1;
      outsideKursdaten += 1;
    }
  }

  const sessions: SessionRow[] = [...byDate.entries()]
    .map(([date, value]) => ({
      date,
      weekday: value.weekday,
      bars: value.bars,
      regularKursdaten: value.regularKursdaten,
      extendedKursdaten: value.extendedKursdaten,
      outsideKursdaten: value.outsideKursdaten,
      unclassifiedKursdaten: value.unclassifiedKursdaten,
      firstLocal: value.firstLocal,
      lastLocal: value.lastLocal,
      open: value.open,
      close: value.close,
      high: value.high,
      low: value.low,
      volume: value.volume,
      changePct:
        value.open > 0 ? ((value.close - value.open) / value.open) * 100 : null,
      vwap: value.volume > 0 ? value.turnover / value.volume : null,
    }))
    .sort((a, b) => b.date.localeCompare(a.date));

  const intervalOk = intervalMinutes > 0 && Number.isFinite(intervalMinutes);
  const expectedRegularPerSession =
    regularWindow && intervalOk
      ? Math.max(1, Math.ceil(regularWindow.minutes / intervalMinutes))
      : null;
  const expectedRegularTotal =
    expectedRegularPerSession !== null
      ? expectedRegularPerSession * sessions.length
      : null;
  const coverageRegularPct =
    expectedRegularTotal && expectedRegularTotal > 0
      ? Math.min(100, (regularKursdaten / expectedRegularTotal) * 100)
      : null;
  let expectedExtendedPerSession: number | null = null;
  if (regularWindow && extendedWindow && intervalOk) {
    const extraMinutes = Math.max(
      0,
      extendedWindow.minutes - regularWindow.minutes,
    );
    expectedExtendedPerSession =
      extraMinutes > 0
        ? Math.max(1, Math.ceil(extraMinutes / intervalMinutes))
        : 0;
  }
  const expectedExtendedTotal =
    expectedExtendedPerSession !== null
      ? expectedExtendedPerSession * sessions.length
      : null;
  const coverageExtendedPct =
    expectedExtendedTotal && expectedExtendedTotal > 0
      ? Math.min(100, (extendedKursdaten / expectedExtendedTotal) * 100)
      : null;

  if (regularWindow && expectedRegularPerSession !== null) {
    notes.push(
      `Abdeckung regulär = reguläre Kursdaten / (${expectedRegularPerSession} erwartete Kursdaten je Sitzung × ${sessions.length} beobachtete Kalendertage mit Kursdaten); laufende oder angeschnittene Tage senken den Wert.`,
    );
  }
  if (extendedWindow && expectedExtendedPerSession !== null) {
    notes.push(
      `Erweiterte Sitzung: ${extendedKursdaten} beobachtete Kursdaten außerhalb des regulären Fensters (erwartet wären ${expectedExtendedPerSession} je Tag bei vollständiger Lieferung). 0 % bedeutet fehlende Extended-Kursdaten beim Quelle (z. B. yfinance prepost=False), keine Aussage über außerbörslichen Handel.`,
    );
  }
  if (outsideKursdaten > 0) {
    notes.push(
      `${outsideKursdaten} Kursdaten liegen außerhalb der gemeldeten Handelsfenster (z. B. Feeds mit weiteren Handelszeiten oder abweichende Sitzungskalender).`,
    );
  }
  if (bars.length > 0) {
    notes.push(
      `Kursdaten stammen aus /api/market/bars (maximal 500 Kursdaten je Abruf, keine Tick-Daten); Sitzungstage sind Kalendertage in ${zone}, keine Feiertags- oder verkürzte-Sitzungsprüfung.`,
    );
  }

  const first = bars.length ? bars[0]!.time : null;
  const last = bars.length ? bars[bars.length - 1]!.time : null;
  return {
    zone,
    zoneSource,
    regularWindow,
    extendedWindow,
    sessions,
    totals: {
      bars: bars.length,
      regularKursdaten,
      extendedKursdaten,
      outsideKursdaten,
      unclassifiedKursdaten,
      sessions: sessions.length,
      expectedRegularPerSession,
      expectedRegularTotal,
      coverageRegularPct,
      expectedExtendedPerSession,
      expectedExtendedTotal,
      coverageExtendedPct,
    },
    firstBarTime: first,
    lastBarTime: last,
    notes,
  };
}

const STAT_INTERVALS = [
  { id: "5", label: "5 Minuten", minutes: 5 },
  { id: "15", label: "15 Minuten", minutes: 15 },
  { id: "30", label: "30 Minuten", minutes: 30 },
  { id: "60", label: "1 Stunde", minutes: 60 },
];

export function SessionStats({
  p,
  symbol,
  onClose,
}: {
  p: Profile;
  symbol: string;
  onClose: () => void;
}) {
  const [interval, setInterval] = useState("15");
  const [bars, setKursdaten] = useState<Bar[] | null>(null);
  const [meta, setMeta] = useState<InstrumentMeta | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [seriesInfo, setSeriesInfo] = useState<{
    feed: string;
    delayed: boolean;
    currency: string;
    fetchedAt: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generation, bump] = useState(0);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError(null);
    setMetaError(null);
    void Promise.allSettled([
      fetchKursdaten(symbol, interval, abort.signal),
      getMeta(symbol, undefined, abort.signal),
    ]).then(([barsResult, metaResult]) => {
      if (abort.signal.aborted) return;
      if (barsResult.status === "fulfilled") {
        setKursdaten(barsResult.value.bars);
        setSeriesInfo({
          feed: barsResult.value.feed,
          delayed: barsResult.value.delayed,
          currency: barsResult.value.currency,
          fetchedAt: Date.now(),
        });
      } else {
        setKursdaten(null);
        setSeriesInfo(null);
        setError(describeMarketError(barsResult.reason));
      }
      if (metaResult.status === "fulfilled") {
        setMeta(metaResult.value);
      } else {
        setMeta(null);
        setMetaError(describeMarketError(metaResult.reason));
      }
      setLoading(false);
    });
    return () => abort.abort();
  }, [symbol, interval, generation]);

  const selectedInterval = STAT_INTERVALS.find((item) => item.id === interval);
  const stats = useMemo(
    () =>
      bars
        ? computeSessionStats(
            bars,
            meta,
            selectedInterval?.minutes ?? 15,
            p.locale,
            p.zone,
          )
        : null,
    [bars, meta, selectedInterval?.minutes, p.locale, p.zone],
  );
  const shownSessions = stats ? stats.sessions.slice(0, 20) : [];

  return (
    <div
      className="market-overlay-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="market-overlay market-session-stats"
        role="dialog"
        aria-modal="true"
        aria-label="Session-Statistiken"
      >
        <header className="market-overlay-head">
          <div>
            <h2>Session-Statistiken</h2>
            <p className="market-muted market-small">
              Berechnet ausschließlich aus echten Kursdaten von /api/market/bars ·
              Zeitzone, Handelsfenster, Abdeckung
            </p>
          </div>
          <div className="market-row">
            <span className="market-symbol-badge">{symbol}</span>
            <label className="market-inline-field">
              <span>Intervall</span>
              <select
                aria-label="Statistik-Intervall"
                value={interval}
                onChange={(event) => setInterval(event.target.value)}
              >
                {STAT_INTERVALS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <Button
              disabled={loading}
              onClick={() => bump((value) => value + 1)}
            >
              <RefreshCw />
              Neu laden
            </Button>
            <Tool label="Session-Statistiken schließen" onClick={onClose}>
              <X />
            </Tool>
          </div>
        </header>

        {error && (
          <p className="market-error" role="alert">
            <AlertTriangle /> Kursdaten nicht verfügbar: {error}
          </p>
        )}
        {metaError && (
          <p className="market-banner market-banner-warn" role="status">
            <AlertTriangle /> Instrumentdaten nicht verfügbar ({metaError}); Zeitzone
            und Handelsfenster fehlen teilweise und werden nicht erfunden.
          </p>
        )}
        {loading && !stats && (
          <p className="market-muted">Kursdaten werden geladen …</p>
        )}

        {stats && (
          <>
            <div className="market-stat-cards">
              <div>
                <span>Zeitzone</span>
                <strong>{stats.zone}</strong>
                <small>
                  {stats.zoneSource === "exchange"
                    ? "Börsenzeitzone der Quelle"
                    : "Ersatz: Profilzeitzone (Börsenzeitzone unbekannt)"}
                </small>
              </div>
              <div>
                <span>Handelsfenster (lokal)</span>
                <strong>
                  {stats.regularWindow
                    ? `Regulär ${stats.regularWindow.label}`
                    : "Regulär unbekannt"}
                </strong>
                <small>
                  {stats.extendedWindow
                    ? `Erweitert ${stats.extendedWindow.label}`
                    : "Erweitert unbekannt"}
                </small>
              </div>
              <div>
                <span>Abdeckung regulär</span>
                <strong>
                  {stats.totals.coverageRegularPct !== null
                    ? `${formatNumber(stats.totals.coverageRegularPct, 1)} %`
                    : "nicht berechenbar"}
                </strong>
                <small>
                  {stats.totals.regularKursdaten} reguläre Kursdaten /{" "}
                  {stats.totals.expectedRegularTotal ?? "—"} erwartet über{" "}
                  {stats.totals.sessions} Kalendertage
                </small>
              </div>
              <div>
                <span>Sitzungen / Kursdaten</span>
                <strong>
                  {stats.totals.sessions} / {stats.totals.bars}
                </strong>
                <small>
                  Regulär {stats.totals.regularKursdaten} · Erweitert{" "}
                  {stats.totals.extendedKursdaten} · Außerhalb{" "}
                  {stats.totals.outsideKursdaten} · Unklassifiziert{" "}
                  {stats.totals.unclassifiedKursdaten}
                </small>
              </div>
              <div>
                <span>Datenstand</span>
                <strong>
                  {formatTime(stats.lastBarTime, stats.zone, p.locale)}
                </strong>
                <small>
                  Erste Bar{" "}
                  {formatTime(stats.firstBarTime, stats.zone, p.locale)} ·
                  Datenalter{" "}
                  {formatAge(
                    seriesInfo && stats.lastBarTime !== null
                      ? Math.max(0, seriesInfo.fetchedAt - stats.lastBarTime)
                      : null,
                  )}
                </small>
              </div>
              <div>
                <span>Quelle / Intervall</span>
                <strong>
                  {seriesInfo
                    ? `${seriesInfo.feed} · ${seriesInfo.currency}`
                    : "unbekannt"}
                </strong>
                <small>
                  {interval} min ·{" "}
                  {seriesInfo?.delayed
                    ? "verzögert / keine Echtzeit"
                    : "nicht verzögert laut Konfiguration"}{" "}
                  · Abruf{" "}
                  {formatTime(seriesInfo?.fetchedAt ?? null, p.zone, p.locale)}
                </small>
              </div>
            </div>

            {stats.sessions.length === 0 ? (
              <p className="market-muted">
                Keine Kursdaten für dieses Symbol/Intervall geliefert; es werden
                keine Sitzungswerte erfunden.
              </p>
            ) : (
              <>
                <div className="market-table-wrap">
                  <table className="market-table market-session-table">
                    <thead>
                      <tr>
                        <th>Kalendertag (lokal)</th>
                        <th>Kursdaten</th>
                        <th>Regulär</th>
                        <th>Erweitert</th>
                        <th>Außerhalb</th>
                        <th>Unklar</th>
                        <th>Erste–Letzte</th>
                        <th>Hoch</th>
                        <th>Tief</th>
                        <th>Änderung</th>
                        <th title="Näherung aus Hoch, Tief und Schluss der Kerzen, gewichtet mit deren Volumen">
                          VWAP (HLC3)
                        </th>
                        <th>Volumen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownSessions.map((session) => (
                        <tr key={session.date}>
                          <td>
                            {session.date}{" "}
                            <span className="market-muted">
                              {session.weekday}
                            </span>
                          </td>
                          <td>{session.bars}</td>
                          <td>{session.regularKursdaten}</td>
                          <td>{session.extendedKursdaten}</td>
                          <td>{session.outsideKursdaten}</td>
                          <td>{session.unclassifiedKursdaten}</td>
                          <td>
                            {session.firstLocal}–{session.lastLocal}
                          </td>
                          <td>{formatNumber(session.high, 4)}</td>
                          <td>{formatNumber(session.low, 4)}</td>
                          <td>
                            {session.changePct === null
                              ? "—"
                              : `${session.changePct >= 0 ? "+" : ""}${formatNumber(session.changePct, 2)} %`}
                          </td>
                          <td>
                            {session.vwap === null
                              ? "—"
                              : formatNumber(session.vwap, 4)}
                          </td>
                          <td>
                            {session.volume > 0
                              ? formatNumber(session.volume, 0)
                              : "keine Volumenangabe"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {stats.sessions.length > shownSessions.length && (
                  <p className="market-muted market-small">
                    Angezeigt: die letzten {shownSessions.length} von{" "}
                    {stats.sessions.length} Kalendertagen im geladenen
                    Bar-Fenster.
                  </p>
                )}
              </>
            )}

            <ul className="market-list market-small market-muted">
              {stats.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
