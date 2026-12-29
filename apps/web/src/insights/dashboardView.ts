import type { WatchlistRow } from "./types";

// Quote responses can be partial or arrive out of order. Only profile edits move targets.
export function watchTargets(symbols: string[], quotes: WatchlistRow[] = []) {
  const rows = new Map(quotes.map((row) => [row.symbol, row]));
  return symbols.map((symbol) => ({ symbol, row: rows.get(symbol) }));
}
