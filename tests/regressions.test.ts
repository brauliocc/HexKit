import { describe, expect, it, vi } from "vitest";
import { parseRollText, parseRollWithDiceImages } from "../src/features/dice/parser";
import { evaluateTrade } from "../src/features/trades/policy";
import { calculateTurnTimerStats } from "../src/features/turn-timer/statistics";
import { subscribeToSettings } from "../src/shared/settings";

describe("dice parser chat false positives", () => {
  it("does not count chat messages mentioning a roll", () => {
    // Regression: this was counted as a roll by a fake player named "Bob: I".
    expect(parseRollText("Bob: I rolled a 7 yesterday", "chat")).toBeNull();
    expect(parseRollText("Alice: nice, you rolled 12!", "chat")).toBeNull();
    expect(parseRollWithDiceImages("Bob: I rolled", [3, 4])).toBeNull();
  });

  it("parses total with dice pair in parentheses", () => {
    expect(parseRollText("Alice rolled 7 (3 + 4)", "event-history")).toMatchObject({
      playerName: "Alice",
      total: 7,
      dice: [3, 4],
    });
    expect(parseRollText("Alice rolled 8 (3 + 4)", "event-history")).toBeNull();
  });

  it("still parses plain feed entries", () => {
    expect(parseRollText("Andrew231 rolled a 9", "event-history")).toMatchObject({
      playerName: "Andrew231",
      total: 9,
    });
  });
});

describe("trade policy with empty inventory", () => {
  it("rejects when the player has no cards at all", () => {
    const decision = evaluateTrade({
      id: "t",
      incoming: true,
      requested: { grain: 1 },
      offered: { brick: 1 },
      inventory: {},
      confidence: "high",
      rejectButton: null,
    });
    expect(decision).toMatchObject({ shouldReject: true, missing: { grain: 1 } });
  });
});

describe("turn timer statistics", () => {
  it("measures a turn from start to the next player's start", () => {
    const stats = calculateTurnTimerStats(
      [
        { id: "1", playerName: "Alice", type: "start", timestamp: 1000, turnNumber: 1 },
        { id: "2", playerName: "Alice", type: "end", timestamp: 11000, turnNumber: 1 },
        { id: "3", playerName: "Bob", type: "start", timestamp: 11000, turnNumber: 2 },
      ],
      11000,
      "Bob",
      2,
    );
    const alice = stats.players.find((p) => p.playerName === "Alice");
    expect(alice).toMatchObject({ turnsTaken: 1, totalTimeMs: 10000, averageTimeMs: 10000 });
    expect(stats.currentPlayer).toBe("Bob");
    expect(stats.currentTurnStartTime).toBe(11000);
  });
});

describe("settings subscription", () => {
  it("forwards panel position changes, not just booleans", () => {
    const holder: { listener?: (changes: Record<string, { newValue: unknown }>, area: string) => void } = {};
    vi.stubGlobal("chrome", {
      storage: {
        sync: {},
        onChanged: {
          addListener: (fn: typeof holder.listener) => { holder.listener = fn; },
          removeListener: () => undefined,
        },
      },
    });
    try {
      const patches: unknown[] = [];
      const unsubscribe = subscribeToSettings((patch) => patches.push(patch));
      holder.listener?.({ panelX: { newValue: -1 }, panelY: { newValue: -1 }, compactMode: { newValue: true } }, "sync");
      expect(patches).toEqual([{ compactMode: true, panelX: -1, panelY: -1 }]);
      unsubscribe();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
