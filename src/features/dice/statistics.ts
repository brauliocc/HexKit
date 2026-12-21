import type { DiceStats, DiceStatus, PlayerLuck, RollEvent, SumStat } from "./types";
import { canonicalPlayerKey, displayPlayerName, isPseudoPlayerName } from "../../shared/player-name";

export const DICE_SUMS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;
export const DICE_WAYS = [1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1] as const;
export const EXPECTED_ROLL = 7;
export const ROLL_VARIANCE = 35 / 6;
export const STATUS_Z_THRESHOLD = 1;

export function calculateDiceStats(events: readonly RollEvent[], minimumPlayerRolls = 3): DiceStats {
  const sums = calculateSumStats(events);
  const players = calculatePlayerLuck(events, minimumPlayerRolls);

  return {
    rollCount: events.length,
    sums,
    players,
  };
}

export function calculateSumStats(events: readonly RollEvent[]): SumStat[] {
  const rollCount = events.length;
  const counts = new Map<number, number>();

  for (const event of events) {
    counts.set(event.total, (counts.get(event.total) ?? 0) + 1);
  }

  return DICE_SUMS.map((total, index) => {
    const observed = counts.get(total) ?? 0;
    const probability = DICE_WAYS[index] / 36;
    const expected = rollCount * probability;
    const variance = rollCount * probability * (1 - probability);
    const deviation = observed - expected;
    const zScore = variance > 0 ? deviation / Math.sqrt(variance) : 0;

    return {
      total,
      observed,
      expected,
      probability,
      deviation,
      zScore,
      status: classifyStatus(zScore),
    };
  });
}

export function calculatePlayerLuck(events: readonly RollEvent[], minimumRolls = 3): PlayerLuck[] {
  const byPlayer = new Map<string, { name: string; total: number; rolls: number }>();

  for (const event of events) {
    if (!event.playerName || isPseudoPlayerName(event.playerName)) {
      continue;
    }

    const key = canonicalPlayerKey(event.playerName);
    const current = byPlayer.get(key) ?? { name: displayPlayerName(event.playerName), total: 0, rolls: 0 };
    current.total += event.total;
    current.rolls += 1;
    byPlayer.set(key, current);
  }

  return [...byPlayer.values()]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map(({ name, total, rolls }) => {
      const expectedTotal = EXPECTED_ROLL * rolls;
      const zScore = rolls > 0 ? (total - expectedTotal) / Math.sqrt(rolls * ROLL_VARIANCE) : null;

      return {
        playerName: name,
        rolls,
        total,
        expectedTotal,
        average: total / rolls,
        deviation: total - expectedTotal,
        zScore,
        status: rolls < minimumRolls || zScore === null ? "insufficient" : classifyStatus(zScore),
      };
    });
}

export function classifyStatus(zScore: number): DiceStatus {
  if (zScore >= STATUS_Z_THRESHOLD) {
    return "above";
  }
  if (zScore <= -STATUS_Z_THRESHOLD) {
    return "below";
  }
  return "average";
}

/**
 * Deviation ratio matching Colonist Buddy's display: observed percent
 * divided by expected percent rounded to one decimal (e.g. roll 12,
 * count 1 at 16 rolls: 6.25% / 2.8% = 2.23, vs exact 2.25).
 */
export function deviationRatio(observed: number, rollCount: number, probability: number): number | null {
  if (rollCount <= 0 || probability <= 0) return null;
  const observedPct = (observed / rollCount) * 100;
  const expectedPct = Math.round(probability * 1000) / 10;
  return expectedPct > 0 ? observedPct / expectedPct : null;
}
