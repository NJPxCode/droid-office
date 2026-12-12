import { CARD_FRAME, actionOp, parseFrameMsg, wrap, writeOp, type FocusedField, type FrameColorScheme, type FrameMsg, type HostMsg } from '../../../shared/whiteboard-bridge';
import { OWNER_AUTHOR, applyOps, cardFormat, emptyBoard, findCard, jsonEqual, parseStatePathKey, pinged, type Anchor, type Author, type Card, type Op, type Point, type StateObject } from '../../../shared/whiteboard';
import { h } from '../dom';
import { artifactLayout, type ArtifactView, type Size } from '../whiteboard-view';
import { TYPING_IDLE_MS, makeNonce, type Mode, type Slot, type SurfaceHost } from './storage';

export interface FrameBridgeHost {
  readonly surfaceHost: SurfaceHost;
  getCard(): Card;
  getMode(): Mode;
  getPan(): boolean;
  getZoom(): number;
  getViewport(): Size;
  getArt(): ArtifactView;
  setArtScrollY(y: number): void;
  isDisposed(): boolean;
  getEl(): HTMLElement;
  getPage(): HTMLElement;
  getCatcher(): HTMLElement;
  showPlaceholder(text: string): void;
  hidePlaceholder(): void;
  showBanner(text: string, extra?: (Node | string)[]): void;
  hideBanner(): void;
  onLayout(slot: Slot, layout: NonNullable<Slot['layout']>, first?: boolean): void;
  positionMarks(): void;
  scheduleView(): void;
  scheduleLocate(): void;
  setMode(mode: Mode): void;
  setPan(pan: boolean): void;
  setSpacePan(pressed: boolean): void;
  toggleFullscreen(): Promise<void>;
  fit(): void;
  actual(): void;
  zoomBy(dir: 1 | -1): void;
  queueNavigation(at: Point, dx: number, dy: number, deltaMode: number, shift: boolean, zoom: boolean): void;
  flushNavigation(): void;
  panBy(dx: number, dy: number): void;
}

/** Gates write, saveTyped and action on presented mounts until a write or action arrives while the iframe is focused with active user activation. */
export class PresentEngagementGate {
  engaged: boolean;

  constructor(presented = false) {
    this.engaged = !presented;
  }

  canSaveTyped(): boolean {
    return this.engaged;
  }

  /** Returns 'allow' when already engaged, 'engaged' on the first qualifying message, or 'drop'. */
  check(iframe: unknown, activeElement: unknown, userActivationActive: boolean): 'allow' | 'engaged' | 'drop' {
    if (this.engaged) return 'allow';
    if (activeElement !== iframe || !userActivationActive) return 'drop';
    this.engaged = true;
    return 'engaged';
  }
}

/** Owns the sandboxed card iframe, double-buffered reload swap, and postMessage bridge. */
export class FrameController {
  slot: Slot | null = null;
  incoming: Slot | null = null;
  /** The card's state as the frame has it: what it was given plus its own writes. */
  frameState: StateObject;
  private reqs = new Map<number, (msg: FrameMsg) => void>();
  private reqSeq = 0;
  private reloadWait: { poll: number } | null = null;
  private framePan: Point | null = null;
  private offMessage: (() => void) | null = null;
  private gate: PresentEngagementGate;

  constructor(private ctx: FrameBridgeHost) {
    this.frameState = ctx.getCard().state;
    this.gate = new PresentEngagementGate(ctx.surfaceHost.presented);
  }

  private tryEngage(slot: Slot): boolean {
    const active = typeof navigator !== 'undefined' && navigator.userActivation?.isActive === true;
    const status = this.gate.check(slot.iframe, document.activeElement, active);
    if (status === 'drop') return false;
    if (status === 'engaged') this.ctx.surfaceHost.onInteract?.('engage');
    return true;
  }

  wire() {
    const onMsg = (e: MessageEvent) => this.onMessage(e);
    window.addEventListener('message', onMsg);
    this.offMessage = () => window.removeEventListener('message', onMsg);
  }

  hasReloadWait(): boolean {
    return this.reloadWait !== null;
  }

  clearFramePan() {
    this.framePan = null;
  }

