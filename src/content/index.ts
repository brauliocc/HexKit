import { FullscreenController } from "../features/fullscreen/controller";
import { DiceTracker } from "../features/dice/tracker";
import { TradeObserver } from "../features/trades/observer";
import { TurnTimerTracker } from "../features/turn-timer";
import { AutoRollTracker } from "../features/auto-roll";
import type { DiceStats } from "../features/dice/types";
import type { TurnTimerStats } from "../features/turn-timer/types";
import { loadSettings, sanitizeSettings, saveSettings, subscribeToSettings, type Settings } from "../shared/settings";
import { findDiceHistoryRoot, findGameEndSignal, hasVisibleGameEndText } from "./dom-discovery";
import { HexKitOverlay, IntegratedChatPanel } from "./ui/overlay";
import { detectPromptState } from "../shared/prompt";
import { isTypingTarget, shouldOverrideFullscreenKey } from "../shared/keyboard";

const SUPPORTED_HOSTS = new Set(["colonist.io", "www.colonist.io"]);

async function start(): Promise<void> {
  if (!SUPPORTED_HOSTS.has(window.location.hostname) || document.getElementById("hexkit-overlay-host")) {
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
        maybeMountIntegratedPanel();
      },
      () => {
        tracker?.reset();
        turnTimerTracker?.reset();
        latestStats = null;
        finalized = false;
        overlay.setPlayerLuck([], false);
        overlay.setStatus("HexKit dice data was reset. (Colonist/other extensions\u2019 dice widgets are separate and unchanged.)");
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
      },
      (mounted) => {
        overlay.setStatus(mounted
          ? "Integrated chat panel mounted in Colonist chat."
          : "Integrated chat panel: waiting for Colonist chat to appear…");
      });
      integratedPanel.mount();
      // A panel created mid-game starts empty; push the current stats so the
      // dice tab is not blank until the next roll.
      if (latestStats) {
        integratedPanel.setDiceStats(latestStats);
        integratedPanel.setPlayerLuck(latestStats.players, finalized);
      }
    } else if (settings.integratedChatPanel && integratedPanel) {
      // First enable must mount immediately. Previously creation happened
      // only via the storage subscription and a deferred/failed mount was
      // never retried until an enable/disable cycle recreated the panel.
      integratedPanel.update(settings);
      integratedPanel.mount();
    } else if (!settings.integratedChatPanel && integratedPanel) {
      integratedPanel.unmount();
      integratedPanel = null;
    }
  };

  const overlay = new HexKitOverlay(settings, async (patch) => {
    settings = await saveSettings(patch);
    overlay.update(settings);
    integratedPanel?.update(settings);
    maybeMountIntegratedPanel();
  },
  () => {
    tracker?.reset();
    turnTimerTracker?.reset();
    latestStats = null;
    finalized = false;
    overlay.setPlayerLuck([], false);
    overlay.setStatus("HexKit dice data was reset. (Colonist/other extensions\u2019 dice widgets are separate and unchanged.)");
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

  // F key override: Colonist maps F to its member-paywall fullscreen.
  // Active only when both fullscreen control and override are enabled
  // (same semantics as overriding Colonist's fullscreen button).
  const handleFullscreenKey = (event: KeyboardEvent): void => {
    if (!settings.fullscreenEnabled || !settings.overrideFullscreenButton) return;
    if (!shouldOverrideFullscreenKey(event, isTypingTarget(event.target))) return;
    event.preventDefault();
    event.stopPropagation();
    void fullscreen.toggle()
      .then(() => overlay.setStatus(document.fullscreenElement ? "Fullscreen on (F)." : "Fullscreen off (F)."))
      .catch((error: unknown) => {
        overlay.setStatus(error instanceof Error ? error.message : "Fullscreen could not be enabled.");
      });
  };
  document.addEventListener("keydown", handleFullscreenKey, true);

  let trackedRoot: HTMLElement | null = null;
  let trackedGameUrl = "";
  let savedRollEvents: readonly import("../features/dice/types").RollEvent[] = [];
  let discoveryTimer: number | undefined;

  const stopTracker = (): void => {
    if (tracker && trackedGameUrl === window.location.href) {
      savedRollEvents = tracker.getEvents();
    }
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
      overlay.setStatus(rejected ? `Trade auto-rejected. ${message}` : message);
      integratedPanel?.setStatus(rejected ? `Trade auto-rejected. ${message}` : message);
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
        overlay.setStatus("Waiting for a game — dice tracking starts when a game feed appears.");
        integratedPanel?.setStatus("Waiting for a game — dice tracking starts when a game feed appears.");
      }
      return;
    }

    if (tracker && trackedGameUrl === window.location.href) {
      // Same game, feed DOM was rebuilt (e.g. chat expanded): keep every
      // recorded roll. Creating a fresh tracker here rescanned only the
      // visible virtualized rows and lost data live (8 rolls -> 2).
      trackedRoot = historyRoot;
      tracker.retarget(historyRoot);
      overlay.setStatus("Tracking dice rolls in this game.");
      integratedPanel?.setStatus("Tracking dice rolls in this game.");
      return;
    }

    // New game (URL changed): drop the previous game's stats/finalized flag.
    stopTracker();
    latestStats = null;
    finalized = false;
    overlay.setPlayerLuck([], false);
    integratedPanel?.setPlayerLuck([], false);
    trackedRoot = historyRoot;
    if (trackedGameUrl !== window.location.href) {
      savedRollEvents = [];
    }
    trackedGameUrl = window.location.href;
    overlay.setStatus("Tracking dice rolls in this game.");
    integratedPanel?.setStatus("Tracking dice rolls in this game.");
    tracker = new DiceTracker(historyRoot, (stats, event) => {
      latestStats = stats;
      overlay.setDiceStats(stats);
      integratedPanel?.setDiceStats(stats);
      if (finalized && settings.playerLuckEnabled) {
        overlay.setPlayerLuck(stats.players, true);
        integratedPanel?.setPlayerLuck(stats.players, true);
      } else if (!finalized && settings.playerLuckEnabled) {
        overlay.setPlayerLuck(stats.players, false);
        integratedPanel?.setPlayerLuck(stats.players, false);
      }
    });
    if (savedRollEvents.length > 0 && trackedGameUrl === window.location.href) {
      tracker.seed(savedRollEvents);
    }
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
      // Chat expansion rebuilds chat DOM (header removed, textbox appears):
      // retry integrated mount on mutation, not only on settings toggle.
      maybeMountIntegratedPanel();
      const promptState = document.body ? detectPromptState(document.body) : null;
      if (promptState) overlay.setSummaryState(promptState);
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

  const discoveryObserver = new MutationObserver((mutations) => {
    const external = mutations.some(
      (mutation) => !(mutation.target as Element).closest?.("#hexkit-overlay-host, #hexkit-integrated-host"),
    );
    if (external) {
      scheduleDiscovery();
    }
  });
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
    document.removeEventListener("keydown", handleFullscreenKey, true);
    themeObserver.disconnect();
    discoveryObserver.disconnect();
  }, { once: true });
}

void start();
