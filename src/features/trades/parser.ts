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
  return Array.from(root.querySelectorAll<HTMLElement>(selector))
    .filter((element) => !element.closest("#hexkit-overlay-host"));
}

// Stable per-element ids for trades without data-trade-id/data-offer-id/id.
// The old fallback used Date.now()+random (a new id every scan, so the
// observer's processed-set never matched) and element.id is "" — not
// nullish — when absent, so every id-less trade shared the id "".
const elementIds = new WeakMap<HTMLElement, string>();
let elementIdCounter = 0;
function tradeElementId(element: HTMLElement): string {
  const explicit = element.dataset.tradeId ?? element.dataset.offerId ?? (element.id || undefined);
  if (explicit) return explicit;
  let id = elementIds.get(element);
  if (!id) {
    id = `trade-element-${++elementIdCounter}`;
    elementIds.set(element, id);
  }
  return id;
}

export function parseTradeElement(element: HTMLElement): TradeOffer | null {
  // Try data attributes first (legacy)
  const id = tradeElementId(element);
  const direction = element.dataset.direction?.toLowerCase();


  // Parse from DOM structure
  const requested = parseRequestedFromDOM(element);
  const offered = parseOfferedFromDOM(element);
  const inventory = parseInventoryFromDOM(element.ownerDocument);
  const rejectButton = findRejectButton(element);


  // Determine if incoming: if we can identify the structure and it has requested resources
  // In Colonist UI, "receiving" half = what they want FROM you (your outgoing)
  // "giving" half = what they give TO you (your incoming)
  const isIncoming = direction === "incoming" || (requested && Object.keys(requested).length > 0);

  if (!isIncoming || !requested || Object.keys(requested).length === 0 || !inventory || !rejectButton) {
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
    return {};
  }

  const result = parseCardStack(receivingHalf);
  return result;
}

function parseOfferedFromDOM(tradeElement: HTMLElement): ResourceMap {
  // "giving" half = what they give TO you
  const givingHalf = tradeElement.querySelector<HTMLElement>("[class*='givingHalf' i]");
  if (!givingHalf) {
    return {};
  }

  const result = parseCardStack(givingHalf);
  return result;
}

function parseCardStack(container: HTMLElement): ResourceMap {
  const result: ResourceMap = {};
  const cards = Array.from(container.querySelectorAll<HTMLElement>("[data-card-enum]"));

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
    return null;
  }

  const result: ResourceMap = {};
  const cards = Array.from(inventoryRoot.querySelectorAll<HTMLElement>("[data-card-enum]"));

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

  // An empty inventory is known-empty, not unknown: with no cards every
  // request is unavailable, which is exactly when auto-reject should fire.
  return result;
}

function findRejectButton(tradeElement: HTMLElement): HTMLButtonElement | null {
  // Look for the reject button (X icon) in the trade's right container
  const rightContainer = tradeElement.querySelector<HTMLElement>("[class*='rightContainer' i]");
  if (!rightContainer) {
    return null;
  }

  // The reject button has the X icon
  const rejectBtn = rightContainer.querySelector<HTMLButtonElement>(
    'button:has(img[src*="icon_x"]), [class*="tradeButton" i]:has(img[src*="icon_x"])',
  );
  if (rejectBtn) {
    return rejectBtn;
  }

  // Fallback: any button with aria-label containing reject/decline
  const fallbackBtn = rightContainer.querySelector<HTMLButtonElement>(
    'button[aria-label*="reject" i], button[aria-label*="decline" i]',
  );
  if (fallbackBtn) {
    return fallbackBtn;
  }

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

// --- Real-DOM helpers (live game uses an "Answer Trade" button that opens a
// detail view with Accept/Decline; the old speculative selectors for
// receivingHalf/givingHalf/rightContainer never matched, so auto-reject
// never fired live).

const RESOURCE_ALIASES: Record<string, string> = {
  lumber: "lumber", wood: "lumber", forest: "lumber",
  brick: "brick",
  wool: "wool", sheep: "wool",
  grain: "grain", wheat: "grain",
  ore: "ore",
};

export function resourceFromString(value: string): string | null {
  const lower = value.toLowerCase();
  for (const [alias, resource] of Object.entries(RESOURCE_ALIASES)) {
    if (new RegExp(`(^|[^a-z])${alias}([^a-z]|$)`).test(lower)) return resource;
  }
  return null;
}

/** Parse resource icons (img alt/src naming the resource) with count badges. */
export function parseResourceIcons(container: ParentNode): ResourceMap {
  const result: ResourceMap = {};
  const images = Array.from(container.querySelectorAll<HTMLImageElement>("img"));
  for (const img of images) {
    const resource = resourceFromString(`${img.alt} ${img.src} ${img.title}`);
    if (!resource) continue;
    let quantity = 1;
    const holder = img.parentElement;
    const countText = holder?.querySelector<HTMLElement>("[class*='count' i]")?.textContent
      ?? holder?.textContent ?? "";
    const match = countText.replace(/[^0-9]/g, " ").trim().split(/\s+/).filter(Boolean);
    if (match.length > 0) {
      const parsed = Number(match[match.length - 1]);
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 30) quantity = parsed;
    }
    result[resource] = (result[resource] ?? 0) + quantity;
  }
  // data-card-enum stacks (older/speculative structure)
  const enumCards = parseCardStack(container as HTMLElement);
  for (const [resource, quantity] of Object.entries(enumCards)) {
    if (!result[resource]) result[resource] = quantity;
  }
  return result;
}

