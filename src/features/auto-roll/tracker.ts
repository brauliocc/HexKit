import type { AutoRollListener, AutoRollEvent, AutoRollEventType, AutoRollStats } from "./types";
import { findRollDiceButton, isRollButtonEnabled, isCurrentUserTurn, getCurrentUserName } from "./parser";

/**
 * AutoRollTracker - automatically rolls dice when it's the user's turn
 * Uses MutationObserver to detect turn changes and periodic scanning as fallback
 */
export class AutoRollTracker {
  private readonly root: HTMLElement;
  private readonly listener: AutoRollListener;
  private currentUserName: string | null = null;
  private observer: MutationObserver | null = null;
  private pollingTimer: number | undefined;
  private isRunning = false;
  private lastRollTime = 0;
  private totalAutoRolls = 0;
  private lastError: string | null = null;
  private readonly ROLL_COOLDOWN_MS = 2000; // Prevent rapid re-rolling
  private readonly POLLING_INTERVAL_MS = 1000; // Check every second

  constructor(root: HTMLElement, listener: AutoRollListener) {
    this.root = root;
    this.listener = listener;
    this.currentUserName = getCurrentUserName(root);
    console.debug("[HexKit:AutoRoll] Initialized for user:", this.currentUserName);
  }

  start(): void {
    if (this.isRunning) {
      return;
    }
    this.isRunning = true;
    this.setupObserver();
    this.startPolling();
    console.debug("[HexKit:AutoRoll] Started");
  }

  stop(): void {
    if (!this.isRunning) {
      return;
    }
    this.isRunning = false;
    this.teardownObserver();
    this.stopPolling();
    console.debug("[HexKit:AutoRoll] Stopped");
  }

  private setupObserver(): void {
    this.observer = new MutationObserver((mutations) => {
      // Check if any mutation might indicate a turn change or dice roll
      let shouldCheck = false;
      for (const mutation of mutations) {
        if (mutation.type === "attributes" &&
            (mutation.attributeName === "class" || mutation.attributeName === "aria-pressed" || mutation.attributeName === "disabled")) {
          shouldCheck = true;
          break;
        }
        if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
          shouldCheck = true;
          break;
        }
      }
      if (shouldCheck) {
        this.checkAndRoll();
      }
    });

    this.observer.observe(this.root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "aria-pressed", "disabled", "aria-disabled"],
    });
  }

  private teardownObserver(): void {
    this.observer?.disconnect();
    this.observer = null;
  }

  private startPolling(): void {
    this.pollingTimer = window.setInterval(() => {
      if (this.isRunning) {
        this.checkAndRoll();
      }
    }, this.POLLING_INTERVAL_MS);
  }

  private stopPolling(): void {
    if (this.pollingTimer !== undefined) {
      window.clearInterval(this.pollingTimer);
      this.pollingTimer = undefined;
    }
  }

  private async checkAndRoll(): Promise<void> {
    if (!this.currentUserName) {
      this.currentUserName = getCurrentUserName(this.root);
      if (!this.currentUserName) {
        return;
      }
    }

    // Check if it's the current user's turn
    if (!isCurrentUserTurn(this.root, this.currentUserName)) {
      return;
    }

    // Find the roll dice button
    const rollButton = findRollDiceButton(this.root);
    if (!rollButton) {
      this.emitEvent({ type: "button-not-found", timestamp: Date.now(), playerName: this.currentUserName });
      return;
    }

    // Check if button is enabled (not already rolled)
    if (!isRollButtonEnabled(rollButton)) {
      return;
    }

    // Check cooldown to prevent rapid re-rolling
    const now = Date.now();
    if (now - this.lastRollTime < this.ROLL_COOLDOWN_MS) {
      return;
    }

    // Attempt to click the button
    try {
      console.debug("[HexKit:AutoRoll] Clicking roll dice button for", this.currentUserName);
      rollButton.click();
      this.lastRollTime = now;
      this.totalAutoRolls++;
      this.emitEvent({ type: "rolled", timestamp: now, playerName: this.currentUserName });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to click roll button";
      this.lastError = message;
      console.error("[HexKit:AutoRoll] Error clicking roll button:", error);
      this.emitEvent({ type: "error", timestamp: now, playerName: this.currentUserName, message });
    }
  }

  private emitEvent(event: AutoRollEvent): void {
    this.listener(event);
  }

  getStats(): AutoRollStats {
    return {
      totalAutoRolls: this.totalAutoRolls,
      lastRollTime: this.lastRollTime || null,
      lastError: this.lastError,
    };
  }
}