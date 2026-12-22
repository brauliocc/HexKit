/**
 * Canonical player identity across Colonist surfaces.
 *
 * The same bot appears as "bot Capon" (player list / production rows),
 * "botCapon" (some log rows) and plain "Capon" (steal rows: "Joel stole
 * Resource Card from Capon"). Keying stats by the raw string split one
 * player into duplicate rows live (Dec 21). Every tracker must key by
 * canonicalPlayerKey and display displayPlayerName.
 *
 * The local player is also "You" in log rows ("You stole Grain from
 * Ellan", "Player avatarYou ...") while production/player-list rows use
 * the real username — that split Andrew231 and a phantom "You" row in
 * the robber table live (Dec 21, steal4597). Once the content script
 * learns the local username it registers it here, and "You" resolves to
 * it everywhere canonical/display names are used (robber, dice luck,
 * timer, trades). A human actually named "You" in another seat would
 * only collide if the local username were also registered — Colonist's
 * log "You" always means the local player, so that mapping is correct.
 */
let localPlayerName: string | null = null;

export function setLocalPlayerName(name: string | null): void {
  if (!name) {
    localPlayerName = null;
    return;
  }
  const cleaned = name.replace(/^player avatar\s*/i, "").replace(/\s+/g, " ").trim();
  if (!cleaned || /^you$/i.test(cleaned)) return;
  const candidate = cleaned.replace(/^[Bb][Oo][Tt](?:[\s_-]+|(?=[A-Z]))/, "").trim() || cleaned;
  // First registration wins for the page load. Live Dec 21 human game:
  // refresh-on-discovery re-registered from a DOM scan whose first
  // username match rotated with player-card order, so "you" flips
  // between Andrew231 and Janeta#3486 and every steal from Andrew was
  // credited to Janeta (Stolen=8). The local player does not change
  // mid-page; a different later candidate is a mis-scan, never an update.
  if (localPlayerName && candidate.toLocaleLowerCase() !== localPlayerName.toLocaleLowerCase()) return;
  localPlayerName = candidate;
}

export function getLocalPlayerName(): string | null {
  return localPlayerName;
}
export function displayPlayerName(name: string): string {
  const cleaned = name
    .replace(/^player avatar\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  // "bot Capon" / "bot-Capon" / "bot_Capon" / "botCapon" -> "Capon".
  // A human name merely starting with the letters b-o-t ("Botanist")
  // is kept: the prefix only strips before a separator or a capital.
  const stripped = cleaned.replace(/^[Bb][Oo][Tt](?:[\s_-]+|(?=[A-Z]))/, "").trim();
  const display = stripped || cleaned;
  if (/^you$/i.test(display) && localPlayerName) return localPlayerName;
  return display;
}

export function canonicalPlayerKey(name: string): string {
  return displayPlayerName(name).toLocaleLowerCase();
}

/**
 * Statistic labels that leak into player lists from other widgets / DOM
 * scans — live Dec 21 build 20:35 the Robber table showed a
 * "🎲 Sevens 0/0/0" row: the previous filter compared the raw name to
 * "sevens", so the emoji prefix slipped through whichever seeding path
 * (robber feed names, overlay known-players from luck/timer) supplied it.
 * Strip leading emoji/symbols before comparing, and match the exact
 * statistic-label pattern so a human named e.g. "SevensFan" is untouched.
 * (A human literally named "Sevens" remains collateral, as before.)
 */
export function isPseudoPlayerName(name: string): boolean {
  const normalized = displayPlayerName(name)
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .replace(/[^\p{L}\p{N})]+$/u, "")
    .trim()
    .toLocaleLowerCase();
  return /^(sevens?|dice statistics|robber \(tile\)|the robber|no player( to steal from)?|prob_\d+.*)$/.test(normalized);
}
