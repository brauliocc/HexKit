declare const __HEXKIT_BUILD__: string;
import type { DiceStats, DiceStatus, PlayerLuck } from "../../features/dice/types";
import { deviationRatio } from "../../features/dice/statistics";
import type { PlayerRobberStats } from "../../features/robber/parser";
import type { TurnTimerStats } from "../../features/turn-timer/types";
import { formatDuration, formatDurationPrecise } from "../../features/turn-timer/statistics";
import type { Settings } from "../../shared/settings";
import { canonicalPlayerKey, displayPlayerName, isPseudoPlayerName } from "../../shared/player-name";
import { ScanCoalescer, hasExternalMutation } from "../../shared/coalesce";

export type SettingsPatchHandler = (patch: Partial<Settings>) => void | Promise<void>;
export type OverlayActionHandler = () => void;
export type DiceViewMode = "table" | "bars" | "numbers" | "bell";

const DICE_VIEW_MODES: DiceViewMode[] = ["table", "bars", "numbers", "bell"];

const COLONIST_CHAT_SELECTORS = {
  container: ['[class*="chatContainer"]', '[class*="ChatContainer"]', '[class*="chat-container"]', '[data-testid*="chat"]'],
  virtualContainer: ['[class*="virtualContainer"]', '[class*="VirtualContainer"]'],
  virtualScroller: ['[class*="virtualScroller"]', '[class*="VirtualScroller"]', '[class*="virtual-scroller"]', '[data-testid*="scroller"]'],
  chatBottomContainer: ['[class*="chatBottomContainer"]', '[class*="ChatBottomContainer"]', '[class*="chat-bottom"]', '[data-testid*="chat-form"]'],
  minimizeButton: ['[class*="chatMinimizeButton"]', '[class*="ChatMinimizeButton"]', '[class*="chat-minimize"]'],
  // Fullscreen button in Colonist is an <img> inside a clickable wrapper - target the wrapper
  fullscreenButton: [
    '[class*="fullScreenButton"]',
    '[class*="FullScreenButton"]',
    '[class*="fullscreen-button"]',
    '[data-testid*="fullscreen"]',
    'img[class*="fullScreenButton"]',
    'img[class*="FullScreenButton"]'
  ],
  maximizedClass: "maximized",
} as const;

const FEATURE_LABELS: Array<{ key: keyof Settings; label: string; description: string }> = [
  { key: "diceTrackingEnabled", label: "Dice statistics", description: "Track visible game rolls and compare them with the 2d6 distribution." },
  { key: "playerLuckEnabled", label: "Player luck", description: "Show current player roll stats during game and final summary at game end." },
  { key: "fullscreenEnabled", label: "Fullscreen control", description: "Show a browser fullscreen control inside the page." },
  { key: "overrideFullscreenButton", label: "Override fullscreen button", description: "Replace Colonist's fullscreen button and F key with browser native fullscreen (bypasses member popup)." },
  { key: "autoRejectTrades", label: "Auto-reject trades", description: "Reject incoming trades only when the requested resources are unavailable." },
  { key: "autoRollDice", label: "Auto-roll dice", description: "Automatically roll the dice when it is your turn. Disabled by default." },
  { key: "compactMode", label: "Compact panel", description: "Use a smaller in-page panel footprint." },
  { key: "showObservedCounts", label: "Show observed counts", description: "Show how many times each sum has appeared across tracked rolls." },
  { key: "showExpectedCounts", label: "Show expected counts", description: "Show the expected number of appearances for the current roll total." },
  { key: "showDeviation", label: "Show deviation indicators", description: "Show above-normal, average, or below-normal status and the difference." },
  { key: "turnTimerEnabled", label: "Turn timer", description: "Track how long each player takes per turn." },
  { key: "robberTrackingEnabled", label: "Robber tracker", description: "Track steals, robber blocks and resources missed (from game log)." },
  { key: "debugLogsEnabled", label: "Debug console logs", description: "Log [HexKit] diagnostics to the browser console. On by default while live tracking is being verified; turn off to silence." },
];

export class HexKitOverlay {
  private readonly host: HTMLDivElement;
  private readonly shadow: ShadowRoot;
  private readonly root: HTMLDivElement;
  private readonly panel: HTMLDivElement;
  private readonly panelHeader: HTMLDivElement;
  private readonly status: HTMLParagraphElement;
  private readonly diceCount: HTMLElement;
  private readonly diceViewButton: HTMLButtonElement;
  private readonly diceView: HTMLDivElement;
  private readonly diceExplanation: HTMLParagraphElement;
  private readonly diceLegend: HTMLSpanElement;
  private readonly currentLuckContainer: HTMLDivElement;
  private readonly turnTimerCard: HTMLDivElement;
  private readonly turnTimerTable: HTMLTableSectionElement;
  private readonly currentTurnDisplay: HTMLDivElement;
  private readonly fullscreenButton: HTMLButtonElement;
  private readonly toggleButton: HTMLButtonElement;
  private readonly settingsButton: HTMLButtonElement;
  private readonly minimizeButton: HTMLButtonElement;
  private readonly resetPositionButton: HTMLButtonElement;
  private readonly featureInputs = new Map<keyof Settings, HTMLInputElement>();
  private latestStats: DiceStats | null = null;
  // Latest data per tab, rendered lazily: updates for inactive/hidden/
  // minimized tabs only store + mark dirty; selectTab renders on show.
  private latestLuck: { players: PlayerLuck[]; finalized: boolean } | null = null;
  private latestTurnStats: TurnTimerStats | null = null;
  private latestRobber: PlayerRobberStats[] | null = null;
  private readonly dirtyTabs = new Set<string>();
  private diceViewMode: DiceViewMode = "table";
  private expanded = false;
  private colonistFullscreenObserver: MutationObserver | null = null;
  private colonistFullscreenButton: HTMLElement | null = null;
  private colonistFullscreenHandler: ((e: MouseEvent) => void) | null = null;
  private readonly overrideCoalescer = new ScanCoalescer(() => this.bindColonistFullscreenButton(), 200, 1000);
  // Drag state
  private isDragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private panelStartX = 0;
  private panelStartY = 0;

  constructor(
    private settings: Settings,
    private readonly onSettingsPatch: SettingsPatchHandler,
    private readonly onReset: OverlayActionHandler = () => undefined,
    private readonly onFinalize: OverlayActionHandler = () => undefined,
    private readonly onFullscreen: OverlayActionHandler = () => undefined,
  ) {
    this.host = document.createElement("div");
    this.host.id = "hexkit-overlay-host";
    this.host.setAttribute("aria-label", "HexKit for Colonist");
    this.shadow = this.host.attachShadow({ mode: "open" });
    this.shadow.innerHTML = this.template();

    this.root = this.shadow.querySelector<HTMLDivElement>(".root")!;
    this.panel = this.shadow.querySelector<HTMLDivElement>(".panel")!;
    this.panelHeader = this.shadow.querySelector<HTMLDivElement>(".panel-header")!;
    this.status = this.shadow.querySelector<HTMLParagraphElement>(".status")!;
    this.diceCount = this.shadow.querySelector<HTMLElement>(".dice-count")!;
    this.diceViewButton = this.shadow.querySelector<HTMLButtonElement>(".dice-view-button")!;
    this.diceView = this.shadow.querySelector<HTMLDivElement>(".dice-view")!;
    this.diceExplanation = this.shadow.querySelector<HTMLParagraphElement>(".dice-explanation")!;
    this.diceLegend = this.shadow.querySelector<HTMLSpanElement>(".dice-legend")!;
    this.currentLuckContainer = this.shadow.querySelector<HTMLDivElement>(".current-luck-container")!;
    this.turnTimerCard = this.shadow.querySelector<HTMLDivElement>(".turn-timer-card")!;
    this.turnTimerTable = this.shadow.querySelector<HTMLTableSectionElement>(".turn-timer-table-body")!;
    this.currentTurnDisplay = this.shadow.querySelector<HTMLDivElement>(".current-turn-display")!;
    this.fullscreenButton = this.shadow.querySelector<HTMLButtonElement>(".fullscreen-button")!;
    this.toggleButton = this.shadow.querySelector<HTMLButtonElement>(".toggle-button")!;
    this.settingsButton = this.shadow.querySelector<HTMLButtonElement>(".settings-button")!;
    this.minimizeButton = this.shadow.querySelector<HTMLButtonElement>(".minimize-button")!;
    this.resetPositionButton = this.shadow.querySelector<HTMLButtonElement>(".reset-position-button")!;

    this.shadow.querySelectorAll<HTMLInputElement>("input[data-setting]").forEach((input) => {
      const key = input.dataset.setting as keyof Settings;
      this.featureInputs.set(key, input);
      input.addEventListener("change", () => {
        void this.onSettingsPatch({ [key]: input.checked });
      });
    });

    this.toggleButton.addEventListener("click", () => this.toggleExpanded());
    this.settingsButton.addEventListener("click", () => {
      if (this.currentTab === "settings" && !this.panel.classList.contains("minimized") && this.expanded) {
        void this.onSettingsPatch({ panelMinimized: true });
        return;
      }
      // Force open even when minimized: clear minimized state + persist.
      this.expanded = true;
      this.panel.hidden = false;
      this.panel.classList.remove("minimized");
      this.selectTab("settings", false);
      void this.onSettingsPatch({ panelMinimized: false, panelTab: "settings" });
    });
    this.shadow.querySelector<HTMLButtonElement>(".reset-button")!.addEventListener("click", () => this.onReset());
    this.shadow.querySelector<HTMLButtonElement>(".finalize-button")!.addEventListener("click", () => this.onFinalize());
    this.fullscreenButton.addEventListener("click", () => this.onFullscreen());
    this.diceViewButton.addEventListener("click", () => this.cycleDiceView());
    this.minimizeButton.addEventListener("click", () => this.toggleMinimized());
    this.resetPositionButton.addEventListener("click", () => this.resetPosition());

    // Drag event listeners on panel header
    this.panelHeader.addEventListener("mousedown", this.onDragStart.bind(this));
    document.addEventListener("mousemove", this.onDragMove.bind(this));
    document.addEventListener("mouseup", this.onDragEnd.bind(this));

    this.setupTabs();
    this.update(settings);
  }

