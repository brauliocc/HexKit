/**
 * [HexKit] console debug logging. Default ON (settings toggle
 * "Debug console logs") so live issues can be diagnosed from a pasted
 * console transcript. Only meaningful events are logged — never per
 * mutation. Turn off in Settings once live tracking is verified.
 */
let enabled = true;
const lastLoggedAt = new Map<string, number>();

export function setDebugLogsEnabled(value: boolean): void {
  enabled = value;
}

export function debugLogsEnabled(): boolean {
  return enabled;
}

export function hexkitLog(category: string, message: string, data?: unknown): void {
  if (!enabled) return;
  if (data === undefined) {
    console.log(`[HexKit] [${category}] ${message}`);
  } else {
    console.log(`[HexKit] [${category}] ${message}`, data);
  }
}

/** Same key+message at most once per interval (scan-loop spam guard). */
export function hexkitLogThrottled(category: string, message: string, intervalMs = 15000, data?: unknown): void {
  if (!enabled) return;
  const key = `${category}:${message}`;
  const now = Date.now();
  if (now - (lastLoggedAt.get(key) ?? 0) < intervalMs) return;
  lastLoggedAt.set(key, now);
  hexkitLog(category, message, data);
}
