import { calculateDiceStats } from "./statistics";
import { parseRollElement, toRollEvent } from "./parser";
import { mergeRollSequences, rollKey } from "./stream";
import type { DiceStats, RollEvent } from "./types";
import { ScanCoalescer, hasExternalMutation } from "../../shared/coalesce";

export type DiceTrackerListener = (stats: DiceStats, event?: RollEvent) => void;

/** State that survives a tracking toggle within the same game. */
export type DiceTrackerState = {
  events: RollEvent[];
  /** Rolls already counted before a Reset; visible rows must not resurrect. */
  baselineEvents: RollEvent[];
};

export class DiceTracker {
  private readonly events: RollEvent[] = [];
  // Baseline kept as events, not precomputed keys: rollKey canonicalizes
  // the player name, and the local player's name can register after a
  // reset ("You" -> real username), which would stale a stored key and
  // resurrect pre-reset rolls. Keys are recomputed on every scan.
  private baselineEvents: RollEvent[] = [];
  private observer: MutationObserver | null = null;
  private root: HTMLElement;
  private running = false;
  private readonly scanCoalescer = new ScanCoalescer(() => this.scan(), 200, 1000);

  constructor(
    root: HTMLElement,
    private readonly listener: DiceTrackerListener,
    private readonly gameId = window.location.href,
  ) {
    this.root = root;
  }

  /**
   * Point the tracker at a replacement feed root (e.g. Colonist rebuilds the
   * chat DOM when the chat is expanded) WITHOUT dropping recorded rolls.
   * Live bug: root replacement created a fresh tracker that rescanned only
   * the visible virtualized rows, shrinking 8 recorded rolls to 2.
   */
  retarget(root: HTMLElement): void {
    if (root === this.root) return;
    this.observer?.disconnect();
    this.scanCoalescer.cancel();
    this.root = root;
    this.scan();
    if (this.running) {
      this.observer = this.createObserver();
      this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });
    }
    // Re-emit so the UI reflects the full recorded set, never a shrunken one.
    this.emit();
  }

  start(): void {
    if (this.running) return; // idempotent: no duplicate observer
    this.running = true;
    this.scan();
    this.observer = this.createObserver();
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });
    // Emit even when the scan appended nothing (e.g. seeded state after a
    // toggle) so the overlay never shows stale/cleared stats.
    this.emit();
  }

  stop(): void {
    this.running = false;
    this.scanCoalescer.cancel();
    this.observer?.disconnect();
    this.observer = null;
  }

  private createObserver(): MutationObserver {
    return new MutationObserver((mutations) => {
      if (hasExternalMutation(mutations)) this.scanCoalescer.schedule();
    });
  }

  reset(): void {
    // Baseline = every roll counted so far (previous baseline + recorded);
    // they must not be re-counted when the virtualized log recreates
    // their rows. Appending, not overwriting: overwriting with only the
    // post-first-reset rolls let a second reset resurrect the visible
    // pre-first-reset rolls.
    this.baselineEvents = [...this.baselineEvents, ...this.events];
    this.events.length = 0;
    // The baseline sequence-merge is what keeps still-visible rolls from
    // being re-counted on the next mutation (clearing it made "Reset
    // game data" undo itself as soon as any new chat message arrived).
    this.emit();
  }

  /** Restore previously recorded rolls (e.g. tracking toggled off/on). */
  seed(events: readonly RollEvent[], baselineEvents: readonly RollEvent[] = []): void {
    // Idempotent by event id: seeding the same state twice (toggle
    // restore racing a rescan) must not duplicate rolls. The sequence
    // merge dedups visible rows against baseline+events on every scan.
    // (The old `seen` fingerprint set was write-only in scan() and its
    // seed-side key included the event counter, so it never matched the
    // scan-side fingerprint it was meant to guard.)
    const known = new Set([...this.baselineEvents, ...this.events].map((e) => e.id));
    for (const event of baselineEvents) {
      if (!known.has(event.id)) { known.add(event.id); this.baselineEvents.push(event); }
    }
    for (const event of events) {
      if (!known.has(event.id)) { known.add(event.id); this.events.push(event); }
    }
  }

  getEvents(): readonly RollEvent[] {
    return this.events;
  }

  getState(): DiceTrackerState {
    return { events: [...this.events], baselineEvents: [...this.baselineEvents] };
  }

  private scan(): void {
    // Parse visible rows in DOM order, dropping nested duplicates (a row and
    // its child both matching the candidate selector).
    const all = this.getCandidates();
    const allSet = new Set<Element>(all);
    const candidates = all.filter((el) => {
      for (let p = el.parentElement; p; p = p.parentElement) if (allSet.has(p)) return false;
      return true;
    });
    const visible = candidates
      .map((element) => parseRollElement(element))
      .filter((parsed): parsed is NonNullable<typeof parsed> => parsed !== null);
    if (visible.length === 0) return;

    const recordedKeys = [...this.baselineEvents, ...this.events]
      .map((e) => rollKey(e.playerName, e.total, e.dice));
    const visibleKeys = visible.map((p) => rollKey(p.playerName, p.total, p.dice));
    const merged = mergeRollSequences(recordedKeys, visibleKeys);
    const appendedCount = merged.length - recordedKeys.length;
    if (appendedCount <= 0) return;

    let added: RollEvent | undefined;
    for (const parsed of visible.slice(visible.length - appendedCount)) {
      const id = `${this.gameId}:${parsed.fingerprint}:${this.baselineEvents.length + this.events.length}`;
      const event = toRollEvent(parsed, id);
      this.events.push(event);
      added = event;
    }
    if (added) this.emit(added);
  }

  private getCandidates(): Element[] {
    const selector = "[data-index], [data-event-id], [data-id], [role=\"listitem\"], li, p";
    const elements = Array.from(this.root.querySelectorAll<Element>(selector));
    if (elements.length > 0) {
      return elements;
    }

    return Array.from(this.root.children);
  }

  private emit(event?: RollEvent): void {
    this.listener(calculateDiceStats(this.events), event);
  }
}

