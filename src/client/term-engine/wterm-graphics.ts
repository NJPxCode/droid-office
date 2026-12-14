import { KITTY_PLACEHOLDER_CHAR } from '../../shared/kitty';
import { createKittyOverlay, type KittyTerminalOptions } from '../term-kitty-overlay';
import type { WTermAdapter } from './wterm';
import { graphicsAnchors, placeholderCells } from './wterm-graphics-cells';
export function attachWtermGraphics(adapter: WTermAdapter, images: KittyTerminalOptions = {}) {
  let expand: ((x: number, y: number) => boolean) | undefined;
  adapter.onOpen((term, signal) => {
    const core = adapter.core!,
      root = term.element,
      grid = root.querySelector<HTMLElement>('.term-grid')!;
    const screen = document.createElement('div');
    void ((screen.className = 'wterm-kitty-screen'), (screen.hidden = true), (root.style.isolation = 'isolate'), (screen.style.cssText = 'position:absolute;pointer-events:none;'), root.append(screen));
    const behind = document.createElement('canvas');
    void ((behind.width = behind.height = 0), (behind.style.cssText = 'position:absolute;left:0;top:0;z-index:-1;pointer-events:none'), behind.setAttribute('aria-hidden', 'true'), screen.append(behind));
    const anchors = graphicsAnchors(core, adapter.parser);
    const priorResize = term.onResize;
    const resized = (cols: number, rows: number) => void (anchors.resized(), priorResize?.(cols, rows));
    term.onResize = resized;
    let virtual = false,
      top = 0,
      rows = 0;
    const overlay = createKittyOverlay(
      {
        capturePointer: true,
        moveWithoutAnchor: true,
        get cols() {
          return core.getCols();
        },
        get rows() {
          return rows;
        },
        cursorColumn: () => core.getCursor().col,
        anchorRow: anchors.anchor,
        viewportTop: () => top,
        placeholders: (line) => (virtual ? placeholderCells(core, line) : { mutated: false }),
        cellGeometry: () => {
          const style = getComputedStyle(root);
          const cellW = parseFloat(style.getPropertyValue('--term-cell-width')),
            cellH = parseFloat(style.getPropertyValue('--term-row-height'));
          if (!(cellW > 0 && cellH > 0)) return null;
          const total = core.getScrollbackCount() + core.getRows();
          top = Math.max(0, Math.min(total - 1, Math.floor((root.scrollTop - grid.offsetTop) / cellH)));
          rows = Math.max(0, Math.min(total - top, Math.ceil(root.clientHeight / cellH) + 1, Math.floor(grid.offsetHeight / cellH) - top));
          const cssW = Math.min(grid.clientWidth, core.getCols() * cellW),
            cssH = rows * cellH;
          return Object.assign(screen.style, { left: `${grid.offsetLeft}px`, top: `${grid.offsetTop + top * cellH}px`, width: `${cssW}px`, height: `${cssH}px` }), { cellW, cellH, cssW, cssH };
        },
        extraRows: () => 0,
        refresh: () => {},
        shellState: () => ({ mouseTrackingMode: adapter.modes.mouseTrackingMode, bufferType: core.usingAltScreen() ? 'alternate' : 'normal' }),
        focus: () => term.focus(),
        hasSelection: () => !!term.getSelectionText(),
        hasPlaceholder: () => false,
      },
      images,
    );
    void (overlay.mount(screen, root, behind), (expand = overlay.expandAtClient), (screen.querySelector<HTMLCanvasElement>('.term-kitty-layer')!.style.cssText = 'position:absolute;left:0;z-index:1;pointer-events:none'));
    const button = screen.querySelector('button');
    if (button) Object.assign(button.style, { position: 'absolute', pointerEvents: 'auto', zIndex: '3' });
    const paint = () => {
      if (overlay.needsPaint()) overlay.paintNow();
    };
    const reset = () => void void (anchors.reset(), (virtual = false), (screen.hidden = true), overlay.graphics.reset(), overlay.clearPlacements(), overlay.clearDecoded(), overlay.schedulePaint());
    const hooks = [
      adapter.parser.registerApcHandler((body) => {
        if (!body.startsWith('G')) return false;
        const move = overlay.handleApcBody(body.slice(1));
        screen.hidden = overlay.graphics.size === 0;
        if (move) term.write(move);
        return true;
      }),
      adapter.onNativeParsed((s) => {
        anchors.parsed();
        if (!virtual && s.includes(KITTY_PLACEHOLDER_CHAR)) virtual = true;
      }),
      adapter.onWriteParsed(() => {
        if (overlay.needsPaint()) overlay.schedulePaint();
      }),
      adapter.onReset(reset),
      adapter.onRestoreGraphics((cp) => {
        overlay.graphics.restore(cp?.store);
        if (!cp) return;
        void (anchors.restore(cp), (virtual = Array.from(overlay.graphics.values()).some((img) => img.unicode)));
        for (const { row, ...p } of cp.placements) {
          if (!overlay.graphics.get(p.imageId)) continue;
          const anchor = anchors.restoreAnchor(row);
          if (anchor) overlay.restorePlacement(p, anchor);
        }
        void ((screen.hidden = overlay.graphics.size === 0), overlay.schedulePaint());
      }),
      adapter.parser.registerEscHandler({ final: 'c' }, () => (reset(), false)),
      adapter.onOptionChange(() => overlay.schedulePaint()),
    ];
    root.addEventListener('scroll', paint, { passive: true, signal });
    const size = new ResizeObserver(paint);
    void (size.observe(root), size.observe(grid));
    const rebuilt = new MutationObserver(paint);
    rebuilt.observe(grid, { childList: true });
    signal.addEventListener('abort', () => {
      void (size.disconnect(), rebuilt.disconnect());
      for (const h of hooks) h.dispose();
      if (term.onResize === resized) term.onResize = priorResize;
      void (overlay.dispose(), (expand = undefined), anchors.dispose(), screen.remove());
    });
  });
  return { expandAtClient: (x: number, y: number) => expand?.(x, y) ?? false };
}
