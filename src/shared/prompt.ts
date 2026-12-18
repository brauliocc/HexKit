/**
 * Colonist prompt bar controls are generic clickable divs, not buttons:
 * title/description = "Roll Dice" / "Answer Trade" / "Place Settlement",
 * containing bare text plus a timer ("Roll Dice" + "00:29"). Match by
 * title attribute or text, never by button/aria-label alone.
 */
export function matchesPrompt(text: string, title: string | null, label: string): boolean {
  if (title && title.trim().toLowerCase() === label.toLowerCase()) return true;
  const normalized = text.replace(/\s+/g, " ").trim();
  const pattern = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s*\\d{1,2}:\\d{2})?$`, "i");
  return pattern.test(normalized);
}

export function findPromptElement(root: ParentNode, label: string): HTMLElement | null {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>("div, span, button, [role='button']"))
    .filter((el) => !el.closest("#hexkit-overlay-host, #hexkit-integrated-host"))
    .filter((el) => matchesPrompt(el.textContent ?? "", el.getAttribute("title"), label))
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })
    .sort((a, b) => (a.textContent ?? "").length - (b.textContent ?? "").length);
  return candidates[0] ?? null;
}

/** Click element, then ancestors, until the prompt disappears (or give up). */
export async function clickPromptWithAncestors(
  root: ParentNode,
  label: string,
  element: HTMLElement,
): Promise<boolean> {
  let current: HTMLElement | null = element;
  for (let depth = 0; depth < 5 && current; depth++) {
    current.click();
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    if (!findPromptElement(root, label)) return true;
    current = current.parentElement;
  }
  return !findPromptElement(root, label);
}

export function detectPromptState(root: ParentNode): string | null {
  for (const label of ["Discard Cards", "Roll Dice", "Place Settlement", "Place Robber", "Answer Trade"]) {
    if (findPromptElement(root, label)) return label;
  }
  const text = (root as HTMLElement).innerText ?? "";
  const rolling = text.match(/([A-Za-z0-9_]+) is rolling dice/);
  if (rolling) return `${rolling[1]} is rolling`;
  const turn = text.match(/([A-Za-z0-9_]+)(?:'s| is having a)? turn/i);
  if (/your turn/i.test(text)) return "Your Turn";
  if (turn && !/^(your|next|the|a)$/i.test(turn[1])) return `${turn[1]}'s turn`;
  return null;
}
