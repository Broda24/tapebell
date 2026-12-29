import type { IndexQuote, WatchlistRow } from "./types";

// Quote responses can be partial or arrive out of order. Only profile edits move targets.
export function watchTargets(symbols: string[], quotes: WatchlistRow[] = []) {
  const rows = new Map(quotes.map((row) => [row.symbol, row]));
  return symbols.map((symbol) => ({ symbol, row: rows.get(symbol) }));
}

const benchmarkEtfs = new Set(["SPY", "QQQ", "DIA", "IWM"]);

export function benchmarkInfo({ symbol, label, currency }: IndexQuote) {
  const index = symbol.startsWith("^");
  const etf = benchmarkEtfs.has(symbol);
  const suffix = ` (${symbol})`;
  const name = etf && label.endsWith(suffix) ? label.slice(0, -suffix.length) : label;
  const title = name === symbol ? symbol : `${symbol} · ${name}`;
  return {
    label: etf ? `${title} ETF` : title,
    unit: index ? "Punkte" : currency,
  };
}
