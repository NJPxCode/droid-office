import type * as W from '@wterm/core';
import * as A from './abi.js';
export type OfficeGhosttyScreen = 'active' | 'normal' | 'alternate';
export type RestoreExpectedSize = { cols: number; rows: number };
export type OfficeGhosttyOptions = { scrollbackLines?: number; maxContinuationBytes?: number; cellWidthPx?: number; cellHeightPx?: number };
const MAX_U32 = 0xffffffff;
const SCRATCH = 2048;
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { ignoreBOM: true });
const fatalDec = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const CANCEL_TO_PRIMARY = enc.encode('\x18\x1b\\\x18\x1b[?47l');
const pageHeadroom = (cols: number) => Math.min(8192, Math.ceil(50000 / Math.max(1, cols)) + 128);
const clampGrid = (n: number) => Math.max(1, Math.min(0xffff, Math.trunc(n)));
const assertSb = (n: number) => {
  if (!Number.isInteger(n) || n < 0 || n > MAX_U32) throw new RangeError(`Invalid scrollback line count: ${n}`);
};
const assertTheme = (c: W.TerminalThemeColors) => {
  if (c.palette.length !== 16 || [c.foreground, c.background, c.cursor, ...c.palette].some((v) => !Number.isInteger(v) || v < 0 || v > 0xffffff))
    throw new RangeError('Theme colors must be 24-bit RGB values with exactly 16 palette entries');
};
function decodeCodepoints(cp: Uint32Array): string {
  if (cp.length <= 64) return String.fromCodePoint(...cp);
  let out = '';
  for (let i = 0; i < cp.length; i += 64) out += String.fromCodePoint(...cp.subarray(i, Math.min(cp.length, i + 64)));
  return out;
}
type TrackedSlot = { handle: number; altScreen: boolean; dead: boolean };
type IoState = { res: string[]; bell: number; title: boolean; pwd: boolean; clip: string | null; shell: W.ShellIntegrationState; shellDirty: boolean; syncGen: number; suppressSync: boolean; sawReset: boolean };
type VpState = {
  stale: boolean;
  fullDirty: boolean;
  cursor: W.CursorState;
  ids: number[];
  dirty: boolean[];
  meta: (W.TerminalRowMetadata | null)[];
  cells: (A.OfficeCellData[] | null)[];
  idMap: Map<string, number>;
  byId: Map<number, A.OfficeCellData[]>;
  nextId: number;
};
const freshIo = (title = false, pwd = false): IoState => ({ res: [], bell: 0, title, pwd, clip: null, shell: { phase: 'unknown', exitCode: null }, shellDirty: false, syncGen: 0, suppressSync: false, sawReset: false });
export class OfficeGhosttyCore implements W.TerminalCore {
  private readonly _ex: A.GhosttyWasmExports;
  private readonly _cbPairs: [number, number][];
  private readonly _scratch: number;
  private readonly _h: { render: number; iter: number; cells: number; keyEnc: number; keyEv: number };
  private _term = 0;
  private _cols = 0;
  private _rows = 0;
  private _sbLines: number;
  private readonly _maxCont: number;
  private readonly _cellW: number;
  private readonly _cellH: number;
  private _disposed = false;
  private _theme: W.TerminalThemeColors | null = null;
  private readonly _pal = new Uint32Array(256);
  private readonly _palOv = new Uint8Array(256);
  private _palStale = true;
  private _io: IoState = freshIo();
  private _vp: VpState = { stale: true, fullDirty: false, cursor: { row: 0, col: 0, visible: true, shape: 'block', blinking: false }, ids: [], dirty: [], meta: [], cells: [], idMap: new Map(), byId: new Map(), nextId: 1 };
  private _sb = { off: -1, row: null as A.OfficeCellData[] | null, anchor: 0, anchorY: 0, physDisc: 0, bias: 0, logDisc: 0 };
  private _posOwner: object = {};
  private _slots = new Set<TrackedSlot>();
  private _clone = { h: 0, rows: 0, cols: 0, sb: 0, key: '', row: null as A.OfficeCellData[] | null };
  private _onUpdate: (() => void) | null = null;
  constructor(module: WebAssembly.Module, opts: OfficeGhosttyOptions = {}) {
    if (opts.scrollbackLines !== undefined) assertSb(opts.scrollbackLines);
    void ((this._sbLines = opts.scrollbackLines ?? 1000), (this._maxCont = opts.maxContinuationBytes ?? 1024 * 1024), (this._cellW = opts.cellWidthPx ?? 8), (this._cellH = opts.cellHeightPx ?? 16));
    const ex = new WebAssembly.Instance(module).exports as A.GhosttyWasmExports;
    void (A.assertAbi(ex), (this._ex = ex), (this._scratch = this._alloc(SCRATCH)));
    this._h = {
      render: this._newHandle((o) => ex.ghostty_render_state_new(0, o), 'render_state_new'),
      iter: this._newHandle((o) => ex.ghostty_render_state_row_iterator_new(0, o), 'row_iterator_new'),
      cells: this._newHandle((o) => ex.ghostty_render_state_row_cells_new(0, o), 'row_cells_new'),
      keyEnc: this._newHandle((o) => ex.ghostty_key_encoder_new(0, o), 'key_encoder_new'),
      keyEv: this._newHandle((o) => ex.ghostty_key_event_new(0, o), 'key_event_new'),
    };
    void (ex.ghostty_key_event_set_action(this._h.keyEv, A.KEY.PRESS), ex.ghostty_key_event_set_key(this._h.keyEv, A.KEY.ESCAPE), ex.ghostty_key_event_set_mods(this._h.keyEv, A.KEY.MOD_ALT));
    this._cbPairs = this._installCallbacks();
  }
  private _live = () => !this._disposed && this._term !== 0;
  private _memoryView?: DataView;
  private _view(): DataView {
    // WASM growth replaces the buffer, including during a callback or a long grapheme read.
    const buffer = this._ex.memory.buffer;
    if (this._memoryView?.buffer !== buffer) this._memoryView = new DataView(buffer);
    return this._memoryView;
  }
  getCols = (): number => this._cols;
  getRows = (): number => this._rows;
  isDirtyRow = (row: number): boolean => this.isRowContentDirty(row);
  cursorKeysApp = (): boolean => this.getMode(A.DEC.CURSOR_KEYS);
  bracketedPaste = (): boolean => this.getMode(A.DEC.PASTE);
  usingAltScreen = (): boolean => this._live() && this._readNum(this._term, A.DATA.SCREEN, 'i32') === A.SCREEN.ALT;
  mouseTracking = (): 0 | 1000 | 1002 | 1003 => (!this._live() ? 0 : this.getMode(A.DEC.MOUSE_ANY) ? 1003 : this.getMode(A.DEC.MOUSE_BUTTON) ? 1002 : this.getMode(A.DEC.MOUSE_NORMAL) ? 1000 : 0);
  mouseSgr = (): boolean => this.getMode(A.DEC.MOUSE_SGR);
  mouseEncoding = (): W.MouseEncoding | null =>
    !this._live() ? null : this.getMode(A.DEC.MOUSE_PIXELS) ? 'sgr-pixels' : this.getMode(A.DEC.MOUSE_SGR) ? 'sgr' : this.getMode(A.DEC.MOUSE_URXVT) ? 'urxvt' : this.getMode(A.DEC.MOUSE_UTF8) ? 'utf8' : 'x10';
  focusEvents = (): boolean => this.getMode(A.DEC.FOCUS);
  synchronizedOutput = (): boolean => this.getMode(A.DEC.SYNC);
  synchronizedOutputGeneration = (): number => (this._live() ? this._io.syncGen : 0);
  kittyKeyboardFlags = (): number => (this._live() && this._ex.ghostty_terminal_get(this._term, A.DATA.KITTY, this._scratch) === A.OK ? this._view().getUint8(this._scratch) : 0);
  getTitle = (): string | null => (!this._live() || !this._io.title ? null : ((this._io.title = false), this._readStr(this._term, A.DATA.TITLE)));
  getWorkingDirectory = (): string | null => (!this._live() || !this._io.pwd ? null : ((this._io.pwd = false), this._readStr(this._term, A.DATA.PWD)));
  getBellCount = (): number => {
    if (!this._live()) return 0;
    const n = this._io.bell;
    return (this._io.bell = 0), n;
  };
  getClipboardWrite = (): string | null => {
    if (!this._live() || this._io.clip === null) return null;
    const s = this._io.clip;
    return (this._io.clip = null), s;
  };
  getShellIntegrationState = (): W.ShellIntegrationState | null => (!this._live() || !this._io.shellDirty ? null : ((this._io.shellDirty = false), { ...this._io.shell }));
  getResponse = (): string | null => (this._disposed || !this._io.res.length ? null : (this._io.res.shift() ?? null));
  getScrollbackCount = (): number => (this._live() ? Math.min(this._physSb(), this._sbLines) : 0);
  getScrollbackDiscardedCount = (): number => (this._live() ? this._sb.logDisc : 0);
  getScrollbackRow = (offset: number): readonly A.OfficeCellData[] | null => (this._live() ? this._ensureSbRow(offset) : null);
  getScrollbackLineLen = (offset: number): number => (this._live() ? (this._ensureSbRow(offset)?.length ?? 0) : 0);
  getCell = (row: number, col: number): A.OfficeCellData => (!this._live() || row < 0 || row >= this._rows || col < 0 || col >= this._cols ? A.BLANK_CELL : (this._ensureViewport(), this._vp.cells[row]?.[col] ?? A.BLANK_CELL));
  getRowMetadata = (row: number): W.TerminalRowMetadata | null => (!this._live() || !Number.isInteger(row) || row < 0 || row >= this._rows ? null : (this._ensureViewport(), this._vp.meta[row] ? { ...this._vp.meta[row]! } : null));
  getRowId = (row: number): number | null => (!this._live() || !Number.isInteger(row) || row < 0 || row >= this._rows ? null : (this._ensureViewport(), this._vp.ids[row] ?? null));
  isRowContentDirty = (row: number): boolean => (!this._live() || row < 0 || row >= this._rows ? false : (this._ensureViewport(), this._vp.dirty[row] ?? false));
  getCursor = (): W.CursorState => (!this._live() ? { row: 0, col: 0, visible: false, shape: 'block', blinking: false } : (this._ensureViewport(), { ...this._vp.cursor }));
  getScrollbackCell = (offset: number, col: number): A.OfficeCellData => {
    const row = this._live() ? this._ensureSbRow(offset) : null;
    return row && col >= 0 && col < row.length ? row[col] : A.BLANK_CELL;
  };
  // Text search needs graphemes and spacing, not style, palette or link data.
  getScrollbackText(offset: number, screen: OfficeGhosttyScreen = 'active'): string {
    if (!this._live() || !Number.isInteger(offset) || offset < 0) return '';
    const resolved = screen === 'active' ? 'active' : this._resolveScreen(screen);
    if (resolved === 'none') return '';
    const phys = resolved === 'active' ? this._physSb() : this._clone.sb;
    if (offset >= Math.min(phys, this._sbLines)) return '';
    const cols = resolved === 'active' ? this._cols : this._clone.cols;
    const term = resolved === 'active' ? this._term : resolved;
    const ref = this._scratch + 32;
    const cell = this._scratch + 48;
    this._writePoint(this._scratch, A.PT.HISTORY, 0, phys - 1 - offset);
    if (this._ex.ghostty_terminal_grid_ref(term, this._scratch, ref) !== A.OK) return ' '.repeat(cols);
    let text = '';
    for (let col = 0; col < cols; col++) {
      this._view().setUint16(ref + 4, col, true);
      if (this._ex.ghostty_grid_ref_cell(ref, cell) !== A.OK) {
        text += ' ';
        continue;
      }
      const raw = A.decodeRawCell(this._view(), cell);
      if (raw.wide === A.CELL.SPACER_TAIL || raw.wide === A.CELL.SPACER_HEAD) continue;
      const cluster = raw.contentTag === A.CELL.GRAPHEME && this._readRefGrapheme(ref);
      text += cluster || String.fromCodePoint(raw.codepoint || 32);
    }
    return text;
  }
  getScrollbackRowMetadata = (offset: number): W.TerminalRowMetadata | null => {
    if (!this._live() || !Number.isInteger(offset) || offset < 0) return null;
    const phys = this._physSb();
    return offset < Math.min(phys, this._sbLines) ? this._readRowMetaAt(this._term, A.PT.HISTORY, phys - 1 - offset) : null;
  };
  writeString = (str: string, afterChunk?: () => void): void => {
    if (!this._live()) return;
    if (str.length) this._writeBytes(enc.encode(str));
    afterChunk?.();
  };
  writeRaw = (data: Uint8Array, afterChunk?: () => void): void => {
    if (!this._live()) return;
    if (data.byteLength) this._writeBytes(data);
    afterChunk?.();
  };
  clearDirty = (): void => {
    if (!this._live()) return;
    void (this._ensureViewport(), this._ex.ghostty_render_state_clean(this._h.render), (this._vp.fullDirty = false), this._vp.dirty.fill(false));
  };
  getGraphicsState = (): W.TerminalGraphicsState | null => null;
  getGraphicsImage = (_id: number, _v: number): W.TerminalImageData | null => null;
  getResourceState = (): W.TerminalResourceState => ({});
  getUnhandledSequences = (): W.UnhandledSequence[] => [];
  setUpdateListener = (listener: (() => void) | null): void => void (this._onUpdate = listener);
  init(cols: number, rows: number): void {
    if (this._disposed) return;
    const c = clampGrid(cols);
    const r = clampGrid(rows);
    this._swapTerminal(
      this._newHandle((o) => this._ex.ghostty_terminal_new(0, o, c, r), 'terminal_new'),
      true,
    );
  }
  resize(cols: number, rows: number): void {
    if (!this._live()) return;
    const c = clampGrid(cols);
    const r = clampGrid(rows);
    if (c === this._cols && r === this._rows) return;
    const prevCols = this._cols;
    const prevRows = this._rows;
    const wasSync = this.getMode(A.DEC.SYNC);
    const rc = this._ex.ghostty_terminal_resize(this._term, c, r, this._cellW, this._cellH);
    if (rc !== A.OK) throw new Error(`OfficeGhosttyCore: resize failed (${rc})`);
    if (wasSync && !this.getMode(A.DEC.SYNC)) {
      this._io.suppressSync = true;
      try {
        this._setMode(A.DEC.SYNC, true);
      } finally {
        this._io.suppressSync = false;
      }
    }
    void ((this._cols = this._readNum(this._term, A.DATA.COLS, 'u16')), (this._rows = this._readNum(this._term, A.DATA.ROWS, 'u16')), this._applySbLimit(this._term, this._sbLines, this._cols), (this._vp.fullDirty = true));
    this._vp.byId.clear();
    if (this._cols === prevCols && this._rows < prevRows) this._updateDiscarded();
    else this._reanchorWithoutDiscarding();
    void (this._pruneTracked(false), this._invalidate());
  }
  dispose(): void {
    if (this._disposed) return;
    void ((this._disposed = true), this._freeClone(), this._releaseTracked(), this._freeAnchor());
    const ex = this._ex;
    if (this._term) void (ex.ghostty_terminal_free(this._term), (this._term = 0));
    void (ex.ghostty_key_event_free(this._h.keyEv), ex.ghostty_key_encoder_free(this._h.keyEnc), ex.ghostty_render_state_row_cells_free(this._h.cells), ex.ghostty_render_state_row_iterator_free(this._h.iter));
    void (ex.ghostty_render_state_free(this._h.render), ex.ghostty_wasm_free(this._scratch, SCRATCH));
    for (const [, slot] of this._cbPairs) ex.__indirect_function_table.set(slot, null);
    void ((this._cols = this._rows = 0), this._vp.idMap.clear(), this._vp.byId.clear(), (this._io.res = []));
  }
  checkpoint(): Uint8Array {
    if (!this._live()) throw new Error('OfficeGhosttyCore: cannot checkpoint an uninitialized or disposed core');
    const rc = this._ex.ghostty_snapshot_encode_alloc(this._term, 0, this._scratch, this._scratch + 4);
    if (rc !== A.OK) throw new Error(`OfficeGhosttyCore: snapshot encode failed (${rc})`);
    const v = this._view();
    const ptr = v.getUint32(this._scratch, true);
    const len = v.getUint32(this._scratch + 4, true);
    try {
      return new Uint8Array(this._ex.memory.buffer, ptr, len).slice();
    } finally {
      this._ex.ghostty_free(0, ptr, len);
    }
  }
  restore(bytes: Uint8Array, expected?: RestoreExpectedSize): void {
    if (this._disposed) throw new Error('OfficeGhosttyCore: cannot restore a disposed core');
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error('OfficeGhosttyCore: snapshot bytes must be a non-empty Uint8Array');
    const newTerm = this._decodeSnapshot(bytes, true);
    if (expected) {
      const dc = this._readNum(newTerm, A.DATA.COLS, 'u16');
      const dr = this._readNum(newTerm, A.DATA.ROWS, 'u16');
      if (dc !== expected.cols || dr !== expected.rows) {
        this._ex.ghostty_terminal_free(newTerm);
        throw new Error(`OfficeGhosttyCore: snapshot dimensions ${dc}x${dr} do not match expected ${expected.cols}x${expected.rows}`);
      }
    }
    this._swapTerminal(newTerm, false);
  }
  setThemeColors(colors: W.TerminalThemeColors, options?: W.ThemeColorsOptions): void {
    assertTheme(colors);
    if (this._disposed) return;
    const prevDark = this._term ? this._bgDark() : null;
    this._theme = { ...colors, palette: [...colors.palette] };
    if (!this._term) return;
    void (this._applyTheme(this._term, this._theme), (this._palStale = this._vp.fullDirty = true), this._vp.byId.clear(), this._invalidate());
    if (!options?.quiet && prevDark !== null && this.getMode(A.DEC.SCHEME) && this.getColorOverrides().background === undefined) {
      const nextDark = A.isDarkRgb(colors.background);
      if (nextDark !== prevDark) this._io.res.push(`\x1b[?997;${nextDark ? 1 : 2}n`);
    }
  }
  getColorOverrides(): W.TerminalColorOverrides {
    const out: W.TerminalColorOverrides = {};
    if (!this._live()) return out;
    const fg = this._colorOv(A.DATA.FG, A.DATA.FG_DEF);
    const bg = this._colorOv(A.DATA.BG, A.DATA.BG_DEF);
    const cursor = this._colorOv(A.DATA.CURSOR, A.DATA.CURSOR_DEF);
    if (fg !== undefined) out.foreground = fg;
    if (bg !== undefined) out.background = bg;
    if (cursor !== undefined) out.cursor = cursor;
    return out;
  }
  getMode(mode: number, ansi = false): boolean {
    if (!this._live()) return false;
    const v = this._view();
    void (v.setUint16(this._scratch, (mode & 0x7fff) | (ansi ? 0x8000 : 0), true), v.setUint8(this._scratch + 2, 0));
    return this._ex.ghostty_terminal_get(this._term, A.DATA.MODE, this._scratch) === A.OK && this._view().getUint8(this._scratch + 2) !== 0;
  }
  modifyOtherKeys(): 0 | 2 {
    if (!this._live()) return 0;
    void (this._view().setUint8(this._scratch, 0), this._ex.ghostty_key_encoder_set_from_terminal(this._h.keyEnc, this._term), this._ex.ghostty_key_encoder_set(this._h.keyEnc, A.KEY.ENC_KITTY, this._scratch));
    if (this._ex.ghostty_key_encoder_encode(this._h.keyEnc, this._h.keyEv, this._scratch + 8, 32, this._scratch + 40) !== A.OK) return 0;
    const n = this._view().getUint32(this._scratch + 40, true);
    if (n < 5) return 0;
    const u8 = new Uint8Array(this._ex.memory.buffer, this._scratch + 8, n);
    return u8[0] === 0x1b && u8[1] === 0x5b && u8[2] === 0x32 && u8[3] === 0x37 && u8[4] === 0x3b ? 2 : 0;
  }
  setScrollbackLines(lines: number): void {
    assertSb(lines);
    if (this._disposed) return;
    this._sbLines = lines;
    if (this._term) void (this._applySbLimit(this._term, lines, this._cols), this._updateDiscarded(), this._pruneTracked(false), this._invalidate());
  }
  trackPosition(pos: W.TerminalPosition): W.TrackedTerminalPosition | null {
    if (!this._live() || this._slots.size >= 64 || !Number.isInteger(pos.row) || pos.row < 0 || pos.row > MAX_U32 || !Number.isInteger(pos.col) || pos.col < 0 || pos.col >= 0x10000) return null;
    const [, vis, hidden] = this._sbWin();
    if (pos.row >= vis + this._rows) return null;
    this._writePoint(this._scratch, A.PT.SCREEN, pos.col, pos.row + hidden);
    if (this._ex.ghostty_terminal_grid_ref_track(this._term, this._scratch, this._scratch + 32) !== A.OK) return null;
    const handle = this._view().getUint32(this._scratch + 32, true);
    if (!handle) return null;
    const owner = this._posOwner;
    const slot: TrackedSlot = { handle, altScreen: this.usingAltScreen(), dead: false };
    this._slots.add(slot);
    let disposed = false;
    return {
      resolve: () => {
        if (disposed || this._disposed || owner !== this._posOwner || slot.dead || !slot.handle) return null;
        if (this.usingAltScreen() !== slot.altScreen || !this._ex.ghostty_tracked_grid_ref_has_value(slot.handle) || this._ex.ghostty_tracked_grid_ref_point(slot.handle, A.PT.SCREEN, this._scratch) !== A.OK)
          return this._killSlot(slot), null;
        const v = this._view();
        const col = v.getUint16(this._scratch, true);
        const physRow = v.getUint32(this._scratch + 4, true);
        const row = physRow - this._sbWin()[2];
        return row < 0 ? (this._killSlot(slot), null) : { row, col };
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        if (owner === this._posOwner && this._slots.delete(slot)) this._killSlot(slot);
      },
    };
  }
  findPrompt(row: number, direction: -1 | 1): number | null {
    if (!this._live() || !Number.isInteger(row) || row < 0 || (direction !== -1 && direction !== 1)) return null;
    const [phys, vis, hidden] = this._sbWin();
    const total = phys + this._rows;
    if (vis + this._rows === 0) return null;
    const origin = row + hidden;
    if (direction === 1) {
      for (let y = origin + 1; y < total; y++) if (this._readRowSemAt(this._term, A.PT.SCREEN, y) === A.ROW.SEM_PROMPT) return y - hidden;
      return null;
    }
    for (let y = Math.min(origin - 1, total - 1); y >= hidden; y--) {
      if (this._readRowSemAt(this._term, A.PT.SCREEN, y) === A.ROW.SEM_NONE) continue;
      let s = y;
      while (s > hidden && this._readRowSemAt(this._term, A.PT.SCREEN, s) === A.ROW.SEM_CONT) s--;
      if (s < origin) return s - hidden;
      y = s;
    }
    return null;
  }
  private _resolveScreen(screen: OfficeGhosttyScreen): 'active' | 'none' | number {
    if (!this._live()) return 'none';
    const alt = this.usingAltScreen();
    return screen === 'active' || (screen === 'normal' && !alt) || (screen === 'alternate' && alt) ? 'active' : screen === 'alternate' ? 'none' : this._ensureClone() || 'none';
  }
  getScreenScrollbackCount = (s: OfficeGhosttyScreen): number => {
    const r = this._resolveScreen(s);
    return r === 'active' ? this.getScrollbackCount() : r === 'none' ? 0 : Math.min(this._clone.sb, this._sbLines);
  };
  getScreenCell = (s: OfficeGhosttyScreen, row: number, col: number): A.OfficeCellData => {
    const r = this._resolveScreen(s);
    if (r === 'active') return this.getCell(row, col);
    return r !== 'none' && row >= 0 && row < this._clone.rows && col >= 0 && col < this._clone.cols ? (this._readCloneRow(r, `a:${row}`, A.PT.ACTIVE, row, this._clone.cols)[col] ?? A.BLANK_CELL) : A.BLANK_CELL;
  };
  getScreenScrollbackCell = (s: OfficeGhosttyScreen, off: number, col: number): A.OfficeCellData => {
    const r = this._resolveScreen(s);
    if (r === 'active') return this.getScrollbackCell(off, col);
    if (r === 'none' || off < 0 || off >= Math.min(this._clone.sb, this._sbLines) || col < 0 || col >= this._clone.cols) return A.BLANK_CELL;
    const y = this._clone.sb - 1 - off;
    return this._readCloneRow(r, `h:${y}`, A.PT.HISTORY, y, this._clone.cols)[col] ?? A.BLANK_CELL;
  };
  getScreenScrollbackLineLen = (s: OfficeGhosttyScreen, off: number): number => {
    const r = this._resolveScreen(s);
    return r === 'active' ? this.getScrollbackLineLen(off) : r !== 'none' && off >= 0 && off < Math.min(this._clone.sb, this._sbLines) ? this._clone.cols : 0;
  };
  getScreenRowMetadata = (s: OfficeGhosttyScreen, row: number): W.TerminalRowMetadata | null => {
    const r = this._resolveScreen(s);
    return r === 'active' ? this.getRowMetadata(row) : r !== 'none' && Number.isInteger(row) && row >= 0 && row < this._clone.rows ? this._readRowMetaAt(r, A.PT.ACTIVE, row) : null;
  };
  getScreenScrollbackRowMetadata = (s: OfficeGhosttyScreen, off: number): W.TerminalRowMetadata | null => {
    const r = this._resolveScreen(s);
    return r === 'active' ? this.getScrollbackRowMetadata(off) : r !== 'none' && Number.isInteger(off) && off >= 0 && off < Math.min(this._clone.sb, this._sbLines) ? this._readRowMetaAt(r, A.PT.HISTORY, this._clone.sb - 1 - off) : null;
  };
  private _alloc(size: number): number {
    const ptr = this._ex.ghostty_wasm_alloc(size);
    if (!ptr) throw new Error(`OfficeGhosttyCore: WASM allocation failed (${size} bytes)`);
    return ptr;
  }
  private _withBytes<T>(bytes: Uint8Array, fn: (ptr: number) => T): T {
    const ptr = this._alloc(bytes.byteLength);
    try {
      return new Uint8Array(this._ex.memory.buffer, ptr, bytes.byteLength).set(bytes), fn(ptr);
    } finally {
      this._ex.ghostty_wasm_free(ptr, bytes.byteLength);
    }
  }
  private _newHandle(create: (outPtr: number) => number, label: string): number {
    const out = this._alloc(4);
    try {
      this._view().setUint32(out, 0, true);
      const rc = create(out);
      if (rc !== A.OK) throw new Error(`OfficeGhosttyCore: ${label} failed (${rc})`);
      const h = this._view().getUint32(out, true);
      if (!h) throw new Error(`OfficeGhosttyCore: ${label} returned null handle`);
      return h;
    } finally {
      this._ex.ghostty_wasm_free(out, 4);
    }
  }
  private _setU32 = (term: number, opt: number, val: number) => (this._view().setUint32(this._scratch, val, true), this._ex.ghostty_terminal_set(term, opt, this._scratch));
  private _applySbLimit = (term: number, lines: number, cols: number) => void (this._setU32(term, A.OPT.SB_BYTES, MAX_U32), this._setU32(term, A.OPT.SB_LINES, lines === 0 ? 0 : Math.min(MAX_U32, lines + pageHeadroom(cols))));
  private _installCallbacks(): [number, number][] {
    const table = this._ex.__indirect_function_table;
    const pairs: [number, number][] = [];
    const active = (t: number) => t === this._term && !this._disposed;
    const reg = (opt: number, arity: number, ret: boolean, fn: (...args: number[]) => number | undefined) => {
      const slot = table.grow(1);
      void (table.set(slot, A.createCallbackThunk(arity, ret, fn)), pairs.push([opt, slot]));
    };
    reg(A.OPT.WRITE_PTY, 4, false, (t, _u, p, l) => void (active(t) && l > 0 && this._io.res.push(dec.decode(new Uint8Array(this._ex.memory.buffer, p, l)))));
    void (reg(A.OPT.BELL, 2, false, (t) => void (active(t) && this._io.bell++)), reg(A.OPT.TITLE, 2, false, (t) => void (active(t) && (this._io.title = true))));
    reg(A.OPT.PWD, 2, false, (t) => void (active(t) && (this._io.pwd = true)));
    reg(A.OPT.CLIPBOARD, 3, false, (t, _u, req) => {
      if (!active(t) || !req) return;
      const v = this._view();
      if (v.getInt32(req, true) !== 0) return;
      const cPtr = v.getUint32(req + 4, true);
      const cLen = v.getUint32(req + 8, true);
      if (!cPtr || !cLen) return void (this._io.clip = '');
      let dPtr = 0;
      let dLen = 0;
      for (let i = 0; i < cLen; i++) {
        const e = cPtr + i * 16;
        const mPtr = v.getUint32(e, true);
        const mLen = v.getUint32(e + 4, true);
        const p = v.getUint32(e + 8, true);
        const l = v.getUint32(e + 12, true);
        if (i === 0) [dPtr, dLen] = [p, l];
        if (mPtr && mLen) {
          const mime = dec.decode(new Uint8Array(this._ex.memory.buffer, mPtr, mLen));
          if (mime === 'text/plain' || mime.startsWith('text/plain;')) {
            [dPtr, dLen] = [p, l];
            break;
          }
        }
      }
      if (dLen > 65536) return;
      if (!dPtr || !dLen) return void (this._io.clip = '');
      try {
        this._io.clip = fatalDec.decode(new Uint8Array(this._ex.memory.buffer, dPtr, dLen));
      } catch {
        // reject invalid UTF-8
      }
    });
    reg(A.OPT.SEM_PROMPT, 3, false, (t, _u, ev) => {
      if (!active(t) || !ev) return;
      const v = this._view();
      const k = v.getInt32(ev, true);
      if (k === A.SEM_PROMPT.START) this._io.shell = { phase: 'prompt', exitCode: this._io.shell.exitCode };
      else if (k === A.SEM_PROMPT.INPUT) this._io.shell = { phase: 'input', exitCode: this._io.shell.exitCode };
      else if (k === A.SEM_PROMPT.OUTPUT) this._io.shell = { phase: 'running', exitCode: null };
      else if (k === A.SEM_PROMPT.END) this._io.shell = { phase: 'complete', exitCode: v.getUint8(ev + 8) ? v.getInt32(ev + 12, true) : null };
      else return;
      this._io.shellDirty = true;
    });
    reg(A.OPT.HOLD, 3, false, (t, _u, held) => void (active(t) && held && !this._io.suppressSync && this._io.syncGen++));
    reg(A.OPT.RESET, 2, false, (t) => void (active(t) && ((this._io.sawReset = this._io.pwd = this._io.shellDirty = true), (this._io.shell = { phase: 'unknown', exitCode: null }))));
    reg(A.OPT.SCHEME, 3, true, (t, _u, out) => (active(t) && out ? (this._view().setInt32(out, (this._bgDark() ?? true) ? 1 : 0, true), 1) : 0));
    reg(A.OPT.SIZE, 3, true, (t, _u, out) => {
      if (!active(t) || !out) return 0;
      const v = this._view();
      return v.setUint16(out, this._rows, true), v.setUint16(out + 2, this._cols, true), v.setUint32(out + 4, this._cellW, true), v.setUint32(out + 8, this._cellH, true), 1;
    });
    return pairs;
  }
  private _applyTheme(term: number, c: W.TerminalThemeColors): void {
    const put = (u8: Uint8Array, i: number, rgb: number) => ([u8[i], u8[i + 1], u8[i + 2]] = [(rgb >>> 16) & 0xff, (rgb >>> 8) & 0xff, rgb & 0xff]);
    const writeRgb = (opt: number, rgb: number) => (put(new Uint8Array(this._ex.memory.buffer, this._scratch, 3), 0, rgb), this._ex.ghostty_terminal_set(term, opt, this._scratch));
    void (writeRgb(A.OPT.FG, c.foreground), writeRgb(A.OPT.BG, c.background), writeRgb(A.OPT.CURSOR, c.cursor));
    if (this._ex.ghostty_terminal_get(term, A.DATA.PALETTE_DEF, this._scratch) === A.OK) {
      const u8 = new Uint8Array(this._ex.memory.buffer, this._scratch, 768);
      for (let i = 0; i < 16; i++) put(u8, i * 3, c.palette[i]);
      this._ex.ghostty_terminal_set(term, A.OPT.PALETTE, this._scratch);
    }
  }
  private _swapTerminal(newTerm: number, freshInit: boolean): void {
    void (this._freeClone(), this._releaseTracked(), this._freeAnchor());
    if (this._term) this._ex.ghostty_terminal_free(this._term);
    void ((this._term = newTerm), (this._cols = this._readNum(newTerm, A.DATA.COLS, 'u16')), (this._rows = this._readNum(newTerm, A.DATA.ROWS, 'u16')), this._setU32(newTerm, A.OPT.CONT_BYTES, this._maxCont));
    this._applySbLimit(newTerm, this._sbLines, this._cols);
    if (this._theme) this._applyTheme(newTerm, this._theme);
    for (const [opt, slot] of this._cbPairs) this._ex.ghostty_terminal_set(newTerm, opt, slot);
    this._io = freshIo(!freshInit && this._readStr(newTerm, A.DATA.TITLE).length > 0, !freshInit && this._readStr(newTerm, A.DATA.PWD).length > 0);
    const phys = this.usingAltScreen() ? 0 : this._physSb();
    this._sb = { off: -1, row: null, anchor: 0, anchorY: 0, physDisc: 0, bias: phys - Math.min(phys, this._sbLines), logDisc: 0 };
    void ((this._vp = { ...this._vp, stale: true, fullDirty: true, ids: [], dirty: [], meta: [], cells: [], idMap: new Map(), byId: new Map() }), (this._palStale = true), this._pinAnchor(), this._invalidate());
  }
  private _decodeSnapshot(bytes: Uint8Array, retainCont: boolean): number {
    return this._withBytes(bytes, (bufPtr) => {
      let d = 0;
      try {
        void ((d = this._newHandle((o) => this._ex.ghostty_snapshot_decoder_new_buf(0, o, bufPtr, bytes.byteLength), 'snapshot_decoder_new_buf')), this._view().setUint32(this._scratch, this._maxCont, true));
        let rc = this._ex.ghostty_snapshot_decoder_set(d, A.SNAP.MAX_CONT, this._scratch);
        if (rc !== A.OK) throw new Error(`OfficeGhosttyCore: decoder max_continuation_bytes failed (${rc})`);
        void (this._view().setUint8(this._scratch, retainCont ? 1 : 0), (rc = this._ex.ghostty_snapshot_decoder_set(d, A.SNAP.RETAIN_CONT, this._scratch)));
        if (rc !== A.OK) throw new Error(`OfficeGhosttyCore: decoder retain_continuation failed (${rc})`);
        return this._newHandle((o) => this._ex.ghostty_snapshot_decoder_decode(d, o), 'snapshot_decoder_decode');
      } finally {
        if (d) this._ex.ghostty_snapshot_decoder_free(d);
      }
    });
  }
  private _writeBytes(data: Uint8Array): void {
    const maxNl = Math.max(128, Math.floor(pageHeadroom(this._cols) / 2));
    if (data.byteLength <= maxNl) this._writeChunk(data);
    else {
      let start = 0;
      let nl = 0;
      for (let i = 0; i < data.byteLength; i++) if (data[i] === 0x0a && ++nl >= maxNl) void (this._writeChunk(data.subarray(start, i + 1)), (start = i + 1), (nl = 0));
      if (start < data.byteLength) this._writeChunk(data.subarray(start));
    }
    void ((this._palStale = true), this._invalidate(), this._onUpdate?.());
  }
  private _setMode = (mode: number, val: boolean, ansi = false) => {
    const v = this._view();
    void (v.setUint16(this._scratch, (mode & 0x7fff) | (ansi ? 0x8000 : 0), true), v.setUint8(this._scratch + 2, val ? 1 : 0), this._ex.ghostty_terminal_set(this._term, A.OPT.MODE, this._scratch));
  };
  private _writeChunk(chunk: Uint8Array): void {
    void ((this._io.sawReset = false), this._withBytes(chunk, (ptr) => this._ex.ghostty_terminal_vt_write(this._term, ptr, chunk.byteLength)));
    const sawReset = this._io.sawReset;
    void (this._updateDiscarded(), this._pruneTracked(sawReset), (this._io.sawReset = false));
  }
  private _invalidate = () => ((this._vp.stale = true), (this._sb.off = -1), (this._sb.row = null), this._freeClone());
  private _physSb = (): number => (this._term ? this._readNum(this._term, A.DATA.SB_ROWS, 'u32') : 0);
  private _sbWin = (): [number, number, number] => {
    const phys = this._physSb();
    const vis = Math.min(phys, this._sbLines);
    return [phys, vis, phys - vis];
  };
  private _killSlot = (s: TrackedSlot) => ((s.dead = true), s.handle ? (this._ex.ghostty_tracked_grid_ref_free(s.handle), (s.handle = 0)) : 0);
  private _releaseTracked = () => {
    this._posOwner = {};
    for (const s of this._slots) this._killSlot(s);
    this._slots.clear();
  };
  private _pruneTracked(afterReset: boolean): void {
    if (!this._slots.size) return;
    const alt = this.usingAltScreen();
    if (afterReset || [...this._slots].some((s) => s.altScreen !== alt)) return void this._releaseTracked();
    const hidden = this._sbWin()[2];
    for (const s of this._slots)
      if (
        !s.dead &&
        s.handle &&
        (!this._ex.ghostty_tracked_grid_ref_has_value(s.handle) || (hidden > 0 && (this._ex.ghostty_tracked_grid_ref_point(s.handle, A.PT.SCREEN, this._scratch) !== A.OK || this._view().getUint32(this._scratch + 4, true) < hidden)))
      )
        this._killSlot(s);
  }
  private _freeAnchor = () => (this._sb.anchor && this._ex.ghostty_tracked_grid_ref_free(this._sb.anchor), (this._sb.anchor = this._sb.anchorY = 0));
  private _pinAnchor(): void {
    if (!this._term || this.usingAltScreen()) return;
    const sbRows = this._physSb();
    this._writePoint(this._scratch, A.PT.ACTIVE, 0, 0);
    if (!this._sb.anchor) {
      if (this._ex.ghostty_terminal_grid_ref_track(this._term, this._scratch, this._scratch + 32) === A.OK) void ((this._sb.anchor = this._view().getUint32(this._scratch + 32, true)), (this._sb.anchorY = sbRows));
    } else if (this._ex.ghostty_tracked_grid_ref_set(this._sb.anchor, this._term, this._scratch) === A.OK) this._sb.anchorY = sbRows;
    else this._freeAnchor();
  }
  private _reanchorWithoutDiscarding = () => {
    if (!this._term || this.usingAltScreen()) return;
    void ((this._sb.bias = this._sb.physDisc + this._sbWin()[2] - this._sb.logDisc), this._pinAnchor());
  };
  private _updateDiscarded(): void {
    if (!this._term) return;
    const alt = this.usingAltScreen();
    const phys = alt ? 0 : this._physSb();
    let ed3 = false;
    if (this._sb.anchor)
      if (this._ex.ghostty_tracked_grid_ref_has_value(this._sb.anchor)) {
        if (this._ex.ghostty_tracked_grid_ref_point(this._sb.anchor, A.PT.SCREEN, this._scratch) === A.OK) {
          const newY = this._view().getUint32(this._scratch + 4, true);
          if (newY < this._sb.anchorY)
            if (!alt && phys < this._sbLines) ed3 = true;
            else this._sb.physDisc += this._sb.anchorY - newY;
        }
      } else if (!this._io.sawReset && this._sb.anchorY > 0)
        if (!alt && phys < this._sbLines) ed3 = true;
        else this._sb.physDisc += this._sb.anchorY;
    if (!alt) {
      const hidden = phys - Math.min(phys, this._sbLines);
      if (this._io.sawReset || ed3) this._sb.bias = this._sb.physDisc + hidden - this._sb.logDisc;
      else this._sb.logDisc = Math.max(this._sb.logDisc, this._sb.physDisc + hidden - this._sb.bias);
      this._pinAnchor();
    }
  }
  private _refreshPalette(): void {
    if (!this._palStale || !this._term) return;
    this._palStale = false;
    const cPtr = this._scratch;
    const dPtr = this._scratch + 768;
    if (this._ex.ghostty_terminal_get(this._term, A.DATA.PALETTE, cPtr) !== A.OK) return;
    const hasDef = this._ex.ghostty_terminal_get(this._term, A.DATA.PALETTE_DEF, dPtr) === A.OK;
    const u8 = new Uint8Array(this._ex.memory.buffer);
    let changed = false;
    for (let i = 0; i < 256; i++) {
      const c = cPtr + i * 3;
      const d = dPtr + i * 3;
      const cur = A.packRgb(u8[c], u8[c + 1], u8[c + 2]);
      const ov = cur !== (hasDef ? A.packRgb(u8[d], u8[d + 1], u8[d + 2]) : cur) ? 1 : 0;
      if (this._pal[i] !== cur || this._palOv[i] !== ov) void ((this._pal[i] = cur), (this._palOv[i] = ov), (changed = true));
    }
    if (changed) this._vp.byId.clear();
  }
  private _ensureViewport(): void {
    if (!this._vp.stale || !this._term) return;
    void ((this._vp.stale = false), this._refreshPalette());
    const rc = this._ex.ghostty_render_state_update(this._h.render, this._term);
    if (rc !== A.OK) throw new Error(`OfficeGhosttyCore: render_state_update failed (${rc})`);
    this._view().setUint32(this._scratch, 20, true);
    if (this._ex.ghostty_render_state_get(this._h.render, A.RENDER.CURSOR, this._scratch) === A.OK) {
      const v = this._view();
      const hasVp = v.getUint8(this._scratch + 4) !== 0;
      const st = v.getInt32(this._scratch + 16, true);
      const shape: W.CursorShape = st === 2 ? 'underline' : st === 0 ? 'bar' : 'block';
      this._vp.cursor = {
        row: hasVp ? v.getUint16(this._scratch + 8, true) : 0,
        col: hasVp ? v.getUint16(this._scratch + 6, true) : 0,
        visible: hasVp && v.getUint8(this._scratch + 11) !== 0,
        shape,
        blinking: v.getUint8(this._scratch + 12) !== 0,
      };
    }
    void (this._view().setUint32(this._scratch, this._h.iter, true), this._ex.ghostty_render_state_get(this._h.render, A.RENDER.ROW_ITER, this._scratch));
    const ids: number[] = [];
    const dirtyList: boolean[] = [];
    const metaList: (W.TerminalRowMetadata | null)[] = [];
    const cellList: (A.OfficeCellData[] | null)[] = [];
    const byId = new Map<number, A.OfficeCellData[]>();
    const active = new Set<string>();
    for (let r = 0; this._ex.ghostty_render_state_row_iterator_next(this._h.iter) !== 0; r++) {
      this._ex.ghostty_render_state_row_get(this._h.iter, A.RENDER.ROW_ID, this._scratch);
      const v = this._view();
      const key = `${v.getUint32(this._scratch, true)}:${v.getUint32(this._scratch + 4, true)}:${v.getUint32(this._scratch + 8, true)}:${v.getUint32(this._scratch + 12, true)}`;
      active.add(key);
      let id = this._vp.idMap.get(key);
      if (id === undefined) this._vp.idMap.set(key, (id = this._vp.nextId++));
      this._ex.ghostty_render_state_row_get(this._h.iter, A.RENDER.ROW_DIRTY, this._scratch + 16);
      const dirty = this._vp.fullDirty || this._view().getUint8(this._scratch + 16) !== 0;
      this._ex.ghostty_render_state_row_get(this._h.iter, A.RENDER.ROW_RAW, this._scratch + 24);
      const meta = this._decodeRowMeta(this._view().getBigUint64(this._scratch + 24, true));
      const cells = (dirty ? undefined : this._vp.byId.get(id)) ?? this._decodeRenderRow(r);
      void (byId.set(id, cells), ids.push(id), dirtyList.push(dirty), metaList.push(meta), cellList.push(cells));
    }
    for (const k of this._vp.idMap.keys()) if (!active.has(k)) this._vp.idMap.delete(k);
    Object.assign(this._vp, { ids, dirty: dirtyList, meta: metaList, cells: cellList, byId });
  }
  private _decodeRenderRow(rowIdx: number): A.OfficeCellData[] {
    const vp = this._scratch + 48;
    if (this._ex.ghostty_render_state_row_get(this._h.iter, A.RENDER.ROW_CELLS_RAW, vp) !== A.OK) return Array(this._cols).fill(A.BLANK_CELL);
    const v = this._view();
    const ptr = v.getUint32(vp, true);
    const len = v.getUint32(vp + 4, true);
    if (!ptr || !len) return Array(this._cols).fill(A.BLANK_CELL);
    let bound = false;
    const sel = (col: number) => {
      if (!bound) void (this._view().setUint32(this._scratch + 64, this._h.cells, true), this._ex.ghostty_render_state_row_get(this._h.iter, A.RENDER.ROW_CELLS, this._scratch + 64), (bound = true));
      this._ex.ghostty_render_state_row_cells_select(this._h.cells, col);
    };
    const styles = new Map<number, A.DecodedStyle>();
    const out: A.OfficeCellData[] = new Array(len);
    for (let col = 0; col < len; col++) {
      const plain = A.plainCell(this._view(), ptr + col * 8);
      if (plain) {
        out[col] = plain;
        continue;
      }
      const raw = A.decodeRawCell(this._view(), ptr + col * 8);
      let style = raw.styleId ? styles.get(raw.styleId) : undefined;
      if (raw.styleId && !style) {
        sel(col);
        if (this._ex.ghostty_render_state_row_cells_get(this._h.cells, A.RENDER.CELL_STYLE, this._scratch + 80) === A.OK)
          void ((style = A.decodeStyle(this._view(), this._scratch + 80, this._pal, this._palOv)), styles.set(raw.styleId, style));
      }
      const grapheme = raw.contentTag === A.CELL.GRAPHEME ? (sel(col), this._readRenderGrapheme()) : undefined;
      const linkUri = raw.hasHyperlink ? this._readHyperlinkAt(this._term, A.PT.ACTIVE, col, rowIdx) : undefined;
      out[col] = A.buildCellData(raw, style, grapheme, linkUri, this._pal, this._palOv);
    }
    return out;
  }
  private _readDyn(inlineBuf: number, cap: number, elem: number, call: (b: number, c: number) => [number, number], decode: (p: number, n: number) => string): string | undefined {
    const [rc, len] = call(inlineBuf, cap);
    if (!len) return undefined;
    if (rc === A.OK) return decode(inlineBuf, len);
    if (rc !== A.OUT_OF_SPACE) return undefined;
    const dyn = this._alloc(len * elem);
    try {
      const [rc2, actual] = call(dyn, len);
      return rc2 === A.OK ? decode(dyn, actual) : undefined;
    } finally {
      this._ex.ghostty_wasm_free(dyn, len * elem);
    }
  }
  private _readRenderGrapheme(): string | undefined {
    const sp = this._scratch + 112;
    return this._readDyn(
      this._scratch + 128,
      64,
      4,
      (buf, cap) => {
        const v = this._view();
        void (v.setUint32(sp, buf, true), v.setUint32(sp + 4, cap, true), v.setUint32(sp + 8, 0, true));
        return [this._ex.ghostty_render_state_row_cells_get(this._h.cells, A.RENDER.CELL_GRAPHEMES, sp), this._view().getUint32(sp + 8, true)];
      },
      (p, n) => decodeCodepoints(new Uint32Array(this._ex.memory.buffer, p, n)),
    );
  }
  private _ensureSbRow(offset: number): A.OfficeCellData[] | null {
    if (!Number.isInteger(offset) || offset < 0) return null;
    if (this._sb.off === offset && this._sb.row) return this._sb.row;
    const [phys, vis] = this._sbWin();
    return offset >= vis ? null : (this._refreshPalette(), (this._sb.off = offset), (this._sb.row = this._readGridRow(this._term, A.PT.HISTORY, phys - 1 - offset, this._cols)));
  }
  private _readGridRow(term: number, tag: number, y: number, cols: number): A.OfficeCellData[] {
    const ref = this._scratch + 32;
    const cellPtr = this._scratch + 48;
    const stylePtr = this._scratch + 64;
    this._writePoint(this._scratch, tag, 0, y);
    if (this._ex.ghostty_terminal_grid_ref(term, this._scratch, ref) !== A.OK) return Array(cols).fill(A.BLANK_CELL);
    const styles = new Map<number, A.DecodedStyle>();
    const out: A.OfficeCellData[] = new Array(cols);
    for (let col = 0; col < cols; col++) {
      this._view().setUint16(ref + 4, col, true);
      if (this._ex.ghostty_grid_ref_cell(ref, cellPtr) !== A.OK) {
        out[col] = A.BLANK_CELL;
        continue;
      }
      const plain = A.plainCell(this._view(), cellPtr);
      if (plain) {
        out[col] = plain;
        continue;
      }
      const raw = A.decodeRawCell(this._view(), cellPtr);
      let style = raw.styleId ? styles.get(raw.styleId) : undefined;
      if (raw.styleId && !style && this._ex.ghostty_grid_ref_style(ref, stylePtr) === A.OK) void ((style = A.decodeStyle(this._view(), stylePtr, this._pal, this._palOv)), styles.set(raw.styleId, style));
      const grapheme = raw.contentTag === A.CELL.GRAPHEME ? this._readRefGrapheme(ref) : undefined;
      const linkUri = raw.hasHyperlink ? this._readRefHyperlink(ref) : undefined;
      out[col] = A.buildCellData(raw, style, grapheme, linkUri, this._pal, this._palOv);
    }
    return out;
  }
  private _readRefGrapheme = (ref: number) =>
    this._readDyn(
      this._scratch + 128,
      64,
      4,
      (b, c) => [this._ex.ghostty_grid_ref_graphemes(ref, b, c, this._scratch + 112), this._view().getUint32(this._scratch + 112, true)],
      (p, n) => decodeCodepoints(new Uint32Array(this._ex.memory.buffer, p, n)),
    );
  private _readRefHyperlink = (ref: number) =>
    this._readDyn(
      this._scratch + 512,
      512,
      1,
      (b, c) => [this._ex.ghostty_grid_ref_hyperlink_uri(ref, b, c, this._scratch + 116), this._view().getUint32(this._scratch + 116, true)],
      (p, n) => dec.decode(new Uint8Array(this._ex.memory.buffer, p, n)),
    );
  private _readHyperlinkAt = (term: number, tag: number, col: number, y: number) => (
    this._writePoint(this._scratch + 1024, tag, col, y), this._ex.ghostty_terminal_grid_ref(term, this._scratch + 1024, this._scratch + 1056) === A.OK ? this._readRefHyperlink(this._scratch + 1056) : undefined
  );
  private _decodeRowMeta(rawRow: bigint): W.TerminalRowMetadata {
    const bp = this._scratch + 36;
    this._ex.ghostty_row_get(rawRow, A.ROW.WRAP, bp);
    const wrapsToNext = this._view().getUint8(bp) !== 0;
    return this._ex.ghostty_row_get(rawRow, A.ROW.WRAP_CONT, bp), { wrapsToNext, continuesPrevious: this._view().getUint8(bp) !== 0 };
  }
  private _readRawRowAt = (term: number, tag: number, y: number): bigint | null => {
    this._writePoint(this._scratch, tag, 0, y);
    return this._ex.ghostty_terminal_grid_ref(term, this._scratch, this._scratch + 32) === A.OK && this._ex.ghostty_grid_ref_row(this._scratch + 32, this._scratch + 48) === A.OK ? this._view().getBigUint64(this._scratch + 48, true) : null;
  };
  private _readRowMetaAt = (term: number, tag: number, y: number): W.TerminalRowMetadata | null => {
    const raw = this._readRawRowAt(term, tag, y);
    return raw === null ? null : this._decodeRowMeta(raw);
  };
  private _readRowSemAt = (term: number, tag: number, y: number): number => {
    const raw = this._readRawRowAt(term, tag, y);
    return raw !== null && this._ex.ghostty_row_get(raw, A.ROW.SEM, this._scratch + 56) === A.OK ? this._view().getInt32(this._scratch + 56, true) : A.ROW.SEM_NONE;
  };
  private _ensureClone(): number {
    if (this._clone.h) return this._clone.h;
    if (!this._term || !this.usingAltScreen()) return 0;
    const h = this._decodeSnapshot(this.checkpoint(), false);
    this._withBytes(CANCEL_TO_PRIMARY, (p) => this._ex.ghostty_terminal_vt_write(h, p, CANCEL_TO_PRIMARY.byteLength));
    if (this._readNum(h, A.DATA.SCREEN, 'i32') !== A.SCREEN.PRIMARY) return this._ex.ghostty_terminal_free(h), 0;
    return (this._clone = { h, cols: this._readNum(h, A.DATA.COLS, 'u16'), rows: this._readNum(h, A.DATA.ROWS, 'u16'), sb: this._readNum(h, A.DATA.SB_ROWS, 'u32'), key: '', row: null }), h;
  }
  private _readCloneRow = (h: number, key: string, tag: number, y: number, cols: number): A.OfficeCellData[] =>
    this._clone.key === key && this._clone.row ? this._clone.row : (this._refreshPalette(), (this._clone.key = key), (this._clone.row = this._readGridRow(h, tag, y, cols)));
  private _freeClone = () => {
    if (this._clone.h) this._ex.ghostty_terminal_free(this._clone.h);
    this._clone = { h: 0, cols: 0, rows: 0, sb: 0, key: '', row: null };
  };
  private _writePoint(ptr: number, tag: number, x: number, y: number): void {
    const v = this._view();
    void (v.setInt32(ptr, tag, true), v.setUint32(ptr + 4, 0, true), v.setUint16(ptr + 8, x, true), v.setUint16(ptr + 10, 0, true), v.setUint32(ptr + 12, y, true), v.setUint32(ptr + 16, 0, true));
    v.setUint32(ptr + 20, 0, true);
  }
  private _readNum(term: number, key: number, kind: 'u16' | 'u32' | 'i32'): number {
    if (this._ex.ghostty_terminal_get(term, key, this._scratch) !== A.OK) return 0;
    const v = this._view();
    return kind === 'u16' ? v.getUint16(this._scratch, true) : kind === 'u32' ? v.getUint32(this._scratch, true) : v.getInt32(this._scratch, true);
  }
  private _readStr(term: number, key: number): string {
    if (this._ex.ghostty_terminal_get(term, key, this._scratch) !== A.OK) return '';
    const v = this._view();
    const ptr = v.getUint32(this._scratch, true);
    const len = v.getUint32(this._scratch + 4, true);
    return ptr && len ? dec.decode(new Uint8Array(this._ex.memory.buffer, ptr, len)) : '';
  }
  private _readRgb(term: number, key: number): number | undefined {
    if (this._ex.ghostty_terminal_get(term, key, this._scratch) !== A.OK) return undefined;
    const u8 = new Uint8Array(this._ex.memory.buffer, this._scratch, 3);
    return A.packRgb(u8[0], u8[1], u8[2]);
  }
  private _colorOv(activeKey: number, defKey: number): number | undefined {
    const active = this._readRgb(this._term, activeKey);
    if (active === undefined) return undefined;
    const def = this._readRgb(this._term, defKey);
    return def !== undefined && def === active ? undefined : active;
  }
  private _bgDark = (): boolean | null => (this._term ? A.isDarkRgb(this._readRgb(this._term, A.DATA.BG) ?? this._theme?.background ?? 0x1e1e1e) : null);
}
