export type RollSource = "event-history" | "chat" | "unknown";
export type Confidence = "high" | "medium";
export type DiceStatus = "above" | "below" | "average";

export type RollEvent = {
  id: string;
  playerName: string | null;
  total: number;
  dice?: [number, number];
  source: RollSource;
  confidence: Confidence;
  observedAt: number;
};

export type SumStat = {
  total: number;
  observed: number;
  expected: number;
  probability: number;
  deviation: number;
  zScore: number;
  status: DiceStatus;
};

export type PlayerLuck = {
  playerName: string;
  rolls: number;
  total: number;
  expectedTotal: number;
  average: number;
  deviation: number;
  zScore: number | null;
  status: DiceStatus | "insufficient";
};

export type DiceStats = {
  rollCount: number;
  sums: SumStat[];
  players: PlayerLuck[];
};
