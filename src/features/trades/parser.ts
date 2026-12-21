import type { ResourceMap, TradeOffer } from "./types";
import { canonicalPlayerKey } from "../../shared/player-name";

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
  const inventoryRoot = doc.querySelector<HTMLElement>("#player-card-inventory");
  if (!inventoryRoot) return null;
  const result = stackedCounts(
    Array.from(inventoryRoot.querySelectorAll<HTMLElement>("[data-card-enum]"))
      .map((card) => {
        const resource = CARD_ENUM_TO_RESOURCE[card.dataset.cardEnum ?? ""];
        return resource ? { resource, badge: explicitBadge(card) } : null;
      })
      .filter((x): x is { resource: string; badge: number | null } => x !== null),
  );
  // An empty inventory is known-empty, not unknown.
  return result;
}

/** Count badge explicitly rendered on a stack holder, or null. */
function explicitBadge(holder: HTMLElement): number | null {
  const badge = holder.querySelector<HTMLElement>("[class*='count' i]");
  const text = (badge?.textContent ?? "").trim();
  if (/^\d{1,2}$/.test(text)) return Number(text);
  const own = (holder.textContent ?? "").trim();
  if (own.length <= 4 && /^\d{1,2}$/.test(own)) return Number(own);
  return null;
}

/**
 * Inventory stacks: one icon + count badge per resource. Summing badge
 * quantities over every matching element inflated counts live (grain
 * 10 vs actual 4) when the same stack is rendered more than once.
 * If any explicit badge exists for a resource, the badge IS the count
 * (take the max); otherwise count the individual card elements.
 */
export function stackedCounts(entries: { resource: string; badge: number | null }[]): ResourceMap {
  const by = new Map<string, { count: number; maxBadge: number | null }>();
  for (const e of entries) {
    const cur = by.get(e.resource) ?? { count: 0, maxBadge: null };
    cur.count += 1;
    if (e.badge !== null) cur.maxBadge = Math.max(cur.maxBadge ?? 0, e.badge);
    by.set(e.resource, cur);
  }
  const result: ResourceMap = {};
  for (const [resource, v] of by) result[resource] = v.maxBadge ?? v.count;
  return result;
}

/** Stacked-icon inventory inside a container (badge semantics). */
export function parseStackedResourceIcons(container: ParentNode): ResourceMap {
  const entries: { resource: string; badge: number | null }[] = [];
  for (const img of Array.from(container.querySelectorAll<HTMLImageElement>("img"))) {
    if (isInLogOrChat(img)) continue;
    const resource = resourceFromString(`${img.alt} ${img.title}`);
    if (!resource) continue;
    const holder = img.parentElement;
    entries.push({ resource, badge: holder ? explicitBadge(holder) : null });
  }
  return stackedCounts(entries);
}

