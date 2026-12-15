import { ORCHESTRATOR_ID } from '../shared/mission-control';
import type { ClientMsg, FloorRoster, ServerMsg, WorkerInfo } from '../shared/protocol';
import { isBusy } from '../shared/status';
import { BACKGROUND_LABEL, type ThreadLivePhase } from '../shared/thread-live';
import type { ThreadEntry } from '../shared/worker-thread';
import { rowsWithin, ThreadHistory } from './thread-history';
export const TEAM_THREAD_WORKERS = 6;
export const TEAM_THREAD_ENTRIES = 40;
export const TEAM_THREAD_CHARACTERS = 96_000;
export const TEAM_RECONCILE_INTERVAL = 15_000;
const FIELD_CHARACTERS = 16_000;
const READ_INTERVAL = 1000;
const READ_TIMEOUT = 8000;
export type TeamWatchSend = (msg: Extract<ClientMsg, { t: 'thread.watch' }>) => boolean;
export type TeamThreadMember = { worker: WorkerInfo; history: ThreadHistory; received: boolean; error: string; pending?: { request: string; at: number }; forceFull?: boolean; nextReadAt: number; lastAttemptAt: number };
export const teamThreadVisible = (active: boolean, connected: boolean, visible: boolean, expanded: boolean): boolean => active && connected && visible && expanded;
export class TeamThreadPaint {
  private key = '';
  changed(revision: number, connected: boolean, expanded: boolean, visible: boolean, force = false): boolean {
    if (!visible) return false;
    const key = `${revision}:${connected}:${expanded}`;
    return !force && key === this.key ? false : ((this.key = key), true);
  }
}
export const teamThreadChildren = (lead: string, workers: readonly WorkerInfo[]): WorkerInfo[] =>
  workers.filter((worker) => worker.id !== lead && worker.lead === lead && worker.kind === 'agent' && !worker.cloud).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
