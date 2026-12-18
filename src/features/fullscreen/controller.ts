export type FullscreenStateListener = (active: boolean) => void;

export class FullscreenController {
  private listener: FullscreenStateListener;

  constructor(listener: FullscreenStateListener = () => undefined) {
    this.listener = listener;
  }

  setListener(listener: FullscreenStateListener): void {
    this.listener = listener;
  }

  isSupported(): boolean {
    return "requestFullscreen" in document.documentElement && "exitFullscreen" in document;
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
      const request = (el as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      }).webkitRequestFullscreen?.bind(el) ?? el.requestFullscreen.bind(el);
      let result: Promise<void> | void;
      try {
        result = request();
      } catch (error) {
        errors.push(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
        return attempt(index + 1);
      }
      return Promise.resolve(result)
        .then(() => {
          if (!document.fullscreenElement) {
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
