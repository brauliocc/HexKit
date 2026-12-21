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
  averageTimeMs: number;
  averageActiveTimeMs: number;
  minTimeMs: number;
  maxTimeMs: number;
  currentTurnStartTime: number | null;
  isCurrentTurn: boolean;
};

export type TurnTimerStats = {
  totalTurns: number;
  totalTimeMs: number;
  averageTurnTimeMs: number;
  players: PlayerTurnStats[];
  currentPlayer: string | null;
  currentTurnStartTime: number | null;
  currentTurnNumber: number;
  currentTradeWaitMs: number;
  currentTradeOpen: boolean;
};

export type TurnTimerListener = (stats: TurnTimerStats, event?: TurnTimerEvent) => void;

export type ParsedTurnEvent = {
  playerName: string;
  type: TurnTimerEventType;
  fingerprint: string;
  turnNumber: number;
};