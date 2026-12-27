import { findActivePlayer, isSetupPhaseText } from "./parser";
import { findPromptElement } from "../../shared/prompt";
import { findTradePanel } from "../trades/parser";
import { canonicalPlayerKey, displayPlayerName } from "../../shared/player-name";
import { hexkitLog } from "../../shared/debug";
import { ScanCoalescer, hasExternalMutation } from "../../shared/coalesce";
import { calculateTurnTimerStats } from "./statistics";
import type { TurnTimerEvent, TurnTimerStats } from "./types";

export type TurnTimerListener = (stats: TurnTimerStats, event?: TurnTimerEvent) => void;

/** State that survives a tracking toggle within the same game. */
export type TurnTimerTrackerState = {
  events: TurnTimerEvent[];
  previousActivePlayer: string | null;
  currentTurnNumber: number;
  currentTurnStartTime: number | null;
  setupEnded: boolean;
  inSetup: boolean;
  finalizedAt: number | null;
  tradeWait: { openSince: number | null; accumulatedMs: number; latchedStale: boolean };
};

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
  private events: TurnTimerEvent[] = [];
  private observer: MutationObserver | null = null;
  private previousActivePlayer: string | null = null;
  private currentTurnNumber = 0;
  private currentTurnStartTime: number | null = null;
  private readonly gameId: string;
  private scanInterval: number | null = null;
  private readonly tradeWait = new TradeWaitTracker();
  private running = false;
  // Setup latch: once a roll (or a recorded turn) has been seen, setup is
  // over for this game and never re-entered. Setup used to be re-derived
  // from visible rows on every scan, so a virtualized feed window showing
  // a placement row with no roll row mid-game flipped back to "setup"
  // and stopped recording turns.
  private setupEnded = false;
  private inSetup = false;
  private finalizedAt: number | null = null;
  private readonly scanCoalescer = new ScanCoalescer(() => this.scan(), 200, 1000);

  constructor(
    private readonly root: HTMLElement,
    private readonly listener: TurnTimerListener,
    gameId = window.location.href,
  ) {
    this.gameId = gameId;
  }

  start(): void {
    if (this.running) return; // idempotent: no duplicate observer/interval
    this.running = true;
    this.scan();
    this.observer = new MutationObserver((mutations) => {
      // Ignore mutations caused by HexKit's own UI; coalesce the rest.
      if (hasExternalMutation(mutations)) this.scanCoalescer.schedule();
    });
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });

    // 1s tick only to refresh the live elapsed-time display.
    this.scanInterval = window.setInterval(() => this.scan(true), 1000);
    // Emit seeded/current state even if the scan changed nothing.
    this.emit();
  }

  stop(): void {
    this.running = false;
    this.scanCoalescer.cancel();
    this.observer?.disconnect();
    this.observer = null;
    if (this.scanInterval !== null) {
      window.clearInterval(this.scanInterval);
      this.scanInterval = null;
    }
  }

  reset(): void {
    this.events = [];
    this.previousActivePlayer = null;
    this.currentTurnNumber = 0;
    this.currentTurnStartTime = null;
    this.tradeWait.reset();
    // Unfreeze (Reset after Finalize restarts tracking), but keep the
    // setup latch: reset is within the same game, and a game already
    // past setup must not fall back into it. A new game gets a fresh
    // tracker with the latch cleared.
    this.finalizedAt = null;
    this.emit();
  }

  /**
   * Freeze at game end: close the current turn at `now` and stop
   * recording. Current-turn elapsed must not keep growing after the
   * game ends, and post-game active-player changes are not turns.
   */
  finalize(now = Date.now()): void {
    if (this.finalizedAt !== null) return;
    this.finalizedAt = now;
    if (this.previousActivePlayer && this.currentTurnStartTime !== null && this.currentTurnNumber > 0) {
      this.events.push({
        id: `${this.gameId}:turn-end:${this.previousActivePlayer}:${this.currentTurnNumber}:${now}:final`,
        playerName: this.previousActivePlayer,
        type: "end",
        timestamp: now,
        turnNumber: this.currentTurnNumber,
        tradeWaitMs: this.tradeWait.waitMs(now),
      });
    }
    hexkitLog("TIMER", "finalized; current turn frozen");
    this.emit();
  }

  /** Restore state from a previous tracker for the same game (toggle). */
  seed(state: TurnTimerTrackerState): void {
    this.events = [...state.events];
    this.previousActivePlayer = state.previousActivePlayer;
    this.currentTurnNumber = state.currentTurnNumber;
    this.currentTurnStartTime = state.currentTurnStartTime;
    this.setupEnded = state.setupEnded;
    this.inSetup = state.inSetup;
    this.finalizedAt = state.finalizedAt;
    this.tradeWait.restore(state.tradeWait);
  }

  getState(): TurnTimerTrackerState {
    return {
      events: [...this.events],
      previousActivePlayer: this.previousActivePlayer,
      currentTurnNumber: this.currentTurnNumber,
      currentTurnStartTime: this.currentTurnStartTime,
      setupEnded: this.setupEnded,
      inSetup: this.inSetup,
      finalizedAt: this.finalizedAt,
      tradeWait: this.tradeWait.snapshot(),
    };
  }

  getEvents(): readonly TurnTimerEvent[] {
    return this.events;
  }

  getCurrentTurnNumber(): number {
    return this.currentTurnNumber;
  }

  private scan(tick = false): void {
    if (this.finalizedAt !== null) {
      // Frozen: only the tick re-emits, with elapsed pinned at finalize.
      if (tick) this.emit();
      return;
    }
    const text = this.root.textContent ?? "";
    if (!this.setupEnded && /\brolled\b/i.test(text)) {
      this.setupEnded = true;
    }
    if (!this.setupEnded && (isSetupPhaseText(text) || this.inSetup)) {
      // Setup placements are not turns: track who is placing for display,
      // but record no turn events until the first roll appears. Stay in
      // setup even if placement rows virtualize out of the window before
      // any roll is seen — only a roll/turn latches setup over.
      this.inSetup = true;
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
    if (this.inSetup) {
      // Setup -> game transition: clear unconditionally so setup time,
      // the placing player, and any stray events never leak into turn
      // stats (the old guard only cleared when turn number and events
      // were both still zero).
      this.inSetup = false;
      this.setupEnded = true;
      this.events = [];
      this.currentTurnNumber = 0;
      this.previousActivePlayer = null;
      this.currentTurnStartTime = null;
      this.tradeWait.reset();
      hexkitLog("TIMER", "setup ended; turn timing starts clean");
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
      this.tradeWait.onTurnChange(now, this.isTradeOpen(tick));
      this.currentTurnNumber += 1;
      this.previousActivePlayer = activePlayer;
      this.currentTurnStartTime = now;
      // A recorded turn also latches setup over (tracker may have
      // started mid-game with no roll row in the visible window).
      this.setupEnded = true;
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

    this.tradeWait.update(this.isTradeOpen(tick), Date.now());
    // No turn change: only the 1s tick re-emits, to update elapsed time.
    if (tick && this.previousActivePlayer && this.currentTurnStartTime !== null) {
      this.emit();
    }
  }

  private isTradeOpen(fullSweep = false): boolean {
    if (findPromptElement(this.root, "Answer Trade")) return true;
    // findTradePanel is a full geometry sweep; the panel only matters
    // without a prompt when a trade wait is already open (prompt clicked
    // away) — the 1s tick still does the full check as backstop.
    if (!fullSweep && !this.tradeWait.isOpen) return false;
    return Boolean(findTradePanel(this.root));
  }

  private emit(event?: TurnTimerEvent): void {
    const now = Date.now();
    const elapsed = this.currentTurnStartTime !== null
      ? Math.max(0, (this.finalizedAt ?? now) - this.currentTurnStartTime)
      : 0;
    const stats = calculateTurnTimerStats(
      this.events,
      this.currentTurnStartTime,
      this.previousActivePlayer,
      this.currentTurnNumber,
      this.tradeWait.waitMs(this.finalizedAt ?? now),
      this.finalizedAt === null && this.tradeWait.isOpen,
      elapsed,
      this.finalizedAt !== null,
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

  snapshot(): { openSince: number | null; accumulatedMs: number; latchedStale: boolean } {
    return { openSince: this.openSince, accumulatedMs: this.accumulatedMs, latchedStale: this.latchedStale };
  }

  restore(state: { openSince: number | null; accumulatedMs: number; latchedStale: boolean }): void {
    this.openSince = state.openSince;
    this.accumulatedMs = state.accumulatedMs;
    this.latchedStale = state.latchedStale;
  }

  waitMs(now: number): number {
    return this.accumulatedMs + (this.openSince !== null ? now - this.openSince : 0);
  }
}

// Re-export types for convenience
export type { TurnTimerEvent, TurnTimerStats, PlayerTurnStats } from "./types";
export { calculateTurnTimerStats, formatDuration, formatDurationPrecise } from "./statistics";
