import type { Card } from '../../../shared/whiteboard';
import { claimEscape } from '../dom';
import type { ArtifactView, CanvasView, Size, ZoomMode } from '../whiteboard-view';
import type { SurfaceHost } from './storage';

export interface FullscreenHold {
  mode: ZoomMode;
  art: ArtifactView;
  canvas: CanvasView;
  viewport: Size;
}

export interface FullscreenHost {
  readonly surfaceHost: SurfaceHost;
  getEl(): HTMLElement;
  getCard(): Card;
  getZoomMode(): ZoomMode;
  setZoomMode(mode: ZoomMode): void;
  getArt(): ArtifactView;
  setArt(art: ArtifactView): void;
  getCanvas(): CanvasView;
  setCanvas(canvas: CanvasView): void;
  getViewport(): Size;
  setViewport(vp: Size): void;
  isDisposed(): boolean;
  fit(): void;
  applyView(moved: boolean): void;
  scrollFrame(y: number): void;
}

/** Manages full-screen promotion for a Whiteboard surface, holding and restoring the pre-fullscreen view. */
export class FullscreenController {
  /** Zoom and scroll from before full screen, and the box they were laid out in. */
  hold: FullscreenHold | null = null;
  private seq = 0;
  private pending = false;
  /** Set when we asked to leave, so the Esc the browser already used isn't swallowed twice. */
  private leaving = false;
  /** Something inside the card (its own video) is full screen above it. */
  private nested = false;
  /** The frame forwards Esc after the browser has already left full screen. Swallow that one. */
  private swallowEsc = false;
  private swallowTimer = 0;
  private offs: (() => void)[] = [];

  constructor(private ctx: FullscreenHost) {}

  get active(): boolean {
    return document.fullscreenElement === this.ctx.getEl();
  }

  wire() {
    const el = this.ctx.getEl();
    const onFs = () => this.onFullscreenChange();
    document.addEventListener('fullscreenchange', onFs);
    this.offs.push(() => document.removeEventListener('fullscreenchange', onFs));
    this.offs.push(
      claimEscape(el, () => {
        if (document.fullscreenElement && el.contains(document.fullscreenElement)) {
          if (document.fullscreenElement === el) this.leave();
          else void document.exitFullscreen().catch(() => {});
          return true;
        }
        // Esc inside the page makes the browser leave full screen before the frame can forward the key.
        if (this.swallowEsc) {
          this.swallowEsc = false;
          clearTimeout(this.swallowTimer);
          return true;
        }
        return false;
      }),
    );
  }

  clearSwallowEsc() {
    if (!this.swallowEsc) return;
    this.swallowEsc = false;
    clearTimeout(this.swallowTimer);
  }

  dispose() {
    for (const off of this.offs) off();
    this.offs = [];
    const exitFs = document.fullscreenElement === this.ctx.getEl();
    this.hold = null;
    this.seq++;
    clearTimeout(this.swallowTimer);
    if (exitFs) void document.exitFullscreen();
  }

  /** Fills the screen with this card, or leaves it. The view from before comes back on the way out. */
  async toggle(): Promise<void> {
    if (this.pending) return;
    const el = this.ctx.getEl();
    if (document.fullscreenElement === el) {
      this.leave();
      return;
    }
    if (!el.requestFullscreen) {
      this.ctx.surfaceHost.notify('Full screen isn’t available in this browser');
      return;
    }
    this.saveHold();
    this.pending = true;
    try {
      await el.requestFullscreen({ navigationUI: 'hide' });
    } catch {
      this.hold = null;
      el.classList.remove('fs');
      this.ctx.surfaceHost.notify('Full screen isn’t available in this browser');
    } finally {
      this.pending = false;
    }
  }

  leave() {
    if (document.fullscreenElement !== this.ctx.getEl()) return;
    this.leaving = true;
    this.swallowEsc = false;
    clearTimeout(this.swallowTimer);
    void document.exitFullscreen();
  }

  private saveHold() {
    if (this.hold) return;
    const zm = this.ctx.getZoomMode();
    const art = this.ctx.getArt();
    const canvas = this.ctx.getCanvas();
    const vp = this.ctx.getViewport();
    this.hold = {
      mode: zm.fit ? { fit: true } : { fit: false, zoom: zm.zoom },
      art: { ...art },
      canvas: { zoom: canvas.zoom, x: canvas.x, y: canvas.y },
      viewport: { w: vp.w, h: vp.h },
    };
  }

  /** Fit once the top layer has a real box, and put the held view back once it doesn't. */
  private onFullscreenChange() {
    const el = this.ctx.getEl();
    const top = document.fullscreenElement;
    // The card's own video going full screen, above the card or not, and coming back from it: the card's view stays as it was.
    if (top && top !== el && el.contains(top)) {
      this.nested = true;
      return;
    }
    if (this.nested) {
      this.nested = false;
      if (!top) {
        this.swallowEsc = true;
        clearTimeout(this.swallowTimer);
        this.swallowTimer = window.setTimeout(() => {
          this.swallowEsc = false;
        }, 350);
      }
      if ((top === el) === el.classList.contains('fs')) return;
    }
    const on = top === el;
    el.classList.toggle('fs', on);
    if (!on && this.hold && !this.leaving) {
      this.swallowEsc = true;
      clearTimeout(this.swallowTimer);
      this.swallowTimer = window.setTimeout(() => {
        this.swallowEsc = false;
      }, 500);
    }
    this.leaving = false;
    const seq = ++this.seq;
    const settle = (attempt: number) => {
      if (this.ctx.isDisposed() || seq !== this.seq) return;
      const r = el.getBoundingClientRect();
      const held = this.hold;
      if (document.fullscreenElement === el) {
        if (!held) this.saveHold();
        const base = this.hold?.viewport ?? this.ctx.getViewport();
        const grown = r.width > base.w + 8 || r.height > base.h + 8;
        if ((!grown || r.width < 2) && attempt < 8) {
          requestAnimationFrame(() => settle(attempt + 1));
          return;
        }
        if (r.width > 0 && r.height > 0) this.ctx.setViewport({ w: Math.max(200, Math.round(r.width)), h: Math.max(160, Math.round(r.height)) });
        this.ctx.fit();
        return;
      }
      if (!held) return;
      // Wait until the card is back in the window. Laying the old zoom out at the screen size would clamp the pan.
      if (r.width > held.viewport.w + 48 && attempt < 8) {
        requestAnimationFrame(() => settle(attempt + 1));
        return;
      }
      this.restore();
    };
    requestAnimationFrame(() => settle(0));
  }

  private restore() {
    const held = this.hold;
    if (!held) return;
    this.hold = null;
    const r = this.ctx.getEl().getBoundingClientRect();
    if (r.width > 0 && r.height > 0) this.ctx.setViewport({ w: Math.max(200, Math.round(r.width)), h: Math.max(160, Math.round(r.height)) });
    else this.ctx.setViewport({ ...held.viewport });
    this.ctx.setArt({ ...held.art });
    this.ctx.setCanvas({ ...held.canvas });
    this.ctx.setZoomMode(held.mode.fit ? { fit: true } : { fit: false, zoom: held.mode.zoom });
    if (held.mode.fit) this.ctx.fit();
    else this.ctx.applyView(true);
    // Fit keeps an artifact's scroll in the model; the frame still has to be told, or a taller full-screen box leaves it where it scrolled.
    if (this.ctx.getCard().kind === 'html') this.ctx.scrollFrame(held.art.scrollY);
  }
}
