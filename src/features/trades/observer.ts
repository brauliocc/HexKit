import { evaluateTrade } from "./policy";
import { findPromptElement, clickPromptWithAncestors } from "../../shared/prompt";
import {
  findAcceptButton,
  findByTooltip,
  findDeclineByGeometry,
  findLatestTradeLogRow,
  findTradePanel,
  isAcceptAffordable,
  parseWantsToGiveRow,
  findAnswerTradeButtons,
  findDeclineButton,
  findTradeElements,
  parseInventory,
  parseTradeDetail,
  parseTradeElement,
} from "./parser";

export type TradeObserverListener = (message: string, rejected: boolean) => void;

export class TradeObserver {
  private readonly processed = new Set<string>();
  private observer: MutationObserver | null = null;
  private pollTimer: number | null = null;
  private readonly pollInterval = 500;
  private busy = false;
  private lastUnparsedNotice = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly listener: TradeObserverListener,
  ) {}

  start(): void {
    this.scan();
    this.observer = new MutationObserver(() => this.scan());
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });
    this.pollTimer = window.setInterval(() => this.scan(), this.pollInterval);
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
    if (this.busy) return;
    // Legacy inline trade elements (speculative structure, kept for safety).
    for (const element of findTradeElements(this.root)) {
      const offer = parseTradeElement(element);
      if (!offer || this.processed.has(offer.id)) continue;
      const decision = evaluateTrade(offer);
      if (!decision.shouldReject) continue;
      const rejectButton = offer.rejectButton;
      if (!rejectButton || !rejectButton.isConnected) continue;
      this.processed.add(offer.id);
      rejectButton.click();
      this.listener(decision.reason, true);
      return;
    }

    // Real Colonist flow: "Answer Trade" prompt-bar control; trade panel
    // auto-opens top-center with unnamed X/check icon controls.
    const prompt = findPromptElement(this.root, "Answer Trade");
    const answerButtons = prompt ? [prompt] : findAnswerTradeButtons(this.root);
    for (const button of answerButtons) {
      const fingerprint = this.offerFingerprint(button);
      if (this.processed.has(fingerprint)) continue;
      void this.handleAnswerTrade(button, fingerprint);
      return;
    }
  }

  private offerFingerprint(button: HTMLElement): string {
    let node: HTMLElement | null = button;
    for (let depth = 0; depth < 5 && node?.parentElement; depth++) node = node.parentElement;
    return `answer:${(node?.textContent ?? button.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200)}`;
  }

  private async handleAnswerTrade(button: HTMLElement, fingerprint: string): Promise<void> {
    this.busy = true;
    try {
      // Panel may already be open; only click Answer Trade if no panel yet.
      if (!findTradePanel(this.root)) {
        await clickPromptWithAncestors(this.root, "Answer Trade", button);
        await sleep(700);
      }
      const decline = findByTooltip(this.root, "Reject Trade") ??
        findDeclineButton(this.root) ?? findDeclineByGeometry(this.root);
      const logRow = findLatestTradeLogRow(this.root);
      const detail = (logRow ? parseWantsToGiveRow(logRow) : null) ?? parseTradeDetail(this.root);
      const inventory = parseInventory(document);
      const acceptEl = findByTooltip(this.root, "Accept Trade") ?? findAcceptButton(this.root);
      const affordable = isAcceptAffordable(acceptEl);
      const fmt = (m: Record<string, number>) =>
        Object.entries(m).map(([r, q]) => `${q} ${r}`).join(", ") || "nothing";
      if (detail) {
        const have = Object.entries(detail.requested)
          .map(([r, q]) => `${r}:${inventory?.[r] ?? 0}/${q}`).join(" ");
        this.listener(`Trade parsed: gives ${fmt(detail.offered)} for ${fmt(detail.requested)}; you have ${have}.`, false);
      }
      if (decline && detail && !inventory && affordable === false) {
        this.processed.add(fingerprint);
        const closed = await this.clickDeclineVerified(decline);
        this.listener(closed
          ? "Requested resources unavailable (accept disabled)."
          : "Decline click did not close the trade panel.", closed);
        return;
      }
      if (!decline || !detail || !inventory) {
        // Fail closed, but say which stage failed so live debugging is fast.
        const stage = !detail ? "offer details" : !inventory ? "your inventory" : "decline button";
        this.noticeUnparsed(stage);
        this.closeDetail();
        return;
      }
      const decision = evaluateTrade({
        id: fingerprint,
        incoming: true,
        requested: detail.requested,
        offered: detail.offered,
        inventory,
        confidence: "high",
        rejectButton: decline,
      });
      this.processed.add(fingerprint);
      if (decision.shouldReject) {
        const closed = await this.clickDeclineVerified(decline);
        this.listener(closed ? decision.reason : "Decline click did not close the trade panel.", closed);
      } else {
        // Affordable: leave the offer open for the player; just close detail.
        this.closeDetail();
      }
    } finally {
      this.busy = false;
    }
  }

  private async clickDeclineVerified(decline: HTMLElement): Promise<boolean> {
    let current: HTMLElement | null = decline;
    for (let depth = 0; depth < 4 && current; depth++) {
      dispatchClickSequence(current);
      for (const child of Array.from(current.children)) {
        if (child instanceof HTMLElement) dispatchClickSequence(child);
      }
      await sleep(500);
      if (!findTradePanel(this.root) && !findPromptElement(this.root, "Answer Trade")) return true;
      current = current.parentElement;
    }
    return !findTradePanel(this.root);
  }

  private closeDetail(): void {
    const close = Array.from(this.root.querySelectorAll<HTMLElement>('button, [role="button"]'))
      .filter((el) => !el.closest("#hexkit-overlay-host"))
      .find((el) => /^(close|back|cancel)$/i.test((el.textContent ?? "").trim()) ||
        /close/i.test(el.getAttribute("aria-label") ?? ""));
    close?.click();
  }

  private noticeUnparsed(stage = "offer"): void {
    const now = Date.now();
    if (now - this.lastUnparsedNotice > 15000) {
      this.lastUnparsedNotice = now;
      this.listener(`Trade detected but HexKit couldn't parse ${stage} — left open for you.`, false);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function dispatchClickSequence(el: HTMLElement): void {
  const rect = el.getBoundingClientRect();
  const init: PointerEventInit = { bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, pointerId: 1, pointerType: "mouse", isPrimary: true };
  el.dispatchEvent(new PointerEvent("pointerdown", init));
  el.dispatchEvent(new MouseEvent("mousedown", init));
  el.dispatchEvent(new PointerEvent("pointerup", init));
  el.dispatchEvent(new MouseEvent("mouseup", init));
  el.click();
}
