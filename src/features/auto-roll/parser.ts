import { findActivePlayer } from "../turn-timer/parser";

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
export function findRollDiceButton(root: HTMLElement): HTMLButtonElement | null {
  for (const selector of ROLL_DICE_BUTTON_SELECTORS) {
    const button = Array.from(root.querySelectorAll<HTMLButtonElement>(selector))
      .find((el) => !el.closest("#hexkit-overlay-host, #hexkit-integrated-host"));
    if (button && isVisible(button)) {
      // Additional check: make sure it's actually a roll button, not something else
      const text = button.textContent?.toLowerCase() ?? "";
      const className = button.className.toLowerCase();
      const ariaLabel = (button.getAttribute("aria-label") ?? "").toLowerCase();

      // Look for roll/dice related text
      if (
        text.includes("roll") ||
        text.includes("dice") ||
        className.includes("roll") ||
        className.includes("dice") ||
        ariaLabel.includes("roll") ||
        ariaLabel.includes("dice")
      ) {
        return button;
      }

      // If it's the only button matching and has roll/dice in class, use it
      if (className.includes("roll") || className.includes("dice")) {
        return button;
      }
    }
  }
  return null;
}

/**
 * Checks if the roll dice button is currently enabled/clickable
 */
export function isRollButtonEnabled(button: HTMLButtonElement): boolean {
  if (button.disabled) {
    return false;
  }
  const className = button.className.toLowerCase();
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
  return activePlayer.toLowerCase() === currentUserName.toLowerCase();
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
      .find((el) => !el.closest("#hexkit-overlay-host, #hexkit-integrated-host"));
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
  } catch {
    // Ignore storage access errors
  }

  return null;
}

function isVisible(element: HTMLElement): boolean {
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && element.getBoundingClientRect().width > 0;
}