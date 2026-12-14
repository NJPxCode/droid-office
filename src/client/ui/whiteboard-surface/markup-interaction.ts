import { STICKY_SIZE, cardFormat, type Anchor, type Card, type Picture, type Point, type Sticky } from '../../../shared/whiteboard';
import { formatMediaTimestamp } from '../../../shared/whiteboard-markdown';
import { dragBox, reattachMarkOps } from '../../../shared/whiteboard-marks';
import { claimEscape, h, modalOpen } from '../dom';
import { clampZoom, newId, wheelNavigation, zoomArtifact, zoomCanvas, type ArtifactView, type CanvasView, type Size, type ZoomMode } from '../whiteboard-view';
import { DRAG_PX, findCardMark, placeEl, type MarkKind, type Mode, type SurfaceHost } from './storage';
export type InteractionHost = {
  readonly surfaceHost: SurfaceHost;
  getCard(): Card;
  getMode(): Mode;
  getPan(): boolean;
  getZoom(): number;
  getViewport(): Size;
  getArt(): ArtifactView;
  setArt(art: ArtifactView): void;
  getCanvas(): CanvasView;
  setCanvas(canvas: CanvasView): void;
  setZoomMode(mode: ZoomMode): void;
  isDisposed(): boolean;
  getEl(): HTMLElement;
  getMarksEl(): HTMLElement;
  getCatcher(): HTMLElement;
  clearSwallowEsc(): void;
  clearFramePan(): void;
  showBanner(text: string, extra?: (Node | string)[]): void;
  hideBanner(): void;
  pagePoint(e: { clientX: number; clientY: number }): Point;
  anchorAt(p: Point): Promise<Anchor>;
  anchorWithMediaAt(p: Point): Promise<{ anchor: Anchor; mediaTime?: number }>;
  clearLocatedMark(id: string): void;
  scheduleLocate(): void;
  editSticky(id: string): void;
  selectThread(id: string): void;
  addPictures(files: File[], at?: Point): Promise<void>;
  applyView(moved: boolean): void;
  scrollFrame(y: number): void;
};
export class MarkupInteraction {
  spacePan = false;
  private navigationFrame = 0;
  private navigation: { at: Point; x: number; y: number; factor: number }[] = [];
  private picking: { kind: MarkKind; id: string; release: () => void } | null = null;
  private composer: { el: HTMLElement; release: () => void } | null = null;
  private offs: (() => void)[] = [];
  constructor(private ctx: InteractionHost) {}
  setSpacePan(pressed: boolean) {
    void ((this.spacePan = pressed), this.ctx.getEl().classList.toggle('pan-tool', this.ctx.getPan() || this.spacePan));
  }
  dispose() {
    for (const off of this.offs) off();
    void ((this.offs = []), this.picking?.release(), this.composer?.release());
  }
  cancelNavigationFrame() {
    cancelAnimationFrame(this.navigationFrame);
  }
  startReattach(kind: MarkKind, id: string) {
    if (this.ctx.surfaceHost.readOnly) return;
    this.picking?.release();
    const release = claimEscape(this.ctx.getEl(), () => (!this.picking ? false : (this.stopPicking(), true)));
    void ((this.picking = { kind, id, release }), this.ctx.getEl().classList.add('picking'));
    this.ctx.showBanner(`Click the new spot for this ${kind === 'thread' ? 'comment' : kind}.`, [h('span.key', {}, 'Esc'), 'cancels']);
  }
  private stopPicking() {
    void (this.picking?.release(), (this.picking = null), this.ctx.getEl().classList.remove('picking'), this.ctx.hideBanner());
  }
  wire() {
    const el = this.ctx.getEl();
    const catcher = this.ctx.getCatcher();
    el.addEventListener(
      'pointerdown',
      (e) => {
        this.ctx.clearSwallowEsc();
        if (e.button !== 1 && !(e.button === 0 && (this.ctx.getPan() || this.spacePan))) return;
        if ((e.target as HTMLElement).closest('.wb-composer, .wb-navigation-hint, .wb-fs-exit')) return;
        void (e.stopImmediatePropagation(), this.panDrag(e));
      },
      true,
    );
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      if (e.type === 'keyup') return this.setSpacePan(false);
      const host = el.closest('.modal');
      const inline = !!host?.classList.contains('inline');
      if (!el.isConnected || (inline ? modalOpen() : el.closest('.backdrop')?.nextElementSibling) || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, button, [contenteditable]')) return;
      if (inline ? !host?.contains(target) : target !== document.body && !host?.contains(target)) return;
      void (e.preventDefault(), this.setSpacePan(true));
    };
    const blur = () => void (this.setSpacePan(false), this.ctx.clearFramePan(), el.classList.remove('panning'));
    void (window.addEventListener('keydown', onKey, true), window.addEventListener('keyup', onKey, true), window.addEventListener('blur', blur));
    this.offs.push(() => void (window.removeEventListener('keydown', onKey, true), window.removeEventListener('keyup', onKey, true), window.removeEventListener('blur', blur)));
    catcher.addEventListener('pointerdown', (e) => this.pressBackground(e));
    if (this.ctx.getCard().kind === 'canvas') el.addEventListener('pointerdown', (e) => e.target === el && this.pressBackground(e));
    else el.addEventListener('pointerdown', (e) => e.target === el && e.button === 0 && this.panDrag(e));
    el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    let gestureScale = 1;
    el.addEventListener('gesturestart', (e: Event) => void (e.preventDefault(), (gestureScale = (e as unknown as { scale?: number }).scale || 1)), { passive: false });
    el.addEventListener(
      'gesturechange',
      (e: Event) => {
        e.preventDefault();
        const g = e as unknown as { scale?: number; clientX?: number; clientY?: number };
        const next = g.scale || 1;
        if (!(next > 0) || !(gestureScale > 0)) return;
        const ratio = next / gestureScale;
        gestureScale = next;
        const r = el.getBoundingClientRect();
        const at = { x: (g.clientX ?? r.left + r.width / 2) - r.left, y: (g.clientY ?? r.top + r.height / 2) - r.top };
        this.queueNavigation(at, 0, -Math.log(ratio) * 100, 0, false, true);
      },
      { passive: false },
    );
    el.addEventListener('gestureend', (e: Event) => void (e.preventDefault(), (gestureScale = 1)), { passive: false });
    el.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      void (e.preventDefault(), el.classList.add('dropping'));
    });
    el.addEventListener('dragleave', (e) => {
      if (e.target === catcher || e.target === el) el.classList.remove('dropping');
    });
    el.addEventListener('drop', (e) => {
      el.classList.remove('dropping');
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length) return;
      void (e.preventDefault(), void this.ctx.addPictures(files, this.ctx.pagePoint(e)));
    });
    const enter = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) el.classList.add('dropping');
    };
    const end = () => el.classList.remove('dropping');
    void (window.addEventListener('dragenter', enter), window.addEventListener('drop', end), window.addEventListener('dragend', end));
    this.offs.push(() => void (window.removeEventListener('dragenter', enter), window.removeEventListener('drop', end), window.removeEventListener('dragend', end)));
  }
  private pressBackground(e: PointerEvent) {
    if (e.button === 1 || (e.button === 0 && this.ctx.getMode() === 'use' && !this.picking && this.ctx.getCard().kind === 'canvas')) return this.panDrag(e);
    if (e.button !== 0) return;
    void (e.preventDefault(), this.closeComposer());
    const start = { x: e.clientX, y: e.clientY };
    const a = this.ctx.pagePoint(e);
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const ghost = h('div.wb-ghost');
    let dragging = false;
    const move = (ev: PointerEvent) => {
      if (this.picking) return;
      if (!dragging && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_PX) return;
      if (!dragging) void ((dragging = true), this.ctx.getMarksEl().append(ghost));
      const b = this.ctx.pagePoint(ev);
      placeEl(ghost, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    };
    const up = async (ev: PointerEvent) => {
      void (target.removeEventListener('pointermove', move), target.removeEventListener('pointerup', up), ghost.remove());
      if (this.picking) return this.pickAt(a);
      if (dragging) return this.placeSticky(a, this.ctx.pagePoint(ev));
      this.openComposer(a);
    };
    void (target.addEventListener('pointermove', move), target.addEventListener('pointerup', up));
  }
  private async pickAt(p: Point) {
    const pick = this.picking;
    if (!pick) return;
    this.stopPicking();
    const anchor = await this.ctx.anchorAt(p);
    const card = this.ctx.getCard();
    const id = pick.id;
    const mark = pick.kind === 'thread' ? undefined : (findCardMark(card, pick.kind, id) as Sticky | Picture | undefined);
    const ops = reattachMarkOps({ card: card.id, kind: pick.kind, id, anchor, box: mark?.box });
    void (this.ctx.clearLocatedMark(id), void this.ctx.surfaceHost.apply(ops, 'Reattaching'), this.ctx.scheduleLocate());
  }
  private async placeSticky(a: Point, b: Point) {
    const box = dragBox(a, b, STICKY_SIZE);
    const anchor = await this.ctx.anchorAt({ x: box.x, y: box.y });
    const id = newId('s');
    void this.ctx.surfaceHost.apply([{ op: 'sticky.add', card: this.ctx.getCard().id, id, anchor, box: { x: 0, y: 0, w: box.w, h: box.h }, text: '', color: 'yellow' }], 'Adding the sticky');
    setTimeout(() => this.ctx.editSticky(id), 30);
  }
  private openComposer(p: Point) {
    const card = this.ctx.getCard();
    const isVideo = cardFormat(card) === 'video';
    const ta = h('textarea.input', { 'aria-label': 'Comment', placeholder: isVideo ? 'Comment (or click + @time below)…' : 'Comment…', rows: '3', maxlength: '10000' });
    const send = h('button.btn.sm.accent', { type: 'button' }, 'Comment');
    const cancel = h('button.btn.sm.ghost', { type: 'button' }, 'Cancel');
    const timeSlot = h('span.wb-composer-time');
    const el = h('div.wb-composer', {}, ta, h('div.row', {}, timeSlot, h('span.grow', {}, h('span.key', {}, '⌘↵'), 'sends'), cancel, send));
    void (el.addEventListener('pointerdown', (e) => e.stopPropagation()), placeEl(el, p.x, p.y), this.ctx.getMarksEl().append(el));
    const box = el.getBoundingClientRect();
    const view = this.ctx.getEl().getBoundingClientRect();
    const z = this.ctx.getZoom() || 1;
    const dx = Math.max(0, box.right - view.right + 8) / z;
    const dy = Math.max(0, box.bottom - view.bottom + 8) / z;
    if (dx || dy) placeEl(el, p.x - dx, p.y - dy);
    const resolvedP = this.ctx.anchorWithMediaAt(p);
    if (isVideo)
      void resolvedP.then(({ mediaTime }) => {
        if (!this.composer || this.composer.el !== el) return;
        const saved = this.ctx.getCard().state.selectedTime;
        const fallbackSec = saved && typeof saved === 'object' && !Array.isArray(saved) && typeof saved.seconds === 'number' ? saved.seconds : undefined;
        const sec = mediaTime ?? fallbackSec;
        if (sec === undefined || !Number.isFinite(sec) || sec < 0) return;
        const stamp = formatMediaTimestamp(sec);
        const insertBtn = h(
          'button.wb-timecode',
          {
            type: 'button',
            title: `Insert video timestamp ${stamp}`,
            onclick: () => {
              if (!ta.value.includes(stamp)) {
                const start = ta.selectionStart ?? ta.value.length;
                const end = ta.selectionEnd ?? ta.value.length;
                const padBefore = start > 0 && !/\s$/.test(ta.value.slice(0, start)) ? ' ' : '';
                const padAfter = end < ta.value.length && !/^\s/.test(ta.value.slice(end)) ? ' ' : ' ';
                const ins = `${padBefore}${stamp}${padAfter}`;
                ta.value = ta.value.slice(0, start) + ins + ta.value.slice(end);
                const caret = start + ins.length;
                ta.setSelectionRange(caret, caret);
              }
              ta.focus();
            },
          },
          `+ ${stamp}`,
        );
        timeSlot.replaceChildren(insertBtn);
      });
    const submit = async () => {
      const text = ta.value.trim();
      if (!text) return ta.focus();
      this.closeComposer();
      const thread = newId('t');
      const { anchor } = await resolvedP;
      void (void this.ctx.surfaceHost.apply([{ op: 'comment.add', card: this.ctx.getCard().id, thread, message: newId('m'), anchor, text }], 'Adding the comment'), this.ctx.selectThread(thread));
    };
    void (send.addEventListener('click', () => void submit()), cancel.addEventListener('click', () => this.closeComposer()));
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void (e.preventDefault(), void submit());
    });
    const release = claimEscape(this.ctx.getEl(), () => (!this.composer ? false : (this.closeComposer(), true)));
    void ((this.composer = { el, release }), setTimeout(() => ta.focus(), 0));
  }
  private closeComposer() {
    if (!this.composer) return;
    void (this.composer.release(), this.composer.el.remove(), (this.composer = null));
  }
  private panDrag(e: PointerEvent) {
    void (this.flushNavigation(), e.preventDefault());
    const el = this.ctx.getEl();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    let last = { x: e.clientX, y: e.clientY };
    el.classList.add('panning');
    const move = (ev: PointerEvent) => void (this.queueNavigation({ x: 0, y: 0 }, last.x - ev.clientX, last.y - ev.clientY, 0, false, false), (last = { x: ev.clientX, y: ev.clientY }));
    const up = () => {
      void (this.flushNavigation(), el.classList.remove('panning'), target.removeEventListener('pointermove', move), target.removeEventListener('pointerup', up), target.removeEventListener('pointercancel', up));
      void (target.removeEventListener('lostpointercapture', up), window.removeEventListener('blur', up));
      if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
      this.offs = this.offs.filter((off) => off !== up);
    };
    void (target.addEventListener('pointermove', move), target.addEventListener('pointerup', up), target.addEventListener('pointercancel', up), target.addEventListener('lostpointercapture', up));
    void (window.addEventListener('blur', up), this.offs.push(up));
  }
  private onWheel(e: WheelEvent) {
    if (!e.ctrlKey && !e.metaKey && (e.target as HTMLElement).closest('.wb-composer, .wb-sticky-edit')) return;
    e.preventDefault();
    const r = this.ctx.getEl().getBoundingClientRect();
    const at = { x: e.clientX - r.left, y: e.clientY - r.top };
    this.queueNavigation(at, e.deltaX, e.deltaY, e.deltaMode, e.shiftKey, e.ctrlKey || e.metaKey);
  }
  queueNavigation(at: Point, dx: number, dy: number, deltaMode: number, shift: boolean, zoom: boolean) {
    if (this.ctx.isDisposed()) return;
    this.navigation.push({ at, ...wheelNavigation(dx, dy, deltaMode, shift, zoom, this.ctx.getViewport().h) });
    if (!this.navigationFrame) this.navigationFrame = requestAnimationFrame(() => this.flushNavigation());
  }
  flushNavigation() {
    void (cancelAnimationFrame(this.navigationFrame), (this.navigationFrame = 0));
    if (!this.navigation.length) return;
    const card = this.ctx.getCard();
    for (const { at, x, y, factor } of this.navigation)
      if (factor !== 1) {
        const zoom = clampZoom(this.ctx.getZoom() * factor);
        this.ctx.setZoomMode({ fit: false, zoom });
        if (card.kind === 'canvas') this.ctx.setCanvas(zoomCanvas(this.ctx.getCanvas(), zoom, at));
        else this.ctx.setArt(zoomArtifact(this.ctx.getArt(), this.ctx.getViewport(), zoom, at));
      } else this.moveView(x, y);
    void ((this.navigation = []), this.ctx.applyView(true));
    if (card.kind === 'html') this.ctx.scrollFrame(this.ctx.getArt().scrollY);
  }
  private moveView(dx: number, dy: number) {
    const zoom = this.ctx.getZoom();
    if (this.ctx.getCard().kind === 'canvas') {
      this.ctx.setZoomMode({ fit: false, zoom });
      const canvas = this.ctx.getCanvas();
      this.ctx.setCanvas({ ...canvas, x: canvas.x + dx / zoom, y: canvas.y + dy / zoom });
    } else {
      const art = this.ctx.getArt();
      this.ctx.setArt({ ...art, panX: art.panX + dx / zoom, scrollY: art.scrollY + dy / zoom });
    }
  }
  panBy(dx: number, dy: number) {
    this.queueNavigation({ x: 0, y: 0 }, dx, dy, 0, false, false);
  }
}
