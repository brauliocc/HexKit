import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchSpaceKey } from "../src/shared/keyboard";
import { clickPromptRevalidated, promptAncestorTarget } from "../src/shared/prompt";
import { GenerationToken } from "../src/shared/generation";
import {
  OfferLifecycleTracker,
  TradeObserver,
  isKnownOfferer,
  tradeOfferFingerprint,
} from "../src/features/trades/observer";
import { AutoRollTracker } from "../src/features/auto-roll/tracker";

// Click-safety bundle regressions: single Space dispatch, revalidated
// prompt clicks, unknown-offerer never-decline, canonical fingerprints,
// generation-token cancellation, idempotent start.

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("dispatchSpaceKey fires Space exactly once", () => {
  it("dispatches keydown+keyup on body only (bubbles to document)", () => {
    class FakeKeyboardEvent {
      constructor(
        public type: string,
        public init: KeyboardEventInit,
      ) {}
    }
    vi.stubGlobal("KeyboardEvent", FakeKeyboardEvent);
    const blur = vi.fn();
    const bodyDispatch = vi.fn();
    const docDispatch = vi.fn();
    const doc = {
      activeElement: {
        tagName: "DIV",
        isContentEditable: false,
        closest: () => null,
        blur,
      },
      body: { dispatchEvent: bodyDispatch },
      dispatchEvent: docDispatch,
    };
    dispatchSpaceKey(doc as never);
    // Space is also End Turn: a second dispatch is a latent End Turn.
    expect(bodyDispatch).toHaveBeenCalledTimes(2);
    const events = bodyDispatch.mock.calls.map(([e]) => e as FakeKeyboardEvent);
    expect(events.map((e) => e.type)).toEqual(["keydown", "keyup"]);
    for (const e of events) {
      expect(e.init).toMatchObject({ key: " ", code: "Space", bubbles: true });
    }
    expect(docDispatch).not.toHaveBeenCalled();
    expect(blur).toHaveBeenCalledTimes(1);
  });
});

describe("trade offer fingerprint canonicalization + unknown offerer", () => {
  it("bot-prefix / avatar / case variants share one fingerprint", () => {
    const base = tradeOfferFingerprint("Asare", { wool: 1 }, { ore: 1 });
    expect(tradeOfferFingerprint("botAsare", { wool: 1 }, { ore: 1 })).toBe(base);
    expect(tradeOfferFingerprint("bot Asare", { wool: 1 }, { ore: 1 })).toBe(base);
    expect(tradeOfferFingerprint("Player avatarAsare", { wool: 1 }, { ore: 1 })).toBe(base);
    expect(tradeOfferFingerprint("ASARE", { wool: 1 }, { ore: 1 })).toBe(base);
  });

  it("unknown offerer fingerprints as offer:?: and differs from known", () => {
    const unknown = tradeOfferFingerprint(null, { wool: 1 }, { ore: 1 });
    expect(unknown).toBe("offer:?:1wool>1ore");
    expect(tradeOfferFingerprint("", { wool: 1 }, { ore: 1 })).toBe(unknown);
    expect(tradeOfferFingerprint("Asare", { wool: 1 }, { ore: 1 })).not.toBe(unknown);
    expect(isKnownOfferer(null)).toBe(false);
    expect(isKnownOfferer("")).toBe(false);
    expect(isKnownOfferer("?")).toBe(false);
    expect(isKnownOfferer("Asare")).toBe(true);
  });

  it("unknown offerer is never declined and never retried", () => {
    const t = new OfferLifecycleTracker();
    const fp = tradeOfferFingerprint(null, { wool: 1 }, { ore: 1 });
    t.observe(fp);
    expect(t.shouldClickDecline(fp)).toBe(false);
    expect(t.shouldRetryDecline(fp, null)).toBe(false);
    expect(t.declineClickCount(fp)).toBe(0);
    // Known offerer still declines once + one no-confirmation retry.
    const known = tradeOfferFingerprint("Asare", { wool: 1 }, { ore: 1 });
    expect(t.shouldClickDecline(known)).toBe(true);
    expect(t.shouldRetryDecline(known, null)).toBe(true);
    expect(t.declineClickCount(known)).toBe(2);
  });

  it("variant flip does not reset declineClicked toggle guard", () => {
    const t = new OfferLifecycleTracker();
    const a = tradeOfferFingerprint("botAsare", { wool: 1 }, { ore: 1 });
    const b = tradeOfferFingerprint("Asare", { wool: 1 }, { ore: 1 });
    expect(t.observe(a).isNewOffer).toBe(false);
    expect(t.shouldClickDecline(a)).toBe(true);
    // Same offer re-parsed under the plain name: not a new offer, and
    // the toggle must not be clicked again.
    expect(t.observe(b).isNewOffer).toBe(false);
    expect(t.shouldClickDecline(b)).toBe(false);
    expect(t.declineClickCount(b)).toBe(1);
  });
});

