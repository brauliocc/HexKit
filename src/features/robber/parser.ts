/**
 * Robber tracking from the game log stream. Log phrasings verified live
 * Dec 18-21, 2026 (steal / moved Robber to prob_N tile / blocked rows).
 */
import { canonicalPlayerKey, displayPlayerName, getLocalPlayerName, isPseudoPlayerName } from "../../shared/player-name";
export type RobberEvent =
  | { kind: "steal"; thief: string; victim: string; cards: number }
  | { kind: "robberMoved"; player: string }
  | { kind: "blocked"; victim: string; resource: string | null; count: number }
  | { kind: "robberPlaced"; player: string; tile: string }
  | { kind: "tileBlocked"; tile: string; resource: string | null }
  | { kind: "knight"; player: string }
  | { kind: "builtCity"; player: string }
  | { kind: "noSteal" }
  | { kind: "production"; player: string; rollSum: number; resources: Record<string, number> };

const RESOURCES = ["lumber", "brick", "wool", "grain", "ore"];

/**
 * Feed entries name the player directly ("Alice stole ..."). Chat in the
 * same feed looks like "Janeta: Suraj stole Brick from you" — a colon or
 * a long multi-word "name" means chat, not a log event. Mirrors the dice
 * parser's isPlausiblePlayerName (dice/parser.ts).
 */
export function isPlausibleRobberName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= 30 && !trimmed.includes(":");
}

