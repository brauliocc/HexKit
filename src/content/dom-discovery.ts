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
];

const ROLL_HINT = /\b(?:rolled|rolls|roll)\b/i;

export function findDiceHistoryRoot(documentRoot: ParentNode = document): HTMLElement | null {
  const chatToggle = documentRoot.querySelector<HTMLElement>('[data-testid="chat-minimize-toggle"]');
  let feedRoot = chatToggle?.parentElement?.parentElement ?? null;
  while (feedRoot && !feedRoot.querySelector("[data-index]")) {
    feedRoot = feedRoot.parentElement;
  }
  if (feedRoot) {
    return feedRoot;
  }

  const candidates = Array.from(documentRoot.querySelectorAll<HTMLElement>(HISTORY_SELECTORS.join(",")))
    .filter((candidate) => candidate.id !== "hexkit-overlay-host")
    .sort((left, right) => scoreHistoryRoot(right) - scoreHistoryRoot(left));

  return candidates.find((candidate) => scoreHistoryRoot(candidate) > 0) ?? null;
}

const GAME_END_SELECTORS = [
  '[data-testid*="game-over" i]',
  '[data-testid*="game-ended" i]',
  '[data-testid*="victory" i]',
  '[aria-label*="game over" i]',
  '[aria-label*="game ended" i]',
  '[class*="game-over" i]',
  '[class*="game-ended" i]',
  '[class*="victory" i]',
];

const GAME_END_TEXT = /\b(?:game over|game ended|victory|winner|wins the game)\b/i;

export function findGameEndSignal(documentRoot: ParentNode = document): HTMLElement | null {
  const candidates = Array.from(documentRoot.querySelectorAll<HTMLElement>(GAME_END_SELECTORS.join(",")));
  return candidates.find((candidate) => isVisible(candidate)) ?? null;
}

export function hasVisibleGameEndText(documentRoot: ParentNode = document): boolean {
  return Array.from(documentRoot.querySelectorAll<HTMLElement>("[role=\"dialog\"], [role=\"alert\"], h1, h2, h3"))
    .some((candidate) => isVisible(candidate) && GAME_END_TEXT.test(candidate.textContent ?? ""));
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
