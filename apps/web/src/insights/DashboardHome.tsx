import { openGuide } from "../providerGuide";
import { defaultLayout, useDashboardLayout } from "./dashboardLayout";
import { panelProps, tabProps } from "../tabs";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowRight,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  CalendarDays,
  ChartNoAxesCombined,
  ExternalLink,
  Layers,
  Maximize2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Settings2,
  X,
} from "lucide-react";
import type { Profile } from "@tapebell/contracts";
import { Button, Modal, Tool } from "@tapebell/ui";
import { api, bars, type FeatureProps } from "../feature";
import { SymbolSearchPanel } from "../market/components";
import {
  buildWatchlistProfile,
  readWatchlists,
} from "../market/watchlists";
import { Sparkline } from "./charts";
import {
  IMPORTANCE_LABELS,
  fmtCompact,
  fmtCount,
  fmtDate,
  fmtMoney,
  fmtNumber,
  fmtSignedPercent,
  fmtTime,
  openChart,
  operatorLabel,
  optionActivityTooltip,
  toneClass,
  type LocaleProfile,
} from "./format";
import { ErrorNote, Loading, useResource } from "./shared";
import {
  benchmarkInfo, hasHeatVolume, heatPeriods, heatVolumeWeights, listCoverage,
  refreshNote, sentimentView, tradingStatus, watchSummary, watchTargets,
} from "./dashboardView";
import type {
  CalendarResponse,
  DashboardData,
  EarningsEvent,
  MarketCell,
  MarketData,
  NewsResponse,
  OpportunitiesResponse,
  OptionActivityResponse,
  PerformanceResponse,
} from "./types";
import "./dashboardHome.css";

interface FinanceSummaryView {
  portfolioCount?: number;
  hasBookings?: boolean;
  value: number | null;
  day: number | null;
  currency: string;
  positions: { symbol: string; quantity: number }[];
  asOf?: number | null;
  dayBaseAsOf?: number | null;
  dayBaseValue?: number | null;
  source?: string | null;
  stale?: boolean;
  missing?: string[];
  notes?: string[];
  dayIncludesCashflows?: boolean;
}

const MODULE_KEYS = [
  ["metrics", "Depotwert & Marktbreite"],
  ["watchlist", "Watchlist"],
  ["heatmap", "Sektor-Heatmap"],
  ["events", "Heute wichtig"],
  ["earnings", "Earnings"],
  ["opportunities", "Chancen"],
  ["news", "Nachrichten"],
  ["movers", "Gewinner / Verlierer"],
  ["options", "Optionsaktivität (geschätzt)"],
  ["calendar", "Konjunktur"],
] as const;
type ModuleKey = (typeof MODULE_KEYS)[number][0];
type Visibility = Record<ModuleKey, boolean>;
const DEFAULT_VISIBILITY: Visibility = Object.fromEntries(
  MODULE_KEYS.map(([key]) => [key, true]),
) as Visibility;
const VISIBILITY_KEY = "tapebell:dashboard:visibility:v1";

type GapLike = DashboardData["gaps"][number];
type MarketEarningsBlock = {
  date: string;
  events: EarningsEvent[];
  source: string;
  configured: boolean;
  asOf: number | null;
  gaps: GapLike[];
};
type DashboardWithMarketEarnings = DashboardData & {
  marketEarnings?: MarketEarningsBlock;
};

function loadVisibility(): Visibility {
  try {
    const raw = window.localStorage.getItem(VISIBILITY_KEY);
    if (!raw) return DEFAULT_VISIBILITY;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(
      MODULE_KEYS.map(([key]) => [key, parsed[key] !== false]),
    ) as Visibility;
  } catch {
    return DEFAULT_VISIBILITY;
  }
}