  dispose() {
    this.saveTyped(this.slot?.focus);
    this.incoming = null;
    this.offMessage?.();
    this.offMessage = null;
    if (this.reloadWait) clearInterval(this.reloadWait.poll);
    this.reloadWait = null;
  }

  postMode(mode: Mode) {
    for (const s of [this.slot, this.incoming]) if (s?.ready) this.post(s, { type: 'mode', mode });
  }

  seekMedia(seconds: number) {
    if (this.ctx.getCard().kind !== 'html' || !Number.isFinite(seconds) || seconds < 0) return;
    if (this.slot?.ready) this.post(this.slot, { type: 'seekMedia', seconds });
  }

  updateCard(before: Card, card: Card) {
    if (card.kind !== 'html') return;
    const rev = card.stamps.content?.rev ?? 0;
    if (this.slot && rev !== this.slot.contentRev && (!this.incoming || this.incoming.contentRev !== rev)) this.requestReload();
    else if (!this.slot && !this.incoming) this.load();
    if (!jsonEqual(card.state, this.frameState)) this.pushState(before, card);
  }

  private pushState(before: Card, card: Card) {
    const changes: { path: string[]; author: Author }[] = [];
    for (const [key, stamp] of Object.entries(card.stamps.state)) {
      const was = before.stamps.state[key];
      if (!was || was.rev !== stamp.rev) changes.push({ path: parseStatePathKey(key), author: stamp.author });
    }
    this.frameState = card.state;
    const s = this.slot;
    if (s?.ready) this.post(s, { type: 'state', state: card.state, changes });
  }

  load() {
    const card = this.ctx.getCard();
    const nonce = makeNonce();
    const url = this.ctx.surfaceHost.cardUrl(nonce);
    if (!url) {
      this.ctx.showPlaceholder('Waiting for the office to send this card…');
      return;
    }
    const iframe = h('iframe.wb-frame', {
      ...CARD_FRAME,
      'data-markdown-theme': cardFormat(card) === 'markdown' ? '' : undefined,
      title: card.title,
      src: url,
    });
    const slot: Slot = { iframe, nonce, contentRev: card.stamps.content?.rev ?? 0, ready: false, loadedAt: performance.now(), typedAt: 0 };
    // Keep the frame hidden until its colorScheme report arrives (first load and swaps alike).
    iframe.classList.add('incoming');
    if (!this.slot) {
      this.slot = slot;
      this.ctx.showPlaceholder('Loading…');
      slot.restore = { x: 0, y: this.ctx.getArt().scrollY };
      iframe.addEventListener('load', () => setTimeout(() => this.slot === slot && !slot.ready && slot.scheme === undefined && this.revealInitial(slot), 200), { once: true });
      setTimeout(() => this.slot === slot && slot.iframe.classList.contains('incoming') && this.revealInitial(slot), 5000);
    } else {
      this.incoming = slot;
      slot.restore = { x: this.slot.layout?.scrollX ?? 0, y: this.slot.layout?.scrollY ?? this.ctx.getArt().scrollY };
      iframe.addEventListener('load', () => setTimeout(() => this.incoming === slot && !slot.ready && slot.scheme === undefined && this.swapIn(slot), 200), { once: true });
      // A page that never says it's ready still comes in.
      setTimeout(() => this.incoming === slot && this.swapIn(slot), 5000);
    }
    this.frameSize(slot);
    this.ctx.getPage().insertBefore(iframe, this.ctx.getCatcher());
  }

  private applyColorScheme(slot: Slot, scheme: FrameColorScheme) {
    slot.scheme = scheme;
    slot.iframe.dataset.colorScheme = scheme;
    slot.iframe.style.colorScheme = scheme === 'dark' ? 'dark' : 'light';
  }

  private revealInitial(slot: Slot) {
    if (this.ctx.isDisposed() || this.slot !== slot) return;
    if (slot.scheme === undefined) this.applyColorScheme(slot, 'normal');
    slot.iframe.classList.remove('incoming');
    this.ctx.hidePlaceholder();
  }

