import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ArrowUpRight,
  Bell,
  CalendarDays,
  ChartCandlestick,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  ListFilter,
  Newspaper,
  Plus,
  Settings2,
  Sparkles,
  Star,
  Wallet,
  X,
} from "lucide-react";
import { symbols as watchlistSchema, type Profile } from "@tapebell/contracts";
import { Button, Modal, Tool } from "@tapebell/ui";
import { api, bars, type FeatureProps, type Series } from "../feature";
import { SymbolSearchPanel } from "../market/components";
import { EChart, Sparkline, VelaChart, CHART_COLORS } from "./charts";
import { PineChances } from "./PineChances";
import {
  EARNINGS_SESSION_LABELS,
  EARNINGS_STATUS_LABELS,
  SESSION_STATE_LABELS,
  fmtAge,
  fmtCompact,
  fmtCount,
  fmtDate,
  detailMessage,
  fmtDateOnly,
  fmtMoney,
  fmtNumber,
  fmtPrice,
  fmtQuantity,
  fmtSignedPercent,
  fmtTime,
  loadSessionState,
  messageOf,
  openChart,
  openScreenerRule,
  operatorLabel,
  saveSessionState,
  sentimentToneClass,
  toneClass,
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
import type {
  AlertItem,
  DashboardData,
  DashboardPreferences,
  EarningsEvent,
  ModuleId,
  NewsItem,
  NewsResponse,
  OpportunitiesResponse,
  OpportunityHit,
  PerformanceResponse,
  PreferencesResponse,
  RiskItem,
  SeenResponse,
  WatchlistRow,
  WatchlistSort,
} from "./types";

const DEFAULT_PREFS: DashboardPreferences = {
  version: 1,
  moduleOrder: [
    "metrics",
    "watchlist",
    "chart",
    "today",
    "opportunities",
    "news",
  ],
  hiddenModules: [],
  watchlistSort: "custom",
};

const MODULE_LABELS: Record<ModuleId, string> = {
  metrics: "Kennzahlen & Marktstimmung",
  watchlist: "Watchlist",
  chart: "Chart",
  today: "Heute wichtig & Earnings",
  opportunities: "Chancen aus gespeicherten Filtern",
  news: "Nachrichten",
};

const CHART_INTERVALS = ["D", "W", "M"] as const;
type ChartInterval = (typeof CHART_INTERVALS)[number];

function safeEventId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9:_.^/-]/g, "_").slice(0, 160);
}

function shortSource(source: string | null): string {
  if (!source) return "ohne Quelle";
  if (/yfinance/i.test(source)) return "yfinance";
  if (/alpaca/i.test(source)) return "Alpaca";
  return source.split(" (")[0].split(" · ")[0].slice(0, 18);
}

function formatTriggerValue(
  field: string,
  value: number | boolean | null,
  unit: string | null,
  locale: string,
): string {
  if (value === null) return "fehlt";
  if (typeof value === "boolean") return value ? "ja" : "nein";
  if (unit === "%") return `${fmtNumber(value, locale, 2)} %`;
  if (unit === "x") return `${fmtNumber(value, locale, 2)}×`;
  if (field === "volume" || field === "avgVolume20")
    return `${fmtCompact(value, locale)} Stück`;
  if (field === "dollarVolume") return fmtCompact(value, locale);
  if (field === "rsi14") return `${fmtNumber(value, locale, 1)} Punkte`;
  return fmtNumber(value, locale, 2);
}

