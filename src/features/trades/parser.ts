import type { ResourceMap, TradeOffer } from "./types";

const TRADE_SELECTORS = [
  "[data-trade-id]",
  "[data-offer-id]",
  "[data-testid*='trade' i]",
  "[aria-label*='trade' i]",
];

export function findTradeElements(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TRADE_SELECTORS.join(",")));
}

export function parseTradeElement(element: HTMLElement): TradeOffer | null {
  const id = element.dataset.tradeId ?? element.dataset.offerId;
  const direction = element.dataset.direction?.toLowerCase();
  const requested = parseResourceMap(element.dataset.requested ?? element.dataset.requestedResources);
  const offered = parseResourceMap(element.dataset.offered ?? element.dataset.offeredResources);
  const inventory = parseResourceMap(element.dataset.inventory ?? element.dataset.playerInventory);
  const rejectButton = element.querySelector<HTMLButtonElement>(
    '[data-action="reject"], [data-action="decline"], button[aria-label*="reject" i], button[aria-label*="decline" i]',
  );

  if (!id || direction !== "incoming" || !requested || !offered || !inventory || !rejectButton) {
    return null;
  }

  return {
    id,
    incoming: true,
    requested,
    offered,
    inventory,
    confidence: "high",
    rejectButton,
  };
}

export function parseResourceMap(value: string | undefined): ResourceMap | null {
  if (!value) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(value);
    if (isResourceMap(parsed)) {
      return parsed;
    }
  } catch {
    // Fall through to the simple resource:quantity format.
  }

  const result: ResourceMap = {};
  for (const token of value.split(",")) {
    const [rawResource, rawQuantity] = token.split(":").map((part) => part.trim());
    const quantity = Number(rawQuantity);
    if (!rawResource || !Number.isFinite(quantity) || quantity < 0) {
      return null;
    }
    result[rawResource.toLocaleLowerCase()] = quantity;
  }

  return Object.keys(result).length > 0 ? result : null;
}

function isResourceMap(value: unknown): value is ResourceMap {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  return Object.values(value).every((quantity) => typeof quantity === "number" && Number.isFinite(quantity) && quantity >= 0);
}
