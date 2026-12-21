import { FullscreenController } from "../features/fullscreen/controller";
import { DiceTracker } from "../features/dice/tracker";
import { TradeObserver } from "../features/trades/observer";
import { TurnTimerTracker } from "../features/turn-timer";
import { RobberTracker } from "../features/robber/tracker";
import { AutoRollTracker, getCurrentUserName } from "../features/auto-roll";
import { setLocalPlayerName, getLocalPlayerName } from "../shared/player-name";
import type { DiceStats } from "../features/dice/types";
import type { TurnTimerStats } from "../features/turn-timer/types";
import { loadSettings, sanitizeSettings, saveSettings, subscribeToSettings, type Settings } from "../shared/settings";
import { findDiceHistoryRoot, findGameEndSignal, hasVisibleGameEndText } from "./dom-discovery";
import { HexKitOverlay } from "./ui/overlay";
import { detectPromptState } from "../shared/prompt";
import { isTypingTarget, shouldOverrideFullscreenKey } from "../shared/keyboard";
import { hexkitLog, setDebugLogsEnabled } from "../shared/debug";

const SUPPORTED_HOSTS = new Set(["colonist.io", "www.colonist.io"]);

async function start(): Promise<void> {
  if (!SUPPORTED_HOSTS.has(window.location.hostname) || document.getElementById("hexkit-overlay-host")) {
    return;
  }

  const initialSettings = await loadSettings();
  let settings: Settings = initialSettings;
  setDebugLogsEnabled(settings.debugLogsEnabled);
  hexkitLog("INIT", "HexKit content script started", {
    robberTrackingEnabled: settings.robberTrackingEnabled,
    turnTimerEnabled: settings.turnTimerEnabled,
    autoRejectTrades: settings.autoRejectTrades,
    autoRollDice: settings.autoRollDice,
  });
  let tracker: DiceTracker | null = null;
  let turnTimerTracker: TurnTimerTracker | null = null;
  let robberTracker: RobberTracker | null = null;
  let autoRollTracker: AutoRollTracker | null = null;
  let tradeObserver: TradeObserver | null = null;
  let latestStats: DiceStats | null = null;
  let finalized = false;
  const fullscreen = new FullscreenController();

  const overlay = new HexKitOverlay(settings, async (patch) => {
    settings = await saveSettings(patch);
    setDebugLogsEnabled(settings.debugLogsEnabled);
    overlay.update(settings);
    scheduleDiscovery();
  },
  () => {
    tracker?.reset();
    turnTimerTracker?.reset();
    robberTracker?.reset();
    latestStats = null;
    finalized = false;
    overlay.setPlayerLuck([], false);
    overlay.setStatus("HexKit dice data was reset. (Colonist/other extensions\u2019 dice widgets are separate and unchanged.)");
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

  fullscreen.setListener((active) => {
    overlay.setFullscreenState(active);
  });
  overlay.mount();
  overlay.setFullscreenState(fullscreen.isActive());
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
      return;
    }

    // New game (URL changed): drop the previous game's stats/finalized flag.
    stopTracker();
    latestStats = null;
    finalized = false;
    overlay.setPlayerLuck([], false);
    trackedRoot = historyRoot;
    if (trackedGameUrl !== window.location.href) {
      savedRollEvents = [];
    }
    trackedGameUrl = window.location.href;
    overlay.setStatus("Tracking dice rolls in this game.");
    tracker = new DiceTracker(historyRoot, (stats, event) => {
      latestStats = stats;
      overlay.setDiceStats(stats);
      if (finalized && settings.playerLuckEnabled) {
        overlay.setPlayerLuck(stats.players, true);
      } else if (!finalized && settings.playerLuckEnabled) {
        overlay.setPlayerLuck(stats.players, false);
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
    });
    turnTimerTracker.start();
  };

  // Robber tracker has its own lifecycle. It was previously created only
  // inside attachTurnTimer(), so disabling the turn timer (or enabling
  // robber tracking after the timer started) meant it never ran at all.
  const attachRobber = (): void => {
    if (!settings.robberTrackingEnabled) {
      if (robberTracker) {
        robberTracker.stop();
        robberTracker = null;
        overlay.setRobberStats([]);
      }
      return;
    }
    if (robberTracker) return;
    robberTracker = new RobberTracker(
      () => findDiceHistoryRoot() ?? document.body,
      (stats) => overlay.setRobberStats(stats),
    );
    robberTracker.start();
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
      if (event.type === "held-dev-card") {
        overlay.setStatus(event.message ?? "Auto-roll held: development card in hand.");
      } else if (event.type === "rolled") {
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
    }
  };

  // Log rows call the local player "You" while other rows use the real
  // username; register it so canonical names merge the two (no phantom
  // "You" row). Re-checked on discovery: the username element may only
  // appear once a game loads.
  const refreshLocalPlayerName = (): void => {
    if (!document.body) return;
    const name = getCurrentUserName(document.body);
    if (name && name !== getLocalPlayerName()) {
      setLocalPlayerName(name);
      hexkitLog("INIT", `local player is ${getLocalPlayerName()} (log rows saying "You" map to this name)`);
    }
  };

  const scheduleDiscovery = (): void => {
    if (discoveryTimer !== undefined) {
      window.clearTimeout(discoveryTimer);
    }
    discoveryTimer = window.setTimeout(() => {
      discoveryTimer = undefined;
      // Chat expansion rebuilds chat DOM (header removed, textbox appears):
      // retry discovery on mutation.
      refreshLocalPlayerName();
      const promptState = document.body ? detectPromptState(document.body) : null;
      if (promptState) overlay.setSummaryState(promptState);
      attachTracker();
      attachTurnTimer();
      attachRobber();
      attachAutoRoll();
      attachTradeObserver();
      maybeFinalizeGame();
    }, 150);
  };

  refreshLocalPlayerName();
  attachTracker();
  attachTurnTimer();
  attachRobber();
  attachAutoRoll();
  attachTradeObserver();
  maybeFinalizeGame();

  const unsubscribe = subscribeToSettings((changedSettings) => {
    settings = sanitizeSettings({ ...settings, ...changedSettings });
    setDebugLogsEnabled(settings.debugLogsEnabled);
    overlay.update(settings);
    scheduleDiscovery();
  });

  const themeObserver = new MutationObserver(() => overlay.refreshTheme());
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  if (document.body) {
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  }

  const discoveryObserver = new MutationObserver((mutations) => {
    const external = mutations.some(
      (mutation) => !(mutation.target as Element).closest?.("#hexkit-overlay-host"),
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
    robberTracker?.stop();
    robberTracker = null;
    stopAutoRollTracker();
    stopTradeObserver();
    document.removeEventListener("fullscreenchange", handleFullscreenChange);
    document.removeEventListener("keydown", handleFullscreenKey, true);
    themeObserver.disconnect();
    discoveryObserver.disconnect();
  }, { once: true });
}

void start();
