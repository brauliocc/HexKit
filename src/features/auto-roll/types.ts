/**
 * Auto-roll dice feature types
 */

export type AutoRollListener = (event: AutoRollEvent) => void;

export type AutoRollEventType = "rolled" | "error" | "held-dev-card";

export type AutoRollEvent = {
  type: AutoRollEventType;
  timestamp: number;
  playerName?: string;
  message?: string;
};
