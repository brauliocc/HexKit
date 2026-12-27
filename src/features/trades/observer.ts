import { evaluateTrade } from "./policy";
import { findPromptElement, clickPromptRevalidated } from "../../shared/prompt";
import { GenerationToken } from "../../shared/generation";
import { canonicalPlayerKey, getLocalPlayerName } from "../../shared/player-name";
import { hexkitLog, hexkitLogThrottled } from "../../shared/debug";
import { ScanCoalescer, hasExternalMutation } from "../../shared/coalesce";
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
  findTradeActionControls,
  describeElement,
  parseInventoryWithSource,
  parseTradeDetail,
  blockedTradingState,
  type BlockedTradingState,
} from "./parser";

export type TradeObserverListener = (message: string, rejected: boolean) => void;

/**
 * Stable identity of one offer: who + what. Pure, unit-tested.
 * The offerer is canonicalized so log-name / bot-prefix / avatar
 * variants of the same player ("botAsare" / "bot Asare" / "Asare")
 * share one fingerprint — a raw-string flip would clear handled state
 * and reset the declineClicked toggle guard, allowing a re-click that
 * un-blocks. Unknown offerer (unparseable log row / panel-only parse)
 * fingerprints as "offer:?:…".
 */
export function tradeOfferFingerprint(
  offerer: string | null,
  offered: ResourceMap,
  requested: ResourceMap,
): string {
  const fmt = (m: ResourceMap) =>
    Object.entries(m).sort(([a], [b]) => a.localeCompare(b)).map(([r, q]) => `${q}${r}`).join(",");
  const who = isKnownOfferer(offerer) ? canonicalPlayerKey(offerer) : "?";
  return `offer:${who}:${fmt(offered)}>${fmt(requested)}`;
}

/** An offerer we can attribute the decline toggle to. */
export function isKnownOfferer(offerer: string | null | undefined): offerer is string {
  return typeof offerer === "string" && offerer.trim() !== "" && offerer.trim() !== "?";
}

/** Fingerprint of an offer whose offerer could not be parsed. */
export function isUnknownOffererFingerprint(fingerprint: string): boolean {
  return fingerprint.startsWith("offer:?:");
}

