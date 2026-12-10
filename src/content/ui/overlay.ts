import type { DiceStats, DiceStatus, PlayerLuck } from "../../features/dice/types";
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
  fullscreenButton: ['[class*="fullScreenButton"]', '[class*="FullScreenButton"]', '[class*="fullscreen-button"]', '[data-testid*="fullscreen"]'],
  maximizedClass: "maximized",
} as const;

const FEATURE_LABELS: Array<{ key: keyof Settings; label: string; description: string }> = [
  { key: "diceTrackingEnabled", label: "Dice statistics", description: "Track visible game rolls and compare them with the 2d6 distribution." },
  { key: "endGameLuckEnabled", label: "End-game luck", description: "Show a per-player roll summary when a game ends." },
  { key: "fullscreenEnabled", label: "Fullscreen control", description: "Show a browser fullscreen control inside the page." },
  { key: "overrideFullscreenButton", label: "Override fullscreen button", description: "Replace Colonist's fullscreen button with browser native fullscreen (bypasses member popup)." },
  { key: "autoRejectTrades", label: "Auto-reject trades", description: "Reject incoming trades only when the requested resources are unavailable." },
  { key: "compactMode", label: "Compact panel", description: "Use a smaller in-page panel footprint." },
  { key: "showObservedCounts", label: "Show observed counts", description: "Show how many times each sum has appeared across tracked rolls." },
  { key: "showExpectedCounts", label: "Show expected counts", description: "Show the expected number of appearances for the current roll total." },
  { key: "showDeviation", label: "Show deviation indicators", description: "Show above-normal, average, or below-normal status and the difference." },
  { key: "showPlayerLuck", label: "Show player luck", description: "Show player names, averages, totals, and luck status at game end." },
  { key: "integratedChatPanel", label: "Integrated chat panel", description: "Embed HexKit inside the Colonist chat panel (matches Colonist theme)." },
];

export class HexKitOverlay {
  private readonly host: HTMLDivElement;
  private readonly shadow: ShadowRoot;
  private readonly root: HTMLDivElement;
  private readonly panel: HTMLDivElement;
  private readonly settingsPanel: HTMLDivElement;
  private readonly status: HTMLParagraphElement;
  private readonly diceCount: HTMLElement;
  private readonly diceViewButton: HTMLButtonElement;
  private readonly diceView: HTMLDivElement;
  private readonly diceExplanation: HTMLParagraphElement;
  private readonly diceLegend: HTMLSpanElement;
  private readonly playerLuckCard: HTMLDivElement;
  private readonly playersTable: HTMLTableSectionElement;
  private readonly fullscreenButton: HTMLButtonElement;
  private readonly toggleButton: HTMLButtonElement;
  private readonly settingsButton: HTMLButtonElement;
  private readonly closeSettingsButton: HTMLButtonElement;
  private readonly featureInputs = new Map<keyof Settings, HTMLInputElement>();
  private latestStats: DiceStats | null = null;
  private diceViewMode: DiceViewMode = "table";
  private expanded = false;
  private settingsOpen = false;
  private colonistFullscreenObserver: MutationObserver | null = null;
  private colonistFullscreenButton: HTMLButtonElement | null = null;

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
    this.settingsPanel = this.shadow.querySelector<HTMLDivElement>(".settings-panel")!;
    this.status = this.shadow.querySelector<HTMLParagraphElement>(".status")!;
    this.diceCount = this.shadow.querySelector<HTMLElement>(".dice-count")!;
    this.diceViewButton = this.shadow.querySelector<HTMLButtonElement>(".dice-view-button")!;
    this.diceView = this.shadow.querySelector<HTMLDivElement>(".dice-view")!;
    this.diceExplanation = this.shadow.querySelector<HTMLParagraphElement>(".dice-explanation")!;
    this.diceLegend = this.shadow.querySelector<HTMLSpanElement>(".dice-legend")!;
    this.playerLuckCard = this.shadow.querySelector<HTMLDivElement>(".player-luck-card")!;
    this.playersTable = this.shadow.querySelector<HTMLTableSectionElement>(".players-table-body")!;
    this.fullscreenButton = this.shadow.querySelector<HTMLButtonElement>(".fullscreen-button")!;
    this.toggleButton = this.shadow.querySelector<HTMLButtonElement>(".toggle-button")!;
    this.settingsButton = this.shadow.querySelector<HTMLButtonElement>(".settings-button")!;
    this.closeSettingsButton = this.shadow.querySelector<HTMLButtonElement>(".close-settings")!;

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

