import type { AutoRollListener, AutoRollEvent, AutoRollStats } from "./types";
import { findRollDiceButton, isRollButtonEnabled, shouldAutoRoll, getCurrentUserName, devCardEventsFromRowTexts, devCardsInHand } from "./parser";
import { rowTextWithAlts } from "../robber/parser";
import { mergeRollSequences } from "../dice/stream";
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
  private devEventKeys: string[] = [];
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

    // Scan dev cards on every poll, not only at roll-decision time: bought
    // rows virtualize out of the log before the next turn's prompt.
    this.scanDevCards();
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
        `prompt seen: enabled=${buttonEnabled} active=${activePlayer ?? "?"} self=${this.currentUserName ?? "?"} decision=${decision ? "roll" : "veto"} devCards=${devCardsInHand(this.devEventKeys as Array<"bought" | "used">)}`,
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
    if (devCardsInHand(this.devEventKeys as Array<"bought" | "used">) > 0) {
      hexkitLogThrottled("AUTOROLL",
        `held: development card in hand (devCards=${devCardsInHand(this.devEventKeys as Array<"bought" | "used">)} bought=${this.devBought} used=${this.devUsed})`, 20000);
      // Any dev card in hand (could be a playable Knight) blocks auto-roll.
      if (Date.now() - this.heldNoticeAt > 10000) {
        this.heldNoticeAt = Date.now();
        this.emitEvent({ type: "held-dev-card", timestamp: Date.now(), playerName: this.currentUserName ?? "you", message: "Auto-roll held — development card in hand." });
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
    // Feed rows ([data-index]) with img alt text interleaved — same shape
    // as robber/dice. The old body-wide textContent scan could never see
    // "Development Card" (alt text) and only ran at roll-decision time,
    // after bought rows had virtualized away (Dec 21 port9353: 3 dev
    // cards in hand, auto-roll fired every turn, no hold).
    const indexed = Array.from(this.root.querySelectorAll<HTMLElement>("[data-index]"))
      .filter((el) => !el.closest("#hexkit-overlay-host"));
    let rows = indexed;
    if (rows.length === 0) {
      const all = Array.from(this.root.querySelectorAll<HTMLElement>("div, li, p"))
        .filter((el) => !el.closest("#hexkit-overlay-host"))
        .filter((el) => (el.textContent ?? "").trim().length <= 160);
      rows = all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
    }
    const texts = rows.map((el) => rowTextWithAlts(el));
    const visible = devCardEventsFromRowTexts(texts, this.currentUserName);
    const merged = mergeRollSequences(this.devEventKeys, visible);
    if (merged.length === this.devEventKeys.length) return;
    this.devEventKeys = merged;
    this.devBought = merged.filter((e) => e === "bought").length;
    this.devUsed = merged.filter((e) => e === "used").length;
    hexkitLog("AUTOROLL",
      `dev cards: bought=${this.devBought} used=${this.devUsed} inHand=${devCardsInHand(merged as Array<"bought" | "used">)}`);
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