import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Decimal } from "decimal.js";
import type { EChartsCoreOption } from "echarts/core";
import { Calculator, CircleAlert, RefreshCw, Save, Trash2 } from "lucide-react";
import { Button, Field, Panel } from "@tapebell/ui";
import type { FeatureProps } from "../feature";
import {
  FinError,
  fin,
  loadQuote,
  type FxRate,
  type PortfolioDetail,
  type PortfolioSummary,
  type Quote,
  type RiskResult,
  type ValuationResult,
} from "./api";
import { EChart, chartPalette } from "./charts";
import {
  fmtBookedDay,
  fmtClock,
  fmtDateTime,
  fmtDecimal,
  fmtMoney,
  fmtPctValue,
  fmtPrice,
  fmtQty,
  fmtSignedMoney,
  fmtWeight,
  parseLocalDate,
  parseLocalDecimal,
} from "./format";
import { useLoad } from "./hooks";
import {
  FinBadge,
  FinEmpty,
  FinError as FinErrorBox,
  FinLoading,
  FinNotice,
  FinPageHead,
  FinTabs,
} from "./ui";

const currencies = ["EUR", "USD", "CHF", "GBP"];

interface BaseData {
  portfolios: PortfolioSummary[];
  details: PortfolioDetail[];
}

function netSymbolsFrom(details: PortfolioDetail[]): string[] {
  const net = new Map<string, Decimal>();
  for (const detail of details) {
    for (const booking of detail.bookings) {
      if (booking.kind !== "buy" && booking.kind !== "sell") continue;
      const symbol = booking.instrument;
      if (!symbol) continue;
      const qty = new Decimal(booking.quantity ?? "0");
      net.set(
        symbol,
        (net.get(symbol) ?? new Decimal(0)).plus(
          booking.kind === "buy" ? qty : qty.negated(),
        ),
      );
    }
  }
  return [...net.entries()]
    .filter(([, qty]) => qty.gt(0))
    .map(([symbol]) => symbol)
    .sort();
}