export function findAnswerTradeButtons(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"], div, span'))
    .filter((el) => !el.closest("#hexkit-overlay-host"))
    .filter((el) => /^answer trade$/i.test((el.textContent ?? "").trim()))
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
}

export function findDeclineButton(root: ParentNode): HTMLElement | null {
  const clickables = Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"], div, span'))
    .filter((el) => !el.closest("#hexkit-overlay-host"));
  const byText = clickables.find((el) => /^(decline|reject|no thanks)$/i.test((el.textContent ?? "").trim()));
  if (byText) return byText;
  const byLabel = clickables.find((el) => /decline|reject/i.test(el.getAttribute("aria-label") ?? ""));
  return byLabel ?? null;
}

export function findAcceptButton(root: ParentNode): HTMLElement | null {
  return Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"], div, span'))
    .filter((el) => !el.closest("#hexkit-overlay-host"))
    .find((el) => /^(accept|agree|confirm trade)$/i.test((el.textContent ?? "").trim())) ?? null;
}

const GIVE_LABEL = /you give|giving|they want|wants|requested|your offer/i;
const GET_LABEL = /you get|you receive|receiving|they give|offers|their offer/i;

export function classifyTradeSectionLabel(text: string): "requested" | "offered" | null {
  if (GIVE_LABEL.test(text)) return "requested";
  if (GET_LABEL.test(text)) return "offered";
  return null;
}

/**
 * Parse an opened trade detail view. Sections are found by give/get labels;
 * without labels we return null (fail closed) rather than guessing direction.
 */
export function parseTradeDetail(root: ParentNode): { requested: ResourceMap; offered: ResourceMap } | null {
  // Real panel: "NAME gives [icons] for [icons]" — icons before "for" are
  // offered to you, icons after are requested from you.
  const panel = findTradePanel(root);
  if (panel) {
    const forEl = Array.from(panel.querySelectorAll<HTMLElement>("div, span"))
      .filter((el) => /(^|\s)for(\s|$)/i.test((el.textContent ?? "").trim()))
      .sort((a, b) => (a.textContent ?? "").length - (b.textContent ?? "").length)[0];
    if (forEl) {
      const offered: ResourceMap = {};
      const requested: ResourceMap = {};
      for (const img of Array.from(panel.querySelectorAll<HTMLImageElement>("img"))) {
        const resource = resourceFromString(`${img.alt} ${img.src} ${img.title}`);
        if (!resource) continue;
        const holder = img.parentElement;
        const countText = holder?.querySelector<HTMLElement>("[class*='count' i]")?.textContent ?? holder?.textContent ?? "";
        const nums = countText.replace(/[^0-9]/g, " ").trim().split(/\s+/).filter(Boolean);
        const quantity = nums.length ? Number(nums[nums.length - 1]) : 1;
        const target = (forEl.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING) ? requested : offered;
        target[resource] = (target[resource] ?? 0) + (Number.isFinite(quantity) && quantity > 0 ? quantity : 1);
      }
      if (Object.keys(requested).length > 0) return { requested, offered };
    }
  }
  let requested: ResourceMap = {};
  let offered: ResourceMap = {};
  const sections = Array.from(root.querySelectorAll<HTMLElement>("div, section, li"))
    .filter((el) => !el.closest("#hexkit-overlay-host"));
  for (const section of sections) {
    const label = classifyTradeSectionLabel(section.textContent ?? "");
    if (!label) continue;
    const icons = parseResourceIcons(section);
    if (Object.keys(icons).length === 0) continue;
    // Prefer the smallest section that still contains icons: later (smaller)
    // matches overwrite larger ancestors with the same label.
    if (label === "requested") requested = icons;
    else offered = icons;
  }
  if (Object.keys(requested).length === 0) return null;
  return { requested, offered };
}

