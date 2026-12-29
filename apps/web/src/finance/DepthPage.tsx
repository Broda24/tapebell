import { useEffect, useMemo, useState, type FormEvent } from "react";
import { CircleAlert, RefreshCw } from "lucide-react";
import { Button, Field, Panel } from "@tapebell/ui";
import { bars as fetchBars, type FeatureProps, type Series } from "../feature";
import { fin, type DepthResponse } from "./api";
import { EChart } from "./charts";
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

const CHART_INTERVALS = ["1", "5", "15", "60", "D"] as const;

export function DepthPage({ p, go, symbol: incomingSymbol }: FeatureProps) {
  const initial = (incomingSymbol || p.watchlist[0] || "").toUpperCase();
  const [input, setInput] = useState(initial);
  const [active, setActive] = useState(initial);
  const [chartInterval, setChartInterval] = useState("5");
  const [series, setSeries] = useState<Series | null>(null);
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError] = useState("");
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

  useEffect(() => {
    if (!valid) {
      setSeries(null);
      setChartError("");
      setChartLoading(false);
      return;
    }
    const controller = new AbortController();
    setChartLoading(true);
    setChartError("");
    fetchBars(active, chartInterval, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setSeries(result);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setSeries(null);
        setChartError(
          cause instanceof Error
            ? cause.message
            : "Chartdaten nicht verfügbar.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setChartLoading(false);
      });
    return () => controller.abort();
  }, [active, chartInterval, valid]);

  const chartOption = useMemo(() => {
    const points = series?.bars ?? [];
    if (!points.length) return null;
    const intraday = chartInterval !== "D";
    const labels = points.map((bar) =>
      new Intl.DateTimeFormat(p.locale, {
        timeZone: p.zone,
        day: "2-digit",
        month: "2-digit",
        ...(intraday
          ? { hour: "2-digit", minute: "2-digit" }
          : { year: "2-digit" }),
      }).format(new Date(bar.time)),
    );
    return {
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 58, right: 14, top: 14, bottom: 28 },
      tooltip: {
        trigger: "axis",
        backgroundColor: "#1c1d20",
        borderColor: "#34353b",
        textStyle: { color: "#f0f1f4", fontSize: 12 },
      },
      xAxis: {
        type: "category",
        data: labels,
        boundaryGap: true,
        axisLabel: { color: "#a1a3ad", fontSize: 10, hideOverlap: true },
        axisLine: { lineStyle: { color: "#2a2b30" } },
      },
      yAxis: {
        scale: true,
        axisLabel: { color: "#a1a3ad", fontSize: 10 },
        splitLine: { lineStyle: { color: "#2a2b30" } },
      },
      series: [
        {
          type: "candlestick",
          name: `${active} ${chartInterval}`,
          data: points.map((bar) => [bar.open, bar.close, bar.low, bar.high]),
          itemStyle: {
            color: "#65dabc",
            color0: "#ff909c",
            borderColor: "#65dabc",
            borderColor0: "#ff909c",
          },
        },
      ],
    };
  }, [active, chartInterval, p.locale, p.zone, series]);

  const data = dataState.data ?? null;
  const quote = data?.quote ?? null;
  const depth = data?.depth ?? null;
  const trades = data?.trades ?? null;

  return (
    <div className="fin">
      <FinPageHead
        title="Orderbuch"
        subtitle="Chart, Top-of-Book, Markttiefe und Time & Sales aus echten Marktdaten. Fehlende Quellen werden ausgewiesen; es werden keine Stufen oder Trades erfunden."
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
          Order prüfen · {valid ? active : "—"}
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
          Symbol wird an die Orderprüfung übergeben. Nur Marktdaten, kein
          Handel.
        </small>
      </div>

      {!valid && (
        <FinNotice tone="warn">
          Bitte ein gültiges Symbol eingeben, um Chart, Orderbuch und Time &
          Sales zu laden.
        </FinNotice>
      )}
      {valid && dataState.error && (
        <FinErrorBox message={dataState.error} retry={dataState.reload} />
      )}
      {valid && dataState.loading && !data && (
        <FinLoading label="Orderbuch, Tiefe und Time & Sales werden geladen …" />
      )}

      {valid && (
        <div className="fin-depth-layout">
          <div className="fin-stack">
            <Panel
              title={`Chart · ${active}`}
              action={
                <div className="fin-row fin-wrap">
                  {quote &&
                    (quote.delayed ? (
                      <FinBadge tone="warn">Verzögert</FinBadge>
                    ) : (
                      <FinBadge tone="ok">Unverzögert</FinBadge>
                    ))}
                  <select
                    className="fin-inline-select"
                    value={chartInterval}
                    onChange={(e) => setChartInterval(e.target.value)}
                    aria-label="Chart-Intervall"
                  >
                    {CHART_INTERVALS.map((item) => (
                      <option key={item} value={item}>
                        {item === "D" ? "1 Tag" : `${item} Min`}
                      </option>
                    ))}
                  </select>
                </div>
              }
            >
              {quote ? (
                <div className="fin-quote-strip">
                  <div>
                    <span>Geld</span>
                    <strong>
                      {fmtPrice(quote.bid, p.locale)} {quote.currency}
                    </strong>
                  </div>
                  <div>
                    <span>Brief</span>
                    <strong>
                      {fmtPrice(quote.ask, p.locale)} {quote.currency}
                    </strong>
                  </div>
                  <div>
                    <span>Spread</span>
                    <strong>
                      {fmtPrice(
                        Number(quote.ask) - Number(quote.bid),
                        p.locale,
                      )}{" "}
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
                    <span>Letzter</span>
                    <strong>
                      {fmtPrice(quote.price, p.locale)} {quote.currency}
                    </strong>
                  </div>
                  <div>
                    <span>Zeit · Feed</span>
                    <strong>
                      {fmtQuoteTime(quote.time, p.locale, p.zone)} ·{" "}
                      {quote.feed}
                    </strong>
                  </div>
                  <small>
                    Vollständiger Zeitstempel:{" "}
                    {fmtDateTime(quote.time, p.locale, p.zone)} · Top-of-Book
                    (eine Preisstufe je Seite).
                  </small>
                </div>
              ) : (
                <div className="fin-missing fin-missing-compact">
                  <CircleAlert />
                  <div>
                    <strong>Kein Top-of-Book-Kurs verfügbar</strong>
                    <p>
                      {data?.quoteError ??
                        "Der Marktdienst liefert für dieses Symbol aktuell keinen Geld-/Briefkurs."}
                    </p>
                  </div>
                </div>
              )}
              <div className="fin-depth-chart-body">
                {chartLoading && !series && (
                  <p className="fin-status">Chartdaten werden geladen …</p>
                )}
                {chartError && (
                  <div className="fin-alert" role="alert">
                    <span>Chartdaten nicht verfügbar: {chartError}</span>
                  </div>
                )}
                {!chartLoading && !chartError && chartOption && (
                  <>
                    <EChart
                      option={chartOption}
                      height={342}
                      label={`Kerzenchart ${active} ${chartInterval}`}
                    />
                    <small className="fin-hint">
                      {series?.bars.length ?? 0} Bars · {series?.feed ?? "—"} ·{" "}
                      {series?.currency ?? "—"} ·{" "}
                      {series?.delayed
                        ? "verzögert"
                        : "nicht als verzögert markiert"}
                    </small>
                  </>
                )}
                {!chartLoading &&
                  !chartError &&
                  !chartOption &&
                  series &&
                  series.bars.length === 0 && (
                    <FinEmpty>
                      Für {active} liefert der Marktdienst im gewählten
                      Intervall keine Bars.
                    </FinEmpty>
                  )}
              </div>
            </Panel>
          </div>

          <div className="fin-stack">
            <Panel
              title="Markttiefe (Level 2)"
              action={
                depth ? (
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
                ) : undefined
              }
            >
              {!data ? (
                <p className="fin-note">Wird mit dem Orderbuch geladen.</p>
              ) : !depth ? (
                <div className="fin-missing fin-missing-compact">
                  <CircleAlert />
                  <div>
                    <strong>Markttiefe nicht verfügbar</strong>
                    <p>Der Marktdienst lieferte keine Tiefe.</p>
                  </div>
                </div>
              ) : depth.available ? (
                <>
                  <div className="fin-summary-strip">
                    <FinBadge tone="info">Feed {depth.feed}</FinBadge>
                    <small>
                      Stand {fmtDateTime(depth.time, p.locale, p.zone)}
                      {depth.delayed ? " · verzögert" : " · unverzögert"}
                      {depth.stale ? " · älter als 30 s" : ""}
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
                    Briefstufen aus dem L2-Feed, unverändert übernommen.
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
                      {(depth.configured && depth.error) ||
                        "Der optionale L2-Feed ist nicht eingerichtet."}{" "}
                      Preisstufen werden weder geschätzt noch erfunden. Für
                      echte Tiefe sind Datenrechte und Freigabe der Quelle
                      nötig.
                    </p>
                    <div className="fin-row">
                      <Button
                        className="fin-small-btn"
                        onClick={() => go("D20")}
                      >
                        Datenquellen öffnen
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
              title="Time & Sales"
              action={
                data?.trades ? (
                  data.trades.available ? (
                    <FinBadge tone={data.trades.delayed ? "warn" : "ok"}>
                      {data.trades.feed ?? "alpaca"}
                      {data.trades.delayed ? " · verzögert" : " · unverzögert"}
                    </FinBadge>
                  ) : (
                    <FinBadge
                      tone={data.trades.configured ? "danger" : "muted"}
                    >
                      {data.trades.configured
                        ? "Nicht verfügbar"
                        : "Nicht konfiguriert"}
                    </FinBadge>
                  )
                ) : undefined
              }
            >
              {!data ? (
                <p className="fin-note">Wird mit dem Orderbuch geladen.</p>
              ) : !trades ? (
                <div className="fin-missing fin-missing-compact">
                  <CircleAlert />
                  <div>
                    <strong>Time & Sales nicht verfügbar</strong>
                    <p>Der Marktdienst lieferte keine Trade-Daten.</p>
                  </div>
                </div>
              ) : trades.available ? (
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
                      Bis zu 50 tatsächliche Trades, neueste zuerst (Quelle{" "}
                      {trades.feed}). Keine simulierten Trades.
                    </small>
                  </>
                ) : (
                  <FinEmpty>
                    Für {data.symbol} wurden keine Trades geliefert. Es werden
                    keine Trades erfunden.
                  </FinEmpty>
                )
              ) : (
                <div className="fin-missing">
                  <CircleAlert />
                  <div>
                    <strong>
                      {trades.configured
                        ? "Time & Sales nicht verfügbar"
                        : "Marktdaten nicht konfiguriert"}
                    </strong>
                    <p>
                      {(trades.configured && trades.error) ||
                        "Keine Trade-Daten verfügbar; es werden keine Trades simuliert."}
                    </p>
                    <div className="fin-row">
                      <Button
                        className="fin-small-btn"
                        onClick={() => go("D20")}
                      >
                        Datenquellen öffnen
                      </Button>
                      <Button
                        className="fin-small-btn"
                        onClick={() => go("D10")}
                      >
                        Orders öffnen
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </Panel>
          </div>
        </div>
      )}

      {valid && data && depth && trades && (
        <small className="fin-hint">
          Datenstand: {fmtDateTime(data.generatedAt, p.locale, p.zone)} ·{" "}
          {fmtDecimal(depth.bids.length, p.locale, 0, 0)} Geldstufen ·{" "}
          {fmtDecimal(trades.trades.length, p.locale, 0, 0)} Trades geladen.
        </small>
      )}
    </div>
  );
}
