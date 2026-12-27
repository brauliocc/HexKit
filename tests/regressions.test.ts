import { calculateTurnTimerStats } from "../src/features/turn-timer/statistics";
import { describe, expect, it, vi } from "vitest";
import { parseRollText, parseRollWithDiceImages } from "../src/features/dice/parser";
import { evaluateTrade } from "../src/features/trades/policy";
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
    expect(alice).toMatchObject({ turnsTaken: 1, totalTimeMs: 10000, averageActiveTimeMs: 10000, maxTimeMs: 10000 });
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

import { mergeRollSequences } from "../src/features/dice/stream";
import { matchesPrompt } from "../src/shared/prompt";
import { pickDeclineByGeometry } from "../src/features/trades/parser";

describe("DOM inspection fixes (Edge #trade8314)", () => {
  it("virtualized log: shrink/scroll/restore never loses or duplicates rolls", () => {
    const all = ["a:7:3+4", "b:9:4+5", "c:10:5+5", "d:12:6+6", "e:8:4+4", "f:7:2+5"];
    let recorded = mergeRollSequences([], all.slice(0, 4));
    expect(recorded).toHaveLength(4);
    // Chat expanded: only last 2 rows in DOM
    recorded = mergeRollSequences(recorded, all.slice(2, 4));
    expect(recorded).toHaveLength(4);
    // Scroll recreates rows
    recorded = mergeRollSequences(recorded, all.slice(0, 4));
    expect(recorded).toHaveLength(4);
    // New rolls append
    recorded = mergeRollSequences(recorded, all.slice(2, 6));
    expect(recorded).toEqual(all);
    // Identical duplicate roll by same player still counts when it extends
    recorded = mergeRollSequences(recorded, ["e:8:4+4", "f:7:2+5", "f:7:2+5"]);
    expect(recorded).toHaveLength(7);
  });

  it("prompt bar matching: title and text+timer, not buttons", () => {
    expect(matchesPrompt("Roll Dice00:29", null, "Roll Dice")).toBe(true);
    expect(matchesPrompt("Roll Dice 00:29", null, "Roll Dice")).toBe(true);
    expect(matchesPrompt("", "Roll Dice", "Roll Dice")).toBe(true);
    expect(matchesPrompt("Answer Trade", "Answer Trade", "Answer Trade")).toBe(true);
    expect(matchesPrompt("Roll Dice please", null, "Roll Dice")).toBe(false);
  });

  it("decline is second-rightmost unnamed clickable in trade panel", () => {
    const rects = [
      { id: "pencil", x: 700, width: 32 },
      { id: "decline-x", x: 750, width: 32 },
      { id: "accept-check", x: 800, width: 32 },
    ];
    expect(pickDeclineByGeometry(rects)?.id).toBe("decline-x");
    expect(pickDeclineByGeometry([rects[0]])).toBeNull();
  });

  it("concatenated NAMErolled row with dice images parses", () => {
    expect(parseRollWithDiceImages("ship1094rolled", [4, 1])).toMatchObject({
      playerName: "ship1094",
      total: 5,
      dice: [4, 1],
    });
  });
});

import { shouldOverrideFullscreenKey, shouldSpaceRoll, isTypingTarget } from "../src/shared/keyboard";

