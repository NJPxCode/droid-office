import type { CellData, UnderlineStyle } from '@wterm/core';
export const OFFICE_GHOSTTY_WASM_URL = '/terminal/ghostty-vt.wasm';
export const OFFICE_GHOSTTY_VERSION = '1.0.2';
export const DEFAULT_COLOR = 256;
export const FLAG_BOLD = 0x01;
export const FLAG_DIM = 0x02;
export const FLAG_ITALIC = 0x04;
export const FLAG_UNDERLINE = 0x08;
export const FLAG_BLINK = 0x10;
export const FLAG_REVERSE = 0x20;
export const FLAG_INVISIBLE = 0x40;
export const FLAG_STRIKETHROUGH = 0x80;
export const FLAG_OVERLINE = 0x100;
export type OfficeCellData = CellData & { overline?: boolean; underlineColorIndex?: number };
export const BLANK_CELL: OfficeCellData = Object.freeze({ char: 32, fg: DEFAULT_COLOR, bg: DEFAULT_COLOR, flags: 0, width: 1 });
const ascii = Array.from({ length: 128 }, (_, char) => (char === 0 || char === 32 ? BLANK_CELL : Object.freeze({ ...BLANK_CELL, char })));
export function plainCell(v: DataView, off: number): OfficeCellData | undefined {
  // Only a bare codepoint (bits 2..8). Any style, width, link or other tag uses the full decoder.
  const lo = v.getUint32(off, true);
  if ((lo & ~0x1fc) === 0 && v.getUint32(off + 4, true) === 0) return ascii[lo >>> 2];
}
export const OK = 0;
export const OUT_OF_SPACE = -3;
export const SCREEN = { PRIMARY: 0, ALT: 1 } as const;
export const PT = { ACTIVE: 0, SCREEN: 2, HISTORY: 3 } as const;
export const OPT = { WRITE_PTY: 2, BELL: 3, TITLE: 6, SIZE: 7, SCHEME: 8, FG: 12, BG: 13, CURSOR: 14, PALETTE: 15, PWD: 26, CLIPBOARD: 27, SB_BYTES: 28, SB_LINES: 29, CONT_BYTES: 32, MODE: 35, HOLD: 42, SEM_PROMPT: 43, RESET: 44 } as const;
export const DATA = { COLS: 1, ROWS: 2, SCREEN: 6, KITTY: 8, TITLE: 12, PWD: 13, SB_ROWS: 15, FG: 18, BG: 19, CURSOR: 20, PALETTE: 21, FG_DEF: 22, BG_DEF: 23, CURSOR_DEF: 24, PALETTE_DEF: 25, MODE: 37 } as const;
export const RENDER = { ROW_ITER: 4, CURSOR: 18, ROW_DIRTY: 1, ROW_RAW: 2, ROW_CELLS: 3, ROW_CELLS_RAW: 5, ROW_ID: 7, CELL_STYLE: 2, CELL_GRAPHEMES: 4 } as const;
export const ROW = { WRAP: 1, WRAP_CONT: 2, SEM: 6, SEM_NONE: 0, SEM_PROMPT: 1, SEM_CONT: 2 } as const;
export const SNAP = { MAX_CONT: 1, RETAIN_CONT: 2 } as const;
export const SEM_PROMPT = { START: 1, INPUT: 2, OUTPUT: 3, END: 4 } as const;
export const KEY = { PRESS: 1, ESCAPE: 120, MOD_ALT: 4, ENC_KITTY: 6 } as const;
export const CELL = { CODEPOINT: 0, GRAPHEME: 1, BG_PAL: 2, BG_RGB: 3, WIDE: 1, SPACER_TAIL: 2, SPACER_HEAD: 3 } as const;
export const DEC = { CURSOR_KEYS: 1, MOUSE_NORMAL: 1000, MOUSE_BUTTON: 1002, MOUSE_ANY: 1003, FOCUS: 1004, MOUSE_UTF8: 1005, MOUSE_SGR: 1006, MOUSE_URXVT: 1015, MOUSE_PIXELS: 1016, PASTE: 2004, SYNC: 2026, SCHEME: 2031 } as const;
const UL_STYLES: readonly (UnderlineStyle | undefined)[] = [undefined, 'single', 'double', 'curly', 'dotted', 'dashed'];
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
export type GhosttyWasmExports = WebAssembly.Exports & {
  memory: WebAssembly.Memory;
  __indirect_function_table: WebAssembly.Table;
  ghostty_type_json: () => number;
  ghostty_wasm_alloc: (size: number) => number;
  ghostty_wasm_free: (ptr: number, size: number) => void;
  ghostty_free: (alloc: number, ptr: number, size: number) => void;
  ghostty_terminal_new: (alloc: number, out: number, cols: number, rows: number) => number;
  ghostty_terminal_free: (term: number) => void;
  ghostty_terminal_resize: (term: number, cols: number, rows: number, cellW: number, cellH: number) => number;
  ghostty_terminal_vt_write: (term: number, ptr: number, len: number) => void;
  ghostty_terminal_set: (term: number, opt: number, value: number) => number;
  ghostty_terminal_get: (term: number, key: number, out: number) => number;
  ghostty_terminal_grid_ref: (term: number, pointPtr: number, outRefPtr: number) => number;
  ghostty_terminal_grid_ref_track: (term: number, pointPtr: number, outTrackedPtr: number) => number;
  ghostty_tracked_grid_ref_free: (ref: number) => void;
  ghostty_tracked_grid_ref_has_value: (ref: number) => number;
  ghostty_tracked_grid_ref_point: (ref: number, tag: number, outCoordPtr: number) => number;
  ghostty_tracked_grid_ref_set: (ref: number, term: number, pointPtr: number) => number;
  ghostty_grid_ref_cell: (refPtr: number, outCellPtr: number) => number;
  ghostty_grid_ref_row: (refPtr: number, outRowPtr: number) => number;
  ghostty_grid_ref_style: (refPtr: number, outStylePtr: number) => number;
  ghostty_grid_ref_graphemes: (refPtr: number, bufPtr: number, bufLen: number, outWrittenPtr: number) => number;
  ghostty_grid_ref_hyperlink_uri: (refPtr: number, bufPtr: number, bufLen: number, outWrittenPtr: number) => number;
  ghostty_row_get: (row: bigint, data: number, outPtr: number) => number;
  ghostty_render_state_new: (alloc: number, out: number) => number;
  ghostty_render_state_free: (state: number) => void;
  ghostty_render_state_update: (state: number, term: number) => number;
  ghostty_render_state_clean: (state: number) => number;
  ghostty_render_state_get: (state: number, key: number, outPtr: number) => number;
  ghostty_render_state_row_iterator_new: (alloc: number, out: number) => number;
  ghostty_render_state_row_iterator_free: (iter: number) => void;
  ghostty_render_state_row_iterator_next: (iter: number) => number;
  ghostty_render_state_row_get: (iter: number, key: number, outPtr: number) => number;
  ghostty_render_state_row_cells_new: (alloc: number, out: number) => number;
  ghostty_render_state_row_cells_free: (cells: number) => void;
  ghostty_render_state_row_cells_select: (cells: number, col: number) => number;
  ghostty_render_state_row_cells_get: (cells: number, key: number, outPtr: number) => number;
  ghostty_snapshot_encode_alloc: (term: number, alloc: number, outBufPtr: number, outLenPtr: number) => number;
  ghostty_snapshot_decoder_new_buf: (alloc: number, outDecPtr: number, bufPtr: number, bufLen: number) => number;
  ghostty_snapshot_decoder_free: (dec: number) => void;
  ghostty_snapshot_decoder_set: (dec: number, opt: number, valuePtr: number) => number;
  ghostty_snapshot_decoder_decode: (dec: number, outTermPtr: number) => number;
  ghostty_key_encoder_new: (alloc: number, out: number) => number;
  ghostty_key_encoder_free: (enc: number) => void;
  ghostty_key_encoder_set: (enc: number, opt: number, valuePtr: number) => number;
  ghostty_key_encoder_set_from_terminal: (enc: number, term: number) => number;
  ghostty_key_encoder_encode: (enc: number, ev: number, outPtr: number, outLen: number, outWrittenPtr: number) => number;
  ghostty_key_event_new: (alloc: number, out: number) => number;
  ghostty_key_event_free: (ev: number) => void;
  ghostty_key_event_set_action: (ev: number, action: number) => void;
  ghostty_key_event_set_key: (ev: number, key: number) => void;
  ghostty_key_event_set_mods: (ev: number, mods: number) => void;
};
export const packRgb = (r: number, g: number, b: number): number => ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff);
export const isDarkRgb = (rgb: number): boolean => 0.2126 * ((rgb >>> 16) & 0xff) + 0.7152 * ((rgb >>> 8) & 0xff) + 0.0722 * (rgb & 0xff) < 128;
export function assertAbi(exports: GhosttyWasmExports): void {
  const start = exports.ghostty_type_json();
  const mem = new Uint8Array(exports.memory.buffer);
  const end = mem.indexOf(0, start);
  if (end <= start) throw new Error('OfficeGhosttyCore: invalid ghostty_type_json()');
  const { abi } = JSON.parse(utf8.decode(mem.subarray(start, end))) as { abi?: { pointer_size?: number; usize_size?: number; endian?: string } };
  if (abi?.pointer_size !== 4 || abi?.usize_size !== 4 || abi?.endian !== 'little') throw new Error('OfficeGhosttyCore: expected wasm32 little-endian libghostty-vt ABI');
}
export function createCallbackThunk(n: number, ret: boolean, fn: (...args: number[]) => number | undefined): WebAssembly.ExportValue {
  const sec = (id: number, b: number[]) => [id, b.length, ...b];
  const body = [0, ...Array.from({ length: n }, (_, i) => [0x20, i]).flat(), 0x10, 0, 0x0b];
  const wasm = new Uint8Array([
    0,
    0x61,
    0x73,
    0x6d,
    1,
    0,
    0,
    0,
    ...sec(1, [1, 0x60, n, ...Array(n).fill(0x7f), ...(ret ? [1, 0x7f] : [0])]),
    ...sec(2, [1, 1, 0x65, 1, 0x66, 0, 0]),
    ...sec(3, [1, 0]),
    ...sec(7, [1, 1, 0x66, 0, 1]),
    ...sec(10, [1, body.length, ...body]),
  ]);
  return new WebAssembly.Instance(new WebAssembly.Module(wasm), { e: { f: fn } }).exports.f;
}
export type DecodedStyle = { fg: number; fgRgb?: number; bg: number; bgRgb?: number; flags: number; overline: boolean; underlineStyle?: UnderlineStyle; underlineRgb?: number; underlineColorIndex?: number };
function readColor(v: DataView, off: number, pal: Uint32Array, ov: Uint8Array): [number, number | undefined] {
  const tag = v.getUint8(off);
  if (tag === 1) {
    const idx = v.getUint8(off + 1);
    return [idx, ov[idx] ? pal[idx] : undefined];
  }
  return [DEFAULT_COLOR, tag === 2 ? packRgb(v.getUint8(off + 1), v.getUint8(off + 2), v.getUint8(off + 3)) : undefined];
}
export function decodeStyle(v: DataView, off: number, pal: Uint32Array, ov: Uint8Array): DecodedStyle {
  const [fg, fgRgb] = readColor(v, off, pal, ov);
  const [bg, bgRgb] = readColor(v, off + 4, pal, ov);
  const ulTag = v.getUint8(off + 8);
  const underlineColorIndex = ulTag === 1 ? v.getUint8(off + 9) : undefined;
  const underlineRgb = underlineColorIndex !== undefined ? pal[underlineColorIndex] : ulTag === 2 ? packRgb(v.getUint8(off + 9), v.getUint8(off + 10), v.getUint8(off + 11)) : undefined;
  const rf = v.getUint16(off + 12, true);
  const ulCode = (rf >>> 8) & 0x7;
  const overline = (rf & 0x80) !== 0;
  const flags =
    (rf & 1 ? FLAG_BOLD : 0) |
    (rf & 4 ? FLAG_DIM : 0) |
    (rf & 2 ? FLAG_ITALIC : 0) |
    (ulCode ? FLAG_UNDERLINE : 0) |
    (rf & 8 ? FLAG_BLINK : 0) |
    (rf & 16 ? FLAG_REVERSE : 0) |
    (rf & 32 ? FLAG_INVISIBLE : 0) |
    (rf & 64 ? FLAG_STRIKETHROUGH : 0) |
    (overline ? FLAG_OVERLINE : 0);
  return { fg, fgRgb, bg, bgRgb, flags, overline, underlineStyle: UL_STYLES[ulCode], underlineRgb, underlineColorIndex };
}
export type DecodedRawCell = { contentTag: number; codepoint: number; bgPalette: number; bgRgb: number; styleId: number; wide: number; hasHyperlink: boolean };
export function decodeRawCell(v: DataView, off: number): DecodedRawCell {
  const lo = v.getUint32(off, true);
  const hi = v.getUint32(off + 4, true);
  const contentTag = lo & 0x3;
  const p = (lo >>> 2) & 0xffffff;
  return {
    contentTag,
    codepoint: contentTag <= CELL.GRAPHEME ? p & 0x1fffff : 0,
    bgPalette: contentTag === CELL.BG_PAL ? p & 0xff : DEFAULT_COLOR,
    bgRgb: contentTag === CELL.BG_RGB ? packRgb(p & 0xff, (p >>> 8) & 0xff, (p >>> 16) & 0xff) : 0,
    styleId: ((lo >>> 26) | ((hi & 0x3ff) << 6)) & 0xffff,
    wide: (hi >>> 10) & 0x3,
    hasHyperlink: ((hi >>> 13) & 1) !== 0,
  };
}
export function buildCellData(raw: DecodedRawCell, style: DecodedStyle | undefined, grapheme: string | undefined, linkUri: string | undefined, pal: Uint32Array, ov: Uint8Array): OfficeCellData {
  const width = raw.wide === CELL.WIDE ? 2 : raw.wide === CELL.SPACER_TAIL ? 0 : 1;
  const spacerHead = raw.wide === CELL.SPACER_HEAD;
  if (raw.contentTag === CELL.CODEPOINT && raw.codepoint === 0 && !style && !linkUri && !spacerHead && width === 1) return BLANK_CELL;
  let bg = style ? style.bg : DEFAULT_COLOR;
  let bgRgb = style?.bgRgb;
  if (raw.contentTag === CELL.BG_PAL) void ((bg = raw.bgPalette), (bgRgb = ov[bg] ? pal[bg] : undefined));
  else if (raw.contentTag === CELL.BG_RGB) void ((bg = DEFAULT_COLOR), (bgRgb = raw.bgRgb));
  const cell: OfficeCellData = { char: raw.codepoint || 32, fg: style ? style.fg : DEFAULT_COLOR, bg, flags: style ? style.flags : 0, width };
  if (style?.fgRgb !== undefined) cell.fgRgb = style.fgRgb;
  if (bgRgb !== undefined) cell.bgRgb = bgRgb;
  if (style?.overline) cell.overline = true;
  if (style?.underlineStyle !== undefined) cell.underlineStyle = style.underlineStyle;
  if (style?.underlineRgb !== undefined) cell.underlineRgb = style.underlineRgb;
  if (style?.underlineColorIndex !== undefined) cell.underlineColorIndex = style.underlineColorIndex;
  if (grapheme !== undefined) cell.chars = grapheme;
  if (spacerHead) cell.spacerHead = true;
  if (linkUri !== undefined) void ((cell.linkUri = linkUri), (cell.linkKey = `u\0${linkUri}`));
  return cell;
}
