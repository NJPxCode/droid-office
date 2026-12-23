import { existsSync, watch as fsWatch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { ORCHESTRATOR_ID } from '../shared/mission-control.js';
import type { ServerMsg } from '../shared/protocol.js';
import { diffThreadPage, sameSnapshotState, threadPageRev, type ThreadSnapshotState } from '../shared/thread-delta.js';
import type { ThreadPage, ThreadSession, WorkerThreadReader } from './worker-thread.js';
export type ThreadPushMsg = Extract<ServerMsg, { t: 'thread.snapshot' }>;
export type ThreadDeltaMsg = Extract<ServerMsg, { t: 'thread.delta' }>;
export type ThreadLivePushMsg = Extract<ServerMsg, { t: 'thread.live' }>;
export type ThreadWatchMsg = ThreadPushMsg | ThreadDeltaMsg | ThreadLivePushMsg;
const watchKey = (workerId: string, child?: string) => (child ? `${workerId}\0${child}` : workerId);
export type WatchedThreadTarget = { kind: 'local' | 'cloud'; floorId: string | null; busy: boolean; local?: ThreadSession; cloudSessionId?: string };
export type ThreadWatchOptions = {
  workerThreads: Pick<WorkerThreadReader, 'read' | 'sessionPaths' | 'sessionPathsSync' | 'childSession'>;
  resolveWorker(workerId: string): WatchedThreadTarget | undefined;
  readCloud?(workerId: string): Promise<ThreadPage> | undefined;
  unwatch?(workerId: string): void;
  send(clientId: string, msg: ThreadWatchMsg): void;
  live?(workerId: string, entries: ThreadPushMsg['entries'], session?: ThreadSession): Promise<ThreadLivePushMsg['live'] | undefined>;
  localCoalesceMs?: number;
  cloudCoalesceMs?: number;
  maxWatchesPerClient?: number;
};
type ClientSubState = { page?: ThreadSnapshotState & { rev: string }; liveRev?: number };
type WorkerWatch = {
  workerId: string;
  child?: string;
  clients: Set<string>;
  subs: Map<string, ClientSubState>;
  kind?: 'local' | 'cloud';
  sessionKey?: string;
  targetFileName?: string;
  filePath?: string;
  fileWatcher?: FSWatcher;
  dirPath?: string;
  dirWatcher?: FSWatcher;
  timer?: NodeJS.Timeout;
  screenOnly?: boolean;
  workspaceTimer?: NodeJS.Timeout;
  missingTimer?: NodeJS.Timeout;
  missingDelay?: number;
  reading: boolean;
  again: boolean;
  closed: boolean;
  hasSnapshot?: boolean;
};
const RECENT_KEYS_MAX = 64;
const RECENT_REVS_PER_KEY = 6;
const CLIENT_SEEDS_MAX = 16;
function smallerDelta(delta: ThreadDeltaMsg, page: ThreadPage, fullLength: () => number): boolean {
  const length = JSON.stringify(delta).length;
  // JSON escaping can only increase these string lengths. Most appends are smaller than a few entries alone.
  let minimum = 0;
  for (const entry of page.entries) {
    minimum += entry.id.length + (entry.text?.length ?? 0) + (entry.input?.length ?? 0) + (entry.output?.length ?? 0);
    if (minimum > length) return true;
  }
  return length < fullLength();
}
function toSnapshotState(page: ThreadPage): ThreadSnapshotState {
  const state: ThreadSnapshotState = { entries: page.entries, hasMore: page.hasMore };
  if (page.sessionId !== undefined) state.sessionId = page.sessionId;
  if (page.presentation !== undefined) state.presentation = page.presentation;
  if (page.error !== undefined) state.error = page.error;
  return state;
}
function setBounded<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  while (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, value);
}
const MISSING_POLL_MIN_MS = 250;
const MISSING_POLL_MAX_MS = 5000;
function sessionKeyOf(target: WatchedThreadTarget): string {
  if (target.kind === 'cloud') return `cloud:${target.cloudSessionId ?? ''}`;
  const s = target.local;
  return !s ? 'local:none' : `local:${s.sessionId}\0${s.cwd}\0${s.since ?? 0}\0${s.transcript ?? ''}`;
}
export class ThreadWatchHub {
  private byWorker = new Map<string, WorkerWatch>();
  private byClient = new Map<string, Set<string>>();
  private readonly recentPages = new Map<string, Map<string, ThreadSnapshotState>>();
  private readonly clientSeeds = new Map<string, Map<string, ThreadSnapshotState & { rev: string }>>();
  private readonly localCoalesceMs: number;
  private readonly cloudCoalesceMs: number;
  private readonly maxPerClient: number;
  private stopped = false;
  constructor(private readonly opts: ThreadWatchOptions) {
    void ((this.localCoalesceMs = opts.localCoalesceMs ?? 60), (this.cloudCoalesceMs = opts.cloudCoalesceMs ?? 50), (this.maxPerClient = opts.maxWatchesPerClient ?? 16));
  }
  watch(clientId: string, workerId: string, on: boolean, child?: string, opts?: { have?: string }): boolean {
    if (this.stopped || !clientId || !workerId) return false;
    const key = watchKey(workerId, child);
    if (!on) return this.removeSubscription(clientId, key), true;
    const target = this.opts.resolveWorker(workerId);
    if (!target) return this.removeSubscription(clientId, workerId), false;
    let clientSet = this.byClient.get(clientId);
    if (!clientSet) void ((clientSet = new Set()), this.byClient.set(clientId, clientSet));
    clientSet.delete(key);
    while (clientSet.size >= this.maxPerClient) {
      const oldest = clientSet.values().next().value;
      if (!oldest) break;
      this.removeSubscription(clientId, oldest);
    }
    clientSet.add(key);
    let entry = this.byWorker.get(key);
    if (!entry) void ((entry = { workerId, ...(child ? { child } : {}), clients: new Set(), subs: new Map(), reading: false, again: false, closed: false }), this.byWorker.set(key, entry));
    entry.clients.add(clientId);
    let sub = entry.subs.get(clientId);
    if (!sub) void ((sub = {}), entry.subs.set(clientId, sub));
    if (opts?.have) {
      const known = this.findKnownPage(clientId, key, opts.have);
      sub.page = known ? { ...known, rev: opts.have } : undefined;
    } else if (!sub.page) {
      const seed = this.clientSeeds.get(clientId)?.get(key);
      if (seed) {
        sub.page = seed;
        if (entry.clients.size === 1) entry.hasSnapshot = true;
      }
    }
    if (!child) this.refreshBinding(entry, target, false);
    return this.schedule(entry, 0), true;
  }
  private seed(clientId: string, key: string, state: ThreadSnapshotState, rev: string): void {
    this.rememberPage(key, rev, state);
    const page = { ...state, rev };
    let map = this.clientSeeds.get(clientId);
    if (!map) void ((map = new Map()), this.clientSeeds.set(clientId, map));
    setBounded(map, key, page, CLIENT_SEEDS_MAX);
    const entry = this.byWorker.get(key);
    const sub = entry?.subs.get(clientId);
    if (!entry || entry.closed || !sub) return;
    sub.page = page;
    if (entry.clients.size === 1) entry.hasSnapshot = true;
  }
  prepareReadReply(clientId: string, workerId: string, request: string, page: ThreadPage, opts?: { before?: number; child?: string; have?: string }): ThreadPushMsg | ThreadDeltaMsg {
    const before = opts?.before;
    const child = opts?.child;
    const reply = { t: 'thread.snapshot' as const, workerId, request, ...(before !== undefined ? { before } : {}), ...(child ? { child } : {}) };
    if (before !== undefined) return { ...reply, ...page };
    const key = watchKey(workerId, child);
    if (page.error) {
      this.forgetBaseline(clientId, key);
      return { ...reply, ...page };
    }
    const state = toSnapshotState(page);
    const have = opts?.have;
    const prev = have ? this.findKnownPage(clientId, key, have) : undefined;
    const same = prev && sameSnapshotState(prev, state);
    const rev = have && same ? have : threadPageRev(state);
    this.seed(clientId, key, state, rev);
    const fullMsg = (): ThreadPushMsg => ({ ...reply, ...page, rev });
    if (have === rev && (!prev || same)) return { ...reply, ...(page.sessionId ? { sessionId: page.sessionId } : {}), entries: [], hasMore: page.hasMore, rev, unchanged: true };
    if (have && prev) {
      const delta = diffThreadPage({ ...prev, rev: have }, state, rev);
      if (delta) {
        const deltaMsg: ThreadDeltaMsg = { t: 'thread.delta', workerId, request, ...(child ? { child } : {}), ...delta };
        if (smallerDelta(deltaMsg, page, () => JSON.stringify(fullMsg()).length)) return deltaMsg;
      }
    }
    return fullMsg();
  }
  notifyWorker(workerId: string): void {
    if (this.stopped) return;
    const target = this.opts.resolveWorker(workerId);
    if (!target) {
      this.unwatchWorker(workerId);
      return;
    }
    for (const entry of this.byWorker.values()) {
      if (entry.workerId !== workerId || entry.closed || !entry.clients.size) continue;
      if (!entry.child) this.refreshBinding(entry, target, true);
      this.schedule(entry, target.kind === 'cloud' ? this.cloudCoalesceMs : this.localCoalesceMs);
    }
  }
  screenChanged(workerId: string): void {
    if (this.stopped) return;
    for (const entry of this.byWorker.values()) if (entry.workerId === workerId && !entry.child && entry.clients.size) this.schedule(entry, Math.max(100, this.localCoalesceMs), true);
  }
  unwatchClient(clientId: string, keepOrchestrator = false): void {
    if (!keepOrchestrator) this.clientSeeds.delete(clientId);
    const set = this.byClient.get(clientId);
    if (!set) return;
    for (const key of [...set]) {
      if (keepOrchestrator && key === ORCHESTRATOR_ID) continue;
      this.removeSubscription(clientId, key);
    }
  }
  unwatchWorker(workerId: string): void {
    for (const [key, entry] of [...this.byWorker]) {
      if (entry.workerId !== workerId) continue;
      for (const clientId of [...entry.clients]) this.removeSubscription(clientId, key);
      if (this.byWorker.get(key) === entry) void (this.teardown(entry), this.byWorker.delete(key));
      this.recentPages.delete(key);
    }
  }
  watchedCount(clientId?: string): number {
    return clientId !== undefined ? (this.byClient.get(clientId)?.size ?? 0) : this.byWorker.size;
  }
  close(): void {
    this.stopped = true;
    for (const entry of this.byWorker.values()) this.teardown(entry);
    void (this.byWorker.clear(), this.byClient.clear(), this.recentPages.clear(), this.clientSeeds.clear());
  }
  private removeSubscription(clientId: string, key: string): void {
    const set = this.byClient.get(clientId);
    if (set) {
      set.delete(key);
      if (!set.size) this.byClient.delete(clientId);
    }
    this.clientSeeds.get(clientId)?.delete(key);
    const entry = this.byWorker.get(key);
    if (!entry) return;
    void (entry.clients.delete(clientId), entry.subs.delete(clientId));
    if (!entry.clients.size) void (this.teardown(entry), this.byWorker.delete(key));
  }
  private async targetFor(entry: WorkerWatch): Promise<WatchedThreadTarget | undefined> {
    const target = this.opts.resolveWorker(entry.workerId);
    if (!target || !entry.child || target.kind !== 'local' || !target.local) return target;
    const child = await this.opts.workerThreads.childSession(target.local, entry.child);
    return { ...target, local: child };
  }
  private refreshBinding(entry: WorkerWatch, target: WatchedThreadTarget, wakeOnRebind: boolean): void {
    const key = sessionKeyOf(target);
    const changedSession = entry.sessionKey !== undefined && entry.sessionKey !== key;
    if (changedSession) void (this.closeWatchers(entry), this.resetEntryState(entry));
    void ((entry.kind = target.kind), (entry.sessionKey = key));
    if (target.kind !== 'local' || !target.local) {
      this.closeWatchers(entry);
      return;
    }
    entry.targetFileName = `${target.local.sessionId}.jsonl`;
    const syncPaths = this.opts.workerThreads.sessionPathsSync(target.local);
    if (syncPaths) this.applyPaths(entry, syncPaths);
    const expectedKey = key;
    void this.opts.workerThreads.sessionPaths(target.local).then((resolved) => {
      if (entry.closed || !entry.clients.size || entry.sessionKey !== expectedKey || !resolved) return;
      const hadFile = entry.filePath !== undefined;
      const rebound = this.applyPaths(entry, resolved);
      if (rebound && (wakeOnRebind || (!hadFile && entry.filePath))) this.schedule(entry, this.localCoalesceMs);
    });
  }
  private applyPaths(entry: WorkerWatch, paths: { file?: string; dir: string; root: string }): boolean {
    let changed = false;
    const wantDir = [paths.dir, paths.root, path.dirname(paths.root)].find((p) => existsSync(p));
    if (entry.dirPath !== wantDir) {
      this.closeDirWatcher(entry);
      if (wantDir) {
        try {
          const w = fsWatch(wantDir, (_event, filename) => {
            if (entry.closed) return;
            const name = typeof filename === 'string' ? filename : undefined;
            if (wantDir === paths.dir && name && entry.targetFileName && name !== entry.targetFileName) return;
            this.schedule(entry, this.localCoalesceMs);
          });
          void (w.on('error', () => void (this.closeDirWatcher(entry), this.schedule(entry, this.localCoalesceMs))), w.unref?.(), (entry.dirWatcher = w), (entry.dirPath = wantDir), (changed = true));
        } catch {
          // Directory disappeared mid-bind; next notification or parent wake retries.
        }
      }
    }
    const wantFile = paths.file && existsSync(paths.file) ? paths.file : undefined;
    if (entry.filePath !== wantFile) {
      this.closeFileWatcher(entry);
      if (wantFile) {
        try {
          const w = fsWatch(wantFile, (event) => {
            if (entry.closed) return;
            if (event === 'rename') this.closeFileWatcher(entry);
            this.schedule(entry, this.localCoalesceMs);
          });
          void (w.on('error', () => void (this.closeFileWatcher(entry), this.schedule(entry, this.localCoalesceMs))), w.unref?.(), (entry.fileWatcher = w), (entry.filePath = wantFile), (changed = true));
        } catch {
          // File disappeared mid-bind; directory watcher will catch recreation.
        }
      }
    }
    if (entry.filePath) this.clearMissing(entry);
    else this.pollMissing(entry);
    return changed;
  }
  private pollMissing(entry: WorkerWatch): void {
    if (entry.missingTimer || entry.closed || this.stopped) return;
    const delay = Math.min((entry.missingDelay ?? MISSING_POLL_MIN_MS / 2) * 2, MISSING_POLL_MAX_MS);
    void ((entry.missingDelay = delay), (entry.missingTimer = setTimeout(() => void ((entry.missingTimer = undefined), this.schedule(entry, 0)), delay)), entry.missingTimer.unref?.());
  }
  private clearMissing(entry: WorkerWatch): void {
    if (entry.missingTimer) clearTimeout(entry.missingTimer);
    void ((entry.missingTimer = undefined), (entry.missingDelay = undefined));
  }
  private schedule(entry: WorkerWatch, delayMs: number, screenOnly = false): void {
    if (this.stopped || entry.closed || !entry.clients.size) return;
    // A file or session notification always wins over a coalesced repaint.
    if (!entry.timer || !screenOnly) entry.screenOnly = screenOnly;
    if (entry.timer) return;
    void ((entry.timer = setTimeout(() => void ((entry.timer = undefined), void this.flush(entry)), delayMs)), entry.timer.unref?.());
  }
  private async flush(entry: WorkerWatch): Promise<void> {
    if (this.stopped || entry.closed || !entry.clients.size) return;
    if (entry.reading) {
      entry.again = true;
      return;
    }
    entry.reading = true;
    const screenOnly = entry.screenOnly;
    let nextDelay = this.localCoalesceMs;
    try {
      const target = await this.targetFor(entry);
      if (!target) {
        this.unwatchWorker(entry.workerId);
        return;
      }
      nextDelay = target.kind === 'cloud' ? this.cloudCoalesceMs : this.localCoalesceMs;
      const busy = target.busy;
      const key = sessionKeyOf(target);
      if (entry.sessionKey !== key) void (this.closeWatchers(entry), this.resetEntryState(entry), (entry.sessionKey = key), (entry.kind = target.kind));
      if (target.kind === 'local') {
        if (!target.local) {
          this.closeWatchers(entry);
          return;
        }
        entry.targetFileName = `${target.local.sessionId}.jsonl`;
        const paths = await this.opts.workerThreads.sessionPaths(target.local);
        if (this.stopped || entry.closed || !entry.clients.size) return;
        if (paths) this.applyPaths(entry, paths);
        let recheckMs: number | undefined;
        const page = await this.opts.workerThreads.read(target.local, undefined, busy, screenOnly ? (ms) => (recheckMs = ms) : undefined);
        if (this.stopped || entry.closed || !entry.clients.size) return;
        const after = await this.targetFor(entry);
        if (!after || sessionKeyOf(after) !== key || after.busy !== busy) {
          entry.again = true;
          return;
        }
        if (this.stopped || entry.closed) return;
        // The last repaint may be followed by silence. Finish its deferred
        // anchor check even then, without delaying intermediate live updates.
        clearTimeout(entry.workspaceTimer);
        if (recheckMs !== undefined) entry.workspaceTimer = setTimeout(() => this.schedule(entry, 0), recheckMs).unref();
        if (page.error && !entry.hasSnapshot) return;
        await this.publish(entry, page, target);
        return;
      }
      const page = await this.opts.readCloud?.(entry.workerId);
      if (!page || this.stopped || entry.closed || !entry.clients.size) return;
      const after = this.opts.resolveWorker(entry.workerId);
      if (after?.kind !== 'cloud') return;
      if (sessionKeyOf(after) !== key || after.busy !== busy) {
        entry.again = true;
        return;
      }
      if (target.cloudSessionId && !page.error && page.sessionId !== target.cloudSessionId) return;
      await this.publish(entry, page, target);
    } finally {
      entry.reading = false;
      if (entry.again && !this.stopped && !entry.closed && entry.clients.size) void ((entry.again = false), this.schedule(entry, nextDelay));
    }
  }
  private resetEntryState(entry: WorkerWatch): void {
    entry.hasSnapshot = false;
    for (const sub of entry.subs.values()) void ((sub.page = undefined), (sub.liveRev = undefined));
    const key = watchKey(entry.workerId, entry.child);
    this.recentPages.delete(key);
  }
  private rememberPage(key: string, rev: string, state: ThreadSnapshotState): void {
    let map = this.recentPages.get(key);
    if (!map) void ((map = new Map()), setBounded(this.recentPages, key, map, RECENT_KEYS_MAX));
    setBounded(map, rev, state, RECENT_REVS_PER_KEY);
  }
  private forgetBaseline(clientId: string, key: string): void {
    this.clientSeeds.get(clientId)?.delete(key);
    const sub = this.byWorker.get(key)?.subs.get(clientId);
    if (sub) sub.page = undefined;
  }
  private findKnownPage(clientId: string, key: string, rev: string): ThreadSnapshotState | undefined {
    const active = this.byWorker.get(key)?.subs.get(clientId)?.page;
    if (active && active.rev === rev) return active;
    const seeded = this.clientSeeds.get(clientId)?.get(key);
    return seeded && seeded.rev === rev ? seeded : this.recentPages.get(key)?.get(rev);
  }
  private async publish(entry: WorkerWatch, page: ThreadPage, target: WatchedThreadTarget): Promise<void> {
    if (entry.closed || this.stopped) return;
    if (!entry.child && this.opts.live) {
      const key = sessionKeyOf(target);
      const live = await this.opts.live(entry.workerId, page.entries, target.local);
      if (this.stopped || entry.closed || !entry.clients.size) return;
      const current = this.opts.resolveWorker(entry.workerId);
      if (!current || entry.sessionKey !== key || sessionKeyOf(current) !== key || current.busy !== target.busy) {
        entry.again = true;
        return;
      }
      if (live) {
        const sessionId = page.error && target.kind === 'cloud' ? target.cloudSessionId : page.sessionId;
        const msg: ThreadLivePushMsg = { t: 'thread.live', workerId: entry.workerId, ...(sessionId ? { sessionId } : {}), live };
        for (const clientId of entry.clients) {
          const sub = entry.subs.get(clientId);
          if (sub?.liveRev === live.rev) continue;
          if (sub) sub.liveRev = live.rev;
          else entry.subs.set(clientId, { liveRev: live.rev });
          this.opts.send(clientId, msg);
        }
      }
    }
    if (!page.error || entry.hasSnapshot) this.push(entry, page);
  }
  private push(entry: WorkerWatch, page: ThreadPage): void {
    const state = toSnapshotState(page);
    entry.hasSnapshot = true;
    // A screen repaint often changes only the live overlay. Don't hash the
    // transcript until at least one subscriber needs a new revision.
    let rev: string | undefined;
    let fullMsg: ThreadPushMsg | undefined;
    let fullLen: number | undefined;
    const getFull = () => (fullMsg ??= { t: 'thread.snapshot', workerId: entry.workerId, request: 'push', push: true, ...(entry.child ? { child: entry.child } : {}), ...page, ...(page.error ? {} : { rev }) });
    const getFullLen = () => (fullLen ??= JSON.stringify(getFull()).length);
    const byBaseRev = new Map<string, ThreadDeltaMsg | null>();
    for (const clientId of entry.clients) {
      const sub = entry.subs.get(clientId);
      const prev = sub?.page;
      if (!page.error && prev && sameSnapshotState(prev, state)) continue;
      if (!rev && !page.error) {
        rev = threadPageRev(state);
        this.rememberPage(watchKey(entry.workerId, entry.child), rev, state);
      }
      let outgoing: ThreadPushMsg | ThreadDeltaMsg;
      if (rev && prev) {
        let cached = byBaseRev.get(prev.rev);
        if (cached === undefined) {
          const delta = diffThreadPage(prev, state, rev);
          if (delta) {
            const candidate: ThreadDeltaMsg = { t: 'thread.delta', workerId: entry.workerId, request: 'push', push: true, ...(entry.child ? { child: entry.child } : {}), ...delta };
            cached = smallerDelta(candidate, page, getFullLen) ? candidate : null;
          } else cached = null;
          byBaseRev.set(prev.rev, cached);
        }
        outgoing = cached ?? getFull();
      } else outgoing = getFull();
      if (!rev) this.forgetBaseline(clientId, watchKey(entry.workerId, entry.child));
      else if (sub) sub.page = { ...state, rev };
      else entry.subs.set(clientId, { page: { ...state, rev } });
      this.opts.send(clientId, outgoing);
    }
  }
  private closeFileWatcher(entry: WorkerWatch): void {
    if (entry.fileWatcher) {
      try {
        entry.fileWatcher.close();
      } catch {
        // already closed
      }
      entry.fileWatcher = undefined;
    }
    entry.filePath = undefined;
  }
  private closeDirWatcher(entry: WorkerWatch): void {
    if (entry.dirWatcher) {
      try {
        entry.dirWatcher.close();
      } catch {
        // already closed
      }
      entry.dirWatcher = undefined;
    }
    entry.dirPath = undefined;
  }
  private closeWatchers(entry: WorkerWatch): void {
    clearTimeout(entry.workspaceTimer);
    void (this.closeFileWatcher(entry), this.closeDirWatcher(entry), this.clearMissing(entry));
  }
  private teardown(entry: WorkerWatch): void {
    entry.closed = true;
    if (!entry.child) this.opts.unwatch?.(entry.workerId);
    if (entry.timer) void (clearTimeout(entry.timer), (entry.timer = undefined));
    void (this.closeWatchers(entry), entry.clients.clear(), entry.subs.clear());
  }
}
