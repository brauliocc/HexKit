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
  blockedTradingState,
  type BlockedTradingState,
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

/**
 * Per-offer lifecycle state. Colonist's decline X toggles "blocked
 * trading with X" (Dec 21 live), so a decline click must happen at most
 * once per offer fingerprint — retry clicks un-block. When the offer
 * fingerprint changes, handled state resets so a new (e.g. affordable)
 * offer is never acted on from the previous offer's stale state (the
 * Gordon anomaly: affordable offer got blocked/unblocked + panel closed
 * after an unaffordable one). Decline-clicked fingerprints persist until
 * the offer lifecycle fully ends (no panel/prompt), guarding against
 * stale-row parse alternation re-clicking a toggle.
 */
export class OfferLifecycleTracker {
  private current: string | null = null;
  private readonly handled = new Set<string>();
  private readonly declineClicked = new Set<string>();

  observe(fingerprint: string): { isNewOffer: boolean; alreadyHandled: boolean } {
    const isNewOffer = this.current !== null && this.current !== fingerprint;
    if (isNewOffer) this.handled.clear();
    this.current = fingerprint;
    return { isNewOffer, alreadyHandled: this.handled.has(fingerprint) };
  }

  markHandled(fingerprint: string): void {
    this.handled.add(fingerprint);
  }

  /** True exactly once per fingerprint; records the click. */
  shouldClickDecline(fingerprint: string): boolean {
    if (this.declineClicked.has(fingerprint)) return false;
    this.declineClicked.add(fingerprint);
    return true;
  }

  declineClickCount(fingerprint: string): number {
    return this.declineClicked.has(fingerprint) ? 1 : 0;
  }

  get hasState(): boolean {
    return this.current !== null || this.handled.size > 0 || this.declineClicked.size > 0;
  }

  reset(): void {
    this.current = null;
    this.handled.clear();
    this.declineClicked.clear();
  }
}

export type DeclineVerification = "blocked-trading-log" | "panel-closed" | "prompt-gone" | null;

/**
 * A decline is verified by a new "blocked trading with X" log row — the
 * panel legitimately stays open while the offer is open to others, so
 * panel-close must not be required (that requirement caused retry clicks
 * toggling block/unblock live, Dec 21).
 */
export function declineVerificationSignal(
  before: BlockedTradingState,
  after: BlockedTradingState,
  panelOpen: boolean,
  promptOpen: boolean,
): DeclineVerification {
  if (after.lastBlocked === true && (after.count > before.count || before.lastBlocked !== true)) {
    return "blocked-trading-log";
  }
  if (!panelOpen) return "panel-closed";
  if (!promptOpen) return "prompt-gone";
  return null;
}

