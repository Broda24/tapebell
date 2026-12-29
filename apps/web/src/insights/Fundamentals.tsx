import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, Building2, Search } from "lucide-react";
import { Button } from "@tapebell/ui";
import { api, type FeatureProps } from "../feature";
import { EChart, CHART_COLORS } from "./charts";
import {
  EARNINGS_SESSION_LABELS,
  EARNINGS_STATUS_LABELS,
  fmtAge,
  fmtCompact,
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
  useResource,
} from "./shared";
import type {
  EarningsEvent,
  FinancialPeriod,
  FundamentalsResponse,
  StatementLine,
} from "./types";

const SYMBOL_RE =
  /^(?:[A-Z0-9][A-Z0-9.:^/-]{0,30}|\^[A-Z0-9][A-Z0-9.:^/-]{0,29})$/;

const LINES: {
  line: StatementLine;
  label: string;
  group: "Ergebnis" | "Bilanz" | "Cashflow" | "Je Aktie";
}[] = [
  { line: "revenue", label: "Umsatz", group: "Ergebnis" },
  { line: "grossProfit", label: "Bruttogewinn", group: "Ergebnis" },
  { line: "operatingIncome", label: "Operatives Ergebnis", group: "Ergebnis" },
  { line: "netIncome", label: "Nettogewinn", group: "Ergebnis" },
  { line: "epsDiluted", label: "Verwässertes EPS", group: "Je Aktie" },
  { line: "dividendsPerShare", label: "Dividende je Aktie", group: "Je Aktie" },
  { line: "totalAssets", label: "Bilanzsumme", group: "Bilanz" },
  { line: "totalLiabilities", label: "Verbindlichkeiten", group: "Bilanz" },
  { line: "totalEquity", label: "Eigenkapital", group: "Bilanz" },
  {
    line: "operatingCashFlow",
    label: "Operativer Cashflow",
    group: "Cashflow",
  },
  {
    line: "capitalExpenditure",
    label: "Investitionen (CapEx)",
    group: "Cashflow",
  },
  { line: "freeCashFlow", label: "Freier Cashflow", group: "Cashflow" },
];

function periodKey(period: FinancialPeriod): string {
  return `${period.periodType}:${period.periodEnd}`;
}

function periodTitle(period: FinancialPeriod, locale: string): string {
  const type = period.periodType === "quarter" ? "Quartal" : "Geschäftsjahr";
  const date = fmtDateOnly(period.periodEnd, locale);
  const label = period.fiscalPeriod ?? type;
  return label === date ? label : `${label} · ${date}`;
}

function periodOptionLabel(period: FinancialPeriod, locale: string): string {
  const unit = periodUnit(period);
  const date = fmtDateOnly(period.periodEnd, locale);
  const head =
    period.fiscalPeriod && period.fiscalPeriod !== date
      ? `${period.fiscalPeriod} · ${date}`
      : date;
  return `${head} · ${unit}`;
}

function marginPercent(value: number | null, revenue: number | null): number | null {
  return revenue !== null && revenue !== 0 && value !== null
    ? Number(((value / revenue) * 100).toFixed(2))
    : null;
}

function periodUnit(period: FinancialPeriod | null): string {
  if (!period) return "unbekannt";
  return period.unit || period.currency || "unbekannt";
}

function comparable(
  a: FinancialPeriod | null,
  b: FinancialPeriod | null,
): boolean {
  if (!a || !b) return false;
  const ua = periodUnit(a).toUpperCase();
  const ub = periodUnit(b).toUpperCase();
  if (ua === "UNBEKANNT" || ub === "UNBEKANNT") return false;
  return (
    ua === ub &&
    (a.currency ?? "").toUpperCase() === (b.currency ?? "").toUpperCase()
  );
}

