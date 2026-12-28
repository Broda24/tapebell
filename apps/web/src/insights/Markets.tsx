import { useMemo, useState } from "react";
import { ArrowUpRight, ChartColumn } from "lucide-react";
import { Button } from "@tapebell/ui";
import { api, type FeatureProps } from "../feature";
import { EChart, CHART_COLORS } from "./charts";
import {
  SESSION_STATE_LABELS,
  fmtAge,
  fmtCompact,
  fmtDate,
  fmtNumber,
  fmtSignedPercent,
  openChart,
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
  Loading,
  PanelHeader,
  RefreshButton,
  SourceList,
  useResource,
} from "./shared";
import type { MarketCell, MarketData, MarketSector } from "./types";

const PERIODS = ["1D", "1W", "1M"] as const;
type Period = (typeof PERIODS)[number];

function cellToneClass(cell: MarketCell): string {
  if (cell.changePercent === null) return "insights-heat-missing";
  if (cell.changePercent > 0.000001) return "insights-heat-up";
  if (cell.changePercent < -0.000001) return "insights-heat-down";
  return "insights-heat-flat";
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
            {sector.coverage.covered}/{sector.coverage.total} Titel bewertet
            {sector.sectorKnown ? "" : " · Sektorzuordnung fehlt"}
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

  return (
    <div className="insights-root insights-page insights-markets">
      <header className="insights-page-head">
        <div>
          <h1>Märkte</h1>
          <p>
            Sektor-Heatmap, Marktbreite und Marktstimmung mit Universum,
            Abdeckung, Session und Vergleichszeit. D08 zeigt den breiten
            Marktvergleich; D00 bleibt das persönliche Dashboard.
          </p>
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
          <Button type="button" onClick={() => go("D09")}>
            Screener <ArrowUpRight aria-hidden="true" />
          </Button>
          <Button type="button" onClick={() => go("D00")}>
            Dashboard <ArrowUpRight aria-hidden="true" />
          </Button>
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
          <section
            className="insights-meta-strip"
            aria-label="Universum und Vergleich"
          >
            <div>
              <span className="insights-meta-label">Universum</span>
              <strong>
                {data.universe.configured
                  ? data.universe.name
                  : "Kein Marktuniversum konfiguriert"}
              </strong>
              <small>
                {!data.universe.totalKnown
                  ? `${data.universe.loaded} Titel in der Heatmap geladen (Gesamtzahl unbekannt; D09 prüft paginiert)`
                  : data.universe.loaded < data.universe.total
                    ? `${data.universe.loaded} von ${data.universe.total} Titeln in der Heatmap geladen`
                    : `${data.universe.total} Titel konfiguriert`}{" "}
                · {data.universe.covered} bewertet · {missingUniverse} ohne
                vollständige Daten
                {notLoadedUniverse > 0
                  ? ` · ${notLoadedUniverse} weitere Titel nicht in der Heatmap (D09 prüft das Gesamtuniversum paginiert)`
                  : ""}{" "}
                · Quelle {data.universe.source}
              </small>
            </div>
            <div>
              <span className="insights-meta-label">Vergleichszeit</span>
              <strong>{data.comparison.label}</strong>
              <small>
                Marktstand:{" "}
                {data.comparison.asOf
                  ? `${fmtDate(data.comparison.asOf, profile)} (${fmtAge(data.comparison.asOf)})`
                  : "unbekannt"}{" "}
                · Abruf: {fmtDate(data.generatedAt, profile)}
              </small>
            </div>
            <div>
              <span className="insights-meta-label">Session</span>
              <strong>
                {data.session.exchange} ·{" "}
                {SESSION_STATE_LABELS[data.session.state]}
              </strong>
              <small>
                {data.session.nextOpen
                  ? `Öffnet ${fmtDate(data.session.nextOpen, profile)}`
                  : "Öffnen unbekannt"}{" "}
                ·{" "}
                {data.session.nextClose
                  ? `Schließt ${fmtDate(data.session.nextClose, profile)}`
                  : "Schließen unbekannt"}{" "}
                · {data.session.holiday ?? data.session.timezone}
              </small>
            </div>
            <div>
              <span className="insights-meta-label">Watchlist-Abgleich</span>
              <strong>
                {data.watchlistCoverage.inUniverse} von{" "}
                {data.watchlistCoverage.total} Watchlist-Symbolen im Universum
              </strong>
              <small>
                {data.watchlistCoverage.total -
                  data.watchlistCoverage.inUniverse >
                0
                  ? `${data.watchlistCoverage.total - data.watchlistCoverage.inUniverse} Watchlist-Symbole fehlen im Universum; D09 prüft Watchlist und Markt getrennt.`
                  : "Dieselbe Regel kann in D09 auf Watchlist oder Marktuniversum laufen."}
              </small>
            </div>
          </section>

          <section
            className="insights-market-summary"
            aria-label="Marktzusammenfassung"
          >
            <div className="insights-index-cards">
              {data.indices.map((index) => {
                const change = index.periodChangePercent ?? index.changePercent;
                return (
                  <article
                    key={index.symbol}
                    className="insights-card insights-index-card"
                  >
                    <header>
                      <h2>{index.label}</h2>
                      {index.delayed !== null && (
                        <DelayedBadge
                          delayed={index.delayed}
                          feed={index.feed}
                        />
                      )}
                    </header>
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
                  <p>
                    Keine Indexsymbole konfiguriert (INSIGHTS_INDEX_SYMBOLS).
                  </p>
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
                        ? "nur Watchlist"
                        : "keine Daten"}
                  </Badge>
                </header>
                <strong
                  className={`insights-index-price insights-sentiment-label ${toneClass(sentiment?.score ?? null)}`}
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
            </div>
            <div className="insights-card insights-breadth-card">
              <PanelHeader
                title="Marktbreite"
                subtitle={`Basis: ${breadth?.total ?? 0} Universumtitel · ${((breadth?.coverage ?? 0) * 100).toFixed(0)} % Abdeckung`}
              />
              <div className="insights-breadth-body">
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
                    <div className="insights-breadth-legend">
                      <span>
                        <b>{breadth.advancers}</b> Gewinner
                      </span>
                      <span>
                        <b>{breadth.unchanged}</b> unverändert
                      </span>
                      <span>
                        <b>{breadth.decliners}</b> Verlierer
                      </span>
                    </div>
                  </>
                ) : (
                  <p className="insights-inline-gap">
                    Marktbreite nicht berechenbar:{" "}
                    {breadth?.reason ?? "keine Daten"} Fehlende Daten werden
                    nicht als neutrales Signal gewertet.
                  </p>
                )}
                <p className="insights-fineprint">
                  Gleichgewichtete Tagesänderung der verfügbaren Universumtitel.
                  Die Heatmap verwendet den gewählten Zeitraum {period}; die
                  Stimmung nutzt Tagesänderungen.
                </p>
                {sentiment && (
                  <details className="insights-sentiment-details">
                    <summary>
                      Berechnung der Marktstimmung & Komponenten
                    </summary>
                    <p>{sentiment.method}</p>
                    <p>
                      Indizes: {sentiment.components.indices.coverage}/
                      {sentiment.components.indices.total} verfügbar
                      {sentiment.components.indices.missing.length
                        ? ` (fehlend: ${sentiment.components.indices.missing.join(", ")})`
                        : ""}
                      . Marktbreite:{" "}
                      {sentiment.components.breadth.available
                        ? `${sentiment.components.breadth.advancers} Gewinner, ${sentiment.components.breadth.decliners} Verlierer, ${sentiment.components.breadth.unchanged} unverändert`
                        : (sentiment.components.breadth.reason ??
                          "nicht verfügbar")}
                      . Volatilität:{" "}
                      {sentiment.components.volatility.available
                        ? `${sentiment.components.volatility.symbol} ${fmtNumber(sentiment.components.volatility.level, profile.locale, 2)}`
                        : (sentiment.components.volatility.reason ??
                          "nicht verfügbar")}
                      . Stand {fmtDate(sentiment.asOf, profile)}; Quellen:{" "}
                      {sentiment.sources.length
                        ? sentiment.sources.join(", ")
                        : "keine"}
                      .
                    </p>
                  </details>
                )}
              </div>
            </div>
          </section>

          <section
            className="insights-card insights-heatmap-card"
            aria-label="Sektor-Heatmap"
          >
            <PanelHeader
              title="Sektor-Heatmap"
              subtitle={`${data.sectors.length} Gruppen · Zeitraum ${data.comparison.label} · Klick auf eine Kachel öffnet D01`}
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
            {data.sectors.length === 0 ? (
              <EmptyState
                icon={<ChartColumn aria-hidden="true" />}
                title="Kein Marktuniversum für die Heatmap konfiguriert."
              >
                Hinterlege <code>INSIGHTS_UNIVERSE</code> (kommagetrennte
                Symbole) oder <code>INSIGHTS_UNIVERSE_URL</code> sowie optional{" "}
                <code>INSIGHTS_SECTORS</code>. Ohne Universum zeigt D08 nur
                Indizes und Stimmung; es werden keine Beispielsektoren erzeugt.
              </EmptyState>
            ) : (
              <>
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
                <div className="insights-heatmap-chart">
                  <PanelHeader
                    title="Sektorperformance"
                    subtitle="Gleichgewichtete Ø-Änderung je Sektor; nur Sektoren mit gültigen Werten."
                  />
                  {sectorOption ? (
                    <EChart
                      option={sectorOption}
                      height={Math.max(
                        220,
                        Math.min(
                          420,
                          data.sectors.filter(
                            (s) => s.averageChangePercent !== null,
                          ).length *
                            34 +
                            48,
                        ),
                      )}
                      ariaLabel={`Balkendiagramm der Sektorperformance für ${data.comparison.label}`}
                    />
                  ) : (
                    <EmptyState title="Keine gültigen Sektorwerte für das Diagramm.">
                      Die Abdeckung ist in den Lücken unten ausgewiesen.
                    </EmptyState>
                  )}
                </div>
              </>
            )}
          </section>

          {data.gaps.length > 0 && (
            <section
              className="insights-card insights-outages"
              aria-label="Ausfälle und Datenlücken"
            >
              <PanelHeader
                title="Ausfälle & Abdeckung"
                subtitle={`${data.gaps.length} Hinweise · ${data.universe.covered}/${data.universe.loaded} geladene Universumtitel bewertet (${data.universe.loaded}${data.universe.totalKnown ? `/${data.universe.total}` : ""} geladen) · ${data.indices.filter((i) => i.price === null).length} Indizes ohne Kurs`}
              />
              <div className="insights-card-body">
                <GapList
                  gaps={data.gaps}
                  title="Datenlücken der Marktübersicht"
                />
              </div>
            </section>
          )}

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
