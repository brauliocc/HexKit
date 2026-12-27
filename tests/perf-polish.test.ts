import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ScanCoalescer, hasExternalMutation } from "../src/shared/coalesce";
import { FullscreenController } from "../src/features/fullscreen/controller";
import { hexkitLogThrottled, setDebugLogsEnabled } from "../src/shared/debug";

function stubWindowTimers(): void {
  vi.stubGlobal("window", {
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ScanCoalescer", () => {
  it("debounces a burst into one trailing run", () => {
    vi.useFakeTimers();
    stubWindowTimers();
    const run = vi.fn();
    const coalescer = new ScanCoalescer(run, 150, 1000);
    coalescer.schedule();
    vi.advanceTimersByTime(100);
    coalescer.schedule();
    vi.advanceTimersByTime(100);
    coalescer.schedule();
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("max-wait cap: continuous mutations faster than the delay cannot starve the scan", () => {
    vi.useFakeTimers();
    stubWindowTimers();
    const run = vi.fn();
    const coalescer = new ScanCoalescer(run, 150, 1000);
    // Mutations every 100ms (< 150ms delay): a plain debounce never fires.
    for (let t = 0; t < 1000; t += 100) {
      coalescer.schedule();
      vi.advanceTimersByTime(100);
    }
    expect(run).toHaveBeenCalledTimes(1); // fired at the 1s cap
    // And it keeps firing at least every max-wait under continued churn.
    for (let t = 0; t < 1000; t += 100) {
      coalescer.schedule();
      vi.advanceTimersByTime(100);
    }
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("trade latency: 150ms delay / 250ms cap fires within 250ms under churn", () => {
    vi.useFakeTimers();
    stubWindowTimers();
    const run = vi.fn();
    const coalescer = new ScanCoalescer(run, 150, 250);
    coalescer.schedule();
    vi.advanceTimersByTime(100);
    coalescer.schedule();
    vi.advanceTimersByTime(100);
    coalescer.schedule();
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50); // 250ms from first mutation
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("cancel drops the pending run; runNow runs immediately once", () => {
    vi.useFakeTimers();
    stubWindowTimers();
    const run = vi.fn();
    const coalescer = new ScanCoalescer(run, 150, 1000);
    coalescer.schedule();
    coalescer.cancel();
    vi.advanceTimersByTime(2000);
    expect(run).not.toHaveBeenCalled();
    coalescer.schedule();
    coalescer.runNow();
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("hasExternalMutation ignores mutations inside the overlay host", () => {
    const inside = { target: { closest: (sel: string) => (sel === "#hexkit-overlay-host" ? {} : null) } };
    const outside = { target: { closest: () => null } };
    expect(hasExternalMutation([inside] as never)).toBe(false);
    expect(hasExternalMutation([inside, outside] as never)).toBe(true);
    expect(hasExternalMutation([])).toBe(false);
  });
});

describe("settings save queue / patch-only writes", () => {
  async function freshSettings(chromeStub: unknown) {
    vi.resetModules();
    vi.stubGlobal("chrome", chromeStub);
    return import("../src/shared/settings");
  }

  it("writes only patch keys, not the whole settings object", async () => {
    const set = vi.fn(async (_items: Record<string, unknown>) => undefined);
    const settings = await freshSettings({
      storage: { sync: { get: async (defaults: object) => ({ ...defaults, panelTab: "timer" }), set } },
    });
    await settings.loadSettings();
    const next = await settings.saveSettings({ autoRollDice: true });
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0][0]).toEqual({ autoRollDice: true, settingsVersion: 1 });
    // Return value is still the full merged settings.
    expect(next.autoRollDice).toBe(true);
    expect(next.panelTab).toBe("timer");
  });

  it("serializes concurrent saves in order", async () => {
    const order: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const set = vi.fn(async (items: Record<string, unknown>) => {
      const key = Object.keys(items).find((k) => k !== "settingsVersion") ?? "?";
      order.push(`start:${key}`);
      if (key === "panelX") await new Promise<void>((resolve) => { releaseFirst = resolve; });
      order.push(`end:${key}`);
    });
    const settings = await freshSettings({
      storage: { sync: { get: async (defaults: object) => ({ ...defaults }), set } },
    });
    await settings.loadSettings();
    const first = settings.saveSettings({ panelX: 10 });
    const second = settings.saveSettings({ panelY: 20 });
    await vi.waitFor(() => expect(order).toEqual(["start:panelX"]));
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["start:panelX", "end:panelX", "start:panelY", "end:panelY"]);
  });

  it("a failed write does not reject and does not break later saves", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let calls = 0;
    const set = vi.fn(async () => {
      calls++;
      if (calls === 1) throw new Error("quota");
    });
    const settings = await freshSettings({
      storage: { sync: { get: async (defaults: object) => ({ ...defaults }), set } },
    });
    await settings.loadSettings();
    const next = await settings.saveSettings({ compactMode: true }); // resolves despite failure
    expect(next.compactMode).toBe(true);
    await settings.saveSettings({ compactMode: false });
    expect(calls).toBe(2);
    expect(console.error).toHaveBeenCalled();
  });

  it("loadSettings failure falls back to defaults", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const settings = await freshSettings({
      storage: { sync: { get: async () => { throw new Error("storage down"); }, set: async () => undefined } },
    });
    const loaded = await settings.loadSettings();
    expect(loaded).toEqual(settings.DEFAULT_SETTINGS);
    expect(loaded.debugLogsEnabled).toBe(true); // debug logs stay default-on
  });

  it("sanitizeSettingsPatch drops invalid values instead of defaulting over stored ones", async () => {
    const settings = await freshSettings({ storage: { sync: { get: async (d: object) => d, set: async () => undefined } } });
    expect(settings.sanitizeSettingsPatch({
      autoRollDice: true,
      panelX: Number.NaN,
      panelTab: "bogus",
      compactMode: "yes" as never,
    })).toEqual({ autoRollDice: true });
  });
});

describe("fullscreen controller", () => {
  function stubDocument(elements: Record<string, unknown>) {
    const listeners = new Map<string, Set<() => void>>();
    const doc = {
      fullscreenElement: null as unknown,
      documentElement: elements.documentElement,
      body: elements.body,
      querySelector: () => elements.canvas ?? null,
      exitFullscreen: async () => { doc.fullscreenElement = null; },
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => listeners.get(type)?.delete(fn),
    };
    vi.stubGlobal("document", doc);
    stubWindowTimers();
    return {
      doc,
      fireFullscreenChange: () => listeners.get("fullscreenchange")?.forEach((fn) => fn()),
    };
  }

  it("prefers standard requestFullscreen over webkit", async () => {
    const standard = vi.fn(async () => undefined);
    const webkit = vi.fn(() => undefined);
    const { doc } = stubDocument({
      documentElement: {
        requestFullscreen: function (this: unknown) { doc.fullscreenElement = this; return standard(); },
        webkitRequestFullscreen: webkit,
      },
      body: {},
    });
    const listener = vi.fn();
    await new FullscreenController(listener).toggle();
    expect(standard).toHaveBeenCalledTimes(1);
    expect(webkit).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledWith(true);
  });

  it("waits for a delayed fullscreenchange instead of declaring failure", async () => {
    vi.useFakeTimers();
    const { doc, fireFullscreenChange } = stubDocument({
      documentElement: { requestFullscreen: async () => undefined }, // resolves before element is set
      body: { requestFullscreen: vi.fn(async () => undefined) },
    });
    const listener = vi.fn();
    const pending = new FullscreenController(listener).toggle();
    await vi.advanceTimersByTimeAsync(300);
    doc.fullscreenElement = doc.documentElement;
    fireFullscreenChange();
    await pending;
    expect(listener).toHaveBeenCalledWith(true);
    expect((doc.body as { requestFullscreen: ReturnType<typeof vi.fn> }).requestFullscreen).not.toHaveBeenCalled();
  });

  it("times out per candidate, then surfaces failure", async () => {
    vi.useFakeTimers();
    stubDocument({
      documentElement: { requestFullscreen: async () => undefined }, // never grants
      body: { requestFullscreen: async () => undefined },
      canvas: null,
    });
    const pending = new FullscreenController().toggle();
    const assertion = expect(pending).rejects.toThrow(/Fullscreen not granted/);
    await vi.advanceTimersByTimeAsync(2500); // 1s timeout x 2 candidates
    await assertion;
  });
});

describe("debug throttle map cap", () => {
  it("evicts oldest keys so the map cannot grow without bound", () => {
    setDebugLogsEnabled(true);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    hexkitLogThrottled("CAPTEST", "first", 60000);
    hexkitLogThrottled("CAPTEST", "first", 60000); // throttled
    expect(log).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 300; i++) hexkitLogThrottled("CAPTEST", `key-${i}`, 60000);
    log.mockClear();
    hexkitLogThrottled("CAPTEST", "key-299", 60000); // recent: still throttled
    expect(log).not.toHaveBeenCalled();
    hexkitLogThrottled("CAPTEST", "first", 60000); // evicted: logs again
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe("manifest", () => {
  it("has no redundant host_permissions and narrow web_accessible_resources", () => {
    const manifest = JSON.parse(readFileSync("manifest.json", "utf8")) as Record<string, unknown>;
    expect(manifest.version).toBe("0.3.0");
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.web_accessible_resources).toEqual([{
      resources: ["icons/icon-32.png"],
      matches: ["https://colonist.io/*", "https://www.colonist.io/*"],
    }]);
  });
});
