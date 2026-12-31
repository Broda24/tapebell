import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Database, RefreshCw } from "lucide-react";
import { Button } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  getFeedEvents,
  getFeedStatus,
  MarketError,
  postFeedEvent,
  REASON_LABELS,
} from "./client";
import type { FeedEvent, FeedStatus, SessionWindow } from "./types";
import "./routing.css";

function formatStamp(ms: number | null, zone: string, locale: string): string {
  if (ms === null) return "—";
  try {
    return new Date(ms).toLocaleString(locale, {
      timeZone: zone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return new Date(ms).toISOString();
  }
}

function formatAgeLong(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} Std.`;
  const days = Math.round(ms / 86_400_000);
  return days === 1 ? "1 Tag" : `${days} Tage`;
}

const ZONE_LABELS: Record<string, string> = {
  "America/New_York": "New York",
  "America/Chicago": "Chicago",
  "America/Los_Angeles": "Los Angeles",
  "Europe/Berlin": "Berlin",
  "Europe/Zurich": "Zürich",
  "Europe/London": "London",
  "Asia/Tokyo": "Tokio",
  UTC: "UTC",
  "Etc/UTC": "UTC",
};

function formatClockRange(value: string): string {
  const match = /^(\d{2}):?(\d{2})\s*[-–]\s*(\d{2}):?(\d{2})$/.exec(
    value.trim(),
  );
  if (!match) return value;
  return `${match[1]}:${match[2]}–${match[3]}:${match[4]}`;
}

function formatSession(
  timezone: string | null | undefined,
  session: SessionWindow | null | undefined,
): string {
  const zone = timezone
    ? (ZONE_LABELS[timezone] ?? timezone)
    : "Zeitzone unbekannt";
  if (!session?.regular) return `${zone} · Sitzung unbekannt`;
  const extended = session.extended
    ? `, erweitert ${formatClockRange(session.extended)}`
    : "";
  return `${zone} · ${formatClockRange(session.regular)}${extended}`;
}

const INTERVALS: Array<{ id: string; label: string }> = [
  { id: "1", label: "1 Minute" },
  { id: "5", label: "5 Minuten" },
  { id: "15", label: "15 Minuten" },
  { id: "30", label: "30 Minuten" },
  { id: "60", label: "1 Stunde" },
  { id: "240", label: "4 Stunden" },
  { id: "D", label: "1 Tag" },
  { id: "W", label: "1 Woche" },
  { id: "M", label: "1 Monat" },
];

const ROUTE_REASON_LABELS: Record<string, string> = {
  auto_us_alpaca: "Automatisch: US-Ticker ohne Börsenzusatz → Alpaca",
  auto_us_yfinance:
    "Automatisch: US-Ticker, Alpaca nicht verfügbar → yfinance (Startquelle)",
  preferred_alpaca_alpaca: "Präferenz Alpaca: US-Ticker → Alpaca",
  preferred_alpaca_yfinance:
    "Präferenz Alpaca: Alpaca nicht nutzbar → yfinance (Startquelle)",
  preferred_yfinance_yfinance: "Präferenz yfinance → yfinance",
  preferred_yfinance_alpaca:
    "Präferenz yfinance: yfinance nicht nutzbar → Alpaca (Startquelle)",
  preferred_alpaca_outside_coverage:
    "Präferenz Alpaca außerhalb der US-Abdeckung → Alpaca",
  international_coverage_yfinance:
    "Internationaler Titel / Börsenzusatz → yfinance",
  explicit_provider: "Explizite Quellenwahl (ggf. Ersatzhistorie)",
  unavailable: "Keine Datenquelle nutzbar",
};

const EVENT_KIND_LABELS: Record<string, string> = {
  disconnect: "Unterbrechung",
  reconnect: "Wiederverbindung",
  gap: "Lücke / Offline-Stand",
  replacement: "Ersatzhistorie",
  error: "Fehler",
  probe: "Diagnose",
};

function eventLabel(kind: string): string {
  return EVENT_KIND_LABELS[kind] ?? kind;
}

function providerStateLabel(
  configured: boolean,
  enabled: boolean,
  active: boolean,
  failed: boolean,
): string {
  if (active) return failed ? "Abruf fehlgeschlagen" : "Aktiv";
  if (!configured) return "Nicht konfiguriert";
  if (!enabled) return "Deaktiviert";
  return "Bereit";
}

/** D21 – Datenrouting: geführte Verbindung, Routingliste, Feed-Status und Ereignisprotokoll. */
export function RoutingPage({ p, symbol, go }: FeatureProps) {
  const [symbolInput, setSymbolInput] = useState(
    symbol.trim().toUpperCase() || p.watchlist[0] || "",
  );
  const [interval, setInterval] = useState("D");
  const [override, setOverride] = useState<"auto" | "alpaca" | "yfinance">(
    "auto",
  );
  const [status, setStatus] = useState<FeedStatus | null>(null);
  const [events, setEvents] = useState<FeedEvent[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const previousRef = useRef<{ key: string; status: FeedStatus } | null>(null);
  const pending = useRef<AbortController | null>(null);

  const reset = useCallback(() => {
    pending.current?.abort();
    setStatus(null);
    setEvents(null);
    setError(null);
    setLoading(false);
    setNotice(null);
  }, []);

  const loadStatus = useCallback(
    async (forSymbol: string, forInterval: string, forOverride: string, reconnect = false) => {
      reset();
      const clean = forSymbol.trim().toUpperCase();
      if (!clean) {
        setError({ message: "Bitte ein Symbol eingeben." });
        return;
      }
      const controller = new AbortController();
      pending.current = controller;
      const { signal } = controller;
      const key = JSON.stringify([clean, forInterval, forOverride]);
      setLoading(true);
      if (reconnect) setNotice("Erneuter Abruf ausgelöst: Kursdaten werden sortiert und Lücken ergänzt.");
      try {
        const result = await getFeedStatus(
          clean,
          forInterval,
          forOverride === "auto" ? undefined : forOverride,
          signal,
        );
        if (signal.aborted) return;
        if (result?.symbol !== clean || result.interval !== forInterval ||
            !result.providers?.alpaca || !result.providers.yfinance ||
            !Array.isArray(result.gaps) ||
            (result.status !== "ok" && result.status !== "error") ||
            (result.status === "ok" && result.provider !== "alpaca" && result.provider !== "yfinance") ||
            (forOverride !== "auto" && result.provider !== forOverride &&
              !(result.status === "error" && result.provider === null))) {
          setError({ message: "Die Antwort passt nicht zur Abfrage. Bitte erneut prüfen." });
          return;
        }
        const previous = previousRef.current?.key === key ? previousRef.current.status : null;
        setStatus(result);
        if (Array.isArray(result.events))
          setEvents(result.events.filter((event) => event.symbol === clean));
        previousRef.current = { key, status: result };
        let logged;
        if (result.status === "error" && previous?.status === "ok") {
          logged = postFeedEvent({
            symbol: clean,
            kind: "disconnect",
            provider: result.provider ?? "route",
            feed: result.feed ?? "unknown",
            detail: REASON_LABELS[result.reason ?? ""] ?? "Feed nicht erreichbar",
          }).catch(() => undefined);
        } else if (result.status === "ok" && previous?.status === "error") {
          logged = postFeedEvent({
            symbol: clean,
            kind: "reconnect",
            provider: result.provider ?? "route",
            feed: result.feed ?? "unknown",
            detail: "Verbindung wiederhergestellt; Kursdaten neu abgerufen.",
          }).catch(() => undefined);
        } else if (
          result.status === "ok" &&
          result.replacement &&
          previous?.replacement !== true
        ) {
          logged = postFeedEvent({
            symbol: clean,
            kind: "replacement",
            provider: result.provider ?? "route",
            feed: result.feed ?? "unknown",
            detail: "Ersatzhistorie explizit gewählt; Feed sichtbar markiert.",
          }).catch(() => undefined);
        }
        void Promise.resolve(logged).then(async () => {
          if (signal.aborted) return;
          const response = await getFeedEvents(clean, 40, signal);
          if (!signal.aborted && Array.isArray(response.events)) {
            setEvents(response.events.filter((event) => event.symbol === clean));
          }
        }).catch(() => undefined);
      } catch (err) {
        if (signal.aborted) return;
        const code = err instanceof MarketError ? err.reason || err.code : "";
        setError({
          message: REASON_LABELS[code] ?? "Status konnte nicht abgerufen werden. Verbindung und Eingabe prüfen.",
          code,
        });
      } finally {
        if (!signal.aborted) {
          setLoading(false);
          setNotice(null);
        }
      }
    },
    [reset],
  );

  useEffect(() => {
    const clean = symbol.trim().toUpperCase() || p.watchlist[0] || "";
    setSymbolInput(clean);
    if (clean) void loadStatus(clean, interval, override);
    else reset();
    return () => pending.current?.abort();
  }, [symbol]);

  const cleanSymbol = symbolInput.trim().toUpperCase();
  function chooseProvider(next: typeof override) {
    setOverride(next);
    void loadStatus(cleanSymbol, interval, next);
  }
  const queryLabel = [
    cleanSymbol || "Kein Symbol",
    INTERVALS.find((item) => item.id === interval)?.label,
    override === "auto" ? "Automatisch" : override === "alpaca" ? "Alpaca" : "yfinance",
  ].join(" · ");
  const errorStatus = status && status.status === "error";
  const canOfferReplacement =
    status !== null &&
    status.status === "error" &&
    status.provider === "alpaca" &&
    status.providers.yfinance.configured &&
    status.providers.yfinance.enabled &&
    override === "auto";

  const preferredLabel =
    status?.preferred === "alpaca"
      ? "Alpaca"
      : status?.preferred === "yfinance"
        ? "yfinance"
        : "Automatisch";
  const intervalLabel = status
    ? (INTERVALS.find((item) => item.id === status.interval)?.label ??
      status.interval)
    : "";
  const reasonLabelText = status
    ? ROUTE_REASON_LABELS[status.routeReason]
    : undefined;

  return (
    <div className="market-root market-routing routing-page">
      <div className="market-toolbar routing-toolbar">
        <div>
          <h1>Datenrouting</h1>
          <p className="market-muted market-small">
            Geführte Verbindung, Feed-Status und Routingliste
          </p>
        </div>
        <div className="routing-toolbar-actions">
          <Button onClick={() => go("D20")}>
            <Database />
            Datenquellen
          </Button>
          <Button
            disabled={loading || !cleanSymbol}
            onClick={() => void loadStatus(symbolInput, interval, override)}
          >
            <RefreshCw />
            {loading ? "Prüfe …" : "Aktualisieren"}
          </Button>
        </div>
      </div>

      <div className="routing-guide" aria-hidden="true">
        <span className="is-active">
          <b>1</b> Verbindung
        </span>
        <i />
        <span className={status ? "is-active" : undefined}>
          <b>2</b> Route &amp; Feed
        </span>
        <i />
        <span
          className={
            status?.status === "ok"
              ? "is-done"
              : status
                ? "is-active"
                : undefined
          }
        >
          <b>3</b> Status
        </span>
      </div>

      <section
        className="routing-card routing-connection"
        aria-label="Verbindung und Abfrage"
      >
        <header className="routing-card-head">
          <span className="routing-step">1</span>
          <div>
            <h2>Verbindung herstellen</h2>
            <p>
              Symbol mit Enter oder „Status prüfen“ bestätigen. Änderungen an
              Intervall und Datenquelle starten die Prüfung sofort.
              Verbindungswechsel und Ersatzhistorien werden im Feed-Protokoll
              auf dem Server erfasst.
            </p>
          </div>
        </header>
        <div className="routing-fields">
          <label className="market-inline-field">
            <span>Symbol</span>
            <input
              aria-label="Symbol"
              aria-describedby="routing-query"
              list="market-routing-symbols"
              value={symbolInput}
              maxLength={31}
              placeholder="z. B. AAPL"
              onChange={(event) => {
                reset();
                setSymbolInput(event.target.value.toUpperCase());
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && !loading)
                  void loadStatus(symbolInput, interval, override);
              }}
            />
            <datalist id="market-routing-symbols">
              {p.watchlist.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </label>
          <label className="market-inline-field">
            <span>Intervall</span>
            <select
              aria-label="Intervall"
              aria-describedby="routing-query"
              value={interval}
              onChange={(event) => {
                setInterval(event.target.value);
                void loadStatus(cleanSymbol, event.target.value, override);
              }}
            >
              {INTERVALS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label className="market-inline-field">
            <span>Datenquelle</span>
            <select
              aria-label="Datenquellen-Wahl"
              aria-describedby="routing-query"
              value={override}
              onChange={(event) =>
                chooseProvider(
                  event.target.value as "auto" | "alpaca" | "yfinance",
                )
              }
            >
              <option value="auto">Automatisch (gespeicherte Präferenz)</option>
              <option value="alpaca">Alpaca explizit</option>
              <option value="yfinance">
                yfinance explizit (Ersatzhistorie)
              </option>
            </select>
          </label>
        </div>
        <div className="routing-actions">
          <Button
            className="primary"
            disabled={loading || !cleanSymbol}
            onClick={() => void loadStatus(symbolInput, interval, override)}
          >
            <RefreshCw />
            {loading ? "Prüfe …" : "Status prüfen"}
          </Button>
          <Button
            disabled={loading || !cleanSymbol}
            title="Löst einen erneuten Abruf aus; vorhandene Kursdaten werden sortiert und Lücken nachgeladen."
            onClick={() => void loadStatus(symbolInput, interval, override, true)}
          >
            Neu verbinden / Lücken ergänzen
          </Button>
        </div>
        <p id="routing-query" className="market-small" role="status" aria-atomic="true">
          {loading ? "Prüfung läuft" : error || errorStatus ? "Prüfung fehlgeschlagen" :
            status ? "Geprüft" : "Noch nicht geprüft"}: {queryLabel}
          {status?.provider && override === "auto" && ` → ${status.provider}`}
        </p>
        {notice && (
          <p className="market-muted market-small" role="status">
            {notice}
          </p>
        )}
        {error && (
          <p className="market-error" role="alert">
            {error.message}
            {error.code && <small className="routing-tech">Diagnosecode: {error.code}</small>}
          </p>
        )}
      </section>

      {errorStatus && (
        <div className="market-banner market-banner-warn" role="alert">
          <AlertTriangle />
          <span>
            Datenabruf fehlgeschlagen:{" "}
            {REASON_LABELS[status.reason ?? ""] ?? "Keine Kursdaten verfügbar"} · Route{" "}
            {status.provider ?? "unbekannt"} ({status.feed ?? "kein Feed"}).
            Die Quelle wurde nicht automatisch gewechselt.
          </span>
          {canOfferReplacement && (
            <Button onClick={() => chooseProvider("yfinance")}>
              yfinance als Ersatzhistorie verwenden
            </Button>
          )}
        </div>
      )}
      {status?.status === "ok" && status.replacement && (
        <div className="market-banner market-banner-warn" role="status">
          <AlertTriangle />
          <span>
            Ersatzhistorie aktiv: {status.feed}. Die Daten stammen nicht aus der
            Primärroute und dürfen nicht als Echtzeit- oder Ausführungskurs
            gelten.
          </span>
        </div>
      )}

      {!status && (
        <section className="routing-card routing-pending">
          <header className="routing-card-head">
            <span className="routing-step">2</span>
            <div>
              <h2>Route &amp; Feed</h2>
              <p>
                {loading
                  ? "Routingstatus wird geladen …"
                  : "Noch kein Status vorhanden. Symbol wählen und Status prüfen."}
              </p>
            </div>
          </header>
        </section>
      )}

      {status && (
        <div className="routing-grid">
          <div className="routing-col">
            <section className="routing-card routing-list-card">
              <header className="routing-card-head">
                <span className="routing-step">2</span>
                <div>
                  <h2>Routingliste</h2>
                  <p>Präferenz und konfigurierte Wege für dieses Symbol.</p>
                </div>
              </header>
              <ul className="routing-list">
                <li className="routing-list-row">
                  <div>
                    <strong>Präferenz</strong>
                    <small>Gespeicherte Einstellung in den Datenquellen</small>
                  </div>
                  <span className="market-pill">{preferredLabel}</span>
                </li>
                <li
                  className={`routing-list-row${
                    status.provider === "alpaca" && !errorStatus ? " is-active" : ""
                  }`}
                >
                  <div>
                    <strong>Alpaca</strong>
                    <small>
                      {status.providers.alpaca.configured
                        ? "konfiguriert"
                        : "nicht konfiguriert"}{" "}
                      ·{" "}
                      {status.providers.alpaca.enabled
                        ? "aktiv"
                        : "deaktiviert"}{" "}
                      · Feed {status.providers.alpaca.feed} ·{" "}
                      {status.providers.alpaca.delayed
                        ? "verzögert"
                        : "nicht verzögert laut Konfiguration"}
                    </small>
                  </div>
                  <span
                    className={
                      status.provider === "alpaca"
                        ? errorStatus ? "market-pill market-pill-error" : "market-pill market-pill-ok"
                        : "market-pill"
                    }
                  >
                    {providerStateLabel(
                      status.providers.alpaca.configured,
                      status.providers.alpaca.enabled,
                      status.provider === "alpaca",
                      status.status === "error",
                    )}
                  </span>
                </li>
                <li
                  className={`routing-list-row${
                    status.provider === "yfinance" && !errorStatus ? " is-active" : ""
                  }`}
                >
                  <div>
                    <strong>yfinance Companion</strong>
                    <small>
                      {status.providers.yfinance.configured
                        ? "konfiguriert"
                        : "nicht konfiguriert"}{" "}
                      ·{" "}
                      {status.providers.yfinance.enabled
                        ? "aktiv"
                        : "deaktiviert"}{" "}
                      · immer verzögert
                    </small>
                  </div>
                  <span
                    className={
                      status.provider === "yfinance"
                        ? errorStatus ? "market-pill market-pill-error" : "market-pill market-pill-ok"
                        : "market-pill"
                    }
                  >
                    {providerStateLabel(
                      status.providers.yfinance.configured,
                      status.providers.yfinance.enabled,
                      status.provider === "yfinance",
                      status.status === "error",
                    )}
                  </span>
                </li>
                <li
                  className={`routing-list-row${
                    status.replacement ? " is-warn" : ""
                  }`}
                >
                  <div>
                    <strong>Ersatzhistorie</strong>
                    <small>
                      Abweichende Quelle wird sichtbar markiert, nie still
                      gewechselt.
                    </small>
                  </div>
                  <span
                    className={
                      status.replacement
                        ? "market-pill market-pill-warn"
                        : "market-pill"
                    }
                  >
                    {status.replacement ? errorStatus ? "Gewählt" : "Aktiv" : "Nicht aktiv"}
                  </span>
                </li>
              </ul>
            </section>

            <section className="routing-card">
              <header className="routing-card-head">
                <span className="routing-step">3</span>
                <div>
                  <h2>Routing-Entscheidung</h2>
                  <p>Gewählte Route, Quelle und Begründung.</p>
                </div>
              </header>
              <dl className="market-facts routing-facts">
                <div>
                  <dt>Symbol</dt>
                  <dd className="market-mono">{status.symbol}</dd>
                </div>
                <div>
                  <dt>Intervall</dt>
                  <dd>
                    {intervalLabel}
                    {intervalLabel !== status.interval && (
                      <small
                        className="routing-tech"
                        title="Technischer Intervallcode"
                      >
                        {status.interval}
                      </small>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Datenquelle</dt>
                  <dd>{status.provider ?? "keine Datenquelle nutzbar"}</dd>
                </div>
                <div>
                  <dt>Quelle</dt>
                  <dd className="market-mono">{status.feed ?? "—"}</dd>
                </div>
                <div>
                  <dt>Ersatzhistorie</dt>
                  <dd>
                    {status.replacement ? "ja, sichtbar markiert" : "nein"}
                  </dd>
                </div>
                <div>
                  <dt>Begründung</dt>
                  <dd>
                    {reasonLabelText ?? "Die Quelle hat die Wahl der Route nicht erläutert."}
                    {status.routeReason && (
                      <small
                        className="routing-tech"
                        title="Technischer Routencode"
                      >
                        Routencode: {status.routeReason}
                      </small>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Präferenz</dt>
                  <dd>{preferredLabel}</dd>
                </div>
                <div>
                  <dt>Verzögerung</dt>
                  <dd>
                    {status.delayed === null
                      ? "—"
                      : status.delayed
                        ? "verzögert / nicht echtzeitfähig"
                        : "nicht verzögert"}
                  </dd>
                </div>
                <div>
                  <dt>Kursanpassung</dt>
                  <dd>
                    {status.adjustment === "split" ? (
                      <span title="Historische Kurse sind um Aktiensplits rückwirkend bereinigt (Alpaca).">
                        split-bereinigt (Alpaca)
                      </span>
                    ) : status.adjustment === "raw" ? (
                      "Rohkurse, ausdrücklich unangepasst"
                    ) : status.adjustment === "unverified" ? (
                      "Preisbasis nicht verifiziert (yfinance, keine doppelte Anpassung)"
                    ) : (
                      "—"
                    )}
                    {status.adjustment === "split" && (
                      <small className="routing-tech-note">
                        Kurse sind um Aktiensplits rückwirkend angepasst.
                      </small>
                    )}
                  </dd>
                </div>
              </dl>
              <p className="market-muted market-small">
                US-Ticker nutzen bevorzugt die konfigurierte Aktienquelle;
                Ticker mit Börsenzusatz oder Sonderzeichen nutzen die
                Research-Quelle. Eine ausdrückliche Auswahl überstimmt die Regel
                und markiert eine abweichende Quelle als Ersatzhistorie.
              </p>
            </section>
          </div>

          <section className="routing-card routing-feed-card">
            <header className="routing-card-head">
              <span className="routing-step">
                {status.status === "ok" ? <CheckCircle2 /> : <AlertTriangle />}
              </span>
              <div>
                <h2>Feed-Status</h2>
                <p>Verzögerung, Datenalter, Lücken und Qualitätszähler.</p>
              </div>
            </header>
            <dl className="market-facts">
              <div>
                <dt>Status</dt>
                <dd>
                  <span
                    className={
                      status.status === "ok"
                        ? "market-pill market-pill-ok"
                        : "market-pill market-pill-error"
                    }
                  >
                    {status.status === "ok" ? "Daten verfügbar" : "Fehler"}
                  </span>
                </dd>
              </div>
              {status.reason && (
                <div>
                  <dt>Grund</dt>
                  <dd>
                    {REASON_LABELS[status.reason] ?? "Die Quelle meldet keine weiteren Details."}
                    <small className="routing-tech">Diagnosecode: {status.reason}</small>
                  </dd>
                </div>
              )}
              <div>
                <dt>Währung / Handelsplatz</dt>
                <dd>
                  {status.currency ?? "unbekannt"} ·{" "}
                  {status.exchange ?? "unbekannt"}
                  {status.name ? ` · ${status.name}` : ""}
                </dd>
              </div>
              <div>
                <dt>Zeitzone / Sitzung</dt>
                <dd
                  title={
                    status.timezone
                      ? `IANA-Zeitzone: ${status.timezone}`
                      : undefined
                  }
                >
                  {formatSession(status.timezone, status.session)}
                </dd>
              </div>
              <div>
                <dt>Kursdaten</dt>
                <dd>
                  {status.barsCount} · Duplikate verworfen:{" "}
                  {status.duplicatesDropped} · ungültig verworfen:{" "}
                  {status.invalidDropped}
                </dd>
              </div>
              <div>
                <dt>Erste / letzte Bar</dt>
                <dd>
                  {formatStamp(status.firstBarTime, p.zone, p.locale)} →{" "}
                  {formatStamp(status.lastBarTime, p.zone, p.locale)}
                </dd>
              </div>
              <div>
                <dt>Datenalter</dt>
                <dd>
                  {formatAgeLong(status.ageMs)} (Abruf{" "}
                  {formatStamp(status.lastFetchAt, p.zone, p.locale)})
                </dd>
              </div>
              <div>
                <dt>Lücken (Kandidaten)</dt>
                <dd>
                  {errorStatus
                    ? "Prüfung nicht möglich"
                    : status.gaps.length === 0
                    ? "keine erkannt"
                    : status.gaps
                        .map(
                          (gap) =>
                            `${formatStamp(gap.from, p.zone, p.locale)} → ${formatStamp(gap.to, p.zone, p.locale)}`,
                        )
                        .join("; ")}
                </dd>
              </div>
            </dl>
            <p className="market-muted market-small">
              Lücken sind Kandidaten aus Abständen zwischen Bars; Feiertage,
              Sitzungspausen und verkürzte Handelstage können Ursache sein.
              Datenalter außerhalb der Handelszeiten ist normal. Beim
              Wiederverbinden werden fehlende Bars per neuem Abruf ergänzt,
              doppelte Zeitstempel behalten den letzten Stand.
            </p>
          </section>
        </div>
      )}

      <section
        className="routing-card routing-events"
        aria-label="Feed-Ereignisprotokoll"
      >
        <header className="routing-card-head">
          <span className="routing-step">4</span>
          <div>
            <h2>Feed-Ereignisprotokoll</h2>
            <p>
              Unterbrechungen, Wiederverbindungen, Offline-Stände und
              Ersatzhistorie.
            </p>
          </div>
        </header>
        {!events && <p className="market-muted">Kein Protokoll für diese Abfrage geladen.</p>}
        {events?.length === 0 && (
          <p className="market-muted">
            Noch keine Ereignisse protokolliert. Unterbrechungen,
            Wiederverbindungen, Offline-Stände und Ersatzhistorie werden beim
            Auftreten erfasst.
          </p>
        )}
        {events && events.length > 0 && (
          <div className="routing-table-wrap">
            <table className="market-table">
              <thead>
                <tr>
                  <th>Zeit</th>
                  <th>Symbol</th>
                  <th>Art</th>
                  <th>Datenquelle / Quelle</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id}>
                    <td>{formatStamp(event.occurredAt, p.zone, p.locale)}</td>
                    <td>{event.symbol}</td>
                    <td>{eventLabel(event.kind)}</td>
                    <td className="market-mono">
                      {event.provider} / {event.feed}
                    </td>
                    <td>{event.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
