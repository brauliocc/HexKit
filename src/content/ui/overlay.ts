import type { DiceStats, DiceStatus, PlayerLuck } from "../../features/dice/types";
import type { TurnTimerStats, PlayerTurnStats } from "../../features/turn-timer/types";
import { formatDuration, formatDurationPrecise } from "../../features/turn-timer/statistics";
import type { Settings } from "../../shared/settings";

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
  { key: "integratedChatPanel", label: "Integrated chat panel", description: "Embed HexKit inside the Colonist chat panel (matches Colonist theme)." },
  { key: "turnTimerEnabled", label: "Turn timer", description: "Track how long each player takes per turn." },
];

export class HexKitOverlay {
  private readonly host: HTMLDivElement;
  private readonly shadow: ShadowRoot;
  private readonly root: HTMLDivElement;
  private readonly panel: HTMLDivElement;
  private readonly panelHeader: HTMLDivElement;
  private readonly settingsPanel: HTMLDivElement;
  private readonly status: HTMLParagraphElement;
  private readonly diceCount: HTMLElement;
  private readonly diceViewButton: HTMLButtonElement;
  private readonly diceView: HTMLDivElement;
  private readonly diceExplanation: HTMLParagraphElement;
  private readonly diceLegend: HTMLSpanElement;
  private readonly playerLuckCard: HTMLDivElement;
  private readonly playersTable: HTMLTableSectionElement;
  private readonly currentLuckContainer: HTMLDivElement;
  private readonly turnTimerCard: HTMLDivElement;
  private readonly turnTimerTable: HTMLTableSectionElement;
  private readonly currentTurnDisplay: HTMLDivElement;
  private readonly fullscreenButton: HTMLButtonElement;
  private readonly toggleButton: HTMLButtonElement;
  private readonly settingsButton: HTMLButtonElement;
  private readonly closeSettingsButton: HTMLButtonElement;
  private readonly minimizeButton: HTMLButtonElement;
  private readonly resetPositionButton: HTMLButtonElement;
  private readonly featureInputs = new Map<keyof Settings, HTMLInputElement>();
  private latestStats: DiceStats | null = null;
  private finalized = false;
  private diceViewMode: DiceViewMode = "table";
  private expanded = false;
  private settingsOpen = false;
  private colonistFullscreenObserver: MutationObserver | null = null;
  private colonistFullscreenButton: HTMLElement | null = null;
  private colonistFullscreenHandler: ((e: MouseEvent) => void) | null = null;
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
    this.settingsPanel = this.shadow.querySelector<HTMLDivElement>(".settings-panel")!;
    this.status = this.shadow.querySelector<HTMLParagraphElement>(".status")!;
    this.diceCount = this.shadow.querySelector<HTMLElement>(".dice-count")!;
    this.diceViewButton = this.shadow.querySelector<HTMLButtonElement>(".dice-view-button")!;
    this.diceView = this.shadow.querySelector<HTMLDivElement>(".dice-view")!;
    this.diceExplanation = this.shadow.querySelector<HTMLParagraphElement>(".dice-explanation")!;
    this.diceLegend = this.shadow.querySelector<HTMLSpanElement>(".dice-legend")!;
    this.playerLuckCard = this.shadow.querySelector<HTMLDivElement>(".player-luck-card")!;
    this.playersTable = this.shadow.querySelector<HTMLTableSectionElement>(".players-table-body")!;
    this.currentLuckContainer = this.shadow.querySelector<HTMLDivElement>(".current-luck-container")!;
    this.turnTimerCard = this.shadow.querySelector<HTMLDivElement>(".turn-timer-card")!;
    this.turnTimerTable = this.shadow.querySelector<HTMLTableSectionElement>(".turn-timer-table-body")!;
    this.currentTurnDisplay = this.shadow.querySelector<HTMLDivElement>(".current-turn-display")!;
    this.fullscreenButton = this.shadow.querySelector<HTMLButtonElement>(".fullscreen-button")!;
    this.toggleButton = this.shadow.querySelector<HTMLButtonElement>(".toggle-button")!;
    this.settingsButton = this.shadow.querySelector<HTMLButtonElement>(".settings-button")!;
    this.closeSettingsButton = this.shadow.querySelector<HTMLButtonElement>(".close-settings")!;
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
    this.settingsButton.addEventListener("click", () => this.toggleSettings());
    this.closeSettingsButton.addEventListener("click", () => this.closeSettings());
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

    this.update(settings);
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
    const maxY = Math.max(0, window.innerHeight - 160);
    this.panel.style.maxHeight = `calc(100dvh - ${Math.max(0, Math.min(newY, maxY)) + 16}px)`;

    const constrainedX = Math.max(0, Math.min(newX, maxX));
    const constrainedY = Math.max(0, Math.min(newY, maxY));

