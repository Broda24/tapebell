import { useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  CalendarDays,
  ChartColumn,
  ExternalLink,
  Newspaper,
} from "lucide-react";
import { Button } from "@tapebell/ui";
import { api, bars, type FeatureProps } from "../feature";
import { EChart, Sparkline, CHART_COLORS } from "./charts";
import {
  CALENDAR_TYPE_LABELS,
  IMPORTANCE_LABELS,
  SESSION_STATE_LABELS,
  fmtAge,
  fmtCompact,
  fmtCount,
  fmtDate,
  fmtDateOnly,
  fmtNumber,
  fmtSignedPercent,
  openChart,
  sentimentToneClass,
  toneClass,
  type LocaleProfile,
} from "./format";
import {
  AsOf,
  Badge,
  Dash,
  DelayedBadge,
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
  CalendarResponse,
  MarketCell,
  MarketData,
  MarketSector,
  NewsResponse,
} from "./types";

const PERIODS = ["1D", "1W", "1M"] as const;
type Period = (typeof PERIODS)[number];

function cellToneClass(cell: MarketCell): string {
  if (cell.changePercent === null) return "insights-heat-missing";
  if (cell.changePercent > 0.000001) return "insights-heat-up";
  if (cell.changePercent < -0.000001) return "insights-heat-down";
  return "insights-heat-flat";
}

