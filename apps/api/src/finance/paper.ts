import type { Context } from "../context";
import type { PreparedStatement } from "../database";
import {
  Decimal,
  FinError,
  PRICE_DP,
  QTY_DP,
  arr,
  assertExecutableQuote,
  fail,
  fetchInternalQuotes,
  int,
  moneyStr,
  moneyValue,
  newId,
  nowMs,
  nowSec,
  obj,
  optionalId,
  optionalText,
  parseCurrency,
  parseDec,
  parseId,
  parseSeries,
  parseSymbol,
  priceStr,
  priceToleranceBps,
  priceValue,
  qtyStr,
  requireProfile,
  reviewTtlSec,
  sha256Hex,
  trimZeros,
  utcDayFromMs,
  type MarketBar,
  type MarketQuote,
} from "./shared";

export type OrderSide = "buy" | "sell";
export type OrderType = "market" | "limit" | "stop";
export type TimeInForce = "gtc" | "day";
export type OrderState =
  "open" | "partial" | "filled" | "cancelled" | "expired";
export type OrderLeg = "entry" | "takeProfit" | "stopLoss";
export type AccountMode = "paper" | "replay";

interface BracketPrices {
  takeProfit: string;
  stopLoss: string;
}

interface OrderParams {
  version: 1;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  quantity: string;
  limitPrice: string | null;
  stopPrice: string | null;
  bracket: BracketPrices | null;
  timeInForce: TimeInForce;
  feeBps: string;
  slippageBps: string;
  participationBps: string;
  currency: string;
  quoteTime: number | null;
  quotePrice: string | null;
  quoteBid: string | null;
  quoteAsk: string | null;
  quoteFeed: string | null;
  placedQuoteTime: number | null;
  placedClock: number | null;
  placedDay: string;
  draftId: string | null;
  parentId: string | null;
  ocoSibling: string | null;
  leg: OrderLeg;
  reason: string | null;
}

interface AccountRow {
  id: string;
  mode: AccountMode;
  capital: string;
  currency: string;
  name: string;
  fee_bps: string;
  slippage_bps: string;
  participation_bps: string;
  clock: number | null;
  replay_start: number | null;
  replay_end: number | null;
  created_at: number;
  version: number;
  lock_token: string | null;
}

interface OrderRow {
  id: string;
  instrument: string;
  state: OrderState;
  parameters: string;
  created_at: number;
  voided_qty: string;
  updated_at: number;
}

interface FillRow {
  order_id: string;
  id: string;
  price: string;
  quantity: string;
  fee: string;
  filled_at: number;
}

const ACCOUNT_COLUMNS =
  "id, mode, capital, currency, name, fee_bps, slippage_bps, participation_bps, clock, replay_start, replay_end, created_at, version, lock_token";

function accountView(row: AccountRow) {
  return {
    id: row.id,
    name: row.name,
    mode: row.mode,
    capital: row.capital,
    currency: row.currency,
    feeBps: row.fee_bps,
    slippageBps: row.slippage_bps,
    participationBps: row.participation_bps,
    clock: row.clock,
    replayStart: row.replay_start,
    replayEnd: row.replay_end,
    createdAt: row.created_at,
  };
}

async function loadAccountRow(
  ctx: Context,
  accountId: string,
): Promise<AccountRow> {
  const row = await ctx.db
    .prepare(
      `SELECT ${ACCOUNT_COLUMNS} FROM paper_accounts WHERE owner=? AND id=?`,
    )
    .bind(ctx.owner, accountId)
    .first<AccountRow>();
  if (!row) fail(404, "not_found", "Paper-Konto nicht gefunden.");
  return row;
}

async function loadOrderRows(
  ctx: Context,
  accountId: string,
): Promise<OrderRow[]> {
  const result = await ctx.db
    .prepare(
      `SELECT id, instrument, state, parameters, created_at, voided_qty, updated_at
         FROM paper_orders WHERE owner=? AND account=? ORDER BY created_at ASC, id ASC`,
    )
    .bind(ctx.owner, accountId)
    .all<OrderRow>();
  return result.results ?? [];
}

async function loadFillRows(
  ctx: Context,
  accountId: string,
): Promise<FillRow[]> {
  const result = await ctx.db
    .prepare(
      `SELECT order_id, id, price, quantity, fee, filled_at
         FROM paper_fills WHERE owner=? AND account=? ORDER BY filled_at ASC, order_id ASC, id ASC`,
    )
    .bind(ctx.owner, accountId)
    .all<FillRow>();
  return result.results ?? [];
}

