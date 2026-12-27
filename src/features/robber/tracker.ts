import {
  calculateRobberStats,
  isRobberCandidateRow,
  playerNamesFromRowTexts,
  robberEventKey,
  robberEventsFromRowTexts,
  robberInferenceNotes,
  rowTextWithAlts,
  type PlayerRobberStats,
  type RobberEvent,
} from "./parser";
import { mergeRollSequences } from "../dice/stream";
import { hexkitLog, hexkitLogThrottled } from "../../shared/debug";
import { ScanCoalescer, hasExternalMutation } from "../../shared/coalesce";

/** State that survives a tracking toggle within the same game. */
export type RobberTrackerState = {
  events: RobberEvent[];
  /** Events already counted before a Reset; visible rows must not resurrect. */
  baselineEvents: RobberEvent[];
  seedNames: string[];
  lastRollSum: number | null;
};

/**
 * Robber tracking from the game log stream.
 *
 * Dec 21 rewrite: the previous version scanned every div/li/p in
 * document.body every second and walked each subtree — expensive, and it
 * silently produced no rows live while seeded tests passed. This version
 * uses the same feed discovery + [data-index] row shape as the dice
 * tracker (known to work live), append-only sequence-merge dedup (so
 * virtualized scrollback never double-counts and repeated identical
 * steals still count), and logs each stage under [HexKit] [ROBBER].
 */
export class RobberTracker {
  private events: RobberEvent[] = [];
  // Baseline kept as events, not precomputed keys (like dice): event keys
  // canonicalize player names, and the local name can register after a
  // reset ("you" -> real username), which would stale a stored key and
  // resurrect pre-reset events. Keys are recomputed on every scan.
  private baselineEvents: RobberEvent[] = [];
  private lastRollSum: number | null = null;
  private loggedRows = new Set<string>();
  private seedNames = new Set<string>();
  private observer: MutationObserver | null = null;
  private interval: number | null = null;
  private observedRoot: HTMLElement | null = null;
  private running = false;
  private readonly scanCoalescer = new ScanCoalescer(() => this.scan(), 200, 1000);

  constructor(
    private rootOrGetter: HTMLElement | (() => HTMLElement | null),
    private listener: (stats: PlayerRobberStats[]) => void,
  ) {}

  start(): void {
    if (this.running) return; // idempotent: no duplicate interval/observer
    this.running = true;
    hexkitLog("ROBBER", "tracker started");
    this.scan();
    this.emit();
    this.interval = window.setInterval(() => this.scan(), 1000);
  }

  stop(): void {
    this.running = false;
    this.scanCoalescer.cancel();
    if (this.interval !== null) window.clearInterval(this.interval);
    this.interval = null;
    this.observer?.disconnect();
    this.observer = null;
    this.observedRoot = null;
    hexkitLog("ROBBER", "tracker stopped");
  }

  reset(): void {
    // Baseline = every event counted so far (previous baseline +
    // recorded), like dice: the still-visible window must not resurrect
    // within the next 1s scan, and a second reset must not resurrect
    // pre-first-reset events either.
    this.baselineEvents = [...this.baselineEvents, ...this.events];
    this.events = [];
    // Production context from before the reset must not attribute
    // post-reset "got" rows to a pre-reset roll.
    this.lastRollSum = null;
    this.loggedRows.clear();
    // seedNames are kept: reset is within the same game, so the player
    // rows stay listed at 0/0/0 instead of vanishing until their names
    // reappear in the visible window. A new game gets a fresh tracker.
    this.emit();
    hexkitLog("ROBBER", "tracker reset");
  }

  /** Restore state from a previous tracker for the same game (toggle). */
  seed(state: RobberTrackerState): void {
    this.events = [...state.events];
    this.baselineEvents = [...state.baselineEvents];
    this.seedNames = new Set(state.seedNames);
    this.lastRollSum = state.lastRollSum;
  }

  getState(): RobberTrackerState {
    return {
      events: [...this.events],
      baselineEvents: [...this.baselineEvents],
      seedNames: [...this.seedNames],
      lastRollSum: this.lastRollSum,
    };
  }