    this.update(settings);
  }

  mount(): void {
    if (!this.host.isConnected) {
      document.documentElement.append(this.host);
    }
    this.refreshTheme();
    this.maybeOverrideColonistFullscreen();
  }

  update(settings: Settings): void {
    this.settings = settings;
    this.root.toggleAttribute("data-panel-disabled", !settings.panelEnabled);
    this.root.classList.toggle("compact", settings.compactMode);
    this.playerLuckCard.hidden = !settings.endGameLuckEnabled || !settings.showPlayerLuck;
    this.fullscreenButton.hidden = !settings.fullscreenEnabled;
    this.diceLegend.hidden = !settings.showDeviation;

    for (const [key, input] of this.featureInputs) {
      input.checked = settings[key];
    }

    if (this.latestStats) {
      this.renderDiceStats(this.latestStats);
    }

    this.toggleButton.setAttribute("aria-label", settings.panelEnabled ? "Open HexKit panel" : "Open HexKit settings");
    this.toggleButton.title = settings.panelEnabled ? "Open HexKit" : "HexKit settings";

    this.maybeOverrideColonistFullscreen();
  }

  private maybeOverrideColonistFullscreen(): void {
    if (!this.settings.overrideFullscreenButton) {
      if (this.colonistFullscreenObserver) {
        this.colonistFullscreenObserver.disconnect();
        this.colonistFullscreenObserver = null;
      }
      if (this.colonistFullscreenButton) {
        this.colonistFullscreenButton.style.display = "";
        this.colonistFullscreenButton = null;
      }
      return;
    }

    // Find Colonist's fullscreen button
    const findButton = () => {
      for (const selector of COLONIST_CHAT_SELECTORS.fullscreenButton) {
        const btn = document.querySelector<HTMLButtonElement>(selector);
        if (btn) return btn;
      }
      return null;
    };

    this.colonistFullscreenButton = findButton();
    if (this.colonistFullscreenButton) {
      // Hide Colonist's button and add click handler for native fullscreen
      this.colonistFullscreenButton.style.display = "none";
      this.colonistFullscreenButton.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        void this.onFullscreen();
      }, { once: true });
      console.debug("[HexKit] Overrode Colonist fullscreen button");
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

  setStatus(message: string): void {
    this.status.textContent = message;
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

    if (!showObservedCounts && !showExpectedCounts && !showDeviation) {
      this.diceView.innerHTML = '<p class="empty-cell">Dice detail fields are hidden in settings.</p>';
      return;
    }

    if (this.diceViewMode === "bars") {
      this.diceView.innerHTML = renderBarView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
    } else if (this.diceViewMode === "numbers") {
      this.diceView.innerHTML = renderNumberView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
    } else if (this.diceViewMode === "bell") {
      this.diceView.innerHTML = renderBellCurveView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
    } else {
      this.diceView.innerHTML = renderTableView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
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
    this.playerLuckCard.hidden = !finalized || !this.settings.endGameLuckEnabled || !this.settings.showPlayerLuck;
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
          <td><span class="luck-label luck-${player.status}">${player.status === "insufficient" ? "N/A" : statusLabel(player.status)}</span></td>
        </tr>
      `).join("");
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
    this.expanded = !this.expanded;
    this.panel.hidden = !this.expanded || !this.settings.panelEnabled;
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
            <button class="settings-button" type="button" aria-expanded="false" aria-label="Open settings" title="Settings">⚙</button>
          </header>
          <div class="summary-card">
            <span class="summary-label">Current game</span>
            <strong>Getting ready</strong>
            <p class="status">The in-page toolkit is ready. Dice event discovery comes next.</p>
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
  private readonly chatView: HTMLDivElement;
  private readonly diceView: HTMLDivElement;
  private readonly diceViewButton: HTMLButtonElement;
  private readonly diceExplanation: HTMLParagraphElement;
  private readonly playerLuckContainer: HTMLDivElement;
  private readonly status: HTMLParagraphElement;
  private latestStats: DiceStats | null = null;
  private diceViewMode: DiceViewMode = "bell"; // Default to bell curve
  private currentView: "chat" | "dice" = "chat";
  private chatContainer: HTMLElement | null = null;
  private virtualScroller: HTMLElement | null = null;
  private virtualContainer: HTMLElement | null = null;
  private originalChatContent: DocumentFragment | null = null;
  private chatInputArea: HTMLElement | null = null;
  private minimized: boolean = false;
  private chatMinimizeObserver: MutationObserver | null = null;
  private chatDiscoveryTimer: number | null = null;

  constructor(
    private settings: Settings,
    private readonly onSettingsPatch: SettingsPatchHandler,
    private readonly onReset: OverlayActionHandler = () => undefined,
    private readonly onFinalize: OverlayActionHandler = () => undefined,
    private readonly onFullscreen: OverlayActionHandler = () => undefined,
  ) {
    this.host = document.createElement("div");
    this.host.id = "hexkit-integrated-host";
    this.host.setAttribute("aria-label", "HexKit for Colonist (Integrated)");
    this.host.innerHTML = this.template();

    this.viewTabs = this.host.querySelector<HTMLDivElement>(".hk-view-tabs")!;
    this.chatTab = this.host.querySelector<HTMLButtonElement>(".hk-chat-tab")!;
    this.diceTab = this.host.querySelector<HTMLButtonElement>(".hk-dice-tab")!;
    this.chatView = this.host.querySelector<HTMLDivElement>(".hk-chat-view")!;
    this.diceView = this.host.querySelector<HTMLDivElement>(".hk-dice-view")!;
    this.diceViewButton = this.host.querySelector<HTMLButtonElement>(".hk-dice-view-button")!;
    this.diceExplanation = this.host.querySelector<HTMLParagraphElement>(".hk-dice-explanation")!;
    this.playerLuckContainer = this.host.querySelector<HTMLDivElement>(".hk-player-luck")!;
    this.status = this.host.querySelector<HTMLParagraphElement>(".hk-status")!;

    this.chatTab.addEventListener("click", () => this.switchView("chat"));
    this.diceTab.addEventListener("click", () => this.switchView("dice"));
    this.diceViewButton.addEventListener("click", () => this.cycleDiceView());
    this.host.querySelector<HTMLButtonElement>(".hk-reset")!.addEventListener("click", () => this.onReset());
    this.host.querySelector<HTMLButtonElement>(".hk-finalize")!.addEventListener("click", () => this.onFinalize());

    this.findChatContainer();
    this.update(settings);
    this.switchView("chat"); // Start with chat view
  }

  private findChatContainer(): boolean {
    // Find the chat container (outer wrapper with class containing "chatContainer")
    for (const selector of COLONIST_CHAT_SELECTORS.container) {
      this.chatContainer = document.querySelector<HTMLElement>(selector);
      if (this.chatContainer) break;
    }

    if (this.chatContainer) {
      // Find the virtual container (parent of virtualScroller)
      for (const selector of COLONIST_CHAT_SELECTORS.virtualContainer) {
        this.virtualContainer = this.chatContainer.querySelector<HTMLElement>(selector);
        if (this.virtualContainer) break;
      }

      // Find the virtual scroller
      for (const selector of COLONIST_CHAT_SELECTORS.virtualScroller) {
        this.virtualScroller = this.chatContainer.querySelector<HTMLElement>(selector);
        if (this.virtualScroller) break;
      }

      // Find the chat input area (bottom part with form)
      for (const selector of COLONIST_CHAT_SELECTORS.chatBottomContainer) {
        this.chatInputArea = this.chatContainer.querySelector<HTMLElement>(selector);
        if (this.chatInputArea) break;
      }

      // Watch for chat minimize/maximize
      this.watchChatMinimize();

      console.debug("[HexKit] Found chat container", this.chatContainer);
      console.debug("[HexKit] Virtual container:", this.virtualContainer);
      console.debug("[HexKit] Virtual scroller:", this.virtualScroller);
      console.debug("[HexKit] Chat input area:", this.chatInputArea);
      return true;
    }

    console.debug("[HexKit] Chat container not found yet");
    return false;
  }

  private scheduleChatDiscovery(): void {
    if (this.chatDiscoveryTimer !== null) return;
    this.chatDiscoveryTimer = window.setTimeout(() => {
      this.chatDiscoveryTimer = null;
      this.findChatContainer();
      if (this.virtualScroller && this.virtualContainer) {
        this.mount();
      }
    }, 500);
  }

  private watchChatMinimize(): void {
    if (this.chatMinimizeObserver) {
      this.chatMinimizeObserver.disconnect();
    }
    if (!this.chatContainer) return;

    this.chatMinimizeObserver = new MutationObserver(() => {
      if (!this.chatContainer) return;
      const isMinimized = this.chatContainer.classList.contains(COLONIST_CHAT_SELECTORS.maximizedClass) === false;

      if (isMinimized && !this.minimized) {
        // Chat was minimized - save our host reference and hide it
        this.minimized = true;
        console.debug("[HexKit] Chat minimized, preserving integrated panel");
      } else if (!isMinimized && this.minimized) {
        // Chat was maximized - ensure our panel is still mounted
        this.minimized = false;
        console.debug("[HexKit] Chat maximized, checking panel mount");
        if (this.host.isConnected && this.virtualScroller && this.host.parentElement !== this.virtualScroller) {
          this.virtualScroller.appendChild(this.host);
          console.debug("[HexKit] Re-mounted panel to virtualScroller after maximize");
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

    if (this.virtualScroller && this.virtualContainer) {
      // Force virtual scroller to have height if it's 0
      const vsStyle = window.getComputedStyle(this.virtualScroller);
      const vsHeight = parseFloat(vsStyle.height);
      if (vsHeight === 0) {
        this.virtualScroller.style.height = "calc(100% - 60px)";
        console.debug("[HexKit] Forced virtualScroller height");
      }

      // Save original chat content
      this.originalChatContent = document.createDocumentFragment();
      while (this.virtualScroller.firstChild) {
        this.originalChatContent.appendChild(this.virtualScroller.firstChild);
      }

      // Clear virtual scroller and insert our host inside it
      this.virtualScroller.appendChild(this.host);
      console.debug("[HexKit] Integrated panel mounted inside virtualScroller");

      // Watch for virtual scroller resize
      this.watchVirtualScrollerResize();
    } else if (this.chatContainer) {
      // Fallback: append to chat container
      this.chatContainer.appendChild(this.host);
      console.debug("[HexKit] Integrated panel mounted to chat container (fallback)");
    } else {
      // Final fallback: body
      document.body.appendChild(this.host);
      console.debug("[HexKit] Integrated panel mounted to body (chat container not found)");
    }
    this.refreshTheme();
  }

  private virtualScrollerResizeObserver: MutationObserver | null = null;

  private watchVirtualScrollerResize(): void {
    if (this.virtualScrollerResizeObserver) return;
    this.virtualScrollerResizeObserver = new MutationObserver(() => {
      if (!this.virtualScroller) return;
      const vsStyle = window.getComputedStyle(this.virtualScroller);
      const vsHeight = parseFloat(vsStyle.height);
      if (vsHeight > 0) {
        console.debug("[HexKit] Virtual scroller now has height:", vsHeight);
        this.virtualScrollerResizeObserver?.disconnect();
        this.virtualScrollerResizeObserver = null;
        this.host.style.display = this.settings.integratedChatPanel ? "block" : "none";
      }
    });
    this.virtualScrollerResizeObserver.observe(this.virtualScroller!, {
      attributes: true,
      attributeFilter: ["style"]
    });
  }

  unmount(): void {
    if (this.virtualScrollerResizeObserver) {
      this.virtualScrollerResizeObserver.disconnect();
      this.virtualScrollerResizeObserver = null;
    }
    if (this.chatMinimizeObserver) {
      this.chatMinimizeObserver.disconnect();
      this.chatMinimizeObserver = null;
    }
    if (this.chatDiscoveryTimer !== null) {
      window.clearTimeout(this.chatDiscoveryTimer);
      this.chatDiscoveryTimer = null;
    }
    // Restore original chat content if we saved it
    if (this.originalChatContent && this.virtualScroller) {
      this.virtualScroller.innerHTML = "";
      this.virtualScroller.appendChild(this.originalChatContent);
      console.debug("[HexKit] Restored original chat content");
    }
    if (this.host.isConnected) {
      this.host.remove();
    }
  }

  update(settings: Settings): void {
    const wasEnabled = this.host.style.display !== "none";
    this.settings = settings;
    const nowEnabled = settings.integratedChatPanel;
    this.host.style.display = nowEnabled ? "block" : "none";

    if (nowEnabled && !wasEnabled) {
      this.ensureChatContainerFound();
      if (this.virtualScroller && this.host.parentElement !== this.virtualScroller) {
        // Save current content if any
        if (this.virtualScroller.children.length > 0 && !this.originalChatContent) {
          this.originalChatContent = document.createDocumentFragment();
          while (this.virtualScroller.firstChild) {
            this.originalChatContent.appendChild(this.virtualScroller.firstChild);
          }
        }
        this.virtualScroller.appendChild(this.host);
        console.debug("[HexKit] Integrated panel moved to virtualScroller on enable");
      }
    } else if (!nowEnabled && wasEnabled) {
      // Disable: restore chat
      this.unmount();
    }

    if (this.latestStats) {
      this.renderDiceStats(this.latestStats);
    }
  }

  setStatus(message: string): void {
    this.status.textContent = message;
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

    if (!showObservedCounts && !showExpectedCounts && !showDeviation) {
      this.diceView.innerHTML = '<p class="empty-cell">Dice detail fields are hidden in settings.</p>';
      return;
    }

    if (this.diceViewMode === "bars") {
      this.diceView.innerHTML = renderBarView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
    } else if (this.diceViewMode === "numbers") {
      this.diceView.innerHTML = renderNumberView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
    } else if (this.diceViewMode === "bell") {
      this.diceView.innerHTML = renderBellCurveView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
    } else {
      this.diceView.innerHTML = renderTableView(stats.sums, showObservedCounts, showExpectedCounts, showDeviation);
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

  private switchView(view: "chat" | "dice"): void {
    this.currentView = view;
    this.chatTab.classList.toggle("active", view === "chat");
    this.diceTab.classList.toggle("active", view === "dice");
    this.chatTab.setAttribute("aria-selected", view === "chat" ? "true" : "false");
    this.diceTab.setAttribute("aria-selected", view === "dice" ? "true" : "false");
    this.chatView.style.display = view === "chat" ? "block" : "none";
    this.diceView.style.display = view === "dice" ? "block" : "none";

    if (view === "chat") {
      // Restore original chat content to the Colonist virtual scroller when switching to chat tab
      if (this.originalChatContent && this.virtualScroller) {
        this.virtualScroller.innerHTML = "";
        this.virtualScroller.appendChild(this.originalChatContent.cloneNode(true));
        console.debug("[HexKit] Restored original chat to virtualScroller");
      }
      // Also restore chat input area if it was moved
      if (this.chatInputArea && this.virtualContainer && !this.virtualContainer.contains(this.chatInputArea)) {
        this.virtualContainer.appendChild(this.chatInputArea);
      }
    } else if (view === "dice") {
      // When switching to dice view, move chat content out and mount our panel
      if (this.virtualScroller && this.virtualContainer) {
        // Save any new chat messages that appeared while in dice view
        if (this.virtualScroller.children.length > 0 && this.host !== this.virtualScroller.firstChild) {
          // Only save if there's new content that's not our panel
          const hasNewMessages = Array.from(this.virtualScroller.children).some(
            child => child !== this.host
          );
          if (hasNewMessages) {
            this.originalChatContent = document.createDocumentFragment();
            while (this.virtualScroller.firstChild) {
              if (this.virtualScroller.firstChild !== this.host) {
                this.originalChatContent.appendChild(this.virtualScroller.firstChild);
              } else {
                break;
              }
            }
          }
        }
        // Ensure our panel is the only thing in virtualScroller
        this.virtualScroller.innerHTML = "";
        this.virtualScroller.appendChild(this.host);
      }
      // Ensure stats are rendered
      if (this.latestStats) {
        this.renderDiceStats(this.latestStats);
      }
    }
  }

  setPlayerLuck(players: PlayerLuck[], finalized = true): void {
    this.playerLuckContainer.hidden = !finalized || !this.settings.endGameLuckEnabled || !this.settings.showPlayerLuck;
    this.playerLuckContainer.innerHTML = players.length === 0
      ? `<div class="empty-cell">No player-attributed rolls yet.</div>`
      : players.map((player) => `
        <div class="luck-row">
          <strong>${escapeText(player.playerName)}</strong>
          <span>${player.rolls} rolls</span>
          <span class="luck-detail">avg ${player.average.toFixed(1)} · Δ ${formatSigned(player.deviation)} · z ${formatScore(player.zScore)}</span>
          <span class="luck-label luck-${player.status}">${player.status === "insufficient" ? "N/A" : statusLabel(player.status)}</span>
        </div>
      `).join("");
  }

  setFullscreenState(active: boolean): void {
    // No fullscreen button in integrated panel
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
        </div>

        <div class="hk-chat-view" role="tabpanel">
          <!-- Original chat content is restored to Colonist's virtual scroller when on chat tab -->
          <p class="empty-cell" style="text-align: center; padding: 20px;">Click to view chat messages</p>
        </div>

        <div class="hk-dice-view" role="tabpanel" style="display: none;">
          <header class="hk-dice-header">
            <span>Dice Statistics</span>
            <button class="hk-dice-view-button" type="button" title="Cycle dice view">View: bell curve</button>
          </header>
          <p class="hk-dice-explanation">Now = observed count across all tracked players. Expected = total tracked rolls × the standard 2d6 chance for that sum.</p>
          <div class="hk-dice-view-inner"></div>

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
      </div>
    `;
  }
}