  /** A content change: reload now, or once the owner stops typing in the frame. */
  private requestReload() {
    if (this.incoming) {
      this.incoming.iframe.remove();
      this.incoming = null;
    }
    if (this.reloadWait) return;
    if (!this.typing()) return this.load();
    // The frame reports what's focused, with any unsaved value: a second without typing (when the SDK saves the field), or focus leaving the frame, is the moment.
    const poll = window.setInterval(() => {
      if (!this.typing()) this.reloadNow();
    }, 200);
    this.reloadWait = { poll };
    this.ctx.showBanner('This card changed. It reloads when you stop typing.', [h('button.btn.sm', { type: 'button', onclick: () => this.reloadNow() }, 'Reload now')]);
  }

  private reloadNow() {
    if (this.reloadWait) clearInterval(this.reloadWait.poll);
    this.reloadWait = null;
    this.ctx.hideBanner();
    if (!this.ctx.isDisposed()) this.load();
  }

  /** The owner is typing in a field of the frame: an IME composition is open, or they typed in the last second and it isn't saved. */
  private typing(): boolean {
    const s = this.slot;
    if (!s || document.activeElement !== s.iframe || !s.focus) return false;
    if (s.focus.composing) return true;
    return s.focus.value !== undefined && performance.now() - s.typedAt < TYPING_IDLE_MS;
  }

  private swapIn(slot: Slot) {
    // Its timers may still fire after the window closed.
    if (this.ctx.isDisposed() || this.incoming !== slot) return;
    const old = this.slot;
    const hadFocus = !!old && document.activeElement === old.iframe;
    this.incoming = null;
    this.slot = slot;
    if (slot.scheme === undefined) this.applyColorScheme(slot, 'normal');
    slot.iframe.classList.remove('incoming');
    old?.iframe.remove();
    if (hadFocus) {
      slot.iframe.focus({ preventScroll: true });
      if (old?.focus) this.refocus(slot, old.focus);
    }
    if (slot.layout) this.ctx.onLayout(slot, slot.layout);
    this.ctx.scheduleLocate();
  }

  /** Writes what the frame says was typed in its focused field and not saved yet (the SDK saves after a second idle, or on blur). */
  saveTyped(f: FocusedField | null | undefined) {
    if (!this.gate.canSaveTyped()) return;
    if (f?.key === undefined || f.value === undefined) return;
    const fields = this.frameState.fields;
    const saved = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields[f.key] : undefined;
    if (jsonEqual(saved, f.value)) return;
    const op = writeOp(this.ctx.getCard().id, { op: 'set', path: ['fields', f.key], value: f.value });
    this.frameState = this.stateWith(op);
    void this.ctx.surfaceHost.apply([op], 'Saving the form');
  }

  /** Puts focus back where it was in the frame a reload replaced, with anything typed there since it was last saved. */
  private refocus(slot: Slot, f: FocusedField) {
    this.saveTyped(f);
    if (slot.ready) this.post(slot, { type: 'focus', field: f });
    else slot.sendFocus = f;
  }

  private frameSize(slot: Slot) {
    const { iframe } = slot;
    const art = this.ctx.getArt();
    const viewport = this.ctx.getViewport();
    const { frameH: height, panX: x } = artifactLayout(viewport, art);
    iframe.style.width = `${art.width}px`;
    iframe.style.height = `${height}px`;
    if (!slot.ready || !iframe.hasAttribute('data-markdown-theme')) return;
    const width = Math.min(art.width, viewport.w / art.zoom);
    const last = slot.indexViewport;
    if (width <= 0 || (last && last.x === x && last.width === width && last.height === height && last.zoom === art.zoom)) return;
    slot.indexViewport = { x, width, height, zoom: art.zoom };
    this.post(slot, { type: 'indexViewport', y: 0, ...slot.indexViewport });
  }

  resizeFrames() {
    for (const s of [this.slot, this.incoming]) if (s) this.frameSize(s);
  }

  post(slot: Slot, msg: HostMsg) {
    slot.iframe.contentWindow?.postMessage(wrap(msg, slot.nonce), '*');
  }

