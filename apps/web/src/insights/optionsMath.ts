export type OptionLegContract = {
  bid: number | null;
  ask: number | null;
  mark: number | null;
};

export type OptionLegSide = "buy" | "sell";

export type OptionSpreadState = "valid" | "missing" | "crossed";

/**
 * Classify a bid/ask pair. A crossed market (ask below bid) and a missing or
 * non-positive side are never treated as a usable quote.
 */
export function optionSpreadState(
  bid: number | null,
  ask: number | null,
): OptionSpreadState {
  if (
    bid === null ||
    ask === null ||
    !Number.isFinite(bid) ||
    !Number.isFinite(ask) ||
    bid <= 0 ||
    ask <= 0
  )
    return "missing";
  if (ask < bid) return "crossed";
  return "valid";
}

/**
 * Executable option leg price. A buy needs a positive ask (or a positive mark
 * when ask is unavailable); a sell strictly needs a positive bid. A zero/missing
 * bid must never become a phantom "Mark" credit for a short/sell leg. Crossed
 * quotes (ask below bid) are rejected completely.
 */
export function optionLegPrice(
  contract: OptionLegContract,
  action: OptionLegSide,
): { price: number; source: "Ask" | "Bid" | "Mark" } | null {
  if (optionSpreadState(contract.bid, contract.ask) === "crossed") return null;
  if (action === "buy") {
    if (
      contract.ask !== null &&
      Number.isFinite(contract.ask) &&
      contract.ask > 0
    )
      return { price: contract.ask, source: "Ask" };
    if (
      contract.mark !== null &&
      Number.isFinite(contract.mark) &&
      contract.mark > 0
    )
      return { price: contract.mark, source: "Mark" };
    return null;
  }
  if (
    contract.bid !== null &&
    Number.isFinite(contract.bid) &&
    contract.bid > 0
  )
    return { price: contract.bid, source: "Bid" };
  return null;
}
