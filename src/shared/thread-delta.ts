import type { ThreadPresentation, ThreadRow } from './thread-presentation/types.js';
import type { ThreadEntry } from './worker-thread.js';
export type ThreadSnapshotState = { sessionId?: string; entries: ThreadEntry[]; hasMore: boolean; presentation?: ThreadPresentation; error?: string };
export type ThreadRowDelta = { op: 'row'; row: ThreadRow } | { op: 'keep'; prevIndex: number; count?: number };
export type ThreadDeltaPayload = {
  baseRev: string;
  rev: string;
  sessionId?: string;
  hasMore: boolean;
  error?: string | null;
  dropBeforeSeq?: number;
  removedIds?: string[];
  addedEntries?: ThreadEntry[];
  presentationMode?: 'same' | 'none' | 'patch' | 'replace';
  presentationVersion?: number;
  keepRows?: number;
  rowsTail?: ThreadRowDelta[];
  presentation?: ThreadPresentation;
};
class Hasher {
  private h1 = 0x811c9dc5;
  private h2 = 0x9e3779b1;
  private h3 = 0x85ebca6b;
  mix(n: number): void {
    const v = n | 0;
    void ((this.h1 = Math.imul(this.h1 ^ v, 0x01000193)), (this.h2 = Math.imul(this.h2 ^ (v + 0x7f4a7c15), 0x85ebca77)), (this.h3 = Math.imul(this.h3 ^ (v ^ (v >>> 16)), 0xc2b2ae3d)));
  }
  str(value: string): void {
    this.mix(value.length);
    for (let i = 0; i < value.length; i++) this.mix(value.charCodeAt(i));
  }
  val(value: unknown): void {
    if (value === null) {
      this.mix(1);
      return;
    }
    if (value === undefined) {
      this.mix(2);
      return;
    }
    const t = typeof value;
    if (t === 'boolean') {
      this.mix(value ? 3 : 4);
      return;
    }
    if (t === 'number') {
      void (this.mix(5), this.str(String(value)));
      return;
    }
    if (t === 'string') {
      void (this.mix(6), this.str(value as string));
      return;
    }
    if (Array.isArray(value)) {
      void (this.mix(7), this.mix(value.length));
      for (let i = 0; i < value.length; i++) this.val(value[i]);
      return;
    }
    if (t === 'object') {
      this.mix(8);
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj).sort();
      for (const k of keys) {
        if (obj[k] === undefined) continue;
        void (this.str(k), this.val(obj[k]));
      }
    }
  }
  hex(): string {
    const p1 = (this.h1 >>> 0).toString(16).padStart(8, '0');
    const p2 = (this.h2 >>> 0).toString(16).padStart(8, '0');
    const p3 = (this.h3 >>> 0).toString(16).padStart(8, '0');
    return `${p1}${p2}${p3}`;
  }
}
export function threadPageRev(page: ThreadSnapshotState): string {
  const h = new Hasher();
  void (h.str(page.sessionId ?? ''), h.mix(page.hasMore ? 1 : 0), h.str(page.error ?? ''), h.mix(page.entries.length));
  for (const e of page.entries) h.val(e);
  return h.val(page.presentation), h.hex();
}
export function sameJsonValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameJsonValue(a[i], b[i])) return false;
    return true;
  }
  const oa = a as Record<string, unknown>;
  const ob = b as Record<string, unknown>;
  for (const k of Object.keys(oa)) {
    if (oa[k] === undefined) continue;
    if (!sameJsonValue(oa[k], ob[k])) return false;
  }
  for (const k of Object.keys(ob)) {
    if (ob[k] === undefined) continue;
    if (oa[k] === undefined) return false;
  }
  return true;
}
export const sameSnapshotState = (a: ThreadSnapshotState, b: ThreadSnapshotState): boolean =>
  (a.sessionId ?? undefined) === (b.sessionId ?? undefined) && a.hasMore === b.hasMore && (a.error ?? undefined) === (b.error ?? undefined) && sameJsonValue(a.entries, b.entries) && sameJsonValue(a.presentation, b.presentation);