describe("GenerationToken", () => {
  it("invalidate() cancels captured attempts; new captures are current", () => {
    const token = new GenerationToken();
    const attempt = token.capture();
    expect(token.isCurrent(attempt)).toBe(true);
    token.invalidate(); // stop()
    expect(token.isCurrent(attempt)).toBe(false);
    const next = token.capture();
    expect(token.isCurrent(next)).toBe(true);
    token.invalidate(); // start() of a later run
    expect(token.isCurrent(next)).toBe(false);
  });
});

// --- Fake prompt DOM -------------------------------------------------------

type FakeEl = {
  tagName: string;
  textContent: string;
  className: string;
  childNodes: unknown[];
  parentElement: FakeEl | null;
  isConnected: boolean;
  clicks: number;
  onClick?: () => void;
  getAttribute: (name: string) => string | null;
  closest: () => null;
  contains: () => boolean;
  getBoundingClientRect: () => { width: number; height: number; left: number; top: number };
  click: () => void;
};

function fakeEl(textContent: string, parentElement: FakeEl | null = null): FakeEl {
  const el: FakeEl = {
    tagName: "DIV",
    textContent,
    className: "",
    childNodes: [],
    parentElement,
    isConnected: true,
    clicks: 0,
    getAttribute: () => null,
    closest: () => null,
    contains: () => false,
    getBoundingClientRect: () => ({ width: 100, height: 40, left: 0, top: 0 }),
    click: () => {
      el.clicks++;
      el.onClick?.();
    },
  };
  return el;
}

function stubImmediateWindow(): void {
  vi.stubGlobal("window", {
    setTimeout: (fn: () => void) => setTimeout(fn, 0),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  });
}

