import { loadSettings, sanitizeSettings, saveSettings, subscribeToSettings, type Settings } from "../shared/settings";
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

  const unsubscribe = subscribeToSettings((changedSettings) => {
    settings = sanitizeSettings({ ...settings, ...changedSettings });
    overlay.update(settings);
  });

  const themeObserver = new MutationObserver(() => overlay.refreshTheme());
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  if (document.body) {
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  }

  window.addEventListener("pagehide", () => {
    unsubscribe();
    themeObserver.disconnect();
  }, { once: true });
}

void start();