const entrySort = (a: ThreadEntry, b: ThreadEntry): number => a.seq - b.seq || a.id.localeCompare(b.id);
function isCanonicalEntryOrder(entries: readonly ThreadEntry[]): boolean {
  for (let i = 1; i < entries.length; i++) if (entrySort(entries[i - 1], entries[i]) > 0) return false;
  return true;
}
function commonPrefixCount<T>(prev: readonly T[], next: readonly T[]): number {
  const limit = Math.min(prev.length, next.length);
  let i = 0;
  while (i < limit && sameJsonValue(prev[i], next[i])) i++;
  return i;
}
function diffPresentation(prev: ThreadPresentation | undefined, next: ThreadPresentation | undefined): Pick<ThreadDeltaPayload, 'presentationMode' | 'presentationVersion' | 'keepRows' | 'rowsTail' | 'presentation'> {
  if (!prev && !next) return { presentationMode: 'same' };
  if (prev && !next) return { presentationMode: 'none' };
  if (!prev && next) return { presentationMode: 'replace', presentation: next };
  const p = prev!;
  const n = next!;
  if (p.version !== n.version) return { presentationMode: 'replace', presentation: n };
  if (sameJsonValue(p.rows, n.rows)) return { presentationMode: 'same' };
  const keepRows = commonPrefixCount(p.rows, n.rows);
  const prevById = new Map<string, number>();
  for (let i = keepRows; i < p.rows.length; i++) prevById.set(p.rows[i].id, i);
  const rowsTail: ThreadRowDelta[] = [];
  for (let i = keepRows; i < n.rows.length; i++) {
    const nr = n.rows[i];
    const pi = prevById.get(nr.id);
    if (pi !== undefined && sameJsonValue(p.rows[pi], nr)) {
      const tail = rowsTail[rowsTail.length - 1];
      if (tail?.op === 'keep' && tail.prevIndex + (tail.count ?? 1) === pi) tail.count = (tail.count ?? 1) + 1;
      else rowsTail.push({ op: 'keep', prevIndex: pi, count: 1 });
      continue;
    }
    rowsTail.push({ op: 'row', row: nr });
  }
  for (const op of rowsTail) if (op.op === 'keep' && op.count === 1) delete op.count;
  return { presentationMode: 'patch', presentationVersion: n.version, keepRows, rowsTail };
}
export function diffThreadPage(prev: ThreadSnapshotState & { rev: string }, next: ThreadSnapshotState, nextRev = threadPageRev(next)): ThreadDeltaPayload | null {
  if ((prev.sessionId ?? '') !== (next.sessionId ?? '')) return null;
  if ((prev.error ?? '') !== (next.error ?? '') || next.error) return null;
  if (!isCanonicalEntryOrder(next.entries)) return null;
  const prevMap = new Map(prev.entries.map((e) => [e.id, e]));
  const nextIds = new Set(next.entries.map((e) => e.id));
  const nextFirstSeq = next.entries[0]?.seq;
  const dropBeforeSeq = nextFirstSeq !== undefined && prev.entries.length > 0 && prev.entries[0].seq < nextFirstSeq ? nextFirstSeq : undefined;
  const removedIds: string[] = [];
  for (const pe of prev.entries) {
    if (dropBeforeSeq !== undefined && pe.seq < dropBeforeSeq) continue;
    if (!nextIds.has(pe.id)) removedIds.push(pe.id);
  }
  let overlap = 0;
  const addedEntries: ThreadEntry[] = [];
  for (const ne of next.entries) {
    const pe = prevMap.get(ne.id);
    if (!pe || (dropBeforeSeq !== undefined && pe.seq < dropBeforeSeq)) {
      addedEntries.push(ne);
      continue;
    }
    overlap++;
    if (!sameJsonValue(pe, ne)) addedEntries.push(ne);
  }
  if (next.entries.length > 0 && overlap === 0) return null;
  const presDiff = diffPresentation(prev.presentation, next.presentation);
  return {
    baseRev: prev.rev,
    rev: nextRev,
    ...(next.sessionId ? { sessionId: next.sessionId } : {}),
    hasMore: next.hasMore,
    ...(dropBeforeSeq !== undefined ? { dropBeforeSeq } : {}),
    ...(removedIds.length ? { removedIds } : {}),
    ...(addedEntries.length ? { addedEntries } : {}),
    ...presDiff,
  };
}
export function applyThreadDelta(prev: ThreadSnapshotState & { rev: string }, delta: ThreadDeltaPayload): (ThreadSnapshotState & { rev: string }) | null {
  if (prev.rev !== delta.baseRev) return null;
  const removed = delta.removedIds?.length ? new Set(delta.removedIds) : undefined;
  const byId = new Map<string, ThreadEntry>();
  for (const e of prev.entries) {
    if (delta.dropBeforeSeq !== undefined && e.seq < delta.dropBeforeSeq) continue;
    if (removed?.has(e.id)) continue;
    byId.set(e.id, e);
  }
  if (delta.addedEntries) for (const entry of delta.addedEntries) byId.set(entry.id, entry);
  const entries = [...byId.values()].sort(entrySort);
  let presentation: ThreadPresentation | undefined;
  const mode = delta.presentationMode ?? 'same';
  if (mode === 'same') presentation = prev.presentation;
  else if (mode === 'none') presentation = undefined;
  else if (mode === 'replace') presentation = delta.presentation;
  else {
    const prevRows = prev.presentation?.rows ?? [];
    const rows: ThreadRow[] = prevRows.slice(0, delta.keepRows ?? 0);
    for (const item of delta.rowsTail ?? [])
      if (item.op === 'row') {
        rows.push(item.row);
      } else {
        const count = item.count ?? 1;
        for (let k = 0; k < count; k++) {
          const row = prevRows[item.prevIndex + k];
          if (!row) return null;
          rows.push(row);
        }
      }
    presentation = { version: (delta.presentationVersion ?? prev.presentation?.version ?? 1) as ThreadPresentation['version'], rows };
  }
  const next: ThreadSnapshotState & { rev: string } = { rev: delta.rev, entries, hasMore: delta.hasMore };
  if (delta.sessionId !== undefined) next.sessionId = delta.sessionId;
  if (presentation !== undefined) next.presentation = presentation;
  if ('error' in delta && delta.error !== null && delta.error !== undefined) next.error = delta.error;
  return next;
}
