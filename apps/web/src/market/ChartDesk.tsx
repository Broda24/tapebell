import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type { Profile, Screen } from "@tapebell/contracts";
import { Button, Tool } from "@tapebell/ui";
import { api, type SimulationContext } from "../feature";
import { getMeta, getQuote, marketRequest, saveInstrument } from "./client";
import { assetLabel } from "./components";
import { chartFeedLabel } from "./handoff";
import { searchResultProvider } from "../symbolSearch";
import type {
  InstrumentMeta,
  Quote,
  SearchResult,
  Series,
} from "./types";
import {
  addSymbolToActive,
  buildWatchlistProfile,
  readWatchlists,
  withActiveSymbols,
  type BuildResult,
} from "./watchlists";
import {
  fin,
  loadQuote,
  type AccountSettings,
  type AccountSnapshot,
  type OrderView,
} from "../finance/api";
import { useLoad } from "../finance/hooks";
import {
  fmtDateTime,
  fmtMoney,
  fmtPrice as fmtFinPrice,
  fmtQty,
  fmtSignedMoney,
  orderStateLabels,
  orderTypeLabels,
  sideLabels,
} from "../finance/format";
import { fmtDate, fmtNumber, fmtPrice, fmtSignedPercent } from "../insights/format";
import { Sparkline } from "../insights/charts";
import type { DashboardData, WatchlistRow } from "../insights/types";
import type { TickerFeedState } from "./status";

export type SearchIntent = "open" | "add";

function commitResult(
  result: BuildResult,
  commit: (profile: Profile) => Promise<boolean>,
  showNotice: (message: string) => void,
  success: string,
) {
  if (!result.ok) {
    showNotice(result.error);
    return false;
  }
  void commit(result.profile).then((ok) => {
    if (ok) showNotice(success);
    else showNotice("Lokales Speichern fehlgeschlagen.");
  });
  return true;
}

