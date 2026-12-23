import { applyThreadDelta, type ThreadDeltaPayload, type ThreadSnapshotState } from '../shared/thread-delta';
import { activityState, detailedThreadAction, THREAD_MODEL_VERSION, type ThreadBlock, type ThreadPresentation, type ThreadRow } from '../shared/thread-presentation';
import type { ThreadEntry } from '../shared/worker-thread';
const EARLIER_ACTIVITY = 'Earlier activity';
export function detailedThreadRows(rows: readonly ThreadRow[], entries: readonly ThreadEntry[], busy: boolean): ThreadRow[] {
  const result: ThreadRow[] = [];
  let at = 0;
  const toolBlock = (entry: ThreadEntry, live: boolean): Extract<ThreadBlock, { kind: 'tools' }> => {
    const action = detailedThreadAction(entry, live);
    return { kind: 'tools', id: `detail:${entry.id}`, label: action.title, state: activityState([action], live), live, open: false, actions: [action] };
  };
  const addGap = (before: number) => {
    while (at < entries.length && entries[at].seq < before) {
      const entry = entries[at++];
      if (entry.kind !== 'tool') continue;
      const live = busy && entry === entries.at(-1);
      const block = toolBlock(entry, live);
      result.push({ kind: 'activity', id: block.id, from: entry.seq, to: entry.seq, sourceIds: [entry.id], label: block.label, state: block.state, live, open: false, failed: [], blocks: [block] });
    }
  };
  for (const row of rows) {
    addGap(row.from);
    const modeled = new Set(row.kind === 'activity' ? row.blocks.flatMap((block) => (block.kind === 'tools' ? block.actions.map((action) => action.id) : [])) : []);
    const extra: ThreadBlock[] = [];
    while (at < entries.length && entries[at].seq <= row.to) {
      const entry = entries[at++];
      if (entry.kind === 'tool' && !modeled.has(entry.id)) extra.push(toolBlock(entry, row.kind === 'activity' && row.live));
    }
    result.push(row.kind === 'activity' && extra.length ? { ...row, blocks: [...row.blocks, ...extra] } : row);
  }
  return addGap(Infinity), result;
}
export function rowsWithin(rows: readonly ThreadRow[], entries: readonly ThreadEntry[]): ThreadRow[] {
  const kept = new Set(entries.map((entry) => entry.id));
  return rows.filter((row) => (row.kind === 'activity' ? row.sourceIds.some((id) => kept.has(id)) : kept.has(row.id)));
}
function rowPrefix(row: ThreadRow, to: number, loaded: ReadonlyMap<string, ThreadEntry>): ThreadRow | undefined {
  if (row.kind !== 'activity' || row.from > to || row.to <= to) return undefined;
  const held = (id: string) => (loaded.get(id)?.seq ?? Number.POSITIVE_INFINITY) <= to;
  const sourceIds = row.sourceIds.filter(held);
  const blocks: ThreadBlock[] = [];
  for (const block of row.blocks) {
    if (block.kind === 'thought') {
      if (held(block.id)) blocks.push(block);
      continue;
    }
    const actions = block.actions.filter((item) => held(item.id));
    if (actions.length) blocks.push(actions.length === block.actions.length ? block : { ...block, ...(block.card ? { card: block.card } : {}), label: 'Earlier tools', state: activityState(actions), live: false, actions });
  }
  if (!sourceIds.length || !blocks.length) return undefined;
  const actions = blocks.flatMap((block) => (block.kind === 'tools' ? block.actions : []));
  return { kind: 'activity', id: row.id, from: row.from, to, sourceIds, label: EARLIER_ACTIVITY, state: activityState(actions), live: false, open: row.open, failed: row.failed.filter((failure) => held(failure.id)), blocks };
}
export class ThreadHistory {
  entries: ThreadEntry[] = [];
  rows: ThreadRow[] = [];
  sessionId?: string;
  hasMore = false;
  historical = false;
  rev?: string;
  unsupported = false;
  private lastPage?: ThreadSnapshotState & { rev: string };
  clear(sessionId?: string) {
    void ((this.entries = []), (this.rows = []), (this.sessionId = sessionId), (this.hasMore = false), (this.historical = false), (this.rev = undefined), (this.lastPage = undefined));
  }
  apply(page: { sessionId?: string; entries: ThreadEntry[]; hasMore: boolean; before?: number; presentation?: ThreadPresentation; rev?: string; unchanged?: boolean }): boolean {
    if (page.unchanged) {
      if (page.sessionId !== this.sessionId || !this.rev) return false;
      this.hasMore = page.hasMore;
      if (page.rev) {
        this.rev = page.rev;
        if (this.lastPage) this.lastPage = { ...this.lastPage, rev: page.rev, hasMore: page.hasMore };
      }
      return true;
    }
    if (page.sessionId !== this.sessionId) this.clear(page.sessionId);
    const latest = page.before === undefined;
    if (latest && this.historical) return true;
    this.unsupported = page.presentation?.version !== THREAD_MODEL_VERSION;
    const incoming = this.unsupported ? [] : (page.presentation?.rows ?? []);
    const first = page.entries[0]?.seq;
    const last = page.entries.at(-1)?.seq;
    const previous = this.entries.at(-1)?.seq;
    if (latest && (!page.hasMore || (last !== undefined && previous !== undefined && last < previous))) this.clear(page.sessionId);
    else if (latest && first !== undefined && previous !== undefined) {
      if (first > previous) {
        const ids = new Set(page.entries.map((e) => e.id));
        if (!this.entries.some((e) => ids.has(e.id))) this.clear(page.sessionId);
      } else {
        // Two different ids at one sequence conflict with any replacement there.
        const incomingIds = new Map<number, string | null>();
        for (const { seq, id } of page.entries) {
          const other = incomingIds.get(seq);
          incomingIds.set(seq, other === undefined || other === id ? id : null);
        }
        if (this.entries.some(({ seq, id }) => incomingIds.has(seq) && incomingIds.get(seq) !== id)) this.clear(page.sessionId);
      }
    }
    const old = latest && first !== undefined ? this.entries.filter((e) => e.seq < first) : this.entries;
    const loaded = new Map(old.map((e) => [e.id, e]));
    for (const entry of page.entries) loaded.set(entry.id, entry);
    this.entries = [...loaded.values()].sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id));
    if (latest) {
      const cut = Math.min(incoming[0]?.from ?? Infinity, first ?? Infinity);
      const held: ThreadRow[] = [];
      for (const row of this.rows)
        if (row.to < cut) held.push(row);
        else if (row.from < cut) {
          const prefix = rowPrefix(row, cut - 1, loaded);
          if (prefix) held.push(prefix);
        }
      this.rows = [...held, ...incoming];
    } else {
      const held = this.rows[0]?.from ?? Infinity;
      const earlier = incoming.flatMap((row) => {
        if (row.to < held) return [row];
        const prefix = rowPrefix(row, held - 1, loaded);
        return prefix ? [prefix] : [];
      });
      this.rows = [...earlier, ...this.rows];
    }
    if (latest && !page.entries.length) void ((this.entries = []), (this.rows = []));
    if (page.before !== undefined || !old.length) this.hasMore = page.hasMore;
    if (this.entries.length > 2000) {
      if (latest) void ((this.entries = this.entries.slice(-2000)), (this.hasMore = true));
      else void ((this.entries = this.entries.slice(0, 2000)), (this.historical = true));
      this.rows = rowsWithin(this.rows, this.entries);
    }
    if (latest && !this.historical)
      if (page.rev) {
        this.rev = page.rev;
        this.lastPage = {
          ...(page.sessionId !== undefined ? { sessionId: page.sessionId } : {}),
          entries: page.entries,
          hasMore: page.hasMore,
          ...(page.presentation !== undefined ? { presentation: page.presentation } : {}),
          rev: page.rev,
        };
      } else void ((this.rev = undefined), (this.lastPage = undefined));
    return true;
  }
  applyDelta(msg: ThreadDeltaPayload & { before?: number }): { ok: true; page: ThreadSnapshotState } | { ok: false } {
    if (msg.before !== undefined) return { ok: false };
    if (this.historical) return { ok: true, page: { sessionId: this.sessionId, entries: [], hasMore: this.hasMore } };
    if (!this.lastPage || this.lastPage.rev !== msg.baseRev) return { ok: false };
    const next = applyThreadDelta(this.lastPage, msg);
    return !next ? { ok: false } : (this.apply({ ...next, rev: next.rev }), { ok: true, page: next });
  }
}
