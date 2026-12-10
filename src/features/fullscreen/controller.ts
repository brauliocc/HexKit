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

  async toggle(): Promise<void> {
    if (!this.isSupported()) {
      throw new Error("Fullscreen is not supported by this browser or page.");
    }

    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen();
    }

    this.listener(this.isActive());
  }

  handleFullscreenChange(): void {
    this.listener(this.isActive());
  }
}
