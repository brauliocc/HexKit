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
  // Try to find user name in various places
  const userSelectors = [
    '[class*="userName" i]',
    '[class*="user-name" i]',
    '[class*="username" i]',
    '[data-testid*="user-name" i]',
    '[data-testid*="username" i]',
    '[class*="profile" i] [class*="name" i]',
  ];

  for (const selector of userSelectors) {
    const element = Array.from(root.querySelectorAll<HTMLElement>(selector))
      .find((el) => !el.closest("#hexkit-overlay-host"));
    if (element) {
      const text = element.textContent?.trim();
      if (text && text.length > 0 && text.length < 30) {
        return text;
      }
    }
  }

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