  getEvents(): readonly RobberEvent[] {
    return this.events;
  }

  private feedRoot(): HTMLElement | null {
    return typeof this.rootOrGetter === "function" ? this.rootOrGetter() : this.rootOrGetter;
  }

  private rowElements(root: HTMLElement): HTMLElement[] {
    const indexed = Array.from(root.querySelectorAll<HTMLElement>("[data-index]"))
      .filter((el) => !el.closest("#hexkit-overlay-host"));
    if (indexed.length > 0) return indexed;
    // Fallback (mock/plain markup): minimal div/li/p rows only.
    const all = Array.from(root.querySelectorAll<HTMLElement>("div, li, p"))
      .filter((el) => !el.closest("#hexkit-overlay-host"))
      .filter((el) => (el.textContent ?? "").trim().length <= 160);
    const allSet = new Set<HTMLElement>(all);
    const hasCandidateDescendant = new Set<HTMLElement>();
    for (const el of all) {
      for (let p = el.parentElement; p; p = p.parentElement) if (allSet.has(p)) hasCandidateDescendant.add(p);
    }
    return all.filter((el) => !hasCandidateDescendant.has(el));
  }

  private scan(): void {
    const root = this.feedRoot();
    if (!root) {
      hexkitLogThrottled("ROBBER", "no game feed root found yet; waiting");
      return;
    }
    if (root !== this.observedRoot) {
      this.observer?.disconnect();
      this.observedRoot = root;
      this.observer = new MutationObserver((mutations) => {
        if (hasExternalMutation(mutations)) this.scanCoalescer.schedule();
      });
      this.observer.observe(root, { childList: true, subtree: true, characterData: true });
      hexkitLog("ROBBER", "observing game feed root", {
        tag: root.tagName,
        className: typeof root.className === "string" ? root.className.slice(0, 80) : "",
        indexedRows: root.querySelectorAll("[data-index]").length,
      });
    }

    const texts = this.rowElements(root).map((el) => rowTextWithAlts(el));
    let newSeed = false;
    for (const name of playerNamesFromRowTexts(texts)) {
      if (!this.seedNames.has(name)) { this.seedNames.add(name); newSeed = true; }
    }
    for (const text of texts) {
      if (isRobberCandidateRow(text) && !this.loggedRows.has(text)) {
        this.loggedRows.add(text);
        hexkitLog("LOG", `row: ${text}`);
      }
    }

    const { events: visible, lastRollSum, skipped } = robberEventsFromRowTexts(texts, this.lastRollSum);
    if (lastRollSum !== null) this.lastRollSum = lastRollSum;
    for (const reason of skipped) hexkitLogThrottled("ROBBER", `skipped ${reason}`, 60000);

    // Recorded keys recomputed from events on every scan (like dice):
    // a stored key goes stale when the local player registers mid-game
    // and "you" canonicalizes to the real username, which made the same
    // steal merge as a duplicate.
    const recordedKeys = [...this.baselineEvents, ...this.events].map(robberEventKey);
    const visibleKeys = visible.map(robberEventKey);
    const merged = mergeRollSequences(recordedKeys, visibleKeys);
    const appended = merged.length - recordedKeys.length;
    if (appended <= 0) {
      if (newSeed) this.emit();
      hexkitLogThrottled(
        "ROBBER",
        `scan: ${texts.length} rows, ${visible.length} robber events visible, ${this.events.length} recorded (no new)`,
        30000,
      );
      return;
    }
    const newEvents = visible.slice(visible.length - appended);
    this.events.push(...newEvents);
    for (const event of newEvents) hexkitLog("ROBBER", "event recorded", event);
    this.emit();
  }

  private emit(): void {
    const stats = calculateRobberStats(this.events, [...this.seedNames]);
    for (const note of robberInferenceNotes(this.events)) {
      hexkitLogThrottled("ROBBER", `inference: ${note}`, 60000);
    }
    hexkitLog("ROBBER", `state: ${this.events.length} events`, stats);
    this.listener(stats);
  }
}