  /** Tells the frames who the card's `data-wb-ping` buttons tell now, when that changed: the worker list or the page's last editor did. */
  refreshButtons() {
    const card = this.ctx.getCard();
    if (card.kind !== 'html') return;
    const t = this.ctx.surfaceHost.buttons(card);
    const msg: HostMsg = t.ok ? { type: 'buttons', to: t.name } : { type: 'buttons', to: null, reason: t.reason };
    const json = JSON.stringify(msg);
    for (const slot of [this.slot, this.incoming]) {
      if (!slot?.ready || slot.buttons === json) continue;
      slot.buttons = json;
      this.post(slot, msg);
    }
  }

  private onMessage(e: MessageEvent) {
    const slot = [this.slot, this.incoming].find((s) => s && e.source === s.iframe.contentWindow);
    if (!slot) return;
    const msg = parseFrameMsg(e.data, slot.nonce);
    if (!msg) return;
    const card = this.ctx.getCard();
    switch (msg.type) {
      case 'ready':
        slot.ready = true;
        slot.indexViewport = undefined;
        this.frameSize(slot);
        this.post(slot, { type: 'init', card: { id: card.id, title: card.title, author: card.author }, state: card.state, rendering: false, mode: this.ctx.getMode(), width: this.ctx.getArt().width });
        if (slot === this.slot) this.frameState = card.state;
        slot.buttons = undefined;
        this.refreshButtons();
        if (slot.sendFocus) {
          this.post(slot, { type: 'focus', field: slot.sendFocus });
          slot.sendFocus = undefined;
        }
        break;
      case 'colorScheme':
        this.applyColorScheme(slot, msg.scheme);
        if (slot === this.slot && slot.layout) this.revealInitial(slot);
        else if (slot === this.incoming && slot.swapReady) this.swapIn(slot);
        break;
      case 'markdownTheme':
        if (slot.iframe.hasAttribute('data-markdown-theme')) slot.iframe.dataset.markdownTheme = msg.theme;
        break;
      case 'focus':
        if (msg.field?.value !== slot.focus?.value || msg.field?.composing !== slot.focus?.composing) slot.typedAt = performance.now();
        slot.focus = msg.field;
        break;
      case 'escape':
        // Esc in the frame, as if it had been pressed in the office: the window stack's own handling runs.
        if (slot === this.slot) slot.iframe.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        break;
      case 'wheel': {
        if (slot !== this.slot) break;
        this.ctx.surfaceHost.onInteract?.('wheel');
        const art = this.ctx.getArt();
        const lay = artifactLayout(this.ctx.getViewport(), art);
        const zoom = this.ctx.getZoom();
        this.ctx.queueNavigation({ x: lay.left + msg.point.x * zoom, y: msg.point.y * zoom }, msg.dx, msg.dy, msg.deltaMode, msg.shift, msg.zoom);
        break;
      }
      case 'space':
        if (slot === this.slot) this.ctx.setSpacePan(msg.pressed);
        break;
      case 'shortcut':
        if (slot !== this.slot || this.ctx.getEl().closest('.backdrop')?.nextElementSibling) break;
        if (msg.key === 'm') this.ctx.setMode(this.ctx.getMode() === 'use' ? 'markup' : 'use');
        else if (msg.key === 'h') this.ctx.setPan(!this.ctx.getPan());
        else if (msg.key === 'f') void this.ctx.toggleFullscreen();
        else if (msg.key === '0') this.ctx.fit();
        else if (msg.key === '1') this.ctx.actual();
        else if (msg.key === '[' || msg.key === ']') this.ctx.surfaceHost.navigate?.(msg.key === '[' ? -1 : 1);
        else this.ctx.zoomBy(msg.key === '+' ? 1 : -1);
        break;
      case 'pan':
        if (slot !== this.slot) break;
        if (msg.phase === 'start') {
          this.ctx.surfaceHost.onInteract?.('pan');
          this.ctx.flushNavigation();
          this.framePan = msg.point;
          this.ctx.getEl().classList.add('panning');
        } else if (this.framePan) {
          this.ctx.panBy(this.framePan.x - msg.point.x, this.framePan.y - msg.point.y);
          this.framePan = msg.phase === 'end' ? null : msg.point;
          this.ctx.getEl().classList.toggle('panning', msg.phase !== 'end');
        }
        break;
      case 'layout': {
        const first = !slot.layout;
        slot.layout = { width: msg.width, height: msg.height, scrollX: msg.scrollX, scrollY: msg.scrollY, seq: msg.seq };
        if (first && slot.restore && (slot.restore.y > 0 || slot.restore.x > 0)) this.post(slot, { type: 'scrollTo', x: slot.restore.x, y: slot.restore.y });
        if (slot === this.incoming) {
          if (first) {
            // The old content stays up until the new one has its scroll and color-scheme back.
            this.frameState = card.state;
            setTimeout(() => {
              if (this.incoming !== slot) return;
              slot.swapReady = true;
              if (slot.scheme !== undefined) this.swapIn(slot);
            }, 120);
          }
          break;
        }
        if (first && slot.scheme !== undefined) this.revealInitial(slot);
        this.ctx.onLayout(slot, slot.layout, first);
        break;
      }
      case 'write':
        if (slot !== this.slot || !this.tryEngage(slot)) break;
        this.frameState = this.stateWith(writeOp(card.id, msg.write));
        this.ctx.surfaceHost.apply([writeOp(card.id, msg.write)], 'Saving the form');
        break;
      case 'action': {
        if (slot !== this.slot || !this.tryEngage(slot)) break;
        const op = actionOp(card.id, msg.name, msg.data, msg.ping);
        const fresh = msg.ping && !pinged(this.frameState, msg.name) ? msg.ping : undefined;
        this.frameState = this.stateWith(op);
        void this.ctx.surfaceHost.apply([op], 'Recording the action').then((ok) => ok && !this.ctx.isDisposed() && this.ctx.surfaceHost.acted(msg.name, fresh));
        break;
      }
      case 'anchor':
      case 'positions': {
        const done = this.reqs.get(msg.req);
        if (done) {
          this.reqs.delete(msg.req);
          done(msg);
        }
        break;
      }
    }
  }