const INTEGRATED_STYLES = `
  .hk-root {
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13px;
    background: var(--colonist-bg);
    color: var(--colonist-text);
    border-radius: 0;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 300px;
  }

  .hk-view-tabs {
    display: flex;
    background: var(--colonist-beige);
    border-bottom: 1px solid var(--colonist-border);
    padding: 4px;
    gap: 4px;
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
  .hk-dice-view {
    flex: 1;
    overflow: auto;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-height: 250px;
  }

  .hk-dice-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-weight: 700;
    font-size: 12px;
    color: var(--colonist-muted);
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
  }

  .hk-dice-view-inner {
    flex: 1;
    max-height: 250px;
    overflow: auto;
  }

  .hk-section-header {
    font-weight: 700;
    font-size: 12px;
    color: var(--colonist-muted);
    margin-bottom: 8px;
  }

  .hk-player-luck-body {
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

  .hk-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding-top: 8px;
    border-top: 1px solid var(--colonist-border);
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
  .hk-dice-view-inner .table-wrap {
    max-height: 250px;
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
    padding: 6px 10px;
    text-align: right;
  }

  .hk-dice-view-inner th:first-child,
  .hk-dice-view-inner td:first-child {
    text-align: left;
  }

  .hk-dice-view-inner thead th {
    color: var(--colonist-muted);
    font-size: 9px;
    font-weight: 700;
  }

  .hk-dice-view-inner tbody th {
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
  .bar-row { align-items: center; display: grid; gap: 6px; grid-template-columns: 18px minmax(0, 1fr) auto; min-height: 15px; }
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

  /* Bell curve (horizontal) styles */
  .bell-curve-container { display: flex; flex-direction: column; gap: 8px; width: 100%; }
  .bell-legend { display: flex; flex-wrap: wrap; gap: 12px; padding: 4px 0; font-size: 10px; color: var(--colonist-muted); }
  .bell-legend-item { display: flex; align-items: center; gap: 4px; }
  .bell-legend-color { width: 14px; height: 8px; border-radius: 2px; }
  .bell-legend-color.observed { background: var(--colonist-accent); }
  .bell-legend-color.expected { background: var(--colonist-text); opacity: 0.65; }
  .bell-legend-color.above { background: var(--colonist-green); }
  .bell-legend-color.average { background: var(--colonist-accent); }
  .bell-legend-color.below { background: var(--colonist-red); }
  .bell-bars { display: flex; flex-direction: column; gap: 4px; }
  .bell-bar { display: flex; align-items: center; gap: 8px; height: 28px; }
  .bell-label { font-weight: 700; font-size: 11px; color: var(--colonist-text); width: 28px; text-align: right; flex-shrink: 0; }
  .bell-track { flex: 1; height: 100%; background: var(--colonist-surface-strong); border-radius: 4px; position: relative; overflow: hidden; min-width: 0; }
  .bell-fill-observed { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 4px; opacity: 0.85; }
  .bell-fill-observed.status-above { background: var(--colonist-green); }
  .bell-fill-observed.status-below { background: var(--colonist-red); }
  .bell-fill-observed.status-average, .bell-fill-observed.status-neutral { background: var(--colonist-accent); }
  .bell-fill-expected { position: absolute; left: 0; top: 50%; transform: translateY(-50%); height: 60%; border: 1px dashed var(--colonist-text); border-radius: 2px; opacity: 0.7; pointer-events: none; }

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
  .bar-row { align-items: center; display: grid; gap: 6px; grid-template-columns: 18px minmax(0, 1fr) auto; min-height: 15px; }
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
`;