describe("keyboard controls (F fullscreen, Space roll)", () => {
  it("F override: plain f/F only, no modifiers, not while typing", () => {
    expect(shouldOverrideFullscreenKey({ key: "f" }, false)).toBe(true);
    expect(shouldOverrideFullscreenKey({ key: "F" }, false)).toBe(true);
    expect(shouldOverrideFullscreenKey({ key: "f" }, true)).toBe(false);
    expect(shouldOverrideFullscreenKey({ key: "f", ctrlKey: true }, false)).toBe(false);
    expect(shouldOverrideFullscreenKey({ key: "f", metaKey: true }, false)).toBe(false);
    expect(shouldOverrideFullscreenKey({ key: "f", repeat: true }, false)).toBe(false);
    expect(shouldOverrideFullscreenKey({ key: "p" }, false)).toBe(false);
  });

  it("space roll only on confirmed Roll Dice prompt, never typing/end-turn", () => {
    const base = { rollPromptPresent: true, endTurnPromptPresent: false, typing: false, autoRollEnabled: true };
    expect(shouldSpaceRoll(base)).toBe(true);
    expect(shouldSpaceRoll({ ...base, typing: true })).toBe(false);
    expect(shouldSpaceRoll({ ...base, rollPromptPresent: false })).toBe(false);
    expect(shouldSpaceRoll({ ...base, endTurnPromptPresent: true })).toBe(false);
    expect(shouldSpaceRoll({ ...base, autoRollEnabled: false })).toBe(false);
  });

  it("typing target detection covers inputs and contentEditable", () => {
    expect(isTypingTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: "TEXTAREA" } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe("re-test fixes (27c1c32)", () => {
  it("resource alt casing from live panel parses", () => {
    expect(resourceFromString("Grain")).toBe("grain");
    expect(resourceFromString("Ore")).toBe("ore");
    expect(resourceFromString("Lumber")).toBe("lumber");
  });
});

import { countResourceAlts } from "../src/features/trades/parser";

describe("live debug trade log row", () => {
  it("counts repeated resource alts per unit (2 Lumber for 1 Wool)", () => {
    expect(countResourceAlts(["Lumber", "Lumber"])).toEqual({ lumber: 2 });
    expect(countResourceAlts(["Wool"])).toEqual({ wool: 1 });
    expect(countResourceAlts(["card_ore.abc.svg", "Ore"])).toEqual({ ore: 2 });
  });
});

import { deviationRatio } from "../src/features/dice/statistics";

describe("deviation ratio matches Colonist Buddy", () => {
  it("roll 12 count 1 at 16 rolls = 2.23 (6.25% / 2.8%)", () => {
    expect(deviationRatio(1, 16, 1 / 36)?.toFixed(2)).toBe("2.23");
  });
  it("roll 7 at expected = ~1.00 (16.67% / 16.7%)", () => {
    expect(deviationRatio(6, 36, 6 / 36)?.toFixed(2)).toBe("1.00");
  });
});

describe("dual turn timers", () => {
  it("active excludes open-trade wait, total includes it", () => {
    const stats = calculateTurnTimerStats([
      { id: "1", playerName: "Alice", type: "start", timestamp: 0, turnNumber: 1 },
      { id: "2", playerName: "Alice", type: "end", timestamp: 60000, turnNumber: 1, tradeWaitMs: 20000 },
      { id: "3", playerName: "Alice", type: "start", timestamp: 100000, turnNumber: 2 },
      { id: "4", playerName: "Alice", type: "end", timestamp: 130000, turnNumber: 2, tradeWaitMs: 5000 },
    ], null, null, 2);
    const alice = stats.players[0];
    expect(alice.totalTimeMs).toBe(90000);
    expect(alice.activeTimeMs).toBe(65000);
    expect(alice.averageActiveTimeMs).toBe(32500);
    expect(alice.maxTimeMs).toBe(40000);
  });
});

import { parseRobberLogText, calculateRobberStats } from "../src/features/robber/parser";

describe("robber tracker (UNVERIFIED log phrasings)", () => {
  it("parses steal / robber move / blocked", () => {
    expect(parseRobberLogText("Alice stole from Bob")).toEqual({ kind: "steal", thief: "Alice", victim: "Bob", cards: 1 });
    expect(parseRobberLogText("Alice moved the robber")).toEqual({ kind: "robberMoved", player: "Alice" });
    expect(parseRobberLogText("The robber blocked Bob's grain")?.kind).toBe("blocked");
  });
  it("aggregates per player", () => {
    const stats = calculateRobberStats([
      { kind: "steal", thief: "Alice", victim: "Bob", cards: 1 },
      { kind: "steal", thief: "Carol", victim: "Bob", cards: 1 },
      { kind: "blocked", victim: "Bob", resource: "grain", count: 1 },
    ]);
    const bob = stats.find((p) => p.playerName === "Bob")!;
    expect(bob.stolenFromTimes).toBe(2);
    expect(bob.blocks).toBe(1);
    expect(bob.missedByResource.grain).toBe(1);
  });
});

describe("robber real log formats (Test A verbatim)", () => {
  it("parses steal/placement/blocked/knight", () => {
    expect(parseRobberLogText("Lorn stole Resource Card from Aggri")).toEqual({ kind: "steal", thief: "Lorn", victim: "Aggri", cards: 1 });
    expect(parseRobberLogText("Lorn moved Robber robber to prob_4 ore tile")).toEqual({ kind: "robberPlaced", player: "Lorn", tile: "4 ore" });
    expect(parseRobberLogText("prob_4 ore tile is blocked by the Robber. No resources produced")?.kind).toBe("tileBlocked");
    expect(parseRobberLogText("Marcos used Knight Knight")).toEqual({ kind: "knight", player: "Marcos" });
  });
});

describe("robber per-player inference", () => {
  it("blocked/missed retroactive, city amount 2", () => {
    const stats = calculateRobberStats([
      // Adjacency: Aggri city (2 ore) on 4, Marcos settlement (1 ore).
      { kind: "production", player: "Aggri", rollSum: 4, resources: { ore: 2 } },
      { kind: "production", player: "Marcos", rollSum: 4, resources: { ore: 1 } },
      { kind: "robberPlaced", player: "Lorn", tile: "4 ore" },
      { kind: "tileBlocked", tile: "4 ore", resource: "ore" },
      { kind: "tileBlocked", tile: "4 ore", resource: "ore" },
      { kind: "steal", thief: "Lorn", victim: "Aggri", cards: 1 },
    ]);
    const aggri = stats.find((p) => p.playerName === "Aggri")!;
    const marcos = stats.find((p) => p.playerName === "Marcos")!;
    expect(aggri.blocks).toBe(1);
    expect(aggri.resourcesMissed).toBe(4);
    expect(aggri.stolenCards).toBe(1);
    expect(marcos.blocks).toBe(1);
    expect(marcos.resourcesMissed).toBe(2);
  });
});

describe("robber live sequence Dec 20 (alt text absent from textContent)", () => {
  it("parses botCard/Andrew231/You variants", () => {
    const rows = [
      "botCard used Knight",
      "botCard moved Robber to 5 grain tile",
      "botCard stole from Dustin",
      "5 grain tile is blocked by the Robber. No resources produced",
      "Andrew231 bought",
      "Andrew231 used Knight",
      "Andrew231 moved Robber to 9 wool tile",
      "You stole Lumber from Dustin",
      "Dustin got Grain",
    ];
    const events = rows.map(parseRobberLogText).filter(Boolean) as never[];
    const stats = calculateRobberStats([
      ...events,
      { kind: "production", player: "Dustin", rollSum: 5, resources: { grain: 1 } },
    ]);
    const dustin = stats.find((p) => p.playerName === "Dustin")!;
    expect(dustin.stolenCards).toBe(2);
    // Blocked on both tiles he was stolen from (5 grain + 9 wool):
    // steal victim implies adjacency to the robber tile.
    expect(dustin.blocks).toBe(2);
    expect(dustin.resourcesMissed).toBe(1);
    expect(stats.some((p) => p.playerName === "Card")).toBe(true);
    expect(stats.some((p) => p.playerName === "Andrew231")).toBe(true);
  });
});

describe("robber bot name normalization", () => {
  it("Schick victim lands on botSchick row, blocked inferred", () => {
    const stats = calculateRobberStats([
      { kind: "production", player: "botSchick", rollSum: 5, resources: { grain: 1 } },
      { kind: "robberPlaced", player: "botBonney", tile: "5 grain" },
      { kind: "steal", thief: "botBonney", victim: "Schick", cards: 1 },
      { kind: "tileBlocked", tile: "5 grain", resource: "grain" },
    ]);
    const schick = stats.find((p) => /schick/i.test(p.playerName))!;
    expect(schick.playerName).toBe("Schick");
    expect(schick.stolenCards).toBe(1);
    expect(schick.blocks).toBe(1);
    expect(schick.resourcesMissed).toBe(1);
  });
  it("parses alt-interleaved row text", () => {
    expect(parseRobberLogText("botBonney moved Robber robber to prob_5 grain tile")).toEqual(
      { kind: "robberPlaced", player: "botBonney", tile: "5 grain" });
    expect(parseRobberLogText("botBonney stole Resource Card from Schick")?.kind).toBe("steal");
  });
});

import {
  robberEventsFromRowTexts,
  robberEventKey,
  rowTextWithAlts,
} from "../src/features/robber/parser";
import { tradeOfferFingerprint } from "../src/features/trades/observer";
import { DEFAULT_SETTINGS, sanitizeSettings } from "../src/shared/settings";

describe("robber live sequence Dec 21 (botRonn steals from Asare)", () => {
  // Verbatim interleaved row text from Braulio's live game.
  const rows = [
    "botRonn moved Robber robber to prob_4 grain tile",
    "botRonn stole Resource Card from Asare",
    "botAsare rolled dice_4 dice_4",
    "Player avatarAndrew231 got Ore",
    "botRonn got Lumber",
    "botAsare wants to give Wool for Ore",
    "botAsare gave Wool and got Ore from Andrew231",
    "botAsare built a City city (+1 VP)",
    "Player avatarAndrew231 rolled dice_4 dice_4",
    "Player avatarAndrew231 got Ore",
    "botRonn got Lumber",
    "Player avatarAndrew231 built a City city (+1 VP)",
    "Player avatarGame Paused",
  ];
  it("produces a single Asare row with Stolen=1", () => {
    const { events, skipped } = robberEventsFromRowTexts(rows);
    expect(skipped).toEqual([]);
    const stats = calculateRobberStats(events);
    const asare = stats.find((p) => /asare/i.test(p.playerName))!;
    expect(asare).toBeDefined();
    expect(asare.playerName).toBe("Asare");
    expect(asare.stolenCards).toBe(1);
    expect(stats.some((p) => p.playerName === "Ronn")).toBe(true);
    expect(stats.some((p) => p.playerName === "Andrew231")).toBe(true);
    // Trade-completion row must not become production.
    expect(events.filter((e) => e.kind === "production" && e.player === "botAsare")).toEqual([]);
  });
  it("rescan of same window adds nothing; repeat steal counts", () => {
    const first = robberEventsFromRowTexts(rows).events;
    const keys = first.map(robberEventKey);
    expect(mergeRollSequences(keys, keys)).toEqual(keys);
    const again = robberEventsFromRowTexts([
      ...rows.slice(8),
      "botRonn moved Robber robber to prob_4 grain tile",
      "botRonn stole Resource Card from Asare",
    ]).events.map(robberEventKey);
    expect(mergeRollSequences(keys, again).length).toBe(keys.length + 2);
  });
  it("rowTextWithAlts interleaves text and img alts in DOM order", () => {
    const text = (t: string) => ({ nodeType: 3, textContent: t, childNodes: [] });
    const img = (alt: string) => ({ nodeType: 1, tagName: "IMG", alt, textContent: "", childNodes: [] });
    const row = {
      nodeType: 1, tagName: "DIV", textContent: "",
      childNodes: [text("botRonn moved Robber "), img("robber"), text(" to "), img("prob_4"), img("grain tile")],
    };
    expect(rowTextWithAlts(row as never)).toBe("botRonn moved Robber robber to prob_4 grain tile");
  });
});

describe("auto-reject offer fingerprint", () => {
  it("identical repeat offer fingerprints match; different offers differ", () => {
    const a = tradeOfferFingerprint("botAsare", { wool: 1 }, { ore: 1 });
    const b = tradeOfferFingerprint("botAsare", { wool: 1 }, { ore: 1 });
    const c = tradeOfferFingerprint("botAsare", { wool: 2 }, { ore: 1 });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe("debug logs setting", () => {
  it("defaults on and can be turned off", () => {
    expect(DEFAULT_SETTINGS.debugLogsEnabled).toBe(true);
    expect(sanitizeSettings({ debugLogsEnabled: false }).debugLogsEnabled).toBe(false);
    expect(sanitizeSettings({}).debugLogsEnabled).toBe(true);
  });
});

import { canonicalPlayerKey, displayPlayerName } from "../src/shared/player-name";
import { calculatePlayerLuck } from "../src/features/dice/statistics";
import { pickDeclineControl, stackedCounts, isInLogOrChat } from "../src/features/trades/parser";
import { TradeWaitTracker } from "../src/features/turn-timer/tracker";
import { robberInferenceNotes } from "../src/features/robber/parser";

describe("canonical player identity (Dec 21 duplicate robber rows)", () => {
  it("bot Capon / botCapon / Capon are one player", () => {
    expect(displayPlayerName("bot Capon")).toBe("Capon");
    expect(displayPlayerName("botCapon")).toBe("Capon");
    expect(displayPlayerName("Capon")).toBe("Capon");
    expect(displayPlayerName("Botanist")).toBe("Botanist");
    expect(canonicalPlayerKey("bot Joel")).toBe(canonicalPlayerKey("Joel"));
  });
  it("steal lands on the production row, single Capon Stolen=1", () => {
    const { events } = robberEventsFromRowTexts([
      "bot Capon rolled dice_3 dice_3",
      "bot Capon got Grain",
      "bot Joel moved Robber robber to prob_6 grain tile",
      "Joel stole Resource Card from Capon",
      "bot Oberon got Ore",
      "Oberon stole Resource Card from Joel",
    ]);
    const stats = calculateRobberStats(events);
    const capons = stats.filter((p) => /capon/i.test(p.playerName));
    expect(capons).toHaveLength(1);
    expect(capons[0].playerName).toBe("Capon");
    expect(capons[0].stolenCards).toBe(1);
    expect(stats.filter((p) => /joel/i.test(p.playerName))).toHaveLength(1);
    expect(stats.find((p) => p.playerName === "Joel")!.stolenCards).toBe(1);
    expect(stats.some((p) => /^bot/i.test(p.playerName))).toBe(false);
  });
  it("luck and timer merge bot-prefixed forms", () => {
    const luck = calculatePlayerLuck([
      { id: "1", playerName: "bot Capon", total: 8, dice: [4, 4], timestamp: 0 } as never,
      { id: "2", playerName: "Capon", total: 6, dice: [3, 3], timestamp: 1 } as never,
    ]);
    expect(luck).toHaveLength(1);
    expect(luck[0]).toMatchObject({ playerName: "Capon", rolls: 2, total: 14 });
    const timer = calculateTurnTimerStats([
      { id: "1", playerName: "bot Capon", type: "start", timestamp: 0, turnNumber: 1 },
      { id: "2", playerName: "Capon", type: "end", timestamp: 10000, turnNumber: 1 },
    ], null, "bot Capon", 1);
    expect(timer.players).toHaveLength(1);
    expect(timer.players[0].playerName).toBe("Capon");
    expect(timer.currentPlayer).toBe("Capon");
  });
});

describe("duplicate-tile Blocked/Missed inference", () => {
  it("production while blocked proves another tile: no false credit", () => {
    const stats = calculateRobberStats([
      { kind: "production", player: "Andrew231", rollSum: 9, resources: { grain: 1 } },
      { kind: "robberPlaced", player: "Joel", tile: "9 grain" },
      { kind: "tileBlocked", tile: "9 grain", resource: "grain" },
      // Andrew still got grain on the blocked 9: his tile is the other 9.
      { kind: "production", player: "Andrew231", rollSum: 9, resources: { grain: 1 } },
    ]);
    const andrew = stats.find((p) => p.playerName === "Andrew231")!;
    expect(andrew.blocks).toBe(0);
    expect(andrew.resourcesMissed).toBe(0);
  });
  it("partial production while blocked: missed is the difference", () => {
    const events = [
      { kind: "production", player: "Aggri", rollSum: 9, resources: { grain: 3 } },
      { kind: "robberPlaced", player: "Joel", tile: "9 grain" },
      { kind: "tileBlocked", tile: "9 grain", resource: "grain" },
      { kind: "production", player: "Aggri", rollSum: 9, resources: { grain: 2 } },
    ] as never[];
    const aggri = calculateRobberStats(events).find((p) => p.playerName === "Aggri")!;
    expect(aggri.blocks).toBe(1);
    expect(aggri.resourcesMissed).toBe(1);
    expect(robberInferenceNotes(events).join(" ")).toMatch(/another 9 grain tile/);
  });
});

describe("decline control targeting (pencil / X / check)", () => {
  const rect = (x: number) => ({ x, y: 100, width: 48, height: 48 });
  it("picks the middle X of three, left of two", () => {
    expect(pickDeclineControl([rect(0), rect(60), rect(120)])!.x).toBe(60);
    expect(pickDeclineControl([rect(60), rect(120)])!.x).toBe(60);
    expect(pickDeclineControl([rect(0)])).toBeNull();
  });
  it("log rows are excluded from panel/inventory searches", () => {
    const el = { closest: (sel: string) => (sel.includes("data-index") ? {} : null) };
    expect(isInLogOrChat(el as never)).toBe(true);
  });
});

describe("inventory stacked-badge counting", () => {
  it("badge is the count, duplicate stack renders do not inflate", () => {
    // Live: grain reported 10, actual 4; wool/brick 3 vs actual 2.
    expect(stackedCounts([
      { resource: "grain", badge: 4 }, { resource: "grain", badge: 4 },
      { resource: "wool", badge: 2 }, { resource: "brick", badge: 2 },
    ])).toEqual({ grain: 4, wool: 2, brick: 2 });
  });
  it("no badges: count individual cards (discard/trade/build already reflected in hand DOM)", () => {
    expect(stackedCounts([
      { resource: "ore", badge: null }, { resource: "ore", badge: null },
      { resource: "lumber", badge: null },
    ])).toEqual({ ore: 2, lumber: 1 });
  });
});

describe("trade-open wait state machine", () => {
  it("pauses during a real trade, resumes on close", () => {
    const t = new TradeWaitTracker();
    t.update(true, 1000);
    expect(t.isOpen).toBe(true);
    expect(t.waitMs(6000)).toBe(5000);
    t.update(false, 6000);
    expect(t.isOpen).toBe(false);
    expect(t.waitMs(20000)).toBe(5000);
  });
  it("stale offer into next turn does not stick (39s total / 0s active)", () => {
    const t = new TradeWaitTracker();
    t.update(true, 0); // Oberon's trade
    expect(t.onTurnChange(13000, true)).toBe(13000);
    // Andrew's turn: panel/prompt false-positive still visible.
    t.update(true, 14000);
    t.update(true, 30000);
    expect(t.isOpen).toBe(false);
    expect(t.waitMs(39000)).toBe(0);
    // It finally closes; a genuinely new offer pauses again.
    t.update(false, 40000);
    t.update(true, 41000);
    expect(t.isOpen).toBe(true);
    expect(t.waitMs(43000)).toBe(2000);
  });
});

import { OfferLifecycleTracker, declineVerificationSignal } from "../src/features/trades/observer";
import { parseBlockedTradingRow } from "../src/features/trades/parser";

describe("robber steal-victim adjacency (Dec 21 Agnola 5-grain)", () => {
  it("victim with no observed production still gets Blocked/Missed", () => {
    const { events } = robberEventsFromRowTexts([
      "Gordon moved Robber robber to prob_5 grain tile",
      "Gordon stole Resource Card from Agnola",
      "Agnola rolled dice_2 dice_3",
      "prob_5 grain tile is blocked by the Robber. No resources produced",
    ]);
    const agnola = calculateRobberStats(events).find((p) => p.playerName === "Agnola")!;
    expect(agnola.stolenCards).toBe(1);
    expect(agnola.blocks).toBeGreaterThanOrEqual(1);
    expect(agnola.resourcesMissed).toBeGreaterThanOrEqual(1);
    expect(agnola.missedByResource.grain).toBe(1);
  });
  it("second placement on same tile credits Blocked again", () => {
    const { events } = robberEventsFromRowTexts([
      "Gordon moved Robber robber to prob_5 grain tile",
      "Gordon stole Resource Card from Agnola",
      "Ulrich moved Robber robber to prob_9 lumber tile",
      "Ulrich stole Resource Card from Gordon",
      "Gordon used Knight Knight",
      "Gordon moved Robber robber to prob_5 grain tile",
      "Gordon stole Resource Card from Agnola",
      "Agnola rolled dice_2 dice_3",
      "prob_5 grain tile is blocked by the Robber. No resources produced",
    ]);
    const agnola = calculateRobberStats(events).find((p) => p.playerName === "Agnola")!;
    expect(agnola.stolenCards).toBe(2);
    expect(agnola.blocks).toBe(2);
    expect(agnola.resourcesMissed).toBe(1);
  });
  it("'No player to steal from' voids Blocked/Missed for that placement", () => {
    const { events } = robberEventsFromRowTexts([
      "Andrew231 rolled dice_4 dice_4",
      "bot Capon got Brick",
      "Andrew231 moved Robber robber to prob_8 brick tile",
      "No player to steal from",
      "Capon rolled dice_4 dice_4",
      "prob_8 brick tile is blocked by the Robber. No resources produced",
    ]);
    const capon = calculateRobberStats(events).find((p) => p.playerName === "Capon")!;
    expect(capon.blocks).toBe(0);
    expect(capon.resourcesMissed).toBe(0);
  });
});

describe("auto-reject decline is a block toggle (Dec 21 live)", () => {
  it("parses blocked/unblocked trading rows", () => {
    expect(parseBlockedTradingRow("Andrew231 blocked trading with Ulrich"))
      .toEqual({ player: "Andrew231", target: "Ulrich", blocked: true });
    expect(parseBlockedTradingRow("Andrew231 unblocked trading with Agnola"))
      .toEqual({ player: "Andrew231", target: "Agnola", blocked: false });
    expect(parseBlockedTradingRow("Agnola wants to give Ore for Grain")).toBeNull();
  });
  it("decline verified by blocked log row without panel close", () => {
    expect(declineVerificationSignal(
      { count: 0, lastBlocked: null },
      { count: 1, lastBlocked: true },
      true, // panel stays open while offer is open to others
      true,
    )).toBe("blocked-trading-log");
    // No new blocked row + panel open = not verified (but never re-click).
    expect(declineVerificationSignal(
      { count: 0, lastBlocked: null },
      { count: 0, lastBlocked: null },
      true, true,
    )).toBeNull();
    // An unblock row is not a decline verification.
    expect(declineVerificationSignal(
      { count: 1, lastBlocked: true },
      { count: 2, lastBlocked: false },
      true, true,
    )).toBeNull();
  });
  it("decline clicked at most once per offer fingerprint", () => {
    const t = new OfferLifecycleTracker();
    const fp = tradeOfferFingerprint("Agnola", { ore: 2 }, { grain: 1 });
    t.observe(fp);
    expect(t.shouldClickDecline(fp)).toBe(true);
    expect(t.shouldClickDecline(fp)).toBe(false);
    expect(t.declineClickCount(fp)).toBe(1);
  });
  it("Gordon anomaly: new affordable offer after unaffordable is not declined", () => {
    const t = new OfferLifecycleTracker();
    const unaffordable = tradeOfferFingerprint("Agnola", { ore: 2 }, { grain: 1 });
    const affordable = tradeOfferFingerprint("Gordon", { ore: 1 }, { brick: 1 });
    // Unaffordable Agnola offer: declined once, handled.
    expect(t.observe(unaffordable).alreadyHandled).toBe(false);
    expect(evaluateTrade({
      id: unaffordable, incoming: true, requested: { grain: 1 },
      offered: { ore: 2 }, inventory: { brick: 2 }, confidence: "high", rejectButton: null,
    }).shouldReject).toBe(true);
    expect(t.shouldClickDecline(unaffordable)).toBe(true);
    t.markHandled(unaffordable);
    // Next offer is Gordon's, affordable: fresh state, left open, no click.
    const seen = t.observe(affordable);
    expect(seen.isNewOffer).toBe(true);
    expect(seen.alreadyHandled).toBe(false);
    expect(evaluateTrade({
      id: affordable, incoming: true, requested: { brick: 1 },
      offered: { ore: 1 }, inventory: { brick: 2 }, confidence: "high", rejectButton: null,
    }).shouldReject).toBe(false);
    expect(t.declineClickCount(affordable)).toBe(0);
    // And the old offer can never be re-clicked (toggle guard).
    expect(t.shouldClickDecline(unaffordable)).toBe(false);
  });
});

import { setLocalPlayerName } from "../src/shared/player-name";

describe("Dec 21 steal4597: You row, Blocked double-count, auto-roll veto", () => {
  it("'You' resolves to the local player: no phantom You row", () => {
    setLocalPlayerName("Andrew231");
    try {
      expect(displayPlayerName("You")).toBe("Andrew231");
      expect(displayPlayerName("Player avatarYou")).toBe("Andrew231");
      expect(canonicalPlayerKey("You")).toBe(canonicalPlayerKey("Andrew231"));
      const { events } = robberEventsFromRowTexts([
        "Andrew231 rolled dice_4 dice_4",
        "Andrew231 got Ore",
        "Andrew231 moved Robber robber to prob_6 lumber tile",
        "You stole Grain from Ellan",
      ]);
      const stats = calculateRobberStats(events);
      expect(stats.find((p) => p.playerName === "You")).toBeUndefined();
      expect(stats.filter((p) => p.playerName === "Andrew231")).toHaveLength(1);
      const ellan = stats.find((p) => p.playerName === "Ellan")!;
      expect(ellan.stolenCards).toBe(1);
      expect(ellan.blocks).toBe(1);
    } finally {
      setLocalPlayerName(null);
    }
    // Unregistered (e.g. before username known): "You" stays literal.
    expect(displayPlayerName("You")).toBe("You");
  });

  it("Blocked counts once per placement; Missed per blocked roll (Ellan 6-lumber)", () => {
    // Exact live shape, including the duplicated placement event that
    // re-credited Blocked on the first blocked roll.
    const { events } = robberEventsFromRowTexts([
      "Celik moved Robber robber to prob_6 lumber tile",
      "Celik stole Resource Card from Ellan",
      "Ellan rolled dice_3 dice_3",
      "prob_6 lumber tile is blocked by the Robber. No Lumber was produced",
      // Duplicated/re-emitted placement for the same tile (no move away):
      "Celik moved Robber robber to prob_6 lumber tile",
      "Ellan rolled dice_2 dice_4",
      "prob_6 lumber tile is blocked by the Robber. No Lumber was produced",
    ]);
    const ellan = calculateRobberStats(events).find((p) => p.playerName === "Ellan")!;
    expect(ellan.blocks).toBe(1);
    expect(ellan.resourcesMissed).toBe(2);
    expect(ellan.missedByResource.lumber).toBe(2);
  });

  it("production-inferred adjacency also gets Blocked once per placement", () => {
    const { events } = robberEventsFromRowTexts([
      "Ellan rolled dice_3 dice_3",
      "bot Ellan got Lumber",
      "Celik moved Robber robber to prob_6 lumber tile",
      "Celik stole Resource Card from Andrew231",
      "Celik moved Robber robber to prob_6 lumber tile",
      "Ellan rolled dice_3 dice_3",
      "prob_6 lumber tile is blocked by the Robber. No Lumber was produced",
    ]);
    const ellan = calculateRobberStats(events).find((p) => p.playerName === "Ellan")!;
    expect(ellan.blocks).toBe(1);
    expect(ellan.resourcesMissed).toBe(1);
  });

  it("auto-roll is not vetoed by 'You' or bot-prefix active-player variants", () => {
    expect(shouldAutoRoll({ buttonFound: true, buttonEnabled: true, activePlayer: "You", currentUserName: "Andrew231" })).toBe(true);
    expect(shouldAutoRoll({ buttonFound: true, buttonEnabled: true, activePlayer: "Player avatarAndrew231", currentUserName: "Andrew231" })).toBe(true);
    expect(shouldAutoRoll({ buttonFound: true, buttonEnabled: true, activePlayer: "Ellan", currentUserName: "Andrew231" })).toBe(false);
  });
});

describe("Dec 21 fort8956: city Missed amount + credit reattribution", () => {
  it("victim settlement amount 1, city evidence, blocked roll => Missed +2", () => {
    // Pazit: city on blocked 6-grain, Missed rose 1/blocked roll live.
    const { events } = robberEventsFromRowTexts([
      "Kelsey moved Robber robber to prob_6 grain tile",
      "Kelsey stole Resource Card from Pazit",
      "Pazit built a City city (+1 VP)",
      "Pazit rolled dice_3 dice_3",
      "prob_6 grain tile is blocked by the Robber. No Grain was produced",
    ]);
    expect(events.some((e) => e.kind === "builtCity")).toBe(true);
    const pazit = calculateRobberStats(events).find((p) => p.playerName === "Pazit")!;
    expect(pazit.blocks).toBe(1);
    expect(pazit.resourcesMissed).toBe(2);
    expect(pazit.missedByResource.grain).toBe(2);
  });

  it("city built after a blocked roll upgrades only later blocked rolls", () => {
    const { events } = robberEventsFromRowTexts([
      "Kelsey moved Robber robber to prob_6 grain tile",
      "Kelsey stole Resource Card from Pazit",
      "Pazit rolled dice_3 dice_3",
      "prob_6 grain tile is blocked by the Robber. No Grain was produced",
      "Pazit built a City city (+1 VP)",
      "Pazit rolled dice_2 dice_4",
      "prob_6 grain tile is blocked by the Robber. No Grain was produced",
    ]);
    const pazit = calculateRobberStats(events).find((p) => p.playerName === "Pazit")!;
    expect(pazit.blocks).toBe(1);
    expect(pazit.resourcesMissed).toBe(3); // 1 (settlement) + 2 (city)
  });

  it("production of 2 is city evidence without a build row, not double-counted with one", () => {
    const rows = [
      "Pazit rolled dice_3 dice_3",
      "Pazit got Grain Grain",
      "Kelsey moved Robber robber to prob_6 grain tile",
      "Kelsey stole Resource Card from Pazit",
      "Pazit built a City city (+1 VP)",
      "Pazit rolled dice_2 dice_4",
      "prob_6 grain tile is blocked by the Robber. No Grain was produced",
    ];
    const pazit = calculateRobberStats(robberEventsFromRowTexts(rows).events)
      .find((p) => p.playerName === "Pazit")!;
    expect(pazit.resourcesMissed).toBe(2);
  });

  it("credit reattribution is explained in inference notes", () => {
    // Kelsey production-inferred on 6 grain; Pazit is the steal victim;
    // Kelsey still producing grain while blocked proves another tile.
    const { events } = robberEventsFromRowTexts([
      "Kelsey rolled dice_3 dice_3",
      "Kelsey got Grain",
      "Andrew231 moved Robber robber to prob_6 grain tile",
      "Andrew231 stole Resource Card from Pazit",
      "Kelsey rolled dice_2 dice_4",
      "prob_6 grain tile is blocked by the Robber. No Grain was produced",
      "Kelsey got Grain",
    ]);
    const stats = calculateRobberStats(events);
    expect(stats.find((p) => p.playerName === "Kelsey")!.resourcesMissed).toBe(0);
    expect(stats.find((p) => p.playerName === "Pazit")!.resourcesMissed).toBe(1);
    expect(robberInferenceNotes(events).join(" ")).toMatch(/recomputed|reattributed/);
  });
});

import { devCardEventsFromRowTexts, devCardsInHand } from "../src/features/auto-roll/parser";
import { playerNamesFromRowTexts } from "../src/features/robber/parser";

describe("dev-card auto-roll hold (Dec 21 port9353)", () => {
  it("counts self bought rows in exact live shapes (alt-text interleaved)", () => {
    const rows = [
      "Andrew231 bought Development Card",
      "Player avatarAndrew231 bought Development Card",
      "You bought Development Card",
      "Kemme bought Development Card",
      "Andrew231 bought Road",
      "Andrew231 built a Settlement settlement (+1 VP)",
    ];
    const events = devCardEventsFromRowTexts(rows, "Andrew231");
    expect(events).toEqual(["bought", "bought", "bought"]);
    expect(devCardsInHand(events)).toBe(3);
  });
  it("used Knight decrements and hold releases at zero", () => {
    const events = devCardEventsFromRowTexts([
      "You bought Development Card",
      "Andrew231 used Knight Knight",
      "Kemme used Knight Knight",
    ], "Andrew231");
    expect(events).toEqual(["bought", "used"]);
    expect(devCardsInHand(events)).toBe(0);
    const held = devCardEventsFromRowTexts([
      "Andrew231 bought Development Card",
      "Andrew231 bought Development Card",
      "You used Monopoly Monopoly",
    ], "Andrew231");
    expect(devCardsInHand(held)).toBe(1);
  });
});

describe("robber table seeds all players (Dec 21 Kemme omitted)", () => {
  it("extracts actor names from setup/roll/production rows", () => {
    const names = playerNamesFromRowTexts([
      "Kemme placed Settlement settlement",
      "Andrew231 rolled dice_4 dice_4",
      "bot Capon got Lumber",
      "prob_6 lumber tile is blocked by the Robber. No Lumber was produced",
      "No player to steal from",
    ]);
    expect(names).toEqual(expect.arrayContaining(["Kemme", "Andrew231", "Capon"]));
    expect(names).toHaveLength(3);
  });
  it("seeded player appears 0/0/0 before any steal", () => {
    const { events } = robberEventsFromRowTexts([
      "Andrew231 moved Robber robber to prob_6 lumber tile",
      "You stole Grain from Ellan",
    ]);
    const stats = calculateRobberStats(events, ["Kemme", "Andrew231", "Ellan"]);
    expect(stats.find((s) => s.playerName === "Kemme"))
      .toMatchObject({ blocks: 0, stolenCards: 0, resourcesMissed: 0 });
    expect(stats.find((s) => s.playerName === "Ellan"))
      .toMatchObject({ blocks: 1, stolenCards: 1 });
  });
});

import { calculateDiceStats } from "../src/features/dice/statistics";

describe("Dec 21 game7961: decline retry cap, Sevens row, stale trade status", () => {
  it("no confirmation => exactly one retry, then stop (cap 2)", () => {
    const t = new OfferLifecycleTracker();
    const fp = tradeOfferFingerprint("Arlena", { brick: 1 }, { lumber: 1 });
    t.observe(fp);
    expect(t.shouldClickDecline(fp)).toBe(true);
    // Extended poll saw nothing: retry is first effective click.
    expect(t.shouldRetryDecline(fp, null)).toBe(true);
    expect(t.declineClickCount(fp)).toBe(2);
    // Still nothing after retry: no third click, ever.
    expect(t.shouldRetryDecline(fp, null)).toBe(false);
    expect(t.shouldClickDecline(fp)).toBe(false);
    expect(t.declineClickCount(fp)).toBe(2);
  });
  it("confirmation => no retry (retry would un-block)", () => {
    for (const signal of ["blocked-trading-log", "dom-blocked-state", "panel-closed", "prompt-gone"] as const) {
      const t = new OfferLifecycleTracker();
      const fp = tradeOfferFingerprint("Arlena", { brick: 1 }, { lumber: 1 });
      expect(t.shouldClickDecline(fp)).toBe(true);
      expect(t.shouldRetryDecline(fp, signal)).toBe(false);
      expect(t.declineClickCount(fp)).toBe(1);
    }
  });
  it("blocked row appearing during wait is a confirmation, aborting retry", () => {
    const signal = declineVerificationSignal(
      { count: 0, lastBlocked: null },
      { count: 1, lastBlocked: true },
      true, true,
    );
    expect(signal).toBe("blocked-trading-log");
    const t = new OfferLifecycleTracker();
    const fp = tradeOfferFingerprint("Arlena", { brick: 1 }, { lumber: 1 });
    expect(t.shouldClickDecline(fp)).toBe(true);
    expect(t.shouldRetryDecline(fp, signal)).toBe(false);
  });
  it("'Sevens' is not seeded as a player; sevens count comes from dice sums", () => {
    const names = playerNamesFromRowTexts([
      "Sevens rolled dice_3 dice_4",
      "Arlena rolled dice_3 dice_4",
      "Andrew231 got Lumber",
    ]);
    expect(names).not.toContain("Sevens");
    expect(names).toEqual(expect.arrayContaining(["Arlena", "Andrew231"]));
    const stats = calculateDiceStats([
      { playerName: "Arlena", total: 7, dice: [3, 4] },
      { playerName: "Andrew231", total: 7, dice: [2, 5] },
      { playerName: "Andrew231", total: 8, dice: [4, 4] },
    ] as never);
    expect(stats.sums.find((s) => s.total === 7)?.observed).toBe(2);
  });
});

import { isPseudoPlayerName } from "../src/shared/player-name";

describe("Dec 21 build 20:35: 🎲 Sevens robber row", () => {
  it("emoji-prefixed statistic label is pseudo at every seeding layer", () => {
    expect(isPseudoPlayerName("🎲 Sevens")).toBe(true);
    expect(isPseudoPlayerName("🎲Sevens")).toBe(true);
    expect(isPseudoPlayerName("Sevens")).toBe(true);
    expect(isPseudoPlayerName("SevensFan")).toBe(false);
    expect(isPseudoPlayerName("Aldous")).toBe(false);
    const names = playerNamesFromRowTexts([
      "🎲 Sevens rolled dice_3 dice_4",
      "Aldous rolled dice_3 dice_4",
      "Nishi got Lumber",
    ]);
    expect(names).not.toContain("🎲 Sevens");
    expect(names).toEqual(expect.arrayContaining(["Aldous", "Nishi"]));
    const robber = calculateRobberStats([], ["🎲 Sevens", "Aldous", "Andrew231", "Nishi", "Platas"]);
    expect(robber.map((s) => s.playerName)).toEqual(["Aldous", "Andrew231", "Nishi", "Platas"]);
  });
  it("sevens summary count still correct; luck excludes the label", () => {
    const stats = calculateDiceStats([
      { playerName: "🎲 Sevens", total: 7, dice: [3, 4] },
      { playerName: "Aldous", total: 7, dice: [2, 5] },
      { playerName: "Aldous", total: 8, dice: [4, 4] },
    ] as never);
    expect(stats.sums.find((s) => s.total === 7)?.observed).toBe(2);
    expect(stats.players.map((p) => p.playerName)).toEqual(["Aldous"]);
  });
});

import { revalidateDeclineDecision } from "../src/features/trades/observer";

describe("Dec 21 plan3786: false auto-block of affordable offer", () => {
  const fp = tradeOfferFingerprint("Ithnan", { brick: 1 }, { grain: 1 });
  const base = {
    fingerprint: fp, currentFingerprint: fp,
    offered: { brick: 1 }, requested: { grain: 1 },
  };
  it("grain 0 at parse -> grain 1 before click: no click", () => {
    // Parse-time decision was reject (grain 0)…
    expect(evaluateTrade({
      id: fp, incoming: true, requested: { grain: 1 }, offered: { brick: 1 },
      inventory: { grain: 0 }, confidence: "high", rejectButton: null,
    }).shouldReject).toBe(true);
    // …but click-time revalidation sees grain 1: abort.
    expect(revalidateDeclineDecision({
      ...base, inventory: { grain: 1 }, acceptAffordable: null,
    })).toEqual({ action: "abort", reason: "now-affordable" });
  });
  it("offer changes before click: no click on offer B", () => {
    const other = tradeOfferFingerprint("Ithnan", { brick: 1 }, { wool: 1 });
    expect(revalidateDeclineDecision({
      ...base, currentFingerprint: other, inventory: { grain: 0 }, acceptAffordable: false,
    })).toEqual({ action: "abort", reason: "offer-changed" });
  });
  it("accept button bright overrides inventory read of 0: no click", () => {
    expect(revalidateDeclineDecision({
      ...base, inventory: { grain: 0 }, acceptAffordable: true,
    })).toEqual({ action: "abort", reason: "accept-button-affordable" });
  });
  it("consistently unaffordable on both reads: click", () => {
    for (let read = 0; read < 2; read++) {
      expect(revalidateDeclineDecision({
        ...base, inventory: { grain: 0 }, acceptAffordable: false,
      })).toEqual({ action: "click", reason: "still-unaffordable" });
    }
  });
  it("unknown inventory and unknown accept state: no click", () => {
    expect(revalidateDeclineDecision({
      ...base, inventory: null, acceptAffordable: null,
    }).action).toBe("abort");
    expect(revalidateDeclineDecision({
      ...base, inventory: null, acceptAffordable: false,
    }).action).toBe("click");
  });
});

describe("Dec 21 human game: stole Brick from you credited to Janeta", () => {
  const seeds = ["Andrew231", "Janeta#3486", "Surajpatel22"];
  it("lowercase 'you' victim resolves to Andrew231, not the 2nd player", () => {
    setLocalPlayerName("Andrew231");
    try {
      // A later mis-scan must not flip the registration (player-card
      // order rotates; first username match was Janeta#3486 live).
      setLocalPlayerName("Janeta#3486");
      expect(displayPlayerName("you")).toBe("Andrew231");
      const { events } = robberEventsFromRowTexts([
        "Player avatar Surajpatel22 rolled dice_3 dice_4",
        "Player avatar Andrew231 discarded Wool Brick Brick Brick",
        "Player avatar Surajpatel22 moved Robber robber to prob_11 brick tile",
        "Player avatar Surajpatel22 stole Brick from you",
      ]);
      const stats = calculateRobberStats(events, seeds);
      const andrew = stats.find((p) => p.playerName === "Andrew231")!;
      const janeta = stats.find((p) => p.playerName === "Janeta#3486")!;
      expect(andrew.blocks).toBe(1);
      expect(andrew.stolenCards).toBe(1);
      expect(janeta.blocks).toBe(0);
      expect(janeta.stolenCards).toBe(0);
      expect(janeta.resourcesMissed).toBe(0);
    } finally {
      setLocalPlayerName(null);
    }
  });
  it("uppercase 'You' victim and Resource Card form also resolve to self", () => {
    setLocalPlayerName("Andrew231");
    try {
      const { events } = robberEventsFromRowTexts([
        "Surajpatel22 moved Robber robber to prob_11 brick tile",
        "Surajpatel22 stole Resource Card from You",
      ]);
      const stats = calculateRobberStats(events, seeds);
      expect(stats.find((p) => p.playerName === "Andrew231")!.stolenCards).toBe(1);
      expect(stats.find((p) => p.playerName === "Janeta#3486")!.stolenCards).toBe(0);
    } finally {
      setLocalPlayerName(null);
    }
  });
  it("unregistered 'you' credits nobody, never another real player", () => {
    setLocalPlayerName(null);
    const { events } = robberEventsFromRowTexts([
      "Player avatar Surajpatel22 moved Robber robber to prob_11 brick tile",
      "Player avatar Surajpatel22 stole Brick from you",
    ]);
    const stats = calculateRobberStats(events, seeds);
    for (const p of stats) {
      expect(p.stolenCards).toBe(0);
      expect(p.blocks).toBe(0);
    }
    expect(stats.some((p) => /^you$/i.test(p.playerName))).toBe(false);
  });
});
