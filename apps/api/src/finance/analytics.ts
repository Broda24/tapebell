import type { Context } from "../context";
import {
  Decimal,
  arr,
  fail,
  moneyStr,
  moneyValue,
  obj,
  parseCurrency,
  parseDec,
  parseId,
  parseQuote,
  parseSymbol,
  profileCurrency,
  qtyStr,
  ratioStr,
  trimZeros,
  utcDayStartSec,
  nowSec,
  fetchInternalQuotes,
  type MarketQuote,
} from "./shared";

export interface BookingRow {
  id: string;
  kind: string;
  instrument: string | null;
  quantity: string | null;
  amount: string;
  currency: string;
  fee: string;
  booked_at: number;
  source: "manual" | "csv";
  import_id: string | null;
  fingerprint: string | null;
}

export interface PortfolioRow {
  id: string;
  name: string;
  currency: string;
  created_at: number;
}

export interface FxRow {
  base: string;
  quote: string;
  as_of: number;
  rate: string;
  source: string;
  created_at: number;
}

/** Manuell gepflegte FX-Kurse. Direkte Rate hat Vorrang vor inverser Rate. */
export class FxBook {
  private rows: FxRow[];
  constructor(rows: FxRow[]) {
    this.rows = rows;
  }
  lookup(from: string, to: string, asOfSec: number): Decimal | null {
    if (from === to) return new Decimal(1);
    const day = utcDayStartSec(asOfSec);
    let direct: FxRow | null = null;
    let inverse: FxRow | null = null;
    for (const row of this.rows) {
      if (row.as_of > day) continue;
      if (
        row.base === from &&
        row.quote === to &&
        (!direct || row.as_of > direct.as_of)
      )
        direct = row;
      if (
        row.base === to &&
        row.quote === from &&
        (!inverse || row.as_of > inverse.as_of)
      )
        inverse = row;
    }
    // Use the newest observation across direct and inverse quotes; a newer
    // inverse quote must not be shadowed by an older direct quote. On the same
    // day the direct quote keeps precedence.
    if (direct && inverse) {
      if (inverse.as_of > direct.as_of)
        return new Decimal(1).div(inverse.rate);
      return new Decimal(direct.rate);
    }
    if (direct) return new Decimal(direct.rate);
    if (inverse) return new Decimal(1).div(inverse.rate);
    return null;
  }
}

export async function loadFxBook(ctx: Context): Promise<FxBook> {
  const result = await ctx.db
    .prepare(
      "SELECT base, quote, as_of, rate, source, created_at FROM finance_fx_rates WHERE owner=? ORDER BY as_of ASC",
    )
    .bind(ctx.owner)
    .all<FxRow>();
  return new FxBook(result.results ?? []);
}

export interface AnalyticPortfolio {
  id: string;
  name: string;
  currency: string;
}

export interface RiskShocks {
  marketPct: Decimal;
  currencies: Map<string, Decimal>;
  positions: Map<string, Decimal>;
}

export interface AnalyticsInput {
  baseCurrency: string;
  quotes: Map<string, MarketQuote>;
  fx: FxBook;
  now: number;
  shocks?: RiskShocks;
}

interface PositionAccum {
  symbol: string;
  currency: string;
  qty: Decimal;
  costLocal: Decimal;
  costBase: Decimal;
  costBaseComplete: boolean;
  realizedLocal: Decimal;
}

interface MergedPosition {
  symbol: string;
  currency: string;
  qty: Decimal;
  costLocal: Decimal;
  costBase: Decimal;
  costBaseComplete: boolean;
  realizedLocal: Decimal;
}

interface PositionView {
  symbol: string;
  currency: string;
  quantity: string;
  avgCost: string;
  costBasis: string;
  costBasisBase: string | null;
  price: string | null;
  quoteTime: number | null;
  quoteFeed: string | null;
  quoteDelayed: boolean | null;
  marketValue: string | null;
  marketValueBase: string | null;
  unrealizedPnl: string | null;
  unrealizedPnlBase: string | null;
  priceEffectBase: string | null;
  fxEffectBase: string | null;
  fxRateCurrent: string | null;
  _marketValueBase: Decimal | null;
  _unrealizedBase: Decimal | null;
  _costBase: Decimal | null;
}

function pctValue(d: Decimal): string {
  return d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

function nonZeroLines(map: Map<string, Decimal>): {
  currency: string;
  amount: string;
}[] {
  return [...map.entries()]
    .filter(([, value]) => !value.isZero())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, value]) => ({ currency, amount: moneyStr(value) }));
}

