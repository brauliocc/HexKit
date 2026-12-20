/**
 * Auto-roll dice feature types
 */

export type AutoRollListener = (event: AutoRollEvent) => void;

export type AutoRollEventType = "rolled" | "error" | "held-dev-card" | "not-your-turn" | "button-not-found";

export type AutoRollEvent = {
  type: AutoRollEventType;
  timestamp: number;
  playerName?: string;
  message?: string;
};

export type AutoRollStats = {
  totalAutoRolls: number;
  lastRollTime: number | null;
  lastError: string | null;
};