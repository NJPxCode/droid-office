import { decodeBase64, KITTY_CELL_PX_H, KITTY_CELL_PX_W, KittyGraphicsStore, kittyImageSignature, type DecodedPlaceholder, type KittyImageFormat, type KittyImageRecord, type KittyPlaceRequest } from '../shared/kitty';
import type { ScreenImage } from '../shared/protocol';
import { icon } from './ui/icons';
export type KittyRowAnchor = { readonly line: number; readonly isDisposed: boolean; dispose(): void };
export type KittyShellState = { mouseTrackingMode: string; bufferType: string };
export type KittyOverlayView = {
  capturePointer?: boolean;
  moveWithoutAnchor?: boolean;
  readonly cols: number;
  readonly rows: number;
  cursorColumn(): number;
  anchorRow(): KittyRowAnchor | undefined;
  viewportTop(): number;
  placeholders(line: number): { mutated: boolean; map?: Map<number, DecodedPlaceholder> };
  cellGeometry(screen: HTMLElement): { cssW: number; cssH: number; cellW: number; cellH: number } | null;
  extraRows(): number;
  refresh(): void;
  shellState(): KittyShellState;
  focus(): void;
  hasSelection(): boolean;
  hasPlaceholder(): boolean;
};
export type DrawnKittyRect = { imageId: number; placementId: number; dx: number; dy: number; dw: number; dh: number; z: number };
export type KittyClickInput = { button: number; detail: number; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; movedPx: number; hadSelection: boolean; hasSelection: boolean; shell: KittyShellState };
export type ExpandedKittyImage = { imageId: number; blob: Blob; width: number; height: number };
export type KittyTerminalOptions = { onExpandImage?: (img: ExpandedKittyImage) => void };
type DecodedEntry = { sig: string; root: ImageBitmap | null; frames: ImageBitmap[]; frameIdx: number; timer?: ReturnType<typeof setTimeout> };
type DirectPlacement = { imageId: number; placementId: number; marker: KittyRowAnchor; col: number; cols: number; rows: number; z: number };
type CoalescedRect = { imageId: number; placementId: number; x: number; y: number; cols: number; rows: number; srcCol: number; srcRow: number; z: number };
type ClickMods = Pick<KittyClickInput, 'button' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;
const MAX_DIRECT_PLACEMENTS = 128;
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const stop = (e: Event) => (e.preventDefault(), e.stopPropagation());
export const isNormalKittyShell = (s: KittyShellState) => s.bufferType === 'normal' && s.mouseTrackingMode === 'none';
export const isKittyModClick = (e: ClickMods) => e.button === 0 && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
export const isKittyPlainPress = (e: ClickMods, shell: KittyShellState) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && isNormalKittyShell(shell);
export const shouldExpandKittyClick = (i: KittyClickInput) => (isKittyModClick(i) ? i.movedPx < 6 : isKittyPlainPress(i, i.shell) && i.detail === 1 && i.movedPx < 5 && !i.hadSelection && !i.hasSelection);
export function hitTestKittyRect(rects: readonly DrawnKittyRect[], px: number, py: number): DrawnKittyRect | undefined {
  let hit: DrawnKittyRect | undefined;
  for (const r of rects) if (px >= r.dx && px < r.dx + r.dw && py >= r.dy && py < r.dy + r.dh && (!hit || r.z >= hit.z)) hit = r;
  return hit;
}
export function kittyPlacementBounds(rects: readonly DrawnKittyRect[], imageId: number, placementId: number) {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rects) {
    if (r.imageId !== imageId || r.placementId !== placementId) continue;
    if (r.dx < minX) minX = r.dx;
    if (r.dy < minY) minY = r.dy;
    if (r.dx + r.dw > maxX) maxX = r.dx + r.dw;
    if (r.dy + r.dh > maxY) maxY = r.dy + r.dh;
  }
  return Number.isFinite(minX) ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : undefined;
}
async function inflateBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error('DecompressionStream unavailable');
  for (const format of ['deflate', 'deflate-raw'] as const)
    try {
      const ds = new DecompressionStream(format);
      const w = ds.writable.getWriter();
      const done = w.write(compressed as unknown as BufferSource).then(() => w.close());
      const buf = await new Response(ds.readable).arrayBuffer();
      return await done, new Uint8Array(buf);
    } catch {}
  throw new Error('Failed to inflate Kitty image payload');
}
async function decodeKittyBitmap(format: KittyImageFormat, compression: 'z' | undefined, width: number, height: number, b64: string): Promise<ImageBitmap | null> {
  if (!b64 || typeof createImageBitmap === 'undefined') return null;
  try {
    let bytes = decodeBase64(b64);
    if (compression === 'z') bytes = await inflateBytes(bytes);
    if (format === 100) return await createImageBitmap(new Blob([bytes as unknown as BlobPart], { type: 'image/png' }));
    if (width <= 0 || height <= 0) return null;
    const pixels = width * height;
    const rgba = new Uint8ClampedArray(pixels * 4);
    if (format === 32) rgba.set(bytes.subarray(0, Math.min(bytes.length, rgba.length)));
    else for (let i = 0, s = 0, d = 0, limit = Math.min(pixels, Math.floor(bytes.length / 3)); i < limit; i++, s += 3, d += 4) [rgba[d], rgba[d + 1], rgba[d + 2], rgba[d + 3]] = [bytes[s], bytes[s + 1], bytes[s + 2], 255];
    return await createImageBitmap(new ImageData(rgba, width, height));
  } catch {
    return null;
  }
}
export const decodeScreenBitmap = (img: ScreenImage): Promise<ImageBitmap | null> => decodeKittyBitmap(img.format, img.compression, img.width, img.height, img.data);
async function encodeKittyBlob(rec: KittyImageRecord, root: ImageBitmap): Promise<Blob | null> {
  if (rec.format === 100) {
    let bytes = decodeBase64(rec.data);
    if (rec.compression === 'z') bytes = await inflateBytes(bytes);
    return new Blob([bytes as unknown as BlobPart], { type: 'image/png' });
  }
  if (typeof document === 'undefined') return null;
  const off = Object.assign(document.createElement('canvas'), { width: root.width, height: root.height });
  const g = off.getContext('2d');
  return !g ? null : (g.drawImage(root, 0, 0), await new Promise<Blob | null>((resolve) => off.toBlob(resolve, 'image/png')));
}
export function createKittyOverlay(view: KittyOverlayView, opts: KittyTerminalOptions) {
  const graphics = new KittyGraphicsStore();
  const directPlacements: DirectPlacement[] = [];
  const decoded = new Map<number, DecodedEntry>();
  const decoding = new WeakSet<KittyImageRecord>();
  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  let underlay: HTMLCanvasElement | undefined;
  let screenEl: HTMLElement | null = null;
  let pointerEl: HTMLElement | null = null;
  let expandBtn: HTMLButtonElement | null = null;
  let cleanupListeners: (() => void) | null = null;
  let drawnRects: DrawnKittyRect[] = [];
  let hoveredHit: { imageId: number; placementId: number } | null = null;
  let pointerClient: { x: number; y: number } | null = null;
  let [overExpandBtn, modHeld, expanding, disposed] = [false, false, false, false];
  let rafId = 0;
  let layout: { top: number; extra: number; rows: number; cols: number; rects: CoalescedRect[] } | undefined;
  const queuePaint = () => {
    if (!disposed && canvas && !rafId) rafId = requestAnimationFrame(() => ((rafId = 0), paintOverlay()));
  };
  const schedulePaint = () => {
    // Output or a restore must invalidate placements even when an animation
    // has already requested the next frame.
    layout = undefined;
    queuePaint();
  };
  const closeEntry = (e: DecodedEntry) => {
    if (e.timer !== undefined) clearTimeout(e.timer);
    void (e.root?.close?.(), e.frames.forEach((f) => f?.close?.()));
  };
  const clearDecoded = () => (decoded.forEach(closeEntry), decoded.clear());
  const pruneDecoded = () => {
    for (const [id, e] of decoded) if (!graphics.get(id)) void (closeEntry(e), decoded.delete(id));
  };
  const syncAnim = (img: KittyImageRecord, entry: DecodedEntry) => {
    if (entry.timer !== undefined) void (clearTimeout(entry.timer), (entry.timer = undefined));
    if (disposed || 1 + entry.frames.length <= 1 || img.animState === 1) return;
    const delayFor = (idx: number) => Math.max(16, idx === 0 ? (img.rootDelayMs ?? 100) : (img.frames[idx - 1]?.delayMs ?? 100));
    const step = () => {
      entry.timer = undefined;
      if (disposed || decoded.get(img.id) !== entry || 1 + entry.frames.length <= 1 || img.animState === 1) return;
      entry.frameIdx = (entry.frameIdx + 1) % (1 + entry.frames.length);
      if (drawnRects.some((rect) => rect.imageId === img.id)) queuePaint();
      entry.timer = setTimeout(step, delayFor(entry.frameIdx));
    };
    entry.timer = setTimeout(step, delayFor(entry.frameIdx));
  };
  const decodeRecord = (img: KittyImageRecord) => {
    // Placements and appended frames share a record. A new transmission under
    // the same ID replaces it, so an old decode cannot block the new pixels.
    if (decoding.has(img)) return;
    pruneDecoded();
    if (decoded.get(img.id)?.sig === kittyImageSignature(img)) return;
    decoding.add(img);
    void (async () => {
      const root = await decodeKittyBitmap(img.format, img.compression, img.width, img.height, img.data);
      if (disposed || graphics.get(img.id) !== img) return root?.close?.();
      const frames: ImageBitmap[] = [];
      for (const f of img.frames) {
        const bmp = await decodeKittyBitmap(f.format, f.compression, f.width, f.height, f.data);
        if (disposed || graphics.get(img.id) !== img) return void (root?.close?.(), bmp?.close?.(), frames.forEach((p) => p.close?.()));
        if (bmp) frames.push(bmp);
      }
      const prev = decoded.get(img.id);
      if (prev) closeEntry(prev);
      const entry: DecodedEntry = { sig: kittyImageSignature(img), root, frames, frameIdx: 0 };
      decoded.set(img.id, entry);
      decoding.delete(img);
      if (frames.length > 0 && img.animState !== 1) syncAnim(img, entry);
      schedulePaint();
    })();
  };
  const clearPlacements = (match?: (p: DirectPlacement) => boolean) => {
    for (let i = directPlacements.length - 1; i >= 0; i--) if (!match || match(directPlacements[i])) void (directPlacements[i].marker.dispose(), directPlacements.splice(i, 1));
  };
  const placeDirect = (img: KittyImageRecord, req: KittyPlaceRequest): string | undefined => {
    if (req.unicode) return undefined;
    const cols = Math.max(1, req.cols ?? (img.width > 0 ? Math.ceil(img.width / KITTY_CELL_PX_W) : 10));
    const rows = Math.max(1, req.rows ?? (img.height > 0 ? Math.ceil(img.height / KITTY_CELL_PX_H) : 5));
    if (req.placementId > 0) clearPlacements((p) => p.imageId === req.imageId && p.placementId === req.placementId);
    const [startCol, marker] = [view.cursorColumn(), view.anchorRow()];
    if (!marker && !view.moveWithoutAnchor) return undefined;
    if (marker) directPlacements.push({ imageId: req.imageId, placementId: req.placementId, marker, col: startCol, cols, rows, z: req.z });
    while (directPlacements.length > MAX_DIRECT_PLACEMENTS) directPlacements.shift()?.marker.dispose();
    return req.noCursorMove ? undefined : `${rows > 1 ? '\n'.repeat(rows - 1) : ''}\x1b[${Math.min(view.cols, startCol + cols + 1)}G`;
  };
  const updateCursor = () => {
    if (!screenEl) return;
    const clickable = !!opts.onExpandImage && !!hoveredHit && !overExpandBtn && (isNormalKittyShell(view.shellState()) || modHeld);
    void (screenEl.classList.toggle('term-kitty-clickable', clickable), pointerEl?.classList.toggle('term-kitty-clickable', clickable));
  };
  const hideHover = () => ((hoveredHit = null), expandBtn && (expandBtn.hidden = true), updateCursor());
  const positionExpandButton = (imageId: number, placementId: number) => {
    if (!expandBtn || !opts.onExpandImage || !screenEl) return;
    const geom = view.cellGeometry(screenEl);
    const bounds = geom ? kittyPlacementBounds(drawnRects, imageId, placementId) : undefined;
    if (!geom || !bounds || !graphics.get(imageId) || !decoded.get(imageId)?.root) return hideHover();
    Object.assign(expandBtn.style, { left: `${Math.round(Math.max(2, Math.min(geom.cssW - 28, bounds.x + bounds.width - 32)))}px`, top: `${Math.round(Math.max(2, Math.min(geom.cssH - 28, bounds.y + 6)))}px` });
    void ((expandBtn.title = isNormalKittyShell(view.shellState()) ? 'Expand image (Click)' : IS_MAC ? 'Expand image (⌘+Click)' : 'Expand image (Ctrl+Click)'), (expandBtn.hidden = false), updateCursor());
  };
  const hitAtClient = (clientX: number, clientY: number): DrawnKittyRect | undefined => {
    if (!screenEl || !canvas || !drawnRects.length) return undefined;
    const r = screenEl.getBoundingClientRect();
    const box = view.extraRows() && pointerEl ? pointerEl.getBoundingClientRect() : r;
    if (clientX < r.left || clientX >= r.right || clientY < box.top || clientY >= box.bottom) return undefined;
    const surf = canvas.getBoundingClientRect();
    if (!surf.width || !surf.height) return undefined;
    const hit = hitTestKittyRect(drawnRects, ((clientX - surf.left) * parseFloat(canvas.style.width)) / surf.width, ((clientY - surf.top) * parseFloat(canvas.style.height)) / surf.height + parseFloat(canvas.style.top));
    return hit && graphics.get(hit.imageId) && decoded.get(hit.imageId)?.root ? hit : undefined;
  };
  const syncHoverAt = (x: number, y: number) => {
    if (!opts.onExpandImage) return;
    const hit = hitAtClient(x, y);
    if (!hit) return hideHover();
    void ((hoveredHit = { imageId: hit.imageId, placementId: hit.placementId }), positionExpandButton(hit.imageId, hit.placementId));
  };
  const expandImage = async (imageId: number) => {
    if (!opts.onExpandImage || expanding || disposed) return;
    const [rec, root] = [graphics.get(imageId), decoded.get(imageId)?.root];
    if (!rec || !root) return;
    expanding = true;
    try {
      const blob = await encodeKittyBlob(rec, root);
      if (blob && !disposed && graphics.get(imageId) === rec) opts.onExpandImage({ imageId, blob, width: root.width, height: root.height });
    } catch {
    } finally {
      expanding = false;
    }
  };
  const unmountInteraction = () => (cleanupListeners?.(), (cleanupListeners = null), expandBtn?.remove(), (expandBtn = null));
  const mountInteraction = (screen: HTMLElement, pointer: HTMLElement) => {
    unmountInteraction();
    if (!opts.onExpandImage) return;
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'term-kitty-expand', hidden: true });
    void (btn.setAttribute('aria-label', 'Expand image'), btn.appendChild(icon('maximize', 13)), btn.addEventListener('mouseenter', () => ((overExpandBtn = true), updateCursor())));
    void (btn.addEventListener('mouseleave', () => ((overExpandBtn = false), updateCursor())), btn.addEventListener('mousedown', stop), btn.addEventListener('mouseup', stop));
    void (btn.addEventListener('click', (e) => (stop(e), hoveredHit && void expandImage(hoveredHit.imageId))), screen.appendChild(btn), (expandBtn = btn));
    let pending: { imageId: number; x: number; y: number; mod: boolean; hadSelection: boolean } | null = null;
    let swallowClick = false;
    const target = pointer ?? screen;
    const onScrollbar = (e: Event) => !!(e.target as Element | null)?.closest?.('.scrollbar');
    const onMove = (e: MouseEvent) => {
      void ((modHeld = e.metaKey || e.ctrlKey), (pointerClient = { x: e.clientX, y: e.clientY }));
      if (!btn.contains(e.target as Node))
        if (onScrollbar(e)) hideHover();
        else syncHoverAt(e.clientX, e.clientY);
    };
    const onLeave = () => ((pointerClient = null), (overExpandBtn = false), hideHover());
    const onDown = (e: MouseEvent) => {
      if (btn.contains(e.target as Node)) return void (view.capturePointer && stop(e));
      if (onScrollbar(e)) return;
      [swallowClick, modHeld] = [false, e.metaKey || e.ctrlKey];
      const hit = hitAtClient(e.clientX, e.clientY);
      if (!hit) return void (pending = null);
      if (isKittyModClick(e)) return void ((pending = { imageId: hit.imageId, x: e.clientX, y: e.clientY, mod: true, hadSelection: false }), stop(e), view.focus());
      pending = isKittyPlainPress(e, view.shellState()) ? { imageId: hit.imageId, x: e.clientX, y: e.clientY, mod: false, hadSelection: view.hasSelection() } : null;
    };
    const onUp = (e: MouseEvent) => {
      if (view.capturePointer && btn.contains(e.target as Node)) return void ((pending = null), stop(e));
      if (!pending) return;
      const p = pending;
      pending = null;
      if (p.mod) void (stop(e), (swallowClick = true));
      if (
        hitAtClient(e.clientX, e.clientY)?.imageId === p.imageId &&
        shouldExpandKittyClick({
          button: e.button,
          detail: e.detail || 1,
          metaKey: p.mod || e.metaKey,
          ctrlKey: p.mod || e.ctrlKey,
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          movedPx: Math.hypot(e.clientX - p.x, e.clientY - p.y),
          hadSelection: p.hadSelection,
          hasSelection: view.hasSelection(),
          shell: view.shellState(),
        })
      )
        void ((swallowClick = true), void expandImage(p.imageId));
    };
    const onClick = (e: MouseEvent) => {
      if (view.capturePointer && btn.contains(e.target as Node)) return void (stop(e), hoveredHit && void expandImage(hoveredHit.imageId));
      if (swallowClick && !btn.contains(e.target as Node)) void ((swallowClick = false), stop(e));
    };
    const onModKey = (e: KeyboardEvent) => {
      const next = e.metaKey || e.ctrlKey;
      if (next !== modHeld) void ((modHeld = next), updateCursor());
    };
    const onBlur = () => {
      if (modHeld) void ((modHeld = false), updateCursor());
    };
    const bindings: Array<[EventTarget, string, EventListener, boolean | undefined]> = [
      [target, 'mousemove', onMove as EventListener, view.capturePointer],
      [target, 'mouseleave', onLeave, undefined],
      [target, 'mousedown', onDown as EventListener, true],
      [target, 'click', onClick as EventListener, true],
      [window, 'mouseup', onUp as EventListener, true],
      [window, 'keydown', onModKey as EventListener, true],
      [window, 'keyup', onModKey as EventListener, true],
      [window, 'blur', onBlur, undefined],
    ];
    void (bindings.forEach(([el, ev, fn, cap]) => el.addEventListener(ev, fn, cap)), (cleanupListeners = () => bindings.forEach(([el, ev, fn, cap]) => el.removeEventListener(ev, fn, cap))));
  };
  const collectPlacements = (top: number, extra: number) => {
    const rects: CoalescedRect[] = [];
    const active = new Map<string, CoalescedRect>();
    let mutated = false;
    for (let y = -extra; y < view.rows + extra; y++) {
      const line = top + y;
      const { mutated: m, map } = line >= 0 ? view.placeholders(line) : { mutated: false, map: undefined };
      if (m) mutated = true;
      const nextActive = new Map<string, CoalescedRect>();
      if (map) {
        let span: CoalescedRect | null = null;
        const spans: CoalescedRect[] = [];
        for (let x = 0; x < view.cols; x++) {
          const ph = map.get(x);
          if (ph)
            if (span && span.imageId === ph.imageId && span.placementId === ph.placementId && span.srcRow === ph.row && span.x + span.cols === x && span.srcCol + span.cols === ph.col) span.cols++;
            else spans.push((span = { imageId: ph.imageId, placementId: ph.placementId, x, y, cols: 1, rows: 1, srcCol: ph.col, srcRow: ph.row, z: 0 }));
          else span = null;
        }
        for (const s of spans) {
          const key = `${s.imageId}:${s.placementId}:${s.x}:${s.cols}:${s.srcCol}`;
          const above = active.get(key);
          if (above && above.y + above.rows === y && above.srcRow + above.rows === s.srcRow) void (above.rows++, nextActive.set(key, above));
          else void (rects.push(s), nextActive.set(key, s));
        }
      }
      void (active.clear(), nextActive.forEach((v, k) => active.set(k, v)));
    }
    if (directPlacements.length && view.shellState().bufferType === 'normal')
      for (let i = directPlacements.length - 1; i >= 0; i--) {
        const p = directPlacements[i];
        if (p.marker.isDisposed || p.marker.line < 0) {
          void (p.marker.dispose(), directPlacements.splice(i, 1));
          continue;
        }
        const yRel = p.marker.line - top;
        if (yRel + p.rows <= -extra || yRel >= view.rows + extra) continue;
        const [y0, y1] = [Math.max(-extra, yRel), Math.min(view.rows + extra, yRel + p.rows)];
        rects.push({ imageId: p.imageId, placementId: p.placementId, x: p.col, y: y0, cols: p.cols, rows: y1 - y0, srcCol: 0, srcRow: y0 - yRel, z: p.z });
      }
    if (mutated) view.refresh();
    pruneDecoded();
    return graphics.size > 0 ? rects : [];
  };
  const paintOverlay = () => {
    if (disposed || !canvas || !ctx || !screenEl) return;
    if (!view.hasPlaceholder() && graphics.size === 0 && directPlacements.length === 0 && drawnRects.length === 0) {
      if (canvas.width || canvas.height) canvas.width = canvas.height = 0;
      if (underlay?.width) underlay.width = underlay.height = 0;
      return;
    }
    const geom = view.cellGeometry(screenEl);
    if (!geom) return;
    const [extra, top] = [view.extraRows(), view.viewportTop()];
    if (!layout || layout.top !== top || layout.extra !== extra || layout.rows !== view.rows || layout.cols !== view.cols) {
      layout = { top, extra, rows: view.rows, cols: view.cols, rects: collectPlacements(top, extra) };
    }
    const visible = layout.rects;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const pad = extra * geom.cellH;
    const cssH = geom.cssH + 2 * pad;
    const [devW, devH] = [Math.max(1, Math.round(geom.cssW * dpr)), Math.max(1, Math.round(cssH * dpr))];
    const sizeLayer = (el: HTMLCanvasElement) => {
      if (el.width !== devW || el.height !== devH) void (Object.assign(el, { width: devW, height: devH }), Object.assign(el.style, { width: `${geom.cssW}px`, height: `${cssH}px` }));
    };
    void (sizeLayer(canvas), (canvas.style.top = `${-pad}px`), ctx.setTransform(dpr, 0, 0, dpr, 0, pad * dpr), ctx.clearRect(0, -pad, geom.cssW, cssH));
    let behind: CanvasRenderingContext2D | null = null;
    if (underlay && (underlay.width || visible.some((r) => r.z < 0))) void (sizeLayer(underlay), (behind = underlay.getContext('2d')), behind?.setTransform(dpr, 0, 0, dpr, 0, pad * dpr), behind?.clearRect(0, -pad, geom.cssW, cssH));
    drawnRects = [];
    if (visible.length) {
      const obs = new Map<number, { cols: number; rows: number }>();
      for (const r of visible) {
        const [mc, mr, prev] = [r.srcCol + r.cols, r.srcRow + r.rows, obs.get(r.imageId)];
        if (!prev) obs.set(r.imageId, { cols: mc, rows: mr });
        else void ((prev.cols = Math.max(prev.cols, mc)), (prev.rows = Math.max(prev.rows, mr)));
      }
      for (const r of visible.some((x) => x.z !== 0) ? [...visible].sort((a, b) => a.z - b.z) : visible) {
        const rec = graphics.get(r.imageId);
        if (!rec) continue;
        const entry = decoded.get(r.imageId);
        if (!entry) {
          decodeRecord(rec);
          continue;
        }
        const bmp = entry.frameIdx === 0 || !entry.frames.length ? entry.root : (entry.frames[entry.frameIdx - 1] ?? entry.root);
        if (!bmp || !entry.root) continue;
        const o = obs.get(r.imageId);
        const totalCols = Math.max(o?.cols ?? r.cols, rec.cols ?? Math.ceil(bmp.width / KITTY_CELL_PX_W));
        const totalRows = Math.max(o?.rows ?? r.rows, rec.rows ?? Math.ceil(bmp.height / KITTY_CELL_PX_H));
        const [sx, sy, sw, sh] = [(r.srcCol / totalCols) * bmp.width, (r.srcRow / totalRows) * bmp.height, (r.cols / totalCols) * bmp.width, (r.rows / totalRows) * bmp.height];
        const [dx, dy, dw, dh] = [r.x * geom.cellW, r.y * geom.cellH, r.cols * geom.cellW, r.rows * geom.cellH];
        if (sw > 0 && sh > 0 && dw > 0 && dh > 0) void ((r.z < 0 && behind ? behind : ctx).drawImage(bmp, sx, sy, sw, sh, dx, dy, dw, dh), drawnRects.push({ imageId: r.imageId, placementId: r.placementId, dx, dy, dw, dh, z: r.z }));
      }
    }
    if (!opts.onExpandImage || !drawnRects.length) hideHover();
    else if (overExpandBtn && hoveredHit) positionExpandButton(hoveredHit.imageId, hoveredHit.placementId);
    else if (pointerClient) syncHoverAt(pointerClient.x, pointerClient.y);
    else if (hoveredHit) hideHover();
  };
  return {
    graphics,
    mount(screen: HTMLElement, pointer: HTMLElement, backgroundLayer?: HTMLCanvasElement) {
      void (unmountInteraction(), ([screenEl, pointerEl, underlay] = [screen, pointer, backgroundLayer]), canvas?.remove());
      const c = Object.assign(document.createElement('canvas'), { className: 'term-kitty-layer' });
      void (c.setAttribute('aria-hidden', 'true'), screen.appendChild(c), ([canvas, ctx] = [c, c.getContext('2d')]), mountInteraction(screen, pointer), schedulePaint());
    },
    handleApcBody(body: string): string | undefined {
      const { effect } = graphics.processApc(body);
      let cursorMove: string | undefined;
      if (effect.type === 'image' || effect.type === 'place') {
        decodeRecord(effect.image);
        if (effect.display) cursorMove = placeDirect(effect.image, effect.display);
        schedulePaint();
      } else if (effect.type === 'animate') void (decodeRecord(effect.image), schedulePaint());
      else if (effect.type === 'delete') {
        if (effect.selector.toLowerCase() === 'a') {
          clearPlacements();
          if (effect.free) clearDecoded();
        } else if (effect.imageId !== undefined) clearPlacements((p) => p.imageId === effect.imageId && (!effect.placementId || p.placementId === effect.placementId));
        void (pruneDecoded(), schedulePaint());
      }
      return cursorMove;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      void ((rafId = 0), unmountInteraction(), (hoveredHit = pointerClient = null), screenEl?.classList.remove('term-kitty-clickable'), pointerEl?.classList.remove('term-kitty-clickable'), clearPlacements(), clearDecoded());
      void ((drawnRects = []), canvas?.remove(), (canvas = ctx = screenEl = pointerEl = null));
    },
    paintNow: () => (rafId && cancelAnimationFrame(rafId), (rafId = 0), (layout = undefined), paintOverlay()),
    schedulePaint,
    clearPlacements,
    clearDecoded,
    restorePlacement: (placement: Omit<DirectPlacement, 'marker'>, marker: KittyRowAnchor) => void directPlacements.push({ ...placement, marker }),
    expandAtClient(x: number, y: number): boolean {
      if (!opts.onExpandImage || expanding || !pointerEl) return false;
      const clip = pointerEl.getBoundingClientRect();
      if (x < clip.left || x >= clip.right || y < clip.top || y >= clip.bottom) return false;
      const hit = hitAtClient(x, y);
      return hit ? (void expandImage(hit.imageId), true) : false;
    },
    needsPaint: () => view.hasPlaceholder() || graphics.size > 0 || directPlacements.length > 0 || drawnRects.length > 0,
  };
}
