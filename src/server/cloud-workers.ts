import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CLOUD_SCREEN_COLS, CLOUD_SCREEN_ROWS, type CloudScreenFrame } from '../shared/cloud-screen.js';
import type { CloudTurn, CloudWorker } from '../shared/factory-cloud.js';
import type { AgentEffort, WorkerInfo, WorkerStatus } from '../shared/protocol.js';
import { isAgentEffort } from '../shared/protocol.js';
import { DESK_BY_ID } from '../shared/layout.js';
import { DropStore } from './drops.js';
import { pickUniqueWorkerName } from './floor-watch.js';
import { clockWork } from './workers.js';
const FILE = 'cloud-workers.json';
const LIVE: readonly (keyof WorkerInfo)[] = ['open', 'contextPercent'];
export type CloudSeating = { deskTaken(deskId: string): boolean; names(): Iterable<string>; liveNamesElsewhere?(): Iterable<string>; allNamesElsewhere?(): Iterable<string>; pool: { names: readonly string[]; colors: readonly string[] } };
export type CloudEvents = { update(info: WorkerInfo): void; remove(workerId: string): void; screen?(workerId: string, frame: CloudScreenFrame): void; watches?(clientId: string): boolean };
type Cloudie = { info: WorkerInfo; turn: CloudTurn; seen?: { count: number; updatedAt: number }; polledAt: number; sent: string; screen?: { frame: CloudScreenFrame; json: string } };
type Saved = { info: WorkerInfo; turn?: CloudTurn };
export type NewCloudWorker = { deskId: string; by: string; sessionId: string; cloud: CloudWorker; prompt?: string; model?: string; effort?: AgentEffort };
export class CloudWorkers {
  private workers = new Map<string, Cloudie>();
  private held = new Set<string>();
  private subscribers = new Map<string, Set<string>>();
  private file: string;
  private savedJson = '';
  private stopped = false;
  readonly drops: DropStore;
  constructor(
    readonly dataDir: string,
    private seating: CloudSeating,
    private events: CloudEvents,
  ) {
    void ((this.file = path.join(dataDir, FILE)), (this.drops = new DropStore(dataDir)), this.restore());
  }
  list(): WorkerInfo[] {
    return [...this.workers.values()].map((w) => w.info);
  }
  get hiring() {
    return this.held.size > 0;
  }
  stop() {
    void ((this.stopped = true), this.workers.clear(), this.held.clear(), this.subscribers.clear());
  }
  get(id: string): WorkerInfo | undefined {
    return this.workers.get(id)?.info;
  }
  turn(id: string): CloudTurn | undefined {
    return this.workers.get(id)?.turn;
  }
  deskTaken(deskId: string): boolean {
    if (this.held.has(deskId)) return true;
    for (const w of this.workers.values()) if (w.info.deskId === deskId) return true;
    return false;
  }
  names(): string[] {
    return [...this.workers.values()].map((w) => w.info.name);
  }
  seatRefusal(deskId: string): string | undefined {
    const seat = DESK_BY_ID.get(deskId);
    return !seat ? 'Unknown desk' : this.deskTaken(deskId) || this.seating.deskTaken(deskId) ? `That ${seat.beanbag ? 'bean bag' : 'desk'} is taken` : undefined;
  }
  hold(deskId: string): string | undefined {
    const why = this.seatRefusal(deskId);
    return why ? why : (this.held.add(deskId), undefined);
  }
  release(deskId: string) {
    this.held.delete(deskId);
  }
  add(n: NewCloudWorker): WorkerInfo {
    if (this.stopped) throw new Error('The floor closed during the hire');
    this.held.delete(n.deskId);
    const { names, colors } = this.seating.pool;
    const name = pickUniqueWorkerName(names, [...this.seating.names(), ...this.names()], this.seating.liveNamesElsewhere?.() ?? [], this.seating.allNamesElsewhere?.() ?? []);
    const prompt = n.prompt?.trim() || undefined;
    const info: WorkerInfo = {
      id: randomBytes(6).toString('hex'),
      kind: 'cloud',
      model: n.model,
      effort: n.effort,
      activeModel: n.model,
      activeEffort: n.effort,
      deskId: n.deskId,
      name,
      color: colors[Math.floor(Math.random() * colors.length)],
      status: prompt ? 'starting' : 'idle',
      acked: true,
      createdBy: n.by,
      createdAt: Date.now(),
      prompt,
      sessionId: n.sessionId,
      cols: CLOUD_SCREEN_COLS,
      rows: CLOUD_SCREEN_ROWS,
      open: false,
      activity: prompt ? (prompt.length > 80 ? `${prompt.slice(0, 79)}…` : prompt) : 'Ready for a first prompt',
      cloud: n.cloud,
    };
    const w: Cloudie = { info, turn: {}, polledAt: 0, sent: '' };
    return this.workers.set(info.id, w), this.emit(w), info;
  }
  update(id: string, fn: (info: WorkerInfo, w: { turn: CloudTurn; seen?: { count: number; updatedAt: number } }) => void): WorkerInfo | undefined {
    const w = this.workers.get(id);
    return !w ? undefined : (fn(w.info, w), this.emit(w), w.info);
  }
  polled(id: string, seen: { count: number; updatedAt: number } | undefined, turn: CloudTurn, at: number) {
    const w = this.workers.get(id);
    if (!w) return;
    w.polledAt = at;
    if (seen) w.seen = seen;
    w.turn = turn;
  }
  polledAt(id: string): number {
    return this.workers.get(id)?.polledAt ?? 0;
  }
  seen(id: string): { count: number; updatedAt: number } | undefined {
    return this.workers.get(id)?.seen;
  }
  setScreen(id: string, frame: CloudScreenFrame) {
    const w = this.workers.get(id);
    if (!w) return;
    const json = JSON.stringify(frame);
    if (w.screen?.json === json) return;
    void ((w.screen = { frame, json }), this.events.screen?.(id, frame));
  }
  fullScreens(): { workerId: string; frame: CloudScreenFrame }[] {
    return [...this.workers.values()].flatMap((w) => (w.screen ? [{ workerId: w.info.id, frame: w.screen.frame }] : []));
  }
  setStatus(id: string, status: WorkerStatus) {
    const w = this.workers.get(id);
    if (!w || w.info.status === status) return;
    void (clockWork(w.info, status), (w.info.status = status));
    if (status !== 'working' && status !== 'needs_input') w.info.action = undefined;
    if (status === 'done' || status === 'needs_input') void ((w.info.acked = status === 'done' && w.info.open), (w.info.waitingSince = Date.now()));
    else w.info.acked = true;
    this.emit(w);
  }
  remove(id: string): WorkerInfo | undefined {
    const w = this.workers.get(id);
    return !w ? undefined : (this.workers.delete(id), this.subscribers.delete(id), this.drops.remove(id), this.events.remove(id), this.persist(), w.info);
  }
  attach(id: string, clientId: string, watch = this.events.watches?.(clientId) ?? true): boolean {
    const w = this.workers.get(id);
    if (!w) return false;
    if (!watch) return true;
    let subs = this.subscribers.get(id);
    if (!subs) this.subscribers.set(id, (subs = new Set()));
    subs.add(clientId);
    if (!w.info.open || !w.info.acked) void ((w.info.open = true), (w.info.acked = true), this.emit(w));
    return true;
  }
  detach(id: string, clientId: string) {
    const subs = this.subscribers.get(id);
    if (!subs?.delete(clientId) || subs.size) return;
    this.subscribers.delete(id);
    const w = this.workers.get(id);
    if (!w) return;
    void ((w.info.open = false), this.emit(w));
  }
  detachAll(clientId: string) {
    for (const id of [...this.subscribers.keys()]) this.detach(id, clientId);
  }
  private emit(w: Cloudie) {
    const json = JSON.stringify(w.info);
    if (json !== w.sent) void ((w.sent = json), this.events.update({ ...w.info }));
    this.persist();
  }
  private persist() {
    if (this.stopped) return;
    const saved: Saved[] = [...this.workers.values()].map((w) => {
      const info: Partial<WorkerInfo> = { ...w.info };
      for (const k of LIVE) delete info[k];
      return { info: info as WorkerInfo, ...(w.turn.sentAt !== undefined || w.turn.seenBusy ? { turn: w.turn } : {}) };
    });
    const json = JSON.stringify(saved, null, 2);
    if (json === this.savedJson) return;
    this.savedJson = json;
    try {
      const tmp = `${this.file}.${process.pid}.tmp`;
      void (writeFileSync(tmp, json, { mode: 0o600 }), renameSync(tmp, this.file));
    } catch {
      // disk trouble: they're still here until the office stops
    }
  }
  private restore() {
    if (!existsSync(this.file)) return;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      return;
    }
    if (!Array.isArray(raw)) return;
    for (const s of raw as Saved[]) {
      const info = validInfo(s?.info);
      if (!info || this.workers.has(info.id) || this.deskTaken(info.deskId)) continue;
      if (info.status === 'starting') info.status = 'idle';
      const turn: CloudTurn = s.turn && typeof s.turn === 'object' ? s.turn : {};
      const w: Cloudie = { info, turn, polledAt: 0, sent: JSON.stringify(info) };
      this.workers.set(info.id, w);
    }
    this.savedJson = JSON.stringify(
      [...this.workers.values()].map((w) => ({ info: w.info, ...(w.turn.sentAt !== undefined || w.turn.seenBusy ? { turn: w.turn } : {}) })),
      null,
      2,
    );
  }
}
const STATUSES = new Set<unknown>(['starting', 'idle', 'working', 'needs_input', 'done', 'exited', 'offline']);
function validInfo(raw: unknown): WorkerInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as WorkerInfo;
  const c = r.cloud as CloudWorker | undefined;
  if (r.kind !== 'cloud' || typeof r.id !== 'string' || !/^[\w-]{1,64}$/.test(r.id) || typeof r.deskId !== 'string' || !DESK_BY_ID.has(r.deskId)) return undefined;
  if (typeof r.name !== 'string' || typeof r.sessionId !== 'string' || !r.sessionId) return undefined;
  if (!c || typeof c.computerId !== 'string' || typeof c.computerName !== 'string') return undefined;
  return {
    ...r,
    ask: undefined,
    color: typeof r.color === 'string' ? r.color : '#5bc0eb',
    status: STATUSES.has(r.status) ? r.status : 'idle',
    effort: isAgentEffort(r.effort) ? r.effort : undefined,
    acked: r.acked !== false,
    open: false,
    cols: CLOUD_SCREEN_COLS,
    rows: CLOUD_SCREEN_ROWS,
    cloud: {
      computerId: c.computerId,
      computerName: c.computerName,
      provider: typeof c.provider === 'string' ? c.provider : undefined,
      cwd: typeof c.cwd === 'string' ? c.cwd : undefined,
      autonomy: c.autonomy ?? 'high',
      ...(c.error ? { error: c.error } : {}),
      ...(c.modelMismatchWarned === true ? { modelMismatchWarned: true } : {}),
      ...(typeof c.environmentId === 'string' && c.environmentId ? { environmentId: c.environmentId } : {}),
      ...(typeof c.environmentName === 'string' && c.environmentName ? { environmentName: c.environmentName } : {}),
      ...(c.instance === true ? { instance: true } : {}),
      ...(c.intro === true ? { intro: true } : {}),
      ...(c.catchUp === true ? { catchUp: true } : {}),
    },
  };
}