function renderTableView(
  sums: DiceStats["sums"],
  showObserved: boolean,
  showExpected: boolean,
  showDeviation: boolean,
): string {
  const headers = ["<th scope=\"col\">Sum</th>"];
  if (showObserved) headers.push("<th scope=\"col\">Now</th>");
  if (showExpected) headers.push("<th scope=\"col\">Expected</th><th scope=\"col\">Chance</th>");
  if (showDeviation) headers.push("<th scope=\"col\">Δ / status</th>");

  const rows = sums.map((stat) => {
    const cells = [`<th scope=\"row\">${stat.total}</th>`];
    if (showObserved) cells.push(`<td>${stat.observed}</td>`);
    if (showExpected) cells.push(`<td>${formatExpected(stat.expected)}</td><td>${formatPercent(stat.probability)}</td>`);
    if (showDeviation) cells.push(`<td><span class=\"status-dot status-${stat.status}\"></span><span class=\"delta-value\">${formatSigned(stat.deviation)}</span><span class=\"sr-only\">${statusLabel(stat.status)}</span></td>`);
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
    const label = `${stat.total}: ${showObserved ? `${stat.observed} now` : ""}${showObserved && showExpected ? ", " : ""}${showExpected ? `${formatExpected(stat.expected)} expected` : ""}${showDeviation ? `, ${statusLabel(stat.status)}` : ""}`;
    const barStatus = showDeviation ? stat.status : "neutral";
    return `<div class=\"bar-row\" role=\"listitem\" title=\"${label}\">
      <span class=\"bar-sum\">${stat.total}</span>
      <div class=\"bar-track\" aria-label=\"${label}\">
        ${showObserved ? `<span class=\"bar-fill bar-${barStatus}\" style=\"width:${observedWidth.toFixed(2)}%\"></span>` : ""}
        ${showExpected ? `<span class=\"expected-marker\" style=\"left:${expectedPosition.toFixed(2)}%\"></span>` : ""}
      </div>
      <span class=\"bar-value\">${showObserved ? stat.observed : ""}${showObserved && showExpected ? " / " : ""}${showExpected ? formatExpected(stat.expected) : ""}</span>
    </div>`;
  }).join("");

  const legend = [
    showObserved ? `<span class=\"bar-key actual\"></span> now` : "",
    showExpected ? `<span class=\"bar-key expected\"></span> expected` : "",
  ].join(" ");
  return `<div class=\"bar-legend\">${legend}</div><div class=\"bar-list\" role=\"list\">${rows}</div>`;
}

function renderNumberView(
  sums: DiceStats["sums"],
  showObserved: boolean,
  showExpected: boolean,
  showDeviation: boolean,
): string {
  const rows = sums.map((stat) => `<div class=\"number-row\">
    <strong class=\"number-sum\">${stat.total}</strong>
    ${showObserved ? `<span><b>${stat.observed}</b><small>now</small></span>` : ""}
    ${showExpected ? `<span><b>${formatExpected(stat.expected)}</b><small>expected</small></span>` : ""}
    ${showExpected ? `<span><b>${formatPercent(stat.probability)}</b><small>chance</small></span>` : ""}
    ${showDeviation ? `<span class=\"number-status\"><i class=\"status-dot status-${stat.status}\"></i><b>${formatSigned(stat.deviation)}</b><small>${statusLabel(stat.status)}</small></span>` : ""}
  </div>`).join("");
  return `<div class=\"number-list\">${rows}</div>`;
}

function renderBellCurveView(
  sums: DiceStats["sums"],
  showObserved: boolean,
  showExpected: boolean,
  showDeviation: boolean,
): string {
  const maxObserved = showObserved ? Math.max(1, ...sums.map(s => s.observed)) : 0;
  const maxExpected = showExpected ? Math.max(1, ...sums.map(s => s.expected)) : 0;
  const maxValue = Math.max(maxObserved, maxExpected);

  const bars = sums.map((stat) => {
    const observedPct = showObserved && maxValue > 0 ? (stat.observed / maxValue) * 100 : 0;
    const expectedPct = showExpected && maxValue > 0 ? (stat.expected / maxValue) * 100 : 0;
    const status = showDeviation ? stat.status : "neutral";
    const label = `${stat.total}: ${showObserved ? `${stat.observed} now` : ""}${showObserved && showExpected ? ", " : ""}${showExpected ? `${formatExpected(stat.expected)} expected` : ""}${showDeviation ? `, ${statusLabel(stat.status)}` : ""}`;
    return `<div class=\"bell-bar\" role=\"listitem\" title=\"${label}\" style=\"--observed: ${observedPct.toFixed(2)}%; --expected: ${expectedPct.toFixed(2)}%;\">
      <span class=\"bell-label\">${stat.total}</span>
      <div class=\"bell-track\">
        ${showObserved ? `<span class=\"bell-fill-observed status-${status}\" style=\"width: var(--observed);\"></span>` : ""}
        ${showExpected ? `<span class=\"bell-fill-expected\" style=\"width: var(--expected);\"></span>` : ""}
      </div>
    </div>`;
  }).join("");

  const legendParts = [];
  if (showObserved) legendParts.push(`<span class=\"bell-legend-item\"><span class=\"bell-legend-color observed\"></span> Observed</span>`);
  if (showExpected) legendParts.push(`<span class=\"bell-legend-item\"><span class=\"bell-legend-color expected\"></span> Expected</span>`);
  if (showDeviation) {
    legendParts.push(`<span class=\"bell-legend-item\"><span class=\"bell-legend-color above\"></span> Above</span>`);
    legendParts.push(`<span class=\"bell-legend-item\"><span class=\"bell-legend-color average\"></span> Average</span>`);
    legendParts.push(`<span class=\"bell-legend-item\"><span class=\"bell-legend-color below\"></span> Below</span>`);
  }

  return `<div class=\"bell-curve-container\">
    <div class=\"bell-legend\">${legendParts.join("")}</div>
    <div class=\"bell-bars\" role=\"list\">${bars}</div>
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

  /* Colonist theme variables (matched from Colonist CSS) */
  .root.integrated {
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

  :host([data-theme="dark"]) .root.integrated {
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
    overflow: hidden;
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
    overflow: hidden;
    position: relative;
    width: min(340px, calc(100vw - 32px));
  }

  .panel-header, .settings-heading { align-items: center; display: flex; justify-content: space-between; padding: 16px 18px 12px; }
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
  .table-wrap { max-height: 230px; overflow: auto; }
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
  .bar-legend { align-items: center; color: var(--hexkit-muted); display: flex; font-size: 9px; gap: 4px; padding: 0 12px 7px; }
  .bar-key { border-radius: 2px; display: inline-block; height: 7px; width: 14px; }
  .bar-key.actual { background: var(--hexkit-accent); margin-left: 2px; }
  .bar-key.expected { background: var(--hexkit-text); margin-left: 5px; opacity: .65; width: 2px; }
  .bar-list { display: grid; gap: 5px; padding: 0 12px 11px; }
  .bar-row { align-items: center; display: grid; gap: 6px; grid-template-columns: 18px minmax(0, 1fr) auto; min-height: 15px; }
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
  .settings-panel { border-top: 1px solid var(--hexkit-border); padding-bottom: 14px; }
  .setting-list { padding: 0 14px; }
  .setting-row { align-items: flex-start; display: flex; gap: 10px; padding: 9px 0; }
  .setting-row input { accent-color: var(--hexkit-accent); flex: 0 0 auto; margin: 3px 0 0; }
  .setting-row strong, .setting-row small { display: block; }
  .setting-row strong { font-size: 12px; }
  .setting-row small { color: var(--hexkit-muted); font-size: 11px; line-height: 1.35; margin-top: 2px; }
  .main-setting { border-bottom: 1px solid var(--hexkit-border); margin: 0 14px; padding: 0 0 10px; }
  .settings-note { color: var(--hexkit-muted); font-size: 10px; margin: 5px 14px 0; }
  .compact .panel { width: min(300px, calc(100vw - 32px)); }
  [data-panel-disabled="true"] .panel { display: none; }

  @media (max-width: 480px) {
    .root { inset: 10px 10px auto auto; }
    .panel { max-height: calc(100vh - 62px); overflow: auto; }
  }
`;
