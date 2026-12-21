import { findActivePlayer, isSetupPhaseText } from "./parser";
import { findPromptElement } from "../../shared/prompt";
import { findTradePanel } from "../trades/parser";
import { canonicalPlayerKey, displayPlayerName } from "../../shared/player-name";
import { hexkitLog } from "../../shared/debug";
import { calculateTurnTimerStats } from "./statistics";
import type { TurnTimerEvent, TurnTimerStats } from "./types";

export type TurnTimerListener = (stats: TurnTimerStats, event?: TurnTimerEvent) => void;

/**
 * Tracks per-player turn durations from the active-player indicator.
 *
 * A turn ends when the active player changes (the next player's start is the
 * previous player's end). The previous implementation also "ended" a turn
 * whenever any recent feed entry mentioned a dice roll, which fired almost
 * immediately after every turn start and produced ~0.1s durations, and it
 * emitted stats on every DOM mutation. Emitting re-renders HexKit's own
 * integrated panel (light DOM), whose mutations re-triggered this observer —
 * an infinite loop that froze the page when the integrated panel was on.
 */
export class TurnTimerTracker {
  private readonly events: TurnTimerEvent[] = [];
  private observer: MutationObserver | null = null;
  private previousActivePlayer: string | null = null;
  private currentTurnNumber = 0;
  private currentTurnStartTime: number | null = null;
  private readonly gameId: string;
  private scanInterval: number | null = null;
  private readonly tradeWait = new TradeWaitTracker();

  constructor(
    private readonly root: HTMLElement,
    private readonly listener: TurnTimerListener,
    gameId = window.location.href,
  ) {
    this.gameId = gameId;
  }

  start(): void {
    this.scan();
    this.observer = new MutationObserver((mutations) => {
      // Ignore mutations caused by HexKit's own UI.
      const external = mutations.some(
        (mutation) => !(mutation.target as Element).closest?.("#hexkit-overlay-host"),
      );
      if (external) {
        this.scan();
      }
    });
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });

    // 1s tick only to refresh the live elapsed-time display.
    this.scanInterval = window.setInterval(() => this.scan(true), 1000);
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    if (this.scanInterval !== null) {
      window.clearInterval(this.scanInterval);
      this.scanInterval = null;
    }
  }

  reset(): void {
    this.events.length = 0;
    this.previousActivePlayer = null;
    this.currentTurnNumber = 0;
    this.currentTurnStartTime = null;
    this.tradeWait.reset();
    this.emit();
  }

  getEvents(): readonly TurnTimerEvent[] {
    return this.events;
  }

  getCurrentTurnNumber(): number {
    return this.currentTurnNumber;
  }

  getCurrentPlayer(): string | null {
    return this.previousActivePlayer;
  }

  getCurrentTurnStartTime(): number | null {
    return this.currentTurnStartTime;
  }

  private scan(tick = false): void {
    if (isSetupPhaseText(this.root.textContent ?? "")) {
      // Setup placements are not turns: track who is placing for display,
      // but record no turn events until the first roll appears.
      const placingRaw = findActivePlayer(this.root);
      const placing = placingRaw ? displayPlayerName(placingRaw) : null;
      if (placing && placing !== this.previousActivePlayer) {
        this.previousActivePlayer = placing;
        this.currentTurnStartTime = Date.now();
        this.emit();
      } else if (tick && this.previousActivePlayer) {
        this.emit();
      }
      return;
    }
    // First non-setup scan: start clean so setup time never leaks in.
    if (this.currentTurnNumber === 0 && this.events.length === 0) {
      this.previousActivePlayer = null;
      this.currentTurnStartTime = null;
    }
    const activeRaw = findActivePlayer(this.root);
    const activePlayer = activeRaw ? displayPlayerName(activeRaw) : null;
    if (activePlayer && this.previousActivePlayer &&
        canonicalPlayerKey(activePlayer) === canonicalPlayerKey(this.previousActivePlayer)) {
      // Same player, different surface form ("bot Capon" -> "Capon").
      this.previousActivePlayer = activePlayer;
    }
    if (activePlayer && activePlayer !== this.previousActivePlayer) {
      const now = Date.now();
      if (this.previousActivePlayer && this.currentTurnStartTime !== null) {
        this.events.push({
          id: `${this.gameId}:turn-end:${this.previousActivePlayer}:${this.currentTurnNumber}:${now}`,
          playerName: this.previousActivePlayer,
          type: "end",
          timestamp: now,
          turnNumber: this.currentTurnNumber,
          tradeWaitMs: this.tradeWait.waitMs(now),
        });
      }
      // Trade wait belongs to the ending turn. A panel still visible
      // into the next turn is a stale/unanswered offer: latch it off
      // until it actually closes, so "(trade open)" cannot stick and
      // freeze the next player's active time (Dec 21: 39s total, 0s
      // active on Andrew's turns with no panel).
      this.tradeWait.onTurnChange(now, this.isTradeOpen());
      this.currentTurnNumber += 1;
      this.previousActivePlayer = activePlayer;
      this.currentTurnStartTime = now;
      const startEvent: TurnTimerEvent = {
        id: `${this.gameId}:turn-start:${activePlayer}:${this.currentTurnNumber}:${now}`,
        playerName: activePlayer,
        type: "start",
        timestamp: now,
        turnNumber: this.currentTurnNumber,
      };
      this.events.push(startEvent);
      this.emit(startEvent);
      return;
    }

    this.tradeWait.update(this.isTradeOpen(), Date.now());
    // No turn change: only the 1s tick re-emits, to update elapsed time.
    if (tick && this.previousActivePlayer && this.currentTurnStartTime !== null) {
      this.emit();
    }
  }

  private isTradeOpen(): boolean {
    return Boolean(findPromptElement(this.root, "Answer Trade") || findTradePanel(this.root));
  }

  private emit(event?: TurnTimerEvent): void {
    const stats = calculateTurnTimerStats(
      this.events,
      this.currentTurnStartTime,
      this.previousActivePlayer,
      this.currentTurnNumber,
      this.tradeWait.waitMs(Date.now()),
      this.tradeWait.isOpen,
    );
    this.listener(stats, event);
  }
}

