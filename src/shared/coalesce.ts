/**
 * Coalesced scan scheduling for MutationObserver-driven trackers.
 *
 * Colonist mutates the DOM in bursts (animations, timers, virtualized
 * feed re-renders); running a full scan per mutation batch wastes CPU
 * and can starve the page. schedule() debounces trailing-edge by
 * `delayMs`, but a max-wait cap guarantees the scan still runs at
 * least every `maxWaitMs` under continuous mutations faster than the
 * delay (a plain debounce would starve forever there).
 *
 * Latency contract: a lone mutation is scanned after `delayMs`; under
 * churn, within `maxWaitMs` of the first pending mutation.
 */
export class ScanCoalescer {
  private timer: number | undefined;
  private firstPendingAt: number | null = null;

  constructor(
    private readonly run: () => void,
    private readonly delayMs = 200,
    private readonly maxWaitMs = 1000,
  ) {}

  get pending(): boolean {
    return this.timer !== undefined;
  }

  schedule(): void {
    const now = Date.now();
    if (this.firstPendingAt === null) this.firstPendingAt = now;
    const deadline = this.firstPendingAt + this.maxWaitMs;
    const fireAt = Math.min(now + this.delayMs, deadline);
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      this.firstPendingAt = null;
      this.run();
    }, Math.max(0, fireAt - now));
  }

  /** Run immediately (initial scan / explicit refresh), dropping any pending schedule. */
  runNow(): void {
    this.cancel();
    this.run();
  }

  cancel(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    this.firstPendingAt = null;
  }
}

/**
 * True when at least one mutation happened outside HexKit's own overlay.
 * Overlay renders must never re-trigger the trackers that produced them
 * (shadow-DOM mutations surface on the host element in the light DOM).
 */
export function hasExternalMutation(mutations: readonly MutationRecord[]): boolean {
  return mutations.some(
    (mutation) => !(mutation.target as Element).closest?.("#hexkit-overlay-host"),
  );
}
