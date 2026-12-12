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

export interface WatchedThreadTarget {
  kind: 'local' | 'cloud';
  floorId: string | null;
  busy: boolean;
  local?: ThreadSession;
}

export interface ThreadWatchOptions {
  workerThreads: Pick<WorkerThreadReader, 'read' | 'sessionPaths' | 'sessionPathsSync' | 'childSession'>;
  resolveWorker(workerId: string): WatchedThreadTarget | undefined;
  readCloud?(workerId: string): Promise<ThreadPage> | undefined;
  send(clientId: string, msg: ThreadWatchMsg): void;
  /** The local worker's live state over the entries just read; the tracker revs only real changes. */
  live?(workerId: string, entries: ThreadPushMsg['entries'], session?: ThreadSession): Promise<ThreadLivePushMsg['live'] | undefined>;
  localCoalesceMs?: number;
  cloudCoalesceMs?: number;
  maxWatchesPerClient?: number;
}

interface ClientSubState {
  page?: ThreadSnapshotState & { rev: string };
  liveRev?: number;
}

interface WorkerWatch {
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
  /** Re-reads while the session file is missing; see pollMissing. */
  missingTimer?: NodeJS.Timeout;
  missingDelay?: number;
  reading: boolean;
  again: boolean;
  closed: boolean;
  lastDigest?: string;
}

const RECENT_KEYS_MAX = 64;
const RECENT_REVS_PER_KEY = 6;
const CLIENT_SEEDS_MAX = 16;

function toSnapshotState(page: ThreadPage): ThreadSnapshotState {
  const state: ThreadSnapshotState = {
    entries: page.entries,
    hasMore: page.hasMore,
  };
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
  if (target.kind === 'cloud') return 'cloud';
  const s = target.local;
  if (!s) return 'local:none';
  return `local:${s.sessionId}\0${s.cwd}\0${s.since ?? 0}\0${s.transcript ?? ''}`;
}

export function threadPageDigest(page: ThreadPage, busy: boolean): string {
  const parts = [page.sessionId ?? '', busy ? '1' : '0', page.hasMore ? '1' : '0', page.error ?? '', String(page.entries.length)];
  for (const e of page.entries) {
    const tail = (e.output ?? e.text ?? '').slice(-24);
    parts.push(
      `${e.id}:${e.seq}:${e.text?.length ?? -1}:${e.input?.length ?? -1}:${e.output?.length ?? -1}:${e.error ? 1 : 0}:${e.resultSeq ?? -1}:${e.images?.length ?? 0}:${e.at ?? -1}:${e.doneAt ?? -1}:${e.tookMs ?? -1}:${e.child ?? ''}:${tail}`,
    );
  }
  parts.push(threadPageRev(page));
  return parts.join('|');
}

export class ThreadWatchHub {
  private byWorker = new Map<string, WorkerWatch>();
  private byClient = new Map<string, Set<string>>();
  private readonly recentPages = new Map<string, Map<string, ThreadSnapshotState>>();
  private readonly clientSeeds = new Map<string, Map<string, { page: ThreadSnapshotState & { rev: string }; digest: string }>>();
  private readonly localCoalesceMs: number;
  private readonly cloudCoalesceMs: number;
  private readonly maxPerClient: number;
  private stopped = false;

  constructor(private readonly opts: ThreadWatchOptions) {
    this.localCoalesceMs = opts.localCoalesceMs ?? 60;
    this.cloudCoalesceMs = opts.cloudCoalesceMs ?? 50;
    this.maxPerClient = opts.maxWatchesPerClient ?? 16;
  }

  watch(clientId: string, workerId: string, on: boolean, child?: string, opts?: { have?: string }): boolean {
    if (this.stopped || !clientId || !workerId) return false;
    const key = watchKey(workerId, child);
    if (!on) {
      this.removeSubscription(clientId, key);
      return true;
    }
    const target = this.opts.resolveWorker(workerId);
    if (!target) {
      this.removeSubscription(clientId, workerId);
      return false;
    }

    let clientSet = this.byClient.get(clientId);
    if (!clientSet) {
      clientSet = new Set();
      this.byClient.set(clientId, clientSet);
    }
    clientSet.delete(key);
    while (clientSet.size >= this.maxPerClient) {
      const oldest = clientSet.values().next().value;
      if (!oldest) break;
      this.removeSubscription(clientId, oldest);
    }
    clientSet.add(key);

    let entry = this.byWorker.get(key);
    if (!entry) {
      entry = {
        workerId,
        ...(child ? { child } : {}),
        clients: new Set(),
        subs: new Map(),
        reading: false,
        again: false,
        closed: false,
      };
      this.byWorker.set(key, entry);
    }
    entry.clients.add(clientId);
    let sub = entry.subs.get(clientId);
    if (!sub) {
      sub = {};
      entry.subs.set(clientId, sub);
    }
    if (opts?.have) {
      const known = this.findKnownPage(clientId, key, opts.have);
      sub.page = known ? { ...known, rev: opts.have } : undefined;
    } else if (!sub.page) {
      const seed = this.clientSeeds.get(clientId)?.get(key);
      if (seed) {
        sub.page = seed.page;
        if (entry.clients.size <= 1) entry.lastDigest ??= seed.digest;
      }
    }
    if (!child) this.refreshBinding(entry, target, false);
    // Settings arrive here too, while the worker is idle, not only after its first change.
    this.schedule(entry, 0);
    return true;
  }

