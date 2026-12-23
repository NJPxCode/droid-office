import { stripKittyPlaceholders } from './kitty.js';
export const SEARCH_MIN = 2;
export const SEARCH_MAX = 200;
export const searchKey = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();
export type BufferLike = { readonly length: number; getLine(y: number): { readonly isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined };
export function* newestLines(buf: BufferLike) {
  let continuation = '';
  let wraps = false;
  for (let row = buf.length - 1; row >= 0; row--) {
    const line = buf.getLine(row);
    if (!line) continue;
    const text = stripKittyPlaceholders(line.translateToString(!wraps)) + continuation;
    wraps = line.isWrapped && row > 0;
    if (!wraps) yield { row, text };
    continuation = wraps ? text : '';
  }
}
export function findLine(buf: BufferLike, needle: string, fromEnd: number): number | undefined {
  // Output may have shifted since the search. Check the reported start first,
  // then expand in distance order, preferring the older row on a tie.
  const target = Math.max(0, Math.min(buf.length - 1, buf.length - fromEnd));
  const matches = (row: number) => {
    let line = buf.getLine(row);
    if (!line || (row > 0 && line.isWrapped)) return false;
    let text = '';
    do {
      const next = buf.getLine(++row);
      text += stripKittyPlaceholders(line.translateToString(!next?.isWrapped));
      line = next;
    } while (line?.isWrapped);
    return searchKey(text).includes(needle);
  };
  for (let d = 0; target - d >= 0 || target + d < buf.length; d++) {
    if (target - d >= 0 && matches(target - d)) return target - d;
    if (d && target + d < buf.length && matches(target + d)) return target + d;
  }
}
export function snippet(text: string, needle: string, width = 180): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= width) return flat;
  const at = flat.toLowerCase().indexOf(needle);
  const start = Math.max(0, Math.min(at - Math.floor((width - needle.length) / 3), flat.length - width));
  const end = start + width;
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`;
}