function dayOfMonth(ms: number | null | undefined, p: Profile): string {
  if (!ms) return "—";
  return new Intl.DateTimeFormat(p.locale, {
    timeZone: p.zone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(ms));
}

function dayMonth(ms: number | null | undefined, p: Profile): string {
  if (!ms) return "—";
  return new Intl.DateTimeFormat(p.locale, {
    timeZone: p.zone,
    day: "2-digit",
    month: "2-digit",
  }).format(new Date(ms));
}

function longDate(ms: number, p: Profile): string {
  try {
    return new Intl.DateTimeFormat(p.locale, {
      timeZone: p.zone,
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function zoneShort(ms: number, p: Profile): string {
  try {
    const parts = new Intl.DateTimeFormat(p.locale, {
      timeZone: p.zone,
      timeZoneName: "short",
    }).formatToParts(new Date(ms));
    return parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
}

function shortSource(source: string | null | undefined): string {
  if (!source) return "Quelle unbekannt";
  if (/alpaca/i.test(source)) return source.match(/alpaca[^\s·]*/i)?.[0] ?? "Alpaca";
  if (/yfinance/i.test(source)) return "yfinance";
  if (/market\.quote/i.test(source)) return "Marktroute";
  return source.split(" (")[0]!.split(" · ")[0]!.slice(0, 24);
}

function sourceLabel(source: string | null | undefined): string {
  if (!source) return "Quelle unbekannt";
  const value = source.trim();
  if (/^INSIGHTS_NEWS_URL$/i.test(value) || /^news$/i.test(value))
    return "Nachrichtenquelle";
  if (/^INSIGHTS_CALENDAR_URL$/i.test(value)) return "Kalenderquelle";
  if (/^INSIGHTS_/i.test(value)) return "Datenquelle";
  if (/^ALPACA_/i.test(value)) return "Marktdatenquelle";
  if (/^MARKET_/i.test(value)) return "Marktdatenquelle";
  if (/finance\.|\/api\/finance/i.test(value)) return "Finanzdienst";
  if (/yfinance Companion \(news\)/i.test(value)) return "yfinance Companion";
  if (/yfinance Companion \(earnings\)/i.test(value)) return "yfinance Companion";
  if (/^Earnings heute$/i.test(value)) return "Earnings heute";
  return shortSource(value);
}

const AREA_LABELS: Record<string, string> = {
  quotes: "Kurse",
  bars: "Tagesbars",
  universe: "Marktuniversum",
  news: "Nachrichten",
  earnings: "Earnings",
  calendar: "Kalender",
  portfolio: "Depot",
  options: "Optionsdaten",
  indices: "Indizes",
  volatility: "Volatilität",
  today: "Heutige Ereignisse",
  watchlist: "Watchlist",
};

function friendlyArea(area: string): string {
  if (AREA_LABELS[area]) return AREA_LABELS[area]!;
  const cleaned = cleanUserText(area);
  return cleaned || "Datenquelle";
}

function looksTechnical(raw: string): boolean {
  return /INSIGHTS_[A-Z0-9_]+|MARKET_[A-Z0-9_]+|ALPACA_[A-Z0-9_]+|\/api\/|HTTP\s*\d{3}|\bHTTP\b|\bENV\b|MARKET_COMPANION|\bToken\b|nicht konfiguriert|unconfigured/i.test(
    raw,
  );
}

function friendlyGapText(
  gap: GapLike | null | undefined,
  fallback: string,
): { text: string; setup: boolean } {
  if (!gap) return { text: fallback, setup: false };
  const raw = gap.message.trim();
  const setup = gap.code === "unconfigured";
  if (!raw || looksTechnical(raw)) return { text: fallback, setup: setup || looksTechnical(raw) };
  return { text: raw, setup };
}

function friendlyError(
  error: string | null | undefined,
  fallback = "Dienst vorübergehend nicht verfügbar. Bitte später erneut versuchen.",
): string {
  if (!error) return fallback;
  if (looksTechnical(error) || /\(\d{3}\)/.test(error)) return fallback;
  return error;
}

const TECHNICAL_LABELS: Record<string, string> = {
  time_of_day_unknown: "Earnings-Zeitpunkt noch unbekannt",
  time_unknown: "Earnings-Zeitpunkt noch unbekannt",
  date_unknown: "Earnings-Datum noch unbekannt",
  earnings_date_unknown: "Earnings-Datum noch unbekannt",
  no_upcoming_earnings: "Keine anstehenden Earnings gefunden",
  unknown: "unbekannt",
};

function cleanUserText(value: string | null | undefined): string {
  let text = (value ?? "").trim();
  if (!text) return "";
  if (/^Datenquelle\s*[—–-]?$/i.test(text)) return "";
  text = text.replace(/\s*·?\s*Datenquelle\s*[—–-]?\s*$/i, "").trim();
  text = text.replace(/\bearnings:([a-z0-9_]+)\b/gi, (_match, code: string) => {
    const key = code.toLowerCase();
    return TECHNICAL_LABELS[key] ?? `Earnings: ${key.replace(/_/g, " ")}`;
  });
  // Never leak raw ENV names, HTTP codes or token labels into primary text.
  text = text.replace(
    /\b(?:INSIGHTS|ALPACA|MARKET|FINANCE)_[A-Z0-9_]+\b/gi,
    "Datenquelle",
  );
  text = text.replace(/\bHTTP\s*\d{3}\b/gi, "Dienstfehler");
  text = text.replace(/\bToken\b/gi, "Zugang");
  text = text.replace(/\b([a-z0-9]+(?:_[a-z0-9]+)+)\b/g, (match) =>
    match.split("_").join(" "),
  );
  if (/^Datenquelle\s*[—–-]?$/i.test(text)) return "";
  return text;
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

const MODULE_HINTS: Record<ModuleKey, string> = {
  metrics: "Depotwert, Vorbewertung, Indizes und Marktstimmung",
  watchlist: "Favoriten mit Kurs, Verlauf und Tagesänderung",
  heatmap: "Sektoren und Einzelwerte als Heatmap",
  events: "Alarme, Risiken, offene Orders und weitere heutige Ereignisse wie Earnings",
  earnings: "Earnings heute marktweit sowie eigene Termine für Depot und Watchlist",
  opportunities: "Treffer aus gespeicherten Screener-Regeln",
  news: "Meldungen für dich (Depot/Watchlist) und für den Gesamtmarkt",
  movers: "Größte Tagesgewinner und -verlierer",
  options: "Optionsketten-Aktivität nach Volumen × Markpreis",
  calendar: "Makro- und Zentralbanktermine",
};

function useIndexSparklines(symbols: string[]): Record<string, number[] | null> {
  const key = symbols.join(",");
  const [map, setMap] = useState<Record<string, number[] | null>>({});
  useEffect(() => {
    if (!symbols.length) {
      setMap({});
      return;
    }
    let active = true;
    const controller = new AbortController();
    void Promise.all(
      symbols.map(async (symbol) => {
        try {
          const series = await bars(symbol, "D", controller.signal);
          const closes = series.bars
            .map((bar) => bar.close)
            .filter((value) => Number.isFinite(value))
            .slice(-24);
          return [symbol, closes.length >= 2 ? closes : null] as const;
        } catch {
          return [symbol, null] as const;
        }
      }),
    ).then((entries) => {
      if (!active) return;
      setMap(Object.fromEntries(entries));
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [key]);
  return map;
}

function ChartRow({
  symbol, contract, returnKey, onOpen, title, children,
}: {
  symbol: string;
  contract?: string;
  returnKey?: string;
  onOpen: () => void;
  title?: string;
  children: ReactNode;
}) {
  const action = contract
    ? `Tageschart für Basiswert ${symbol} öffnen (Kontrakt ${contract})`
    : `Chart für ${symbol} öffnen`;
  // A native button's keyboard-generated click bubbles to the same row handler.
  return (
    <tr title={title} onClick={onOpen}>
      <td role="rowheader">
        <button
          type="button"
          className="dh-symbol-link dh-chart-link" data-return-key={returnKey}
          aria-label={action}
          aria-description={title}
          title={title ? `${action} · ${title}` : action}
        >
          {symbol}<ChartNoAxesCombined aria-hidden="true" />
        </button>
      </td>
      {children}
    </tr>
  );
}

function Card({
  panel,
  returnModule,
  title,
  subtitle,
  actions,
  children,
  className = "",
  source,
}: {
  returnModule?: string;
  panel?: ReturnType<typeof panelProps>;
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  source?: ReactNode;
}) {
  return (
    <section data-return-module={returnModule} className={`dh-card ${className}`}>
      <header className="dh-card-head">
        <div className="dh-card-title">
          <h2 tabIndex={-1}>{title}</h2>
          {subtitle && <span className="dh-card-sub">{subtitle}</span>}
        </div>
        {actions && <div className="dh-card-actions">{actions}</div>}
      </header>
      <div className="dh-card-body" {...panel}>{children}</div>
      {source && <footer className="dh-card-source">{source}</footer>}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="dh-empty">{children}</div>;
}

function ListNotice({ state, empty, retry }: {
  state: ReturnType<typeof listCoverage>;
  empty: string;
  retry: () => void;
}) {
  if (state === "loading") return <Loading label="Daten werden geladen …" />;
  if (state === "error")
    return <ErrorNote message="Die Quelle konnte nicht abgefragt werden." onRetry={retry} />;
  return <Empty>{{
    covered: empty,
    partial: "Abdeckung unvollständig. Keine Einträge im geprüften Teil.",
    unconfigured: "Keine Quelle eingerichtet.",
    unknown: "Abdeckung unbekannt.",
  }[state]}</Empty>;
}

function GapEmpty({
  gap,
  fallback,
  onSetup,
}: {
  gap?: GapLike | null;
  fallback: string;
  onSetup: () => void;
}) {
  const info = friendlyGapText(gap, fallback);
  return (
    <Empty>
      <p>{info.text}</p>
      {info.setup && (
        <button type="button" className="dh-link" onClick={onSetup}>
          Datenquellen prüfen
          <ArrowRight aria-hidden="true" />
        </button>
      )}
    </Empty>
  );
}

function moversCurrency(cells: MarketCell[]): string {
  const currencies = new Set(
    cells
      .filter((cell) => cell.price !== null)
      .map((cell) => cell.currency?.toUpperCase() ?? ""),
  );
  if (currencies.size !== 1) return "";
  const only = [...currencies][0]!;
  return only;
}

function earningsKey(event: EarningsEvent): string {
  return `${event.symbol}-${event.date ?? event.time}-${event.session}`;
}

function earningsName(event: EarningsEvent): string {
  const name = event.name?.trim();
  if (name) return name;
  return event.symbol.trim() || "Unternehmen nicht angegeben";
}

function earningsStatusText(event: EarningsEvent): string {
  const session =
    event.session === "before"
      ? "Vor Börsenstart"
      : event.session === "after"
        ? "Nach Börsenschluss"
        : event.session === "during"
          ? "Während der Sitzung"
          : "Zeitpunkt unbekannt";
  if (event.status === "estimated") return `${session} · geschätzt`;
  if (event.status === "unknown") return `${session} · unbestätigt`;
  return session;
}

function earningsSecondary(event: EarningsEvent, p: Profile): string {
  const parts: string[] = [];
  const name = event.name?.trim();
  if (name && name !== event.symbol) parts.push(name);
  if (event.epsEstimate !== null) {
    parts.push(`EPS-Schätzung ${fmtNumber(event.epsEstimate, p.locale, 2)}`);
  } else if (event.revenueEstimate !== null) {
    parts.push(
      `Umsatz-Schätzung ${fmtCompact(event.revenueEstimate, p.locale)}`,
    );
  }
  return parts.join(" · ");
}

function weekdayShort(event: { date: string | null; time: number | null }, p: Profile): string {
  const ms = event.date
    ? Date.parse(`${event.date}T12:00:00Z`)
    : event.time;
  if (!ms || !Number.isFinite(ms)) return "—";
  try {
    return new Intl.DateTimeFormat(p.locale, {
      timeZone: event.date ? "UTC" : p.zone,
      weekday: "short",
    })
      .format(new Date(ms))
      .replace(".", "")
      .slice(0, 2);
  } catch {
    return "—";
  }
}

function earningsDay(event: EarningsEvent): string {
  if (event.date) {
    const parsed = Date.parse(`${event.date}T12:00:00Z`);
    if (Number.isFinite(parsed)) {
      return new Intl.DateTimeFormat("de-DE", {
        timeZone: "UTC",
        day: "2-digit",
        month: "short",
      })
        .format(new Date(parsed))
        .replace(".", "")
        .toUpperCase();
    }
  }
  if (event.time) {
    return new Intl.DateTimeFormat("de-DE", {
      day: "2-digit",
      month: "short",
    })
      .format(new Date(event.time))
      .replace(".", "")
      .toUpperCase();
  }
  return "—";
}

export function DashboardHome({ p, go, commit }: FeatureProps) {
  const symbolKey = p.watchlist.join(",");
  const [saved] = useState<{
    newsTab: "personal" | "market";
    earningsTab: "today" | "mine";
    heatPeriod: MarketData["period"];
    heatWeight: "equal" | "volume";
    target?: { module: string; key: string; expanded?: boolean };
  } | undefined>(() => history.state?.filters);
  const [visibility, setVisibility] = useState<Visibility>(loadVisibility);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [expandedHeat, setExpandedHeat] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);
  const [earningsOpen, setEarningsOpen] = useState(false);
  const [newsOpen, setNewsOpen] = useState(false);
  const [depotOpen, setDepotOpen] = useState(false);
  const [newsTab, setNewsTab] = useState<"personal" | "market">(saved?.newsTab ?? "personal");
  const [earningsTab, setEarningsTab] = useState<"today" | "mine">(saved?.earningsTab ?? "today");
  const [heatPeriod, setHeatPeriod] = useState<MarketData["period"]>(saved?.heatPeriod ?? "1D");
  const [heatWeight, setHeatWeight] = useState<"equal" | "volume">(saved?.heatWeight ?? "volume");
  const [addOpen, setAddOpen] = useState(false);
  const [watchError, setWatchError] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);
  const filters = { newsTab, earningsTab, heatPeriod, heatWeight };
  const restoreEarnings = useRef(saved?.target?.module === "earnings");
  useEffect(() => {
    const target = saved?.target;
    const main = document.querySelector("main");
    if (!main) return;
    if (!target) {
      main.scrollTop = 0;
      return;
    }
    // Rows arrive asynchronously. Keep the heading as a fallback until the user interacts.
    let last: HTMLElement | null = null;
    const restore = () => {
      const module = main.querySelector<HTMLElement>(`[data-return-module="${CSS.escape(target.module)}"]`);
      const selector = `[data-return-key="${CSS.escape(target.key)}"]`;
      const dialogRow = target.module === "earnings"
        ? main.querySelector<HTMLElement>(`dialog[open] .dh-earnings-list-all ${selector}`)
        : null;
      const node = dialogRow ?? module?.querySelector<HTMLElement>(selector) ?? module?.querySelector("h2");
      if (!node || node === last) return;
      last = node;
      node.focus({preventScroll:true});
      node.scrollIntoView({block:"center"});
    };
    const observer = new MutationObserver(restore);
    const frame = requestAnimationFrame(() => {
      observer.observe(main, { childList: true, subtree: true });
      restore();
    });
    const disconnect = () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
    const stop = () => {
      restoreEarnings.current = false;
      disconnect();
    };
    const events = ["keydown", "pointerdown", "wheel", "touchstart"];
    events.forEach(event => window.addEventListener(event, stop, true));
    return () => {
      disconnect();
      events.forEach(event => window.removeEventListener(event, stop, true));
    };
  }, [saved]);

  useEffect(() => {
    try {
      window.localStorage.setItem(VISIBILITY_KEY, JSON.stringify(visibility));
    } catch {
      // Visibility remains in memory when local storage is blocked.
    }
  }, [visibility]);

  const dashboardResource = useResource<DashboardWithMarketEarnings>(
    `dh:dashboard:${symbolKey}|${p.market}|${p.zone}`,
    (signal) => {
      const query = new URLSearchParams({
        symbols: symbolKey,
        market: p.market,
        zone: p.zone,
      });
      return api<DashboardWithMarketEarnings>(
        `insights/dashboard?${query.toString()}`,
        undefined,
        signal,
      );
    },
    32_000,
  );
  const dash = dashboardResource.data;

  const marketResource = useResource<MarketData>(
    `dh:market:${symbolKey}|${p.market}|${heatPeriod}`,
    async (signal) => {
      const query = new URLSearchParams({
        symbols: symbolKey,
        period: heatPeriod,
        market: p.market,
      });
      const result = await api<MarketData>(
        `insights/market?${query.toString()}`,
        undefined,
        signal,
      );
      if (result.period !== heatPeriod || (result.comparison && result.comparison.period !== heatPeriod))
        throw new Error("Die Marktdaten passen nicht zum gewählten Zeitraum.");
      return result;
    },
    32_000,
  );
  const market = marketResource.data;

  const financeResource = useResource<FinanceSummaryView>(
    "dh:finance-summary",
    (signal) =>
      api<FinanceSummaryView>("finance/summary", undefined, signal),
    15_000,
  );

  const portfolioSymbols = useMemo(
    () =>
      [
        ...new Set([
          ...(financeResource.data?.positions ?? []).map((pos) => pos.symbol),
          ...(dash?.portfolio.positions ?? []).map((pos) => pos.symbol),
        ]),
      ].join(","),
    [financeResource.data, dash],
  );

  const calendarResource = useResource<CalendarResponse>(
    `dh:calendar:${p.zone}`,
    (signal) => {
      const now = Date.now();
      const from = new Date(now - 2 * 86_400_000).toISOString().slice(0, 10);
      const to = new Date(now + 45 * 86_400_000).toISOString().slice(0, 10);
      return api<CalendarResponse>(
        `insights/calendar?${new URLSearchParams({ from, to })}`,
        undefined,
        signal,
      );
    },
    25_000,
  );

  const personalNewsResource = useResource<NewsResponse>(
    `dh:news:personal:${symbolKey}|${portfolioSymbols}`,
    (signal) => {
      const query = new URLSearchParams({
        watchlist: symbolKey,
        portfolio: portfolioSymbols,
        limit: "20",
      });
      return api<NewsResponse>(
        `insights/news?${query.toString()}`,
        undefined,
        signal,
      );
    },
    24_000,
  );

  const marketNewsResource = useResource<NewsResponse>(
    "dh:news:market",
    (signal) =>
      api<NewsResponse>(
        `insights/news?${new URLSearchParams({ scope: "market", limit: "20" }).toString()}`,
        undefined,
        signal,
      ),
    30_000,
  );

  const oppsResource = useResource<OpportunitiesResponse>(
    `dh:opps:${symbolKey}|${portfolioSymbols}`,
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

  const candidates = [...new Set([
    ...p.watchlist,
    ...portfolioSymbols.split(",").filter(Boolean),
  ])];
  const optionsSymbols = candidates.slice(0, 2);
  const optionsSymbolKey = optionsSymbols.join(",");
  const localeProfile: LocaleProfile = {
    locale: p.locale,
    zone: p.zone,
    clock24: p.clock24,
    currency: p.currency,
    privacy: p.privacy,
  };
  const optionsResource = useResource<OptionActivityResponse>(
    `dh:options:${optionsSymbolKey}`,
    (signal) => {
      if (!optionsSymbols.length) {
        return Promise.resolve({
          generatedAt: Date.now(),
          basis: "option-chain-snapshot" as const,
          items: [],
          gaps: [
            {
              area: "options",
              code: "partial" as const,
              message:
                "Keine Watchlist- oder Depot-Symbole für Optionsaktivität vorhanden.",
            },
          ],
          sources: [],
        });
      }
      return api<OptionActivityResponse>(
        `insights/options-activity?${new URLSearchParams({ symbols: optionsSymbols.join(",") })}`,
        undefined,
        signal,
      );
    },
    35_000,
  );
  const checkedOptions = optionsResource.data?.successfulSymbols;
  const optionsPartial = !!checkedOptions?.length && (
    checkedOptions.length < optionsSymbols.length ||
    optionsResource.data?.gaps.some(gap =>
      ["unavailable", "invalid_response", "omitted"].includes(gap.code))
  );
  const optionsEmpty = !optionsSymbols.length
    ? "Keine Basiswerte in Watchlist oder Depot."
    : !checkedOptions
      ? "Die Abdeckung der Optionsabfrage ist unbekannt."
      : !checkedOptions.length
        ? "Keine Optionskette konnte geprüft werden."
        : `Keine Treffer für die geprüften Basiswerte: ${checkedOptions.join(", ")}.${
          optionsPartial ? " Abdeckung unvollständig." : ""}`;

  const benchmark = dash?.benchmark ?? "SPY";
  const performanceResource = useResource<PerformanceResponse>(
    `dh:performance:ytd:${p.currency}:${benchmark}`,
    (signal) =>
      api<PerformanceResponse>(
        `insights/performance?${new URLSearchParams({ range: "YTD", benchmark, currency: p.currency })}`,
        undefined,
        signal,
      ),
    20_000,
  );

  const indices = market?.indices ?? dash?.indices ?? [];
  const [firstBenchmark, secondBenchmark] = indices;
  const indexSymbols = useMemo(
    () =>
      [firstBenchmark?.symbol, secondBenchmark?.symbol].filter(
        (value): value is string => Boolean(value),
      ),
    [firstBenchmark?.symbol, secondBenchmark?.symbol],
  );
  const sparklines = useIndexSparklines(indexSymbols);



  const flatCells = useMemo(
    () => (market?.sectors ?? []).flatMap((sector) => sector.cells),
    [market],
  );
  const quoteBySymbol = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const row of dash?.watchlist ?? []) map.set(row.symbol, row.changePercent);
    for (const cell of flatCells)
      if (cell.dailyChangePercent != null) map.set(cell.symbol, cell.dailyChangePercent);
    return map;
  }, [dash, flatCells]);

  const { layout, setLayout, separator } = useDashboardLayout();
  const watchRows = useMemo(
    () => {
      const rows = watchTargets(p.watchlist, dash?.watchlist);
      if (layout.sort === "none") return rows;
      return [...rows].sort((a, b) => {
        const x = a.row?.changePercent, y = b.row?.changePercent;
        if (x == null || y == null) return Number(x == null) - Number(y == null);
        return layout.sort === "ascending" ? x - y : y - x;
      });
    },
    [p.watchlist, dash, layout.sort],
  );
  const [detailSymbol, setDetailSymbol] = useState("");
  const { currency: watchCurrency, common } = watchSummary(watchRows);
  const detail = watchRows.find(({ symbol }) => symbol === detailSymbol);
  function watchSource(row: (typeof watchRows)[number]["row"]) {
    return [
      sourceLabel(row?.source),
      row?.feed,
      row?.time ? fmtDate(row.time, localeProfile) : "Stand unbekannt",
      row?.delayed ? "verzögert" : null,
    ].filter(Boolean).join(" · ");
  }

  async function addSymbol(raw: string): Promise<boolean> {
    const value = raw.trim().toUpperCase();
    setWatchError(null);
    if (!/^[A-Z0-9][A-Z0-9.:^/-]{0,30}$/.test(value)) {
      setWatchError("Symbol ungültig.");
      return false;
    }
    if (p.watchlist.includes(value)) {
      setWatchError(`${value} ist bereits in der Watchlist.`);
      return false;
    }
    if (p.watchlist.length >= 100) {
      setWatchError("Maximal 100 Symbole je Watchlist.");
      return false;
    }
    setMutating(true);
    const ok = await commit({ ...p, watchlist: [...p.watchlist, value] });
    setMutating(false);
    if (!ok) {
      setWatchError("Lokales Speichern fehlgeschlagen.");
      return false;
    }
    setAddOpen(false);
    return true;
  }

  async function removeSymbol(symbol: string) {
    if (!window.confirm(`${symbol} aus „${readWatchlists(p).active}“ entfernen?`))
      return;
    setWatchError(null);
    setMutating(true);
    const ok = await commit({
      ...p,
      watchlist: p.watchlist.filter((item) => item !== symbol),
    });
    setMutating(false);
    if (!ok) setWatchError("Lokales Speichern fehlgeschlagen.");
  }

  function switchList(name: string) {
    const state = readWatchlists(p);
    if (name === state.active) return;
    const built = buildWatchlistProfile(p, state.lists, name);
    if (!built.ok) {
      setWatchError(built.error);
      return;
    }
    setWatchError(null);
    setMutating(true);
    void commit(built.profile).then((ok) => {
      setMutating(false);
      if (!ok) setWatchError("Lokales Speichern fehlgeschlagen.");
    });
  }

  function openSymbol(
    symbol: string,
    quote?: { feed?: string | null; source?: string | null; changePercent?: number | null },
    target?: { module: string; key: string; expanded?: boolean },
  ) {
    if (!symbol) return;
    history.replaceState({ ...history.state, filters: { ...filters, target } }, "");
    openChart(go, symbol, {
      interval: "D",
      feed: quote?.feed ?? null,
      source: quote?.source ?? null,
    });
  }

  // Portfolio values: prefer live finance summary, fallback to dashboard block.
  const finance = financeResource.data;
  const portfolio = dash?.portfolio;
  const portfolioValue = finance ? finance.value : (portfolio?.value ?? null);
  const noDepot = !financeResource.error && finance?.portfolioCount === 0;
  const depotStatus = financeResource.error
    ? "Depotdienst nicht erreichbar"
    : noDepot
      ? "Noch kein Depot"
      : finance?.hasBookings === false
        ? "Depot ohne Buchungen"
        : portfolioValue === null
          ? financeResource.loading ? "Depot wird geladen …" : "Bewertung fehlt"
          : null;
  const portfolioCurrency =
    finance?.currency ?? portfolio?.currency ?? p.currency;
  const portfolioDay = finance ? finance.day : (portfolio?.day ?? null);
  const dayBaseValue = finance
    ? (finance.dayBaseValue ?? null)
    : (portfolio?.dayBaseValue ?? null);
  const dayBaseAsOf = finance
    ? (finance.dayBaseAsOf ?? null)
    : (portfolio?.dayBaseAsOf ?? null);
  const dayIncludesCashflows = finance
    ? Boolean(finance.dayIncludesCashflows)
    : Boolean(portfolio?.dayIncludesCashflows);
  const dayPercent =
    portfolioDay !== null && dayBaseValue !== null && dayBaseValue > 0
      ? (portfolioDay / dayBaseValue) * 100
      : null;
  const missingPortfolio = [
    ...new Set([
      ...(finance?.missing ?? []),
      ...(portfolio?.missing ?? []),
    ]),
  ];
  const portfolioNotes = [
    ...new Set([...(finance?.notes ?? []), ...(portfolio?.notes ?? [])]),
  ];
  const portfolioPositions = portfolio?.positions
    ? portfolio.positions.map((pos) => ({
        symbol: pos.symbol,
        quantity: pos.quantity,
        price: pos.price ?? null,
        currency: pos.currency ?? null,
        value: pos.value ?? null,
      }))
    : (finance?.positions ?? []).map((pos) => ({
        symbol: pos.symbol,
        quantity: pos.quantity,
        price: null as number | null,
        currency: null as string | null,
        value: null as number | null,
      }));
  const depotLoading =
    (dashboardResource.loading && !dash) ||
    (financeResource.loading && !finance && !portfolio);

  const performance = performanceResource.data;
  const ytdSeries = performance?.available
    ? [...performance.series]
        .reverse()
        .find((point) => point.portfolio !== null)?.portfolio ?? null
    : null;

  const marketSentiment = marketResource.error ? undefined : market?.sentiment;
  const dashboardSentiment = dashboardResource.error ? undefined : dash?.sentiment;
  const sentiment = marketSentiment?.basis === "unavailable" && dashboardSentiment
    ? dashboardSentiment : marketSentiment ?? dashboardSentiment;
  const mood = sentimentView(sentiment);
  const marketPending = marketResource.loading || dashboardResource.loading;
  const marketUnavailable = marketResource.error || dashboardResource.error;
  const moodFallback = marketPending ? "Wird geladen …"
    : marketUnavailable ? "Abruf fehlgeschlagen" : "Nicht verfügbar";
  const breadth = marketSentiment?.components.breadth.available
    ? marketSentiment.components.breadth
    : dashboardSentiment?.components.breadth ?? marketSentiment?.components.breadth;
  const breadthTotal =
    breadth && breadth.available
      ? breadth.advancers + breadth.decliners + breadth.unchanged
      : 0;
  const advancePct =
    breadthTotal > 0 ? (breadth!.advancers / breadthTotal) * 100 : null;

  const session = tradingStatus(
    p.market,
    marketResource.loading || dashboardResource.loading,
    marketResource.error ? undefined : market?.session,
    dashboardResource.error ? undefined : dash?.session,
  );
  const sessionState = session.headline;
  const sessionClose =
    session.close !== null
      ? `${fmtTime(session.close, localeProfile)} ${zoneShort(session.close, p)}`
      : null;

  const universeGaps = market?.gaps.filter(gap => gap.area === "universe") ?? [];
  const missingUniverse = !flatCells.length && !marketResource.error && !marketResource.loading &&
    (market?.universe.configured === false || universeGaps.some(gap => gap.code === "unconfigured"));
  const failedUniverse = !flatCells.length && !marketResource.error && !marketResource.loading &&
    universeGaps.some(gap => ["timeout", "unavailable", "invalid_response"].includes(gap.code));
  const showMarketCards = !missingUniverse && !failedUniverse;
  const breadthFallback = failedUniverse ? "Abruf fehlgeschlagen"
    : missingUniverse ? "nicht verfügbar"
    : breadth?.reason ?? (marketPending ? "wird geladen …" : marketUnavailable ? "Abruf fehlgeschlagen" : "unbekannt");
  const heat = heatPeriods[heatPeriod];
  const hasVolume = flatCells.some(cell => hasHeatVolume(cell.volume));
  const volumeWeighted = hasVolume && heatWeight === "volume";
  const heatWeightLabel = volumeWeighted ? "Volumen" : "Gleich gewichtet";
  const heatWeightDetail = volumeWeighted
    ? "Kachelbreite je Zeile nach dem letzten Tagesvolumen im Sektor. Ohne Volumendaten gilt die Grundbreite."
    : "Gleiche Kachelbreite je Zeile.";
  const sectors = market?.sectors.filter(sector => sector.cells.length).map(sector => ({
    ...sector,
    weights: volumeWeighted ? heatVolumeWeights(sector.cells) : undefined,
  })) ?? [];
  const hasHeat = !marketResource.loading && !marketResource.error &&
    flatCells.some(cell => Number.isFinite(cell.changePercent));

  // Today's relevant events (alarms, risks, open orders, today's earnings).
  // Technical feed failures stay in diagnostics instead of becoming user events.
  const todayItems = useMemo(() => {
    if (!dash) return [];
    const items: Array<{
      id: string;
      kind: "Alarm" | "Risiko" | "Order" | "Earnings";
      title: string;
      detail: string;
      time: number | null;
      symbol: string | null;
    }> = [];
    for (const alert of dash.today.alerts) {
      const title =
        cleanUserText(alert.title) ||
        cleanUserText(alert.lastMessage) ||
        "Alarm";
      const detailParts = [
        alert.symbol,
        cleanUserText(alert.lastMessage),
        cleanUserText(alert.status),
        alert.enabled === false ? "pausiert" : null,
        alert.lastValue !== null
          ? formatTriggerValue("price", alert.lastValue, null, p.locale)
          : null,
      ].filter(
        (part): part is string => Boolean(part && part !== title),
      );
      items.push({
        id: `alert-${alert.id}`,
        kind: "Alarm",
        title,
        detail: [...new Set(detailParts)].join(" · "),
        time: alert.lastEventAt ?? alert.lastCheck,
        symbol: alert.symbol,
      });
    }
    for (const order of dash.today.orders) {
      if (order.state !== "open" && order.state !== "partial") continue;
      items.push({
        id: `order-${order.id}`,
        kind: "Order",
        title: `${order.instrument} · ${order.state === "partial" ? "teilweise ausgeführt" : "offen"}`,
        detail: `${order.accountName ?? order.account}${order.voidedQuantity ? ` · storniert ${order.voidedQuantity}` : ""}`,
        time: order.updatedAt ?? order.createdAt,
        symbol: order.instrument,
      });
    }
    for (const risk of dash.today.risks) {
      items.push({
        id: `risk-${risk.id}`,
        kind: "Risiko",
        title: cleanUserText(risk.title) || "Risiko",
        detail: cleanUserText(risk.detail),
        time: null,
        symbol: null,
      });
    }
    for (const event of dash.marketEarnings?.events ?? []) {
      const name = event.name?.trim();
      const label = event.symbol || name || "Unternehmen";
      const detailParts = [
        name && name !== event.symbol ? name : null,
        earningsStatusText(event),
        event.epsEstimate !== null
          ? `EPS-Schätzung ${fmtNumber(event.epsEstimate, p.locale, 2)}`
          : null,
        sourceLabel(event.source),
      ].filter((part): part is string => Boolean(part));
      items.push({
        id: `earnings-${event.symbol}-${event.date ?? ""}-${event.time ?? event.session}`,
        kind: "Earnings",
        title: `${label} · Earnings heute`,
        detail: detailParts.join(" · "),
        time: event.time,
        symbol: event.symbol || null,
      });
    }
    return items.sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
  }, [dash, p.locale]);

  const calendarEvents = useMemo(() => {
    const events = calendarResource.data?.events ?? [];
    const now = Date.now();
    const upcoming = events
      .filter((event) => {
        if (event.time !== null) return event.time >= now - 3_600_000;
        if (!event.date) return false;
        return Date.parse(`${event.date}T23:59:59Z`) >= now - 86_400_000;
      })
      .sort((a, b) => {
        const at = a.time ?? Date.parse(`${a.date ?? ""}T12:00:00Z`);
        const bt = b.time ?? Date.parse(`${b.date ?? ""}T12:00:00Z`);
        return at - bt;
      });
    const pool = upcoming.length ? upcoming : events;
    return pool;
  }, [calendarResource.data]);

  const activeNewsResource =
    newsTab === "personal" ? personalNewsResource : marketNewsResource;
  const activeNewsData = activeNewsResource.data;
  const personalNewsItems = (personalNewsResource.data?.items ?? []).filter(
    (item) => item.relevance.portfolio || item.relevance.watchlist,
  );
  const marketNewsItems = marketNewsResource.data?.items ?? [];
  const displayedNews =
    newsTab === "personal" ? personalNewsItems : marketNewsItems;
  const activeNewsGaps = activeNewsData?.gaps ?? [];

  const marketEarnings = dash?.marketEarnings;
  const marketEarningsEvents = marketEarnings?.events ?? [];
  const myEarningsEvents = dash?.earnings ?? [];
  const activeEarningsEvents =
    earningsTab === "today" ? marketEarningsEvents : myEarningsEvents;
  useEffect(() => {
    if (!restoreEarnings.current || !saved?.target || !dash || dashboardResource.loading) return;
    restoreEarnings.current = false;
    const row = activeEarningsEvents.findIndex(event => earningsKey(event) === saved.target?.key);
    if (visibility.earnings && row >= 0 && (saved.target.expanded || row >= 4)) {
      setEarningsOpen(true);
    }
  }, [activeEarningsEvents, dash, dashboardResource.loading, saved, visibility.earnings]);
  const todaySource = marketEarnings && {
    name: marketEarnings.source,
    configured: marketEarnings.configured,
    ok: marketEarnings.configured && Number.isFinite(marketEarnings.asOf),
    asOf: marketEarnings.asOf,
  };
  const personalSource = dash?.sources.find(source => source.role === "Earnings-Termine");
  const earningsSource = earningsTab === "today" ? todaySource : personalSource;
  const todayCoverage = listCoverage(dashboardResource, todaySource, marketEarnings?.gaps ?? [], marketEarnings?.events);
  const earningsCoverage = earningsTab === "today" ? todayCoverage :
    listCoverage(dashboardResource, personalSource, dash?.gaps.filter(gap => gap.area === "earnings") ?? [], dash?.earnings);
  const calendar = calendarResource.data;
  const calendarSource = calendar?.sources.find(source => source.role === "Makrokalender");
  const calendarCoverage = listCoverage(calendarResource, calendarSource,
    calendar?.gaps.filter(gap => gap.area === "calendar") ?? [], calendar?.events);
  const showCalendar = visibility.calendar && calendarCoverage !== "unconfigured";
  const newsCoverage = listCoverage(activeNewsResource, activeNewsData?.source, activeNewsGaps,
    activeNewsData?.items && displayedNews);
  const noPersonalSymbols = !symbolKey && !portfolioSymbols && !financeResource.loading &&
    !financeResource.error && !dashboardResource.loading && !dashboardResource.error;
  const needsSymbols = (
    <Empty>
      Depot und Watchlist sind leer.
      <button type="button" className="dh-link" onClick={() => go("D03")}>Symbol hinzufügen</button>
    </Empty>
  );
  const earningsEmpty = earningsTab === "mine" && noPersonalSymbols ? needsSymbols : (
    <ListNotice state={earningsCoverage} retry={dashboardResource.reload}
      empty={earningsTab === "today" ? "Heute stehen keine Earnings an." : "Keine anstehenden Earnings für Depot und Watchlist."} />
  );
  const newsEmpty = newsTab === "personal" && noPersonalSymbols ? needsSymbols : (
    <ListNotice state={newsCoverage} retry={activeNewsResource.reload}
      empty={newsTab === "personal" ? "Keine Meldungen mit Bezug zu Depot oder Watchlist." : "Keine Meldungen zum Gesamtmarkt."} />
  );
  const earningsFooter = (activeEarningsEvents.length > 0 ||
    (earningsCoverage === "covered" && (earningsTab === "today" || !noPersonalSymbols))) && (
    <span>
      {earningsTab === "today"
        ? `${fmtCount(activeEarningsEvents.length, "Termin", "Termine")} heute`
        : fmtCount(activeEarningsEvents.length, "kommender Termin", "kommende Termine")}
      {refreshNote(earningsCoverage)}
      {earningsSource?.name && earningsSource.name !== "Earnings heute" && ` · Quelle ${sourceLabel(earningsSource.name)}`}
      {earningsSource?.asOf != null && ` · Stand ${fmtDate(earningsSource.asOf, localeProfile)}`}
    </span>
  );
  const newsFooter = (displayedNews.length > 0 || newsCoverage === "covered") && activeNewsData?.source && (
    <span>
      Quelle {sourceLabel(activeNewsData.source.name)}
      {activeNewsData.source.asOf != null && ` · Stand ${fmtDate(activeNewsData.source.asOf, localeProfile)}`}
      {refreshNote(newsCoverage)}
    </span>
  );
  const marketModules = [
    visibility.metrics && !breadth?.available && "Marktbreite",
    visibility.heatmap && "Sektor-Heatmap",
    visibility.movers && "Gewinner und Verlierer",
  ].filter(Boolean);
  const calendarModules = [
    visibility.calendar && calendarCoverage === "unconfigured" && "Konjunktur",
    visibility.earnings && earningsTab === "today" && earningsCoverage === "unconfigured" && "Earnings heute",
  ].filter(Boolean);
  const missingSources = [
    missingUniverse && !failedUniverse && marketModules.length > 0 && `Marktuniversum für ${marketModules.join(", ")}`,
    calendarModules.length > 0 && `Kalenderquelle für ${calendarModules.join(" und ")}`,
    visibility.earnings && earningsTab === "mine" && !noPersonalSymbols &&
      earningsCoverage === "unconfigured" && "Companion für meine Earnings",
    visibility.news && newsCoverage === "unconfigured" &&
      (newsTab === "market" ? "Nachrichtenquelle für den Gesamtmarkt" : !noPersonalSymbols && "Persönliche Nachrichtenquelle"),
  ].filter(Boolean);
  const eventsFailed = dashboardResource.error || dash?.gaps.some(gap => gap.area === "today");
  const eventsEmpty = dashboardResource.loading ? <Loading label="Ereignisse werden geladen …" />
    : eventsFailed ? <ErrorNote message="Ereignisse nicht verfügbar." onRetry={dashboardResource.reload} />
    : <Empty>{todayCoverage === "covered" ? "Keine wichtigen Ereignisse für heute vorhanden."
      : "Keine Alarme, Risiken oder offenen Orders. Earnings sind nicht vollständig geprüft."}</Empty>;

  const diagnosisSources = useMemo(() => {
    const map = new Map<
      string,
      {
        role: string;
        name: string;
        configured: boolean;
        ok: boolean;
        asOf: number | null;
        message?: string;
      }
    >();
    const add = (item: {
      role: string;
      name: string;
      configured: boolean;
      ok: boolean;
      asOf: number | null;
      message?: string;
    }) => {
      const key = `${item.role}|${item.name}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, { ...item });
        return;
      }
      existing.configured = existing.configured || item.configured;
      existing.ok = existing.ok || item.ok;
      if (
        item.asOf !== null &&
        (existing.asOf === null || item.asOf > existing.asOf)
      )
        existing.asOf = item.asOf;
      if (!existing.message && item.message) existing.message = item.message;
    };
    for (const source of dash?.sources ?? []) {
      add({
        role: source.role,
        name: source.name,
        configured: source.configured,
        ok: source.ok,
        asOf: source.asOf,
        message: source.message,
      });
    }
    for (const source of market?.sources ?? []) {
      add({
        role: source.role,
        name: source.name,
        configured: source.configured,
        ok: source.ok,
        asOf: source.asOf,
        message: source.message,
      });
    }
    for (const source of optionsResource.data?.sources ?? []) {
      add({
        role: source.role,
        name: source.name,
        configured: source.configured,
        ok: source.ok,
        asOf: source.asOf,
        message: source.message,
      });
    }
    for (const source of calendarResource.data?.sources ?? []) {
      add({
        role: source.role,
        name: source.name,
        configured: source.configured,
        ok: source.ok,
        asOf: source.asOf,
        message: source.message,
      });
    }
    if (personalNewsResource.data?.source) {
      const source = personalNewsResource.data.source;
      add({
        role: "Nachrichten (Für mich)",
        name: source.name,
        configured: source.configured,
        ok: source.ok,
        asOf: source.asOf,
        message: source.message,
      });
    }
    if (marketNewsResource.data?.source) {
      const source = marketNewsResource.data.source;
      add({
        role: "Nachrichten (Gesamtmarkt)",
        name: source.name,
        configured: source.configured,
        ok: source.ok,
        asOf: source.asOf,
        message: source.message,
      });
    }
    if (marketEarnings) {
      add({
        role: "Earnings heute",
        name: marketEarnings.source,
        configured: marketEarnings.configured,
        ok: todayCoverage === "covered",
        asOf: marketEarnings.asOf,
        message: marketEarnings.gaps[0]?.message,
      });
    }
    return [...map.values()];
  }, [
    dash,
    market,
    optionsResource.data,
    calendarResource.data,
    personalNewsResource.data,
    marketNewsResource.data,
    marketEarnings,
    todayCoverage,
  ]);

  const diagnosisGaps = useMemo(() => {
    const map = new Map<string, GapLike>();
    const add = (gap: GapLike) => {
      const key = `${gap.area}|${gap.code}|${gap.message}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, { ...gap });
        return;
      }
      if (gap.symbols?.length) {
        existing.symbols = [
          ...new Set([...(existing.symbols ?? []), ...gap.symbols]),
        ].slice(0, 60);
      }
    };
    for (const gap of dash?.gaps ?? []) add(gap);
    for (const gap of dash?.today.feedFailures ?? []) add(gap);
    for (const gap of market?.gaps ?? []) add(gap);
    for (const gap of personalNewsResource.data?.gaps ?? []) add(gap);
    for (const gap of marketNewsResource.data?.gaps ?? []) add(gap);
    for (const gap of calendarResource.data?.gaps ?? []) add(gap);
    for (const gap of marketEarnings?.gaps ?? []) add(gap);
    for (const gap of oppsResource.data?.gaps ?? []) add(gap);
    for (const gap of optionsResource.data?.gaps ?? []) add(gap);
    return [...map.values()];
  }, [
    dash,
    market,
    personalNewsResource.data,
    marketNewsResource.data,
    calendarResource.data,
    marketEarnings,
    oppsResource.data,
    optionsResource.data,
  ]);

  const movers = useMemo(() => {
    const valid = flatCells.filter(
      (cell) =>
        cell.price !== null &&
        cell.dailyChangePercent !== null &&
        Number.isFinite(cell.dailyChangePercent),
    );
    const sorted = [...valid].sort(
      (a, b) => (b.dailyChangePercent ?? 0) - (a.dailyChangePercent ?? 0),
    );
    return {
      gainers: sorted.filter(cell => cell.dailyChangePercent! > 0).slice(0, 4),
      losers: sorted.filter(cell => cell.dailyChangePercent! < 0).reverse().slice(0, 4),
      covered: valid.length,
      currency: moversCurrency(valid),
    };
  }, [flatCells]);

  const heatColor = (value: number | null): string => {
    if (value === null || !Number.isFinite(value)) return "#24262c";
    const alpha = Math.min(0.88, Math.max(0.22, 0.22 + (Math.abs(value) / 3) * 0.6));
    return value > 0.000001
      ? `rgba(26, 157, 125, ${alpha})`
      : value < -0.000001
        ? `rgba(158, 48, 66, ${alpha})`
        : "#2c3037";
  };

  const renderHeatmap = (expanded: boolean) => !hasHeat ? (
    <PanelState loading={marketResource.loading}
      error={marketResource.error ? friendlyError(marketResource.error) : null}
      onRetry={marketResource.reload}>
      <Empty>Keine auswertbaren Sektordaten für {heat.label}.</Empty>
    </PanelState>
  ) : (
    <>
      <div className={`dh-heat ${expanded ? "dh-heat-expanded" : ""}`}
        role="group" aria-label={`Sektor-Heatmap · ${heat.label}`}
        aria-description={`${heat.change} von −3 % bis +3 %. Gewichtung: ${heatWeightLabel}. ${heatWeightDetail}`}>
        {sectors.map((sector) => (
          <section
            key={sector.sector}
            className="dh-heat-sector"
            aria-label={`Sektor ${sector.sector}`}
          >
            <header>
              <span>{sector.sector}</span>
              <small>
                {sector.averageChangePercent === null
                  ? "—"
                  : fmtSignedPercent(sector.averageChangePercent, p.locale)}
              </small>
            </header>
            <div className="dh-heat-tiles">
              {sector.cells.map((cell, index) => {
                const value = Number.isFinite(cell.changePercent) ? cell.changePercent : null;
                const volume = hasHeatVolume(cell.volume)
                  ? `Volumen ${fmtNumber(cell.volume, p.locale, 0)}`
                  : "Volumen unbekannt";
                return (
                  <button
                    key={cell.symbol}
                    type="button"
                    className="dh-heat-tile"
                    aria-description={`${heat.change} · ${heat.label}`}
                    style={{
                      background: heatColor(value),
                      flexGrow: sector.weights?.[index] ?? 1,
                      borderColor:
                        cell.symbol === p.watchlist[0]
                          ? "rgba(134,172,255,.75)"
                          : "transparent",
                    }}
                    title={`${cell.name ?? cell.symbol} · ${value === null ? "keine Bewertung" : fmtSignedPercent(value, p.locale)} · Kurs ${cell.price === null ? "—" : fmtNumber(cell.price, p.locale, 2)}${cell.currency ? ` ${cell.currency}` : ""} · Quelle ${cell.source ?? "unbekannt"} · Stand ${cell.time ? fmtDate(cell.time, localeProfile) : "unbekannt"}${cell.delayed ? " · verzögert" : ""}${volumeWeighted ? ` · ${volume}` : ""}`}
                    onClick={() =>
                      openChart(go, cell.symbol, {
                        interval: "D",
                        feed: null,
                        source: cell.source,
                      })
                    }
                  >
                    <strong>{cell.symbol}</strong>
                    <span>
                      {value === null
                        ? "keine Daten"
                        : fmtSignedPercent(value, p.locale)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      <div className="dh-heat-legend">
        <span>{heat.change} · {heat.label}</span>
        <span>−3 %</span>
        <span className="dh-legend-blocks" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((index) => (
            <i key={index} className={`dh-legend-block dh-legend-${index}`} />
          ))}
        </span>
        <span>+3 %</span>
      </div>
    </>
  );

  const adjustable = visibility.watchlist && visibility.heatmap && showMarketCards && (visibility.events || visibility.earnings);
  const failures = [
    { name: "Dashboard", resource: dashboardResource },
    { name: "Markt", resource: marketResource },
    { name: "Depot", resource: financeResource },
  ].filter(({ resource }) => resource.error);

  return (
    <div className="insights-root dh-root">
      <header className="dh-top">
        <div className="dh-top-title">
          <h1>Dashboard</h1>
          <span className="dh-date">{longDate(Date.now(), p)}</span>
          <span className="dh-session" role="status" title={session.source ?? "Marktsitzung"}>
            <i
              className={`dh-session-dot dh-session-${session.state}`}
              aria-hidden="true"
            />
            {sessionState}
          </span>
          {sessionClose && (
            <span className="dh-close">{session.early ? "Verkürzter Schluss" : "Schluss"} {sessionClose}</span>
          )}
        </div>
        <div className="dh-top-actions">
          <button
            type="button"
            className="dh-depot-pill"
            title={noDepot ? "Manuelles Depot im Portfolio anlegen" : `Depotbasis ${portfolioCurrency} · Details anzeigen`}
            onClick={() => noDepot ? go("D13") : setDepotOpen(true)}
          >
            {noDepot ? "Depot anlegen" : `Mein Depot · ${portfolioCurrency}`}
          </button>
          <Button
            type="button"
            className="dh-adjust-btn"
            onClick={() => setCustomizeOpen(true)}
          >
            <Settings2 aria-hidden="true" /> Dashboard anpassen
          </Button>
          <Tool
            label="Datenquellen, Lücken und Optionen"
            onClick={() => setMoreOpen(true)}
          >
            <MoreHorizontal />
          </Tool>
          <Tool
            label="Alle Dashboard-Daten neu laden"
            onClick={() => {
              dashboardResource.reload();
              marketResource.reload();
              financeResource.reload();
              calendarResource.reload();
              personalNewsResource.reload();
              marketNewsResource.reload();
              oppsResource.reload();
              optionsResource.reload();
              performanceResource.reload();
            }}
          >
            <RefreshCw />
          </Tool>
        </div>
      </header>

      <div className="dh-load-status">
        {failures.length ? (
          <div role="alert">
            {failures.map(({ name, resource }) => (
              <div key={name}>
                <button type="button" className="dh-link" onClick={resource.reload}>
                  {name} erneut laden
                </button>
                {resource.data ? "Letzter Stand. " : ""}{friendlyError(resource.error)}
              </div>
            ))}
          </div>
        ) : dashboardResource.loading ? (
          <Loading label="Dashboard-Daten werden geladen …" />
        ) : dash && (
          <span role="status">Dashboard erstellt um {fmtTime(dash.generatedAt, localeProfile)}</span>
        )}
      </div>

      {visibility.metrics && (
        <section className="dh-metrics" aria-label="Depotwert und Marktbreite">
          {depotStatus ? (
            <div className="dh-metric dh-depot-status" role="status">
              <strong>{depotStatus}</strong>
              <span>{noDepot
                ? "Ein Depot ist optional. Markt und Watchlist kannst du auch ohne Depot nutzen."
                : financeResource.error
                  ? "Lade die Depotdaten erneut."
                  : finance?.hasBookings === false
                    ? "Erfasse die erste Buchung im Portfolio oder importiere eine CSV-Datei."
                    : financeResource.loading ? "" : "Öffne „Mein Depot“ für Details zu Kursen und Bewertung."}</span>
              {financeResource.error && <Button onClick={financeResource.reload}>Depot erneut laden</Button>}
            </div>
          ) : <>
          <div className="dh-metric dh-metric-wide">
            <span className="dh-metric-label">Depotwert</span>
            <strong className="dh-metric-value">
              {portfolioValue !== null
                ? fmtMoney(portfolioValue, portfolioCurrency, localeProfile)
                : "—"}
            </strong>
            <span
              className={`dh-metric-sub ${
                ytdSeries === null ? "" : toneClass(ytdSeries)
              }`}
              title={
                performance?.reason ??
                performance?.method ??
                "Veränderung der Depotbewertung seit Jahresbeginn inkl. Zahlungsflüsse – keine Rendite."
              }
            >
              {ytdSeries !== null
                ? `Depotwertentwicklung seit Jahresbeginn ${fmtSignedPercent(ytdSeries, p.locale)} · keine Rendite (inkl. Zahlungsflüsse)`
                : performanceResource.loading
                  ? "Depotwertentwicklung seit Jahresbeginn wird geprüft …"
                  : "Depotwertentwicklung seit Jahresbeginn: keine Daten"}
            </span>
            <span className="dh-metric-note">
              Basis {portfolioCurrency}
              {missingPortfolio.length > 0
                ? ` · fehlende Kurse/FX: ${missingPortfolio.length}`
                : ""}
              {finance?.stale ? " · gespeicherter Stand (nicht live)" : ""}
            </span>
          </div>
          <div className="dh-metric dh-metric-wide">
            <span className="dh-metric-label">Heute</span>
            <strong
              className={`dh-metric-value ${
                portfolioDay === null ? "" : toneClass(portfolioDay)
              }`}
            >
              {portfolioDay !== null
                ? fmtMoney(portfolioDay, portfolioCurrency, localeProfile)
                : "—"}
            </strong>
            <span
              className={`dh-metric-sub ${
                dayPercent === null ? "" : toneClass(dayPercent)
              }`}
              title={
                portfolioDay === null
                  ? "Keine Vorbewertung vorhanden."
                  : `Veränderung zur Vorbewertung${dayBaseAsOf ? ` vom ${dayOfMonth(dayBaseAsOf < 1e12 ? dayBaseAsOf * 1000 : dayBaseAsOf, p)}` : ""}${dayBaseValue !== null ? ` (${fmtMoney(dayBaseValue, portfolioCurrency, localeProfile)})` : ""}${dayIncludesCashflows ? " inkl. Zahlungsflüsse, keine Tagesrendite" : ""}.`
              }
            >
              {portfolioDay !== null && dayPercent !== null
                ? `${fmtSignedPercent(dayPercent, p.locale)} · `
                : ""}
              {portfolioDay === null
                ? "Keine Vorbewertung vorhanden"
                : `Vorbewertung${dayBaseAsOf ? ` ${dayMonth(dayBaseAsOf < 1e12 ? dayBaseAsOf * 1000 : dayBaseAsOf, p)}` : ""}${dayBaseValue !== null ? ` (${fmtMoney(dayBaseValue, portfolioCurrency, localeProfile)})` : ""}${dayIncludesCashflows ? " · inkl. Zahlungsflüsse" : ""}`}
            </span>
            {missingPortfolio.length > 0 && (
              <span
                className="dh-metric-note dh-metric-warn"
                title={missingPortfolio.slice(0, 8).join("\n")}
              >
                Depotbasis unvollständig: {missingPortfolio[0]}
                {missingPortfolio.length > 1
                  ? ` (+${missingPortfolio.length - 1} weitere)`
                  : ""}
              </span>
            )}
            {portfolioNotes.length > 0 && !missingPortfolio.length && (
              <span className="dh-metric-note" title={portfolioNotes.join("\n")}>
                {portfolioNotes[0]}
              </span>
            )}
          </div>
          </>}
          {[firstBenchmark, secondBenchmark].map((quote, index) => {
            if (!quote) {
              return (
                <div key={`index-missing-${index}`} className="dh-metric">
                  <span className="dh-metric-label">
                    Benchmark {index + 1}
                  </span>
                  <strong className="dh-metric-value">—</strong>
                  <span className="dh-metric-sub">
                    Kurs nicht verfügbar
                  </span>
                </div>
              );
            }
            const { label, unit } = benchmarkInfo(quote);
            return (
              <div key={quote.symbol} className="dh-metric dh-metric-index" role="group" aria-label={label}>
                <span className="dh-metric-label">{label}</span>
                <strong className="dh-metric-value">
                  {quote.price === null
                    ? "—"
                    : fmtNumber(quote.price, p.locale, 2)}
                </strong>
                <div className="dh-index-row">
                  <span
                    className={`dh-metric-sub ${toneClass(quote.changePercent)}`}
                  >
                    {quote.changePercent === null
                      ? "—"
                      : fmtSignedPercent(quote.changePercent, p.locale)}
                  </span>
                  <Sparkline
                    values={sparklines[quote.symbol] ?? null}
                    width={72}
                    height={26}
                    label={`${label} Verlauf`}
                  />
                </div>
                <span
                  className="dh-metric-note"
                  title={`${label} · Quelle ${quote.source} · Feed ${quote.feed ?? "unbekannt"} · Stand ${quote.time ? fmtDate(quote.time, localeProfile) : "unbekannt"}${unit ? ` · ${unit}` : ""}`}
                >
                  {quote.price === null ? "Kurs nicht verfügbar · " : ""}
                  {unit ? `${unit} · ` : ""}{shortSource(quote.source)}
                  {quote.delayed ? " · verzögert" : ""}
                </span>
              </div>
            );
          })}
          <div className="dh-metric dh-metric-sentiment">
            <span className="dh-metric-label">{mood?.title ?? "Marktstimmung"}</span>
            <strong
              className={`dh-metric-value dh-sentiment-value ${
                sentimentToneText(mood?.value ?? "")
              }`}
            >
              {mood?.value ?? moodFallback}
            </strong>
            {mood && <span className="dh-metric-sub">Basis: {mood.basis}</span>}
            <span className="dh-metric-sub">
              Marktbreite:{" "}
              {breadth?.available && breadthTotal > 0
                ? `${fmtNumber(advancePct, p.locale, 0)} % steigen · ${breadthTotal}${breadthTotal < breadth.total ? ` von ${breadth.total}` : ""} Titel`
                : breadthFallback}
            </span>
            {breadth && breadthTotal > 0 && <div className="dh-breadth-bar" aria-hidden="true">
              <span
                className="dh-breadth-up"
                style={{
                  width: `${advancePct}%`,
                }}
              />
              <span
                className="dh-breadth-flat"
                style={{
                  width: `${(breadth.unchanged / breadthTotal) * 100}%`,
                }}
              />
              <span
                className="dh-breadth-down"
                style={{
                  width: `${(breadth.decliners / breadthTotal) * 100}%`,
                }}
              />
            </div>}
          </div>
        </section>
      )}

      <div className={`dh-main-grid${adjustable ? " dh-adjustable" : ""}`}
        style={{ "--dh-columns": `minmax(0, ${layout.left}fr) 12px minmax(0, ${100 - layout.left - layout.right}fr) 12px minmax(0, ${layout.right}fr)` } as React.CSSProperties}>
        {visibility.watchlist && (
          <Card
            title="Watchlist" returnModule="watch"
            className="dh-watchlist"
            source={
              <span>
                {detail
                  ? `${detail.symbol} · ${watchSource(detail.row)}`
                  : common ? watchSource(common) : "Quelle und Stand: Symbol fokussieren"}
              </span>
            }
            subtitle={
              <label className="dh-watch-select">
                <span className="dh-sr">Watchlist wählen</span>
                <select
                  aria-label="Watchlist wählen"
                  value={readWatchlists(p).active}
                  disabled={mutating}
                  onChange={(event) => switchList(event.target.value)}
                >
                  {readWatchlists(p).lists.map((list) => (
                    <option key={list.name} value={list.name}>
                      {list.name} ({list.name === readWatchlists(p).active ? p.watchlist.length : list.symbols.length})
                    </option>
                  ))}
                </select>
              </label>
            }
            actions={
              <Tool
                label="Symbol zur Watchlist hinzufügen"
                onClick={() => {
                  setWatchError(null);
                  setAddOpen(true);
                }}
              >
                <Plus />
              </Tool>
            }
          >
            {p.watchlist.length === 0 ? (
              <Empty>
                <strong>Deine Watchlist ist leer.</strong>
                <p>
                  Füge ein Symbol hinzu, um Kurse, Sparklines und Marktbewegungen
                  im Dashboard zu sehen.
                </p>
                <Button
                  type="button"
                  className="primary"
                  onClick={() => setAddOpen(true)}
                >
                  <Plus aria-hidden="true" /> Symbol hinzufügen
                </Button>
              </Empty>
            ) : (
              <div className="dh-watch-scroll">
                <table className="dh-table dh-watch-table"><caption className="dh-sr">Watchlist</caption>
                  <thead>
                    <tr>
                      <th scope="col">Symbol</th>
                      <th scope="col">Verlauf</th>
                      <th scope="col">
                        Kurs
                        {watchCurrency ? ` · ${watchCurrency}` : ""}
                      </th>
                      <th scope="col" aria-sort={layout.sort}>
                        <button className="dh-sort" aria-label="Heute: nach Tagesänderung sortieren"
                          title="Tagesänderung: absteigend, aufsteigend, eigene Reihenfolge"
                          onClick={() => setLayout({ ...layout, sort: layout.sort === "none" ? "descending" : layout.sort === "descending" ? "ascending" : "none" })}>
                          Heute {layout.sort === "none" ? <ArrowUpDown /> : layout.sort === "ascending" ? <ArrowUp /> : <ArrowDown />}
                        </button>
                      </th>
                      <th scope="col">
                        <span className="dh-sr">Entfernen</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {watchRows.map(({ symbol, row }) => {
                      const change = row?.changePercent ?? null;
                      const source = watchSource(row);
                      return (
                        <tr
                          key={symbol}
                          className="dh-watch-row"
                          onFocus={() => setDetailSymbol(symbol)}
                          onBlur={() => setDetailSymbol("")}
                          onClick={() => openSymbol(symbol, row, { module: "watch", key: symbol })}
                        >
                          <td role="rowheader">
                            <button
                              type="button"
                              className="dh-symbol-link" data-return-key={symbol}
                              onClick={(event) => {
                                event.stopPropagation();
                                openSymbol(symbol, row, { module: "watch", key: symbol });
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  openSymbol(symbol, row, { module: "watch", key: symbol });
                                }
                              }}
                              aria-description={source}
                              title={`${symbol} im Chart öffnen · ${source}`}
                            >
                              {symbol}
                            </button>
                          </td>
                          <td>
                            <Sparkline
                              values={row?.sparkline ?? null}
                              width={44}
                              height={18}
                              label={`${symbol} Verlauf`}
                            />
                          </td>
                          <td className="dh-num">
                            {row?.price != null ? (
                              <>
                                {fmtNumber(row.price, p.locale, 2)}
                                {!watchCurrency && (row.currency?.trim()
                                  ? ` ${row.currency.trim().toUpperCase()}`
                                  : <span aria-label="Währung unbekannt" title="Währung unbekannt"> —</span>)}
                              </>
                            ) : "—"}
                          </td>
                          <td className={`dh-num ${toneClass(change)}`}>
                            {fmtSignedPercent(change, p.locale)}
                          </td>
                          <td className="dh-row-action">
                            <Tool
                              label={`${symbol} aus Watchlist entfernen`}
                              disabled={mutating}
                              onClick={(event) => {
                                event.stopPropagation();
                                void removeSymbol(symbol);
                              }}
                            >
                              <X />
                            </Tool>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {watchError && (
              <p className="dh-inline-error" role="alert">
                {watchError}
              </p>
            )}
            {dash?.gaps.some((gap) => gap.area === "watchlist") && (
              <p className="dh-inline-warn">
                {friendlyGapText(
                  dash.gaps.find((gap) => gap.area === "watchlist"),
                  "Hinweis zur Watchlist: nicht alle Titel konnten geladen werden.",
                ).text}
              </p>
            )}
            <div className="dh-card-foot-row">
              {p.watchlist.length > 0 ? (
                <button
                  type="button"
                  className="dh-link"
                  onClick={() => go("D03")}
                >
                  {p.watchlist.length <= 9
                    ? "Watchlist verwalten"
                    : `Alle ${p.watchlist.length} Titel anzeigen`}
                  <ArrowRight aria-hidden="true" />
                </button>
              ) : (
                <span className="dh-foot-meta">Keine Symbole</span>
              )}
            </div>
          </Card>
        )}

        {adjustable && separator("left")}
        {visibility.heatmap && showMarketCards && (
          <Card
            title="Sektor-Heatmap"
            className={`dh-heatmap${hasHeat ? " dh-heat-filled" : ""}`}
            subtitle={p.market}
            actions={
              <>
                <button
                  type="button"
                  className="dh-chip"
                  title="Zeitraum wechseln: 1 Tag, 1 Woche, 1 Monat"
                  onClick={() => setHeatPeriod(heat.next)}
                >
                  <CalendarDays aria-hidden="true" />
                  {heat.label}
                </button>
                {hasHeat && (
                  <>
                    <button
                      type="button"
                      className="dh-chip"
                      aria-label={`Gewichtung: ${heatWeightLabel}`}
                      disabled={!hasVolume}
                      title={hasVolume ? `Gewichtung wechseln. ${heatWeightDetail}` : "Keine Volumendaten verfügbar"}
                      onClick={() => setHeatWeight(heatWeight === "volume" ? "equal" : "volume")}
                    >
                      <Layers aria-hidden="true" /> {heatWeightLabel}
                    </button>
                    <Tool
                      label="Heatmap vergrößern"
                      onClick={() => setExpandedHeat(true)}
                    >
                      <Maximize2 />
                    </Tool>
                  </>
                )}
              </>
            }
            source={
              hasHeat && market && (
                <span>
                  Quelle {market.sources.find((s) => s.role === "Kurse")?.name ?? market.sources[0]?.name ?? "unbekannt"} · Stand{" "}
                  {fmtDate(market.generatedAt, localeProfile)} · Abdeckung{" "}
                  {market.universe.totalKnown === false
                    ? `${market.universe.covered} Titel mit Daten, Gesamtzahl unbekannt`
                    : `${market.universe.covered}/${market.universe.total}`}
                  {market.universe.complete ? "" : " (unvollständig)"}
                  {market.gaps.length ? ` · ${fmtCount(market.gaps.length, "Hinweis", "Hinweise")}` : ""}
                </span>
              )
            }
          >
            {renderHeatmap(false)}
          </Card>
        )}

        {adjustable && separator("right")}
        {(visibility.events || visibility.earnings) && <div className="dh-side-stack">
          {visibility.events && (
            <Card
              title="Heute wichtig"
              subtitle={
                <span className="dh-link-inline">
                  <button
                    type="button"
                    className="dh-link"
                    onClick={() => setEventsOpen(true)}
                  >
                    Alle Ereignisse
                  </button>
                </span>
              }
              source={
                dash && !eventsFailed && !dashboardResource.loading ? (
                  <span>
                    {fmtCount(dash.today.alerts.length, "Alarm", "Alarme")} ·{" "}
                    {fmtCount(dash.today.orders.length, "Order", "Orders")} ·{" "}
                    {fmtCount(dash.today.risks.length, "Risiko", "Risiken")}
                    {marketEarningsEvents.length
                      ? ` · ${fmtCount(marketEarningsEvents.length, "Earnings-Termin", "Earnings-Termine")} heute`
                      : ""}
                  </span>
                ) : undefined
              }
            >
              {todayItems.length === 0 ? (
                eventsEmpty
              ) : (
                <>
                  <ul className="dh-event-list">
                    {todayItems.slice(0, 4).map((item) => (
                      <li key={item.id}>
                        <span className={`dh-event-kind dh-event-${item.kind.toLowerCase()}`}>
                          {item.kind}
                        </span>
                        <span className="dh-event-text" title={item.detail}>
                          <button
                            type="button"
                            className="dh-event-title"
                            onClick={() =>
                              item.symbol ? openSymbol(item.symbol) : setEventsOpen(true)
                            }
                          >
                            {item.title}
                          </button>
                          {item.detail && <small>{item.detail}</small>}
                        </span>
                        <time>
                          {item.time ? fmtTime(item.time, localeProfile) : "—"}
                        </time>
                      </li>
                    ))}
                  </ul>
                  {todayItems.length > 4 && (
                    <button
                      type="button"
                      className="dh-link dh-list-more"
                      onClick={() => setEventsOpen(true)}
                    >
                      +{todayItems.length - 4} weitere
                      <ArrowRight aria-hidden="true" />
                    </button>
                  )}
                </>
              )}
            </Card>
          )}

          {visibility.earnings && (
            <Card
              title="Earnings" returnModule="earnings"
              panel={panelProps("earnings", earningsTab)}
              subtitle={
                <span className="dh-tabs" role="tablist" aria-label="Earnings-Ansicht">
                  <button
                    type="button"
                    {...tabProps("earnings", "today", earningsTab)}
                    className={earningsTab === "today" ? "dh-tab-active" : ""}
                    onClick={() => setEarningsTab("today")}
                  >
                    Earnings heute
                  </button>
                  <button
                    type="button"
                    {...tabProps("earnings", "mine", earningsTab)}
                    className={earningsTab === "mine" ? "dh-tab-active" : ""}
                    onClick={() => setEarningsTab("mine")}
                  >
                    Meine Earnings
                  </button>
                </span>
              }
              source={earningsFooter}
            >
              {activeEarningsEvents.length === 0 ? (
                earningsEmpty
              ) : (
                <>
                  <ul className="dh-earnings-list">
                    {activeEarningsEvents.slice(0, 4).map((event) => {
                      const secondary = earningsSecondary(event, p);
                      const priceLabel =
                        earningsTab === "today" && event.time
                          ? fmtTime(event.time, localeProfile)
                          : earningsDay(event);
                      return (
                        <li
                          key={earningsKey(event)}
                        >
                          <span className="dh-earnings-date">{priceLabel}</span>
                          <span className="dh-earnings-name">
                            {event.symbol ? (
                              <button
                                type="button"
                                className="dh-event-title"
                                data-return-key={earningsKey(event)}
                                onClick={() => openSymbol(event.symbol, undefined, {module: "earnings", key: earningsKey(event)})}
                              >
                                {event.symbol}
                              </button>
                            ) : (
                              <span className="dh-sym">{earningsName(event)}</span>
                            )}
                            {secondary && <small title={secondary}>{secondary}</small>}
                          </span>
                          <span
                            className={`dh-earnings-session ${
                              event.status === "estimated" ? "dh-earnings-estimated" : ""
                            }`}
                            title={`${earningsStatusText(event)}${
                              earningsTab !== "today" && event.time
                                ? ` · ${fmtTime(event.time, localeProfile)}`
                                : ""
                            }`}
                          >
                            {earningsStatusText(event)}
                            {earningsTab !== "today" && event.time
                              ? ` · ${fmtTime(event.time, localeProfile)}`
                              : ""}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  {activeEarningsEvents.length > 4 && (
                    <button
                      type="button"
                      className="dh-link dh-list-more"
                      onClick={() => setEarningsOpen(true)}
                    >
                      +{activeEarningsEvents.length - 4} weitere
                      <ArrowRight aria-hidden="true" />
                    </button>
                  )}
                </>
              )}
            </Card>
          )}
        </div>}
      </div>

      {(visibility.opportunities || visibility.news) && (
        <div className="dh-two-grid">
          {visibility.opportunities && (
            <Card
              title="Chancen"
              subtitle="Meine Screener"
              actions={
                <button
                  type="button"
                  className="dh-link"
                  onClick={() => go("D09")}
                >
                  Zum Screener
                  <ArrowRight aria-hidden="true" />
                </button>
              }
              source={
                oppsResource.data ? (
                  <span>
                    {fmtCount(
                      oppsResource.data.rules,
                      "gespeicherte Regel",
                      "gespeicherte Regeln",
                      "Keine gespeicherten Regeln",
                    )}{" "}
                    · {oppsResource.data.hits.length} Treffer ·
                    Stand {fmtDate(oppsResource.data.generatedAt, localeProfile)}
                  </span>
                ) : undefined
              }
            >
              <PanelState
                loading={oppsResource.loading && !oppsResource.data}
                error={oppsResource.error ? friendlyError(oppsResource.error) : null}
                onRetry={oppsResource.reload}
              >
                {(oppsResource.data?.hits ?? []).length === 0 ? (
                  oppsResource.data && oppsResource.data.rules === 0 ? (
                    <Empty>
                      Noch keine gespeicherten Screener-Regeln. Lege im
                      Screener eine Regel an, damit Treffer hier erscheinen.
                    </Empty>
                  ) : oppsResource.data?.gaps[0] ? (
                    <GapEmpty
                      gap={oppsResource.data.gaps[0]}
                      fallback="Für Chancen fehlt eine erreichbare Datenquelle."
                      onSetup={() => go("D20")}
                    />
                  ) : (
                    <Empty>Keine Treffer aus gespeicherten Screener-Regeln.</Empty>
                  )
                ) : (
                  <div className="dh-table-scroll dh-scroll-tall">
                    <table className="dh-table dh-opps-table"><caption className="dh-sr">Chancen</caption>
                      <thead>
                        <tr>
                          <th scope="col">Symbol</th>
                          <th scope="col">Auslöser</th>
                          <th scope="col">Messwert</th>
                          <th scope="col">Heute</th>
                          <th scope="col">{p.zone === "Europe/Berlin" ? "MEZ" : p.zone}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(oppsResource.data?.hits ?? []).map((hit) => {
                          const change = quoteBySymbol.get(hit.symbol) ?? null;
                          const measure = `${hit.trigger.label} ${operatorLabel(hit.trigger.operator)} ${formatTriggerValue(hit.trigger.field, hit.trigger.threshold, hit.trigger.unit, p.locale)}${
                            hit.trigger.observed !== null
                              ? ` · beobachtet ${formatTriggerValue(hit.trigger.field, hit.trigger.observed, hit.trigger.unit, p.locale)}`
                              : ""
                          }`;
                          return (
                            <ChartRow
                              key={hit.id}
                              symbol={hit.symbol}
                              onOpen={() =>
                                openChart(go, hit.symbol, {
                                  interval: "D",
                                  feed: null,
                                  source: hit.source,
                                  markTime: hit.time,
                                  markLabel: hit.ruleName,
                                })
                              }
                            >
                              <td>
                                <span className="dh-opps-rule">{hit.ruleName}</span>
                              </td>
                              <td className="dh-muted-cell" title={measure}>
                                {measure}
                              </td>
                              <td className={`dh-num ${toneClass(change)}`}>
                                {fmtSignedPercent(change, p.locale)}
                              </td>
                              <td className="dh-num">
                                {hit.time ? fmtTime(hit.time, localeProfile) : "—"}
                              </td>
                            </ChartRow>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelState>
            </Card>
          )}

          {visibility.news && (
            <Card
              title="Nachrichten"
              panel={panelProps("news", newsTab)}
              subtitle={
                <span className="dh-tabs" role="tablist" aria-label="Nachrichtenfilter">
                  <button
                    type="button"
                    {...tabProps("news", "personal", newsTab)}
                    className={newsTab === "personal" ? "dh-tab-active" : ""}
                    onClick={() => setNewsTab("personal")}
                  >
                    Für mich
                  </button>
                  <button
                    type="button"
                    {...tabProps("news", "market", newsTab)}
                    className={newsTab === "market" ? "dh-tab-active" : ""}
                    onClick={() => setNewsTab("market")}
                  >
                    Gesamtmarkt
                  </button>
                </span>
              }
              actions={displayedNews.length > 0 &&
                <button
                  type="button"
                  className="dh-link"
                  onClick={() => setNewsOpen(true)}
                >
                  Alle Meldungen
                  <ArrowRight aria-hidden="true" />
                </button>
              }
              source={newsFooter}
            >
                {displayedNews.length === 0 ? (
                  newsEmpty
                ) : (
                  <>
                    <ul className="dh-news-list">
                      {displayedNews.slice(0, 4).map((item) => {
                        const tag =
                          newsTab === "personal"
                            ? item.relevance.portfolio
                              ? "Depot"
                              : item.relevance.watchlist
                                ? "Watchlist"
                                : null
                            : null;
                        return (
                          <li key={item.id}>
                            <time>
                              {item.publishedAt
                                ? fmtTime(item.publishedAt, localeProfile)
                                : "—"}
                            </time>
                            <div className="dh-news-text">
                              {item.url ? (
                                <a
                                  href={item.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={item.summary ?? item.title}
                                >
                                  {item.title}
                                  <ExternalLink aria-hidden="true" />
                                </a>
                              ) : (
                                <span className="dh-news-title" title={item.title}>
                                  {item.title}
                                </span>
                              )}
                              <small>
                                {[
                                  item.symbols.slice(0, 3).join(" · "),
                                  item.source,
                                  tag,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </small>
                            </div>
                            <span className="dh-news-arrow" aria-hidden="true">
                              <ArrowRight />
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                    {displayedNews.length > 4 && (
                      <button
                        type="button"
                        className="dh-link dh-list-more"
                        onClick={() => setNewsOpen(true)}
                      >
                        +{displayedNews.length - 4} weitere
                        <ArrowRight aria-hidden="true" />
                      </button>
                    )}
                  </>
                )}
            </Card>
          )}
        </div>
      )}

      {failedUniverse && marketModules.length > 0 && (
        <ErrorNote message={`Marktuniversum für ${marketModules.join(", ")} nicht erreichbar.`}
          onRetry={marketResource.reload} />
      )}
      {visibility.movers && showMarketCards && !movers.covered && (
        <Card title="Gewinner und Verlierer">
          <PanelState loading={marketResource.loading}
            error={marketResource.error ? friendlyError(marketResource.error) : null}
            onRetry={marketResource.reload}>
            <Empty>Keine auswertbaren Tageskurse.</Empty>
          </PanelState>
        </Card>
      )}
      {visibility.movers && movers.covered > 0 && (
        <div className="dh-two-grid">
          {(["Gewinner", "Verlierer"] as const).map(title => <MoversCard
            key={title}
            title={title}
            items={title === "Gewinner" ? movers.gainers : movers.losers}
            currency={movers.currency}
            profile={p}
            subtitle={`${sessionState} · ${p.market}`}
            loading={marketResource.loading && !market}
            error={marketResource.error}
            onRetry={marketResource.reload}
            source={
              market
                ? `Quelle ${market.sources.find((s) => s.role === "Kurse")?.name ?? "unbekannt"} · Stand ${fmtDate(market.generatedAt, localeProfile)}`
                : undefined
            }
            onOpen={(cell) =>
              openChart(go, cell.symbol, {
                interval: "D",
                feed: null,
                source: cell.source,
              })
            }
          />)}
        </div>
      )}

      {(visibility.options || showCalendar) && (
        <div className="dh-two-grid">
          {visibility.options && (
            <Card
              title="Optionsaktivität (geschätzt)" returnModule="options"
              subtitle={`${optionsSymbols.length} von ${candidates.length} Basiswerten angefragt: ${optionsSymbolKey || "keine"}. Erste zwei eindeutige Titel aus Watchlist, dann Depot. Andere Basiswerte unter „Optionen öffnen“.`}
              actions={
                <button
                  type="button"
                  className="dh-link"
                  onClick={() => go("D27")}
                >
                  Optionen öffnen
                  <ArrowRight aria-hidden="true" />
                </button>
              }
              source={
                optionsResource.data ? (
                  <span>
                    Schätzung aus Kettensnapshot: Volumen × Preis (Mark oder
                    Letzter) × Multiplikator, kein Tick-Handel ·{" "}
                    Erfolgreiche Ketten: {optionsResource.data.successfulSymbols?.join(", ") ||
                      (optionsResource.data.successfulSymbols || !optionsSymbols.length ? "keine" : "unbekannt")} ·
                    Angezeigt: {optionsResource.data.items.length} Kontrakte
                    {optionsResource.data.items.length > 0 && ` (${[...new Set(optionsResource.data.items.map(item => item.symbol))].join(", ")})`}
                    {optionsResource.data.items.length > 0 && optionsPartial && " · Abdeckung unvollständig"}
                    {optionsResource.data.gaps.length
                      ? ` · ${fmtCount(optionsResource.data.gaps.length, "Hinweis", "Hinweise")}`
                      : ""}
                  </span>
                ) : undefined
              }
            >
              <PanelState
                loading={optionsResource.loading && !optionsResource.data}
                error={
                  optionsResource.error ? friendlyError(optionsResource.error) : null
                }
                onRetry={optionsResource.reload}
              >
                {(optionsResource.data?.items ?? []).length === 0 ? (
                  <GapEmpty
                    gap={!checkedOptions?.length ? optionsResource.data?.gaps.find(gap => gap.code === "unconfigured") : undefined}
                    fallback={optionsEmpty}
                    onSetup={() => go("D20")}
                  />
                ) : (
                  <div className="dh-table-scroll dh-scroll-tall">
                    <table className="dh-table dh-options-table"><caption className="dh-sr">Optionsaktivität · geschätztes Prämienvolumen</caption>
                      <thead>
                        <tr>
                          <th scope="col">Symbol</th>
                          <th scope="col">Kontrakt</th>
                          <th scope="col">Verfall</th>
                          <th scope="col">Prämienvolumen (geschätzt)</th>
                          <th scope="col">Stand</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(optionsResource.data?.items ?? []).map((item) => (
                          <ChartRow
                            key={item.id}
                            symbol={item.symbol}
                            contract={item.contract}
                            returnKey={item.id}
                            title={optionActivityTooltip(item, p.locale)}
                            onOpen={() => openSymbol(item.symbol, undefined, {module: "options", key: item.id})}
                          >
                            <td>{item.contract}</td>
                            <td>{formatExpiry(item.expiration)}</td>
                            <td className="dh-num">
                              {formatPremium(item.premium, item.currency, p.locale)}
                            </td>
                            <td className="dh-num">
                              {item.asOf ? fmtTime(item.asOf, localeProfile) : "—"}
                            </td>
                          </ChartRow>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelState>
            </Card>
          )}

          {showCalendar && (
            <Card
              title="Konjunktur"
              actions={
                <button
                  type="button"
                  className="dh-link"
                  onClick={() => go("D25")}
                >
                  Zum Kalender
                  <ArrowRight aria-hidden="true" />
                </button>
              }
              source={
                calendarSource && (calendarCoverage === "covered" || calendarEvents.length > 0) ? (
                  <span>
                    {sourceLabel(calendarSource.name)} ·{" "}
                    {calendarSource.asOf
                      ? fmtDate(calendarSource.asOf, localeProfile)
                      : "Stand unbekannt"}
                    {refreshNote(calendarCoverage)}
                  </span>
                ) : undefined
              }
            >
                {calendarEvents.length === 0 ? (
                  <ListNotice state={calendarCoverage} retry={calendarResource.reload}
                    empty="Keine Termine im abgefragten Zeitraum." />
                ) : (
                  <div className="dh-table-scroll dh-calendar-scroll">
                    <table className="dh-table dh-calendar-table"><caption className="dh-sr">Konjunktur · UTC</caption>
                      <thead>
                        <tr>
                          <th scope="col">Tag</th>
                          <th scope="col">Ereignis</th>
                          <th scope="col">UTC</th>
                          <th scope="col">Relevanz</th>
                        </tr>
                      </thead>
                      <tbody>
                        {calendarEvents.map((event) => (
                          <tr key={event.id}>
                            <td>{weekdayShort(event, p)}</td>
                            <td role="rowheader">
                              <span title={`${event.title} · Quelle ${event.source}${event.country ? ` · ${event.country}` : ""}`}>
                                {event.title}
                              </span>
                            </td>
                            <td className="dh-num">
                              {event.time
                                ? new Intl.DateTimeFormat("de-DE", {
                                    timeZone: "UTC",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                    hourCycle: "h23",
                                  }).format(new Date(event.time))
                                : "—"}
                            </td>
                            <td
                              className={`dh-importance dh-importance-${event.importance}`}
                            >
                              {IMPORTANCE_LABELS[event.importance] ?? event.importance}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
            </Card>
          )}
        </div>
      )}

      {missingSources.length > 0 && (
        <aside className="dh-missing-sources" aria-label="Fehlende Datenquellen">
          <span>Fehlende Datenquellen: {missingSources.join(" · ")}</span>
          {missingUniverse && marketModules.length > 0 && <button className="dh-link" onClick={() => openGuide(go, "insights-universe", "Dashboard", filters)}>Anleitung: Marktuniversum</button>}
          {calendarModules.length > 0 && <button className="dh-link" onClick={() => openGuide(go, "insights-calendar", "Dashboard", filters)}>Anleitung: Kalender</button>}
          {visibility.news && newsCoverage === "unconfigured" && <button className="dh-link" onClick={() => openGuide(go, "insights-news", "Dashboard", filters)}>Anleitung: Nachrichten</button>}
          {earningsTab === "mine" && earningsCoverage === "unconfigured" && <button className="dh-link" onClick={() => go("D20")}>Companion prüfen</button>}
        </aside>
      )}

      {depotOpen && (
        <Modal title="Mein Depot" close={() => setDepotOpen(false)}>
          <div className="dh-more-modal">
            <p>
              Basiswährung {portfolioCurrency} · Quelle{" "}
              {sourceLabel(finance?.source ?? portfolio?.source)}
              {finance?.stale ? " · gespeicherter Stand (nicht live)" : ""}
            </p>
            {depotStatus ? <p>{depotStatus}</p> : <p>
              Depotwert:{" "}
              {portfolioValue !== null
                ? fmtMoney(portfolioValue, portfolioCurrency, localeProfile)
                : "—"}
              {" · "}Heute:{" "}
              {portfolioDay !== null
                ? fmtMoney(portfolioDay, portfolioCurrency, localeProfile)
                : "—"}
              {dayBaseAsOf && dayBaseValue !== null
                ? ` (Vorbewertung ${dayOfMonth(dayBaseAsOf < 1e12 ? dayBaseAsOf * 1000 : dayBaseAsOf, p)}: ${fmtMoney(dayBaseValue, portfolioCurrency, localeProfile)}; inkl. Zahlungsflüsse, keine Tagesrendite)`
                : ""}
            </p>}
            {depotLoading ? (
              <Loading label="Depot wird geladen …" />
            ) : portfolioPositions.length > 0 ? (
              <div className="dh-table-scroll dh-scroll-tall">
                <table className="dh-table dh-depot-table"><caption className="dh-sr">Mein Depot · offene Positionen</caption>
                  <thead>
                    <tr>
                      <th scope="col">Symbol</th>
                      <th scope="col">Stück</th>
                      <th scope="col">Kurs</th>
                      <th scope="col">Wert</th>
                    </tr>
                  </thead>
                  <tbody>
                    {portfolioPositions.map((pos) => (
                      <tr key={pos.symbol}>
                        <td role="rowheader">
                          <strong className="dh-sym">{pos.symbol}</strong>
                        </td>
                        <td className="dh-num">
                          {p.privacy
                            ? "••••"
                            : fmtNumber(pos.quantity, p.locale, 2)}
                        </td>
                        <td className="dh-num">
                          {pos.price === null
                            ? "—"
                            : p.privacy
                              ? "••••"
                              : `${fmtNumber(pos.price, p.locale, 2)} ${pos.currency ?? ""}`}
                        </td>
                        <td className="dh-num">
                          {pos.value === null
                            ? "—"
                            : p.privacy
                              ? "••••"
                              : fmtNumber(pos.value, p.locale, 2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>
                {financeResource.error
                  ? friendlyError(
                      financeResource.error,
                      "Keine offenen Positionen in der Depotübersicht verfügbar.",
                    )
                  : "Keine offenen Positionen in der Depotübersicht."}
              </p>
            )}
            {missingPortfolio.length > 0 && (
              <>
                <h3>Fehlende Kurse oder FX-Kurse</h3>
                <ul>
                  {missingPortfolio.slice(0, 10).map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </>
            )}
            {portfolioNotes.map((note) => (
              <p key={note} className="dh-modal-note">
                {note}
              </p>
            ))}
            <div className="dh-modal-actions">
              <Button
                type="button"
                className="primary"
                onClick={() => go("D13")}
              >
                Depot öffnen
              </Button>
              <Button type="button" onClick={() => setDepotOpen(false)}>
                Schließen
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {customizeOpen && (
        <Modal title="Dashboard anpassen" close={() => setCustomizeOpen(false)}>
          <p className="dh-modal-note">
            Module ein- oder ausblenden. Die Auswahl wird lokal in diesem
            Browser gespeichert.
          </p>
          <div className="dh-customize-list">
            {MODULE_KEYS.map(([key, label]) => (
              <label key={key} className="dh-customize-item">
                <input
                  type="checkbox"
                  checked={visibility[key]}
                  onChange={(event) =>
                    setVisibility((previous) => ({
                      ...previous,
                      [key]: event.target.checked,
                    }))
                  }
                />
                <span>
                  <strong>{label}</strong>
                  <small>{MODULE_HINTS[key]}</small>
                </span>
              </label>
            ))}
          </div>
          <div className="dh-modal-actions">
            <Button
              type="button"
              onClick={() => { setVisibility(DEFAULT_VISIBILITY); setLayout(defaultLayout); }}
            >
              Standard wiederherstellen
            </Button>
            <Button
              type="button"
              className="primary"
              onClick={() => setCustomizeOpen(false)}
            >
              Fertig
            </Button>
          </div>
        </Modal>
      )}

      {moreOpen && (
        <Modal title="Datenquellen und Hinweise" close={() => setMoreOpen(false)}>
          <div className="dh-more-modal dh-diagnosis">
            <section>
              <h3>Depot</h3>
              <p>
                Basiswährung {portfolioCurrency} · Quelle{" "}
                {finance?.source ?? portfolio?.source ?? "unbekannt"}
                {finance?.stale ? " · gespeicherter Stand" : ""}
              </p>
              {missingPortfolio.length > 0 && (
                <>
                  <h4>Fehlende Kurse oder FX-Kurse</h4>
                  <ul>
                    {missingPortfolio.slice(0, 10).map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </>
              )}
              {portfolioNotes.map((note) => (
                <p key={note} className="dh-modal-note">
                  {note}
                </p>
              ))}
            </section>
            <section>
              <h3>Quellen</h3>
              {diagnosisSources.length === 0 ? (
                <p>Keine Quelleninformationen verfügbar.</p>
              ) : (
                <ul className="dh-diag-list">
                  {diagnosisSources.map((source) => {
                    const role = looksTechnical(source.role)
                      ? "Quelle"
                      : cleanUserText(source.role);
                    const message =
                      source.message && !looksTechnical(source.message)
                        ? cleanUserText(source.message)
                        : null;
                    return (
                      <li key={`${source.role}|${source.name}`}>
                        <strong>{role}</strong> · {sourceLabel(source.name)} ·{" "}
                        {source.configured
                          ? source.ok
                            ? "OK"
                            : "nicht verfügbar"
                          : "nicht konfiguriert"}
                        {source.asOf
                          ? ` · Stand ${fmtDate(source.asOf, localeProfile)}`
                          : ""}
                        {message ? ` · ${message}` : ""}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            <section>
              <h3>Datenlücken und Fehler</h3>
              {diagnosisGaps.length === 0 ? (
                <p>Keine Hinweise.</p>
              ) : (
                <ul className="dh-diag-list">
                  {diagnosisGaps.map((gap) => (
                    <li
                      key={`${gap.area}|${gap.code}|${gap.message}`}
                      title={`${gap.area} · ${gap.code}`}
                    >
                      <strong>{friendlyArea(gap.area)}</strong>:{" "}
                      {friendlyGapText(
                        gap,
                        "Daten sind derzeit nicht verfügbar. Bitte Datenquellen prüfen.",
                      ).text}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <details className="dh-diag-details">
              <summary>Technische Details (Quellennamen, Fehlercodes, Hinweise)</summary>
              <div className="dh-diag-technical">
                <h4>Quellen</h4>
                {diagnosisSources.length === 0 ? (
                  <p>Keine Quelleninformationen verfügbar.</p>
                ) : (
                  <ul>
                    {diagnosisSources.map((source) => (
                      <li key={`raw-${source.role}|${source.name}`}>
                        {source.role}: {source.name} ·{" "}
                        {source.configured
                          ? source.ok
                            ? "OK"
                            : "nicht verfügbar"
                          : "nicht konfiguriert"}
                        {source.asOf
                          ? ` · Stand ${fmtDate(source.asOf, localeProfile)}`
                          : ""}
                        {source.message ? ` · ${source.message}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
                <h4>Datenlücken und Fehler</h4>
                {diagnosisGaps.length === 0 ? (
                  <p>Keine technischen Hinweise.</p>
                ) : (
                  <ul>
                    {diagnosisGaps.map((gap) => (
                      <li key={`raw-${gap.area}|${gap.code}|${gap.message}`}>
                        {gap.area} ({gap.code}): {gap.message}
                        {gap.symbols?.length
                          ? ` · ${gap.symbols.slice(0, 8).join(", ")}${gap.symbols.length > 8 ? " …" : ""}`
                          : ""}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
            <div className="dh-modal-actions">
              <Button
                type="button"
                className="primary"
                onClick={() => go("D20")}
              >
                Datenquellen prüfen
              </Button>
              <Button type="button" onClick={() => setMoreOpen(false)}>
                Schließen
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {expandedHeat && (
        <Modal title={`Sektor-Heatmap · ${heat.label} · ${heatWeightLabel}`} close={() => setExpandedHeat(false)}>
          <div className="dh-heat-modal">{renderHeatmap(true)}</div>
        </Modal>
      )}

      {eventsOpen && (
        <Modal title="Heute wichtig" close={() => setEventsOpen(false)}>
          {todayItems.length === 0 ? (
            eventsEmpty
          ) : (
            <ul className="dh-event-list dh-event-list-all">
              {todayItems.map((item) => (
                <li key={item.id}>
                  <span className={`dh-event-kind dh-event-${item.kind.toLowerCase()}`}>
                    {item.kind}
                  </span>
                  <span className="dh-event-text">
                    <button
                      type="button"
                      className="dh-event-title"
                      onClick={() => {
                        if (item.symbol) {
                          setEventsOpen(false);
                          openSymbol(item.symbol);
                        }
                      }}
                    >
                      {item.title}
                    </button>
                    <small>{item.detail}</small>
                  </span>
                  <time>{item.time ? fmtDate(item.time, localeProfile) : "—"}</time>
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}

      {earningsOpen && (
        <Modal title="Earnings" close={() => setEarningsOpen(false)}>
          <div className="dh-earnings-modal">
            <div className="dh-modal-toolbar">
              <span className="dh-tabs" role="tablist" aria-label="Earnings-Ansicht">
                <button
                  type="button"
                  {...tabProps("all-earnings", "today", earningsTab)}
                  className={earningsTab === "today" ? "dh-tab-active" : ""}
                  onClick={() => setEarningsTab("today")}
                >
                  Earnings heute
                </button>
                <button
                  type="button"
                  {...tabProps("all-earnings", "mine", earningsTab)}
                  className={earningsTab === "mine" ? "dh-tab-active" : ""}
                  onClick={() => setEarningsTab("mine")}
                >
                  Meine Earnings
                </button>
              </span>
              <span className="dh-foot-meta">{earningsFooter}</span>
            </div>
            <div {...panelProps("all-earnings", earningsTab)}>
            {activeEarningsEvents.length === 0 ? (
              earningsEmpty
            ) : (
              <ul className="dh-earnings-list dh-earnings-list-all">
                {activeEarningsEvents.map((event) => {
                  const secondary = earningsSecondary(event, p);
                  return (
                    <li
                      key={earningsKey(event)}
                    >
                      <span className="dh-earnings-date">
                        {earningsTab === "today" && event.time
                          ? fmtTime(event.time, localeProfile)
                          : earningsDay(event)}
                      </span>
                      <span className="dh-earnings-name">
                        {event.symbol ? (
                          <button
                            type="button"
                            className="dh-event-title"
                            data-return-key={earningsKey(event)}
                            onClick={() => {
                              setEarningsOpen(false);
                              openSymbol(event.symbol, undefined, {module: "earnings", key: earningsKey(event), expanded: true});
                            }}
                          >
                            {event.symbol}
                          </button>
                        ) : (
                          <span className="dh-sym">{earningsName(event)}</span>
                        )}
                        {secondary && <small title={secondary}>{secondary}</small>}
                      </span>
                      <span
                        className={`dh-earnings-session ${
                          event.status === "estimated" ? "dh-earnings-estimated" : ""
                        }`}
                        title={`${earningsStatusText(event)}${
                          earningsTab !== "today" && event.time
                            ? ` · ${fmtTime(event.time, localeProfile)}`
                            : ""
                        }`}
                      >
                        {earningsStatusText(event)}
                        {earningsTab !== "today" && event.time
                          ? ` · ${fmtTime(event.time, localeProfile)}`
                          : ""}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            </div>
          </div>
        </Modal>
      )}

      {newsOpen && (
        <Modal
          title={`Nachrichten · ${newsTab === "personal" ? "Für mich" : "Gesamtmarkt"}`}
          close={() => setNewsOpen(false)}
        >
          <div className="dh-news-modal">
            <div className="dh-modal-toolbar">
              <span className="dh-foot-meta">{newsFooter}</span>
            </div>
            {displayedNews.length === 0 ? (
              newsEmpty
            ) : (
              <ul className="dh-news-list dh-news-list-all">
                {displayedNews.map((item) => {
                  const tag =
                    newsTab === "personal"
                      ? item.relevance.portfolio
                        ? "Depot"
                        : item.relevance.watchlist
                          ? "Watchlist"
                          : null
                      : null;
                  return (
                    <li key={item.id}>
                      <time>
                        {item.publishedAt
                          ? fmtDate(item.publishedAt, localeProfile)
                          : "—"}
                      </time>
                      <div className="dh-news-text">
                        {item.url ? (
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {item.title}
                            <ExternalLink aria-hidden="true" />
                          </a>
                        ) : (
                          <span className="dh-news-title">{item.title}</span>
                        )}
                        <small>
                          {[
                            item.symbols.slice(0, 5).join(" · "),
                            item.source,
                            tag,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </Modal>
      )}

      {addOpen && (
        <Modal title="Symbol hinzufügen" close={() => setAddOpen(false)}>
          <SymbolSearchPanel
            p={p}
            onPick={(result) => {
              void addSymbol(result.symbol);
            }}
          />
          <p className="dh-modal-note">
            Die Watchlist wird lokal gespeichert (max. 100 Symbole je Liste).
          </p>
          {watchError && (
            <p className="dh-inline-error" role="alert">
              {watchError}
            </p>
          )}
          <div className="dh-modal-actions">
            <Button type="button" onClick={() => setAddOpen(false)}>
              Abbrechen
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function sentimentToneText(label: string): string {
  const lower = label.toLowerCase();
  if (lower.includes("positiv")) return "dh-up";
  if (lower.includes("negativ")) return "dh-down";
  return "dh-muted";
}

function PanelState({
  loading,
  error,
  onRetry,
  children,
}: {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  children: ReactNode;
}) {
  if (loading) return <Loading label="Daten werden geladen …" />;
  if (error)
    return (
      <div className="dh-panel-error">
        <ErrorNote message={error} onRetry={onRetry} />
      </div>
    );
  return <>{children}</>;
}

function formatExpiry(expiration: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiration);
  if (!match) return expiration;
  return `${match[3]}.${match[2]}.${match[1].slice(2)}`;
}

function formatPremium(
  value: number,
  currency: string | null | undefined,
  locale: string,
): string {
  if (currency && /^[A-Z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(value);
    } catch {
      // Fall through.
    }
  }
  return `${new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value)}${currency ? ` ${currency}` : ""}`;
}

function MoversCard({
  title,
  items,
  currency,
  profile,
  subtitle,
  loading,
  error,
  onRetry,
  source,
  onOpen,
}: {
  title: string;
  items: MarketCell[];
  currency: string;
  profile: Profile;
  subtitle: string;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  source?: string;
  onOpen: (cell: MarketCell) => void;
}) {
  return (
    <Card title={title} subtitle={subtitle} source={source}>
      <PanelState
        loading={loading}
        error={error ? friendlyError(error) : null}
        onRetry={onRetry}
      >
        {items.length === 0 ? (
          <Empty>Keine {title} unter den ausgewerteten Titeln.</Empty>
        ) : (
          <div className="dh-table-scroll">
            <table className="dh-table dh-movers-table"><caption className="dh-sr">{title} · heute</caption>
              <thead>
                <tr>
                  <th scope="col">Symbol</th>
                  <th scope="col">Unternehmen</th>
                  <th scope="col">Marktkap.</th>
                  <th scope="col">Kurs{currency ? ` · ${currency}` : ""}</th>
                  <th scope="col">Heute</th>
                </tr>
              </thead>
              <tbody>
                {items.map((cell) => (
                  <ChartRow key={cell.symbol} symbol={cell.symbol} onOpen={() => onOpen(cell)}>
                    <td className="dh-company" title={cell.name ?? cell.symbol}>
                      {cell.name ?? cell.symbol}
                    </td>
                    <td
                      className="dh-num dh-muted-cell"
                      title="Marktkapitalisierung wird von der aktuellen Quelle nicht geliefert"
                    >
                      —
                    </td>
                    <td className="dh-num">
                      {cell.price === null
                        ? "—"
                        : fmtNumber(cell.price, profile.locale, 2)}
                    </td>
                    <td
                      className={`dh-num ${toneClass(cell.dailyChangePercent)}`}
                    >
                      {fmtSignedPercent(cell.dailyChangePercent, profile.locale)}
                    </td>
                  </ChartRow>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelState>
    </Card>
  );
}
