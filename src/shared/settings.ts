export const SETTINGS_VERSION = 1;

export type Settings = {
  panelEnabled: boolean;
  diceTrackingEnabled: boolean;
  playerLuckEnabled: boolean;
  fullscreenEnabled: boolean;
  overrideFullscreenButton: boolean;
  autoRejectTrades: boolean;
  autoRollDice: boolean;
  compactMode: boolean;
  showObservedCounts: boolean;
  showExpectedCounts: boolean;
  showDeviation: boolean;
  turnTimerEnabled: boolean;
  robberTrackingEnabled: boolean;
  debugLogsEnabled: boolean;
  panelX: number;
  panelY: number;
  panelMinimized: boolean;
  panelTab: string;
};

export const DEFAULT_SETTINGS: Settings = {
  panelEnabled: true,
  diceTrackingEnabled: true,
  playerLuckEnabled: true,
  fullscreenEnabled: true,
  overrideFullscreenButton: false,
  autoRejectTrades: false,
  autoRollDice: false,
  compactMode: false,
  showObservedCounts: true,
  showExpectedCounts: true,
  showDeviation: true,
  turnTimerEnabled: true,
  robberTrackingEnabled: true,
  debugLogsEnabled: true,
  panelX: -1, // -1 means not set (auto-position)
  panelY: -1,
  panelMinimized: false,
  panelTab: "dice",
};

const BOOLEAN_KEYS: Array<keyof Settings> = [
  "panelEnabled",
  "diceTrackingEnabled",
  "playerLuckEnabled",
  "fullscreenEnabled",
  "overrideFullscreenButton",
  "autoRejectTrades",
  "autoRollDice",
  "compactMode",
  "showObservedCounts",
  "showExpectedCounts",
  "showDeviation",
  "turnTimerEnabled",
  "robberTrackingEnabled",
  "debugLogsEnabled",
  "panelMinimized",
];

const NUMBER_KEYS: Array<keyof Settings> = [
  "panelX",
  "panelY",
];

export function sanitizeSettings(value: unknown): Settings {
  const candidate = typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  const settings = { ...DEFAULT_SETTINGS };

  if (typeof candidate.panelTab === "string" && ["dice","players","timer","robber","settings"].includes(candidate.panelTab)) {
    settings.panelTab = candidate.panelTab;
  }
  for (const key of BOOLEAN_KEYS) {
    const value = candidate[key];
    if (typeof value === "boolean") {
      (settings as Record<string, unknown>)[key] = value;
    }
  }

  for (const key of NUMBER_KEYS) {
    const value = candidate[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      (settings as Record<string, unknown>)[key] = value;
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
  const storage = hasChrome ? (chrome as unknown as { storage?: { onChanged?: { addListener: (listener: (changes: Record<string, { newValue: unknown }>, areaName: string) => void) => void; removeListener: (listener: (changes: Record<string, { newValue: unknown }>, areaName: string) => void) => void } } }).storage : undefined;
  if (!hasChrome || !storage?.onChanged) {
    return () => { /* noop */ };
  }

  const handleChange = (changes: Record<string, { newValue: unknown }>, areaName: string): void => {
    if (areaName !== "sync") {
      return;
    }

    const patch: Partial<Settings> = {};
    if (typeof changes.panelTab?.newValue === "string") patch.panelTab = changes.panelTab.newValue;
    for (const key of BOOLEAN_KEYS) {
      const change = changes[key];
      if (change && typeof change.newValue === "boolean") {
        (patch as Record<string, unknown>)[key] = change.newValue;
      }
    }
    // Panel position lives in NUMBER_KEYS; without forwarding these, an
    // options-page "Reset defaults" never moves an already-open panel.
    for (const key of NUMBER_KEYS) {
      const change = changes[key];
      if (change && typeof change.newValue === "number" && Number.isFinite(change.newValue)) {
        (patch as Record<string, unknown>)[key] = change.newValue;
      }
    }

    if (Object.keys(patch).length > 0) {
      listener(patch);
    }
  };

  storage.onChanged.addListener(handleChange);
  return () => { storage.onChanged?.removeListener(handleChange); void 0; };
}
