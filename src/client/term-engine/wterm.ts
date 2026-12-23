import type { WTerm } from '@wterm/dom';
import { decodeBase64, type KittyGraphicsCheckpoint } from '../../shared/kitty';
import type { OfficeGhosttyCore } from '../../shared/office-ghostty/index';
import type { TerminalCheckpoint } from '../../shared/terminal-snapshot';
import { VtScanner } from '../../shared/vt-scanner';
import { TERM_THEME } from '../term-theme';
import type { ClientTerminalOptions } from './types';
import { retainedRows } from './wterm-links-lines';
const palette = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'] as const;
function event<T>() {
  const s = new Set<(v: T) => void>();
  return { on: (fn: (v: T) => void) => (s.add(fn), { dispose: () => s.delete(fn) }), fire: (v: T) => s.forEach((fn) => fn(v)), clear: () => s.clear() };
}
export type WTermFeature = (adapter: WTermAdapter) => void;
type SavedReader = (() => void) & { revision: number };
export class WTermAdapter {
  readonly options: ClientTerminalOptions;
  readonly parser = new VtScanner();
  native?: WTerm;
  core?: OfficeGhosttyCore;
  private readonly opened = event<WTerm>();
  private readonly before = event<string>();
  private readonly parsed = event<void>();
  private readonly nativeParsed = event<string>();
  private readonly resetting = event<void>();
  private readonly restoringGraphics = event<KittyGraphicsCheckpoint | undefined>();
  private readonly resized = event<{ cols: number; rows: number }>();
  private readonly fit = event<boolean>();
  private readonly changed = event<keyof ClientTerminalOptions>();
  private readonly data = event<string>();
  private readonly lifetime = new AbortController();
  private proposal?: { cols: number; rows: number };
  private replay?: 'waiting' | 'parsing' | 'parsed' | 'painted';
  private revealFrame = 0;
  private snapshotReaderRevision = 0;
  private afterSnapshotPaint?: () => void;
  private redrawReader?: SavedReader;
  private root?: HTMLDivElement;
  private displayWrite = false;
  private paused = false;
  private fitting = false;
  private inViewport = true;
  private paintLifetime?: AbortController;
  private metricsPending = true;
  private readerRow?: number;
  private reflowCell?: { col: number; top: number };
  private viewportRequest?: { value: number; revision: number };
  private holdReaderAfterPaint = false;
  private heldAlternate = false;
  private paintedDiscarded = 0;
  private paintPending = false;
  private pendingRestore?: { appliedTop?: number };
  private readerRevision = 0;
  private keyHandler?: (e: KeyboardEvent) => boolean;
  private rowHeight = 1;
  private fittingFont = false;
  private lastClientHeight = 0;
  private metricsContext?: CanvasRenderingContext2D | null;
  constructor(
    options: ClientTerminalOptions,
    private readonly loadFeatures?: () => Promise<readonly WTermFeature[]>,
  ) {
    this.options = new Proxy(
      { ...options },
      { set: (target, key: keyof ClientTerminalOptions, value: unknown) => (Reflect.get(target, key) === value ? true : (Reflect.set(target, key, value), this.applyOption(key), this.changed.fire(key), true)) },
    );
    this.parser.registerEscHandler({ final: 'c' }, () => (this.scheduleViewport(null), (this.redrawReader = undefined), this.native?.clearSelection(), false));
    this.parser.registerCsiHandler({ final: 'J' }, ([mode]) => {
      if (mode === 3) {
        void (this.scheduleViewport(null), (this.redrawReader = !this.replay && !this.afterSnapshotPaint && this.core?.synchronizedOutput() ? this.saveReader({ redraw: true }) : undefined));
        if (this.redrawReader && this.root) this.pendingRestore = { appliedTop: this.root.scrollTop };
      }
      return false;
    });
  }
  get cols() {
    return this.native?.cols ?? 80;
  }
  get rows() {
    return this.native?.rows ?? 24;
  }
  get textarea() {
    return this.root?.querySelector('textarea') ?? undefined;
  }
  get modes() {
    const c = this.core;
    const mt = c?.mouseTracking();
    return {
      sendFocusMode: !!c?.focusEvents(),
      applicationCursorKeysMode: !!c?.cursorKeysApp(),
      bracketedPasteMode: !!c?.bracketedPaste(),
      mouseTrackingMode: mt === 1003 ? 'any' : mt === 1002 ? 'drag' : mt === 1000 ? 'vt200' : 'none',
    } as const;
  }
  isAtTail(range?: number) {
    const el = this.root;
    return !el || (range ?? el.scrollHeight - el.clientHeight) - el.scrollTop < Math.max(1, 1 / window.devicePixelRatio);
  }
  private sampleReader(scrolled = false) {
    const el = this.root;
    if (!el?.clientHeight) return;
    if (this.pendingRestore) {
      const applied = this.pendingRestore.appliedTop;
      if (el.scrollTop === applied || (applied === undefined && !scrolled)) return;
      this.pendingRestore.appliedTop = el.scrollTop;
      const max = el.scrollHeight - el.clientHeight;
      if (applied !== undefined && applied > max && el.scrollTop < applied && this.isAtTail(max)) return;
      void ((this.redrawReader = undefined), this.scheduleViewport(null), this.readerRevision++);
    }
    const range = el.scrollHeight - el.clientHeight;
    if (this.reflowCell && el.scrollTop !== this.reflowCell.top) this.reflowCell = undefined;
    this.readerRow = this.isAtTail(range) ? undefined : this.paintedDiscarded + el.scrollTop / this.rowHeight;
    if (this.readerRow !== undefined) el.classList.remove('pinning-tail');
    if (scrolled) {
      this.heldAlternate = !!this.core?.usingAltScreen();
      this.holdReaderAfterPaint = this.readerRow !== undefined && ((!this.heldAlternate && range - el.scrollTop < 5) || (el.scrollTop > 0 && this.core?.getScrollbackCount() === 0));
    }
  }
  cancelReaderRestore(revealed = true) {
    void (this.scheduleViewport(null), (this.redrawReader = this.reflowCell = this.pendingRestore = undefined), this.root?.classList.remove('pinning-tail'));
    if (revealed) this.holdReaderAfterPaint = false;
    this.readerRevision++;
  }
  positionSearchHit(top: number) {
    // The first virtual grid has no scroll range yet. Render the target rows instead of the tail.
    if (this.replay === 'parsed' && this.root?.classList.contains('awaiting-grid') && this.scheduleViewport(top)) return;
    if (this.root) this.root.scrollTop = top;
  }
  get buffer() {
    const [baseY, discarded] = [this.core?.getScrollbackCount() ?? 0, this.core?.getScrollbackDiscardedCount() ?? 0];
    return this.sampleReader(), { active: { baseY, viewportY: this.readerRow === undefined ? baseY : Math.min(baseY, Math.max(0, Math.floor(this.readerRow - discarded))) } };
  }
  saveReader({ explicit = false, pending, redraw = false }: { explicit?: boolean; pending?: SavedReader; redraw?: boolean } = {}): SavedReader | undefined {
    const { baseY, viewportY } = this.buffer.active;
    if (pending?.revision === this.readerRevision) return pending;
    const [c, el] = [this.core, this.root];
    if (!c || !el || (redraw && this.isAtTail())) return;
    const savedRevision = this.readerRevision;
    // A shared live grid can be taller than this window even with no history.
    // viewportY stops at baseY, so retain the actual row inside the grid.
    if (!redraw && !this.paintPending && viewportY >= baseY) {
      if (!el.clientHeight || this.isAtTail()) return;
      const row = el.scrollTop / this.rowHeight - baseY;
      return Object.assign(
        () => {
          if (this.root === el && (explicit || this.readerRevision === savedRevision)) el.scrollTop = (c.getScrollbackCount() + row) * this.rowHeight;
        },
        { revision: savedRevision },
      );
    }
    const inset = redraw ? parseFloat(getComputedStyle(el).paddingTop) / this.rowHeight : 0;
    const position = (this.paintPending || redraw ? el.scrollTop / this.rowHeight : viewportY + ((this.readerRow ?? 0) % 1)) - inset;
    const [startRow, fraction] = [Math.max(0, Math.floor(position)), position - Math.max(0, Math.floor(position))];
    const rowText = (row: number, base: number, expected?: string) => {
      const offset = base - 1 - row;
      let text = '';
      for (let col = 0, len = c.getScrollbackLineLen(offset); col < len; col++) {
        const cell = c.getScrollbackCell(offset, col);
        if (cell.width === 0) continue;
        const chars = cell.chars ?? String.fromCodePoint(cell.char || 32);
        if (expected !== undefined && (text.length < expected.length ? !expected.startsWith(chars, text.length) : chars.trimEnd())) return;
        text += chars;
      }
      return text.trimEnd();
    };
    let label: string | undefined;
    let next: string | undefined;
    let context: string[] = [];
    if (this.paintPending) {
      const origin = el.querySelector<HTMLElement>('.term-scrollback-spacer')?.offsetTop;
      if (origin === undefined || !el.clientHeight || this.isAtTail()) return;
      const mounted = Array.from(el.querySelectorAll<HTMLElement>(redraw ? '.term-row' : '.term-scrollback-row'));
      const index = mounted.findIndex((row) => Math.round((row.offsetTop - origin) / this.rowHeight) === startRow);
      const painted = mounted[index];
      if (!painted) return;
      label = painted.textContent.trimEnd();
      if (painted.nextElementSibling?.classList.contains('term-scrollback-row')) next = painted.nextElementSibling.textContent.trimEnd();
      if (redraw) context = mounted.slice(index, index + 6).map((p) => p.textContent);
    } else if (redraw) {
      const rows = retainedRows(c);
      context = Array.from({ length: Math.min(6, rows.length - startRow) }, (_, i) => rows.getLine(startRow + i)?.translateToString(true) ?? '');
    } else {
      label = rowText(startRow, baseY);
      if (startRow + 1 < baseY) next = rowText(startRow + 1, baseY);
    }
    const restore = () => {
      const [revision, root] = [explicit ? this.readerRevision : savedRevision, this.root];
      if (!root || this.core !== c || revision !== this.readerRevision) return;
      const [base, start] = [c.getScrollbackCount(), Math.min(startRow, c.getScrollbackCount() - 1)];
      let row: number | undefined;
      if (redraw) {
        row = this.findRedrawnRow(c, context, startRow);
        if (row === undefined) return;
      } else
        search: for (let d = 0; d < base; d++)
          for (const cand of d ? [start - d, start + d] : [start]) {
            if (cand < 0 || cand >= base || rowText(cand, base, label) !== label) continue;
            row ??= cand;
            if (next === undefined || (cand + 1 < base && rowText(cand + 1, base, next) === next)) {
              row = cand;
              break search;
            }
          }
      const target = row ?? start;
      const top = (target + fraction + inset) * this.rowHeight;
      const apply = () => {
        if (this.root === root && revision === this.readerRevision && root.clientHeight && target >= 0) root.scrollTop = top;
      };
      if (redraw) {
        this.reflowCell = undefined;
        if (this.scheduleViewport(top)) void ((this.readerRow = c.getScrollbackDiscardedCount() + top / this.rowHeight), (this.pendingRestore = { appliedTop: root.scrollTop }));
        else this.afterSnapshotPaint = apply;
        return;
      }
      if (explicit) requestAnimationFrame(apply);
      else apply();
    };
    return Object.assign(restore, { revision: savedRevision });
  }
  private findRedrawnRow(core: OfficeGhosttyCore, context: string[], start: number) {
    const compact = (s: string) => s.replace(/\s/g, '');
    const needle = compact(context.join(''));
    if (!needle) return;
    const [prefix, skip, rows, cache] = [needle.slice(0, 64), context.findIndex((s) => compact(s)), retainedRows(core), new Map<number, string>()];
    const line = (i: number) => cache.get(i) ?? (cache.set(i, compact(rows.getLine(i)!.translateToString(true))), cache.get(i)!);
    const estimate = Math.min(start + skip, rows.length - 1);
    let nearest: number | undefined;
    for (let d = 0; d < rows.length; d++)
      for (const i of d ? [estimate - d, estimate + d] : [estimate]) {
        if (i < 0 || i >= rows.length) continue;
        let part = line(i);
        const end = part.length;
        if (!part.includes(prefix[0])) continue;
        let j = i + 1;
        while (part.length < end + prefix.length - 1 && j < rows.length) part += line(j++);
        for (let at = part.indexOf(prefix); at >= 0 && at < end; at = part.indexOf(prefix, at + 1)) {
          nearest ??= Math.max(0, i - skip);
          while (part.length < at + needle.length && j < rows.length) part += line(j++);
          if (part.startsWith(needle, at)) return Math.max(0, i - skip);
        }
      }
    return nearest;
  }
  private scheduleViewport(top: number | 'afterWrite' | null) {
    const previous = this.viewportRequest;
    if (typeof top !== 'number' && !previous) return false;
    this.viewportRequest = undefined;
    const t = this.native as unknown as { _pendingResizeScrollTop?: number | null; _shouldScrollToBottom?: boolean } | undefined;
    if (!t || (t._pendingResizeScrollTop !== null && typeof t._pendingResizeScrollTop !== 'number') || typeof t._shouldScrollToBottom !== 'boolean') return false;
    if (typeof top === 'number') {
      const value = top + Math.max(0, (this.core?.getScrollbackDiscardedCount() ?? this.paintedDiscarded) - this.paintedDiscarded) * this.rowHeight;
      void ((this.viewportRequest = { value, revision: this.readerRevision }), (t._pendingResizeScrollTop = value));
    } else {
      if (!previous || t._pendingResizeScrollTop !== previous.value) return false;
      if (top === null || previous.revision !== this.readerRevision) return (t._pendingResizeScrollTop = null), false;
      this.viewportRequest = previous;
    }
    return (t._shouldScrollToBottom = false), true;
  }
  private keepTailOnShrink() {
    const el = this.root;
    if (!el || el.clientHeight <= 0) return;
    if (this.lastClientHeight > 0 && el.clientHeight < this.lastClientHeight && this.readerRow === undefined && this.isAtTail(el.scrollHeight - this.lastClientHeight) && !this.isAtTail()) this.followTail();
    this.lastClientHeight = el.clientHeight;
  }
  setFontForFit(px: number) {
    this.fittingFont = true;
    try {
      this.options.fontSize = px;
    } finally {
      this.fittingFont = false;
    }
  }
  refreshMetrics() {
    const el = this.root;
    if (!el) return;
    if (this.native && !el.clientWidth) return void (this.metricsPending = true);
    this.sampleReader();
    const previousHeight = this.rowHeight;
    if (this.options.fontFamily) el.style.setProperty('--term-font-family', this.options.fontFamily);
    const size = this.options.fontSize ?? 14;
    el.style.setProperty('--term-font-size', `${size}px`);
    const font = `${size}px ${this.options.fontFamily ?? getComputedStyle(el).fontFamily}`;
    this.metricsContext ??= document.createElement('canvas').getContext('2d');
    let fontHeight = 0;
    if (this.metricsContext) {
      this.metricsContext.font = font;
      const m = this.metricsContext.measureText('W');
      fontHeight = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
    }
    if (!(fontHeight > 0)) {
      const probe = Object.assign(document.createElement('span'), { textContent: 'W' });
      void ((probe.style.cssText = 'position:absolute;visibility:hidden;line-height:normal'), (probe.style.font = font), el.append(probe), (fontHeight = probe.offsetHeight), probe.remove());
    }
    const dpr = window.devicePixelRatio;
    if (fontHeight > 0) this.rowHeight = Math.floor(Math.ceil(fontHeight * dpr) * (this.options.lineHeight ?? 1.1)) / dpr;
    void (el.style.setProperty('--term-row-height', `${this.rowHeight}px`), (this.metricsPending = true));
    if (!this.native || !el.clientWidth) return;
    // A zero-width fit measures the cells without resizing the shared PTY grid.
    const { width, paddingLeft, paddingRight } = el.style;
    const waiting = el.classList.contains('awaiting-grid');
    if (waiting) el.classList.remove('awaiting-grid');
    el.style.width = el.style.paddingLeft = el.style.paddingRight = '0px';
    try {
      void (this.native.fit(), (this.metricsPending = false));
    } finally {
      Object.assign(el.style, { width, paddingLeft, paddingRight });
      if (waiting) el.classList.add('awaiting-grid');
    }
    if (previousHeight === this.rowHeight) return;
    const restore = (this.pendingRestore = { appliedTop: el.scrollTop });
    if (this.readerRow === undefined) return;
    const [readerRow, { cols, rows }] = [this.readerRow, this];
    const scroll = () => {
      if (this.pendingRestore !== restore || el.scrollTop !== restore.appliedTop) return;
      if ((cols !== this.cols || rows !== this.rows) && this.core && this.scheduleViewport(Math.max(0, readerRow - this.core.getScrollbackDiscardedCount()) * this.rowHeight)) return;
      restore.appliedTop = el.scrollTop = Math.max(0, readerRow - this.paintedDiscarded) * this.rowHeight;
    };
    if (this.fittingFont) queueMicrotask(scroll);
    else scroll();
  }
  private applyOption(key: keyof ClientTerminalOptions) {
    const t = this.native;
    if (!t || !this.root) return;
    if (key === 'fontSize' || key === 'fontFamily' || key === 'lineHeight') this.refreshMetrics();
    if (key === 'theme') {
      const colors = { ...TERM_THEME, ...this.options.theme };
      const rgb = (k: keyof typeof TERM_THEME) => Number.parseInt((/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(colors[k]) ? colors[k].slice(0, 7) : TERM_THEME[k]).slice(1), 16);
      t.setThemeColors({ foreground: rgb('foreground'), background: rgb('background'), cursor: rgb('cursor'), palette: palette.map(rgb) });
      void (this.root.style.setProperty('--office-pane-bg', colors.background), this.root.style.setProperty('--term-selection-bg', colors.selectionBackground));
    }
    if (key === 'cursorBlink') void (this.root.classList.toggle('cursor-blink', this.options.cursorBlink === true), this.root.classList.toggle('cursor-steady', this.options.cursorBlink === false));
    if (key === 'cursorStyle') t.write(`\x1b[${this.options.cursorStyle === 'bar' ? 6 : this.options.cursorStyle === 'underline' ? 4 : 2} q`);
  }
  async open(host: HTMLElement) {
    const { signal } = this.lifetime;
    const [{ loadWterm }, features] = await Promise.all([import('./wterm-core'), this.loadFeatures?.() ?? []]);
    if (signal.aborted) return;
    const root = Object.assign(document.createElement('div'), { className: 'office-wterm wterm', inert: true });
    void (root.classList.toggle('replaying', !!this.replay), (this.root = root), host.append(root), this.refreshMetrics());
    let lastScrollTop: number | undefined;
    let restoredSameTop = false;
    let fittedWidth = 0;
    let fittedHeight = 0;
    try {
      const { native, core, attachFeatures } = await loadWterm(
        this,
        root,
        (d) => {
          if (!this.displayWrite && !this.options.disableStdin && !signal.aborted) void (this.holdReaderAfterPaint && this.sampleReader(true), this.data.fire(d));
        },
        features,
        (discarded) => {
          void (this.scheduleViewport(null), (this.paintPending = false), (this.paintedDiscarded = discarded));
          if (this.replay === 'parsed') root.classList.remove('awaiting-grid');
          if (this.redrawReader && this.core?.synchronizedOutput()) this.sampleReader(true);
          if (!this.pendingRestore && this.holdReaderAfterPaint && this.heldAlternate === this.core?.usingAltScreen()) this.pendingRestore = { appliedTop: root.scrollTop };
          const [restore, reader] = [this.pendingRestore, this.afterSnapshotPaint];
          if (restore || this.replay === 'parsed' || reader)
            queueMicrotask(() => {
              if (this.metricsPending || !root.clientHeight) return;
              if (restore && restore === this.pendingRestore) {
                if (this.readerRow !== undefined) root.scrollTop = Math.max(0, this.readerRow - this.paintedDiscarded) * this.rowHeight;
                else if (!this.replay || (root.querySelector('.term-grid')?.getBoundingClientRect().bottom ?? 0) > root.getBoundingClientRect().bottom) root.scrollTop = root.scrollHeight;
                restoredSameTop = this.holdReaderAfterPaint && this.core?.getScrollbackCount() === 0 && root.scrollTop === lastScrollTop;
                this.pendingRestore = this.redrawReader && this.core?.synchronizedOutput() ? { appliedTop: root.scrollTop } : undefined;
                if (this.reflowCell) this.reflowCell.top = root.scrollTop;
              }
              if (this.replay === 'parsed') {
                this.replay = 'painted';
                // A search jump or a new scrollbar needs another frame to position the visible rows.
                this.revealPaintedGrid(!reader && this.readerRevision === this.snapshotReaderRevision && root.clientWidth === fittedWidth && root.clientHeight === fittedHeight);
              }
              if (!this.fitting && reader && reader === this.afterSnapshotPaint) void ((this.afterSnapshotPaint = undefined), reader());
            });
        },
      );
      if (signal.aborted) return void (native.destroy(), core.dispose());
      void (([this.native, this.core] = [native, core]), await native.init());
      if (signal.aborted) return;
      void (this.refreshMetrics(), root.classList.toggle('awaiting-grid', !!this.replay), (['theme', 'cursorBlink', 'cursorStyle'] as const).forEach((k) => this.applyOption(k)));
      for (const phase of ['keydown', 'keyup', 'keypress'] as const)
        root.addEventListener(
          phase,
          (e) => {
            if (this.keyHandler?.(e) === false) void (e.preventDefault(), e.stopImmediatePropagation());
          },
          { capture: true, signal },
        );
      root.addEventListener(
        'scroll',
        (e) => {
          if (e.target !== root) return;
          if (restoredSameTop && lastScrollTop === root.scrollTop) e.stopImmediatePropagation();
          void ((restoredSameTop = false), this.keepTailOnShrink(), (lastScrollTop = root.scrollTop), this.sampleReader(true));
        },
        { capture: true, passive: true, signal },
      );
      this.syncRendering();
      const probe = root.querySelector('.term-size-probe')!;
      let box: DOMRectReadOnly | undefined;
      let cell: DOMRectReadOnly | undefined;
      let lastGeometry: string | undefined;
      this.lastClientHeight = root.clientHeight;
      const observer = new ResizeObserver((entries) => {
        this.keepTailOnShrink();
        for (const entry of entries)
          if (entry.target === root) box = entry.contentRect;
          else cell = entry.contentRect;
        if (!box?.width || !box.height || !cell?.width || !cell.height) return void (this.proposal = undefined);
        if (this.metricsPending) this.refreshMetrics();
        const geometry = `${box.width},${box.height},${cell.width},${cell.height}`;
        if (this.proposal && geometry === lastGeometry) return;
        this.proposal = this.proposeDimensions(box.width, cell.width);
        fittedWidth = root.clientWidth;
        fittedHeight = root.clientHeight;
        const changed = lastGeometry !== undefined && lastGeometry !== geometry;
        void ((lastGeometry = geometry), this.fit.fire(changed), this.revealPaintedGrid());
      });
      void (observer.observe(root), observer.observe(probe));
      const visibility = new IntersectionObserver(([entry]) => ((this.inViewport = entry.isIntersecting), this.syncRendering()));
      void (visibility.observe(root), root.ownerDocument.addEventListener('visibilitychange', () => this.syncRendering(), { signal }));
      void (signal.addEventListener('abort', () => (observer.disconnect(), visibility.disconnect()), { once: true }), attachFeatures(), (root.inert = false), this.opened.fire(native));
    } catch (error) {
      void (this.native?.destroy(), this.core?.dispose(), root.remove(), (this.root = this.native = this.core = undefined));
      throw error;
    }
  }
  proposeDimensions(contentWidth?: number, cellWidth?: number) {
    const el = this.root;
    if (!el?.clientHeight) return;
    const style = getComputedStyle(el);
    const width = contentWidth ?? el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const cell = cellWidth ?? parseFloat(style.getPropertyValue('--term-cell-width'));
    if (!(width > 0 && cell > 0)) return;
    return { cols: Math.floor(width / cell), rows: Math.floor((el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.getPropertyValue('--office-fit-bottom') || style.paddingBottom)) / this.rowHeight) };
  }
  get observedDimensions() {
    return this.proposal;
  }
  onFit(fn: (geometryChanged: boolean) => void) {
    return this.fit.on(fn);
  }
  beginSnapshot() {
    void ((this.replay = 'waiting'), this.root?.classList.add('replaying', 'awaiting-grid'));
  }
  holdSnapshot() {
    void (this.scheduleViewport(null), (this.redrawReader = this.afterSnapshotPaint = undefined), (this.replay = 'parsing'), this.syncRendering());
    return () => ((this.replay = this.root?.classList.contains('replaying') ? 'waiting' : undefined), this.syncRendering());
  }
  endSnapshot(afterPaint?: () => void) {
    this.snapshotReaderRevision = this.readerRevision;
    this.afterSnapshotPaint = afterPaint;
    if (afterPaint && this.root) this.pendingRestore = { appliedTop: this.root.scrollTop };
    void ((this.replay = this.root?.classList.contains('replaying') ? 'parsed' : undefined), this.syncRendering());
  }
  private revealPaintedGrid(stable = false) {
    if (!this.proposal || this.replay !== 'painted' || this.fitting || this.revealFrame) return;
    if (stable) return void ((this.replay = undefined), this.root?.classList.remove('replaying'));
    this.revealFrame = requestAnimationFrame(() => ((this.revealFrame = 0), this.revealPaintedGrid(true)));
  }
  attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean) {
    this.keyHandler = fn;
  }
  useWindowKeyboard() {
    this.onOpen((n) => (this.textarea && (this.textarea.disabled = true), (n.element.tabIndex = -1)));
  }
  onOpen(fn: (native: WTerm, signal: AbortSignal) => void) {
    if (this.native && !this.root?.inert) fn(this.native, this.lifetime.signal);
    return this.opened.on((t) => fn(t, this.lifetime.signal));
  }
  onData = (fn: (data: string) => void) => this.data.on(fn);
  onBeforeWrite = (fn: (data: string) => void) => this.before.on(fn);
  onNativeParsed = (fn: (data: string) => void) => this.nativeParsed.on(fn);
  onWriteParsed = (fn: () => void) => this.parsed.on(fn);
  onReset = (fn: () => void) => this.resetting.on(fn);
  onRestoreGraphics = (fn: (graphics: KittyGraphicsCheckpoint | undefined) => void) => this.restoringGraphics.on(fn);
  onResize = (fn: (size: { cols: number; rows: number }) => void) => this.resized.on(fn);
  onOptionChange = (fn: (key: keyof ClientTerminalOptions) => void) => this.changed.on(fn);
  private writeNative(chunk: string) {
    void ((this.paintPending = true), this.native?.write(chunk));
    if (this.viewportRequest) this.scheduleViewport('afterWrite');
    this.nativeParsed.fire(chunk);
  }
  write(data: string, done?: () => void) {
    if (this.lifetime.signal.aborted) return;
    void (this.before.fire(data), (this.displayWrite = true));
    try {
      this.parser.write(data, (chunk) => this.writeNative(chunk));
    } finally {
      this.displayWrite = false;
    }
    if (this.redrawReader && !this.core?.synchronizedOutput()) {
      const r = this.redrawReader;
      void ((this.redrawReader = undefined), r());
    }
    this.parsed.fire();
    if (done) queueMicrotask(() => !this.lifetime.signal.aborted && done());
  }
  private resetDisplayState() {
    void (this.scheduleViewport(null), (this.redrawReader = this.reflowCell = this.readerRow = undefined), this.resetting.fire(), this.native?.clearSelection(), this.native?.clearSearch());
  }
  reset() {
    void (this.resetDisplayState(), this.parser.restore(), this.native?.write('\x1bc\x1b[3J'), this.applyOption('cursorStyle'), this.followTail());
  }
  restoreCheckpoint(checkpoint: TerminalCheckpoint) {
    const { core, native } = this;
    if (!core || !native) throw new Error('Terminal renderer is not open');
    const graphics: KittyGraphicsCheckpoint | undefined = checkpoint.graphics ? JSON.parse(checkpoint.graphics) : undefined;
    if (graphics && (!Array.isArray(graphics.placements) || (graphics.store && !Array.isArray(graphics.store.images)))) throw new Error('Invalid terminal graphics checkpoint');
    void (core.restore(decodeBase64(checkpoint.data), checkpoint), this.resetDisplayState(), this.parser.restore(checkpoint.continuation), this.parser.suppressOscInWrite(52, 0));
    const changed = native.cols !== checkpoint.cols || native.rows !== checkpoint.rows;
    void ((this.paintPending = true), native.resize(checkpoint.cols, checkpoint.rows), this.applyOption('theme'), this.followTail(), this.restoringGraphics.fire(graphics));
    if (changed) this.resized.fire({ cols: native.cols, rows: native.rows });
    void (native.write(''), this.parsed.fire());
  }
  hasPromptMarks() {
    const c = this.core;
    return !!c && c.findPrompt(c.getScrollbackCount() + c.getRows(), -1) !== null;
  }
  resize(cols: number, rows: number) {
    const t = this.native;
    if (!t || (cols === t.cols && rows === t.rows)) return;
    this.keepTailOnShrink();
    if (this.replay === 'painted') this.replay = 'parsed';
    const [oldCols, oldRows, c] = [t.cols, t.rows, this.core];
    if (cols !== oldCols && !this.replay) this.sampleReader();
    const pos = cols !== oldCols && !this.replay && this.readerRow !== undefined && c ? this.readerRow - c.getScrollbackDiscardedCount() : undefined;
    const row = pos !== undefined && this.root ? Math.max(0, Math.floor(pos - parseFloat(getComputedStyle(this.root).paddingTop) / this.rowHeight)) : 0;
    const pin = pos !== undefined ? c?.trackPosition({ row, col: this.reflowCell?.col ?? 0 }) : undefined;
    try {
      t.resize(cols, rows);
      const mapped = pin?.resolve();
      if (mapped && c && pos !== undefined) {
        void ((this.reflowCell = { col: mapped.col, top: this.root?.scrollTop ?? 0 }), (this.readerRow = c.getScrollbackDiscardedCount() + mapped.row + (pos - row)));
        void (this.scheduleViewport((mapped.row + pos - row) * this.rowHeight), (this.pendingRestore = { appliedTop: this.root?.scrollTop }));
      }
    } finally {
      pin?.dispose();
    }
    if (oldCols !== t.cols || oldRows !== t.rows) this.resized.fire({ cols: t.cols, rows: t.rows });
  }
  focus() {
    this.native?.focus();
  }
  paste(text: string) {
    if (this.options.disableStdin) return;
    const clipboardData = new DataTransfer();
    void (clipboardData.setData('text/plain', text), this.textarea?.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })));
  }
  input(data: string) {
    if (!this.options.disableStdin && !this.lifetime.signal.aborted) void (this.scrollToBottom(), this.data.fire(data));
  }
  setRenderingPaused(paused: boolean) {
    void ((this.paused = paused), this.syncRendering());
  }
  pinTailForFit() {
    const el = this.root;
    if (el && this.readerRow === undefined && this.isAtTail(el.scrollHeight - this.lastClientHeight)) el.classList.add('pinning-tail');
  }
  setFitPending(fitting: boolean) {
    if (!fitting) this.root?.classList.remove('pinning-tail');
    if (this.fitting === fitting) return;
    void ((this.fitting = fitting), this.syncRendering());
    if (!fitting) this.revealPaintedGrid();
  }
  private get renderingPaused() {
    return this.paused || this.fitting || this.replay === 'parsing' || !this.inViewport || !!this.root?.ownerDocument.hidden;
  }
  get paintSignal() {
    return this.renderingPaused || this.lifetime.signal.aborted ? undefined : (this.paintLifetime ??= new AbortController()).signal;
  }
  private syncRendering() {
    const paused = this.renderingPaused;
    this.native?.setRenderingPaused(paused);
    if (paused) void (this.paintLifetime?.abort(), (this.paintLifetime = undefined));
  }
  scrollToBottom() {
    void (this.readerRevision++, this.followTail());
  }
  private followTail() {
    void (this.scheduleViewport(null), (this.redrawReader = this.reflowCell = this.readerRow = undefined), (this.holdReaderAfterPaint = false));
    const el = this.root;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    if (this.pendingRestore || this.paintPending || (this.native && this.metricsPending)) this.pendingRestore = { appliedTop: el.clientHeight ? el.scrollTop : undefined };
  }
  dispose() {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    if (this.revealFrame) cancelAnimationFrame(this.revealFrame);
    void (this.paintLifetime?.abort(), (this.pendingRestore = undefined), this.native?.destroy(), this.core?.dispose(), this.root?.remove(), (this.root = this.native = this.core = this.keyHandler = undefined));
    void (this.parser.reset(), [this.before, this.changed, this.opened, this.parsed, this.nativeParsed, this.resetting, this.restoringGraphics, this.resized, this.fit, this.data].forEach((e) => e.clear()));
  }
}
