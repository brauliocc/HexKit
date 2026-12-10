import { DiceTracker } from "../features/dice/tracker";
import { loadSettings, sanitizeSettings, saveSettings, subscribeToSettings, type Settings } from "../shared/settings";
import { findDiceHistoryRoot } from "./dom-discovery";
import { HexKitOverlay } from "./ui/overlay";

const SUPPORTED_HOSTS = new Set(["colonist.io", "www.colonist.io"]);

async function start(): Promise<void> {
  if (!SUPPORTED_HOSTS.has(window.location.hostname) || document.getElementById("hexkit-overlay-host")) {
    return;
  }

  const initialSettings = await loadSettings();
  let settings: Settings = initialSettings;
  const overlay = new HexKitOverlay(settings, async (patch) => {
    settings = await saveSettings(patch);
    overlay.update(settings);
  });

  overlay.mount();

  let tracker: DiceTracker | null = null;
  let trackedRoot: HTMLElement | null = null;
  let discoveryTimer: number | undefined;

  const stopTracker = (): void => {
    tracker?.stop();
    tracker = null;
    trackedRoot = null;
  };

  const attachTracker = (): void => {
    if (!settings.diceTrackingEnabled) {
      stopTracker();
      overlay.setStatus("Dice statistics are disabled in settings.");
      return;
    }

    const historyRoot = findDiceHistoryRoot();
    if (!historyRoot || historyRoot === trackedRoot) {
      if (!historyRoot) {
        overlay.setStatus("Waiting for a visible dice history.");
      }
      return;
    }

    stopTracker();
    trackedRoot = historyRoot;
    tracker = new DiceTracker(historyRoot, (stats) => overlay.setDiceStats(stats));
    tracker.start();
  };

  const scheduleDiscovery = (): void => {
    if (discoveryTimer !== undefined) {
      window.clearTimeout(discoveryTimer);
    }
    discoveryTimer = window.setTimeout(() => {
      discoveryTimer = undefined;
      attachTracker();
    }, 150);
  };

  attachTracker();

  const unsubscribe = subscribeToSettings((changedSettings) => {
    settings = sanitizeSettings({ ...settings, ...changedSettings });
    overlay.update(settings);
    scheduleDiscovery();
  });

  const themeObserver = new MutationObserver(() => overlay.refreshTheme());
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  if (document.body) {
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  }

  const discoveryObserver = new MutationObserver(() => scheduleDiscovery());
  if (document.body) {
    discoveryObserver.observe(document.body, { childList: true, subtree: true });
  }

  window.addEventListener("pagehide", () => {
    unsubscribe();
    stopTracker();
    themeObserver.disconnect();
    discoveryObserver.disconnect();
  }, { once: true });
}

void start();
