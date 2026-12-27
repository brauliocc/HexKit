export type FullscreenStateListener = (active: boolean) => void;

/** How long to wait for `fullscreenchange` after a request resolves. */
const FULLSCREEN_CHANGE_TIMEOUT_MS = 1000;

export class FullscreenController {
  private listener: FullscreenStateListener;

  constructor(listener: FullscreenStateListener = () => undefined) {
    this.listener = listener;
  }

  setListener(listener: FullscreenStateListener): void {
    this.listener = listener;
  }

  isActive(): boolean {
    return document.fullscreenElement !== null;
  }

  /**
   * Must be called synchronously from the user-gesture handler so transient
   * activation is preserved. Tries documentElement, body, then the game
   * canvas/container; surfaces the actual rejection name/message.
   */
  toggle(): Promise<void> {
    if (document.fullscreenElement) {
      return document.exitFullscreen().then(() => this.listener(this.isActive()));
    }
    const candidates: HTMLElement[] = [
      document.documentElement,
      document.body,
      document.querySelector<HTMLElement>("canvas"),
    ].filter((el): el is HTMLElement => el !== null);
    const errors: string[] = [];
    const attempt = (index: number): Promise<void> => {
      const el = candidates[index];
      if (!el) {
        return Promise.reject(new Error(
          `Fullscreen not granted (${[...new Set(errors)].join("; ") || "no element"}). ` +
          "Edge may require allowing fullscreen for colonist.io in site settings."));
      }
      // Prefer the standard API; webkit-prefixed is only a fallback for
      // engines without it (it returns undefined and reports via event).
      const request = (typeof el.requestFullscreen === "function"
        ? el.requestFullscreen.bind(el)
        : (el as HTMLElement & {
            webkitRequestFullscreen?: () => Promise<void> | void;
          }).webkitRequestFullscreen?.bind(el));
      if (!request) {
        errors.push("requestFullscreen unavailable");
        return attempt(index + 1);
      }
      let result: Promise<void> | void;
      try {
        result = request();
      } catch (error) {
        errors.push(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
        return attempt(index + 1);
      }
      return Promise.resolve(result)
        .then(async () => {
          // The request promise can resolve before fullscreenElement is
          // set (and the webkit form has no promise at all): wait for
          // the change event, with a timeout, before declaring failure
          // and trying the next candidate element.
          if (!document.fullscreenElement && !(await waitForFullscreenChange())) {
            throw new Error("fullscreenElement is null after request");
          }
          this.listener(true);
        })
        .catch((error: unknown) => {
          errors.push(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
          return attempt(index + 1);
        });
    };
    return attempt(0);
  }

  handleFullscreenChange(): void {
    this.listener(this.isActive());
  }
}

/** Resolves true if fullscreen becomes active within the timeout. */
function waitForFullscreenChange(): Promise<boolean> {
  if (document.fullscreenElement) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (active: boolean): void => {
      window.clearTimeout(timer);
      document.removeEventListener("fullscreenchange", onChange);
      resolve(active);
    };
    const onChange = (): void => {
      if (document.fullscreenElement) finish(true);
    };
    const timer = window.setTimeout(() => finish(document.fullscreenElement !== null), FULLSCREEN_CHANGE_TIMEOUT_MS);
    document.addEventListener("fullscreenchange", onChange);
  });
}
