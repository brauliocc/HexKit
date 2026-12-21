import { parseRobberLogText, calculateRobberStats, rowTextWithAlts, type PlayerRobberStats, type RobberEvent } from "./parser";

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
    let lastRollSum: number | null = null;
    for (const el of Array.from(this.root.querySelectorAll<HTMLElement>("div, li, p"))) {
      const rawText = (el.textContent ?? "").trim();
      const dice = Array.from(el.querySelectorAll<HTMLImageElement>("img"))
        .map((i) => i.alt.match(/^dice_(\d)$/)?.[1]).filter(Boolean).map(Number);
      if (/rolled/i.test(rawText) && dice.length === 2 && rawText.length < 80) lastRollSum = dice[0] + dice[1];
      const got = rawText.match(/^(.+?)\s+got\b/i);
      if (got && lastRollSum !== null && rawText.length < 120 &&
          !Array.from(el.children).some((c) => /\bgot\b/i.test(c.textContent ?? ""))) {
        const resources: Record<string, number> = {};
        const alts = Array.from(el.querySelectorAll<HTMLImageElement>("img")).map((i) => i.alt);
        const words = [...alts, ...rawText.split(/\s+/)];
        for (const w of words) {
          const r = w.toLowerCase();
          if (["lumber","brick","wool","grain","ore"].includes(r)) resources[r] = (resources[r] ?? 0) + 1;
        }
        // Text words double-count img alts in mock/plain rows: prefer alts.
        const altResources: Record<string, number> = {};
        for (const a of alts) { const r = a.toLowerCase(); if (["lumber","brick","wool","grain","ore"].includes(r)) altResources[r] = (altResources[r] ?? 0) + 1; }
        const event: RobberEvent = { kind: "production", player: got[1].trim(), rollSum: lastRollSum, resources: Object.keys(altResources).length ? altResources : resources };
        if (Object.keys(event.resources).length) {
          const key = JSON.stringify(event);
          const cur = seen.get(key);
          seen.set(key, { event, count: (cur?.count ?? 0) + 1 });
        }
        continue;
      }
      if (el.closest("#hexkit-overlay-host")) continue;
      const text = rowTextWithAlts(el);
      if (text.length > 160) continue;
      const event = parseRobberLogText(text);
      if (!event) continue;
      // Minimal element only: skip ancestors containing a matching child.
      if (Array.from(el.children).some((c) => c instanceof HTMLElement && parseRobberLogText(rowTextWithAlts(c)))) continue;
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