export function RiskPage({ p, go }: FeatureProps) {
  const baseState = useLoad<BaseData>(async (signal) => {
    const list = await fin<{ portfolios: PortfolioSummary[] }>(
      "portfolios",
      undefined,
      signal,
    );
    const details = await Promise.all(
      list.portfolios.map((item) =>
        fin<PortfolioDetail>(
          `portfolios/${encodeURIComponent(item.id)}`,
          undefined,
          signal,
        ),
      ),
    );
    return { portfolios: list.portfolios, details };
  }, []);
  const fxState = useLoad(
    (signal) => fin<{ rates: FxRate[] }>("fx", undefined, signal),
    [],
  );
  const base = baseState.data;
  const portfolios = base?.portfolios ?? [];
  const allIds = portfolios.map((item) => item.id);
  const allIdsKey = allIds.join(",");

  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);
  const [baseCurrency, setBaseCurrency] = useState<string>(
    currencies.includes(p.currency) ? p.currency : "EUR",
  );
  const effectiveIds = useMemo(() => {
    if (selectedIds === null) return allIds;
    return selectedIds.filter((id) => allIds.includes(id));
  }, [selectedIds, allIds]);
  const selectionKey = effectiveIds.join(",");

  const selectedDetails = useMemo(
    () =>
      base
        ? base.details.filter((detail) =>
            effectiveIds.includes(detail.portfolio.id),
          )
        : [],
    [base, effectiveIds],
  );
  const symbols = useMemo(
    () => netSymbolsFrom(selectedDetails),
    [selectedDetails],
  );
  const allSymbols = useMemo(
    () => (base ? netSymbolsFrom(base.details) : []),
    [base],
  );
  const availableCurrencies = useMemo(() => {
    const set = new Set<string>([baseCurrency, p.currency]);
    for (const detail of selectedDetails) {
      set.add(detail.portfolio.currency);
      for (const booking of detail.bookings) set.add(booking.currency);
    }
    return [...set].sort();
  }, [selectedDetails, baseCurrency, p.currency]);

  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [quoteIssues, setQuoteIssues] = useState<string[]>([]);
  const [loadingQuotes, setLoadingQuotes] = useState(false);
  const [risk, setRisk] = useState<RiskResult | null>(null);
  const [computing, setComputing] = useState(false);
  const [riskError, setRiskError] = useState("");

  const [riskTab, setRiskTab] = useState<"overview" | "positions" | "data">(
    "overview",
  );
  const [marketShock, setMarketShock] = useState("0");
  const [currencyShocks, setCurrencyShocks] = useState<Record<string, string>>(
    {},
  );

  const [valuation, setValuation] = useState<ValuationResult | null>(null);
  const [valuationError, setValuationError] = useState("");
  const [savingValuation, setSavingValuation] = useState(false);

  const [fxBase, setFxBase] = useState("USD");
  const [fxQuote, setFxQuote] = useState<string>(
    currencies.includes(p.currency) ? p.currency : "EUR",
  );
  const [fxRate, setFxRate] = useState("");
  const [fxDate, setFxDate] = useState(() =>
    fmtBookedDay(new Date().toISOString().slice(0, 10), p.locale),
  );
  const [fxBusy, setFxBusy] = useState(false);
  const [fxError, setFxError] = useState("");
  const [fxNotice, setFxNotice] = useState("");

  useEffect(() => {
    setSelectedIds(null);
  }, [allIdsKey]);

  useEffect(() => {
    setRisk(null);
    setRiskError("");
    setQuotes([]);
    setQuoteIssues([]);
    setValuation(null);
    setValuationError("");
  }, [baseCurrency, selectionKey]);

  useEffect(() => {
    setFxQuote(baseCurrency);
  }, [baseCurrency]);

  function togglePortfolio(id: string, checked: boolean) {
    const current = effectiveIds;
    const next = checked
      ? [...new Set([...current, id])]
      : current.filter((value) => value !== id);
    setSelectedIds(next);
  }

  async function computeRisk(quotesToUse: Quote[]) {
    if (!effectiveIds.length) {
      setRiskError("Mindestens ein Depot auswählen.");
      return;
    }
    const marketText = parseLocalDecimal(marketShock.trim() || "0", "price");
    if (marketText === null) {
      setRiskError("Marktschock ist keine gültige Dezimalzahl (z. B. -10).");
      return;
    }
    const shockPayload: Record<string, string> = {};
    for (const currency of availableCurrencies) {
      const raw = (currencyShocks[currency] ?? "").trim();
      if (!raw) continue;
      const parsed = parseLocalDecimal(raw, "price");
      if (parsed === null) {
        setRiskError(
          `Währungsschock ${currency} ist keine gültige Dezimalzahl (z. B. -5).`,
        );
        return;
      }
      shockPayload[currency] = parsed;
    }
    setComputing(true);
    setRiskError("");
    try {
      const result = await fin<RiskResult>("risk", {
        baseCurrency,
        portfolioIds: effectiveIds,
        quotes: quotesToUse,
        shocks: { marketPct: marketText, currencies: shockPayload },
      });
      setRisk(result);
    } catch (cause) {
      setRiskError(
        cause instanceof Error
          ? cause.message
          : "Risikoberechnung fehlgeschlagen.",
      );
    } finally {
      setComputing(false);
    }
  }

  async function loadQuotesAndCompute() {
    if (!effectiveIds.length) {
      setRiskError("Mindestens ein Depot auswählen.");
      return;
    }
    setLoadingQuotes(true);
    setRiskError("");
    setRisk(null);
    setQuoteIssues([]);
    setValuation(null);
    setValuationError("");
    const loaded: Quote[] = [];
    const issues: string[] = [];
    for (const symbol of symbols) {
      try {
        loaded.push(await loadQuote(symbol));
      } catch (cause) {
        issues.push(
          `${symbol}: ${cause instanceof Error ? cause.message : "Kurs nicht verfügbar"}`,
        );
      }
    }
    setQuotes(loaded);
    setQuoteIssues(issues);
    setLoadingQuotes(false);
    await computeRisk(loaded);
  }

  async function saveValuation() {
    setSavingValuation(true);
    setValuationError("");
    setValuation(null);
    setQuoteIssues([]);
    try {
      const loaded = new Map<string, Quote>();
      for (const quote of quotes) loaded.set(quote.symbol, quote);
      const issues: string[] = [];
      for (const symbol of allSymbols) {
        if (loaded.has(symbol)) continue;
        try {
          loaded.set(symbol, await loadQuote(symbol));
        } catch (cause) {
          issues.push(
            `${symbol}: ${cause instanceof Error ? cause.message : "Kurs nicht verfügbar"}`,
          );
        }
      }
      if (issues.length) setQuoteIssues(issues);
      const result = await fin<ValuationResult>("valuation", {
        baseCurrency,
        quotes: [...loaded.values()],
      });
      setValuation(result);
    } catch (cause) {
      if (cause instanceof FinError) {
        const details = cause.details as { missing?: unknown } | undefined;
        const missingList = Array.isArray(details?.missing)
          ? details.missing.filter(
              (item): item is string => typeof item === "string",
            )
          : [];
        setValuationError(
          `${cause.message}${missingList.length ? ` Fehlt: ${missingList.join(" ")}` : ""}`,
        );
      } else {
        setValuationError(
          cause instanceof Error ? cause.message : "Bewertung fehlgeschlagen.",
        );
      }
    } finally {
      setSavingValuation(false);
    }
  }

  async function submitFx(event: FormEvent) {
    event.preventDefault();
    setFxError("");
    setFxNotice("");
    const rate = parseLocalDecimal(fxRate, "price");
    if (rate === null || rate.startsWith("-") || rate === "0") {
      setFxError("FX-Kurs muss eine positive Dezimalzahl sein.");
      return;
    }
    const asOf = parseLocalDate(fxDate, p.locale);
    if (!asOf) {
      setFxError("FX-Datum ist ungültig (z. B. 28.12.2026).");
      return;
    }
    if (fxBase === fxQuote) {
      setFxError("Basis- und Zielwährung müssen verschieden sein.");
      return;
    }
    setFxBusy(true);
    try {
      await fin("fx", { base: fxBase, quote: fxQuote, rate, asOf });
      setFxRate("");
      setFxNotice(
        `FX-Kurs ${fxBase}→${fxQuote} vom ${fmtBookedDay(asOf, p.locale)} gespeichert (manuell).`,
      );
      fxState.reload();
      if (risk) void computeRisk(quotes);
    } catch (cause) {
      setFxError(
        cause instanceof Error
          ? cause.message
          : "FX-Kurs konnte nicht gespeichert werden.",
      );
    } finally {
      setFxBusy(false);
    }
  }

  async function removeFx(rate: FxRate) {
    if (
      !confirm(
        `FX-Kurs ${rate.base}→${rate.quote} vom ${fmtBookedDay(rate.asOf, p.locale)} löschen?`,
      )
    )
      return;
    setFxError("");
    setFxNotice("");
    try {
      await fin("fx/remove", {
        base: rate.base,
        quote: rate.quote,
        asOf: rate.asOf,
      });
      setFxNotice(
        `FX-Kurs ${rate.base}→${rate.quote} vom ${fmtBookedDay(rate.asOf, p.locale)} gelöscht.`,
      );
      fxState.reload();
      if (risk) void computeRisk(quotes);
    } catch (cause) {
      setFxError(
        cause instanceof Error
          ? cause.message
          : "FX-Kurs konnte nicht gelöscht werden.",
      );
    }
  }

  async function recompute() {
    if (!quotes.length && symbols.length > 0) {
      await loadQuotesAndCompute();
      return;
    }
    await computeRisk(quotes);
  }

  const analytics = risk?.analytics ?? null;

  const allocationOption = useMemo<EChartsCoreOption | null>(() => {
    if (!analytics?.weights?.length) return null;
    return {
      color: chartPalette,
      backgroundColor: "transparent",
      tooltip: {
        trigger: "item",
        backgroundColor: "#1c1d20",
        borderColor: "#34353b",
        textStyle: { color: "#f0f1f4", fontSize: 12 },
      },
      legend: {
        bottom: 0,
        textStyle: { color: "#a1a3ad", fontSize: 11 },
      },
      series: [
        {
          type: "pie",
          radius: ["42%", "68%"],
          center: ["50%", "45%"],
          data: analytics.weights.map((entry) => ({
            name: entry.label,
            value: Number(entry.valueBase),
          })),
          label: { color: "#f0f1f4", fontSize: 11 },
          itemStyle: { borderColor: "#151619", borderWidth: 1 },
        },
      ],
    };
  }, [analytics]);

  const currencyOption = useMemo<EChartsCoreOption | null>(() => {
    if (!analytics) return null;
    const rows = analytics.fxExposure.filter(
      (
        row,
      ): row is {
        currency: string;
        valueBase: string;
        weight: string | null;
      } => row.valueBase !== null,
    );
    if (!rows.length) return null;
    return {
      color: chartPalette,
      backgroundColor: "transparent",
      grid: { left: 70, right: 16, top: 16, bottom: 28 },
      tooltip: {
        trigger: "axis",
        backgroundColor: "#1c1d20",
        borderColor: "#34353b",
        textStyle: { color: "#f0f1f4", fontSize: 12 },
      },
      xAxis: {
        type: "category",
        data: rows.map((row) => row.currency),
        axisLabel: { color: "#a1a3ad", fontSize: 11 },
        axisLine: { lineStyle: { color: "#2a2b30" } },
      },
      yAxis: {
        type: "value",
        axisLabel: { color: "#a1a3ad", fontSize: 10 },
        splitLine: { lineStyle: { color: "#2a2b30" } },
      },
      series: [
        {
          type: "bar",
          name: `Wert in ${analytics.baseCurrency}`,
          barMaxWidth: 36,
          data: rows.map((row) => ({
            value: Number(row.valueBase),
            itemStyle: {
              color:
                row.currency === analytics.baseCurrency ? "#86acff" : "#65dabc",
              borderRadius: [3, 3, 0, 0],
            },
          })),
        },
      ],
    };
  }, [analytics]);

  const stressOption = useMemo<EChartsCoreOption | null>(() => {
    const stress = analytics?.stress;
    if (!stress) return null;
    const rows = [
      ...stress.positions.map((row) => ({
        name: row.symbol,
        value: Number(row.deltaBase),
      })),
      ...stress.cash.map((row) => ({
        name: `${row.currency} (Cash)`,
        value: Number(row.deltaBase),
      })),
    ];
    if (!rows.length) return null;
    return {
      backgroundColor: "transparent",
      grid: { left: 70, right: 16, top: 16, bottom: 30 },
      tooltip: {
        trigger: "axis",
        backgroundColor: "#1c1d20",
        borderColor: "#34353b",
        textStyle: { color: "#f0f1f4", fontSize: 12 },
      },
      xAxis: {
        type: "category",
        data: rows.map((row) => row.name),
        axisLabel: { color: "#a1a3ad", fontSize: 11, hideOverlap: true },
        axisLine: { lineStyle: { color: "#2a2b30" } },
      },
      yAxis: {
        type: "value",
        axisLabel: { color: "#a1a3ad", fontSize: 10 },
        splitLine: { lineStyle: { color: "#2a2b30" } },
      },
      series: [
        {
          type: "bar",
          name: `Delta in ${analytics?.baseCurrency ?? ""}`,
          barMaxWidth: 36,
          data: rows.map((row) => ({
            value: row.value,
            itemStyle: {
              color: row.value >= 0 ? "#65dabc" : "#ff909c",
              borderRadius: [3, 3, 0, 0],
            },
          })),
        },
      ],
    };
  }, [analytics]);

  const totalPortfolios = portfolios.length;
  const hasBookings = (base?.details ?? []).some(
    (detail) => detail.bookings.length > 0,
  );

  return (
    <div className="fin">
      <FinPageHead
        title="Risiko & Konzentration"
        subtitle="Mehrwährungsdepots mit echten Kursen und manuell gepflegten FX-Kursen. Fehlende Daten bleiben sichtbar; es werden keine Kennzahlen oder Limits erfunden."
      >
        <Button
          onClick={() => {
            baseState.reload();
            fxState.reload();
          }}
          disabled={baseState.loading || fxState.loading}
        >
          <RefreshCw />
          Depots & FX neu laden
        </Button>
        <Button onClick={() => go("D13")}>Portfolio</Button>
      </FinPageHead>

      {baseState.error && (
        <FinErrorBox message={baseState.error} retry={baseState.reload} />
      )}
      {baseState.loading && !base && (
        <FinLoading label="Depots und Buchungen werden geladen …" />
      )}

      {base && totalPortfolios === 0 && (
        <FinEmpty title="Noch kein manuelles Depot">
          <p>
            Risiko und Konzentration werden nur aus manuellen Buchungen
            berechnet. Lege im Portfolio ein Depot an und erfasse Buchungen oder
            importiere eine CSV-Datei; Paper- und Replay-Konten sind getrennt.
          </p>
          <Button className="primary" onClick={() => go("D13")}>
            Depot im Portfolio anlegen
          </Button>
        </FinEmpty>
      )}

      {base && totalPortfolios > 0 && !hasBookings && (
        <FinNotice tone="warn">
          Die vorhandenen Depots enthalten noch keine Buchungen. Lege im
          Portfolio Buchungen an oder importiere eine CSV-Datei.
        </FinNotice>
      )}

      {base && totalPortfolios > 0 && (
        <div className="fin-stack">
          <Panel title="Berechnung">
            <div className="fin-risk-calc">
              <Field label="Basiswährung">
                <select
                  value={baseCurrency}
                  onChange={(event) => setBaseCurrency(event.target.value)}
                >
                  {currencies.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </Field>
              <details className="fin-risk-portfolios">
                <summary>
                  Depots ({effectiveIds.length} / {totalPortfolios} ausgewählt)
                </summary>
                <div className="fin-check-row">
                  {portfolios.map((item) => (
                    <label key={item.id} className="fin-check-label">
                      <input
                        type="checkbox"
                        checked={effectiveIds.includes(item.id)}
                        onChange={(event) =>
                          togglePortfolio(item.id, event.target.checked)
                        }
                      />
                      {item.name} ({item.currency}, {item.bookingCount}{" "}
                      Buchungen)
                    </label>
                  ))}
                </div>
              </details>
              <Button
                className="primary"
                onClick={() => void loadQuotesAndCompute()}
                disabled={loadingQuotes || computing || !effectiveIds.length}
              >
                <Calculator />
                {loadingQuotes
                  ? "Kurse werden geladen …"
                  : computing
                    ? "Risiko wird berechnet …"
                    : "Kurse laden & Risiko berechnen"}
              </Button>
              <small>
                {symbols.length} offene(s) Symbol(e) · {effectiveIds.length}{" "}
                Depot(s)
                {risk
                  ? ` · berechnet ${fmtClock(risk.computedAt * 1000, p.locale, p.zone)}`
                  : ""}
              </small>
            </div>
            {quoteIssues.length > 0 && (
              <FinNotice tone="warn">
                Kurse nicht verfügbar: {quoteIssues.join(" · ")}. Betroffene
                Positionen bleiben unbewertet; Gesamtsummen sind dann null.
              </FinNotice>
            )}
            {riskError && <FinNotice tone="danger">{riskError}</FinNotice>}
          </Panel>

          <div className="fin-subtabs">
            <FinTabs
              label="Risikoansichten"
              active={riskTab}
              onChange={setRiskTab}
              items={[
                { id: "overview", label: "Übersicht" },
                { id: "positions", label: "Positionen & Erträge" },
                { id: "data", label: "Daten & FX" },
              ]}
            />
          </div>

          {riskTab === "overview" && (
            <div className="fin-stack">
              {computing && <FinLoading label="Risikoberechnung läuft …" />}
              {analytics && (
                <>
                  {analytics.missing.length > 0 && (
                    <FinNotice tone="warn">
                      <strong>Fehlende Daten:</strong>{" "}
                      {analytics.missing.join(" ")}
                    </FinNotice>
                  )}
                  {analytics.notes.length > 0 && (
                    <FinNotice tone="info">
                      {analytics.notes.map((note) => (
                        <span key={note} className="fin-note-line">
                          {note}
                        </span>
                      ))}
                    </FinNotice>
                  )}

                  <div className="fin-metrics fin-metrics-wrap fin-kpi-row">
                    <div className="fin-metric">
                      <span>Gesamtwert ({analytics.baseCurrency})</span>
                      <strong>
                        {fmtMoney(
                          analytics.totalValueBase,
                          analytics.baseCurrency,
                          p.locale,
                          p.privacy,
                        )}
                      </strong>
                      <small>
                        {analytics.totalValueBase === null
                          ? "Kurse oder FX fehlen"
                          : "Wertpapiere + Guthaben"}
                      </small>
                    </div>
                    <div className="fin-metric">
                      <span>Wertpapiere</span>
                      <strong>
                        {fmtMoney(
                          analytics.marketValueBase,
                          analytics.baseCurrency,
                          p.locale,
                          p.privacy,
                        )}
                      </strong>
                      <small>Marktkurse und aktueller FX</small>
                    </div>
                    <div className="fin-metric">
                      <span>Liquidität</span>
                      <strong>
                        {fmtMoney(
                          analytics.cashBase,
                          analytics.baseCurrency,
                          p.locale,
                          p.privacy,
                        )}
                      </strong>
                      <small>Guthaben je Währung</small>
                    </div>
                    <div className="fin-metric">
                      <span>Unrealisiert</span>
                      <strong>
                        {fmtSignedMoney(
                          analytics.unrealizedPnlBase,
                          analytics.baseCurrency,
                          p.locale,
                          p.privacy,
                        )}
                      </strong>
                      <small>Preis- und FX-Effekt</small>
                    </div>
                    <div className="fin-metric">
                      <span>Realisiert</span>
                      <strong>
                        {fmtSignedMoney(
                          analytics.realizedPnlBase,
                          analytics.baseCurrency,
                          p.locale,
                          p.privacy,
                        )}
                      </strong>
                      <small>
                        {analytics.realizedPnlBase === null
                          ? "FX zum Buchungstag fehlt"
                          : "Average Cost inkl. Kaufgebühren"}
                      </small>
                    </div>
                    <div className="fin-metric">
                      <span>Dividenden (netto)</span>
                      <strong>
                        {fmtMoney(
                          analytics.dividendsBase,
                          analytics.baseCurrency,
                          p.locale,
                          p.privacy,
                        )}
                      </strong>
                      <small>getrennt von Kursgewinnen</small>
                    </div>
                    <div className="fin-metric">
                      <span>Gebühren gesamt</span>
                      <strong>
                        {fmtMoney(
                          analytics.feesBase,
                          analytics.baseCurrency,
                          p.locale,
                          p.privacy,
                        )}
                      </strong>
                      <small>Kauf, Verkauf, Dividende</small>
                    </div>
                  </div>

                  <div className="fin-risk-grid">
                    <Panel
                      title="Exposure"
                      action={<small>Währungen inkl. Guthaben</small>}
                    >
                      {analytics.fxExposure.length === 0 ? (
                        <FinEmpty>Keine Währungspositionen vorhanden.</FinEmpty>
                      ) : (
                        <div className="fin-risk-panel-body">
                          {currencyOption && (
                            <EChart
                              option={currencyOption}
                              height={190}
                              label="Währungsexposition in Basiswährung"
                            />
                          )}
                          <div className="fin-table-wrap fin-risk-table">
                            <table className="fin-table">
                              <thead>
                                <tr>
                                  <th>Währung</th>
                                  <th>Wert {analytics.baseCurrency}</th>
                                  <th>Anteil</th>
                                </tr>
                              </thead>
                              <tbody>
                                {analytics.fxExposure.map((row) => (
                                  <tr key={row.currency}>
                                    <td>{row.currency}</td>
                                    <td>
                                      {fmtMoney(
                                        row.valueBase,
                                        analytics.baseCurrency,
                                        p.locale,
                                        p.privacy,
                                      )}
                                    </td>
                                    <td>{fmtWeight(row.weight, p.locale)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </Panel>

                    <Panel
                      title="Limits & Konzentration"
                      action={<small>keine Limits konfiguriert</small>}
                    >
                      {analytics.concentration && analytics.weights ? (
                        <div className="fin-risk-panel-body">
                          <div className="fin-summary-grid fin-summary-compact">
                            <span>HHI (Summe Gewichte²)</span>
                            <strong>
                              {fmtDecimal(
                                analytics.concentration.hhi,
                                p.locale,
                                2,
                                4,
                              )}
                            </strong>
                            <span>Größter Posten</span>
                            <strong>
                              {analytics.concentration.topLabel ?? "—"}{" "}
                              {analytics.concentration.topWeight !== null
                                ? `(${fmtWeight(analytics.concentration.topWeight, p.locale)})`
                                : ""}
                            </strong>
                            <span>Offene Positionen</span>
                            <strong>{analytics.concentration.count}</strong>
                          </div>
                          {allocationOption && (
                            <EChart
                              option={allocationOption}
                              height={165}
                              label="Verteilung des Depots nach Positionen und Liquidität"
                            />
                          )}
                          <div className="fin-table-wrap fin-risk-table">
                            <table className="fin-table">
                              <thead>
                                <tr>
                                  <th>Posten</th>
                                  <th>Gewicht</th>
                                </tr>
                              </thead>
                              <tbody>
                                {analytics.weights.map((entry) => (
                                  <tr key={entry.key}>
                                    <td>{entry.label}</td>
                                    <td>{fmtWeight(entry.weight, p.locale)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <small className="fin-hint">
                            Es sind keine Risikolimits oder Schwellenwerte
                            konfiguriert; angezeigt werden ausschließlich die
                            berechneten Gewichte und der HHI.
                          </small>
                        </div>
                      ) : (
                        <FinEmpty>
                          Gewichte und Konzentration sind erst bei vollständiger
                          Bewertung (alle Kurse und FX-Kurse) verfügbar.
                        </FinEmpty>
                      )}
                    </Panel>

                    <Panel
                      title="Stresstest"
                      action={<small>nachvollziehbar, ohne neue Kurse</small>}
                    >
                      <div className="fin-risk-panel-body">
                        <p className="fin-hint fin-hint-tight">
                          Schocks in Prozent (z. B. -10 für −10 %). Verkettung
                          multiplikativ: (1 + Marktschock) × (1 +
                          Währungsschock). Kein Schock = 0.
                        </p>
                        <div className="fin-grid fin-grid-3">
                          <Field label="Marktschock (%)">
                            <input
                              inputMode="decimal"
                              value={marketShock}
                              onChange={(event) =>
                                setMarketShock(event.target.value)
                              }
                            />
                          </Field>
                          {availableCurrencies.map((currency) => (
                            <Field
                              key={currency}
                              label={`Schock ${currency} (%)`}
                            >
                              <input
                                inputMode="decimal"
                                value={currencyShocks[currency] ?? ""}
                                placeholder="0"
                                onChange={(event) =>
                                  setCurrencyShocks((current) => ({
                                    ...current,
                                    [currency]: event.target.value,
                                  }))
                                }
                              />
                            </Field>
                          ))}
                        </div>
                        <div className="fin-row fin-wrap">
                          <Button
                            onClick={() => void recompute()}
                            disabled={computing}
                          >
                            <Calculator />
                            {computing
                              ? "Berechnung läuft …"
                              : "Stresstest berechnen"}
                          </Button>
                        </div>
                        {analytics.stress ? (
                          <>
                            <div className="fin-summary-grid fin-summary-compact">
                              <span>Wert vor Schock</span>
                              <strong>
                                {fmtMoney(
                                  analytics.stress.totalValueBase,
                                  analytics.baseCurrency,
                                  p.locale,
                                  p.privacy,
                                )}
                              </strong>
                              <span>Wert nach Schock</span>
                              <strong>
                                {fmtMoney(
                                  analytics.stress.stressedValueBase,
                                  analytics.baseCurrency,
                                  p.locale,
                                  p.privacy,
                                )}
                              </strong>
                              <span>Veränderung</span>
                              <strong>
                                {fmtSignedMoney(
                                  analytics.stress.deltaBase,
                                  analytics.baseCurrency,
                                  p.locale,
                                  p.privacy,
                                )}{" "}
                                {analytics.stress.deltaPct !== null
                                  ? `(${fmtPctValue(analytics.stress.deltaPct, p.locale)})`
                                  : ""}
                              </strong>
                            </div>
                            {stressOption && (
                              <EChart
                                option={stressOption}
                                height={190}
                                label="Veränderung je Position und Währung im Stresstest"
                              />
                            )}
                            <div className="fin-table-wrap fin-risk-table">
                              <table className="fin-table">
                                <thead>
                                  <tr>
                                    <th>Posten</th>
                                    <th>Währung</th>
                                    <th>Wert vorher</th>
                                    <th>Pos.-Schock</th>
                                    <th>Währ.-Schock</th>
                                    <th>Wert nachher</th>
                                    <th>Delta</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {analytics.stress.positions.map((row) => (
                                    <tr key={`stress-${row.symbol}`}>
                                      <td>
                                        <strong>{row.symbol}</strong>
                                      </td>
                                      <td>{row.currency}</td>
                                      <td>
                                        {fmtMoney(
                                          row.valueBase,
                                          analytics.baseCurrency,
                                          p.locale,
                                          p.privacy,
                                        )}
                                      </td>
                                      <td>
                                        {fmtPctValue(
                                          row.positionShockPct,
                                          p.locale,
                                        )}
                                      </td>
                                      <td>
                                        {fmtPctValue(
                                          row.currencyShockPct,
                                          p.locale,
                                        )}
                                      </td>
                                      <td>
                                        {fmtMoney(
                                          row.stressedValueBase,
                                          analytics.baseCurrency,
                                          p.locale,
                                          p.privacy,
                                        )}
                                      </td>
                                      <td>
                                        {fmtSignedMoney(
                                          row.deltaBase,
                                          analytics.baseCurrency,
                                          p.locale,
                                          p.privacy,
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                  {analytics.stress.cash.map((row) => (
                                    <tr key={`stress-cash-${row.currency}`}>
                                      <td>Guthaben</td>
                                      <td>{row.currency}</td>
                                      <td>
                                        {fmtMoney(
                                          row.valueBase,
                                          analytics.baseCurrency,
                                          p.locale,
                                          p.privacy,
                                        )}
                                      </td>
                                      <td>—</td>
                                      <td>
                                        {fmtPctValue(
                                          row.currencyShockPct,
                                          p.locale,
                                        )}
                                      </td>
                                      <td>
                                        {fmtMoney(
                                          row.stressedValueBase,
                                          analytics.baseCurrency,
                                          p.locale,
                                          p.privacy,
                                        )}
                                      </td>
                                      <td>
                                        {fmtSignedMoney(
                                          row.deltaBase,
                                          analytics.baseCurrency,
                                          p.locale,
                                          p.privacy,
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </>
                        ) : (
                          <FinEmpty>
                            <CircleAlert />
                            Stresstest nicht berechenbar, solange die Bewertung
                            unvollständig ist (fehlende Kurse oder FX-Kurse).
                          </FinEmpty>
                        )}
                      </div>
                    </Panel>

                    <Panel
                      title="Korrelation"
                      action={<FinBadge tone="muted">nicht berechnet</FinBadge>}
                    >
                      <div className="fin-missing fin-missing-compact">
                        <CircleAlert />
                        <div>
                          <strong>Keine Korrelationsmatrix verfügbar</strong>
                          <p>
                            Der Risikolauf verwendet Kurse und FX-Kurse, aber
                            keine historischen Renditereihen. Für eine
                            Korrelation fehlen die Kurshistorie je Position und
                            ein passendes Zeitfenster; es werden keine Werte
                            geschätzt.
                          </p>
                          <p>
                            {analytics.positions.length < 2
                              ? "Für eine Korrelation sind außerdem mindestens zwei offene Positionen nötig."
                              : `${analytics.positions.length} offene Positionen vorhanden; die Renditereihen fehlen.`}
                          </p>
                        </div>
                      </div>
                    </Panel>
                  </div>
                </>
              )}

              {!analytics && !computing && !loadingQuotes && hasBookings && (
                <>
                  <FinEmpty>
                    <Calculator />
                    Noch keine Risikoberechnung. „Kurse laden & Risiko
                    berechnen“ startet Bewertung, Konzentration, FX-Effekt und
                    Stresstest.
                  </FinEmpty>
                  <div className="fin-risk-grid fin-risk-grid-empty">
                    <Panel title="Exposure">
                      <FinEmpty>
                        Nach der Berechnung: Währungsexposition und Anteile.
                      </FinEmpty>
                    </Panel>
                    <Panel title="Limits & Konzentration">
                      <FinEmpty>
                        Nach der Berechnung: HHI, Gewichte und größter Posten.
                        Risikolimits sind nicht konfiguriert.
                      </FinEmpty>
                    </Panel>
                    <Panel title="Stresstest">
                      <FinEmpty>
                        Nach der Berechnung: Schocks auf Positionen und
                        Währungen.
                      </FinEmpty>
                    </Panel>
                    <Panel title="Korrelation">
                      <FinEmpty>
                        Keine Renditereihen in der Risikoberechnung; es werden
                        keine Korrelationen geschätzt.
                      </FinEmpty>
                    </Panel>
                  </div>
                </>
              )}
            </div>
          )}

          {riskTab === "positions" && analytics && (
            <div className="fin-stack">
              <Panel title={`Positionen (${analytics.positions.length})`}>
                {analytics.positions.length === 0 ? (
                  <FinEmpty>
                    Keine offenen Positionen in den gewählten Depots.
                  </FinEmpty>
                ) : (
                  <div className="fin-table-wrap">
                    <table className="fin-table">
                      <thead>
                        <tr>
                          <th>Symbol</th>
                          <th>Währung</th>
                          <th>Menge</th>
                          <th>Ø Einstand</th>
                          <th>Kostenbasis lokal</th>
                          <th>Kurs</th>
                          <th>Marktwert lokal</th>
                          <th>Marktwert {analytics.baseCurrency}</th>
                          <th>Unrealisiert {analytics.baseCurrency}</th>
                          <th>Preis-Effekt</th>
                          <th>FX-Effekt</th>
                          <th>Gewicht</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analytics.positions.map((pos) => {
                          const weight = analytics.weights?.find(
                            (entry) => entry.key === pos.symbol,
                          )?.weight;
                          return (
                            <tr key={`${pos.symbol}|${pos.currency}`}>
                              <td>
                                <strong>{pos.symbol}</strong>
                              </td>
                              <td>{pos.currency}</td>
                              <td>
                                {fmtQty(pos.quantity, p.locale, p.privacy)}
                              </td>
                              <td>{fmtPrice(pos.avgCost, p.locale)}</td>
                              <td>
                                {fmtMoney(
                                  pos.costBasis,
                                  pos.currency,
                                  p.locale,
                                  p.privacy,
                                )}
                              </td>
                              <td>
                                {pos.price !== null ? (
                                  <>
                                    {fmtPrice(pos.price, p.locale)}{" "}
                                    <small>
                                      {pos.quoteFeed} ·{" "}
                                      {fmtDateTime(
                                        pos.quoteTime,
                                        p.locale,
                                        p.zone,
                                      )}
                                      {pos.quoteDelayed ? " · verzögert" : ""}
                                    </small>
                                  </>
                                ) : (
                                  <FinBadge tone="warn">Kurs fehlt</FinBadge>
                                )}
                              </td>
                              <td>
                                {pos.marketValue !== null
                                  ? fmtMoney(
                                      pos.marketValue,
                                      pos.currency,
                                      p.locale,
                                      p.privacy,
                                    )
                                  : "—"}
                              </td>
                              <td>
                                {fmtMoney(
                                  pos.marketValueBase,
                                  analytics.baseCurrency,
                                  p.locale,
                                  p.privacy,
                                )}
                              </td>
                              <td>
                                {fmtSignedMoney(
                                  pos.unrealizedPnlBase,
                                  analytics.baseCurrency,
                                  p.locale,
                                  p.privacy,
                                )}
                              </td>
                              <td>
                                {fmtSignedMoney(
                                  pos.priceEffectBase,
                                  analytics.baseCurrency,
                                  p.locale,
                                  p.privacy,
                                )}
                              </td>
                              <td>
                                {fmtSignedMoney(
                                  pos.fxEffectBase,
                                  analytics.baseCurrency,
                                  p.locale,
                                  p.privacy,
                                )}
                              </td>
                              <td>{fmtWeight(weight, p.locale)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <small className="fin-hint">
                      Preis-Effekt = (Marktwert lokal − Kostenbasis lokal) ×
                      aktueller FX-Kurs. FX-Effekt = Kostenbasis lokal ×
                      aktueller FX-Kurs − Kostenbasis in Basiswährung zu
                      Buchungstagskursen.
                    </small>
                  </div>
                )}
              </Panel>

              <div className="fin-two-col">
                <Panel title="Guthaben je Währung">
                  {analytics.cash.length === 0 ? (
                    <FinEmpty>Kein Guthaben vorhanden.</FinEmpty>
                  ) : (
                    <div className="fin-table-wrap">
                      <table className="fin-table">
                        <thead>
                          <tr>
                            <th>Währung</th>
                            <th>Betrag lokal</th>
                            <th>Wert {analytics.baseCurrency}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {analytics.cash.map((row) => (
                            <tr key={row.currency}>
                              <td>{row.currency}</td>
                              <td>
                                {fmtMoney(
                                  row.amount,
                                  row.currency,
                                  p.locale,
                                  p.privacy,
                                )}
                              </td>
                              <td>
                                {fmtMoney(
                                  row.baseValue,
                                  analytics.baseCurrency,
                                  p.locale,
                                  p.privacy,
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Panel>
                <Panel title="Erträge, Gebühren & realisierte Ergebnisse">
                  <div className="fin-summary-grid fin-summary-compact">
                    <span>Realisierte Ergebnisse</span>
                    <strong>
                      {analytics.realizedPnl.length
                        ? analytics.realizedPnl
                            .map(
                              (row) =>
                                `${fmtSignedMoney(row.amount, row.currency, p.locale, p.privacy)}`,
                            )
                            .join(" · ")
                        : "—"}
                      {analytics.realizedPnlBase !== null
                        ? ` (${fmtSignedMoney(analytics.realizedPnlBase, analytics.baseCurrency, p.locale, p.privacy)})`
                        : " · Basiswährung: FX fehlt"}
                    </strong>
                    <span>Dividenden (netto)</span>
                    <strong>
                      {analytics.dividends.length
                        ? analytics.dividends
                            .map((row) =>
                              fmtMoney(
                                row.amount,
                                row.currency,
                                p.locale,
                                p.privacy,
                              ),
                            )
                            .join(" · ")
                        : "—"}
                      {analytics.dividendsBase !== null
                        ? ` (${fmtMoney(analytics.dividendsBase, analytics.baseCurrency, p.locale, p.privacy)})`
                        : " · Basiswährung: FX fehlt"}
                    </strong>
                    <span>Gebühren</span>
                    <strong>
                      {analytics.fees.length
                        ? analytics.fees
                            .map((row) =>
                              fmtMoney(
                                row.amount,
                                row.currency,
                                p.locale,
                                p.privacy,
                              ),
                            )
                            .join(" · ")
                        : "—"}
                      {analytics.feesBase !== null
                        ? ` (${fmtMoney(analytics.feesBase, analytics.baseCurrency, p.locale, p.privacy)})`
                        : " · Basiswährung: FX fehlt"}
                    </strong>
                    <span>
                      Investierte Kostenbasis ({analytics.baseCurrency})
                    </span>
                    <strong>
                      {fmtMoney(
                        analytics.investedCostBase,
                        analytics.baseCurrency,
                        p.locale,
                        p.privacy,
                      )}
                    </strong>
                  </div>
                  <small className="fin-hint">
                    Aus gespeicherten Buchungen (Average Cost, Kaufgebühren in
                    der Kostenbasis, Verkaufsgebühren vom Erlös, Dividenden
                    netto). Keine steuerliche Aussage.
                  </small>
                </Panel>
              </div>

              {analytics.weights && analytics.weights.length > 0 && (
                <Panel title="Gewichte">
                  <div className="fin-table-wrap">
                    <table className="fin-table">
                      <thead>
                        <tr>
                          <th>Posten</th>
                          <th>Wert {analytics.baseCurrency}</th>
                          <th>Gewicht</th>
                        </tr>
                      </thead>
                      <tbody>
                        {analytics.weights.map((entry) => (
                          <tr key={entry.key}>
                            <td>{entry.label}</td>
                            <td>
                              {fmtMoney(
                                entry.valueBase,
                                analytics.baseCurrency,
                                p.locale,
                                p.privacy,
                              )}
                            </td>
                            <td>{fmtWeight(entry.weight, p.locale)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Panel>
              )}
            </div>
          )}

          {riskTab === "positions" && !analytics && (
            <FinEmpty>
              Noch keine Risikoberechnung. Zuerst unter „Übersicht“ Kurse laden
              und Risiko berechnen.
            </FinEmpty>
          )}

          {riskTab === "data" && (
            <div className="fin-stack">
              <div className="fin-two-col">
                <Panel title="FX-Kurse (manuell)">
                  <form className="fin-form fin-fx-form" onSubmit={submitFx}>
                    <div className="fin-grid fin-grid-2">
                      <Field label="Von Währung">
                        <select
                          value={fxBase}
                          onChange={(event) => setFxBase(event.target.value)}
                        >
                          {currencies.map((item) => (
                            <option key={item} value={item}>
                              {item}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="In Währung">
                        <select
                          value={fxQuote}
                          onChange={(event) => setFxQuote(event.target.value)}
                        >
                          {currencies.map((item) => (
                            <option key={item} value={item}>
                              {item}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Kurs (1 Basis = x Ziel)">
                        <input
                          required
                          inputMode="decimal"
                          value={fxRate}
                          placeholder="z. B. 1,0850"
                          onChange={(event) => setFxRate(event.target.value)}
                        />
                      </Field>
                      <Field label="Gültig ab (Datum, UTC)">
                        <input
                          required
                          value={fxDate}
                          placeholder="z. B. 28.12.2026"
                          onChange={(event) => setFxDate(event.target.value)}
                        />
                      </Field>
                    </div>
                    {fxError && <FinNotice tone="danger">{fxError}</FinNotice>}
                    {fxNotice && <FinNotice tone="ok">{fxNotice}</FinNotice>}
                    <div className="fin-row fin-wrap">
                      <Button type="submit" disabled={fxBusy}>
                        {fxBusy ? "Wird gespeichert …" : "FX-Kurs speichern"}
                      </Button>
                      <small>
                        Keine automatische Anbieterquelle. Direkte Rate vor
                        inverser Rate; je Tag gilt der jüngste Kurs ≤ Datum.
                      </small>
                    </div>
                  </form>
                  {fxState.error && (
                    <FinErrorBox
                      message={fxState.error}
                      retry={fxState.reload}
                    />
                  )}
                  {(fxState.data?.rates.length ?? 0) > 0 ? (
                    <div className="fin-table-wrap">
                      <table className="fin-table">
                        <thead>
                          <tr>
                            <th>Von</th>
                            <th>In</th>
                            <th>Kurs</th>
                            <th>Gültig ab</th>
                            <th>Quelle</th>
                            <th>Aktion</th>
                          </tr>
                        </thead>
                        <tbody>
                          {fxState.data?.rates.map((rate) => (
                            <tr key={`${rate.base}:${rate.quote}:${rate.asOf}`}>
                              <td>{rate.base}</td>
                              <td>{rate.quote}</td>
                              <td>{fmtDecimal(rate.rate, p.locale, 2, 10)}</td>
                              <td>{fmtBookedDay(rate.asOf, p.locale)}</td>
                              <td>
                                <FinBadge tone="info">{rate.source}</FinBadge>
                              </td>
                              <td>
                                <Button
                                  className="fin-small-btn"
                                  onClick={() => void removeFx(rate)}
                                  aria-label={`FX-Kurs ${rate.base} ${rate.quote} vom ${fmtBookedDay(rate.asOf, p.locale)} löschen`}
                                >
                                  <Trash2 />
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <FinEmpty>
                      Noch keine FX-Kurse gespeichert. Für Fremdwährungen ohne
                      Kurs bleiben Umrechnung und FX-Effekt ausgewiesen null.
                    </FinEmpty>
                  )}
                </Panel>

                <Panel title="Bewertung für das Dashboard">
                  <div className="fin-side-section">
                    <p className="fin-hint">
                      Das Dashboard liest die zuletzt gespeicherte
                      Tagesbewertung aus allen manuellen Depots mit
                      vollständigen Kursen und FX-Kursen. Tagesergebnis =
                      Differenz zur letzten Bewertung eines früheren Tages.
                    </p>
                    <div className="fin-row fin-wrap">
                      <Button
                        onClick={() => void saveValuation()}
                        disabled={savingValuation || !allSymbols.length}
                      >
                        <Save />
                        {savingValuation
                          ? "Bewertung wird gespeichert …"
                          : "Bewertung für das Dashboard speichern"}
                      </Button>
                    </div>
                    {valuationError && (
                      <FinNotice tone="danger">{valuationError}</FinNotice>
                    )}
                    {valuation && (
                      <FinNotice tone="ok">
                        Bewertung gespeichert:{" "}
                        {fmtMoney(
                          valuation.value,
                          valuation.currency,
                          p.locale,
                          p.privacy,
                        )}{" "}
                        zum {fmtBookedDay(valuation.asOf, p.locale)}
                        {valuation.day !== null
                          ? ` · Tagesergebnis ${fmtSignedMoney(
                              valuation.day,
                              valuation.currency,
                              p.locale,
                              p.privacy,
                            )}`
                          : " · Tagesergebnis noch nicht verfügbar"}
                        .
                      </FinNotice>
                    )}
                    {!allSymbols.length && (
                      <small className="fin-hint">
                        Keine offenen Positionen in manuellen Depots; reines
                        Guthaben wird derzeit nicht gespeichert.
                      </small>
                    )}
                  </div>
                </Panel>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
