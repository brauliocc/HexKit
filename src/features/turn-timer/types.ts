export type TurnTimerEventType = "start" | "end";

export type TurnTimerEvent = {
  id: string;
  playerName: string;
  type: TurnTimerEventType;
  timestamp: number;
  turnNumber: number;
  /** Open-trade waiting time within this turn (end events). */
  tradeWaitMs?: number;
};

export type PlayerTurnStats = {
  playerName: string;
  turnsTaken: number;
  totalTimeMs: number;
  /** Total excluding open-trade waiting. */
  activeTimeMs: number;
  averageActiveTimeMs: number;
  maxTimeMs: number;
  currentTurnStartTime: number | null;
  isCurrentTurn: boolean;
};

export type TurnTimerStats = {
  players: PlayerTurnStats[];
  currentPlayer: string | null;
  currentTurnStartTime: number | null;
  currentTurnNumber: number;
  currentTradeWaitMs: number;
  currentTradeOpen: boolean;
  /** Elapsed on the current turn; stops growing once finalized. */
  currentTurnElapsedMs: number;
  /** True after finalize(): the current turn is closed and frozen. */
  finalized: boolean;
};

export type TurnTimerListener = (stats: TurnTimerStats, event?: TurnTimerEvent) => void;
