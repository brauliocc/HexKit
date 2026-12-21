/**
 * Append-only merge of a virtualized log window into recorded roll history.
 *
 * Colonist's log DOM only contains visible rows (~6 expanded chat, ~12
 * collapsed); expanding chat removes rows, scrolling recreates them. The log
 * is a stream, not a snapshot: recorded rolls are never deleted, and a
 * visible window that is a contiguous slice of history adds nothing. Only
 * rolls extending the recorded sequence's end are appended.
 *
 * Keys are roll identities (player:total:dice). Returns the merged key list.
 */
export function mergeRollSequences(recorded: readonly string[], visible: readonly string[]): string[] {
  if (visible.length === 0) return [...recorded];
  if (recorded.length === 0) return [...visible];

  // If the visible window already appears contiguously in history, no change.
  for (let p = recorded.length - visible.length; p >= 0; p--) {
    if (visible.every((key, i) => recorded[p + i] === key)) {
      return [...recorded];
    }
  }

  // Otherwise align the longest prefix of visible with a suffix of recorded
  // (new rolls appended at the end) and append the remainder.
  const maxOverlap = Math.min(recorded.length, visible.length);
  for (let overlap = maxOverlap; overlap > 0; overlap--) {
    const suffix = recorded.slice(recorded.length - overlap);
    if (visible.slice(0, overlap).every((key, i) => suffix[i] === key)) {
      return [...recorded, ...visible.slice(overlap)];
    }
  }

  // No overlap: visible window is entirely new (e.g. tracker started late
  // and history scrolled past). Append it; never shrink.
  return [...recorded, ...visible];
}

import { canonicalPlayerKey } from "../../shared/player-name";

export function rollKey(playerName: string | null, total: number, dice?: [number, number]): string {
  return `${playerName ? canonicalPlayerKey(playerName) : "unknown"}:${total}:${dice ? dice.join("+") : ""}`;
}
