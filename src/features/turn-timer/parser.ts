// Selectors for detecting turn changes in Colonist
// These are based on common patterns in board game UIs
const TURN_INDICATOR_SELECTORS = [
  // Player name/turn indicator elements
  '[class*="currentPlayer" i]',
  '[class*="activePlayer" i]',
  '[class*="turnIndicator" i]',
  '[class*="playerTurn" i]',
  '[class*="turnTimer" i]',
  '[class*="turn-timer" i]',
  '[data-testid*="current-player" i]',
  '[data-testid*="active-player" i]',
  '[data-testid*="turn-timer" i]',
  // Highlighted player in player list
  '[class*="player" i][class*="active" i]',
  '[class*="player" i][class*="current" i]',
  '[class*="player" i][class*="turn" i]',
  // Turn timer bar/progress
  '[class*="timer" i][class*="turn" i]',
  '[class*="progress" i][class*="turn" i]',
] as const;

const PLAYER_NAME_SELECTORS = [
  // Elements that might contain player names in turn context
  '[class*="playerName" i]',
  '[class*="player-name" i]',
  '[data-testid*="player-name" i]',
  '[class*="username" i]',
] as const;

/**
 * Attempts to find the current active player from the DOM
 * Returns the player name if found, null otherwise
 */
function isHexKitElement(element: Element): boolean {
  // HexKit's own UI uses classes like hk-turn-timer-tab / hk-current-turn-player
  // which match the selectors below; never read turn state from ourselves.
  return Boolean(element.closest("#hexkit-overlay-host, #hexkit-integrated-host"));
}

export function findActivePlayer(root: HTMLElement): string | null {
  // Try turn indicator selectors first
  for (const selector of TURN_INDICATOR_SELECTORS) {
    const element = Array.from(root.querySelectorAll<HTMLElement>(selector)).find((el) => !isHexKitElement(el));
    if (element) {
      // Check if this element contains a player name
      const name = extractPlayerName(element);
      if (name) {
        return name;
      }
      // Also check text content directly
      const text = element.textContent?.trim();
      if (text && text.length > 0 && text.length < 30) {
        // Likely a player name if short
        return text;
      }
    }
  }

  // Try to find highlighted player in player list
  const playerElements = Array.from(root.querySelectorAll<HTMLElement>(
    '[class*="player" i], [data-testid*="player" i]'
  ));
  for (const el of playerElements) {
    if (isHexKitElement(el)) continue;
    const className = el.className.toLowerCase();
    if (
      className.includes("active") ||
      className.includes("current") ||
      className.includes("turn") ||
      className.includes("highlight")
    ) {
      const name = extractPlayerName(el);
      if (name) {
        return name;
      }
      const text = el.textContent?.trim();
      if (text && text.length > 0 && text.length < 30) {
        return text;
      }
    }
  }

  return null;
}

/**
 * Extracts player name from an element using various strategies
 */
function extractPlayerName(element: HTMLElement): string | null {
  // Try data attributes first
  const dataName = element.getAttribute("data-player-name") ??
    element.getAttribute("data-username") ??
    element.getAttribute("data-name");
  if (dataName) {
    return dataName.trim();
  }

  // Try child elements with player name selectors
  for (const selector of PLAYER_NAME_SELECTORS) {
    const child = element.querySelector<HTMLElement>(selector);
    if (child) {
      const text = child.textContent?.trim();
      if (text) {
        return text;
      }
    }
  }

  // Try to find player name in text content
  // Look for patterns like "PlayerName's turn" or "Turn: PlayerName"
  const text = element.textContent?.trim();
  if (text) {
    const turnMatch = text.match(/^(.+?)(?:'s turn| turn| is playing| to play)/i);
    if (turnMatch) {
      return turnMatch[1].trim();
    }
    // If text is short and looks like a name, use it
    if (text.length > 0 && text.length < 25 && !text.includes(" ")) {
      return text;
    }
  }

  return null;
}

/**
 * Setup phase = feed shows placements but no dice roll yet. Live bug: the
 * two setup placements were merged into one 210s "turn" and setup counted
 * toward turn totals. Pure helper for tests.
 */
export function isSetupPhaseText(text: string): boolean {
  const placed = /placed (a |an |their )?(settlement|road|city)|initial placement|setup phase/i.test(text);
  const rolled = /\brolled\b/i.test(text);
  return placed && !rolled;
}
