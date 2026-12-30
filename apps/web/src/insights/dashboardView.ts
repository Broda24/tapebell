import type { IndexQuote, VenueSession, WatchlistRow } from "./types";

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
