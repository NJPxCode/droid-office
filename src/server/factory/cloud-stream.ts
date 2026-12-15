import { createWebSocketDaemonClient, DroidIdleActivity, MachineType, SDK_VERSION } from '@factory/droid-sdk';
import type { AnswerSessionElicitationResponse } from '@factory/droid-sdk/api';
import { FactoryError, type FactoryApi } from './api.js';
import { cloudAsk, type CloudAsk } from './cloud-ask.js';
import { record } from './cloud-stream-messages.js';
import { CloudThreadLive } from './cloud-thread-live.js';
export type CloudStreamSource = { computerId: string; sessionId: string };
type Identity = { publicKey: string; keyId: string };
export type CloudStreamComputer = { id: string; providerType: string; relayClientUrl: string; computerIdentity?: Identity };
export type Superseded = { settings: boolean; title: boolean; state: boolean };
export type CloudStreamClient = {
  connect(url: string): Promise<void>;
  authenticate(params: { apiKey: string; caller: 'sdk'; metadata: { sdk: { language: 'typescript'; version: string } } }): Promise<unknown>;
  loadSession(params: { sessionId: string; token: string; messageLimit: number }): Promise<unknown>;
  getContextStats?(params: { sessionId: string }): Promise<unknown>;
  listOpenedSessions?(): Promise<{ sessions: { sessionId: string; workingState: string; activity?: string }[] }>;
  onTransportMessage(handler: (message: unknown) => void): void;
  onConnectionClose(handler: (code: number, reason: string) => void): unknown;
  onConnectionError(handler: (error: Error) => void): void;
  disconnect(): void;
  sendAskUserResponse(requestId: string, result: { sessionId: string; answers: { index: number; question: string; answer: string }[] }): void;
};
export type CloudStreamOptions = {
  api(): FactoryApi | undefined;
  key(): string | undefined;
  sources(): Iterable<CloudStreamSource>;
  snapshot(sessionId: string, snapshot: Record<string, unknown>, superseded: Superseded): void;
  notification(sessionId: string, notification: Record<string, unknown>): void;
  liveChanged?(sessionId: string): void;
  ask?(sessionId: string, ask: CloudAsk | undefined): void;
  waiting?(sessionId: string): boolean;
  otherWait?(sessionId: string, waiting: boolean): void;
  reset(): void;
  now?: () => number;
  warn?: (message: string) => void;
  client?: (computer: CloudStreamComputer, key: string, refresh: () => Promise<Identity | null>) => CloudStreamClient;
};
type Blockers = Map<string, string[]>;
type Loading = Superseded & { sessionId: string; liveAsk?: CloudAsk; issued: Map<string, string>; interrupted?: boolean; ended: boolean; resolved: Set<string>; endedTools: Set<string>; blockers: Blockers };
type Connection = {
  id: string;
  sessions: Set<string>;
  loaded: Set<string>;
  live: Map<string, CloudThreadLive>;
  client?: CloudStreamClient;
  connecting?: Promise<void>;
  loading?: Loading;
  blockers: Map<string, Blockers>;
  inactive: Set<string>;
  ready: boolean;
  failures: number;
  retryAt: number;
  warned: boolean;
};
const toolKey = (sessionId: string, toolId: string) => JSON.stringify([sessionId, toolId]);
function blockerTools(sessionId: string, p: Record<string, unknown>): string[] {
  const worker = typeof p.workerSessionId === 'string' ? p.workerSessionId : sessionId;
  if (!p.workerSessionId && Array.isArray(p.associatedSessionIds) && p.associatedSessionIds.some((id) => id !== sessionId)) return [];
  const ids = typeof p.toolCallId === 'string' ? [p.toolCallId] : (Array.isArray(p.toolUses) ? p.toolUses : []).map((t) => record(record(t).toolUse).id).filter((id): id is string => typeof id === 'string');
  return ids.map((id) => toolKey(worker, id));
}
const recordIssued = (loading: Loading, req: string, tools: string[]) =>
  tools.forEach((t) => {
    const prev = loading.issued.get(t);
    if (prev && prev !== req) loading.resolved.add(prev);
    loading.issued.set(t, req);
  });
