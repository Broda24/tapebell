import { useState, type FormEvent } from "react";
import { CircleAlert, RefreshCw } from "lucide-react";
import { Button, Field, Panel } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import { fin, type DepthResponse } from "./api";
import {
  fmtDateTime,
  fmtDecimal,
  fmtPrice,
  fmtQty,
  fmtQuoteTime,
  fmtWeight,
} from "./format";
import { useLoad } from "./hooks";
import {
  FinBadge,
  FinEmpty,
  FinError as FinErrorBox,
  FinLoading,
  FinNotice,
  FinPageHead,
} from "./ui";

const SYMBOL_RE = /^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/;

export function DepthPage({ p, go, symbol: incomingSymbol }: FeatureProps) {
  const initial = (incomingSymbol || p.watchlist[0] || "").toUpperCase();
  const [input, setInput] = useState(initial);
  const [active, setActive] = useState(initial);
  const valid = SYMBOL_RE.test(active);

  const dataState = useLoad<DepthResponse | null>(
    (signal) =>
      valid
        ? fin<DepthResponse>(
            "market/depth?" + new URLSearchParams({ symbol: active }),
            undefined,
            signal,
          )
        : Promise.resolve(null),
    [active, valid],
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    const next = input.trim().toUpperCase();
    setInput(next);
    setActive(next);
  }

  const data = dataState.data ?? null;
  const quote = data?.quote ?? null;
  const depth = data?.depth ?? null;
  const trades = data?.trades ?? null;

  return (
    <div className="fin">
      <FinPageHead
        title="Orderbuch"
        subtitle="D12 · Echte Marktdaten: Top-of-Book und Trades (Alpaca-Marktdatenendpunkt) sowie optional ein fester HTTPS-L2-Feed für Preistiefe. Fehlende Tiefe, fehlende Berechtigungen und nicht konfigurierte Feeds werden eindeutig ausgewiesen – es werden keine Stufen oder Trades erfunden."
      >
        <Button
          onClick={dataState.reload}
          disabled={dataState.loading || !valid}
        >
          <RefreshCw />
          {dataState.loading ? "Lädt …" : "Aktualisieren"}
        </Button>
        <Button
          className="primary"
          onClick={() => go("D11", active)}
          disabled={!valid}
        >
          Order prüfen (D11) · {valid ? active : "—"}
        </Button>
      </FinPageHead>

      <div className="fin-toolbar">
        <form className="fin-inline-form" onSubmit={submit}>
          <Field label="Symbol">
            <input
              value={input}
              maxLength={31}
              placeholder="z. B. AAPL"
              onChange={(e) => setInput(e.target.value.toUpperCase())}
            />
          </Field>
          <Button type="submit">Anzeigen</Button>
        </form>
        <small>
          Das Symbol wird an D11 übergeben. Top-of-Book kommt aus dem Marktmodul
          (serverseitig), Trades aus dem Alpaca-Marktdatenendpunkt (nur
          Marktdaten, kein Handel), Tiefe optional aus FINANCE_L2_FEED_URL.
        </small>
      </div>

      {!valid && (
        <FinNotice tone="warn">
          Bitte ein gültiges Symbol eingeben, um Orderbuch und Time & Sales zu
          laden.
        </FinNotice>
      )}
      {valid && dataState.error && (
        <FinErrorBox message={dataState.error} retry={dataState.reload} />
      )}
      {valid && dataState.loading && !data && (
        <FinLoading label="Orderbuch, Tiefe und Time & Sales werden geladen …" />
      )}

      {valid && data && depth && trades && (
        <div className="fin-stack">
          <Panel
            title={`Top-of-Book · ${data.symbol}`}
            action={
              quote ? (
                quote.delayed ? (
                  <FinBadge tone="warn">Verzögert</FinBadge>
                ) : (
                  <FinBadge tone="ok">Unverzögert</FinBadge>
                )
              ) : undefined
            }
          >
            {quote ? (
              <div className="fin-quote">
                <div>
                  <span>Geld (Bid)</span>
                  <strong>
                    {fmtPrice(quote.bid, p.locale)} {quote.currency}
                  </strong>
                </div>
                <div>
                  <span>Brief (Ask)</span>
                  <strong>
                    {fmtPrice(quote.ask, p.locale)} {quote.currency}
                  </strong>
                </div>
                <div>
                  <span>Spread</span>
                  <strong>
                    {fmtPrice(Number(quote.ask) - Number(quote.bid), p.locale)}{" "}
                    {quote.currency}
                    {Number(quote.bid) > 0 && Number(quote.ask) > 0
                      ? ` (${fmtWeight(
                          (Number(quote.ask) - Number(quote.bid)) /
                            ((Number(quote.ask) + Number(quote.bid)) / 2),
                          p.locale,
                        )})`
                      : ""}
                  </strong>
                </div>
                <div>
                  <span>Mitte (abgeleitet)</span>
                  <strong>
                    {fmtPrice(
                      (Number(quote.bid) + Number(quote.ask)) / 2,
                      p.locale,
                    )}{" "}
                    {quote.currency}
                  </strong>
                </div>
                <div>
                  <span>Letzter Kurs</span>
                  <strong>
                    {fmtPrice(quote.price, p.locale)} {quote.currency}
                  </strong>
                </div>
                <div>
                  <span>Zeit · Feed</span>
                  <strong>
                    {fmtQuoteTime(quote.time, p.locale, p.zone)} · {quote.feed}
                  </strong>
                </div>
                <small>
                  Vollständiger Zeitstempel:{" "}
                  {fmtDateTime(quote.time, p.locale, p.zone)}. Serverseitig über
                  die Marktroute geladen; eine Preisstufe je Seite
                  (Top-of-Book).
                </small>
              </div>
            ) : (
              <div className="fin-missing">
                <CircleAlert />
                <div>
                  <strong>Kein Top-of-Book-Kurs verfügbar</strong>
                  <p>
                    {data.quoteError ??
                      "Der Marktdienst liefert für dieses Symbol aktuell keinen Geld-/Briefkurs."}
                  </p>
                </div>
              </div>
            )}
          </Panel>

          <div className="fin-two-col">
            <Panel
              title="Markttiefe (Level 2)"
              action={
                depth.available ? (
                  <FinBadge tone={depth.stale ? "warn" : "ok"}>
                    {depth.stale ? "Veraltet" : "Aktuell"}
                    {depth.delayed ? " · verzögert" : ""}
                  </FinBadge>
                ) : (
                  <FinBadge tone={depth.configured ? "danger" : "muted"}>
                    {depth.configured
                      ? "Nicht verfügbar"
                      : "Nicht konfiguriert"}
                  </FinBadge>
                )
              }
            >
              {depth.available ? (
                <>
                  <div className="fin-summary-strip">
                    <FinBadge tone="info">Feed {depth.feed}</FinBadge>
                    <small>
                      Stand {fmtDateTime(depth.time, p.locale, p.zone)}
                      {depth.delayed ? " · verzögert" : " · unverzögert"}
                      {depth.stale
                        ? " · älter als 30 s (als veraltet markiert)"
                        : ""}
                    </small>
                  </div>
                  <div className="fin-depth-grid">
                    <div>
                      <h3 className="fin-depth-title">Brief (Asks)</h3>
                      <table className="fin-table">
                        <thead>
                          <tr>
                            <th>Preis</th>
                            <th>Stück</th>
                          </tr>
                        </thead>
                        <tbody>
                          {depth.asks
                            .slice()
                            .reverse()
                            .map((level) => (
                              <tr key={`ask-${level.price}`}>
                                <td>{fmtPrice(level.price, p.locale)}</td>
                                <td>{fmtQty(level.size, p.locale)}</td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                    <div>
                      <h3 className="fin-depth-title">Geld (Bids)</h3>
                      <table className="fin-table">
                        <thead>
                          <tr>
                            <th>Preis</th>
                            <th>Stück</th>
                          </tr>
                        </thead>
                        <tbody>
                          {depth.bids.map((level) => (
                            <tr key={`bid-${level.price}`}>
                              <td>{fmtPrice(level.price, p.locale)}</td>
                              <td>{fmtQty(level.size, p.locale)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <small className="fin-hint">
                    {depth.bids.length} Geld- und {depth.asks.length}{" "}
                    Briefstufen aus dem konfigurierten L2-Feed. Werte werden
                    unverändert aus der Feed-Antwort übernommen (vertraglich
                    geprüft: sortierte Stufen, keine überkreuzten Kurse).
                  </small>
                </>
              ) : (
                <div className="fin-missing">
                  <CircleAlert />
                  <div>
                    <strong>
                      {depth.configured
                        ? "Markttiefe nicht verfügbar"
                        : "Kein L2-Feed konfiguriert"}
                    </strong>
                    <p>
                      {depth.error ??
                        "Der optionale L2-Feed ist nicht eingerichtet."}{" "}
                      Mehrere Preisstufen werden weder aus Top-of-Book geschätzt
                      noch erfunden.
                    </p>
                    <p>
                      Optionaler fester HTTPS-Feed über FINANCE_L2_FEED_URL
                      (Contract in docs/finance.md: symbol, time, feed, delayed,
                      bids/asks als sortierte Preis-/Stufenlisten; optional
                      Bearer-Token FINANCE_L2_FEED_TOKEN). Für echte Tiefe sind
                      außerdem Datenrechte und Feed-Freigabe nötig (D20/D21).
                    </p>
                    <div className="fin-row">
                      <Button
                        className="fin-small-btn"
                        onClick={() => go("D20")}
                      >
                        Datenanbieter öffnen
                      </Button>
                      <Button
                        className="fin-small-btn"
                        onClick={() => go("D21")}
                      >
                        Datenrouting öffnen
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </Panel>

            <Panel
              title="Time & Sales (Alpaca-Trades)"
              action={
                trades.available ? (
                  <FinBadge tone={trades.delayed ? "warn" : "ok"}>
                    {trades.feed ?? "alpaca"}
                    {trades.delayed ? " · verzögert" : " · unverzögert"}
                  </FinBadge>
                ) : (
                  <FinBadge tone={trades.configured ? "danger" : "muted"}>
                    {trades.configured
                      ? "Nicht verfügbar"
                      : "Nicht konfiguriert"}
                  </FinBadge>
                )
              }
            >
              {trades.available ? (
                trades.trades.length > 0 ? (
                  <>
                    <div className="fin-table-wrap fin-trades-table">
                      <table className="fin-table">
                        <thead>
                          <tr>
                            <th>Zeit</th>
                            <th>Kurs</th>
                            <th>Stück</th>
                            <th>Börse</th>
                            <th>Bedingungen</th>
                          </tr>
                        </thead>
                        <tbody>
                          {trades.trades.map((trade, index) => (
                            <tr key={`${trade.time}-${index}`}>
                              <td>
                                {fmtQuoteTime(trade.time, p.locale, p.zone)}
                              </td>
                              <td>{fmtPrice(trade.price, p.locale)}</td>
                              <td>{fmtQty(trade.size, p.locale)}</td>
                              <td>{trade.exchange ?? "—"}</td>
                              <td>
                                {trade.conditions.length
                                  ? trade.conditions.join(", ")
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <small className="fin-hint">
                      Bis zu 50 tatsächliche Trades, neueste zuerst, direkt vom
                      Alpaca-Marktdatenendpunkt /v2/stocks/{"{symbol}"}/trades
                      (Feed {trades.feed}). Keine simulierten oder aggregierten
                      Trades. Paper-Ausführungen sind keine Markttrades und
                      stehen getrennt im Journal (D10/D14).
                    </small>
                  </>
                ) : (
                  <FinEmpty>
                    Der Alpaca-Trades-Endpunkt antwortet für {data.symbol} ohne
                    Trades im abgefragten Bereich. Es werden keine Trades
                    erfunden.
                  </FinEmpty>
                )
              ) : (
                <div className="fin-missing">
                  <CircleAlert />
                  <div>
                    <strong>
                      {trades.configured
                        ? "Time & Sales nicht verfügbar"
                        : "Alpaca-Marktdaten nicht konfiguriert"}
                    </strong>
                    <p>
                      {trades.error ??
                        "Kein Trade-Feed verfügbar. Die Liste bleibt leer; es werden keine Trades simuliert."}
                    </p>
                    <p>
                      Konfiguration serverseitig: ALPACA_API_KEY,
                      ALPACA_API_SECRET, optional ALPACA_FEED (iex|sip),
                      optional ALPACA_DATA_URL (nur
                      https://data.alpaca.markets). Es werden ausschließlich
                      Marktdaten-Endpunkte aufgerufen, niemals Handels- oder
                      Paper-Endpunkte.
                    </p>
                    <div className="fin-row">
                      <Button
                        className="fin-small-btn"
                        onClick={() => go("D20")}
                      >
                        Datenanbieter öffnen
                      </Button>
                      <Button
                        className="fin-small-btn"
                        onClick={() => go("D10")}
                      >
                        Paper-Journal öffnen
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </Panel>
          </div>

          <small className="fin-hint">
            Datenstand der Antwort:{" "}
            {fmtDateTime(data.generatedAt, p.locale, p.zone)}.{" "}
            {fmtDecimal(depth.bids.length, p.locale, 0, 0)} Geldstufen,{" "}
            {fmtDecimal(trades.trades.length, p.locale, 0, 0)} Trades geladen.
          </small>
        </div>
      )}
    </div>
  );
}