function localDateInput(ms: number, zone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

function useIndexSparklines(symbolKey: string): Record<string, number[] | null> {
  const [map, setMap] = useState<Record<string, number[] | null>>({});
  useEffect(() => {
    if (!symbolKey) {
      setMap({});
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    const symbols = symbolKey.split(",").filter(Boolean);
    void Promise.all(
      symbols.map(async (symbol) => {
        try {
          const series = await bars(symbol, "D", controller.signal);
          const closes = series.bars
            .map((bar) => bar.close)
            .filter((value) => Number.isFinite(value))
            .slice(-20);
          return [symbol, closes.length >= 2 ? closes : null] as const;
        } catch {
          return [symbol, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setMap(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [symbolKey]);
  return map;
}

function SectorGroup({
  sector,
  profile,
  go,
}: {
  sector: MarketSector;
  profile: LocaleProfile;
  go: FeatureProps["go"];
}) {
  return (
    <section className="insights-sector" aria-label={`Sektor ${sector.sector}`}>
      <header className="insights-sector-head">
        <div>
          <h3>{sector.sector}</h3>
          <small>
            {sector.coverage.covered}/{sector.coverage.total} Titel
            {sector.sectorKnown ? "" : " · Zuordnung fehlt"}
          </small>
        </div>
        <div className="insights-sector-stats">
          <strong className={toneClass(sector.averageChangePercent)}>
            {fmtSignedPercent(sector.averageChangePercent, profile.locale)}
          </strong>
          <small>
            {sector.advancers} ↑ · {sector.decliners} ↓ · {sector.unchanged} ±
          </small>
        </div>
      </header>
      <div className="insights-heat-grid">
        {sector.cells.map((cell) => (
          <button
            key={cell.symbol}
            type="button"
            className={`insights-heat-cell ${cellToneClass(cell)}`}
            onClick={() =>
              openChart(go, cell.symbol, {
                interval: "D",
                feed: null,
                source: cell.source,
              })
            }
            aria-label={`${cell.symbol}: ${cell.changePercent === null ? "keine Daten" : fmtSignedPercent(cell.changePercent, profile.locale)}; Chart öffnen`}
            title={`${cell.name ?? cell.symbol} · ${cell.changePercent === null ? "keine Bewertung" : fmtSignedPercent(cell.changePercent, profile.locale)} · Quelle ${cell.source ?? "unbekannt"} · Stand ${cell.time ? fmtDate(cell.time, profile) : "unbekannt"}${cell.delayed ? " · verzögert" : ""}`}
          >
            <b>{cell.symbol}</b>
            <span>
              {cell.changePercent === null
                ? "keine Daten"
                : fmtSignedPercent(cell.changePercent, profile.locale)}
            </span>
            <small>
              {cell.price === null ? (
                <Dash />
              ) : (
                fmtNumber(cell.price, profile.locale, 2)
              )}
              {cell.volume !== null
                ? ` · ${fmtCompact(cell.volume, profile.locale)}`
                : ""}
            </small>
          </button>
        ))}
      </div>
    </section>
  );
}

export function InsightsMarkets({ p, go }: FeatureProps) {
  const [period, setPeriod] = useState<Period>("1D");
  const profile: LocaleProfile = {
    locale: p.locale,
    zone: p.zone,
    clock24: p.clock24,
    currency: p.currency,
    privacy: p.privacy,
  };
  const watchlistKey = p.watchlist.join(",");
  const resource = useResource<MarketData>(
    `insights:market:${watchlistKey}|${p.market}|${period}`,
    (signal) => {
      const query = new URLSearchParams({
        symbols: watchlistKey,
        period,
        market: p.market,
      });
      return api<MarketData>(
        `insights/market?${query.toString()}`,
        undefined,
        signal,
      );
    },
    32_000,
  );
  const data = resource.data;
  const newsResource = useResource<NewsResponse>(
    `insights:market-news:${watchlistKey}|${p.market}`,
    (signal) => {
      const query = new URLSearchParams({
        watchlist: watchlistKey,
        portfolio: "",
        market: p.market,
        limit: "12",
      });
      return api<NewsResponse>(
        `insights/news?${query.toString()}`,
        undefined,
        signal,
      );
    },
    24_000,
  );
  const calendarRange = useMemo(() => {
    const now = Date.now();
    return {
      from: localDateInput(now, p.zone),
      to: localDateInput(now + 7 * 86_400_000, p.zone),
    };
  }, [p.zone]);
  const calendarResource = useResource<CalendarResponse>(
    `insights:market-calendar:${calendarRange.from}:${calendarRange.to}`,
    (signal) =>
      api<CalendarResponse>(
        `insights/calendar?${new URLSearchParams({
          from: calendarRange.from,
          to: calendarRange.to,
          types: "macro,centralbank,dividend,earnings",
        }).toString()}`,
        undefined,
        signal,
      ),
    26_000,
  );

  const indexSymbolKey = useMemo(
    () => (data?.indices ?? []).map((index) => index.symbol).join(","),
    [data],
  );
  const sparklines = useIndexSparklines(indexSymbolKey);

  const sectorOption = useMemo(() => {
    const valid = (data?.sectors ?? []).filter(
      (sector): sector is MarketSector & { averageChangePercent: number } =>
        sector.averageChangePercent !== null,
    );
    if (!valid.length) return null;
    const ascending = [...valid].sort(
      (a, b) => a.averageChangePercent - b.averageChangePercent,
    );
    return {
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis" as const,
        axisPointer: { type: "shadow" as const },
      },
      grid: { left: 150, right: 34, top: 12, bottom: 28 },
      xAxis: {
        type: "value" as const,
        axisLabel: {
          color: CHART_COLORS.muted,
          fontSize: 10,
          formatter: "{value} %",
        },
        splitLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      yAxis: {
        type: "category" as const,
        data: ascending.map((s) => s.sector),
        axisLabel: {
          color: CHART_COLORS.text,
          fontSize: 11,
          width: 130,
          overflow: "truncate" as const,
        },
        axisLine: { lineStyle: { color: CHART_COLORS.line } },
      },
      series: [
        {
          name: "Ø Änderung",
          type: "bar" as const,
          barMaxWidth: 16,
          data: ascending.map((s) => ({
            value: Number(s.averageChangePercent.toFixed(2)),
            itemStyle: {
              color:
                s.averageChangePercent > 0
                  ? CHART_COLORS.up
                  : s.averageChangePercent < 0
                    ? CHART_COLORS.down
                    : CHART_COLORS.muted,
            },
          })),
        },
      ],
    };
  }, [data]);

  const breadth = data?.sentiment.components.breadth;
  const sentiment = data?.sentiment;
  const missingUniverse = data
    ? Math.max(0, data.universe.loaded - data.universe.covered)
    : 0;
  const notLoadedUniverse = data
    ? data.universe.totalKnown
      ? Math.max(0, data.universe.total - data.universe.loaded)
      : 0
    : 0;
  const news = newsResource.data;
  const calendar = calendarResource.data;
  const events = calendar?.events ?? [];

  return (
    <div className="insights-root insights-page insights-markets">
      <InsightsTabs page="D08" go={go} />
      <header className="insights-page-head insights-compact-head">
        <div className="insights-headline">
          <h1>Märkte</h1>
          <span className="insights-head-meta">
            Sektor-Heatmap, Indizes, Marktbreite und Stimmung
          </span>
        </div>
        <div className="insights-page-actions">
          <div
            className="insights-segmented"
            role="group"
            aria-label="Vergleichszeitraum"
          >
            {PERIODS.map((value) => (
              <Button
                key={value}
                type="button"
                aria-pressed={period === value}
                className={period === value ? "insights-seg-active" : ""}
                onClick={() => setPeriod(value)}
              >
                {value}
              </Button>
            ))}
          </div>
          <RefreshButton onClick={resource.reload} loading={resource.loading} />
        </div>
      </header>

      {resource.loading && !data && (
        <Loading label="Marktübersicht wird geladen …" />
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
          <div className="insights-market-meta" aria-label="Universum und Vergleich">
            <span>
              <b>Universum</b>{" "}
              {data.universe.configured
                ? data.universe.name
                : "nicht konfiguriert"}{" "}
              · {data.universe.covered}/{data.universe.loaded} bewertet
              {data.universe.totalKnown
                ? ` von ${data.universe.total}`
                : ""}
              {missingUniverse > 0 ? ` · ${missingUniverse} ohne Daten` : ""}
            </span>
            <span>
              <b>Vergleich</b> {data.comparison.label}
              {data.comparison.asOf
                ? ` · Stand ${fmtDate(data.comparison.asOf, profile)} (${fmtAge(data.comparison.asOf)})`
                : ""}
            </span>
            <span>
              <b>Session</b> {data.session.exchange} ·{" "}
              {SESSION_STATE_LABELS[data.session.state]}
              {data.session.nextClose
                ? ` · Schluss ${fmtDate(data.session.nextClose, profile)}`
                : ""}
            </span>
            <span>
              <b>Watchlist</b> {data.watchlistCoverage.inUniverse}/
              {data.watchlistCoverage.total} im Universum
            </span>
          </div>

          <section className="insights-index-band" aria-label="Indizes und Stimmung">
            {data.indices.map((index) => {
              const change =
                index.periodChangePercent ?? index.changePercent;
              return (
                <article
                  key={index.symbol}
                  className="insights-card insights-index-card"
                >
                  <header>
                    <h2>{index.label}</h2>
                    {index.delayed !== null && (
                      <DelayedBadge delayed={index.delayed} feed={index.feed} />
                    )}
                  </header>
                  <div className="insights-index-card-main">
                    <div>
                      <strong className="insights-index-price">
                        {index.price === null ? (
                          <Dash />
                        ) : (
                          fmtNumber(index.price, profile.locale, 2)
                        )}
                      </strong>
                      <span
                        className={`insights-index-change ${toneClass(change)}`}
                      >
                        {fmtSignedPercent(change, profile.locale)}{" "}
                        <small>{period}</small>
                      </span>
                    </div>
                    <Sparkline
                      values={sparklines[index.symbol] ?? null}
                      width={70}
                      height={26}
                      label={`${index.label} Verlauf`}
                    />
                  </div>
                  <small>
                    {index.time
                      ? `${fmtDate(index.time, profile)} · ${index.source}`
                      : index.source}
                  </small>
                </article>
              );
            })}
            {data.indices.length === 0 && (
              <article className="insights-card insights-index-card">
                <h2>Marktindizes</h2>
                <p className="insights-muted">Keine Indexsymbole konfiguriert.</p>
              </article>
            )}
            <article className="insights-card insights-index-card">
              <header>
                <h2>Volatilität · {data.volatility.label}</h2>
                {data.volatility.quote && (
                  <DelayedBadge
                    delayed={data.volatility.quote.delayed}
                    feed={data.volatility.quote.feed}
                  />
                )}
              </header>
              <div className="insights-index-card-main">
                <div>
                  <strong className="insights-index-price">
                    {data.volatility.quote?.price != null ? (
                      fmtNumber(data.volatility.quote.price, profile.locale, 2)
                    ) : (
                      <Dash />
                    )}
                  </strong>
                  <span
                    className={`insights-index-change ${toneClass(data.volatility.quote?.changePercent ?? null)}`}
                  >
                    {fmtSignedPercent(
                      data.volatility.quote?.changePercent ?? null,
                      profile.locale,
                    )}{" "}
                    <small>Tag</small>
                  </span>
                </div>
              </div>
              <small>
                {data.volatility.quote
                  ? `${data.volatility.quote.time ? fmtDate(data.volatility.quote.time, profile) : "Stand unbekannt"} · ${data.volatility.quote.source}`
                  : (sentiment?.components.volatility.reason ??
                    "Keine Volatilitätsdaten.")}
              </small>
            </article>
            <article className="insights-card insights-index-card insights-sentiment-card">
              <header>
                <h2>Marktstimmung</h2>
                <Badge
                  tone={
                    sentiment?.basis === "market"
                      ? "info"
                      : sentiment?.basis === "watchlist"
                        ? "warn"
                        : "muted"
                  }
                >
                  {sentiment?.basis === "market"
                    ? "Markt"
                    : sentiment?.basis === "watchlist"
                      ? "Watchlist"
                      : "keine Daten"}
                </Badge>
              </header>
              <strong
                className={`insights-index-price insights-sentiment-label ${sentiment?.label ? sentimentToneClass(sentiment.label, sentiment.score) : "insights-muted"}`}
              >
                {sentiment?.label ?? "nicht verfügbar"}
              </strong>
              <span className="insights-muted">
                {sentiment?.score !== null && sentiment?.score !== undefined
                  ? `Score ${fmtNumber(sentiment.score, profile.locale, 2)}`
                  : "Score nicht berechenbar"}
              </span>
              <small>{sentiment?.method}</small>
            </article>
          </section>

          <div className="insights-market-layout">
            <div className="insights-market-main">
              <section
                className="insights-card insights-heatmap-card"
                aria-label="Sektor-Heatmap"
              >
                <PanelHeader
                  title="Sektor-Heatmap"
                  subtitle={`${data.sectors.length} Sektoren · ${data.comparison.label} · Klick öffnet den Chart`}
                  actions={
                    <span className="insights-heat-legend">
                      <span className="insights-heat-key insights-heat-up">
                        positiv
                      </span>
                      <span className="insights-heat-key insights-heat-flat">
                        unverändert
                      </span>
                      <span className="insights-heat-key insights-heat-down">
                        negativ
                      </span>
                      <span className="insights-heat-key insights-heat-missing">
                        keine Daten
                      </span>
                    </span>
                  }
                />
                <div className="insights-market-breadth">
                  {breadth?.available ? (
                    <>
                      <div
                        className="insights-breadth-bar"
                        role="img"
                        aria-label={`${breadth.advancers} Gewinner, ${breadth.decliners} Verlierer, ${breadth.unchanged} unverändert`}
                      >
                        <span
                          className="insights-breadth-up"
                          style={{ flexGrow: breadth.advancers }}
                        />
                        <span
                          className="insights-breadth-flat"
                          style={{ flexGrow: breadth.unchanged }}
                        />
                        <span
                          className="insights-breadth-down"
                          style={{ flexGrow: breadth.decliners }}
                        />
                      </div>
                      <span className="insights-breadth-legend">
                        <span>
                          <b>{breadth.advancers}</b> Gewinner
                        </span>
                        <span>
                          <b>{breadth.unchanged}</b> unverändert
                        </span>
                        <span>
                          <b>{breadth.decliners}</b> Verlierer
                        </span>
                        <span className="insights-muted">
                          {breadth.total} Titel ·{" "}
                          {(breadth.coverage * 100).toFixed(0)} % Abdeckung
                        </span>
                      </span>
                    </>
                  ) : (
                    <span className="insights-inline-gap">
                      Marktbreite nicht berechenbar:{" "}
                      {breadth?.reason ?? "keine Daten"}
                    </span>
                  )}
                </div>
                {data.sectors.length === 0 ? (
                  <EmptyState
                    icon={<ChartColumn aria-hidden="true" />}
                    title="Kein Marktuniversum für die Heatmap konfiguriert."
                  >
                    Ohne konfiguriertes Universum zeigt die Ansicht nur Indizes
                    und Stimmung; es werden keine Beispielsektoren erzeugt.
                  </EmptyState>
                ) : (
                  <div className="insights-heatmap">
                    {data.sectors.map((sector) => (
                      <SectorGroup
                        key={`${sector.sectorKnown ? "known" : "unknown"}-${sector.sector}`}
                        sector={sector}
                        profile={profile}
                        go={go}
                      />
                    ))}
                  </div>
                )}
                {data.sectors.length > 0 && (
                  <details className="insights-heatmap-details">
                    <summary>Sektorperformance als Balkendiagramm</summary>
                    {sectorOption ? (
                      <EChart
                        option={sectorOption}
                        height={Math.max(
                          180,
                          Math.min(
                            380,
                            data.sectors.filter(
                              (s) => s.averageChangePercent !== null,
                            ).length *
                              30 +
                              44,
                          ),
                        )}
                        ariaLabel={`Balkendiagramm der Sektorperformance für ${data.comparison.label}`}
                      />
                    ) : (
                      <EmptyState title="Keine gültigen Sektorwerte für das Diagramm.">
                        Die Abdeckung ist in den Lücken unten ausgewiesen.
                      </EmptyState>
                    )}
                  </details>
                )}
              </section>
            </div>

            <aside className="insights-market-side">
              <section
                className="insights-card insights-market-news"
                aria-label="Nachrichten"
              >
                <PanelHeader
                  title="Nachrichten"
                  subtitle={
                    news?.source?.configured
                      ? `Quelle: ${news.source.name}`
                      : "Depot, Watchlist und Markt"
                  }
                />
                <div className="insights-card-body insights-side-scroll">
                  {newsResource.loading && !news && (
                    <Loading label="Nachrichten werden geladen …" />
                  )}
                  {newsResource.error && (
                    <ErrorNote
                      message={newsResource.error}
                      onRetry={newsResource.reload}
                      stale={Boolean(news)}
                    />
                  )}
                  {news && news.items.length === 0 && (
                    <EmptyState
                      icon={<Newspaper aria-hidden="true" />}
                      title="Keine Nachrichten geladen."
                    >
                      {news.source.configured
                        ? "Die Nachrichtenquelle lieferte keine Einträge."
                        : "Keine Nachrichtenquelle konfiguriert."}
                    </EmptyState>
                  )}
                  {news && news.items.length > 0 && (
                    <ul className="insights-side-list">
                      {news.items.slice(0, 8).map((item) => (
                        <li key={item.id} className="insights-side-item">
                          <div className="insights-side-item-head">
                            <span className="insights-side-tags">
                              {item.relevance.portfolio && (
                                <Badge tone="info">Depot</Badge>
                              )}
                              {item.relevance.watchlist && (
                                <Badge tone="neutral">Watchlist</Badge>
                              )}
                              {!item.relevance.portfolio &&
                                !item.relevance.watchlist && (
                                  <Badge tone="muted">Markt</Badge>
                                )}
                            </span>
                            <span className="insights-news-time">
                              {item.publishedAt
                                ? fmtAge(item.publishedAt)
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
                              {item.title}{" "}
                              <ExternalLink aria-hidden="true" />
                            </a>
                          ) : (
                            <strong className="insights-news-title">
                              {item.title}
                            </strong>
                          )}
                          <p className="insights-item-meta">
                            {item.source}
                            {item.publishedAt
                              ? ` · ${fmtDate(item.publishedAt, profile)}`
                              : ""}
                            {item.symbols.length
                              ? ` · ${item.symbols.join(", ")}`
                              : ""}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="insights-card-foot">
                  <AsOf
                    ms={news?.source.asOf ?? null}
                    profile={profile}
                    label="Stand"
                  />
                </div>
              </section>

              <section
                className="insights-card insights-market-calendar"
                aria-label="Kalender"
              >
                <PanelHeader
                  title="Kalender"
                  subtitle={`${fmtDateOnly(calendarRange.from, p.locale)} bis ${fmtDateOnly(calendarRange.to, p.locale)}`}
                  actions={
                    <Button
                      type="button"
                      className="insights-small-btn"
                      onClick={() => go("D25")}
                    >
                      Alle Termine <ArrowUpRight aria-hidden="true" />
                    </Button>
                  }
                />
                <div className="insights-card-body insights-side-scroll">
                  {calendarResource.loading && !calendar && (
                    <Loading label="Termine werden geladen …" />
                  )}
                  {calendarResource.error && (
                    <ErrorNote
                      message={calendarResource.error}
                      onRetry={calendarResource.reload}
                      stale={Boolean(calendar)}
                    />
                  )}
                  {calendar && events.length === 0 && (
                    <EmptyState
                      icon={<CalendarDays aria-hidden="true" />}
                      title="Keine Termine in den nächsten 7 Tagen."
                    >
                      Die Kalenderquelle lieferte für diesen Zeitraum keine
                      Einträge.
                    </EmptyState>
                  )}
                  {events.length > 0 && (
                    <ul className="insights-side-list">
                      {events.slice(0, 8).map((event) => (
                        <li key={event.id} className="insights-side-item">
                          <div className="insights-side-item-head">
                            <span className="insights-side-tags">
                              <Badge
                                tone={
                                  event.importance === "high"
                                    ? "warn"
                                    : event.importance === "medium"
                                      ? "info"
                                      : "muted"
                                }
                              >
                                {IMPORTANCE_LABELS[event.importance] ??
                                  event.importance}
                              </Badge>
                              <span className="insights-muted">
                                {CALENDAR_TYPE_LABELS[event.type] ?? event.type}
                                {event.country ? ` · ${event.country}` : ""}
                              </span>
                            </span>
                            <span className="insights-news-time">
                              {event.allDay || event.time === null
                                ? event.date
                                  ? fmtDateOnly(event.date, p.locale)
                                  : "Datum unbekannt"
                                : fmtDate(event.time, profile)}
                            </span>
                          </div>
                          {event.url ? (
                            <a
                              className="insights-news-title"
                              href={event.url}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {event.title}{" "}
                              <ExternalLink aria-hidden="true" />
                            </a>
                          ) : (
                            <strong className="insights-news-title">
                              {event.title}
                            </strong>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="insights-card-foot">
                  <span className="insights-muted">
                    {events.length > 8
                      ? `${fmtCount(events.length, "Termin", "Termine")} geladen`
                      : fmtCount(events.length, "Termin", "Termine")}
                  </span>
                  <Button
                    type="button"
                    className="insights-small-btn"
                    onClick={() => go("D27")}
                  >
                    Optionen <ArrowUpRight aria-hidden="true" />
                  </Button>
                </div>
              </section>
            </aside>
          </div>

          <details className="insights-market-meta-details">
            <summary>Details zu Universum, Abdeckung und Quellen</summary>
            <div className="insights-market-meta-details-body">
              <p>
                {data.universe.configured
                  ? data.universe.name
                  : "Kein Marktuniversum konfiguriert"}
                : {data.universe.loaded} Titel in der Heatmap geladen
                {data.universe.totalKnown
                  ? `, ${data.universe.total} insgesamt`
                  : ", Gesamtzahl unbekannt"}
                ; {data.universe.covered} bewertet, {missingUniverse} ohne
                vollständige Daten
                {notLoadedUniverse > 0
                  ? `, ${notLoadedUniverse} nicht in der Heatmap`
                  : ""}
                . Quelle {data.universe.source}.
              </p>
              <p>
                Marktstand:{" "}
                {data.comparison.asOf
                  ? `${fmtDate(data.comparison.asOf, profile)} (${fmtAge(data.comparison.asOf)})`
                  : "unbekannt"}{" "}
                · Abruf {fmtDate(data.generatedAt, profile)} · Session{" "}
                {data.session.exchange}{" "}
                {data.session.nextOpen
                  ? `öffnet ${fmtDate(data.session.nextOpen, profile)}`
                  : ""}{" "}
                {data.session.nextClose
                  ? `schließt ${fmtDate(data.session.nextClose, profile)}`
                  : ""}
                {data.session.holiday ? ` · ${data.session.holiday}` : ""}.
                Watchlist-Abgleich: {data.watchlistCoverage.inUniverse} von{" "}
                {data.watchlistCoverage.total} Symbolen im Universum.
              </p>
              {sentiment && (
                <p>
                  Stimmung: {sentiment.method} Indizes{" "}
                  {sentiment.components.indices.coverage}/
                  {sentiment.components.indices.total}; Marktbreite{" "}
                  {sentiment.components.breadth.available
                    ? `${sentiment.components.breadth.advancers} Gewinner, ${sentiment.components.breadth.decliners} Verlierer, ${sentiment.components.breadth.unchanged} unverändert`
                    : (sentiment.components.breadth.reason ?? "nicht verfügbar")}
                  ; Volatilität{" "}
                  {sentiment.components.volatility.available &&
                  sentiment.components.volatility.level !== null
                    ? `${sentiment.components.volatility.symbol} ${fmtNumber(sentiment.components.volatility.level, profile.locale, 2)}`
                    : (sentiment.components.volatility.reason ??
                      "nicht verfügbar")}
                  . Stand {fmtDate(sentiment.asOf, profile)}; Quellen:{" "}
                  {sentiment.sources.length
                    ? sentiment.sources.join(", ")
                    : "keine"}
                  .
                </p>
              )}
            </div>
          </details>

          <GapList
            gaps={data.gaps}
            title="Datenlücken & Hinweise (Marktübersicht)"
          />
          <div className="insights-page-footer">
            <AsOf
              ms={data.lastSuccessAt}
              profile={profile}
              label="Letzter erfolgreicher Datenabruf"
            />
            <span>
              Erzeugt {fmtDate(data.generatedAt, profile)} · Marktfokus{" "}
              {data.market}
            </span>
          </div>
          <SourceList sources={data.sources} profile={profile} />
        </>
      )}
    </div>
  );
}
