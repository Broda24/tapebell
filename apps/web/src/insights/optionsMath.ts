export type OptionLegContract = {
  bid: number | null;
  ask: number | null;
  mark: number | null;
};

export type OptionLegSide = "buy" | "sell";

/**
 * Executable option leg price. A buy needs a positive ask (or a positive mark
 * when ask is unavailable); a sell strictly needs a positive bid. A zero/missing
 * bid must never become a phantom "Mark" credit for a short/sell leg.
 */
export function optionLegPrice(
  contract: OptionLegContract,
  action: OptionLegSide,
): { price: number; source: "Ask" | "Bid" | "Mark" } | null {
  if (action === "buy") {
    if (contract.ask !== null && contract.ask > 0)
      return { price: contract.ask, source: "Ask" };
    if (contract.mark !== null && contract.mark > 0)
      return { price: contract.mark, source: "Mark" };
    return null;
  }
  if (contract.bid !== null && contract.bid > 0)
    return { price: contract.bid, source: "Bid" };
  return null;
}
