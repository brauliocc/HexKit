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

/** Keep only well-typed values for known keys; invalid entries are dropped, never defaulted over stored values. */
export function sanitizeSettingsPatch(patch: Partial<Settings>): Partial<Settings> {
  const clean: Partial<Settings> = {};
  if (typeof patch.panelTab === "string" && ["dice", "players", "timer", "robber", "settings"].includes(patch.panelTab)) {
    clean.panelTab = patch.panelTab;
  }
  for (const key of BOOLEAN_KEYS) {
    const value = patch[key];
    if (typeof value === "boolean") (clean as Record<string, unknown>)[key] = value;
  }
  for (const key of NUMBER_KEYS) {
    const value = patch[key];
    if (typeof value === "number" && Number.isFinite(value)) (clean as Record<string, unknown>)[key] = value;
  }
  return clean;
}

// Last known full settings in this context. saveSettings writes only the
// patch keys (no read-modify-write-all, so concurrent writers in other
// contexts cannot clobber each other) and merges the patch into this
// cache for its return value. loadSettings and storage-change events
// keep the cache current.
let cachedSettings: Settings | null = null;

// Serialize writes: rapid toggles/drag-end saves must land in order, and
// a failed write must not break the chain for later saves.
let writeQueue: Promise<void> = Promise.resolve();
function enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(write);
  writeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export async function loadSettings(): Promise<Settings> {
  if (!hasChromeStorage()) {
    cachedSettings = { ...DEFAULT_SETTINGS };
    return { ...cachedSettings };
  }
  try {
    const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    cachedSettings = sanitizeSettings(stored);
  } catch (error) {
    // A storage failure must not leave the page without an overlay:
    // fall back to defaults (the next save re-persists).
    console.error("[HexKit] settings load failed; using defaults", error);
    cachedSettings = { ...DEFAULT_SETTINGS };
  }
  return { ...cachedSettings };
}

export function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const clean = sanitizeSettingsPatch(patch);
  return enqueueWrite(async () => {
    cachedSettings = sanitizeSettings({ ...(cachedSettings ?? DEFAULT_SETTINGS), ...clean });
    if (hasChromeStorage() && Object.keys(clean).length > 0) {
      try {
        await chrome.storage.sync.set({ ...clean, settingsVersion: SETTINGS_VERSION });
      } catch (error) {
        // Surface, never reject: callers fire-and-forget saves, and an
        // unhandled rejection would also strand the in-memory state.
        console.error("[HexKit] settings save failed", error);
      }
    }
    return { ...cachedSettings };
  });
}

export function resetSettings(): Promise<Settings> {
  return enqueueWrite(async () => {
    cachedSettings = { ...DEFAULT_SETTINGS };
    if (hasChromeStorage()) {
      try {
        await chrome.storage.sync.set({ ...cachedSettings, settingsVersion: SETTINGS_VERSION });
      } catch (error) {
        console.error("[HexKit] settings reset failed", error);
      }
    }
    return { ...cachedSettings };
  });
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
      if (cachedSettings) cachedSettings = sanitizeSettings({ ...cachedSettings, ...patch });
      listener(patch);
    }
  };

  storage.onChanged.addListener(handleChange);
  return () => { storage.onChanged?.removeListener(handleChange); void 0; };
}