export interface AnalyticsResult {
  baseCurrency: string;
  cash: { currency: string; amount: string; baseValue: string | null }[];
  cashBase: string | null;
  positions: Omit<
    PositionView,
    "_marketValueBase" | "_unrealizedBase" | "_costBase"
  >[];
  marketValueBase: string | null;
  totalValueBase: string | null;
  investedCostBase: string | null;
  unrealizedPnlBase: string | null;
  realizedPnl: { currency: string; amount: string }[];
  realizedPnlBase: string | null;
  dividends: { currency: string; amount: string }[];
  dividendsBase: string | null;
  fees: { currency: string; amount: string }[];
  feesBase: string | null;
  fxExposure: {
    currency: string;
    valueBase: string | null;
    weight: string | null;
  }[];
  weights:
    { key: string; label: string; valueBase: string; weight: string }[] | null;
  concentration: {
    hhi: string;
    topWeight: string | null;
    topKey: string | null;
    topLabel: string | null;
    count: number;
  } | null;
  stress: {
    totalValueBase: string;
    stressedValueBase: string;
    deltaBase: string;
    deltaPct: string | null;
    positions: {
      symbol: string;
      currency: string;
      valueBase: string;
      positionShockPct: string;
      currencyShockPct: string;
      stressedValueBase: string;
      deltaBase: string;
    }[];
    cash: {
      currency: string;
      valueBase: string;
      currencyShockPct: string;
      stressedValueBase: string;
      deltaBase: string;
    }[];
  } | null;
  missing: string[];
  notes: string[];
}

/**
 * Bewertet manuelle Depots in einer Basiswährung. Alle Geldbeträge werden als
 * Dezimalstrings ausgegeben; fehlende Kurse oder FX-Raten führen zu null und
 * einem Eintrag in missing statt zu erfundenen Werten.
 */
