import type { Gap, IndexQuote, MarketData, Sentiment, VenueSession, WatchlistRow } from "./types";

export const heatPeriods = {
  "1D": { label: "1 Tag", change: "Tagesveränderung", next: "1W" },
  "1W": { label: "1 Woche", change: "Wochenveränderung", next: "1M" },
  "1M": { label: "1 Monat", change: "Monatsveränderung", next: "1D" },
} as const satisfies Record<MarketData["period"], {
  label: string; change: string; next: MarketData["period"];
}>;

export function hasHeatVolume(volume: number | null): volume is number {
  return volume !== null && Number.isFinite(volume) && volume > 0;
}

export function heatVolumeWeights(cells: { volume: number | null }[]) {
  const logs = cells.map(({ volume }) => hasHeatVolume(volume) ? Math.log10(volume) : null);
  const minimum = logs.reduce<number>(
    (min, value) => value === null ? min : Math.min(min, value),
    Infinity,
  );
  return logs.map(value => {
    if (value === null) return 1;
    const spread = value - minimum;
    // Scale by orders of magnitude within each sector. Approach the upper
    // bound smoothly so large volumes still differ and small tiles stay legible.
    return 1 + (4 * spread) / (spread + 2);
  });
}

/** Never infer successful coverage from an empty array or from configuration alone. */
export function listCoverage(
  resource: { loading: boolean; error: string | null },
  source: { configured: boolean; ok: boolean } | undefined,
  gaps: Gap[],
  entries: unknown[] | undefined,
) {
  if (resource.error) return "error";
  if (resource.loading) return "loading";
  const successfulList = source?.configured && source.ok && Array.isArray(entries);
  if (successfulList || entries?.length)
    return successfulList && !gaps.length ? "covered" : "partial";
  if (gaps.some(gap => ["unavailable", "timeout", "invalid_response"].includes(gap.code)))
    return "error";
  if (source?.configured === false || gaps.some(gap => gap.code === "unconfigured"))
    return "unconfigured";
  if (source?.ok === false) return "error";
  if (gaps.length) return "partial";
  return "unknown";
}

export function refreshNote(state: ReturnType<typeof listCoverage>) {
  if (state === "loading") return " · Aktualisierung läuft";
  if (state === "error") return " · Aktualisierung fehlgeschlagen";
  if (state === "partial") return " · Abdeckung unvollständig";
  return "";
}

export function sentimentView(sentiment?: Sentiment) {
  if (!sentiment || sentiment.basis === "unavailable" || !Number.isFinite(sentiment.score))
    return null;
  const { indices, breadth, volatility } = sentiment.components;
  const watchlist = sentiment.basis === "watchlist";
  const basis = watchlist ? "Nur Watchlist-Kurse" : [
    indices.available && "Indizes",
    breadth.available && "Marktbreite",
    volatility.available && "Volatilität",
  ].filter(Boolean).join(", ");
  return {
    title: watchlist ? "Watchlist-Stimmung" : "Marktstimmung",
    value: sentiment.label.replace(/^(Marktstimmung|Stimmung meiner Liste):\s*/i, ""),
    basis,
  };
}

// Quote responses can be partial or arrive out of order. Only profile edits move targets.
export function watchTargets(symbols: string[], quotes: WatchlistRow[] = []) {
  const rows = new Map(quotes.map((row) => [row.symbol, row]));
  return symbols.map((symbol) => ({ symbol, row: rows.get(symbol) }));
}

export function watchSummary(targets: ReturnType<typeof watchTargets>) {
  const first = targets[0]?.row;
  const currency = first?.currency?.trim().toUpperCase();
  return {
    currency: currency && targets.every(({ row }) =>
      row?.currency?.trim().toUpperCase() === currency) ? currency : null,
    common: first?.source && first.time && targets.every(({ row }) =>
      row?.source === first.source && row.time === first.time &&
      row.feed === first.feed && row.delayed === first.delayed) ? first : null,
  };
}

const benchmarkEtfs = new Set(["SPY", "QQQ", "DIA", "IWM"]);

export function benchmarkInfo({ symbol, label, currency, assetClass }: IndexQuote) {
  const kind = assetClass?.trim().toUpperCase();
  const index = symbol.startsWith("^") || kind === "INDEX";
  const etf = !index && (kind === "ETF" || (!kind && benchmarkEtfs.has(symbol)));
  const suffix = ` (${symbol})`;
  const name = etf && label.endsWith(suffix) ? label.slice(0, -suffix.length) : label;
  const title = name === symbol ? symbol : `${symbol} · ${name}`;
  return {
    label: etf && !/\bETF\b/i.test(name) ? `${title} ETF` : title,
    unit: index ? "Punkte" : currency,
  };
}

export function tradingStatus(
  market: string,
  loading: boolean,
  ...sessions: (VenueSession | undefined)[]
) {
  const session = sessions
    .filter((item): item is VenueSession => Boolean(item?.source?.trim()))
    .sort((a, b) => b.asOf - a.asOf)[0];
  const venue = market === "USA" ? "US" : market;
  const headlines = {
    open: `${venue}-Handel geöffnet`,
    pre: "Vorbörse",
    post: "Nachbörse",
    closed: `${venue}-Handel geschlossen`,
  };
  if (!session || !Object.hasOwn(headlines, session.state)) {
    return {
      state: "unknown", headline: loading ? "Handelsstatus wird geladen" : "Status unbekannt",
      close: null, early: false, source: undefined,
    };
  }
  const showClose = (session.state === "open" || session.state === "pre") &&
    session.nextClose !== null && session.nextClose > session.asOf;
  return {
    state: session.state, headline: headlines[session.state],
    close: showClose ? session.nextClose : null, early: session.earlyClose, source: session.source,
  };
}
