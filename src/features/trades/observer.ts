import { evaluateTrade } from "./policy";
import { findTradeElements, parseTradeElement } from "./parser";

export type TradeObserverListener = (message: string, rejected: boolean) => void;

export class TradeObserver {
  private readonly processed = new Set<string>();
  private observer: MutationObserver | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly listener: TradeObserverListener,
  ) {}

  start(): void {
    this.scan();
    this.observer = new MutationObserver(() => this.scan());
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.processed.clear();
  }

  private scan(): void {
    for (const element of findTradeElements(this.root)) {
      const offer = parseTradeElement(element);
      if (!offer || this.processed.has(offer.id)) {
        continue;
      }

      this.processed.add(offer.id);
      const decision = evaluateTrade(offer);
      if (!decision.shouldReject) {
        continue;
      }

      const rejectButton = offer.rejectButton;
      if (!rejectButton || !rejectButton.isConnected || rejectButton.disabled) {
        this.listener(`${decision.reason} Reject button is unavailable.`, false);
        continue;
      }

      rejectButton.click();
      this.listener(decision.reason, true);
    }
  }
}
