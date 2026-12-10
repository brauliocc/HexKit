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
  const candidates = Array.from(documentRoot.querySelectorAll<HTMLElement>(HISTORY_SELECTORS.join(",")))
    .filter((candidate) => candidate.id !== "hexkit-overlay-host")
    .sort((left, right) => scoreHistoryRoot(right) - scoreHistoryRoot(left));

  return candidates.find((candidate) => scoreHistoryRoot(candidate) > 0) ?? null;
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
  if (candidate.children.length > 1) {
    score += 1;
  }

  return score;
}
