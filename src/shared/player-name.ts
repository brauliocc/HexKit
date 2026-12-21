/**
 * Canonical player identity across Colonist surfaces.
 *
 * The same bot appears as "bot Capon" (player list / production rows),
 * "botCapon" (some log rows) and plain "Capon" (steal rows: "Joel stole
 * Resource Card from Capon"). Keying stats by the raw string split one
 * player into duplicate rows live (Dec 21). Every tracker must key by
 * canonicalPlayerKey and display displayPlayerName.
 */
export function displayPlayerName(name: string): string {
  const cleaned = name
    .replace(/^player avatar\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  // "bot Capon" / "bot-Capon" / "bot_Capon" / "botCapon" -> "Capon".
  // A human name merely starting with the letters b-o-t ("Botanist")
  // is kept: the prefix only strips before a separator or a capital.
  const stripped = cleaned.replace(/^[Bb][Oo][Tt](?:[\s_-]+|(?=[A-Z]))/, "").trim();
  return stripped || cleaned;
}

export function canonicalPlayerKey(name: string): string {
  return displayPlayerName(name).toLocaleLowerCase();
}
