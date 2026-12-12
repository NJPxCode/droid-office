// The Whiteboard window's card surface (docs/whiteboard.md, "The window" and "Isolation"): an html
// card in its sandboxed frame, shown at Fit, 100% or a zoom, or a
// canvas card's blank pannable surface, with the card's comment pins, stickies and pictures on top.
//
// The frame is as tall as the surface at the zoom and scrolls itself; the
// marks layer sits over it in page coordinates, moved by the frame's scroll from its `layout`
// messages. Each load gets a fresh nonce in the frame URL (#wb=), and a message counts only when it
// comes from that frame's contentWindow with that nonce: its writes and actions apply to this card.
// Full screen promotes this element to the top layer, fits the card to that size, and puts the zoom
// and scroll back on the way out. The wall keeps the view from before, not the temporary fit.

import { CANONICAL_WIDTH, MAX_ASSET_BYTES, PICTURE_MIMES, cardFormat, type Anchor, type Card, type FileRef, type Point, type Sticky } from '../../shared/whiteboard';
import { canvasBounds, pictureSize } from '../../shared/whiteboard-marks';
import { h } from './dom';
import { CANVAS_MARGIN, type ArtifactView, type CanvasView, type Size, type ZoomMode, artifactCardView, artifactLayout, canvasCardView, canvasFit, clampZoom, newId, stepZoom, zoomArtifact, zoomCanvas } from './whiteboard-view';
import { MarkRenderer } from './whiteboard-surface/drawing';
import { FullscreenController } from './whiteboard-surface/fullscreen';
import { FrameController } from './whiteboard-surface/iframe-frame';
import { MarksLocator, pagePointFor, positionMarksLayer, viewCenterFor } from './whiteboard-surface/marks-locator';
import { MarkupInteraction } from './whiteboard-surface/markup-interaction';
import { VIEW_DEBOUNCE_MS, findCardMark, fitArtifact, imageSize, resolveInitialView, save, uploadBlob, type MarkKind, type Mode, type Slot, type SurfaceHost } from './whiteboard-surface/storage';

export { uploadBlob, type MarkKind, type Mode, type SurfaceHost };

export class Surface {
  readonly el: HTMLElement;
  card: Card;
  mode: Mode = 'use';
  zoomMode: ZoomMode = { fit: true };
  pan = false;
  private host: SurfaceHost;
  private stage = h('div.wb-stage');
  private page = h('div.wb-page');
  private marks = h('div.wb-marks');
  private catcher = h('div.wb-catcher');
  private banner = h('div.wb-banner.hidden');
  private placeholder = h('div.wb-placeholder.hidden');
  private viewport: Size = { w: 800, h: 600 };
  private art: ArtifactView = { width: CANONICAL_WIDTH, zoom: 1, panX: 0, scrollY: 0 };
  private canvas: CanvasView = { zoom: 1, x: 0, y: 0 };
  private viewTimer = 0;
  private disposed = false;
  private firstMeasure = true;
  private lastSize = { w: 0, h: 0 };
  private ro: ResizeObserver;
  private frame: FrameController;
  private locator: MarksLocator;
  private renderer: MarkRenderer;
  private interaction: MarkupInteraction;
  private fs: FullscreenController;