/**
 * Open-trade wait accounting for one turn. Pure state machine, tested.
 * - update(open): panel/prompt appeared or disappeared.
 * - onTurnChange(stillOpen): wait is finalized for the ending turn; if
 *   the offer is still visible it is stale for the next player and is
 *   latched off until it closes and a genuinely new offer opens.
 */
export class TradeWaitTracker {
  private openSince: number | null = null;
  private accumulatedMs = 0;
  private latchedStale = false;

  get isOpen(): boolean { return this.openSince !== null; }

  reset(): void {
    this.openSince = null;
    this.accumulatedMs = 0;
    this.latchedStale = false;
  }

  update(open: boolean, now: number): void {
    if (!open) {
      if (this.openSince !== null) {
        this.accumulatedMs += now - this.openSince;
        this.openSince = null;
        hexkitLog("TIMER", "trade closed; active time resumed", { tradeWaitMs: this.accumulatedMs });
      }
      this.latchedStale = false;
      return;
    }
    if (this.latchedStale) return;
    if (this.openSince === null) {
      this.openSince = now;
      hexkitLog("TIMER", "trade open; active time paused");
    }
  }

  /** Returns wait ms for the ending turn, then resets for the next. */
  onTurnChange(now: number, stillOpen: boolean): number {
    const wait = this.waitMs(now);
    this.accumulatedMs = 0;
    this.openSince = null;
    this.latchedStale = stillOpen;
    if (stillOpen) hexkitLog("TIMER", "turn changed with trade still open; treating as stale for next player");
    return wait;
  }

  waitMs(now: number): number {
    return this.accumulatedMs + (this.openSince !== null ? now - this.openSince : 0);
  }
}

// Re-export types for convenience
export type { TurnTimerEvent, TurnTimerStats, PlayerTurnStats } from "./types";
export { calculateTurnTimerStats, formatDuration, formatDurationPrecise, getCurrentTurnElapsed } from "./statistics";