function StatementValue({
  value,
  locale,
  unit,
}: {
  value: number | null;
  locale: string;
  unit: string;
}) {
  if (value === null) {
    return (
      <span
        className="insights-missing-val"
        title="Von der Quelle nicht gemeldet"
      >
        — <small>nicht gemeldet</small>
      </span>
    );
  }
  const digits = Math.abs(value) < 100 ? 4 : 2;
  return (
    <>
      {fmtNumber(value, locale, digits)}
      <small className="insights-cell-sub">{unit}</small>
    </>
  );
}

function DeltaCell({
  left,
  right,
  ok,
  locale,
}: {
  left: number | null;
  right: number | null;
  ok: boolean;
  locale: string;
}) {
  if (!ok) return <Dash label="Währung oder Einheit nicht vergleichbar" />;
  if (left === null || right === null)
    return <Dash label="Wert für Vergleich fehlt" />;
  const abs = left - right;
  const pct = right !== 0 ? (abs / Math.abs(right)) * 100 : null;
  return (
    <span
      className={
        abs > 0
          ? "insights-tone-up"
          : abs < 0
            ? "insights-tone-down"
            : "insights-tone-flat"
      }
    >
      {abs > 0 ? "+" : ""}
      {fmtNumber(abs, locale, 2)}
      <small className="insights-cell-sub">
        {pct === null
          ? "Prozent nicht definiert (Basis 0)"
          : `${pct > 0 ? "+" : ""}${fmtNumber(pct, locale, 2)} %`}
      </small>
    </span>
  );
}

function ComputedRatios({
  period,
  profile,
}: {
  period: FinancialPeriod;
  profile: LocaleProfile;
}) {
  const {
    revenue,
    grossProfit,
    operatingIncome,
    netIncome,
    freeCashFlow,
    operatingCashFlow,
  } = period.values;
  const margin = (value: number | null) =>
    revenue !== null && revenue !== 0 && value !== null
      ? (value / revenue) * 100
      : null;
  const items: { label: string; value: number | null; formula: string }[] = [
    {
      label: "Bruttomarge",
      value: margin(grossProfit),
      formula: "Bruttogewinn / Umsatz",
    },
    {
      label: "Operative Marge",
      value: margin(operatingIncome),
      formula: "Operatives Ergebnis / Umsatz",
    },
    {
      label: "Nettomarge",
      value: margin(netIncome),
      formula: "Nettogewinn / Umsatz",
    },
    {
      label: "FCF-Marge",
      value: margin(freeCashFlow),
      formula: "Freier Cashflow / Umsatz",
    },
    {
      label: "Cash Conversion",
      value:
        operatingCashFlow !== null &&
        operatingCashFlow !== 0 &&
        freeCashFlow !== null
          ? (freeCashFlow / operatingCashFlow) * 100
          : null,
      formula: "Freier Cashflow / Operativer Cashflow",
    },
  ];
  return (
    <div className="insights-ratio-grid">
      {items.map((item) => (
        <div key={item.label} className="insights-ratio">
          <span>{item.label}</span>
          <strong>
            {item.value === null ? (
              <Dash label="Eingabewert fehlt" />
            ) : (
              `${fmtNumber(item.value, profile.locale, 2)} %`
            )}
          </strong>
          <small>
            {item.formula}
            {item.value === null ? " · Eingabewert fehlt" : ""}
          </small>
        </div>
      ))}
    </div>
  );
}

