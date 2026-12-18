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

import { shouldAutoRoll } from "../src/features/auto-roll/parser";
import { resourceFromString, classifyTradeSectionLabel } from "../src/features/trades/parser";
import { isSetupPhaseText } from "../src/features/turn-timer/parser";
import { DiceTracker } from "../src/features/dice/tracker";

describe("live-game fixes (Edge bot game 2026-12-18)", () => {
  it("auto-roll: visible enabled Roll Dice button is the turn signal", () => {
    expect(shouldAutoRoll({ buttonFound: true, buttonEnabled: true, activePlayer: null, currentUserName: null })).toBe(true);
    expect(shouldAutoRoll({ buttonFound: true, buttonEnabled: true, activePlayer: "ship1094", currentUserName: null })).toBe(true);
    expect(shouldAutoRoll({ buttonFound: true, buttonEnabled: true, activePlayer: "Silvio", currentUserName: "ship1094" })).toBe(false);
    expect(shouldAutoRoll({ buttonFound: false, buttonEnabled: true, activePlayer: null, currentUserName: null })).toBe(false);
    expect(shouldAutoRoll({ buttonFound: true, buttonEnabled: false, activePlayer: null, currentUserName: null })).toBe(false);
  });

  it("trade resource icons and section labels parse from real-DOM strings", () => {
    expect(resourceFromString("ore")).toBe("ore");
    expect(resourceFromString("/assets/card_lumber.png")).toBe("lumber");
    expect(resourceFromString("sheep")).toBe("wool");
    expect(resourceFromString("wheat")).toBe("grain");
    expect(resourceFromString("development card")).toBeNull();
    expect(classifyTradeSectionLabel("You give")).toBe("requested");
    expect(classifyTradeSectionLabel("They want")).toBe("requested");
    expect(classifyTradeSectionLabel("You get")).toBe("offered");
    expect(classifyTradeSectionLabel("Answer Trade")).toBeNull();
  });

  it("setup placements are not turns until the first roll", () => {
    expect(isSetupPhaseText("ship1094 placed a settlement. Silvio placed a road.")).toBe(true);
    expect(isSetupPhaseText("ship1094 placed a settlement. Silvio rolled a 7.")).toBe(false);
    expect(isSetupPhaseText("Silvio rolled a 9")).toBe(false);
  });

  it("dice tracker seed restores recorded rolls without duplicates (no shrink)", () => {
    const fakeRoot = { querySelectorAll: () => [] } as unknown as HTMLElement;
    const tracker = new DiceTracker(fakeRoot, () => undefined, "game1");
    const events = [7, 9, 10].map((total, i) => ({
      id: `game1:event:${i}:alice:${total}`,
      playerName: "Alice",
      total,
      source: "event-history" as const,
      confidence: "high" as const,
      observedAt: i,
    }));
    tracker.seed(events);
    tracker.seed(events);
    expect(tracker.getEvents()).toHaveLength(3);
    expect(tracker.getEvents().map((e) => e.total)).toEqual([7, 9, 10]);
  });
});
