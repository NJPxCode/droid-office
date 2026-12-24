import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import { ORCHESTRATOR_ID } from '../shared/mission-control.js';
import type { ClientMsg, ServerMsg, TelemetryClientEvent, TelemetryState, WorkerInfo } from '../shared/protocol.js';
import type { Client } from './server-runtime/client.js';
import { observeDiagnostics } from './telemetry/diagnostics.js';
import { type Correlation, type EventInput, type Surface, TelemetryStore, telemetryStatus } from './telemetry/store.js';

type Context = Correlation & { by: 'owner' | 'guest' | 'agent' | 'mcp'; surface?: Surface };
type Burst = { input: EventInput; start: number; timer?: NodeJS.Timeout };
type Options = {
  dataDir: string;
  override?: boolean;
  version: string;
  changed(state: TelemetryState): void;
  clients(): number;
  workers(): WorkerInfo[];
};
const source = (c: Client): { cid: string; floor?: string; surface: Surface } => ({ cid: c.id, floor: c.floor ?? undefined, surface: c.owner ? 'agent' : (c.surface ?? 'office') });
const id = (value: unknown) => (typeof value === 'string' && value ? value.slice(0, 64) : undefined);
const browserEvents = new Set<TelemetryClientEvent['type']>(['ui.click', 'ui.key', 'ui.view', 'ui.error', 'perf.sample']);
const workerState = ({ kind, name, status, lead, sessionId, exitCode }: WorkerInfo) => ({ kind, name, status, lead, sessionId, exitCode });
const lengthOf = (value: unknown) => (typeof value === 'string' ? value.length : 0);

// Never fall back to text for a Droid that's still starting or a target that disappeared.
function actionDetails(msg: ClientMsg, shell: boolean, failed: boolean) {
  switch (msg.t) {
    case 'worker.spawn': {
      if (shell) return { message: msg };
      const details = { deskId: msg.deskId, kind: msg.kind, worktree: msg.worktree, issue: msg.issue, forkSessionId: msg.forkSessionId, length: lengthOf(msg.prompt) };
      if (!failed) return details;
      const modes = [msg.setupRevision !== undefined && 'setup', msg.resumeSessionId !== undefined && 'resume', msg.forkSessionId !== undefined && 'fork'].filter(Boolean);
      return modes.length === 1 ? { ...details, hireMode: modes[0] } : details;
    }
    case 'worker.fork':
      return { sourceWorker: msg.workerId, length: lengthOf(msg.prompt) };
    case 'worker.prompt':
      return shell ? { message: msg } : { length: lengthOf(msg.prompt) };
    case 'orchestrator.prompt':
      return { length: lengthOf(msg.prompt) };
    case 'worker.answer':
      return { length: lengthOf(msg.text) };
    case 'worker.queue':
      return { action: msg.action, group: msg.group, index: msg.index, length: lengthOf(msg.text) };
    case 'worker.setting':
      return { setting: msg.setting };
    case 'automation.result':
      return { id: msg.id, succeeded: msg.ok, failure: msg.error };
    case 'prompts.set':
      return { id: msg.id, length: lengthOf(msg.text) };
    case 'prompts.agent':
      return {};
    case 'orchestrator.set':
      return { on: msg.settings?.on };
    default:
      return { message: msg };
  }
}

