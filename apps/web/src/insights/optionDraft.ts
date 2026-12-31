import { optionLegPrice } from "./optionsMath";
import type { OptionContract, OptionsResponse } from "./types";

type ContractKey = Pick<
  OptionContract,
  | "type"
  | "strike"
  | "expiration"
  | "contractSymbol"
  | "multiplier"
  | "currency"
>;
export type Leg = {
  id: string;
  contract: ContractKey;
  action: "buy" | "sell";
  quantity: number;
};
export type Draft = { legs: Leg[]; target: string };
export type PricedLeg = Leg & {
  contract: OptionContract;
  price: number;
  priceSource: "Ask" | "Bid" | "Mark";
};

// Keep only the contract identity in the tab. Prices always come from the
// currently loaded chain, including after a reload of the same expiration.
export function newLeg(contract: ContractKey, action: Leg["action"]): Leg {
  const { type, strike, expiration, contractSymbol, multiplier, currency } =
    contract;
  const key = {
    type,
    strike,
    expiration,
    contractSymbol,
    multiplier,
    currency,
  };
  return {
    id: JSON.stringify([key, action]),
    contract: key,
    action,
    quantity: 1,
  };
}

export function priceLegs(
  legs: Leg[],
  chain: OptionsResponse["chain"],
): PricedLeg[] | null {
  if (!chain) return null;
  const priced: PricedLeg[] = [];
  for (const leg of legs) {
    const key = leg.contract;
    if (key.expiration !== chain.expiration) return null;
    const side = key.type === "call" ? chain.calls : chain.puts;
    const contract = side.find(
      (item) =>
        item.type === key.type &&
        item.strike === key.strike &&
        item.expiration === key.expiration &&
        item.contractSymbol === key.contractSymbol &&
        item.multiplier === key.multiplier &&
        item.currency === key.currency,
    );
    if (!contract) return null;
    const price = optionLegPrice(contract, leg.action);
    if (!price) return null;
    priced.push({
      ...leg,
      contract,
      price: price.price,
      priceSource: price.source,
    });
  }
  return priced;
}

export function matchesRequest(
  data: OptionsResponse,
  symbol: string,
  expiration: string | null,
) {
  if (
    data?.symbol !== symbol ||
    (data.underlying && data.underlying.symbol !== symbol) ||
    !Array.isArray(data.expirations) ||
    !Array.isArray(data.gaps) ||
    data.expirations.some((item) => typeof item?.date !== "string")
  )
    return false;
  const { chain } = data;
  if (chain === null) return true;
  const valid = (item: OptionContract, type: OptionContract["type"]) =>
    item?.type === type &&
    item.expiration === chain.expiration &&
    Number.isFinite(item.strike) &&
    item.strike > 0 &&
    Number.isFinite(item.multiplier) &&
    item.multiplier > 0;
  return Boolean(
    typeof chain?.expiration === "string" &&
    chain.expiration &&
    (!expiration || chain.expiration === expiration) &&
    Array.isArray(chain.calls) &&
    Array.isArray(chain.puts) &&
    chain.calls.every((item) => valid(item, "call")) &&
    chain.puts.every((item) => valid(item, "put")),
  );
}

export function readDraft(key: string, expiration: string): Draft {
  try {
    const raw = sessionStorage.getItem(key);
    const draft: Draft | null = raw && JSON.parse(raw);
    if (
      draft &&
      typeof draft.target === "string" &&
      Array.isArray(draft.legs) &&
      draft.legs.every(
        (leg) =>
          Number.isInteger(leg.quantity) &&
          leg.quantity >= 1 &&
          leg.quantity <= 10000 &&
          (leg.action === "buy" || leg.action === "sell") &&
          leg.contract.expiration === expiration &&
          Number.isFinite(leg.contract.strike) &&
          leg.id === newLeg(leg.contract, leg.action).id,
      )
    )
      return draft;
  } catch {
    // Missing storage or an unreadable draft must never seed a calculation.
  }
  return { legs: [], target: "" };
}
