import type { AutoRollListener, AutoRollEvent, AutoRollStats } from "./types";
import { findRollDiceButton, isRollButtonEnabled, shouldAutoRoll, getCurrentUserName } from "./parser";
import { findActivePlayer } from "../turn-timer/parser";
import { clickPromptWithAncestors, findPromptElement } from "../../shared/prompt";
import { dispatchSpaceKey, isTypingTarget, shouldSpaceRoll } from "../../shared/keyboard";
import { hexkitLog, hexkitLogThrottled } from "../../shared/debug";
import { setLocalPlayerName } from "../../shared/player-name";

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
  private devBought = 0;
  private devUsed = 0;
  private heldNoticeAt = 0;
  private checkInFlight = false;
  private readonly ROLL_COOLDOWN_MS = 2000; // Prevent rapid re-rolling
  private readonly POLLING_INTERVAL_MS = 500; // Check every second

  constructor(root: HTMLElement, listener: AutoRollListener) {
    this.root = root;
    this.listener = listener;
    this.currentUserName = getCurrentUserName(root);
    if (this.currentUserName) setLocalPlayerName(this.currentUserName);
  }

  start(): void {
    if (this.isRunning) {
      return;
    }
    this.isRunning = true;
    this.setupObserver();
    this.startPolling();
    // Enabling mid-turn must roll promptly, not wait for a mutation.
    this.checkAndRoll();
  }

  stop(): void {
    if (!this.isRunning) {
      return;
    }
    this.isRunning = false;
    this.teardownObserver();
    this.stopPolling();
  }

  private setupObserver(): void {
    this.observer = new MutationObserver((mutations) => {
      // Check if any mutation might indicate a turn change or dice roll
      let shouldCheck = false;
      for (const mutation of mutations) {
        if ((mutation.target as Element).closest?.("#hexkit-overlay-host")) {
          continue;
        }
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
    // Polling (500ms) + MutationObserver can overlap while a roll attempt
    // awaits the Space/click fallback; concurrent attempts could dispatch
    // Space twice (second Space = End Turn) or double-click. One at a time.
    if (this.checkInFlight) return;
    this.checkInFlight = true;
    try {
      await this.checkAndRollOnce();
    } finally {
      this.checkInFlight = false;
    }
  }

  private async checkAndRollOnce(): Promise<void> {
    if (!this.currentUserName) {
      this.currentUserName = getCurrentUserName(this.root);
      if (this.currentUserName) setLocalPlayerName(this.currentUserName);
    }

    const rollButton = findRollDiceButton(this.root);
    const activePlayer = findActivePlayer(this.root);
    const buttonEnabled = rollButton !== null && isRollButtonEnabled(rollButton);
    const decision = shouldAutoRoll({
      buttonFound: rollButton !== null,
      buttonEnabled,
      activePlayer,
      currentUserName: this.currentUserName,
    });
    if (rollButton) {
      // [AUTOROLL] diagnostics (throttled): a missed roll live was
      // indistinguishable from a correct dev-card hold. Log every stage.
      hexkitLogThrottled("AUTOROLL",
        `prompt seen: enabled=${buttonEnabled} active=${activePlayer ?? "?"} self=${this.currentUserName ?? "?"} decision=${decision ? "roll" : "veto"}`,
        20000);
    }
    if (!decision || !rollButton) {
      if (rollButton) {
        hexkitLogThrottled("AUTOROLL",
          `held: ${!buttonEnabled ? "prompt disabled/already rolled" : `not own turn (active=${activePlayer ?? "?"}, self=${this.currentUserName ?? "?"})`}`,
          20000);
      }
      return;
    }
    this.scanDevCards();
    if (this.devBought - this.devUsed > 0) {
      hexkitLogThrottled("AUTOROLL",
        `held: development card in hand (bought=${this.devBought} used=${this.devUsed})`, 20000);
      // Any dev card in hand (could be a playable Knight) blocks auto-roll.
      if (Date.now() - this.heldNoticeAt > 10000) {
        this.heldNoticeAt = Date.now();
        this.emitEvent({ type: "held-dev-card", timestamp: Date.now(), playerName: this.currentUserName ?? "you", message: "Auto-roll held: you have a development card in hand." });
      }
      return;
    }

    const now = Date.now();
    if (now - this.lastRollTime < this.ROLL_COOLDOWN_MS) {
      hexkitLogThrottled("AUTOROLL", "held: roll cooldown (already attempted this turn)", 20000);
      return;
    }

    try {
      // Primary: Spacebar (Colonist's Roll Dice shortcut). Guarded to a
      // confirmed Roll Dice prompt (Space is also End Turn) and never
      // while typing in chat. Synthetic keys may be ignored or shortcuts
      // may be Off in Colonist settings, so verify and fall back to click.
      let gone = false;
      if (shouldSpaceRoll({
        rollPromptPresent: findPromptElement(this.root, "Roll Dice") !== null,
        endTurnPromptPresent: false,
        typing: isTypingTarget(document.activeElement),
        autoRollEnabled: true,
      })) {
        hexkitLog("AUTOROLL", "dispatching Space (Roll Dice shortcut)");
        dispatchSpaceKey(document);
        await new Promise((resolve) => window.setTimeout(resolve, 450));
        gone = !findPromptElement(this.root, "Roll Dice");
      }
      if (!gone) {
        hexkitLog("AUTOROLL", "Space did not clear prompt; fallback click on Roll Dice");
        gone = await clickPromptWithAncestors(this.root, "Roll Dice", rollButton);
      }
      if (!gone) {
        // Prompt still present: don't count as rolled; retry next poll
        // after cooldown so we don't hammer clicks.
        hexkitLog("AUTOROLL", "prompt still present after Space+click; will retry after cooldown");
        this.lastRollTime = now;
        return;
      }
      hexkitLog("AUTOROLL", `rolled for ${this.currentUserName ?? "you"}`);
      this.lastRollTime = now;
      this.totalAutoRolls++;
      this.emitEvent({ type: "rolled", timestamp: now, playerName: this.currentUserName ?? "you" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to click roll button";
      this.lastError = message;
      hexkitLog("AUTOROLL", `error clicking roll button: ${message}`);
      this.emitEvent({ type: "error", timestamp: now, playerName: this.currentUserName ?? "you", message });
    }
  }

  private scanDevCards(): void {
    let bought = 0, used = 0;
    for (const el of Array.from(this.root.querySelectorAll<HTMLElement>("div, li, p"))) {
      if (el.closest("#hexkit-overlay-host")) continue;
      const text = (el.textContent ?? "").trim();
      if (text.length > 100) continue;
      if (Array.from(el.children).some((c) => /bought|used/i.test(c.textContent ?? ""))) continue;
      const self = this.currentUserName;
      const isSelf = /^You\b/.test(text) || (self !== null && text.startsWith(self));
      if (!isSelf) continue;
      if (/bought\b.*Development Card/i.test(text) || /^You bought/i.test(text)) bought++;
      if (/used (Knight|Monopoly|Year of Plenty|Road Building)/i.test(text)) used++;
    }
    // Append-only: virtualized log may hide rows; never shrink counts.
    this.devBought = Math.max(this.devBought, bought);
    this.devUsed = Math.max(this.devUsed, used);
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