export function computeAnalytics(
  portfolios: AnalyticPortfolio[],
  bookings: (BookingRow & { portfolio: string })[],
  input: AnalyticsInput,
): AnalyticsResult {
  const base = input.baseCurrency;
  const missing = new Set<string>();
  const notes: string[] = [];

  const cash = new Map<string, Decimal>();
  const dividends = new Map<string, Decimal>();
  const fees = new Map<string, Decimal>();
  const realizedByCurrency = new Map<string, Decimal>();
  const merged = new Map<string, MergedPosition>();

  let dividendsBase = new Decimal(0);
  let dividendsBaseComplete = true;
  let feesBase = new Decimal(0);
  let feesBaseComplete = true;
  let realizedBase = new Decimal(0);
  let realizedBaseComplete = true;

  const addTo = (map: Map<string, Decimal>, key: string, value: Decimal) => {
    map.set(key, (map.get(key) ?? new Decimal(0)).plus(value));
  };

  const bookingRate = (currency: string, day: number): Decimal | null => {
    const rate = input.fx.lookup(currency, base, day);
    if (!rate)
      missing.add(
        `FX-Kurs ${currency}→${base} zum ${new Date(day * 1000).toISOString().slice(0, 10)} fehlt.`,
      );
    return rate;
  };

  const byPortfolio = new Map<string, (BookingRow & { portfolio: string })[]>();
  for (const booking of bookings) {
    const list = byPortfolio.get(booking.portfolio) ?? [];
    list.push(booking);
    byPortfolio.set(booking.portfolio, list);
  }

  for (const portfolio of portfolios) {
    const list = byPortfolio.get(portfolio.id) ?? [];
    list.sort(
      (a, b) =>
        a.booked_at - b.booked_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    const local = new Map<string, PositionAccum>();

    const addFee = (currency: string, amount: Decimal, day: number) => {
      if (amount.isZero()) return;
      addTo(fees, currency, amount);
      const rate = bookingRate(currency, day);
      if (rate) feesBase = feesBase.plus(amount.mul(rate));
      else feesBaseComplete = false;
    };

    for (const booking of list) {
      const currency = booking.currency;
      const day = booking.booked_at;
      const amount = new Decimal(booking.amount);
      const fee = new Decimal(booking.fee);
      switch (booking.kind) {
        case "buy":
        case "sell": {
          const symbol = booking.instrument ?? "";
          const key = `${symbol}|${currency}`;
          const accum: PositionAccum = local.get(key) ?? {
            symbol,
            currency,
            qty: new Decimal(0),
            costLocal: new Decimal(0),
            costBase: new Decimal(0),
            costBaseComplete: true,
            realizedLocal: new Decimal(0),
          };
          const qty = new Decimal(booking.quantity ?? "0");
          if (qty.lte(0)) break;
          if (booking.kind === "buy") {
            const totalCost = amount.plus(fee);
            accum.qty = accum.qty.plus(qty);
            accum.costLocal = accum.costLocal.plus(totalCost);
            const rate = bookingRate(currency, day);
            if (rate) accum.costBase = accum.costBase.plus(totalCost.mul(rate));
            else accum.costBaseComplete = false;
            addTo(cash, currency, totalCost.negated());
            addFee(currency, fee, day);
          } else {
            const oldQty = accum.qty;
            if (oldQty.lte(0)) {
              // Bestand kann laut Validierung nicht negativ werden; defensiv behandeln.
              addTo(cash, currency, amount.minus(fee));
              addFee(currency, fee, day);
              break;
            }
            const full = qty.gte(oldQty);
            const soldQty = full ? oldQty : qty;
            const costSoldLocal = full
              ? accum.costLocal
              : accum.costLocal.div(oldQty).mul(soldQty);
            const proceeds = amount.minus(fee);
            accum.realizedLocal = accum.realizedLocal
              .plus(proceeds)
              .minus(costSoldLocal);
            addTo(realizedByCurrency, currency, proceeds.minus(costSoldLocal));
            const sellRate = bookingRate(currency, day);
            if (accum.costBaseComplete && sellRate && (full || oldQty.gt(0))) {
              const costSoldBase = full
                ? accum.costBase
                : accum.costBase.div(oldQty).mul(soldQty);
              accum.costBase = accum.costBase.minus(costSoldBase);
              realizedBase = realizedBase.plus(
                proceeds.mul(sellRate).minus(costSoldBase),
              );
            } else {
              // Ohne historischen FX-Kurs bleibt die Basis-Kostenbasis unvollständig.
              accum.costBaseComplete = false;
              realizedBaseComplete = false;
            }
            accum.qty = oldQty.minus(soldQty);
            accum.costLocal = accum.costLocal.minus(costSoldLocal);
            if (accum.qty.lte(0)) {
              accum.qty = new Decimal(0);
              accum.costLocal = new Decimal(0);
              accum.costBase = new Decimal(0);
            }
            addTo(cash, currency, proceeds);
            addFee(currency, fee, day);
          }
          local.set(key, accum);
          break;
        }
        case "deposit":
          addTo(cash, currency, amount.minus(fee));
          addFee(currency, fee, day);
          break;
        case "withdrawal":
          addTo(cash, currency, amount.plus(fee).negated());
          addFee(currency, fee, day);
          break;
        case "dividend": {
          const net = amount.minus(fee);
          addTo(cash, currency, net);
          addTo(dividends, currency, net);
          const rate = bookingRate(currency, day);
          if (rate) dividendsBase = dividendsBase.plus(net.mul(rate));
          else dividendsBaseComplete = false;
          addFee(currency, fee, day);
          break;
        }
        case "fee":
          addTo(cash, currency, amount.plus(fee).negated());
          addFee(currency, amount.plus(fee), day);
          break;
        default:
          break;
      }
    }

    for (const accum of local.values()) {
      const key = `${accum.symbol}|${accum.currency}`;
      const target = merged.get(key) ?? {
        symbol: accum.symbol,
        currency: accum.currency,
        qty: new Decimal(0),
        costLocal: new Decimal(0),
        costBase: new Decimal(0),
        costBaseComplete: true,
        realizedLocal: new Decimal(0),
      };
      target.qty = target.qty.plus(accum.qty);
      target.costLocal = target.costLocal.plus(accum.costLocal);
      target.costBase = target.costBase.plus(accum.costBase);
      target.costBaseComplete =
        target.costBaseComplete && accum.costBaseComplete;
      target.realizedLocal = target.realizedLocal.plus(accum.realizedLocal);
      merged.set(key, target);
    }
  }

  const realizedBaseValue: Decimal | null = realizedBaseComplete
    ? realizedBase
    : null;
  if (!realizedBaseComplete && realizedByCurrency.size > 0)
    notes.push(
      "Realisierter Gewinn in Basiswährung nicht berechenbar, weil FX-Kurse zum Buchungstag fehlen.",
    );

  const fxNowCache = new Map<string, Decimal | null>();
  const currentRate = (currency: string): Decimal | null => {
    if (!fxNowCache.has(currency)) {
      const rate = input.fx.lookup(currency, base, input.now);
      if (!rate) missing.add(`FX-Kurs ${currency}→${base} fehlt.`);
      fxNowCache.set(currency, rate);
    }
    return fxNowCache.get(currency) ?? null;
  };

  // Guthaben in Basiswährung
  const cashRows: {
    currency: string;
    amount: string;
    baseValue: string | null;
  }[] = [];
  const cashBaseByCurrency = new Map<string, Decimal | null>();
  let cashBaseTotal = new Decimal(0);
  let cashBaseComplete = true;
  const sortedCash = [...cash.entries()]
    .filter(([, value]) => !value.isZero())
    .sort(([a], [b]) => a.localeCompare(b));
  for (const [currency, amount] of sortedCash) {
    const rate = currentRate(currency);
    const valueBase = rate ? amount.mul(rate) : null;
    cashBaseByCurrency.set(currency, valueBase);
    if (valueBase) cashBaseTotal = cashBaseTotal.plus(valueBase);
    else cashBaseComplete = false;
    cashRows.push({
      currency,
      amount: moneyStr(amount),
      baseValue: valueBase ? moneyStr(valueBase) : null,
    });
  }
  const cashBase = cashBaseComplete ? cashBaseTotal : null;

  // Positionen bewerten
  const positionViews: PositionView[] = [];
  let marketBaseTotal = new Decimal(0);
  let marketBaseComplete = true;
  let costBaseTotal = new Decimal(0);
  let costBaseAllComplete = true;
  let unrealizedBaseTotal = new Decimal(0);
  let unrealizedBaseComplete = true;
  const fxExposurePositions = new Map<
    string,
    { value: Decimal | null; complete: boolean }
  >();

  for (const accum of merged.values()) {
    if (accum.qty.lte(0)) continue;
    const quote = input.quotes.get(accum.symbol);
    let quoteValid = false;
    if (!quote) {
      missing.add(`Kurs für ${accum.symbol} fehlt.`);
    } else if (quote.currency !== accum.currency) {
      missing.add(
        `Kurs für ${accum.symbol} hat Währung ${quote.currency} statt ${accum.currency}.`,
      );
    } else {
      quoteValid = true;
    }
    const price = quoteValid && quote ? new Decimal(quote.price) : null;
    const rateNow = currentRate(accum.currency);
    const avgCost = accum.costLocal.div(accum.qty);
    const marketValue = price ? price.mul(accum.qty) : null;
    const marketValueBase =
      marketValue !== null && rateNow !== null
        ? marketValue.mul(rateNow)
        : null;
    const costBasisBase = accum.costBaseComplete ? accum.costBase : null;
    if (costBasisBase === null) {
      missing.add(
        `FX-Kurs zum Buchungstag für ${accum.symbol} (${accum.currency}) fehlt; FX-Effekt nicht berechenbar.`,
      );
    }
    const unrealizedLocal = marketValue
      ? marketValue.minus(accum.costLocal)
      : null;
    const unrealizedBase =
      marketValueBase !== null && costBasisBase !== null
        ? marketValueBase.minus(costBasisBase)
        : null;
    const priceEffectBase =
      marketValue !== null && rateNow !== null
        ? marketValue.minus(accum.costLocal).mul(rateNow)
        : null;
    const fxEffectBase =
      costBasisBase !== null && rateNow !== null
        ? accum.costLocal.mul(rateNow).minus(costBasisBase)
        : null;

    if (marketValueBase !== null)
      marketBaseTotal = marketBaseTotal.plus(marketValueBase);
    else marketBaseComplete = false;
    if (costBasisBase !== null)
      costBaseTotal = costBaseTotal.plus(costBasisBase);
    else costBaseAllComplete = false;
    if (unrealizedBase !== null)
      unrealizedBaseTotal = unrealizedBaseTotal.plus(unrealizedBase);
    else unrealizedBaseComplete = false;

    const exposure = fxExposurePositions.get(accum.currency) ?? {
      value: new Decimal(0),
      complete: true,
    };
    if (marketValueBase !== null && exposure.value !== null)
      exposure.value = exposure.value.plus(marketValueBase);
    else {
      exposure.complete = false;
      exposure.value = null;
    }
    fxExposurePositions.set(accum.currency, exposure);

    positionViews.push({
      symbol: accum.symbol,
      currency: accum.currency,
      quantity: qtyStr(accum.qty),
      avgCost: trimZeros(avgCost.toDecimalPlaces(6, Decimal.ROUND_HALF_UP)),
      costBasis: moneyStr(accum.costLocal),
      costBasisBase: costBasisBase !== null ? moneyStr(costBasisBase) : null,
      price: price ? trimZeros(price) : null,
      quoteTime: quoteValid && quote ? quote.time : null,
      quoteFeed: quoteValid && quote ? quote.feed : null,
      quoteDelayed: quoteValid && quote ? quote.delayed : null,
      marketValue: marketValue ? moneyStr(marketValue) : null,
      marketValueBase: marketValueBase ? moneyStr(marketValueBase) : null,
      unrealizedPnl: unrealizedLocal ? moneyStr(unrealizedLocal) : null,
      unrealizedPnlBase: unrealizedBase ? moneyStr(unrealizedBase) : null,
      priceEffectBase: priceEffectBase ? moneyStr(priceEffectBase) : null,
      fxEffectBase: fxEffectBase ? moneyStr(fxEffectBase) : null,
      fxRateCurrent: rateNow ? trimZeros(rateNow) : null,
      _marketValueBase: marketValueBase,
      _unrealizedBase: unrealizedBase,
      _costBase: costBasisBase,
    });
  }
  positionViews.sort((a, b) => a.symbol.localeCompare(b.symbol));

  const marketValueBase = marketBaseComplete ? moneyStr(marketBaseTotal) : null;
  const totalValue =
    cashBase !== null && marketBaseComplete
      ? cashBase.plus(marketBaseTotal)
      : null;
  const totalValueBase = totalValue !== null ? moneyStr(totalValue) : null;
  const investedCostBase = costBaseAllComplete ? moneyStr(costBaseTotal) : null;
  const unrealizedPnlBase = unrealizedBaseComplete
    ? moneyStr(unrealizedBaseTotal)
    : null;

  // FX-Exposition je Währung inklusive Liquidität
  const exposureCurrencies = new Set<string>([
    ...fxExposurePositions.keys(),
    ...cashBaseByCurrency.keys(),
  ]);
  const fxExposure = [...exposureCurrencies]
    .sort((a, b) => a.localeCompare(b))
    .map((currency) => {
      const pos = fxExposurePositions.get(currency) ?? {
        value: new Decimal(0),
        complete: true,
      };
      const cashValue = cashBaseByCurrency.has(currency)
        ? (cashBaseByCurrency.get(currency) ?? null)
        : new Decimal(0);
      let value: Decimal | null = null;
      if (pos.complete && pos.value !== null && cashValue !== null)
        value = pos.value.plus(cashValue);
      const weight =
        value !== null && totalValue !== null && totalValue.gt(0)
          ? ratioStr(value.div(totalValue), 6)
          : null;
      return {
        currency,
        valueBase: value !== null ? moneyStr(value) : null,
        weight,
      };
    });

  // Gewichte und Konzentration
  let weights: AnalyticsResult["weights"] = null;
  let concentration: AnalyticsResult["concentration"] = null;
  if (
    totalValue !== null &&
    totalValue.gt(0) &&
    cashBase !== null &&
    positionViews.every((p) => p._marketValueBase !== null)
  ) {
    const entries: { key: string; label: string; value: Decimal }[] = [];
    for (const pos of positionViews) {
      entries.push({
        key: pos.symbol,
        label: pos.symbol,
        value: pos._marketValueBase as Decimal,
      });
    }
    // Negative cash (margin/debt) belongs into the weights as well so that all
    // weights still sum to 100 % of the total value and HHI is not computed from
    // a partial, unnormalised subset.
    if (!cashBase.isZero())
      entries.push({ key: "CASH", label: "Liquidität", value: cashBase });
    entries.sort((a, b) => b.value.comparedTo(a.value));
    let hhi = new Decimal(0);
    weights = entries.map((entry) => {
      const weight = entry.value.div(totalValue);
      hhi = hhi.plus(weight.mul(weight));
      if (entry.key !== "CASH" && weight.gt("0.25"))
        notes.push(
          `Klumpenrisiko: ${entry.label} hat ${pctValue(weight.mul(100))} % Anteil am Gesamtwert.`,
        );
      return {
        key: entry.key,
        label: entry.label,
        valueBase: moneyStr(entry.value),
        weight: ratioStr(weight, 6),
      };
    });
    if (entries.length > 0) {
      concentration = {
        hhi: ratioStr(hhi, 4),
        topWeight: ratioStr(entries[0].value.div(totalValue), 6),
        topKey: entries[0].key,
        topLabel: entries[0].label,
        count: positionViews.length,
      };
    }
  }

  // Stresstest (nur bei vollständiger Bewertung)
  let stress: AnalyticsResult["stress"] = null;
  if (input.shocks) {
    if (
      totalValue === null ||
      cashBase === null ||
      positionViews.some((p) => p._marketValueBase === null)
    ) {
      notes.push(
        "Stresstest nicht berechenbar: Bewertung unvollständig (Kurse oder FX-Kurse fehlen).",
      );
    } else {
      const marketPct = input.shocks.marketPct;
      const stressPositions: NonNullable<
        AnalyticsResult["stress"]
      >["positions"] = [];
      let stressedTotal = new Decimal(0);
      for (const pos of positionViews) {
        const value = pos._marketValueBase as Decimal;
        const posShock = marketPct.plus(
          input.shocks.positions.get(pos.symbol) ?? new Decimal(0),
        );
        // The base currency cannot move against itself; ignore any base-currency
        // shock input instead of applying it to base-currency positions.
        const ccyShock =
          pos.currency === base
            ? new Decimal(0)
            : (input.shocks.currencies.get(pos.currency) ?? new Decimal(0));
        const stressed = value
          .mul(new Decimal(1).plus(posShock.div(100)))
          .mul(new Decimal(1).plus(ccyShock.div(100)));
        stressedTotal = stressedTotal.plus(stressed);
        stressPositions.push({
          symbol: pos.symbol,
          currency: pos.currency,
          valueBase: moneyStr(value),
          positionShockPct: pctValue(posShock),
          currencyShockPct: pctValue(ccyShock),
          stressedValueBase: moneyStr(stressed),
          deltaBase: moneyStr(stressed.minus(value)),
        });
      }
      const stressCash: NonNullable<AnalyticsResult["stress"]>["cash"] = [];
      for (const row of cashRows) {
        if (!cashBaseByCurrency.get(row.currency)) continue;
        const value = cashBaseByCurrency.get(row.currency) as Decimal;
        const ccyShock =
          row.currency === base
            ? new Decimal(0)
            : (input.shocks.currencies.get(row.currency) ?? new Decimal(0));
        const stressed = value.mul(new Decimal(1).plus(ccyShock.div(100)));
        stressedTotal = stressedTotal.plus(stressed);
        stressCash.push({
          currency: row.currency,
          valueBase: moneyStr(value),
          currencyShockPct: pctValue(ccyShock),
          stressedValueBase: moneyStr(stressed),
          deltaBase: moneyStr(stressed.minus(value)),
        });
      }
      const delta = stressedTotal.minus(totalValue);
      stress = {
        totalValueBase: moneyStr(totalValue),
        stressedValueBase: moneyStr(stressedTotal),
        deltaBase: moneyStr(delta),
        deltaPct: totalValue.gt(0)
          ? pctValue(delta.div(totalValue).mul(100))
          : null,
        positions: stressPositions,
        cash: stressCash,
      };
    }
  }

  return {
    baseCurrency: base,
    cash: cashRows,
    cashBase: cashBase !== null ? moneyStr(cashBase) : null,
    positions: positionViews.map(
      ({ _marketValueBase, _unrealizedBase, _costBase, ...view }) => {
        void _marketValueBase;
        void _unrealizedBase;
        void _costBase;
        return view;
      },
    ),
    marketValueBase,
    totalValueBase,
    investedCostBase,
    unrealizedPnlBase,
    realizedPnl: nonZeroLines(realizedByCurrency),
    realizedPnlBase:
      realizedBaseValue !== null ? moneyStr(realizedBaseValue) : null,
    dividends: nonZeroLines(dividends),
    dividendsBase:
      dividendsBaseComplete && [...dividends.values()].some((v) => !v.isZero())
        ? moneyStr(dividendsBase)
        : dividendsBaseComplete
          ? "0.00"
          : null,
    fees: nonZeroLines(fees),
    feesBase: feesBaseComplete ? moneyStr(feesBase) : null,
    fxExposure,
    weights,
    concentration,
    stress,
    missing: [...missing],
    notes: [...new Set(notes)],
  };
}

export async function loadSelectedPortfolios(
  ctx: Context,
  rawIds: unknown,
): Promise<AnalyticPortfolio[]> {
  const all = await ctx.db
    .prepare(
      "SELECT id, name, currency, created_at FROM portfolios WHERE owner=? ORDER BY created_at ASC, id ASC",
    )
    .bind(ctx.owner)
    .all<PortfolioRow>();
  const portfolios: AnalyticPortfolio[] = (all.results ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    currency: p.currency,
  }));
  if (rawIds === undefined || rawIds === null) return portfolios;
  const ids = arr(rawIds, "Depots", 1, 50).map((v, i) =>
    parseId(v, `Depots[${i}]`),
  );
  const unique = [...new Set(ids)];
  const selected: AnalyticPortfolio[] = [];
  for (const id of unique) {
    const found = portfolios.find((p) => p.id === id);
    if (!found) fail(404, "not_found", `Depot ${id} nicht gefunden.`);
    selected.push(found);
  }
  return selected;
}