function parseParams(raw: string): OrderParams {
  try {
    return JSON.parse(raw) as OrderParams;
  } catch {
    fail(500, "unavailable", "Gespeicherte Order ist beschädigt.");
  }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface FillView {
  id: string;
  orderId: string;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  leg: OrderLeg;
  price: string;
  quantity: string;
  fee: string;
  amount: string;
  filledAt: number;
}

interface OrderView {
  id: string;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  state: OrderState;
  quantity: string;
  filledQty: string;
  voidedQty: string;
  remainingQty: string;
  limitPrice: string | null;
  stopPrice: string | null;
  bracket: BracketPrices | null;
  timeInForce: TimeInForce;
  currency: string;
  leg: OrderLeg;
  parentId: string | null;
  ocoSibling: string | null;
  feeBps: string;
  slippageBps: string;
  quoteTime: number | null;
  quotePrice: string | null;
  quoteBid: string | null;
  quoteAsk: string | null;
  placedClock: number | null;
  placedDay: string;
  reason: string | null;
  createdAt: number;
  updatedAt: number;
  fills: {
    id: string;
    price: string;
    quantity: string;
    fee: string;
    filledAt: number;
  }[];
}

export interface AccountSnapshot {
  account: ReturnType<typeof accountView>;
  cash: string;
  realizedPnl: string;
  positions: {
    symbol: string;
    quantity: string;
    avgCost: string;
    costBasis: string;
    realizedPnl: string;
  }[];
  orders: OrderView[];
  fills: FillView[];
}

function buildSnapshot(
  account: AccountRow,
  orderRows: OrderRow[],
  fillRows: FillRow[],
): AccountSnapshot {
  const paramsById = new Map<string, OrderParams>();
  const fillsByOrder = new Map<string, FillRow[]>();
  for (const row of orderRows) {
    paramsById.set(row.id, parseParams(row.parameters));
  }
  for (const fill of fillRows) {
    const list = fillsByOrder.get(fill.order_id) ?? [];
    list.push(fill);
    fillsByOrder.set(fill.order_id, list);
  }
  const orders: OrderView[] = orderRows.map((row) => {
    const params = paramsById.get(row.id) as OrderParams;
    const ownFills = (fillsByOrder.get(row.id) ?? [])
      .slice()
      .sort((a, b) => a.filled_at - b.filled_at || cmp(a.id, b.id));
    const filledQty = ownFills.reduce(
      (sum, f) => sum.plus(new Decimal(f.quantity)),
      new Decimal(0),
    );
    const quantity = new Decimal(params.quantity);
    const voidedQty = new Decimal(row.voided_qty || "0");
    const remaining = quantity.minus(filledQty).minus(voidedQty);
    return {
      id: row.id,
      symbol: params.symbol,
      side: params.side,
      type: params.type,
      state: row.state,
      quantity: trimZeros(quantity),
      filledQty: qtyStr(filledQty),
      voidedQty: qtyStr(voidedQty),
      remainingQty: qtyStr(remaining.gt(0) ? remaining : new Decimal(0)),
      limitPrice: params.limitPrice,
      stopPrice: params.stopPrice,
      bracket: params.bracket,
      timeInForce: params.timeInForce,
      currency: params.currency,
      leg: params.leg,
      parentId: params.parentId,
      ocoSibling: params.ocoSibling,
      feeBps: params.feeBps,
      slippageBps: params.slippageBps,
      quoteTime: params.quoteTime,
      quotePrice: params.quotePrice,
      quoteBid: params.quoteBid,
      quoteAsk: params.quoteAsk,
      placedClock: params.placedClock,
      placedDay: params.placedDay,
      reason: params.reason,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      fills: ownFills.map((f) => ({
        id: f.id,
        price: f.price,
        quantity: f.quantity,
        fee: f.fee,
        filledAt: f.filled_at,
      })),
    };
  });

  const sortedFills = fillRows
    .slice()
    .sort(
      (a, b) =>
        a.filled_at - b.filled_at ||
        cmp(a.order_id, b.order_id) ||
        cmp(a.id, b.id),
    );
  let cash = new Decimal(account.capital);
  const positions = new Map<
    string,
    { qty: Decimal; cost: Decimal; realized: Decimal }
  >();
  for (const fill of sortedFills) {
    const params = paramsById.get(fill.order_id);
    if (!params) continue;
    const price = new Decimal(fill.price);
    const qty = new Decimal(fill.quantity);
    const fee = new Decimal(fill.fee);
    const amount = moneyValue(price.mul(qty));
    const pos = positions.get(params.symbol) ?? {
      qty: new Decimal(0),
      cost: new Decimal(0),
      realized: new Decimal(0),
    };
    if (params.side === "buy") {
      cash = cash.minus(amount).minus(fee);
      pos.qty = pos.qty.plus(qty);
      pos.cost = pos.cost.plus(amount).plus(fee);
    } else {
      const held = pos.qty;
      if (held.gt(0)) {
        const sold = qty.gt(held) ? held : qty;
        const costSold = sold.eq(held)
          ? pos.cost
          : pos.cost.div(held).mul(sold);
        pos.realized = pos.realized.plus(amount.minus(fee)).minus(costSold);
        pos.qty = held.minus(sold);
        pos.cost = pos.cost.minus(costSold);
        if (pos.qty.lte(0)) {
          pos.qty = new Decimal(0);
          pos.cost = new Decimal(0);
        }
      }
      cash = cash.plus(amount).minus(fee);
    }
    positions.set(params.symbol, pos);
  }
  // Realisierte Gewinne offener und geschlossener Positionen vollständig erfassen.
  const realizedTotal = [...positions.values()].reduce(
    (sum, pos) => sum.plus(pos.realized),
    new Decimal(0),
  );
  const positionViews = [...positions.entries()]
    .filter(([, pos]) => pos.qty.gt(0))
    .sort(([a], [b]) => cmp(a, b))
    .map(([symbol, pos]) => ({
      symbol,
      quantity: qtyStr(pos.qty),
      avgCost: trimZeros(
        pos.cost.div(pos.qty).toDecimalPlaces(6, Decimal.ROUND_HALF_UP),
      ),
      costBasis: moneyStr(pos.cost),
      realizedPnl: moneyStr(pos.realized),
    }));

  const fillViews: FillView[] = sortedFills
    .slice()
    .reverse()
    .slice(0, 1000)
    .map((fill) => {
      const params = paramsById.get(fill.order_id) as OrderParams;
      const amount = moneyValue(
        new Decimal(fill.price).mul(new Decimal(fill.quantity)),
      );
      return {
        id: fill.id,
        orderId: fill.order_id,
        symbol: params.symbol,
        side: params.side,
        type: params.type,
        leg: params.leg,
        price: fill.price,
        quantity: fill.quantity,
        fee: fill.fee,
        amount: moneyStr(amount),
        filledAt: fill.filled_at,
      };
    });
  return {
    account: accountView(account),
    cash: moneyStr(cash),
    realizedPnl: moneyStr(realizedTotal),
    positions: positionViews,
    orders,
    fills: fillViews,
  };
}

export async function getAccountSnapshot(
  ctx: Context,
  accountId: string,
): Promise<AccountSnapshot> {
  const account = await loadAccountRow(ctx, accountId);
  const orders = await loadOrderRows(ctx, accountId);
  const fills = await loadFillRows(ctx, accountId);
  return buildSnapshot(account, orders, fills);
}

export async function listAccounts(ctx: Context): Promise<unknown> {
  const result = await ctx.db
    .prepare(
      `SELECT ${ACCOUNT_COLUMNS} FROM paper_accounts WHERE owner=? ORDER BY created_at ASC, id ASC`,
    )
    .bind(ctx.owner)
    .all<AccountRow>();
  return { accounts: (result.results ?? []).map(accountView) };
}

const MIN_CLOCK = Date.UTC(2000, 0, 1);

export async function createAccount(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<unknown> {
  await requireProfile(ctx);
  const id =
    body.id === undefined || body.id === null || body.id === ""
      ? newId()
      : parseId(body.id, "Konto-ID");
  const modeRaw = body.mode;
  if (modeRaw !== "paper" && modeRaw !== "replay")
    fail(400, "invalid_input", "Kontotyp muss paper oder replay sein.");
  const mode: AccountMode = modeRaw;
  const name =
    optionalText(body.name, "Kontoname", { min: 1, max: 80 }) ??
    (mode === "replay" ? "Replay-Konto" : "Paper-Konto");
  const capital = parseDec(body.capital, {
    label: "Startkapital",
    positive: true,
    dp: 2,
    max: "1000000000000",
  });
  const currency = parseCurrency(body.currency, "Kontowährung");
  const feeBps = parseDec(
    body.feeBps === undefined || body.feeBps === null || body.feeBps === ""
      ? "0"
      : body.feeBps,
    { label: "Gebühren (Basispunkte)", min: "0", max: "500", dp: 2 },
  );
  const slippageBps = parseDec(
    body.slippageBps === undefined ||
      body.slippageBps === null ||
      body.slippageBps === ""
      ? "0"
      : body.slippageBps,
    { label: "Slippage (Basispunkte)", min: "0", max: "500", dp: 2 },
  );
  const participationBps = parseDec(
    body.participationBps === undefined ||
      body.participationBps === null ||
      body.participationBps === ""
      ? "1000"
      : body.participationBps,
    {
      label: "Liquiditätsanteil (Basispunkte)",
      min: "1",
      max: "10000",
      dp: 2,
    },
  );

  let replayStart: number | null = null;
  let replayEnd: number | null = null;
  let clock: number | null = null;
  const hasStart =
    body.replayStart !== undefined &&
    body.replayStart !== null &&
    body.replayStart !== "";
  const hasEnd =
    body.replayEnd !== undefined &&
    body.replayEnd !== null &&
    body.replayEnd !== "";
  if (mode === "paper") {
    if (hasStart || hasEnd)
      fail(
        400,
        "invalid_input",
        "Replay-Zeiten sind nur bei Replay-Konten zulässig.",
      );
  } else {
    if (!hasStart)
      fail(400, "invalid_input", "Replay-Startzeit ist erforderlich.");
    replayStart = int(
      body.replayStart,
      "Replay-Startzeit",
      MIN_CLOCK,
      nowMs() + 60_000,
    );
    if (hasEnd) {
      replayEnd = int(
        body.replayEnd,
        "Replay-Endzeit",
        MIN_CLOCK,
        nowMs() + 86_400_000,
      );
      if (replayEnd <= replayStart)
        fail(
          400,
          "invalid_input",
          "Replay-Endzeit muss nach der Startzeit liegen.",
        );
    }
    clock = replayStart;
  }
  const now = nowSec();
  const capitalText = moneyStr(capital);
  const result = await ctx.db
    .prepare(
      `INSERT INTO paper_accounts(owner, id, mode, capital, currency, name, fee_bps, slippage_bps, participation_bps, clock, replay_start, replay_end, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (owner, id) DO NOTHING`,
    )
    .bind(
      ctx.owner,
      id,
      mode,
      capitalText,
      currency,
      name,
      trimZeros(feeBps),
      trimZeros(slippageBps),
      trimZeros(participationBps),
      clock,
      replayStart,
      replayEnd,
      now,
    )
    .run();
  if (result.meta.changes !== 1)
    fail(409, "conflict", "Konto-Kennung ist bereits vergeben.");
  return { snapshot: await getAccountSnapshot(ctx, id) };
}

interface DraftSpec {
  symbol: string;
  side: OrderSide;
  type: OrderType;
  quantity: Decimal;
  quantityText: string;
  limitPrice: Decimal | null;
  limitText: string | null;
  stopPrice: Decimal | null;
  stopText: string | null;
  bracket: { takeProfit: Decimal; stopLoss: Decimal } | null;
  bracketText: BracketPrices | null;
  timeInForce: TimeInForce;
  currency: string | null;
  draftId: string | null;
}

function pushAttempt(errors: string[], label: string, fn: () => void): void {
  try {
    fn();
  } catch (error) {
    if (error instanceof FinError)
      errors.push(
        error.message.startsWith(`${label}: `)
          ? error.message
          : `${label}: ${error.message}`,
      );
    else throw error;
  }
}

function parseDraft(raw: unknown): DraftSpec {
  const errors: string[] = [];
  let o: Record<string, unknown>;
  try {
    o = obj(raw, "Entwurf");
  } catch (error) {
    if (error instanceof FinError)
      fail(422, "invalid_draft", error.message, { errors: [error.message] });
    throw error;
  }
  let symbol = "";
  let side: OrderSide | null = null;
  let type: OrderType | null = null;
  let quantity: Decimal | null = null;
  let limitPrice: Decimal | null = null;
  let stopPrice: Decimal | null = null;
  let bracket: { takeProfit: Decimal; stopLoss: Decimal } | null = null;
  let timeInForce: TimeInForce = "gtc";
  let currency: string | null = null;
  let draftId: string | null = null;

  if (o.side === "buy" || o.side === "sell") side = o.side;
  else errors.push("Richtung muss buy oder sell sein.");
  if (o.type === "market" || o.type === "limit" || o.type === "stop")
    type = o.type;
  else errors.push("Ordertyp muss market, limit oder stop sein.");

  pushAttempt(errors, "Symbol", () => {
    symbol = parseSymbol(o.symbol, "Symbol");
  });
  pushAttempt(errors, "Stückzahl", () => {
    quantity = parseDec(o.quantity, {
      label: "Stückzahl",
      positive: true,
      dp: QTY_DP,
      max: "1000000000",
    });
  });
  const hasLimit =
    o.limitPrice !== undefined && o.limitPrice !== null && o.limitPrice !== "";
  const hasStop =
    o.stopPrice !== undefined && o.stopPrice !== null && o.stopPrice !== "";
  if (type === "limit") {
    if (!hasLimit) errors.push("Limitpreis ist für Limit-Orders erforderlich.");
    else
      pushAttempt(errors, "Limitpreis", () => {
        limitPrice =
          parseDec(o.limitPrice, {
            label: "Limitpreis",
            positive: true,
            dp: PRICE_DP,
            max: "1000000000",
          }) ?? null;
      });
  } else if (hasLimit) {
    errors.push("Limitpreis ist nur bei Limit-Orders zulässig.");
  }
  if (type === "stop") {
    if (!hasStop) errors.push("Stopppreis ist für Stop-Orders erforderlich.");
    else
      pushAttempt(errors, "Stopppreis", () => {
        stopPrice =
          parseDec(o.stopPrice, {
            label: "Stopppreis",
            positive: true,
            dp: PRICE_DP,
            max: "1000000000",
          }) ?? null;
      });
  } else if (hasStop) {
    errors.push("Stopppreis ist nur bei Stop-Orders zulässig.");
  }
  if (
    o.timeInForce !== undefined &&
    o.timeInForce !== null &&
    o.timeInForce !== ""
  ) {
    if (o.timeInForce === "gtc" || o.timeInForce === "day")
      timeInForce = o.timeInForce;
    else errors.push("Gültigkeit muss gtc oder day sein.");
  }
  if (o.currency !== undefined && o.currency !== null && o.currency !== "") {
    pushAttempt(errors, "Währung", () => {
      currency = parseCurrency(o.currency, "Währung");
    });
  }
  if (o.draftId !== undefined && o.draftId !== null && o.draftId !== "") {
    pushAttempt(errors, "Entwurfs-ID", () => {
      draftId = optionalId(o.draftId, "Entwurfs-ID") ?? null;
    });
  }
  if (o.bracket !== undefined && o.bracket !== null) {
    try {
      const b = obj(o.bracket, "Bracket");
      const tp = parseDec(b.takeProfit, {
        label: "Take-Profit",
        positive: true,
        dp: PRICE_DP,
        max: "1000000000",
      });
      const sl = parseDec(b.stopLoss, {
        label: "Stop-Loss",
        positive: true,
        dp: PRICE_DP,
        max: "1000000000",
      });
      if (tp.lte(sl))
        errors.push("Take-Profit muss über dem Stop-Loss liegen.");
      else if (side === "sell")
        errors.push("Bracket ist nur für Kauforders zulässig.");
      else bracket = { takeProfit: tp, stopLoss: sl };
    } catch (error) {
      if (error instanceof FinError) errors.push(error.message);
      else throw error;
    }
  }
  if (errors.length || !side || !type || !quantity)
    fail(422, "invalid_draft", errors[0] ?? "Entwurf ist ungültig.", {
      errors,
    });
  return {
    symbol,
    side,
    type,
    quantity,
    quantityText: qtyStr(quantity),
    limitPrice,
    limitText: limitPrice ? priceStr(limitPrice) : null,
    stopPrice,
    stopText: stopPrice ? priceStr(stopPrice) : null,
    bracket,
    bracketText: bracket
      ? {
          takeProfit: priceStr(bracket.takeProfit),
          stopLoss: priceStr(bracket.stopLoss),
        }
      : null,
    timeInForce,
    currency,
    draftId,
  };
}

function bracketError(
  draft: DraftSpec,
  reference: Decimal | null,
): string | null {
  if (!draft.bracket) return null;
  if (draft.side === "sell") return "Bracket ist nur für Kauforders zulässig.";
  if (reference) {
    if (draft.bracket.takeProfit.lte(reference))
      return "Take-Profit muss über dem Einstiegskurs liegen.";
    if (draft.bracket.stopLoss.gte(reference))
      return "Stop-Loss muss unter dem Einstiegskurs liegen.";
  }
  return null;
}

function normalizedDraft(draft: DraftSpec, currency: string) {
  return {
    symbol: draft.symbol,
    side: draft.side,
    type: draft.type,
    quantity: draft.quantityText,
    limitPrice: draft.limitText,
    stopPrice: draft.stopText,
    bracket: draft.bracketText,
    timeInForce: draft.timeInForce,
    currency,
    draftId: draft.draftId,
  };
}

interface PreparedQuote {
  quote: MarketQuote;
  bid: Decimal;
  ask: Decimal;
  price: Decimal;
}

/**
 * Verbindliche Kurse ausschließlich serverseitig über ctx.readInternal
 * (GET /api/market/quote) beziehen. Client-Kurse (body.quote/body.quotes)
 * werden nie für Prüfung, Ausführung oder Reservierung verwendet.
 * Paper: frischer, unverzögerter Originalkurs in Kontowährung.
 * Replay: kein Live-Kurs; Instrumentwährung = Kontowährung.
 */
async function resolveQuote(
  ctx: Context,
  account: AccountRow,
  draft: DraftSpec,
): Promise<PreparedQuote | null> {
  if (account.mode === "replay") {
    const currency = draft.currency ?? account.currency;
    if (currency !== account.currency)
      fail(
        422,
        "currency_mismatch",
        `Replay-Konto führt ${account.currency}, Instrument ${currency}. FX im Paper-Handel wird nicht unterstützt.`,
      );
    draft.currency = account.currency;
    return null;
  }
  if (!ctx.readInternal)
    fail(
      503,
      "quote_source_unavailable",
      "Kursquelle nicht verfügbar: serverseitige Marktroute (ctx.readInternal) fehlt.",
    );
  const quotes = await fetchInternalQuotes(ctx, [draft.symbol]);
  const quote = quotes.get(draft.symbol);
  if (!quote)
    fail(
      422,
      "quote_unavailable",
      `Kein aktueller, unverzögerter Kurs für ${draft.symbol} verfügbar (Marktdienst).`,
    );
  if (quote.currency !== account.currency)
    fail(
      422,
      "currency_mismatch",
      `Paper-Konto führt ${account.currency}, Kurs für ${quote.symbol} lautet auf ${quote.currency}. FX im Paper-Handel wird nicht unterstützt.`,
    );
  if (draft.currency && draft.currency !== account.currency)
    fail(
      422,
      "currency_mismatch",
      `Entwurf führt ${draft.currency}, Konto ${account.currency}.`,
    );
  assertExecutableQuote(quote, draft.symbol, ctx.env);
  return {
    quote,
    bid: new Decimal(quote.bid),
    ask: new Decimal(quote.ask),
    price: new Decimal(quote.price),
  };
}

function quoteView(quote: MarketQuote) {
  return {
    symbol: quote.symbol,
    bid: quote.bid,
    ask: quote.ask,
    price: quote.price,
    time: quote.time,
    feed: quote.feed,
    delayed: quote.delayed,
    currency: quote.currency,
  };
}

function draftReference(
  draft: DraftSpec,
  prepared: PreparedQuote | null,
): { price: Decimal; basis: string } | null {
  if (draft.type === "limit" && draft.limitPrice)
    return { price: draft.limitPrice, basis: "Limitpreis" };
  if (draft.type === "stop" && draft.stopPrice) {
    if (prepared) {
      // Bereits ausgelöster Stop wird wie eine Market-Order zum aktuellen
      // Geld-/Briefkurs ausgeführt; sonst dient der Stoppreis als Schätzung.
      if (draft.side === "buy" && prepared.ask.gte(draft.stopPrice))
        return { price: prepared.ask, basis: "Briefkurs (Stop ausgelöst)" };
      if (draft.side === "sell" && prepared.bid.lte(draft.stopPrice))
        return { price: prepared.bid, basis: "Geldkurs (Stop ausgelöst)" };
    }
    return { price: draft.stopPrice, basis: "Stoppreis" };
  }
  if (prepared) {
    if (draft.side === "buy")
      return { price: prepared.ask, basis: "Briefkurs" };
    return { price: prepared.bid, basis: "Geldkurs" };
  }
  return null;
}

function estimateFor(
  draft: DraftSpec,
  account: AccountRow,
  reference: { price: Decimal; basis: string } | null,
) {
  if (!reference) return null;
  const slip = new Decimal(account.slippage_bps).div(10000);
  const feeRate = new Decimal(account.fee_bps).div(10000);
  let estimatedPrice =
    draft.side === "buy"
      ? reference.price.mul(new Decimal(1).plus(slip))
      : reference.price.mul(new Decimal(1).minus(slip));
  estimatedPrice = priceValue(estimatedPrice);
  if (draft.type === "limit" && draft.limitPrice) {
    estimatedPrice =
      draft.side === "buy"
        ? Decimal.min(estimatedPrice, draft.limitPrice)
        : Decimal.max(estimatedPrice, draft.limitPrice);
  }
  if (estimatedPrice.lte(0)) estimatedPrice = priceValue(reference.price);
  const notional = moneyValue(estimatedPrice.mul(draft.quantity));
  const fee = moneyValue(notional.mul(feeRate));
  const total = draft.side === "buy" ? notional.plus(fee) : notional.minus(fee);
  return {
    referencePrice: priceStr(reference.price),
    referenceBasis: reference.basis,
    estimatedPrice: priceStr(estimatedPrice),
    notional: moneyStr(notional),
    fee: moneyStr(fee),
    total: moneyStr(total),
  };
}

interface Check {
  id: string;
  label: string;
  status: "ok" | "warn" | "error";
  detail: string;
}

function marketableNow(
  draft: DraftSpec,
  prepared: PreparedQuote | null,
): "marketable" | "resting" | "replay" {
  if (!prepared) return "replay";
  if (draft.type === "market") return "marketable";
  const buy = draft.side === "buy";
  if (draft.type === "limit" && draft.limitPrice)
    return buy
      ? prepared.ask.lte(draft.limitPrice)
        ? "marketable"
        : "resting"
      : prepared.bid.gte(draft.limitPrice)
        ? "marketable"
        : "resting";
  if (draft.type === "stop" && draft.stopPrice)
    return buy
      ? prepared.ask.gte(draft.stopPrice)
        ? "marketable"
        : "resting"
      : prepared.bid.lte(draft.stopPrice)
        ? "marketable"
        : "resting";
  return "resting";
}

// ---------------------------------------------------------------------------
// Reservierungen offener Orders (verhindern Überziehung durch Konkurrenz)
// ---------------------------------------------------------------------------

function reserveCost(
  priceReserve: Decimal,
  qty: Decimal,
  feeRate: Decimal,
): Decimal {
  const notional = moneyValue(priceReserve.mul(qty));
  const fee = moneyValue(notional.mul(feeRate));
  return notional.plus(fee);
}

/** Gebundenes Guthaben aller offenen Kauforders (konservativ, inkl. Gebühren). */
function reservedCashForOrders(orders: OrderView[], cash: Decimal): Decimal {
  let total = new Decimal(0);
  for (const order of orders) {
    if (order.side !== "buy") continue;
    if (order.state !== "open" && order.state !== "partial") continue;
    const remaining = new Decimal(order.remainingQty);
    if (remaining.lte(0)) continue;
    const feeRate = new Decimal(order.feeBps).div(10000);
    const slip = new Decimal(order.slippageBps).div(10000);
    if (order.type === "limit" && order.limitPrice) {
      total = total.plus(
        reserveCost(new Decimal(order.limitPrice), remaining, feeRate),
      );
    } else if (order.type === "stop" && order.stopPrice) {
      const priceReserve = priceValue(
        new Decimal(order.stopPrice).mul(new Decimal(1).plus(slip)),
      );
      total = total.plus(reserveCost(priceReserve, remaining, feeRate));
    } else if (order.quoteAsk) {
      const priceReserve = priceValue(
        new Decimal(order.quoteAsk).mul(new Decimal(1).plus(slip)),
      );
      total = total.plus(reserveCost(priceReserve, remaining, feeRate));
    } else {
      // Market-Order ohne Preis (z. B. Replay): reserviert das gesamte Guthaben.
      return cash.gt(0) ? cash : new Decimal(0);
    }
  }
  const cap = cash.gt(0) ? cash : new Decimal(0);
  return Decimal.min(total, cap);
}

function sellReservationGroup(id: string, ocoSibling: string | null): string {
  if (!ocoSibling) return id;
  return id < ocoSibling ? id : ocoSibling;
}

/**
 * Gebundene Stückzahl offener Verkaufsorders je Symbol. Ein OCO-Paar aus
 * Take-Profit und Stop-Loss bindet die Stücke nur einmal (Maximum der beiden
 * Restmengen), nicht doppelt.
 */
function reservedSellForOrders(
  orders: OrderView[],
  symbol: string,
  excludeGroupKey: string | null,
): Decimal {
  const groups = new Map<string, Decimal>();
  for (const order of orders) {
    if (order.side !== "sell" || order.symbol !== symbol) continue;
    if (order.state !== "open" && order.state !== "partial") continue;
    const remaining = new Decimal(order.remainingQty);
    if (remaining.lte(0)) continue;
    const key = sellReservationGroup(order.id, order.ocoSibling);
    const current = groups.get(key);
    if (!current || remaining.gt(current)) groups.set(key, remaining);
  }
  let total = new Decimal(0);
  for (const [key, qty] of groups) {
    if (excludeGroupKey !== null && key === excludeGroupKey) continue;
    total = total.plus(qty);
  }
  return total;
}

function reservedCashForEngine(
  state: EngineState,
  excludeOrderId: string,
): Decimal {
  let total = new Decimal(0);
  for (const order of state.orders.values()) {
    if (order.id === excludeOrderId) continue;
    if (order.params.side !== "buy") continue;
    if (!isActive(order)) continue;
    const remaining = remainingOf(order);
    if (remaining.lte(0)) continue;
    const params = order.params;
    const feeRate = new Decimal(params.feeBps).div(10000);
    const slip = new Decimal(params.slippageBps).div(10000);
    if (params.type === "limit" && params.limitPrice) {
      total = total.plus(
        reserveCost(new Decimal(params.limitPrice), remaining, feeRate),
      );
    } else if (params.type === "stop" && params.stopPrice) {
      const priceReserve = priceValue(
        new Decimal(params.stopPrice).mul(new Decimal(1).plus(slip)),
      );
      total = total.plus(reserveCost(priceReserve, remaining, feeRate));
    } else if (params.quoteAsk) {
      const priceReserve = priceValue(
        new Decimal(params.quoteAsk).mul(new Decimal(1).plus(slip)),
      );
      total = total.plus(reserveCost(priceReserve, remaining, feeRate));
    } else {
      return state.cash.gt(0) ? state.cash : new Decimal(0);
    }
  }
  const cap = state.cash.gt(0) ? state.cash : new Decimal(0);
  return Decimal.min(total, cap);
}

function reservedSellForEngine(
  state: EngineState,
  symbol: string,
  excludeGroupKey: string | null,
): Decimal {
  const groups = new Map<string, Decimal>();
  for (const order of state.orders.values()) {
    if (order.params.side !== "sell" || order.params.symbol !== symbol)
      continue;
    if (!isActive(order)) continue;
    const remaining = remainingOf(order);
    if (remaining.lte(0)) continue;
    const key = sellReservationGroup(order.id, order.params.ocoSibling);
    const current = groups.get(key);
    if (!current || remaining.gt(current)) groups.set(key, remaining);
  }
  let total = new Decimal(0);
  for (const [key, qty] of groups) {
    if (excludeGroupKey !== null && key === excludeGroupKey) continue;
    total = total.plus(qty);
  }
  return total;
}

// ---------------------------------------------------------------------------
// D16-Freigaben (paper_order.draft): serverseitige Prüfung und Einmaligkeit
// ---------------------------------------------------------------------------

const HANDOFF_TOOL = "paper_order.draft";
const APPROVAL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

interface HandoffRef {
  approvalId: string;
  revision: number;
  parametersHash: string;
}

interface ApprovalRow {
  id: string;
  tool: string;
  parameters: string;
  parameters_hash: string;
  revision: number;
  status: string;
  used_at: number | null;
  expires_at: number;
}

interface VerifiedHandoff {
  ref: HandoffRef;
  draft: DraftSpec;
  expiresAt: number;
  rationale: string | null;
  parametersJson: string;
}

interface HandoffClaimRow {
  account: string;
  order_id: string;
  claimed_at: number;
}

function parseHandoffRef(raw: unknown): HandoffRef {
  const o = obj(raw, "Freigabe");
  const approvalId =
    typeof o.approvalId === "string" ? o.approvalId.trim() : "";
  if (!APPROVAL_ID_RE.test(approvalId))
    fail(400, "invalid_input", "Freigabe: approvalId ist ungültig.");
  const revision = int(o.revision, "Freigabe: revision", 1, 1_000_000);
  const parametersHash =
    typeof o.parametersHash === "string"
      ? o.parametersHash.trim().toLowerCase()
      : "";
  if (!/^[a-f0-9]{64}$/.test(parametersHash))
    fail(400, "invalid_input", "Freigabe: parametersHash ist ungültig.");
  return { approvalId, revision, parametersHash };
}

function handoffDraftFromRow(parametersJson: string): {
  draft: DraftSpec;
  rationale: string | null;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(parametersJson);
  } catch {
    fail(
      422,
      "handoff_invalid_parameters",
      "Gespeicherte Freigabe-Parameter sind kein gültiges JSON.",
    );
  }
  const p = obj(parsed, "Freigabe-Parameter");
  const allowed = new Set([
    "symbol",
    "side",
    "orderType",
    "quantity",
    "limitPrice",
    "stopPrice",
    "timeInForce",
    "rationale",
  ]);
  for (const key of Object.keys(p))
    if (!allowed.has(key))
      fail(
        422,
        "handoff_invalid_parameters",
        `Freigabe-Parameter enthält ein unzulässiges Feld (${key}).`,
      );
  if (p.timeInForce !== undefined && p.timeInForce !== "day")
    fail(
      422,
      "handoff_invalid_parameters",
      "Freigabe-Parameter: timeInForce muss day sein.",
    );
  let rationale: string | null = null;
  if (p.rationale !== undefined && p.rationale !== null) {
    if (typeof p.rationale !== "string" || p.rationale.length > 500)
      fail(
        422,
        "handoff_invalid_parameters",
        "Freigabe-Parameter: rationale ist ungültig.",
      );
    rationale = p.rationale.trim() || null;
  }
  const rawDraft: Record<string, unknown> = {
    symbol: p.symbol,
    side: p.side,
    type: p.orderType,
    quantity: p.quantity,
    timeInForce: "day",
    draftId: null,
  };
  if (p.limitPrice !== undefined) rawDraft.limitPrice = p.limitPrice;
  if (p.stopPrice !== undefined) rawDraft.stopPrice = p.stopPrice;
  try {
    return { draft: parseDraft(rawDraft), rationale };
  } catch (error) {
    if (error instanceof FinError)
      fail(
        422,
        "handoff_invalid_parameters",
        `Freigabe-Parameter sind für die Paper-Engine nicht gültig: ${error.message}`,
      );
    throw error;
  }
}

async function loadApprovalRow(
  ctx: Context,
  approvalId: string,
): Promise<ApprovalRow> {
  try {
    const row = await ctx.db
      .prepare(
        `SELECT id, tool, parameters, parameters_hash, revision, status, used_at, expires_at
           FROM assistant_approvals WHERE owner=? AND id=?`,
      )
      .bind(ctx.owner, approvalId)
      .first<ApprovalRow>();
    if (!row)
      fail(
        404,
        "handoff_not_found",
        "Freigabe nicht gefunden oder nicht für dieses Konto bestimmt.",
      );
    return row;
  } catch (error) {
    if (error instanceof FinError) throw error;
    fail(
      503,
      "handoff_unavailable",
      "Freigabeprüfung nicht verfügbar (Assistant-Freigaben fehlen).",
    );
  }
}

async function loadVerifiedHandoff(
  ctx: Context,
  rawRef: unknown,
): Promise<VerifiedHandoff> {
  const ref = parseHandoffRef(rawRef);
  const row = await loadApprovalRow(ctx, ref.approvalId);
  if (row.tool !== HANDOFF_TOOL)
    fail(
      409,
      "handoff_invalid",
      "Freigabe gilt nicht für einen Papier-Orderentwurf.",
    );
  if (row.status !== "consumed" || row.used_at === null)
    fail(
      409,
      "handoff_not_consumed",
      "Freigabe wurde nicht an die Paper-Simulation übergeben (Status muss consumed sein).",
    );
  if (
    row.revision !== ref.revision ||
    row.parameters_hash.toLowerCase() !== ref.parametersHash
  )
    fail(
      409,
      "handoff_mismatch",
      "Revision oder Parameter-Hash der Freigabe stimmen nicht mit der gespeicherten Freigabe überein.",
    );
  if (row.expires_at <= nowSec())
    fail(409, "handoff_expired", "Freigabe ist abgelaufen.");
  const { draft, rationale } = handoffDraftFromRow(row.parameters);
  return {
    ref: {
      approvalId: row.id,
      revision: row.revision,
      parametersHash: row.parameters_hash.toLowerCase(),
    },
    draft,
    expiresAt: row.expires_at,
    rationale,
    parametersJson: row.parameters,
  };
}

async function handoffOrderId(ref: HandoffRef): Promise<string> {
  const digest = await sha256Hex(`${ref.approvalId}:${ref.revision}`);
  return `ho-${digest.slice(0, 48)}`;
}

async function loadHandoffClaim(
  ctx: Context,
  approvalId: string,
): Promise<HandoffClaimRow | null> {
  return (
    (await ctx.db
      .prepare(
        "SELECT account, order_id, claimed_at FROM finance_handoffs WHERE owner=? AND approval_id=?",
      )
      .bind(ctx.owner, approvalId)
      .first<HandoffClaimRow>()) ?? null
  );
}

async function loadOrderById(
  ctx: Context,
  accountId: string,
  orderId: string,
): Promise<OrderRow | null> {
  return (
    (await ctx.db
      .prepare(
        `SELECT id, instrument, state, parameters, created_at, voided_qty, updated_at
           FROM paper_orders WHERE owner=? AND account=? AND id=?`,
      )
      .bind(ctx.owner, accountId, orderId)
      .first<OrderRow>()) ?? null
  );
}

function handoffInfo(handoff: VerifiedHandoff, orderId: string | null) {
  return {
    approvalId: handoff.ref.approvalId,
    revision: handoff.ref.revision,
    parametersHash: handoff.ref.parametersHash,
    parametersHashPrefix: handoff.ref.parametersHash.slice(0, 16),
    expiresAt: handoff.expiresAt,
    orderId,
  };
}

/** Read-only-Verifikation der D16-Übergabe; liefert ausschließlich Server-Parameter. */
export async function verifyHandoffData(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<unknown> {
  const handoff = await loadVerifiedHandoff(ctx, body);
  const claim = await loadHandoffClaim(ctx, handoff.ref.approvalId);
  if (claim) {
    const order = await loadOrderById(ctx, claim.account, claim.order_id);
    if (order)
      fail(
        409,
        "handoff_used",
        "Diese Freigabe wurde bereits in eine Paper-Order übernommen.",
      );
  }
  const now = nowSec();
  return {
    handoff: {
      ...handoffInfo(handoff, null),
      tool: HANDOFF_TOOL,
      mode: "paper",
      execution: "draft_only",
      verifiedAt: now,
      expiresInSec: Math.max(0, handoff.expiresAt - now),
      rationale: handoff.rationale,
      parameters: {
        symbol: handoff.draft.symbol,
        side: handoff.draft.side,
        type: handoff.draft.type,
        quantity: handoff.draft.quantityText,
        limitPrice: handoff.draft.limitText,
        stopPrice: handoff.draft.stopText,
        timeInForce: handoff.draft.timeInForce,
      },
    },
  };
}

export async function listAuditEvents(
  ctx: Context,
  rawLimit: string | null,
): Promise<unknown> {
  const parsed = rawLimit === null ? 50 : Number(rawLimit);
  const limit =
    Number.isInteger(parsed) && parsed >= 1 && parsed <= 200 ? parsed : 50;
  const result = await ctx.db
    .prepare(
      `SELECT id, "action", decision, approval_id, order_id, account, detail, created_at
         FROM finance_audit_events WHERE owner=? ORDER BY created_at DESC, id DESC LIMIT CAST(? AS BIGINT)`,
    )
    .bind(ctx.owner, limit)
    .all<{
      id: string;
      action: string;
      decision: string;
      approval_id: string | null;
      order_id: string | null;
      account: string | null;
      detail: string;
      created_at: number;
    }>();
  return {
    events: (result.results ?? []).map((row) => ({
      id: row.id,
      action: row.action,
      decision: row.decision,
      approvalId: row.approval_id,
      orderId: row.order_id,
      accountId: row.account,
      detail: JSON.parse(row.detail) as unknown,
      createdAt: row.created_at,
    })),
  };
}

// ---------------------------------------------------------------------------
// Serverseitig verbindliche, kurzlebige Order-Reviews (inkl. Preisschutz)
// ---------------------------------------------------------------------------

interface ReviewRow {
  id: string;
  account: string;
  mode: AccountMode;
  order_id: string;
  draft: string;
  quote: string | null;
  reference_price: string | null;
  tolerance_bps: string;
  handoff_approval_id: string | null;
  handoff_revision: number | null;
  handoff_parameters_hash: string | null;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
}

interface PriceProtection {
  referencePrice: string;
  referenceBasis: string;
  toleranceBps: string;
  maxPrice: string | null;
  minPrice: string | null;
}

function buildPriceProtection(
  draft: DraftSpec,
  prepared: PreparedQuote,
  toleranceBps: number,
): PriceProtection {
  const buy = draft.side === "buy";
  const reference = buy ? prepared.ask : prepared.bid;
  const tol = new Decimal(toleranceBps);
  const factor = tol.div(10000);
  return {
    referencePrice: priceStr(reference),
    referenceBasis: buy ? "Briefkurs" : "Geldkurs",
    toleranceBps: String(toleranceBps),
    maxPrice: buy ? priceStr(reference.mul(new Decimal(1).plus(factor))) : null,
    minPrice: buy
      ? null
      : priceStr(reference.mul(new Decimal(1).minus(factor))),
  };
}

/** Prüft die nachteilige Kursabweichung gegen den beim Review gespeicherten Schutz. */
function assertPriceProtection(
  review: ReviewRow,
  draft: DraftSpec,
  prepared: PreparedQuote,
): void {
  if (!review.reference_price)
    fail(
      409,
      "review_invalid",
      "Review enthält keine Preisschutzreferenz. Bitte Entwurf erneut prüfen.",
    );
  const reference = new Decimal(review.reference_price);
  const tolerance = new Decimal(review.tolerance_bps);
  const factor = tolerance.div(10000);
  if (draft.side === "buy") {
    const maxPrice = reference.mul(new Decimal(1).plus(factor));
    if (prepared.ask.gt(maxPrice))
      fail(
        409,
        "price_moved",
        `Kurs hat sich nachteilig bewegt: Briefkurs ${priceStr(prepared.ask)} liegt über der Schutzgrenze ${priceStr(maxPrice)} (Referenz ${priceStr(reference)}, Toleranz ${trimZeros(tolerance)} bp). Bitte Entwurf erneut prüfen und bestätigen.`,
        {
          referencePrice: priceStr(reference),
          currentPrice: priceStr(prepared.ask),
          maxPrice: priceStr(maxPrice),
          toleranceBps: trimZeros(tolerance),
        },
      );
  } else {
    const minPrice = reference.mul(new Decimal(1).minus(factor));
    if (prepared.bid.lt(minPrice))
      fail(
        409,
        "price_moved",
        `Kurs hat sich nachteilig bewegt: Geldkurs ${priceStr(prepared.bid)} liegt unter der Schutzgrenze ${priceStr(minPrice)} (Referenz ${priceStr(reference)}, Toleranz ${trimZeros(tolerance)} bp). Bitte Entwurf erneut prüfen und bestätigen.`,
        {
          referencePrice: priceStr(reference),
          currentPrice: priceStr(prepared.bid),
          minPrice: priceStr(minPrice),
          toleranceBps: trimZeros(tolerance),
        },
      );
  }
}

async function loadReviewRow(
  ctx: Context,
  reviewId: string,
): Promise<ReviewRow> {
  const row = await ctx.db
    .prepare(
      `SELECT id, account, mode, order_id, draft, quote, reference_price, tolerance_bps,
              handoff_approval_id, handoff_revision, handoff_parameters_hash,
              created_at, expires_at, consumed_at
         FROM finance_reviews WHERE owner=? AND id=?`,
    )
    .bind(ctx.owner, reviewId)
    .first<ReviewRow>();
  if (!row)
    fail(
      404,
      "review_not_found",
      "Review nicht gefunden. Bitte Entwurf erneut prüfen.",
    );
  return row;
}

function draftFromReview(review: ReviewRow): DraftSpec {
  let parsed: unknown;
  try {
    parsed = JSON.parse(review.draft);
  } catch {
    fail(500, "unavailable", "Gespeichertes Review ist beschädigt.");
  }
  return parseDraft(parsed);
}

function handoffRefFromReview(review: ReviewRow): HandoffRef | null {
  if (
    !review.handoff_approval_id ||
    review.handoff_revision === null ||
    !review.handoff_parameters_hash
  )
    return null;
  return {
    approvalId: review.handoff_approval_id,
    revision: review.handoff_revision,
    parametersHash: review.handoff_parameters_hash,
  };
}

function handoffResultFromRef(
  ref: HandoffRef,
  expiresAt: number,
  orderId: string,
) {
  return {
    approvalId: ref.approvalId,
    revision: ref.revision,
    parametersHash: ref.parametersHash,
    parametersHashPrefix: ref.parametersHash.slice(0, 16),
    expiresAt,
    orderId,
  };
}

export async function reviewOrder(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<unknown> {
  const accountId = parseId(body.accountId, "Konto-ID");
  const account = await loadAccountRow(ctx, accountId);
  let draft: DraftSpec;
  let handoff: VerifiedHandoff | null = null;
  if (body.handoff !== undefined && body.handoff !== null) {
    handoff = await loadVerifiedHandoff(ctx, body.handoff);
    const claim = await loadHandoffClaim(ctx, handoff.ref.approvalId);
    if (claim) {
      const existingOrder = await loadOrderById(
        ctx,
        claim.account,
        claim.order_id,
      );
      if (existingOrder)
        fail(
          409,
          "handoff_used",
          "Diese Freigabe wurde bereits in eine Paper-Order übernommen.",
        );
    }
    draft = handoff.draft;
  } else {
    draft = parseDraft(body.draft);
  }
  // body.quote wird bewusst ignoriert: Kurse kommen ausschließlich serverseitig.
  const prepared = await resolveQuote(ctx, account, draft);
  const reference = draftReference(draft, prepared);
  const snapshot = await getAccountSnapshot(ctx, accountId);
  const estimate = estimateFor(draft, account, reference);
  const checks: Check[] = [];
  const cashNow = new Decimal(snapshot.cash);
  const reservedBuy = reservedCashForOrders(snapshot.orders, cashNow);
  const availableCash = Decimal.max(0, cashNow.minus(reservedBuy));

  if (account.mode === "paper" && prepared) {
    checks.push({
      id: "quote",
      label: "Kurs",
      status: "ok",
      detail: `${prepared.quote.feed} · ${new Date(prepared.quote.time).toISOString()} · ${prepared.quote.currency}`,
    });
  } else {
    checks.push({
      id: "quote",
      label: "Replay",
      status: "ok",
      detail:
        "Ausführung ausschließlich mit geschlossenen Bars bis zur Replay-Uhrzeit; keine Live-Kurse, keine offenen Bars.",
    });
  }

  if (handoff) {
    checks.push({
      id: "handoff",
      label: "Einzelfreigabe",
      status: "ok",
      detail: `Freigabe ${handoff.ref.approvalId} · Revision ${handoff.ref.revision} · Status consumed verifiziert · Ablauf ${new Date(handoff.expiresAt * 1000).toISOString()}. Parameter stammen ausschließlich vom Server; die Order wird erst mit ausdrücklicher Bestätigung angelegt.`,
    });
  }

  if (account.mode === "replay") {
    const clock = account.clock ?? 0;
    const ended = account.replay_end !== null && clock >= account.replay_end;
    checks.push({
      id: "replay_clock",
      label: "Replay-Uhr",
      status: ended ? "error" : "ok",
      detail: ended
        ? "Replay-Ende erreicht; keine neuen Orders mehr."
        : `Replay-Uhr: ${new Date(clock).toISOString()}`,
    });
  }

  const bracketIssue = bracketError(draft, reference ? reference.price : null);
  if (draft.bracket) {
    checks.push({
      id: "bracket",
      label: "Bracket",
      status: bracketIssue ? "error" : "ok",
      detail:
        bracketIssue ??
        `Take-Profit ${draft.bracketText?.takeProfit}, Stop-Loss ${draft.bracketText?.stopLoss}; Ausstiegsorders entstehen erst nach Fills.`,
    });
  }

  if (draft.side === "buy") {
    if (estimate) {
      const required = new Decimal(estimate.total);
      const ok = availableCash.gte(required);
      checks.push({
        id: "buying_power",
        label: "Kaufkraft",
        status: ok ? "ok" : "error",
        detail: ok
          ? `Benötigt ca. ${moneyStr(required)} ${account.currency}, frei verfügbar ${moneyStr(availableCash)} ${account.currency} (Guthaben ${snapshot.cash}, durch offene Orders reserviert ${moneyStr(reservedBuy)}).`
          : `Kaufkraft reicht nicht: benötigt ca. ${moneyStr(required)} ${account.currency}, frei verfügbar ${moneyStr(availableCash)} ${account.currency} (Guthaben ${snapshot.cash}, durch offene Orders reserviert ${moneyStr(reservedBuy)}).`,
      });
    } else if (availableCash.gt(0)) {
      checks.push({
        id: "buying_power",
        label: "Kaufkraft",
        status: "warn",
        detail: `Kein Referenzpreis im Entwurf; die Market-Order reserviert das gesamte freie Guthaben (${moneyStr(availableCash)} ${account.currency}) und wird bei Ausführung anhand der Bar-Liquidität und des Guthabens begrenzt.`,
      });
    } else {
      checks.push({
        id: "buying_power",
        label: "Kaufkraft",
        status: "error",
        detail: `Kein freies Guthaben: Guthaben ${snapshot.cash} ${account.currency}, durch offene Orders reserviert ${moneyStr(reservedBuy)}.`,
      });
    }
  } else {
    const held = new Decimal(
      snapshot.positions.find((p) => p.symbol === draft.symbol)?.quantity ??
        "0",
    );
    const reservedSell = reservedSellForOrders(
      snapshot.orders,
      draft.symbol,
      null,
    );
    const availablePosition = Decimal.max(0, held.minus(reservedSell));
    const ok = availablePosition.gte(draft.quantity);
    checks.push({
      id: "position",
      label: "Bestand",
      status: ok ? "ok" : "error",
      detail: ok
        ? `Verfügbar ${qtyStr(availablePosition)} ${draft.symbol} (Bestand ${qtyStr(held)}, durch offene Verkaufsorders reserviert ${qtyStr(reservedSell)}).`
        : `Bestand reicht nicht: verfügbar ${qtyStr(availablePosition)} ${draft.symbol} nach Reservierungen offener Verkaufsorders (Bestand ${qtyStr(held)}, reserviert ${qtyStr(reservedSell)}), benötigt ${draft.quantityText}.`,
    });
  }

  checks.push({
    id: "currency",
    label: "Währung",
    status: "ok",
    detail: `Konto und Instrument werden in ${account.currency} geführt.`,
  });
  checks.push({
    id: "paper_only",
    label: "Nur Paper",
    status: "ok",
    detail:
      "Interne Simulation ohne Broker-Anbindung. Der Entwurf ist unverbindlich und löst keine Ausführung aus.",
  });

  const valid = checks.every((check) => check.status !== "error");
  const now = nowSec();
  let reviewId: string | null = null;
  let orderId: string | null = null;
  let expiresAt: number | null = null;
  let priceProtection: PriceProtection | null = null;
  if (valid) {
    reviewId = newId();
    orderId = handoff ? await handoffOrderId(handoff.ref) : newId();
    expiresAt = now + reviewTtlSec(ctx.env);
    const tolerance = priceToleranceBps(ctx.env);
    if (account.mode === "paper") {
      if (!prepared) fail(500, "unavailable", "Kurs fehlt.");
      priceProtection = buildPriceProtection(draft, prepared, tolerance);
    }
    const storedDraft = normalizedDraft(draft, account.currency);
    await ctx.db
      .prepare(
        `INSERT INTO finance_reviews(owner, id, account, mode, order_id, draft, quote, reference_price, tolerance_bps, handoff_approval_id, handoff_revision, handoff_parameters_hash, created_at, expires_at, consumed_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`,
      )
      .bind(
        ctx.owner,
        reviewId,
        account.id,
        account.mode,
        orderId,
        JSON.stringify(storedDraft),
        prepared ? JSON.stringify(quoteView(prepared.quote)) : null,
        priceProtection ? priceProtection.referencePrice : null,
        String(account.mode === "paper" ? tolerance : 0),
        handoff ? handoff.ref.approvalId : null,
        handoff ? handoff.ref.revision : null,
        handoff ? handoff.ref.parametersHash : null,
        now,
        expiresAt,
      )
      .run();
  }
  return {
    review: {
      valid,
      reviewId,
      orderId,
      expiresAt,
      draft: normalizedDraft(draft, account.currency),
      checks,
      estimate,
      execution: marketableNow(draft, prepared),
      quoteTime: prepared ? prepared.quote.time : null,
      quote: prepared ? quoteView(prepared.quote) : null,
      priceProtection,
      handoff: handoff
        ? {
            approvalId: handoff.ref.approvalId,
            revision: handoff.ref.revision,
            parametersHash: handoff.ref.parametersHash,
            expiresAt: handoff.expiresAt,
          }
        : null,
      reviewedAt: now,
    },
  };
}

// ---------------------------------------------------------------------------
// Order engine
// ---------------------------------------------------------------------------

interface EngineOrder {
  id: string;
  state: OrderState;
  params: OrderParams;
  voided: Decimal;
  filled: Decimal;
  fillCount: number;
  createdAt: number;
  updatedAt: number;
  touched: boolean;
  isNew: boolean;
}

interface EngineFill {
  orderId: string;
  id: string;
  price: string;
  quantity: string;
  fee: string;
  atSec: number;
}

interface EngineState {
  account: AccountRow;
  cash: Decimal;
  positions: Map<string, Decimal>;
  orders: Map<string, EngineOrder>;
  newFills: EngineFill[];
  newOrders: EngineOrder[];
  touched: Set<string>;
}

function buildEngineState(
  account: AccountRow,
  orderRows: OrderRow[],
  fillRows: FillRow[],
): EngineState {
  const state: EngineState = {
    account,
    cash: new Decimal(account.capital),
    positions: new Map(),
    orders: new Map(),
    newFills: [],
    newOrders: [],
    touched: new Set(),
  };
  const paramsById = new Map<string, OrderParams>();
  for (const row of orderRows) {
    const params = parseParams(row.parameters);
    paramsById.set(row.id, params);
    state.orders.set(row.id, {
      id: row.id,
      state: row.state,
      params,
      voided: new Decimal(row.voided_qty || "0"),
      filled: new Decimal(0),
      fillCount: 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      touched: false,
      isNew: false,
    });
  }
  const sorted = fillRows
    .slice()
    .sort(
      (a, b) =>
        a.filled_at - b.filled_at ||
        cmp(a.order_id, b.order_id) ||
        cmp(a.id, b.id),
    );
  for (const fill of sorted) {
    const params = paramsById.get(fill.order_id);
    const order = state.orders.get(fill.order_id);
    if (!params || !order) continue;
    const price = new Decimal(fill.price);
    const qty = new Decimal(fill.quantity);
    const fee = new Decimal(fill.fee);
    order.filled = order.filled.plus(qty);
    order.fillCount += 1;
    applyBalances(state, params, price, qty, fee);
  }
  return state;
}

function applyBalances(
  state: EngineState,
  params: OrderParams,
  price: Decimal,
  qty: Decimal,
  fee: Decimal,
): void {
  const amount = moneyValue(price.mul(qty));
  const held = state.positions.get(params.symbol) ?? new Decimal(0);
  if (params.side === "buy") {
    state.cash = state.cash.minus(amount).minus(fee);
    state.positions.set(params.symbol, held.plus(qty));
  } else {
    state.cash = state.cash.plus(amount).minus(fee);
    const next = held.minus(qty);
    state.positions.set(params.symbol, next.gt(0) ? next : new Decimal(0));
  }
}

function remainingOf(order: EngineOrder): Decimal {
  const quantity = new Decimal(order.params.quantity);
  const remaining = quantity.minus(order.filled).minus(order.voided);
  return remaining.gt(0) ? remaining : new Decimal(0);
}

function isActive(order: EngineOrder): boolean {
  return order.state === "open" || order.state === "partial";
}

function expireDayOrders(state: EngineState, day: string, atSec: number): void {
  for (const order of state.orders.values()) {
    if (!isActive(order)) continue;
    if (order.params.timeInForce !== "day") continue;
    if (order.params.placedDay >= day) continue;
    const remaining = remainingOf(order);
    if (remaining.gt(0)) order.voided = order.voided.plus(remaining);
    order.state = "expired";
    order.params = { ...order.params, reason: "day_expired" };
    order.updatedAt = atSec;
    order.touched = true;
    state.touched.add(order.id);
  }
}

function maxAffordableQty(
  cash: Decimal,
  price: Decimal,
  feeRate: Decimal,
): Decimal {
  if (cash.lte(0) || price.lte(0)) return new Decimal(0);
  let qty = cash
    .div(price.mul(feeRate.plus(1)))
    .toDecimalPlaces(QTY_DP, Decimal.ROUND_DOWN);
  if (qty.lte(0)) return new Decimal(0);
  const step = new Decimal(10).pow(-QTY_DP);
  const unitCost = price.mul(feeRate.plus(1));
  for (let i = 0; i < 60 && qty.gt(0); i++) {
    const amount = moneyValue(price.mul(qty));
    const fee = moneyValue(amount.mul(feeRate));
    const total = amount.plus(fee);
    if (total.lte(cash)) break;
    const excess = total.minus(cash);
    const reduce = excess
      .div(unitCost)
      .toDecimalPlaces(QTY_DP, Decimal.ROUND_UP)
      .plus(step);
    qty = qty.minus(reduce).toDecimalPlaces(QTY_DP, Decimal.ROUND_DOWN);
  }
  return qty.gt(0) ? qty : new Decimal(0);
}

interface EngineEvent {
  kind: "quote" | "bar";
  symbol: string;
  /** Ereigniszeit: bei Quote quote.time, bei Bar die Bar-Schlusszeit (ms). */
  timeMs: number;
  atSec: number;
  quote?: MarketQuote;
  bar?: MarketBar;
  /** Öffnungszeit der Bar (nur kind="bar"); Orders dürfen erst ab Öffnung handeln. */
  barOpenMs?: number;
  placementOrderId?: string;
}

function priceForOrder(order: EngineOrder, event: EngineEvent): Decimal | null {
  const params = order.params;
  const limit =
    params.limitPrice !== null ? new Decimal(params.limitPrice) : null;
  const stop = params.stopPrice !== null ? new Decimal(params.stopPrice) : null;
  const slip = new Decimal(params.slippageBps).div(10000);
  const buy = params.side === "buy";
  let base: Decimal | null = null;
  if (event.kind === "quote" && event.quote) {
    const ref = buy
      ? new Decimal(event.quote.ask)
      : new Decimal(event.quote.bid);
    if (params.type === "market") base = ref;
    else if (params.type === "limit" && limit) {
      if (buy ? ref.lte(limit) : ref.gte(limit)) base = ref;
    } else if (params.type === "stop" && stop) {
      if (buy ? ref.gte(stop) : ref.lte(stop)) base = ref;
    }
  } else if (event.kind === "bar" && event.bar) {
    const bar = event.bar;
    if (params.type === "market") base = bar.open;
    else if (params.type === "limit" && limit) {
      if (buy) {
        if (bar.low.lte(limit)) base = bar.open.lte(limit) ? bar.open : limit;
      } else if (bar.high.gte(limit)) {
        base = bar.open.gte(limit) ? bar.open : limit;
      }
    } else if (params.type === "stop" && stop) {
      if (buy) {
        if (bar.high.gte(stop)) base = bar.open.gte(stop) ? bar.open : stop;
      } else if (bar.low.lte(stop)) {
        base = bar.open.lte(stop) ? bar.open : stop;
      }
    }
  }
  if (base === null) return null;
  let exec = buy
    ? base.mul(new Decimal(1).plus(slip))
    : base.mul(new Decimal(1).minus(slip));
  exec = priceValue(exec);
  if (params.type === "limit" && limit) {
    exec = buy ? Decimal.min(exec, limit) : Decimal.max(exec, limit);
  }
  return exec.gt(0) ? exec : null;
}

function childParams(
  parent: OrderParams,
  parentOrderId: string,
  siblingId: string,
  leg: "takeProfit" | "stopLoss",
  quantity: string,
  event: EngineEvent,
): OrderParams {
  const isTp = leg === "takeProfit";
  return {
    version: 1,
    symbol: parent.symbol,
    side: "sell",
    type: isTp ? "limit" : "stop",
    quantity,
    limitPrice: isTp ? (parent.bracket?.takeProfit ?? null) : null,
    stopPrice: isTp ? null : (parent.bracket?.stopLoss ?? null),
    bracket: null,
    timeInForce: "gtc",
    feeBps: parent.feeBps,
    slippageBps: parent.slippageBps,
    participationBps: parent.participationBps,
    currency: parent.currency,
    quoteTime: null,
    quotePrice: null,
    quoteBid: null,
    quoteAsk: null,
    quoteFeed: null,
    placedQuoteTime: event.kind === "quote" ? event.timeMs : null,
    placedClock: event.kind === "bar" ? event.timeMs : null,
    placedDay: utcDayFromMs(event.timeMs),
    draftId: null,
    parentId: parentOrderId,
    ocoSibling: siblingId,
    leg,
    reason: null,
  };
}

function runEvent(state: EngineState, event: EngineEvent): void {
  const eventDay = utcDayFromMs(event.timeMs);
  expireDayOrders(state, eventDay, event.atSec);

  const candidates: EngineOrder[] = [];
  for (const order of state.orders.values()) {
    if (!isActive(order)) continue;
    if (order.params.symbol !== event.symbol) continue;
    if (event.placementOrderId) {
      if (order.id !== event.placementOrderId) continue;
    } else if (event.kind === "quote") {
      if (
        order.params.placedQuoteTime !== null &&
        event.timeMs <= order.params.placedQuoteTime
      )
        continue;
    } else {
      // Replay: nur Bars, die nach dem Orderzeitpunkt (oder exakt zu ihm)
      // geöffnet haben. Bars, die vor der Order öffneten, sind nicht handelbar.
      const openMs = event.barOpenMs ?? event.timeMs;
      if (
        order.params.placedClock !== null &&
        openMs < order.params.placedClock
      )
        continue;
    }
    if (remainingOf(order).lte(0)) continue;
    candidates.push(order);
  }
  const priority: Record<OrderLeg, number> = {
    stopLoss: 0,
    takeProfit: 1,
    entry: 2,
  };
  candidates.sort(
    (a, b) =>
      priority[a.params.leg] - priority[b.params.leg] ||
      a.createdAt - b.createdAt ||
      cmp(a.id, b.id),
  );
  // Ein OCO-Geschwister, das im selben Ereignis durch eine Füllung reduziert
  // wurde, wird nicht zusätzlich im selben Bar/Kurs ausgeführt (Ambiguität).
  const skippedThisEvent = new Set<string>();

  for (const order of candidates) {
    if (!isActive(order)) continue;
    if (skippedThisEvent.has(order.id)) continue;
    const remaining = remainingOf(order);
    if (remaining.lte(0)) continue;
    const params = order.params;
    const price = priceForOrder(order, event);
    if (price === null) continue;

    let liquidityCap = remaining;
    if (event.kind === "bar" && event.bar) {
      const participation = new Decimal(params.participationBps).div(10000);
      liquidityCap = event.bar.volume
        .mul(participation)
        .toDecimalPlaces(QTY_DP, Decimal.ROUND_DOWN);
      if (liquidityCap.lte(0)) continue;
    }
    let qty = Decimal.min(remaining, liquidityCap);
    const feeRate = new Decimal(params.feeBps).div(10000);
    let fillCashCap: Decimal | null = null;
    if (params.side === "buy") {
      // Reservierungen anderer offener Kauforders bleiben unangetastet.
      const reservedOthers = reservedCashForEngine(state, order.id);
      fillCashCap = Decimal.max(0, state.cash.minus(reservedOthers));
      if (fillCashCap.lte(0)) continue;
      const affordable = maxAffordableQty(fillCashCap, price, feeRate);
      qty = Decimal.min(qty, affordable);
    } else {
      // Reservierte Stücke anderer offener Verkaufsgruppen bleiben unangetastet.
      const ownGroup = sellReservationGroup(order.id, params.ocoSibling);
      const reservedOthers = reservedSellForEngine(
        state,
        params.symbol,
        ownGroup,
      );
      const position = state.positions.get(params.symbol) ?? new Decimal(0);
      const available = Decimal.max(0, position.minus(reservedOthers));
      qty = Decimal.min(qty, available);
    }
    qty = qty.toDecimalPlaces(QTY_DP, Decimal.ROUND_DOWN);
    if (qty.lte(0)) continue;

    let amount = moneyValue(price.mul(qty));
    let fee = moneyValue(amount.mul(feeRate));
    if (params.side === "buy" && fillCashCap) {
      const step = new Decimal(10).pow(-QTY_DP);
      const unitCost = price.mul(feeRate.plus(1));
      for (let guard = 0; guard < 60 && qty.gt(0); guard++) {
        if (amount.plus(fee).lte(fillCashCap)) break;
        const excess = amount.plus(fee).minus(fillCashCap);
        const reduce = excess
          .div(unitCost)
          .toDecimalPlaces(QTY_DP, Decimal.ROUND_UP)
          .plus(step);
        qty = qty.minus(reduce).toDecimalPlaces(QTY_DP, Decimal.ROUND_DOWN);
        if (qty.lte(0)) break;
        amount = moneyValue(price.mul(qty));
        fee = moneyValue(amount.mul(feeRate));
      }
      if (qty.lte(0) || amount.plus(fee).gt(fillCashCap)) continue;
    }

    const fillId = `${order.id}:${event.timeMs}`;
    state.newFills.push({
      orderId: order.id,
      id: fillId,
      price: priceStr(price),
      quantity: qtyStr(qty),
      fee: moneyStr(fee),
      atSec: event.atSec,
    });
    order.filled = order.filled.plus(qty);
    order.fillCount += 1;
    applyBalances(state, params, price, qty, fee);

    // OCO: Füllung einer Ausstiegsorder reduziert die verbleibende Menge des Geschwisters.
    if (params.ocoSibling) {
      const sibling = state.orders.get(params.ocoSibling);
      if (sibling && isActive(sibling)) {
        const siblingRemaining = remainingOf(sibling);
        const reduce = Decimal.min(qty, siblingRemaining);
        if (reduce.gt(0)) {
          sibling.voided = sibling.voided.plus(reduce);
          sibling.touched = true;
          sibling.updatedAt = event.atSec;
          if (remainingOf(sibling).lte(0)) {
            sibling.state = "cancelled";
            sibling.params = { ...sibling.params, reason: "oco" };
          }
          state.touched.add(sibling.id);
          skippedThisEvent.add(sibling.id);
        }
      }
    }

    // Bracket: je Einstiegs-Fill entsteht ein OCO-Paar aus Take-Profit und Stop-Loss.
    if (params.leg === "entry" && params.bracket && params.side === "buy") {
      const seq = order.fillCount;
      const tpId = `${order.id}-tp${seq}`;
      const slId = `${order.id}-sl${seq}`;
      if (!state.orders.has(tpId) && !state.orders.has(slId)) {
        const qtyText = qtyStr(qty);
        const tpParams = childParams(
          params,
          order.id,
          slId,
          "takeProfit",
          qtyText,
          event,
        );
        const slParams = childParams(
          params,
          order.id,
          tpId,
          "stopLoss",
          qtyText,
          event,
        );
        const tpOrder: EngineOrder = {
          id: tpId,
          state: "open",
          params: tpParams,
          voided: new Decimal(0),
          filled: new Decimal(0),
          fillCount: 0,
          createdAt: event.atSec,
          updatedAt: event.atSec,
          touched: false,
          isNew: true,
        };
        const slOrder: EngineOrder = {
          id: slId,
          state: "open",
          params: slParams,
          voided: new Decimal(0),
          filled: new Decimal(0),
          fillCount: 0,
          createdAt: event.atSec,
          updatedAt: event.atSec,
          touched: false,
          isNew: true,
        };
        state.orders.set(tpId, tpOrder);
        state.orders.set(slId, slOrder);
        state.newOrders.push(tpOrder, slOrder);
      }
    }

    const left = remainingOf(order);
    if (left.lte(0)) {
      order.state = order.filled.gt(0) ? "filled" : "cancelled";
      if (order.state === "filled")
        order.params = { ...order.params, reason: null };
    } else {
      order.state = "partial";
    }
    order.updatedAt = event.atSec;
    order.touched = true;
    state.touched.add(order.id);
  }
}

// ---------------------------------------------------------------------------
// Transaktionale Schreibsperre je Konto (PostgreSQL-Batch + Version/Token-Guard)
// ---------------------------------------------------------------------------

interface TxnExtra {
  sql: string;
  binds: string[];
}

interface TxnGuard {
  owner: string;
  accountId: string;
  token: string;
  extras: TxnExtra[];
}

/**
 * Bedingung, die jede Folgeanweisung eines geschützten Batches erfüllen muss:
 * Der Guard-Update hat lock_token auf die einmalige Transaktions-ID gesetzt.
 * Schlägt der Guard fehl (Version veraltet), bleibt lock_token fremd und alle
 * Folgeanweisungen werden zu No-Ops; der Batch enthält dann keine Teilbuchungen.
 */
function guardWhere(guard: TxnGuard): { sql: string; binds: string[] } {
  const binds: string[] = [guard.owner, guard.accountId, guard.token];
  let sql =
    "EXISTS (SELECT 1 FROM paper_accounts WHERE owner=? AND id=? AND lock_token=?)";
  for (const extra of guard.extras) {
    sql += ` AND ${extra.sql}`;
    binds.push(...extra.binds);
  }
  return { sql, binds };
}

function withExtra(guard: TxnGuard, sql: string, binds: string[]): TxnGuard {
  return { ...guard, extras: [...guard.extras, { sql, binds }] };
}

function orderWriteTokenGuard(guard: TxnGuard, orderId: string): TxnGuard {
  return withExtra(
    guard,
    "EXISTS (SELECT 1 FROM paper_orders WHERE owner=? AND account=? AND id=? AND write_token=?)",
    [guard.owner, guard.accountId, orderId, guard.token],
  );
}

function claimTokenGuard(guard: TxnGuard, approvalId: string): TxnGuard {
  return withExtra(
    guard,
    "EXISTS (SELECT 1 FROM finance_handoffs WHERE owner=? AND approval_id=? AND claim_token=?)",
    [guard.owner, approvalId, guard.token],
  );
}

function guardStatement(
  ctx: Context,
  accountId: string,
  expectedVersion: number,
  token: string,
): PreparedStatement {
  return ctx.db
    .prepare(
      "UPDATE paper_accounts SET version = version + 1, lock_token = ? WHERE owner=? AND id=? AND version=?",
    )
    .bind(token, ctx.owner, accountId, expectedVersion);
}

function markStatement(
  ctx: Context,
  accountId: string,
  kind: string,
  key: string,
  guard: TxnGuard,
): PreparedStatement {
  const g = guardWhere(guard);
  return ctx.db
    .prepare(
      `INSERT INTO finance_paper_marks(owner, account, kind, "key", created_at)
       SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS BIGINT)
        WHERE ${g.sql}
       ON CONFLICT (owner, account, kind, "key") DO NOTHING`,
    )
    .bind(ctx.owner, accountId, kind, key, nowSec(), ...g.binds);
}

function engineStatements(
  ctx: Context,
  state: EngineState,
  mark: { kind: string; key: string } | null,
  clock: number | null,
  guard: TxnGuard,
): PreparedStatement[] {
  const statements: PreparedStatement[] = [];
  if (mark)
    statements.push(
      markStatement(ctx, state.account.id, mark.kind, mark.key, guard),
    );
  // Bracket-Kinder zuerst einfügen, damit Fills aus späteren Ereignissen
  // derselben Anfrage (z. B. mehrere Replay-Bars) den Fremdschlüssel erfüllen.
  for (const order of state.newOrders) {
    const g = guardWhere(guard);
    statements.push(
      ctx.db
        .prepare(
          `INSERT INTO paper_orders(owner, account, id, instrument, state, parameters, created_at, voided_qty, updated_at, write_token)
           SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT),
                  CAST(? AS TEXT), CAST(? AS BIGINT), CAST(? AS TEXT), CAST(? AS BIGINT), CAST(? AS TEXT)
            WHERE ${g.sql}
           ON CONFLICT (owner, account, id) DO NOTHING`,
        )
        .bind(
          ctx.owner,
          state.account.id,
          order.id,
          order.params.symbol,
          order.state,
          JSON.stringify(order.params),
          order.createdAt,
          qtyStr(order.voided),
          order.updatedAt,
          guard.token,
          ...g.binds,
        ),
    );
  }
  for (const fill of state.newFills) {
    const g = guardWhere(guard);
    statements.push(
      ctx.db
        .prepare(
          `INSERT INTO paper_fills(owner, account, order_id, id, price, quantity, fee, filled_at)
           SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT),
                  CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS BIGINT)
            WHERE ${g.sql}
           ON CONFLICT (owner, account, order_id, id) DO NOTHING`,
        )
        .bind(
          ctx.owner,
          state.account.id,
          fill.orderId,
          fill.id,
          fill.price,
          fill.quantity,
          fill.fee,
          fill.atSec,
          ...g.binds,
        ),
    );
  }
  for (const id of state.touched) {
    const order = state.orders.get(id);
    if (!order) continue;
    const g = guardWhere(guard);
    statements.push(
      ctx.db
        .prepare(
          `UPDATE paper_orders SET state=?, parameters=?, voided_qty=?, updated_at=?
             WHERE owner=? AND account=? AND id=? AND ${g.sql}`,
        )
        .bind(
          order.state,
          JSON.stringify(order.params),
          qtyStr(order.voided),
          order.updatedAt,
          ctx.owner,
          state.account.id,
          id,
          ...g.binds,
        ),
    );
  }
  if (clock !== null) {
    const g = guardWhere(guard);
    statements.push(
      ctx.db
        .prepare(
          `UPDATE paper_accounts SET clock=? WHERE owner=? AND id=? AND (clock IS NULL OR clock < ?) AND ${g.sql}`,
        )
        .bind(clock, ctx.owner, state.account.id, clock, ...g.binds),
    );
  }
  return statements;
}

function draftSignature(draft: DraftSpec): string {
  return JSON.stringify([
    draft.symbol,
    draft.side,
    draft.type,
    draft.quantityText,
    draft.limitText,
    draft.stopText,
    draft.bracketText,
    draft.timeInForce,
    draft.draftId,
  ]);
}

export async function placeOrder(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<unknown> {
  // Verbindliche Bestätigung ausschließlich über eine serverseitig gespeicherte,
  // kurzlebige Review-ID. draft/quote/handoff werden hier nicht vom Client gelesen.
  const reviewId = parseId(body.reviewId, "Review-ID");
  for (let attempt = 0; attempt < 3; attempt++) {
    const review = await loadReviewRow(ctx, reviewId);
    const account = await loadAccountRow(ctx, review.account);
    if (review.mode !== account.mode)
      fail(
        409,
        "review_invalid",
        "Review passt nicht zum Kontotyp. Bitte Entwurf erneut prüfen.",
      );
    const existing = await loadOrderById(ctx, review.account, review.order_id);
    if (existing) {
      const ref = handoffRefFromReview(review);
      if (ref) {
        const claim = await loadHandoffClaim(ctx, ref.approvalId);
        if (claim && claim.account !== review.account)
          fail(
            409,
            "handoff_used",
            "Diese Freigabe wurde bereits in einem anderen Paper-Konto verwendet.",
          );
      }
      return {
        duplicate: true,
        orderId: existing.id,
        ...(ref
          ? {
              handoff: handoffResultFromRef(
                ref,
                review.expires_at,
                existing.id,
              ),
            }
          : {}),
        fills: [],
        snapshot: await getAccountSnapshot(ctx, review.account),
      };
    }
    if (review.consumed_at !== null)
      fail(
        409,
        "conflict",
        "Review wurde bereits verarbeitet, aber keine Order gefunden.",
      );
    const now = nowSec();
    if (now >= review.expires_at)
      fail(
        409,
        "review_expired",
        `Review ist abgelaufen (gültig bis ${new Date(review.expires_at * 1000).toISOString()}). Bitte Entwurf erneut prüfen und bestätigen.`,
        { expiresAt: review.expires_at },
      );
    const draft = draftFromReview(review);
    // D16-Freigabe erneut serverseitig prüfen (Eigentümer, Status, Revision, Hash, Frist).
    let handoff: VerifiedHandoff | null = null;
    const ref = handoffRefFromReview(review);
    if (ref) {
      handoff = await loadVerifiedHandoff(ctx, ref);
      if (
        draftSignature(handoff.draft) !==
        draftSignature({ ...draft, draftId: handoff.draft.draftId })
      )
        fail(
          409,
          "handoff_mismatch",
          "Freigabe-Parameter weichen vom gespeicherten Review ab. Bitte erneut prüfen.",
        );
      const claim = await loadHandoffClaim(ctx, ref.approvalId);
      if (claim) {
        const claimedOrder = await loadOrderById(
          ctx,
          claim.account,
          claim.order_id,
        );
        if (claimedOrder) {
          if (claim.account !== review.account)
            fail(
              409,
              "handoff_used",
              "Diese Freigabe wurde bereits in einem anderen Paper-Konto verwendet.",
            );
          return {
            duplicate: true,
            orderId: claimedOrder.id,
            handoff: handoffResultFromRef(
              ref,
              handoff.expiresAt,
              claimedOrder.id,
            ),
            fills: [],
            snapshot: await getAccountSnapshot(ctx, review.account),
          };
        }
        fail(
          409,
          "handoff_pending",
          "Freigabe wird bereits bestätigt. Bitte Status neu laden.",
        );
      }
    }
    if (account.mode === "replay") draft.currency = account.currency;
    // Frischer serverseitiger Kurs + Preisschutz (Paper); Replay ohne Kurs.
    let prepared: PreparedQuote | null = null;
    if (account.mode === "paper") {
      prepared = await resolveQuote(ctx, account, draft);
      if (!prepared) fail(500, "unavailable", "Kurs fehlt.");
      assertPriceProtection(review, draft, prepared);
    } else if (
      account.replay_end !== null &&
      account.clock !== null &&
      account.clock >= account.replay_end
    ) {
      fail(
        409,
        "replay_ended",
        "Replay-Ende erreicht; keine neuen Orders mehr.",
      );
    }
    const reference = draftReference(draft, prepared);
    const bracketIssue = bracketError(
      draft,
      reference ? reference.price : null,
    );
    if (bracketIssue)
      fail(422, "invalid_draft", bracketIssue, { errors: [bracketIssue] });

    const snapshot = await getAccountSnapshot(ctx, review.account);
    const cashNow = new Decimal(snapshot.cash);
    const reservedBuy = reservedCashForOrders(snapshot.orders, cashNow);
    const availableCash = Decimal.max(0, cashNow.minus(reservedBuy));
    if (draft.side === "buy") {
      const estimate = estimateFor(draft, account, reference);
      if (estimate) {
        const required = new Decimal(estimate.total);
        if (availableCash.lt(required))
          fail(
            422,
            "insufficient_funds",
            `Kaufkraft reicht nicht: benötigt ${moneyStr(required)} ${account.currency}, frei verfügbar ${moneyStr(availableCash)} ${account.currency} (Guthaben ${snapshot.cash}, durch offene Orders reserviert ${moneyStr(reservedBuy)}).`,
          );
      } else if (availableCash.lte(0)) {
        fail(
          422,
          "insufficient_funds",
          `Kein freies Guthaben für die Market-Order: Guthaben ${snapshot.cash} ${account.currency}, durch offene Orders reserviert ${moneyStr(reservedBuy)}.`,
        );
      }
    } else {
      const held = new Decimal(
        snapshot.positions.find((p) => p.symbol === draft.symbol)?.quantity ??
          "0",
      );
      const reservedSell = reservedSellForOrders(
        snapshot.orders,
        draft.symbol,
        null,
      );
      const availablePosition = Decimal.max(0, held.minus(reservedSell));
      if (availablePosition.lt(draft.quantity))
        fail(
          422,
          "insufficient_position",
          `Bestand reicht nicht: verfügbar ${qtyStr(availablePosition)} ${draft.symbol} nach Reservierungen offener Verkaufsorders (Bestand ${qtyStr(held)}, reserviert ${qtyStr(reservedSell)}), benötigt ${draft.quantityText}.`,
        );
    }

    const currency = prepared ? prepared.quote.currency : account.currency;
    const params: OrderParams = {
      version: 1,
      symbol: draft.symbol,
      side: draft.side,
      type: draft.type,
      quantity: draft.quantityText,
      limitPrice: draft.limitText,
      stopPrice: draft.stopText,
      bracket: draft.bracketText,
      timeInForce: draft.timeInForce,
      feeBps: account.fee_bps,
      slippageBps: account.slippage_bps,
      participationBps: account.participation_bps,
      currency,
      quoteTime: prepared ? prepared.quote.time : null,
      quotePrice: prepared ? prepared.quote.price : null,
      quoteBid: prepared ? prepared.quote.bid : null,
      quoteAsk: prepared ? prepared.quote.ask : null,
      quoteFeed: prepared ? prepared.quote.feed : null,
      placedQuoteTime: prepared ? prepared.quote.time : null,
      placedClock: account.mode === "replay" ? account.clock : null,
      placedDay: prepared
        ? utcDayFromMs(prepared.quote.time)
        : utcDayFromMs(account.clock ?? nowMs()),
      draftId: draft.draftId,
      parentId: null,
      ocoSibling: null,
      leg: "entry",
      reason: null,
    };

    const token = newId();
    const baseGuard: TxnGuard = {
      owner: ctx.owner,
      accountId: review.account,
      token,
      extras: [],
    };
    // Data retrieval can outlast the review. Check both deadlines again
    // inside the write batch, before any claim, fill, or audit entry.
    const deadline = Math.min(
      review.expires_at,
      handoff?.expiresAt ?? review.expires_at,
    );
    const statements: PreparedStatement[] = [
      ctx.db
        .prepare(
          "UPDATE paper_accounts SET version=version+1, lock_token=? WHERE owner=? AND id=? AND version=? AND CAST(FLOOR(EXTRACT(EPOCH FROM clock_timestamp())) AS BIGINT) < CAST(? AS BIGINT)",
        )
        .bind(token, ctx.owner, review.account, account.version, deadline),
    ];
    let claimGuard: TxnGuard | null = null;
    if (handoff) {
      const g = guardWhere(baseGuard);
      statements.push(
        ctx.db
          .prepare(
            `INSERT INTO finance_handoffs(owner, approval_id, revision, parameters_hash, parameters, tool, account, order_id, claimed_at, claim_token)
             SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS BIGINT), CAST(? AS TEXT), CAST(? AS TEXT),
                    CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS BIGINT), CAST(? AS TEXT)
              WHERE ${g.sql}
             ON CONFLICT (owner, approval_id) DO NOTHING`,
          )
          .bind(
            ctx.owner,
            handoff.ref.approvalId,
            handoff.ref.revision,
            handoff.ref.parametersHash,
            handoff.parametersJson,
            HANDOFF_TOOL,
            review.account,
            review.order_id,
            now,
            token,
            ...g.binds,
          ),
      );
      claimGuard = claimTokenGuard(baseGuard, handoff.ref.approvalId);
    }
    const orderGuard = claimGuard ?? baseGuard;
    const og = guardWhere(orderGuard);
    const orderInsertIndex = statements.length;
    statements.push(
      ctx.db
        .prepare(
          `INSERT INTO paper_orders(owner, account, id, instrument, state, parameters, created_at, voided_qty, updated_at, write_token)
           SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT),
                  CAST(? AS TEXT), CAST(? AS BIGINT), CAST(? AS TEXT), CAST(? AS BIGINT), CAST(? AS TEXT)
            WHERE ${og.sql}
           ON CONFLICT (owner, account, id) DO NOTHING`,
        )
        .bind(
          ctx.owner,
          review.account,
          review.order_id,
          draft.symbol,
          "open",
          JSON.stringify(params),
          now,
          "0",
          now,
          token,
          ...og.binds,
        ),
    );
    const rootTokenGuard = orderWriteTokenGuard(orderGuard, review.order_id);
    let state: EngineState | null = null;
    let newFills: EngineFill[] = [];
    if (account.mode === "paper") {
      if (!prepared) fail(500, "unavailable", "Kurs fehlt.");
      const orderRows = await loadOrderRows(ctx, review.account);
      const fillRows = await loadFillRows(ctx, review.account);
      state = buildEngineState(account, orderRows, fillRows);
      state.orders.set(review.order_id, {
        id: review.order_id,
        state: "open",
        params,
        voided: new Decimal(0),
        filled: new Decimal(0),
        fillCount: 0,
        createdAt: now,
        updatedAt: now,
        touched: false,
        isNew: false,
      });
      runEvent(state, {
        kind: "quote",
        symbol: draft.symbol,
        timeMs: prepared.quote.time,
        atSec: now,
        quote: prepared.quote,
        placementOrderId: review.order_id,
      });
      newFills = state.newFills;
      statements.push(
        ...engineStatements(ctx, state, null, null, rootTokenGuard),
      );
    }
    if (handoff) {
      const finalOrder = state ? state.orders.get(review.order_id) : null;
      const finalState: OrderState = finalOrder ? finalOrder.state : "open";
      const detail = JSON.stringify({
        approvalId: handoff.ref.approvalId,
        revision: handoff.ref.revision,
        parametersHashPrefix: handoff.ref.parametersHash.slice(0, 16),
        accountId: review.account,
        mode: account.mode,
        orderId: review.order_id,
        reviewId: review.id,
        symbol: draft.symbol,
        side: draft.side,
        type: draft.type,
        quantity: draft.quantityText,
        timeInForce: draft.timeInForce,
        orderState: finalState,
        fills: newFills.length,
      });
      const ag = guardWhere(rootTokenGuard);
      statements.push(
        ctx.db
          .prepare(
            `INSERT INTO finance_audit_events(owner, id, "action", decision, approval_id, order_id, account, detail, created_at)
             SELECT CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT),
                    CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS TEXT), CAST(? AS BIGINT)
              WHERE ${ag.sql}
             ON CONFLICT DO NOTHING`,
          )
          .bind(
            ctx.owner,
            newId(),
            "paper.order.handoff",
            "confirmed",
            handoff.ref.approvalId,
            review.order_id,
            review.account,
            detail,
            now,
            ...ag.binds,
          ),
      );
    }
    {
      const rg = guardWhere(rootTokenGuard);
      statements.push(
        ctx.db
          .prepare(
            `UPDATE finance_reviews SET consumed_at=? WHERE owner=? AND id=? AND consumed_at IS NULL AND ${rg.sql}`,
          )
          .bind(now, ctx.owner, review.id, ...rg.binds),
      );
    }
    const results = await ctx.db.batch(statements);
    // Guard-Konflikt: Alle Folgeanweisungen waren No-Ops (keine Teilbuchungen).
    if (results[0]?.meta.changes !== 1) continue;
    if (handoff) {
      const claimChanges = results[1]?.meta.changes ?? 0;
      if (claimChanges !== 1) {
        const claim = await loadHandoffClaim(ctx, handoff.ref.approvalId);
        if (claim) {
          const claimedOrder = await loadOrderById(
            ctx,
            claim.account,
            claim.order_id,
          );
          if (claimedOrder) {
            if (claim.account !== review.account)
              fail(
                409,
                "handoff_used",
                "Diese Freigabe wurde bereits in einem anderen Paper-Konto verwendet.",
              );
            return {
              duplicate: true,
              orderId: claimedOrder.id,
              handoff: handoffResultFromRef(
                handoff.ref,
                handoff.expiresAt,
                claimedOrder.id,
              ),
              fills: [],
              snapshot: await getAccountSnapshot(ctx, review.account),
            };
          }
          fail(
            409,
            "handoff_pending",
            "Freigabe wird bereits bestätigt. Bitte Status neu laden.",
          );
        }
        fail(409, "conflict", "Freigabe konnte nicht übernommen werden.");
      }
    }
    const orderChanges = results[orderInsertIndex]?.meta.changes ?? 0;
    if (orderChanges !== 1) {
      const existingOrder = await loadOrderById(
        ctx,
        review.account,
        review.order_id,
      );
      if (existingOrder)
        return {
          duplicate: true,
          orderId: existingOrder.id,
          ...(handoff
            ? {
                handoff: handoffResultFromRef(
                  handoff.ref,
                  handoff.expiresAt,
                  existingOrder.id,
                ),
              }
            : {}),
          fills: [],
          snapshot: await getAccountSnapshot(ctx, review.account),
        };
      fail(409, "conflict", "Order konnte nicht angelegt werden.");
    }
    return {
      duplicate: false,
      orderId: review.order_id,
      ...(handoff
        ? {
            handoff: handoffResultFromRef(
              handoff.ref,
              handoff.expiresAt,
              review.order_id,
            ),
          }
        : {}),
      fills: newFills,
      snapshot: await getAccountSnapshot(ctx, review.account),
    };
  }
  fail(
    409,
    "conflict",
    "Konto wurde parallel geändert. Bitte Bestätigung erneut senden (idempotent, keine Doppelbuchung).",
  );
}

export async function processOrders(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<unknown> {
  const accountId = parseId(body.accountId, "Konto-ID");
  const initial = await loadAccountRow(ctx, accountId);
  if (initial.mode !== "paper")
    fail(
      422,
      "wrong_mode",
      "Live-Verarbeitung ist nur für Paper-Konten zulässig; Replay nutzt die Replay-Uhr.",
    );
  // Client-Kurse (body.quotes) werden ignoriert. Verbindliche Kurse kommen
  // ausschließlich serverseitig aus ctx.readInternal (GET /api/market/quote).
  // Jeder Versuch liest den Kontostand frisch, prüft Reservierungen und
  // schreibt Marks/Fills/Updates nur im selben Batch wie den Versions-Guard.
  for (let attempt = 0; attempt < 3; attempt++) {
    const account = await loadAccountRow(ctx, accountId);
    if (account.mode !== "paper")
      fail(
        422,
        "wrong_mode",
        "Live-Verarbeitung ist nur für Paper-Konten zulässig; Replay nutzt die Replay-Uhr.",
      );
    const orderRows = await loadOrderRows(ctx, accountId);
    const fillRows = await loadFillRows(ctx, accountId);
    const openSymbols = [
      ...new Set(
        orderRows
          .filter((row) => row.state === "open" || row.state === "partial")
          .map((row) => parseParams(row.parameters).symbol),
      ),
    ];
    const quoteMap = new Map<string, MarketQuote>();
    const skipped: { symbol: string; reason: string }[] = [];
    if (openSymbols.length === 0) {
      return {
        processed: 0,
        fills: [],
        skipped,
        quotesUsed: [],
        snapshot: await getAccountSnapshot(ctx, accountId),
      };
    }
    if (!ctx.readInternal)
      fail(
        503,
        "quote_source_unavailable",
        "Kursquelle nicht verfügbar: serverseitige Marktroute (ctx.readInternal) fehlt.",
      );
    const fetched = await fetchInternalQuotes(ctx, openSymbols);
    for (const symbol of openSymbols) {
      const quote = fetched.get(symbol);
      if (!quote) {
        skipped.push({
          symbol,
          reason: "Kein aktueller, unverzögerter Kurs verfügbar (Marktdienst).",
        });
        continue;
      }
      try {
        if (quote.currency !== account.currency)
          fail(
            422,
            "currency_mismatch",
            `Kurs für ${symbol} lautet auf ${quote.currency}, Konto führt ${account.currency}.`,
          );
        assertExecutableQuote(quote, symbol, ctx.env);
        quoteMap.set(symbol, quote);
      } catch (error) {
        if (error instanceof FinError)
          skipped.push({ symbol, reason: error.message });
        else throw error;
      }
    }
    const quotes = [...quoteMap.values()].sort(
      (a, b) => a.time - b.time || cmp(a.symbol, b.symbol),
    );
    const quotesUsed = quotes.map((quote) => ({
      symbol: quote.symbol,
      time: quote.time,
      feed: quote.feed,
      currency: quote.currency,
    }));
    if (!openSymbols.some((symbol) => quoteMap.has(symbol))) {
      fail(
        422,
        "quote_unavailable",
        `Keine aktuellen, unverzögerten Kurse für offene Orders verfügbar.${
          skipped.length
            ? " " +
              skipped
                .map((item) => `${item.symbol}: ${item.reason}`)
                .join(" · ")
            : ""
        }`,
        { skipped },
      );
    }

    const marks = await ctx.db
      .prepare(
        `SELECT "key" FROM finance_paper_marks WHERE owner=? AND account=? AND kind='quote' AND "key" IN (${quotes
          .map(() => "?")
          .join(",")})`,
      )
      .bind(ctx.owner, accountId, ...quotes.map((q) => `${q.symbol}:${q.time}`))
      .all<{ key: string }>();
    const marked = new Set((marks.results ?? []).map((r) => r.key));

    const state = buildEngineState(account, orderRows, fillRows);
    let processed = 0;
    const events: { key: string }[] = [];
    for (const quote of quotes) {
      const key = `${quote.symbol}:${quote.time}`;
      if (marked.has(key)) continue;
      processed += 1;
      runEvent(state, {
        kind: "quote",
        symbol: quote.symbol,
        timeMs: quote.time,
        atSec: Math.floor(quote.time / 1000),
        quote,
      });
      events.push({ key });
    }
    if (processed === 0) {
      return {
        processed: 0,
        fills: [],
        skipped,
        quotesUsed,
        snapshot: await getAccountSnapshot(ctx, accountId),
      };
    }
    const token = newId();
    const guard: TxnGuard = {
      owner: ctx.owner,
      accountId,
      token,
      extras: [],
    };
    const statements: PreparedStatement[] = [
      guardStatement(ctx, accountId, account.version, token),
    ];
    for (const event of events)
      statements.push(markStatement(ctx, accountId, "quote", event.key, guard));
    statements.push(...engineStatements(ctx, state, null, null, guard));
    const results = await ctx.db.batch(statements);
    if (results[0]?.meta.changes !== 1) continue;
    return {
      processed,
      fills: state.newFills,
      skipped,
      quotesUsed,
      snapshot: await getAccountSnapshot(ctx, accountId),
    };
  }
  fail(
    409,
    "conflict",
    "Konto wurde parallel geändert. Bitte Verarbeitung erneut versuchen (keine Teilbuchung).",
  );
}

const DAY_MS = 86_400_000;

/**
 * Bardauer je Intervall (Marktvertrag: bar.time ist die Öffnungszeit).
 * Minuten 1–1440 exakt; D/W/M ohne Börsenkalender konservativ 24 h / 7 d / 31 d.
 * Eine Bar gilt als geschlossen, wenn bar.time + Dauer <= Replay-Uhrzeit.
 */
function replayIntervalMs(raw: unknown, label: string): number {
  if (typeof raw !== "string")
    fail(
      400,
      "invalid_input",
      `${label}: Intervall erforderlich (Minuten 1–1440, D, W oder M).`,
    );
  const value = raw.trim().toUpperCase();
  if (value === "D" || value === "1D") return DAY_MS;
  if (value === "W" || value === "1W") return 7 * DAY_MS;
  if (value === "M" || value === "1M") return 31 * DAY_MS;
  if (/^[1-9]\d{0,3}$/.test(value)) {
    const minutes = Number(value);
    if (minutes >= 1 && minutes <= 1440) return minutes * 60_000;
  }
  fail(
    400,
    "invalid_input",
    `${label}: Intervall muss 1–1440 Minuten, D, W oder M sein.`,
  );
}

export async function advanceReplay(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<unknown> {
  const accountId = parseId(body.accountId, "Konto-ID");
  const initial = await loadAccountRow(ctx, accountId);
  if (initial.mode !== "replay")
    fail(422, "wrong_mode", "Replay-Uhr ist nur für Replay-Konten zulässig.");
  const clock = int(
    body.clock,
    "Replay-Uhrzeit",
    MIN_CLOCK,
    Number.MAX_SAFE_INTEGER,
  );
  const rawSeries = arr(body.series, "Serien", 1, 5);
  let totalBars = 0;
  const parsedBars: {
    symbol: string;
    bar: MarketBar;
    openMs: number;
    closeMs: number;
  }[] = [];
  const seenSymbols = new Set<string>();
  rawSeries.forEach((raw, index) => {
    const label = `Serien[${index}]`;
    const intervalMs = replayIntervalMs(obj(raw, label).interval, label);
    const series = parseSeries(raw, label, 300);
    if (seenSymbols.has(series.symbol))
      fail(
        400,
        "invalid_input",
        `Serie für ${series.symbol} doppelt übergeben.`,
      );
    seenSymbols.add(series.symbol);
    if (series.currency !== initial.currency)
      fail(
        422,
        "currency_mismatch",
        `Serie für ${series.symbol} lautet auf ${series.currency}, Konto führt ${initial.currency}.`,
      );
    totalBars += series.bars.length;
    if (totalBars > 400)
      fail(
        400,
        "invalid_input",
        "Zu viele Bars in einer Anfrage (maximal 400).",
      );
    for (const bar of series.bars) {
      const closeMs = bar.time + intervalMs;
      if (closeMs > clock)
        fail(
          422,
          "bar_not_closed",
          `Bar für ${series.symbol} (Öffnung ${new Date(bar.time).toISOString()}, Schluss ${new Date(closeMs).toISOString()}) ist zur Replay-Uhrzeit ${new Date(clock).toISOString()} noch nicht geschlossen.`,
        );
      parsedBars.push({
        symbol: series.symbol,
        bar,
        openMs: bar.time,
        closeMs,
      });
    }
  });

  for (let attempt = 0; attempt < 3; attempt++) {
    const account = await loadAccountRow(ctx, accountId);
    if (account.mode !== "replay")
      fail(422, "wrong_mode", "Replay-Uhr ist nur für Replay-Konten zulässig.");
    const oldClock = account.clock;
    if (oldClock === null)
      fail(500, "unavailable", "Replay-Konto besitzt keine Uhr.");
    if (clock < oldClock)
      fail(
        409,
        "replay_clock_backwards",
        "Replay-Uhr kann nicht zurückgesetzt werden.",
      );
    if (account.replay_end !== null && clock > account.replay_end)
      fail(409, "replay_ended", "Replay-Endzeit überschritten.");

    const events = parsedBars
      .filter((event) => event.closeMs > oldClock)
      .sort((a, b) => a.closeMs - b.closeMs || cmp(a.symbol, b.symbol));

    // Bereits verarbeitete Bar-Ereignisse ermitteln (idempotent, Schlüssel = Öffnungszeit).
    const marked = new Set<string>();
    for (let offset = 0; offset < events.length; offset += 60) {
      const chunk = events.slice(offset, offset + 60);
      const result = await ctx.db
        .prepare(
          `SELECT "key" FROM finance_paper_marks WHERE owner=? AND account=? AND kind='bar' AND "key" IN (${chunk
            .map(() => "?")
            .join(",")})`,
        )
        .bind(
          ctx.owner,
          accountId,
          ...chunk.map((event) => `${event.symbol}:${event.openMs}`),
        )
        .all<{ key: string }>();
      for (const row of result.results ?? []) marked.add(row.key);
    }

    const orderRows = await loadOrderRows(ctx, accountId);
    const fillRows = await loadFillRows(ctx, accountId);
    const state = buildEngineState(account, orderRows, fillRows);
    let processed = 0;
    const markKeys: string[] = [];
    for (const event of events) {
      const key = `${event.symbol}:${event.openMs}`;
      if (marked.has(key)) continue;
      processed += 1;
      runEvent(state, {
        kind: "bar",
        symbol: event.symbol,
        timeMs: event.closeMs,
        atSec: Math.floor(event.closeMs / 1000),
        bar: event.bar,
        barOpenMs: event.openMs,
      });
      markKeys.push(key);
    }
    // Tages-Orders verfallen, wenn die Replay-Uhr den UTC-Tag wechselt.
    expireDayOrders(state, utcDayFromMs(clock), Math.floor(clock / 1000));

    const needsClockUpdate = clock > oldClock;
    const hasEngineChanges =
      state.newFills.length > 0 ||
      state.newOrders.length > 0 ||
      state.touched.size > 0;
    if (!needsClockUpdate && markKeys.length === 0 && !hasEngineChanges) {
      return {
        processed,
        clock,
        fills: [],
        snapshot: await getAccountSnapshot(ctx, accountId),
      };
    }
    const token = newId();
    const guard: TxnGuard = {
      owner: ctx.owner,
      accountId,
      token,
      extras: [],
    };
    const statements: PreparedStatement[] = [
      guardStatement(ctx, accountId, account.version, token),
    ];
    for (const key of markKeys)
      statements.push(markStatement(ctx, accountId, "bar", key, guard));
    statements.push(
      ...engineStatements(
        ctx,
        state,
        null,
        needsClockUpdate ? clock : null,
        guard,
      ),
    );
    const results = await ctx.db.batch(statements);
    // Guard-Konflikt: Marks, Fills, Order-Updates und Uhr wurden nicht geschrieben.
    if (results[0]?.meta.changes !== 1) continue;
    return {
      processed,
      clock,
      fills: state.newFills,
      snapshot: await getAccountSnapshot(ctx, accountId),
    };
  }
  fail(
    409,
    "conflict",
    "Konto wurde parallel geändert. Bitte Replay-Schritt erneut versuchen (keine Teilbuchung).",
  );
}

export async function cancelOrder(
  ctx: Context,
  orderId: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const accountId = parseId(body.accountId, "Konto-ID");
  for (let attempt = 0; attempt < 3; attempt++) {
    const account = await loadAccountRow(ctx, accountId);
    const orderRows = await loadOrderRows(ctx, accountId);
    const target = orderRows.find((row) => row.id === orderId);
    if (!target) fail(404, "not_found", "Order nicht gefunden.");
    if (target.state !== "open" && target.state !== "partial")
      fail(
        409,
        "conflict",
        "Order ist bereits abgeschlossen und kann nicht storniert werden.",
      );
    const fillRows = await loadFillRows(ctx, accountId);
    const filledByOrder = new Map<string, Decimal>();
    for (const fill of fillRows)
      filledByOrder.set(
        fill.order_id,
        (filledByOrder.get(fill.order_id) ?? new Decimal(0)).plus(
          fill.quantity,
        ),
      );
    const now = nowSec();
    const token = newId();
    const guard: TxnGuard = {
      owner: ctx.owner,
      accountId,
      token,
      extras: [],
    };
    const statements: PreparedStatement[] = [
      guardStatement(ctx, accountId, account.version, token),
    ];
    let children = 0;

    function cancelRow(row: OrderRow, reason: string): void {
      const params = parseParams(row.parameters);
      const filled = filledByOrder.get(row.id) ?? new Decimal(0);
      const voided = new Decimal(row.voided_qty || "0");
      const remaining = new Decimal(params.quantity)
        .minus(filled)
        .minus(voided);
      const newVoided = remaining.gt(0) ? voided.plus(remaining) : voided;
      const updatedParams: OrderParams = { ...params, reason };
      const g = guardWhere(guard);
      statements.push(
        ctx.db
          .prepare(
            `UPDATE paper_orders SET state='cancelled', parameters=?, voided_qty=?, updated_at=?
               WHERE owner=? AND account=? AND id=? AND state IN ('open','partial') AND ${g.sql}`,
          )
          .bind(
            JSON.stringify(updatedParams),
            qtyStr(newVoided),
            now,
            ctx.owner,
            accountId,
            row.id,
            ...g.binds,
          ),
      );
    }

    cancelRow(target, "cancelled");
    // Offene Bracket-Kinder einer stornierten Einstiegsorder ebenfalls stornieren.
    for (const row of orderRows) {
      if (row.id === orderId) continue;
      if (row.state !== "open" && row.state !== "partial") continue;
      const params = parseParams(row.parameters);
      if (params.parentId === orderId) {
        cancelRow(row, "parent_cancelled");
        children += 1;
      }
    }
    const results = await ctx.db.batch(statements);
    // Guard-Konflikt: keine Storno-Updates ausgeführt (alle waren konditioniert).
    if (results[0]?.meta.changes !== 1) continue;
    if (results[1]?.meta.changes !== 1)
      fail(409, "conflict", "Order konnte nicht storniert werden.");
    return {
      cancelled: orderId,
      cancelledChildren: children,
      snapshot: await getAccountSnapshot(ctx, accountId),
    };
  }
  fail(
    409,
    "conflict",
    "Konto wurde parallel geändert. Bitte Storno erneut versuchen (keine Teilbuchung).",
  );
}
