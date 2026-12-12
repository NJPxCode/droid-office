import type { Anchor, Card, Picture, Point, Sticky, Thread } from '../../../shared/whiteboard';
import type { FrameMsg } from '../../../shared/whiteboard-bridge';
import { artifactLayout, type ArtifactView, type CanvasView, type Size } from '../whiteboard-view';
import { LOCATE_DEBOUNCE_MS, RESOLVE_SETTLE_MS, allCardMarks, anchorKey, findCardMark, type Located, type MarkKind, type Slot, type SurfaceHost } from './storage';

export interface MarksLocatorHost {
  readonly surfaceHost: SurfaceHost;
  getCard(): Card;
  getSlot(): Slot | null;
  isDisposed(): boolean;
  requestPositions(slot: Slot, items: { id: string; anchor: Anchor }[]): Promise<FrameMsg | null>;
  renderMarks(): void;
}

/** Tracks frame-resolved mark anchors, detached state reconciliation, and page/viewport coordinate mapping. */
export class MarksLocator {
  private located = new Map<string, Located>();
  private sentResolve = new Map<string, boolean>();
  private locateTimer = 0;
  private resolveTimer = 0;

  constructor(private ctx: MarksLocatorHost) {}

  dispose() {
    clearTimeout(this.locateTimer);
    clearTimeout(this.resolveTimer);
  }

  clearMark(id: string) {
    this.sentResolve.delete(id);
    this.located.delete(id);
  }

  /** A mark the frame couldn't place now (or the board says so, before the frame has looked). */
  detached(kind: MarkKind, id: string): boolean {
    const l = this.located.get(id);
    const mark = findCardMark(this.ctx.getCard(), kind, id);
    if (!mark) return false;
    if (l && l.key === anchorKey(mark.anchor)) return l.detached;
    return !!mark.detached;
  }

  /** Where a mark's anchor is on the page now (canonical px). */
  markPoint(mark: Thread | Sticky | Picture): Point {
    if (mark.anchor.kind === 'point' || this.ctx.getCard().kind === 'canvas') return mark.anchor.point;
    const l = this.located.get(mark.id);
    return l && l.key === anchorKey(mark.anchor) && !l.detached ? l.point : mark.anchor.point;
  }

  scheduleLocate() {
    // The Board pane hides artifact marks and may lay out the document at a different width.
    if (this.ctx.surfaceHost.ephemeralView) return;
    clearTimeout(this.locateTimer);
    this.locateTimer = window.setTimeout(() => void this.locate(), LOCATE_DEBOUNCE_MS);
  }

  private async locate() {
    const s = this.ctx.getSlot();
    const card = this.ctx.getCard();
    if (this.ctx.isDisposed() || card.kind === 'canvas' || !s?.ready || !s.layout) return;
    const items = allCardMarks(card).map(({ mark }) => ({ id: mark.id, anchor: mark.anchor }));
    if (!items.length) return;
    const keys = new Map(items.map((i) => [i.id, anchorKey(i.anchor)]));
    const msg = await this.ctx.requestPositions(s, items);
    if (msg?.type !== 'positions' || this.ctx.isDisposed() || s !== this.ctx.getSlot()) return;
    for (const p of msg.positions) {
      const key = keys.get(p.id);
      if (key) this.located.set(p.id, { point: p.point ?? this.located.get(p.id)?.point ?? { x: 0, y: 0 }, detached: p.detached || !p.point, key });
    }
    this.ctx.renderMarks();
    this.ctx.surfaceHost.located();
    // The verdict goes on the board once the page has settled, so a page still loading doesn't flap it.
    clearTimeout(this.resolveTimer);
    const wait = Math.max(0, RESOLVE_SETTLE_MS - (performance.now() - s.loadedAt));
    this.resolveTimer = window.setTimeout(() => this.resolve(), wait + 200);
  }

  /** Tells the board which marks are detached now, and which are back. */
  private resolve() {
    if (this.ctx.isDisposed() || !this.ctx.surfaceHost.live()) return;
    const card = this.ctx.getCard();
    const marks: { id: string; detached: boolean }[] = [];
    for (const { mark } of allCardMarks(card)) {
      const l = this.located.get(mark.id);
      if (!l || l.key !== anchorKey(mark.anchor)) continue;
      if (l.detached === !!mark.detached || this.sentResolve.get(mark.id) === l.detached) continue;
      marks.push({ id: mark.id, detached: l.detached });
    }
    if (!marks.length) return;
    for (const m of marks) this.sentResolve.set(m.id, m.detached);
    void this.ctx.surfaceHost.apply([{ op: 'marks.resolve', card: card.id, marks }]).then(() => {
      for (const m of marks) this.sentResolve.delete(m.id);
    });
  }
}

export function viewCenterFor(card: Card, viewport: Size, art: ArtifactView, canvas: CanvasView): Point {
  if (card.kind === 'canvas') return { x: canvas.x + viewport.w / canvas.zoom / 2, y: canvas.y + viewport.h / canvas.zoom / 2 };
  const lay = artifactLayout(viewport, art);
  return { x: Math.min(art.width / 2, art.panX + viewport.w / art.zoom / 2), y: art.scrollY + lay.frameH / 2 };
}

/** A pointer event's page point (canonical px). */
export function pagePointFor(el: HTMLElement, card: Card, viewport: Size, art: ArtifactView, canvas: CanvasView, scrollX: number, e: { clientX: number; clientY: number }): Point {
  const r = el.getBoundingClientRect();
  const sx = e.clientX - r.left;
  const sy = e.clientY - r.top;
  if (card.kind === 'canvas') return { x: canvas.x + sx / canvas.zoom, y: canvas.y + sy / canvas.zoom };
  const lay = artifactLayout(viewport, art);
  return { x: (sx - lay.left) / art.zoom + scrollX, y: sy / art.zoom + art.scrollY };
}

export function positionMarksLayer(card: Card, marksEl: HTMLElement, scrollX: number, scrollY: number) {
  if (card.kind === 'canvas') return;
  marksEl.style.transform = `translate(${-scrollX}px, ${-scrollY}px)`;
}
