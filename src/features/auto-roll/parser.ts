import { findActivePlayer } from "../turn-timer/parser";
import { findPromptElement } from "../../shared/prompt";
import { canonicalPlayerKey } from "../../shared/player-name";

// Selectors for the roll dice button in Colonist
const ROLL_DICE_BUTTON_SELECTORS = [
  '[class*="rollDice" i]',
  '[class*="roll-dice" i]',
  '[data-testid*="roll" i]',
  'button[class*="dice" i]',
  'button[class*="roll" i]',
] as const;

/**
 * Finds the roll dice button in the DOM
 * Returns the button element if found, null otherwise
 */
export function findRollDiceButton(root: HTMLElement): HTMLElement | null {
  // Primary: text-based search. Live Colonist renders "Roll Dice" as a
  // clickable element whose class names don't match the old speculative
  // selectors (auto-roll never fired in a real game). Colonist only shows
  // this control on your own turn, so its visible+enabled presence is the
  // turn signal.
  const prompt = findPromptElement(root, "Roll Dice");
  if (prompt) return prompt;
  const clickables = Array.from(
    root.querySelectorAll<HTMLElement>('button, [role="button"], div, span'),
  ).filter((el) => !el.closest("#hexkit-overlay-host"));
  const byText = clickables
    .filter((el) => /^roll dice$/i.test((el.textContent ?? "").trim()))
    .sort((a, b) => (a.textContent ?? "").length - (b.textContent ?? "").length);
  for (const el of byText) {
    const target = clickableAncestor(el);
    if (isVisible(target)) return target;
  }

  for (const selector of ROLL_DICE_BUTTON_SELECTORS) {
    const button = Array.from(root.querySelectorAll<HTMLElement>(selector))
      .find((el) => !el.closest("#hexkit-overlay-host"));
    if (button && isVisible(button)) {
      const text = button.textContent?.toLowerCase() ?? "";
      const className = typeof button.className === "string" ? button.className.toLowerCase() : "";
      const ariaLabel = (button.getAttribute("aria-label") ?? "").toLowerCase();
      if (text.includes("roll") || className.includes("roll") || ariaLabel.includes("roll")) {
        return button;
      }
    }
  }
  return null;
}

function clickableAncestor(el: HTMLElement): HTMLElement {
  let current: HTMLElement = el;
  for (let depth = 0; depth < 4 && current.parentElement; depth++) {
    if (current.tagName === "BUTTON" || current.getAttribute("role") === "button" ||
        typeof current.onclick === "function" || current.style.cursor === "pointer") {
      return current;
    }
    current = current.parentElement;
  }
  return el;
}

/**
 * Pure decision for tests: a visible, enabled Roll Dice control means it is
 * the local player's turn (Colonist doesn't render it otherwise). Only veto
 * when BOTH the active player and the current user are known and differ.
 */
export function shouldAutoRoll(input: {
  buttonFound: boolean;
  buttonEnabled: boolean;
  activePlayer: string | null;
  currentUserName: string | null;
}): boolean {
  if (!input.buttonFound || !input.buttonEnabled) return false;
  // "You" is the local player in Colonist surfaces, and bot-prefix /
  // avatar variants canonicalize — a raw string compare here vetoed
  // auto-roll for a whole turn live (prompt sat ~20s, Dec 21) when the
  // speculative active-player selectors returned a variant name.
  if (input.activePlayer && input.currentUserName &&
      !/^you$/i.test(input.activePlayer.trim()) &&
      canonicalPlayerKey(input.activePlayer) !== canonicalPlayerKey(input.currentUserName)) {
    return false;
  }
  return true;
}

/**
 * Checks if the roll dice button is currently enabled/clickable
 */
export function isRollButtonEnabled(button: HTMLElement): boolean {
  if ((button as HTMLButtonElement).disabled) {
    return false;
  }
  const className = typeof button.className === "string" ? button.className.toLowerCase() : "";
  if (className.includes("disabled") || className.includes("used") || className.includes("rolled")) {
    return false;
  }
  const ariaDisabled = button.getAttribute("aria-disabled");
  if (ariaDisabled === "true") {
    return false;
  }
  return true;
}

/**
 * Checks if it's the current user's turn by looking for their name in the active player indicator
 * This is a conservative check - we only auto-roll if we're confident it's the user's turn
 */
export function isCurrentUserTurn(root: HTMLElement, currentUserName: string): boolean {
  const activePlayer = findActivePlayer(root);
  if (!activePlayer) {
    return false;
  }
  // Compare case-insensitively
  return /^you$/i.test(activePlayer.trim()) ||
    canonicalPlayerKey(activePlayer) === canonicalPlayerKey(currentUserName);
}

