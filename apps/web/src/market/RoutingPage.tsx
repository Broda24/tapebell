import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button, Panel } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  describeMarketError,
  formatAge,
  formatTime,
  getFeedEvents,
  getFeedStatus,
  postFeedEvent,
  reasonLabel,
} from "./client";
import type { FeedEvent, FeedStatus } from "./types";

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
  explicit_provider: "Explizite Provider-Wahl (ggf. Ersatzhistorie)",
  unavailable: "Kein Provider nutzbar",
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

/** D21 – Datenrouting und Feed-Status: Route, Verzögerung, Lücken, Duplikate, Ersatzhistorie. */
export function RoutingPage({ p, symbol }: FeatureProps) {
  const [symbolInput, setSymbolInput] = useState(
    symbol.trim().toUpperCase() || p.watchlist[0] || "",
  );
  const [interval, setInterval] = useState("D");
  const [override, setOverride] = useState<"auto" | "alpaca" | "yfinance">(
    "auto",
  );
  const [status, setStatus] = useState<FeedStatus | null>(null);
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const previousRef = useRef<FeedStatus | null>(null);

  const refreshEvents = useCallback(async (forSymbol?: string) => {
    try {
      const response = await getFeedEvents(forSymbol || undefined, 40);
      setEvents(response.events);
    } catch {
      // Event log is diagnostic; status stays usable without it.
    }
  }, []);

  const loadStatus = useCallback(
    async (forSymbol: string, forInterval: string, forOverride: string) => {
      const clean = forSymbol.trim().toUpperCase();
      if (!clean) {
        setError("Bitte ein Symbol eingeben.");
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const result = await getFeedStatus(
          clean,
          forInterval,
          forOverride === "auto" ? undefined : forOverride,
        );
        const previous = previousRef.current;
        setStatus(result);
        previousRef.current = result;
        if (result.status === "error" && previous?.status === "ok") {
          void postFeedEvent({
            symbol: clean,
            kind: "disconnect",
            provider: result.provider ?? "route",
            feed: result.feed ?? "unknown",
            detail: reasonLabel(result.reason) || "Feed nicht erreichbar",
          }).catch(() => undefined);
        } else if (result.status === "ok" && previous?.status === "error") {
          void postFeedEvent({
            symbol: clean,
            kind: "reconnect",
            provider: result.provider ?? "route",
            feed: result.feed ?? "unknown",
            detail:
              "Verbindung wiederhergestellt; Bars neu abgerufen und dedupliziert.",
          }).catch(() => undefined);
        } else if (
          result.status === "ok" &&
          result.replacement &&
          previous?.replacement !== true
        ) {
          void postFeedEvent({
            symbol: clean,
            kind: "replacement",
            provider: result.provider ?? "route",
            feed: result.feed ?? "unknown",
            detail: "Ersatzhistorie explizit gewählt; Feed sichtbar markiert.",
          }).catch(() => undefined);
        }
        window.setTimeout(() => void refreshEvents(clean), 350);
      } catch (err) {
        setError(describeMarketError(err));
      } finally {
        setLoading(false);
      }
    },
    [refreshEvents],
  );

  useEffect(() => {
    const clean = symbolInput.trim().toUpperCase();
    if (!clean) return;
    void loadStatus(clean, interval, override);
  }, [symbol, interval, override]);

  useEffect(() => {
    const clean = symbol.trim().toUpperCase();
    if (clean) setSymbolInput(clean);
    void refreshEvents(clean || undefined);
  }, [refreshEvents, symbol]);

  const cleanSymbol = symbolInput.trim().toUpperCase();
  const errorStatus = status && status.status === "error";
  const canOfferReplacement =
    status !== null &&
    status.status === "error" &&
    status.provider === "alpaca" &&
    status.providers.yfinance.configured &&
    status.providers.yfinance.enabled &&
    override === "auto";

  return (
    <div className="market-root market-routing">
      <div className="market-toolbar">
        <div className="market-row market-grow">
          <h1>Datenrouting</h1>
          <span className="market-muted">
            Route, Feed-Status, Verzögerung, Duplikate und Ersatzhistorie
          </span>
        </div>
      </div>

      <Panel title="Abfrage">
        <div className="market-panel-body">
          <div className="market-row market-wrap">
            <label className="market-inline-field">
              <span>Symbol</span>
              <input
                aria-label="Symbol"
                list="market-routing-symbols"
                value={symbolInput}
                maxLength={31}
                placeholder="z. B. AAPL"
                onChange={(event) =>
                  setSymbolInput(event.target.value.toUpperCase())
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter")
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
                value={interval}
                onChange={(event) => setInterval(event.target.value)}
              >
                {INTERVALS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="market-inline-field">
              <span>Provider</span>
              <select
                aria-label="Provider-Wahl"
                value={override}
                onChange={(event) =>
                  setOverride(
                    event.target.value as "auto" | "alpaca" | "yfinance",
                  )
                }
              >
                <option value="auto">
                  Automatisch (gespeicherte Präferenz)
                </option>
                <option value="alpaca">Alpaca explizit</option>
                <option value="yfinance">
                  yfinance explizit (Ersatzhistorie)
                </option>
              </select>
            </label>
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
              title="Löst einen erneuten Abruf aus; vorhandene Bars werden sortiert, Duplikate verworfen und Lücken nachgeladen."
              onClick={() => {
                setNotice(
                  "Erneuter Abruf ausgelöst: Bars werden normalisiert und Lücken ergänzt.",
                );
                void loadStatus(symbolInput, interval, override);
              }}
            >
              Neu verbinden / Lücken ergänzen
            </Button>
          </div>
          {notice && (
            <p className="market-muted market-small" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="market-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </Panel>

      {status && (
        <>
          {errorStatus && (
            <div className="market-banner market-banner-warn" role="alert">
              <AlertTriangle />
              <span>
                Datenabruf fehlgeschlagen:{" "}
                {reasonLabel(status.reason) || status.reason} · Route{" "}
                {status.provider ?? "unbekannt"} ({status.feed ?? "kein Feed"}).
                Kein stiller Wechsel; der letzte Stand bleibt als Zeitstempel
                sichtbar.
              </span>
              {canOfferReplacement && (
                <Button onClick={() => setOverride("yfinance")}>
                  yfinance als Ersatzhistorie verwenden
                </Button>
              )}
            </div>
          )}
          {status.status === "ok" && status.replacement && (
            <div className="market-banner market-banner-warn" role="status">
              <AlertTriangle />
              <span>
                Ersatzhistorie aktiv: {status.feed}. Die Daten stammen nicht aus
                der Primärroute und dürfen nicht als Echtzeit- oder
                Ausführungskurs gelten.
              </span>
            </div>
          )}

          <div className="market-two-column">
            <Panel title="Routing-Entscheidung">
              <div className="market-panel-body">
                <dl className="market-facts">
                  <div>
                    <dt>Symbol</dt>
                    <dd className="market-mono">{status.symbol}</dd>
                  </div>
                  <div>
                    <dt>Intervall</dt>
                    <dd className="market-mono">{status.interval}</dd>
                  </div>
                  <div>
                    <dt>Provider</dt>
                    <dd>{status.provider ?? "kein Provider nutzbar"}</dd>
                  </div>
                  <div>
                    <dt>Feed</dt>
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
                      {ROUTE_REASON_LABELS[status.routeReason] ??
                        status.routeReason}{" "}
                      (<span className="market-mono">{status.routeReason}</span>
                      )
                    </dd>
                  </div>
                  <div>
                    <dt>Präferenz</dt>
                    <dd>{status.preferred}</dd>
                  </div>
                  <div>
                    <dt>Verzögerung</dt>
                    <dd>
                      {status.delayed === null
                        ? "—"
                        : status.delayed
                          ? "verzögert / nicht echtzeitfähig"
                          : "nicht verzögert laut Provider-Konfiguration (Rechte bei Abruf geprüft)"}
                    </dd>
                  </div>
                  <div>
                    <dt>Kursanpassung</dt>
                    <dd>
                      {status.adjustment === "split"
                        ? "split-bereinigt (Alpaca)"
                        : status.adjustment === "raw"
                          ? "Rohkurse, nicht bereinigt (yfinance)"
                          : "—"}
                    </dd>
                  </div>
                </dl>
                <p className="market-muted market-small">
                  Routing-Regel: reine US-Ticker (1–5 Buchstaben) nutzen Alpaca,
                  wenn konfiguriert und aktiv; Ticker mit Börsenzusatz (z. B.
                  SAP.DE) oder Sonderzeichen nutzen yfinance. Explizite Wahl in
                  D21 überstimmt die Regel und markiert eine abweichende Quelle
                  als Ersatzhistorie.
                </p>
              </div>
            </Panel>

            <Panel title="Feed-Status">
              <div className="market-panel-body">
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
                      <dd>{reasonLabel(status.reason) || status.reason}</dd>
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
                    <dd>
                      {status.timezone ?? "unbekannt"} ·{" "}
                      {status.session?.regular
                        ? `${status.session.regular}${status.session.extended ? ` (erweitert ${status.session.extended})` : ""}`
                        : "Sitzung unbekannt"}
                    </dd>
                  </div>
                  <div>
                    <dt>Bars</dt>
                    <dd>
                      {status.barsCount} · Duplikate verworfen:{" "}
                      {status.duplicatesDropped} · ungültig verworfen:{" "}
                      {status.invalidDropped}
                    </dd>
                  </div>
                  <div>
                    <dt>Erste / letzte Bar</dt>
                    <dd>
                      {formatTime(status.firstBarTime, p.zone, p.locale)} →{" "}
                      {formatTime(status.lastBarTime, p.zone, p.locale)}
                    </dd>
                  </div>
                  <div>
                    <dt>Datenalter</dt>
                    <dd>
                      {formatAge(status.ageMs)} (Abruf{" "}
                      {formatTime(status.lastFetchAt, p.zone, p.locale)})
                    </dd>
                  </div>
                  <div>
                    <dt>Lücken (Kandidaten)</dt>
                    <dd>
                      {status.gaps.length === 0
                        ? "keine erkannt"
                        : status.gaps
                            .map(
                              (gap) =>
                                `${formatTime(gap.from, p.zone, p.locale)} → ${formatTime(gap.to, p.zone, p.locale)}`,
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
                <h2>Provider-Konfiguration</h2>
                <ul className="market-list market-small">
                  <li>
                    Alpaca:{" "}
                    {status.providers.alpaca.configured
                      ? "konfiguriert"
                      : "nicht konfiguriert"}{" "}
                    ·{" "}
                    {status.providers.alpaca.enabled ? "aktiv" : "deaktiviert"}{" "}
                    · Feed {status.providers.alpaca.feed} ·{" "}
                    {status.providers.alpaca.delayed
                      ? "verzögert"
                      : "nicht verzögert laut Konfiguration"}
                  </li>
                  <li>
                    yfinance:{" "}
                    {status.providers.yfinance.configured
                      ? "konfiguriert"
                      : "nicht konfiguriert"}{" "}
                    ·{" "}
                    {status.providers.yfinance.enabled
                      ? "aktiv"
                      : "deaktiviert"}{" "}
                    · immer verzögert
                  </li>
                </ul>
              </div>
            </Panel>
          </div>
        </>
      )}

      <Panel title="Feed-Ereignisprotokoll">
        <div className="market-panel-body">
          {events.length === 0 && (
            <p className="market-muted">
              Noch keine Ereignisse protokolliert. Unterbrechungen,
              Wiederverbindungen, Offline-Stände und Ersatzhistorie werden beim
              Auftreten erfasst.
            </p>
          )}
          {events.length > 0 && (
            <table className="market-table">
              <thead>
                <tr>
                  <th>Zeit</th>
                  <th>Symbol</th>
                  <th>Art</th>
                  <th>Provider / Feed</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id}>
                    <td>{formatTime(event.occurredAt, p.zone, p.locale)}</td>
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
          )}
        </div>
      </Panel>
    </div>
  );
}