export async function loadBookingsForAnalytics(
  ctx: Context,
  portfolioIds: string[],
): Promise<(BookingRow & { portfolio: string })[]> {
  if (!portfolioIds.length) return [];
  const rows = await ctx.db
    .prepare(
      `SELECT b.portfolio, b.id, b.kind, b.instrument, b.quantity, b.amount, b.currency,
              b.fee, b.booked_at, b.source, b.import_id, b.fingerprint
         FROM bookings b
         JOIN portfolios p ON p.owner=b.owner AND p.id=b.portfolio
        WHERE b.owner=?
        ORDER BY b.booked_at ASC, b.portfolio ASC, b.id ASC`,
    )
    .bind(ctx.owner)
    .all<BookingRow & { portfolio: string }>();
  const allowed = new Set(portfolioIds);
  return (rows.results ?? []).filter((row) => allowed.has(row.portfolio));
}

export function parseShocks(raw: unknown): RiskShocks | undefined {
  if (raw === undefined || raw === null) return undefined;
  const o = obj(raw, "Schocks");
  const marketPct = parseDec(
    o.marketPct === undefined || o.marketPct === "" ? "0" : o.marketPct,
    {
      label: "Marktschock",
      signed: true,
      dp: 2,
      min: "-95",
      max: "1000",
    },
  );
  const currencies = new Map<string, Decimal>();
  if (o.currencies !== undefined && o.currencies !== null) {
    const co = obj(o.currencies, "Währungsschocks");
    const entries = Object.entries(co);
    if (entries.length > 30)
      fail(400, "invalid_input", "Zu viele Währungsschocks.");
    for (const [key, value] of entries) {
      const ccy = parseCurrency(key, "Währungsschock");
      currencies.set(
        ccy,
        parseDec(value, {
          label: `Währungsschock ${ccy}`,
          signed: true,
          dp: 2,
          min: "-95",
          max: "1000",
        }),
      );
    }
  }
  const positions = new Map<string, Decimal>();
  if (o.positions !== undefined && o.positions !== null) {
    const po = obj(o.positions, "Positionsschocks");
    const entries = Object.entries(po);
    if (entries.length > 30)
      fail(400, "invalid_input", "Zu viele Positionsschocks.");
    for (const [key, value] of entries) {
      const symbol = parseSymbol(key, "Positionsschock");
      positions.set(
        symbol,
        parseDec(value, {
          label: `Positionsschock ${symbol}`,
          signed: true,
          dp: 2,
          min: "-95",
          max: "1000",
        }),
      );
    }
  }
  return { marketPct, currencies, positions };
}