describe("clickPromptRevalidated", () => {
  it("clicks the re-found prompt once; prompt gone = done", async () => {
    stubImmediateWindow();
    let candidates: FakeEl[] = [];
    const el = fakeEl("Roll Dice");
    el.onClick = () => { candidates = []; };
    candidates = [el];
    const root = { querySelectorAll: () => candidates };
    await expect(clickPromptRevalidated(root as never, "Roll Dice")).resolves.toBe(true);
    expect(el.clicks).toBe(1);
  });

  it("prompt gone/changed before click: no click on the stale node", async () => {
    stubImmediateWindow();
    // Prompt flipped to End Turn: re-find by "Roll Dice" finds nothing.
    const endTurn = fakeEl("End Turn");
    const root = { querySelectorAll: () => [endTurn] };
    await expect(clickPromptRevalidated(root as never, "Roll Dice")).resolves.toBe(true);
    expect(endTurn.clicks).toBe(0);
  });

  it("climbs only to ancestors that are still solely the prompt", async () => {
    stubImmediateWindow();
    const grandparent = fakeEl("Roll Dice End Turn"); // other controls inside
    const parent = fakeEl("Roll Dice 00:29", grandparent);
    const el = fakeEl("Roll Dice", parent);
    const candidates = [el, parent];
    const root = { querySelectorAll: () => candidates };
    // Neither el nor parent clears the prompt: grandparent must NOT be
    // clicked (it contains End Turn), result is not-gone.
    await expect(clickPromptRevalidated(root as never, "Roll Dice")).resolves.toBe(false);
    expect(el.clicks).toBe(1);
    expect(parent.clicks).toBe(1);
    expect(grandparent.clicks).toBe(0);
    expect(promptAncestorTarget(el as never, "Roll Dice", 2)).toBeNull();
    expect(promptAncestorTarget(el as never, "Roll Dice", 1)).toBe(parent);
  });

  it("parent with extra controls: element only, no ancestor click", async () => {
    stubImmediateWindow();
    const parent = fakeEl("Roll Dice Answer Trade");
    const el = fakeEl("Roll Dice", parent);
    const root = { querySelectorAll: () => [el] };
    await expect(clickPromptRevalidated(root as never, "Roll Dice")).resolves.toBe(false);
    expect(el.clicks).toBe(1);
    expect(parent.clicks).toBe(0);
  });

  it("shouldContinue=false cancels pending clicks", async () => {
    stubImmediateWindow();
    const parent = fakeEl("Roll Dice 00:29");
    const el = fakeEl("Roll Dice", parent);
    const root = { querySelectorAll: () => [el, parent] };
    await expect(
      clickPromptRevalidated(root as never, "Roll Dice", { shouldContinue: () => false }),
    ).resolves.toBe(false);
    expect(el.clicks).toBe(0);

    let current = true;
    el.onClick = () => { current = false; }; // disabled during the wait
    await expect(
      clickPromptRevalidated(root as never, "Roll Dice", { shouldContinue: () => current }),
    ).resolves.toBe(false);
    expect(el.clicks).toBe(1);
    expect(parent.clicks).toBe(0);
  });
});

// --- Tracker start/stop ----------------------------------------------------

function stubObserverAndWindow(): { observers: () => number; intervals: () => number } {
  let observerCount = 0;
  let intervalCount = 0;
  class FakeMutationObserver {
    constructor() { observerCount++; }
    observe(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal("MutationObserver", FakeMutationObserver);
  vi.stubGlobal("window", {
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (fn: () => void, ms: number) => { intervalCount++; return setInterval(fn, ms); },
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  });
  return { observers: () => observerCount, intervals: () => intervalCount };
}

describe("tracker start/stop click safety", () => {
  it("TradeObserver.start is idempotent; stop+start re-arms once", () => {
    const counts = stubObserverAndWindow();
    const root = { querySelectorAll: () => [] };
    const observer = new TradeObserver(root as never, () => {});
    observer.start();
    observer.start();
    expect(counts.observers()).toBe(1);
    expect(counts.intervals()).toBe(1);
    observer.stop();
    observer.start();
    expect(counts.observers()).toBe(2);
    expect(counts.intervals()).toBe(2);
    observer.stop();
  });

  it("AutoRollTracker: stop during Space sleep cancels fallback click", async () => {
    vi.useFakeTimers();
    const counts = stubObserverAndWindow();
    class FakeKeyboardEvent {
      constructor(
        public type: string,
        public init: KeyboardEventInit,
      ) {}
    }
    vi.stubGlobal("KeyboardEvent", FakeKeyboardEvent);
    const bodyDispatch = vi.fn();
    vi.stubGlobal("document", {
      activeElement: null,
      body: { dispatchEvent: bodyDispatch },
    });
    const prompt = fakeEl("Roll Dice");
    const root = {
      querySelector: () => null,
      querySelectorAll: (selector: string) =>
        selector === "div, span, button, [role='button']" ? [prompt] : [],
    };
    const listener = vi.fn();
    const tracker = new AutoRollTracker(root as never, listener);
    tracker.start();
    tracker.start(); // idempotent: no second observer, no second Space
    expect(counts.observers()).toBe(1);
    expect(bodyDispatch).toHaveBeenCalledTimes(2); // one keydown+keyup
    tracker.stop(); // disabled while awaiting Space verification
    await vi.advanceTimersByTimeAsync(3000);
    expect(prompt.clicks).toBe(0); // fallback click cancelled
    expect(listener).not.toHaveBeenCalled(); // no rolled event
  });
});