  constructor(host: SurfaceHost, card: Card) {
    this.host = host;
    this.card = card;
    this.el = h(
      'div.wb-surface',
      { class: `${card.kind === 'canvas' ? 'canvas' : 'html'}${host.readOnly ? ' wb-readonly' : ''}`, tabindex: '-1', 'aria-label': 'Whiteboard viewport' },
      this.stage,
      this.banner,
      this.placeholder,
      h('div.wb-navigation-hint', {}, 'Pinch to zoom', h('span', {}, '·'), 'Two fingers to pan', h('span', {}, '·'), h('span.key', {}, 'Space'), ' + drag'),
      h('button.btn.sm.wb-fs-exit', { type: 'button', title: 'Exit full screen', onclick: () => this.fs.leave() }, 'Exit full screen', h('span.key', {}, 'Esc')),
    );
    if (card.kind === 'canvas') this.stage.append(this.marks);
    else {
      this.page.append(this.catcher, this.marks);
      this.stage.append(this.page);
    }

    this.frame = new FrameController({
      surfaceHost: host,
      getCard: () => this.card,
      getMode: () => this.mode,
      getPan: () => this.pan,
      getZoom: () => this.zoom,
      getViewport: () => this.viewport,
      getArt: () => this.art,
      setArtScrollY: (y) => (this.art = { ...this.art, scrollY: y }),
      isDisposed: () => this.disposed,
      getEl: () => this.el,
      getPage: () => this.page,
      getCatcher: () => this.catcher,
      showPlaceholder: (text) => this.showPlaceholder(text),
      hidePlaceholder: () => this.hidePlaceholder(),
      showBanner: (text, extra) => this.showBanner(text, extra),
      hideBanner: () => this.hideBanner(),
      onLayout: (slot, layout, first) => this.onLayout(slot, layout, first),
      positionMarks: () => this.positionMarks(),
      scheduleView: () => this.scheduleView(),
      scheduleLocate: () => this.locator.scheduleLocate(),
      setMode: (mode) => this.setMode(mode),
      setPan: (pan) => this.setPan(pan),
      setSpacePan: (pressed) => this.interaction.setSpacePan(pressed),
      toggleFullscreen: () => this.toggleFullscreen(),
      fit: () => this.fit(),
      actual: () => this.actual(),
      zoomBy: (dir) => this.zoomBy(dir),
      queueNavigation: (at, dx, dy, deltaMode, shift, zoom) => this.interaction.queueNavigation(at, dx, dy, deltaMode, shift, zoom),
      flushNavigation: () => this.interaction.flushNavigation(),
      panBy: (dx, dy) => this.interaction.panBy(dx, dy),
    });

    this.locator = new MarksLocator({
      surfaceHost: host,
      getCard: () => this.card,
      getSlot: () => this.frame.slot,
      isDisposed: () => this.disposed,
      requestPositions: (slot, items) => this.frame.requestPositions(slot, items),
      renderMarks: () => this.renderMarks(),
    });

    this.renderer = new MarkRenderer({
      surfaceHost: host,
      getCard: () => this.card,
      getEl: () => this.el,
      getMarksEl: () => this.marks,
      getZoom: () => this.zoom,
      isPanActive: () => this.pan || this.interaction.spacePan,
      detached: (kind, id) => this.detached(kind, id),
      markPoint: (mark) => this.locator.markPoint(mark),
      anchorAt: (p) => this.anchorAt(p),
    });

    this.interaction = new MarkupInteraction({
      surfaceHost: host,
      getCard: () => this.card,
      getMode: () => this.mode,
      getPan: () => this.pan,
      getZoom: () => this.zoom,
      getViewport: () => this.viewport,
      getArt: () => this.art,
      setArt: (art) => (this.art = art),
      getCanvas: () => this.canvas,
      setCanvas: (canvas) => (this.canvas = canvas),
      setZoomMode: (mode) => (this.zoomMode = mode),
      isDisposed: () => this.disposed,
      getEl: () => this.el,
      getMarksEl: () => this.marks,
      getCatcher: () => this.catcher,
      clearSwallowEsc: () => this.fs.clearSwallowEsc(),
      clearFramePan: () => this.frame.clearFramePan(),
      showBanner: (text, extra) => this.showBanner(text, extra),
      hideBanner: () => this.hideBanner(),
      pagePoint: (e) => pagePointFor(this.el, this.card, this.viewport, this.art, this.canvas, this.frame.slot?.layout?.scrollX ?? 0, e),
      anchorAt: (p) => this.anchorAt(p),
      anchorWithMediaAt: (p) => this.frame.anchorWithMediaAt(p),
      clearLocatedMark: (id) => this.locator.clearMark(id),
      scheduleLocate: () => this.locator.scheduleLocate(),
      editSticky: (id) => this.editSticky(id),
      selectThread: (id) => {
        this.renderer.selected = id;
        this.host.selectMark('thread', id);
      },
      addPictures: (files, at) => this.addPictures(files, at),
      applyView: (moved) => this.applyView(moved),
      scrollFrame: (y) => this.scrollFrame(y),
    });

    this.fs = new FullscreenController({
      surfaceHost: host,
      getEl: () => this.el,
      getCard: () => this.card,
      getZoomMode: () => this.zoomMode,
      setZoomMode: (mode) => (this.zoomMode = mode),
      getArt: () => this.art,
      setArt: (art) => (this.art = art),
      getCanvas: () => this.canvas,
      setCanvas: (canvas) => (this.canvas = canvas),
      getViewport: () => this.viewport,
      setViewport: (vp) => (this.viewport = vp),
      isDisposed: () => this.disposed,
      fit: () => this.fit(),
      applyView: (moved) => this.applyView(moved),
      scrollFrame: (y) => this.scrollFrame(y),
    });

    this.ro = new ResizeObserver(() => this.measure());
    this.ro.observe(this.el);
    this.frame.wire();
    this.interaction.wire();
    this.fs.wire();
    this.measure(true);
    if (card.kind === 'html') this.frame.load();
    this.renderMarks();
  }