  /** Records the latest hydrated page from `thread.read` for a watcher so unchanged wakes never push a duplicate snapshot without starving other watchers. */
  seed(workerId: string, page: ThreadPage, busy: boolean, child?: string, clientId?: string): void {
    if (page.error) return;
    const key = watchKey(workerId, child);
    const state = toSnapshotState(page);
    const rev = threadPageRev(state);
    const digest = threadPageDigest(page, busy);
    this.rememberPage(key, rev, state);

    const record = { page: { ...state, rev }, digest };
    if (clientId) {
      let map = this.clientSeeds.get(clientId);
      if (!map) {
        map = new Map();
        this.clientSeeds.set(clientId, map);
      }
      setBounded(map, key, record, CLIENT_SEEDS_MAX);
    }

    const entry = this.byWorker.get(key);
    if (!entry || entry.closed) return;
    if (clientId && entry.clients.has(clientId)) {
      const sub = entry.subs.get(clientId) ?? {};
      sub.page = record.page;
      entry.subs.set(clientId, sub);
      if (entry.clients.size <= 1) entry.lastDigest ??= digest;
      return;
    }
    if (entry.clients.size > 1 || (clientId && !entry.clients.has(clientId))) return;
    entry.lastDigest ??= digest;
    const soleId = entry.clients.values().next().value;
    if (soleId) {
      const sub = entry.subs.get(soleId) ?? {};
      sub.page ??= record.page;
      entry.subs.set(soleId, sub);
    }
  }

  /** Builds a `thread.snapshot` (`unchanged` or full) or `thread.delta` reply to `thread.read` and updates this client's known revision. */
  prepareReadReply(clientId: string, workerId: string, request: string, page: ThreadPage, busy: boolean, opts?: { before?: number; child?: string; have?: string }): ThreadPushMsg | ThreadDeltaMsg {
    const before = opts?.before;
    const child = opts?.child;
    const reply = { t: 'thread.snapshot' as const, workerId, request, ...(before !== undefined ? { before } : {}), ...(child ? { child } : {}) };
    if (before !== undefined || page.error) {
      return { ...reply, ...page };
    }

    const key = watchKey(workerId, child);
    const state = toSnapshotState(page);
    const rev = threadPageRev(state);
    const have = opts?.have;

    const fullMsg = (): ThreadPushMsg => ({ ...reply, ...page, rev });

    if (have) {
      const prev = this.findKnownPage(clientId, key, have);
      if (have === rev && (!prev || sameSnapshotState(prev, state))) {
        this.seed(workerId, page, busy, child, clientId);
        return {
          ...reply,
          ...(page.sessionId ? { sessionId: page.sessionId } : {}),
          entries: [],
          hasMore: page.hasMore,
          rev,
          unchanged: true,
        };
      }
      if (prev) {
        const delta = diffThreadPage({ ...prev, rev: have }, state, rev);
        if (delta) {
          const deltaMsg: ThreadDeltaMsg = {
            t: 'thread.delta',
            workerId,
            request,
            ...(child ? { child } : {}),
            ...delta,
          };
          if (JSON.stringify(deltaMsg).length < JSON.stringify(fullMsg()).length) {
            this.seed(workerId, page, busy, child, clientId);
            return deltaMsg;
          }
        }
      }
    }

    this.seed(workerId, page, busy, child, clientId);
    return fullMsg();
  }

  /** Wakes watchers on worker status/turn/session transitions or CloudStream deltas. */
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

