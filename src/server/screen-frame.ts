import { decodeTerminalPlaceholder, isKittyPlaceholderCell, kittyImageSignature, type DecodedPlaceholder } from '../shared/kitty.js';
import { BLANK_CELL } from '../shared/office-ghostty/index.js';
import {
  DECORATIONS,
  FLAG_BOLD,
  FLAG_DIM,
  FLAG_INVERSE,
  FLAG_INVISIBLE,
  FLAG_ITALIC,
  FLAG_OVERLINE,
  FLAG_STRIKE,
  FLAG_UNDERLINE,
  paintsBlankCell,
  RGB_FLAG,
  screenHistoryRows,
  type Run,
  type ScreenImage,
  type ScreenPlacement,
} from '../shared/protocol.js';
import { getTerminalKitty, SERVER_CELL_PX_H, SERVER_CELL_PX_W, type ServerCellData, type ServerTerminal } from './screen.js';
const WTERM_FLAG_BOLD = 0x01;
const WTERM_FLAG_DIM = 0x02;
const WTERM_FLAG_ITALIC = 0x04;
const WTERM_FLAG_UNDERLINE = 0x08;
const WTERM_FLAG_REVERSE = 0x20;
const WTERM_FLAG_INVISIBLE = 0x40;
const WTERM_FLAG_STRIKETHROUGH = 0x80;
const WTERM_FLAG_OVERLINE = 0x100;
export type ScreenFrame = { cols: number; rows: number; lines: Record<number, Run[]>; full: boolean; cursor: [number, number]; above?: Run[][]; placements?: ScreenPlacement[]; images?: Record<number, ScreenImage> };
type RowSpan = { id: number; placementId: number; x: number; cols: number; srcCol: number; srcRow: number };
type RawCell = { x: number; width: number; ch: string; fg: number; bg: number; flags: number; phBg?: number };
const EMPTY_SPANS: readonly RowSpan[] = [];
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const contextualScript = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Mongolian}]/u;
function cellFlags(cell: ServerCellData): number {
  const f = cell.flags;
  const hasUnderline = (f & WTERM_FLAG_UNDERLINE) !== 0 || (cell.underlineStyle !== undefined && cell.underlineStyle !== 'none');
  const hasOverline = (f & WTERM_FLAG_OVERLINE) !== 0 || cell.overline === true;
  if (f === 0 && !hasUnderline && !hasOverline) return 0;
  if (f & WTERM_FLAG_INVISIBLE) return FLAG_INVISIBLE | (f & WTERM_FLAG_REVERSE ? FLAG_INVERSE : 0);
  return (
    (f & WTERM_FLAG_BOLD ? FLAG_BOLD : 0) |
    (f & WTERM_FLAG_REVERSE ? FLAG_INVERSE : 0) |
    (f & WTERM_FLAG_DIM ? FLAG_DIM : 0) |
    (f & WTERM_FLAG_ITALIC ? FLAG_ITALIC : 0) |
    (f & WTERM_FLAG_STRIKETHROUGH ? FLAG_STRIKE : 0) |
    (hasUnderline ? FLAG_UNDERLINE : 0) |
    (hasOverline ? FLAG_OVERLINE : 0)
  );
}
const cellColor = (index: number, rgb?: number): number => (index >= 0 && index < 256 ? index : rgb !== undefined ? RGB_FLAG | (rgb & 0xffffff) : -1);
const cellChars = (cell: ServerCellData): string => (cell.chars ? cell.chars : cell.char ? String.fromCodePoint(cell.char) : ' ');
class RowRuns {
  readonly runs: Run[] = [];
  private text = '';
  private fg = -1;
  private bg = -1;
  private flags = 0;
  private widths?: number[];
  add(raw: string, width: number, fg: number, bg: number, flags: number) {
    if (flags & FLAG_INVISIBLE) raw = ' '.repeat(width);
    const complex = !(flags & FLAG_INVISIBLE) && (width !== 1 || raw.length !== 1 || raw.charCodeAt(0) > 127);
    if (this.text && (fg !== this.fg || bg !== this.bg || flags !== this.flags || complex !== !!this.widths)) this.flush();
    void ((this.fg = fg), (this.bg = bg), (this.flags = flags));
    if (complex) {
      const widths = (this.widths ??= []);
      widths[this.text.length] = width;
    }
    this.text += raw;
  }
  private flush() {
    if (!this.text) return;
    if (!this.widths) this.runs.push([this.text, this.fg, this.bg, this.flags]);
    else {
      let batch: Run | undefined;
      let word: Run | undefined;
      for (const { segment, index } of graphemes.segment(this.text)) {
        let cols = 0;
        for (let i = index; i < index + segment.length; i++) cols += this.widths[i] ?? 0;
        if (contextualScript.test(segment)) {
          if (word) void ((word[0] += segment), (word[4] = word[4]! + cols));
          else void ((word = [segment, this.fg, this.bg, this.flags, cols]), this.runs.push(word));
          batch = undefined;
          continue;
        }
        word = undefined;
        const simple = this.widths[index] === cols && cols > 0 && /^\S$/u.test(segment);
        if (simple && batch && (batch[5] ?? batch[4]) === cols) void ((batch[0] += segment), (batch[4] = batch[4]! + cols), (batch[5] = cols));
        else {
          const run: Run = [segment, this.fg, this.bg, this.flags, cols];
          void (this.runs.push(run), (batch = simple ? run : undefined));
        }
      }
      this.widths = undefined;
    }
    this.text = '';
  }
  finish() {
    return this.flush(), trimRuns(this.runs), this.runs;
  }
}
function trimRuns(runs: Run[]) {
  while (runs.length) {
    const r = runs[runs.length - 1];
    if (r[2] !== -1 || r[3] & (FLAG_INVERSE | DECORATIONS)) break;
    const trimmed = r[0].trimEnd();
    if (trimmed) {
      if (r[4] === undefined) r[0] = trimmed;
      break;
    }
    runs.pop();
  }
}
function extractKittyRow(cols: number, getCell: (col: number) => ServerCellData): { runs: Run[]; spans: readonly RowSpan[] } {
  const row = new RowRuns();
  const spans: RowSpan[] = [];
  const cells: RawCell[] = [];
  let prevPh: DecodedPlaceholder | undefined;
  let curSpan: RowSpan | null = null;
  for (let x = 0; x < cols; x++) {
    const cell = getCell(x);
    const width = cell.width ?? 1;
    if (width === 0 || cell.spacerHead) continue;
    const raw = cellChars(cell);
    let ch = raw;
    let fg = cellColor(cell.fg, cell.fgRgb);
    let bg = cellColor(cell.bg, cell.bgRgb);
    let flags = cellFlags(cell);
    let phBg: number | undefined;
    if (isKittyPlaceholderCell(raw)) {
      const ph = decodeTerminalPlaceholder(cell, prevPh);
      prevPh = ph;
      if (bg !== -1 && !(flags & FLAG_INVERSE)) phBg = bg;
      void ((ch = ' '), (fg = -1), (bg = -1), (flags = 0));
      if (ph)
        if (curSpan && curSpan.id === ph.imageId && curSpan.placementId === ph.placementId && curSpan.srcRow === ph.row && curSpan.x + curSpan.cols === x && curSpan.srcCol + curSpan.cols === ph.col) curSpan.cols++;
        else {
          curSpan = { id: ph.imageId, placementId: ph.placementId, x, cols: 1, srcCol: ph.col, srcRow: ph.row };
          spans.push(curSpan);
        }
      else curSpan = null;
    } else void ((prevPh = undefined), (curSpan = null));
    cells.push({ x, width, ch, fg, bg, flags, phBg });
  }
  if (spans.length) {
    let imgStart = Infinity;
    for (let i = 0; i < spans.length; i++) imgStart = Math.min(imgStart, spans[i].x);
    let lastVisibleCol = 0;
    const hasInk = (c: RawCell) => !(c.flags & FLAG_INVISIBLE) && !!c.ch.trim();
    for (const c of cells) if (hasInk(c)) lastVisibleCol = c.x + c.width;
    const blankFrom = Math.max(imgStart, lastVisibleCol);
    for (let i = 0; i < cells.length; i++) {
      const phBg = cells[i].phBg;
      if (phBg === undefined) continue;
      for (let j = i - 1; j >= 0; j--) {
        const left = cells[j];
        if (hasInk(left) || paintsBlankCell(left.bg, left.flags) || left.bg !== phBg) break;
        left.bg = -1;
      }
    }
    for (const c of cells) if (c.x >= blankFrom && !paintsBlankCell(c.bg, c.flags)) c.bg = -1;
  }
  for (const { ch, width, fg, bg, flags } of cells) row.add(ch, width, fg, bg, flags);
  return { runs: row.finish(), spans };
}
function extractRow(cols: number, getCell: (col: number) => ServerCellData): { runs: Run[]; spans: readonly RowSpan[] } {
  // Ghostty shares this cell only for unstyled empty space. Keep painted blanks intact.
  while (cols > 0 && getCell(cols - 1) === BLANK_CELL) cols--;
  if (cols <= 0) return { runs: [], spans: EMPTY_SPANS };
  const row = new RowRuns();
  for (let x = 0; x < cols; x++) {
    const cell = getCell(x);
    const width = cell.width ?? 1;
    if (width === 0 || cell.spacerHead) continue;
    const raw = cellChars(cell);
    if (isKittyPlaceholderCell(raw)) return extractKittyRow(cols, getCell);
    row.add(raw, width, cellColor(cell.fg, cell.fgRgb), cellColor(cell.bg, cell.bgRgb), cellFlags(cell));
  }
  return { runs: row.finish(), spans: EMPTY_SPANS };
}
export function visibleRuns({ core }: ServerTerminal): Run[][] {
  const cols = core.getCols();
  return Array.from({ length: core.getRows() }, (_, y) => extractRow(cols, (x) => core.getCell(y, x)).runs);
}
type MergedSpan = RowSpan & { y: number; rows: number };
type PreviewRow = { id: number | null | undefined; key: string; spans: readonly RowSpan[] };
const previewRows = new WeakMap<ServerTerminal, PreviewRow[]>();
const deliveredImages = new WeakMap<string[], Map<number, string>>();
export function snapshotScreen(term: ServerTerminal, last: string[]): ScreenFrame | null {
  const core = term.core;
  const cols = core.getCols();
  const rows = core.getRows();
  const history = core.getScrollbackCount();
  const full = last.length !== rows + 3 || last[rows + 2] !== String(cols);
  const lines: Record<number, Run[]> = {};
  let changed = false;
  const aboveCount = Math.min(history, screenHistoryRows(cols, rows));
  const above: Run[][] = [];
  const merged: MergedSpan[] = [];
  const activeByKey = new Map<string, MergedSpan>();
  const pushRowSpans = (yRel: number, spans: readonly RowSpan[]) => {
    if (!spans.length) {
      if (activeByKey.size) activeByKey.clear();
      return;
    }
    const nextActive = new Map<string, MergedSpan>();
    for (const s of spans) {
      const k = `${s.id}:${s.placementId}:${s.x}:${s.cols}:${s.srcCol}`;
      const prev = activeByKey.get(k);
      if (prev && prev.y + prev.rows === yRel && prev.srcRow + prev.rows === s.srcRow) void (prev.rows++, nextActive.set(k, prev));
      else {
        const m: MergedSpan = { ...s, y: yRel, rows: 1 };
        void (merged.push(m), nextActive.set(k, m));
      }
    }
    activeByKey.clear();
    for (const [k, v] of nextActive) activeByKey.set(k, v);
  };
  for (let i = 0; i < aboveCount; i++) {
    const offset = aboveCount - 1 - i;
    const len = Math.min(cols, core.getScrollbackLineLen(offset));
    const { runs, spans } = extractRow(len, (col) => core.getScrollbackCell(offset, col));
    void (above.push(runs), pushRowSpans(i - aboveCount, spans));
  }
  const cached = previewRows.get(term) ?? [];
  for (let y = 0; y < rows; y++) {
    // A clean row may have moved, or another reader may have taken a full snapshot.
    const id = core.getRowId?.(y);
    const prev = cached[y];
    if (!full && id != null && prev?.id === id && last[y] === prev.key && !core.isDirtyRow(y)) {
      pushRowSpans(y, prev.spans);
      continue;
    }
    const { runs, spans } = extractRow(cols, (col) => core.getCell(y, col));
    pushRowSpans(y, spans);
    const key = JSON.stringify(runs);
    if (full || last[y] !== key) void ((lines[y] = runs), (last[y] = key), (changed = true));
    cached[y] = { id, key: last[y], spans };
  }
  cached.length = rows;
  previewRows.set(term, cached);
  // Let Ghostty reuse decoded rows on the next write, even if this frame sends no delta.
  core.clearDirty();
  const aboveKey = JSON.stringify(above);
  const aboveChanged = full || last[rows] !== aboveKey;
  last[rows] = aboveKey;
  const kitty = getTerminalKitty(term);
  const maxObserved = new Map<number, { cols: number; rows: number }>();
  for (const m of merged) {
    const prev = maxObserved.get(m.id);
    const mc = m.srcCol + m.cols;
    const mr = m.srcRow + m.rows;
    if (!prev) maxObserved.set(m.id, { cols: mc, rows: mr });
    else {
      if (mc > prev.cols) prev.cols = mc;
      if (mr > prev.rows) prev.rows = mr;
    }
  }
  const placements: ScreenPlacement[] = merged.map((m) => {
    const img = kitty.graphics.get(m.id);
    const obs = maxObserved.get(m.id);
    const totalCols = Math.max(obs?.cols ?? m.cols, img?.cols ?? (img?.width ? Math.ceil(img.width / SERVER_CELL_PX_W) : 0));
    const totalRows = Math.max(obs?.rows ?? m.rows, img?.rows ?? (img?.height ? Math.ceil(img.height / SERVER_CELL_PX_H) : 0));
    return { id: m.id, x: m.x, y: m.y, cols: m.cols, rows: m.rows, srcCol: m.srcCol, srcRow: m.srcRow, totalCols: Math.max(1, totalCols), totalRows: Math.max(1, totalRows) };
  });
  if (kitty.directPlacements.length && !core.usingAltScreen())
    for (const p of kitty.directPlacements) {
      if (p.marker.isDisposed || p.marker.line < 0) continue;
      const yRel = p.marker.line - history;
      if (yRel + p.rows <= -aboveCount || yRel >= rows) continue;
      const visY0 = Math.max(-aboveCount, yRel);
      const visY1 = Math.min(rows, yRel + p.rows);
      placements.push({ id: p.imageId, x: p.col, y: visY0, cols: p.cols, rows: visY1 - visY0, srcCol: 0, srcRow: visY0 - yRel, totalCols: p.cols, totalRows: p.rows });
    }
  const placementsKey = placements.length ? JSON.stringify(placements) : '';
  const prevPlacementsKey = full ? '' : (last[rows + 1] ?? '');
  const placementsChanged = placementsKey !== prevPlacementsKey;
  void ((last[rows + 1] = placementsKey), (last[rows + 2] = String(cols)), (last.length = rows + 3));
  let sent = deliveredImages.get(last);
  if (!sent || full) void ((sent = new Map()), deliveredImages.set(last, sent));
  else if (placementsChanged && sent.size) {
    // A viewer joining while an image is absent will need its pixels when it returns.
    const visible = new Set(placements.map((p) => p.id));
    for (const id of sent.keys()) if (!visible.has(id)) sent.delete(id);
  }
  const images: Record<number, ScreenImage> = {};
  let imagesChanged = false;
  if (placements.length)
    for (const p of placements) {
      const img = kitty.graphics.get(p.id);
      if (!img) continue;
      const sig = kittyImageSignature(img);
      if (sent.get(p.id) === sig) continue;
      sent.set(p.id, sig);
      images[p.id] = {
        format: img.format,
        ...(img.compression ? { compression: img.compression } : {}),
        width: img.width,
        height: img.height,
        ...(img.cols ? { cols: img.cols } : {}),
        ...(img.rows ? { rows: img.rows } : {}),
        data: img.data,
      };
      imagesChanged = true;
    }
  if (!changed && !aboveChanged && !placementsChanged && !imagesChanged) return null;
  const cursor = core.getCursor();
  return { cols, rows, lines, full, cursor: [cursor.col, cursor.row], ...(aboveChanged ? { above } : {}), ...(placementsChanged || (full && placements.length) ? { placements } : {}), ...(imagesChanged ? { images } : {}) };
}
