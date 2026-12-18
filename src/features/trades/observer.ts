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
    console.debug("[TradeObserver] Starting trade observer");
    this.scan();
    this.observer = new MutationObserver((mutations) => {
      console.debug("[TradeObserver] MutationObserver triggered, mutations:", mutations.length);
      this.scan();
    });
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });

    // Polling fallback: MutationObserver can miss trades added via React state updates
    // that don't trigger significant DOM mutations. Poll every 500ms.
    this.pollTimer = window.setInterval(() => {
      console.debug("[TradeObserver] Polling scan");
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
    console.debug("[TradeObserver] Stopped trade observer");
  }

  private scan(): void {
    const elements = findTradeElements(this.root);
    console.debug("[TradeObserver] scan() found", elements.length, "trade elements");
    for (const element of elements) {
      const offer = parseTradeElement(element);
      if (!offer) {
        console.debug("[TradeObserver] parseTradeElement returned null for element:", element);
        continue;
      }
      if (this.processed.has(offer.id)) {
        console.debug("[TradeObserver] Already processed trade:", offer.id);
        continue;
      }

      console.debug("[TradeObserver] New trade detected:", offer.id, "requested:", offer.requested, "offered:", offer.offered, "inventory:", offer.inventory);
      this.processed.add(offer.id);
      const decision = evaluateTrade(offer);
      if (!decision.shouldReject) {
        console.debug("[TradeObserver] Trade not rejected:", decision.reason);
        continue;
      }

      const rejectButton = offer.rejectButton;
      if (!rejectButton || !rejectButton.isConnected || rejectButton.disabled) {
        console.debug("[TradeObserver] Reject button unavailable:", rejectButton);
        this.listener(`${decision.reason} Reject button is unavailable.`, false);
        continue;
      }

      console.debug("[TradeObserver] Auto-rejecting trade:", offer.id, "reason:", decision.reason);
      rejectButton.click();
      this.listener(decision.reason, true);
    }
  }
}