export function parseInventory(doc: Document): ResourceMap | null {
  const fromKnown = parseInventoryFromDOM(doc);
  if (fromKnown && Object.keys(fromKnown).length > 0) return fromKnown;
  const candidates = Array.from(doc.querySelectorAll<HTMLElement>(
    "[class*='playerCards' i], [class*='player-cards' i], [class*='inventory' i], [class*='myCards' i], [class*='handCards' i]",
  )).filter((el) => !el.closest("#hexkit-overlay-host, [class*='trade' i]"));
  for (const candidate of candidates) {
    const icons = parseResourceIcons(candidate);
    if (Object.keys(icons).length > 0) return icons;
  }
  return parseBottomBarInventory(doc) ?? fromKnown;
}

/** Pure geometry pick: in the trade panel footer, accept is rightmost,
 *  decline is second-rightmost unnamed clickable. */
export function pickDeclineByGeometry<T extends { x: number; width: number }>(rects: T[]): T | null {
  if (rects.length < 2) return null;
  const sorted = [...rects].sort((a, b) => (b.x + b.width) - (a.x + a.width));
  return sorted[1];
}

export function findTradePanel(root: ParentNode): HTMLElement | null {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>("div, section"))
    .filter((el) => !el.closest("#hexkit-overlay-host"))
    .filter((el) => {
      const text = el.textContent ?? "";
      return /\b(gives|wants|offers)\b/i.test(text) && /\bfor\b/i.test(text) &&
        Object.keys(parseResourceIcons(el)).length >= 1;
    })
    .sort((a, b) => (a.textContent ?? "").length - (b.textContent ?? "").length);
  return candidates[0] ?? null;
}

/**
 * Decline control has no text/aria name (blue X icon div). Locate unnamed
 * small clickables inside the trade panel and pick by geometry.
 */
export function findDeclineByGeometry(root: ParentNode): HTMLElement | null {
  const panel = findTradePanel(root);
  if (!panel) return null;
  const clickables = Array.from(panel.querySelectorAll<HTMLElement>("button, [role='button'], div, span, canvas, img"))
    .filter((el) => (el.textContent ?? "").trim() === "")
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width >= 14 && rect.width <= 120 && rect.height >= 14 && rect.height <= 120)
    .filter(({ el, rect }) => !Array.from(el.children).some((c) => {
      const r = c.getBoundingClientRect();
      return r.width >= 14 && r.width < rect.width && r.height >= 14;
    }));
  const picked = pickDeclineByGeometry(clickables.map(({ el, rect }) => ({ el, x: rect.x, width: rect.width })));
  return picked?.el ?? null;
}