/** Log/chat/feed rows are never the trade panel or the inventory bar. */
export function isInLogOrChat(el: Element): boolean {
  return Boolean(el.closest(
    "#hexkit-overlay-host, [data-index], [class*='chat' i], [class*='log' i], " +
    "[class*='feed' i], [class*='history' i], [class*='message' i], [class*='scroller' i]",
  ));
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

export type InventoryReading = { inventory: ResourceMap; source: string };

export function parseInventoryWithSource(doc: Document): InventoryReading | null {
  const fromKnown = parseInventoryFromDOM(doc);
  if (fromKnown && Object.keys(fromKnown).length > 0) {
    return { inventory: fromKnown, source: "#player-card-inventory" };
  }
  const vh = doc.defaultView?.innerHeight ?? 0;
  const candidates = Array.from(doc.querySelectorAll<HTMLElement>(
    "[class*='playerCards' i], [class*='player-cards' i], [class*='inventory' i], [class*='myCards' i], [class*='handCards' i]",
  ))
    .filter((el) => !isInLogOrChat(el) && !el.closest("[class*='trade' i]"))
    .filter((el) => el.querySelectorAll("[data-index]").length === 0)
    .filter((el) => {
      const r = el.getBoundingClientRect();
      // Own hand lives in the bottom bar; a container spanning most of
      // the page is an ancestor that also holds the log (cumulative
      // gains, never decremented — the inflated-count bug).
      return r.width > 0 && (vh === 0 || (r.bottom > vh * 0.55 && r.height < vh * 0.45));
    })
    .sort((a, b) => {
      const ra = a.getBoundingClientRect(); const rb = b.getBoundingClientRect();
      return ra.width * ra.height - rb.width * rb.height;
    });
  for (const candidate of candidates) {
    const icons = parseStackedResourceIcons(candidate);
    if (Object.keys(icons).length > 0) {
      return { inventory: icons, source: `container .${String(candidate.className).slice(0, 60)}` };
    }
  }
  const bottom = parseBottomBarInventory(doc);
  if (bottom) return { inventory: bottom, source: "bottom-bar icons" };
  return fromKnown ? { inventory: fromKnown, source: "#player-card-inventory (empty)" } : null;
}

export function parseInventory(doc: Document): ResourceMap | null {
  return parseInventoryWithSource(doc)?.inventory ?? null;
}

export type ControlRect = { x: number; y: number; width: number; height: number };

/**
 * Pure pick among the panel's action controls sorted left-to-right:
 * pencil (counter) · X (reject) · check (accept). Reject is second
 * from the right; with only X+check it is the left one.
 */
export function pickDeclineControl<T extends ControlRect>(rects: T[]): T | null {
  if (rects.length < 2) return null;
  const sorted = [...rects].sort((a, b) => a.x - b.x);
  return sorted.length === 2 ? sorted[0] : sorted[sorted.length - 2];
}

/** Back-compat name. */
export function pickDeclineByGeometry<T extends { x: number; width: number }>(rects: T[]): T | null {
  return pickDeclineControl(rects.map((r) => ({ ...r, y: 0, height: r.width })));
}

/**
 * The real trade panel: top-center card with offered/requested cards and
 * pencil/X/check controls. The previous finder matched any div with
 * "wants/gives … for …" + resource icons — which is exactly a log row
 * ("botAsare wants to give Wool for Ore"). That false panel never
 * closed: decline clicks landed in the log, verification always said
 * "still open", and the turn timer's "(trade open)" stuck forever.
 */
export function findTradePanel(root: ParentNode): HTMLElement | null {
  const vh = (root as HTMLElement).ownerDocument?.defaultView?.innerHeight ?? 0;
  const candidates = Array.from(root.querySelectorAll<HTMLElement>("div, section"))
    .filter((el) => !isInLogOrChat(el))
    .filter((el) => el.querySelectorAll("[data-index]").length === 0)
    .filter((el) => {
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
      if (/wants to give|\brolled\b|\bgot\b.+\bfrom\b/i.test(text)) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 160 || r.width > 1000 || r.height < 60 || r.height > 650) return false;
      if (vh > 0 && r.top > vh * 0.55) return false;
      const hasTooltip = Boolean(el.querySelector("[title='Reject Trade'], [title='Accept Trade']"));
      const controls = findTradeActionControls(el);
      const tradeText = /\b(gives|offers)\b/i.test(text) && /\bfor\b/i.test(text);
      return hasTooltip || (controls.length >= 2 && (tradeText || el.querySelectorAll("img").length >= 2));
    })
    .sort((a, b) => {
      const ra = a.getBoundingClientRect(); const rb = b.getBoundingClientRect();
      return ra.width * ra.height - rb.width * rb.height;
    });
  return candidates[0] ?? null;
}

/**
 * Unnamed square-ish controls in one row inside the panel
 * (pencil / X / check, ~45-50px, no role or accessible name).
 * Leaf-most only, overlapping duplicates removed, largest row cluster.
 */
export function findTradeActionControls(panel: HTMLElement): HTMLElement[] {
  const raw = Array.from(panel.querySelectorAll<HTMLElement>("button, [role='button'], div, span, canvas, img"))
    .filter((el) => (el.textContent ?? "").trim() === "")
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width >= 26 && rect.width <= 90 && rect.height >= 26 && rect.height <= 90)
    .filter(({ rect }) => rect.width / rect.height > 0.55 && rect.width / rect.height < 1.8)
    .filter(({ el, rect }) => !Array.from(el.children).some((c) => {
      const r = c.getBoundingClientRect();
      return r.width >= 26 && r.width < rect.width * 0.95 && r.height >= 26;
    }));
  // Dedupe overlapping (icon img inside its control div): keep smallest.
  const deduped = raw.filter(({ rect }, i) => !raw.some((other, j) =>
    j !== i &&
    Math.abs((other.rect.x + other.rect.width / 2) - (rect.x + rect.width / 2)) < 12 &&
    Math.abs((other.rect.y + other.rect.height / 2) - (rect.y + rect.height / 2)) < 12 &&
    other.rect.width * other.rect.height < rect.width * rect.height));
  if (deduped.length === 0) return [];
  // Largest cluster sharing a row (centers within 24px vertically).
  let best: typeof deduped = [];
  for (const item of deduped) {
    const cy = item.rect.y + item.rect.height / 2;
    const row = deduped.filter((o) => Math.abs(o.rect.y + o.rect.height / 2 - cy) <= 24);
    if (row.length > best.length) best = row;
  }
  return best.sort((a, b) => a.rect.x - b.rect.x).map(({ el }) => el);
}

