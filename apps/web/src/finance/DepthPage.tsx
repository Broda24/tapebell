import { openGuide } from "../providerGuide";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { CircleAlert, RefreshCw } from "lucide-react";
import { Button, Field, Panel } from "@tapebell/ui";
import { bars as fetchBars, type FeatureProps, type Series } from "../feature";
import { fin, type DepthResponse, type QuoteBookIssue } from "./api";
import { EChart } from "./charts";
import {
  fmtClock,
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

// Spreads über 5 % gelten bei liquiden US-Aktien als auffällig und werden
// nicht als normaler Spread präsentiert (möglicherweise veraltete Quote).
const MAX_PLAUSIBLE_SPREAD = 0.05;

function parseQuoteNumber(value: unknown): number | null {
  if (typeof value === "number")
    return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function quoteAgeSeconds(
  generatedAt: unknown,
  quoteTime: number | null,
): number | null {
  if (
    typeof generatedAt !== "number" ||
    !Number.isFinite(generatedAt) ||
    quoteTime === null
  )
    return null;
  return Math.max(0, Math.round((generatedAt - quoteTime) / 1000));
}

function dataAgeLabel(seconds: number | null): string {
  if (seconds === null) return "unbekannt";
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60)
    return rest > 0 ? `${minutes} Min. ${rest} s` : `${minutes} Min.`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes > 0
    ? `${hours} Std. ${remainingMinutes} Min.`
    : `${hours} Std.`;
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number")
    return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

// API-Feld spreadPercent ist eine Prozentzahl (z. B. 10,11 für 10,11 %);
// fmtWeight erwartet dagegen einen Bruchteil (0,1011).
function normalizeSpreadFraction(value: number | null): number | null {
  if (value === null) return null;
  return Math.abs(value) / 100;
}

interface FriendlyError {
  title: string;
  text: string;
}

function quoteMissingCopy(raw: string | null | undefined): FriendlyError {
  const error = (raw ?? "").toLowerCase();
  if (/readinternal|marktroute/.test(error))
    return {
      title: "Top-of-Book derzeit nicht verfügbar",
      text: "Die Marktdatenquelle ist derzeit nicht erreichbar. Bitte später erneut versuchen.",
    };
  if (/nicht konfiguriert|not.?configured|konfiguration/.test(error))
    return {
      title: "Marktdaten nicht eingerichtet",
      text: "Für Marktdaten ist derzeit keine Quelle eingerichtet.",
    };
  if (/kein aktueller|kein .*kurs|geld|brief|quote|unavailable/.test(error))
    return {
      title: "Kein Top-of-Book-Kurs verfügbar",
      text: "Für dieses Symbol liegt aktuell kein Geld-/Briefkurs vor. Es werden keine Kurse geschätzt.",
    };
  return {
    title: "Kein Top-of-Book-Kurs verfügbar",
    text: "Der Marktdienst liefert für dieses Symbol aktuell keinen Geld-/Briefkurs.",
  };
}

function depthErrorCopy(
  raw: string | null | undefined,
  configured: boolean,
): FriendlyError {
  const hint =
    "Preisstufen werden weder geschätzt noch erfunden. Für echte Tiefe sind Datenrechte und Freigabe der Quelle nötig.";
  if (!configured)
    return {
      title: "L2-Feed nicht eingerichtet",
      text: `Der optionale L2-Feed ist nicht eingerichtet. ${hint}`,
    };
  const error = (raw ?? "").toLowerCase();
  if (!error)
    return {
      title: "Markttiefe nicht verfügbar",
      text: `Der L2-Feed liefert derzeit keine nutzbaren Daten. ${hint}`,
    };
  if (/finance_l2_feed_url|nicht konfiguriert|nicht eingerichtet|not.?configured/.test(error))
    return {
      title: "L2-Feed nicht eingerichtet",
      text: `Der optionale L2-Feed ist nicht oder nicht gültig eingerichtet. ${hint}`,
    };
  if (/401|403|abgelehnt|berechtigung|unauthorized|forbidden|zugriff/.test(error))
    return {
      title: "Markttiefe nicht verfügbar",
      text: `Der L2-Feed hat den Zugriff abgelehnt (Berechtigung prüfen). ${hint}`,
    };
  if (/429|abruflimit|rate.?limit|zu viele/.test(error))
    return {
      title: "Markttiefe nicht verfügbar",
      text: `Der L2-Feed begrenzt aktuell die Abfragen. Bitte später erneut versuchen. ${hint}`,
    };
  if (/timeout|zeitüberschreitung|netzwerk|nicht erreichbar|verbindung/.test(error))
    return {
      title: "Markttiefe nicht verfügbar",
      text: `Der L2-Feed ist derzeit nicht erreichbar (Zeitüberschreitung oder Netzwerkfehler). ${hint}`,
    };
  if (/http\s*\d+|status/.test(error))
    return {
      title: "Markttiefe nicht verfügbar",
      text: `Der L2-Feed meldet derzeit einen Anbieterfehler. ${hint}`,
    };
  return {
    title: "Markttiefe nicht verfügbar",
    text: `Der L2-Feed liefert derzeit keine nutzbaren Daten. ${hint}`,
  };
}

function tradeErrorCopy(
  raw: string | null | undefined,
  configured: boolean,
): FriendlyError {
  const error = (raw ?? "").toLowerCase();
  if (
    !configured ||
    /nicht konfiguriert|alpaca_api_key|alpaca_api_secret|not.?configured/.test(error)
  )
    return {
      title: "Time & Sales nicht eingerichtet",
      text: "Für Time & Sales ist derzeit keine Marktdatenquelle eingerichtet.",
    };
  if (/keine trade-liste|keine gültigen trades|keine trades/.test(error))
    return {
      title: "Time & Sales nicht verfügbar",
      text: "Für dieses Symbol liefert der Anbieter derzeit keine Trades.",
    };
  if (/401|403|abgelehnt|berechtigung|unauthorized|forbidden|zugriff/.test(error))
    return {
      title: "Time & Sales nicht verfügbar",
      text: "Der Anbieter hat den Trade-Datenabruf abgelehnt (Zugriff verweigert oder Feed nicht berechtigt).",
    };
  if (/429|abruflimit|rate.?limit|zu viele/.test(error))
    return {
      title: "Time & Sales nicht verfügbar",
      text: "Der Anbieter begrenzt aktuell die Trade-Abfragen (Abruflimit erreicht). Bitte später erneut versuchen.",
    };
  if (/timeout|zeitüberschreitung|netzwerk|nicht erreichbar|verbindung/.test(error))
    return {
      title: "Time & Sales nicht verfügbar",
      text: "Der Anbieter ist für Trade-Daten derzeit nicht erreichbar (Zeitüberschreitung oder Netzwerkfehler).",
    };
  if (/http\s*\d+/.test(error))
    return {
      title: "Time & Sales nicht verfügbar",
      text: "Der Anbieter meldet für Trade-Daten derzeit einen Fehler.",
    };
  return {
    title: "Time & Sales nicht verfügbar",
    text: "Für dieses Symbol liefert der Anbieter derzeit keine Trades.",
  };
}

function tradeSourceLabel(source: string | null | undefined): string {
  const value = (source ?? "").trim();
  if (!value) return "Marktdatenanbieter";
  if (value === "alpaca") return "Alpaca-Marktdaten";
  return value;
}

function TechnicalDetails({ value }: { value: string | null | undefined }) {
  const text = (value ?? "").trim();
  if (!text) return null;
  return (
    <details className="fin-tech-details">
      <summary>Technische Details</summary>
      <code>{text}</code>
    </details>
  );
}

export function DepthPage({ p, go, symbol: incomingSymbol }: FeatureProps) {
  const initial: string = (history.state?.filters?.active || incomingSymbol || p.watchlist[0] || "").toUpperCase();
  const [input, setInput] = useState(initial);
  const [active, setActive] = useState(initial);
  const [chartInterval, setChartInterval] = useState<string>(history.state?.filters?.chartInterval ?? "5");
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
          ).then((result) => {
            if (result.symbol !== active) throw new Error("Orderbuch passt nicht zum Symbol.");
            return result;
          })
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
        axisLabel: {
          color: "#a1a3ad",
          fontSize: 10,
          formatter: (value: number) => fmtDecimal(value, p.locale, 2, 2),
        },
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

  const data = !dataState.loading && !dataState.error && dataState.data?.symbol === active
    ? dataState.data : null;
  const quote = data?.quote ?? null;
  const depth = data?.depth ?? null;
  const trades = data?.trades ?? null;

  const bid = quote ? parseQuoteNumber(quote.bid) : null;
  const ask = quote ? parseQuoteNumber(quote.ask) : null;
  const lastPrice = quote ? parseQuoteNumber(quote.price) : null;
  const quoteTime = quote ? parseQuoteNumber(quote.time) : null;
  const quoteCurrency = quote?.currency?.trim() ?? "";
  const quoteFeed = quote?.feed?.trim() || "unbekannt";
  const book = quote?.book ?? null;
  const rawBid = book ? parseQuoteNumber(book.rawBid) : null;
  const rawAsk = book ? parseQuoteNumber(book.rawAsk) : null;
  const bookSpread = book ? parseFiniteNumber(book.spread) : null;
  const bookSpreadPctRaw = book ? parseFiniteNumber(book.spreadPercent) : null;
  const bookSpreadPct = normalizeSpreadFraction(bookSpreadPctRaw);
  const rawMid =
    rawBid !== null && rawAsk !== null ? (rawBid + rawAsk) / 2 : null;
  const rawCrossed = rawBid !== null && rawAsk !== null && rawAsk < rawBid;
  const rawSpread =
    rawBid !== null && rawAsk !== null && !rawCrossed
      ? rawAsk - rawBid
      : null;
  const rawSpreadPct =
    rawSpread !== null && rawMid !== null && rawMid > 0
      ? rawSpread / rawMid
      : null;
  const computedCrossed = bid !== null && ask !== null && ask < bid;
  const computedMid =
    bid !== null && ask !== null ? (bid + ask) / 2 : null;
  const computedSpread =
    bid !== null && ask !== null && !computedCrossed ? ask - bid : null;
  const computedSpreadPct =
    computedSpread !== null && computedMid !== null && computedMid > 0
      ? computedSpread / computedMid
      : null;
  const bookIssueValue = book?.issue ?? null;
  const bookIssue: QuoteBookIssue | null =
    bookIssueValue === "missing" ||
    bookIssueValue === "crossed" ||
    bookIssueValue === "implausible_spread"
      ? bookIssueValue
      : null;
  let quoteIssue: QuoteBookIssue | null = null;
  if (quote) {
    if (bookIssue) quoteIssue = bookIssue;
    else if (bid === null || ask === null) quoteIssue = "missing";
    else if (computedCrossed) quoteIssue = "crossed";
    else if (
      computedSpreadPct !== null &&
      computedSpreadPct > MAX_PLAUSIBLE_SPREAD
    )
      quoteIssue = "implausible_spread";
  }
  const warningSpreadPct =
    quoteIssue === "implausible_spread"
      ? (bookSpreadPct ?? rawSpreadPct ?? computedSpreadPct)
      : computedSpreadPct;
  const spreadSuspect = quoteIssue === "implausible_spread";
  const ageSeconds = quote
    ? quoteAgeSeconds(data?.generatedAt, quoteTime)
    : null;
  const quoteWarnings: string[] = [];
  if (quote) {
    if (quoteIssue === "missing")
      quoteWarnings.push(
        "Geld- oder Briefkurs fehlt – der Spread ist nicht verfügbar.",
      );
    else if (quoteIssue === "crossed")
      quoteWarnings.push(
        "Gekreuzter Kurs (Brief unter Geld) – Quote ist unplausibel oder veraltet.",
      );
    else if (quoteIssue === "implausible_spread") {
      const pct =
        warningSpreadPct !== null
          ? ` (${fmtWeight(warningSpreadPct, p.locale)})`
          : "";
      quoteWarnings.push(
        `Spread auffällig / Quote unplausibel${pct}: Quote möglicherweise veraltet – nicht als normalen Spread verwenden.`,
      );
    }
    if (lastPrice === null)
      quoteWarnings.push("Letzter Kurs nicht verfügbar.");
  }
  const hasQuoteData =
    quote !== null && (lastPrice !== null || bid !== null || ask !== null);
  const quoteMissing = quoteMissingCopy(data?.quoteError);
  const depthMissing = depth
    ? depthErrorCopy(depth.error, depth.configured)
    : null;
  const tradeMissing = trades
    ? tradeErrorCopy(trades.error, trades.configured)
    : null;
  const tradeSource = tradeSourceLabel(trades?.source);
  const tradeFeedLabel = trades?.feed ? ` (${trades.feed})` : "";

  return (
    <div className="fin fin-depth-page">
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
          Zur Orderprüfung · {valid ? active : "—"}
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
              {!data ? null : hasQuoteData ? (
                <div className="fin-quote-strip fin-topbook-grid">
                  <div>
                    <span>Geld</span>
                    <strong className={bid === null ? "fin-quote-missing" : undefined}>
                      {bid === null
                        ? "nicht verfügbar"
                        : `${fmtPrice(bid, p.locale)} ${quoteCurrency}`.trim()}
                    </strong>
                  </div>
                  <div>
                    <span>Brief</span>
                    <strong className={ask === null ? "fin-quote-missing" : undefined}>
                      {ask === null
                        ? "nicht verfügbar"
                        : `${fmtPrice(ask, p.locale)} ${quoteCurrency}`.trim()}
                    </strong>
                  </div>
                  <div>
                    <span>Spread</span>
                    <strong
                      className={
                        computedSpread === null || spreadSuspect
                          ? "fin-quote-warn"
                          : undefined
                      }
                    >
                      {quoteIssue === "implausible_spread" &&
                        "Spread auffällig"}
                      {quoteIssue !== "implausible_spread" &&
                        computedSpread === null &&
                        "nicht verfügbar"}
                      {quoteIssue === null &&
                        computedSpread !== null &&
                        computedSpreadPct !== null && (
                          <>
                            {fmtPrice(computedSpread, p.locale)}{" "}
                            {quoteCurrency} (
                            {fmtWeight(computedSpreadPct, p.locale)})
                          </>
                        )}
                    </strong>
                    {quoteIssue === "implausible_spread" && (
                      <small className="fin-quote-cell-note">
                        {computedSpread !== null &&
                        computedSpreadPct !== null
                          ? `rechnerisch ${fmtPrice(computedSpread, p.locale)} ${quoteCurrency} (${fmtWeight(computedSpreadPct, p.locale)}) · Quote ggf. veraltet`
                          : warningSpreadPct !== null
                            ? `Spread ${fmtWeight(warningSpreadPct, p.locale)} · Quote unplausibel oder veraltet`
                            : "Quote unplausibel oder veraltet"}
                      </small>
                    )}
                    {quoteIssue === "crossed" && (
                      <small className="fin-quote-cell-note">
                        Brief &lt; Geld (gekreuzt)
                      </small>
                    )}
                  </div>
                  <div>
                    <span>Letzter</span>
                    <strong
                      className={
                        lastPrice === null ? "fin-quote-missing" : undefined
                      }
                    >
                      {lastPrice === null
                        ? "nicht verfügbar"
                        : `${fmtPrice(lastPrice, p.locale)} ${quoteCurrency}`.trim()}
                    </strong>
                  </div>
                  <div className="fin-quote-wide">
                    <span>Zeit · Feed</span>
                    <strong>
                      {quoteTime !== null
                        ? fmtQuoteTime(quoteTime, p.locale, p.zone)
                        : "nicht verfügbar"}{" "}
                      · {quoteFeed}
                    </strong>
                  </div>
                  {quoteWarnings.length > 0 && (
                    <FinNotice tone="warn">
                      {quoteWarnings.map((warning) => (
                        <span key={warning}>{warning}</span>
                      ))}
                    </FinNotice>
                  )}
                  <small className="fin-quote-meta">
                    Vollständiger Zeitstempel:{" "}
                    {quoteTime !== null
                      ? fmtClock(quoteTime, p.locale, p.zone)
                      : "nicht verfügbar"}{" "}
                    · Datenalter: {dataAgeLabel(ageSeconds)} · Top-of-Book (eine
                    Preisstufe je Seite).
                  </small>
                  {book && quoteIssue && (
                    <details className="fin-tech-details">
                      <summary>Technische Details zur Quote</summary>
                      <code>
                        issue={book.issue ?? "—"} · rawBid=
                        {book.rawBid ?? "—"} · rawAsk={book.rawAsk ?? "—"} ·
                        spread={bookSpread ?? "—"} · spreadPercent=
                        {bookSpreadPctRaw ?? "—"}
                      </code>
                    </details>
                  )}
                </div>
              ) : (
                <div className="fin-missing fin-missing-compact">
                  <CircleAlert />
                  <div>
                    <strong>{quoteMissing.title}</strong>
                    <p>{quoteMissing.text}</p>
                    <TechnicalDetails value={data?.quoteError} />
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
                        : "Nicht eingerichtet"}
                    </FinBadge>
                  )
                ) : undefined
              }
            >
              {!data ? null : !depth ? (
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
                      Stand {fmtClock(depth.time, p.locale, p.zone)}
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
                      {depthMissing?.title ?? "Markttiefe nicht verfügbar"}
                    </strong>
                    <p>
                      {depthMissing?.text ??
                        "Der optionale L2-Feed ist nicht eingerichtet. Preisstufen werden weder geschätzt noch erfunden."}
                    </p>
                    <TechnicalDetails value={depth.error} />
                    <div className="fin-row">
                      <Button
                        className="fin-small-btn"
                        onClick={() => openGuide(go, "finance-l2", "Orderbuch", {active, chartInterval})}
                      >
                        Level 2: Anleitung zur Serverkonfiguration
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
                        : "Nicht eingerichtet"}
                    </FinBadge>
                  )
                ) : undefined
              }
            >
              {!data ? null : !trades ? (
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
                    <p>
                      Für {data.symbol} wurden keine Trades geliefert. Es werden
                      keine Trades erfunden.
                    </p>
                    <small className="fin-hint">
                      Quelle: {tradeSource}
                      {tradeFeedLabel}.
                    </small>
                  </FinEmpty>
                )
              ) : (
                <div className="fin-missing">
                  <CircleAlert />
                  <div>
                    <strong>
                      {tradeMissing?.title ?? "Time & Sales nicht verfügbar"}
                    </strong>
                    <p>
                      {tradeMissing?.text ??
                        "Für dieses Symbol liefert der Anbieter derzeit keine Trades."}
                    </p>
                    <p className="fin-hint">
                      Quelle: {tradeSource}
                      {tradeFeedLabel}. Es werden keine Trades erfunden oder
                      simuliert.
                    </p>
                    <TechnicalDetails value={trades.error} />
                    <div className="fin-row">
                      <Button
                        className="fin-small-btn"
                        onClick={() => openGuide(go, "alpaca", "Orderbuch", {active, chartInterval})}
                      >
                        Time &amp; Sales: Alpaca-Zugang und Feed prüfen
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
          Datenstand: {fmtClock(data.generatedAt, p.locale, p.zone)} ·{" "}
          {fmtDecimal(depth.bids.length, p.locale, 0, 0)} Geldstufen ·{" "}
          {fmtDecimal(trades.trades.length, p.locale, 0, 0)} Trades geladen.
        </small>
      )}
    </div>
  );
}