/** Own inventory: resource icons with counts in the bottom bar. */
export function parseBottomBarInventory(doc: Document): ResourceMap | null {
  const vh = doc.defaultView?.innerHeight ?? 0;
  const result: ResourceMap = {};
  const images = Array.from(doc.querySelectorAll<HTMLImageElement>("img"))
    .filter((img) => !img.closest("#hexkit-overlay-host"))
    .filter((img) => resourceFromString(`${img.alt} ${img.title}`))
    .filter((img) => {
      const r = img.getBoundingClientRect();
      return r.width > 0 && (vh === 0 || r.bottom > vh * 0.6);
    });
  for (const img of images) {
    const resource = resourceFromString(`${img.alt} ${img.title}`)!;
    const holder = img.parentElement;
    const countText = holder?.querySelector<HTMLElement>("[class*='count' i]")?.textContent ?? holder?.textContent ?? "";
    const nums = countText.replace(/[^0-9]/g, " ").trim().split(/\s+/).filter(Boolean);
    const quantity = nums.length ? Number(nums[nums.length - 1]) : 1;
    if (Number.isFinite(quantity) && quantity >= 0 && quantity < 30) {
      result[resource] = Math.max(result[resource] ?? 0, quantity);
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

/**
 * Live debug: trade panel cards expose NO resource name/alt/text. Resource
 * identity lives in the log row: "<Name>wants to give" + resource imgs
 * (alt Lumber/Brick/Wool/Grain/Ore, repeated per unit) + "for" + requested
 * imgs. Count repeated alts before/after "for".
 */
export function countResourceAlts(alts: string[]): ResourceMap {
  const result: ResourceMap = {};
  for (const alt of alts) {
    const resource = resourceFromString(alt);
    if (resource) result[resource] = (result[resource] ?? 0) + 1;
  }
  return result;
}

export function parseWantsToGiveRow(row: HTMLElement): { offered: ResourceMap; requested: ResourceMap; offerer: string | null } | null {
  const text = row.textContent ?? "";
  if (!/wants to give/i.test(text)) return null;
  // Separator is often a bare text node "for". (Previous element search
  // matched the row itself, classifying every img as requested.)
  let separator: Node | null = null;
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (/^\s*for\s*$/i.test(node.textContent ?? "")) { separator = node; break; }
  }
  if (!separator) {
    separator = Array.from(row.querySelectorAll<HTMLElement>("div, span"))
      .filter((el) => el.querySelectorAll("img").length === 0)
      .filter((el) => /^\s*for\s*$/i.test(el.textContent ?? ""))
      .sort((a, b) => (a.textContent ?? "").length - (b.textContent ?? "").length)[0] ?? null;
  }
  const images = Array.from(row.querySelectorAll<HTMLImageElement>("img"))
    .filter((img) => resourceFromString(`${img.alt} ${img.src}`));
  if (images.length === 0 || !separator) return null;
  const before = images.filter((img) => Boolean(separator!.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_PRECEDING));
  const after = images.filter((img) => Boolean(separator!.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING));
  const offered = countResourceAlts(before.map((i) => `${i.alt} ${i.src}`));
  const requested = countResourceAlts(after.map((i) => `${i.alt} ${i.src}`));
  const offerer = text.match(/^\s*(?:player avatar\s*)?(.+?)\s*wants to give/i)?.[1]?.trim() ?? null;
  return Object.keys(requested).length > 0 ? { offered, requested, offerer } : null;
}

export function findLatestTradeLogRow(root: ParentNode): HTMLElement | null {
  const matches = Array.from(root.querySelectorAll<HTMLElement>("div, li, p"))
    .filter((el) => !el.closest("#hexkit-overlay-host"))
    .filter((el) => /wants to give/i.test(el.textContent ?? ""))
    .filter((el) => el.querySelectorAll("img").length > 0);
  // Minimal rows only: drop ancestors that contain another matching row.
  // (Previous version sorted by size and took the last = whole log
  // container, counting every resource img in the log as one offer.)
  const rows = matches.filter(
    (el) => !matches.some((other) => other !== el && el.contains(other)),
  );
  return rows.length ? rows[rows.length - 1] : null;
}

/** Decline/accept controls are unnamed; tooltips carry the names. */
export function findByTooltip(root: ParentNode, label: string): HTMLElement | null {
  return Array.from(root.querySelectorAll<HTMLElement>("div, span, button, [role='button']"))
    .filter((el) => !el.closest("#hexkit-overlay-host"))
    .find((el) => (el.getAttribute("title") ?? "").trim().toLowerCase() === label.toLowerCase()) ?? null;
}

/** Accept button is bright when affordable, pale when not. */
export function isAcceptAffordable(el: HTMLElement | null): boolean | null {
  if (!el) return null;
  const style = window.getComputedStyle(el);
  const opacity = Number(style.opacity);
  if (Number.isFinite(opacity) && opacity < 0.75) return false;
  if (/disabled|pale|inactive/i.test(typeof el.className === "string" ? el.className : "")) return false;
  if (el.getAttribute("aria-disabled") === "true") return false;
  return true;
}
