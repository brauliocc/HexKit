/** Colonist keyboard controls: Roll Dice = Space, End Turn = Space,
 *  Full Screen = F, Pause = P, Mute = M. HexKit overrides F for native
 *  fullscreen (bypassing the member paywall) and uses Space to auto-roll. */

export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== "string") return false;
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest?.("#hexkit-overlay-host, #hexkit-integrated-host"));
}

export function shouldOverrideFullscreenKey(event: {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
}, typing: boolean): boolean {
  if (typing || event.repeat) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key.toLowerCase() === "f";
}

export function shouldSpaceRoll(input: {
  rollPromptPresent: boolean;
  endTurnPromptPresent: boolean;
  typing: boolean;
  autoRollEnabled: boolean;
}): boolean {
  // Space is also End Turn in Colonist: only fire on a confirmed
  // Roll Dice prompt, never while typing in chat.
  return input.autoRollEnabled && input.rollPromptPresent &&
    !input.endTurnPromptPresent && !input.typing;
}

export function dispatchSpaceKey(doc: Document = document): void {
  const init: KeyboardEventInit = {
    key: " ",
    code: "Space",
    keyCode: 32,
    which: 32,
    bubbles: true,
    cancelable: true,
  };
  const target = (doc.activeElement as HTMLElement | null) ?? doc.body;
  target.dispatchEvent(new KeyboardEvent("keydown", init));
  target.dispatchEvent(new KeyboardEvent("keyup", init));
  if (target !== doc.body) {
    doc.body.dispatchEvent(new KeyboardEvent("keydown", init));
    doc.body.dispatchEvent(new KeyboardEvent("keyup", init));
  }
}
