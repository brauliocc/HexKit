import { parseRobberLogText, calculateRobberStats, type PlayerRobberStats, type RobberEvent } from "./parser";

/** Append-only log-stream accumulation (virtualized log safe): keep the
 * maximum observed count per event fingerprint, never shrink. */
export class RobberTracker {
  private counts = new Map<string, { event: RobberEvent; count: number }>();
  private interval: number | null = null;
  constructor(private root: HTMLElement, private listener: (stats: PlayerRobberStats[]) => void) {}
  start(): void {
    this.scan();
    this.interval = window.setInterval(() => this.scan(), 1000);
  }
  stop(): void { if (this.interval !== null) window.clearInterval(this.interval); this.interval = null; }
  reset(): void { this.counts.clear(); this.emit(); }
  private scan(): void {
    const seen = new Map<string, { event: RobberEvent; count: number }>();
    for (const el of Array.from(this.root.querySelectorAll<HTMLElement>("div, li, p"))) {
      if (el.closest("#hexkit-overlay-host")) continue;
      const text = (el.textContent ?? "").trim();
      if (text.length > 120) continue;
      const event = parseRobberLogText(text);
      if (!event) continue;
      // Minimal element only: skip ancestors containing a matching child.
      if (Array.from(el.children).some((c) => parseRobberLogText((c.textContent ?? "").trim()))) continue;
      const key = JSON.stringify(event);
      const cur = seen.get(key);
      seen.set(key, { event, count: (cur?.count ?? 0) + 1 });
    }
    let changed = false;
    for (const [key, value] of seen) {
      const prev = this.counts.get(key);
      if (!prev || value.count > prev.count) { this.counts.set(key, value); changed = true; }
    }
    if (changed) this.emit();
  }
  private emit(): void {
    const events: RobberEvent[] = [];
    for (const { event, count } of this.counts.values()) for (let i = 0; i < count; i++) events.push(event);
    this.listener(calculateRobberStats(events));
  }
}
