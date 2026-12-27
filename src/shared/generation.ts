/**
 * Generation token for async click flows (auto-roll, trade decline).
 *
 * A tracker captures the current generation when an async attempt starts
 * and re-checks it after every await / before every click. stop()
 * invalidates the token, so disabling a feature mid-flight (during the
 * Space-verification sleep, decline-confirmation poll, …) cancels any
 * pending click instead of letting a stale attempt fire after the user
 * turned the feature off. start() also invalidates, so an attempt from
 * a previous run can never act in a later run of the same instance.
 */
export class GenerationToken {
  private generation = 0;

  /** Snapshot for one async attempt. */
  capture(): number {
    return this.generation;
  }

  /** Cancel every attempt captured so far. */
  invalidate(): void {
    this.generation++;
  }

  isCurrent(captured: number): boolean {
    return captured === this.generation;
  }
}