export type ActiveTeammate = { id: string; name: string; activity: string };
type OfficeRoster = { floor: string | null; workers: ReadonlyMap<string, WorkerInfo>; building: ReadonlyMap<string, FloorRoster> };
export function activeTeammates(lead: string, roster: OfficeRoster, owner: boolean): ActiveTeammate[] {
  if (!owner) return [];
  const workers = new Map(roster.workers);
  if (lead === ORCHESTRATOR_ID) {
    // The current floor's worker updates can precede their building-wide copies.
    for (const [floor, other] of roster.building) {
      if (floor === roster.floor) continue;
      for (const child of other.workers) if (child.lead === lead && !workers.has(child.id)) workers.set(child.id, child);
    }
  }
  return teamThreadChildren(lead, [...workers.values()])
    .filter((w) => !w.remote && !w.lost && isBusy(w.status))
    .map((w) => {
      const detail = w.activity?.trim() || w.task?.name.trim() || 'Working';
      const activity = w.status === 'needs_input' ? 'Needs you' : w.status === 'starting' ? 'Starting' : detail.replace(/\s+/g, ' ').slice(0, 96);
      return { id: w.id, name: w.name, activity };
    });
}
export function showOfficeTeam(current: boolean, blocked: boolean, phase?: ThreadLivePhase): boolean {
  return current && !blocked && phase?.kind !== 'blocked' && (phase?.kind !== 'operation' || phase.label === BACKGROUND_LABEL);
}
function boundedEntries(entries: readonly ThreadEntry[]): ThreadEntry[] {
  let remaining = TEAM_THREAD_CHARACTERS - 2;
  const kept: ThreadEntry[] = [];
  for (const entry of entries.slice(-TEAM_THREAD_ENTRIES).reverse()) {
    const bounded = { ...entry };
    for (const field of ['text', 'input', 'output'] as const) {
      const value = bounded[field];
      if (value && value.length > FIELD_CHARACTERS) bounded[field] = `${value.slice(0, FIELD_CHARACTERS - 40)}\n[…truncated; open the worker thread]`;
    }
    const size = JSON.stringify(bounded).length + 1;
    if (size > remaining) break;
    void (kept.push(bounded), (remaining -= size));
  }
  return kept.reverse();
}
export class TeamThread {
  readonly members = new Map<string, TeamThreadMember>();
  readonly watched = new Set<string>();
  total = 0;
  revision = 0;
  private scope = '';
  private lead = '';
  private enabled = false;
  private disposed = false;
  private nextWorker = 0;
  private nextReadAt = 0;
  sync(scope: string, lead: string, workers: readonly WorkerInfo[], sendWatch?: TeamWatchSend) {
    if (this.disposed) return;
    if (scope !== this.scope || lead !== this.lead) void (this.clear(), (this.scope = scope), (this.lead = lead));
    const children = teamThreadChildren(lead, workers);
    if (this.total !== children.length) this.revision++;
    this.total = children.length;
    const keep = new Set<string>();
    for (const worker of children.slice(0, TEAM_THREAD_WORKERS)) {
      keep.add(worker.id);
      let member = this.members.get(worker.id);
      if (!member || member.worker.sessionId !== worker.sessionId) {
        void ((member = { worker, history: new ThreadHistory(), received: false, error: '', nextReadAt: member?.nextReadAt ?? 0, lastAttemptAt: member?.lastAttemptAt ?? 0 }), this.members.set(worker.id, member));
        this.revision++;
      } else if (
        member.worker.name !== worker.name ||
        member.worker.status !== worker.status ||
        member.worker.activity !== worker.activity ||
        member.worker.title !== worker.title ||
        member.worker.task !== worker.task ||
        !!member.worker.lost !== !!worker.lost
      )
        this.revision++;
      member.worker = worker;
    }
    for (const id of this.members.keys()) if (!keep.has(id)) void (this.members.delete(id), this.revision++);
    if (sendWatch) this.syncWatches(sendWatch);
  }
  enable(on: boolean, sendWatch?: TeamWatchSend) {
    this.enabled = on && !this.disposed;
    if (!this.enabled) for (const member of this.members.values()) member.pending = undefined;
    if (sendWatch) this.syncWatches(sendWatch);
  }
  syncWatches(send: TeamWatchSend) {
    const desired = new Set<string>();
    if (this.enabled && !this.disposed) for (const member of this.members.values()) if (!member.worker.lost && member.worker.sessionId) desired.add(member.worker.id);
    for (const id of [...this.watched]) if (!desired.has(id)) void (send({ t: 'thread.watch', workerId: id, on: false }), this.watched.delete(id));
    for (const id of desired) {
      const member = this.members.get(id);
      const have = member && member.history.sessionId === member.worker.sessionId ? member.history.rev : undefined;
      if (!this.watched.has(id) && send({ t: 'thread.watch', workerId: id, on: true, ...(have ? { have } : {}) })) this.watched.add(id);
    }
  }
  resetWatches() {
    this.watched.clear();
  }
  read(now: number, send: (msg: Extract<ClientMsg, { t: 'thread.read' }>) => boolean, request: () => string) {
    if (!this.enabled) return;
    const members = [...this.members.values()];
    for (const member of members)
      if (member.pending && now - member.pending.at >= READ_TIMEOUT) {
        member.pending = undefined;
        if (member.error !== 'The office did not return this conversation.') this.revision++;
        void ((member.error = 'The office did not return this conversation.'), (member.nextReadAt = now + READ_INTERVAL));
      }
    if (now < this.nextReadAt) return;
    for (let offset = 0; offset < members.length; offset++) {
      const index = (this.nextWorker + offset) % members.length;
      const member = members[index];
      if (member.pending || member.worker.lost || !member.worker.sessionId) continue;
      const interval = member.received && !member.error ? TEAM_RECONCILE_INTERVAL : READ_INTERVAL;
      const readyAt = member.forceFull ? member.nextReadAt : Math.max(member.nextReadAt, member.lastAttemptAt ? member.lastAttemptAt + interval : 0);
      if (now < readyAt) continue;
      const id = request();
      void ((this.nextReadAt = now + READ_INTERVAL), (this.nextWorker = (index + 1) % members.length), (member.nextReadAt = now + READ_INTERVAL));
      const have = !member.forceFull && member.history.sessionId === member.worker.sessionId ? member.history.rev : undefined;
      if (send({ t: 'thread.read', workerId: member.worker.id, request: id, ...(have ? { have } : {}) })) void ((member.lastAttemptAt = now), (member.pending = { request: id, at: now }));
      else member.lastAttemptAt = 0;
      return;
    }
  }
  receive(msg: ServerMsg, now?: number): boolean {
    if (!this.enabled || (msg.t !== 'thread.snapshot' && msg.t !== 'thread.delta') || msg.before !== undefined) return false;
    const member = this.members.get(msg.workerId);
    if (!member) return false;
    const isPush = msg.push === true;
    const isReply = !!member.pending && member.pending.request === msg.request;
    if (!isPush && !isReply) return false;
    if (isPush && (member.worker.lost || !member.worker.sessionId)) return false;
    const msgError = msg.t === 'thread.snapshot' ? msg.error : (msg.error ?? undefined);
    if (!msgError && member.worker.sessionId && msg.sessionId !== member.worker.sessionId) {
      if (isReply) member.pending = undefined;
      return false;
    }
    member.pending = undefined;
    if (now !== undefined && !msgError) member.lastAttemptAt = now;
    if (member.error !== (msgError ?? '')) this.revision++;
    member.error = msgError ?? '';
    if (!msgError) {
      if (msg.t === 'thread.snapshot' && msg.unchanged) {
        if (!member.history.apply(msg)) return (member.forceFull = true), (member.nextReadAt = 0), true;
        member.forceFull = false;
        if (!member.received) this.revision++;
        return (member.received = true), true;
      }
      const previous = JSON.stringify([member.history.sessionId, member.history.entries, member.history.rows, member.history.hasMore]);
      if (msg.t === 'thread.delta') {
        const res = member.history.applyDelta(msg);
        if (!res.ok) return (member.forceFull = true), (member.nextReadAt = 0), true;
      } else member.history.apply(msg);
      member.forceFull = false;
      const entries = boundedEntries(member.history.entries);
      void ((member.history.hasMore = msg.hasMore || entries.length < member.history.entries.length), (member.history.entries = entries), (member.history.rows = rowsWithin(member.history.rows, entries)));
      if (!member.received || previous !== JSON.stringify([member.history.sessionId, member.history.entries, member.history.rows, member.history.hasMore])) this.revision++;
      member.received = true;
    }
    return true;
  }
  clear(sendWatch?: TeamWatchSend) {
    if (this.members.size || this.total) this.revision++;
    void (this.members.clear(), (this.total = 0), (this.nextWorker = 0));
    if (sendWatch) this.syncWatches(sendWatch);
  }
  dispose(sendWatch?: TeamWatchSend) {
    void (this.enable(false), this.clear(), (this.disposed = true));
    if (sendWatch) this.syncWatches(sendWatch);
    else this.watched.clear();
  }
}
