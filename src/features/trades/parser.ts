import type { ResourceMap, TradeOffer } from "./types";

// Colonist resource enum mapping
const CARD_ENUM_TO_RESOURCE: Record<string, string> = {
  "1": "lumber",
  "2": "brick",
  "3": "wool",
  "4": "grain",
  "5": "ore",
};

// Trade observer selectors - expanded to catch Colonist's trade UI
const TRADE_SELECTORS = [
  "[class*='tradeContainer' i]",
  "[class*='tradeOffer' i]",
  "[class*='trade-offer' i]",
  "[data-testid*='trade' i]",
  "[class*='gameTradeOffers' i]",
  "[class*='tradeDialog' i]",
  "[data-trade-id]",
  "[data-offer-id]",
  "[aria-label*='trade' i]",
];

export function findTradeElements(root: ParentNode): HTMLElement[] {
  const selector = TRADE_SELECTORS.join(",");
  const elements = Array.from(root.querySelectorAll<HTMLElement>(selector));
  console.debug("[TradeParser] findTradeElements selector:", selector, "found:", elements.length, "elements");
  if (elements.length > 0) {
    console.debug("[TradeParser] Found elements classes:", elements.map(e => e.className).join(", "));
  }
  return elements;
}

export function parseTradeElement(element: HTMLElement): TradeOffer | null {
  // Try data attributes first (legacy)
  const id = element.dataset.tradeId ?? element.dataset.offerId ?? element.id ?? `trade-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const direction = element.dataset.direction?.toLowerCase();

  console.debug("[TradeParser] Parsing trade element:", id, "classes:", element.className);

  // Parse from DOM structure
  const requested = parseRequestedFromDOM(element);
  const offered = parseOfferedFromDOM(element);
  const inventory = parseInventoryFromDOM(element.ownerDocument);
  const rejectButton = findRejectButton(element);

  console.debug("[TradeParser] Parsed - requested:", requested, "offered:", offered, "inventory:", inventory, "rejectButton:", !!rejectButton);

  // Determine if incoming: if we can identify the structure and it has requested resources
  // In Colonist UI, "receiving" half = what they want FROM you (your outgoing)
  // "giving" half = what they give TO you (your incoming)
  const isIncoming = direction === "incoming" || (requested && Object.keys(requested).length > 0);

  if (!isIncoming || !requested || Object.keys(requested).length === 0 || !inventory || !rejectButton) {
    console.debug("[TradeParser] Trade element rejected - isIncoming:", isIncoming, "hasRequested:", requested && Object.keys(requested).length > 0, "hasInventory:", !!inventory, "hasRejectButton:", !!rejectButton);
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

function parseRequestedFromDOM(tradeElement: HTMLElement): ResourceMap {
  // "receiving" half = what they want FROM you (your outgoing/resources needed)
  const receivingHalf = tradeElement.querySelector<HTMLElement>("[class*='receivingHalf' i]");
  if (!receivingHalf) {
    console.debug("[TradeParser] No receivingHalf found in trade element");
    return {};
  }

  const result = parseCardStack(receivingHalf);
  console.debug("[TradeParser] parseRequestedFromDOM result:", result);
  return result;
}

function parseOfferedFromDOM(tradeElement: HTMLElement): ResourceMap {
  // "giving" half = what they give TO you
  const givingHalf = tradeElement.querySelector<HTMLElement>("[class*='givingHalf' i]");
  if (!givingHalf) {
    console.debug("[TradeParser] No givingHalf found in trade element");
    return {};
  }

  const result = parseCardStack(givingHalf);
  console.debug("[TradeParser] parseOfferedFromDOM result:", result);
  return result;
}

function parseCardStack(container: HTMLElement): ResourceMap {
  const result: ResourceMap = {};
  const cards = Array.from(container.querySelectorAll<HTMLElement>("[data-card-enum]"));
  console.debug("[TradeParser] parseCardStack found", cards.length, "cards in container");

  for (const card of cards) {
    const enumValue = card.dataset.cardEnum;
    if (!enumValue) continue;
    const resource = CARD_ENUM_TO_RESOURCE[enumValue];
    if (!resource) continue;

    // Find count badge
    const countBadge = card.querySelector("[class*='countBadge' i] .count, [class*='count' i]") as HTMLElement | null;
    let quantity = 1;
    if (countBadge) {
      const parsed = Number(countBadge.textContent?.trim());
      if (Number.isFinite(parsed)) quantity = parsed;
    }

    result[resource] = (result[resource] ?? 0) + quantity;
  }

  return result;
}

function parseInventoryFromDOM(doc: Document): ResourceMap | null {
  // Inventory is in #player-card-inventory
  const inventoryRoot = doc.querySelector<HTMLElement>("#player-card-inventory");
  if (!inventoryRoot) {
    console.debug("[TradeParser] No #player-card-inventory found in document");
    return null;
  }

  const result: ResourceMap = {};
  const cards = Array.from(inventoryRoot.querySelectorAll<HTMLElement>("[data-card-enum]"));
  console.debug("[TradeParser] parseInventoryFromDOM found", cards.length, "cards in inventory");

  for (const card of cards) {
    const enumValue = card.dataset.cardEnum;
    if (!enumValue) continue;
    const resource = CARD_ENUM_TO_RESOURCE[enumValue];
    if (!resource) continue;

    const countBadge = card.querySelector("[class*='countBadge' i] .count, [class*='count' i]") as HTMLElement | null;
    let quantity = 1;
    if (countBadge) {
      const parsed = Number(countBadge.textContent?.trim());
      if (Number.isFinite(parsed)) quantity = parsed;
    }

    result[resource] = (result[resource] ?? 0) + quantity;
  }

  console.debug("[TradeParser] parseInventoryFromDOM result:", result);
  return Object.keys(result).length > 0 ? result : null;
}

function findRejectButton(tradeElement: HTMLElement): HTMLButtonElement | null {
  // Look for the reject button (X icon) in the trade's right container
  const rightContainer = tradeElement.querySelector<HTMLElement>("[class*='rightContainer' i]");
  if (!rightContainer) {
    console.debug("[TradeParser] No rightContainer found in trade element");
    return null;
  }

  // The reject button has the X icon
  const rejectBtn = rightContainer.querySelector<HTMLButtonElement>(
    'button:has(img[src*="icon_x"]), [class*="tradeButton" i]:has(img[src*="icon_x"])',
  );
  if (rejectBtn) {
    console.debug("[TradeParser] Found reject button via icon_x selector");
    return rejectBtn;
  }

  // Fallback: any button with aria-label containing reject/decline
  const fallbackBtn = rightContainer.querySelector<HTMLButtonElement>(
    'button[aria-label*="reject" i], button[aria-label*="decline" i]',
  );
  if (fallbackBtn) {
    console.debug("[TradeParser] Found reject button via aria-label fallback");
    return fallbackBtn;
  }

  console.debug("[TradeParser] No reject button found in rightContainer, buttons:", Array.from(rightContainer.querySelectorAll("button")).map(b => b.className + " " + b.outerHTML.slice(0, 100)));
  return null;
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
