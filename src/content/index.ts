import { FullscreenController } from "../features/fullscreen/controller";
import { DiceTracker } from "../features/dice/tracker";
import { TradeObserver } from "../features/trades/observer";
import type { DiceStats } from "../features/dice/types";
import { loadSettings, sanitizeSettings, saveSettings, subscribeToSettings, type Settings } from "../shared/settings";
import { findDiceHistoryRoot, findGameEndSignal, hasVisibleGameEndText } from "./dom-discovery";
import { HexKitOverlay } from "./ui/overlay";

const SUPPORTED_HOSTS = new Set(["colonist.io", "www.colonist.io"]);

async function start(): Promise<void> {
  if (!SUPPORTED_HOSTS.has(window.location.hostname) || document.getElementById("hexkit-overlay-host")) {
    return;
  }

  const initialSettings = await loadSettings();
  let settings: Settings = initialSettings;
  let tracker: DiceTracker | null = null;
  let tradeObserver: TradeObserver | null = null;
  let latestStats: DiceStats | null = null;
  let finalized = false;
  const fullscreen = new FullscreenController();
  const overlay = new HexKitOverlay(settings, async (patch) => {
    settings = await saveSettings(patch);
    overlay.update(settings);
  },
  () => {
    tracker?.reset();
    latestStats = null;
    finalized = false;
    overlay.setPlayerLuck([], false);
    overlay.setStatus("Current-game dice data was reset.");
  },
  () => {
    finalized = true;
    overlay.setPlayerLuck(latestStats?.players ?? []);
    overlay.setStatus(latestStats ? "Game finalized. Player luck is based on recorded rolls." : "No dice rolls were recorded for this game.");
  },
  () => {
    if (!settings.fullscreenEnabled) {
      overlay.setStatus("Fullscreen is disabled in settings.");
      return;
    }

    void fullscreen.toggle().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Fullscreen could not be enabled.";
      overlay.setStatus(message);
    });
  });

  fullscreen.setListener((active) => overlay.setFullscreenState(active));
  overlay.mount();
  overlay.setFullscreenState(fullscreen.isActive());
  const handleFullscreenChange = (): void => fullscreen.handleFullscreenChange();
  document.addEventListener("fullscreenchange", handleFullscreenChange);

  let trackedRoot: HTMLElement | null = null;
  let discoveryTimer: number | undefined;

  const stopTracker = (): void => {
    tracker?.stop();
    tracker = null;
    trackedRoot = null;
  };

  const stopTradeObserver = (): void => {
    tradeObserver?.stop();
    tradeObserver = null;
  };

  const attachTradeObserver = (): void => {
    if (!settings.autoRejectTrades || !document.body) {
      stopTradeObserver();
      return;
    }
    if (tradeObserver) {
      return;
    }

    tradeObserver = new TradeObserver(document.body, (message, rejected) => {
      if (rejected) {
        overlay.setStatus(`Trade auto-rejected. ${message}`);
      }
    });
    tradeObserver.start();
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
    tracker = new DiceTracker(historyRoot, (stats) => {
      latestStats = stats;
      overlay.setDiceStats(stats);
      if (finalized && settings.endGameLuckEnabled) {
        overlay.setPlayerLuck(stats.players);
      }
    });
    tracker.start();
  };

  const maybeFinalizeGame = (): void => {
    if (!settings.endGameLuckEnabled || finalized) {
      return;
    }

    if (findGameEndSignal() || hasVisibleGameEndText()) {
      finalized = true;
      overlay.setPlayerLuck(latestStats?.players ?? []);
      overlay.setStatus("Game ended. Player luck is based on recorded rolls.");
    }
  };

  const scheduleDiscovery = (): void => {
    if (discoveryTimer !== undefined) {
      window.clearTimeout(discoveryTimer);
    }
    discoveryTimer = window.setTimeout(() => {
      discoveryTimer = undefined;
      attachTracker();
      attachTradeObserver();
      maybeFinalizeGame();
    }, 150);
  };

  attachTracker();
  attachTradeObserver();
  maybeFinalizeGame();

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
    stopTradeObserver();
    document.removeEventListener("fullscreenchange", handleFullscreenChange);
    themeObserver.disconnect();
    discoveryObserver.disconnect();
  }, { once: true });
}

void start();
