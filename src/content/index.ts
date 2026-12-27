import { FullscreenController } from "../features/fullscreen/controller";
import { DiceTracker, type DiceTrackerState } from "../features/dice/tracker";
import { TradeObserver } from "../features/trades/observer";
import { TurnTimerTracker, type TurnTimerTrackerState } from "../features/turn-timer/tracker";
import { RobberTracker, type RobberTrackerState } from "../features/robber/tracker";
import { AutoRollTracker, getCurrentUserName, type DevCardState } from "../features/auto-roll";
import { setLocalPlayerName, getLocalPlayerName } from "../shared/player-name";
import type { DiceStats } from "../features/dice/types";
import type { TurnTimerStats } from "../features/turn-timer/types";
import { DEFAULT_SETTINGS, loadSettings, sanitizeSettings, saveSettings, subscribeToSettings, type Settings } from "../shared/settings";
import { ScanCoalescer, hasExternalMutation } from "../shared/coalesce";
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

  // A settings load failure must not leave the page without an overlay.
  let settings: Settings;
  try {
    settings = await loadSettings();
  } catch (error) {
    console.error("[HexKit] settings load failed; using defaults", error);
    settings = { ...DEFAULT_SETTINGS };
  }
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
  // Per-game lifecycle: every tracker (dice, robber, turn timer, dev-card
  // state) is keyed on the game URL. SPA navigation to a new game stops
  // and recreates them with no carryover; toggling a feature off/on
  // within the same game restores its saved state instead.
  let lifecycleGameUrl = window.location.href;
  let savedDiceState: DiceTrackerState | null = null;
  let savedRobberState: RobberTrackerState | null = null;
  let savedTurnTimerState: TurnTimerTrackerState | null = null;
  let savedDevCardState: DevCardState | null = null;
  const fullscreen = new FullscreenController();

  const overlay = new HexKitOverlay(settings, async (patch) => {
    settings = await saveSettings(patch);
    setDebugLogsEnabled(settings.debugLogsEnabled);
    overlay.update(settings);
    scheduleDiscovery();
  },
  () => {
    // Clear overlay per-game state first (known players, latest stats),
    // then reset trackers so their empty/zero emits render cleanly.
    // Saved states (feature toggled off) get the same reset transform —
    // baseline kept, recorded data cleared — so re-enabling cannot
    // resurrect pre-reset rows.
    overlay.clearGameState();
    latestStats = null;
    finalized = false;
    if (tracker) tracker.reset();
    else if (savedDiceState) {
      savedDiceState = { events: [], baselineEvents: [...savedDiceState.baselineEvents, ...savedDiceState.events] };
    }
    if (turnTimerTracker) turnTimerTracker.reset();
    else if (savedTurnTimerState) {
      savedTurnTimerState = {
        ...savedTurnTimerState,
        events: [],
        previousActivePlayer: null,
        currentTurnNumber: 0,
        currentTurnStartTime: null,
        finalizedAt: null,
        tradeWait: { openSince: null, accumulatedMs: 0, latchedStale: false },
      };
    }
    if (robberTracker) robberTracker.reset();
    else if (savedRobberState) {
      savedRobberState = {
        events: [],
        baselineEvents: [...savedRobberState.baselineEvents, ...savedRobberState.events],
        seedNames: savedRobberState.seedNames,
        lastRollSum: null,
      };
    }
    if (autoRollTracker) autoRollTracker.resetDevCards();
    else if (savedDevCardState) {
      savedDevCardState = { rowKeys: [], baselineKeys: [...savedDevCardState.baselineKeys, ...savedDevCardState.rowKeys] };
    }
    latestStats = null;
    overlay.setStatus("HexKit dice data was reset. (Colonist/other extensions\u2019 dice widgets are separate and unchanged.)");
  },
  () => {
    finalized = true;
    freezeTurnTimer();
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

  // Stop helpers save per-game state by default (feature toggled off
  // within the same game); syncGameLifecycle passes save=false so the
  // previous game's state is dropped, never seeded into the next game.
  const stopTracker = (save = true): void => {
    if (tracker && save) savedDiceState = tracker.getState();
    tracker?.stop();
    tracker = null;
    trackedRoot = null;
  };

  const stopTurnTimerTracker = (save = true): void => {
    if (turnTimerTracker && save) savedTurnTimerState = turnTimerTracker.getState();
    turnTimerTracker?.stop();
    turnTimerTracker = null;
  };

  const stopRobberTracker = (save = true): void => {
    if (robberTracker && save) savedRobberState = robberTracker.getState();
    robberTracker?.stop();
    robberTracker = null;
  };

  const stopAutoRollTracker = (save = true): void => {
    if (autoRollTracker && save) savedDevCardState = autoRollTracker.getDevCardState();
    autoRollTracker?.stop();
    autoRollTracker = null;
  };

  const stopTradeObserver = (): void => {
    tradeObserver?.stop();
    tradeObserver = null;
  };

  /** Freeze the turn timer at game end (live tracker or saved state). */
  const freezeTurnTimer = (): void => {
    if (turnTimerTracker) {
      turnTimerTracker.finalize();
      return;
    }
    if (savedTurnTimerState && savedTurnTimerState.finalizedAt === null) {
      const now = Date.now();
      const { previousActivePlayer, currentTurnStartTime, currentTurnNumber } = savedTurnTimerState;
      savedTurnTimerState = {
        ...savedTurnTimerState,
        finalizedAt: now,
        events: previousActivePlayer && currentTurnStartTime !== null && currentTurnNumber > 0
          ? [...savedTurnTimerState.events, {
              id: `${lifecycleGameUrl}:turn-end:${previousActivePlayer}:${currentTurnNumber}:${now}:final`,
              playerName: previousActivePlayer,
              type: "end" as const,
              timestamp: now,
              turnNumber: currentTurnNumber,
            }]
          : savedTurnTimerState.events,
      };
    }
  };

  /**
   * New game (SPA navigation changed the URL): stop every per-game
   * tracker without saving, drop saved states and overlay game state.
   * The attach* functions then recreate trackers fresh for the new game.
   */
  const syncGameLifecycle = (): void => {
    const url = window.location.href;
    if (url === lifecycleGameUrl) return;
    hexkitLog("INIT", "game URL changed; resetting per-game state", { from: lifecycleGameUrl, to: url });
    lifecycleGameUrl = url;
    stopTracker(false);
    stopTurnTimerTracker(false);
    stopRobberTracker(false);
    stopAutoRollTracker(false);
    savedDiceState = null;
    savedRobberState = null;
    savedTurnTimerState = null;
    savedDevCardState = null;
    latestStats = null;
    finalized = false;
    overlay.clearGameState();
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
    if (!historyRoot) {
      if (!tracker) {
        overlay.setStatus("Waiting for a game — dice tracking starts when a game feed appears.");
      }
      return;
    }

    if (tracker) {
      if (historyRoot !== trackedRoot) {
        // Same game, feed DOM was rebuilt (e.g. chat expanded): keep
        // every recorded roll. Creating a fresh tracker here rescanned
        // only the visible virtualized rows and lost data live (8 -> 2).
        trackedRoot = historyRoot;
        tracker.retarget(historyRoot);
        overlay.setStatus("Tracking dice rolls in this game.");
      }
      return;
    }

    trackedRoot = historyRoot;
    overlay.setStatus("Tracking dice rolls in this game.");
    tracker = new DiceTracker(historyRoot, (stats) => {
      latestStats = stats;
      overlay.setDiceStats(stats);
      if (settings.playerLuckEnabled) {
        overlay.setPlayerLuck(stats.players, finalized);
      }
    }, lifecycleGameUrl);
    if (savedDiceState) {
      tracker.seed(savedDiceState.events, savedDiceState.baselineEvents);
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
    }, lifecycleGameUrl);
    if (savedTurnTimerState) turnTimerTracker.seed(savedTurnTimerState);
    turnTimerTracker.start();
  };

  // Robber tracker has its own lifecycle. It was previously created only
  // inside attachTurnTimer(), so disabling the turn timer (or enabling
  // robber tracking after the timer started) meant it never ran at all.
  const attachRobber = (): void => {
    if (!settings.robberTrackingEnabled) {
      if (robberTracker) {
        stopRobberTracker();
        overlay.setRobberStats([]);
      }
      return;
    }
    if (robberTracker) return;
    robberTracker = new RobberTracker(
      () => findDiceHistoryRoot() ?? document.body,
      (stats) => overlay.setRobberStats(stats),
    );
    if (savedRobberState) robberTracker.seed(savedRobberState);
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
    // Dev-card state survives an auto-roll toggle within the same game;
    // syncGameLifecycle cleared it if this is a new game.
    if (savedDevCardState) autoRollTracker.seedDevCardState(savedDevCardState);
    autoRollTracker.start();
  };

  const maybeFinalizeGame = (): void => {
    if (!settings.playerLuckEnabled || finalized) {
      return;
    }
    // Cheap gate: game-end signals live in dialogs/alerts; skip both
    // sweeps (incl. getComputedStyle visibility checks) when none exist.
    if (!document.querySelector('[role="dialog"], [role="alert"], [data-testid*="victory" i], [data-testid*="game-over" i], [data-testid*="game-ended" i]')) {
      return;
    }
    const signal = findGameEndSignal();
    const text = hasVisibleGameEndText();
    if (signal || text) {
      finalized = true;
      freezeTurnTimer();
      overlay.setPlayerLuck(latestStats?.players ?? [], true);
      overlay.setStatus("Game ended. Player luck is based on recorded rolls.");
    }
  };

  // Log rows call the local player "You" while other rows use the real
  // username; register it so canonical names merge the two (no phantom
  // "You" row). Re-checked on discovery: the username element may only
  // appear once a game loads.
  const refreshLocalPlayerName = (): void => {
    // First registration wins for the page load (player-name.ts), so
    // once registered the username sweep can never change anything.
    if (!document.body || getLocalPlayerName()) return;
    const name = getCurrentUserName(document.body);
    if (name && name !== getLocalPlayerName()) {
      setLocalPlayerName(name);
      hexkitLog("INIT", `local player is ${getLocalPlayerName()} (log rows saying "You" map to this name)`);
    }
  };

  // Coalesced discovery: 150ms trailing debounce with a 1s max-wait cap.
  // The old plain debounce starved under continuous <150ms mutations
  // (animations/timers), so a new game/feed could go undiscovered.
  const discoveryCoalescer = new ScanCoalescer(() => {
    // SPA navigation to a new game resets all per-game state first.
    syncGameLifecycle();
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
  }, 150, 1000);
  const scheduleDiscovery = (): void => discoveryCoalescer.schedule();

  syncGameLifecycle();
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

  const themeCoalescer = new ScanCoalescer(() => overlay.refreshTheme(), 200, 1000);
  const themeObserver = new MutationObserver(() => themeCoalescer.schedule());
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  if (document.body) {
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  }

  const discoveryObserver = new MutationObserver((mutations) => {
    if (hasExternalMutation(mutations)) scheduleDiscovery();
  });
  if (document.body) {
    discoveryObserver.observe(document.body, { childList: true, subtree: true });
  }

  window.addEventListener("pagehide", () => {
    unsubscribe();
    stopTracker();
    stopTurnTimerTracker();
    stopRobberTracker();
    stopAutoRollTracker();
    stopTradeObserver();
    document.removeEventListener("fullscreenchange", handleFullscreenChange);
    document.removeEventListener("keydown", handleFullscreenKey, true);
    themeObserver.disconnect();
    discoveryObserver.disconnect();
    discoveryCoalescer.cancel();
    themeCoalescer.cancel();
  }, { once: true });
}

void start();
