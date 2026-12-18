import type { Confidence, RollEvent, RollSource } from "./types";

const TOTAL_PATTERN = "(2|3|4|5|6|7|8|9|10|11|12)";
const ROLL_WORD_PATTERN = "(?:rolled|rolls|roll)";

export type ParsedRoll = Omit<RollEvent, "id" | "observedAt"> & { fingerprint: string };

export function parseRollText(text: string, source: RollSource = "unknown"): ParsedRoll | null {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return null;
  }

  const pairMatch = normalized.match(new RegExp(`^(.+?)\\s+${ROLL_WORD_PATTERN}\\s+(?:a\\s+)?[\\[(]?([1-6])\\s*(?:,|\\+|and)\\s*([1-6])[\\])]?\\s*$`, "i"));
  if (pairMatch && isPlausiblePlayerName(pairMatch[1])) {
    const first = Number(pairMatch[2]);
    const second = Number(pairMatch[3]);
    return makeParsedRoll(pairMatch[1], first + second, [first, second], source, "high", normalized);
  }

  // "Alice rolled 7 (3 + 4)"
  const totalPairMatch = normalized.match(new RegExp(`^(.+?)\\s+${ROLL_WORD_PATTERN}\\s+(?:a\\s+)?${TOTAL_PATTERN}\\s*[\\[(]([1-6])\\s*(?:,|\\+|and)\\s*([1-6])[\\])]\\s*\\.?$`, "i"));
  if (totalPairMatch && isPlausiblePlayerName(totalPairMatch[1])) {
    const first = Number(totalPairMatch[3]);
    const second = Number(totalPairMatch[4]);
    if (first + second === Number(totalPairMatch[2])) {
      return makeParsedRoll(totalPairMatch[1], first + second, [first, second], source, "high", normalized);
    }
  }

  // Anchored at the end: feed entries are exactly "Alice rolled a 7". Without
  // the anchor, ordinary chat like "Bob: I rolled a 7 yesterday" was counted
  // as a roll by a fake player named "Bob: I".
  const totalMatch = normalized.match(new RegExp(`^(.+?)\\s+${ROLL_WORD_PATTERN}\\s+(?:a\\s+)?${TOTAL_PATTERN}\\s*\\.?$`, "i"));
  if (totalMatch && isPlausiblePlayerName(totalMatch[1])) {
    return makeParsedRoll(totalMatch[1], Number(totalMatch[2]), undefined, source, "high", normalized);
  }

  const eventMatch = normalized.match(new RegExp(`^${ROLL_WORD_PATTERN}\\s+(?:a\\s+)?${TOTAL_PATTERN}(?:\\s+by\\s+(.+?))?\\s*\\.?$`, "i"));
  if (eventMatch && (eventMatch[2] === undefined || isPlausiblePlayerName(eventMatch[2]))) {
    return makeParsedRoll(eventMatch[2] ?? null, Number(eventMatch[1]), undefined, source, "medium", normalized);
  }

  return null;
}

export function parseRollElement(element: Element, source: RollSource = "event-history"): ParsedRoll | null {
  const eventId = element.getAttribute("data-event-id") ?? element.getAttribute("data-id") ?? element.getAttribute("data-index");
  const imageDice = Array.from(element.querySelectorAll<HTMLImageElement>('img[alt^="dice_"]'))
    .map((image) => Number(image.alt.replace(/^dice_/i, "")))
    .filter((value) => Number.isInteger(value) && value >= 1 && value <= 6);
  const parsed = imageDice.length === 2
    ? parseRollWithDiceImages(element.textContent ?? "", [imageDice[0], imageDice[1]], source)
    : parseRollText(element.textContent ?? "", source);

  return parsed ? { ...parsed, fingerprint: eventId ? `event:${eventId}:${parsed.fingerprint}` : parsed.fingerprint } : null;
}

export function parseRollWithDiceImages(
  text: string,
  dice: [number, number],
  source: RollSource = "chat",
): ParsedRoll | null {
  const normalized = text.replace(/\s+/g, " ").trim();
  const playerMatch = normalized.match(/^(.+?)\s+rolled\b/i);
  return playerMatch && isPlausiblePlayerName(playerMatch[1])
    ? makeParsedRoll(playerMatch[1], dice[0] + dice[1], dice, source, "high", normalized)
    : null;
}

export function toRollEvent(parsed: ParsedRoll, id: string, observedAt = Date.now()): RollEvent {
  const { fingerprint: _fingerprint, ...roll } = parsed;
  return { ...roll, id, observedAt };
}

/**
 * Feed entries name the player directly ("Alice rolled ..."). Chat messages
 * in the same feed look like "Alice: I rolled a 7 yesterday" — a colon or a
 * long multi-word "name" means this is chat, not a roll event.
 */
function isPlausiblePlayerName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= 30 && !trimmed.includes(":");
}

function makeParsedRoll(
  playerName: string | null,
  total: number,
  dice: [number, number] | undefined,
  source: RollSource,
  confidence: Confidence,
  fingerprintSource: string,
): ParsedRoll {
  const cleanPlayer = playerName?.replace(/^[:\-–—]+|[:\-–—]+$/g, "").trim() || null;
  return {
    playerName: cleanPlayer,
    total,
    dice,
    source,
    confidence,
    fingerprint: `${cleanPlayer?.toLocaleLowerCase() ?? "unknown"}:${total}:${fingerprintSource.toLocaleLowerCase()}`,
  };
}
