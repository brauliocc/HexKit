import type { ResourceMap, TradeDecision, TradeOffer } from "./types";

export function evaluateTrade(offer: TradeOffer): TradeDecision {
  if (!offer.incoming) {
    return { shouldReject: false, missing: {}, reason: "Offer is not incoming." };
  }
  if (offer.confidence !== "high") {
    return { shouldReject: false, missing: {}, reason: "Trade details are ambiguous." };
  }
  if (Object.keys(offer.requested).length === 0) {
    return { shouldReject: false, missing: {}, reason: "No requested resources were detected." };
  }

  const missing: ResourceMap = {};
  for (const [resource, quantity] of Object.entries(offer.requested)) {
    const available = offer.inventory[resource] ?? 0;
    if (available < quantity) {
      missing[resource] = quantity - available;
    }
  }

  if (Object.keys(missing).length === 0) {
    return { shouldReject: false, missing, reason: "Requested resources are available." };
  }

  const details = Object.entries(missing).map(([resource, quantity]) => `${quantity} ${resource}`).join(", ");
  return {
    shouldReject: true,
    missing,
    reason: `Requested resources unavailable: ${details}.`,
  };
}