function EarningsRow({
  event,
  profile,
}: {
  event: EarningsEvent;
  profile: LocaleProfile;
}) {
  return (
    <tr>
      <td>
        {event.time !== null
          ? fmtDate(event.time, profile)
          : event.date
            ? `${fmtDateOnly(event.date, profile.locale)} · ohne Uhrzeit`
            : "Datum unbekannt"}
        <small className="insights-cell-sub">
          {event.time !== null
            ? `lokale Zeit ${profile.zone}`
            : "geschätzter oder unbekannter Termin"}
        </small>
      </td>
      <td>
        <Badge
          tone={
            event.status === "confirmed"
              ? "info"
              : event.status === "estimated"
                ? "warn"
                : "muted"
          }
        >
          {EARNINGS_STATUS_LABELS[event.status] ?? event.status}
        </Badge>
      </td>
      <td>{EARNINGS_SESSION_LABELS[event.session] ?? event.session}</td>
      <td>{event.fiscalPeriod ?? "—"}</td>
      <td>
        {event.epsEstimate === null ? (
          <Dash />
        ) : (
          fmtNumber(event.epsEstimate, profile.locale, 2)
        )}
      </td>
      <td>
        {event.epsActual === null ? (
          <Dash />
        ) : (
          fmtNumber(event.epsActual, profile.locale, 2)
        )}
      </td>
      <td>
        {event.revenueEstimate === null ? (
          <Dash />
        ) : (
          fmtNumber(event.revenueEstimate, profile.locale, 0)
        )}
      </td>
      <td>
        {event.revenueActual === null ? (
          <Dash />
        ) : (
          fmtNumber(event.revenueActual, profile.locale, 0)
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

export function InsightsFundamentals({ p, symbol, go }: FeatureProps) {
  const profile: LocaleProfile = {
    locale: p.locale,
    zone: p.zone,
    clock24: p.clock24,
    currency: p.currency,
    privacy: p.privacy,
  };
  const initialSymbol =
    symbol && SYMBOL_RE.test(symbol.toUpperCase())
      ? symbol.toUpperCase()
      : (p.watchlist[0] ?? "");
  const [input, setInput] = useState(initialSymbol);
  const [active, setActive] = useState(initialSymbol);
  const [formError, setFormError] = useState<string | null>(null);
  const lastProp = useRef(symbol);
  useEffect(() => {
    if (symbol && symbol !== lastProp.current) {
      lastProp.current = symbol;
      const next = symbol.toUpperCase();
      if (SYMBOL_RE.test(next)) {
        setInput(next);
        setActive(next);
      }
    }
  }, [symbol]);

  const resource = useResource<FundamentalsResponse | null>(
    `insights:fundamentals:${active || "none"}`,
    (signal) => {
      if (!active) return Promise.resolve(null);
      return api<FundamentalsResponse>(
        `insights/fundamentals?symbol=${encodeURIComponent(active)}`,
        undefined,
        signal,
      );
    },
    28_000,
  );
  const data = resource.data;

  const [periodType, setPeriodType] = useState<"quarter" | "annual">("quarter");
  const [leftKey, setLeftKey] = useState("");
  const [rightKey, setRightKey] = useState("");

  const quarterCount =
    data?.periods.filter((period) => period.periodType === "quarter").length ??
    0;
  const annualCount =
    data?.periods.filter((period) => period.periodType === "annual").length ??
    0;
  const activeType: "quarter" | "annual" =
    periodType === "quarter" && quarterCount === 0 && annualCount > 0
      ? "annual"
      : periodType === "annual" && annualCount === 0 && quarterCount > 0
        ? "quarter"
        : periodType;

  const periodsOfType = useMemo(
    () =>
      (data?.periods ?? []).filter(
        (period) => period.periodType === activeType,
      ),
    [data, activeType],
  );

  useEffect(() => {
    const keys = periodsOfType.map(periodKey);
    setLeftKey((previous) =>
      keys.includes(previous) ? previous : (keys[0] ?? ""),
    );
    setRightKey((previous) => {
      if (keys.includes(previous)) return previous;
      return keys[1] ?? "";
    });
  }, [periodsOfType]);

  const leftPeriod =
    periodsOfType.find((period) => periodKey(period) === leftKey) ?? null;
  const rightPeriod =
    periodsOfType.find((period) => periodKey(period) === rightKey) ?? null;
  const samePeriod = Boolean(
    leftPeriod &&
    rightPeriod &&
    periodKey(leftPeriod) === periodKey(rightPeriod),
  );
  const canCompare = comparable(leftPeriod, rightPeriod) && !samePeriod;

  const chartPeriods = useMemo(() => {
    const sorted = [...periodsOfType].sort((a, b) =>
      a.periodEnd.localeCompare(b.periodEnd),
    );
    const latest = sorted[sorted.length - 1] ?? null;
    if (!latest) return [];
    const latestUnit = periodUnit(latest).toUpperCase();
    if (latestUnit === "UNBEKANNT") return sorted;
    return sorted.filter((period) => comparable(period, latest));
  }, [periodsOfType]);
  const chartUnit = chartPeriods.length
    ? periodUnit(chartPeriods[chartPeriods.length - 1])
    : "unbekannt";
  const excludedChartPeriods = periodsOfType.length - chartPeriods.length;

  const revenueOption = useMemo(() => {
    if (!chartPeriods.length) return null;
    const labels = chartPeriods.map((period) =>
      period.fiscalPeriod ??
      fmtDateOnly(period.periodEnd, profile.locale),
    );
    const hasValue = chartPeriods.some(
      (period) =>
        period.values.revenue !== null || period.values.netIncome !== null,
    );
    if (!hasValue) return null;
    return {
      backgroundColor: "transparent",
      tooltip: { trigger: "axis" as const },
      legend: {
        top: 0,
        textStyle: { color: CHART_COLORS.muted, fontSize: 10 },
        data: ["Umsatz", "Nettogewinn"],
      },
      grid: { left: 54, right: 12, top: 30, bottom: 24 },
      xAxis: {
        type: "category" as const,
        data: labels,
        axisLabel: {
          color: CHART_COLORS.muted,
          fontSize: 10,
          interval: 0,
          hideOverlap: true,
        },
        axisLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      yAxis: {
        type: "value" as const,
        axisLabel: {
          color: CHART_COLORS.muted,
          fontSize: 10,
          formatter: (value: number) => fmtCompact(value, profile.locale),
        },
        splitLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      series: [
        {
          name: "Umsatz",
          type: "bar" as const,
          barMaxWidth: 18,
          itemStyle: { color: CHART_COLORS.accent },
          data: chartPeriods.map((period) => period.values.revenue),
        },
        {
          name: "Nettogewinn",
          type: "bar" as const,
          barMaxWidth: 18,
          itemStyle: { color: CHART_COLORS.up },
          data: chartPeriods.map((period) => period.values.netIncome),
        },
      ],
    };
  }, [chartPeriods, profile.locale]);

  const profitabilityOption = useMemo(() => {
    if (!chartPeriods.length) return null;
    const series = [
      {
        name: "Bruttomarge",
        color: CHART_COLORS.accent,
        values: chartPeriods.map((period) =>
          marginPercent(period.values.grossProfit, period.values.revenue),
        ),
      },
      {
        name: "Operative Marge",
        color: CHART_COLORS.warn,
        values: chartPeriods.map((period) =>
          marginPercent(period.values.operatingIncome, period.values.revenue),
        ),
      },
      {
        name: "Nettomarge",
        color: CHART_COLORS.up,
        values: chartPeriods.map((period) =>
          marginPercent(period.values.netIncome, period.values.revenue),
        ),
      },
      {
        name: "FCF-Marge",
        color: CHART_COLORS.down,
        values: chartPeriods.map((period) =>
          marginPercent(period.values.freeCashFlow, period.values.revenue),
        ),
      },
    ];
    if (series.every((item) => item.values.every((value) => value === null)))
      return null;
    const labels = chartPeriods.map((period) =>
      period.fiscalPeriod ??
      fmtDateOnly(period.periodEnd, profile.locale),
    );
    return {
      backgroundColor: "transparent",
      tooltip: { trigger: "axis" as const },
      legend: {
        top: 0,
        textStyle: { color: CHART_COLORS.muted, fontSize: 10 },
        data: series.map((item) => item.name),
      },
      grid: { left: 48, right: 12, top: 30, bottom: 24 },
      xAxis: {
        type: "category" as const,
        data: labels,
        axisLabel: {
          color: CHART_COLORS.muted,
          fontSize: 10,
          interval: 0,
          hideOverlap: true,
        },
        axisLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      yAxis: {
        type: "value" as const,
        axisLabel: {
          color: CHART_COLORS.muted,
          fontSize: 10,
          formatter: "{value} %",
        },
        splitLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      series: series.map((item) => ({
        name: item.name,
        type: "line" as const,
        smooth: false,
        symbolSize: 5,
        connectNulls: false,
        itemStyle: { color: item.color },
        lineStyle: { color: item.color, width: 2 },
        data: item.values,
      })),
    };
  }, [chartPeriods, profile.locale]);

  const leftMargin =
    leftPeriod !== null
      ? marginPercent(leftPeriod.values.netIncome, leftPeriod.values.revenue)
      : null;
  const leftRevenue = leftPeriod?.values.revenue ?? null;
  const leftNetIncome = leftPeriod?.values.netIncome ?? null;
  const leftEps = leftPeriod?.values.epsDiluted ?? null;

  function submit(event: FormEvent) {
    event.preventDefault();
    const next = input.trim().toUpperCase();
    if (!SYMBOL_RE.test(next)) {
      setFormError("Bitte ein gültiges Symbol eingeben (z. B. AAPL).");
      return;
    }
    setFormError(null);
    if (next === active) resource.reload();
    else setActive(next);
  }

  return (
    <div className="insights-root insights-page insights-fundamentals">
      <InsightsTabs page="D26" go={go} />
      <header className="insights-page-head insights-compact-head">
        <div className="insights-headline">
          <h1>Fundamentaldaten</h1>
          <span className="insights-head-meta">
            Berichtsperioden, Margen und Earnings-Termine
          </span>
        </div>
        <div className="insights-page-actions">
          <Button type="button" onClick={() => go("D25")}>
            Kalender <ArrowUpRight aria-hidden="true" />
          </Button>
        </div>
      </header>

      <section
        className="insights-card insights-fundamentals-picker"
        aria-label="Symbol wählen"
      >
        <form className="insights-symbol-form" onSubmit={submit}>
          {p.watchlist.length > 0 && (
            <label className="insights-inline-field">
              <span>Watchlist</span>
              <select
                value={p.watchlist.includes(active) ? active : ""}
                onChange={(event) => {
                  const next = event.target.value;
                  if (!next) return;
                  setInput(next);
                  setActive(next);
                  setFormError(null);
                }}
                aria-label="Symbol aus Watchlist wählen"
              >
                <option value="">— Symbol wählen —</option>
                {p.watchlist.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="insights-inline-field">
            <span>Symbol</span>
            <input
              type="text"
              value={input}
              onChange={(event) => setInput(event.target.value.toUpperCase())}
              placeholder="z. B. AAPL"
              maxLength={31}
              aria-label="Symbol für Fundamentaldaten"
            />
          </label>
          <Button type="submit" className="primary">
            <Search aria-hidden="true" /> Laden
          </Button>
        </form>
        {formError && (
          <p className="insights-inline-gap" role="alert">
            {formError}
          </p>
        )}
        {!active && (
          <p className="insights-fineprint">
            Wähle ein Watchlist-Symbol oder gib ein Symbol ein.
          </p>
        )}
      </section>

      {active && (
        <>
          <section
            className="insights-card insights-company-strip"
            aria-label="Unternehmen und Kennzahlen"
          >
            <div className="insights-company-id">
              <strong>{data?.name ?? active}</strong>
              <span>
                {active}
                {data?.currency ? ` · ${data.currency}` : ""}
                {data?.source ? ` · ${data.source}` : ""}
                {data?.asOf
                  ? ` · Stand ${fmtDate(data.asOf, profile)} (${fmtAge(data.asOf)})`
                  : ""}
                {data
                  ? ` · ${quarterCount} Q / ${annualCount} GJ · ${data.earnings.length} Termine`
                  : ""}
              </span>
            </div>
            <div className="insights-company-metrics">
              <div>
                <span>Umsatz</span>
                <strong>
                  {leftRevenue === null ? (
                    <Dash />
                  ) : (
                    fmtCompact(leftRevenue, profile.locale)
                  )}
                </strong>
                <small>{leftPeriod ? periodTitle(leftPeriod, profile.locale) : "—"}</small>
              </div>
              <div>
                <span>Nettogewinn</span>
                <strong>
                  {leftNetIncome === null ? (
                    <Dash />
                  ) : (
                    fmtCompact(leftNetIncome, profile.locale)
                  )}
                </strong>
                <small>{periodUnit(leftPeriod)}</small>
              </div>
              <div>
                <span>Nettomarge</span>
                <strong>
                  {leftMargin === null ? (
                    <Dash />
                  ) : (
                    `${fmtNumber(leftMargin, profile.locale, 2)} %`
                  )}
                </strong>
                <small>Nettogewinn / Umsatz</small>
              </div>
              <div>
                <span>EPS verwässert</span>
                <strong>
                  {leftEps === null ? (
                    <Dash />
                  ) : (
                    fmtNumber(leftEps, profile.locale, Math.abs(leftEps) < 100 ? 4 : 2)
                  )}
                </strong>
                <small>je Aktie</small>
              </div>
            </div>
          </section>

          {resource.loading && !data && (
            <Loading
              label={`Fundamentaldaten für ${active} werden geladen …`}
            />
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
              {data.periods.length > 0 && (
                <div className="insights-fundamentals-charts">
                  <section
                    className="insights-card insights-fundamental-chart"
                    aria-label="Umsatz und Nettogewinn"
                  >
                    <PanelHeader
                      title="Umsatz & Gewinn"
                      subtitle={`${activeType === "quarter" ? "Quartale" : "Geschäftsjahre"} in ${chartUnit}${excludedChartPeriods > 0 ? ` · ${excludedChartPeriods} Periode(n) mit abweichender Einheit ausgeblendet` : ""}`}
                    />
                    <div className="insights-card-body">
                      {revenueOption ? (
                        <EChart
                          option={revenueOption}
                          height={186}
                          ariaLabel={`Umsatz und Nettogewinn je Berichtsperiode in ${chartUnit}`}
                        />
                      ) : (
                        <EmptyState title="Keine Umsatz- oder Gewinnwerte gemeldet.">
                          Für die gewählten Perioden liegen keine gemeldeten
                          Werte vor.
                        </EmptyState>
                      )}
                    </div>
                  </section>
                  <section
                    className="insights-card insights-fundamental-chart"
                    aria-label="Profitabilität"
                  >
                    <PanelHeader
                      title="Profitabilität"
                      subtitle="Brutto-, operative, Netto- und FCF-Marge in %"
                    />
                    <div className="insights-card-body">
                      {profitabilityOption ? (
                        <EChart
                          option={profitabilityOption}
                          height={186}
                          ariaLabel="Margen je Berichtsperiode in Prozent"
                        />
                      ) : (
                        <EmptyState title="Keine Margen berechenbar.">
                          Dafür werden gemeldeter Umsatz und Ergebniswerte
                          benötigt.
                        </EmptyState>
                      )}
                    </div>
                  </section>
                </div>
              )}

              <section
                className="insights-card insights-statements"
                aria-label="Quartalsvergleich"
              >
                <PanelHeader
                  title="Berichtsperioden vergleichen"
                  subtitle="Werte in der gemeldeten Einheit; fehlende Werte bleiben sichtbar."
                  actions={
                    <div
                      className="insights-segmented"
                      role="group"
                      aria-label="Periodentyp"
                    >
                      <Button
                        type="button"
                        aria-pressed={activeType === "quarter"}
                        className={
                          activeType === "quarter" ? "insights-seg-active" : ""
                        }
                        disabled={quarterCount === 0}
                        onClick={() => setPeriodType("quarter")}
                      >
                        Quartale ({quarterCount})
                      </Button>
                      <Button
                        type="button"
                        aria-pressed={activeType === "annual"}
                        className={
                          activeType === "annual" ? "insights-seg-active" : ""
                        }
                        disabled={annualCount === 0}
                        onClick={() => setPeriodType("annual")}
                      >
                        Geschäftsjahre ({annualCount})
                      </Button>
                    </div>
                  }
                />
                <div className="insights-card-body">
                  {data.periods.length === 0 ? (
                    <EmptyState
                      icon={<Building2 aria-hidden="true" />}
                      title="Keine Berichtsperioden geladen."
                    >
                      Es wurden für {active} keine Berichtsperioden geliefert.
                      Prüfe die Datenlücken unten; es werden keine
                      Beispielzahlen angezeigt.
                    </EmptyState>
                  ) : (
                    <>
                      <div className="insights-compare-selects">
                        <label className="insights-field">
                          <span>Periode A (aktuell)</span>
                          <select
                            value={leftKey}
                            onChange={(event) => setLeftKey(event.target.value)}
                            aria-label="Aktuelle Vergleichsperiode"
                          >
                            {periodsOfType.map((period) => (
                              <option
                                key={periodKey(period)}
                                value={periodKey(period)}
                              >
                                {periodOptionLabel(period, profile.locale)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="insights-field">
                          <span>Periode B (Vergleich)</span>
                          <select
                            value={rightKey}
                            onChange={(event) =>
                              setRightKey(event.target.value)
                            }
                            aria-label="Vergleichsperiode"
                          >
                            <option value="">
                              — keine Vergleichsperiode —
                            </option>
                            {periodsOfType.map((period) => (
                              <option
                                key={periodKey(period)}
                                value={periodKey(period)}
                              >
                                {periodOptionLabel(period, profile.locale)}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      {samePeriod && (
                        <p className="insights-inline-gap" role="note">
                          Periode A und B sind identisch. Wähle eine andere
                          Vergleichsperiode für Differenzen.
                        </p>
                      )}
                      {leftPeriod &&
                        rightPeriod &&
                        !samePeriod &&
                        !canCompare && (
                          <p className="insights-inline-gap" role="note">
                            Währung oder Einheit unterscheiden sich (
                            {periodUnit(leftPeriod)} vs.{" "}
                            {periodUnit(rightPeriod)}). Differenzen und
                            Prozentänderungen werden nicht berechnet.
                          </p>
                        )}
                      {!rightPeriod && (
                        <p className="insights-inline-gap" role="note">
                          Nur eine Periode dieses Typs geladen. Ein Vergleich
                          braucht zwei Perioden; Differenzen bleiben leer.
                        </p>
                      )}
                      <div className="insights-table-scroll">
                        <table className="insights-table insights-statement-table">
                          <thead>
                            <tr>
                              <th scope="col">Kennzahl</th>
                              <th scope="col">
                                {leftPeriod
                                  ? periodTitle(leftPeriod, profile.locale)
                                  : "Periode A"}
                                <small className="insights-cell-sub">
                                  Einheit: {periodUnit(leftPeriod)}
                                </small>
                              </th>
                              <th scope="col">
                                {rightPeriod
                                  ? periodTitle(rightPeriod, profile.locale)
                                  : "Periode B"}
                                <small className="insights-cell-sub">
                                  Einheit: {periodUnit(rightPeriod)}
                                </small>
                              </th>
                              <th scope="col">Differenz A − B</th>
                            </tr>
                          </thead>
                          <tbody>
                            {LINES.map((def) => {
                              const leftValue = leftPeriod
                                ? leftPeriod.values[def.line]
                                : null;
                              const rightValue = rightPeriod
                                ? rightPeriod.values[def.line]
                                : null;
                              const perShare =
                                def.line === "epsDiluted" ||
                                def.line === "dividendsPerShare";
                              return (
                                <tr key={def.line}>
                                  <td>
                                    {def.label}
                                    <small className="insights-cell-sub">
                                      {def.group}
                                      {perShare ? " · je Aktie" : ""}
                                    </small>
                                  </td>
                                  <td>
                                    {leftPeriod ? (
                                      <StatementValue
                                        value={leftValue}
                                        locale={profile.locale}
                                        unit={
                                          perShare
                                            ? "je Aktie"
                                            : periodUnit(leftPeriod)
                                        }
                                      />
                                    ) : (
                                      <Dash />
                                    )}
                                  </td>
                                  <td>
                                    {rightPeriod ? (
                                      <StatementValue
                                        value={rightValue}
                                        locale={profile.locale}
                                        unit={
                                          perShare
                                            ? "je Aktie"
                                            : periodUnit(rightPeriod)
                                        }
                                      />
                                    ) : (
                                      <Dash />
                                    )}
                                  </td>
                                  <td>
                                    <DeltaCell
                                      left={leftValue}
                                      right={rightValue}
                                      ok={canCompare}
                                      locale={profile.locale}
                                    />
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      {leftPeriod && (
                        <div className="insights-computed">
                          <h3>
                            Berechnete Margen ·{" "}
                            {leftPeriod.fiscalPeriod ?? leftPeriod.periodEnd}
                          </h3>
                          <ComputedRatios
                            period={leftPeriod}
                            profile={profile}
                          />
                          <p className="insights-fineprint">
                            Berechnete Kennzahlen aus den gemeldeten Werten der
                            gewählten Periode; keine Schätzungen. Negative oder
                            fehlende Eingaben ergeben keine Kennzahl.
                          </p>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </section>

              <section
                className="insights-card insights-earnings-table-card"
                aria-label="Earnings-Termine und Schätzungen"
              >
                <PanelHeader
                  title="Earnings-Termine"
                  subtitle={`${active} · Datum, Zeitlage und Status getrennt · lokale Zeit ${p.zone}`}
                  actions={
                    <Button
                      type="button"
                      className="insights-small-btn"
                      onClick={() => go("D25")}
                    >
                      Kalender <ArrowUpRight aria-hidden="true" />
                    </Button>
                  }
                />
                <div className="insights-card-body">
                  {data.earnings.length === 0 ? (
                    <EmptyState title="Keine Earnings-Termine geladen.">
                      Es wurden keine Termine für {active} geliefert.
                      Fehlende Termine werden nicht als bestätigt oder geschätzt
                      dargestellt; Hinweise stehen in den Datenlücken.
                    </EmptyState>
                  ) : (
                    <div className="insights-table-scroll">
                      <table className="insights-table insights-earnings-table">
                        <thead>
                          <tr>
                            <th scope="col">Termin (lokal)</th>
                            <th scope="col">Status</th>
                            <th scope="col">Zeitlage</th>
                            <th scope="col">Periode</th>
                            <th scope="col">EPS-Schätzung</th>
                            <th scope="col">EPS ist</th>
                            <th scope="col">Umsatz-Schätzung</th>
                            <th scope="col">Umsatz ist</th>
                            <th scope="col">Quelle / Stand</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.earnings.map((event, index) => (
                            <EarningsRow
                              key={`${event.symbol}-${event.date ?? "?"}-${event.time ?? index}`}
                              event={event}
                              profile={profile}
                            />
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <p className="insights-fineprint">
                    „Bestätigt“ nur bei entsprechender Quellenangabe;
                    „geschätzt“ kennzeichnet erwartete Termine oder Schätzwerte;
                    „unbekannt“ bleibt als solches sichtbar. Datum ohne Uhrzeit
                    wird nicht in eine lokale Uhrzeit umgerechnet. EPS-Angaben
                    je Aktie, Umsatz in Berichtswährung.
                  </p>
                </div>
              </section>

              <GapList
                gaps={data.gaps}
                title="Datenlücken & Hinweise (Fundamentaldaten)"
              />
              <div className="insights-page-footer">
                <AsOf
                  ms={data.asOf}
                  profile={profile}
                  label="Datenstand der Finanzdaten"
                />
                <span>
                  Abgerufen {fmtDate(data.generatedAt, profile)} · Symbol{" "}
                  {data.symbol}
                </span>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
