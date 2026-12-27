import { afterEach, describe, expect, it, vi } from "vitest";
import { DiceTracker } from "../src/features/dice/tracker";
import { RobberTracker } from "../src/features/robber/tracker";
import {
  calculateRobberStats,
  duplicatePlacementIndices,
  parseRobberLogText,
  robberEventsFromRowTexts,
} from "../src/features/robber/parser";
import { TurnTimerTracker } from "../src/features/turn-timer/tracker";
import type { TurnTimerStats } from "../src/features/turn-timer/types";
import { AutoRollTracker } from "../src/features/auto-roll/tracker";
import { devCardCountsFromKeys, devCardRowKeys } from "../src/features/auto-roll/parser";
import { mergeRollSequences } from "../src/features/dice/stream";
import { setLocalPlayerName } from "../src/shared/player-name";

// --- Fake DOM ---------------------------------------------------------------

type FakeRow = ReturnType<typeof fakeRow>;

function fakeRow(text: string, index: string | null = null) {
  return {
    tagName: "DIV",
    className: "",
    textContent: text,
    childNodes: [{ nodeType: 3, textContent: text, childNodes: [] as unknown[] }],
    getAttribute: (name: string) => (name === "data-index" ? index : null),
    closest: () => null,
    contains: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

/** Stub window/MutationObserver; returns captured interval callbacks. */
function stubBrowser(): { intervals: Array<() => void>; observers: () => number } {
  const intervals: Array<() => void> = [];
  let observerCount = 0;
  class FakeMutationObserver {
    constructor() { observerCount++; }
    observe(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal("MutationObserver", FakeMutationObserver);
  vi.stubGlobal("window", {
    location: { href: "https://colonist.io/game1" },
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (fn: () => void) => { intervals.push(fn); return intervals.length; },
    clearInterval: () => undefined,
  });
  return { intervals, observers: () => observerCount };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setLocalPlayerName(null);
});

// --- Dice reset baseline ------------------------------------------------------

describe("dice reset baseline (second reset must not resurrect)", () => {
  function diceHarness() {
    stubBrowser();
    let rows: FakeRow[] = [];
    const root = { querySelectorAll: () => rows, children: [] as FakeRow[] };
    const tracker = new DiceTracker(root as never, () => undefined, "game1");
    return {
      tracker,
      show(texts: string[]) {
        rows = texts.map((t) => fakeRow(t));
        root.children = rows;
      },
    };
  }

  it("reset, new roll, reset again: visible pre-reset rolls stay gone", () => {
    const { tracker, show } = diceHarness();
    show(["Alice rolled a 7", "Bob rolled a 9"]);
    tracker.start();
    expect(tracker.getEvents().map((e) => e.total)).toEqual([7, 9]);

    tracker.reset();
    expect(tracker.getEvents()).toHaveLength(0);
    tracker.stop();
    tracker.start(); // rescan same visible window
    expect(tracker.getEvents()).toHaveLength(0);

    show(["Alice rolled a 7", "Bob rolled a 9", "Alice rolled a 8"]);
    tracker.stop();
    tracker.start();
    expect(tracker.getEvents().map((e) => e.total)).toEqual([8]);

    // Second reset: baseline must include the pre-first-reset rolls too.
    // Overwriting baseline with only [8] resurrects 7 and 9 here.
    tracker.reset();
    tracker.stop();
    tracker.start();
    expect(tracker.getEvents()).toHaveLength(0);

    show(["Alice rolled a 7", "Bob rolled a 9", "Alice rolled a 8", "Bob rolled a 6"]);
    tracker.stop();
    tracker.start();
    expect(tracker.getEvents().map((e) => e.total)).toEqual([6]);
    tracker.stop();
  });

  it("state seed across toggle preserves events and baseline", () => {
    const { tracker, show } = diceHarness();
    show(["Alice rolled a 7", "Bob rolled a 9"]);
    tracker.start();
    tracker.reset();
    show(["Alice rolled a 7", "Bob rolled a 9", "Alice rolled a 8"]);
    tracker.stop();
    tracker.start();
    expect(tracker.getEvents().map((e) => e.total)).toEqual([8]);
    const state = tracker.getState();
    tracker.stop();

    // Fresh tracker (toggle off/on same game) seeded with saved state.
    const root2 = { querySelectorAll: () => [fakeRow("Alice rolled a 7"), fakeRow("Bob rolled a 9"), fakeRow("Alice rolled a 8")], children: [] };
    const revived = new DiceTracker(root2 as never, () => undefined, "game1");
    revived.seed(state.events, state.baselineEvents);
    revived.start();
    expect(revived.getEvents().map((e) => e.total)).toEqual([8]);
    revived.stop();
  });

  it("start is idempotent (one observer)", () => {
    const { observers } = stubBrowser();
    const root = { querySelectorAll: () => [], children: [] };
    const tracker = new DiceTracker(root as never, () => undefined, "game1");
    tracker.start();
    tracker.start();
    expect(observers()).toBe(1);
    tracker.stop();
    tracker.start();
    expect(observers()).toBe(2);
    tracker.stop();
  });
});

// --- Robber reset / recomputed keys ------------------------------------------

describe("robber reset baseline + lastRollSum + seedNames", () => {
  function robberHarness() {
    const browser = stubBrowser();
    let rows: FakeRow[] = [];
    const root = {
      tagName: "DIV",
      className: "",
      querySelectorAll: (sel: string) => (sel === "[data-index]" ? rows : []),
    };
    const statsLog: Array<ReturnType<typeof calculateRobberStats>> = [];
    const tracker = new RobberTracker(root as never, (stats) => statsLog.push(stats));
    return {
      tracker,
      statsLog,
      show(texts: string[]) { rows = texts.map((t, i) => fakeRow(t, String(i))); },
      rescan() { for (const fn of browser.intervals) fn(); },
    };
  }

  it("visible window does not resurrect after reset; second reset too", () => {
    const { tracker, show, rescan } = robberHarness();
    show([
      "Alice rolled dice_3 dice_4",
      "Bob got Grain",
      "Carol moved Robber robber to prob_7 grain tile",
      "Carol stole Resource Card from Bob",
    ]);
    tracker.start();
    expect(tracker.getEvents().some((e) => e.kind === "steal")).toBe(true);
    const before = tracker.getEvents().length;
    expect(before).toBeGreaterThan(0);

    tracker.reset();
    expect(tracker.getEvents()).toHaveLength(0);
    rescan(); // the 1s interval scan that used to resurrect everything
    expect(tracker.getEvents()).toHaveLength(0);

    show([
      "Alice rolled dice_3 dice_4",
      "Bob got Grain",
      "Carol moved Robber robber to prob_7 grain tile",
      "Carol stole Resource Card from Bob",
      "Dave stole Resource Card from Alice",
    ]);
    rescan();
    expect(tracker.getEvents()).toHaveLength(1);
    expect(tracker.getEvents()[0]).toMatchObject({ kind: "steal", thief: "Dave" });

    tracker.reset();
    rescan();
    expect(tracker.getEvents()).toHaveLength(0);
    tracker.stop();
  });

  it("reset clears lastRollSum: post-reset production has no roll context", () => {
    const { tracker, show, rescan } = robberHarness();
    show(["Alice rolled dice_3 dice_3", "Bob got Lumber"]);
    tracker.start();
    expect(tracker.getEvents()).toEqual([
      { kind: "production", player: "Bob", rollSum: 6, resources: { lumber: 1 } },
    ]);
    tracker.reset();
    // Roll row virtualized out; a new production row must not inherit
    // the pre-reset roll sum (6) as its context.
    show(["Bob got Lumber", "Carol got Ore"]);
    rescan();
    expect(tracker.getEvents().filter((e) => e.kind === "production")).toEqual([]);
    tracker.stop();
  });

  it("seedNames survive reset as zero rows (same game)", () => {
    const { tracker, show, statsLog } = robberHarness();
    show(["Kemme placed Settlement settlement", "Alice rolled dice_3 dice_4"]);
    tracker.start();
    tracker.reset();
    const stats = statsLog[statsLog.length - 1];
    expect(stats.find((p) => p.playerName === "Kemme"))
      .toMatchObject({ blocks: 0, stolenCards: 0, resourcesMissed: 0 });
    tracker.stop();
  });

  it("'you' key flip: registering local name does not duplicate the steal", () => {
    const { tracker, show, rescan } = robberHarness();
    setLocalPlayerName(null);
    show([
      "Surajpatel22 moved Robber robber to prob_11 brick tile",
      "Surajpatel22 stole Brick from you",
    ]);
    tracker.start();
    expect(tracker.getEvents().filter((e) => e.kind === "steal")).toHaveLength(1);
    // Local name registers after the steal was recorded: canonical key
    // flips you -> andrew231. Stored keys would mismatch the visible
    // window and merge the steal a second time.
    setLocalPlayerName("Andrew231");
    rescan();
    expect(tracker.getEvents().filter((e) => e.kind === "steal")).toHaveLength(1);
    tracker.stop();
  });

  it("state seed across toggle preserves events/baseline/seedNames", () => {
    const { tracker, show, rescan } = robberHarness();
    show(["Carol stole Resource Card from Bob"]);
    tracker.start();
    tracker.reset();
    const state = tracker.getState();
    tracker.stop();

    const browser2 = stubBrowser();
    void browser2;
    let rows = [fakeRow("Carol stole Resource Card from Bob", "0")];
    const root = {
      tagName: "DIV", className: "",
      querySelectorAll: (sel: string) => (sel === "[data-index]" ? rows : []),
    };
    const revived = new RobberTracker(root as never, () => undefined);
    revived.seed(state);
    revived.start();
    expect(revived.getEvents()).toHaveLength(0); // baseline blocks resurrection
    rows = [...rows, fakeRow("Dave stole Resource Card from Alice", "1")];
    for (const fn of browser2.intervals) fn();
    expect(revived.getEvents()).toHaveLength(1);
    revived.stop();
    void rescan;
  });

  it("start is idempotent (one interval)", () => {
    const browser = stubBrowser();
    const root = { tagName: "DIV", className: "", querySelectorAll: () => [] };
    const tracker = new RobberTracker(root as never, () => undefined);
    tracker.start();
    tracker.start();
    expect(browser.intervals).toHaveLength(1);
    tracker.stop();
    tracker.start();
    expect(browser.intervals).toHaveLength(2);
    tracker.stop();
  });
});

// --- Robber chat guard ---------------------------------------------------------

describe("robber parser chat guard", () => {
  it("chat mentioning a steal does not parse", () => {
    expect(parseRobberLogText("Janeta: Suraj stole Brick from you")).toBeNull();
    expect(parseRobberLogText("Janeta: Suraj stole Resource Card from Andrew231")).toBeNull();
    expect(parseRobberLogText("Suraj stole Brick from Janeta: lol")).toBeNull();
    expect(parseRobberLogText("Janeta: Suraj used Knight")).toBeNull();
    expect(parseRobberLogText("Janeta: Suraj built a City")).toBeNull();
    expect(parseRobberLogText("Janeta: Suraj moved Robber to prob_6 grain tile")).toBeNull();
    expect(parseRobberLogText("Janeta: the robber blocked Bob grain")).toBeNull();
    expect(parseRobberLogText("Janeta: Bob was blocked")).toBeNull();
  });

  it("overlong names do not parse; real log rows still do", () => {
    expect(parseRobberLogText(`${"A".repeat(31)} stole Brick from Bob`)).toBeNull();
    expect(parseRobberLogText(`Alice stole Brick from ${"B".repeat(31)}`)).toBeNull();
    expect(parseRobberLogText("Surajpatel22 stole Brick from you"))
      .toEqual({ kind: "steal", thief: "Surajpatel22", victim: "you", cards: 1 });
    expect(parseRobberLogText("Marcos used Knight Knight"))
      .toEqual({ kind: "knight", player: "Marcos" });
    expect(parseRobberLogText("The robber blocked Bob's grain")?.kind).toBe("blocked");
  });

  it("chat production row does not become a production event", () => {
    const { events } = robberEventsFromRowTexts([
      "Alice rolled dice_3 dice_3",
      "Janeta: Bob got Lumber",
      "Bob got Lumber",
    ]);
    expect(events).toEqual([
      { kind: "production", player: "Bob", rollSum: 6, resources: { lumber: 1 } },
    ]);
  });

  it("unknown '?' tile placements are not deduped as duplicates", () => {
    const events = [
      { kind: "robberPlaced", player: "Alice", tile: "?" },
      { kind: "robberPlaced", player: "Bob", tile: "?" },
      { kind: "robberPlaced", player: "Carol", tile: "6 grain" },
      { kind: "robberPlaced", player: "Dave", tile: "6 grain" },
    ] as const;
    expect([...duplicatePlacementIndices([...events])]).toEqual([3]);
    // A known tile after an unknown move is a new placement even if it
    // matches the tile from before the unknown move.
    const again = [
      { kind: "robberPlaced", player: "Alice", tile: "6 grain" },
      { kind: "robberPlaced", player: "Bob", tile: "?" },
      { kind: "robberPlaced", player: "Carol", tile: "6 grain" },
    ] as const;
    expect([...duplicatePlacementIndices([...again])]).toEqual([]);
  });
});

// --- Turn timer latch / freeze --------------------------------------------------

describe("turn timer setup latch and finalize freeze", () => {
  function timerHarness() {
    const browser = stubBrowser();
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const active = fakeRow("Alice");
    const root = {
      textContent: "",
      querySelectorAll: (sel: string) => (sel.includes("currentPlayer") ? [active] : []),
    };
    const statsLog: TurnTimerStats[] = [];
    const tracker = new TurnTimerTracker(root as never, (stats) => statsLog.push(stats), "game1");
    return {
      tracker,
      statsLog,
      setText(text: string) { root.textContent = text; },
      setActive(name: string) { active.textContent = name; },
      advance(ms: number) { now += ms; },
      tick() { for (const fn of browser.intervals) fn(); },
      last: () => statsLog[statsLog.length - 1],
    };
  }

  it("setup placements are not turns; first roll starts clean", () => {
    const h = timerHarness();
    h.setText("Alice placed a settlement. Bob placed a road.");
    h.setActive("Alice");
    h.tracker.start();
    h.advance(60_000);
    h.setActive("Bob");
    h.tick();
    expect(h.tracker.getEvents()).toEqual([]);
    expect(h.tracker.getCurrentTurnNumber()).toBe(0);

    // First roll: transition clears setup state unconditionally.
    h.setText("Alice placed a settlement. Alice rolled dice_3 dice_4");
    h.setActive("Alice");
    h.tick();
    expect(h.tracker.getCurrentTurnNumber()).toBe(1);
    expect(h.tracker.getEvents()).toHaveLength(1);
    expect(h.tracker.getEvents()[0]).toMatchObject({ playerName: "Alice", type: "start" });
    h.tracker.stop();
  });

  it("never re-enters setup mid-game when roll row virtualizes out", () => {
    const h = timerHarness();
    h.setText("Alice rolled dice_3 dice_4");
    h.setActive("Alice");
    h.tracker.start();
    expect(h.tracker.getCurrentTurnNumber()).toBe(1);
    h.advance(30_000);
    h.setActive("Bob");
    h.tick();
    expect(h.tracker.getCurrentTurnNumber()).toBe(2);

    // Virtualized window now shows only a placement row, no roll row:
    // old code flipped back to setup and stopped recording turns.
    h.setText("Carol placed a settlement.");
    h.advance(20_000);
    h.setActive("Carol");
    h.tick();
    expect(h.tracker.getCurrentTurnNumber()).toBe(3);
    const bob = h.last().players.find((p) => p.playerName === "Bob")!;
    expect(bob.turnsTaken).toBe(1);
    expect(bob.totalTimeMs).toBe(20_000);
    h.tracker.stop();
  });

  it("finalize freezes current-turn elapsed and stops recording", () => {
    const h = timerHarness();
    h.setText("Alice rolled dice_3 dice_4");
    h.setActive("Alice");
    h.tracker.start();
    h.advance(45_000);
    h.tracker.finalize();
    expect(h.last().finalized).toBe(true);
    expect(h.last().currentTurnElapsedMs).toBe(45_000);
    const alice = h.last().players.find((p) => p.playerName === "Alice")!;
    expect(alice.turnsTaken).toBe(1);
    expect(alice.totalTimeMs).toBe(45_000);

    h.advance(600_000);
    h.setActive("Bob");
    h.tick();
    expect(h.last().currentTurnElapsedMs).toBe(45_000); // frozen
    expect(h.tracker.getCurrentTurnNumber()).toBe(1); // no post-game turns
    h.tracker.finalize(); // idempotent
    expect(h.tracker.getEvents().filter((e) => e.type === "end")).toHaveLength(1);
    h.tracker.stop();
  });

  it("reset unfreezes but keeps the setup latch", () => {
    const h = timerHarness();
    h.setText("Alice rolled dice_3 dice_4");
    h.setActive("Alice");
    h.tracker.start();
    h.advance(10_000);
    h.tracker.finalize();
    h.tracker.reset();
    expect(h.last().finalized).toBe(false);
    expect(h.tracker.getEvents()).toEqual([]);
    // Placement-only window after reset: still latched past setup.
    h.setText("Bob placed a road.");
    h.setActive("Bob");
    h.tick();
    expect(h.tracker.getCurrentTurnNumber()).toBe(1);
    h.tracker.stop();
  });

  it("start is idempotent; state seed preserves latch/finalize", () => {
    const h = timerHarness();
    h.setText("Alice rolled dice_3 dice_4");
    h.setActive("Alice");
    h.tracker.start();
    h.tracker.start();
    expect(h.tracker.getEvents()).toHaveLength(1);
    h.advance(5_000);
    h.tracker.finalize();
    const state = h.tracker.getState();
    h.tracker.stop();

    const h2 = timerHarness();
    h2.tracker.seed(state);
    h2.setText("Bob placed a road.");
    h2.setActive("Bob");
    h2.tracker.start();
    h2.advance(60_000);
    h2.tick();
    expect(h2.last().finalized).toBe(true);
    expect(h2.last().currentTurnElapsedMs).toBe(5_000);
    h2.tracker.stop();
  });
});

// --- Dev-card anchored identity --------------------------------------------------

describe("dev-card anchored merge identity", () => {
  const self = "Andrew231";
  const rows = (texts: string[], startIndex?: number) =>
    texts.map((text, i) => ({ text, index: startIndex === undefined ? null : String(startIndex + i) }));

  it("buy -> use -> buy with virtualization counts the second buy (row context)", () => {
    // Full stream: buy, roll, use, roll, buy, roll.
    const stream = [
      "Andrew231 bought Development Card",
      "Alice rolled dice_3 dice_4",
      "Andrew231 used Knight Knight",
      "Bob rolled dice_2 dice_5",
      "Andrew231 bought Development Card",
      "Carol rolled dice_6 dice_6",
    ];
    let recorded = mergeRollSequences([], devCardRowKeys(rows(stream.slice(0, 2)), self));
    expect(devCardCountsFromKeys(recorded).inHand).toBe(1);
    // Window slides: use + roll.
    recorded = mergeRollSequences(recorded, devCardRowKeys(rows(stream.slice(2, 4)), self));
    expect(devCardCountsFromKeys(recorded).inHand).toBe(0);
    // Second buy visible with surrounding context (use row gone).
    // Bare tokens merged this as already-recorded and inHand stayed 0.
    recorded = mergeRollSequences(recorded, devCardRowKeys(rows(stream.slice(3, 6)), self));
    expect(devCardCountsFromKeys(recorded)).toEqual({ bought: 2, used: 1, inHand: 1 });
    // Rescan of the same window adds nothing.
    recorded = mergeRollSequences(recorded, devCardRowKeys(rows(stream.slice(3, 6)), self));
    expect(devCardCountsFromKeys(recorded).inHand).toBe(1);
  });

  it("buy -> use -> buy counts correctly with data-index anchors alone", () => {
    let recorded = mergeRollSequences([], devCardRowKeys(rows(["Andrew231 bought Development Card"], 10), self));
    recorded = mergeRollSequences(recorded, devCardRowKeys(rows(["Andrew231 used Knight Knight"], 25), self));
    expect(devCardCountsFromKeys(recorded).inHand).toBe(0);
    // Second buy alone in the window: distinct data-index, not a match
    // for the first buy.
    recorded = mergeRollSequences(recorded, devCardRowKeys(rows(["Andrew231 bought Development Card"], 40), self));
    expect(devCardCountsFromKeys(recorded)).toEqual({ bought: 2, used: 1, inHand: 1 });
  });

  it("chat and other players' dev rows are not self dev events", () => {
    const keys = devCardRowKeys(rows([
      "Janeta: Andrew231 bought Development Card",
      "Kemme bought Development Card",
      "Andrew231 bought Development Card",
    ]), self);
    expect(devCardCountsFromKeys(keys)).toEqual({ bought: 1, used: 0, inHand: 1 });
  });

  it("tracker state survives toggle (seed) and reset baselines visible rows", async () => {
    stubBrowser();
    let feed: FakeRow[] = [fakeRow("Andrew231 bought Development Card", "10")];
    const root = {
      querySelector: () => null,
      querySelectorAll: (sel: string) => (sel === "[data-index]" ? feed : []),
    };
    const tracker = new AutoRollTracker(root as never, () => undefined);
    // currentUserName is null in the fake root; "You" rows count as self.
    feed = [fakeRow("You bought Development Card", "10")];
    tracker.start();
    await Promise.resolve();
    expect(devCardCountsFromKeys(tracker.getDevCardState().rowKeys).inHand).toBe(1);
    const saved = tracker.getDevCardState();
    tracker.stop();

    // Toggle off/on within the same game: fresh tracker + seeded state.
    const revived = new AutoRollTracker(root as never, () => undefined);
    revived.seedDevCardState(saved);
    revived.start();
    await Promise.resolve();
    expect(devCardCountsFromKeys(revived.getDevCardState().rowKeys).inHand).toBe(1);

    // Reset: visible buy becomes baseline, hand clears, rescan adds 0.
    revived.resetDevCards();
    expect(devCardCountsFromKeys(revived.getDevCardState().rowKeys).inHand).toBe(0);
    revived.stop();
    revived.start();
    await Promise.resolve();
    expect(devCardCountsFromKeys(revived.getDevCardState().rowKeys).inHand).toBe(0);
    revived.stop();
  });
});
