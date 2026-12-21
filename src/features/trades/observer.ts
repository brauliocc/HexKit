import { evaluateTrade } from "./policy";
import { findPromptElement, clickPromptWithAncestors } from "../../shared/prompt";
import { hexkitLog, hexkitLogThrottled } from "../../shared/debug";
import type { ResourceMap } from "./types";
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
  findTradeActionControls,
  describeElement,
  parseInventoryWithSource,
  parseTradeDetail,
  parseTradeElement,
} from "./parser";

export type TradeObserverListener = (message: string, rejected: boolean) => void;

/** Stable identity of one offer: who + what. Pure, unit-tested. */
export function tradeOfferFingerprint(
  offerer: string | null,
  offered: ResourceMap,
  requested: ResourceMap,
): string {
  const fmt = (m: ResourceMap) =>
    Object.entries(m).sort(([a], [b]) => a.localeCompare(b)).map(([r, q]) => `${q}${r}`).join(",");
  return `offer:${(offerer ?? "?").toLowerCase()}:${fmt(offered)}>${fmt(requested)}`;
}

const MAX_DECLINE_ATTEMPTS = 3;
const RETRY_COOLDOWN_MS = 1500;

export class TradeObserver {
  /** Offers fully handled (declined+verified, or affordable left open). */
  private readonly processed = new Set<string>();
  private readonly attempts = new Map<string, number>();
  private lastAttemptAt = 0;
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
    hexkitLog("TRADE", "auto-reject observer started");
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
    this.attempts.clear();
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
      hexkitLog("TRADE", "legacy element auto-rejected", { id: offer.id, reason: decision.reason });
      this.listener(decision.reason, true);
      return;
    }

    // Real Colonist flow: "Answer Trade" prompt-bar control; trade panel
    // auto-opens top-center with unnamed X/check icon controls.
    const prompt = findPromptElement(this.root, "Answer Trade");
    const answerButtons = prompt ? [prompt] : findAnswerTradeButtons(this.root);
    if (answerButtons.length === 0 && !findTradePanel(this.root)) {
      // Offer lifecycle ended (answered/expired/withdrawn). Clear handled
      // state so an identical later offer is handled again — previously a
      // fingerprint stayed processed forever and repeat offers were
      // silently skipped ("only sometimes works").
      if (this.processed.size > 0 || this.attempts.size > 0) {
        hexkitLog("TRADE", "no open offer; clearing handled-offer state", {
          processed: [...this.processed],
        });
        this.processed.clear();
        this.attempts.clear();
      }
      return;
    }
    if (Date.now() - this.lastAttemptAt < RETRY_COOLDOWN_MS && this.attempts.size > 0) return;
    for (const button of answerButtons) {
      void this.handleAnswerTrade(button);
      return;
    }
    // Panel open but prompt gone (already clicked): still handle it.
    void this.handleAnswerTrade(null);
  }

  private async handleAnswerTrade(button: HTMLElement | null): Promise<void> {
    this.busy = true;
    try {
      // Panel may already be open; only click Answer Trade if no panel yet.
      if (!findTradePanel(this.root) && button) {
        hexkitLog("TRADE", "Answer Trade prompt seen; opening panel");
        await clickPromptWithAncestors(this.root, "Answer Trade", button);
        await sleep(700);
      }
      // Panel/log row can lag the prompt: retry parsing briefly instead of
      // giving up (or reading the previous offer's stale log row).
      let detail: { offered: ResourceMap; requested: ResourceMap; offerer?: string | null } | null = null;
      let decline: HTMLElement | null = null;
      for (let i = 0; i < 4; i++) {
        const logRow = findLatestTradeLogRow(this.root);
        detail = (logRow ? parseWantsToGiveRow(logRow) : null) ?? parseTradeDetail(this.root);
        decline = findByTooltip(this.root, "Reject Trade") ??
          findDeclineButton(this.root) ?? findDeclineByGeometry(this.root);
        if (detail && decline) break;
        await sleep(400);
      }
      const inventoryReading = parseInventoryWithSource(document);
      const inventory = inventoryReading?.inventory ?? null;
      const acceptEl = findByTooltip(this.root, "Accept Trade") ?? findAcceptButton(this.root);
      const affordable = isAcceptAffordable(acceptEl);
      const fmt = (m: Record<string, number>) =>
        Object.entries(m).map(([r, q]) => `${q} ${r}`).join(", ") || "nothing";
      hexkitLog("TRADE", "offer evaluation", {
        offerer: detail?.offerer ?? null,
        offered: detail?.offered ?? null,
        requested: detail?.requested ?? null,
        inventory,
        inventorySource: inventoryReading?.source ?? null,
        acceptAffordable: affordable,
        declineFound: Boolean(decline),
      });
      if (!detail) {
        this.noticeUnparsed("offer details");
        return;
      }
      const fingerprint = tradeOfferFingerprint(detail.offerer ?? null, detail.offered, detail.requested);
      if (this.processed.has(fingerprint)) {
        hexkitLogThrottled("TRADE", `skipping already-handled offer ${fingerprint}`, 30000);
        return;
      }
      const have = Object.entries(detail.requested)
        .map(([r, q]) => `${r}:${inventory?.[r] ?? 0}/${q}`).join(" ");
      this.listener(`Trade parsed: gives ${fmt(detail.offered)} for ${fmt(detail.requested)}; you have ${have}.`, false);

      const decision = inventory
        ? evaluateTrade({
            id: fingerprint, incoming: true, requested: detail.requested,
            offered: detail.offered, inventory, confidence: "high", rejectButton: decline,
          })
        : { shouldReject: affordable === false, reason: "Requested resources unavailable (accept disabled)." };
      const { shouldReject, reason } = decision;
      hexkitLog("TRADE", `decision: ${shouldReject ? "REJECT" : "leave open"}`, { fingerprint, reason });

      if (!shouldReject) {
        // Affordable: leave the offer open for the player.
        this.processed.add(fingerprint);
        this.closeDetail();
        return;
      }
      if (!decline) {
        this.noticeUnparsed("decline button");
        return;
      }
      const attempt = (this.attempts.get(fingerprint) ?? 0) + 1;
      this.attempts.set(fingerprint, attempt);
      this.lastAttemptAt = Date.now();
      // Re-find decline at click time: panel re-renders replace the node,
      // and clicking a detached node silently does nothing.
      const freshDecline = findByTooltip(this.root, "Reject Trade") ??
        findDeclineButton(this.root) ?? findDeclineByGeometry(this.root) ?? decline;
      const closed = await this.clickDeclineVerified(freshDecline);
      hexkitLog("TRADE", `decline attempt ${attempt}/${MAX_DECLINE_ATTEMPTS}: ${closed ? "panel closed" : "panel still open"}`, { fingerprint });
      if (closed) {
        this.processed.add(fingerprint);
        this.listener(reason, true);
      } else if (attempt >= MAX_DECLINE_ATTEMPTS) {
        // Give up on this offer but say so; do not mark processed silently.
        this.processed.add(fingerprint);
        this.listener("Decline click did not close the trade panel after retries — left open for you.", false);
      }
      // Otherwise: not processed; scan retries after cooldown with a
      // freshly located decline control.
    } finally {
      this.busy = false;
    }
  }

  private async clickDeclineVerified(decline: HTMLElement): Promise<boolean> {
    // Click the exact X control (center, full pointer sequence), then
    // its largest child, then a similar-sized parent. Never climb into
    // panel ancestors: the old climb clicked containers (and, when the
    // panel finder matched a log row, log elements) and never closed.
    const panel = findTradePanel(this.root);
    if (panel) {
      hexkitLog("TRADE", "panel action controls (left-to-right)", {
        panel: describeElement(panel),
        controls: findTradeActionControls(panel).map(describeElement),
      });
    }
    let current: HTMLElement | null = decline;
    for (let depth = 0; depth < 3 && current; depth++) {
      if (!current.isConnected) {
        current = findByTooltip(this.root, "Reject Trade") ??
          findDeclineButton(this.root) ?? findDeclineByGeometry(this.root);
        if (!current) break;
      }
      hexkitLog("TRADE", `decline click target depth ${depth}`, describeElement(current));
      dispatchClickSequence(current);
      await sleep(500);
      if (!findTradePanel(this.root) && !findPromptElement(this.root, "Answer Trade")) return true;
      const rect = current.getBoundingClientRect();
      const largestChild: HTMLElement | undefined = Array.from(current.children)
        .filter((c): c is HTMLElement => c instanceof HTMLElement)
        .sort((a, b) => {
          const ra = a.getBoundingClientRect(); const rb = b.getBoundingClientRect();
          return rb.width * rb.height - ra.width * ra.height;
        })[0];
      if (depth === 0 && largestChild && largestChild !== current) {
        current = largestChild;
        continue;
      }
      const parent: HTMLElement | null = current.parentElement;
      if (!parent) break;
      const pr = parent.getBoundingClientRect();
      // Only climb to a wrapper of roughly the control's own size.
      if (pr.width > rect.width * 1.6 + 8 || pr.height > rect.height * 1.6 + 8) break;
      current = parent;
    }
    return !findTradePanel(this.root) && !findPromptElement(this.root, "Answer Trade");
  }

  private closeDetail(): void {
    const close = Array.from(this.root.querySelectorAll<HTMLElement>('button, [role="button"]'))
      .filter((el) => !el.closest("#hexkit-overlay-host"))
      .find((el) => /^(close|back|cancel)$/i.test((el.textContent ?? "").trim()) ||
        /close/i.test(el.getAttribute("aria-label") ?? ""));
    close?.click();
  }

  private noticeUnparsed(stage = "offer"): void {
    hexkitLogThrottled("TRADE", `could not parse ${stage}; left open`, 15000);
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