  private get slot(): Slot | null {
    return this.frame.slot;
  }

  dispose() {
    this.interaction.flushNavigation();
    this.interaction.cancelNavigationFrame();
    // Closing the window (Esc in the frame, ✕, another card) removes the frame before its idle save: keep what was typed.
    this.frame.dispose();
    this.disposed = true;
    this.ro.disconnect();
    this.locator.dispose();
    if (this.viewTimer) {
      clearTimeout(this.viewTimer);
      this.emitView();
    }
    this.fs.dispose();
    this.interaction.dispose();
    this.renderer.dispose();
  }

  // ---- What the toolbar reads and does ----

  get zoom(): number {
    return this.card.kind === 'canvas' ? this.canvas.zoom : this.art.zoom;
  }

  /** A mark the frame couldn't place now (or the board says so, before the frame has looked). */
  detached(kind: MarkKind, id: string): boolean {
    return this.locator.detached(kind, id);
  }

  setMode(mode: Mode) {
    if (this.host.readOnly && mode === 'markup') return;
    this.setPan(false);
    if (this.mode === mode) return;
    this.mode = mode;
    this.el.classList.toggle('markup', mode === 'markup');
    this.frame.postMode(mode);
    this.host.changed();
  }

  /** Seeks `<video>`/`<audio>` inside an artifact card to `seconds` (for clickable `@mm:ss` comment chips). */
  seekMedia(seconds: number) {
    this.frame.seekMedia(seconds);
  }

  setPan(pan: boolean) {
    this.pan = pan;
    this.el.classList.toggle('pan-tool', this.pan || this.interaction.spacePan);
    this.host.changed();
  }

  fit() {
    this.interaction.flushNavigation();
    this.zoomMode = { fit: true };
    if (this.card.kind === 'canvas') this.canvas = canvasFit(canvasBounds(this.card, CANVAS_MARGIN), this.viewport);
    else this.art = fitArtifact(this.host, this.card, this.viewport, this.art.scrollY);
    this.applyView(true);
  }

  actual() {
    this.zoomTo(1);
  }

  zoomBy(dir: 1 | -1) {
    this.zoomTo(stepZoom(this.zoom, dir));
  }

  zoomTo(z: number, at?: Point) {
    this.interaction.flushNavigation();
    const zoom = clampZoom(z);
    this.zoomMode = { fit: false, zoom };
    const c = at ?? { x: this.viewport.w / 2, y: this.viewport.h / 2 };
    if (this.card.kind === 'canvas') this.canvas = zoomCanvas(this.canvas, zoom, c);
    else this.art = zoomArtifact(this.art, this.viewport, zoom, c);
    this.applyView(true);
    if (this.card.kind === 'html') this.scrollFrame(this.art.scrollY);
  }

  /** Whether this card is the element on the top layer. */
  get fullscreen(): boolean {
    return this.fs.active;
  }

  /** Fills the screen with this card, or leaves it. The view from before comes back on the way out. */
  toggleFullscreen(): Promise<void> {
    return this.fs.toggle();
  }

  /** Brings a mark into view and flashes it. */
  focusMark(kind: MarkKind, id: string) {
    this.interaction.flushNavigation();
    const mark = findCardMark(this.card, kind, id);
    if (!mark) return;
    this.renderer.selected = id;
    const p = this.locator.markPoint(mark);
    const box = kind === 'thread' ? { x: 0, y: 0, w: 1, h: 1 } : (mark as Sticky).box;
    const cx = p.x + box.x + box.w / 2;
    const cy = p.y + box.y + box.h / 2;
    if (this.card.kind === 'canvas') {
      const z = this.canvas.zoom;
      this.canvas = { zoom: z, x: cx - this.viewport.w / z / 2, y: cy - this.viewport.h / z / 2 };
      this.applyView(true);
    } else {
      const z = this.art.zoom;
      const top = Math.max(0, cy - this.viewport.h / z / 3);
      const inView = cy > this.art.scrollY && cy < this.art.scrollY + this.viewport.h / z;
      if (!inView) this.scrollFrame(top);
      const shownW = this.viewport.w / z;
      if (this.art.width > shownW && (cx < this.art.panX || cx > this.art.panX + shownW)) {
        this.art = { ...this.art, panX: cx - shownW / 2 };
        this.applyView(true);
      }
    }
    this.renderer.flashId = id;
    this.renderMarks();
    setTimeout(() => {
      if (this.renderer.flashId === id) this.renderer.flashId = null;
      this.renderMarks();
    }, 1400);
  }