  private tabCards = new Map<string, HTMLElement[]>();
  private knownPlayers = new Set<string>();
  private currentTab = "dice";
  private tabButtons = new Map<string, HTMLButtonElement>();

  private setupTabs(): void {
    const summary = this.shadow.querySelector(".summary-card");
    const bar = document.createElement("div");
    bar.className = "tab-bar";
    bar.setAttribute("role", "tablist");
    const defs: Array<[string, string, string[]]> = [
      ["dice", "Dice", [".dice-card"]],
      ["players", "Players", [".current-luck-container"]],
      ["timer", "Timer", [".turn-timer-card"]],
      ["robber", "Robber", [".robber-card"]],
      ["settings", "Settings", [".settings-panel"]],
    ];
    for (const [key, label, selectors] of defs) {
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "tab-button"; btn.textContent = label;
      btn.setAttribute("role", "tab"); btn.dataset.tab = key;
      btn.addEventListener("click", () => this.selectTab(key, true));
      btn.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const keys = defs.map((d) => d[0]).filter((k) => !this.tabButtons.get(k)?.hidden);
        const next = keys[(keys.indexOf(key) + (e.key === "ArrowRight" ? 1 : keys.length - 1)) % keys.length];
        this.selectTab(next, true); this.tabButtons.get(next)?.focus();
      });
      bar.append(btn);
      this.tabButtons.set(key, btn);
      this.tabCards.set(key, selectors.map((sel) => this.shadow.querySelector<HTMLElement>(sel)).filter((el): el is HTMLElement => Boolean(el)));
    }
    summary?.after(bar);
  }

  private selectTab(tab: string, persist: boolean): void {
    const enabled: Record<string, boolean> = {
      dice: this.settings.diceTrackingEnabled,
      players: this.settings.playerLuckEnabled,
      timer: this.settings.turnTimerEnabled,
      robber: this.settings.robberTrackingEnabled,
      settings: true,
    };
    if (!enabled[tab]) tab = "settings";
    const tabChanged = tab !== this.currentTab;
    this.currentTab = tab;
    for (const [key, cards] of this.tabCards) {
      const active = key === tab;
      for (const card of cards) card.hidden = !active || !enabled[key];
      const btn = this.tabButtons.get(key);
      if (btn) { btn.hidden = !enabled[key]; btn.setAttribute("aria-selected", String(active)); btn.classList.toggle("tab-active", active); }
    }
    this.settingsButton.setAttribute("aria-expanded", String(tab === "settings"));
    // Only reset scroll on an actual tab change: update() re-selects the
    // current tab on every settings patch and must not yank the panel
    // back to the top while the user is reading it.
    if (tabChanged) this.panel.scrollTop = 0;
    if (this.dirtyTabs.has(tab) && this.isPanelVisible()) {
      this.dirtyTabs.delete(tab);
      this.renderTab(tab);
    }
    if (persist && this.settings.panelTab !== tab) void this.onSettingsPatch({ panelTab: tab });
  }

  private isPanelVisible(): boolean {
    return this.expanded && !this.panel.hidden && !this.settings.panelMinimized && this.settings.panelEnabled;
  }

  private canRender(tab: string): boolean {
    return this.currentTab === tab && this.isPanelVisible();
  }

  private renderTab(tab: string): void {
    if (tab === "dice" && this.latestStats) this.renderDiceStats(this.latestStats);
    else if (tab === "players" && this.latestLuck) this.renderPlayerLuck(this.latestLuck.players, this.latestLuck.finalized);
    else if (tab === "timer" && this.latestTurnStats) this.renderTurnTimerStats(this.latestTurnStats);
    else if (tab === "robber" && this.latestRobber) this.renderRobberStats(this.latestRobber);
  }

  /** Render the current tab if it accumulated updates while hidden. */
  private renderCurrentTabIfDirty(): void {
    if (this.dirtyTabs.has(this.currentTab) && this.isPanelVisible()) {
      this.dirtyTabs.delete(this.currentTab);
      this.renderTab(this.currentTab);
    }
  }

  mount(): void {
    if (!this.host.isConnected) {
      document.documentElement.append(this.host);
    }
    // Apply saved position
    this.applySavedPosition();
    // Apply minimized state
    this.applyMinimizedState();
    this.refreshTheme();
    this.maybeOverrideColonistFullscreen();
  }

  private applySavedPosition(): void {
    const { panelX, panelY } = this.settings;
    if (panelX >= 0 && panelY >= 0) {
      const maxX = Math.max(0, window.innerWidth - 320);
      const maxY = Math.max(0, window.innerHeight - 120);
      this.panel.style.left = `${Math.min(panelX, maxX)}px`;
      this.panel.style.top = `${Math.min(panelY, maxY)}px`;
      this.panel.style.right = "auto";
      this.panel.style.bottom = "auto";
      this.panel.style.position = "fixed";
    }
  }

  private applyMinimizedState(): void {
    const { panelMinimized } = this.settings;
    this.panel.classList.toggle("minimized", panelMinimized);
    this.minimizeButton.setAttribute("aria-expanded", String(!panelMinimized));
    this.minimizeButton.textContent = panelMinimized ? "□" : "—";
    this.minimizeButton.title = panelMinimized ? "Expand panel" : "Minimize panel";
    if (!panelMinimized) this.renderCurrentTabIfDirty();
  }

  private toggleMinimized(): void {
    const newMinimized = !this.settings.panelMinimized;
    void this.onSettingsPatch({ panelMinimized: newMinimized });
  }

  private resetPosition(): void {
    void this.onSettingsPatch({ panelX: -1, panelY: -1 });
    this.panel.style.left = "";
    this.panel.style.top = "";
    this.panel.style.right = "";
    this.panel.style.bottom = "";
    this.panel.style.position = "";
  }

  private onDragStart(e: MouseEvent): void {
    // Only allow dragging from the header, not from buttons
    const target = e.target as HTMLElement;
    if (target.closest("button")) return;

    this.isDragging = true;
    this.dragStartX = e.clientX;
    this.dragStartY = e.clientY;

    const rect = this.panel.getBoundingClientRect();
    this.panelStartX = rect.left;
    this.panelStartY = rect.top;

    // Ensure panel has fixed positioning
    this.panel.style.position = "fixed";
    this.panel.style.left = `${this.panelStartX}px`;
    this.panel.style.top = `${this.panelStartY}px`;
    this.panel.style.right = "auto";
    this.panel.style.bottom = "auto";

    this.panelHeader.style.cursor = "grabbing";
    e.preventDefault();
  }

  private onDragMove(e: MouseEvent): void {
    if (!this.isDragging) return;

    const dx = e.clientX - this.dragStartX;
    const dy = e.clientY - this.dragStartY;

    const newX = this.panelStartX + dx;
    const newY = this.panelStartY + dy;

    // Constrain to viewport
    const panelRect = this.panel.getBoundingClientRect();
    const maxX = window.innerWidth - panelRect.width;
    const maxY = Math.max(0, window.innerHeight - Math.min(panelRect.height, window.innerHeight - 32));
    this.panel.style.maxHeight = `calc(100dvh - ${Math.max(0, Math.min(newY, maxY)) + 16}px)`;

    const constrainedX = Math.max(0, Math.min(newX, maxX));
    const constrainedY = Math.max(0, Math.min(newY, maxY));

    this.panel.style.left = `${constrainedX}px`;
    this.panel.style.top = `${constrainedY}px`;
  }

  private onDragEnd(): void {
    if (!this.isDragging) return;

    this.isDragging = false;
    this.panelHeader.style.cursor = "grab";

    // Save position to settings
    const rect = this.panel.getBoundingClientRect();
    void this.onSettingsPatch({ panelX: Math.round(rect.left), panelY: Math.round(rect.top) });
  }

  update(settings: Settings): void {
    const wasMinimized = this.settings.panelMinimized;
    const wasPositionSet = this.settings.panelX >= 0 && this.settings.panelY >= 0;
    const fullscreenOverrideChanged =
      this.settings.fullscreenEnabled !== settings.fullscreenEnabled ||
      this.settings.overrideFullscreenButton !== settings.overrideFullscreenButton;

    this.settings = settings;
    this.root.toggleAttribute("data-panel-disabled", !settings.panelEnabled);
    if (!settings.panelEnabled) {
      this.expanded = false;
      this.panel.hidden = true;
      this.toggleButton.setAttribute("aria-expanded", "false");
    }
    this.root.classList.toggle("compact", settings.compactMode);
    // Per-tab card visibility is selectTab's job (called below).
    this.fullscreenButton.hidden = !settings.fullscreenEnabled;
    this.diceLegend.hidden = !settings.showDeviation;
    this.selectTab(settings.panelTab || "dice", false);

    for (const [key, input] of this.featureInputs) {
      // featureInputs only contains boolean settings (checkboxes)
      const value = settings[key];
      if (typeof value === "boolean") {
        input.checked = value;
      }
    }

    if (this.latestStats) {
      if (this.canRender("dice")) this.renderDiceStats(this.latestStats);
      else this.dirtyTabs.add("dice");
    }

    this.toggleButton.setAttribute("aria-label", settings.panelEnabled ? "Open HexKit panel" : "Open HexKit settings");
    this.toggleButton.title = settings.panelEnabled ? "Open HexKit" : "HexKit settings";

    // Handle minimized state change
    if (wasMinimized !== settings.panelMinimized) {
      this.applyMinimizedState();
    }

    // Handle position reset
    if (wasPositionSet && (settings.panelX < 0 || settings.panelY < 0)) {
      this.panel.style.left = "";
      this.panel.style.top = "";
      this.panel.style.right = "";
      this.panel.style.bottom = "";
      this.panel.style.position = "";
    }

    // Re-arm the Colonist fullscreen override only when the settings
    // that gate it actually change; the watcher itself survives button
    // replacement (see maybeOverrideColonistFullscreen).
    if (fullscreenOverrideChanged ||
        (settings.fullscreenEnabled && settings.overrideFullscreenButton && !this.colonistFullscreenObserver)) {
      this.maybeOverrideColonistFullscreen();
    }
  }

  /**
   * Intercept Colonist's fullscreen button with native fullscreen.
   * Armed only when BOTH fullscreenEnabled and overrideFullscreenButton
   * are on (same gate as the F-key path in the content script); when
   * disarmed the button is left completely alone.
   *
   * A lightweight watcher stays installed while armed so the intercept
   * survives Colonist replacing the button node (React re-render): it
   * re-binds only when the bound button detaches or a mutation adds a
   * node matching/containing a fullscreen button, coalesced at 200ms.
   */
  private maybeOverrideColonistFullscreen(): void {
    const armed = this.settings.fullscreenEnabled && this.settings.overrideFullscreenButton;
    if (!armed) {
      this.unbindColonistFullscreenButton();
      this.colonistFullscreenObserver?.disconnect();
      this.colonistFullscreenObserver = null;
      this.overrideCoalescer.cancel();
      return;
    }
    this.bindColonistFullscreenButton();
    if (!this.colonistFullscreenObserver && document.body) {
      const selector = COLONIST_CHAT_SELECTORS.fullscreenButton.join(",");
      this.colonistFullscreenObserver = new MutationObserver((mutations) => {
        if (!hasExternalMutation(mutations)) return;
        const boundGone = !this.colonistFullscreenButton?.isConnected;
        const candidateAdded = mutations.some((mutation) =>
          Array.from(mutation.addedNodes).some((node) =>
            node instanceof Element && (node.matches(selector) || node.querySelector(selector) !== null)));
        if (boundGone || candidateAdded) this.overrideCoalescer.schedule();
      });
      this.colonistFullscreenObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  private unbindColonistFullscreenButton(): void {
    if (this.colonistFullscreenButton && this.colonistFullscreenHandler) {
      this.colonistFullscreenButton.removeEventListener("click", this.colonistFullscreenHandler, true);
    }
    this.colonistFullscreenButton = null;
    this.colonistFullscreenHandler = null;
  }

  private bindColonistFullscreenButton(): void {
    if (!this.settings.fullscreenEnabled || !this.settings.overrideFullscreenButton) return;
    const button = findColonistFullscreenButton();
    if (button === this.colonistFullscreenButton && this.colonistFullscreenHandler) return;
    this.unbindColonistFullscreenButton();
    this.colonistFullscreenButton = button;
    if (!button) return; // watcher re-binds when it appears
    // Capture phase to intercept before Colonist's handler; keep the
    // button visible, just change its behavior.
    this.colonistFullscreenHandler = (e) => {
      if (!this.settings.fullscreenEnabled || !this.settings.overrideFullscreenButton) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      void this.onFullscreen();
    };
    button.addEventListener("click", this.colonistFullscreenHandler, true);
  }

  setSummaryState(state: string): void {
    const el = this.shadow.querySelector<HTMLElement>(".summary-state");
    if (el && el.textContent !== state) {
      el.textContent = state;
      this.status.textContent = "";
    }
  }

  setStatus(message: string): void {
    this.status.textContent = message;
    const state = this.shadow.querySelector<HTMLElement>(".summary-state");
    if (state) {
      state.textContent = /tracking dice/i.test(message) ? "In game — tracking"
        : /waiting for a game/i.test(message) ? "Waiting for a game"
        : /finalized|game ended/i.test(message) ? "Game finalized"
        : /reset/i.test(message) ? "Data reset"
        : state.textContent;
    }
  }

  setDiceStats(stats: DiceStats): void {
    this.latestStats = stats;
    if (this.canRender("dice")) this.renderDiceStats(stats);
    else this.dirtyTabs.add("dice");
    if (this.canRender("robber")) this.updateRobberSummary();
    else if (this.latestRobber) this.dirtyTabs.add("robber");
  }

  /**
   * Drop every per-game value: known players (robber zero-row seeding),
   * latest dice stats (sevens summary), finalized flag, and the rendered
   * luck/timer/robber tables. Called on Reset and on new-game navigation
   * so the previous game's players/stats never carry over.
   */
  clearGameState(): void {
    this.knownPlayers.clear();
    this.latestStats = null;
    this.latestLuck = null;
    this.latestTurnStats = null;
    this.latestRobber = null;
    this.dirtyTabs.clear();
    this.diceCount.textContent = "0 tracked rolls";
    const inner = this.diceView.querySelector<HTMLElement>(".hk-dice-view-inner") ?? this.diceView;
    inner.innerHTML = '<p class="empty-cell">Waiting for a visible dice event.</p>';
    this.setPlayerLuck([], false);
    this.turnTimerTable.innerHTML = `<tr><td class="empty-cell" colspan="6">No turn data recorded yet.</td></tr>`;
    this.currentTurnDisplay.innerHTML = `
      <div class="current-turn-waiting">
        <span class="current-turn-label">Waiting for turn data...</span>
      </div>
    `;
    const robberBody = this.shadow.querySelector<HTMLTableSectionElement>(".robber-table-body");
    if (robberBody) {
      robberBody.innerHTML = `<tr><td class="empty-cell" colspan="4">No robber events recorded yet.</td></tr>`;
    }
    this.updateRobberSummary();
  }

  /** Sevens are a summary count under the Robber heading, not a player row. */
  private updateRobberSummary(): void {
    const summary = this.shadow.querySelector<HTMLParagraphElement>(".robber-tile-summary");
    if (!summary) return;
    const sevens = this.latestStats?.sums.find((s) => s.total === 7)?.observed ?? 0;
    summary.textContent =
      `Sevens rolled: ${sevens}. Blocked/Missed inferred from production history (log has no adjacency).`;
  }

  private renderDiceStats(stats: DiceStats): void {
    const { showObservedCounts, showExpectedCounts, showDeviation } = this.settings;
    this.diceCount.textContent = `${stats.rollCount} tracked ${stats.rollCount === 1 ? "roll" : "rolls"}`;
    this.diceViewButton.textContent = `View: ${viewLabel(this.diceViewMode)}`;
    this.diceViewButton.title = "Cycle dice view: table, bars, numbers, or bell curve";
    this.diceExplanation.textContent = explanationText(showObservedCounts, showExpectedCounts, showDeviation);

    const inner = this.diceView.querySelector<HTMLElement>(".hk-dice-view-inner") ?? this.diceView;
    if (!showObservedCounts && !showExpectedCounts && !showDeviation) {
      inner.innerHTML = '<p class="empty-cell">Dice detail fields are hidden in settings.</p>';
      return;
    }

    if (this.diceViewMode === "bars") {
      inner.innerHTML = renderBarView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
    } else if (this.diceViewMode === "numbers") {
      inner.innerHTML = renderNumberView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
    } else if (this.diceViewMode === "bell") {
      inner.innerHTML = renderBellCurveView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
    } else {
      inner.innerHTML = renderTableView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
    }
  }

  private cycleDiceView(): void {
    const currentIndex = DICE_VIEW_MODES.indexOf(this.diceViewMode);
    this.diceViewMode = DICE_VIEW_MODES[(currentIndex + 1) % DICE_VIEW_MODES.length];
    if (this.latestStats) {
      this.renderDiceStats(this.latestStats);
    } else {
      this.diceViewButton.textContent = `View: ${viewLabel(this.diceViewMode)}`;
    }
  }

  setPlayerLuck(players: PlayerLuck[], finalized = true): void {
    for (const p of players) if (!isPseudoPlayerName(p.playerName)) this.knownPlayers.add(p.playerName);
    this.latestLuck = { players, finalized };
    if (this.canRender("players")) this.renderPlayerLuck(players, finalized);
    else this.dirtyTabs.add("players");
  }

  private renderPlayerLuck(players: PlayerLuck[], finalized: boolean): void {
    this.currentLuckContainer.hidden = !this.settings.playerLuckEnabled || this.currentTab !== "players";
    const luckHeading = this.currentLuckContainer.querySelector("strong");
    if (luckHeading) luckHeading.textContent = finalized ? "Final luck" : "Luck";
    const currentLuckBody = this.currentLuckContainer.querySelector<HTMLElement>(".current-luck-body") ?? this.currentLuckContainer;
    currentLuckBody.innerHTML = players.length === 0
      ? `<div class="empty-cell">No player-attributed rolls yet.</div>`
      : players.map((player) => `
        <div class="luck-row">
          <strong>${escapeText(player.playerName)}</strong>
          <span>${player.rolls} rolls</span>
          <span class="luck-detail">avg ${player.average.toFixed(1)} · Δ ${formatSigned(player.deviation)} · z ${formatScore(player.zScore)}</span>
          <span class="luck-label luck-${player.status}">${player.status === "insufficient" ? "too few rolls" : statusLabel(player.status)}</span>
        </div>
      `).join("");
  }

  setTurnTimerStats(stats: TurnTimerStats): void {
    if (!this.settings.turnTimerEnabled) {
      this.turnTimerCard.hidden = true;
      return;
    }
    for (const p of stats.players) if (!isPseudoPlayerName(p.playerName)) this.knownPlayers.add(p.playerName);
    this.latestTurnStats = stats;
    if (this.canRender("timer")) this.renderTurnTimerStats(stats);
    else this.dirtyTabs.add("timer");
  }

  private renderTurnTimerStats(stats: TurnTimerStats): void {
    this.turnTimerCard.hidden = this.currentTab !== "timer";

    // Current turn display. Elapsed comes from the tracker so it freezes
    // at finalize instead of growing with Date.now() after game end.
    if (stats.currentPlayer && stats.currentTurnStartTime) {
      const elapsed = stats.currentTurnElapsedMs;
      const minutes = Math.floor(elapsed / 60000);
      const seconds = Math.floor((elapsed % 60000) / 1000);
      this.currentTurnDisplay.innerHTML = `
        <div class="current-turn-active">
          <span class="current-turn-label">Current turn:</span>
          <strong class="current-turn-player">${escapeText(stats.currentPlayer)}</strong>
          <span class="current-turn-time">${minutes > 0 ? `${minutes}m ` : ""}${seconds}s total · ${formatDuration(Math.max(0, elapsed - stats.currentTradeWaitMs))} active${stats.currentTradeOpen ? " (trade open)" : ""}</span>
          <span class="current-turn-number">(Turn #${stats.currentTurnNumber})</span>
        </div>
      `;
    } else {
      this.currentTurnDisplay.innerHTML = `
        <div class="current-turn-waiting">
          <span class="current-turn-label">Waiting for turn data...</span>
        </div>
      `;
    }

    // Player stats table
    this.turnTimerTable.innerHTML = stats.players.length === 0
      ? `<tr><td class="empty-cell" colspan="6">No turn data recorded yet.</td></tr>`
      : stats.players.map((player) => {
          const isCurrent = player.isCurrentTurn;
          const rowClass = isCurrent ? "current-turn-row" : "";
          const avgTime = player.turnsTaken > 0 ? formatDurationPrecise(player.averageActiveTimeMs) : "—";
          const totalTime = formatDuration(player.totalTimeMs);
          const activeTime = formatDuration(player.activeTimeMs);
          const maxTime = player.turnsTaken > 0 ? formatDurationPrecise(player.maxTimeMs) : "—";
          return `
            <tr class="${rowClass}">
              <th scope="row">${escapeText(player.playerName)}${isCurrent ? ' <span class="current-badge">●</span>' : ""}</th>
              <td>${player.turnsTaken}</td>
              <td>${avgTime}</td>
              <td>${totalTime}</td>
              <td>${activeTime}</td>
              <td>${maxTime}</td>
            </tr>
          `;
        }).join("");
  }

  setRobberStats(players: PlayerRobberStats[]): void {
    this.latestRobber = players;
    if (this.canRender("robber")) this.renderRobberStats(players);
    else this.dirtyTabs.add("robber");
  }

  private renderRobberStats(players: PlayerRobberStats[]): void {
    const card = this.shadow.querySelector<HTMLDivElement>(".robber-card");
    const body = this.shadow.querySelector<HTMLTableSectionElement>(".robber-table-body");
    if (!card || !body) return;
    card.hidden = !this.settings.robberTrackingEnabled || this.currentTab !== "robber";
    // Defensive merge: canonical identity (bot Capon == Capon) even if a
    // caller hands us pre-split rows.
    const merged = new Map<string, PlayerRobberStats>();
    for (const p of players) {
      // Pseudo-rows never render as players ("Sevens 0/0", "🎲 Sevens").
      if (isPseudoPlayerName(p.playerName)) continue;
      const key = canonicalPlayerKey(p.playerName);
      const existing = merged.get(key);
      if (!existing) merged.set(key, { ...p, playerName: displayPlayerName(p.playerName) });
      else {
        existing.blocks += p.blocks;
        existing.stolenCards += p.stolenCards;
        existing.stolenFromTimes += p.stolenFromTimes;
        existing.resourcesMissed += p.resourcesMissed;
      }
    }
    for (const name of this.knownPlayers) {
      if (isPseudoPlayerName(name)) continue;
      const key = canonicalPlayerKey(name);
      if (!merged.has(key)) {
        merged.set(key, { playerName: displayPlayerName(name), stolenFromTimes: 0, stolenCards: 0, blocks: 0, resourcesMissed: 0, missedByResource: {} });
      }
    }
    const real = [...merged.values()].sort((a, b) => a.playerName.localeCompare(b.playerName));
    body.innerHTML = real.length === 0
      ? `<tr><td class="empty-cell" colspan="4">No robber events recorded yet.</td></tr>`
      : real.map((p) => `<tr><th scope="row">${escapeText(p.playerName)}</th><td>${p.blocks}</td><td>${p.stolenCards}</td><td>${p.resourcesMissed}</td></tr>`).join("");
    this.updateRobberSummary();
  }

  setFullscreenState(active: boolean): void {
    this.fullscreenButton.textContent = active ? "Exit fullscreen" : "Fullscreen";
    this.fullscreenButton.setAttribute("aria-pressed", String(active));
  }

  refreshTheme(): void {
    const themeHint = document.documentElement.dataset.theme ?? document.body?.dataset.theme;
    let isDark: boolean;
    if (themeHint) {
      // Explicit hint: no getComputedStyle needed at all. The theme
      // observer fires on every class/style change on html/body, and
      // style recalculation there was pure waste when Colonist already
      // declares its theme.
      isDark = themeHint.toLowerCase().includes("dark");
    } else {
      const background = getComputedStyle(document.documentElement).backgroundColor ||
        (document.body ? getComputedStyle(document.body).backgroundColor : "");
      isDark = looksDark(background) || window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    const theme = isDark ? "dark" : "light";
    if (this.host.dataset.theme !== theme) this.host.dataset.theme = theme;
  }

  private toggleExpanded(): void {
    if (!this.settings.panelEnabled) {
      // The HK button is the way back: re-enable and open the panel instead
      // of leaving the user trapped with only the options page.
      this.expanded = true;
      this.panel.hidden = false;
      this.toggleButton.setAttribute("aria-expanded", "true");
      void this.onSettingsPatch({ panelEnabled: true });
      this.renderCurrentTabIfDirty();
      return;
    }
    this.expanded = !this.expanded;
    this.panel.hidden = !this.expanded;
    this.toggleButton.setAttribute("aria-expanded", String(this.expanded));
    if (this.expanded) this.renderCurrentTabIfDirty();
  }

  private template(): string {
    const fields = FEATURE_LABELS.map(({ key, label, description }) => `
      <label class="setting-row">
        <input type="checkbox" data-setting="${key}" />
        <span>
          <strong>${label}</strong>
          <small>${description}</small>
        </span>
      </label>
    `).join("");

    return `
      <style>${STYLES}</style>
      <div class="root">
        <button class="toggle-button" type="button" aria-expanded="false" aria-label="Open HexKit panel">
          <img src="${chrome.runtime.getURL('icons/icon-32.png')}" alt="" width="44" height="44" style="display:block;" />
        </button>
        <section class="panel" hidden aria-label="HexKit panel">
          <header class="panel-header">
            <div>
              <p class="eyebrow">HEXKIT</p>
              <h1>Table tools</h1>
            </div>
            <div class="panel-header-actions">
              <button class="minimize-button" type="button" aria-expanded="true" aria-label="Minimize panel" title="Minimize panel">—</button>
              <button class="settings-button" type="button" aria-expanded="false" aria-label="Open settings" title="Settings">⚙</button>
            </div>
          </header>
          <div class="summary-card">
            <span class="summary-label">Current game</span>
            <strong class="summary-state">Waiting for a game</strong>
            <p class="status">HexKit is ready. Dice tracking starts when a game feed appears.</p>
          </div>
          <div class="dice-card">
            <div class="dice-card-heading">
              <div>
                <span class="summary-label">Dice statistics</span>
                <strong class="dice-count">0 tracked rolls</strong>
              </div>
              <div class="dice-card-tools">
                <span class="legend dice-legend"><span class="status-dot status-above"></span> high <span class="status-dot status-average"></span> normal <span class="status-dot status-below"></span> low</span>
                <button class="view-button dice-view-button" type="button">View: table</button>
              </div>
            </div>
            <p class="dice-explanation">Now = observed count. Expected = rolls × 2d6 chance. Ratio in ( ) = observed % ÷ expected % (1.00 = exactly as expected).</p>
            <div class="dice-view">
              <div class="table-wrap"><table><thead><tr><th scope="col">Sum</th><th scope="col">Now</th><th scope="col">Expected</th><th scope="col">Chance</th><th scope="col">Δ / status</th></tr></thead><tbody><tr><td class="empty-cell" colspan="5">Waiting for a visible dice event.</td></tr></tbody></table></div>
            </div>
          </div>
          <div class="current-luck-container" hidden>
            <div class="dice-card-heading">
              <div>
                <span class="summary-label">Luck (vs expected avg 7.0)</span>
                <strong>Live player stats</strong>
              </div>
            </div>
            <div class="table-wrap">
              <div class="current-luck-body"></div>
            </div>
          </div>
          <div class="turn-timer-card" hidden>
            <div class="dice-card-heading">
              <div>
                <span class="summary-label">Turn timer</span>
                <strong class="current-turn-display">No active turn</strong>
              </div>
            </div>
            <p class="dice-explanation">Time tracked per turn, from turn start until the next player. Current turn updates live.</p>
            <div class="table-wrap">
              <table>
                <thead><tr><th scope="col">Player</th><th scope="col">Turns</th><th scope="col" title="Average active time (excl. open-trade wait)">Avg*</th><th scope="col">Total</th><th scope="col" title="Excluding open-trade wait">Active</th><th scope="col" title="Longest active turn">Max*</th></tr></thead>
                <tbody class="turn-timer-table-body"></tbody>
              </table>
            </div>
          </div>
          <div class="robber-card" hidden>
            <div class="dice-card-heading"><div>
              <span class="summary-label">Robber tracker</span>
              <strong>Steals &amp; blocks</strong>
            </div></div>
            <div class="table-wrap"><table>
              <thead><tr><th scope="col">Player</th><th scope="col" title="Times robber placed on their tile (inferred adjacency)">Blocked</th><th scope="col" title="Cards stolen from them">Stolen</th><th scope="col" title="Cards missed while blocked (inferred)">Missed</th></tr></thead>
              <tbody class="robber-table-body"></tbody>
            </table></div>
            <p class="robber-tile-summary dice-explanation"></p>
          </div>
          <div class="panel-actions">
            <button class="secondary-button fullscreen-button" type="button" aria-pressed="false">Fullscreen</button>
            <button class="secondary-button finalize-button" type="button">Finalize game</button>
            <button class="secondary-button reset-button" type="button">Reset game data</button>
          </div>
          <div class="settings-panel" hidden>
            <div class="settings-heading">
              <div>
                <p class="eyebrow">SETTINGS</p>
                <h2>HexKit controls</h2>
              </div>
            </div>
            <label class="setting-row main-setting">
              <input type="checkbox" data-setting="panelEnabled" />
              <span><strong>Show in-page panel</strong><small>Keep the HexKit control visible on the game page.</small></span>
            </label>
            <div class="setting-list">${fields}</div>
            <label class="setting-row">
              <button class="reset-position-button secondary-button" type="button">Reset panel position</button>
              <span><strong>Reset panel position</strong><small>Reset the panel to its default position (top-right).</small></span>
            </label>
            <p class="settings-note">Changes save automatically in this browser profile.</p>
            <p class="build-stamp">HexKit build ${typeof __HEXKIT_BUILD__ !== "undefined" ? __HEXKIT_BUILD__ : "dev"}</p>
          </div>
        </section>
      </div>
    `;
  }
}


function findColonistFullscreenButton(): HTMLElement | null {
  for (const selector of COLONIST_CHAT_SELECTORS.fullscreenButton) {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) continue;
    // If it's an img, find the clickable parent (button, div with click handler, etc.)
    if (el.tagName === "IMG") {
      const parent = el.closest('button, [role="button"], [onclick], [data-testid*="fullscreen"], div[class*="fullScreen"], div[class*="FullScreen"]') as HTMLElement | null;
      return parent ?? el;
    }
    return el;
  }
  return null;
}

function renderTableView(
  sums: DiceStats["sums"],
  showObserved: boolean,
  showExpected: boolean,
  showDeviation: boolean,
): string {
  const headers = ["<th scope=\"col\">Roll</th>"];
  if (showObserved) headers.push("<th scope=\"col\" class=\"header-average\">Count</th>");
  if (showExpected) headers.push("<th scope=\"col\" class=\"header-average\">Expected</th><th scope=\"col\" class=\"header-average\">Prob</th>");
  if (showDeviation) headers.push("<th scope=\"col\" class=\"header-average\">Dist</th>");

  const rows = sums.map((stat) => {
    const cells = [`<th scope=\"row\">${stat.total}</th>`];
    if (showObserved) {
      const ratioValue = deviationRatio(stat.observed, stat.probability > 0 ? stat.expected / stat.probability : 0, stat.probability);
      const ratio = ratioValue !== null ? ratioValue.toFixed(2) : "—";
      cells.push(`<td><span class=\"cell-indicator\"><span class=\"status-dot status-${stat.status}\"></span>${stat.observed}${showDeviation ? `<span class=\"ratio-label\">(${ratio})</span>` : ""}</span></td>`);
    }
    if (showExpected) {
      cells.push(`<td>${formatExpected(stat.expected)}</td><td>${formatPercent(stat.probability)}</td>`);
    }
    if (showDeviation) {
      // Mini bar chart in the Dist column
      const maxDev = Math.max(1, ...sums.map(s => Math.abs(s.deviation)));
      const barWidth = Math.min(100, (Math.abs(stat.deviation) / maxDev) * 100);
      const barColor = stat.status === "above" ? "var(--colonist-green)" : stat.status === "below" ? "var(--colonist-red)" : "var(--colonist-accent)";
      cells.push(`<td>
        <div style=\"display:flex;align-items:center;gap:6px;height:14px;\">
          <div style=\"flex:1;height:6px;background:var(--colonist-surface-strong);border-radius:3px;position:relative;overflow:hidden;\">
            <div style=\"position:absolute;left:50%;top:0;bottom:0;width:1px;background:var(--colonist-text);opacity:0.5;transform:translateX(-50%);\"></div>
            <div style=\"position:absolute;${stat.deviation >= 0 ? 'left:50%' : 'right:50%'};top:0;bottom:0;width:${barWidth}%;background:${barColor};border-radius:3px;transform-origin:${stat.deviation >= 0 ? 'left' : 'right'};transform:${stat.deviation >= 0 ? 'translateX(0)' : 'translateX(0)'};\"></div>
          </div>
          <span style=\"font-size:9px;color:var(--colonist-muted);white-space:nowrap;\">${formatSigned(stat.deviation)}</span>
        </div>
      </td>`);
    }
    return `<tr>${cells.join("")}</tr>`;
  }).join("");

  return `<div class=\"table-wrap\"><table><thead><tr>${headers.join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderBarView(
  sums: DiceStats["sums"],
  showObserved: boolean,
  showExpected: boolean,
  showDeviation: boolean,
): string {
  const maxValue = Math.max(1, ...sums.map((stat) => Math.max(showObserved ? stat.observed : 0, showExpected ? stat.expected : 0)));
  const rows = sums.map((stat) => {
    const observedWidth = (stat.observed / maxValue) * 100;
    const expectedPosition = (stat.expected / maxValue) * 100;
    const barStatus = showDeviation ? stat.status : "neutral";
    const ratioValue = deviationRatio(stat.observed, stat.probability > 0 ? stat.expected / stat.probability : 0, stat.probability);
      const ratio = ratioValue !== null ? ratioValue.toFixed(2) : "—";
    return `<div class=\"bar-row\" role=\"listitem\">
      <span class=\"bar-sum\">${stat.total}</span>
      <div class=\"bar-track\">
        ${showObserved ? `<span class=\"bar-fill bar-${barStatus}\" style=\"width:${observedWidth.toFixed(2)}%\"></span>` : ""}
        ${showExpected ? `<span class=\"expected-marker\" style=\"left:${expectedPosition.toFixed(2)}%\"></span>` : ""}
      </div>
      <span class=\"bar-value\">${showObserved ? stat.observed : ""}${showObserved && showExpected ? " / " : ""}${showExpected ? formatExpected(stat.expected) : ""}</span>
      ${showObserved && showExpected ? `<span class=\"bar-ratio\">${ratio}×</span>` : ""}
    </div>`;
  }).join("");

  const legend = [
    showObserved ? `<span class=\"bar-key actual\"></span> Observed` : "",
    showExpected ? `<span class=\"bar-key expected\"></span> Expected` : "",
  ].join(" ");
  return `<div class=\"bar-legend\">${legend}</div><div class=\"bar-list\" role=\"list\">${rows}</div>`;
}

function renderNumberView(
  sums: DiceStats["sums"],
  showObserved: boolean,
  showExpected: boolean,
  showDeviation: boolean,
): string {
  const rows = sums.map((stat) => {
    const ratioValue = deviationRatio(stat.observed, stat.probability > 0 ? stat.expected / stat.probability : 0, stat.probability);
      const ratio = ratioValue !== null ? ratioValue.toFixed(2) : "—";
    return `<div class=\"number-row\">
      <strong class=\"number-sum\">${stat.total}</strong>
      ${showObserved ? `<span><b>${stat.observed}</b><small>observed</small></span>` : ""}
      ${showExpected ? `<span><b>${formatExpected(stat.expected)}</b><small>expected</small></span>` : ""}
      ${showExpected ? `<span><b>${formatPercent(stat.probability)}</b><small>prob</small></span>` : ""}
      ${showDeviation ? `<span class=\"number-status\"><span class=\"status-dot status-${stat.status}\"></span><b>${formatSigned(stat.deviation)}</b><small>${ratio}×</small></span>` : ""}
    </div>`;
  }).join("");
  return `<div class=\"number-list\">${rows}</div>`;
}

function renderBellCurveView(
  sums: DiceStats["sums"],
  showObserved: boolean,
  showExpected: boolean,
  showDeviation: boolean,
): string {
  // Horizontal bell curve: horizontal bars for each dice sum (2-12)
  // Observed bars grow from left, expected shown as thin vertical line
  // Color-coded by over/under performance

  // Find max for scaling - use max of observed and expected
  const maxObserved = showObserved ? Math.max(1, ...sums.map(s => s.observed)) : 0;
  const maxExpected = showExpected ? Math.max(1, ...sums.map(s => s.expected)) : 0;
  const referenceMax = Math.max(maxObserved, maxExpected, 1);

  // Calculate max bar width dynamically based on container
  // We'll use percentage-based widths for responsiveness
  const bars = sums.map((stat) => {
    const observedPct = showObserved ? (stat.observed / referenceMax) * 100 : 0;
    const expectedPct = showExpected ? (stat.expected / referenceMax) * 100 : 0;
    const statusClass = showDeviation ? `status-${stat.status}` : "";
    const ratioValue = deviationRatio(stat.observed, stat.probability > 0 ? stat.expected / stat.probability : 0, stat.probability);
      const ratio = ratioValue !== null ? ratioValue.toFixed(2) : "—";

    // Determine bar color based on status
    let observedColor = "var(--colonist-accent)";
    if (showDeviation) {
      if (stat.status === "above") observedColor = "var(--colonist-green)";
      else if (stat.status === "below") observedColor = "var(--colonist-red)";
      else observedColor = "var(--colonist-accent)";
    }

    return `<div class="bell-bar" role="listitem" style="height: 22px;">
      <span class="bell-label">${stat.total}</span>
      <div class="bell-track">
        ${showExpected ? `<span class="bell-fill-expected" style="left: ${expectedPct.toFixed(1)}%;"></span>` : ""}
        ${showObserved ? `<span class="bell-fill-observed ${statusClass}" style="width: ${observedPct.toFixed(1)}%; background: ${observedColor};"></span>` : ""}
      </div>
      <span class="bell-value">${showObserved ? stat.observed : ""}${showObserved && showExpected ? " / " : ""}${showExpected ? formatExpected(stat.expected) : ""}</span>
      ${showObserved && showExpected && showDeviation ? `<span class="bell-ratio">${ratio}×</span>` : ""}
    </div>`;
  }).join("");

  const legendParts = [];
  if (showObserved) legendParts.push(`<span class="bell-legend-item"><span class="bell-legend-color observed"></span> Observed</span>`);
  if (showExpected) legendParts.push(`<span class="bell-legend-item"><span class="bell-legend-color expected"></span> Expected</span>`);
  if (showDeviation) {
    legendParts.push(`<span class="bell-legend-item"><span class="bell-legend-color above"></span> Above</span>`);
    legendParts.push(`<span class="bell-legend-item"><span class="bell-legend-color average"></span> Average</span>`);
    legendParts.push(`<span class="bell-legend-item"><span class="bell-legend-color below"></span> Below</span>`);
  }

  return `<div class="bell-curve-container">
    <div class="bell-legend">${legendParts.join("")}</div>
    <div class="bell-bars" role="list">${bars}</div>
  </div>`;
}

function viewLabel(mode: DiceViewMode): string {
  return mode === "bars" ? "bars" : mode === "numbers" ? "numbers" : mode === "bell" ? "bell curve" : "table";
}

function explanationText(showObserved: boolean, showExpected: boolean, showDeviation: boolean): string {
  const parts: string[] = [];
  if (showObserved) {
    parts.push("Now = observed count across all tracked players");
  }
  if (showExpected) {
    parts.push("Expected = total tracked rolls × the standard 2d6 chance for that sum");
  }
  if (showDeviation) {
    parts.push("Δ = Now − Expected");
  }
  return `${parts.join(". ")}.`;
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function formatSigned(value: number): string {
  const rounded = Math.abs(value) < 0.05 ? 0 : value;
  return `${rounded >= 0 ? "+" : ""}${rounded.toFixed(1)}`;
}

function formatScore(value: number | null): string {
  return value === null ? "—" : `${value >= 0 ? "+" : ""}${value.toFixed(2)}`;
}

function formatExpected(value: number): string {
  return value < 0.1 ? value.toFixed(2) : value.toFixed(1);
}

function statusLabel(status: DiceStatus): string {
  return status === "above" ? "above normal" : status === "below" ? "below normal" : "average";
}

function escapeText(value: string): string {
  return value.replace(/[&<>\"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}

function looksDark(color: string): boolean {
  const match = color.match(/rgba?\(([^)]+)\)/i);
  if (!match) {
    return false;
  }

  const [red, green, blue] = match[1].split(",").slice(0, 3).map(Number);
  if (![red, green, blue].every(Number.isFinite)) {
    return false;
  }

  return (red * 299 + green * 587 + blue * 114) / 1000 < 128;
}


const STYLES = `
  :host {
    all: initial;
    color-scheme: light dark;
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }

  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  button, input { font: inherit; }
  button { cursor: pointer; }

  .root {
    --hexkit-bg: #fbfcff;
    --hexkit-surface: #f2f5fa;
    --hexkit-surface-strong: #e8edf5;
    --hexkit-text: #1c2430;
    --hexkit-muted: #657083;
    --hexkit-border: rgba(31, 46, 68, .14);
    --hexkit-accent: #5c68d9;
    --hexkit-accent-soft: rgba(92, 104, 217, .14);
    --hexkit-shadow: 0 18px 48px rgba(25, 37, 58, .18);
    color: var(--hexkit-text);
    font-size: 14px;
    position: fixed;
    inset: 16px 16px auto auto;
    z-index: 2147483647;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
  }

  :host([data-theme="dark"]) .root {
    --hexkit-bg: #18202b;
    --hexkit-surface: #202a38;
    --hexkit-surface-strong: #293548;
    --hexkit-text: #f1f5fb;
    --hexkit-muted: #a7b2c2;
    --hexkit-border: rgba(224, 234, 249, .14);
    --hexkit-accent: #a5afff;
    --hexkit-accent-soft: rgba(165, 175, 255, .16);
    --hexkit-shadow: 0 18px 48px rgba(0, 0, 0, .38);
  }

  /* Colonist theme variables (matched from Colonist CSS). Defined on .root
     (not just .root.integrated) because the shared dice-view renderers
     reference them in the floating panel too. */
  .root {
    --colonist-bg: var(--hexkit-bg);
    --colonist-surface: var(--hexkit-surface);
    --colonist-surface-strong: var(--hexkit-surface-strong);
    --colonist-text: var(--hexkit-text);
    --colonist-muted: var(--hexkit-muted);
    --colonist-border: var(--hexkit-border);
    --colonist-accent: #5c68d9;
    --colonist-accent-soft: rgba(92, 104, 217, .14);
    --colonist-beige: #f5f0e8;
    --colonist-beige-dark: #e8e0d0;
    --colonist-red: #cf4449;
    --colonist-blue: #3d3d3d;
    --colonist-green: #4a9b4a;
  }

  :host([data-theme="dark"]) .root {
    --colonist-bg: #18202b;
    --colonist-surface: #202a38;
    --colonist-surface-strong: #293548;
    --colonist-text: #f1f5fb;
    --colonist-muted: #a7b2c2;
    --colonist-border: rgba(224, 234, 249, .14);
    --colonist-accent: #a5afff;
    --colonist-accent-soft: rgba(165, 175, 255, .16);
    --colonist-beige: #2a241e;
    --colonist-beige-dark: #352d24;
    --colonist-red: #e87474;
    --colonist-blue: #a7b2c2;
    --colonist-green: #6bc56b;
  }

  .root, .root *, .root *::before, .root *::after { box-sizing: border-box; }
  .toggle-button {
    flex-shrink: 0;
  }

  .panel {
    background: var(--hexkit-bg);
    border: 1px solid var(--hexkit-border);
    border-radius: 18px;
    box-shadow: var(--hexkit-shadow);
    margin-top: 10px;
    max-height: calc(100dvh - 88px);
    overflow-x: hidden;
    overflow-y: auto;
    width: min(340px, calc(100vw - 32px));
    position: relative;
  }

  :host([data-theme="dark"]) .root {
    --hexkit-bg: #18202b;
    --hexkit-surface: #202a38;
    --hexkit-surface-strong: #293548;
    --hexkit-text: #f1f5fb;
    --hexkit-muted: #a7b2c2;
    --hexkit-border: rgba(224, 234, 249, .14);
    --hexkit-accent: #a5afff;
    --hexkit-accent-soft: rgba(165, 175, 255, .16);
    --hexkit-shadow: 0 18px 48px rgba(0, 0, 0, .38);
  }

  .toggle-button {
    align-items: center;
    background: transparent;
    border: 0;
    border-radius: 14px;
    box-shadow: var(--hexkit-shadow);
    display: flex;
    height: 56px;
    justify-content: center;
    width: 56px;
    padding: 6px;
  }

  .toggle-button img {
    width: 100%;
    height: 100%;
    border-radius: 10px;
    object-fit: cover;
  }

  .toggle-button:hover, .toggle-button:focus-visible { filter: brightness(1.08); outline: 3px solid var(--hexkit-accent-soft); }

  .panel {
    background: var(--hexkit-bg);
    border: 1px solid var(--hexkit-border);
    border-radius: 18px;
    box-shadow: var(--hexkit-shadow);
    margin-top: 10px;
    max-height: calc(100dvh - 88px);
    overflow-x: hidden;
    overflow-y: auto;
    position: relative;
    width: min(340px, calc(100vw - 32px));
  }

  .panel-header { align-items: center; display: flex; justify-content: space-between; padding: 16px 18px 12px; cursor: grab; }
  .panel-header-actions { display: flex; align-items: center; gap: 8px; }
  .minimize-button { background: transparent; border: 0; border-radius: 8px; color: var(--hexkit-muted); font-size: 18px; height: 32px; width: 32px; display: flex; align-items: center; justify-content: center; line-height: 1; }
  .minimize-button:hover, .minimize-button:focus-visible { background: var(--hexkit-surface); color: var(--hexkit-text); outline: none; }
  .eyebrow { color: var(--hexkit-accent); font-size: 10px; font-weight: 800; letter-spacing: .16em; margin: 0 0 4px; }
  h1, h2 { font-size: 18px; letter-spacing: -.02em; margin: 0; }
  h2 { font-size: 16px; }
  .settings-button, .close-settings { background: transparent; border: 0; border-radius: 8px; color: var(--hexkit-muted); font-size: 20px; height: 32px; width: 32px; }
  .settings-button:hover, .settings-button:focus-visible, .close-settings:hover, .close-settings:focus-visible { background: var(--hexkit-surface); color: var(--hexkit-text); outline: none; }
  .summary-card, .placeholder-card { margin: 0 14px 10px; }
  .summary-card { background: var(--hexkit-surface); border: 1px solid var(--hexkit-border); border-radius: 13px; padding: 13px 14px; }
  .summary-label { color: var(--hexkit-muted); display: block; font-size: 11px; margin-bottom: 3px; }
  .summary-card strong { display: block; font-size: 14px; }
  .status { color: var(--hexkit-muted); font-size: 12px; line-height: 1.45; margin: 5px 0 0; overflow-wrap: break-word; }
  .dice-card { border: 1px solid var(--hexkit-border); border-radius: 13px; margin: 0 14px 10px; overflow: hidden; }
  .dice-card-heading { align-items: center; display: flex; gap: 8px; justify-content: space-between; padding: 11px 12px 9px; }
  .dice-card-tools { align-items: flex-end; display: flex; flex-direction: column; gap: 7px; }
  .dice-count { display: block; font-size: 13px; }
  .legend { align-items: center; color: var(--hexkit-muted); display: inline-flex; font-size: 9px; gap: 3px; white-space: nowrap; }
  .legend .status-dot { margin-left: 4px; }
  .view-button { background: var(--hexkit-accent-soft); border: 1px solid transparent; border-radius: 7px; color: var(--hexkit-text); font-size: 10px; font-weight: 700; padding: 5px 7px; }
  .view-button:hover, .view-button:focus-visible { border-color: var(--hexkit-accent); outline: none; }
  .dice-explanation { color: var(--hexkit-muted); font-size: 10.5px; line-height: 1.45; margin: 0; padding: 0 12px 9px; overflow-wrap: break-word; }
  .table-wrap { overflow-x: auto; overflow-y: visible; }
  .tab-bar { display: flex; gap: 3px; flex-wrap: nowrap; margin: 8px 10px; }
  .dice-card, .current-luck-container, .turn-timer-card, .robber-card, .settings-panel { margin: 0 14px 10px; }
  .build-stamp { padding: 0 16px; margin: 6px 0 0; font-size: 10px; opacity: 0.65; }
  .tab-button { flex: 1 1 0; min-width: 0; padding: 6px 1px; font-size: 11px; letter-spacing: -.01em; border-radius: 8px; border: 1px solid var(--hexkit-border, #ccc); background: transparent; color: inherit; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tab-button.tab-active { background: var(--hexkit-accent, #2563eb); color: #fff; }
  .turn-timer-card table, .robber-card table { font-size: 12px; table-layout: fixed; width: 100%; }
  .turn-timer-card table { font-size: 10.5px; table-layout: fixed; width: 100%; }
  .turn-timer-card th:first-child, .turn-timer-card td:first-child { width: 34%; }
  .robber-card th:first-child, .robber-card td:first-child { width: 40%; }
  .turn-timer-card th, .turn-timer-card td, .robber-card th, .robber-card td { padding: 6px 4px; }
  .turn-timer-card th, .turn-timer-card td { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .turn-timer-table-body th { white-space: nowrap; }
  .current-badge { white-space: nowrap; }
  table { border-collapse: collapse; font-size: 11.5px; width: 100%; }
  th, td { border-top: 1px solid var(--hexkit-border); padding: 6px 10px; text-align: right; }
  th:first-child, td:first-child { text-align: left; }
  thead th { color: var(--hexkit-muted); font-size: 10px; font-weight: 700; }
  tbody th { font-weight: 700; }
  .status-dot { background: var(--hexkit-muted); border-radius: 50%; display: inline-block; height: 7px; vertical-align: middle; width: 7px; }
  .status-above { background: #42ae72; }
  .status-below { background: #dc5f68; }
  .status-average { background: #e0ae48; }
  .delta-value { margin-left: 4px; }
  .luck-label { font-size: 10px; font-weight: 700; }
  .luck-detail { color: var(--hexkit-muted); display: block; font-size: 10px; margin-top: 2px; }
  .luck-above { color: #42ae72; }
  .luck-below { color: #dc5f68; }
  .luck-average, .luck-insufficient { color: #b7831e; }

  .current-luck-container { border: 1px solid var(--hexkit-border); border-radius: 13px; margin: 0 14px 10px; }
  .current-luck-container[hidden] { display: none; }
  .current-luck-body { display: flex; flex-direction: column; gap: 6px; padding: 8px 12px; }
  .luck-row { display: grid; grid-template-columns: minmax(64px,1fr) auto auto; gap: 3px 8px; padding: 9px 10px; background: var(--hexkit-surface); border-radius: 6px; font-size: 12px; align-items: center; }
  .luck-row strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .luck-row .luck-detail { grid-column: 1 / -1; white-space: normal; font-size: 10.5px; }
  .luck-row .luck-label { justify-self: end; grid-row: 1; grid-column: 3; white-space: nowrap; }
  .luck-row strong { color: var(--hexkit-text); }
  .luck-row span { color: var(--hexkit-muted); }
  .luck-row .luck-label { font-weight: 700; font-size: 10px; padding: 2px 6px; border-radius: 4px; }
  .luck-row .luck-above { background: #42ae72; color: white; }
  .luck-row .luck-below { background: #dc5f68; color: white; }
  .luck-row .luck-average, .luck-row .luck-insufficient { background: #e0ae48; color: white; }

  /* Turn timer styles */
  .turn-timer-card { border: 1px solid var(--hexkit-border); border-radius: 13px; margin: 0 14px 10px; }
  .turn-timer-card[hidden] { display: none; }
  .dice-card-heading .current-turn-display { font-size: 13px; color: var(--hexkit-accent); }
  .current-turn-active { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 8px 12px; background: var(--hexkit-accent-soft); border-radius: 8px; margin: 0 12px 8px; }
  .current-turn-label { font-size: 11px; color: var(--hexkit-muted); white-space: nowrap; }
  .current-turn-player { font-size: 13px; font-weight: 700; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .current-turn-number { font-size: 11px; color: var(--hexkit-muted); white-space: nowrap; margin-left: auto; }
  /* Time pill takes its own full-width line and never wraps token-by-token
     ("1m 1s / total · / 1m 1s / active" squish, Dec 21). */
  .current-turn-time { flex: 1 1 100%; order: 4; white-space: nowrap; font-variant-numeric: tabular-nums; font-weight: 600; color: var(--hexkit-text); background: var(--hexkit-surface-strong); padding: 4px 10px; border-radius: 4px; text-align: center; }
  .current-turn-waiting { display: flex; align-items: center; gap: 8px; padding: 8px 12px; color: var(--hexkit-muted); }
  .turn-timer-table-body tr.current-turn-row { background: var(--hexkit-accent-soft); }
  .turn-timer-table-body .current-badge { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--hexkit-accent); margin-left: 6px; vertical-align: middle; animation: pulse 1.5s ease-in-out infinite; }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
  .bar-legend { align-items: center; color: var(--hexkit-muted); display: flex; font-size: 9px; gap: 4px; padding: 0 12px 7px; }
  .bar-key { border-radius: 2px; display: inline-block; height: 7px; width: 14px; }
  .bar-key.actual { background: var(--hexkit-accent); margin-left: 2px; }
  .bar-key.expected { background: var(--hexkit-text); margin-left: 5px; opacity: .65; width: 2px; }
  .bar-list { display: grid; gap: 5px; padding: 0 12px 11px; }
  .bar-row { align-items: center; display: grid; gap: 6px; grid-template-columns: 18px minmax(0, 1fr) auto auto; min-height: 15px; }
  .bar-sum { font-size: 10px; font-weight: 700; }
  .bar-track { background: var(--hexkit-surface-strong); border-radius: 4px; height: 9px; min-width: 0; position: relative; }
  .bar-fill { border-radius: 4px; display: block; height: 100%; min-width: 2px; }
  .bar-fill.bar-above { background: #42ae72; }
  .bar-fill.bar-below { background: #dc5f68; }
  .bar-fill.bar-average, .bar-fill.bar-neutral { background: var(--hexkit-accent); }
  .expected-marker { background: var(--hexkit-text); border: 1px solid var(--hexkit-bg); border-radius: 1px; height: 13px; position: absolute; top: -2px; transform: translateX(-1px); width: 2px; }
  .bar-value { color: var(--hexkit-muted); font-size: 9px; min-width: 34px; text-align: right; }
  .number-list { display: grid; gap: 4px; padding: 0 12px 11px; }
  .number-row { align-items: center; border-top: 1px solid var(--hexkit-border); display: grid; gap: 6px; grid-template-columns: 18px repeat(4, minmax(0, 1fr)); padding: 5px 0; }
  .number-sum { font-size: 11px; }
  .number-row span { display: flex; flex-direction: column; min-width: 0; text-align: right; }
  .number-row b { font-size: 10px; font-weight: 700; }
  .number-row small { color: var(--hexkit-muted); font-size: 8px; margin-top: 1px; }
  .number-status { align-items: flex-end; }
  .number-status .status-dot { margin-bottom: 2px; }
  .empty-cell { color: var(--hexkit-muted); padding: 12px; text-align: center; }
  .sr-only { clip: rect(0, 0, 0, 0); clip-path: inset(50%); height: 1px; overflow: hidden; position: absolute; white-space: nowrap; width: 1px; }
  .panel-actions { border-top: 1px solid var(--hexkit-border); display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 14px 14px; }
  .secondary-button { background: transparent; border: 1px solid var(--hexkit-border); border-radius: 8px; color: var(--hexkit-muted); font-size: 11px; padding: 7px 10px; }
  .secondary-button:hover, .secondary-button:focus-visible { background: var(--hexkit-surface); color: var(--hexkit-text); outline: none; }

  /* Bell curve  */
  .bell-curve-container { display: flex; flex-direction: column; gap: 8px; width: 100%; padding: 0 12px 11px; }
  .bell-legend { display: flex; flex-wrap: wrap; gap: 12px; padding: 4px 0; font-size: 10px; color: var(--hexkit-muted); }
  .bell-legend-item { display: flex; align-items: center; gap: 4px; }
  .bell-legend-color { width: 16px; height: 8px; border-radius: 2px; }
  .bell-legend-color.observed { background: var(--hexkit-accent); }
  .bell-legend-color.expected { background: var(--hexkit-text); opacity: 0.65; }
  .bell-legend-color.above { background: #42ae72; }
  .bell-legend-color.average { background: var(--hexkit-accent); }
  .bell-legend-color.below { background: #dc5f68; }
  .bell-bars { display: flex; flex-direction: column; gap: 4px; }
  .bell-bar { display: flex; align-items: center; gap: 8px; height: 22px; }
  .bell-label { font-weight: 700; font-size: 12px; color: var(--hexkit-text); width: 32px; text-align: right; flex-shrink: 0; padding-right: 8px; }
  .bell-track { flex: 1; height: 100%; background: var(--hexkit-surface-strong); border-radius: 4px; position: relative; overflow: hidden; min-width: 0; }
  .bell-fill-observed { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 4px; opacity: 0.95; transition: width 0.3s ease; }
  .bell-fill-expected { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--hexkit-text); opacity: 0.8; pointer-events: none; z-index: 3; }
  .bell-value { font-size: 10px; color: var(--hexkit-muted); min-width: 60px; text-align: right; font-variant-numeric: tabular-nums; padding-left: 8px; }
  .bell-ratio { font-size: 9px; color: var(--hexkit-accent); margin-left: 4px; white-space: nowrap; font-variant-numeric: tabular-nums; }

  .settings-panel { border-top: 1px solid var(--hexkit-border); padding-bottom: 14px; max-height: min(420px, 62dvh); overflow: auto; }
  .setting-list { padding: 0 14px; }
  .setting-row { align-items: flex-start; display: flex; gap: 10px; padding: 9px 0; }
  .setting-row input { accent-color: var(--hexkit-accent); flex: 0 0 auto; margin: 3px 0 0; }
  .setting-row > span { flex: 1 1 auto; min-width: 0; }
  .setting-row strong, .setting-row small { display: block; overflow-wrap: break-word; }
  .setting-row strong { font-size: 12px; }
  .setting-row small { color: var(--hexkit-muted); font-size: 11px; line-height: 1.35; margin-top: 2px; }
  .main-setting { border-bottom: 1px solid var(--hexkit-border); margin: 0 14px; padding: 0 0 10px; }
  .settings-note { color: var(--hexkit-muted); font-size: 10px; margin: 5px 14px 0; }
  .compact .panel { width: min(300px, calc(100vw - 32px)); font-size: 12px; }
  .compact .tab-bar { margin: 8px 8px; gap: 2px; }
  .compact .tab-button { font-size: 10.5px; padding: 5px 0; }
  .compact .dice-card, .compact .current-luck-container, .compact .turn-timer-card, .compact .robber-card, .compact .settings-panel { margin: 0 8px 6px; }
  .compact .panel-header { padding: 10px 12px 8px; }
  .compact .summary-card { padding: 8px 10px; }
  .compact .dice-card, .compact .current-luck-container, .compact .turn-timer-card { margin: 0 8px 6px; }
  .compact .summary-card, .compact .placeholder-card { margin: 0 8px 6px; }
  [data-panel-disabled="true"] .panel { display: none; }

  /* Minimized panel state */
  .panel.minimized > *:not(.panel-header) { display: none; }
  .panel.minimized { border-radius: 18px; }

  /* Reset position button in settings */
  .setting-row button.reset-position-button { margin-right: 10px; }

  @media (max-width: 480px) {
    .root { inset: 10px 10px auto auto; }
    .panel { max-height: calc(100vh - 62px); overflow: auto; }
  }
`;