  /** The frame's state after one of its own writes, as the board will have it. */
  private stateWith(op: Op): StateObject {
    const card = { ...this.ctx.getCard(), state: this.frameState };
    const r = applyOps({ ...emptyBoard(), cards: [card] }, [op], OWNER_AUTHOR, 1, Date.now());
    return r.ok ? (findCard(r.board, card.id)?.state ?? this.frameState) : this.frameState;
  }

  scrollFrame(y: number) {
    const s = this.slot;
    if (!s) return;
    const art = this.ctx.getArt();
    const maxY = Math.max(0, (s.layout?.height ?? 0) - artifactLayout(this.ctx.getViewport(), art).frameH);
    const ny = Math.max(0, Math.min(maxY, y));
    this.ctx.setArtScrollY(ny);
    if (s.ready) {
      s.scrollSeq = (s.scrollSeq ?? 0) + 1;
      this.post(s, { type: 'scrollTo', x: s.layout?.scrollX ?? 0, y: ny, seq: s.scrollSeq });
    }
    this.ctx.positionMarks();
    this.ctx.scheduleView();
  }

  anchorWithMediaAt(p: Point): Promise<{ anchor: Anchor; mediaTime?: number }> {
    const point = { x: Math.round(p.x), y: Math.round(p.y) };
    const fallback: Anchor = { kind: 'point', point };
    const s = this.slot;
    if (this.ctx.getCard().kind === 'canvas' || !s?.ready) return Promise.resolve({ anchor: fallback });
    return new Promise((resolve) => {
      const req = ++this.reqSeq;
      const timer = setTimeout(() => {
        this.reqs.delete(req);
        resolve({ anchor: fallback });
      }, 1500);
      this.reqs.set(req, (msg) => {
        clearTimeout(timer);
        if (msg.type === 'anchor') resolve({ anchor: msg.anchor ?? fallback, mediaTime: msg.mediaTime });
        else resolve({ anchor: fallback });
      });
      this.post(s, { type: 'anchorAt', req, point });
    });
  }

  requestPositions(s: Slot, items: { id: string; anchor: Anchor }[]): Promise<FrameMsg | null> {
    const req = ++this.reqSeq;
    return new Promise<FrameMsg | null>((resolve) => {
      const timer = setTimeout(() => {
        this.reqs.delete(req);
        resolve(null);
      }, 2000);
      this.reqs.set(req, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      this.post(s, { type: 'locate', req, anchors: items });
    });
  }
}
