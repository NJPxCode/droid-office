import { extractThreadChanges } from './thread-diff.js';
import type { ThreadEntry } from './worker-thread.js';
export type RewindMenuRow = { number: number; preview: string; selected: boolean };
export type RewindMenu = { rows: RewindMenuRow[]; empty: boolean; total?: number };
export type RewindRestoreOption = { label: string; selected: boolean };
const cell = (line: string) => {
  const start = line.indexOf('│');
  const end = line.lastIndexOf('│');
  return start >= 0 && end > start ? line.slice(start + 1, end) : '';
};
export function readRewindMenu(lines: readonly string[]): RewindMenu | undefined {
  if (!lines.some((line) => cell(line).includes('Select a user message to rewind before'))) return undefined;
  const rows: RewindMenuRow[] = [];
  let empty = false;
  let total: number | undefined;
  for (const line of lines) {
    const text = cell(line) || line;
    if (text.includes('No previous user messages available for rewind.')) empty = true;
    const row = /^\s*([> ])\s*(\d+)\s+(.+?)\s*$/.exec(text);
    if (row) rows.push({ number: Number(row[2]), preview: row[3], selected: row[1] === '>' });
    const showing = /Showing\s+\d+-\d+\s+of\s+(\d+)/.exec(text);
    if (showing) total = Number(showing[1]);
  }
  return { rows, empty, ...(total !== undefined ? { total } : {}) };
}
export function readRewindRestore(lines: readonly string[]): RewindRestoreOption[] | undefined {
  if (!lines.some((line) => cell(line).includes('Rewind File Restoration'))) return undefined;
  const options: RewindRestoreOption[] = [];
  for (const line of lines) {
    const text = cell(line);
    const match = /^\s*([> ])\s*(Restore all files|Choose files to restore\.\.\.|Don't restore files)\s*$/.exec(text);
    if (match) options.push({ label: match[2], selected: match[1] === '>' });
  }
  return options.length ? options : undefined;
}
export type RewindFileRow = { path: string; action: 'restore' | 'delete'; checked: boolean; selected: boolean };
export type RewindFileList = { rows: RewindFileRow[]; first?: number; last?: number; total?: number };
export function readRewindFiles(lines: readonly string[]): RewindFileList | undefined {
  if (!lines.some((line) => cell(line).includes('Restore Files to Rewind Point'))) return undefined;
  const rows: RewindFileRow[] = [];
  let range: Pick<RewindFileList, 'first' | 'last' | 'total'> = {};
  for (const line of lines) {
    const row = /^\s*([> ])\s*\[([ x])\]\s+(.+?)\s+(restore|delete)\s*$/.exec(cell(line));
    if (row) {
      const path = row[3].replace(/\s+\(\d[\d.,]*\s*[A-Za-z]*\)$/, '');
      rows.push({ path, action: row[4] as RewindFileRow['action'], checked: row[2] === 'x', selected: row[1] === '>' });
    }
    if (/Space\/Enter toggle/.test(line)) {
      const shown = /(\d+)-(\d+) of (\d+)\s*$/.exec(line);
      if (shown) range = { first: Number(shown[1]), last: Number(shown[2]), total: Number(shown[3]) };
    }
  }
  return { rows, ...range };
}
const slashes = (path: string) => path.replace(/\\/g, '/').replace(/^\.\//, '');
export function rewindFileMatches(requested: string, shown: string): boolean {
  const a = slashes(requested);
  const b = slashes(shown);
  return !!a && !!b && (a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`));
}
export const rewindFileFor = (requested: readonly string[], shown: string): string | undefined => requested.find((path) => slashes(path) === slashes(shown)) ?? requested.find((path) => rewindFileMatches(path, shown));
export type RewindFile = { path: string; shortPath: string; action: 'restore' | 'delete' };
export function rewindFilesSince(entries: readonly ThreadEntry[], entryId: string): RewindFile[] {
  const at = entries.findIndex((entry) => entry.id === entryId);
  if (at < 0) return [];
  const files = new Map<string, RewindFile>();
  for (const entry of entries.slice(at + 1)) {
    if (entry.error) continue;
    for (const change of extractThreadChanges(entry) ?? []) {
      const action = files.get(change.path)?.action ?? (change.kind === 'added' ? 'delete' : 'restore');
      files.set(change.path, { path: change.path, shortPath: change.shortPath, action });
    }
  }
  return [...files.values()];
}
export const rewindWithoutFiles = (lines: readonly string[]): boolean =>
  lines.some((line) => cell(line).includes('No file changes found for this rewind point')) && lines.some((line) => /Press Esc to continue without restoration/.test(cell(line) || line));
export const rewound = (lines: readonly string[]): boolean => lines.some((line) => /●\s+Rewound conversation to before:/.test(line));
export const rewindProcessing = (lines: readonly string[]): boolean => lines.some((line) => line.includes('(Please wait)'));
