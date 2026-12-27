import type { AutoRollListener, AutoRollEvent } from "./types";
import { ScanCoalescer } from "../../shared/coalesce";
import { findRollDiceButton, isRollButtonEnabled, shouldAutoRoll, getCurrentUserName, devCardRowKeys, devCardCountsFromKeys } from "./parser";
import { rowTextWithAlts } from "../robber/parser";
import { mergeRollSequences } from "../dice/stream";
import { findActivePlayer } from "../turn-timer/parser";
import { clickPromptRevalidated, findPromptElement } from "../../shared/prompt";
import { GenerationToken } from "../../shared/generation";
import { dispatchSpaceKey, isTypingTarget, shouldSpaceRoll } from "../../shared/keyboard";
import { hexkitLog, hexkitLogThrottled } from "../../shared/debug";
import { setLocalPlayerName } from "../../shared/player-name";

export type DevCardState = { rowKeys: string[]; baselineKeys: string[] };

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
  // Anchored row-sequence keys (see devCardRowKeys): dev rows are
  // identified by data-index and/or surrounding rows, not bare
  // bought/used tokens. Baseline = rows counted before a Reset.
  private devRowKeys: string[] = [];
  private devBaselineKeys: string[] = [];
  private heldNoticeAt = 0;
  private checkInFlight = false;
  // Mutation-triggered checks coalesce (150ms / 500ms max-wait); the
  // 500ms poll and the immediate start() check are unchanged, so roll
  // latency is not regressed. Coalescing only delays the *scan*; the
  // Space/click revalidation at action time is untouched.
  private readonly checkCoalescer = new ScanCoalescer(() => { void this.checkAndRoll(); }, 150, 500);
  private readonly generation = new GenerationToken();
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
      return; // idempotent: no duplicate observer/polling
    }
    this.generation.invalidate(); // attempts from a previous run are stale
    this.isRunning = true;
    this.setupObserver();
    this.startPolling();
    // Enabling mid-turn must roll promptly, not wait for a mutation.
    this.checkAndRoll();
  }

  stop(): void {
    // Cancel any in-flight attempt (Space sleep / fallback click) even
    // if stop is called twice: pending clicks must not fire after the
    // feature is disabled.
    this.generation.invalidate();
    this.isRunning = false;
    this.checkCoalescer.cancel();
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
        this.checkCoalescer.schedule();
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
      await this.checkAndRollOnce(this.generation.capture());
    } finally {
      this.checkInFlight = false;
    }
  }

  private async checkAndRollOnce(generation: number): Promise<void> {
    const isCurrent = () => this.isRunning && this.generation.isCurrent(generation);
    if (!isCurrent()) return;
    if (!this.currentUserName) {
      this.currentUserName = getCurrentUserName(this.root);
      if (this.currentUserName) setLocalPlayerName(this.currentUserName);
    }

    // Scan dev cards on every poll, not only at roll-decision time: bought
    // rows virtualize out of the log before the next turn's prompt.
    this.scanDevCards();
    const rollButton = findRollDiceButton(this.root);
    // findActivePlayer sweeps many selectors; it only matters when a
    // Roll Dice control exists to veto.
    const activePlayer = rollButton ? findActivePlayer(this.root) : null;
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
        `prompt seen: enabled=${buttonEnabled} active=${activePlayer ?? "?"} self=${this.currentUserName ?? "?"} decision=${decision ? "roll" : "veto"} devCards=${devCardCountsFromKeys(this.devRowKeys).inHand}`,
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
    const devCounts = devCardCountsFromKeys(this.devRowKeys);
    if (devCounts.inHand > 0) {
      hexkitLogThrottled("AUTOROLL",
        `held: development card in hand (devCards=${devCounts.inHand} bought=${devCounts.bought} used=${devCounts.used})`, 20000);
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
      // Re-find the prompt immediately before acting: the decision-time
      // node may be stale (prompt flipped to End Turn / Place Settlement
      // during dev-card scan), and Space on a flipped prompt ends turn.
      const promptNow = findPromptElement(this.root, "Roll Dice");
      if (!promptNow || !isRollButtonEnabled(promptNow)) {
        hexkitLogThrottled("AUTOROLL",
          "Roll Dice prompt gone/disabled before Space/click; not acting on stale prompt", 20000);
        return;
      }
      if (!isCurrent()) return;
      if (shouldSpaceRoll({
        rollPromptPresent: true,
        endTurnPromptPresent: false,
        typing: isTypingTarget(document.activeElement),
        autoRollEnabled: true,
      })) {
        hexkitLog("AUTOROLL", "dispatching Space (Roll Dice shortcut)");
        dispatchSpaceKey(document);
        await new Promise((resolve) => window.setTimeout(resolve, 450));
        // Disabled mid-sleep: no fallback click, no rolled event.
        if (!isCurrent()) return;
        gone = !findPromptElement(this.root, "Roll Dice");
      }
      if (!gone) {
        if (!isCurrent()) return;
        // Re-find/revalidate immediately before the fallback click:
        // abort if the prompt is gone/changed or no longer an enabled
        // Roll Dice control. Never click the decision-time node or
        // climb its ancestors blindly (clickPromptRevalidated re-finds
        // before every click and caps ancestor climbing).
        const fresh = findPromptElement(this.root, "Roll Dice");
        if (!fresh) {
          gone = true;
        } else if (!isRollButtonEnabled(fresh)) {
          hexkitLog("AUTOROLL", "fallback aborted: Roll Dice prompt present but disabled/changed");
          this.lastRollTime = now;
          return;
        } else {
          hexkitLog("AUTOROLL", "Space did not clear prompt; fallback click on Roll Dice");
          gone = await clickPromptRevalidated(this.root, "Roll Dice", {
            shouldContinue: isCurrent,
          });
          if (!isCurrent()) return;
        }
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
      this.emitEvent({ type: "rolled", timestamp: now, playerName: this.currentUserName ?? "you" });
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : "Failed to click roll button";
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
      const allSet = new Set<HTMLElement>(all);
      const hasCandidateDescendant = new Set<HTMLElement>();
      for (const el of all) {
        for (let p = el.parentElement; p; p = p.parentElement) if (allSet.has(p)) hasCandidateDescendant.add(p);
      }
      rows = all.filter((el) => !hasCandidateDescendant.has(el));
    }
    const visible = devCardRowKeys(
      rows.map((el) => ({
        text: rowTextWithAlts(el),
        index: el.getAttribute("data-index") ?? el.getAttribute("data-event-id") ?? el.getAttribute("data-id"),
      })),
      this.currentUserName,
    );
    const recorded = [...this.devBaselineKeys, ...this.devRowKeys];
    const merged = mergeRollSequences(recorded, visible);
    if (merged.length === recorded.length) return;
    this.devRowKeys = merged.slice(this.devBaselineKeys.length);
    const counts = devCardCountsFromKeys(this.devRowKeys);
    hexkitLog("AUTOROLL",
      `dev cards: bought=${counts.bought} used=${counts.used} inHand=${counts.inHand}`);
  }

  private emitEvent(event: AutoRollEvent): void {
    this.listener(event);
  }

  /**
   * Dev-card state for the current game. The content script saves it on
   * disable and seeds it back on re-enable (same game only), so toggling
   * auto-roll no longer loses the hold; a new game starts fresh.
   */
  getDevCardState(): DevCardState {
    return { rowKeys: [...this.devRowKeys], baselineKeys: [...this.devBaselineKeys] };
  }

  seedDevCardState(state: DevCardState): void {
    this.devRowKeys = [...state.rowKeys];
    this.devBaselineKeys = [...state.baselineKeys];
  }

  /** Reset game data: visible rows become baseline, hand count clears. */
  resetDevCards(): void {
    this.devBaselineKeys = [...this.devBaselineKeys, ...this.devRowKeys];
    this.devRowKeys = [];
  }

}