export function findDeclineByGeometry(root: ParentNode): HTMLElement | null {
  const panel = findTradePanel(root);
  if (!panel) return null;
  const controls = findTradeActionControls(panel);
  const picked = pickDeclineControl(controls.map((el) => {
    const r = el.getBoundingClientRect();
    return { el, x: r.x, y: r.y, width: r.width, height: r.height };
  }));
  return picked?.el ?? null;
}

/** Diagnostic descriptor for [TRADE] logs. */
export function describeElement(el: HTMLElement): Record<string, unknown> {
  const r = el.getBoundingClientRect();
  return {
    tag: el.tagName,
    className: typeof el.className === "string" ? el.className.slice(0, 80) : "",
    title: el.getAttribute("title"),
    text: (el.textContent ?? "").trim().slice(0, 40),
    x: Math.round(r.x), y: Math.round(r.y),
    width: Math.round(r.width), height: Math.round(r.height),
    connected: el.isConnected,
  };
}

/** Own inventory: stacked resource icons in the bottom bar only.
 *  Log/chat resource icons (cumulative gains) are excluded — counting
 *  them inflated wool/brick/grain above the actual hand live. */
export function parseBottomBarInventory(doc: Document): ResourceMap | null {
  const vh = doc.defaultView?.innerHeight ?? 0;
  const entries: { resource: string; badge: number | null }[] = [];
  for (const img of Array.from(doc.querySelectorAll<HTMLImageElement>("img"))) {
    if (isInLogOrChat(img) || img.closest("[class*='trade' i]")) continue;
    const resource = resourceFromString(`${img.alt} ${img.title}`);
    if (!resource) continue;
    const r = img.getBoundingClientRect();
    if (r.width === 0 || r.width > 90 || r.height > 110) continue;
    if (vh > 0 && (r.top < vh * 0.62 || r.bottom > vh + 4)) continue;
    const holder = img.parentElement;
    entries.push({ resource, badge: holder ? explicitBadge(holder) : null });
  }
  const result = stackedCounts(entries);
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

/**
 * Colonist's decline (X) control toggles "blocked trading with X" — that
 * IS the decline response (verified live Dec 21: log rows "Andrew231
 * blocked trading with Ulrich" / "unblocked trading with Agnola" after
 * HexKit clicks, panel legitimately staying open while the offer is open
 * to others). A second click un-blocks, so decline must be clicked once
 * and verified by this log row, never by panel close.
 */
export type BlockedTradingRow = { player: string; target: string; blocked: boolean };

export function parseBlockedTradingRow(text: string): BlockedTradingRow | null {
  const t = text.replace(/\s+/g, " ").trim();
  const m = t.match(/^(?:player avatar\s*)?(.+?)\s+(blocked|unblocked)\s+trading with\s+(.+?)\.?$/i);
  if (!m) return null;
  return { player: m[1].trim(), target: m[3].trim(), blocked: m[2].toLowerCase() === "blocked" };
}

/** All minimal blocked/unblocked log rows for one target, in DOM order. */
export function blockedTradingRows(root: ParentNode, target: string | null): BlockedTradingRow[] {
  if (!target) return [];
  const targetKey = canonicalPlayerKey(target);
  const matches = Array.from(root.querySelectorAll<HTMLElement>("div, li, p"))
    .filter((el) => !el.closest("#hexkit-overlay-host"))
    .filter((el) => /\b(?:un)?blocked trading with\b/i.test(el.textContent ?? ""));
  const rows = matches.filter(
    (el) => !matches.some((other) => other !== el && el.contains(other)),
  );
  return rows
    .map((el) => parseBlockedTradingRow(el.textContent ?? ""))
    .filter((r): r is BlockedTradingRow => r !== null && canonicalPlayerKey(r.target) === targetKey);
}

export type BlockedTradingState = { count: number; lastBlocked: boolean | null };

export function blockedTradingState(root: ParentNode, target: string | null): BlockedTradingState {
  const rows = blockedTradingRows(root, target);
  return { count: rows.length, lastBlocked: rows.length ? rows[rows.length - 1].blocked : null };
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
