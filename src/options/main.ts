import { DEFAULT_SETTINGS, loadSettings, resetSettings, sanitizeSettings, saveSettings, subscribeToSettings, type Settings } from "../shared/settings";
import "./styles.css";

const app = document.querySelector<HTMLElement>("#app")!;
let settings: Settings = { ...DEFAULT_SETTINGS };

const fields: Array<{ key: keyof Settings; label: string; description: string }> = [
  { key: "panelEnabled", label: "Show in-page panel", description: "Keep the HexKit controls visible on Colonist.io." },
  { key: "diceTrackingEnabled", label: "Dice statistics", description: "Track rolls and compare them with the standard 2d6 curve." },
  { key: "playerLuckEnabled", label: "Player luck", description: "Show current player roll stats during game and final summary at game end." },
  { key: "fullscreenEnabled", label: "Fullscreen control", description: "Expose a browser fullscreen button in the page UI." },
  { key: "overrideFullscreenButton", label: "Override fullscreen button", description: "Replace Colonist's fullscreen button with browser native fullscreen (bypasses member popup)." },
  { key: "autoRejectTrades", label: "Auto-reject trades", description: "Reject incoming trades when requested resources are unavailable. Disabled by default." },
  { key: "autoRollDice", label: "Auto-roll dice", description: "Automatically roll the dice when it is your turn. Disabled by default." },
  { key: "compactMode", label: "Compact panel", description: "Use a smaller panel footprint during games." },
  { key: "showObservedCounts", label: "Show observed counts", description: "Show how many times each sum has appeared across tracked rolls." },
  { key: "showExpectedCounts", label: "Show expected counts", description: "Show expected appearances and theoretical chance for each sum." },
  { key: "showDeviation", label: "Show deviation indicators", description: "Show above-normal, average, or below-normal status and the difference." },
  { key: "turnTimerEnabled", label: "Turn timer", description: "Track how long each player takes per turn." },
  { key: "robberTrackingEnabled", label: "Robber tracker", description: "Track steals, robber blocks and resources missed (from game log)." },
  { key: "debugLogsEnabled", label: "Debug console logs", description: "Log [HexKit] diagnostics to the browser console (on by default while live tracking is verified)." },
];

async function render(): Promise<void> {
  settings = await loadSettings();
  app.innerHTML = `
    <section class="card">
      <p class="eyebrow">HEXKIT FOR COLONIST</p>
      <h1>Settings</h1>
      <p class="lede">Configure the in-page quality-of-life tools. Settings are stored in this browser profile.</p>
      <div class="settings">${fields.map(({ key, label, description }) => `
        <label class="setting">
          <input type="checkbox" data-setting="${key}" ${settings[key] ? "checked" : ""} />
          <span><strong>${label}</strong><small>${description}</small></span>
        </label>
      `).join("")}</div>
      <div class="actions">
        <button id="reset" type="button">Reset defaults</button>
        <span id="saved" role="status" aria-live="polite"></span>
      </div>
    </section>
  `;

  app.querySelectorAll<HTMLInputElement>("input[data-setting]").forEach((input) => {
    input.addEventListener("change", async () => {
      const key = input.dataset.setting as keyof Settings;
      settings = await saveSettings({ [key]: input.checked });
      app.querySelector<HTMLElement>("#saved")!.textContent = "Saved";
    });
  });

  app.querySelector<HTMLButtonElement>("#reset")!.addEventListener("click", async () => {
    settings = await resetSettings();
    await render();
    app.querySelector<HTMLElement>("#saved")!.textContent = "Defaults restored";
  });
}

void render();

// Reflect changes made elsewhere (in-page panel, another options tab)
// without a reload. Own saves echo back through here too; applying them
// is idempotent.
subscribeToSettings((patch) => {
  settings = sanitizeSettings({ ...settings, ...patch });
  app.querySelectorAll<HTMLInputElement>("input[data-setting]").forEach((input) => {
    const key = input.dataset.setting as keyof Settings;
    if (typeof settings[key] === "boolean") input.checked = settings[key] as boolean;
  });
});