export function ChartSidebar({
  p,
  selected,
  onOpenSymbol,
  onOpenSearch,
  onManage,
  commit,
  go,
  showNotice,
  feed,
}: {
  p: Profile;
  selected: string;
  onOpenSymbol: (symbol: string) => void;
  onOpenSearch: (intent: SearchIntent) => void;
  onManage: () => void;
  commit: (profile: Profile) => Promise<boolean>;
  go: (page: Screen, symbol?: string, simulation?: SimulationContext) => void;
  showNotice: (message: string) => void;
  feed: TickerFeedState | undefined;
}) {
  const state = readWatchlists(p);
  const { lists, active } = state;
  const activeSymbols = p.watchlist;
  const [rows, setRows] = useState<WatchlistRow[]>([]);
  const [quotesError, setQuotesError] = useState<string | null>(null);
  const [quotesLoading, setQuotesLoading] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const symbolsKey = p.watchlist.join(",");

  useEffect(() => {
    if (!symbolsKey) {
      setRows([]);
      setQuotesError(null);
      setQuotesLoading(false);
      return;
    }
    const controller = new AbortController();
    setQuotesLoading(true);
    setQuotesError(null);
    const query = new URLSearchParams({
      symbols: symbolsKey,
      market: p.market,
      zone: p.zone,
    });
    api<DashboardData>(`insights/dashboard?${query.toString()}`, undefined, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setRows(data.watchlist ?? []);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setRows([]);
        setQuotesError(
          error instanceof Error ? error.message : "Kurse nicht verfügbar.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setQuotesLoading(false);
      });
    return () => controller.abort();
  }, [symbolsKey, p.market, p.zone, reloadTick]);

  const bySymbol = useMemo(
    () => new Map(rows.map((row) => [row.symbol.toUpperCase(), row])),
    [rows],
  );

  function switchList(name: string) {
    if (name === active) return;
    const current = lists.map((list) => ({
      name: list.name,
      symbols: list.name === active ? [...p.watchlist] : [...list.symbols],
    }));
    commitResult(
      buildWatchlistProfile(p, current, name),
      commit,
      showNotice,
      `Watchlist „${name}“ ist jetzt aktiv.`,
    );
  }

  function removeSymbol(symbol: string) {
    if (!window.confirm(`${symbol} aus „${active}“ entfernen?`)) return;
    commitResult(
      withActiveSymbols(
        p,
        p.watchlist.filter((item) => item !== symbol),
      ),
      commit,
      showNotice,
      `${symbol} aus „${active}“ entfernt.`,
    );
  }

  return (
    <div className="market-watch-pane">
      <div className="market-watchlist-head">
        <label className="market-watchlist-select">
          <span className="market-watchlist-title">Watchlist</span>
          <select
            aria-label="Watchlist wählen"
            value={active}
            onChange={(event) => switchList(event.target.value)}
          >
            {lists.map((list) => (
              <option key={list.name} value={list.name}>
                {list.name} ({list.name === active ? p.watchlist.length : list.symbols.length})
              </option>
            ))}
          </select>
        </label>
        <div className="market-watchlist-actions">
          <Tool
            label="Symbol hinzufügen"
            onClick={() => onOpenSearch("add")}
          >
            <Plus />
          </Tool>
          <Tool
            label="Watchlisten verwalten"
            onClick={onManage}
          >
            <span aria-hidden="true">⋯</span>
          </Tool>
        </div>
      </div>

      <div className="market-watchlist-table-wrap">
        <table className="market-watch-table">
          <thead>
            <tr>
              <th>Symbol</th>
              <th>Trend</th>
              <th>Letzter</th>
              <th>Änd. %</th>
            </tr>
          </thead>
          <tbody>
            {activeSymbols.map((symbol) => {
              const row = bySymbol.get(symbol.toUpperCase());
              const change = row?.changePercent ?? null;
              const tone = change === null ? "" : change > 0 ? "up" : change < 0 ? "down" : "";
              return (
                <tr
                  key={symbol}
                  className={selected === symbol ? "market-watch-row-selected" : ""}
                  onClick={() => onOpenSymbol(symbol)}
                >
                  <td>
                    <button
                      type="button"
                      className="market-watch-symbol-link"
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenSymbol(symbol);
                      }}
                    >
                      <span className="market-watch-avatar" aria-hidden="true">
                        {symbol.slice(0, 2)}
                      </span>
                      <strong>{symbol}</strong>
                    </button>
                  </td>
                  <td className={`market-watch-trend ${tone}`}>
                    {row?.sparkline?.length ? (
                      <Sparkline
                        values={row.sparkline}
                        width={62}
                        height={20}
                        label={`${symbol} Kursverlauf`}
                      />
                    ) : (
                      <span className="market-muted">—</span>
                    )}
                  </td>
                  <td className="market-watch-num">
                    {fmtNumber(row?.price ?? null, p.locale, 2)}
                  </td>
                  <td className={`market-watch-num ${tone}`}>
                    {fmtSignedPercent(change, p.locale)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {activeSymbols.length === 0 && (
          <div className="market-watch-empty">
            <strong>Deine Watchlist ist leer.</strong>
            <p>Füge ein Symbol hinzu, um Kurse und Chartauswahl zu sehen.</p>
            <Button onClick={() => onOpenSearch("add")}>
              <Plus /> Symbol hinzufügen
            </Button>
          </div>
        )}
        {quotesLoading && activeSymbols.length > 0 && !rows.length && (
          <p className="market-watch-note" role="status">
            Kurse werden geladen …
          </p>
        )}
        {quotesError && activeSymbols.length > 0 && (
          <p className="market-watch-note market-error" role="alert">
            {quotesError}{" "}
            <button
              type="button"
              className="market-inline-link"
              onClick={() => setReloadTick((value) => value + 1)}
            >
              Erneut laden
            </button>
          </p>
        )}
      </div>

      <InstrumentDetail
        key={selected}
        p={p}
        symbol={selected}
        row={bySymbol.get(selected.toUpperCase())}
        inWatchlist={p.watchlist.includes(selected)}
        onOpenSymbol={onOpenSymbol}
        onAdd={() => {
          commitResult(
            addSymbolToActive(p, selected),
            commit,
            showNotice,
            `${selected} zur Watchlist hinzugefügt.`,
          );
        }}
        onRemove={() => removeSymbol(selected)}
        go={go}
        feed={feed}
      />
    </div>
  );
}

function InstrumentDetail({
  p,
  symbol,
  row,
  inWatchlist,
  onAdd,
  onRemove,
  onOpenSymbol,
  go,
  feed,
}: {
  p: Profile;
  symbol: string;
  row: WatchlistRow | undefined;
  inWatchlist: boolean;
  onAdd: () => void;
  onRemove: () => void;
  onOpenSymbol: (symbol: string) => void;
  go: (page: Screen, symbol?: string, simulation?: SimulationContext) => void;
  feed: TickerFeedState | undefined;
}) {
  const [meta, setMeta] = useState<InstrumentMeta | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [daily, setDaily] = useState<Series | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!symbol) {
      setMeta(null);
      setQuote(null);
      setDaily(null);
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setMeta(null);
    setQuote(null);
    setDaily(null);
    setError(null);
    setLoading(true);
    const params = new URLSearchParams({
      symbol: symbol.trim().toUpperCase(),
      interval: "D",
      limit: "2",
    });
    void Promise.allSettled([
      getMeta(symbol, undefined, controller.signal),
      getQuote(symbol, controller.signal),
      marketRequest<Series>(
        `market/bars?${params.toString()}`,
        undefined,
        controller.signal,
      ),
    ]).then(([metaResult, quoteResult, dailyResult]) => {
      if (controller.signal.aborted) return;
      setMeta(metaResult.status === "fulfilled" ? metaResult.value : null);
      setQuote(quoteResult.status === "fulfilled" ? quoteResult.value : null);
      setDaily(
        dailyResult.status === "fulfilled" && dailyResult.value.bars.length > 0
          ? dailyResult.value
          : null,
      );
      if (
        metaResult.status === "rejected" &&
        quoteResult.status === "rejected" &&
        dailyResult.status === "rejected"
      ) {
        setError("Instrumentdaten nicht verfügbar.");
      }
      setLoading(false);
    });
    return () => {
      controller.abort();
    };
  }, [symbol]);

  if (!symbol) {
    return (
      <div className="market-instrument">
        <div className="market-instrument-empty">
          <strong>Kein Instrument gewählt.</strong>
          <p>Wähle ein Symbol aus der Watchlist oder suche ein Instrument.</p>
        </div>
      </div>
    );
  }

  const lastBar = daily?.bars[daily.bars.length - 1] ?? null;
  const previousBar =
    daily && daily.bars.length > 1 ? daily.bars[daily.bars.length - 2] : null;
  const pricedRow = row?.price != null ? row : null;
  const source = quote ?? pricedRow ?? daily;
  const price = quote?.price ?? pricedRow?.price ?? lastBar?.close ?? null;
  const currency = source?.currency ?? meta?.currency ?? null;
  const derivedChange =
    lastBar && previousBar && previousBar.close > 0
      ? lastBar.close - previousBar.close
      : null;
  const derivedChangePercent =
    derivedChange !== null && previousBar && previousBar.close > 0
      ? (derivedChange / previousBar.close) * 100
      : null;
  const closeEnough = (a: number | null | undefined, b: number | null | undefined) =>
    a !== null &&
    a !== undefined &&
    b !== null &&
    b !== undefined &&
    Number.isFinite(a) &&
    Number.isFinite(b) &&
    Math.abs(a - b) <= Math.max(1e-6, Math.max(Math.abs(a), Math.abs(b)) * 1e-6);
  const sameCurrency = (a: string | null | undefined, b: string | null | undefined) => {
    if (a && b) return a.toUpperCase() === b.toUpperCase();
    return !a && !b;
  };
  const quoteChange =
    quote?.previousClose !== null &&
    quote?.previousClose !== undefined &&
    quote.previousClose > 0
      ? quote.price - quote.previousClose
      : null;
  const quoteChangePercent =
    quoteChange !== null && quote?.previousClose
      ? (quoteChange / quote.previousClose) * 100
      : null;
  const matchingRow = pricedRow && (!quote ||
    (closeEnough(pricedRow.price, quote.price) &&
      sameCurrency(pricedRow.currency, quote.currency)));
  const matchingBar = lastBar && closeEnough(price, lastBar.close) &&
    sameCurrency(currency, daily?.currency);
  const change = matchingRow
    ? pricedRow.change
    : matchingBar
      ? derivedChange
      : quoteChange;
  const changePercent = matchingRow
    ? pricedRow.changePercent
    : matchingBar
      ? derivedChangePercent
      : quoteChangePercent;
  const displayName = meta?.name ?? symbol;
  const exchange = meta?.exchange ?? null;
  const assetClass = meta?.assetClass ?? null;
  const tone =
    changePercent === null
      ? ""
      : changePercent > 0
        ? "up"
        : changePercent < 0
          ? "down"
          : "";
  const priceTime = quote?.time ?? (pricedRow ? pricedRow.time : lastBar?.time) ?? null;
  const feedLabel = source?.feed ?? feed?.feed ?? meta?.feed ?? null;
  const delayed = source?.delayed ?? feed?.delayed ?? meta?.delayed ?? null;
  // The quote endpoint may return null or stale sides; never present a missing,
  // crossed or implausibly wide bid/ask as if it were a tradeable quote.
  const book = quote?.book ?? null;
  const rawBid = quote?.bid ?? book?.rawBid ?? null;
  const rawAsk = quote?.ask ?? book?.rawAsk ?? null;
  const validSide = (value: number | null | undefined): value is number =>
    typeof value === "number" && Number.isFinite(value) && value > 0;
  let bidAskText = "—";
  let bidAskWarning: string | null = null;
  if (quote) {
    if (book?.issue) {
      bidAskText = "nicht verfügbar";
      bidAskWarning =
        book.issue === "missing"
          ? "Geld- oder Briefkurs fehlt."
          : book.issue === "crossed"
            ? "Geld- und Briefkurs sind gekreuzt."
            : `Spread unplausibel breit${
                typeof book.spreadPercent === "number"
                  ? ` (${book.spreadPercent.toFixed(1)} %)`
                  : ""
              }.`;
    } else if (!validSide(rawBid) || !validSide(rawAsk)) {
      bidAskText = "nicht verfügbar";
      bidAskWarning = "Geld- oder Briefkurs fehlt.";
    } else if (rawAsk < rawBid) {
      bidAskText = "nicht verfügbar";
      bidAskWarning = "Geld- und Briefkurs sind gekreuzt.";
    } else {
      const mid = (rawBid + rawAsk) / 2;
      const spreadPct =
        typeof book?.spreadPercent === "number" && Number.isFinite(book.spreadPercent)
          ? book.spreadPercent
          : mid > 0
            ? ((rawAsk - rawBid) / mid) * 100
            : Infinity;
      if (!Number.isFinite(spreadPct) || spreadPct > 5) {
        bidAskText = "nicht verfügbar";
        bidAskWarning = `Spread unplausibel breit (${spreadPct.toFixed(1)} %).`;
      } else {
        bidAskText = `${fmtPrice(rawBid, quote.currency, p.locale)} / ${fmtPrice(rawAsk, quote.currency, p.locale)}`;
      }
    }
  }

  return (
    <div className="market-instrument">
      <div className="market-instrument-head">
        <span className="market-watch-avatar market-watch-avatar-large" aria-hidden="true">
          {symbol.slice(0, 2)}
        </span>
        <div>
          <strong>{displayName}</strong>
          <small>
            {symbol}
            {exchange ? ` · ${exchange}` : ""}
            {assetClass ? ` · ${assetLabel(assetClass)}` : ""}
          </small>
        </div>
        <Button
          className="market-icon-only"
          aria-label="Im Chart anzeigen"
          title="Im Chart anzeigen"
          onClick={() => onOpenSymbol(symbol)}
        >
          <ArrowRight />
        </Button>
      </div>

      {loading && !meta && !quote && !lastBar && (
        <p className="market-muted market-small" role="status">
          Instrumentdaten werden geladen …
        </p>
      )}
      {error && (
        <p className="market-error market-small" role="alert">
          {error}
        </p>
      )}

      <div className="market-instrument-price">
        <strong>{fmtPrice(price, currency, p.locale)}</strong>
        {(change !== null || changePercent !== null) && (
          <span className={tone}>
            {change !== null ? `${change > 0 ? "+" : change < 0 ? "−" : ""}${fmtNumber(Math.abs(change), p.locale, 2)}` : ""}
            {change !== null && changePercent !== null ? " " : ""}
            {changePercent !== null ? `(${fmtSignedPercent(changePercent, p.locale)})` : ""}
          </span>
        )}
      </div>

      <dl className="market-instrument-facts">
        <div>
          <dt>Geld / Brief</dt>
          <dd
            className={bidAskWarning ? "market-quote-warn" : undefined}
            title={bidAskWarning ?? bidAskText}
          >
            {bidAskText}
            {bidAskWarning && (
              <span className="market-quote-warning">{bidAskWarning}</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Quelle</dt>
          <dd>{feedLabel ?? "—"}</dd>
        </div>
        <div>
          <dt>Stand</dt>
          <dd>
            {priceTime
              ? fmtDate(priceTime, { locale: p.locale, zone: p.zone, clock24: p.clock24 })
              : "—"}
          </dd>
        </div>
        <div>
          <dt>Verzögerung</dt>
          <dd>
            {delayed === null
              ? "—"
              : delayed
                ? "verzögert"
                : "nicht verzögert"}
          </dd>
        </div>
      </dl>

      <div className="market-instrument-actions">
        <Button className="primary" onClick={() => go("D11", symbol)}>
          Order prüfen
        </Button>
        {inWatchlist ? (
          <Button className="danger-quiet" onClick={onRemove}>
            <Trash2 /> Entfernen
          </Button>
        ) : (
          <Button onClick={onAdd}>
            <Plus /> Zur Watchlist
          </Button>
        )}
      </div>
    </div>
  );
}

export async function addSearchResultToWatchlist(
  p: Profile,
  result: SearchResult,
  commit: (profile: Profile) => Promise<boolean>,
  showNotice: (message: string) => void,
): Promise<boolean> {
  const clean = result.symbol.trim().toUpperCase();
  if (!p.watchlist.includes(clean)) {
    const built = addSymbolToActive(p, clean);
    if (!built.ok) {
      showNotice(built.error);
      return false;
    }
    const ok = await commit(built.profile);
    if (!ok) {
      showNotice("Lokales Speichern der Watchlist fehlgeschlagen.");
      return false;
    }
    await saveInstrument({
      symbol: clean,
      name: result.name,
      exchange: result.exchange,
      currency: result.currency,
      assetClass: result.assetClass,
      provider: searchResultProvider(result),
      providerSymbol: clean,
      source: "search",
    }).catch(() => undefined);
  }
  return true;
}

type TradeTab = "positions" | "orders" | "fills" | "journal" | "tester";

export function TradingPanel({
  p,
  onOpenSymbol,
  go,
  reloadKey,
}: {
  p: Profile;
  onOpenSymbol: (symbol: string) => void;
  go: (page: Screen, symbol?: string, simulation?: SimulationContext) => void;
  reloadKey?: number;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [tab, setTab] = useState<TradeTab>("positions");
  const [accountId, setAccountId] = useState("");
  const [snapshot, setSnapshot] = useState<AccountSnapshot | null>(null);
  const [snapshotTick, setSnapshotTick] = useState(0);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [busyOrder, setBusyOrder] = useState("");
  const [actionError, setActionError] = useState("");

  const accountsState = useLoad(
    (signal) =>
      fin<{ accounts: AccountSettings[] }>("paper/accounts", undefined, signal),
    [],
  );
  const accounts = accountsState.data?.accounts ?? [];

  useEffect(() => {
    if (!accounts.length) {
      setAccountId("");
      return;
    }
    const current = accounts.find((item) => item.id === accountId);
    if (current) return;
    const preferred = accounts.find((item) => item.mode === "paper") ?? accounts[0];
    setAccountId(preferred?.id ?? "");
  }, [accounts, accountId]);

  useEffect(() => {
    if (!accountId) {
      setSnapshot(null);
      setSnapshotError(null);
      return;
    }
    const controller = new AbortController();
    setSnapshotLoading(true);
    setSnapshotError(null);
    fin<AccountSnapshot>(
      `paper/accounts/${encodeURIComponent(accountId)}`,
      undefined,
      controller.signal,
    )
      .then((data) => {
        if (controller.signal.aborted) return;
        setSnapshot(data);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setSnapshot(null);
        setSnapshotError(
          error instanceof Error ? error.message : "Kontodaten nicht verfügbar.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setSnapshotLoading(false);
      });
    return () => controller.abort();
  }, [accountId, snapshotTick, reloadKey]);

  const positionSymbols = useMemo(
    () => snapshot?.positions.map((item) => item.symbol) ?? [],
    [snapshot],
  );
  const symbolsKey = positionSymbols.join(",");
  useEffect(() => {
    if (!positionSymbols.length) {
      setQuotes({});
      return;
    }
    let active = true;
    void Promise.allSettled(
      positionSymbols.map((symbol) => loadQuote(symbol)),
    ).then((results) => {
      if (!active) return;
      const next: Record<string, Quote> = {};
      results.forEach((result, index) => {
        if (result.status === "fulfilled") {
          next[positionSymbols[index]!.toUpperCase()] = result.value;
        }
      });
      setQuotes(next);
    });
    return () => {
      active = false;
    };
  }, [symbolsKey]);

  const currency = snapshot?.account.currency ?? "USD";
  const openOrders = useMemo(
    () =>
      (snapshot?.orders ?? []).filter(
        (order) => order.state === "open" || order.state === "partial",
      ),
    [snapshot],
  );
  const closedOrders = useMemo(
    () =>
      (snapshot?.orders ?? []).filter(
        (order) => order.state !== "open" && order.state !== "partial",
      ),
    [snapshot],
  );
  const fills = snapshot?.fills ?? [];

  const positionRows = useMemo(() => {
    if (!snapshot)
      return { rows: [], totalValue: null, totalPnl: null } as {
        rows: {
          position: AccountSnapshot["positions"][number];
          price: number | null;
          marketValue: number | null;
          pnl: number | null;
          pnlPct: number | null;
          bracket: OrderView["bracket"] | undefined;
        }[];
        totalValue: number | null;
        totalPnl: number | null;
      };
    let totalValue: number | null = snapshot.account ? Number(snapshot.cash) : null;
    let totalPnl = 0;
    let pnlComplete = true;
    let valueComplete = true;
    const rows = snapshot.positions.map((position) => {
      const quantity = Number(position.quantity);
      const avgCost = Number(position.avgCost);
      const quote = quotes[position.symbol.toUpperCase()];
      const price = quote?.price ?? null;
      const marketValue = price !== null && Number.isFinite(quantity) ? price * quantity : null;
      const pnl =
        price !== null && Number.isFinite(quantity) && Number.isFinite(avgCost)
          ? (price - avgCost) * quantity
          : null;
      const pnlPct =
        price !== null && Number.isFinite(avgCost) && avgCost > 0
          ? ((price - avgCost) / avgCost) * 100
          : null;
      if (marketValue === null) valueComplete = false;
      else if (totalValue !== null) totalValue += marketValue;
      if (pnl === null) pnlComplete = false;
      else totalPnl += pnl;
      const bracket = snapshot.orders.find(
        (order) =>
          order.symbol === position.symbol &&
          order.bracket &&
          (order.leg === "entry" || order.parentId !== null),
      )?.bracket;
      return {
        position,
        price,
        marketValue,
        pnl,
        pnlPct,
        bracket,
      };
    });
    return {
      rows,
      totalValue: valueComplete && totalValue !== null ? totalValue : null,
      totalPnl: pnlComplete && rows.length > 0 ? totalPnl : null,
    };
  }, [snapshot, quotes]);

  async function cancelOrder(order: OrderView) {
    if (
      !window.confirm(
        `Order ${order.symbol} (${orderStateLabels[order.state]}) stornieren?`,
      )
    ) {
      return;
    }
    setBusyOrder(order.id);
    setActionError("");
    try {
      const result = await fin<{
        snapshot: AccountSnapshot;
        cancelledChildren?: number;
      }>(`paper/orders/${encodeURIComponent(order.id)}/cancel`, { accountId });
      setSnapshot(result.snapshot);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Stornierung fehlgeschlagen.",
      );
    } finally {
      setBusyOrder("");
    }
  }

  const tabs: { id: TradeTab; label: string; count?: number }[] = [
    { id: "positions", label: "Positionen", count: snapshot?.positions.length ?? 0 },
    { id: "orders", label: "Orders", count: openOrders.length },
    { id: "fills", label: "Ausführungen", count: fills.length },
    { id: "journal", label: "Journal", count: closedOrders.length },
    { id: "tester", label: "Strategietester" },
  ];

  const hasAccount = Boolean(accountId);
  const noAccount =
    !hasAccount && !accountsState.loading && !accountsState.error;

  return (
    <section
      className={[
        "market-trade-panel",
        collapsed ? "collapsed" : "",
        noAccount ? "no-account" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label="Handel"
    >
      <header className="market-trade-head">
        <div className="market-trade-tabs" role="tablist" aria-label="Handelspanel">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={tab === item.id ? "market-trade-tab active" : "market-trade-tab"}
              onClick={() => {
                setTab(item.id);
                setCollapsed(false);
              }}
            >
              {item.label}
              {item.count !== undefined && <span>{item.count}</span>}
            </button>
          ))}
        </div>
        {!collapsed && (
          <div className="market-trade-summary">
            {hasAccount ? (
              <>
                <span>
                  Kontowert{" "}
                  <strong>
                    {positionRows.totalValue !== null
                      ? fmtMoney(positionRows.totalValue, currency, p.locale, p.privacy)
                      : "—"}
                  </strong>
                </span>
                <span>
                  Offene P&amp;L{" "}
                  <strong
                    className={
                      positionRows.totalPnl === null
                        ? ""
                        : positionRows.totalPnl > 0
                          ? "up"
                          : positionRows.totalPnl < 0
                            ? "down"
                            : ""
                    }
                  >
                    {positionRows.totalPnl !== null
                      ? fmtSignedMoney(positionRows.totalPnl, currency, p.locale, p.privacy)
                      : "—"}
                  </strong>
                </span>
                <Tool
                  label="Kontodaten neu laden"
                  onClick={() => setSnapshotTick((value) => value + 1)}
                >
                  <RefreshCw />
                </Tool>
              </>
            ) : (
              <span className="market-muted market-small">Kein Paper-Konto</span>
            )}
          </div>
        )}
        <div className="market-trade-head-actions">
          {hasAccount && (
            <select
              aria-label="Konto wählen"
              className="market-trade-account"
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
            >
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name} · {account.mode === "replay" ? "Replay" : "Paper"}
                </option>
              ))}
            </select>
          )}
          <Tool
            label={collapsed ? "Handelspanel ausklappen" : "Handelspanel einklappen"}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? <ChevronUp /> : <ChevronDown />}
          </Tool>
        </div>
      </header>

      {!collapsed && (
        <div className="market-trade-body" role="tabpanel">
          {noAccount && (
            <div className="market-trade-empty market-trade-empty-inline">
              <span>
                <strong>Kein Paper-Konto.</strong>{" "}
                <span className="market-muted">
                  Paper-Konto anlegen oder Order prüfen.
                </span>
              </span>
              <div className="market-row">
                <Button className="primary" onClick={() => go("D10")}>
                  Paper-Konto anlegen
                </Button>
                <Button onClick={() => go("D11")}>Orderprüfung</Button>
                <Button onClick={() => go("D14")}>Handel</Button>
              </div>
            </div>
          )}
          {accountsState.loading && !accounts.length && (
            <p className="market-trade-note" role="status">
              Konten werden geladen …
            </p>
          )}
          {accountsState.error && !accounts.length && (
            <p className="market-trade-note market-error" role="alert">
              {accountsState.error}{" "}
              <button
                type="button"
                className="market-inline-link"
                onClick={accountsState.reload}
              >
                Erneut laden
              </button>
            </p>
          )}
          {hasAccount && snapshotLoading && !snapshot && (
            <p className="market-trade-note" role="status">
              Kontodaten werden geladen …
            </p>
          )}
          {hasAccount && snapshotError && !snapshot && (
            <p className="market-trade-note market-error" role="alert">
              {snapshotError}{" "}
              <button
                type="button"
                className="market-inline-link"
                onClick={() => setSnapshotTick((value) => value + 1)}
              >
                Erneut laden
              </button>
            </p>
          )}
          {actionError && (
            <p className="market-trade-note market-error" role="alert">
              {actionError}
            </p>
          )}
          {snapshot && tab === "positions" && (
            <div className="market-trade-table-wrap">
              {positionRows.rows.length === 0 ? (
                <div className="market-trade-empty compact">
                  <span>Keine offenen Positionen.</span>
                  <Button onClick={() => go("D11")}>Order prüfen</Button>
                  <Button onClick={() => go("D14")}>Handel</Button>
                </div>
              ) : (
                <table className="market-trade-table">
                  <thead>
                    <tr>
                      <th>Instrument</th>
                      <th>Seite</th>
                      <th>Menge</th>
                      <th>Einstieg</th>
                      <th>Letzter</th>
                      <th>Marktwert</th>
                      <th>Offene P&amp;L</th>
                      <th>P&amp;L %</th>
                      <th>Stop Loss</th>
                      <th>Take Profit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {positionRows.rows.map(({ position, price, marketValue, pnl, pnlPct, bracket }) => (
                      <tr key={position.symbol}>
                        <td>
                          <button
                            type="button"
                            className="market-inline-link strong"
                            onClick={() => onOpenSymbol(position.symbol)}
                          >
                            {position.symbol}
                          </button>
                        </td>
                        <td>Long</td>
                        <td>{fmtQty(position.quantity, p.locale, p.privacy)}</td>
                        <td>{fmtFinPrice(position.avgCost, p.locale)}</td>
                        <td>{price !== null ? fmtFinPrice(price, p.locale) : "—"}</td>
                        <td>
                          {marketValue !== null
                            ? fmtMoney(marketValue, currency, p.locale, p.privacy)
                            : "—"}
                        </td>
                        <td className={pnl === null ? "" : pnl > 0 ? "up" : pnl < 0 ? "down" : ""}>
                          {pnl !== null
                            ? fmtSignedMoney(pnl, currency, p.locale, p.privacy)
                            : "—"}
                        </td>
                        <td className={pnlPct === null ? "" : pnlPct > 0 ? "up" : pnlPct < 0 ? "down" : ""}>
                          {pnlPct !== null ? fmtSignedPercent(pnlPct, p.locale) : "—"}
                        </td>
                        <td>{bracket ? fmtFinPrice(bracket.stopLoss, p.locale) : "—"}</td>
                        <td>{bracket ? fmtFinPrice(bracket.takeProfit, p.locale) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
          {snapshot && tab === "orders" && (
            <div className="market-trade-table-wrap">
              {openOrders.length === 0 ? (
                <div className="market-trade-empty compact">
                  <span>Keine offenen Orders.</span>
                  <Button onClick={() => go("D11")}>Order prüfen</Button>
                </div>
              ) : (
                <table className="market-trade-table">
                  <thead>
                    <tr>
                      <th>Symbol</th>
                      <th>Seite</th>
                      <th>Typ</th>
                      <th>Menge</th>
                      <th>Ausgeführt</th>
                      <th>Preis</th>
                      <th>Status</th>
                      <th>Erstellt</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {openOrders.map((order) => (
                      <tr key={order.id}>
                        <td>
                          <button
                            type="button"
                            className="market-inline-link strong"
                            onClick={() => onOpenSymbol(order.symbol)}
                          >
                            {order.symbol}
                          </button>
                        </td>
                        <td>{sideLabels[order.side]}</td>
                        <td>{orderTypeLabels[order.type]}</td>
                        <td>{fmtQty(order.quantity, p.locale, p.privacy)}</td>
                        <td>{fmtQty(order.filledQty, p.locale, p.privacy)}</td>
                        <td>
                          {order.limitPrice
                            ? fmtFinPrice(order.limitPrice, p.locale)
                            : order.stopPrice
                              ? fmtFinPrice(order.stopPrice, p.locale)
                              : order.quotePrice
                                ? fmtFinPrice(order.quotePrice, p.locale)
                                : "—"}
                        </td>
                        <td>{orderStateLabels[order.state]}</td>
                        <td>{fmtDateTime(order.createdAt * 1000, p.locale, p.zone)}</td>
                        <td>
                          <Button
                            className="fin-small-btn"
                            disabled={busyOrder === order.id}
                            onClick={() => void cancelOrder(order)}
                          >
                            {busyOrder === order.id ? "…" : "Stornieren"}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
          {snapshot && tab === "fills" && (
            <div className="market-trade-table-wrap">
              {fills.length === 0 ? (
                <div className="market-trade-empty compact">
                  <span>Noch keine Ausführungen.</span>
                  <Button onClick={() => go("D14")}>Handel öffnen</Button>
                </div>
              ) : (
                <table className="market-trade-table">
                  <thead>
                    <tr>
                      <th>Zeit</th>
                      <th>Symbol</th>
                      <th>Seite</th>
                      <th>Typ</th>
                      <th>Menge</th>
                      <th>Preis</th>
                      <th>Gebühr</th>
                      <th>Bruttowert</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fills.slice(0, 100).map((fill) => (
                      <tr key={`${fill.orderId}:${fill.id}`}>
                        <td>{fmtDateTime(fill.filledAt * 1000, p.locale, p.zone)}</td>
                        <td>{fill.symbol}</td>
                        <td>{sideLabels[fill.side]}</td>
                        <td>{orderTypeLabels[fill.type]}</td>
                        <td>{fmtQty(fill.quantity, p.locale, p.privacy)}</td>
                        <td>{fmtFinPrice(fill.price, p.locale)}</td>
                        <td>{fmtMoney(fill.fee, currency, p.locale, p.privacy)}</td>
                        <td>{fmtMoney(fill.amount, currency, p.locale, p.privacy)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
          {snapshot && tab === "journal" && (
            <div className="market-trade-table-wrap">
              {closedOrders.length === 0 ? (
                <div className="market-trade-empty compact">
                  <span>Noch keine abgeschlossenen Orders.</span>
                  <Button onClick={() => go("D10")}>Orders öffnen</Button>
                </div>
              ) : (
                <table className="market-trade-table">
                  <thead>
                    <tr>
                      <th>Symbol</th>
                      <th>Seite</th>
                      <th>Typ</th>
                      <th>Menge</th>
                      <th>Status</th>
                      <th>Grund</th>
                      <th>Erstellt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {closedOrders.slice().reverse().map((order) => (
                      <tr key={order.id}>
                        <td>{order.symbol}</td>
                        <td>{sideLabels[order.side]}</td>
                        <td>{orderTypeLabels[order.type]}</td>
                        <td>{fmtQty(order.quantity, p.locale, p.privacy)}</td>
                        <td>{orderStateLabels[order.state]}</td>
                        <td>{order.reason ?? "—"}</td>
                        <td>{fmtDateTime(order.createdAt * 1000, p.locale, p.zone)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
          {tab === "tester" && (
            <div className="market-trade-empty">
              <strong>Strategietester</strong>
              <p>
                Eigene Pine-Strategien mit historischen Daten prüfen und
                Berichte vergleichen.
              </p>
              <Button className="primary" onClick={() => go("D28")}>
                Backtests öffnen
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function sideStatusLabel(
  feed: TickerFeedState | undefined,
  p: Profile,
): { dot: string; text: string; title: string } {
  if (!feed || feed.state === "idle") {
    return { dot: "idle", text: "Kein Feed aktiv", title: "Keine Datenverbindung aktiv" };
  }
  if (feed.state === "loading") {
    return { dot: "loading", text: "Daten werden geladen …", title: "Daten werden geladen" };
  }
  if (feed.state === "error") {
    return {
      dot: "error",
      text: `Feedfehler${feed.lastError ? `: ${feed.lastError}` : ""}`,
      title: feed.lastError ?? "Feedfehler",
    };
  }
  if (feed.state === "cache") {
    return {
      dot: "warn",
      text: `Offline-Stand ${feed.cachedAt ? fmtDate(feed.cachedAt, { locale: p.locale, zone: p.zone, clock24: p.clock24 }) : ""}`,
      title: "Zwischengespeicherter Stand",
    };
  }
  return {
    dot: "ok",
    text: `${chartFeedLabel(feed.feed)}${feed.delayed ? " · verzögert" : ""}`,
    title: `${chartFeedLabel(feed.feed)}${feed.lastFetch ? ` · ${fmtDate(feed.lastFetch, { locale: p.locale, zone: p.zone, clock24: p.clock24 })}` : ""}`,
  };
}
