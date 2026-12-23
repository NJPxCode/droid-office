import { type DroidPendingGroup, type DroidPendingSnapshot, type DroidQueued, showsAs } from './droid-queue.js';
import { IMAGE_PLACEHOLDER } from './thread-presentation.js';
import type { ThreadEntry } from './worker-thread.js';
export type QueuedPrompt = { id: number; text: string; hasImage: boolean; after: number; at: number; group?: DroidPendingGroup; seen?: number };
export type QueuedView = { key: string; text: string; hasImage: boolean; preview: boolean; more: number };
export type PendingPanelItem = QueuedView & { group: DroidPendingGroup; index: number };
export type PendingPanel = { steering: PendingPanelItem[]; queued: PendingPanelItem[]; moreSteering: number; moreQueued: number; reviewActive: boolean };
export const QUEUE_GRACE_MS = 4000;
const groupOf = (item: Pick<QueuedPrompt, 'group'>): DroidPendingGroup => (item.group === 'steering' ? 'steering' : 'queued');
const IMAGE_ONLY_ROW = /^Image 1: (?:\/|[A-Za-z]:[\\/]).+/;
const matchesPendingRow = (row: DroidQueued, item: Pick<QueuedPrompt, 'text' | 'hasImage'>): boolean => (item.text ? showsAs(row, item.text) : item.hasImage && IMAGE_ONLY_ROW.test(row.text));
const receiptId = (key: string): number | undefined => {
  if (!key.startsWith('sent:')) return undefined;
  const id = Number(key.slice(5));
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
};
export class ThreadQueue {
  private session?: string;
  private serial = 0;
  private consumed = new Set<string>();
  private items: QueuedPrompt[] = [];
  sequence = -1;
  constructor(saved?: unknown) {
    if (!saved || typeof saved !== 'object') return;
    const state = saved as Record<string, unknown>;
    if (typeof state.session !== 'string' || !Number.isSafeInteger(state.sequence) || !Array.isArray(state.items) || !Array.isArray(state.consumed)) return;
    void ((this.session = state.session), (this.sequence = state.sequence as number));
    this.items = state.items.slice(0, 32).flatMap((value: unknown) => {
      if (!value || typeof value !== 'object') return [];
      const item = value as Record<string, unknown>;
      if (!Number.isSafeInteger(item.id) || typeof item.text !== 'string' || item.text.length > 20000 || typeof item.hasImage !== 'boolean' || !Number.isSafeInteger(item.after)) return [];
      const group: DroidPendingGroup | undefined = item.group === 'steering' ? 'steering' : undefined;
      return [{ id: item.id as number, text: item.text, hasImage: item.hasImage, after: item.after as number, at: Number.isSafeInteger(item.at) ? (item.at as number) : 0, ...(group ? { group } : {}) }];
    });
    void ((this.serial = Math.max(0, ...this.items.map((item) => item.id))), (this.consumed = new Set(state.consumed.filter((id): id is string => typeof id === 'string').slice(0, 2000))));
  }
  toJSON() {
    return { session: this.session, sequence: this.sequence, items: this.items.map(({ seen: _, group, ...item }) => (group === 'steering' ? { ...item, group } : item)), consumed: [...this.consumed] };
  }
  clear(): void {
    void ((this.items = []), this.consumed.clear());
  }
  removeKey(key: string): void {
    const id = receiptId(key);
    if (id === undefined) return;
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx >= 0) this.items.splice(idx, 1);
    if (!this.items.length) this.consumed.clear();
  }
  promoteKey(key: string, now = Date.now()): void {
    const id = receiptId(key);
    if (id === undefined) return;
    const item = this.items.find((it) => it.id === id);
    if (!item) return;
    void ((item.group = 'steering'), (item.seen = undefined), (item.at = now));
  }
  get pending(): readonly QueuedPrompt[] {
    return this.items;
  }
  sent(text: string, hasImage: boolean, after = this.sequence, at = Date.now(), group: DroidPendingGroup = 'queued'): void {
    void (this.items.push({ id: ++this.serial, text, hasImage, after, at, ...(group === 'steering' ? { group } : {}) }), (this.items = this.items.slice(-32)));
  }
  sync(session: string | undefined, entries: readonly ThreadEntry[]): readonly QueuedPrompt[] {
    if (session && this.session && session !== this.session) void ((this.items = []), this.consumed.clear(), (this.sequence = -1));
    if (session) this.session = session;
    for (const entry of entries) this.sequence = Math.max(this.sequence, entry.seq);
    if (!this.items.length) return this.consumed.clear(), this.items;
    for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) {
      if (entry.role !== 'user' || this.consumed.has(entry.id)) continue;
      let matched = false;
      for (let start = 0; start < this.items.length && !matched; start++) {
        let joined = '';
        for (let end = start; end < this.items.length; end++) {
          const item = this.items[end];
          if (entry.seq <= item.after) break;
          joined += item.text;
          const match = item.text
            ? entry.kind === 'text' && entry.text?.trim() === joined
            : start === end && item.hasImage && ((entry.kind === 'notice' && entry.text === IMAGE_PLACEHOLDER) || (entry.kind === 'text' && !entry.text?.trim() && !!entry.images?.length));
          if (match) {
            void (this.items.splice(start, end - start + 1), this.consumed.add(entry.id), (matched = true));
            break;
          }
          if (!item.text) break;
        }
      }
    }
    if (!this.items.length) this.consumed.clear();
    return this.items;
  }
  shown(droid: readonly DroidQueued[] | undefined, now = Date.now()): QueuedView[] {
    const own = (item: QueuedPrompt): QueuedView => ({ key: `sent:${item.id}`, text: item.text, hasImage: item.hasImage, preview: false, more: 0 });
    if (!droid) return this.items.map(own);
    const used = new Set<QueuedPrompt>();
    const out: QueuedView[] = droid.map((row, i) => {
      const item = this.items.find((it) => !used.has(it) && showsAs(row, it.text));
      return !item ? { key: `droid:${i}:${row.text}`, text: row.text, hasImage: false, preview: row.cut || row.more > 0, more: row.more } : (used.add(item), (item.seen = now), own(item));
    });
    this.items = this.items.filter((item) => used.has(item) || now - Math.max(item.at, item.seen ?? 0) < QUEUE_GRACE_MS);
    for (const item of this.items) if (!used.has(item)) out.push(own(item));
    if (!this.items.length) this.consumed.clear();
    return out;
  }
  panel(droid: DroidPendingSnapshot | undefined, now = Date.now()): PendingPanel {
    const own = (item: QueuedPrompt, group: DroidPendingGroup): Omit<PendingPanelItem, 'index'> => ({ key: `sent:${item.id}`, text: item.text, hasImage: item.hasImage, preview: false, more: 0, group });
    if (!droid) {
      const steering = this.items.filter((it) => groupOf(it) === 'steering').map((it, i) => ({ ...own(it, 'steering'), index: i + 1 }));
      const queued = this.items.filter((it) => groupOf(it) === 'queued').map((it, i) => ({ ...own(it, 'queued'), index: i + 1 }));
      return { steering, queued, moreSteering: 0, moreQueued: 0, reviewActive: false };
    }
    const used = new Set<QueuedPrompt>();
    const matchedByRow = new Array<QueuedPrompt | undefined>(droid.items.length);
    droid.items.forEach((row, i) => {
      const item = this.items.find((it) => !used.has(it) && groupOf(it) === row.group && matchesPendingRow(row, it));
      if (item) void (used.add(item), (matchedByRow[i] = item));
    });
    const unmatchedRows = droid.items.map((row, i) => ({ row, i })).filter(({ i }) => !matchedByRow[i]);
    for (const { row, i } of unmatchedRows) {
      const candidates = this.items.filter((it) => {
        if (used.has(it)) return false;
        const orig = groupOf(it);
        return (orig === 'steering' && droid.moreSteering > 0) || (orig === 'queued' && droid.moreQueued > 0) ? false : matchesPendingRow(row, it);
      });
      if (candidates.length !== 1) continue;
      const candidate = candidates[0];
      const matchingRows = unmatchedRows.filter((u) => matchesPendingRow(u.row, candidate));
      if (matchingRows.length !== 1) continue;
      void (used.add(candidate), (matchedByRow[i] = candidate));
    }
    const steeringRaw: Omit<PendingPanelItem, 'index'>[] = [];
    const queuedRaw: Omit<PendingPanelItem, 'index'>[] = [];
    droid.items.forEach((row, i) => {
      const item = matchedByRow[i];
      const view: Omit<PendingPanelItem, 'index'> = item ? own(item, row.group) : { key: `${row.group}:${i}:${row.text}`, text: row.text, hasImage: false, preview: row.cut || row.more > 0, more: row.more, group: row.group };
      if (item) void ((item.seen = now), (item.group = row.group === 'steering' ? 'steering' : undefined));
      if (row.group === 'steering') steeringRaw.push(view);
      else queuedRaw.push(view);
    });
    this.items = this.items.filter((item) => {
      if (used.has(item)) return true;
      const g = groupOf(item);
      return g === 'steering' && droid.moreSteering > 0 ? true : g === 'queued' && droid.moreQueued > 0 ? true : now - Math.max(item.at, item.seen ?? 0) < QUEUE_GRACE_MS;
    });
    for (const item of this.items) {
      if (used.has(item)) continue;
      const g = groupOf(item);
      if (g === 'steering' && droid.moreSteering > 0) continue;
      if (g === 'queued' && droid.moreQueued > 0) continue;
      const view = own(item, g);
      if (g === 'steering') steeringRaw.push(view);
      else queuedRaw.push(view);
    }
    if (!this.items.length) this.consumed.clear();
    return { steering: steeringRaw.map((it, i) => ({ ...it, index: i + 1 })), queued: queuedRaw.map((it, i) => ({ ...it, index: i + 1 })), moreSteering: droid.moreSteering, moreQueued: droid.moreQueued, reviewActive: droid.reviewActive };
  }
}
