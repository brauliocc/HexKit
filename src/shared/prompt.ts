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
    .filter((el) => !el.closest("#hexkit-overlay-host"))
    .filter((el) => matchesPrompt(el.textContent ?? "", el.getAttribute("title"), label))
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })
    .sort((a, b) => (a.textContent ?? "").length - (b.textContent ?? "").length);
  return candidates[0] ?? null;
}

/**
 * Ancestor of a prompt element that is still solely that prompt: its
 * text/title must still match the label (plus optional timer), so a
 * wrapper that also contains other controls (End Turn, trade buttons…)
 * is never clicked. Exported for tests.
 */
export function promptAncestorTarget(
  element: HTMLElement,
  label: string,
  depth: number,
): HTMLElement | null {
  let current: HTMLElement | null = element;
  for (let i = 0; i < depth && current; i++) current = current.parentElement;
  if (!current) return null;
  if (depth === 0) return current;
  if (current.tagName === "BODY" || current.tagName === "HTML") return null;
  if (!matchesPrompt(current.textContent ?? "", current.getAttribute("title"), label)) return null;
  return current;
}

/**
 * Click a prompt control, re-finding and revalidating it immediately
 * before every click. Returns true when the prompt is gone.
 *
 * Click safety: the element captured at decision time can be stale by
 * click time (prompt flipped to End Turn / Place Settlement, panel
 * re-rendered, offer changed). The old helper clicked that captured
 * node and then climbed up to 5 ancestors blindly — an ancestor click
 * can land on whatever control replaced the prompt. Now: re-find the
 * prompt by label before each click and abort (no click) if it is gone
 * or no longer matches; climb at most 2 ancestors, and only wrappers
 * that are still solely this prompt (see promptAncestorTarget). Click
 * events bubble, so the element itself normally reaches the handler;
 * ancestors are only a fallback for target-checking handlers.
 * `shouldContinue` (generation token) cancels pending clicks when the
 * owning feature is disabled mid-flight.
 */
export async function clickPromptRevalidated(
  root: ParentNode,
  label: string,
  options: { shouldContinue?: () => boolean } = {},
): Promise<boolean> {
  const cancelled = () => options.shouldContinue !== undefined && !options.shouldContinue();
  for (let depth = 0; depth <= 2; depth++) {
    if (cancelled()) return false;
    const fresh = findPromptElement(root, label);
    if (!fresh) return true; // prompt gone/changed: never click stale node
    if (fresh.isConnected === false) return false;
    const target = promptAncestorTarget(fresh, label, depth);
    if (!target) return false; // no safe ancestor left; prompt still up
    target.click();
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    if (cancelled()) return false;
    if (!findPromptElement(root, label)) return true;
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