    this.panel.style.left = `${constrainedX}px`;
    this.panel.style.top = `${constrainedY}px`;
  }

  private onDragEnd(e: MouseEvent): void {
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

    this.settings = settings;
    this.root.toggleAttribute("data-panel-disabled", !settings.panelEnabled);
    if (!settings.panelEnabled) {
      this.expanded = false;
      this.panel.hidden = true;
      this.toggleButton.setAttribute("aria-expanded", "false");
    }
    this.root.classList.toggle("compact", settings.compactMode);
    // Exactly one luck card at a time: live during the game, end-game after
    // finalize. update() used to unhide both on every settings change.
    this.playerLuckCard.hidden = !settings.playerLuckEnabled || !this.finalized;
    this.currentLuckContainer.hidden = !settings.playerLuckEnabled || this.finalized;
    this.turnTimerCard.hidden = !settings.turnTimerEnabled;
    const diceCard = this.shadow.querySelector<HTMLElement>(".dice-card");
    if (diceCard) diceCard.hidden = !settings.diceTrackingEnabled;
    this.fullscreenButton.hidden = !settings.fullscreenEnabled;
    this.diceLegend.hidden = !settings.showDeviation;

    for (const [key, input] of this.featureInputs) {
      // featureInputs only contains boolean settings (checkboxes)
      const value = settings[key];
      if (typeof value === "boolean") {
        input.checked = value;
      }
    }

    if (this.latestStats) {
      this.renderDiceStats(this.latestStats);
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

    this.maybeOverrideColonistFullscreen();
  }

  private maybeOverrideColonistFullscreen(): void {
    // Clean up any existing override
    if (this.colonistFullscreenButton && this.colonistFullscreenHandler) {
      this.colonistFullscreenButton.removeEventListener("click", this.colonistFullscreenHandler, true);
      this.colonistFullscreenHandler = null;
      // Restore original display
      this.colonistFullscreenButton.style.display = "";
    }
    if (this.colonistFullscreenObserver) {
      this.colonistFullscreenObserver.disconnect();
      this.colonistFullscreenObserver = null;
    }

    // Only override if setting is enabled
    if (!this.settings.overrideFullscreenButton) {
      this.colonistFullscreenButton = null;
      return;
    }

    // Find Colonist's fullscreen button (might be an <img> inside a clickable wrapper)
    const findButton = (): HTMLElement | null => {
      for (const selector of COLONIST_CHAT_SELECTORS.fullscreenButton) {
        const el = document.querySelector<HTMLElement>(selector);
        if (el) {
          // If it's an img, find the clickable parent (button, div with click handler, etc.)
          if (el.tagName === "IMG") {
            const parent = el.closest('button, [role="button"], [onclick], [data-testid*="fullscreen"], div[class*="fullScreen"], div[class*="FullScreen"]') as HTMLElement | null;
            return parent ?? el;
          }
          return el;
        }
      }
      return null;
    };

    this.colonistFullscreenButton = findButton();
    if (this.colonistFullscreenButton) {
      // Add our click handler for native fullscreen (capture phase to intercept first)
      // Keep the button visible - we just want to change its behavior
      this.colonistFullscreenHandler = (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        void this.onFullscreen();
      };
      // Use capture phase to intercept before Colonist's handler
      this.colonistFullscreenButton.addEventListener("click", this.colonistFullscreenHandler, true);
    } else {
      // Watch for it to appear
      if (!this.colonistFullscreenObserver) {
        this.colonistFullscreenObserver = new MutationObserver(() => {
          this.maybeOverrideColonistFullscreen();
        });
        this.colonistFullscreenObserver.observe(document.body, { childList: true, subtree: true });
      }
    }
  }

  setSummaryState(state: string): void {
    const el = this.shadow.querySelector<HTMLElement>(".summary-state");
    if (el && el.textContent !== state) {
      el.textContent = state;
      // Clear stale subtext from the previous state.
      if (/integrated chat panel/i.test(this.status.textContent ?? "") === false) {
        this.status.textContent = "";
      }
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
    this.renderDiceStats(stats);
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
    this.finalized = finalized;
    // End-game luck card (finalized)
    this.playerLuckCard.hidden = !finalized || !this.settings.playerLuckEnabled;
    this.playersTable.innerHTML = players.length === 0
      ? `<tr><td class="empty-cell" colspan="4">No player-attributed rolls yet.</td></tr>`
      : players.map((player) => `
        <tr>
          <th scope="row">${escapeText(player.playerName)}</th>
          <td>${player.rolls}</td>
          <td>
            <strong>${player.total} / ${player.expectedTotal}</strong>
            <small class="luck-detail">avg ${player.average.toFixed(1)} · Δ ${formatSigned(player.deviation)} · z ${formatScore(player.zScore)}</small>
          </td>
          <td><span class="luck-label luck-${player.status}">${player.status === "insufficient" ? "too few rolls" : statusLabel(player.status)}</span></td>
        </tr>
      `).join("");

    // Current luck container (shows during game). Render into the body
    // element so the card heading is not wiped out.
    this.currentLuckContainer.hidden = finalized || !this.settings.playerLuckEnabled;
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
    this.turnTimerCard.hidden = false;

    // Current turn display
    if (stats.currentPlayer && stats.currentTurnStartTime) {
      const elapsed = Date.now() - stats.currentTurnStartTime;
      const minutes = Math.floor(elapsed / 60000);
      const seconds = Math.floor((elapsed % 60000) / 1000);
      this.currentTurnDisplay.innerHTML = `
        <div class="current-turn-active">
          <span class="current-turn-label">Current turn:</span>
          <strong class="current-turn-player">${escapeText(stats.currentPlayer)}</strong>
          <span class="current-turn-time">${minutes > 0 ? `${minutes}m ` : ""}${seconds}s</span>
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
          const avgTime = player.turnsTaken > 0 ? formatDurationPrecise(player.averageTimeMs) : "—";
          const totalTime = formatDuration(player.totalTimeMs);
          const minTime = player.turnsTaken > 0 ? formatDurationPrecise(player.minTimeMs) : "—";
          const maxTime = player.turnsTaken > 0 ? formatDurationPrecise(player.maxTimeMs) : "—";
          return `
            <tr class="${rowClass}">
              <th scope="row">${escapeText(player.playerName)}${isCurrent ? ' <span class="current-badge">●</span>' : ""}</th>
              <td>${player.turnsTaken}</td>
              <td>${avgTime}</td>
              <td>${totalTime}</td>
              <td>${minTime}</td>
              <td>${maxTime}</td>
            </tr>
          `;
        }).join("");
  }

  setFullscreenState(active: boolean): void {
    this.fullscreenButton.textContent = active ? "Exit fullscreen" : "Fullscreen";
    this.fullscreenButton.setAttribute("aria-pressed", String(active));
  }

  refreshTheme(): void {
    const rootStyle = getComputedStyle(document.documentElement);
    const bodyStyle = document.body ? getComputedStyle(document.body) : undefined;
    const themeHint = document.documentElement.dataset.theme ?? document.body?.dataset.theme;
    const background = rootStyle.backgroundColor || bodyStyle?.backgroundColor || "";
    const isDark = themeHint?.toLowerCase().includes("dark") || looksDark(background) || (
      !themeHint && window.matchMedia("(prefers-color-scheme: dark)").matches
    );

    this.host.dataset.theme = isDark ? "dark" : "light";
  }

  private toggleExpanded(): void {
    if (!this.settings.panelEnabled) {
      // The HK button is the way back: re-enable and open the panel instead
      // of leaving the user trapped with only the options page.
      this.expanded = true;
      this.panel.hidden = false;
      this.toggleButton.setAttribute("aria-expanded", "true");
      void this.onSettingsPatch({ panelEnabled: true });
      return;
    }
    this.expanded = !this.expanded;
    this.panel.hidden = !this.expanded;
    this.toggleButton.setAttribute("aria-expanded", String(this.expanded));
  }

  private toggleSettings(): void {
    this.settingsOpen = !this.settingsOpen;
    this.settingsPanel.hidden = !this.settingsOpen;
    this.settingsButton.setAttribute("aria-expanded", String(this.settingsOpen));
  }

  private closeSettings(): void {
    this.settingsOpen = false;
    this.settingsPanel.hidden = true;
    this.settingsButton.setAttribute("aria-expanded", "false");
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
            <p class="dice-explanation">Now = observed count across all tracked players. Expected = total tracked rolls × the standard 2d6 chance for that sum.</p>
            <div class="dice-view">
              <div class="table-wrap"><table><thead><tr><th scope="col">Sum</th><th scope="col">Now</th><th scope="col">Expected</th><th scope="col">Chance</th><th scope="col">Δ / status</th></tr></thead><tbody><tr><td class="empty-cell" colspan="5">Waiting for a visible dice event.</td></tr></tbody></table></div>
            </div>
          </div>
          <div class="player-luck-card" hidden>
            <div class="dice-card-heading">
              <div>
                <span class="summary-label">End-game luck</span>
                <strong>Player roll summary</strong>
              </div>
            </div>
            <div class="table-wrap">
              <table>
                <thead><tr><th scope="col">Player</th><th scope="col">Rolls</th><th scope="col">Total / expected</th><th scope="col">Result</th></tr></thead>
                <tbody class="players-table-body"></tbody>
              </table>
            </div>
          </div>
          <div class="current-luck-container" hidden>
            <div class="dice-card-heading">
              <div>
                <span class="summary-label">Current luck</span>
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
                <thead><tr><th scope="col">Player</th><th scope="col">Turns</th><th scope="col">Avg time</th><th scope="col">Total time</th><th scope="col">Min</th><th scope="col">Max</th></tr></thead>
                <tbody class="turn-timer-table-body"></tbody>
              </table>
            </div>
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
              <button class="close-settings" type="button" aria-label="Close settings">×</button>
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
          </div>
        </section>
      </div>
    `;
  }
}

export class IntegratedChatPanel {
  private readonly host: HTMLDivElement;
  private readonly viewTabs: HTMLDivElement;
  private readonly chatTab: HTMLButtonElement;
  private readonly diceTab: HTMLButtonElement;
  private readonly turnTimerTab: HTMLButtonElement;
  private readonly chatView: HTMLDivElement;
  private readonly diceView: HTMLDivElement;
  private readonly turnTimerView: HTMLDivElement;
  private readonly diceViewButton: HTMLButtonElement;
  private readonly diceExplanation: HTMLParagraphElement;
  private readonly playerLuckContainer: HTMLDivElement;
  private readonly currentLuckContainer: HTMLDivElement;
  private readonly turnTimerContainer: HTMLDivElement;
  private readonly currentTurnDisplay: HTMLDivElement;
  private readonly turnTimerTable: HTMLTableSectionElement;
  private readonly status: HTMLParagraphElement;
  private readonly chatMessagesContainer: HTMLDivElement;
  private latestStats: DiceStats | null = null;
  private diceViewMode: DiceViewMode = "bell"; // Default to bell curve
  private currentView: "chat" | "dice" | "turn-timer" = "chat";
  private chatContainer: HTMLElement | null = null;
  private virtualContainer: HTMLElement | null = null;
  private virtualScroller: HTMLElement | null = null;
  private chatBottomContainer: HTMLElement | null = null;
  private originalVirtualContainerDisplay: string = "";
  private chatSyncObserver: MutationObserver | null = null;
  private minimized: boolean = false;
  private chatMinimizeObserver: MutationObserver | null = null;
  private chatDiscoveryTimer: number | null = null;
  private chatDiscoveryObserver: MutationObserver | null = null;
  private isMounted: boolean = false;
  private syncTimer: number | null = null;

  constructor(
    private settings: Settings,
    private readonly onSettingsPatch: SettingsPatchHandler,
    private readonly onReset: OverlayActionHandler = () => undefined,
    private readonly onFinalize: OverlayActionHandler = () => undefined,
    private readonly onFullscreen: OverlayActionHandler = () => undefined,
    private readonly onMountState: (mounted: boolean) => void = () => undefined,
  ) {
    this.host = document.createElement("div");
    this.host.id = "hexkit-integrated-host";
    this.host.setAttribute("aria-label", "HexKit for Colonist (Integrated)");
    this.host.innerHTML = this.template();

    this.viewTabs = this.host.querySelector<HTMLDivElement>(".hk-view-tabs")!;
    this.chatTab = this.host.querySelector<HTMLButtonElement>(".hk-chat-tab")!;
    this.diceTab = this.host.querySelector<HTMLButtonElement>(".hk-dice-tab")!;
    this.turnTimerTab = this.host.querySelector<HTMLButtonElement>(".hk-turn-timer-tab")!;
    this.chatView = this.host.querySelector<HTMLDivElement>(".hk-chat-view")!;
    this.diceView = this.host.querySelector<HTMLDivElement>(".hk-dice-view")!;
    this.turnTimerView = this.host.querySelector<HTMLDivElement>(".hk-turn-timer-view")!;
    this.diceViewButton = this.host.querySelector<HTMLButtonElement>(".hk-dice-view-button")!;
    this.diceExplanation = this.host.querySelector<HTMLParagraphElement>(".hk-dice-explanation")!;
    this.playerLuckContainer = this.host.querySelector<HTMLDivElement>(".hk-player-luck")!;
    this.currentLuckContainer = this.host.querySelector<HTMLDivElement>(".hk-current-luck")!;
    this.turnTimerContainer = this.host.querySelector<HTMLDivElement>(".hk-turn-timer-container")!;
    this.currentTurnDisplay = this.host.querySelector<HTMLDivElement>(".hk-current-turn-display")!;
    this.turnTimerTable = this.host.querySelector<HTMLTableSectionElement>(".hk-turn-timer-table-body")!;
    this.status = this.host.querySelector<HTMLParagraphElement>(".hk-status")!;
    this.chatMessagesContainer = this.host.querySelector<HTMLDivElement>(".hk-chat-messages")!;

    this.chatTab.addEventListener("click", () => this.switchView("chat"));
    this.diceTab.addEventListener("click", () => this.switchView("dice"));
    this.turnTimerTab.addEventListener("click", () => this.switchView("turn-timer"));
    this.diceViewButton.addEventListener("click", () => this.cycleDiceView());
    this.host.querySelectorAll<HTMLButtonElement>(".hk-reset").forEach((b) => b.addEventListener("click", () => this.onReset()));
    this.host.querySelectorAll<HTMLButtonElement>(".hk-finalize").forEach((b) => b.addEventListener("click", () => this.onFinalize()));

    this.findChatContainer();
    this.switchView("chat"); // Start with chat view
    this.update(settings);
  }

  private findChatContainer(): boolean {
    for (const selector of COLONIST_CHAT_SELECTORS.container) {
      this.chatContainer = document.querySelector<HTMLElement>(selector);
      if (this.chatContainer && !this.chatContainer.closest("#hexkit-overlay-host, #hexkit-integrated-host")) break;
      this.chatContainer = null;
    }

    if (!this.chatContainer) {
      // Real-DOM fallbacks (live: class selectors matched nothing visible):
      // 1) chat input by placeholder, walk up to a container with a feed/header
      const input = Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"))
        .find((el) => /message|chat/i.test(el.placeholder ?? "") &&
          !el.closest("#hexkit-overlay-host, #hexkit-integrated-host"));
      if (input) {
        this.chatBottomContainer = input.parentElement;
        let node: HTMLElement | null = input.parentElement;
        for (let depth = 0; depth < 6 && node?.parentElement; depth++) {
          node = node.parentElement;
          if (node.querySelector("[data-index]") || /chat/i.test(node.className?.toString() ?? "")) {
            this.chatContainer = node;
            break;
          }
        }
        this.chatContainer ??= input.parentElement?.parentElement ?? null;
      }
    }

    if (!this.chatContainer) {
      // 2) virtualized feed rows: container is an ancestor of [data-index]
      const row = document.querySelector<HTMLElement>("[data-index]");
      let node: HTMLElement | null = row?.parentElement ?? null;
      for (let depth = 0; depth < 5 && node?.parentElement; depth++) {
        if (/chat|virtual|feed|log/i.test(node.className?.toString() ?? "")) break;
        node = node.parentElement;
      }
      this.chatContainer = node;
    }

    if (this.chatContainer) {
      for (const selector of COLONIST_CHAT_SELECTORS.virtualContainer) {
        this.virtualContainer = this.chatContainer.querySelector<HTMLElement>(selector);
        if (this.virtualContainer) break;
      }
      for (const selector of COLONIST_CHAT_SELECTORS.virtualScroller) {
        this.virtualScroller = this.virtualContainer?.querySelector<HTMLElement>(selector) ?? this.chatContainer.querySelector<HTMLElement>(selector);
        if (this.virtualScroller) break;
      }
      if (!this.virtualContainer) {
        // Feed element = parent of virtualized rows, if any.
        const row = this.chatContainer.querySelector<HTMLElement>("[data-index]");
        this.virtualContainer = row?.parentElement ?? null;
        this.virtualScroller ??= this.virtualContainer;
      }
      for (const selector of COLONIST_CHAT_SELECTORS.chatBottomContainer) {
        const found = this.chatContainer.querySelector<HTMLElement>(selector);
        if (found) { this.chatBottomContainer = found; break; }
      }
      this.watchChatMinimize();
      return true;
    }

    return false;
  }

  private watchForChatContainer(): void {
    // Enabling pre-game (homepage) must mount when the game chat appears,
    // without an off/on toggle. Observe DOM until mounted.
    if (this.chatDiscoveryObserver || this.isMounted || !this.settings.integratedChatPanel) return;
    this.chatDiscoveryObserver = new MutationObserver(() => {
      if (!this.settings.integratedChatPanel || this.isMounted) return;
      if (this.findChatContainer()) this.mount();
    });
    this.chatDiscoveryObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  private scheduleChatDiscovery(): void {
    this.watchForChatContainer();
    if (this.chatDiscoveryTimer !== null) return;
    this.chatDiscoveryTimer = window.setTimeout(() => {
      this.chatDiscoveryTimer = null;
      if (!this.settings.integratedChatPanel || this.isMounted) return;
      if (this.findChatContainer()) {
        this.mount();
      } else {
        this.scheduleChatDiscovery();
      }
    }, 1000);
  }

  private watchChatMinimize(): void {
    if (this.chatMinimizeObserver) {
      this.chatMinimizeObserver.disconnect();
    }
    if (!this.chatContainer) return;

    this.chatMinimizeObserver = new MutationObserver(() => {
      if (!this.chatContainer) return;
      const cls = this.chatContainer.className?.toString() ?? "";
      const isMinimized = /minimized|collapsed/i.test(cls) &&
        !this.chatContainer.classList.contains(COLONIST_CHAT_SELECTORS.maximizedClass);

      if (isMinimized && !this.minimized) {
        // Chat was minimized - hide our panel but keep it mounted
        this.minimized = true;
        this.host.style.display = "none";
      } else if (!isMinimized && this.minimized) {
        // Chat was maximized - show our panel again
        this.minimized = false;
        if (this.settings.integratedChatPanel) {
          this.host.style.display = "flex";
        }
      }
    });

    this.chatMinimizeObserver.observe(this.chatContainer, {
      attributes: true,
      attributeFilter: ["class"]
    });
  }

  private ensureChatContainerFound(): void {
    if (!this.chatContainer || !this.virtualScroller) {
      this.findChatContainer();
    }
  }

  mount(): void {
    if (this.host.isConnected) return;
    this.ensureChatContainerFound();

    if (!this.chatContainer) {
      // No game chat on this page yet (e.g. homepage/lobby). Stay unmounted,
      // keep looking, and tell the floating panel so enabling this is never
      // a silent no-op (live bug).
      this.onMountState(false);
      this.scheduleChatDiscovery();
      return;
    }

    this.originalVirtualContainerDisplay = this.virtualContainer?.style.display || "";

    // Mount before the chat input so Colonist's own input stays visible and
    // usable below the panel. The old code hid the bottom container, which
    // removed the only way to send chat messages.
    if (this.chatBottomContainer && this.chatBottomContainer.parentElement === this.chatContainer) {
      this.chatContainer.insertBefore(this.host, this.chatBottomContainer);
    } else {
      this.chatContainer.appendChild(this.host);
    }
    this.isMounted = true;
    this.chatDiscoveryObserver?.disconnect();
    this.chatDiscoveryObserver = null;
    this.minimized = false;
    this.host.style.display = "";

    // Sync existing messages, then hide Colonist's virtualized list (our
    // chat view mirrors it).
    this.syncChatMessages();
    if (this.virtualContainer) this.virtualContainer.style.display = "none";
    this.onMountState(true);
    this.startChatSync();
    this.scheduleSync();
    this.refreshTheme();

    // Ensure dice view is scrollable and stats are rendered if we have them
    if (this.latestStats) {
      this.renderDiceStats(this.latestStats);
    }
  }

  private scheduleSync(): void {
    if (this.syncTimer !== null) return;
    this.syncTimer = window.setTimeout(() => {
      this.syncTimer = null;
      if (this.isMounted && this.currentView === "chat") {
        this.syncChatMessages();
      }
    }, 300);
  }

  private startChatSync(): void {
    if (this.chatSyncObserver) return;

    // Watch both virtualScroller and virtualContainer for new messages
    const targets: HTMLElement[] = [];
    if (this.virtualScroller) targets.push(this.virtualScroller);
    if (this.virtualContainer) targets.push(this.virtualContainer);
    if (targets.length === 0 && this.chatContainer) targets.push(this.chatContainer);
    if (targets.length === 0) {
      return;
    }

    this.chatSyncObserver = new MutationObserver(() => {
      if (this.currentView === "chat") {
        this.scheduleSync();
      }
    });

    for (const target of targets) {
      this.chatSyncObserver.observe(target, {
        childList: true,
        subtree: true,
        characterData: true
      });
    }


    // Initial sync
    this.syncChatMessages();

    // Also periodically sync in case virtualized list loads messages lazily
    this.startPeriodicSync();
  }

  private periodicSyncTimer: number | null = null;

  private startPeriodicSync(): void {
    if (this.periodicSyncTimer !== null) return;
    this.periodicSyncTimer = window.setInterval(() => {
      if (this.currentView === "chat" && this.isMounted) {
        this.syncChatMessages();
      }
    }, 2000);
  }

  private stopPeriodicSync(): void {
    if (this.periodicSyncTimer !== null) {
      window.clearInterval(this.periodicSyncTimer);
      this.periodicSyncTimer = null;
    }
  }

  private syncChatMessages(): void {
    if (!this.chatMessagesContainer || !this.host.isConnected) return;

    // Check both virtualScroller and virtualContainer for messages
    // (virtualized list might render in either depending on Colonist version)
    const sources = [this.virtualScroller, this.virtualContainer, this.chatContainer].filter(Boolean) as HTMLElement[];
    if (sources.length === 0 && !document.querySelector("[data-index]")) {
      return;
    }
    if (sources.length === 0) sources.push(document.body);

    let messages: NodeListOf<Element> | null = null;
    let sourceUsed: HTMLElement | null = null;
    for (const source of sources) {
      const found = source.querySelectorAll('[data-index]');
      if (found.length > 0) {
        messages = found;
        sourceUsed = source;
        break;
      }
    }

    if (messages && messages.length > 0) {
      this.chatMessagesContainer.innerHTML = "";
      messages.forEach((msg) => {
        const clone = msg.cloneNode(true) as HTMLElement;
        // Remove virtual scroller specific attributes/styles that might interfere
        clone.style.position = "";
        clone.style.top = "";
        clone.style.left = "";
        clone.style.height = "";
        this.chatMessagesContainer.appendChild(clone);
      });

      // Auto-scroll to bottom for new messages
      this.chatMessagesContainer.scrollTop = this.chatMessagesContainer.scrollHeight;

      // Remove loading placeholder if present
      const loadingPlaceholder = this.chatMessagesContainer.querySelector(".empty-cell");
      if (loadingPlaceholder && this.chatMessagesContainer.children.length > 1) {
        loadingPlaceholder.remove();
      }
    } else if (this.chatContainer) {
      const rows = Array.from(this.chatContainer.children)
        .filter((el) => el !== this.host && (el.textContent ?? "").trim().length > 0);
      if (rows.length === 0) {
        this.chatMessagesContainer.innerHTML = '<p class="empty-cell">No chat messages yet.</p>';
      } else if (rows.length > 0) {
        this.chatMessagesContainer.innerHTML = rows
          .map((el) => `<div class="hk-chat-row">${escapeText((el.textContent ?? "").trim())}</div>`)
          .join("");
      }
    }
  }

  unmount(): void {
    if (this.chatSyncObserver) {
      this.chatSyncObserver.disconnect();
      this.chatSyncObserver = null;
    }
    if (this.chatMinimizeObserver) {
      this.chatMinimizeObserver.disconnect();
      this.chatMinimizeObserver = null;
    }
    if (this.chatDiscoveryTimer !== null) {
      window.clearTimeout(this.chatDiscoveryTimer);
      this.chatDiscoveryTimer = null;
    }
    this.stopPeriodicSync();

    if (this.syncTimer !== null) {
      window.clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }

    // Restore Colonist's original chat UI
    if (this.virtualContainer) {
      this.virtualContainer.style.display = this.originalVirtualContainerDisplay || "";
    }

    if (this.host.isConnected) {
      this.host.remove();
    }
    this.isMounted = false;
  }

  update(settings: Settings): void {
    this.settings = settings;

    if (settings.integratedChatPanel && !this.isMounted) {
      this.watchForChatContainer();
      this.mount();
    } else if (!settings.integratedChatPanel && this.isMounted) {
      this.unmount();
    } else if (settings.integratedChatPanel && this.isMounted) {
      this.host.style.display = "";
    }

    // The turn-timer tab follows the setting, not whether stats have arrived.
    this.turnTimerTab.hidden = !settings.turnTimerEnabled;
    this.turnTimerContainer.hidden = !settings.turnTimerEnabled;
    if (!settings.turnTimerEnabled && this.currentView === "turn-timer") {
      this.switchView("chat");
    }

    if (this.latestStats) {
      this.renderDiceStats(this.latestStats);
    }
  }

  setStatus(message: string): void {
    this.host.querySelectorAll<HTMLElement>(".hk-status").forEach((el) => { el.textContent = message; });
  }

  setDiceStats(stats: DiceStats): void {
    this.latestStats = stats;
    this.renderDiceStats(stats);
  }

  private renderDiceStats(stats: DiceStats): void {
    const { showObservedCounts, showExpectedCounts, showDeviation } = this.settings;
    this.diceViewButton.textContent = `View: ${viewLabel(this.diceViewMode)}`;
    this.diceViewButton.title = "Cycle dice view: table, bars, numbers, or bell curve";
    this.diceExplanation.textContent = explanationText(showObservedCounts, showExpectedCounts, showDeviation);

    // Render into the inner container only: writing to .hk-dice-view wiped
    // the header, view button, luck sections and actions (mock-verified).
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

  private switchView(view: "chat" | "dice" | "turn-timer"): void {
    this.currentView = view;
    this.chatTab.classList.toggle("active", view === "chat");
    this.diceTab.classList.toggle("active", view === "dice");
    this.turnTimerTab.classList.toggle("active", view === "turn-timer");
    this.chatTab.setAttribute("aria-selected", view === "chat" ? "true" : "false");
    this.diceTab.setAttribute("aria-selected", view === "dice" ? "true" : "false");
    this.turnTimerTab.setAttribute("aria-selected", view === "turn-timer" ? "true" : "false");
    this.chatView.style.display = view === "chat" ? "flex" : "none";
    this.diceView.style.display = view === "dice" ? "flex" : "none";
    this.turnTimerView.style.display = view === "turn-timer" ? "flex" : "none";

    if (view === "chat") {
      // Sync chat messages when switching to chat view
      this.syncChatMessages();
      // Ensure chat messages container is scrollable
      this.chatMessagesContainer.style.overflow = "auto";
      this.chatMessagesContainer.style.maxHeight = "none"; // Let flex handle it
    } else if (view === "dice") {
      // Ensure stats are rendered when switching to dice view
      if (this.latestStats) {
        this.renderDiceStats(this.latestStats);
      }
      // Ensure dice view inner is scrollable - flex layout handles height
      const diceViewInner = this.diceView.querySelector<HTMLDivElement>(".hk-dice-view-inner");
      if (diceViewInner) {
        diceViewInner.style.overflow = "auto";
        diceViewInner.style.minHeight = "0";
      }
    } else if (view === "turn-timer") {
      // Turn timer view - stats will be rendered via setTurnTimerStats
      // Ensure turn timer view inner is scrollable
      const turnTimerViewInner = this.turnTimerView.querySelector<HTMLDivElement>(".hk-turn-timer-inner");
      if (turnTimerViewInner) {
        turnTimerViewInner.style.overflow = "auto";
        turnTimerViewInner.style.minHeight = "0";
      }
    }
  }

  setPlayerLuck(players: PlayerLuck[], finalized = true): void {
    // End-game luck (finalized)
    this.playerLuckContainer.hidden = !finalized || !this.settings.playerLuckEnabled;
    const playerLuckBody = this.playerLuckContainer.querySelector<HTMLElement>(".hk-player-luck-body") ?? this.playerLuckContainer;
    playerLuckBody.innerHTML = players.length === 0
      ? `<div class="empty-cell">No player-attributed rolls yet.</div>`
      : players.map((player) => `
        <div class="luck-row">
          <strong>${escapeText(player.playerName)}</strong>
          <span>${player.rolls} rolls</span>
          <span class="luck-detail">avg ${player.average.toFixed(1)} · Δ ${formatSigned(player.deviation)} · z ${formatScore(player.zScore)}</span>
          <span class="luck-label luck-${player.status}">${player.status === "insufficient" ? "too few rolls" : statusLabel(player.status)}</span>
        </div>
      `).join("");

    // Current luck (during game)
    this.currentLuckContainer.hidden = finalized || !this.settings.playerLuckEnabled;
    const currentLuckBody = this.currentLuckContainer.querySelector<HTMLElement>(".hk-current-luck-body") ?? this.currentLuckContainer;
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

  setFullscreenState(active: boolean): void {
    // No fullscreen button in integrated panel
  }

  setTurnTimerStats(stats: TurnTimerStats): void {
    if (!this.settings.turnTimerEnabled) {
      this.turnTimerContainer.hidden = true;
      this.turnTimerTab.hidden = true;
      return;
    }
    this.turnTimerContainer.hidden = false;
    this.turnTimerTab.hidden = false;

    // Current turn display
    if (stats.currentPlayer && stats.currentTurnStartTime) {
      const elapsed = Date.now() - stats.currentTurnStartTime;
      const minutes = Math.floor(elapsed / 60000);
      const seconds = Math.floor((elapsed % 60000) / 1000);
      this.currentTurnDisplay.innerHTML = `
        <div class="hk-current-turn-active">
          <span class="hk-current-turn-label">Current turn:</span>
          <strong class="hk-current-turn-player">${escapeText(stats.currentPlayer)}</strong>
          <span class="hk-current-turn-time">${minutes > 0 ? `${minutes}m ` : ""}${seconds}s</span>
          <span class="hk-current-turn-number">(Turn #${stats.currentTurnNumber})</span>
        </div>
      `;
    } else {
      this.currentTurnDisplay.innerHTML = `
        <div class="hk-current-turn-waiting">
          <span class="hk-current-turn-label">Waiting for turn data...</span>
        </div>
      `;
    }

    // Player stats table
    this.turnTimerTable.innerHTML = stats.players.length === 0
      ? `<tr><td class="empty-cell" colspan="6">No turn data recorded yet.</td></tr>`
      : stats.players.map((player) => {
          const isCurrent = player.isCurrentTurn;
          const rowClass = isCurrent ? "hk-current-turn-row" : "";
          const avgTime = player.turnsTaken > 0 ? formatDurationPrecise(player.averageTimeMs) : "—";
          const totalTime = formatDuration(player.totalTimeMs);
          const minTime = player.turnsTaken > 0 ? formatDurationPrecise(player.minTimeMs) : "—";
          const maxTime = player.turnsTaken > 0 ? formatDurationPrecise(player.maxTimeMs) : "—";
          return `
            <tr class="${rowClass}">
              <th scope="row">${escapeText(player.playerName)}${isCurrent ? ' <span class="hk-current-badge">●</span>' : ""}</th>
              <td>${player.turnsTaken}</td>
              <td>${avgTime}</td>
              <td>${totalTime}</td>
              <td>${minTime}</td>
              <td>${maxTime}</td>
            </tr>
          `;
        }).join("");
  }

  refreshTheme(): void {
    const rootStyle = getComputedStyle(document.documentElement);
    const bodyStyle = document.body ? getComputedStyle(document.body) : undefined;
    const themeHint = document.documentElement.dataset.theme ?? document.body?.dataset.theme;
    const background = rootStyle.backgroundColor || bodyStyle?.backgroundColor || "";
    const isDark = themeHint?.toLowerCase().includes("dark") || looksDark(background) || (
      !themeHint && window.matchMedia("(prefers-color-scheme: dark)").matches
    );

    this.host.dataset.theme = isDark ? "dark" : "light";
  }

  private template(): string {
    return `
      <style>${INTEGRATED_STYLES}</style>
      <div class="hk-root">
        <div class="hk-view-tabs" role="tablist">
          <button class="hk-chat-tab" role="tab" aria-selected="true" type="button">💬 Chat</button>
          <button class="hk-dice-tab" role="tab" aria-selected="false" type="button">🎲 Dice</button>
          <button class="hk-turn-timer-tab" role="tab" aria-selected="false" type="button" hidden>⏱ Turn Timer</button>
        </div>

        <div class="hk-chat-view" role="tabpanel">
          <div class="hk-chat-messages">
            <p class="empty-cell hk-loading-placeholder">No chat messages yet.</p>
          </div>
        </div>

        <div class="hk-dice-view" role="tabpanel" style="display: none;">
          <header class="hk-dice-header">
            <span>Dice Statistics</span>
            <button class="hk-dice-view-button" type="button" title="Cycle dice view">View: bell curve</button>
          </header>
          <p class="hk-dice-explanation">Now = observed count across all tracked players. Expected = total tracked rolls × the standard 2d6 chance for that sum.</p>
          <div class="hk-dice-view-inner"></div>

          <div class="hk-current-luck" hidden>
            <div class="hk-section-header">Current Luck</div>
            <div class="hk-current-luck-body"></div>
          </div>

          <div class="hk-player-luck" hidden>
            <div class="hk-section-header">End-Game Luck</div>
            <div class="hk-player-luck-body"></div>
          </div>

          <div class="hk-actions">
            <button class="hk-action hk-finalize" type="button">Finalize Game</button>
            <button class="hk-action hk-reset" type="button">Reset Data</button>
          </div>
          <p class="hk-status">Ready</p>
        </div>

        <div class="hk-turn-timer-view" role="tabpanel" style="display: none;">
          <header class="hk-dice-header">
            <span>Turn Timer</span>
          </header>
          <p class="hk-dice-explanation">Time tracked per turn, from turn start until the next player. Current turn updates live.</p>
          <div class="hk-turn-timer-container" hidden>
            <div class="hk-current-turn-display hk-current-turn-waiting">Waiting for turn data...</div>
            <div class="hk-turn-timer-inner">
              <table>
                <thead><tr><th scope="col">Player</th><th scope="col">Turns</th><th scope="col">Avg time</th><th scope="col">Total time</th><th scope="col">Min</th><th scope="col">Max</th></tr></thead>
                <tbody class="hk-turn-timer-table-body"></tbody>
              </table>
            </div>
          </div>

          <div class="hk-actions">
            <button class="hk-action hk-finalize" type="button">Finalize Game</button>
            <button class="hk-action hk-reset" type="button">Reset Data</button>
          </div>
          <p class="hk-status">Ready</p>
        </div>
      </div>
    `;
  }
}

const INTEGRATED_STYLES = `
  #hexkit-integrated-host { display: flex; flex-direction: column; flex: 1; min-height: 0; }
  .hk-root {
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13px;
    background: var(--colonist-bg);
    color: var(--colonist-text);
    border-radius: 0;
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }

   .hk-view-tabs { max-width: 100%; overflow: hidden; }
  .hk-view-tabs button { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; padding: 6px 2px; }
  .hk-view-tabs {
    display: flex;
    background: var(--colonist-beige);
    border-bottom: 1px solid var(--colonist-border);
    padding: 4px;
    gap: 4px;
    flex-shrink: 0;
  }

  .hk-chat-tab,
  .hk-dice-tab {
    flex: 1;
    padding: 10px 12px;
    background: transparent;
    border: none;
    border-radius: 6px;
    color: var(--colonist-muted);
    font-weight: 600;
    font-size: 13px;
    cursor: pointer;
    transition: all 0.15s ease;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }

  .hk-chat-tab:hover,
  .hk-dice-tab:hover {
    background: var(--colonist-beige-dark);
    color: var(--colonist-text);
  }

  .hk-chat-tab.active,
  .hk-dice-tab.active {
    background: var(--colonist-bg);
    color: var(--colonist-accent);
    box-shadow: 0 2px 4px rgba(0,0,0,0.1);
  }

  .hk-chat-view,
  .hk-dice-view, .hk-turn-timer-view { overflow-y: auto; min-height: 0; }
  .hk-dice-view {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  /* Chat view - messages scroll within */
  .hk-chat-view {
    overflow: hidden;
  }
  .hk-chat-messages {
    flex: 1;
    overflow: auto;
    min-height: 0;
    padding: 8px 12px;
  }

  /* Dice view - fixed header/explanation, scrollable content */
  .hk-dice-view {
    display: flex;
    flex-direction: column;
  }
  .hk-dice-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-weight: 700;
    font-size: 12px;
    color: var(--colonist-muted);
    flex-shrink: 0;
    padding: 8px 12px 4px;
    border-bottom: 1px solid var(--colonist-border);
  }

  .hk-dice-view-button {
    background: var(--colonist-accent-soft);
    border: 1px solid transparent;
    border-radius: 6px;
    color: var(--colonist-text);
    font-size: 10px;
    font-weight: 700;
    padding: 4px 8px;
    cursor: pointer;
  }

  .hk-dice-view-button:hover {
    border-color: var(--colonist-accent);
  }

  .hk-dice-explanation {
    font-size: 10px;
    color: var(--colonist-muted);
    line-height: 1.4;
    margin: 0;
    flex-shrink: 0;
    padding: 4px 12px 8px;
  }

  .hk-dice-view-inner {
    flex: 1;
    overflow: auto;
    min-height: 0;
    padding: 0 12px 8px;
  }

  .hk-section-header {
    font-weight: 700;
    font-size: 12px;
    color: var(--colonist-muted);
    margin: 0 0 8px 0;
    flex-shrink: 0;
    padding: 0 12px;
  }

  /* Current luck (during game) */
  .hk-current-luck {
    flex-shrink: 0;
    padding: 8px 12px 0;
    border-top: 1px solid var(--colonist-border);
  }
  .hk-current-luck[hidden] { display: none; }
  .hk-current-luck-body {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 200px;
    overflow: auto;
    padding: 0 12px 8px;
  }

  /* End-game luck (finalized) */
  .hk-player-luck {
    flex-shrink: 0;
    padding: 8px 12px 0;
    border-top: 1px solid var(--colonist-border);
  }
  .hk-player-luck[hidden] { display: none; }
  .hk-player-luck-body {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 200px;
    overflow: auto;
    padding: 0 12px 8px;
  }

  .luck-row {
    display: grid;
    grid-template-columns: 1fr auto auto auto;
    gap: 8px;
    padding: 8px;
    background: var(--colonist-surface);
    border-radius: 6px;
    font-size: 11px;
    align-items: center;
  }

  .luck-row strong {
    color: var(--colonist-text);
  }

  .luck-row span {
    color: var(--colonist-muted);
  }

  .luck-detail {
    font-size: 9px;
    white-space: nowrap;
  }

  .luck-label {
    font-weight: 700;
    font-size: 10px;
    padding: 2px 6px;
    border-radius: 4px;
  }

  .luck-above { background: var(--colonist-green); color: white; }
  .luck-below { background: var(--colonist-red); color: white; }
  .luck-average, .luck-insufficient { background: var(--colonist-accent); color: white; }

  .hk-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 8px 12px 0;
    border-top: 1px solid var(--colonist-border);
    flex-shrink: 0;
  }

  .hk-action {
    flex: 1;
    min-width: 80px;
    padding: 8px 10px;
    background: transparent;
    border: 1px solid var(--colonist-border);
    border-radius: 6px;
    color: var(--colonist-muted);
    font-size: 11px;
    cursor: pointer;
  }

  .hk-action:hover {
    background: var(--colonist-surface);
    color: var(--colonist-text);
    border-color: var(--colonist-accent);
  }

  .hk-status {
    font-size: 11px;
    color: var(--colonist-muted);
    margin: 0;
    padding: 8px 12px 0;
    border-top: 1px solid var(--colonist-border);
    flex-shrink: 0;
  }

  .empty-cell {
    color: var(--colonist-muted);
    padding: 12px;
    text-align: center;
    font-size: 11px;
  }

  /* ===== Improved Table View (compact, data-dense, color-coded) ===== */
  .hk-dice-view-inner .table-wrap {
    overflow: auto;
  }

  .hk-dice-view-inner table {
    border-collapse: collapse;
    font-size: 11px;
    width: 100%;
  }

  .hk-dice-view-inner th,
  .hk-dice-view-inner td {
    border-top: 1px solid var(--colonist-border);
    padding: 5px 8px;
    text-align: right;
    vertical-align: middle;
  }

  .hk-dice-view-inner th:first-child,
  .hk-dice-view-inner td:first-child {
    text-align: left;
    padding-left: 8px;
  }

  .hk-dice-view-inner th:last-child,
  .hk-dice-view-inner td:last-child {
    padding-right: 8px;
  }

  .hk-dice-view-inner thead th {
    color: var(--colonist-muted);
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    white-space: nowrap;
    position: sticky;
    top: 0;
    background: var(--colonist-bg);
    z-index: 1;
  }

  /* Color-coded headers based on column performance */
  .hk-dice-view-inner thead th.header-above { border-bottom: 2px solid var(--colonist-green); }
  .hk-dice-view-inner thead th.header-below { border-bottom: 2px solid var(--colonist-red); }
  .hk-dice-view-inner thead th.header-average { border-bottom: 2px solid var(--colonist-accent); }

  .hk-dice-view-inner tbody th {
    font-weight: 700;
    color: var(--colonist-text);
    font-size: 12px;
  }

  /* Ratio label on bars */
  .ratio-label {
    font-size: 9px;
    color: var(--colonist-muted);
    margin-left: 6px;
    font-variant-numeric: tabular-nums;
  }

  /* Over/under indicator dots in table cells */
  .cell-indicator {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .cell-indicator .status-dot { flex-shrink: 0; }

  .status-dot {
    background: var(--colonist-muted);
    border-radius: 50%;
    display: inline-block;
    height: 7px;
    vertical-align: middle;
    width: 7px;
    flex-shrink: 0;
  }

  .status-above { background: var(--colonist-green); }
  .status-below { background: var(--colonist-red); }
  .status-average { background: var(--colonist-accent); }

  .delta-value { margin-left: 4px; font-size: 10px; }

  /* ===== Improved Bar View ===== */
  .bar-legend { align-items: center; color: var(--colonist-muted); display: flex; font-size: 9px; gap: 8px; padding: 0 0 8px; flex-wrap: wrap; }
  .bar-key { border-radius: 2px; display: inline-block; height: 8px; width: 16px; }
  .bar-key.actual { background: var(--colonist-accent); }
  .bar-key.expected { background: var(--colonist-text); opacity: 0.5; width: 2px; }
  .bar-list { display: grid; gap: 6px; padding: 0 0 8px; }
  .bar-row { align-items: center; display: grid; gap: 8px; grid-template-columns: 24px minmax(0, 1fr) auto auto; min-height: 18px; }
  .bar-sum { font-size: 11px; font-weight: 700; color: var(--colonist-text); width: 24px; text-align: right; }
  .bar-track { background: var(--colonist-surface-strong); border-radius: 4px; height: 10px; min-width: 0; position: relative; }
  .bar-fill { border-radius: 4px; display: block; height: 100%; min-width: 2px; transition: width 0.2s ease; }
  .bar-fill.bar-above { background: var(--colonist-green); }
  .bar-fill.bar-below { background: var(--colonist-red); }
  .bar-fill.bar-average, .bar-fill.bar-neutral { background: var(--colonist-accent); }
  .expected-marker {
    background: var(--colonist-text);
    border: 1px solid var(--colonist-bg);
    border-radius: 1px;
    height: 14px;
    position: absolute;
    top: -2px;
    transform: translateX(-50%);
    width: 2px;
    z-index: 2;
    pointer-events: none;
  }
  .bar-value { color: var(--colonist-muted); font-size: 10px; min-width: 50px; text-align: right; font-variant-numeric: tabular-nums; }
  .bar-ratio { font-size: 9px; color: var(--colonist-accent); margin-left: 6px; white-space: nowrap; }

  /* ===== Improved Number View ===== */
  .number-list { display: grid; gap: 3px; padding: 0 0 8px; }
  .number-row {
    align-items: center;
    border-top: 1px solid var(--colonist-border);
    display: grid;
    gap: 6px;
    grid-template-columns: 24px repeat(3, minmax(0, 1fr)) auto;
    padding: 6px 0;
    font-size: 11px;
  }
  .number-sum { font-size: 11px; font-weight: 700; color: var(--colonist-text); text-align: right; }
  .number-row > span { display: flex; flex-direction: column; min-width: 0; text-align: right; }
  .number-row b { font-size: 11px; font-weight: 700; color: var(--colonist-text); line-height: 1.2; }
  .number-row small { color: var(--colonist-muted); font-size: 8px; margin-top: 1px; line-height: 1; }
  .number-status { display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
  .number-status .status-dot { margin-bottom: 0; }

  /* ===== Improved Bell Curve View (horizontal bars with proper scaling) ===== */
  .bell-curve-container { display: flex; flex-direction: column; gap: 8px; width: 100%; }
  .bell-legend { display: flex; flex-wrap: wrap; gap: 12px; padding: 4px 0; font-size: 10px; color: var(--colonist-muted); }
  .bell-legend-item { display: flex; align-items: center; gap: 4px; }
  .bell-legend-color { width: 16px; height: 8px; border-radius: 2px; }
  .bell-legend-color.observed { background: var(--colonist-accent); }
  .bell-legend-color.expected { background: var(--colonist-text); opacity: 0.65; }
  .bell-legend-color.above { background: var(--colonist-green); }
  .bell-legend-color.average { background: var(--colonist-accent); }
  .bell-legend-color.below { background: var(--colonist-red); }
  .bell-bars { display: flex; flex-direction: column; gap: 4px; }
  .bell-bar { display: flex; align-items: center; gap: 8px; height: 22px; }
  .bell-label { font-weight: 700; font-size: 12px; color: var(--colonist-text); width: 32px; text-align: right; flex-shrink: 0; padding-right: 8px; }
  .bell-track { flex: 1; height: 100%; background: var(--colonist-surface-strong); border-radius: 4px; position: relative; overflow: hidden; min-width: 0; }
  /* Observed fill - grows from left, rounded right end */
  .bell-fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 4px; border-top-right-radius: 4px; border-bottom-right-radius: 4px; transition: width 0.3s ease; }
  .bell-fill-observed { opacity: 0.95; }
  .bell-fill-observed.status-above { background: var(--colonist-green); }
  .bell-fill-observed.status-below { background: var(--colonist-red); }
  .bell-fill-observed.status-average, .bell-fill-observed.status-neutral { background: var(--colonist-accent); }
  /* Expected marker - thin line at expected position */
  .bell-fill-expected { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--colonist-text); opacity: 0.8; pointer-events: none; z-index: 3; }
  .bell-value { font-size: 10px; color: var(--colonist-muted); min-width: 60px; text-align: right; font-variant-numeric: tabular-nums; padding-left: 8px; }
  .bell-ratio { font-size: 9px; color: var(--colonist-accent); margin-left: 4px; white-space: nowrap; font-variant-numeric: tabular-nums; }

  /* Loading placeholder */
  .hk-loading-placeholder {
    animation: pulse 1.5s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 0.5; }
    50% { opacity: 1; }
  }

  .integrated-title {
    font-weight: 800;
    font-size: 14px;
    color: var(--colonist-text);
  }

  .integrated-dice-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .integrated-dice-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-weight: 700;
    font-size: 12px;
    color: var(--colonist-muted);
  }

  .integrated-dice-view-button {
    background: var(--colonist-accent-soft);
    border: 1px solid transparent;
    border-radius: 6px;
    color: var(--colonist-text);
    font-size: 10px;
    font-weight: 700;
    padding: 4px 8px;
    cursor: pointer;
  }

  .integrated-dice-view-button:hover {
    border-color: var(--colonist-accent);
  }

  .integrated-dice-explanation {
    font-size: 10px;
    color: var(--colonist-muted);
    line-height: 1.4;
    margin: 0;
  }

  .integrated-dice-view {
    max-height: 250px;
    overflow: auto;
  }

  .integrated-section-header {
    font-weight: 700;
    font-size: 12px;
    color: var(--colonist-muted);
    margin-bottom: 8px;
  }

  .integrated-player-luck-body {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 200px;
    overflow: auto;
  }

  .luck-row {
    display: grid;
    grid-template-columns: 1fr auto auto auto;
    gap: 8px;
    padding: 8px;
    background: var(--colonist-surface);
    border-radius: 6px;
    font-size: 11px;
    align-items: center;
  }

  .luck-row strong {
    color: var(--colonist-text);
  }

  .luck-row span {
    color: var(--colonist-muted);
  }

  .luck-detail {
    font-size: 9px;
    white-space: nowrap;
  }

  .luck-label {
    font-weight: 700;
    font-size: 10px;
    padding: 2px 6px;
    border-radius: 4px;
  }

  .luck-above { background: var(--colonist-green); color: white; }
  .luck-below { background: var(--colonist-red); color: white; }
  .luck-average, .luck-insufficient { background: var(--colonist-accent); color: white; }

  .integrated-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding-top: 8px;
    border-top: 1px solid var(--colonist-border);
  }

  .integrated-action {
    flex: 1;
    min-width: 80px;
    padding: 8px 10px;
    background: transparent;
    border: 1px solid var(--colonist-border);
    border-radius: 6px;
    color: var(--colonist-muted);
    font-size: 11px;
    cursor: pointer;
  }

  .integrated-action:hover {
    background: var(--colonist-surface);
    color: var(--colonist-text);
    border-color: var(--colonist-accent);
  }

  .integrated-status {
    font-size: 11px;
    color: var(--colonist-muted);
    margin: 0;
    padding-top: 8px;
    border-top: 1px solid var(--colonist-border);
  }

  .empty-cell {
    color: var(--colonist-muted);
    padding: 12px;
    text-align: center;
    font-size: 11px;
  }

  /* Table styles for integrated panel */
  .integrated-dice-view .table-wrap {
    max-height: 250px;
    overflow: auto;
  }

  .integrated-dice-view table {
    border-collapse: collapse;
    font-size: 11px;
    width: 100%;
  }

  .integrated-dice-view th,
  .integrated-dice-view td {
    border-top: 1px solid var(--colonist-border);
    padding: 6px 10px;
    text-align: right;
  }

  .integrated-dice-view th:first-child,
  .integrated-dice-view td:first-child {
    text-align: left;
  }

  .integrated-dice-view thead th {
    color: var(--colonist-muted);
    font-size: 9px;
    font-weight: 700;
  }

  .integrated-dice-view tbody th {
    font-weight: 700;
    color: var(--colonist-text);
  }

  .status-dot {
    background: var(--colonist-muted);
    border-radius: 50%;
    display: inline-block;
    height: 7px;
    vertical-align: middle;
    width: 7px;
  }

  .status-above { background: var(--colonist-green); }
  .status-below { background: var(--colonist-red); }
  .status-average { background: var(--colonist-accent); }

  .delta-value { margin-left: 4px; }

  /* Bar view styles */
  .bar-legend { align-items: center; color: var(--colonist-muted); display: flex; font-size: 9px; gap: 4px; padding: 0 0 7px; }
  .bar-key { border-radius: 2px; display: inline-block; height: 7px; width: 14px; }
  .bar-key.actual { background: var(--colonist-accent); margin-left: 2px; }
  .bar-key.expected { background: var(--colonist-text); margin-left: 5px; opacity: .65; width: 2px; }
  .bar-list { display: grid; gap: 5px; padding: 0 0 11px; }
  .bar-row { align-items: center; display: grid; gap: 6px; grid-template-columns: 18px minmax(0, 1fr) auto auto; min-height: 15px; }
  .bar-sum { font-size: 10px; font-weight: 700; }
  .bar-track { background: var(--colonist-surface-strong); border-radius: 4px; height: 9px; min-width: 0; position: relative; }
  .bar-fill { border-radius: 4px; display: block; height: 100%; min-width: 2px; }
  .bar-fill.bar-above { background: var(--colonist-green); }
  .bar-fill.bar-below { background: var(--colonist-red); }
  .bar-fill.bar-average, .bar-fill.bar-neutral { background: var(--colonist-accent); }
  .expected-marker { background: var(--colonist-text); border: 1px solid var(--colonist-bg); border-radius: 1px; height: 13px; position: absolute; top: -2px; transform: translateX(-1px); width: 2px; }
  .bar-value { color: var(--colonist-muted); font-size: 9px; min-width: 34px; text-align: right; }

  /* Number view styles */
  .number-list { display: grid; gap: 4px; padding: 0 0 11px; }
  .number-row { align-items: center; border-top: 1px solid var(--colonist-border); display: grid; gap: 6px; grid-template-columns: 18px repeat(4, minmax(0, 1fr)); padding: 5px 0; }
  .number-sum { font-size: 11px; }
  .number-row span { display: flex; flex-direction: column; min-width: 0; text-align: right; }
  .number-row b { font-size: 10px; font-weight: 700; }
  .number-row small { color: var(--colonist-muted); font-size: 8px; margin-top: 1px; }
  .number-status { align-items: flex-end; }
  .number-status .status-dot { margin-bottom: 2px; }

  /* Turn timer tab */
  .hk-turn-timer-tab {
    flex: 1;
    padding: 10px 12px;
    background: transparent;
    border: none;
    border-radius: 6px;
    color: var(--colonist-muted);
    font-weight: 600;
    font-size: 13px;
    cursor: pointer;
    transition: all 0.15s ease;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }

  .hk-turn-timer-tab:hover {
    background: var(--colonist-beige-dark);
    color: var(--colonist-text);
  }

  .hk-turn-timer-tab.active {
    background: var(--colonist-bg);
    color: var(--colonist-accent);
    box-shadow: 0 2px 4px rgba(0,0,0,0.1);
  }

  .hk-turn-timer-view,
  .hk-dice-view {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .hk-turn-timer-view {
    overflow: hidden;
  }

  .hk-turn-timer-view .hk-dice-explanation {
    font-size: 10px;
    color: var(--colonist-muted);
    line-height: 1.4;
    margin: 0;
    flex-shrink: 0;
    padding: 0 12px;
  }

  .hk-current-turn-active {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    background: var(--colonist-accent-soft);
    border-radius: 8px;
    margin: 0 12px 8px;
  }

  .hk-current-turn-label {
    font-size: 11px;
    color: var(--colonist-muted);
  }

  .hk-current-turn-player {
    font-size: 13px;
    font-weight: 700;
  }

  .hk-current-turn-time {
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    color: var(--colonist-text);
    background: var(--colonist-surface-strong);
    padding: 2px 8px;
    border-radius: 4px;
  }

  .hk-current-turn-number {
    font-size: 11px;
    color: var(--colonist-muted);
  }

  .hk-current-turn-waiting {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    color: var(--colonist-muted);
  }

  .hk-turn-timer-container { flex: 1; overflow: auto; min-height: 0; padding: 0 12px; display: flex; flex-direction: column; gap: 12px; }
  .hk-turn-timer-inner { min-height: 0; }
  .hk-turn-timer-container table {
    border-collapse: collapse;
    font-size: 11px;
    width: 100%;
  }
  .hk-turn-timer-container th,
  .hk-turn-timer-container td {
    border-top: 1px solid var(--colonist-border);
    padding: 6px 10px;
    text-align: right;
  }
  .hk-turn-timer-container th:first-child,
  .hk-turn-timer-container td:first-child {
    text-align: left;
  }
  .hk-turn-timer-container thead th {
    color: var(--colonist-muted);
    font-size: 9px;
    font-weight: 700;
  }
  .hk-turn-timer-container tbody th {
    font-weight: 700;
    color: var(--colonist-text);
  }
  .hk-turn-timer-container tr.hk-current-turn-row { background: var(--colonist-accent-soft); }
  .hk-turn-timer-container .hk-current-badge {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--colonist-accent);
    margin-left: 6px;
    vertical-align: middle;
    animation: pulse 1.5s ease-in-out infinite;
  }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
`;

function renderTableView(
  sums: DiceStats["sums"],
  showObserved: boolean,
  showExpected: boolean,
  showDeviation: boolean,
): string {
  // Determine header status classes based on overall deviation
  const hasAbove = sums.some(s => s.status === "above");
  const hasBelow = sums.some(s => s.status === "below");

  const headers = ["<th scope=\"col\">Roll</th>"];
  if (showObserved) headers.push("<th scope=\"col\" class=\"header-average\">Count</th>");
  if (showExpected) headers.push("<th scope=\"col\" class=\"header-average\">Expected</th><th scope=\"col\" class=\"header-average\">Prob</th>");
  if (showDeviation) headers.push("<th scope=\"col\" class=\"header-average\">Dist</th>");

  const rows = sums.map((stat) => {
    const cells = [`<th scope=\"row\">${stat.total}</th>`];
    if (showObserved) {
      const ratio = stat.expected > 0 ? (stat.observed / stat.expected).toFixed(2) : "—";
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
    const ratio = stat.expected > 0 ? (stat.observed / stat.expected).toFixed(2) : "—";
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
    const ratio = stat.expected > 0 ? (stat.observed / stat.expected).toFixed(2) : "—";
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
    const status = showDeviation ? stat.status : "neutral";
    const statusClass = showDeviation ? `status-${stat.status}` : "";
    const ratio = stat.expected > 0 ? (stat.observed / stat.expected).toFixed(2) : "—";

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
  .status { color: var(--hexkit-muted); font-size: 12px; line-height: 1.45; margin: 5px 0 0; }
  .dice-card, .player-luck-card { border: 1px solid var(--hexkit-border); border-radius: 13px; margin: 0 14px 10px; overflow: hidden; }
  .player-luck-card[hidden] { display: none; }
  .dice-card-heading { align-items: center; display: flex; gap: 8px; justify-content: space-between; padding: 11px 12px 9px; }
  .dice-card-tools { align-items: flex-end; display: flex; flex-direction: column; gap: 7px; }
  .dice-count { display: block; font-size: 13px; }
  .legend { align-items: center; color: var(--hexkit-muted); display: inline-flex; font-size: 9px; gap: 3px; white-space: nowrap; }
  .legend .status-dot { margin-left: 4px; }
  .view-button { background: var(--hexkit-accent-soft); border: 1px solid transparent; border-radius: 7px; color: var(--hexkit-text); font-size: 10px; font-weight: 700; padding: 5px 7px; }
  .view-button:hover, .view-button:focus-visible { border-color: var(--hexkit-accent); outline: none; }
  .dice-explanation { color: var(--hexkit-muted); font-size: 10px; line-height: 1.4; margin: 0; padding: 0 12px 9px; }
  .table-wrap { overflow-x: auto; overflow-y: visible; }
  .turn-timer-card table { font-size: 11px; table-layout: fixed; width: 100%; }
  .turn-timer-card th, .turn-timer-card td { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 4px 3px; }
  table { border-collapse: collapse; font-size: 11px; width: 100%; }
  th, td { border-top: 1px solid var(--hexkit-border); padding: 6px 10px; text-align: right; }
  th:first-child, td:first-child { text-align: left; }
  thead th { color: var(--hexkit-muted); font-size: 9px; font-weight: 700; }
  tbody th { font-weight: 700; }
  .status-dot { background: var(--hexkit-muted); border-radius: 50%; display: inline-block; height: 7px; vertical-align: middle; width: 7px; }
  .status-above { background: #42ae72; }
  .status-below { background: #dc5f68; }
  .status-average { background: #e0ae48; }
  .delta-value { margin-left: 4px; }
  .luck-label { font-size: 10px; font-weight: 700; }
  .luck-detail { color: var(--hexkit-muted); display: block; font-size: 9px; margin-top: 2px; white-space: nowrap; }
  .luck-above { color: #42ae72; }
  .luck-below { color: #dc5f68; }
  .luck-average, .luck-insufficient { color: #b7831e; }

  .current-luck-container { border: 1px solid var(--hexkit-border); border-radius: 13px; margin: 0 14px 10px; }
  .current-luck-container[hidden] { display: none; }
  .current-luck-body { display: flex; flex-direction: column; gap: 6px; padding: 8px 12px; }
  .luck-row { display: grid; grid-template-columns: 1fr auto auto auto; gap: 8px; padding: 8px; background: var(--hexkit-surface); border-radius: 6px; font-size: 11px; align-items: center; }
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
  .current-turn-active { display: flex; align-items: center; gap: 8px; padding: 8px 12px; background: var(--hexkit-accent-soft); border-radius: 8px; margin: 0 12px 8px; }
  .current-turn-label { font-size: 11px; color: var(--hexkit-muted); }
  .current-turn-player { font-size: 13px; font-weight: 700; }
  .current-turn-time { font-variant-numeric: tabular-nums; font-weight: 600; color: var(--hexkit-text); background: var(--hexkit-surface-strong); padding: 2px 8px; border-radius: 4px; }
  .current-turn-number { font-size: 11px; color: var(--hexkit-muted); }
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

  /* Bell curve (floating panel; integrated panel has its own copy) */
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
  .setting-row strong, .setting-row small { display: block; }
  .setting-row strong { font-size: 12px; }
  .setting-row small { color: var(--hexkit-muted); font-size: 11px; line-height: 1.35; margin-top: 2px; }
  .main-setting { border-bottom: 1px solid var(--hexkit-border); margin: 0 14px; padding: 0 0 10px; }
  .settings-note { color: var(--hexkit-muted); font-size: 10px; margin: 5px 14px 0; }
  .compact .panel { width: min(300px, calc(100vw - 32px)); font-size: 12px; }
  .compact .panel-header { padding: 10px 12px 8px; }
  .compact .summary-card { padding: 8px 10px; }
  .compact .dice-card, .compact .player-luck-card, .compact .current-luck-container, .compact .turn-timer-card { margin: 0 8px 6px; }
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
