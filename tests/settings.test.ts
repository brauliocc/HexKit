import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, sanitizeSettings } from "../src/shared/settings";

describe("settings", () => {
  it("provides safe defaults", () => {
    expect(DEFAULT_SETTINGS).toEqual({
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
      panelTab: "dice",
      panelX: -1,
      panelY: -1,
      panelMinimized: false,
    });
  });

  it("ignores malformed values and unknown keys", () => {
    expect(sanitizeSettings({ panelEnabled: false, autoRejectTrades: "yes", unused: true })).toEqual({
      ...DEFAULT_SETTINGS,
      panelEnabled: false,
    });
  });

  it("accepts a complete valid settings object", () => {
    expect(sanitizeSettings({
      panelEnabled: false,
      diceTrackingEnabled: false,
      playerLuckEnabled: false,
      fullscreenEnabled: false,
      overrideFullscreenButton: true,
      autoRejectTrades: true,
      autoRollDice: true,
      compactMode: true,
      showObservedCounts: false,
      showExpectedCounts: false,
      showDeviation: false,
      turnTimerEnabled: false,
      robberTrackingEnabled: true,
      debugLogsEnabled: true,
      panelTab: "dice",
      panelX: 100,
      panelY: 200,
      panelMinimized: true,
    })).toEqual({
      panelEnabled: false,
      diceTrackingEnabled: false,
      playerLuckEnabled: false,
      fullscreenEnabled: false,
      overrideFullscreenButton: true,
      autoRejectTrades: true,
      autoRollDice: true,
      compactMode: true,
      showObservedCounts: false,
      showExpectedCounts: false,
      showDeviation: false,
      turnTimerEnabled: false,
      robberTrackingEnabled: true,
      debugLogsEnabled: true,
      panelTab: "dice",
      panelX: 100,
      panelY: 200,
      panelMinimized: true,
    });
  });
});
