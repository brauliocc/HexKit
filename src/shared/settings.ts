export const SETTINGS_VERSION = 1;

export type Settings = {
  panelEnabled: boolean;
  diceTrackingEnabled: boolean;
  endGameLuckEnabled: boolean;
  fullscreenEnabled: boolean;
  overrideFullscreenButton: boolean;
  autoRejectTrades: boolean;
  compactMode: boolean;
  showObservedCounts: boolean;
  showExpectedCounts: boolean;
  showDeviation: boolean;
  showPlayerLuck: boolean;
  integratedChatPanel: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  panelEnabled: true,
  diceTrackingEnabled: true,
  endGameLuckEnabled: true,
  fullscreenEnabled: true,
  overrideFullscreenButton: false,
  autoRejectTrades: false,
  compactMode: false,
  showObservedCounts: true,
  showExpectedCounts: true,
  showDeviation: true,
  showPlayerLuck: true,
  integratedChatPanel: false,
};

const BOOLEAN_KEYS: Array<keyof Settings> = [
  "panelEnabled",
  "diceTrackingEnabled",
  "endGameLuckEnabled",
  "fullscreenEnabled",
  "overrideFullscreenButton",
  "autoRejectTrades",
  "compactMode",
  "showObservedCounts",
  "showExpectedCounts",
  "showDeviation",
  "showPlayerLuck",
  "integratedChatPanel",
];

export function sanitizeSettings(value: unknown): Settings {
  const candidate = typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  const settings = { ...DEFAULT_SETTINGS };

  for (const key of BOOLEAN_KEYS) {
    if (typeof candidate[key] === "boolean") {
      settings[key] = candidate[key];
    }
  }

  return settings;
}

function hasChromeStorage(): boolean {
  // Use a minifier-safe check: typeof returns "object" for chrome, not "undefined"
  // Avoid `typeof chrome !== "undefined"` which terser minifies incorrectly
  const hasChrome = typeof chrome === "object" && chrome !== null;
  return hasChrome && Boolean(chrome.storage?.sync);
}

export async function loadSettings(): Promise<Settings> {
  if (!hasChromeStorage()) {
    return { ...DEFAULT_SETTINGS };
  }

  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  return sanitizeSettings(stored);
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = sanitizeSettings({ ...(await loadSettings()), ...patch });

  if (hasChromeStorage()) {
    await chrome.storage.sync.set({ ...next, settingsVersion: SETTINGS_VERSION });
  }

  return next;
}

export async function resetSettings(): Promise<Settings> {
  const defaults = { ...DEFAULT_SETTINGS };

  if (hasChromeStorage()) {
    await chrome.storage.sync.set({ ...defaults, settingsVersion: SETTINGS_VERSION });
  }

  return defaults;
}

export function subscribeToSettings(listener: (settings: Partial<Settings>) => void): () => void {
  // Use minifier-safe check
  const hasChrome = typeof chrome === "object" && chrome !== null;
  if (!hasChrome || !chrome.storage?.onChanged) {
    return () => undefined;
  }

  const handleChange: Parameters<typeof chrome.storage.onChanged.addListener>[0] = (changes, areaName) => {
    if (areaName !== "sync") {
      return;
    }

    const patch: Partial<Settings> = {};
    for (const key of BOOLEAN_KEYS) {
      const change = changes[key];
      if (change && typeof change.newValue === "boolean") {
        patch[key] = change.newValue;
      }
    }

    if (Object.keys(patch).length > 0) {
      listener(patch);
    }
  };

  chrome.storage.onChanged.addListener(handleChange);
  return () => chrome.storage.onChanged.removeListener(handleChange);
}