/**
 * Gets the current user's name from the page
 * Tries multiple strategies to find the logged-in user's name
 */
export function getCurrentUserName(root: HTMLElement): string | null {
  const plausible = (text: string | null | undefined): string | null => {
    const cleaned = (text ?? "").replace(/\s+/g, " ").trim();
    if (!cleaned || cleaned.length >= 30) return null;
    if (/^\d+$/.test(cleaned) || /^(lumber|brick|wool|grain|ore|you)$/i.test(cleaned)) return null;
    return cleaned;
  };
  const USERNAME_SELECTOR =
    '[class*="userName" i], [class*="user-name" i], [class*="username" i], ' +
    '[data-testid*="user-name" i], [data-testid*="username" i]';

  // 1. The local player's own card: #player-card-inventory is only ever
  // rendered for the local hand. Walk up to the card container and take
  // its username — unambiguous even though every player card carries a
  // username element. (Live Dec 21 human game: a global first-match on
  // [class*=username] returned whichever player card came first in DOM
  // order as cards rotated, so "you" resolved to Janeta#3486 and steals
  // from Andrew231 were credited to her.)
  const inventory = root.querySelector<HTMLElement>("#player-card-inventory");
  let card: HTMLElement | null = inventory;
  for (let depth = 0; card && depth < 6; depth++, card = card.parentElement) {
    const names = new Set(
      Array.from(card.querySelectorAll<HTMLElement>(USERNAME_SELECTOR))
        .map((el) => plausible(el.textContent))
        .filter((n): n is string => n !== null),
    );
    if (names.size === 1) return [...names][0];
    if (names.size > 1) break; // climbed past the card into all players
  }

  // 2. Header/profile username, excluding anything inside a player card
  // or the game feed. Only trust it when all matches agree on one name;
  // several distinct usernames means player cards — guessing the first
  // is exactly the bug above, so return null instead.
  const headerNames = new Set(
    Array.from(root.querySelectorAll<HTMLElement>(
      `${USERNAME_SELECTOR}, [class*="profile" i] [class*="name" i]`,
    ))
      .filter((el) => !el.closest("#hexkit-overlay-host"))
      .filter((el) => !el.closest('[class*="playerCard" i], [class*="player-card" i], [class*="virtualScroller" i]'))
      .map((el) => plausible(el.textContent))
      .filter((n): n is string => n !== null),
  );
  if (headerNames.size === 1) return [...headerNames][0];

  // Fallback: check localStorage or other storage for username
  try {
    const stored = localStorage.getItem("colonist_username") ??
                   sessionStorage.getItem("colonist_username");
    if (stored) {
      return stored;
    }
    const userState = localStorage.getItem("userState");
    if (userState) {
      const parsed = JSON.parse(userState) as Record<string, unknown>;
      const name = parsed.username ?? parsed.userName ?? parsed.name ??
        (parsed.user as Record<string, unknown> | undefined)?.username;
      if (typeof name === "string" && name.length > 0 && name.length < 30) {
        return name;
      }
    }
  } catch {
    // Ignore storage access errors
  }

  return null;
}

function isVisible(element: HTMLElement): boolean {
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && element.getBoundingClientRect().width > 0;
}
/**
 * Development-card events for the local player from interleaved log row
 * texts (text nodes + img alts in DOM order — "Development Card" and
 * "Knight" are image alt text, never in textContent; the old scan read
 * textContent only, so "Andrew231 bought [Development Card]" never
 * matched and the hold never fired live, Dec 21 port9353).
 * Pure, unit-tested with exact live row shapes.
 */
export function devCardEventsFromRowTexts(
  texts: readonly string[],
  selfName: string | null,
): Array<"bought" | "used"> {
  const events: Array<"bought" | "used"> = [];
  for (const raw of texts) {
    const text = raw.replace(/\s+/g, " ").trim().replace(/^Player avatar\s*/i, "");
    const m = text.match(/^(.+?)\s+(bought|used)\b\s*(.*)$/i);
    if (!m) continue;
    const who = m[1].trim();
    const isSelf = /^you$/i.test(who) ||
      (selfName !== null && canonicalPlayerKey(who) === canonicalPlayerKey(selfName));
    if (!isSelf) continue;
    const rest = m[3];
    if (m[2].toLowerCase() === "bought" && /\bdevelopment card\b/i.test(rest)) {
      events.push("bought");
    } else if (m[2].toLowerCase() === "used" &&
      /\b(knight|monopoly|year of plenty|road building)\b/i.test(rest)) {
      events.push("used");
    }
  }
  return events;
}

export function devCardsInHand(events: ReadonlyArray<"bought" | "used">): number {
  let count = 0;
  for (const e of events) count += e === "bought" ? 1 : -1;
  return Math.max(0, count);
}
