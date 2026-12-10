import type { Settings } from "../../shared/settings";

export type SettingsPatchHandler = (patch: Partial<Settings>) => void | Promise<void>;

const FEATURE_LABELS: Array<{ key: keyof Settings; label: string; description: string }> = [
  { key: "diceTrackingEnabled", label: "Dice statistics", description: "Track visible game rolls and compare them with the 2d6 distribution." },
  { key: "endGameLuckEnabled", label: "End-game luck", description: "Show a per-player roll summary when a game ends." },
  { key: "fullscreenEnabled", label: "Fullscreen control", description: "Show a browser fullscreen control inside the page." },
  { key: "autoRejectTrades", label: "Auto-reject trades", description: "Reject incoming trades only when the requested resources are unavailable." },
  { key: "compactMode", label: "Compact panel", description: "Use a smaller in-page panel footprint." },
];

export class HexKitOverlay {
  private readonly host: HTMLDivElement;
  private readonly shadow: ShadowRoot;
  private readonly root: HTMLDivElement;
  private readonly panel: HTMLDivElement;
  private readonly settingsPanel: HTMLDivElement;
  private readonly status: HTMLParagraphElement;
  private readonly toggleButton: HTMLButtonElement;
  private readonly settingsButton: HTMLButtonElement;
  private readonly closeSettingsButton: HTMLButtonElement;
  private readonly featureInputs = new Map<keyof Settings, HTMLInputElement>();
  private expanded = false;
  private settingsOpen = false;

  constructor(
    private settings: Settings,
    private readonly onSettingsPatch: SettingsPatchHandler,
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
    this.shadow.querySelector<HTMLButtonElement>(".reset-button")!.addEventListener("click", () => {
      this.setStatus("Current-game reset will be available with dice tracking.");
    });

    this.update(settings);
  }

  mount(): void {
    if (!this.host.isConnected) {
      document.documentElement.append(this.host);
    }
    this.refreshTheme();
  }

  update(settings: Settings): void {
    this.settings = settings;
    this.root.toggleAttribute("data-panel-disabled", !settings.panelEnabled);
    this.root.classList.toggle("compact", settings.compactMode);

    for (const [key, input] of this.featureInputs) {
      input.checked = settings[key];
    }

    this.toggleButton.setAttribute("aria-label", settings.panelEnabled ? "Open HexKit panel" : "Open HexKit settings");
    this.toggleButton.title = settings.panelEnabled ? "Open HexKit" : "HexKit settings";
  }

  setStatus(message: string): void {
    this.status.textContent = message;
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
        <button class="toggle-button" type="button" aria-expanded="false">HK</button>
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
          <div class="placeholder-card">
            <span class="placeholder-icon">◌</span>
            <div>
              <strong>Dice statistics</strong>
              <p>Roll counts and bell-curve comparisons will appear here.</p>
            </div>
          </div>
          <div class="panel-actions">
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
    background: var(--hexkit-accent);
    border: 0;
    border-radius: 999px;
    box-shadow: var(--hexkit-shadow);
    color: #fff;
    display: flex;
    font-size: 12px;
    font-weight: 800;
    height: 38px;
    justify-content: center;
    letter-spacing: .08em;
    width: 38px;
  }

  :host([data-theme="dark"]) .toggle-button { color: #151a2a; }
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
  .placeholder-card { align-items: flex-start; border: 1px dashed var(--hexkit-border); border-radius: 13px; display: flex; gap: 10px; padding: 12px 14px; }
  .placeholder-card strong { display: block; font-size: 13px; }
  .placeholder-card p { color: var(--hexkit-muted); font-size: 12px; line-height: 1.4; margin: 3px 0 0; }
  .placeholder-icon { color: var(--hexkit-accent); font-size: 20px; line-height: 1; }
  .panel-actions { border-top: 1px solid var(--hexkit-border); padding: 10px 14px 14px; }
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
