import { findActivePlayer, isSetupPhaseText } from "./parser";
import { findPromptElement } from "../../shared/prompt";
import { findTradePanel } from "../trades/parser";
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
  private tradeOpenSince: number | null = null;
  private tradeWaitMs = 0;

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
    this.tradeOpenSince = null;
    this.tradeWaitMs = 0;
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
      const placing = findActivePlayer(this.root);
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
    this.updateTradeState();
    const activePlayer = findActivePlayer(this.root);
    if (activePlayer && activePlayer !== this.previousActivePlayer) {
      const now = Date.now();
      if (this.previousActivePlayer && this.currentTurnStartTime !== null) {
        this.events.push({
          id: `${this.gameId}:turn-end:${this.previousActivePlayer}:${this.currentTurnNumber}:${now}`,
          playerName: this.previousActivePlayer,
          type: "end",
          timestamp: now,
          turnNumber: this.currentTurnNumber,
          tradeWaitMs: this.currentTradeWaitMs(now),
        });
      }
      this.tradeWaitMs = 0;
      this.tradeOpenSince = null;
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

    // No turn change: only the 1s tick re-emits, to update elapsed time.
    if (tick && this.previousActivePlayer && this.currentTurnStartTime !== null) {
      this.emit();
    }
  }

  /** Open trade = Answer Trade prompt or trade panel visible. While open
   * during a player's turn, that waiting time is excluded from active. */
  private updateTradeState(): void {
    const open = Boolean(findPromptElement(this.root, "Answer Trade") || findTradePanel(this.root));
    const now = Date.now();
    if (open && this.tradeOpenSince === null) this.tradeOpenSince = now;
    if (!open && this.tradeOpenSince !== null) {
      this.tradeWaitMs += now - this.tradeOpenSince;
      this.tradeOpenSince = null;
    }
  }

  private currentTradeWaitMs(now: number): number {
    return this.tradeWaitMs + (this.tradeOpenSince !== null ? now - this.tradeOpenSince : 0);
  }

  private emit(event?: TurnTimerEvent): void {
    const stats = calculateTurnTimerStats(
      this.events,
      this.currentTurnStartTime,
      this.previousActivePlayer,
      this.currentTurnNumber,
      this.currentTradeWaitMs(Date.now()),
      this.tradeOpenSince !== null,
    );
    this.listener(stats, event);
  }
}

// Re-export types for convenience
export type { TurnTimerEvent, TurnTimerStats, PlayerTurnStats } from "./types";
export { calculateTurnTimerStats, formatDuration, formatDurationPrecise, getCurrentTurnElapsed } from "./statistics";
