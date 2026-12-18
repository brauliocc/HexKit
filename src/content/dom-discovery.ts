const HISTORY_SELECTORS = [
  '[data-testid*="event" i]',
  '[data-testid*="chat" i]',
  '[data-testid*="log" i]',
  '[aria-label*="event" i]',
  '[aria-label*="chat" i]',
  '[aria-label*="log" i]',
  '[class*="event" i]',
  '[class*="chat" i]',
  '[class*="log" i]',
  // Colonist virtualized chat/scroller
  '[class*="virtualScroller" i]',
  '[class*="virtualContainer" i]',
  '[class*="feedMessage" i]',
];

const ROLL_HINT = /\b(?:rolled|rolls|roll)\b/i;

// Elements that can never be a dice-history container. Without this filter the
// fallback happily attached the tracker to a random <button> on the homepage
// (its class contained "chat"), so the panel claimed discovery had succeeded
// on pages with no game at all.
const NON_CONTAINER_TAGS = new Set(["BUTTON", "INPUT", "A", "SELECT", "TEXTAREA", "IMG", "SVG"]);

export function findDiceHistoryRoot(documentRoot: ParentNode = document): HTMLElement | null {
  const chatToggle = documentRoot.querySelector<HTMLElement>('[data-testid="chat-minimize-toggle"]');
  let feedRoot = chatToggle?.parentElement?.parentElement ?? null;
  while (feedRoot && !feedRoot.querySelector("[data-index]")) {
    feedRoot = feedRoot.parentElement;
  }
  if (feedRoot) {
    return feedRoot;
  }

  // Fallback: look for virtualized scroller with [data-index] children
  const virtualScroller = documentRoot.querySelector<HTMLElement>('[class*="virtualScroller" i]');
  if (virtualScroller && virtualScroller.querySelector("[data-index]")) {
    return virtualScroller;
  }

  const candidates = Array.from(documentRoot.querySelectorAll<HTMLElement>(HISTORY_SELECTORS.join(",")))
    .filter((candidate) => candidate.id !== "hexkit-overlay-host" && candidate.id !== "hexkit-integrated-host")
    .filter((candidate) => !NON_CONTAINER_TAGS.has(candidate.tagName))
    .sort((left, right) => scoreHistoryRoot(right) - scoreHistoryRoot(left));

  // Require real evidence of a feed (roll text or virtualized rows), not just
  // a class name that happens to contain "chat"/"log"/"event".
  return candidates.find((candidate) => hasFeedEvidence(candidate)) ?? null;
}

function hasFeedEvidence(candidate: HTMLElement): boolean {
  if (candidate.querySelector("[data-index]")) {
    return true;
  }
  return ROLL_HINT.test(candidate.textContent ?? "") && candidate.children.length > 1;
}

const GAME_END_SELECTORS = [
  '[data-testid="game-over-dialog"]',
  '[data-testid="game-ended-dialog"]',
  '[data-testid="victory-dialog"]',
  '[role="dialog"][aria-label*="game over" i]',
  '[role="dialog"][aria-label*="victory" i]',
  '[role="alert"][aria-label*="game over" i]',
];

const GAME_END_TEXT = /\b(?:game over|game ended|victory|winner|wins the game)\b/i;

export function findGameEndSignal(documentRoot: ParentNode = document): HTMLElement | null {
  const candidates = Array.from(documentRoot.querySelectorAll<HTMLElement>(GAME_END_SELECTORS.join(",")));
  return candidates.find((candidate) => isVisible(candidate)) ?? null;
}

export function hasVisibleGameEndText(documentRoot: ParentNode = document): boolean {
  // Only check dialogs/alerts, not arbitrary headers
  const elements = Array.from(documentRoot.querySelectorAll<HTMLElement>("[role=\"dialog\"], [role=\"alert\"]"));
  return elements.some((candidate) => isVisible(candidate) && GAME_END_TEXT.test(candidate.textContent ?? ""));
}

function isVisible(element: HTMLElement): boolean {
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && element.getBoundingClientRect().width > 0;
}

function scoreHistoryRoot(candidate: HTMLElement): number {
  const text = candidate.textContent ?? "";
  let score = 0;

  if (ROLL_HINT.test(text)) {
    score += 4;
  }
  if (candidate.matches('[data-testid*="event" i], [aria-label*="event" i], [class*="event" i]')) {
    score += 3;
  }
  if (candidate.matches('[data-testid*="chat" i], [aria-label*="chat" i], [class*="chat" i]')) {
    score += 2;
  }
  if (candidate.querySelector("[data-index]")) {
    score += 4;
  }
  if (candidate.children.length > 1) {
    score += 1;
  }

  return score;
}
