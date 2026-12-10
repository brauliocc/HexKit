import { describe, expect, it } from "vitest";
import { parseRollText, parseRollWithDiceImages } from "../src/features/dice/parser";

describe("dice event parser", () => {
  it("parses a named total roll", () => {
    expect(parseRollText("Alice rolled a 7", "event-history")).toMatchObject({
      playerName: "Alice",
      total: 7,
      confidence: "high",
    });
  });

  it("parses individual dice and validates their total", () => {
    expect(parseRollText("Bob rolled 3 + 5", "event-history")).toMatchObject({
      playerName: "Bob",
      total: 8,
      dice: [3, 5],
    });
  });

  it("parses dice image values from Colonist feed text", () => {
    expect(parseRollWithDiceImages("Andrew231 rolled", [2, 4])).toMatchObject({
      playerName: "Andrew231",
      total: 6,
      dice: [2, 4],
      source: "chat",
    });
  });

  it("supports a roll event whose text names the player afterward", () => {
    expect(parseRollText("Rolled 10 by Carol", "event-history")).toMatchObject({
      playerName: "Carol",
      total: 10,
      confidence: "medium",
    });
  });

  it("ignores ordinary chat", () => {
    expect(parseRollText("Alice is trading wheat for ore", "chat")).toBeNull();
  });
});
