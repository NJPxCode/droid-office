import type { TerminalPosition, TrackedTerminalPosition } from '@wterm/core';
import { decodeTerminalPlaceholder, type DecodedPlaceholder, type KittyGraphicsCheckpoint } from '../../shared/kitty';
import type { OfficeGhosttyCore as GhosttyCore } from '../../shared/office-ghostty/index';
import type { VtScanner } from '../../shared/vt-scanner';
import type { KittyRowAnchor } from '../term-kitty-overlay';
const graphicsHandleLimit = 60;
export function placeholderCells(core: GhosttyCore, line: number) {
  const history = core.getScrollbackCount(),
    offset = history - line - 1;
  const cols = offset >= 0 ? core.getScrollbackLineLen(offset) : core.getCols();
  let map: Map<number, DecodedPlaceholder> | undefined, previous: DecodedPlaceholder | undefined;
  for (let col = 0; col < cols; col++) {
    const cell = offset >= 0 ? core.getScrollbackCell(offset, col) : core.getCell(line - history, col);
    if (cell.width === 0) continue;
    previous = decodeTerminalPlaceholder(cell, previous);
    if (previous) (map ??= new Map()).set(col, previous);
  }
  return { mutated: false, map };
}
export function graphicsAnchors(core: GhosttyCore, parser: VtScanner) {
  const anchors = new Map<KittyRowAnchor, TrackedTerminalPosition | null>();
  let saved: { cols: number; rows: number; history: number; positions: Map<KittyRowAnchor, TerminalPosition> } | undefined;
  let returning = false,
    region = false,
    horizontalMargins = false;
  const discardSaved = () => {
    if (saved) for (const a of saved.positions.keys()) a.dispose();
    saved = undefined;
  };
  const makeAnchor = (handle: TrackedTerminalPosition | null): KittyRowAnchor => {
    const anchor: KittyRowAnchor = {
      get line() {
        return anchors.get(anchor)?.resolve()?.row ?? -1;
      },
      get isDisposed() {
        return !anchors.has(anchor);
      },
      dispose() {
        void (saved?.positions.delete(anchor), anchors.get(anchor)?.dispose(), anchors.delete(anchor));
      },
    };
    return anchors.set(anchor, handle), anchor;
  };
  const dropLive = (start = 0) => {
    if (!anchors.size || saved) return false;
    const first = core.getScrollbackCount() + start;
    for (const a of anchors.keys()) if (a.line < 0 || a.line >= first) a.dispose();
    return false;
  };
  const hooks = [
    ...['L', 'M'].map((final) => parser.registerCsiHandler({ final }, () => anchors.size > 0 && !saved && dropLive(core.getCursor().row))),
    ...['S', 'T'].map((final) => parser.registerCsiHandler({ final }, () => dropLive())),
    parser.registerEscHandler({ final: 'M' }, () => anchors.size > 0 && !saved && core.getCursor().row === 0 && dropLive()),
    ...['', '?'].map((prefix) =>
      parser.registerCsiHandler({ prefix, final: 'J' }, ([mode]) => {
        if (anchors.size && !saved) {
          const history = core.getScrollbackCount(),
            cursor = core.getCursor();
          const firstErased = cursor.row + (cursor.col === core.getCols() - 1 ? 0 : 1);
          for (const a of anchors.keys()) {
            const row = a.line - history;
            if (row >= 0 && (mode === 2 || (mode === 0 && row >= firstErased) || (mode === 1 && row < cursor.row))) a.dispose();
          }
        }
        return false;
      }),
    ),
    parser.registerCsiHandler({ final: 'r' }, ([top, bottom]) => ((region = (top || 1) !== 1 || (bottom || core.getRows()) !== core.getRows()), region && dropLive())),
    parser.registerCsiHandler({ prefix: '?', final: 'r' }, (params) => {
      if (params.some((p) => p === 3 || p === 47 || p === 1047 || p === 1049)) discardSaved();
      return false;
    }),
    ...['h', 'l'].map((final) =>
      parser.registerCsiHandler({ prefix: '?', final }, (params) => {
        if (params.includes(3)) discardSaved();
        const switches = params.some((p) => p === 47 || p === 1047 || p === 1049);
        if (switches && final === 'h' && !core.usingAltScreen() && anchors.size && !saved && !params.includes(3)) {
          void ((saved = { cols: core.getCols(), rows: core.getRows(), history: core.getScrollbackCount(), positions: new Map() }), (returning = false));
          for (const [a, handle] of anchors) {
            const pos = handle?.resolve();
            if (!pos) a.dispose();
            else void (saved.positions.set(a, pos), handle?.dispose(), anchors.set(a, null));
          }
        }
        if (switches && final === 'l' && core.usingAltScreen()) returning = true;
        if (params.includes(69) && horizontalMargins !== (final === 'h')) void ((horizontalMargins = final === 'h'), dropLive());
        return false;
      }),
    ),
  ];
  return {
    resized: discardSaved,
    restore(checkpoint: KittyGraphicsCheckpoint) {
      void ((region = !!checkpoint.region), (horizontalMargins = !!checkpoint.horizontalMargins));
      if (core.usingAltScreen() && checkpoint.normalHistory !== undefined && checkpoint.placements.length)
        void ((saved = { cols: core.getCols(), rows: core.getRows(), history: checkpoint.normalHistory, positions: new Map() }), (returning = false));
    },
    restoreAnchor(row: number) {
      if (anchors.size >= graphicsHandleLimit || !Number.isInteger(row) || row < 0) return;
      const position = { row, col: 0 };
      if (saved) {
        if (row >= saved.history + saved.rows) return;
        const anchor = makeAnchor(null);
        return saved.positions.set(anchor, position), anchor;
      }
      if (core.usingAltScreen()) return;
      const pin = core.trackPosition(position);
      return pin ? makeAnchor(pin) : undefined;
    },
    parsed() {
      if (!saved || core.usingAltScreen()) return;
      if (!returning || saved.cols !== core.getCols() || saved.rows !== core.getRows() || saved.history !== core.getScrollbackCount()) return discardSaved();
      for (const [a, pos] of saved.positions) {
        if ((region || horizontalMargins) && pos.row >= saved.history) {
          a.dispose();
          continue;
        }
        const handle = core.trackPosition(pos);
        if (handle) anchors.set(a, handle);
        else a.dispose();
      }
      saved = undefined;
    },
    anchor(): KittyRowAnchor | undefined {
      if (region || horizontalMargins || core.usingAltScreen()) return;
      const position = { row: core.getScrollbackCount() + core.getCursor().row, col: 0 };
      let handle = anchors.size < graphicsHandleLimit ? core.trackPosition(position) : null;
      if (!handle) {
        for (const a of anchors.keys()) if (a.line < 0) a.dispose();
        if (anchors.size >= graphicsHandleLimit) return;
        handle = core.trackPosition(position);
      }
      return handle ? makeAnchor(handle) : undefined;
    },
    reset() {
      void ((region = horizontalMargins = false), (saved = undefined));
      for (const a of anchors.keys()) a.dispose();
    },
    dispose() {
      this.reset();
      for (const hook of hooks) hook.dispose();
    },
  };
}