  /** Waits for the owner to click where a detached (or any) mark goes now. */
  startReattach(kind: MarkKind, id: string) {
    this.interaction.startReattach(kind, id);
  }

  /** Puts pictures on the card: at `at` (page px), or in the middle of what's in view. */
  async addPictures(files: File[], at?: Point): Promise<void> {
    if (this.host.readOnly) return;
    const ok = files.filter((f) => (PICTURE_MIMES as readonly string[]).includes(f.type));
    if (!ok.length) {
      if (files.length) this.host.notify('A picture must be a PNG, JPEG, WebP or GIF');
      return;
    }
    let spot = at ?? viewCenterFor(this.card, this.viewport, this.art, this.canvas);
    for (const f of ok) {
      if (f.size > MAX_ASSET_BYTES) {
        this.host.notify(`${f.name} is over ${MAX_ASSET_BYTES / 1024 / 1024} MB, the limit for a picture`);
        continue;
      }
      let file: FileRef;
      try {
        file = await uploadBlob(this.host.floor, f, f.type);
      } catch (err) {
        this.host.notify(`${f.name} couldn't be uploaded: ${(err as Error).message}`);
        continue;
      }
      const size = pictureSize(await imageSize(f));
      const topLeft = at ? spot : { x: spot.x - size.w / 2, y: spot.y - size.h / 2 };
      const anchor = await this.anchorAt(topLeft);
      if (this.disposed) return;
      void this.host.apply([{ op: 'picture.add', card: this.card.id, id: newId('p'), file, anchor, box: { x: 0, y: 0, w: size.w, h: size.h } }], 'Adding the picture');
      spot = { x: spot.x + 24, y: spot.y + 24 };
    }
  }

  // ---- Live updates ----

  /** The card as the board has it now. */
  update(card: Card) {
    const before = this.card;
    this.card = card;
    if (this.host.ephemeralView && cardFormat(before) !== cardFormat(card)) this.fit();
    this.frame.updateCard(before, card);
    this.refreshButtons();
    const marksChanged = before.threads !== card.threads || before.stickies !== card.stickies || before.pictures !== card.pictures || before.revs.marks !== card.revs.marks;
    if (marksChanged) {
      this.renderMarks();
      this.locator.scheduleLocate();
    }
    this.host.changed();
  }

  /** Tells the frames who the card's `data-wb-ping` buttons tell now, when that changed: the worker list or the page's last editor did. */
  refreshButtons() {
    this.frame.refreshButtons();
  }

  /** Which anchor a page point lands on: the frame's answer on an artifact, the point itself on a canvas. */
  async anchorAt(p: Point): Promise<Anchor> {
    return (await this.frame.anchorWithMediaAt(p)).anchor;
  }

  /** Draws every mark, reusing elements by id so a drag or an edit in progress isn't thrown away. */
  renderMarks() {
    this.renderer.renderMarks();
  }

  /** Edits a sticky's text in place: Enter with ⌘/Ctrl or a click away saves, Esc puts it back. */
  editSticky(id: string) {
    this.renderer.editSticky(id);
  }

  // ---- Layout and view ----

  private onLayout(slot: Slot, l: NonNullable<Slot['layout']>, first = false) {
    // A resize or an earlier scroll acknowledgement must not rewind an in-flight gesture.
    if ((l.seq ?? 0) >= (slot.scrollSeq ?? 0)) this.art = { ...this.art, scrollY: l.scrollY };
    this.positionMarks();
    if (first || l.width !== this.lastSize.w || l.height !== this.lastSize.h) {
      this.lastSize = { w: l.width, h: l.height };
      this.locator.scheduleLocate();
    }
    if (slot === this.slot) this.scheduleView();
  }

  private scrollFrame(y: number) {
    this.frame.scrollFrame(y);
  }

