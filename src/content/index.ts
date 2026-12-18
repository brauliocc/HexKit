import { FullscreenController } from "../features/fullscreen/controller";
import { DiceTracker } from "../features/dice/tracker";
import { TradeObserver } from "../features/trades/observer";
import { TurnTimerTracker } from "../features/turn-timer";
import { AutoRollTracker } from "../features/auto-roll";
import type { DiceStats } from "../features/dice/types";
import type { TurnTimerStats } from "../features/turn-timer/types";
import type { AutoRollStats } from "../features/auto-roll/types";
import { loadSettings, sanitizeSettings, saveSettings, subscribeToSettings, type Settings } from "../shared/settings";
import { findDiceHistoryRoot, findGameEndSignal, hasVisibleGameEndText } from "./dom-discovery";
import { HexKitOverlay, IntegratedChatPanel } from "./ui/overlay";

const SUPPORTED_HOSTS = new Set(["colonist.io", "www.colonist.io"]);

async function start(): Promise<void> {
  console.debug("[HexKit] Content script starting on", window.location.hostname);
  if (!SUPPORTED_HOSTS.has(window.location.hostname) || document.getElementById("hexkit-overlay-host")) {
    console.debug("[HexKit] Early exit: unsupported host or already loaded");
    return;
  }

  const initialSettings = await loadSettings();
  let settings: Settings = initialSettings;
  let tracker: DiceTracker | null = null;
  let turnTimerTracker: TurnTimerTracker | null = null;
  let autoRollTracker: AutoRollTracker | null = null;
  let tradeObserver: TradeObserver | null = null;
  let latestStats: DiceStats | null = null;
  let finalized = false;
  const fullscreen = new FullscreenController();

  // Integrated chat panel (optional)
  let integratedPanel: IntegratedChatPanel | null = null;
  const maybeMountIntegratedPanel = (): void => {
    if (settings.integratedChatPanel && !integratedPanel) {
      integratedPanel = new IntegratedChatPanel(settings, async (patch) => {
        settings = await saveSettings(patch);
        overlay.update(settings);
        integratedPanel?.update(settings);
      },
      () => {
        tracker?.reset();
        latestStats = null;
        finalized = false;
        overlay.setPlayerLuck([], false);
        overlay.setStatus("Current-game dice data was reset.");
        integratedPanel?.setPlayerLuck([], false);
        integratedPanel?.setStatus("Current-game dice data was reset.");
      },
      () => {
        finalized = true;
        overlay.setPlayerLuck(latestStats?.players ?? []);
        overlay.setStatus(latestStats ? "Game finalized. Player luck is based on recorded rolls." : "No dice rolls were recorded for this game.");
        integratedPanel?.setPlayerLuck(latestStats?.players ?? []);
        integratedPanel?.setStatus(latestStats ? "Game finalized. Player luck is based on recorded rolls." : "No dice rolls were recorded for this game.");
      },
      () => {
        if (!settings.fullscreenEnabled) {
          overlay.setStatus("Fullscreen is disabled in settings.");
          integratedPanel?.setStatus("Fullscreen is disabled in settings.");
          return;
        }

        void fullscreen.toggle().catch((error: unknown) => {
          const message = error instanceof Error ? error.message : "Fullscreen could not be enabled.";
          overlay.setStatus(message);
          integratedPanel?.setStatus(message);
        });
      });
      integratedPanel.mount();
      console.debug("[HexKit] Integrated chat panel mounted");
    } else if (!settings.integratedChatPanel && integratedPanel) {
      integratedPanel.unmount();
      integratedPanel = null;
      console.debug("[HexKit] Integrated chat panel unmounted");
    }
  };

  const overlay = new HexKitOverlay(settings, async (patch) => {
    settings = await saveSettings(patch);
    overlay.update(settings);
    integratedPanel?.update(settings);
  },
  () => {
    tracker?.reset();
    latestStats = null;
    finalized = false;
    overlay.setPlayerLuck([], false);
    overlay.setStatus("Current-game dice data was reset.");
    integratedPanel?.setPlayerLuck([], false);
    integratedPanel?.setStatus("Current-game dice data was reset.");
  },
  () => {
    finalized = true;
    overlay.setPlayerLuck(latestStats?.players ?? []);
    overlay.setStatus(latestStats ? "Game finalized. Player luck is based on recorded rolls." : "No dice rolls were recorded for this game.");
    integratedPanel?.setPlayerLuck(latestStats?.players ?? []);
    integratedPanel?.setStatus(latestStats ? "Game finalized. Player luck is based on recorded rolls." : "No dice rolls were recorded for this game.");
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

  fullscreen.setListener((active) => {
    overlay.setFullscreenState(active);
    integratedPanel?.setFullscreenState(active);
  });
  overlay.mount();
  overlay.setFullscreenState(fullscreen.isActive());
  maybeMountIntegratedPanel();
  const handleFullscreenChange = (): void => fullscreen.handleFullscreenChange();
  document.addEventListener("fullscreenchange", handleFullscreenChange);

  let trackedRoot: HTMLElement | null = null;
  let discoveryTimer: number | undefined;

  const stopTracker = (): void => {
    tracker?.stop();
    tracker = null;
    trackedRoot = null;
  };

  const stopTurnTimerTracker = (): void => {
    turnTimerTracker?.stop();
    turnTimerTracker = null;
  };

  const stopAutoRollTracker = (): void => {
    autoRollTracker?.stop();
    autoRollTracker = null;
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
        console.debug("[HexKit] Dice history root not found");
      } else {
        console.debug("[HexKit] Dice history root already tracked");
      }
      return;
    }

    console.debug("[HexKit] Attaching dice tracker to history root", historyRoot);
    stopTracker();
    trackedRoot = historyRoot;
    tracker = new DiceTracker(historyRoot, (stats, event) => {
      latestStats = stats;
      overlay.setDiceStats(stats);
      integratedPanel?.setDiceStats(stats);
      if (event) {
        console.debug("[HexKit] New dice event:", event.playerName, event.total, event.dice);
      }
      if (finalized && settings.playerLuckEnabled) {
        overlay.setPlayerLuck(stats.players, true);
        integratedPanel?.setPlayerLuck(stats.players, true);
      } else if (!finalized && settings.playerLuckEnabled) {
        overlay.setPlayerLuck(stats.players, false);
        integratedPanel?.setPlayerLuck(stats.players, false);
      }
    });
    tracker.start();
  };

  const attachTurnTimer = (): void => {
    if (!settings.turnTimerEnabled) {
      stopTurnTimerTracker();
      return;
    }
    if (turnTimerTracker) {
      return;
    }

    // Use document.body as the root to observe for turn changes
    turnTimerTracker = new TurnTimerTracker(document.body, (stats: TurnTimerStats) => {
      overlay.setTurnTimerStats(stats);
      integratedPanel?.setTurnTimerStats?.(stats);
    });
    turnTimerTracker.start();
  };

  const attachAutoRoll = (): void => {
    if (!settings.autoRollDice) {
      stopAutoRollTracker();
      return;
    }
    if (autoRollTracker) {
      return;
    }

    // Use document.body as the root to observe for turn changes
    autoRollTracker = new AutoRollTracker(document.body, (event) => {
      if (event.type === "rolled") {
        overlay.setStatus(`Auto-rolled dice for ${event.playerName}`);
      } else if (event.type === "error") {
        overlay.setStatus(`Auto-roll error: ${event.message}`);
      }
    });
    autoRollTracker.start();
  };

  const maybeFinalizeGame = (): void => {
    if (!settings.playerLuckEnabled || finalized) {
      return;
    }

    const signal = findGameEndSignal();
    const text = hasVisibleGameEndText();
    if (signal || text) {
      console.debug("[HexKit] Game end detected - signal:", !!signal, "text:", !!text);
      finalized = true;
      overlay.setPlayerLuck(latestStats?.players ?? [], true);
      overlay.setStatus("Game ended. Player luck is based on recorded rolls.");
      integratedPanel?.setPlayerLuck(latestStats?.players ?? [], true);
      integratedPanel?.setStatus("Game ended. Player luck is based on recorded rolls.");
    }
  };

  const scheduleDiscovery = (): void => {
    if (discoveryTimer !== undefined) {
      window.clearTimeout(discoveryTimer);
    }
    discoveryTimer = window.setTimeout(() => {
      discoveryTimer = undefined;
      attachTracker();
      attachTurnTimer();
      attachAutoRoll();
      attachTradeObserver();
      maybeFinalizeGame();
    }, 150);
  };

  attachTracker();
  attachTurnTimer();
  attachAutoRoll();
  attachTradeObserver();
  maybeFinalizeGame();

  const unsubscribe = subscribeToSettings((changedSettings) => {
    settings = sanitizeSettings({ ...settings, ...changedSettings });
    overlay.update(settings);
    integratedPanel?.update(settings);
    maybeMountIntegratedPanel();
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
    stopTurnTimerTracker();
    stopAutoRollTracker();
    stopTradeObserver();
    integratedPanel?.unmount();
    document.removeEventListener("fullscreenchange", handleFullscreenChange);
    themeObserver.disconnect();
    discoveryObserver.disconnect();
  }, { once: true });
}

void start();
