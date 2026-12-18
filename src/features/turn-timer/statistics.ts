import type { TurnTimerEvent, TurnTimerStats, PlayerTurnStats } from "./types";

const MS_TO_SECONDS = 1000;

/**
 * Calculates turn timer statistics from events
 */
export function calculateTurnTimerStats(
  events: readonly TurnTimerEvent[],
  currentTurnStartTime: number | null,
  currentPlayer: string | null,
  currentTurnNumber: number,
  currentTradeWaitMs = 0,
  currentTradeOpen = false
): TurnTimerStats {
  const now = Date.now();

  // Group events by player
  const playerEvents = new Map<string, TurnTimerEvent[]>();
  for (const event of events) {
    const list = playerEvents.get(event.playerName) ?? [];
    list.push(event);
    playerEvents.set(event.playerName, list);
  }

  // Calculate stats per player
  const players: PlayerTurnStats[] = [];

  for (const [playerName, events] of playerEvents) {
    // Sort events by timestamp
    events.sort((a, b) => a.timestamp - b.timestamp);

    const completedTurns: { start: number; end: number; duration: number; active: number }[] = [];
    let currentTurnStart: number | null = null;

    for (const event of events) {
      if (event.type === "start") {
        currentTurnStart = event.timestamp;
      } else if (event.type === "end" && currentTurnStart !== null) {
        completedTurns.push({
          start: currentTurnStart,
          end: event.timestamp,
          duration: event.timestamp - currentTurnStart,
          active: Math.max(0, event.timestamp - currentTurnStart - (event.tradeWaitMs ?? 0)),
        });
        currentTurnStart = null;
      }
    }

    // Handle current ongoing turn
    let currentTurnStartTime: number | null = null;
    let isCurrentTurn = false;
    if (playerName === currentPlayer && currentTurnStartTime !== null) {
      // This is handled at the stats level
    } else if (playerName === currentPlayer && currentTurnStart !== null) {
      // Player has a started turn but no end event yet
      currentTurnStartTime = currentTurnStart;
      isCurrentTurn = true;
    }

    const durations = completedTurns.map((t) => t.active);
    const totalTimeMs = completedTurns.reduce((sum, t) => sum + t.duration, 0);
    const activeTimeMs = durations.reduce((sum, d) => sum + d, 0);
    const turnsTaken = durations.length;

    let minTimeMs = 0;
    let maxTimeMs = 0;
    let averageTimeMs = 0;

    if (durations.length > 0) {
      minTimeMs = Math.min(...durations);
      maxTimeMs = Math.max(...durations);
      averageTimeMs = totalTimeMs / durations.length;
    }

    players.push({
      playerName,
      turnsTaken,
      totalTimeMs,
      activeTimeMs,
      averageTimeMs,
      averageActiveTimeMs: durations.length ? activeTimeMs / durations.length : 0,
      minTimeMs,
      maxTimeMs,
      currentTurnStartTime,
      isCurrentTurn: false, // Will be set correctly below
    });
  }

  // Sort players alphabetically
  players.sort((a, b) => a.playerName.localeCompare(b.playerName));

  // Update current player's isCurrentTurn flag
  if (currentPlayer) {
    const currentPlayerStats = players.find((p) => p.playerName === currentPlayer);
    if (currentPlayerStats) {
      currentPlayerStats.isCurrentTurn = true;
      currentPlayerStats.currentTurnStartTime = currentTurnStartTime;
    }
  }

  // Overall stats
  const allDurations = players.flatMap((p) => {
    // We need to reconstruct durations from playerEvents for accurate totals
    const events = playerEvents.get(p.playerName) ?? [];
    const durations: number[] = [];
    let turnStart: number | null = null;
    for (const event of events) {
      if (event.type === "start") {
        turnStart = event.timestamp;
      } else if (event.type === "end" && turnStart !== null) {
        durations.push(event.timestamp - turnStart);
        turnStart = null;
      }
    }
    return durations;
  });

  const totalTurns = allDurations.length;
  const totalTimeMs = allDurations.reduce((sum, d) => sum + d, 0);
  const averageTurnTimeMs = totalTurns > 0 ? totalTimeMs / totalTurns : 0;

  return {
    totalTurns,
    totalTimeMs,
    averageTurnTimeMs,
    players,
    currentPlayer,
    currentTurnStartTime,
    currentTurnNumber,
    currentTradeWaitMs,
    currentTradeOpen,
  };
}

/**
 * Formats milliseconds into a human-readable string (e.g., "1m 30s", "45s")
 */
export function formatDuration(ms: number): string {
  if (ms < 0) return "0s";
  const seconds = Math.floor(ms / MS_TO_SECONDS);
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;

  if (minutes > 0) {
    return `${minutes}m ${remainingSeconds}s`;
  }
  return `${seconds}s`;
}

/**
 * Formats milliseconds as seconds with one decimal (e.g., "45.2s")
 */
export function formatDurationPrecise(ms: number): string {
  if (ms < 0) return "0.0s";
  return `${(ms / MS_TO_SECONDS).toFixed(1)}s`;
}

/**
 * Gets the current turn elapsed time for the active player
 */
export function getCurrentTurnElapsed(currentTurnStartTime: number | null): number {
  if (!currentTurnStartTime) return 0;
  return Date.now() - currentTurnStartTime;
}