export function parseRiskQuotes(raw: unknown): Map<string, MarketQuote> {
  const map = new Map<string, MarketQuote>();
  if (raw === undefined || raw === null) return map;
  const list = arr(raw, "Kurse", 0, 100);
  list.forEach((value, index) => {
    const quote = parseQuote(value, `Kurse[${index}]`);
    if (map.has(quote.symbol))
      fail(400, "invalid_input", `Kurs für ${quote.symbol} doppelt übergeben.`);
    map.set(quote.symbol, quote);
  });
  return map;
}

/** Netto-Stückzahlen je Symbol aus allen Buchungen (Käufe minus Verkäufe > 0). */
function netQuantities(bookings: BookingRow[]): Map<string, Decimal> {
  const net = new Map<string, Decimal>();
  for (const booking of bookings) {
    if (booking.kind !== "buy" && booking.kind !== "sell") continue;
    const symbol = booking.instrument;
    if (!symbol) continue;
    const qty = new Decimal(booking.quantity ?? "0");
    const signed = booking.kind === "buy" ? qty : qty.negated();
    net.set(symbol, (net.get(symbol) ?? new Decimal(0)).plus(signed));
  }
  return net;
}

function heldSymbols(net: Map<string, Decimal>): string[] {
  return [...net.entries()]
    .filter(([, qty]) => qty.gt(0))
    .map(([symbol]) => symbol)
    .sort();
}

