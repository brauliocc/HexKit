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
  private eventKeys: string[] = [];
  private lastRollSum: number | null = null;
  private loggedRows = new Set<string>();
  private seedNames = new Set<string>();
  private observer: MutationObserver | null = null;
  private interval: number | null = null;
  private observedRoot: HTMLElement | null = null;

  constructor(
    private rootOrGetter: HTMLElement | (() => HTMLElement | null),
    private listener: (stats: PlayerRobberStats[]) => void,
  ) {}

  start(): void {
    hexkitLog("ROBBER", "tracker started");
    this.scan();
    this.emit();
    this.interval = window.setInterval(() => this.scan(), 1000);
  }

  stop(): void {
    if (this.interval !== null) window.clearInterval(this.interval);
    this.interval = null;
    this.observer?.disconnect();
    this.observer = null;
    this.observedRoot = null;
    hexkitLog("ROBBER", "tracker stopped");
  }

  reset(): void {
    this.events = [];
    this.eventKeys = [];
    this.loggedRows.clear();
    this.seedNames.clear();
    this.emit();
    hexkitLog("ROBBER", "tracker reset");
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
    return all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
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
      this.observer = new MutationObserver(() => this.scan());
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

    const visibleKeys = visible.map(robberEventKey);
    const merged = mergeRollSequences(this.eventKeys, visibleKeys);
    const appended = merged.length - this.eventKeys.length;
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
    this.eventKeys = merged;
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
