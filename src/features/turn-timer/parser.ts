import type { TurnTimerEvent, TurnTimerEventType } from "./types";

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

const DICE_ROLL_SELECTORS = [
  // Dice roll button/area - when dice are rolled, turn typically ends
  '[class*="diceRoll" i]',
  '[class*="rollDice" i]',
  '[class*="roll-dice" i]',
  '[data-testid*="roll" i]',
  'button[class*="dice" i]',
  'button[class*="roll" i]',
] as const;

const PLAYER_NAME_SELECTORS = [
  // Elements that might contain player names in turn context
  '[class*="playerName" i]',
  '[class*="player-name" i]',
  '[data-testid*="player-name" i]',
  '[class*="username" i]',
] as const;

export type ParsedTurnEvent = {
  playerName: string;
  type: TurnTimerEventType;
  fingerprint: string;
  turnNumber: number;
};

/**
 * Attempts to find the current active player from the DOM
 * Returns the player name if found, null otherwise
 */
export function findActivePlayer(root: HTMLElement): string | null {
  // Try turn indicator selectors first
  for (const selector of TURN_INDICATOR_SELECTORS) {
    const element = root.querySelector<HTMLElement>(selector);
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
 * Checks if a dice roll has occurred (turn end indicator)
 * This looks for recent dice roll elements or button state changes
 */
export function detectDiceRoll(root: HTMLElement): boolean {
  // Look for dice roll button that was just clicked/activated
  for (const selector of DICE_ROLL_SELECTORS) {
    const button = root.querySelector<HTMLButtonElement>(selector);
    if (button) {
      // Check if button is disabled (already rolled) or has "rolled" state
      if (button.disabled || button.getAttribute("aria-pressed") === "true") {
        return true;
      }
      // Check for visual indicators
      const className = button.className.toLowerCase();
      if (className.includes("rolled") || className.includes("used") || className.includes("disabled")) {
        return true;
      }
    }
  }

  // Also check event history/chat for recent dice roll messages
  const historyElements = root.querySelectorAll('[data-index], [data-event-id], [role="listitem"]');
  for (const el of Array.from(historyElements).slice(-5)) { // Check last 5 entries
    const text = el.textContent?.toLowerCase() ?? "";
    if (/\b(?:rolled|rolls)\b/i.test(text) && /\b\d+\b/.test(text)) {
      // Found a recent dice roll message
      return true;
    }
  }

  return false;
}

/**
 * Parses turn events from DOM changes
 * This is called when the MutationObserver detects changes
 */
export function parseTurnEvents(
  root: HTMLElement,
  previousActivePlayer: string | null,
  currentTurnNumber: number
): ParsedTurnEvent[] {
  const events: ParsedTurnEvent[] = [];
  const now = Date.now();

  // Find current active player
  const activePlayer = findActivePlayer(root);

  // Detect turn start: active player changed
  if (activePlayer && activePlayer !== previousActivePlayer) {
    events.push({
      playerName: activePlayer,
      type: "start",
      fingerprint: `turn-start:${activePlayer}:${currentTurnNumber}:${now}`,
      turnNumber: currentTurnNumber,
    });
  }

  // Detect turn end: dice rolled or active player cleared
  const diceRolled = detectDiceRoll(root);
  if (diceRolled && previousActivePlayer) {
    events.push({
      playerName: previousActivePlayer,
      type: "end",
      fingerprint: `turn-end:${previousActivePlayer}:${currentTurnNumber}:${now}`,
      turnNumber: currentTurnNumber,
    });
  }

  return events;
}

/**
 * Gets a stable fingerprint for a turn event to avoid duplicates
 */
export function getTurnFingerprint(event: ParsedTurnEvent): string {
  return event.fingerprint;
}