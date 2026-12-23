import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import type { UnderlineStyle } from '@wterm/core';
import { isKittyPlaceholderCell } from '../shared/kitty.js';
import { CANCEL_TO_PRIMARY } from '../shared/office-ghostty/core.js';
import { BLANK_CELL, DEFAULT_COLOR, OfficeGhosttyCore } from '../shared/office-ghostty/index.js';
import { newestLines, searchKey, snippet, type BufferLike } from '../shared/search.js';
import { ServerTerminal, type GhosttyScreenView, type ServerCellData } from './screen.js';
export class ScrollbackStore {
  private dir: string;
  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'scrollback');
  }
  save(workerId: string, data: string) {
    const file = this.file(workerId);
    if (!file) return;
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      if (data) writeFileSync(file, data, { mode: 0o600 });
      else rmSync(file, { force: true });
    } catch {
      // disk issues shouldn't take the office down
    }
  }
  load(workerId: string): string | undefined {
    const file = this.file(workerId);
    try {
      return file && existsSync(file) ? readFileSync(file, 'utf8') : undefined;
    } catch {
      return undefined;
    }
  }
  remove(workerId: string) {
    const file = this.file(workerId);
    try {
      if (file) rmSync(file, { force: true });
    } catch {
      // already gone
    }
  }
  prune(keep: Set<string>) {
    try {
      for (const f of readdirSync(this.dir)) if (f.endsWith('.ansi') && !keep.has(f.slice(0, -'.ansi'.length))) rmSync(path.join(this.dir, f), { force: true });
    } catch {
      // no folder yet
    }
  }
  private file(workerId: string): string | undefined {
    return /^[\w-]{1,64}$/.test(workerId) ? path.join(this.dir, `${workerId}.ansi`) : undefined;
  }
}
const WTERM_FLAG_BOLD = 0x01;
const WTERM_FLAG_DIM = 0x02;
const WTERM_FLAG_ITALIC = 0x04;
const WTERM_FLAG_UNDERLINE = 0x08;
const WTERM_FLAG_BLINK = 0x10;
const WTERM_FLAG_REVERSE = 0x20;
const WTERM_FLAG_INVISIBLE = 0x40;
const WTERM_FLAG_STRIKETHROUGH = 0x80;
const WTERM_FLAG_OVERLINE = 0x100;
const UNDERLINE_SGR: Record<Exclude<UnderlineStyle, 'none'>, string> = { single: '4', double: '4:2', curly: '4:3', dotted: '4:4', dashed: '4:5' };
type SgrStyle = { fg: number; bg: number; flags: number; underline: UnderlineStyle };
const DEFAULT_STYLE: SgrStyle = { fg: -1, bg: -1, flags: 0, underline: 'none' };
const RGB_BIT = 0x1000000;
const cellChars = (cell: ServerCellData): string => (cell.chars ? cell.chars : cell.char ? String.fromCodePoint(cell.char) : ' ');
const encodeColor = (index: number, rgb?: number): number => (index >= 0 && index < 256 ? index : rgb !== undefined ? RGB_BIT | (rgb & 0xffffff) : -1);
function cellStyle(cell: ServerCellData): SgrStyle {
  if (!cell.flags && !cell.overline && (!cell.underlineStyle || cell.underlineStyle === 'none') && cell.fg === DEFAULT_COLOR && cell.bg === DEFAULT_COLOR && cell.fgRgb === undefined && cell.bgRgb === undefined) return DEFAULT_STYLE;
  const underline: UnderlineStyle = cell.underlineStyle && cell.underlineStyle !== 'none' ? cell.underlineStyle : cell.flags & WTERM_FLAG_UNDERLINE ? 'single' : 'none';
  let flags = cell.flags & (WTERM_FLAG_BOLD | WTERM_FLAG_DIM | WTERM_FLAG_ITALIC | WTERM_FLAG_BLINK | WTERM_FLAG_REVERSE | WTERM_FLAG_INVISIBLE | WTERM_FLAG_STRIKETHROUGH | WTERM_FLAG_OVERLINE);
  if (cell.overline) flags |= WTERM_FLAG_OVERLINE;
  return { fg: encodeColor(cell.fg, cell.fgRgb), bg: encodeColor(cell.bg, cell.bgRgb), flags, underline };
}
const sameStyle = (a: SgrStyle, b: SgrStyle): boolean => a.fg === b.fg && a.bg === b.bg && a.flags === b.flags && a.underline === b.underline;
const isDefaultBlank = (ch: string, style: SgrStyle): boolean => ch === ' ' && style.fg === -1 && style.bg === -1 && style.flags === 0 && style.underline === 'none';
function pushColorParams(params: string[], color: number, isBg: boolean): void {
  if (color === -1) {
    params.push(isBg ? '49' : '39');
    return;
  }
  if (color & RGB_BIT) {
    const rgb = color & 0xffffff;
    params.push(`${isBg ? 48 : 38};2;${(rgb >> 16) & 0xff};${(rgb >> 8) & 0xff};${rgb & 0xff}`);
    return;
  }
  if (color < 8) params.push(String((isBg ? 40 : 30) + color));
  else if (color < 16) params.push(String((isBg ? 100 : 90) + (color - 8)));
  else params.push(`${isBg ? 48 : 38};5;${color}`);
}
function pushFlagParams(params: string[], flags: number, underline: UnderlineStyle): void {
  if (flags & WTERM_FLAG_BOLD) params.push('1');
  if (flags & WTERM_FLAG_DIM) params.push('2');
  if (flags & WTERM_FLAG_ITALIC) params.push('3');
  if (underline !== 'none') params.push(UNDERLINE_SGR[underline]);
  if (flags & WTERM_FLAG_BLINK) params.push('5');
  if (flags & WTERM_FLAG_REVERSE) params.push('7');
  if (flags & WTERM_FLAG_INVISIBLE) params.push('8');
  if (flags & WTERM_FLAG_STRIKETHROUGH) params.push('9');
  if (flags & WTERM_FLAG_OVERLINE) params.push('53');
}
function sgrTransition(prev: SgrStyle, next: SgrStyle): string {
  if (sameStyle(prev, next)) return '';
  if (next.fg === -1 && next.bg === -1 && next.flags === 0 && next.underline === 'none') return '\x1b[0m';
  const clearedFlags = (prev.flags & ~next.flags) !== 0 || (prev.underline !== 'none' && next.underline === 'none');
  const params: string[] = [];
  if (clearedFlags) {
    void (params.push('0'), pushFlagParams(params, next.flags, next.underline));
    if (next.fg !== -1) pushColorParams(params, next.fg, false);
    if (next.bg !== -1) pushColorParams(params, next.bg, true);
  } else {
    const addedFlags = next.flags & ~prev.flags;
    const nextUnderline = next.underline !== prev.underline ? next.underline : 'none';
    pushFlagParams(params, addedFlags, nextUnderline);
    if (next.fg !== prev.fg) pushColorParams(params, next.fg, false);
    if (next.bg !== prev.bg) pushColorParams(params, next.bg, true);
  }
  return params.length ? `\x1b[${params.join(';')}m` : '';
}
const rowMeta = (view: GhosttyScreenView, row: number, history: number) => (row < history ? view.getScrollbackRowMetadata?.(history - 1 - row) : view.getRowMetadata?.(row - history));
function rowCells(view: GhosttyScreenView, row: number, history: number, trimPadding = false): { len: number; get(col: number): ServerCellData } {
  if (row < history) {
    const offset = history - 1 - row;
    const cells = view instanceof OfficeGhosttyCore && view.getScrollbackRow(offset);
    if (cells) {
      let len = cells.length;
      if (trimPadding) while (len && cells[len - 1] === BLANK_CELL) len--;
      return { len, get: (col) => cells[col] };
    }
    return { len: view.getScrollbackLineLen(offset), get: (col) => view.getScrollbackCell(offset, col) };
  }
  const liveRow = row - history;
  return { len: view.getCols(), get: (col) => view.getCell(liveRow, col) };
}
type TextView = GhosttyScreenView & { getScrollbackText?(offset: number): string };
function rowText(view: TextView, row: number, history: number, trimRight: boolean): string {
  if (row < history && view.getScrollbackText) {
    const text = view.getScrollbackText(history - 1 - row);
    return trimRight ? text.trimEnd() : text;
  }
  const { len, get } = rowCells(view, row, history);
  let text = '';
  for (let col = 0; col < len; col++) {
    const c = get(col);
    if (c.width === 0 || c.spacerHead) continue;
    text += cellChars(c);
  }
  return trimRight ? text.trimEnd() : text;
}
export function screenBuffer(view: TextView): BufferLike {
  const history = view.getScrollbackCount();
  const length = history + view.getRows();
  return {
    length,
    getLine(y: number) {
      return y < 0 || y >= length ? undefined : { isWrapped: !!rowMeta(view, y, history)?.continuesPrevious, translateToString: (trimRight = false) => rowText(view, y, history, trimRight) };
    },
  };
}
export function terminalTail(term: ServerTerminal, maxLines: number): string {
  return Array.from(tailChunks(term, maxLines)).join('');
}
// Periodic saves may yield between batches, so read an immutable point-in-time screen.
// Shutdown still drains the live terminal synchronously.
export async function periodicTail(term: ServerTerminal, maxLines: number): Promise<string> {
  if (!term.usingAltScreen && term.core.getScrollbackCount() < 128) return terminalTail(term, maxLines);
  const copy = new ServerTerminal({ cols: term.cols, rows: term.rows, scrollback: maxLines });
  try {
    const frozen = term.core.checkpoint();
    await setImmediate();
    copy.core.restore(frozen);
    await setImmediate();
    // Reading an inactive screen would clone the entire history again. Only switch the disposable copy.
    const alternate = alternateTail(copy);
    if (copy.usingAltScreen && copy.core instanceof OfficeGhosttyCore) copy.core.writeRaw(CANCEL_TO_PRIMARY);
    const parts: string[] = [];
    for (const chunk of tailChunks(copy, maxLines, alternate)) {
      parts.push(chunk);
      await setImmediate();
    }
    return parts.join('');
  } finally {
    copy.dispose();
  }
}
function alternateTail(term: ServerTerminal): string {
  if (!term.usingAltScreen) return '';
  const screen = Array.from(newestLines(screenBuffer(term.screenView('alternate'))), (l) => l.text.trimEnd()).reverse();
  while (screen.length && !screen[screen.length - 1]) screen.pop();
  return screen.join('\r\n');
}
function* tailChunks(term: ServerTerminal, maxLines: number, alternate = alternateTail(term)): Generator<string> {
  const normal = term.screenView('normal');
  const history = normal.getScrollbackCount();
  const total = history + normal.getRows();
  let last = total - 1;
  while (last >= 0 && !rowText(normal, last, history, true)) {
    last--;
    if ((total - 1 - last) % 64 === 0) yield '';
  }
  if (last >= 0) {
    let start = Math.max(0, last - maxLines + 1);
    while (start > 0 && rowMeta(normal, start, history)?.continuesPrevious) start--;
    let cur: SgrStyle = DEFAULT_STYLE;
    const chunks: string[] = [];
    for (let y = start; y <= last; y++) {
      if (y !== start && (y - start) % 64 === 0) {
        yield chunks.join('');
        chunks.length = 0;
      }
      const wrapsNext = y < last && rowMeta(normal, y + 1, history)?.continuesPrevious === true;
      const { len, get } = rowCells(normal, y, history, !wrapsNext);
      let blanks = 0;
      for (let col = 0; col < len; col++) {
        const c = get(col);
        if (c.width === 0 || c.spacerHead) continue;
        const raw = cellChars(c);
        const placeholder = isKittyPlaceholderCell(raw);
        const ch = placeholder ? ' ' : raw;
        const style = placeholder ? DEFAULT_STYLE : cellStyle(c);
        if (!wrapsNext && isDefaultBlank(ch, style)) {
          blanks++;
          continue;
        }
        if (blanks) {
          chunks.push(sgrTransition(cur, DEFAULT_STYLE), ' '.repeat(blanks));
          cur = DEFAULT_STYLE;
          blanks = 0;
        }
        const sgr = sgrTransition(cur, style);
        if (sgr) void (chunks.push(sgr), (cur = style));
        chunks.push(ch);
      }
      if (y < last && !wrapsNext) {
        if (!sameStyle(cur, DEFAULT_STYLE)) void (chunks.push('\x1b[0m'), (cur = DEFAULT_STYLE));
        chunks.push('\r\n');
      }
    }
    yield `${chunks.join('')}\x1b[0m`;
  }
  if (alternate) yield `${last >= 0 ? '\r\n' : ''}${alternate}`;
}
const TAIL_LINE_MAX = 4000;
export function plainTail(term: ServerTerminal, lines: number): string {
  const buf = screenBuffer(term.screenView('active'));
  const want = Math.max(1, lines);
  const out: string[] = [];
  for (const line of newestLines(buf)) {
    const text = line.text.trimEnd();
    if (out.length || text) out.push(text.length > TAIL_LINE_MAX ? `…${text.slice(-TAIL_LINE_MAX)}` : text);
    if (out.length >= want) break;
  }
  return out.reverse().join('\n');
}
type SearchLine = { row: number; rows: number; text: string; key: string };
const searchPages = new WeakMap<ServerTerminal, { seq: number; lines: SearchLine[] }>();
function* searchLines(term: ServerTerminal, seq?: number) {
  const cached = searchPages.get(term);
  if (cached && cached.seq === seq) return yield* cached.lines;
  if (cached) searchPages.delete(term);
  // A miss while typing often leads to another full scan. Retain only complete,
  // bounded pages; a limited search can still stop before opening normal history.
  let lines: SearchLine[] | undefined = seq === undefined ? undefined : [];
  let remaining = 512 * 1024;
  for (const kind of ['alternate', 'normal'] as const) {
    if (kind === 'alternate' && !term.usingAltScreen) continue;
    const view = term.screenView(kind);
    const core = term.core;
    const buf = screenBuffer(view !== core && core instanceof OfficeGhosttyCore ? { ...view, getScrollbackText: (offset) => core.getScrollbackText(offset, kind) } : view);
    for (const { row, text } of newestLines(buf)) {
      const line = { row, rows: buf.length, text, key: searchKey(text) };
      if (!line.key) continue;
      remaining -= text.length + line.key.length + 32;
      if (remaining < 0) lines = undefined;
      lines?.push(line);
      yield line;
    }
  }
  if (lines && seq !== undefined) searchPages.set(term, { seq, lines });
}
export function searchTerminal(term: ServerTerminal, needle: string, limit: number, seq?: number): { hits: { text: string; row: number; rows: number }[]; more: boolean } {
  const seen = new Set<string>();
  const hits: { text: string; row: number; rows: number }[] = [];
  for (const { row, rows, text, key } of searchLines(term, seq)) {
    if (!key.includes(needle) || seen.has(key)) continue;
    if (hits.length === limit) return { hits, more: true };
    void (seen.add(key), hits.push({ text: snippet(text, needle), row, rows }));
  }
  return { hits, more: false };
}