  private measure(initial = false) {
    const r = this.el.getBoundingClientRect();
    // Use a fallback only before mounting. A resized Board pane can really be narrower than 200px.
    const next = { w: Math.round(r.width) || 200, h: Math.round(r.height) || 160 };
    const same = next.w === this.viewport.w && next.h === this.viewport.h;
    this.viewport = next;
    if (initial || this.firstMeasure) {
      if (r.width > 0) this.firstMeasure = false;
      this.restoreView();
      return;
    }
    if (same) return;
    // Leaving full screen: the held view is put back once the box has shrunk. A layout at the screen size would zero the pan.
    if (this.fs.hold && document.fullscreenElement !== this.el) return;
    if (this.zoomMode.fit) this.fit();
    else this.applyView(false);
  }

  /** The view to open at: what this page remembers, else the region the board says, else Fit at the top. */
  private restoreView() {
    const next = resolveInitialView(this.host, this.card, this.viewport, this.art, this.canvas);
    this.zoomMode = next.zoomMode;
    this.art = next.art;
    this.canvas = next.canvas;
    if (this.slot && !this.slot.layout) this.slot.restore = { x: 0, y: this.art.scrollY };
    this.applyView(false);
  }

  /** Lays the stage out for the view, and says so. */
  private applyView(moved: boolean) {
    if (this.card.kind === 'canvas') {
      const { zoom, x, y } = this.canvas;
      this.stage.style.transform = `translate(${-x * zoom}px, ${-y * zoom}px) scale(${zoom})`;
      const grid = 24 * zoom;
      this.el.style.backgroundSize = `${grid}px ${grid}px`;
      this.el.style.backgroundPosition = `${-x * zoom}px ${-y * zoom}px`;
    } else {
      const lay = artifactLayout(this.viewport, this.art);
      this.art = { ...this.art, panX: lay.panX };
      this.stage.style.transform = `translate(${lay.left}px, 0) scale(${this.art.zoom})`;
      this.page.style.width = `${this.art.width}px`;
      this.page.style.height = `${lay.frameH}px`;
      this.frame.resizeFrames();
      this.positionMarks();
    }
    this.el.style.setProperty('--wb-zoom', String(this.zoom));
    this.el.style.setProperty('--wb-unzoom', String(1 / this.zoom));
    if (moved) this.scheduleView();
    this.host.changed();
  }

  private positionMarks() {
    positionMarksLayer(this.card, this.marks, this.slot?.layout?.scrollX ?? 0, this.art.scrollY);
  }

  private scheduleView() {
    clearTimeout(this.viewTimer);
    this.viewTimer = window.setTimeout(() => this.emitView(), VIEW_DEBOUNCE_MS);
  }

  private emitView() {
    this.viewTimer = 0;
    if (this.host.ephemeralView) return;
    // Full screen is temporary. The wall and the remembered view stay what they were before it.
    const held = this.fs.hold;
    const fit = held ? held.mode.fit : this.zoomMode.fit;
    if (this.card.kind === 'canvas') {
      const view = held ? held.canvas : this.canvas;
      const viewport = held ? held.viewport : this.viewport;
      save(this.host.floor, this.card.id, { fit, zoom: view.zoom, a: Math.round(view.x), b: Math.round(view.y) });
      this.host.view(canvasCardView(viewport, view));
    } else {
      const view = held ? held.art : this.art;
      const viewport = held ? held.viewport : this.viewport;
      save(this.host.floor, this.card.id, { fit, zoom: view.zoom, a: Math.round(view.panX), b: Math.round(view.scrollY) });
      this.host.view(artifactCardView(viewport, view, this.slot?.layout?.height));
    }
  }

  private showPlaceholder(text: string) {
    const info = this.host.render();
    this.placeholder.replaceChildren(h('div.spinner'), h('span', {}, text), ...(info?.error ? [h('small', {}, `Last render failed: ${info.error}`)] : []));
    this.placeholder.classList.remove('hidden');
  }

  private hidePlaceholder() {
    this.placeholder.classList.add('hidden');
  }

  private showBanner(text: string, extra: (Node | string)[] = []) {
    this.banner.replaceChildren(h('span', {}, text), ...extra);
    this.banner.classList.remove('hidden');
  }

  private hideBanner() {
    if (this.frame.hasReloadWait()) return;
    this.banner.classList.add('hidden');
  }
}
