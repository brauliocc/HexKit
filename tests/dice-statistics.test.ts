import { describe, expect, it } from "vitest";
import { calculateDiceStats, calculatePlayerLuck, calculateSumStats } from "../src/features/dice/statistics";
import type { RollEvent } from "../src/features/dice/types";

function roll(total: number, playerName = "Alice"): RollEvent {
  return {
    id: `${playerName}-${total}-${Math.random()}`,
    playerName,
    total,
    source: "event-history",
    confidence: "high",
    observedAt: 0,
  };
}

describe("2d6 statistics", () => {
  it("calculates expected counts from the bell curve", () => {
    const stats = calculateSumStats(Array.from({ length: 36 }, (_, index) => roll((index % 11) + 2)));
    expect(stats.find((stat) => stat.total === 2)?.probability).toBeCloseTo(1 / 36);
    expect(stats.find((stat) => stat.total === 2)?.expected).toBe(1);
    expect(stats.find((stat) => stat.total === 7)?.probability).toBeCloseTo(1 / 6);
    expect(stats.find((stat) => stat.total === 7)?.expected).toBe(6);
    expect(stats.find((stat) => stat.total === 12)?.expected).toBe(1);
  });

  it("marks strong deviations and leaves normal variation yellow", () => {
    const events = [
      ...Array.from({ length: 20 }, () => roll(7)),
      ...Array.from({ length: 2 }, () => roll(2)),
    ];
    const stats = calculateSumStats(events);
    expect(stats.find((stat) => stat.total === 7)?.status).toBe("above");
    expect(stats.find((stat) => stat.total === 2)?.status).toBe("above");
    expect(stats.find((stat) => stat.total === 12)?.status).toBe("average");
  });

  it("calculates player luck from the expected total of seven", () => {
    const events = [roll(12, "Alice"), roll(12, "Alice"), roll(2, "Bob"), roll(2, "Bob")];
    const players = calculatePlayerLuck(events, 2);
    const alice = players.find((player) => player.playerName === "Alice");
    expect(alice?.total).toBe(24);
    expect(alice?.expectedTotal).toBe(14);
    expect(alice?.average).toBe(12);
    expect(alice?.deviation).toBe(10);
    expect(players.find((player) => player.playerName === "Bob")?.total).toBe(4);
    expect(alice?.status).toBe("above");
    expect(players.find((player) => player.playerName === "Bob")?.status).toBe("below");
  });

  it("does not invent player luck for unattributed rolls", () => {
    const stats = calculateDiceStats([roll(7), { ...roll(8), playerName: null }]);
    expect(stats.players).toHaveLength(1);
    expect(stats.players[0].playerName).toBe("Alice");
  });
});
