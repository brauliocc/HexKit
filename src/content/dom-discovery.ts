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

export function findDiceHistoryRoot(documentRoot: ParentNode = document): HTMLElement | null {
  const chatToggle = documentRoot.querySelector<HTMLElement>('[data-testid="chat-minimize-toggle"]');
  if (chatToggle) {
    console.debug("[HexKit] Found chat minimize toggle", chatToggle);
  } else {
    console.debug("[HexKit] Chat minimize toggle not found");
  }
  let feedRoot = chatToggle?.parentElement?.parentElement ?? null;
  while (feedRoot && !feedRoot.querySelector("[data-index]")) {
    feedRoot = feedRoot.parentElement;
  }
  if (feedRoot) {
    console.debug("[HexKit] Found feed root via chat toggle", feedRoot);
    return feedRoot;
  }

  // Fallback: look for virtualized scroller with [data-index] children
  const virtualScroller = documentRoot.querySelector<HTMLElement>('[class*="virtualScroller" i]');
  if (virtualScroller && virtualScroller.querySelector("[data-index]")) {
    console.debug("[HexKit] Found feed root via virtualScroller", virtualScroller);
    return virtualScroller;
  }

  const candidates = Array.from(documentRoot.querySelectorAll<HTMLElement>(HISTORY_SELECTORS.join(",")))
    .filter((candidate) => candidate.id !== "hexkit-overlay-host")
    .sort((left, right) => scoreHistoryRoot(right) - scoreHistoryRoot(left));

  const result = candidates.find((candidate) => scoreHistoryRoot(candidate) > 0) ?? null;
  if (result) {
    console.debug("[HexKit] Found feed root via fallback", result);
  } else {
    console.debug("[HexKit] No feed root found via fallback");
  }
  return result;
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
  const result = candidates.find((candidate) => isVisible(candidate)) ?? null;
  if (result) {
    console.debug("[HexKit] Game end signal found:", result, "selector:", result.outerHTML.slice(0, 200));
  }
  return result;
}

export function hasVisibleGameEndText(documentRoot: ParentNode = document): boolean {
  // Only check dialogs/alerts, not arbitrary headers
  const elements = Array.from(documentRoot.querySelectorAll<HTMLElement>("[role=\"dialog\"], [role=\"alert\"]"));
  const result = elements.some((candidate) => isVisible(candidate) && GAME_END_TEXT.test(candidate.textContent ?? ""));
  if (result) {
    const match = elements.find((candidate) => isVisible(candidate) && GAME_END_TEXT.test(candidate.textContent ?? ""));
    console.debug("[HexKit] Game end text found:", match?.textContent?.slice(0, 200), "in", match?.tagName);
  }
  return result;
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
