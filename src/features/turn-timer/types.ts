export type TurnTimerEventType = "start" | "end";

export type TurnTimerEvent = {
  id: string;
  playerName: string;
  type: TurnTimerEventType;
  timestamp: number;
  turnNumber: number;
};

export type PlayerTurnStats = {
  playerName: string;
  turnsTaken: number;
  totalTimeMs: number;
  averageTimeMs: number;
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
};

export type TurnTimerListener = (stats: TurnTimerStats, event?: TurnTimerEvent) => void;

export type ParsedTurnEvent = {
  playerName: string;
  type: TurnTimerEventType;
  fingerprint: string;
  turnNumber: number;
};