function EarningsBadges({ event }: { event: EarningsEvent }) {
  return (
    <>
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
      <Badge tone="neutral">
        {EARNINGS_SESSION_LABELS[event.session] ?? event.session}
      </Badge>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Chart modules                                                       */
/* ------------------------------------------------------------------ */

function SymbolChart({
  symbol,
  interval,
  profile,
  quote,
  mark,
  go,
}: {
  symbol: string;
  interval: ChartInterval;
  profile: LocaleProfile;
  quote: WatchlistRow | undefined;
  mark: { time: number; label: string } | null;
  go: FeatureProps["go"];
}) {
  const resource = useResource<Series>(
    `insights:bars:${symbol}:${interval}`,
    (signal) => bars(symbol, interval, signal),
    18_000,
  );
  const data = resource.data;
  const list = data?.bars ?? [];
  const lastBar = list.length ? list[list.length - 1] : null;
  return (
    <div className="insights-chart-body">
      {resource.loading && !data && (
        <Loading
          label={`Kursbars für ${symbol} (${interval}) werden geladen …`}
        />
      )}
      {resource.error && (
        <ErrorNote
          message={resource.error}
          onRetry={resource.reload}
          stale={resource.stale}
        />
      )}
      {data && list.length === 0 && (
        <EmptyState
          icon={<ChartCandlestick aria-hidden="true" />}
          title="Keine Kursbars geladen"
        >
          Die Marktroute lieferte für {symbol} im Intervall {interval} keine
          Bars. Quelle: {data.feed || "unbekannt"}.
        </EmptyState>
      )}
      {data && list.length > 0 && (
        <>
          <div className="insights-vela-box">
            <VelaChart
              symbol={symbol}
              bars={list}
              interval={interval}
              locale={profile.locale}
              clock24={profile.clock24}
              markTime={mark?.time ?? null}
              markLabel={mark?.label ?? null}
            />
          </div>
          <div className="insights-chart-meta">
            <span>
              Bars: {data.feed || "unbekannt"} ·{" "}
              {data.currency || "Währung unbekannt"} ·{" "}
              {data.delayed ? "verzögert" : "nicht verzögert"}
            </span>
            <span>
              {list.length} Bars · letzte Bar{" "}
              {lastBar ? fmtDate(lastBar.time, profile) : "—"}
              {quote?.time ? ` · Quote ${fmtDate(quote.time, profile)}` : ""}
            </span>
            {mark && (
              <span>
                Markierung: {mark.label} · {fmtDate(mark.time, profile)}
              </span>
            )}
          </div>
        </>
      )}
      <div className="insights-chart-foot">
        <a
          className="insights-link"
          href="https://github.com/LuxAlgo/Vela"
          target="_blank"
          rel="noopener noreferrer"
        >
          Charts: Vela™ <ExternalLink aria-hidden="true" />
        </a>
        <Button
          type="button"
          className="insights-small-btn"
          onClick={() =>
            openChart(go, symbol, {
              interval,
              feed: quote?.feed ?? null,
              source: quote?.source ?? null,
              markTime: mark?.time ?? null,
              markLabel: mark?.label ?? null,
            })
          }
        >
          Chart öffnen <ArrowUpRight aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

function PerformanceChart({
  benchmark,
  profile,
  privacy,
  go,
}: {
  benchmark: string;
  profile: LocaleProfile;
  privacy: boolean;
  go: FeatureProps["go"];
}) {
  const [range, setRange] = useState("1M");
  const resource = useResource<PerformanceResponse>(
    `insights:performance:${range}:${benchmark}:${profile.currency}`,
    (signal) =>
      api<PerformanceResponse>(
        `insights/performance?${new URLSearchParams({ range, benchmark, currency: profile.currency })}`,
        undefined,
        signal,
      ),
    20_000,
  );
  const data = resource.data;
  const option = useMemo(() => {
    if (!data?.available) return null;
    return {
      backgroundColor: "transparent",
      color: [CHART_COLORS.accent, CHART_COLORS.warn],
      tooltip: {
        trigger: "axis" as const,
        backgroundColor: CHART_COLORS.field,
        borderColor: "#34353b",
        textStyle: { color: CHART_COLORS.text },
      },
      legend: {
        top: 0,
        textStyle: { color: CHART_COLORS.muted },
        data: ["Depot", data.benchmark],
      },
      grid: { left: 58, right: 18, top: 32, bottom: 28 },
      xAxis: {
        type: "time" as const,
        axisLabel: { color: CHART_COLORS.muted, fontSize: 10 },
        axisLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      yAxis: {
        type: "value" as const,
        scale: true,
        axisLabel: {
          color: CHART_COLORS.muted,
          fontSize: 10,
          formatter: (value: number) =>
            data.unit === "percent"
              ? `${fmtNumber(value, profile.locale, 1)} %`
              : fmtNumber(value, profile.locale, 0),
        },
        splitLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      series: [
        {
          name: "Depot",
          type: "line" as const,
          showSymbol: false,
          connectNulls: false,
          data: data.series.map((point) => [point.time, point.portfolio]),
          lineStyle: { width: 2 },
        },
        {
          name: data.benchmark,
          type: "line" as const,
          showSymbol: false,
          connectNulls: false,
          data: data.series.map((point) => [point.time, point.benchmark]),
          lineStyle: { width: 1.6, type: "dashed" as const },
        },
      ],
    };
  }, [data, profile.locale]);

  return (
    <div className="insights-chart-body">
      <div className="insights-chart-toolbar">
        <div
          className="insights-segmented"
          role="group"
          aria-label="Zeitraum Depotentwicklung"
        >
          {["1W", "1M", "3M", "6M", "1Y"].map((value) => (
            <Button
              key={value}
              type="button"
              aria-pressed={range === value}
              className={range === value ? "insights-seg-active" : ""}
              onClick={() => setRange(value)}
            >
              {value}
            </Button>
          ))}
        </div>
        <span className="insights-muted">Benchmark: {benchmark}</span>
      </div>
      {privacy && (
        <EmptyState title="Privatsphäre-Modus aktiv">
          Geldbeträge der Depotentwicklung werden für Bildschirmfreigaben
          ausgeblendet. Prozente und Kennzahlen bleiben in den Modulen sichtbar.
        </EmptyState>
      )}
      {!privacy && resource.loading && !data && (
        <Loading label="Depotentwicklung wird geladen …" />
      )}
      {!privacy && resource.error && (
        <ErrorNote
          message={resource.error}
          onRetry={resource.reload}
          stale={resource.stale}
        />
      )}
      {!privacy && data && !data.available && (
        <EmptyState
          icon={<ChartCandlestick aria-hidden="true" />}
          title="Depotentwicklung nicht verfügbar"
        >
          {data.reason ??
            "Die historische Depotentwicklung ist nicht verfügbar."}{" "}
          Die Watchlist und der Vela-Kurschart bleiben nutzbar.
          <div className="insights-btn-row">
            <Button type="button" onClick={() => go("D13")}>
              Portfolio öffnen
            </Button>
            <Button type="button" onClick={() => go("D24")}>
              Risiko öffnen
            </Button>
          </div>
        </EmptyState>
      )}
      {!privacy && data?.available && option && (
        <>
          <EChart
            option={option}
            height={286}
            ariaLabel={`Depotentwicklung gegen ${data.benchmark} im Zeitraum ${range}`}
          />
          <div className="insights-chart-meta">
            <span>
              Quelle: {data.source ?? "finance.performance"} ·{" "}
              {data.currency ?? profile.currency} · Methode:{" "}
              {data.method ?? "nicht angegeben"}
            </span>
            <span>
              Stand der Reihe:{" "}
              {fmtDate(
                data.series[data.series.length - 1]?.time ?? null,
                profile,
              )}
            </span>
          </div>
        </>
      )}
      <div className="insights-chart-foot">
        <span className="insights-muted">
          Quelle: Depotentwicklung · Einheit:{" "}
          {data?.unit === "percent"
            ? "indexierte Prozent (Start = 0 %)"
            : data?.unit === "value"
              ? "indexierter Wert"
              : "Wert"}
          {" · "}Keine Schätzung aus aktuellen Positionen.
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Metrics                                                             */
/* ------------------------------------------------------------------ */

function DashboardMetrics({
  data,
  profile,
  go,
}: {
  data: DashboardData | null;
  profile: LocaleProfile;
  go: FeatureProps["go"];
}) {
  const portfolio = data?.portfolio;
  const sentiment = data?.sentiment;
  const indices = data?.indices ?? [];
  const privacy = profile.privacy;
  const coverageText = sentiment
    ? `Indizes ${sentiment.components.indices.coverage}/${sentiment.components.indices.total}; Marktbreite ${sentiment.components.breadth.advancers} Gewinner / ${sentiment.components.breadth.decliners} Verlierer (${(sentiment.components.breadth.coverage * 100).toFixed(0)} % Abdeckung, ${sentiment.components.breadth.total} Titel); Volatilität ${sentiment.components.volatility.symbol} ${sentiment.components.volatility.available && sentiment.components.volatility.level !== null ? fmtNumber(sentiment.components.volatility.level, profile.locale, 2) : "fehlt"}.`
    : "Marktstimmung wird geladen.";

  return (
    <section
      className="insights-card insights-metrics-card"
      aria-label="Kennzahlen"
    >
      <div className="insights-metrics">
        <div className="insights-metric">
          <span className="insights-metric-label">Depotwert</span>
          <strong className="insights-metric-value">
            {portfolio?.available
              ? fmtMoney(portfolio.value, portfolio.currency, profile)
              : "—"}
          </strong>
          <small>
            {!portfolio
              ? "Depot wird geladen …"
              : !portfolio.available
                ? "Kein Depot verfügbar oder Depotübersicht nicht erreichbar."
                : portfolio.value === null
                  ? "Wert nicht gemeldet"
                  : `${portfolio.currency ?? "Währung unbekannt"} · Stand ${fmtDate(portfolio.asOf, profile)}`}
          </small>
          <Button
            type="button"
            className="insights-metric-link"
            onClick={() => go("D13")}
            aria-label="Portfolio-Details öffnen"
          >
            Details <ArrowUpRight aria-hidden="true" />
          </Button>
        </div>
        <div className="insights-metric">
          <span className="insights-metric-label">Tagesergebnis</span>
          <strong
            className={`insights-metric-value ${toneClass(portfolio?.day ?? null)}`}
          >
            {portfolio?.available
              ? portfolio.day === null
                ? "—"
                : `${fmtMoney(portfolio.day, portfolio.currency, profile)} · ${fmtSignedPercent(portfolio.dayPercent, profile.locale)}`
              : "—"}
          </strong>
          <small>
            {!portfolio
              ? "Depot wird geladen …"
              : !portfolio.available
                ? "Kein Depot · keine erfundenen Gewinne."
                : portfolio.day === null
                  ? "Tagesergebnis nicht gemeldet"
                  : `Vergleich Vortagesschluss · Abruf ${fmtDate(portfolio.asOf, profile)}; Ein-/Auszahlungen berücksichtigt.`}
          </small>
          <Button
            type="button"
            className="insights-metric-link"
            onClick={() => go(portfolio?.available ? "D24" : "D13")}
            aria-label="Risiko oder Portfolio öffnen"
          >
            {portfolio?.available ? "Risiko" : "Position anlegen"}{" "}
            <ArrowUpRight aria-hidden="true" />
          </Button>
        </div>
        <div className="insights-metric insights-metric-indices">
          <span className="insights-metric-label">Marktindizes</span>
          {indices.length === 0 ? (
            <strong className="insights-metric-value insights-muted">
              Keine Indexdaten
            </strong>
          ) : (
            <div className="insights-index-strip">
              {indices.map((index) => (
                <span key={index.symbol} className="insights-index-item">
                  <b>{index.label}</b>
                  <span>
                    {index.price === null
                      ? "—"
                      : fmtNumber(index.price, profile.locale, 2)}
                  </span>
                  <em className={toneClass(index.changePercent)}>
                    {fmtSignedPercent(index.changePercent, profile.locale)}
                  </em>
                </span>
              ))}
            </div>
          )}
          <small>
            {indices.length
              ? `Stand ${fmtDate(indices.find((i) => i.time !== null)?.time ?? null, profile)} · Quelle ${indices.find((i) => i.price !== null)?.source ?? "nicht verfügbar"}`
              : "Keine Indexdaten konfiguriert."}
          </small>
          <Button
            type="button"
            className="insights-metric-link"
            onClick={() => go("D08")}
            aria-label="Marktübersicht öffnen"
          >
            Märkte <ArrowUpRight aria-hidden="true" />
          </Button>
        </div>
        <div className="insights-metric insights-metric-sentiment">
          <span className="insights-metric-label">Marktstimmung</span>
          <strong
            className={`insights-metric-value insights-metric-text ${sentiment?.label ? sentimentToneClass(sentiment.label, sentiment.score) : "insights-muted"}`}
          >
            {sentiment?.label ?? "wird geladen …"}
          </strong>
          <small>
            {sentiment
              ? `Basis: ${sentiment.basis === "market" ? "Markt" : sentiment.basis === "watchlist" ? "nur Watchlist" : "keine Daten"}${sentiment.score !== null ? ` · Score ${fmtNumber(sentiment.score, profile.locale, 2)}` : ""} · Stand ${fmtDate(sentiment.asOf, profile)} · Quellen ${sentiment.sources.length ? sentiment.sources.join(", ") : "keine"}`
              : "Keine Marktdaten"}
          </small>
          <Button
            type="button"
            className="insights-metric-link"
            onClick={() => go("D08")}
            aria-label="Marktstimmung und Abdeckung öffnen"
          >
            Abdeckung <ArrowUpRight aria-hidden="true" />
          </Button>
        </div>
      </div>
      {sentiment && (
        <details className="insights-sentiment-details">
          <summary>Stimmung erklärt · {coverageText}</summary>
          <p>{sentiment.method}</p>
          <p>
            Datenuniversum:{" "}
            {data?.universe.configured
              ? data.universe.totalKnown
                ? `${data.universe.name} (${data.universe.entriesLoaded < data.universe.total ? `${data.universe.entriesLoaded} von ${data.universe.total} Titeln als Stichprobe geladen` : `${data.universe.total} Titel`}, Quelle ${data.universe.source})`
                : `${data.universe.name} (${data.universe.entriesLoaded} Titel als Stichprobe geladen, Gesamtzahl unbekannt; Quelle ${data.universe.source})`
              : "kein Marktuniversum konfiguriert"}
            .
            {sentiment.components.breadth.reason
              ? ` Marktbreite: ${sentiment.components.breadth.reason}`
              : ""}
            {sentiment.components.volatility.reason
              ? ` Volatilität: ${sentiment.components.volatility.reason}`
              : ""}
            {sentiment.components.indices.missing.length
              ? ` Fehlende Indizes: ${sentiment.components.indices.missing.join(", ")}.`
              : ""}{" "}
            Fehlende Komponenten werden nicht als neutrales Signal gewertet.{" "}
            {privacy ? "Privatsphäre-Modus: Geldbeträge sind verborgen." : ""}
          </p>
        </details>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Watchlist                                                           */
/* ------------------------------------------------------------------ */

function WatchlistPanel({
  p,
  dash,
  selected,
  sort,
  onSelect,
  onOpen,
  onRemove,
  onAdd,
  onSort,
  sorting,
  busy,
  go,
}: {
  p: Profile;
  dash: DashboardData | null;
  selected: string;
  sort: WatchlistSort;
  onSelect: (symbol: string) => void;
  onOpen: (symbol: string, quote?: WatchlistRow) => void;
  onRemove: (symbol: string) => void;
  onAdd: () => void;
  onSort: (sort: WatchlistSort) => void;
  sorting: boolean;
  busy: boolean;
  go: FeatureProps["go"];
}) {
  const symbols = p.watchlist;
  const rows = useMemo(() => {
    const map = new Map(
      (dash?.watchlist ?? []).map((row) => [row.symbol, row]),
    );
    const entries = symbols.map((symbol, index) => ({
      symbol,
      index,
      row: map.get(symbol) ?? null,
    }));
    if (sort === "custom") return entries;
    const factor = sort === "change-asc" ? 1 : -1;
    return [...entries].sort((a, b) => {
      const av = a.row?.changePercent;
      const bv = b.row?.changePercent;
      if (av === null || av === undefined)
        return bv === null || bv === undefined ? a.index - b.index : 1;
      if (bv === null || bv === undefined) return -1;
      return av === bv ? a.index - b.index : (av - bv) * factor;
    });
  }, [dash, symbols, sort]);

  return (
    <section
      className="insights-card insights-watchlist"
      aria-label="Watchlist"
    >
      <PanelHeader
        title="Watchlist"
        subtitle={`${symbols.length} Symbole · ${p.market}`}
        actions={
          <Tool label="Symbol hinzufügen" onClick={onAdd}>
            <Plus aria-hidden="true" />
          </Tool>
        }
      />
      <div className="insights-watch-toolbar">
        <label className="insights-inline-field">
          <span>Sortierung</span>
          <select
            aria-label="Watchlist sortieren"
            value={sort}
            disabled={sorting}
            onChange={(event) => onSort(event.target.value as WatchlistSort)}
          >
            <option value="custom">Eigene Reihenfolge</option>
            <option value="change-desc">Tagesänderung absteigend</option>
            <option value="change-asc">Tagesänderung aufsteigend</option>
          </select>
        </label>
      </div>
      {symbols.length === 0 ? (
        <EmptyState
          icon={<Star aria-hidden="true" />}
          title="Deine Watchlist ist leer."
          action={
            <Button type="button" onClick={onAdd}>
              <Plus aria-hidden="true" /> Symbol hinzufügen
            </Button>
          }
        >
          Wähle Symbole aus, um Kurse, Sparklines und Alarme im Dashboard zu
          sehen.
        </EmptyState>
      ) : (
        <div className="insights-table-scroll insights-watch-scroll">
          <table className="insights-table insights-watch-table">
            <thead>
              <tr>
                <th scope="col">Symbol</th>
                <th scope="col">Kurs</th>
                <th scope="col">Tag</th>
                <th scope="col">Verlauf</th>
                <th scope="col">Alarm</th>
                <th scope="col">
                  <span className="insights-sr">Aktion</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ symbol, row }) => {
                const active = row?.alerts.active ?? 0;
                return (
                  <tr
                    key={symbol}
                    className={selected === symbol ? "insights-chosen" : ""}
                    onClick={() => onSelect(symbol)}
                    onDoubleClick={() => onOpen(symbol, row ?? undefined)}
                  >
                    <td>
                      <button
                        type="button"
                        className="insights-symbol-btn"
                        onClick={(event) => {
                          event.stopPropagation();
                          onSelect(symbol);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            onOpen(symbol, row ?? undefined);
                          }
                        }}
                        aria-label={`${symbol} ${selected === symbol ? "ausgewählt" : "auswählen"}; Enter öffnet den Chart`}
                        title="Klicken zum Auswählen, Doppelklick oder Enter öffnet den Chart"
                      >
                        {symbol}
                      </button>
                    </td>
                    <td>
                      {row && row.price !== null ? (
                        fmtNumber(row.price, p.locale, 2)
                      ) : (
                        <Dash />
                      )}
                      {row && (
                        <small
                          className="insights-cell-sub"
                          title={`${row.source ?? "Quelle unbekannt"} · ${row.time ? fmtDate(row.time, p) : "Zeit unbekannt"}${row.currency ? ` · ${row.currency}` : ""}${row.delayed === true ? " · verzögert" : row.delayed === null ? " · Verzögerung unbekannt" : " · nicht verzögert"}`}
                        >
                          {shortSource(row.source)} ·{" "}
                          {row.time ? fmtTime(row.time, p) : "ohne Zeit"}
                          {row.delayed === true ? " · vz" : ""}
                        </small>
                      )}
                    </td>
                    <td className={toneClass(row?.changePercent ?? null)}>
                      {row && row.changePercent !== null ? (
                        fmtSignedPercent(row.changePercent, p.locale)
                      ) : (
                        <Dash />
                      )}
                    </td>
                    <td>
                      <Sparkline
                        values={row?.sparkline ?? null}
                        width={58}
                        height={20}
                        label={`${symbol} Sparkline`}
                      />
                    </td>
                    <td>
                      {active > 0 ? (
                        <Badge
                          tone="info"
                          title={`${active} aktive Alarme${row?.alerts.lastEventAt ? `, letztes Ereignis ${fmtDate(row.alerts.lastEventAt, p)}` : ""}`}
                        >
                          <Bell aria-hidden="true" /> {active}
                        </Badge>
                      ) : (
                        <span
                          className="insights-muted"
                          title="Keine aktiven Alarme"
                        >
                          —
                        </span>
                      )}
                    </td>
                    <td>
                      <Tool
                        label={`${symbol} entfernen`}
                        disabled={busy}
                        onClick={(event) => {
                          event.stopPropagation();
                          onRemove(symbol);
                        }}
                      >
                        <X aria-hidden="true" />
                      </Tool>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {dash && dash.gaps.some((g) => g.area === "watchlist") && (
        <GapList
          gaps={dash.gaps.filter((g) => g.area === "watchlist")}
          title="Hinweise zur Watchlist"
        />
      )}
      <div className="insights-card-foot">
        <AsOf
          ms={dash?.lastSuccessAt ?? null}
          profile={p}
          label="Letzter erfolgreicher Datenabruf"
        />
        <Button
          type="button"
          className="insights-small-btn"
          onClick={() => go("D01")}
        >
          Chart-Workspace <ArrowUpRight aria-hidden="true" />
        </Button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Completed earnings helper                                           */
/* ------------------------------------------------------------------ */

function nextEarningsFor(
  symbol: string,
  earnings: EarningsEvent[],
): EarningsEvent | null {
  return earnings.find((event) => event.symbol === symbol) ?? null;
}

/* ------------------------------------------------------------------ */
/* Today stack                                                         */
/* ------------------------------------------------------------------ */

type TodayTab = "alerts" | "orders" | "risks" | "feeds";

function TodayPanel({
  data,
  profile,
  go,
  seenIds,
  onMarkSeen,
  onOpenAlert,
}: {
  data: DashboardData | null;
  profile: LocaleProfile;
  go: FeatureProps["go"];
  seenIds: Set<string>;
  onMarkSeen: (
    events: { id: string; time: number }[],
    advance?: boolean,
  ) => Promise<boolean>;
  onOpenAlert: (alert: AlertItem) => void;
}) {
  const [tab, setTab] = useState<TodayTab>("alerts");
  const tabs: { id: TodayTab; label: string; count: number }[] = [
    { id: "alerts", label: "Alarme", count: data?.today.alerts.length ?? 0 },
    { id: "orders", label: "Orders", count: data?.today.orders.length ?? 0 },
    { id: "risks", label: "Risiken", count: data?.today.risks.length ?? 0 },
    {
      id: "feeds",
      label: "Feeds",
      count: data?.today.feedFailures.length ?? 0,
    },
  ];
  const [working, setWorking] = useState<string | null>(null);

  async function markAlert(alert: AlertItem) {
    if (alert.lastEventAt === null) return;
    const id = safeEventId(`alert-${alert.id}-${alert.lastEventAt}`);
    setWorking(id);
    await onMarkSeen([{ id, time: alert.lastEventAt }], false);
    setWorking(null);
  }

  return (
    <div className="insights-today-stack">
      <section
        className="insights-card insights-today"
        aria-label="Heute wichtig"
      >
        <PanelHeader
          title="Heute wichtig"
          subtitle="Eigene Alarme, Paper-Orders und Risiken zuerst"
          actions={
            <Button
              type="button"
              className="insights-small-btn"
              onClick={() => go("D06")}
            >
              Alarme <ArrowUpRight aria-hidden="true" />
            </Button>
          }
        />
        <div
          className="insights-tabs"
          role="tablist"
          aria-label="Heute wichtig"
        >
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={
                tab === item.id
                  ? "insights-tab insights-tab-active"
                  : "insights-tab"
              }
              onClick={() => setTab(item.id)}
            >
              {item.label} <span>{item.count}</span>
            </button>
          ))}
        </div>
        <div className="insights-today-body" role="tabpanel">
          {!data && <Loading label="Heute wichtig wird geladen …" />}
          {data && tab === "alerts" && (
            <>
              {data.today.alerts.length === 0 ? (
                <EmptyState
                  icon={<Bell aria-hidden="true" />}
                  title="Keine aktiven Alarme."
                >
                  Lege unter „Alarme“ eine Regel an.
                </EmptyState>
              ) : (
                <ul className="insights-item-list">
                  {data.today.alerts.map((alert) => {
                    const eventId =
                      alert.lastEventAt !== null
                        ? safeEventId(`alert-${alert.id}-${alert.lastEventAt}`)
                        : null;
                    const read = eventId ? seenIds.has(eventId) : false;
                    return (
                      <li key={alert.id} className="insights-today-item">
                        <div className="insights-item-head">
                          <strong>{alert.title}</strong>
                          <span className="insights-item-actions">
                            {alert.kind && (
                              <Badge tone="neutral">
                                {alert.kind === "pine" ? "Pine" : "Preis"}
                              </Badge>
                            )}
                            {alert.enabled === false ? (
                              <Badge tone="muted">inaktiv</Badge>
                            ) : (
                              <Badge tone="info">aktiv</Badge>
                            )}
                          </span>
                        </div>
                        <p className="insights-item-meta">
                          {alert.symbol ? `${alert.symbol} · ` : ""}
                          {alert.checker
                            ? `Prüfung ${alert.checker === "companion" ? "serverseitig" : "im Browser"} · `
                            : ""}
                          {alert.lastEventAt !== null
                            ? `Letztes Ereignis ${fmtDate(alert.lastEventAt, profile)} (${fmtAge(alert.lastEventAt)})`
                            : "Kein Ereignis gespeichert"}
                          {alert.lastCheck !== null
                            ? ` · Letzte Prüfung ${fmtDate(alert.lastCheck, profile)}`
                            : " · Letzte Prüfung unbekannt"}
                        </p>
                        {(alert.status || alert.error || alert.lastMessage) && (
                          <p className="insights-item-detail">
                            {alert.lastMessage ??
                              (alert.lastValue !== null
                                ? `Wert ${fmtNumber(alert.lastValue, profile.locale, 4)}`
                                : "")}
                            {alert.status ? `Status: ${alert.status}` : ""}
                            {alert.status && alert.error ? " · " : ""}
                            {alert.error ? `Fehler: ${alert.error}` : ""}
                          </p>
                        )}
                        <div className="insights-item-actions">
                          {alert.symbol && (
                            <Button
                              type="button"
                              className="insights-small-btn"
                              onClick={() => onOpenAlert(alert)}
                            >
                              Im Chart öffnen
                            </Button>
                          )}
                          {eventId &&
                            alert.lastEventAt !== null &&
                            (read ? (
                              <Badge tone="muted">
                                <Check aria-hidden="true" /> Gelesen
                              </Badge>
                            ) : (
                              <Button
                                type="button"
                                className="insights-small-btn"
                                disabled={working === eventId}
                                onClick={() => void markAlert(alert)}
                              >
                                Gelesen
                              </Button>
                            ))}
                          {alert.enabled !== false && (
                            <Button
                              type="button"
                              className="insights-small-btn insights-danger-quiet"
                              onClick={() => go("D06")}
                              title="Alarmregel wird unter „Alarme“ verwaltet."
                            >
                              Alarm deaktivieren
                            </Button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="insights-fineprint">
                „Gelesen“ speichert nur den Lesestand. „Alarm deaktivieren“ ist
                eine getrennte Aktion unter „Alarme“ und ändert keine Regel im
                Dashboard.
              </p>
            </>
          )}
          {data && tab === "orders" && (
            <>
              {data.today.orders.length === 0 ? (
                <EmptyState title="Keine offenen Paper-Orders.">
                  Offene Orders erscheinen hier aus der Paper-Simulation.
                  Orderprüfung und Verwaltung liegen unter „Orders“; das
                  Dashboard sendet keine Orders.
                </EmptyState>
              ) : (
                <ul className="insights-item-list">
                  {data.today.orders.map((order) => (
                    <li
                      key={`${order.account}-${order.id}`}
                      className="insights-today-item"
                    >
                      <div className="insights-item-head">
                        <strong>{order.instrument}</strong>
                        <Badge
                          tone={
                            order.state.toLowerCase().includes("part")
                              ? "warn"
                              : "info"
                          }
                        >
                          {order.state}
                        </Badge>
                      </div>
                      <p className="insights-item-meta">
                        Konto{" "}
                        {order.accountName
                          ? `${order.accountName} (${order.accountMode === "replay" ? "Replay" : "Paper"})`
                          : order.account}{" "}
                        · angelegt {fmtDate(order.createdAt, profile)} (
                        {fmtAge(order.createdAt)})
                        {order.updatedAt
                          ? ` · aktualisiert ${fmtDate(order.updatedAt, profile)}`
                          : ""}
                      </p>
                      <p className="insights-item-detail">
                        Parameter:{" "}
                        {!order.parameters || typeof order.parameters !== "object"
                          ? "nicht lesbar"
                          : Object.entries(order.parameters)
                              .filter(([, value]) => value !== null && value !== undefined && value !== "")
                              .map(([key, value]) => `${key}: ${typeof value === "object" ? "…" : String(value)}`)
                              .join(" · ")
                              .slice(0, 160)}
                        {order.voidedQuantity &&
                        Number(order.voidedQuantity) > 0
                          ? ` · storniert ${order.voidedQuantity}`
                          : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              <Button
                type="button"
                className="insights-small-btn"
                onClick={() => go("D10")}
              >
                Orders öffnen <ArrowUpRight aria-hidden="true" />
              </Button>
            </>
          )}
          {data && tab === "risks" && (
            <>
              {!data.portfolio.available && (
                <p className="insights-inline-gap" role="note">
                  Kein Depotwert verfügbar:{" "}
                  {data.portfolio.gap ?? "Depotübersicht fehlt."} Risiken
                  können nicht aus Positionen berechnet werden.
                </p>
              )}
              {data.today.risks.length === 0 ? (
                <EmptyState
                  title={
                    data.portfolio.available
                      ? "Keine berechneten Risiken."
                      : "Risikodaten nicht verfügbar."
                  }
                >
                  {data.portfolio.available
                    ? "Aus den gemeldeten Positionswerten ergeben sich keine Konzentrations- oder Bewertungslücken. Vollständige Risikokennzahlen folgen unter „Risiko“."
                    : "Die vollständige Risikoübersicht bleibt separat; fehlende Daten bleiben sichtbar."}
                </EmptyState>
              ) : (
                <ul className="insights-item-list">
                  {data.today.risks.map((risk: RiskItem) => (
                    <li key={risk.id} className="insights-today-item">
                      <div className="insights-item-head">
                        <strong>{risk.title}</strong>
                        <Badge
                          tone={risk.severity === "warning" ? "warn" : "info"}
                        >
                          {risk.severity === "warning" ? "Warnung" : "Hinweis"}
                        </Badge>
                      </div>
                      <p className="insights-item-detail">{risk.detail}</p>
                    </li>
                  ))}
                </ul>
              )}
              <Button
                type="button"
                className="insights-small-btn"
                onClick={() => go("D24")}
              >
                Risiko öffnen <ArrowUpRight aria-hidden="true" />
              </Button>
            </>
          )}
          {data && tab === "feeds" && (
            <>
              {data.today.feedFailures.length === 0 ? (
                <EmptyState title="Keine Feed-Ausfälle gemeldet.">
                  Der letzte Abruf meldete keine fehlenden Quellen. Einzelne
                  Datenlücken stehen unten unter „Datenlücken & Hinweise“.
                </EmptyState>
              ) : (
                <ul className="insights-item-list">
                  {data.today.feedFailures.map((gap, index) => (
                    <li
                      key={`${gap.area}-${gap.code}-${index}`}
                      className="insights-today-item"
                    >
                      <div className="insights-item-head">
                        <strong>{gap.area}</strong>
                        <Badge
                          tone={gap.code === "unconfigured" ? "muted" : "warn"}
                        >
                          {gap.code}
                        </Badge>
                      </div>
                      <p className="insights-item-detail">{gap.message}</p>
                      {gap.symbols && gap.symbols.length > 0 && (
                        <code className="insights-symbols-code">
                          {gap.symbols.slice(0, 12).join(", ")}
                          {gap.symbols.length > 12
                            ? ` +${gap.symbols.length - 12}`
                            : ""}
                        </code>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </section>

      <section
        className="insights-card insights-earnings"
        aria-label="Nächste Earnings"
      >
        <PanelHeader
          title="Nächste Earnings"
          subtitle="Depot und Watchlist · lokale Zeit"
          actions={
            <Button
              type="button"
              className="insights-small-btn"
              onClick={() => go("D26")}
            >
              Termine <ArrowUpRight aria-hidden="true" />
            </Button>
          }
        />
        <div className="insights-today-body">
          {!data && <Loading label="Earnings-Termine werden geladen …" />}
          {data && data.earnings.length === 0 && (
            <EmptyState
              icon={<CalendarDays aria-hidden="true" />}
              title="Keine kommenden Termine geladen."
            >
              Fehlende oder geschätzte Termine sind unten ausgewiesen; Details
              stehen unter „Termine“.
            </EmptyState>
          )}
          {data && data.earnings.length > 0 && (
            <ul className="insights-earnings-list">
              {data.earnings.slice(0, 6).map((event, index) => (
                <li
                  key={`${event.symbol}-${event.date ?? "?"}-${event.time ?? index}`}
                >
                  <div className="insights-earnings-when">
                    <strong>{event.symbol}</strong>
                    <span>
                      {event.time !== null
                        ? fmtDate(event.time, profile)
                        : event.date
                          ? `${fmtDateOnly(event.date, profile.locale)} · Zeit unbekannt`
                          : "Datum unbekannt"}
                    </span>
                  </div>
                  <div className="insights-earnings-badges">
                    <EarningsBadges event={event} />
                    {event.fiscalPeriod && (
                      <Badge tone="neutral">{event.fiscalPeriod}</Badge>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {data && data.earnings.length > 6 && (
            <p className="insights-fineprint">
              {fmtCount(data.earnings.length - 6, "weiterer Termin", "weitere Termine")} unter „Termine“.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Opportunities                                                       */
/* ------------------------------------------------------------------ */

function OpportunitiesPanel({
  resource,
  earnings,
  profile,
  watchlist,
  go,
  seenIds,
  onMarkSeen,
}: {
  resource: ReturnType<typeof useResource<OpportunitiesResponse>>;
  earnings: EarningsEvent[];
  profile: LocaleProfile;
  watchlist: string[];
  go: FeatureProps["go"];
  seenIds: Set<string>;
  onMarkSeen: (
    events: { id: string; time: number }[],
    advance?: boolean,
  ) => Promise<boolean>;
}) {
  const data = resource.data;
  return (
    <section
      className="insights-card insights-opportunities"
      aria-label="Chancen"
    >
      <PanelHeader
        title="Chancen"
        subtitle={
          data
            ? `${fmtCount(data.rules, "gespeicherte Regel", "gespeicherte Regeln", "Keine gespeicherten Regeln")} · ${data.hits.length} Treffer`
            : "Aus gespeicherten Regeln"
        }
        actions={
          <Button
            type="button"
            className="insights-small-btn"
            onClick={() => go("D09")}
          >
            Regeln <ArrowUpRight aria-hidden="true" />
          </Button>
        }
      />
      <div className="insights-card-body">
        {resource.loading && !data && (
          <Loading label="Chancen werden geprüft …" />
        )}
        {resource.error && (
          <ErrorNote
            message={resource.error}
            onRetry={resource.reload}
            stale={resource.stale}
          />
        )}
        {data && data.rules === 0 && (
          <EmptyState
            icon={<ListFilter aria-hidden="true" />}
            title="Keine gespeicherten Filter."
          >
            Speichere im Screener eine Regel, zum Beispiel Ausbruch über das
            20-Tage-Hoch mit Volumenverhältnis über 1,5. Das Dashboard wendet
            sie auf Depot und Watchlist an.
          </EmptyState>
        )}
        {data && data.rules > 0 && data.hits.length === 0 && (
          <EmptyState
            icon={<ListFilter aria-hidden="true" />}
            title="Keine Treffer."
          >
            {data.rules === 1 ? "Die gespeicherte Regel trifft nicht" : `Keine der ${data.rules} gespeicherten Regeln trifft`} auf die aktuell
            geladenen Depot- und Watchlist-Symbole zu. Fehlende Historie ist in
            den Hinweisen ausgewiesen.
          </EmptyState>
        )}
        {data && data.hits.length > 0 && (
          <ul className="insights-hit-list">
            {data.hits.slice(0, 10).map((hit: OpportunityHit) => {
              const eventId = safeEventId(hit.id);
              const read = seenIds.has(eventId);
              const next = nextEarningsFor(hit.symbol, earnings);
              const triggerText = `${hit.trigger.label} ${operatorLabel(hit.trigger.operator)} ${formatTriggerValue(hit.trigger.field, hit.trigger.threshold, hit.trigger.unit, profile.locale)} · beobachtet ${formatTriggerValue(hit.trigger.field, hit.trigger.observed, hit.trigger.unit, profile.locale)}`;
              return (
                <li key={hit.id} className="insights-hit">
                  <div className="insights-hit-head">
                    <div className="insights-hit-title">
                      <button
                        type="button"
                        className="insights-symbol-btn"
                        onClick={() =>
                          openChart(go, hit.symbol, {
                            interval: "D",
                            markTime: hit.time,
                            markLabel: `${hit.ruleName}: ${triggerText}`,
                          })
                        }
                        title="Chart mit markiertem Auslösezeitpunkt öffnen"
                      >
                        {hit.symbol}
                      </button>
                      <Badge
                        tone={hit.scope === "portfolio" ? "info" : "neutral"}
                      >
                        {hit.scope === "portfolio" ? "Depot" : "Watchlist"}
                      </Badge>
                      <span className="insights-hit-rule">{hit.ruleName}</span>
                    </div>
                    <span className="insights-hit-time">
                      {hit.time !== null
                        ? `${fmtDate(hit.time, profile)} · ${fmtAge(hit.time)}`
                        : "Zeit unbekannt"}
                    </span>
                  </div>
                  <p className="insights-hit-trigger">
                    <strong>Auslöser:</strong> {triggerText}
                    {hit.conditionCount > 1
                      ? ` · ${hit.matchedConditionCount}/${hit.conditionCount} Bedingungen`
                      : ""}
                  </p>
                  <p className="insights-item-meta">
                    Datenalter:{" "}
                    {hit.dataAgeMs !== null
                      ? fmtAge(Date.now() - hit.dataAgeMs)
                      : "unbekannt"}{" "}
                    · Quelle: {hit.source}
                    {" · "}Nächste Earnings:{" "}
                    {next
                      ? `${next.time !== null ? fmtDate(next.time, profile) : next.date ? fmtDateOnly(next.date, profile.locale) : "Datum unbekannt"} (${EARNINGS_STATUS_LABELS[next.status] ?? next.status})`
                      : "Termin nicht geladen"}
                  </p>
                  <div className="insights-item-actions">
                    <Button
                      type="button"
                      className="insights-small-btn"
                      onClick={() =>
                        openChart(go, hit.symbol, {
                          interval: "D",
                          markTime: hit.time,
                          markLabel: `${hit.ruleName}: ${triggerText}`,
                        })
                      }
                    >
                      Chart öffnen
                    </Button>
                    <Button
                      type="button"
                      className="insights-small-btn"
                      onClick={() => openScreenerRule(go, hit.ruleId)}
                    >
                      Regel öffnen
                    </Button>
                    {read ? (
                      <Badge tone="muted">
                        <Check aria-hidden="true" /> Gelesen
                      </Badge>
                    ) : (
                      <Button
                        type="button"
                        className="insights-small-btn"
                        disabled={hit.time === null}
                        onClick={() => {
                          if (hit.time !== null)
                            void onMarkSeen(
                              [{ id: eventId, time: hit.time }],
                              false,
                            );
                        }}
                      >
                        Gelesen
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {data && data.hits.length > 10 && (
          <p className="insights-fineprint">
            Weitere {data.hits.length - 10} Treffer zeigt der Screener mit der
            jeweiligen Regel.
          </p>
        )}
        {data && <GapList gaps={data.gaps} title="Hinweise zu Chancen" />}
        <PineChances
          watchlist={watchlist}
          profile={profile}
          earnings={earnings}
          seenIds={seenIds}
          onMarkSeen={onMarkSeen}
          go={go}
        />
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* News                                                                */
/* ------------------------------------------------------------------ */

function NewsPanel({
  resource,
  profile,
  seenIds,
  onMarkSeen,
}: {
  resource: ReturnType<typeof useResource<NewsResponse>>;
  profile: LocaleProfile;
  seenIds: Set<string>;
  onMarkSeen: (
    events: { id: string; time: number }[],
    advance?: boolean,
  ) => Promise<boolean>;
}) {
  const data = resource.data;
  const noSymbols =
    data?.gaps.some(
      (gap) =>
        gap.code === "unconfigured" &&
        /Keine Symbole|Watchlist|Depot/.test(gap.message),
    ) ?? false;
  const emptyTitle = !data
    ? "Keine Nachrichten geladen."
    : noSymbols
      ? "Keine Symbole für Nachrichten übergeben."
      : !data.source.configured
        ? "Keine Nachrichtenquelle konfiguriert."
        : !data.source.ok
          ? "Nachrichten konnten nicht geladen werden."
          : "Keine Nachrichten geladen.";
  const emptyMessage =
    data?.gaps[0]?.message ??
    data?.source.message ??
    (data?.source.ok
      ? "Die konfigurierte Nachrichtenquelle lieferte keine Einträge."
      : "Die Nachrichtenquelle ist nicht verfügbar.");
  return (
    <section className="insights-card insights-news" aria-label="Nachrichten">
      <PanelHeader
        title="Nachrichten"
        subtitle={
          data?.source?.configured && !noSymbols
            ? `Quelle: ${data.source.name}${data.source.asOf ? ` · Stand ${fmtDate(data.source.asOf, profile)}` : ""}`
            : "Depot, Watchlist und Gesamtmarkt"
        }
      />
      <div className="insights-card-body">
        {resource.loading && !data && (
          <Loading label="Nachrichten werden geladen …" />
        )}
        {resource.error && (
          <ErrorNote
            message={resource.error}
            onRetry={resource.reload}
            stale={resource.stale}
          />
        )}
        {data && data.items.length === 0 && (
          <EmptyState
            icon={<Newspaper aria-hidden="true" />}
            title={emptyTitle}
          >
            {detailMessage(emptyMessage)} Kennzahlen, Stimmung, Chancen und Termine bleiben
            unabhängig nutzbar.
          </EmptyState>
        )}
        {data && data.items.length > 0 && (
          <ul className="insights-news-list">
            {data.items.slice(0, 10).map((item: NewsItem) => {
              const seen = seenIds.has(item.id);
              return (
                <li key={item.id} className="insights-news-item">
                  <div className="insights-news-head">
                    <div className="insights-news-badges">
                      {item.relevance.portfolio && (
                        <Badge tone="info">Depot</Badge>
                      )}
                      {item.relevance.watchlist && (
                        <Badge tone="neutral">Watchlist</Badge>
                      )}
                      {item.relevance.market && (
                        <Badge tone="muted">Markt</Badge>
                      )}
                      {item.aiSummary && (
                        <Badge
                          tone="warn"
                          title="KI-generierte Zusammenfassung, nicht redaktionell geprüft"
                        >
                          <Sparkles aria-hidden="true" /> KI-Zusammenfassung
                        </Badge>
                      )}
                      {item.duplicates > 0 && (
                        <Badge
                          tone="muted"
                          title={
                            item.duplicateSources.length
                              ? `Gebündelte Quellen: ${item.duplicateSources.join(", ")}`
                              : "Doppelte Meldungen gebündelt"
                          }
                        >
                          {item.duplicateSources.length > 1
                            ? `${item.duplicateSources.length} Quellen`
                            : `${item.duplicates + 1} Meldungen gebündelt`}
                        </Badge>
                      )}
                    </div>
                    <span className="insights-news-time">
                      {item.publishedAt
                        ? `${fmtDate(item.publishedAt, profile)} · ${fmtAge(item.publishedAt)}`
                        : "Zeit unbekannt"}
                    </span>
                  </div>
                  {item.url ? (
                    <a
                      className="insights-news-title"
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {item.title} <ExternalLink aria-hidden="true" />
                    </a>
                  ) : (
                    <strong className="insights-news-title">
                      {item.title}
                    </strong>
                  )}
                  <p className="insights-item-meta">
                    {item.source}
                    {item.symbols.length
                      ? ` · ${item.symbols.join(", ")}`
                      : " · Gesamtmarkt"}
                    {item.duplicateSources.length
                      ? ` · weitere Quellen: ${item.duplicateSources.join(", ")}`
                      : ""}
                  </p>
                  {item.summary && (
                    <p className="insights-news-summary">{item.summary}</p>
                  )}
                  {item.aiSummary && (
                    <div className="insights-ai-summary">
                      <strong>
                        <Sparkles aria-hidden="true" /> KI-Zusammenfassung
                        {item.aiSummary.model
                          ? ` (${item.aiSummary.model})`
                          : ""}
                      </strong>
                      <p>{item.aiSummary.text}</p>
                    </div>
                  )}
                  <div className="insights-item-actions">
                    {item.publishedAt ? (
                      seen ? (
                        <Badge tone="muted">
                          <Check aria-hidden="true" /> Gelesen
                        </Badge>
                      ) : (
                        <Button
                          type="button"
                          className="insights-small-btn"
                          onClick={() =>
                            void onMarkSeen(
                              [
                                {
                                  id: item.id,
                                  time: item.publishedAt as number,
                                },
                              ],
                              false,
                            )
                          }
                        >
                          Gelesen
                        </Button>
                      )
                    ) : (
                      <span className="insights-muted">
                        Ohne Zeitstempel nicht als gelesen markierbar
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {data && data.items.length > 10 && (
          <p className="insights-fineprint">
            Weitere {data.items.length - 10} Meldungen werden nach Relevanz
            sortiert; das Limit steuert die Ansichtsfrage.
          </p>
        )}
        {data && <GapList gaps={data.gaps} title="Hinweise zu Nachrichten" />}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Detail tabs                                                         */
/* ------------------------------------------------------------------ */

type VisitScope = "portfolio" | "watchlist" | "market" | "paper";

type VisitEvent = {
  id: string;
  kind: "Alarm" | "Paper-Order" | "Nachricht" | "Chance";
  time: number;
  title: string;
  detail: string;
  scope: VisitScope;
  symbol: string | null;
};

function DetailsTabs({
  dashResource,
  newsResource,
  oppsResource,
  profile,
  watchlist,
  go,
  readState,
  seenIds,
  onMarkSeen,
}: {
  dashResource: ReturnType<typeof useResource<DashboardData>>;
  newsResource: ReturnType<typeof useResource<NewsResponse>>;
  oppsResource: ReturnType<typeof useResource<OpportunitiesResponse>>;
  profile: LocaleProfile;
  watchlist: string[];
  go: FeatureProps["go"];
  readState: {
    lastSeenAt: number | null;
    seenCount: number;
    seenIds: string[];
  };
  seenIds: Set<string>;
  onMarkSeen: (
    events: { id: string; time: number }[],
    advance?: boolean,
  ) => Promise<boolean>;
}) {
  const [tab, setTab] = useState<"visit" | "positions" | "appointments">(
    "visit",
  );
  const [scope, setScope] = useState<"all" | VisitScope>("all");
  const [marking, setMarking] = useState(false);
  const [message, setMessage] = useState("");
  const dash = dashResource.data;
  const news = newsResource.data;
  const opps = oppsResource.data;
  const newsLoaded = Boolean(news && !newsResource.error);
  const oppsLoaded = Boolean(opps && !oppsResource.error);
  const dashLoaded = Boolean(dash && !dashResource.error);

  const visitEvents = useMemo<VisitEvent[]>(() => {
    const events: VisitEvent[] = [];
    const portfolioSymbols = new Set(
      (dash?.portfolio.positions ?? []).map((p) => p.symbol),
    );
    const watchSymbols = new Set(watchlist);
    const scopeFor = (symbol: string | null): VisitScope => {
      if (symbol && portfolioSymbols.has(symbol)) return "portfolio";
      if (symbol && watchSymbols.has(symbol)) return "watchlist";
      return "market";
    };
    if (dashLoaded && dash) {
      for (const alert of dash.today.alerts) {
        if (alert.lastEventAt === null) continue;
        events.push({
          id: safeEventId(`alert-${alert.id}-${alert.lastEventAt}`),
          kind: "Alarm",
          time: alert.lastEventAt,
          title: alert.title,
          detail: alert.symbol
            ? `Ausgelöster Alarm für ${alert.symbol}`
            : "Ausgelöster Alarm",
          scope: scopeFor(alert.symbol),
          symbol: alert.symbol,
        });
      }
      for (const order of dash.today.orders) {
        events.push({
          id: safeEventId(`order-${order.account}-${order.id}`),
          kind: "Paper-Order",
          time: order.createdAt,
          title: `${order.instrument} · ${order.state}`,
          detail: `Paper-Konto ${order.account}`,
          scope: "paper",
          symbol: order.instrument,
        });
      }
    }
    if (newsLoaded && news) {
      for (const item of news.items) {
        if (item.publishedAt === null) continue;
        const scopedSymbol =
          item.symbols.find((s) => portfolioSymbols.has(s)) ??
          item.symbols.find((s) => watchSymbols.has(s)) ??
          item.symbols[0] ??
          null;
        events.push({
          id: safeEventId(item.id),
          kind: "Nachricht",
          time: item.publishedAt,
          title: item.title,
          detail: item.source,
          scope: scopeFor(scopedSymbol),
          symbol: scopedSymbol,
        });
      }
    }
    if (oppsLoaded && opps) {
      for (const hit of opps.hits) {
        if (hit.time === null) continue;
        events.push({
          id: safeEventId(hit.id),
          kind: "Chance",
          time: hit.time,
          title: `${hit.symbol} · ${hit.ruleName}`,
          detail: `${hit.trigger.label}: ${formatTriggerValue(hit.trigger.field, hit.trigger.observed, hit.trigger.unit, profile.locale)}`,
          scope: hit.scope,
          symbol: hit.symbol,
        });
      }
    }
    return events.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id));
  }, [
    dash,
    dashLoaded,
    news,
    opps,
    newsLoaded,
    oppsLoaded,
    watchlist,
    profile.locale,
  ]);

  const lastSeenAt = readState.lastSeenAt;
  const freshEvents = useMemo(
    () =>
      visitEvents.filter((event) => {
        if (seenIds.has(event.id)) return false;
        if (lastSeenAt !== null && event.time <= lastSeenAt) return false;
        return true;
      }),
    [visitEvents, seenIds, lastSeenAt],
  );
  const newEvents = useMemo(
    () =>
      scope === "all"
        ? freshEvents
        : freshEvents.filter((event) => event.scope === scope),
    [freshEvents, scope],
  );

  async function markVisible() {
    if (!newEvents.length) return;
    setMarking(true);
    setMessage("");
    const ok = await onMarkSeen(
      newEvents.map((event) => ({ id: event.id, time: event.time })),
      scope === "all",
    );
    setMessage(
      ok
        ? `${newEvents.length} geladene Ereignisse als gesehen markiert.`
        : "Lesestand konnte nicht gespeichert werden.",
    );
    setMarking(false);
  }

  const tabs = [
    {
      id: "visit" as const,
      label: "Seit dem letzten Besuch",
      count: freshEvents.length,
    },
    {
      id: "positions" as const,
      label: "Positionen",
      count: dash?.portfolio.positions.length ?? 0,
    },
    {
      id: "appointments" as const,
      label: "Termine",
      count: dash?.earnings.length ?? 0,
    },
  ];

  return (
    <section
      className="insights-card insights-details"
      aria-label="Weitere Details"
    >
      <div
        className="insights-tabs"
        role="tablist"
        aria-label="Weitere Details"
      >
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={
              tab === item.id
                ? "insights-tab insights-tab-active"
                : "insights-tab"
            }
            onClick={() => setTab(item.id)}
          >
            {item.label} <span>{item.count}</span>
          </button>
        ))}
      </div>

      {tab === "visit" && (
        <div className="insights-details-body" role="tabpanel">
          <div className="insights-details-toolbar">
            <span className="insights-muted">
              Lesestand:{" "}
              {lastSeenAt !== null
                ? `${fmtDate(lastSeenAt, profile)} (${fmtAge(lastSeenAt)})`
                : "noch kein bestätigter Lesestand (erster Besuch)"}
              {readState.seenCount > 0
                ? ` · ${readState.seenCount} Ereignisse insgesamt gelesen`
                : ""}
            </span>
            <label className="insights-inline-field">
              <span>Filter</span>
              <select
                value={scope}
                onChange={(event) =>
                  setScope(event.target.value as "all" | VisitScope)
                }
                aria-label="Ereignisse seit letztem Besuch filtern"
              >
                <option value="all">Alle Quellen</option>
                <option value="portfolio">Depot</option>
                <option value="watchlist">Watchlist</option>
                <option value="paper">Paper</option>
                <option value="market">Gesamtmarkt</option>
              </select>
            </label>
            <Button
              type="button"
              className="insights-small-btn"
              disabled={marking || newEvents.length === 0}
              onClick={() => void markVisible()}
            >
              <Check aria-hidden="true" />{" "}
              {marking
                ? "Wird gespeichert …"
                : `Sichtbare als gesehen markieren (${newEvents.length})`}
            </Button>
          </div>
          {(!newsLoaded || !oppsLoaded || !dashLoaded) && (
            <p className="insights-inline-gap" role="note">
              {!dashLoaded
                ? "Dashboard-Modul nicht erfolgreich geladen (oder Aktualisierung fehlgeschlagen): Alarme und Orders werden nicht als gesehen markiert. "
                : ""}
              {!newsLoaded
                ? "Nachrichten nicht erfolgreich geladen: Nachrichten werden nicht als gesehen markiert. "
                : ""}
              {!oppsLoaded
                ? "Chancen nicht erfolgreich geladen: Chancen werden nicht als gesehen markiert."
                : ""}
            </p>
          )}
          {message && (
            <p className="insights-inline-ok" role="status">
              {message}
            </p>
          )}
          {newEvents.length === 0 ? (
            <EmptyState title="Keine ungelesenen Ereignisse in dieser Auswahl.">
              Es werden nur Ereignisse aus erfolgreich geladenen Modulen
              angezeigt und als gesehen gespeichert. Fehlende Module erzeugen
              keine Lesemarke.
            </EmptyState>
          ) : (
            <ul className="insights-visit-list">
              {newEvents.slice(0, 60).map((event) => (
                <li key={event.id}>
                  <Badge
                    tone={
                      event.kind === "Alarm"
                        ? "warn"
                        : event.kind === "Chance"
                          ? "info"
                          : "neutral"
                    }
                  >
                    {event.kind}
                  </Badge>
                  <div>
                    <strong>{event.title}</strong>
                    <p className="insights-item-meta">
                      {fmtDate(event.time, profile)} ({fmtAge(event.time)}) ·{" "}
                      {event.detail} ·{" "}
                      {event.scope === "portfolio"
                        ? "Depot"
                        : event.scope === "watchlist"
                          ? "Watchlist"
                          : event.scope === "paper"
                            ? "Paper"
                            : "Gesamtmarkt"}
                    </p>
                  </div>
                  {event.symbol && (
                    <Button
                      type="button"
                      className="insights-small-btn"
                      onClick={() =>
                        openChart(go, event.symbol as string, {
                          interval: "D",
                          markTime: event.time,
                          markLabel: event.title,
                        })
                      }
                    >
                      Chart
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {newEvents.length > 60 && (
            <p className="insights-fineprint">
              Angezeigt werden die 60 neuesten Ereignisse; der Lesestand
              speichert nur diese geladenen Einträge.
            </p>
          )}
        </div>
      )}

      {tab === "positions" && (
        <div className="insights-details-body" role="tabpanel">
          {dashResource.loading && !dash && (
            <Loading label="Depotpositionen werden geladen …" />
          )}
          {dashResource.error && !dash && (
            <ErrorNote
              message={dashResource.error}
              onRetry={dashResource.reload}
            />
          )}
          {dash && !dash.portfolio.available && (
            <EmptyState
              icon={<Wallet aria-hidden="true" />}
              title="Kein Depot verfügbar"
              action={
                <div className="insights-btn-row">
                  <Button
                    type="button"
                    className="insights-primary-btn"
                    onClick={() => go("D13")}
                  >
                    Portfolio öffnen / CSV-Import
                  </Button>
                  <Button type="button" onClick={() => go("D14")}>
                    Paper Trading
                  </Button>
                </div>
              }
            >
              {dash.portfolio.gap ?? "Es ist kein Depot hinterlegt."} Ohne
              Depot bleiben Marktüberblick und Watchlist nutzbar. Es werden
              keine Gewinne oder Nullwerte erfunden.
            </EmptyState>
          )}
          {dash &&
            dash.portfolio.available &&
            dash.portfolio.positions.length === 0 && (
              <EmptyState
                icon={<Wallet aria-hidden="true" />}
                title="Keine Positionen im Depot."
                action={
                  <div className="insights-btn-row">
                    <Button
                      type="button"
                      className="insights-primary-btn"
                      onClick={() => go("D13")}
                    >
                      Position anlegen
                    </Button>
                    <Button type="button" onClick={() => go("D14")}>
                      Paper Trading
                    </Button>
                  </div>
                }
              >
                Depotwert{" "}
                {fmtMoney(
                  dash.portfolio.value,
                  dash.portfolio.currency,
                  profile,
                )}{" "}
                · Positionen manuell oder per CSV im Portfolio führen.
              </EmptyState>
            )}
          {dash &&
            dash.portfolio.available &&
            dash.portfolio.positions.length > 0 && (
              <>
                <div className="insights-table-scroll">
                  <table className="insights-table">
                    <thead>
                      <tr>
                        <th scope="col">Symbol</th>
                        <th scope="col">Menge</th>
                        <th scope="col">Kurs</th>
                        <th scope="col">Tag</th>
                        <th scope="col">Positionswert</th>
                        <th scope="col">Quelle / Stand</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dash.portfolio.positions.map((position) => (
                        <tr key={position.symbol}>
                          <td>
                            <button
                              type="button"
                              className="insights-symbol-btn"
                              onClick={() =>
                                openChart(go, position.symbol, {
                                  interval: "D",
                                })
                              }
                              title="Chart öffnen"
                            >
                              {position.symbol}
                            </button>
                          </td>
                          <td>
                            {fmtQuantity(position.quantity, profile.locale)}
                          </td>
                          <td>
                            {position.price === null ? (
                              <Dash />
                            ) : (
                              fmtPrice(
                                position.price,
                                position.currency,
                                profile.locale,
                              )
                            )}
                          </td>
                          <td className={toneClass(position.changePercent)}>
                            {fmtSignedPercent(
                              position.changePercent,
                              profile.locale,
                            )}
                          </td>
                          <td>
                            {position.value === null ? (
                              <span title="Kurs oder FX-Umrechnung in Depotwährung fehlt">
                                <Dash label="Positionswert fehlt (Kurs oder FX)" />
                              </span>
                            ) : (
                              fmtMoney(
                                position.value,
                                dash.portfolio.currency,
                                profile,
                              )
                            )}
                          </td>
                          <td>
                            {position.source ?? "—"}
                            <small className="insights-cell-sub">
                              {position.time
                                ? fmtDate(position.time, profile)
                                : "Stand unbekannt"}
                            </small>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="insights-details-toolbar">
                  <span className="insights-muted">
                    Depotwert{" "}
                    {fmtMoney(
                      dash.portfolio.value,
                      dash.portfolio.currency,
                      profile,
                    )}{" "}
                    · Tagesergebnis{" "}
                    {fmtMoney(
                      dash.portfolio.day,
                      dash.portfolio.currency,
                      profile,
                    )}{" "}
                    (
                    {fmtSignedPercent(
                      dash.portfolio.dayPercent,
                      profile.locale,
                    )}
                    ) · Quelle finance.summary
                  </span>
                  <Button
                    type="button"
                    className="insights-small-btn"
                    onClick={() => go("D13")}
                  >
                    Portfolio verwalten
                  </Button>
                </div>
              </>
            )}
        </div>
      )}

      {tab === "appointments" && (
        <div className="insights-details-body" role="tabpanel">
          {dashResource.loading && !dash && (
            <Loading label="Termine werden geladen …" />
          )}
          {dashResource.error && !dash && (
            <ErrorNote
              message={dashResource.error}
              onRetry={dashResource.reload}
            />
          )}
          {dash && dash.earnings.length === 0 && (
            <EmptyState
              icon={<CalendarDays aria-hidden="true" />}
              title="Keine kommenden Earnings-Termine geladen."
              action={
                <div className="insights-btn-row">
                  <Button type="button" onClick={() => go("D26")}>
                    Fundamentaldaten öffnen
                  </Button>
                  <Button type="button" onClick={() => go("D25")}>
                    Makrokalender öffnen
                  </Button>
                </div>
              }
            >
              Termine für Depot und Watchlist sind nicht verfügbar. Fehlende
              Termine werden nicht durch Schätzungen ersetzt.
            </EmptyState>
          )}
          {dash && dash.earnings.length > 0 && (
            <>
              <div className="insights-table-scroll">
                <table className="insights-table">
                  <thead>
                    <tr>
                      <th scope="col">Symbol</th>
                      <th scope="col">Datum / lokale Zeit</th>
                      <th scope="col">Zeitlage</th>
                      <th scope="col">Status</th>
                      <th scope="col">Periode</th>
                      <th scope="col">Quelle</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dash.earnings.map((event, index) => (
                      <tr
                        key={`${event.symbol}-${event.date ?? "?"}-${event.time ?? index}`}
                      >
                        <td>
                          <button
                            type="button"
                            className="insights-symbol-btn"
                            onClick={() => go("D26", event.symbol)}
                          >
                            {event.symbol}
                          </button>
                        </td>
                        <td>
                          {event.time !== null
                            ? fmtDate(event.time, profile)
                            : event.date
                              ? `${fmtDateOnly(event.date, profile.locale)} · Zeit unbekannt`
                              : "Datum unbekannt"}
                        </td>
                        <td>
                          {EARNINGS_SESSION_LABELS[event.session] ??
                            event.session}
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
                            {EARNINGS_STATUS_LABELS[event.status] ??
                              event.status}
                          </Badge>
                        </td>
                        <td>{event.fiscalPeriod ?? "—"}</td>
                        <td>
                          {event.source}
                          {event.updatedAt ? (
                            <small className="insights-cell-sub">
                              Stand {fmtDate(event.updatedAt, profile)}
                            </small>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="insights-details-toolbar">
                <span className="insights-muted">
                  Lokale Zeit: {profile.zone}. „bestätigt“, „geschätzt“ und
                  „unbekannt“ bleiben unterscheidbar.
                </span>
                <div className="insights-btn-row">
                  <Button
                    type="button"
                    className="insights-small-btn"
                    onClick={() => go("D26")}
                  >
                    Fundamentaldaten
                  </Button>
                  <Button
                    type="button"
                    className="insights-small-btn"
                    onClick={() => go("D25")}
                  >
                    Kalender
                  </Button>
                </div>
              </div>
            </>
          )}
          {dash &&
            dash.gaps.filter((g) => g.area === "earnings").length > 0 && (
              <GapList
                gaps={dash.gaps.filter((g) => g.area === "earnings")}
                title="Hinweise zu Earnings"
              />
            )}
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Personalization                                                     */
/* ------------------------------------------------------------------ */

function CustomizeModal({
  prefs,
  saving,
  error,
  onClose,
  onSave,
}: {
  prefs: DashboardPreferences;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (next: DashboardPreferences) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<DashboardPreferences>(prefs);
  const hidden = new Set(draft.hiddenModules);
  function toggle(id: ModuleId) {
    const nextHidden = hidden.has(id)
      ? draft.hiddenModules.filter((m) => m !== id)
      : [...draft.hiddenModules, id];
    setDraft({ ...draft, hiddenModules: nextHidden });
  }
  function move(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= draft.moduleOrder.length) return;
    const order = [...draft.moduleOrder];
    [order[index], order[target]] = [order[target], order[index]];
    setDraft({ ...draft, moduleOrder: order });
  }
  return (
    <Modal title="Dashboard anpassen" close={onClose}>
      <div className="insights-customize">
        <p className="insights-fineprint">
          Reihenfolge und Sichtbarkeit werden im Profil gespeichert. Die
          Gruppen „Hauptbereich“ (Watchlist, Chart, Heute wichtig) und
          „Unterer Bereich“ (Chancen, Nachrichten) behalten ihre relativen
          Positionen zueinander; „Kennzahlen“ steht oben.
        </p>
        <ol className="insights-order-list">
          {draft.moduleOrder.map((id, index) => (
            <li key={id}>
              <label className="insights-check">
                <input
                  type="checkbox"
                  checked={!hidden.has(id)}
                  onChange={() => toggle(id)}
                  aria-label={`${MODULE_LABELS[id]} anzeigen`}
                />
                <span>{MODULE_LABELS[id]}</span>
              </label>
              <div className="insights-order-actions">
                <Tool
                  label={`${MODULE_LABELS[id]} nach oben`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ChevronUp aria-hidden="true" />
                </Tool>
                <Tool
                  label={`${MODULE_LABELS[id]} nach unten`}
                  disabled={index === draft.moduleOrder.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ChevronDown aria-hidden="true" />
                </Tool>
              </div>
            </li>
          ))}
        </ol>
        <div className="insights-item-actions">
          <Button
            type="button"
            disabled={saving}
            onClick={() =>
              setDraft({ ...DEFAULT_PREFS, watchlistSort: draft.watchlistSort })
            }
          >
            Zurücksetzen
          </Button>
          <Button
            type="button"
            className="primary"
            disabled={saving}
            onClick={() => void onSave(draft)}
          >
            {saving ? "Wird gespeichert …" : "Speichern"}
          </Button>
          <Button type="button" disabled={saving} onClick={onClose}>
            Abbrechen
          </Button>
        </div>
        {error && (
          <p className="insights-inline-gap" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

function defaultSelected(
  watchlist: string[],
  saved: string | null,
  preferred: string,
): string {
  if (saved && watchlist.includes(saved)) return saved;
  const chosen = preferred.toUpperCase();
  if (chosen && watchlist.includes(chosen)) return chosen;
  return watchlist[0] ?? "";
}

export function InsightsDashboard({ p, symbol, go, commit }: FeatureProps) {
  const symbolKey = p.watchlist.join(",");
  const dashboardKey = `${symbolKey}|${p.market}|${p.zone}`;
  const dashboardResource = useResource<DashboardData>(
    `insights:dashboard:${dashboardKey}`,
    (signal) => {
      const query = new URLSearchParams({
        symbols: symbolKey,
        market: p.market,
        zone: p.zone,
      });
      return api<DashboardData>(
        `insights/dashboard?${query.toString()}`,
        undefined,
        signal,
      );
    },
    32_000,
  );
  const dash = dashboardResource.data;
  const portfolioSymbols = useMemo(
    () =>
      [
        ...new Set((dash?.portfolio.positions ?? []).map((pos) => pos.symbol)),
      ].join(","),
    [dash],
  );

  const newsResource = useResource<NewsResponse>(
    `insights:news:${symbolKey}|${portfolioSymbols}`,
    (signal) => {
      const query = new URLSearchParams({
        watchlist: symbolKey,
        portfolio: portfolioSymbols,
        market: p.market,
        limit: "30",
      });
      return api<NewsResponse>(
        `insights/news?${query.toString()}`,
        undefined,
        signal,
      );
    },
    24_000,
  );
  const oppsResource = useResource<OpportunitiesResponse>(
    `insights:opportunities:${symbolKey}|${portfolioSymbols}`,
    (signal) => {
      const query = new URLSearchParams({
        watchlist: symbolKey,
        portfolio: portfolioSymbols,
      });
      return api<OpportunitiesResponse>(
        `insights/opportunities?${query.toString()}`,
        undefined,
        signal,
      );
    },
    30_000,
  );
  const prefsResource = useResource<PreferencesResponse>(
    "insights:preferences",
    (signal) =>
      api<PreferencesResponse>("insights/preferences", undefined, signal),
    10_000,
  );
  const [prefs, setPrefs] = useState<DashboardPreferences | null>(null);
  const [prefsRevision, setPrefsRevision] = useState(0);
  const [prefsSaving, setPrefsSaving] = useState(false);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [customizing, setCustomizing] = useState(false);

  useEffect(() => {
    if (!prefsResource.data) return;
    setPrefs(prefsResource.data.prefs);
    setPrefsRevision(prefsResource.data.revision);
  }, [prefsResource.data]);

  const activePrefs = prefs ?? DEFAULT_PREFS;
  const prefsUsable = prefs !== null;

  async function savePreferences(next: DashboardPreferences): Promise<boolean> {
    setPrefsSaving(true);
    setPrefsError(null);
    try {
      const saved = await api<PreferencesResponse>("insights/preferences", {
        prefs: next,
        revision: prefsRevision,
      });
      setPrefs(saved.prefs);
      setPrefsRevision(saved.revision);
      setPrefsError(null);
      return true;
    } catch (caught) {
      const message = messageOf(caught);
      setPrefsError(
        message.includes("409")
          ? "Personalisierung wurde in einem anderen Tab geändert. Bitte Ansicht neu laden; die Änderung wurde nicht gespeichert."
          : `Personalisierung konnte nicht gespeichert werden: ${message}`,
      );
      return false;
    } finally {
      setPrefsSaving(false);
    }
  }

  // Watchlist mutation and modal state, preserving existing D00 behavior.
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState("");
  const [mutating, setMutating] = useState(false);

  // Session state restores selection, custom scroll and detail tab after returning from D01.
  const initialSession = useMemo(
    () =>
      loadSessionState<{ selected: string | null; scroll: number }>("D00", {
        selected: null,
        scroll: 0,
      }),
    [],
  );
  const [selectedRaw, setSelected] = useState<string | null>(
    initialSession.selected,
  );
  const selected = useMemo(
    () => defaultSelected(p.watchlist, selectedRaw, symbol),
    [p.watchlist, selectedRaw, symbol],
  );
  const [widths, setWidths] = useState({ left: p.left, right: p.right });
  useEffect(() => {
    setWidths({ left: p.left, right: p.right });
  }, [p.left, p.right]);

  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef(initialSession.scroll);
  const restoredRef = useRef(false);
  const selectedRef = useRef<string | null>(selectedRaw);
  selectedRef.current = selectedRaw;
  useEffect(() => {
    const main = rootRef.current?.closest("main");
    if (!main) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        scrollRef.current = main.scrollTop;
        saveSessionState("D00", {
          selected: selectedRef.current,
          scroll: scrollRef.current,
        });
      });
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      main.removeEventListener("scroll", onScroll);
      saveSessionState("D00", {
        selected: selectedRef.current,
        scroll: main.scrollTop,
      });
    };
  }, []);
  useEffect(() => {
    const main = rootRef.current?.closest("main");
    if (!main || restoredRef.current || !dashboardResource.data) return;
    restoredRef.current = true;
    if (initialSession.scroll > 0) {
      const target = initialSession.scroll;
      requestAnimationFrame(() => {
        if (rootRef.current?.closest("main") === main) main.scrollTop = target;
      });
    }
  }, [dashboardResource.data, initialSession.scroll]);

  function selectSymbol(
    symbol: string,
    mark: { time: number; label: string } | null = null,
  ) {
    setSelected(symbol);
    setChartMark(mark);
    const main = rootRef.current?.closest("main");
    saveSessionState("D00", {
      selected: symbol,
      scroll: main?.scrollTop ?? scrollRef.current,
    });
  }
  function openSymbol(symbol: string, quote?: WatchlistRow) {
    selectSymbol(symbol);
    openChart(go, symbol, {
      interval: chartInterval,
      feed: quote?.feed ?? null,
      source: quote?.source ?? null,
    });
  }

  // Chart controls and event mark.
  const [chartMode, setChartMode] = useState<"price" | "performance">("price");
  const [chartInterval, setChartInterval] = useState<ChartInterval>("D");
  const [chartMark, setChartMark] = useState<{
    time: number;
    label: string;
  } | null>(null);
  const selectedQuote = dash?.watchlist.find((row) => row.symbol === selected);

  // Read state / seen events.
  const [seenOverride, setSeenOverride] = useState<{
    seenIds: string[];
    lastSeenAt: number | null;
    seenCount: number;
  } | null>(null);
  const [seenError, setSeenError] = useState<string | null>(null);
  const seenIdSet = useMemo(() => {
    const base = dash?.readState.seenIds ?? [];
    const local = seenOverride?.seenIds ?? [];
    return new Set([...base, ...local]);
  }, [dash, seenOverride]);
  const readState = useMemo(() => {
    const base = dash?.readState ?? {
      lastSeenAt: null,
      seenCount: 0,
      seenIds: [],
    };
    if (!seenOverride) return base;
    return {
      lastSeenAt:
        base.lastSeenAt === null && seenOverride.lastSeenAt === null
          ? null
          : Math.max(base.lastSeenAt ?? 0, seenOverride.lastSeenAt ?? 0) ||
            null,
      seenCount: Math.max(base.seenCount, seenOverride.seenCount),
      seenIds: [...new Set([...base.seenIds, ...seenOverride.seenIds])],
    };
  }, [dash, seenOverride]);

  const markSeen = useCallback(
    async (
      events: { id: string; time: number }[],
      advance = false,
    ): Promise<boolean> => {
      if (!events.length) return true;
      setSeenError(null);
      try {
        const response = await api<SeenResponse>("insights/seen", {
          events,
          advance,
        });
        setSeenError(null);
        setSeenOverride((previous) => ({
          seenIds: [
            ...new Set([
              ...(previous?.seenIds ?? []),
              ...(response.seenIds ?? events.map((e) => e.id)),
            ]),
          ].slice(-500),
          lastSeenAt:
            response.lastSeenAt === null
              ? (previous?.lastSeenAt ?? null)
              : Math.max(previous?.lastSeenAt ?? 0, response.lastSeenAt),
          seenCount:
            Math.max(previous?.seenCount ?? 0, response.seenCount ?? 0) +
            (response.seenCount === undefined ? events.length : 0),
        }));
        return true;
      } catch (caught) {
        setSeenError(messageOf(caught));
        return false;
      }
    },
    [],
  );

  // Watchlist add/remove via existing profile commit contract.
  async function addSymbol(raw: string): Promise<boolean> {
    const value = raw.trim().toUpperCase();
    if (!watchlistSchema.safeParse([...p.watchlist, value]).success) {
      setAddError("Symbol ungültig, bereits vorhanden oder Liste voll (100).");
      return false;
    }
    setMutating(true);
    const ok = await commit({ ...p, watchlist: [...p.watchlist, value] });
    setMutating(false);
    if (ok) {
      setSelected(value);
      setAddError("");
      return true;
    }
    setAddError("Lokales Speichern fehlgeschlagen.");
    return false;
  }

  async function removeSymbol(symbol: string) {
    setMutating(true);
    const ok = await commit({
      ...p,
      watchlist: p.watchlist.filter((entry) => entry !== symbol),
    });
    setMutating(false);
    if (!ok) return;
    if (selectedRaw === symbol) setSelected(null);
  }

  async function changeSort(sort: WatchlistSort) {
    if (!prefsUsable) {
      setPrefsError(
        "Sortierung kann erst gespeichert werden, wenn die Personalisierung geladen ist. Standard bleibt „Eigene Reihenfolge“.",
      );
      return;
    }
    await savePreferences({ ...activePrefs, watchlistSort: sort });
  }

  function openAlert(alert: AlertItem) {
    if (!alert.symbol) return;
    const mark =
      alert.lastEventAt !== null
        ? { time: alert.lastEventAt, label: alert.title }
        : null;
    if (p.watchlist.includes(alert.symbol)) {
      selectSymbol(alert.symbol, mark);
    } else {
      openChart(go, alert.symbol, {
        interval: chartInterval,
        markTime: mark?.time ?? null,
        markLabel: mark?.label ?? null,
      });
    }
  }

  const visibleOrder = activePrefs.moduleOrder.filter(
    (id) => !activePrefs.hiddenModules.includes(id),
  );
  const mainOrder = visibleOrder.filter(
    (id): id is "watchlist" | "chart" | "today" =>
      ["watchlist", "chart", "today"].includes(id),
  );
  const lowerOrder = visibleOrder.filter((id): id is "opportunities" | "news" =>
    ["opportunities", "news"].includes(id),
  );
  const showMetrics = visibleOrder.includes("metrics");

  function adjustableInfo(
    leftId: string | null,
    rightId: string | null,
  ): { side: "left" | "right"; sign: number; label: string } | null {
    if (leftId === "watchlist" || rightId === "watchlist") {
      return {
        side: "left",
        sign: leftId === "watchlist" ? 1 : -1,
        label: "Watchlist-Breite",
      };
    }
    if (leftId === "today" || rightId === "today") {
      return {
        side: "right",
        sign: leftId === "today" ? 1 : -1,
        label: "Heute wichtig-Breite",
      };
    }
    return null;
  }

  function divider(leftId: string, rightId: string) {
    const info = adjustableInfo(leftId, rightId);
    if (!info)
      return <div className="insights-divider-static" aria-hidden="true" />;
    const side = info.side;
    const sign = info.sign;
    const min = side === "left" ? 240 : 260;
    const max = side === "left" ? 420 : 460;
    const clamp = (value: number) =>
      Math.min(max, Math.max(min, Math.round(value)));
    function drag(event: ReactPointerEvent<HTMLDivElement>) {
      const startX = event.clientX;
      const startWidth = widths[side];
      const el = event.currentTarget;
      el.setPointerCapture(event.pointerId);
      let finalWidth = startWidth;
      el.onpointermove = (moveEvent) => {
        finalWidth = clamp(startWidth + (moveEvent.clientX - startX) * sign);
        setWidths((previous) => ({ ...previous, [side]: finalWidth }));
      };
      el.onlostpointercapture = () => {
        el.onpointermove = null;
        el.onlostpointercapture = null;
        setWidths((previous) => ({ ...previous, [side]: finalWidth }));
        void commit({ ...p, [side]: finalWidth }).then((ok) => {
          if (!ok) setWidths({ left: p.left, right: p.right });
        });
      };
    }
    return (
      <div
        className="insights-divider"
        role="separator"
        aria-label={`${info.label} (${leftId} / ${rightId})`}
        aria-orientation="vertical"
        aria-valuenow={widths[side]}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={0}
        onPointerDown={drag}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const moveRight = event.key === "ArrowRight" ? 10 : -10;
          const nextWidth = clamp(widths[side] + moveRight * sign);
          if (nextWidth === widths[side]) return;
          setWidths((previous) => ({ ...previous, [side]: nextWidth }));
          void commit({ ...p, [side]: nextWidth }).then((ok) => {
            if (!ok) setWidths({ left: p.left, right: p.right });
          });
        }}
      />
    );
  }

  function deskColumns(): string {
    if (mainOrder.length === 0) return "minmax(0, 1fr)";
    if (mainOrder.length === 1) return "minmax(0, 1fr)";
    const hasChart = mainOrder.includes("chart");
    const parts = mainOrder.map((id) => {
      if (id === "chart") return "minmax(320px, 1fr)";
      if (hasChart)
        return id === "watchlist" ? `${widths.left}px` : `${widths.right}px`;
      return id === "watchlist"
        ? `minmax(0, ${widths.left}fr)`
        : `minmax(0, ${widths.right}fr)`;
    });
    return parts.join(" 12px ");
  }

  function renderMain(id: "watchlist" | "chart" | "today") {
    if (id === "watchlist") {
      return (
        <WatchlistPanel
          key="watchlist"
          p={p}
          dash={dash}
          selected={selected}
          sort={activePrefs.watchlistSort}
          onSelect={selectSymbol}
          onOpen={openSymbol}
          onRemove={(symbol) => void removeSymbol(symbol)}
          onAdd={() => {
            setAdding(true);
            setAddError("");
          }}
          onSort={(sort) => void changeSort(sort)}
          sorting={prefsSaving || mutating || !prefsUsable}
          busy={mutating}
          go={go}
        />
      );
    }
    if (id === "today") {
      return (
        <TodayPanel
          key="today"
          data={dash}
          profile={{
            locale: p.locale,
            zone: p.zone,
            clock24: p.clock24,
            currency: p.currency,
            privacy: p.privacy,
          }}
          go={go}
          seenIds={seenIdSet}
          onMarkSeen={markSeen}
          onOpenAlert={openAlert}
        />
      );
    }
    return (
      <section
        key="chart"
        className="insights-card insights-chart"
        aria-label="Chart"
      >
        <PanelHeader
          title={selected || "Chart"}
          subtitle={
            chartMode === "price"
              ? `${chartInterval === "D" ? "Täglich" : chartInterval === "W" ? "Wöchentlich" : "Monatlich"} · Original-Vela`
              : "Depotentwicklung gegen Benchmark · ECharts"
          }
          actions={
            <div className="insights-chart-actions">
              <div
                className="insights-segmented"
                role="group"
                aria-label="Chartinhalt"
              >
                <Button
                  type="button"
                  aria-pressed={chartMode === "price"}
                  className={chartMode === "price" ? "insights-seg-active" : ""}
                  onClick={() => setChartMode("price")}
                >
                  Kurs (Vela)
                </Button>
                <Button
                  type="button"
                  aria-pressed={chartMode === "performance"}
                  className={
                    chartMode === "performance" ? "insights-seg-active" : ""
                  }
                  onClick={() => setChartMode("performance")}
                >
                  Depot vs. Benchmark
                </Button>
              </div>
              {chartMode === "price" && (
                <div
                  className="insights-segmented"
                  role="group"
                  aria-label="Chartintervall"
                >
                  {CHART_INTERVALS.map((value) => (
                    <Button
                      key={value}
                      type="button"
                      aria-pressed={chartInterval === value}
                      className={
                        chartInterval === value ? "insights-seg-active" : ""
                      }
                      onClick={() => setChartInterval(value)}
                    >
                      {value}
                    </Button>
                  ))}
                </div>
              )}
              <Tool
                label="Chart öffnen"
                onClick={() =>
                  selected &&
                  openChart(go, selected, {
                    interval: chartInterval,
                    feed: selectedQuote?.feed ?? null,
                    source: selectedQuote?.source ?? null,
                    markTime: chartMark?.time ?? null,
                    markLabel: chartMark?.label ?? null,
                  })
                }
                disabled={!selected && chartMode === "price"}
              >
                <ArrowUpRight aria-hidden="true" />
              </Tool>
            </div>
          }
        />
        {chartMode === "price" ? (
          selected ? (
            <SymbolChart
              symbol={selected}
              interval={chartInterval}
              profile={{
                locale: p.locale,
                zone: p.zone,
                clock24: p.clock24,
                currency: p.currency,
                privacy: p.privacy,
              }}
              quote={selectedQuote}
              mark={chartMark}
              go={go}
            />
          ) : (
            <EmptyState
              icon={<ChartCandlestick aria-hidden="true" />}
              title="Wähle ein Symbol aus der Watchlist."
            >
              Ohne Symbol bleibt der Chart leer. Füge ein Symbol hinzu oder
              öffne den Chart-Workspace.
              <Button type="button" onClick={() => go("D01")}>
                Chart öffnen
              </Button>
            </EmptyState>
          )
        ) : (
          <PerformanceChart
            benchmark={dash?.benchmark ?? "SPY"}
            profile={{
              locale: p.locale,
              zone: p.zone,
              clock24: p.clock24,
              currency: p.currency,
              privacy: p.privacy,
            }}
            privacy={p.privacy}
            go={go}
          />
        )}
      </section>
    );
  }

  function renderLower(id: "opportunities" | "news") {
    const localeProfile: LocaleProfile = {
      locale: p.locale,
      zone: p.zone,
      clock24: p.clock24,
      currency: p.currency,
      privacy: p.privacy,
    };
    if (id === "opportunities") {
      return (
        <OpportunitiesPanel
          key="opportunities"
          resource={oppsResource}
          earnings={dash?.earnings ?? []}
          profile={localeProfile}
          watchlist={p.watchlist}
          go={go}
          seenIds={seenIdSet}
          onMarkSeen={markSeen}
        />
      );
    }
    return (
      <NewsPanel
        key="news"
        resource={newsResource}
        profile={localeProfile}
        seenIds={seenIdSet}
        onMarkSeen={markSeen}
      />
    );
  }

  const localeProfile: LocaleProfile = {
    locale: p.locale,
    zone: p.zone,
    clock24: p.clock24,
    currency: p.currency,
    privacy: p.privacy,
  };
  const session = dash?.session;
  const headlineDate = new Date().toLocaleDateString(p.locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: p.zone,
  });

  return (
    <div className="insights-root insights-dashboard" ref={rootRef}>
      <InsightsTabs page="D00" go={go} />
      <header className="insights-day insights-card">
        <div className="insights-day-title">
          <h1>Heute</h1>
          <span className="insights-day-date">{headlineDate}</span>
          <Badge tone="info">Nur Simulation</Badge>
          <Badge tone="neutral">Basiswährung {p.currency}</Badge>
          {p.privacy && <Badge tone="warn">Privatsphäre-Modus</Badge>}
        </div>
        <div className="insights-day-sessions">
          {!dash && (
            <span className="insights-muted">Marktsitzung wird geladen …</span>
          )}
          {dash?.sessions.map((venue) => (
            <span
              key={venue.exchange}
              className="insights-session-chip"
              title={`${venue.coverage} Quelle: ${venue.source}`}
            >
              <b>{venue.exchange}</b>
              <span
                className={`insights-session-state insights-session-${venue.state}`}
              >
                {SESSION_STATE_LABELS[venue.state]}
              </span>
              <small>
                {venue.nextOpen !== null
                  ? `Öffnet ${fmtDate(venue.nextOpen, localeProfile)}`
                  : "Nächstes Öffnen unbekannt"}
                {" · "}
                {venue.nextClose !== null
                  ? `Schließt ${fmtDate(venue.nextClose, localeProfile)}`
                  : "Schließen unbekannt"}
                {venue.earlyClose ? " · verkürzter Handelstag" : ""}
                {venue.holiday ? ` · ${venue.holiday}` : ""}
              </small>
            </span>
          ))}
          <span className="insights-day-freshness">
            {session ? `${session.timezone} · ${session.source}` : ""}
            {" · "}Letzter erfolgreicher Datenabruf:{" "}
            {dash?.lastSuccessAt
              ? `${fmtDate(dash.lastSuccessAt, localeProfile)} (${fmtAge(dash.lastSuccessAt)})`
              : "noch keiner"}
          </span>
        </div>
        <div className="insights-day-actions">
          <RefreshButton
            onClick={dashboardResource.reload}
            loading={dashboardResource.loading}
            label="Daten aktualisieren"
          />
          <Button type="button" onClick={() => setCustomizing(true)}>
            <Settings2 aria-hidden="true" /> Anpassen
          </Button>
        </div>
      </header>

      {(dashboardResource.error || prefsError || seenError) && (
        <div className="insights-notices">
          {dashboardResource.error && (
            <ErrorNote
              message={dashboardResource.error}
              onRetry={dashboardResource.reload}
              stale={Boolean(dash)}
            />
          )}
          {prefsError && (
            <p className="insights-inline-gap" role="alert">
              {prefsError}{" "}
              <Button
                type="button"
                className="insights-small-btn"
                onClick={prefsResource.reload}
              >
                Personalisierung neu laden
              </Button>
            </p>
          )}
          {prefsResource.error && !prefs && (
            <p className="insights-inline-gap" role="note">
              Personalisierung nicht erreichbar ({prefsResource.error}). Es gilt
              das Standardlayout; Änderungen können nicht gespeichert werden.
            </p>
          )}
          {seenError && (
            <p className="insights-inline-gap" role="alert">
              Lesestand konnte nicht gespeichert werden: {seenError}
            </p>
          )}
        </div>
      )}

      {showMetrics && (
        <DashboardMetrics data={dash} profile={localeProfile} go={go} />
      )}

      <div
        className={`insights-desk ${mainOrder.length === 0 ? "insights-desk-empty" : ""}`}
        style={
          mainOrder.length ? { gridTemplateColumns: deskColumns() } : undefined
        }
      >
        {mainOrder.length === 0 && (
          <EmptyState
            icon={<Settings2 aria-hidden="true" />}
            title="Alle Hauptmodule sind ausgeblendet."
            action={
              <Button type="button" onClick={() => setCustomizing(true)}>
                Module einblenden
              </Button>
            }
          >
            Über „Anpassen“ lassen sich Watchlist, Chart und „Heute wichtig“
            wieder einblenden.
          </EmptyState>
        )}
        {mainOrder.map((id, index) => (
          <Fragment key={id}>
            {index > 0 && divider(mainOrder[index - 1], id)}
            {renderMain(id)}
          </Fragment>
        ))}
      </div>

      {lowerOrder.length > 0 && (
        <div className={`insights-lower insights-lower-${lowerOrder.length}`}>
          {lowerOrder.map((id) => renderLower(id))}
        </div>
      )}

      <DetailsTabs
        dashResource={dashboardResource}
        newsResource={newsResource}
        oppsResource={oppsResource}
        profile={localeProfile}
        watchlist={p.watchlist}
        go={go}
        readState={readState}
        seenIds={seenIdSet}
        onMarkSeen={markSeen}
      />

      {dash && (
        <GapList gaps={dash.gaps} title="Datenlücken & Hinweise (Dashboard)" />
      )}
      {dash && <SourceList sources={dash.sources} profile={localeProfile} />}

      {adding && (
        <Modal
          title="Symbol hinzufügen"
          close={() => {
            if (mutating) return;
            setAdding(false);
            setAddError("");
          }}
        >
          <SymbolSearchPanel
            p={p}
            onPick={(result) => {
              void addSymbol(result.symbol).then((ok) => {
                if (ok) setAdding(false);
              });
            }}
          />
          <p className="insights-fineprint">
            Die Watchlist wird lokal gespeichert (max. 100 Symbole). Eine
            Auswahl wird erst mit dem Klick auf einen Treffer übernommen.
          </p>
          {addError && (
            <span className="insights-inline-gap" role="alert">
              {addError}
            </span>
          )}
          <div className="insights-btn-row">
            <Button
              type="button"
              disabled={mutating}
              onClick={() => {
                setAdding(false);
                setAddError("");
              }}
            >
              Abbrechen
            </Button>
          </div>
        </Modal>
      )}

      {customizing && (
        <CustomizeModal
          prefs={activePrefs}
          saving={prefsSaving}
          error={prefsError}
          onClose={() => {
            if (!prefsSaving) setCustomizing(false);
          }}
          onSave={async (next) => {
            const ok = await savePreferences(next);
            if (ok) setCustomizing(false);
            return ok;
          }}
        />
      )}
    </div>
  );
}
