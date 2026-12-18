import { evaluateTrade } from "./policy";
import { findTradeElements, parseTradeElement } from "./parser";

export type TradeObserverListener = (message: string, rejected: boolean) => void;

export class TradeObserver {
  private readonly processed = new Set<string>();
  private observer: MutationObserver | null = null;
  private pollTimer: number | null = null;
  private readonly pollInterval = 500; // Poll every 500ms as fallback

  constructor(
    private readonly root: HTMLElement,
    private readonly listener: TradeObserverListener,
  ) {}

  start(): void {
    this.scan();
    this.observer = new MutationObserver((mutations) => {
      this.scan();
    });
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });

    // Polling fallback: MutationObserver can miss trades added via React state updates
    // that don't trigger significant DOM mutations. Poll every 500ms.
    this.pollTimer = window.setInterval(() => {
      this.scan();
    }, this.pollInterval);
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.processed.clear();
  }

  private scan(): void {
    const elements = findTradeElements(this.root);
    for (const element of elements) {
      const offer = parseTradeElement(element);
      if (!offer) {
        continue;
      }
      if (this.processed.has(offer.id)) {
        continue;
      }

      const decision = evaluateTrade(offer);
      if (!decision.shouldReject) {
        // Inventory can change while an offer sits open; re-evaluate on the
        // next scan instead of marking it processed forever.
        continue;
      }

      const rejectButton = offer.rejectButton;
      if (!rejectButton || !rejectButton.isConnected || rejectButton.disabled) {
        // Not processed yet: retry when the button becomes available.
        continue;
      }

      this.processed.add(offer.id);
      rejectButton.click();
      this.listener(decision.reason, true);
    }
  }
}