  /** A terminal repaint can change the streaming message or a running command's output alone. */
  screenChanged(workerId: string): void {
    if (this.stopped) return;
    for (const entry of this.byWorker.values()) {
      if (entry.workerId === workerId && !entry.child && entry.clients.size) this.schedule(entry, Math.max(100, this.localCoalesceMs));
    }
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
      if (this.byWorker.get(key) === entry) {
        this.teardown(entry);
        this.byWorker.delete(key);
      }
      this.recentPages.delete(key);
    }
  }

  watchedCount(clientId?: string): number {
    if (clientId !== undefined) return this.byClient.get(clientId)?.size ?? 0;
    return this.byWorker.size;
  }

  close(): void {
    this.stopped = true;
    for (const entry of this.byWorker.values()) this.teardown(entry);
    this.byWorker.clear();
    this.byClient.clear();
    this.recentPages.clear();
    this.clientSeeds.clear();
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
    entry.clients.delete(clientId);
    entry.subs.delete(clientId);
    if (!entry.clients.size) {
      this.teardown(entry);
      this.byWorker.delete(key);
    }
  }

  /** A child watch reads the subagent beside the worker's session, never an arbitrary session id. */
  private async targetFor(entry: WorkerWatch): Promise<WatchedThreadTarget | undefined> {
    const target = this.opts.resolveWorker(entry.workerId);
    if (!target || !entry.child || target.kind !== 'local' || !target.local) return target;
    const child = await this.opts.workerThreads.childSession(target.local, entry.child);
    return { ...target, local: child };
  }

  private refreshBinding(entry: WorkerWatch, target: WatchedThreadTarget, wakeOnRebind: boolean): void {
    const key = sessionKeyOf(target);
    const changedSession = entry.sessionKey !== undefined && entry.sessionKey !== key;
    if (changedSession) {
      this.closeWatchers(entry);
      this.resetEntryState(entry);
    }
    entry.kind = target.kind;
    entry.sessionKey = key;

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
      // A file first bound here may already hold lines its watcher never saw, so read it once.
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
          w.on('error', () => {
            this.closeDirWatcher(entry);
            this.schedule(entry, this.localCoalesceMs);
          });
          w.unref?.();
          entry.dirWatcher = w;
          entry.dirPath = wantDir;
          changed = true;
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
          w.on('error', () => {
            this.closeFileWatcher(entry);
            this.schedule(entry, this.localCoalesceMs);
          });
          w.unref?.();
          entry.fileWatcher = w;
          entry.filePath = wantFile;
          changed = true;
        } catch {
          // File disappeared mid-bind; directory watcher will catch recreation.
        }
      }
    }

    if (entry.filePath) this.clearMissing(entry);
    else this.pollMissing(entry);
    return changed;
  }

  /**
   * macOS delivers directory events through FSEvents, whose stream starts asynchronously and can drop a
   * folder or file created right after the watcher binds. Until the session file exists, re-read on a
   * backing-off timer so a new session still shows up without a later wake.
   */
  private pollMissing(entry: WorkerWatch): void {
    if (entry.missingTimer || entry.closed || this.stopped) return;
    const delay = Math.min((entry.missingDelay ?? MISSING_POLL_MIN_MS / 2) * 2, MISSING_POLL_MAX_MS);
    entry.missingDelay = delay;
    entry.missingTimer = setTimeout(() => {
      entry.missingTimer = undefined;
      this.schedule(entry, 0);
    }, delay);
    entry.missingTimer.unref?.();
  }

  private clearMissing(entry: WorkerWatch): void {
    if (entry.missingTimer) clearTimeout(entry.missingTimer);
    entry.missingTimer = undefined;
    entry.missingDelay = undefined;
  }

  private schedule(entry: WorkerWatch, delayMs: number): void {
    if (this.stopped || entry.closed || !entry.clients.size) return;
    if (entry.timer) return;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      void this.flush(entry);
    }, delayMs);
    entry.timer.unref?.();
  }

  private async flush(entry: WorkerWatch): Promise<void> {
    if (this.stopped || entry.closed || !entry.clients.size) return;
    if (entry.reading) {
      entry.again = true;
      return;
    }
    entry.reading = true;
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
      if (entry.sessionKey !== key) {
        this.closeWatchers(entry);
        this.resetEntryState(entry);
        entry.sessionKey = key;
        entry.kind = target.kind;
      }

      if (target.kind === 'local') {
        if (!target.local) {
          this.closeWatchers(entry);
          return;
        }
        entry.targetFileName = `${target.local.sessionId}.jsonl`;
        const paths = await this.opts.workerThreads.sessionPaths(target.local);
        if (this.stopped || entry.closed || !entry.clients.size) return;
        if (paths) this.applyPaths(entry, paths);
        const page = await this.opts.workerThreads.read(target.local, undefined, busy);
        if (this.stopped || entry.closed || !entry.clients.size) return;
        const after = await this.targetFor(entry);
        if (!after || sessionKeyOf(after) !== key || after.busy !== busy) {
          entry.again = true;
          return;
        }
        if (page.error && entry.lastDigest === undefined) return;
        await this.pushLive(entry, page, target.local);
        this.push(entry, page, busy);
        return;
      }

      const page = await this.opts.readCloud?.(entry.workerId);
      if (!page || this.stopped || entry.closed || !entry.clients.size) return;
      const after = this.opts.resolveWorker(entry.workerId);
      if (after?.kind !== 'cloud') return;
      if (after.busy !== busy) {
        entry.again = true;
        return;
      }
      if (page.error && entry.lastDigest === undefined) return;
      this.push(entry, page, busy);
    } finally {
      entry.reading = false;
      if (entry.again && !this.stopped && !entry.closed && entry.clients.size) {
        entry.again = false;
        this.schedule(entry, nextDelay);
      }
    }
  }

  private resetEntryState(entry: WorkerWatch): void {
    entry.lastDigest = undefined;
    for (const sub of entry.subs.values()) {
      sub.page = undefined;
      sub.liveRev = undefined;
    }
    const key = watchKey(entry.workerId, entry.child);
    this.recentPages.delete(key);
  }

  private rememberPage(key: string, rev: string, state: ThreadSnapshotState): void {
    let map = this.recentPages.get(key);
    if (!map) {
      map = new Map();
      setBounded(this.recentPages, key, map, RECENT_KEYS_MAX);
    }
    setBounded(map, rev, state, RECENT_REVS_PER_KEY);
  }

  private findKnownPage(clientId: string, key: string, rev: string): ThreadSnapshotState | undefined {
    const active = this.byWorker.get(key)?.subs.get(clientId)?.page;
    if (active && active.rev === rev) return active;
    const seeded = this.clientSeeds.get(clientId)?.get(key)?.page;
    if (seeded && seeded.rev === rev) return seeded;
    return this.recentPages.get(key)?.get(rev);
  }

  private async pushLive(entry: WorkerWatch, page: ThreadPage, session?: ThreadSession): Promise<void> {
    if (entry.child || !this.opts.live) return;
    const live = await this.opts.live(entry.workerId, page.entries, session);
    if (!live || this.stopped || entry.closed || !entry.clients.size) return;

    const msg: ThreadLivePushMsg = {
      t: 'thread.live',
      workerId: entry.workerId,
      ...(page.sessionId ? { sessionId: page.sessionId } : {}),
      live,
    };
    for (const clientId of entry.clients) {
      const sub = entry.subs.get(clientId);
      if (sub?.liveRev === live.rev) continue;
      if (sub) sub.liveRev = live.rev;
      else entry.subs.set(clientId, { liveRev: live.rev });
      this.opts.send(clientId, msg);
    }
  }

  private push(entry: WorkerWatch, page: ThreadPage, busy: boolean): void {
    const state = toSnapshotState(page);
    const rev = threadPageRev(state);
    const digest = threadPageDigest(page, busy);
    const key = watchKey(entry.workerId, entry.child);
    if (!page.error) this.rememberPage(key, rev, state);

    entry.lastDigest = digest;

    let fullMsg: ThreadPushMsg | undefined;
    let fullLen: number | undefined;
    const getFull = () =>
      (fullMsg ??= {
        t: 'thread.snapshot',
        workerId: entry.workerId,
        request: 'push',
        push: true,
        ...(entry.child ? { child: entry.child } : {}),
        ...page,
        ...(page.error ? {} : { rev }),
      });
    const getFullLen = () => (fullLen ??= JSON.stringify(getFull()).length);
    const byBaseRev = new Map<string, ThreadDeltaMsg | null>();

    for (const clientId of entry.clients) {
      const sub = entry.subs.get(clientId);
      const prev = sub?.page;
      // A client that already holds this page is skipped. An older `have` is still behind, even when this
      // read's digest matches the last push: that push may have gone to someone else, or this `have` replaced it.
      if (!page.error && prev && prev.rev === rev && sameSnapshotState(prev, state)) continue;

      let outgoing: ThreadPushMsg | ThreadDeltaMsg;
      if (!page.error && prev) {
        let cached = byBaseRev.get(prev.rev);
        if (cached === undefined) {
          const delta = diffThreadPage(prev, state, rev);
          if (delta) {
            const candidate: ThreadDeltaMsg = {
              t: 'thread.delta',
              workerId: entry.workerId,
              request: 'push',
              push: true,
              ...(entry.child ? { child: entry.child } : {}),
              ...delta,
            };
            cached = JSON.stringify(candidate).length < getFullLen() ? candidate : null;
          } else {
            cached = null;
          }
          byBaseRev.set(prev.rev, cached);
        }
        outgoing = cached ?? getFull();
      } else {
        outgoing = getFull();
      }

      if (!page.error) {
        if (sub) sub.page = { ...state, rev };
        else entry.subs.set(clientId, { page: { ...state, rev } });
      }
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
    this.closeFileWatcher(entry);
    this.closeDirWatcher(entry);
    this.clearMissing(entry);
  }

  private teardown(entry: WorkerWatch): void {
    entry.closed = true;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    this.closeWatchers(entry);
    entry.clients.clear();
    entry.subs.clear();
  }
}
