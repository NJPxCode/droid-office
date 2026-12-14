import { stripKittyPlaceholders } from './kitty.js';
export const SEARCH_MIN = 2;
export const SEARCH_MAX = 200;
export const searchKey = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();
export type BufferLike = { readonly length: number; getLine(y: number): { readonly isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined };
export function logicalLines(buf: BufferLike): { row: number; text: string }[] {
  const out: { row: number; text: string }[] = [];
  for (let y = 0; y < buf.length; y++) {
    const line = buf.getLine(y);
    if (!line) continue;
    const wrapsOn = buf.getLine(y + 1)?.isWrapped === true;
    const text = stripKittyPlaceholders(line.translateToString(!wrapsOn));
    const last = out[out.length - 1];
    if (line.isWrapped && last) last.text += text;
    else out.push({ row: y, text });
  }
  return out;
}
export function findLine(buf: BufferLike, needle: string, fromEnd: number): number | undefined {
  let best: number | undefined;
  let bestDist = Infinity;
  for (const { row, text } of logicalLines(buf)) {
    if (!searchKey(text).includes(needle)) continue;
    const dist = Math.abs(buf.length - row - fromEnd);
    if (dist < bestDist) void ((best = row), (bestDist = dist));
  }
  return best;
}
export function snippet(text: string, needle: string, width = 180): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= width) return flat;
  const at = flat.toLowerCase().indexOf(needle);
  const start = Math.max(0, Math.min(at - Math.floor((width - needle.length) / 3), flat.length - width));
  const end = start + width;
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`;
}
