import { calculateDiceStats } from "./statistics";
import { parseRollElement, toRollEvent } from "./parser";
import type { DiceStats, RollEvent } from "./types";

export type DiceTrackerListener = (stats: DiceStats, event?: RollEvent) => void;

export class DiceTracker {
  private readonly events: RollEvent[] = [];
  private readonly seen = new Set<string>();
  private observer: MutationObserver | null = null;
  private root: HTMLElement;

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
    this.root = root;
    this.scan();
    this.observer = new MutationObserver(() => this.scan());
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });
    // Re-emit so the UI reflects the full recorded set, never a shrunken one.
    this.emit();
  }

  start(): void {
    this.scan();
    this.observer = new MutationObserver(() => this.scan());
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
  }

  reset(): void {
    this.events.length = 0;
    // Keep `seen`: the rolls already visible in the feed must not be
    // re-counted on the next mutation. Clearing it made "Reset game data"
    // undo itself as soon as any new chat message arrived.
    this.emit();
  }

  /** Restore previously recorded rolls (e.g. tracking toggled off/on). */
  seed(events: readonly RollEvent[]): void {
    for (const event of events) {
      const fingerprint = event.id.includes(":") ? event.id.slice(event.id.indexOf(":") + 1) : event.id;
      if (!this.seen.has(fingerprint)) {
        this.seen.add(fingerprint);
        this.events.push(event);
      }
    }
  }

  getEvents(): readonly RollEvent[] {
    return this.events;
  }

  private scan(): void {
    const candidates = this.getCandidates();
    let added: RollEvent | undefined;

    for (const element of candidates) {
      const parsed = parseRollElement(element);
      if (!parsed) {
        continue;
      }
      if (this.seen.has(parsed.fingerprint)) {
        continue;
      }

      const id = `${this.gameId}:${parsed.fingerprint}`;
      const event = toRollEvent(parsed, id);
      this.seen.add(parsed.fingerprint);
      this.events.push(event);
      added = event;
    }

    if (added) {
      this.emit(added);
    }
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