const daemon = (c: CloudStreamComputer, key: string, refresh: () => Promise<Identity | null>): CloudStreamClient =>
  createWebSocketDaemonClient({
    machineType: MachineType.Computer,
    computerId: c.id,
    providerType: c.providerType,
    getCredential: async () => ({ apiKey: key }),
    ...(c.computerIdentity ? { trustedIdentity: { pin: c.computerIdentity, refresh } } : {}),
    clientSurface: 'sdk',
    requestTimeout: 25_000,
    transportConfig: { maxConnectRetries: 0, initialRetryDelayMs: 0, maxRetryDelayMs: 0, connectionTimeoutMs: 15_000 },
  });
export class CloudStream {
  private connections = new Map<string, Connection>();
  private credential?: string;
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;
  private now: () => number;
  constructor(private opts: CloudStreamOptions) {
    this.now = opts.now ?? Date.now;
  }
  start = () => {
    if (!this.timer && !this.stopped) void (void this.sync(), (this.timer = setInterval(() => void this.sync(), 1000)).unref?.());
  };
  healthy = (sessionId: string): boolean => !!this.ready(sessionId);
  threadLive(sessionId: string, busy: boolean) {
    const key = this.credential;
    if (!key) return undefined;
    for (const c of this.connections.values()) {
      const client = c.client;
      if (!client || !c.loaded.has(sessionId) || !this.current(c, key, client)) continue;
      return c.live.get(sessionId)?.read(busy && client.getContextStats ? () => client.getContextStats!({ sessionId }) : undefined);
    }
    return undefined;
  }
  async workingState(sessionId: string) {
    const client = this.ready(sessionId);
    const opened = await client?.listOpenedSessions?.().catch(() => undefined);
    return client === this.ready(sessionId) ? opened?.sessions.find((s) => s.sessionId === sessionId) : undefined;
  }
  private ready(sessionId: string, requestId?: string): CloudStreamClient | undefined {
    for (const c of this.connections.values()) {
      if (!c.ready || !c.client || !c.sessions.has(sessionId)) continue;
      if (c.loaded.has(sessionId)) return c.client;
      if (requestId && c.loading?.sessionId === sessionId && !c.loading.interrupted && !c.inactive.has(sessionId) && c.loading.liveAsk?.requestId === requestId) return c.client;
    }
    return undefined;
  }
  async answer(sessionId: string, requestId: string, answers: { index: number; question: string; answer: string }[]): Promise<'sent' | 'stale'> {
    const api = this.opts.api();
    const key = this.credential;
    if (!api || !key || key !== this.opts.key()) throw new Error('The office is not connected to Factory.');
    const client = this.ready(sessionId, requestId);
    let outcome: 'sent' | 'stale' = 'sent';
    if (client) client.sendAskUserResponse(requestId, { sessionId, answers });
    else
      try {
        const result = await api.post<AnswerSessionElicitationResponse>(`/sessions/${encodeURIComponent(sessionId)}/elicitations/${encodeURIComponent(requestId)}`, { answers }, { timeoutMs: 25_000 });
        if (result?.requestId !== requestId) throw new Error('Factory did not confirm the answer to this question.');
      } catch (err) {
        if (!(err instanceof FactoryError && err.status === 409)) throw err;
        outcome = 'stale';
      }
    for (const c of this.connections.values()) if (this.current(c, key) && c.loading?.sessionId === sessionId) c.loading.resolved.add(requestId);
    return outcome;
  }
  async sync(): Promise<void> {
    if (this.stopped) return;
    const key = this.opts.api() ? this.opts.key() : undefined;
    if (key !== this.credential) void (this.reset(), (this.credential = key));
    if (!key) return;
    const desired = new Map<string, Set<string>>();
    for (const s of this.opts.sources()) {
      let set = desired.get(s.computerId);
      if (!set) desired.set(s.computerId, (set = new Set()));
      set.add(s.sessionId);
    }
    for (const [id, c] of this.connections) if (!desired.has(id)) void (this.connections.delete(id), this.close(c));
    const jobs: Promise<void>[] = [];
    for (const [id, sessions] of desired) {
      let c = this.connections.get(id);
      if (!c) this.connections.set(id, (c = { id, sessions, live: new Map(), loaded: new Set(), inactive: new Set(), blockers: new Map(), ready: false, failures: 0, retryAt: 0, warned: false }));
      c.sessions = sessions;
      if (c.loading && !sessions.has(c.loading.sessionId)) c.loading = undefined;
      for (const sid of c.live.keys()) if (!sessions.has(sid)) this.dropLive(c, sid);
      for (const sid of c.loaded) if (!sessions.has(sid)) c.loaded.delete(sid);
      for (const sid of c.blockers.keys()) if (!sessions.has(sid)) c.blockers.delete(sid);
      for (const sid of c.inactive) if (!sessions.has(sid)) c.inactive.delete(sid);
      if (c.connecting) jobs.push(c.connecting);
      else if (this.now() >= c.retryAt) {
        const conn = c;
        jobs.push((c.connecting = this.connect(conn, key).finally(() => (conn.connecting = undefined))));
      }
    }
    await Promise.all(jobs);
  }
  reset() {
    const prev = [...this.connections.values()];
    void (this.connections.clear(), (this.credential = undefined), prev.forEach((c) => this.close(c)), this.opts.reset());
  }
  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    void ((this.timer = undefined), this.reset());
  }
  private current = (c: Connection, key: string, client?: CloudStreamClient) =>
    !this.stopped && this.connections.get(c.id) === c && this.credential === key && this.opts.key() === key && !!this.opts.api() && (!client || c.client === client);
  private close(c: Connection) {
    const client = c.client;
    void ((c.client = c.loading = undefined), (c.ready = false), c.loaded.clear(), client?.disconnect());
    for (const sid of c.live.keys()) this.dropLive(c, sid);
  }
  private dropLive(c: Connection, id: string) {
    c.live.get(id)?.close();
    if (c.live.delete(id)) this.opts.liveChanged?.(id);
  }
  private async computer(id: string): Promise<CloudStreamComputer> {
    const c = record(await this.opts.api()!.get<unknown>(`/computers/${encodeURIComponent(id)}`));
    const identity = record(c.computerIdentity);
    const url = typeof c.relayClientUrl === 'string' ? new URL(c.relayClientUrl) : undefined;
    if (c.id !== id || typeof c.providerType !== 'string' || !url || url.protocol !== 'wss:' || !['relay.factory.ai', 'relay.eu.factory.ai'].includes(url.hostname)) throw new Error('Computer has no supported relay');
    if (c.computerIdentity && (typeof identity.publicKey !== 'string' || typeof identity.keyId !== 'string' || identity.algorithm !== 'X25519')) throw new Error('Computer has an invalid relay identity');
    return { id, providerType: c.providerType, relayClientUrl: url.toString(), ...(c.computerIdentity ? { computerIdentity: { publicKey: identity.publicKey as string, keyId: identity.keyId as string } } : {}) };
  }
  private handleMessage(c: Connection, raw: unknown) {
    const msg = record(raw);
    const params = record(msg.params);
    const id = params.sessionId;
    if (typeof id !== 'string' || !c.sessions.has(id)) return;
    const loading = c.loading?.sessionId === id ? c.loading : undefined;
    if (msg.type === 'request' && (msg.method === 'daemon.request_permission' || msg.method === 'daemon.pick_options') && params.blocking !== false && typeof msg.id === 'string') {
      const tools = blockerTools(id, params);
      if (loading?.resolved.has(msg.id) || tools.some((t) => loading?.endedTools.has(t))) return;
      const blockers = c.blockers.get(id) ?? new Map<string, string[]>();
      void (blockers.set(msg.id, tools), c.blockers.set(id, blockers));
      if (loading) void (recordIssued(loading, msg.id, tools), loading.blockers.set(msg.id, tools));
      return void this.opts.otherWait?.(id, true);
    }
    if (msg.type === 'request' && msg.method === 'daemon.ask_user') {
      const ask = cloudAsk(msg.id, params);
      if (!ask) return;
      if (loading) {
        const tool = toolKey(id, ask.toolCallId);
        if (loading.resolved.has(ask.requestId) || loading.endedTools.has(tool)) return;
        if (ask.toolCallId) recordIssued(loading, ask.requestId, [tool]);
        void ((loading.liveAsk = ask), (loading.state = true));
      }
      return void this.opts.ask?.(id, ask);
    }
    if (msg.type !== 'notification' || msg.method !== 'daemon.session_notification') return;
    const n = record(params.notification);
    if (n.type === 'agent_turn_completed' && n.unstarted === true) return;
    if (n.type === 'droid_working_state_changed') {
      if (n.newState === 'idle' && c.inactive.has(id) && (loading || this.opts.waiting?.(id))) return;
      if (n.newState !== 'idle') c.inactive.delete(id);
    }
    const state = n.type === 'droid_working_state_changed' && typeof n.newState === 'string';
    const background = n.newState === 'idle' && n.activity === DroidIdleActivity.AwaitingBackgroundWork;
    const stopped = n.type === 'agent_turn_completed' && n.reason !== 'completed';
    const ended = n.type === 'session_closed' || stopped || (state && !background && n.newState !== 'waiting_for_tool_confirmation');
    const blockers = c.blockers.get(id);
    const endedTool = n.type === 'tool_result' && typeof n.toolUseId === 'string' ? toolKey(id, n.toolUseId) : undefined;
    if (blockers?.size) {
      if (ended) blockers.clear();
      else for (const [req, tools] of blockers) if ((n.type === 'permission_resolved' && n.requestId === req) || (endedTool && tools.includes(endedTool))) blockers.delete(req);
      if (!blockers.size) this.opts.otherWait?.(id, false);
    }
    if (['session_process_exited', 'session_inactivity', 'session_closed', 'session_unsubscribed'].includes(String(n.type))) {
      c.loaded.delete(id);
      this.dropLive(c, id);
      if (n.type === 'session_process_exited' || n.type === 'session_inactivity') void (c.inactive.add(id), loading && (loading.interrupted = true));
      else if (loading) c.loading = undefined;
    } else if (loading) {
      if (n.type === 'ask_user_resolved' && Array.isArray(n.requestIds)) n.requestIds.forEach((r) => typeof r === 'string' && loading.resolved.add(r));
      else if (n.type === 'permission_resolved' && typeof n.requestId === 'string') loading.resolved.add(n.requestId);
      else if (n.type === 'settings_updated') loading.settings = true;
      else if (n.type === 'session_title_updated') loading.title = true;
      else if (state || stopped || n.type === 'assistant_text_delta' || n.type === 'thinking_text_delta' || n.type === 'tool_call' || n.type === 'create_message') loading.state = true;
      if (endedTool) loading.endedTools.add(endedTool);
      if (ended) void ((loading.ended = true), (loading.liveAsk = undefined), loading.blockers.clear());
    }
    c.live.get(id)?.notify(n);
    this.opts.notification(id, n);
  }
  private async connect(c: Connection, key: string): Promise<void> {
    try {
      if (!c.client) {
        const computer = await this.computer(c.id);
        if (!this.current(c, key)) return;
        const client = (this.opts.client ?? daemon)(computer, key, async () => (await this.computer(c.id)).computerIdentity ?? null);
        c.client = client;
        const failed = () => this.current(c, key, client) && this.failed(c);
        void (client.onConnectionClose(failed), client.onConnectionError(failed), client.onTransportMessage((raw) => this.current(c, key, client) && this.handleMessage(c, raw)), await client.connect(computer.relayClientUrl));
        if (!this.current(c, key, client)) return;
        await client.authenticate({ apiKey: key, caller: 'sdk', metadata: { sdk: { language: 'typescript', version: SDK_VERSION } } });
        if (!this.current(c, key, client)) return;
        c.ready = true;
      }
      const client = c.client;
      if (!client) return;
      for (const sessionId of c.sessions) {
        if (c.loaded.has(sessionId)) continue;
        const loading: Loading = { sessionId, settings: false, title: false, state: false, ended: false, issued: new Map(), resolved: new Set(), endedTools: new Set(), blockers: new Map() };
        c.loading = loading;
        const live = new CloudThreadLive(this.now, () => this.opts.liveChanged?.(sessionId));
        c.live.set(sessionId, live);
        const snapshot = await client.loadSession({ sessionId, token: key, messageLimit: 100 });
        if (!this.current(c, key, client)) return;
        if (c.loading !== loading) continue;
        c.loading = undefined;
        if (!c.sessions.has(sessionId)) continue;
        const loaded = record(snapshot);
        let ask: CloudAsk | undefined;
        let settled = false;
        for (const raw of !loading.ended && Array.isArray(loaded.pendingAskUserRequests) ? loaded.pendingAskUserRequests : []) {
          const p = record(raw);
          const cand = cloudAsk(p.requestId, p);
          if (!cand) continue;
          const tool = toolKey(sessionId, cand.toolCallId);
          const issued = loading.issued.get(tool);
          if ((issued && issued !== cand.requestId) || loading.resolved.has(cand.requestId) || loading.endedTools.has(tool)) settled = true;
          else ask = cand;
        }
        if (loading.liveAsk && !loading.resolved.has(loading.liveAsk.requestId) && !loading.endedTools.has(toolKey(sessionId, loading.liveAsk.toolCallId))) ask = loading.liveAsk;
        const blockers = loading.blockers;
        if (!loading.ended)
          for (const items of [loaded.pendingPermissions, loaded.pendingPickOptionsRequests])
            for (const raw of Array.isArray(items) ? items : []) {
              const p = record(raw);
              if (typeof p.requestId === 'string' && p.blocking !== false && !blockers.has(p.requestId)) blockers.set(p.requestId, blockerTools(sessionId, p));
            }
        for (const [req, tools] of blockers) if (loading.resolved.has(req) || tools.some((t) => loading.endedTools.has(t) || (loading.issued.has(t) && loading.issued.get(t) !== req))) void (blockers.delete(req), (settled = true));
        const otherWait = blockers.size > 0;
        if (loading.interrupted) {
          if (ask) this.opts.ask?.(sessionId, ask);
          if (otherWait) void (c.blockers.set(sessionId, blockers), this.opts.otherWait?.(sessionId, true));
          continue;
        }
        c.blockers.set(sessionId, blockers);
        if (!ask && !otherWait) c.inactive.delete(sessionId);
        const staleWait = settled && !ask && !otherWait && loaded.workingState === 'waiting_for_tool_confirmation';
        if (!loading.state) live.state(loaded.workingState);
        this.opts.snapshot(sessionId, loaded, { settings: loading.settings, title: loading.title, state: loading.state || staleWait || ((!!ask || otherWait) && loaded.workingState === 'idle') });
        void (this.opts.otherWait?.(sessionId, otherWait), c.loaded.add(sessionId), this.opts.ask?.(sessionId, ask));
      }
      void ((c.failures = 0), (c.warned = false));
    } catch {
      if (this.current(c, key)) this.failed(c);
    }
  }
  private failed(c: Connection): void {
    if (!c.client && c.retryAt > this.now()) return;
    void (this.close(c), (c.retryAt = this.now() + Math.min(300_000, 30_000 * 2 ** Math.min(c.failures++, 4))));
    if (!c.warned) void ((c.warned = true), (this.opts.warn ?? console.warn)(`  Cloud stream for ${c.id} unavailable; using Factory polling until it reconnects.`));
  }
}