export class Telemetry {
  private readonly context = new AsyncLocalStorage<Context>();
  private readonly bursts = new Map<string, Burst>();
  private readonly workers = new Map<string, ReturnType<typeof workerState>>();
  private readonly store: TelemetryStore;
  private detach?: () => void;
  private notify?: NodeJS.Timeout;
  private changing?: Promise<void>;
  private constructor(
    private options: Options,
    readonly state: TelemetryState,
  ) {
    this.store = new TelemetryStore(state, options.version, () => {
      if (this.enabled) this.notify ??= setTimeout(() => this.publish(), 2000).unref();
    });
  }
  static async start(options: Options) {
    const state = await telemetryStatus(options.dataDir, options.override);
    const telemetry = new Telemetry(options, state);
    if (state.on) {
      try {
        await telemetry.prepare();
        telemetry.enable('start');
      } catch (err) {
        state.on = false;
        state.error = (err as Error).message;
      }
    }
    return telemetry;
  }
  get enabled() {
    return this.state.on;
  }
  private publish() {
    clearTimeout(this.notify);
    this.notify = undefined;
    this.options.changed(this.state);
  }
  private async prepare() {
    await this.store.secrets.load(this.options.dataDir);
    await mkdir(this.state.path, { recursive: true, mode: 0o700 });
  }
  private enable(event: string) {
    this.state.on = true;
    this.state.error = undefined;
    this.store.mark(event);
    this.detach = observeDiagnostics(
      this.store,
      () => ({ clients: this.options.clients(), workers: this.options.workers().filter((w) => w.status !== 'exited' && w.status !== 'offline').length }),
      (input) => this.record(input),
    );
  }
  private disable(event: string) {
    for (const key of this.bursts.keys()) this.endBurst(key);
    this.store.mark(event);
    this.state.on = false;
    this.detach?.();
    this.detach = undefined;
    this.workers.clear();
    clearTimeout(this.notify);
    this.notify = undefined;
  }
  async control(msg: Extract<ClientMsg, { t: 'telemetry.set' | 'telemetry.open' | 'telemetry.delete' }>, by: string) {
    if (this.changing) throw new Error('Wait for the previous telemetry change to finish.');
    this.changing = this.change(msg, by);
    try {
      await this.changing;
    } finally {
      this.changing = undefined;
      this.publish();
    }
  }
  private async change(msg: Extract<ClientMsg, { t: 'telemetry.set' | 'telemetry.open' | 'telemetry.delete' }>, by: string) {
    if (msg.t === 'telemetry.open') {
      await promisify(execFile)(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [this.state.path], { timeout: 5000 });
      return;
    }
    if (this.state.locked && (msg.t === 'telemetry.set' || this.enabled)) throw new Error('DROID_OFFICE_TELEMETRY controls recording.');
    if (msg.t === 'telemetry.delete') {
      if (this.enabled) {
        await this.store.set(false, by);
        this.disable('off');
      }
      await this.store.clear();
      return;
    }
    if (typeof msg.on !== 'boolean') throw new Error('Choose on or off.');
    if (msg.on === this.enabled) return;
    if (msg.on) await this.prepare();
    await this.store.set(msg.on, by);
    if (msg.on) {
      this.enable('on');
      for (const worker of this.options.workers()) this.workers.set(worker.id, workerState(worker));
    } else this.disable('off');
    await this.store.flush();
  }
  async stop() {
    await this.changing?.catch(() => {});
    if (this.enabled) this.disable('stop');
    await this.store.flush();
  }
  run<T>(context: Context, fn: () => T): T {
    return this.enabled ? this.context.run(context, fn) : fn();
  }
  record(input: EventInput) {
    if (!this.enabled) return;
    const ctx = this.context.getStore();
    if (!ctx) return this.store.record(input);
    const { cid, aid, rid, worker, floor, sessionId } = ctx;
    this.store.record({ cid, aid, rid, worker, floor, sessionId, ...input });
  }
  batch(c: Client, events: TelemetryClientEvent[]) {
    if (!this.enabled || c.guest || !Array.isArray(events)) return;
    for (const e of events.slice(0, 128)) {
      if (!e || !browserEvents.has(e.type) || !e.d || typeof e.d !== 'object' || Array.isArray(e.d)) continue;
      const worker = id(e.worker);
      const sessionId = worker ? this.workers.get(worker)?.sessionId : undefined;
      this.record({ ...source(c), src: 'ui', type: e.type, aid: id(e.aid), worker, sessionId, d: e.d });
    }
  }
  session(c: Client, event: 'open' | 'reconnect' | 'close', closeCode?: number, reason?: string) {
    if (!this.enabled) return;
    this.record({
      ...source(c),
      src: 'ws',
      type: 'ws.session',
      d: { event, device: c.phoneSizes ? 'phone' : 'browser', linkId: c.guest?.linkId, label: c.guest?.label, closeCode, reason, lifetimeMs: event === 'close' ? Date.now() - c.openedAt! : undefined },
    });
  }
  action(c: Client, msg: ClientMsg, handle: (finish?: (error?: string, worker?: string) => void) => void) {
    if (!this.enabled || msg.t === 'ping' || msg.t === 'telemetry.batch' || msg.t === 'telemetry.delete' || msg.t === 'telemetry.set' || msg.t === 'telemetry.open') return handle();
    const start = performance.now();
    const target = msg.t === 'orchestrator.prompt' ? ORCHESTRATOR_ID : 'workerId' in msg ? id(msg.workerId) : undefined;
    const before = target ? this.workers.get(target) : undefined;
    const keys = { ...source(c), aid: id(msg.aid), rid: id(msg.requestId), worker: target, sessionId: before?.sessionId };
    if (msg.t === 'factory.connect' || msg.t === 'gemini.connect' || msg.t === 'benchmarks.connect') this.store.secrets.remember(msg.key);
    if (msg.t === 'jira.connect') this.store.secrets.remember(msg.token);
    if (msg.t === 'workerLabels.set' || msg.t === 'workerLabels.test') this.store.secrets.remember(msg.settings?.apiKey);
    let settled = false;
    const finish = (error?: string, worker = target) => {
      if (settled || !this.enabled) return;
      settled = true;
      if (msg.t === 'term.input' || msg.t === 'shell.input') return this.input(keys, msg, start, msg.t === 'shell.input' || before?.kind === 'shell', error);
      const state = worker === target && before ? before : worker ? this.workers.get(worker) : undefined;
      const d = { t: msg.t, ...actionDetails(msg, state?.kind === 'shell', !!error), durationMs: performance.now() - start, ok: !error, error };
      this.record({ ...keys, worker, sessionId: state?.sessionId, src: 'ws', type: 'ws.action', d });
    };
    this.run({ ...keys, by: c.guest ? 'guest' : 'owner' }, () => handle(finish));
  }
  private input(keys: Correlation & { surface: Surface }, msg: Extract<ClientMsg, { t: 'term.input' | 'shell.input' }>, now: number, shell: boolean, error?: string) {
    if (typeof msg.data !== 'string') return;
    const key = `${keys.cid}:${keys.floor}:${msg.t}:${keys.worker}`;
    let burst = this.bursts.get(key);
    const prior = burst?.input;
    if (burst && prior && (now - burst.start >= 5000 || prior.d.error !== error || Number(prior.d.length) >= 65536 || prior.aid !== keys.aid || prior.rid !== keys.rid || prior.sessionId !== keys.sessionId)) {
      this.endBurst(key);
      burst = undefined;
    }
    if (!burst) {
      burst = { start: now, input: { ...keys, src: 'ws', type: 'ws.input', d: { t: msg.t, count: 0, length: 0, ok: !error, error } } };
      this.bursts.set(key, burst);
    }
    const { d } = burst.input;
    d.count = Number(d.count) + 1;
    d.length = Number(d.length) + msg.data.length;
    if (shell) d.data = (d.data ?? '') + msg.data;
    d.durationMs = now - burst.start;
    clearTimeout(burst.timer);
    burst.timer = setTimeout(() => this.endBurst(key), 750).unref();
  }
  private endBurst(key: string) {
    const burst = this.bursts.get(key)!;
    this.bursts.delete(key);
    clearTimeout(burst.timer);
    this.store.record(burst.input);
  }
  out(c: Client, msg: ServerMsg) {
    if (!this.enabled || (msg.t !== 'action.result' && !(msg.t === 'toast' && msg.level !== 'info'))) return;
    if (c.owner && msg.t === 'action.result' && msg.ok) return;
    const ctx = this.context.getStore();
    const worker = msg.workerId ?? ctx?.worker;
    const sessionId = worker && worker !== ctx?.worker ? this.workers.get(worker)?.sessionId : ctx?.sessionId;
    this.record({ ...source(c), src: 'ws', type: 'ws.out', worker, sessionId, rid: msg.t === 'action.result' ? msg.requestId : undefined, d: msg });
  }
  worker(floor: string | undefined, info: WorkerInfo | string) {
    if (!this.enabled) return;
    const worker = typeof info === 'string' ? info : info.id;
    const before = this.workers.get(worker);
    const ctx = this.context.getStore();
    const w = typeof info === 'string' ? before : workerState(info);
    if (!w) return;
    const from = before?.status;
    const to = typeof info === 'string' ? undefined : info.status;
    if (!to) this.workers.delete(worker);
    else this.workers.set(worker, w);
    if (from === to && before?.sessionId === w.sessionId) return;
    const event = !to ? 'dismissed' : from === to ? 'session' : !from ? (w.sessionId ? 'resumed' : 'spawned') : to === 'starting' ? 'resumed' : to === 'exited' ? 'exited' : 'status';
    const d = { event, from, to, by: ctx?.by ?? 'agent', name: w.name, kind: w.kind, lead: w.lead, exitCode: w.exitCode };
    this.record({ src: 'server', surface: ctx?.surface ?? 'agent', type: 'worker.lifecycle', worker, floor, sessionId: w.sessionId, d });
  }
}