export class TradeObserver {
  private readonly lifecycle = new OfferLifecycleTracker();
  private readonly processedLegacy = new Set<string>();
  private observer: MutationObserver | null = null;
  private pollTimer: number | null = null;
  private readonly pollInterval = 500;
  private busy = false;
  private lastUnparsedNotice = 0;
  private statusFingerprint: string | null = null;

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
    this.lifecycle.reset();
    this.statusFingerprint = null;
    this.processedLegacy.clear();
  }

  private scan(): void {
    // Clear stale status synchronously: a new offer's panel must never sit
    // under the previous offer's "Trade parsed…" line while async parsing
    // sleeps (Dec 21 live). Cheap fingerprint from latest log row.
    const offerPresent = Boolean(findPromptElement(this.root, "Answer Trade")) || Boolean(findTradePanel(this.root));
    const latestRow = offerPresent ? findLatestTradeLogRow(this.root) : null;
    const latestDetail = latestRow ? parseWantsToGiveRow(latestRow) : null;
    if (latestDetail) {
      const fp = tradeOfferFingerprint(latestDetail.offerer ?? null, latestDetail.offered, latestDetail.requested);
      if (fp !== this.statusFingerprint) {
        this.statusFingerprint = fp;
        this.listener("Trade detected — evaluating offer…", false);
      }
    } else if (offerPresent && this.statusFingerprint !== null) {
      this.statusFingerprint = null;
      this.listener("Trade detected — evaluating offer…", false);
    }
    if (this.busy) return;
    // Legacy inline trade elements (speculative structure, kept for safety).
    for (const element of findTradeElements(this.root)) {
      const offer = parseTradeElement(element);
      if (!offer || this.processedLegacy.has(offer.id)) continue;
      const decision = evaluateTrade(offer);
      if (!decision.shouldReject) continue;
      const rejectButton = offer.rejectButton;
      if (!rejectButton || !rejectButton.isConnected) continue;
      this.processedLegacy.add(offer.id);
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
      if (this.lifecycle.hasState) {
        hexkitLog("TRADE", "no open offer; clearing handled-offer state");
        this.lifecycle.reset();
        this.statusFingerprint = null;
      }
      return;
    }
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
      const { isNewOffer, alreadyHandled } = this.lifecycle.observe(fingerprint);
      if (isNewOffer) {
        hexkitLog("TRADE", "offer changed; per-offer state reset", { fingerprint });
      }
      if (alreadyHandled) {
        hexkitLogThrottled("TRADE", `skipping already-handled offer ${fingerprint}`, 30000);
        return;
      }
      const have = Object.entries(detail.requested)
        .map(([r, q]) => `${r}:${inventory?.[r] ?? 0}/${q}`).join(" ");
      this.statusFingerprint = fingerprint;
      this.listener(`Trade parsed: gives ${fmt(detail.offered)} for ${fmt(detail.requested)}; you have ${have}.`, false);

      const decision = inventory
        ? evaluateTrade({
            id: fingerprint, incoming: true, requested: detail.requested,
            offered: detail.offered, inventory, confidence: "high", rejectButton: decline,
          })
        : { shouldReject: affordable === false, reason: "Requested resources unavailable (accept disabled)." };
      const { shouldReject, reason } = decision;
      hexkitLog("TRADE", `decision: ${shouldReject ? "REJECT" : "leave open"}`, { fingerprint, reason });

      // Revalidate immediately before acting: evaluation sleeps while
      // parsing, and the offer can change underneath us (Dec 21 Gordon
      // anomaly — a stale unaffordable decision clicked decline on the
      // next, affordable offer). Abort on a positively different offer;
      // the next scan handles the new one from clean state.
      const latestRow = findLatestTradeLogRow(this.root);
      const latest = latestRow ? parseWantsToGiveRow(latestRow) : null;
      if (latest) {
        const latestFingerprint = tradeOfferFingerprint(latest.offerer ?? null, latest.offered, latest.requested);
        if (latestFingerprint !== fingerprint) {
          hexkitLog("TRADE", "offer changed during evaluation; aborting stale decision", {
            evaluated: fingerprint, current: latestFingerprint,
          });
          return;
        }
      }

      if (!shouldReject) {
        // Affordable: leave the offer open for the player.
        this.lifecycle.markHandled(fingerprint);
        this.closeDetail();
        return;
      }
      if (!decline) {
        this.noticeUnparsed("decline button");
        return;
      }
      const offerer = detail.offerer ?? null;
      const before = blockedTradingState(this.root, offerer);
      if (before.lastBlocked === true) {
        // Already blocked (earlier decline/manual): clicking the X now
        // would UN-block. That is already a decline — do not click.
        hexkitLog("TRADE", "already blocked trading with offerer; not clicking toggle", {
          fingerprint, offerer, blockedState: before, clickCount: 0,
        });
        this.lifecycle.markHandled(fingerprint);
        this.listener(`Auto-declined (already blocked trading with ${offerer ?? "offerer"}).`, true);
        return;
      }
      if (!this.lifecycle.shouldClickDecline(fingerprint)) {
        hexkitLog("TRADE", "decline already clicked once for this offer; not re-clicking toggle", {
          fingerprint, clickCount: this.lifecycle.declineClickCount(fingerprint),
        });
        this.lifecycle.markHandled(fingerprint);
        return;
      }
      // Re-find decline at click time: panel re-renders replace the node,
      // and clicking a detached node silently does nothing.
      const freshDecline = findByTooltip(this.root, "Reject Trade") ??
        findDeclineButton(this.root) ?? findDeclineByGeometry(this.root) ?? decline;
      const signal = await this.clickDeclineOnce(freshDecline, offerer, before);
      // Handled either way: never click the toggle again for this offer.
      this.lifecycle.markHandled(fingerprint);
      hexkitLog("TRADE", `decline click count 1, verification: ${signal ?? "none"}`, { fingerprint, offerer });
      if (signal === "blocked-trading-log") {
        this.listener(
          `Auto-declined (blocked trading with ${offerer ?? "offerer"}) — panel stays open while the offer is open to others.`,
          true,
        );
      } else if (signal) {
        this.listener(reason, true);
      } else {
        this.listener(
          "Decline clicked once but no blocked-trading confirmation seen — not clicking again (the X toggles block/unblock); check the panel.",
          false,
        );
      }
    } finally {
      this.busy = false;
    }
  }

  /**
   * Click the decline X exactly ONCE and verify by the blocked-trading
   * log row (or panel/prompt disappearance). The X toggles block/unblock,
   * so the previous verify-by-panel-close loop — clicking control, then
   * child, then parent, up to 3 attempts — toggled blocked/unblocked
   * repeatedly live (Dec 21) while the panel legitimately stayed open.
   */
  private async clickDeclineOnce(
    decline: HTMLElement,
    offerer: string | null,
    before: BlockedTradingState,
  ): Promise<DeclineVerification> {
    const panel = findTradePanel(this.root);
    if (panel) {
      hexkitLog("TRADE", "panel action controls (left-to-right)", {
        panel: describeElement(panel),
        controls: findTradeActionControls(panel).map(describeElement),
      });
    }
    const target = decline.isConnected
      ? decline
      : findByTooltip(this.root, "Reject Trade") ??
        findDeclineButton(this.root) ?? findDeclineByGeometry(this.root);
    if (!target) {
      hexkitLog("TRADE", "decline control detached and not re-found; no click sent", { offerer });
      return null;
    }
    hexkitLog("TRADE", "decline click (single, toggle control)", {
      offerer, clickCount: 1, target: describeElement(target), blockedStateBefore: before,
    });
    dispatchClickSequence(target);
    for (let i = 0; i < 6; i++) {
      await sleep(400);
      const after = blockedTradingState(this.root, offerer);
      const signal = declineVerificationSignal(
        before,
        after,
        Boolean(findTradePanel(this.root)),
        Boolean(findPromptElement(this.root, "Answer Trade")),
      );
      if (signal) {
        hexkitLog("TRADE", `decline verified: ${signal}`, { offerer, blockedStateAfter: after });
        return signal;
      }
    }
    hexkitLog("TRADE", "decline not verified within 2.4s; not re-clicking toggle", {
      offerer, blockedStateAfter: blockedTradingState(this.root, offerer),
    });
    return null;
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
