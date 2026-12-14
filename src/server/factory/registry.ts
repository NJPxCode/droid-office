import { emptyFactoryState, type FactoryConnection, type FactoryFeatureId, type FactoryState } from '../../shared/factory.js';
import { FactoryError, type FactoryApi } from './api.js';
import { FactoryDownload, HttpError, badRequest, httpErrorOf, keyRejected, matchPath, notConnected, type FactoryFeature, type FactoryRoute, type FeatureHost } from './feature.js';
const TICK_MS = 1000;
const STAGGER_MS = 1500;
const BROADCAST_MS = 250;
export const HEARTBEAT_MS = 60_000;
export const MAX_BACKOFF_MS = 15 * 60_000;
const RATE_LIMIT_MS = 60_000;
const BODY_MAX = 256 * 1024;
export type FactoryLink = { connection(): FactoryConnection; client(): FactoryApi | undefined; rejected(err: FactoryError): void };
export type RegistryOptions = { link: FactoryLink; broadcast(state: FactoryState): void; toast(text: string, level?: 'info' | 'warn' | 'error'): void; now?: () => number; broadcastMs?: number };
export type FactoryHttpReply = { status: number; body: unknown; download?: FactoryDownload };
type Run = { feature: FactoryFeature; running: boolean; lastAt: number; firstAt: number; backoffUntil: number; failures: number; forced: boolean; pending?: Promise<void> };
export const sameness = (state: FactoryState): string => JSON.stringify(state, (key, value) => (key === 'fetchedAt' ? !!value : value));
export class FactoryRegistry {
  private runs = new Map<FactoryFeatureId, Run>();
  private watchers = new Map<FactoryFeatureId, Set<string>>();
  private timer?: ReturnType<typeof setInterval>;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private replaced = 0;
  private wasActive = false;
  private wasConnected = false;
  private sent?: string;
  private sentAt = 0;
  private stale = false;
  private now: () => number;
  constructor(private opts: RegistryOptions) {
    this.now = opts.now ?? Date.now;
  }
  register<K extends FactoryFeatureId>(make: (host: FeatureHost) => FactoryFeature<K>): FactoryFeature<K> {
    let feature: FactoryFeature<K> | undefined;
    feature = make({ changed: () => this.changed(), pollSoon: () => feature && this.refresh(feature.key), api: () => this.opts.link.client(), toast: (text, level) => this.opts.toast(text, level) });
    if (this.runs.has(feature.key)) throw new Error(`Factory feature ${feature.key} is registered twice`);
    return this.runs.set(feature.key, { feature, running: false, lastAt: 0, firstAt: 0, backoffUntil: 0, failures: 0, forced: false }), feature;
  }
  feature = <K extends FactoryFeatureId>(key: K): FactoryFeature<K> | undefined => this.runs.get(key)?.feature as FactoryFeature<K> | undefined;
  state(): FactoryState {
    const state = emptyFactoryState();
    state.connection = this.opts.link.connection();
    for (const [key, run] of this.runs) (state as unknown as Record<string, unknown>)[key] = run.feature.state();
    return state;
  }
  changed() {
    if (!this.flushTimer) (this.flushTimer = setTimeout(() => this.flush(), this.opts.broadcastMs ?? BROADCAST_MS)).unref?.();
  }
  flush() {
    if (this.flushTimer) void (clearTimeout(this.flushTimer), (this.flushTimer = undefined));
    const state = this.state();
    const same = sameness(state);
    const now = this.now();
    if (same === this.sent && now - this.sentAt < HEARTBEAT_MS) return void (this.stale = true);
    void ((this.sent = same), (this.sentAt = now), (this.stale = false), this.opts.broadcast(state));
  }
  start() {
    if (this.timer) return;
    void (this.connectionChanged(), (this.timer = setInterval(() => void this.tick(), TICK_MS)).unref?.());
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.timer = this.flushTimer = undefined;
  }
  connectionChanged() {
    const conn = this.opts.link.connection();
    const active = !!this.opts.link.client();
    const fresh = active && !this.wasActive;
    if (this.wasConnected && !conn.connected) for (const run of this.runs.values()) run.feature.reset();
    if (fresh || !active) {
      this.generation++;
      const now = this.now();
      let i = 0;
      for (const run of this.runs.values()) Object.assign(run, { lastAt: 0, firstAt: now + i++ * STAGGER_MS, backoffUntil: 0, failures: 0, forced: false });
    }
    void ((this.wasActive = active), (this.wasConnected = conn.connected), this.changed());
    if (fresh) void this.tick();
  }
  keyReplaced() {
    this.replaced++;
    for (const run of this.runs.values()) run.feature.reset();
    void ((this.wasActive = false), this.connectionChanged());
  }
  refresh(key?: FactoryFeatureId) {
    for (const run of this.runs.values()) if (!key || run.feature.key === key) run.forced = true;
    void this.tick();
  }
  async recheck(key: FactoryFeatureId): Promise<void> {
    const run = this.runs.get(key);
    if (!run || this.now() < run.backoffUntil) return;
    if (run.pending) return run.pending;
    const api = this.opts.link.client();
    if (api) await this.startPoll(run, api);
  }
  watch(client: string, key: FactoryFeatureId, on: boolean) {
    let set = this.watchers.get(key);
    if (on) {
      if (!set) this.watchers.set(key, (set = new Set()));
      void (set.add(client), void this.tick());
    } else set?.delete(client);
  }
  drop = (client: string) => {
    for (const set of this.watchers.values()) set.delete(client);
  };
  watched = (key: FactoryFeatureId): boolean => (this.watchers.get(key)?.size ?? 0) > 0;
  intervalOf = (key: FactoryFeatureId): number => {
    const f = this.runs.get(key)?.feature;
    return !f ? 0 : this.watched(key) || f.busy?.() ? f.fastInterval : f.interval;
  };
  async tick(): Promise<void> {
    const now = this.now();
    if (this.stale && !this.flushTimer && now - this.sentAt >= HEARTBEAT_MS) this.flush();
    const api = this.opts.link.client();
    if (!api) return;
    const started: Promise<void>[] = [];
    for (const run of this.runs.values())
      if (!run.running && (run.forced || (run.lastAt === 0 ? now >= run.firstAt : now >= Math.max(run.lastAt + this.intervalOf(run.feature.key), run.backoffUntil)))) started.push(this.startPoll(run, api));
    await Promise.all(started);
  }
  private startPoll(run: Run, api: FactoryApi): Promise<void> {
    if (run.pending) return run.pending;
    const pending = this.poll(run, api).finally(() => (run.pending === pending && (run.pending = undefined), run.forced && void this.tick()));
    return (run.pending = pending);
  }
  private async poll(run: Run, api: FactoryApi) {
    const gen = this.generation;
    const rep = this.replaced;
    void ((run.running = true), (run.forced = false));
    let error: unknown;
    try {
      await run.feature.poll(api);
    } catch (err) {
      error = err;
    }
    run.running = false;
    if (gen !== this.generation) return void ((!this.opts.link.connection().connected || rep !== this.replaced) && run.feature.reset());
    const now = this.now();
    run.lastAt = now;
    if (error === undefined) return void ((run.failures = 0), (run.backoffUntil = 0));
    run.failures++;
    const e = error instanceof Error ? error : new Error(String(error));
    run.feature.failed(e);
    if (e instanceof FactoryError && e.status === 401) this.opts.link.rejected(e);
    const interval = this.intervalOf(run.feature.key);
    run.backoffUntil =
      now +
      (e instanceof FactoryError && e.status === 429
        ? Math.min(MAX_BACKOFF_MS, Math.max((e.retryAfter ?? 0) * 1000, RATE_LIMIT_MS * 2 ** (run.failures - 1)))
        : Math.min(Math.max(MAX_BACKOFF_MS, interval), interval * 2 ** (run.failures - 1)));
  }
  async http(method: string, rest: string, query: URLSearchParams, body: (limit: number) => Promise<string>, opts: { trusted: boolean; by?: string }): Promise<FactoryHttpReply> {
    const [, key = '', ...tail] = rest.split('/');
    const run = this.runs.get(key as FactoryFeatureId);
    if (!run) return { status: 404, body: { error: 'No such Factory feature' } };
    const path = tail.length ? `/${tail.join('/')}` : '';
    let params: Record<string, string> | undefined;
    let route: FactoryRoute | undefined;
    let pathMatched = false;
    for (const r of run.feature.routes ?? []) {
      const p = matchPath(r.path, path);
      if (!p) continue;
      pathMatched = true;
      if (r.method === method) {
        void ((route = r), (params = p));
        break;
      }
    }
    if (!route || !params) return pathMatched ? { status: 405, body: { error: 'Method not allowed' } } : { status: 404, body: { error: 'Not found' } };
    if (method !== 'GET' && !opts.trusted) return { status: 403, body: { error: 'Use Factory from the office itself' } };
    const bodyMax = route.bodyMax ?? BODY_MAX;
    try {
      const conn = this.opts.link.connection();
      const api = this.opts.link.client();
      if (!conn.connected) throw notConnected();
      if (!api) throw keyRejected(conn.rejected ?? 'it answered 401');
      let parsed: unknown;
      let read = false;
      const answer = await route.handle({
        method,
        path,
        params,
        query,
        api,
        by: opts.by || 'Someone',
        json: async <T>() => {
          if (!read) {
            read = true;
            const text = await body(bodyMax).catch(() => {
              throw new HttpError(413, 'That request is too big');
            });
            try {
              parsed = text.trim() ? JSON.parse(text) : {};
            } catch {
              throw badRequest('Send JSON');
            }
          }
          return parsed as T;
        },
      });
      return answer instanceof FactoryDownload ? { status: 200, body: {}, download: answer } : { status: 200, body: answer ?? {} };
    } catch (err) {
      if (err instanceof FactoryError && err.status === 401) this.opts.link.rejected(err);
      const { status, error } = httpErrorOf(err);
      return { status, body: { error } };
    }
  }
}