/**
 * Per-offer lifecycle state. Colonist's decline X toggles "blocked
 * trading with X" (Dec 21 live), so decline clicks are capped: one
 * initial click, plus ONE retry only if an extended confirmation poll
 * saw no blocked signal at all (a registered click would have produced
 * one, so the retry is the first effective click — Dec 21 game7961 a
 * click intermittently had no effect). Total clicks per offer <= 2.
 * When the offer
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
  private readonly declineClicked = new Map<string, number>();

  observe(fingerprint: string): { isNewOffer: boolean; alreadyHandled: boolean } {
    const isNewOffer = this.current !== null && this.current !== fingerprint;
    if (isNewOffer) this.handled.clear();
    this.current = fingerprint;
    return { isNewOffer, alreadyHandled: this.handled.has(fingerprint) };
  }

  markHandled(fingerprint: string): void {
    this.handled.add(fingerprint);
  }

  /**
   * True exactly once per fingerprint (the initial click); records it.
   * Unknown-offerer offers are NEVER declined (fail closed): without an
   * offerer we cannot check the already-blocked log state, so a click
   * could toggle an existing block OFF, and a retry would do the same.
   * Leaving the offer open for the player is the safe failure.
   */
  shouldClickDecline(fingerprint: string): boolean {
    if (isUnknownOffererFingerprint(fingerprint)) return false;
    if (this.declineClicked.has(fingerprint)) return false;
    this.declineClicked.set(fingerprint, 1);
    return true;
  }

  /**
   * The single permitted retry: only after exactly one click AND no
   * confirmation signal of any kind. A confirmation (blocked log row /
   * DOM blocked state / panel or prompt gone) means the first click
   * registered, so retrying would toggle block OFF — never retry then.
   * Caps total clicks per offer at 2.
   */
  shouldRetryDecline(fingerprint: string, signal: DeclineVerification): boolean {
    if (isUnknownOffererFingerprint(fingerprint)) return false;
    if (signal !== null) return false;
    if (this.declineClicked.get(fingerprint) !== 1) return false;
    this.declineClicked.set(fingerprint, 2);
    return true;
  }

  declineClickCount(fingerprint: string): number {
    return this.declineClicked.get(fingerprint) ?? 0;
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

export type DeclineVerification = "blocked-trading-log" | "dom-blocked-state" | "panel-closed" | "prompt-gone" | null;

export interface DeclineRevalidation {
  action: "click" | "abort";
  reason: string;
}

/**
 * Click-time revalidation of a decline decision (Dec 21 plan3786: an
 * apparently affordable offer — Ithnan wants Brick for Grain, grain 1 in
 * hand — was auto-blocked). The parse-time decision can go stale:
 * inventory gained/spent during parse sleeps, a transient badge read of
 * 0 during production re-render, or the offer changing underneath.
 * Immediately before clicking, re-read offer + inventory + accept state
 * and abort if anything now says affordable or a different offer.
 * Accept-button bright (affordable) overrides an inventory read that
 * says unaffordable — conflicting signals never click a block toggle.
 */
export function revalidateDeclineDecision(input: {
  fingerprint: string;
  currentFingerprint: string | null;
  offered: ResourceMap;
  requested: ResourceMap;
  inventory: ResourceMap | null;
  acceptAffordable: boolean | null;
}): DeclineRevalidation {
  if (input.currentFingerprint !== null && input.currentFingerprint !== input.fingerprint) {
    return { action: "abort", reason: "offer-changed" };
  }
  if (input.acceptAffordable === true) {
    return { action: "abort", reason: "accept-button-affordable" };
  }
  if (input.inventory) {
    const now = evaluateTrade({
      id: input.fingerprint, incoming: true, requested: input.requested,
      offered: input.offered, inventory: input.inventory, confidence: "high",
      rejectButton: null,
    });
    if (!now.shouldReject) return { action: "abort", reason: "now-affordable" };
  } else if (input.acceptAffordable !== false) {
    return { action: "abort", reason: "affordability-unknown" };
  }
  return { action: "click", reason: "still-unaffordable" };
}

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
  private readonly generation = new GenerationToken();
  private running = false;
  private observer: MutationObserver | null = null;
  private pollTimer: number | null = null;
  private readonly pollInterval = 500;
  private busy = false;
  // Mutation scans coalesce at 150ms with a 250ms max-wait cap, so trade
  // prompt detection latency stays <=250ms even under DOM churn. The 500ms
  // poll remains as the full-sweep backstop.
  private readonly scanCoalescer = new ScanCoalescer(() => this.scan(), 150, 250);
  private lastUnparsedNotice = 0;
  private statusFingerprint: string | null = null;
  private evaluatingNoticeShown = false;
  private lastEvaluationLogKey: string | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly listener: TradeObserverListener,
  ) {}

  start(): void {
    if (this.running) return; // idempotent: no duplicate observer/polling
    this.generation.invalidate(); // attempts from a previous run are stale
    this.running = true;
    hexkitLog("TRADE", "auto-reject observer started");
    this.scan(true);
    this.observer = new MutationObserver((mutations) => {
      if (hasExternalMutation(mutations)) this.scanCoalescer.schedule();
    });
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true });
    this.pollTimer = window.setInterval(() => this.scan(true), this.pollInterval);
  }

  stop(): void {
    // Cancel any in-flight handleAnswerTrade/clickDecline (parse sleeps,
    // revalidation sleeps, confirmation poll): pending decline clicks
    // must not fire after auto-reject is disabled.
    this.generation.invalidate();
    this.running = false;
    this.scanCoalescer.cancel();
    this.observer?.disconnect();
    this.observer = null;
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.lifecycle.reset();
    this.statusFingerprint = null;
    this.evaluatingNoticeShown = false;
  }

  private scan(fullSweep = false): void {
    if (!this.running) return;
    const generation = this.generation.capture();
    // Clear stale status synchronously: a new offer's panel must never sit
    // under the previous offer's "Trade parsed…" line while async parsing
    // sleeps (Dec 21 live). Cheap fingerprint from latest log row.
    // Cheap gate: findTradePanel sweeps every div/section with geometry
    // reads, so mutation scans only pay for it when a prompt is present or
    // an offer is already known open; the poll does the full sweep.
    const prompt = findPromptElement(this.root, "Answer Trade");
    const offerKnown = this.lifecycle.hasState || this.statusFingerprint !== null || this.evaluatingNoticeShown;
    const panel = (fullSweep || prompt || offerKnown) ? findTradePanel(this.root) : null;
    const offerPresent = Boolean(prompt) || Boolean(panel);
    const latestRow = offerPresent ? findLatestTradeLogRow(this.root) : null;
    const latestDetail = latestRow ? parseWantsToGiveRow(latestRow) : null;
    if (latestDetail) {
      const fp = tradeOfferFingerprint(latestDetail.offerer ?? null, latestDetail.offered, latestDetail.requested);
      if (fp !== this.statusFingerprint) {
        this.statusFingerprint = fp;
        this.listener("Trade detected — evaluating offer…", false);
      }
    } else if (offerPresent && (this.statusFingerprint !== null || !this.evaluatingNoticeShown)) {
      // Offer present but log row not parseable yet: show evaluating
      // instead of leaving a bare "Answer Trade" header status.
      this.statusFingerprint = null;
      this.evaluatingNoticeShown = true;
      this.listener("Trade detected — evaluating offer…", false);
    } else if (!offerPresent && (this.statusFingerprint !== null || this.evaluatingNoticeShown)) {
      this.evaluatingNoticeShown = false;
      // Offer closed (answered/expired/turn moved on, e.g. Roll Dice
      // prompt at own turn start): status must never describe a closed
      // offer (Dec 21 game7961 lagged once at turn start).
      this.statusFingerprint = null;
      hexkitLog("TRADE", "offer gone; clearing trade status");
      this.listener("Tracking dice rolls in this game.", false);
    }
    if (this.busy) return;

    // Real Colonist flow: "Answer Trade" prompt-bar control; trade panel
    // auto-opens top-center with unnamed X/check icon controls.
    const answerButtons = prompt ? [prompt] : (fullSweep || panel) ? findAnswerTradeButtons(this.root) : [];
    if (answerButtons.length === 0 && !panel) {
      // Offer lifecycle ended (answered/expired/withdrawn). Clear handled
      // state so an identical later offer is handled again — previously a
      // fingerprint stayed processed forever and repeat offers were
      // silently skipped ("only sometimes works").
      if (this.lifecycle.hasState) {
        hexkitLog("TRADE", "no open offer; clearing handled-offer state");
        this.lifecycle.reset();
        this.statusFingerprint = null;
        this.lastEvaluationLogKey = null;
      }
      return;
    }
    for (const button of answerButtons) {
      void this.handleAnswerTrade(button, generation);
      return;
    }
    // Panel open but prompt gone (already clicked): still handle it.
    void this.handleAnswerTrade(null, generation);
  }

  private async handleAnswerTrade(button: HTMLElement | null, generation: number): Promise<void> {
    const isCurrent = () => this.running && this.generation.isCurrent(generation);
    this.busy = true;
    try {
      if (!isCurrent()) return;
      // Panel may already be open; only click Answer Trade if no panel yet.
      if (!findTradePanel(this.root) && button) {
        hexkitLog("TRADE", "Answer Trade prompt seen; opening panel");
        await clickPromptRevalidated(this.root, "Answer Trade", { shouldContinue: isCurrent });
        if (!isCurrent()) return;
        await sleep(700);
        if (!isCurrent()) return;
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
        if (!isCurrent()) return;
      }
      if (!isCurrent()) return;
      const inventoryReading = parseInventoryWithSource(document);
      const inventory = inventoryReading?.inventory ?? null;
      const acceptEl = findByTooltip(this.root, "Accept Trade") ?? findAcceptButton(this.root);
      const affordable = isAcceptAffordable(acceptEl);
      const fmt = (m: Record<string, number>) =>
        Object.entries(m).map(([r, q]) => `${q} ${r}`).join(", ") || "nothing";
      // Log evaluation once per offer/decision change, not per scan —
      // a handled offer left open re-evaluated dozens of times in
      // Braulio's pasted debug log (Dec 21 human game).
      const evaluationKey = detail
        ? `${tradeOfferFingerprint(detail.offerer ?? null, detail.offered, detail.requested)}|${JSON.stringify(inventory)}|${affordable}`
        : "unparsed";
      if (evaluationKey !== this.lastEvaluationLogKey) {
        this.lastEvaluationLogKey = evaluationKey;
        hexkitLog("TRADE", "offer evaluation", {
          offerer: detail?.offerer ?? null,
          offered: detail?.offered ?? null,
          requested: detail?.requested ?? null,
          inventory,
          inventorySource: inventoryReading?.source ?? null,
          acceptAffordable: affordable,
          declineFound: Boolean(decline),
        });
      }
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
      this.evaluatingNoticeShown = false;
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
        // Affordable: leave the offer (and panel) open for the player.
        // No close click: the old unscoped close/back/cancel search
        // could click an unrelated dialog's control.
        this.lifecycle.markHandled(fingerprint);
        return;
      }
      if (!isKnownOfferer(detail.offerer)) {
        // Unknown offerer: never decline (fail closed). Without an
        // offerer we cannot check already-blocked state, so the X click
        // could toggle an existing block OFF — and a retry likewise.
        // Marking this "?" fingerprint handled is safe: once the log
        // row parses with a name, the fingerprint changes, handled
        // state resets, and the offer is evaluated again.
        hexkitLog("TRADE", "unknown offerer; leaving offer open, not auto-declining", { fingerprint });
        this.lifecycle.markHandled(fingerprint);
        this.listener(
          `Trade parsed: gives ${fmt(detail.offered)} for ${fmt(detail.requested)}; you have ${have}. Left open — couldn't identify the offerer, so HexKit won't auto-decline.`,
          false,
        );
        return;
      }
      if (!decline) {
        this.noticeUnparsed("decline button");
        return;
      }
      // Click-time revalidation, two consistent unaffordable reads
      // ~400ms apart (plan3786 false block): re-read offer fingerprint,
      // inventory and accept state immediately before clicking. A
      // transient badge read of 0 during production re-render, grain
      // gained since parse, or an offer change all abort the click.
      hexkitLog("TRADE", "decline decision at parse time", {
        fingerprint, inventory, acceptAffordable: affordable, requested: detail.requested,
      });
      for (let read = 1; read <= 2; read++) {
        if (read === 2) {
          await sleep(400);
          if (!isCurrent()) return;
        }
        const rowNow = findLatestTradeLogRow(this.root);
        const latestNow = rowNow ? parseWantsToGiveRow(rowNow) : null;
        const invNow = parseInventoryWithSource(document);
        const acceptNow = isAcceptAffordable(
          findByTooltip(this.root, "Accept Trade") ?? findAcceptButton(this.root));
        const check = revalidateDeclineDecision({
          fingerprint,
          currentFingerprint: latestNow
            ? tradeOfferFingerprint(latestNow.offerer ?? null, latestNow.offered, latestNow.requested)
            : null,
          offered: detail.offered, requested: detail.requested,
          inventory: invNow?.inventory ?? null, acceptAffordable: acceptNow,
        });
        hexkitLog("TRADE", `decline revalidation read ${read}/2: ${check.action} (${check.reason})`, {
          fingerprint, inventory: invNow?.inventory ?? null,
          inventorySource: invNow?.source ?? null, acceptAffordable: acceptNow,
        });
        if (check.action === "abort") {
          if (check.reason !== "offer-changed") {
            // Same offer, now affordable/unknown: leave open, handled.
            this.lifecycle.markHandled(fingerprint);
            const haveNow = Object.entries(detail.requested)
              .map(([r, q]) => `${r}:${invNow?.inventory?.[r] ?? 0}/${q}`).join(" ");
            this.listener(
              `Trade parsed: gives ${fmt(detail.offered)} for ${fmt(detail.requested)}; you have ${haveNow}. Left open.`,
              false,
            );
          }
          return;
        }
      }
      if (!isCurrent()) return;
      const offerer = detail.offerer;
      const before = blockedTradingState(this.root, offerer, getLocalPlayerName());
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
      if (!isCurrent()) return;
      const { signal, clicks } = await this.clickDecline(
        freshDecline, offerer, before, fingerprint, detail, generation);
      if (!isCurrent()) return;
      this.lifecycle.markHandled(fingerprint);
      hexkitLog("TRADE", `decline clicks ${clicks}, verification: ${signal ?? "none"}`, { fingerprint, offerer });
      if (signal === "blocked-trading-log" || signal === "dom-blocked-state") {
        this.listener(
          `Auto-declined (blocked trading with ${offerer ?? "offerer"}) — panel stays open while the offer is open to others.`,
          true,
        );
      } else if (signal) {
        this.listener(reason, true);
      } else {
        this.listener(
          `Decline clicked ${clicks === 2 ? "twice (one retry after no confirmation)" : "once"} but no blocked-trading confirmation seen — not clicking again (the X toggles block/unblock); check the panel.`,
          false,
        );
      }
    } finally {
      this.busy = false;
    }
  }

  /**
   * Click the decline X and verify by the blocked-trading log row, DOM
   * blocked state, or panel/prompt disappearance. The X toggles
   * block/unblock, so clicks are capped at 2 per offer: the initial
   * pointer-sequence click, and — only if an extended poll (~3.2s) sees
   * NO confirmation signal at all, meaning the click never registered
   * (Dec 21 game7961 intermittent no-effect click) — one retry with a
   * different method (plain click on the element at the control's
   * center point). Any blocked signal during the wait aborts the retry:
   * retrying a registered click would un-block.
   */
  private async clickDecline(
    decline: HTMLElement,
    offerer: string,
    before: BlockedTradingState,
    fingerprint: string,
    detail: { offered: ResourceMap; requested: ResourceMap },
    generation: number,
  ): Promise<{ signal: DeclineVerification; clicks: number }> {
    const isCurrent = () => this.running && this.generation.isCurrent(generation);
    // Defense in depth: unknown offerer never declines, even if a
    // future caller bypasses the handleAnswerTrade gate.
    if (!isKnownOfferer(offerer) || isUnknownOffererFingerprint(fingerprint)) {
      hexkitLog("TRADE", "unknown offerer; decline click refused", { fingerprint });
      return { signal: null, clicks: 0 };
    }
    if (!isCurrent()) return { signal: null, clicks: 0 };
    const panel = findTradePanel(this.root);
    if (panel) {
      hexkitLog("TRADE", "panel action controls (left-to-right)", {
        panel: describeElement(panel),
        controls: findTradeActionControls(panel).map(describeElement),
      });
    }
    const findDecline = () => findByTooltip(this.root, "Reject Trade") ??
      findDeclineButton(this.root) ?? findDeclineByGeometry(this.root);
    const target = decline.isConnected ? decline : findDecline();
    if (!target) {
      hexkitLog("TRADE", "decline control detached and not re-found; no click sent", { offerer });
      return { signal: null, clicks: 0 };
    }
    const pressedBefore = target.getAttribute("aria-pressed");
    hexkitLog("TRADE", "decline click attempt 1 (pointer sequence)", {
      offerer, clickCount: 1, method: "pointer-sequence",
      target: describeElement(target), rect: rectOf(target), blockedStateBefore: before,
    });
    if (!isCurrent()) return { signal: null, clicks: 0 };
    dispatchClickSequence(target);
    let signal = await this.pollDeclineConfirmation(offerer, before, pressedBefore, generation);
    if (signal) return { signal, clicks: 1 };
    // Disabled during confirmation poll: no retry click.
    if (!isCurrent()) return { signal: null, clicks: 1 };

    // No confirmation after extended poll: first click did not register.
    // Abort retry if the offer changed underneath us or panel is gone
    // (poll would have signalled panel-closed/prompt-gone, but re-check
    // the fingerprint so a retry never lands on a different offer).
    const latestRow = findLatestTradeLogRow(this.root);
    const latest = latestRow ? parseWantsToGiveRow(latestRow) : null;
    const latestFingerprint = latest
      ? tradeOfferFingerprint(latest.offerer ?? null, latest.offered, latest.requested)
      : null;
    // Retry also revalidates affordability: resources gained during the
    // ~3.2s confirmation poll must not be blocked (plan3786).
    const invRetry = parseInventoryWithSource(document);
    const acceptRetry = isAcceptAffordable(
      findByTooltip(this.root, "Accept Trade") ?? findAcceptButton(this.root));
    const retryCheck = revalidateDeclineDecision({
      fingerprint, currentFingerprint: latestFingerprint,
      offered: detail.offered, requested: detail.requested,
      inventory: invRetry?.inventory ?? null, acceptAffordable: acceptRetry,
    });
    hexkitLog("TRADE", `decline retry revalidation: ${retryCheck.action} (${retryCheck.reason})`, {
      fingerprint, inventory: invRetry?.inventory ?? null, acceptAffordable: acceptRetry,
    });
    if (retryCheck.action === "abort") return { signal: null, clicks: 1 };
    if (!isCurrent()) return { signal: null, clicks: 1 };
    if (!this.lifecycle.shouldRetryDecline(fingerprint, signal)) {
      hexkitLog("TRADE", "decline retry not permitted (cap/signal); stopping", { offerer });
      return { signal: null, clicks: this.lifecycle.declineClickCount(fingerprint) };
    }
    const retryBase = findDecline() ?? target;
    const rect = retryBase.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const atPoint = document.elementFromPoint(cx, cy);
    const retryTarget = (atPoint instanceof HTMLElement && retryBase.contains(atPoint))
      ? atPoint
      : largestChild(retryBase) ?? retryBase;
    hexkitLog("TRADE", "decline click attempt 2 (retry, plain click at center)", {
      offerer, clickCount: 2, method: "plain-click-center-element",
      target: describeElement(retryTarget), rect: rectOf(retryTarget),
      blockedStateBefore: blockedTradingState(this.root, offerer, getLocalPlayerName()),
    });
    if (!isCurrent()) return { signal: null, clicks: 1 };
    retryTarget.click();
    signal = await this.pollDeclineConfirmation(offerer, before, pressedBefore, generation);
    if (!signal) {
      hexkitLog("TRADE", "decline not verified after retry; no further clicks (cap 2)", {
        offerer, blockedStateAfter: blockedTradingState(this.root, offerer, getLocalPlayerName()),
      });
    }
    return { signal, clicks: 2 };
  }

  /** Extended confirmation poll (~3.2s): blocked log row, DOM blocked
   * state (aria-pressed flipping true on the decline control), or
   * panel/prompt disappearance. */
  private async pollDeclineConfirmation(
    offerer: string,
    before: BlockedTradingState,
    pressedBefore: string | null,
    generation: number,
  ): Promise<DeclineVerification> {
    for (let i = 0; i < 8; i++) {
      await sleep(400);
      if (!this.running || !this.generation.isCurrent(generation)) return null;
      const after = blockedTradingState(this.root, offerer, getLocalPlayerName());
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
      const declineNow = findByTooltip(this.root, "Reject Trade") ??
        findDeclineButton(this.root) ?? findDeclineByGeometry(this.root);
      if (declineNow && pressedBefore !== "true" &&
          declineNow.getAttribute("aria-pressed") === "true") {
        hexkitLog("TRADE", "decline verified: dom-blocked-state", {
          offerer, target: describeElement(declineNow),
        });
        return "dom-blocked-state";
      }
    }
    return null;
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

function rectOf(el: HTMLElement): { x: number; y: number; w: number; h: number } {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
}

function largestChild(el: HTMLElement): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestArea = 0;
  for (const child of Array.from(el.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const r = child.getBoundingClientRect();
    const area = r.width * r.height;
    if (area > bestArea) { bestArea = area; best = child; }
  }
  return best;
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
