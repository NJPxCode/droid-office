import type { ThreadEntry } from '../shared/worker-thread.js';

export const PAGE_SIZE = 500;
const RESPONSE_BYTES = 900_000;
export const entryBytes = (entry: ThreadEntry) => Buffer.byteLength(JSON.stringify(entry));

export function pageEntries(candidates: readonly ThreadEntry[], totalEntryBytes = Infinity): ThreadEntry[] {
  const end = candidates.length;
  const limit = Math.max(0, end - PAGE_SIZE);
  let start = limit;
  // A local projection already tracks entry sizes, excluding brackets and commas.
  // Otherwise measure from the newest end, always retaining at least one entry.
  if (totalEntryBytes + end + 1 > RESPONSE_BYTES) {
    let bytes = 2;
    start = end;
    while (start > limit) {
      bytes += entryBytes(candidates[start - 1]) + (start === end ? 0 : 1);
      if (bytes > RESPONSE_BYTES && start < end) break;
      start--;
    }
  }
  return candidates.slice(start).map((entry) => ({ ...entry }));
}
