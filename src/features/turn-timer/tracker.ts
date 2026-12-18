import { parseTurnEvents, findActivePlayer, detectDiceRoll } from "./parser";
import { calculateTurnTimerStats, getCurrentTurnElapsed } from "./statistics";
import type { TurnTimerEvent, TurnTimerStats, PlayerTurnStats } from "./types";

export type TurnTimerListener = (stats: TurnTimerStats, event?: TurnTimerEvent) => void;

export class TurnTimerTracker {
  private readonly events: TurnTimerEvent[] = [];
  private readonly seenFingerprints = new Set<string>();
  private observer: MutationObserver | null = null;
  private previousActivePlayer: string | null = null;
  private currentTurnNumber = 0;
  private currentTurnStartTime: number | null = null;
  private gameId: string;
  private scanInterval: number | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly listener: TurnTimerListener,
    gameId = window.location.href,
  ) {
    this.gameId = gameId;
  }

  start(): void {
    this.scan();
    this.observer = new MutationObserver(() => this.scan());
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });

    // Also run periodic scans to catch turn timer updates that might not trigger mutations
    // (e.g., CSS animations, timer countdowns)
    this.scanInterval = window.setInterval(() => this.scan(), 1000);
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
    this.seenFingerprints.clear();
    this.previousActivePlayer = null;
    this.currentTurnNumber = 0;
    this.currentTurnStartTime = null;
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

  private scan(): void {
    const events = parseTurnEvents(this.root, this.previousActivePlayer, this.currentTurnNumber);
    let addedEvent: TurnTimerEvent | undefined;

    for (const parsed of events) {
      if (this.seenFingerprints.has(parsed.fingerprint)) {
        continue;
      }

      const id = `${this.gameId}:${parsed.fingerprint}`;
      const event: TurnTimerEvent = {
        id,
        playerName: parsed.playerName,
        type: parsed.type,
        timestamp: Date.now(),
        turnNumber: parsed.turnNumber,
      };

      this.seenFingerprints.add(parsed.fingerprint);
      this.events.push(event);

      // Update internal state
      if (parsed.type === "start") {
        this.previousActivePlayer = parsed.playerName;
        this.currentTurnNumber = parsed.turnNumber;
        this.currentTurnStartTime = event.timestamp;
      } else if (parsed.type === "end") {
        // Turn ended, but keep previousActivePlayer until next start
        this.currentTurnStartTime = null;
      }

      addedEvent = event;
    }

    // If no parsed events but we have an active player, check if turn ended via dice roll
    if (!addedEvent && this.previousActivePlayer && this.currentTurnStartTime) {
      if (detectDiceRoll(this.root)) {
        // Dice was rolled, turn ended
        const endEvent: TurnTimerEvent = {
          id: `${this.gameId}:turn-end:${this.previousActivePlayer}:${this.currentTurnNumber}:${Date.now()}`,
          playerName: this.previousActivePlayer,
          type: "end",
          timestamp: Date.now(),
          turnNumber: this.currentTurnNumber,
        };
        this.events.push(endEvent);
        this.currentTurnStartTime = null;
        addedEvent = endEvent;
      }
    }

    // Also check if active player changed without explicit events (fallback)
    if (!addedEvent) {
      const activePlayer = findActivePlayer(this.root);
      if (activePlayer && activePlayer !== this.previousActivePlayer) {
        // New player's turn started
        this.currentTurnNumber++;
        const startEvent: TurnTimerEvent = {
          id: `${this.gameId}:turn-start:${activePlayer}:${this.currentTurnNumber}:${Date.now()}`,
          playerName: activePlayer,
          type: "start",
          timestamp: Date.now(),
          turnNumber: this.currentTurnNumber,
        };
        this.previousActivePlayer = activePlayer;
        this.currentTurnStartTime = startEvent.timestamp;
        this.events.push(startEvent);
        addedEvent = startEvent;
      }
    }

    if (addedEvent) {
      this.emit(addedEvent);
    } else {
      // Still emit periodically to update current turn elapsed time
      this.emit();
    }
  }

  private emit(event?: TurnTimerEvent): void {
    const stats = calculateTurnTimerStats(
      this.events,
      this.currentTurnStartTime,
      this.previousActivePlayer,
      this.currentTurnNumber,
    );
    this.listener(stats, event);
  }
}

// Re-export types for convenience
export type { TurnTimerEvent, TurnTimerStats, PlayerTurnStats } from "./types";
export { calculateTurnTimerStats, formatDuration, formatDurationPrecise, getCurrentTurnElapsed } from "./statistics";