/**
 * [HexKit] console debug logging. Default ON (settings toggle
 * "Debug console logs") so live issues can be diagnosed from a pasted
 * console transcript. Only meaningful events are logged — never per
 * mutation. Turn off in Settings once live tracking is verified.
 */
let enabled = true;
const lastLoggedAt = new Map<string, number>();
// Throttle keys embed dynamic text (fingerprints, row text); cap the map
// so a long game cannot grow it without bound. Oldest entries evict first
// (Map preserves insertion order).
const MAX_THROTTLE_KEYS = 256;

export function setDebugLogsEnabled(value: boolean): void {
  enabled = value;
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
  lastLoggedAt.delete(key); // refresh recency before re-inserting
  lastLoggedAt.set(key, now);
  while (lastLoggedAt.size > MAX_THROTTLE_KEYS) {
    const oldest = lastLoggedAt.keys().next().value;
    if (oldest === undefined) break;
    lastLoggedAt.delete(oldest);
  }
  hexkitLog(category, message, data);
}