export function parseRobberLogText(text: string): RobberEvent | null {
  const t = text.replace(/\s+/g, " ").trim();
  let m = t.match(/^(.+?)\s+stole\s+(?:(\d+)\s+cards?\s+|a card\s+|Resource Card\s+|lumber\s+|brick\s+|wool\s+|grain\s+|ore\s+)?from\s+(.+?)\.?$/i);
  if (m && isPlausibleRobberName(m[1]) && isPlausibleRobberName(m[3])) {
    return { kind: "steal", thief: m[1].trim(), victim: m[3].trim(), cards: m[2] ? Number(m[2]) : 1 };
  }
  m = t.match(/^(.+?)\s+moved Robber\b.*?to\s+(?:prob_)?(\d+)?\s*(lumber|brick|wool|grain|ore)?/i);
  if (m && isPlausibleRobberName(m[1])) return { kind: "robberPlaced", player: m[1].trim(), tile: `${m[2] ?? "?"} ${m[3]?.toLowerCase() ?? ""}`.trim() };
  m = t.match(/^(?:prob_)?(\d+)?\s*(lumber|brick|wool|grain|ore)?\s*(?:tile\s+)?is blocked by the Robber/i);
  if (m) return { kind: "tileBlocked", tile: `${m[1] ?? "?"} ${m[2]?.toLowerCase() ?? ""}`.trim(), resource: m[2]?.toLowerCase() ?? null };
  if (/^no player to steal from/i.test(t)) return { kind: "noSteal" };
  m = t.match(/^(.+?)\s+used Knight/i);
  if (m && isPlausibleRobberName(m[1])) return { kind: "knight", player: m[1].trim() };
  // "botAsare built a City city (+1 VP)" — city evidence for Missed amount.
  m = t.match(/^(.+?)\s+built a City\b/i);
  if (m && isPlausibleRobberName(m[1])) return { kind: "builtCity", player: m[1].trim() };
  m = t.match(/^(.+?)\s+(?:moved|placed)\s+the robber/i);
  if (m && isPlausibleRobberName(m[1])) return { kind: "robberMoved", player: m[1].trim() };
  // Anchored: unanchored, chat like "Janeta: the robber blocked Bob"
  // would parse as a blocked event.
  m = t.match(/^(?:the\s+)?robber blocked\s+(.+?)(?:'s)?\s+(lumber|brick|wool|grain|ore)?/i);
  if (m && isPlausibleRobberName(m[1])) return { kind: "blocked", victim: m[1].trim(), resource: m[2]?.toLowerCase() ?? null, count: 1 };
  m = t.match(/^(.+?)\s+was blocked/i);
  if (m && isPlausibleRobberName(m[1])) return { kind: "blocked", victim: m[1].trim(), resource: null, count: 1 };
  void RESOURCES;
  return null;
}

export type PlayerRobberStats = {
  playerName: string;
  stolenFromTimes: number;
  stolenCards: number;
  blocks: number;
  resourcesMissed: number;
  missedByResource: Record<string, number>;
};

/**
 * Indices of robberPlaced events that duplicate the current placement.
 * Live Dec 21 (steal4597): Ellan, victim on 6-lumber, got Blocked 1 at
 * placement, then Blocked 1->2 on the first blocked 6 roll with no new
 * placement — the placement was credited twice (a re-emitted/duplicated
 * placement event in the merged stream). The robber cannot be placed on
 * the tile it already sits on, so a robberPlaced for the same tile with
 * no intervening placement on a different tile is the same placement:
 * Blocked (and robberMoves) count once per placement per player, while
 * Missed still counts per blocked roll. Moving away and back (an
 * intervening different tile) is a new placement and counts again.
 */
export function duplicatePlacementIndices(events: readonly RobberEvent[]): Set<number> {
  const dup = new Set<number>();
  let currentTile: string | null = null;
  events.forEach((e, i) => {
    if (e.kind !== "robberPlaced") return;
    // Unknown tile ("?" — tile alts missing from the row): two unknown
    // placements cannot be shown to be the same tile, so never dedupe
    // them; and the robber did move, so a later known placement is new
    // even if it matches the tile before the unknown move.
    if (e.tile.startsWith("?")) {
      currentTile = null;
      return;
    }
    if (e.tile === currentTile) dup.add(i);
    else currentTile = e.tile;
  });
  return dup;
}

/**
 * Player names appearing as actors in log rows (setup placements, rolls,
 * production, trades...). Used to seed zero rows so every player is listed
 * from game start — live Dec 21 a player (Kemme) was omitted from the
 * Robber table until her first steal involvement.
 */
export function playerNamesFromRowTexts(texts: readonly string[]): string[] {
  const names = new Map<string, string>();
  const verb = "(?:rolled|got|placed|wants to give|gave|built|bought|used|moved Robber|stole|discarded|received|traded|blocked trading|unblocked trading)";
  for (const raw of texts) {
    const text = raw.replace(/\s+/g, " ").trim().replace(/^Player avatar\s*/i, "");
    const m = text.match(new RegExp(`^(.+?)\\s+${verb}\\b`, "i"));
    if (!m) continue;
    const name = m[1].trim();
    if (!name || name.length > 32 || /[:/]/.test(name)) continue;
    // Pseudo-players: "Sevens 0/0" / "🎲 Sevens 0/0/0" appeared as
    // robber-table rows live (Dec 21) — sevens are a summary count.
    if (isPseudoPlayerName(name) || /^game\b/i.test(name)) continue;
    names.set(canonicalPlayerKey(name), displayPlayerName(name));
  }
  return [...names.values()];
}

export function calculateRobberStats(
  events: readonly RobberEvent[],
  seedPlayerNames: readonly string[] = [],
): PlayerRobberStats[] {
  const duplicatePlacements = duplicatePlacementIndices(events);
  const by = new Map<string, PlayerRobberStats>();
  const get = (name: string): PlayerRobberStats => {
    // "bot Capon" (player list/production) vs "Capon" (steal rows) vs
    // "botCapon": one canonical key, stripped display name. Keying by the
    // raw string split bots into duplicate rows live (Dec 21).
    const key = canonicalPlayerKey(name);
    let s = by.get(key);
    if (!s) {
      s = { playerName: displayPlayerName(name), stolenFromTimes: 0, stolenCards: 0, blocks: 0, resourcesMissed: 0, missedByResource: {} };
      by.set(key, s);
    }
    return s;
  };
  // "stole Brick from you" (lowercase, human games): victim is the local
  // player. If the local name is not registered yet, credit nobody for
  // now — stats recompute from the event stream on every scan, so the
  // steal lands correctly once registration happens. Never guess another
  // real player (Dec 21: steals from Andrew231 credited to Janeta#3486).
  const victimResolvable = (victim: string): boolean =>
    !/^you$/i.test(victim.trim()) || getLocalPlayerName() !== null;
  for (const name of seedPlayerNames) if (!isPseudoPlayerName(name)) get(name);
  events.forEach((e) => {
    if (e.kind === "steal") {
      if (victimResolvable(e.victim)) {
        const v = get(e.victim); v.stolenFromTimes += 1; v.stolenCards += e.cards;
      }
      get(e.thief); // seed the thief's row even with no other involvement
    } else if (e.kind === "robberMoved" || e.kind === "robberPlaced" || e.kind === "knight") {
      get(e.player); // seed the actor's row; Blocked/Missed come from inference below
    } else if (e.kind === "builtCity") {
      get(e.player);
    } else if (e.kind === "tileBlocked" || e.kind === "production" || e.kind === "noSteal") {
      // Handled by adjacency inference below.
    } else {
      const v = get(e.victim);
      v.blocks += 1;
      v.resourcesMissed += e.count;
      if (e.resource) v.missedByResource[e.resource] = (v.missedByResource[e.resource] ?? 0) + e.count;
    }
  });
  // Adjacency inference: production on roll N of resource R implies the
  // player sits on an N/R tile; amount = max observed (1 settlement,
  // 2 city, multiples for several settlements). Duplicate N/R hexes are
  // indistinguishable in the log, BUT production of R on roll N while the
  // robber sits on an N/R tile proves a second, unblocked N/R tile: the
  // amount still received then is not missed. Effective missed per
  // blocked roll = max(0, unblockedAmount - amountReceivedWhileBlocked).
  // (Dec 21 false positive: Andrew's grain came from the center 9 while
  // the robber blocked the west 9-grain; he was credited Blocked/Missed.)
  const unblocked = new Map<string, Map<string, number>>();
  const whileBlocked = new Map<string, Map<string, number>>();
  let robberTile: string | null = null;
  const bump = (map: Map<string, Map<string, number>>, player: string, tile: string, amount: number) => {
    let tiles = map.get(player);
    if (!tiles) { tiles = new Map(); map.set(player, tiles); }
    tiles.set(tile, Math.max(tiles.get(tile) ?? 0, amount));
  };
  for (const e of events) {
    if (e.kind === "robberPlaced") robberTile = e.tile;
    if (e.kind === "steal" && robberTile) {
      // Steal victim must be adjacent to the tile the robber just moved
      // to — adjacency evidence even if the victim never produced that
      // resource on that number in the observed log (Dec 21: Agnola on
      // 5-grain twice, Blocked/Missed stayed 0). Amount 1 (settlement)
      // unless production evidence shows a city (bump keeps the max).
      if (!victimResolvable(e.victim)) continue;
      get(e.victim);
      bump(unblocked, canonicalPlayerKey(e.victim), robberTile, 1);
      continue;
    }
    if (e.kind !== "production") continue;
    get(e.player);
    const key = canonicalPlayerKey(e.player);
    for (const [resource, count] of Object.entries(e.resources)) {
      const tile = `${e.rollSum} ${resource}`;
      bump(robberTile === tile ? whileBlocked : unblocked, key, tile, count);
    }
  }
  // City evidence (Dec 21 fort8956: Pazit's city on blocked 6-grain,
  // Missed rose 1/blocked roll instead of 2). Production of 2 already
  // raises the unblocked amount via bump() above, but a city built after
  // the last unblocked production of that tile leaves the amount at the
  // settlement's 1. A "built a City" row by a player with known adjacency
  // to the tile therefore upgrades that tile's amount to 2 for blocked
  // rolls AFTER the build (earlier blocked rolls keep the old amount).
  // Only when the observed amount is still <2, so production evidence
  // that already reflects the city is never double-counted. Which of a
  // player's adjacencies the city sits on is not in the log; a city
  // doubles every tile its vertex touches, so upgrading known
  // adjacencies is the best available inference.
  const cityBuilds: { playerKey: string; eventIndex: number }[] = [];
  events.forEach((e, eventIndex) => {
    if (e.kind === "builtCity") cityBuilds.push({ playerKey: canonicalPlayerKey(e.player), eventIndex });
  });
  const effectiveMissed = (playerKey: string, tile: string, atEventIndex = Infinity): number => {
    const total = unblocked.get(playerKey)?.get(tile) ?? 0;
    const stillGot = whileBlocked.get(playerKey)?.get(tile) ?? 0;
    const base = Math.max(0, total - stillGot);
    if (base > 0 && total < 2
      && cityBuilds.some((c) => c.playerKey === playerKey && c.eventIndex < atEventIndex)) {
      return Math.max(base, 2 - stillGot);
    }
    return base;
  };
  // Retroactive: placements/blocked rolls apply to adjacency learned later.
  // "No player to steal from" proves nobody was adjacent to that placement,
  // so it credits no Blocked and its blocked rolls credit no Missed, even
  // if production inference later suggests adjacency (built afterwards).
  let placementEmpty = false;
  events.forEach((e, eventIndex) => {
    if (e.kind === "robberPlaced") {
      // Same placement re-emitted: Blocked already credited; do not
      // credit again (Missed below still counts per blocked roll).
      if (duplicatePlacements.has(eventIndex)) return;
      placementEmpty = false;
      // Peek: a noSteal immediately following voids this placement. The
      // steal/no-steal row always directly follows the move row in the log.
      const idx = events.indexOf(e);
      if (events[idx + 1]?.kind === "noSteal") placementEmpty = true;
      if (placementEmpty) return;
      for (const playerKey of unblocked.keys()) {
        if (effectiveMissed(playerKey, e.tile) > 0) get(playerKey).blocks += 1;
      }
    } else if (e.kind === "tileBlocked") {
      if (placementEmpty) return;
      for (const playerKey of unblocked.keys()) {
        const amount = effectiveMissed(playerKey, e.tile, eventIndex);
        if (amount > 0) {
          const v = get(playerKey);
          v.resourcesMissed += amount;
          if (e.resource) v.missedByResource[e.resource] = (v.missedByResource[e.resource] ?? 0) + amount;
        }
      }
    }
  });
  return [...by.values()]
    .filter((p) => p.playerName !== "Robber (tile)")
    .sort((a, b) => a.playerName.localeCompare(b.playerName));
}

/** Human-readable adjacency inference, for [ROBBER] debug logs. */
export function robberInferenceNotes(events: readonly RobberEvent[]): string[] {
  const notes: string[] = [];
  const seen = new Set<string>();
  const push = (note: string) => { if (!seen.has(note)) { seen.add(note); notes.push(note); } };
  let robberTile: string | null = null;
  // Players with production-inferred adjacency per tile, to explain
  // Blocked/Missed credit moving between players as evidence arrives
  // (Dec 21 fort8956: blocked-6 credit sat on Kelsey mid-game, final
  // totals correctly on Pazit). Stats are recomputed from the whole
  // event stream on every scan, so earlier credit is reattributed when
  // steal-victim / production-while-blocked evidence identifies the
  // player actually on the blocked tile — final totals are the
  // recomputed ones, the shift itself is expected.
  const productionAdjacent = new Map<string, Set<string>>();
  for (const e of events) {
    if (e.kind === "robberPlaced") robberTile = e.tile;
    if (e.kind === "builtCity") {
      push(`${displayPlayerName(e.player)} built a City; known adjacencies upgrade to amount 2 for blocked rolls after the build (city tile itself is not in the log)`);
    }
    if (e.kind === "steal" && robberTile) {
      push(`${displayPlayerName(e.victim)} inferred adjacent to ${robberTile} (steal victim must sit on the robber tile); Blocked/Missed credited from steal even without observed production`);
      const others = [...(productionAdjacent.get(robberTile) ?? [])]
        .filter((p) => canonicalPlayerKey(p) !== canonicalPlayerKey(e.victim));
      if (others.length > 0) {
        push(`Blocked/Missed for ${robberTile} is recomputed as evidence arrives: credit may move from ${others.map(displayPlayerName).join(", ")} (production-inferred) to ${displayPlayerName(e.victim)} (steal victim) — final totals are the recomputed ones`);
      }
    }
    if (e.kind === "noSteal" && robberTile) {
      const note = `nobody adjacent to ${robberTile} ("No player to steal from"); that placement credits no Blocked/Missed`;
      if (!seen.has(note)) { seen.add(note); notes.push(note); }
    }
    if (e.kind === "production") {
      for (const [resource, count] of Object.entries(e.resources)) {
        const tile = `${e.rollSum} ${resource}`;
        let adjacent = productionAdjacent.get(tile);
        if (!adjacent) { adjacent = new Set(); productionAdjacent.set(tile, adjacent); }
        adjacent.add(e.player);
        push(robberTile === tile
          ? `${displayPlayerName(e.player)} still got ${count} ${resource} on ${e.rollSum} while robber on ${tile} -> has another ${tile} tile; that amount is NOT missed, and any Blocked/Missed credit previously shown for ${displayPlayerName(e.player)} on ${tile} is reattributed on recompute`
          : `${displayPlayerName(e.player)} inferred adjacent to ${tile} (got ${count} ${resource} on ${e.rollSum}); duplicate ${tile} hexes are indistinguishable in the log, so Blocked/Missed for this tile is best-effort and may be reattributed as steal/production evidence arrives`);
      }
    }
  }
  return notes;
}

/** Row string interleaving text nodes + img alts in DOM order.
 * Live log: "botBonney moved Robber to" + img[alt=robber] img[alt=prob_5]
 * img[alt="grain tile"] — textContent alone loses the tile. */
export function rowTextWithAlts(el: HTMLElement): string {
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === 3) parts.push(node.textContent ?? "");
    else if ((node as HTMLElement).tagName === "IMG") parts.push((node as HTMLImageElement).alt ?? "");
    else node.childNodes.forEach(walk);
  };
  walk(el);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** Strip log-row avatar alt text glued to names ("Player avatarAndrew231"). */
export function cleanLogName(name: string): string {
  return name.replace(/^player avatar\s*/i, "").trim();
}

const CANDIDATE_ROW = /\b(stole|robber|knight|blocked|rolled|got|built a City)\b/i;
export function isRobberCandidateRow(text: string): boolean {
  return CANDIDATE_ROW.test(text);
}

/**
 * Pure row-stream -> robber events. Input is interleaved row text
 * (text nodes + img alts in DOM order, see rowTextWithAlts), in log order.
 * Roll rows set the production context; "NAME got [resources]" rows become
 * production events for adjacency inference. `initialRollSum` carries the
 * last roll seen in a previous window (virtualized log).
 */
export function robberEventsFromRowTexts(
  texts: readonly string[],
  initialRollSum: number | null = null,
): { events: RobberEvent[]; lastRollSum: number | null; skipped: string[] } {
  const events: RobberEvent[] = [];
  const skipped: string[] = [];
  let lastRollSum = initialRollSum;
  for (const raw of texts) {
    const text = raw.replace(/\s+/g, " ").trim();
    if (!text || text.length > 160) continue;
    const dice = [...text.matchAll(/\bdice_(\d)\b/g)].map((m) => Number(m[1]));
    if (/\brolled\b/i.test(text) && dice.length === 2) {
      lastRollSum = dice[0] + dice[1];
      continue;
    }
    const got = text.match(/^(.+?)\s+got\s+(.+)$/i);
    // Chat guard: "Janeta: Andrew231 got Grain" is chat, not production.
    if (got && isPlausibleRobberName(cleanLogName(got[1])) && !/got .+ from /i.test(text)) {
      const resources: Record<string, number> = {};
      for (const word of got[2].toLowerCase().split(/[^a-z]+/)) {
        if (RESOURCES.includes(word)) resources[word] = (resources[word] ?? 0) + 1;
      }
      if (Object.keys(resources).length > 0) {
        if (lastRollSum !== null) {
          events.push({ kind: "production", player: cleanLogName(got[1]), rollSum: lastRollSum, resources });
        } else {
          skipped.push(`production without roll context: ${text}`);
        }
        continue;
      }
    }
    const event = parseRobberLogText(text);
    if (event) {
      if (event.kind === "steal") {
        event.thief = cleanLogName(event.thief);
        event.victim = cleanLogName(event.victim);
      } else if ("player" in event) {
        event.player = cleanLogName(event.player);
      }
      events.push(event);
    } else if (/\b(stole|steal|robber|knight|blocked)\b/i.test(text)) {
      skipped.push(`unparsed candidate row: ${text}`);
    }
  }
  return { events, lastRollSum, skipped };
}

export function robberEventKey(event: RobberEvent): string {
  // Production rollSum is context-dependent (virtualized window may lose
  // the roll row); exclude it so the same row keys identically across scans.
  if (event.kind === "production") {
    return JSON.stringify({ kind: event.kind, player: canonicalPlayerKey(event.player), resources: event.resources });
  }
  if (event.kind === "steal") {
    return JSON.stringify({ ...event, thief: canonicalPlayerKey(event.thief), victim: canonicalPlayerKey(event.victim) });
  }
  if ("player" in event) {
    return JSON.stringify({ ...event, player: canonicalPlayerKey(event.player) });
  }
  return JSON.stringify(event);
}