/** Ergänzt fehlende Kurse serverseitig über ctx.readInternal (Marktmodul). */
async function fillMissingQuotes(
  ctx: Context,
  quotes: Map<string, MarketQuote>,
  bookings: BookingRow[],
): Promise<string[]> {
  const missing = heldSymbols(netQuantities(bookings)).filter(
    (symbol) => !quotes.has(symbol),
  );
  const fetched = await fetchInternalQuotes(ctx, missing);
  for (const [symbol, quote] of fetched) quotes.set(symbol, quote);
  return [...fetched.keys()];
}

export async function computeRiskData(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<unknown> {
  const portfolios = await loadSelectedPortfolios(ctx, body.portfolioIds);
  const baseCurrency =
    body.baseCurrency === undefined || body.baseCurrency === ""
      ? ((await profileCurrency(ctx)) ?? portfolios[0]?.currency ?? "EUR")
      : parseCurrency(body.baseCurrency, "Basiswährung");
  const quotes = parseRiskQuotes(body.quotes);
  const shocks = parseShocks(body.shocks);
  const fx = await loadFxBook(ctx);
  const now = nowSec();
  const bookings = await loadBookingsForAnalytics(
    ctx,
    portfolios.map((p) => p.id),
  );
  const fetched = await fillMissingQuotes(ctx, quotes, bookings);
  const analytics = computeAnalytics(portfolios, bookings, {
    baseCurrency,
    quotes,
    fx,
    now,
    shocks,
  });
  return {
    baseCurrency,
    computedAt: now,
    portfolios,
    quotesReceived: [...quotes.keys()],
    quotesFetched: fetched,
    analytics,
  };
}

export async function saveValuationData(
  ctx: Context,
  body: Record<string, unknown>,
): Promise<unknown> {
  const portfolios = await loadSelectedPortfolios(ctx, undefined);
  const baseCurrency =
    body.baseCurrency === undefined || body.baseCurrency === ""
      ? ((await profileCurrency(ctx)) ?? portfolios[0]?.currency ?? "EUR")
      : parseCurrency(body.baseCurrency, "Basiswährung");
  if (!portfolios.length)
    fail(
      422,
      "empty_portfolio",
      "Kein manuelles Depot vorhanden; keine Bewertung möglich.",
    );
  const quotes = parseRiskQuotes(body.quotes);
  const fx = await loadFxBook(ctx);
  const now = nowSec();
  const bookings = await loadBookingsForAnalytics(
    ctx,
    portfolios.map((p) => p.id),
  );
  const fetched = await fillMissingQuotes(ctx, quotes, bookings);
  const analytics = computeAnalytics(portfolios, bookings, {
    baseCurrency,
    quotes,
    fx,
    now,
  });
  if (analytics.totalValueBase === null)
    fail(
      422,
      "incomplete_valuation",
      "Bewertung unvollständig: Kurse oder FX-Kurse fehlen.",
      { missing: analytics.missing },
    );
  const value = new Decimal(analytics.totalValueBase);
  const today = utcDayStartSec(now);
  const previous = await ctx.db
    .prepare(
      `SELECT "value" FROM finance_valuations WHERE owner=? AND as_of<CAST(? AS BIGINT) AND currency=? ORDER BY as_of DESC LIMIT 1`,
    )
    .bind(ctx.owner, today, baseCurrency)
    .first<{ value: string }>();
  const day = previous ? value.minus(previous.value) : null;
  await ctx.db
    .prepare(
      `INSERT INTO finance_valuations(owner, as_of, currency, "value", recorded_at)
       VALUES(?,?,?,?,?)
       ON CONFLICT (owner, as_of) DO UPDATE SET
         currency=excluded.currency, "value"=excluded."value", recorded_at=excluded.recorded_at`,
    )
    .bind(ctx.owner, today, baseCurrency, moneyValue(value).toFixed(2), now)
    .run();
  return {
    asOf: new Date(today * 1000).toISOString().slice(0, 10),
    currency: baseCurrency,
    value: moneyValue(value).toFixed(2),
    day: day !== null ? moneyStr(day) : null,
    recordedAt: now,
    quotesFetched: fetched,
  };
}

export async function summaryData(ctx: Context): Promise<unknown> {
  const portfolios = await loadSelectedPortfolios(ctx, undefined);
  const baseCurrency =
    (await profileCurrency(ctx)) ?? portfolios[0]?.currency ?? "EUR";
  const bookings = await loadBookingsForAnalytics(
    ctx,
    portfolios.map((p) => p.id),
  );
  const net = netQuantities(bookings);
  const positions = [...net.entries()]
    .filter(([, qty]) => qty.gt(0))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([symbol, qty]) => ({ symbol, quantity: Number(qty.toFixed(6)) }));

  const now = nowSec();
  const today = utcDayStartSec(now);
  let value: number | null = null;
  let day: number | null = null;
  let asOf: number | null = null;
  let dayBaseAsOf: number | null = null;
  let dayBaseValue: number | null = null;
  let source: string | null = null;
  let stale = false;
  let missing: string[] = [];
  let notes: string[] = [];

  if (bookings.length === 0) {
    // No bookings means no current valuation. Never surface an old stored
    // valuation after all bookings were removed.
    return {
      portfolioCount: portfolios.length,
      hasBookings: false,
      value: null,
      day: null,
      currency: baseCurrency,
      positions: [],
      asOf: null,
      dayBaseAsOf: null,
      dayBaseValue: null,
      source: "finance.bookings",
      stale: false,
      missing: [],
      notes: portfolios.length ? ["Keine Buchungen im Depot; keine aktuelle Bewertung vorhanden."] : [],
      dayIncludesCashflows: false,
    };
  }

  if (ctx.readInternal) {
    // Live-Bewertung über die interne Marktroute (echte Kurse, keine Demo-Werte).
    const fetched = await fetchInternalQuotes(ctx, heldSymbols(net));
    const fx = await loadFxBook(ctx);
    const analytics = computeAnalytics(portfolios, bookings, {
      baseCurrency,
      quotes: fetched,
      fx,
      now,
    });
    missing = analytics.missing;
    notes = analytics.notes;
    source = "finance.bookings + market.quotes";
    if (analytics.totalValueBase !== null) {
      const current = new Decimal(analytics.totalValueBase);
      value = Number(moneyValue(current).toFixed(2));
      asOf = now;
      const previous = await ctx.db
        .prepare(
          `SELECT as_of, "value" FROM finance_valuations WHERE owner=? AND as_of<CAST(? AS BIGINT) AND currency=? ORDER BY as_of DESC LIMIT 1`,
        )
        .bind(ctx.owner, today, baseCurrency)
        .first<{ as_of: number; value: string }>();
      if (previous) {
        day = Number(
          moneyValue(current.minus(new Decimal(previous.value))).toFixed(2),
        );
        dayBaseAsOf = previous.as_of;
        dayBaseValue = Number(
          moneyValue(new Decimal(previous.value)).toFixed(2),
        );
      }
    }
  } else {
    // Fallback without internal market route: latest stored valuation, clearly
    // labelled as a stored (not live) value. Only reached while bookings exist.
    const latest = await ctx.db
      .prepare(
        `SELECT as_of, currency, "value" FROM finance_valuations WHERE owner=? AND currency=? ORDER BY as_of DESC LIMIT 1`,
      )
      .bind(ctx.owner, baseCurrency)
      .first<{ as_of: number; currency: string; value: string }>();
    if (latest) {
      const current = new Decimal(latest.value);
      value = Number(moneyValue(current).toFixed(2));
      asOf = latest.as_of;
      source = "finance_valuations (gespeicherter Stand)";
      stale = true;
      notes = [
        "Live-Bewertung nicht verfügbar; angezeigt wird die zuletzt gespeicherte Tagesbewertung.",
      ];
      const previous = await ctx.db
        .prepare(
          `SELECT as_of, "value" FROM finance_valuations WHERE owner=? AND as_of<CAST(? AS BIGINT) AND currency=? ORDER BY as_of DESC LIMIT 1`,
        )
        .bind(ctx.owner, latest.as_of, baseCurrency)
        .first<{ as_of: number; value: string }>();
      if (previous) {
        day = Number(
          moneyValue(current.minus(new Decimal(previous.value))).toFixed(2),
        );
        dayBaseAsOf = previous.as_of;
        dayBaseValue = Number(
          moneyValue(new Decimal(previous.value)).toFixed(2),
        );
      }
    } else {
      notes = ["Keine gespeicherte Depotbewertung vorhanden."];
    }
  }
  return {
    portfolioCount: portfolios.length,
    hasBookings: true,
    value,
    day,
    currency: baseCurrency,
    positions,
    asOf,
    dayBaseAsOf,
    dayBaseValue,
    source,
    stale,
    missing,
    notes,
    // day is the difference to the previous stored daily valuation and includes
    // cash flows (deposits/withdrawals/dividends/fees), not a clean daily return.
    dayIncludesCashflows: day !== null,
  };
}
