import { describe, expect, it } from "vitest";
import {
  blockedTradingRows,
  blockedTradingState,
  filterBlockedTradingRows,
  parseBlockedTradingRow,
  type BlockedTradingRow,
} from "../src/features/trades/parser";

// The old legacy-parser tests were removed with the legacy trade
// path (speculative selectors that never matched live). This file now
// covers the blocked-trading actor filter: only the LOCAL player's
// "blocked trading with X" rows may drive the already-blocked guard /
// decline verification — another player's row for the same target must
// not fool either.

function row(text: string): BlockedTradingRow {
  const parsed = parseBlockedTradingRow(text);
  if (!parsed) throw new Error(`unparseable row: ${text}`);
  return parsed;
}

describe("blocked-trading actor filter", () => {
  const rows = [
    row("Gordon blocked trading with Agnola"), // other player, same target
    row("Andrew231 blocked trading with Agnola"), // local player
    row("Andrew231 unblocked trading with Agnola"),
    row("Andrew231 blocked trading with Ulrich"), // local, other target
  ];

  it("counts only local-player rows for the target", () => {
    expect(filterBlockedTradingRows(rows, "Agnola", "Andrew231")).toEqual([
      { player: "Andrew231", target: "Agnola", blocked: true },
      { player: "Andrew231", target: "Agnola", blocked: false },
    ]);
  });

  it("another player's block does not make us 'already blocked'", () => {
    const onlyOther = [row("Gordon blocked trading with Agnola")];
    expect(filterBlockedTradingRows(onlyOther, "Agnola", "Andrew231")).toEqual([]);
  });

  it("canonicalizes actor and target (bot prefix / avatar / case)", () => {
    const variants = [
      row("Player avatarAndrew231 blocked trading with botAgnola"),
      row("andrew231 blocked trading with Agnola"),
    ];
    expect(filterBlockedTradingRows(variants, "bot Agnola", "Andrew231")).toHaveLength(2);
  });

  it("'You' actor is always the local player", () => {
    const you = [row("You blocked trading with Agnola")];
    expect(filterBlockedTradingRows(you, "Agnola", "Andrew231")).toHaveLength(1);
    expect(filterBlockedTradingRows(you, "Agnola", null)).toHaveLength(1);
  });

  it("unknown local name: named-actor rows do not count (fail closed)", () => {
    expect(filterBlockedTradingRows(rows, "Agnola", null)).toEqual([]);
    expect(filterBlockedTradingRows(rows, null, "Andrew231")).toEqual([]);
  });

  it("blockedTradingRows/State over a fake log root apply the actor filter", () => {
    const texts = [
      "Gordon blocked trading with Agnola",
      "Andrew231 blocked trading with Agnola",
    ];
    const elements = texts.map((textContent) => ({
      textContent,
      closest: () => null,
      contains: () => false,
    }));
    const root = { querySelectorAll: () => elements };
    expect(blockedTradingRows(root as never, "Agnola", "Andrew231")).toEqual([
      { player: "Andrew231", target: "Agnola", blocked: true },
    ]);
    expect(blockedTradingState(root as never, "Agnola", "Andrew231"))
      .toEqual({ count: 1, lastBlocked: true });
    // Gordon's row alone would have verified a decline we never made.
    expect(blockedTradingState(root as never, "Agnola", "Gordon"))
      .toEqual({ count: 1, lastBlocked: true });
    expect(blockedTradingState(root as never, "Agnola", "Ellan"))
      .toEqual({ count: 0, lastBlocked: null });
  });
});
