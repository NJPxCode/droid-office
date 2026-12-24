import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { DroidIdleActivity } from '@factory/droid-sdk';
import type { Menu } from '../../shared/asks.js';
import { cloudScreen } from '../../shared/cloud-screen.js';
import * as fc from '../../shared/factory-cloud.js';
import { anyComputer, computerOf, type FactoryComputer, type FactoryComputersState } from '../../shared/factory-computers.js';
import { ENV_PHASE_WORD, canStartFrom, environmentPhase, instanceName, repoFolder, type FactoryEnvironmentsState } from '../../shared/factory-environments.js';
import { NEW_SESSION_GRACE_MS, mergeMessages, messageOf } from '../../shared/factory-sessions.js';
import { forgeOf, forgeWords, repoWebUrl } from '../../shared/floors.js';
import { PROMPTS, fillPrompt, forgeVars, type PromptId, type PromptVars } from '../../shared/prompts.js';
import { isAgentEffort, type ClientMsg, type WorkerInfo, type WorkerStatus } from '../../shared/protocol.js';
import type { CloudWorkers } from '../cloud-workers.js';
import { fallbackTask } from '../tasks.js';
import type { ThreadLiveInputs } from '../thread-live.js';
import type { ThreadPage } from '../worker-thread.js';
import { FactoryError, type FactoryApi } from './api.js';
import { askAnswer, askedQuestions, askMenu, type AskReply, type CloudAsk } from './cloud-ask.js';
import { CloudStream, type CloudStreamOptions } from './cloud-stream.js';
import { record } from './cloud-stream-messages.js';
import { CloudThreadReader } from './cloud-thread.js';
import type { ComputersFeature } from './computers.js';
import { HttpError, SliceFeature, badRequest, enc, list, notFound, rt, str, type FactoryRoute, type FeatureHost } from './feature.js';
import { alreadyGone, whileNew, type NewSessionOptions } from './new-session.js';
import type { FactoryRegistry } from './registry.js';
import type { SessionsFeature } from './sessions.js';
export type CloudFloor = { id: string; name: string; cloud: CloudWorkers; unstage(ids: readonly string[]): void; repo?: string; branch?(): string | undefined };
export type CloudOptions = { key?: () => string | undefined; streamClient?: CloudStreamOptions['client']; modelName?(id: string): string | undefined; floors(): Iterable<CloudFloor>; agentArgs: readonly string[] } & {
  computers(): FactoryComputersState | undefined;
  environments?(): FactoryEnvironmentsState | undefined;
  computerMade?(c: FactoryComputer): void;
  computerDeleted?(id: string): void;
  toast(floorId: string, text: string, level?: 'info' | 'warn' | 'error'): void;
} & {
  now?: () => number;
  retry?: Omit<NewSessionOptions, 'now'>;
  sessionDeleted?(sessionId: string): void;
  instanceWait?: { everyMs: number; maxMs: number };
  prompt?(id: PromptId, vars: PromptVars): string;
  onThreadChange?(workerId: string): void;
};
export type CloudMessageContext = { who: string; client: string; warn(text: string): void; done?(error?: string, workerId?: string): void; takeIssue?(issue: number): void };
type Session = { status?: unknown; messageCount?: unknown; updatedAt?: unknown; title?: unknown; sessionSettings?: { model?: unknown; reasoningEffort?: unknown } };
type WorkerMsg = Extract<ClientMsg, { workerId: string }>;
const MEDIA: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const THREAD_EVENTS = new Set(['assistant_text_delta', 'thinking_text_delta', 'tool_call', 'tool_result', 'create_message', 'assistant_message_retracted', 'droid_working_state_changed', 'agent_turn_completed']);
const NOT_CONNECTED = "The office isn't connected to Factory: connect it in ⚙️ Settings → Connections";
const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};
const imageIds = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && /^[0-9a-f]{16}$/.test(x)).slice(0, 10) : []);
function reportModel(opts: CloudOptions, floor: CloudFloor, info: WorkerInfo, value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return;
  const model = value.trim().slice(0, 256);
  let warn = false;
  const updated = floor.cloud.update(info.id, (i) => {
    i.activeModel = model;
    if (i.model && i.model !== model && i.cloud && !i.cloud.modelMismatchWarned) void ((i.cloud = { ...i.cloud, modelMismatchWarned: true }), (warn = true));
  });
  if (warn && updated) {
    const nm = (id: string) => clip(opts.modelName?.(id) || id, 120);
    opts.toast(floor.id, `☁ Factory runs ${updated.name} on ${nm(model)}, not ${nm(updated.model!)}`, 'warn');
  }
}
export function cloudRefusal(w: WorkerInfo, t: ClientMsg['t']): string {
  const where = w.cloud ? fc.cloudBadge(w.cloud) : 'a Factory computer';
  if (t === 'worker.shoot') return `${w.name} works on ${where}: there's nobody really at this desk to shoot`;
  if (t === 'worker.pr' || t.startsWith('changes.')) return `${w.name} works on ${where}, not in a checkout on this machine: ask it to commit and open the pull request itself`;
  return `${w.name} works on ${where}: that only works for a worker on this machine`;
}
function cloudContextVars(floor: Pick<CloudFloor, 'name' | 'repo'>, name: string, c: fc.CloudWorker, branch: string | undefined, clone: boolean): PromptVars {
  const repo = floor.repo;
  const forge = forgeOf(repo);
  const w = forgeWords(forge);
  const url = repo ? repoWebUrl(repo) : '';
  const f = c.cwd ? `\`${c.cwd}\`` : "the computer's home folder";
  let where = `Your session starts in ${f}.`;
  if (repo && clone) where = `Your session starts in ${f}, the repository's clone on this computer.`;
  else if (repo && c.cwd) where = `Your session starts in ${f}. If it isn't a clone of ${repo}, find the repository's clone on this computer or clone ${url}, and work there.`;
  else if (repo) where = `Your session starts in ${f}, which may not hold the repository: find its clone on this computer, or clone ${url}, and work there.`;
  const repository = repo ? `Repository: ${repo} on ${w.site} (${url}). Use \`${w.cli}\` for its issues and ${w.pull}s.` : '';
  const base = branch ? `Base new work and ${w.pull}s on \`${branch}\`, the floor branch, unless the task names another.` : '';
  return { ...forgeVars(forge), name, floor: floor.name, computer: c.computerName, repo: repo ?? '', url, branch: branch ?? '', folder: c.cwd ?? '', repository, where, base };
}
export class CloudFeature extends SliceFeature<'cloud'> {
  readonly interval = 60_000;
  readonly fastInterval = 4000;
  private opts: CloudOptions;
  private now: () => number;
  readonly threads: CloudThreadReader;
  readonly stream?: CloudStream;
  private st = {
    due: new Set<string>(),
    revs: new Map<string, number>(),
    acc: new Map<string, number>(),
    screens: new Set<string>(),
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    asks: new Map<string, { ask: CloudAsk; answers: string[]; sending?: boolean }>(),
    wait: new Set<string>(),
  };
  readonly routes: readonly FactoryRoute[] = [
    rt('POST', '/hire', async ({ api, json, by }) => ({ worker: await this.hire(api, await json<Record<string, unknown>>(), by) })),
    rt('POST', '/:id/message', async ({ params, json }) => {
      const b = await json<{ text?: unknown; images?: unknown }>();
      const why = await this.send(params.id, str(b.text, 20_000), imageIds(b.images));
      if (why) throw typeof why === 'string' ? badRequest(why) : why;
      return { ok: true };
    }),
    rt('POST', '/:id/interrupt', async ({ api, params }) => (await this.interrupt(api, params.id), { ok: true })),
  ];
  constructor(host: FeatureHost, opts: CloudOptions) {
    super('cloud', host, fc.emptyCloud);
    void ((this.opts = opts), (this.now = opts.now ?? Date.now), (this.threads = new CloudThreadReader(() => host.api(), { now: this.now, streaming: (id) => this.stream?.healthy(id) ?? false })));
    if (!opts.key) return;
    const sources = () => [...this.opts.floors()].flatMap((f) => f.cloud.list().flatMap((w) => (w.sessionId && w.cloud && !w.cloud.error ? [{ sessionId: w.sessionId, computerId: w.cloud.computerId }] : [])));
    this.stream = new CloudStream({
      api: () => host.api(),
      key: opts.key,
      now: this.now,
      client: opts.streamClient,
      sources,
      reset: () => void void (this.threads.clear(), this.st.screens.clear(), this.st.revs.clear(), this.st.acc.clear(), this.st.wait.clear(), [...this.st.asks.keys()].forEach((id) => this.clearAsk(id))),
      snapshot: (id, snap, sup) => {
        const s = record(snap.session);
        const msgs = Array.isArray(s.messages) ? s.messages : [];
        void (this.threads.streamSnapshot(id, msgs, snap.hasOlderMessages === true), this.acceptFrom(id, msgs), this.streamMeta(id, sup.settings ? {} : record(snap.settings), sup.title ? undefined : s.title));
        this.st.revs.set(id, (this.st.revs.get(id) ?? 0) + 1);
        if (!sup.state) {
          if (snap.workingState === 'idle') this.clearAsk(id);
          this.streamState(id, snap.workingState, snap.activity);
        }
        this.streamPaint(id);
        const f = this.session(id);
        if (f) this.opts.onThreadChange?.(f.info.id);
      },
      notification: (id, n) => this.streamEvent(id, n),
      liveChanged: (id) => {
        const found = this.session(id);
        if (!found) return;
        const usage = this.stream?.threadLive(id, false)?.context;
        if (usage) found.floor.cloud.update(found.info.id, (w) => (w.contextPercent = Math.min(100, Math.round((100 * usage.used) / usage.limit))));
        this.opts.onThreadChange?.(found.info.id);
      },
      ask: (id, ask) => this.streamAsk(id, ask),
      waiting: (id) => this.st.asks.has(id) || this.st.wait.has(id),
      otherWait: (id, w) => (w ? void (this.st.wait.add(id), this.streamState(id, 'waiting_for_tool_confirmation')) : this.st.wait.delete(id) && !this.st.asks.has(id) ? this.finishAsk(id) : undefined),
    });
    this.stream.start();
  }
  connectionChanged = () => void this.stream?.sync();
  override reset() {
    void (this.stream?.reset(), this.threads.clear());
    super.reset();
  }
  stop() {
    this.stream?.stop();
    if (this.st.timer) clearTimeout(this.st.timer);
    this.st.timer = undefined;
  }
  api = () => this.host.api();
  recheck = (id: string) => void (this.st.due.add(id), this.host.pollSoon());
  private awaitingReply = (f: CloudFloor, id: string, now: number) => {
    const by = f.cloud.turn(id)?.replyBy;
    return by !== undefined && now < by;
  };
  private whileNew = <T>(info: WorkerInfo, call: () => Promise<T>) => whileNew(info.createdAt, call, { now: this.now, ...this.opts.retry });
  private waitAcc = (id: string, turn: fc.CloudTurn | undefined) => {
    const a = this.st.acc.get(id);
    return turn?.sentAt !== undefined && (a === undefined || turn.sentAt > a);
  };
  private live(sid: string, turn: fc.CloudTurn | undefined) {
    if (!this.stream?.healthy(sid)) return false;
    if (turn?.backgroundSince !== undefined) return true;
    if (turn?.completedAt !== undefined) return this.now() - turn.completedAt < this.fastInterval;
    return turn?.sentAt === undefined || (!!turn.seenBusy && !(this.waitAcc(sid, turn) && this.now() - turn.sentAt >= 30_000));
  }
  private fill = (id: PromptId, vars: PromptVars) => (this.opts.prompt ? this.opts.prompt(id, vars) : fillPrompt(PROMPTS[id].text, vars)).trim();
  find(id: string): { floor: CloudFloor; info: WorkerInfo } | undefined {
    for (const floor of this.opts.floors()) {
      const info = floor.cloud.get(id);
      if (info) return { floor, info };
    }
    return undefined;
  }
  private session(id: string): { floor: CloudFloor; info: WorkerInfo } | undefined {
    for (const floor of this.opts.floors()) {
      const info = floor.cloud.list().find((w) => w.sessionId === id);
      if (info) return { floor, info };
    }
    return undefined;
  }
  busy(): boolean {
    const now = this.now();
    for (const f of this.opts.floors()) for (const w of f.cloud.list()) if (w.status === 'working' || w.status === 'starting' || this.awaitingReply(f, w.id, now)) return true;
    return false;
  }
  async interrupt(api: FactoryApi, id: string): Promise<void> {
    const found = this.find(id);
    if (!found?.info.sessionId) throw notFound('No such cloud worker');
    void (await this.whileNew(found.info, () => api.post(`/sessions/${enc(found.info.sessionId!)}/interrupt`, {})), this.recheck(found.info.id));
  }
  thread(id: string, before?: number): Promise<ThreadPage> | undefined {
    const found = this.find(id);
    if (!found) return undefined;
    const { info } = found;
    void this.stream?.sync();
    if (!info.sessionId) return Promise.resolve({ entries: [], hasMore: false, error: `${info.name} has no Factory session` });
    return this.threads.read({ sessionId: info.sessionId, createdAt: info.createdAt, busy: info.status === 'working' || info.status === 'starting' }, before);
  }
  threadLive(workerId: string): ThreadLiveInputs | undefined {
    const found = this.find(workerId);
    if (!found?.info.sessionId) return undefined;
    const { info, floor } = found;
    const sessionId = found.info.sessionId;
    const background = info.status === 'working' && floor.cloud.turn(workerId)?.backgroundSince !== undefined;
    const live = this.stream?.threadLive(sessionId, info.status === 'working');
    return { sessionId, cloud: true, status: live || background ? info.status : 'idle', workingSince: info.workingSince, ask: info.ask, activeTool: new Map(), background, ...live };
  }
  private streamState(id: string, state: unknown, activity?: unknown): void {
    const found = this.session(id);
    if (!found || typeof state !== 'string') return;
    const { floor, info } = found;
    const background = state === 'idle' && activity === DroidIdleActivity.AwaitingBackgroundWork;
    if (!background && state !== 'waiting_for_tool_confirmation') this.clearAsk(id);
    const turn = floor.cloud.turn(info.id);
    if (state === 'idle' && !background) {
      if ((info.status === 'needs_input' || (turn?.seenBusy && info.status === 'working')) && !this.waitAcc(id, turn)) {
        void (floor.cloud.update(info.id, (_, w) => (w.turn = {})), floor.cloud.setStatus(info.id, 'done'));
      } else if (turn?.backgroundSince !== undefined) floor.cloud.update(info.id, (_, w) => delete w.turn.backgroundSince);
    } else {
      floor.cloud.update(info.id, (i, w) => {
        w.turn = { ...w.turn, seenBusy: true };
        delete w.turn.completedAt;
        if (background) w.turn.backgroundSince ??= this.now();
        else delete w.turn.backgroundSince;
        if (i.cloud?.error) i.cloud = { ...i.cloud, error: undefined };
      });
      floor.cloud.setStatus(info.id, state === 'waiting_for_tool_confirmation' || this.st.asks.has(id) || this.st.wait.has(id) ? 'needs_input' : 'working');
    }
  }
  private streamEvent(id: string, n: Record<string, unknown>): void {
    void (this.st.revs.set(id, (this.st.revs.get(id) ?? 0) + 1), this.threads.streamEvent(id, n), this.streamPaint(id));
    const found = this.session(id);
    if (!found) return;
    const { floor, info } = found;
    if (n.type === 'create_message') {
      const m = record(n.message);
      if (m.role === 'user' && m.visibility !== 'llm_only') this.st.acc.set(id, this.now());
    }
    if (n.type === 'settings_updated') this.streamMeta(id, record(n.settings));
    if (n.type === 'session_title_updated') this.streamMeta(id, {}, n.title);
    if (n.type === 'droid_working_state_changed') this.streamState(id, n.newState, n.activity);
    const held = this.st.asks.get(id);
    if ((n.type === 'ask_user_resolved' && held && Array.isArray(n.requestIds) && n.requestIds.includes(held.ask.requestId)) || (n.type === 'tool_result' && n.toolUseId && n.toolUseId === held?.ask.toolCallId)) this.finishAsk(id);
    if (n.type === 'session_closed' || ((n.type === 'session_process_exited' || n.type === 'session_inactivity') && info.status === 'working' && floor.cloud.turn(info.id)?.backgroundSince !== undefined)) {
      this.streamState(id, 'idle');
      this.opts.onThreadChange?.(info.id);
    }
    if (n.type === 'tool_call') {
      const tool = fc.latestTool([{ role: 'assistant', content: [n.toolUse] }]);
      if (tool) floor.cloud.update(info.id, (i) => ((i.activity = tool.activity), (i.action = tool.action)));
    }
    if (n.type === 'agent_turn_completed') {
      const completed = n.reason === 'completed';
      if (held && !completed) this.clearAsk(id);
      if (!this.waitAcc(id, floor.cloud.turn(info.id))) {
        const reply = [...this.threads.messages(id)].reverse().find((m) => m.role === 'assistant' && m.blocks.some((b) => b.type === 'text'));
        const text = reply?.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(' ');
        floor.cloud.update(info.id, (i, w) => {
          // The CLI sends turn completion before the idle report that says whether it will wake again.
          if (!completed) w.turn = {};
          else if (i.status === 'working' && w.turn.backgroundSince === undefined) w.turn = { ...w.turn, seenBusy: true, completedAt: this.now() };
          if (text) void ((i.activity = clip(text, 80)), i.task && (i.task = { ...i.task, summary: clip(text, 140) }));
          if (n.reason !== 'completed' && n.reason !== 'cancelled') i.activity = `Factory session ended: ${String(n.reason).slice(0, 80)}`;
        });
        if (!completed) floor.cloud.setStatus(info.id, 'done');
      }
    }
    if (typeof n.type === 'string' && THREAD_EVENTS.has(n.type)) this.opts.onThreadChange?.(info.id);
  }
  private streamAsk(id: string, ask: CloudAsk | undefined): void {
    if (!ask) return void this.clearAsk(id);
    const held = this.st.asks.get(id);
    const same =
      held &&
      held.ask.toolCallId === ask.toolCallId &&
      (ask.toolCallId || held.ask.requestId === ask.requestId) &&
      held.ask.questions.length === ask.questions.length &&
      ask.questions.every(({ descriptions: d, ...q }, i) => {
        const { descriptions: o, ...p } = held.ask.questions[i]!;
        return isDeepStrictEqual(q, p) && (!o || !d || isDeepStrictEqual(o, d));
      });
    if (same) {
      ask = { ...ask, questions: ask.questions.map((q, i) => (q.descriptions ? q : { ...q, descriptions: held.ask.questions[i]?.descriptions })) };
      if (held.ask.requestId === ask.requestId) held.ask = ask;
      else this.st.asks.set(id, { ask, answers: held.answers });
    } else this.st.asks.set(id, { ask, answers: [] });
    this.paintAsk(id);
  }
  private paintAsk(id: string) {
    const found = this.session(id);
    const entry = this.st.asks.get(id);
    if (!found || !entry) return;
    const next = entry.ask.questions[entry.answers.length];
    found.floor.cloud.update(found.info.id, (i, w) => {
      void ((w.turn = { ...w.turn, seenBusy: true }), (i.ask = { kind: 'question', questions: askedQuestions(entry.ask) }));
      if (i.cloud) i.cloud = { ...i.cloud, menu: next ? askMenu(next) : undefined };
    });
    found.floor.cloud.setStatus(found.info.id, 'needs_input');
  }
  private clearAsk(id: string) {
    const had = this.st.asks.delete(id);
    const f = this.session(id);
    if (f && (had || f.info.ask || f.info.cloud?.menu)) f.floor.cloud.update(f.info.id, (i) => ((i.ask = undefined), i.cloud?.menu && (i.cloud = { ...i.cloud, menu: undefined })));
  }
  private finishAsk(id: string) {
    this.clearAsk(id);
    const f = this.session(id);
    if (!f) return;
    if (f.info.status === 'needs_input' && !this.st.wait.has(id)) f.floor.cloud.setStatus(f.info.id, 'working');
    this.opts.onThreadChange?.(f.info.id);
  }
  async answer(id: string, shown: Menu, reply: AskReply): Promise<string | undefined> {
    const found = this.find(id);
    const sid = found?.info.sessionId;
    const entry = sid ? this.st.asks.get(sid) : undefined;
    if (!found || !sid || !entry || !this.stream) return 'The question changed or was already answered. Your answer was not sent.';
    if (entry.sending) return 'The office is already sending this answer.';
    const res = askAnswer(found.info.cloud?.menu, shown, reply);
    if ('error' in res) return res.error;
    const answers = [...entry.answers, res.answer];
    if (answers.length < entry.ask.questions.length) return void ((entry.answers = answers), this.paintAsk(sid));
    entry.sending = true;
    try {
      const outcome = await this.stream.answer(
        sid,
        entry.ask.requestId,
        entry.ask.questions.map((q, i) => ({ index: q.index, question: q.question, answer: answers[i]! })),
      );
      if (this.st.asks.get(sid) === entry) this.finishAsk(sid);
      return outcome === 'stale' ? 'This question is no longer pending in Factory.' : undefined;
    } catch (e) {
      if (e instanceof FactoryError && (e.status === 403 || e.status === 503)) return 'Factory cannot take this answer over its API. Answer in Factory or try again when the relay reconnects.';
      return 'Factory did not confirm the answer. Check the Factory session before trying again.';
    } finally {
      entry.sending = false;
    }
  }
  private acceptFrom(id: string, msgs: readonly unknown[]) {
    const f = this.session(id);
    const sentAt = f?.floor.cloud.turn(f.info.id)?.sentAt;
    if (
      sentAt !== undefined &&
      msgs.some((r) => {
        const m = record(r);
        return m.role === 'user' && m.visibility !== 'llm_only' && typeof m.createdAt === 'number' && m.createdAt >= sentAt - fc.CLOCK_SKEW_MS;
      })
    )
      this.st.acc.set(id, this.now());
  }
  private streamMeta(id: string, settings: Record<string, unknown>, title?: unknown) {
    const f = this.session(id);
    if (!f) return;
    reportModel(this.opts, f.floor, f.info, settings.modelId);
    f.floor.cloud.update(f.info.id, (i) => {
      if (isAgentEffort(settings.reasoningEffort)) i.activeEffort = settings.reasoningEffort;
      if (typeof title === 'string' && title.trim()) i.title = clip(title, 120);
    });
  }
  private streamPaint(id: string) {
    this.st.screens.add(id);
    if (this.st.timer) return;
    (this.st.timer = setTimeout(() => {
      this.st.timer = undefined;
      for (const sid of this.st.screens) {
        const f = this.session(sid);
        const frame = cloudScreen(this.threads.messages(sid).slice(-20));
        if (f && frame) f.floor.cloud.setScreen(f.info.id, frame);
      }
      this.st.screens.clear();
    }, 250)).unref?.();
  }
  private computer(id: string): fc.CloudComputer | undefined {
    const c = this.opts.computers() && anyComputer(this.opts.computers()!, id);
    return c && { id: c.id, name: c.name, providerType: c.providerType, status: c.status, remoteUser: c.remoteUser };
  }
  private async startInstance(api: FactoryApi, envId: string, envName: string): Promise<FactoryComputer> {
    const made = computerOf(await api.post('/computers', { name: instanceName(envName, randomBytes(4).toString('hex')), source: { kind: 'environment', environmentId: envId, isListed: false } }));
    if (!made) throw new HttpError(502, `Factory made no computer from ${envName} (it didn't say which)`);
    const { everyMs, maxMs } = this.opts.instanceWait ?? { everyMs: 2000, maxMs: fc.CLOUD_INSTANCE_MAX_MS };
    const until = this.now() + maxMs;
    let c: FactoryComputer = made;
    this.opts.computerMade?.(c);
    try {
      while (c.status !== 'active') {
        if (c.status === 'error') throw new HttpError(502, `${c.name} didn't start from ${envName} on Factory`);
        if (this.now() >= until) throw new HttpError(504, `${c.name} didn't start from ${envName} within ${Math.round(maxMs / 60_000)} minutes`);
        void (await new Promise((r) => setTimeout(r, everyMs)), (c = computerOf(await api.get(`/computers/${enc(made.id)}`, { includeProvisioningSteps: true })) ?? c), this.opts.computerMade?.(c));
      }
    } catch (err) {
      await this.deleteInstance(api, made.id);
      throw err;
    }
    return c;
  }
  async deleteInstance(api: FactoryApi, id: string): Promise<boolean> {
    try {
      await api.delete(`/computers/${enc(id)}`);
    } catch (e) {
      if (!(e instanceof FactoryError && e.status === 404)) return false;
    }
    return this.opts.computerDeleted?.(id), true;
  }
  private validateHire(body: Record<string, unknown>, ssh: boolean) {
    const floor = [...this.opts.floors()].find((f) => f.id === str(body.floor, 64));
    if (!floor) throw badRequest('That floor is no longer in the building');
    const images = imageIds(body.images);
    if (ssh && images.length) throw badRequest('Pictures are not available to SSH workers yet');
    const envId = str(body.environmentId, 128);
    const env = envId ? this.opts.environments?.()?.items.find((e) => e.id === envId) : undefined;
    const computer = envId ? undefined : this.computer(str(body.computerId, 128));
    if (envId) {
      if (!env) throw badRequest("That Environment isn't on Factory any more");
      if (!canStartFrom(env)) throw badRequest(`${env.name} is ${ENV_PHASE_WORD[environmentPhase(env)].toLowerCase()}: a computer starts from an Environment once it has built`);
    } else {
      if (!computer) throw badRequest("That computer isn't on Factory any more");
      if (!fc.canHost(computer)) throw badRequest(`${computer.name} is ${computer.status}: only an active computer can take a ${ssh ? 'worker' : 'session'}`);
    }
    const model = str(body.model, 257) || undefined;
    if (model && (model.length > 256 || /[\s\p{Cc}]/u.test(model))) throw badRequest('That model id is not valid');
    if (model?.startsWith('custom:')) throw badRequest(`Your own (BYOK) models only run on this machine: pick one of Factory's for ${ssh ? 'an SSH' : 'a cloud'} worker`);
    const typedCwd = str(body.cwd, 5000);
    const typedWhere = fc.sessionCwd(typedCwd, computer ?? { name: env!.name, providerType: 'e2b', remoteUser: 'factory-user' });
    if (typeof typedWhere === 'string') throw badRequest(typedWhere);
    return { floor, images, env, computer, model, typedCwd, typedWhere };
  }
  private async resolveHost(api: FactoryApi, h: ReturnType<CloudFeature['validateHire']>) {
    if (!h.env) return { host: h.computer!, where: h.typedWhere, instance: undefined as FactoryComputer | undefined, catchUp: false };
    const inst = await this.startInstance(api, h.env.id, h.env.name);
    const host: fc.CloudComputer = { id: inst.id, name: inst.name, providerType: inst.providerType, status: inst.status, remoteUser: inst.remoteUser };
    const typed = fc.sessionCwd(h.typedCwd, host);
    if (typeof typed === 'string') {
      await this.deleteInstance(api, inst.id);
      throw badRequest(typed);
    }
    const dir = typed.cwd ? undefined : repoFolder(inst.repos, h.floor.repo);
    return { host, where: dir ? { cwd: dir } : typed, instance: inst, catchUp: !!dir };
  }
  async prepareSsh(api: FactoryApi, body: Record<string, unknown>): Promise<fc.SshWorker> {
    const h = this.validateHire(body, true);
    const { host, where } = await this.resolveHost(api, h);
    const envPart = h.env ? { environmentId: h.env.id, environmentName: h.env.name, instance: true as const } : {};
    return { computerId: host.id, computerName: host.name, provider: host.providerType, ...where, ...(host.remoteUser ? { remoteUser: host.remoteUser } : {}), ...envPart };
  }
  releaseSsh = async (api: FactoryApi, target: fc.SshWorker): Promise<boolean> => !target.instance || this.deleteInstance(api, target.computerId);
  async hire(api: FactoryApi, body: Record<string, unknown>, by: string, checkModel?: () => string | undefined): Promise<WorkerInfo> {
    const h = this.validateHire(body, false);
    const deskId = str(body.deskId, 32);
    const effort = isAgentEffort(body.effort) ? body.effort : undefined;
    const prompt = str(body.prompt, 20_000);
    const held = h.floor.cloud.hold(deskId);
    if (held) throw badRequest(held);
    const autonomy = fc.officeAutonomy(this.opts.agentArgs);
    let inst: FactoryComputer | undefined;
    let host!: fc.CloudComputer;
    let where!: { cwd?: string };
    let catchUp = false;
    let made: { sessionId?: unknown; sessionSettings?: Session['sessionSettings'] };
    try {
      const r = await this.resolveHost(api, h);
      ({ host, where, instance: inst, catchUp } = r);
      const denied = checkModel?.();
      if (denied) throw badRequest(denied);
      const ss = { interactionMode: 'auto', autonomyLevel: autonomy, ...(h.model ? { model: h.model } : {}), ...(effort ? { reasoningEffort: effort } : {}) };
      made = await api.post('/sessions', { computerId: host.id, ...where, sessionSettings: ss });
      if (typeof made?.sessionId !== 'string' || !made.sessionId) throw new HttpError(502, "Factory made no session (it didn't say which)");
    } catch (err) {
      h.floor.cloud.release(deskId);
      if (inst) await this.deleteInstance(api, inst.id);
      throw err;
    }
    const envPart = h.env ? { environmentId: h.env.id, environmentName: h.env.name, instance: true as const } : {};
    const place: fc.CloudWorker = { computerId: host.id, computerName: host.name, provider: host.providerType, ...where, autonomy, intro: true, ...envPart, ...(catchUp ? { catchUp: true } : {}) };
    const model = h.model ?? (typeof made.sessionSettings?.model === 'string' ? made.sessionSettings.model : undefined);
    const info = h.floor.cloud.add({ deskId, by, sessionId: made.sessionId as string, prompt: prompt || (h.images.length ? 'See the attached images' : undefined), model, effort, cloud: place });
    if (info.prompt) h.floor.cloud.update(info.id, (i) => (i.task = fallbackTask(info.prompt!)));
    void (this.opts.toast(h.floor.id, `${by} hired ${info.name} on ${fc.cloudBadge(place)}${info.prompt ? ' with a task' : ''}`), reportModel(this.opts, h.floor, info, made.sessionSettings?.model));
    if (prompt || h.images.length) void this.send(info.id, prompt, h.images).then((w) => w && this.opts.toast(h.floor.id, `☁ ${info.name} didn't get its first prompt: ${w instanceof Error ? w.message : w}`, 'warn'));
    return h.floor.cloud.get(info.id) ?? info;
  }
  async send(id: string, text: string, images: readonly string[]): Promise<string | Error | undefined> {
    const found = this.find(id);
    if (!found) return 'That worker has gone home';
    const { floor, info } = found;
    const pics = images.slice(0, 10).flatMap((img) => {
      const p = floor.cloud.drops.stagedPicture(img);
      return p ? [{ type: 'base64' as const, data: p.body.toString('base64'), mediaType: MEDIA[p.ext] ?? 'image/png' }] : [];
    });
    floor.unstage(images);
    const message = text.trim() || (pics.length ? 'See the attached images' : '');
    if (!message) return 'Type something to send';
    const api = this.host.api();
    if (!api) return NOT_CONNECTED;
    if (info.cloud?.error) return `${info.name} can't take prompts right now: ${info.cloud.error}`;
    const before = info.status;
    const intro = info.cloud?.intro === true;
    const catchUp = info.cloud?.catchUp === true;
    const introText = intro ? this.fill('cloud.context', cloudContextVars(floor, info.name, info.cloud!, floor.branch?.(), catchUp)) : '';
    const catchText = catchUp ? this.fill('cloud.environment', { environment: info.cloud!.environmentName ?? 'it was started from', folder: info.cloud!.cwd ?? '.' }) : '';
    const lead = [introText, catchText].filter(Boolean).join('\n\n');
    const was = floor.cloud.turn(id) ?? {};
    const count = floor.cloud.seen(id)?.count ?? 0;
    floor.cloud.update(id, (i, w) => {
      if (i.cloud) void (delete i.cloud.intro, delete i.cloud.catchUp);
      void ((w.turn = { sentAt: this.now(), countAtSend: count }), (i.activity = clip(message, 80)), (i.lastInputAt = this.now()));
      if (!i.task) i.task = fallbackTask(message);
      if (!i.prompt) i.prompt = message;
    });
    floor.cloud.setStatus(id, 'working');
    try {
      await this.whileNew(info, () => api.post(`/sessions/${enc(info.sessionId!)}/messages`, { text: lead ? `${lead}\n\n${message}` : message, ...(pics.length ? { images: pics } : {}) }));
    } catch (err) {
      floor.cloud.update(id, (i, w) => {
        w.turn = was;
        if (intro && i.cloud) i.cloud.intro = true;
        if (catchUp && i.cloud) i.cloud.catchUp = true;
        i.activity = clip(`Couldn't send: ${(err as Error).message}`, 80);
      });
      return floor.cloud.setStatus(id, before === 'starting' ? 'idle' : before), err as Error;
    }
    return this.recheck(id), undefined;
  }
  async sendHome(id: string, deleteSession: boolean): Promise<{ note?: string; error?: string }> {
    const found = this.find(id);
    if (!found) return {};
    const { floor, info } = found;
    void (floor.cloud.remove(id), void this.stream?.sync(), this.st.due.delete(id));
    const sid = info.sessionId;
    if (sid) void (this.threads.forget(sid), this.st.asks.delete(sid), this.st.wait.delete(sid), this.st.revs.delete(sid), this.st.acc.delete(sid), this.st.screens.delete(sid));
    const inst = info.cloud?.instance === true;
    const busy = info.status === 'working' || info.status === 'starting';
    if (!sid || (!inst && !busy && !deleteSession)) return {};
    const api = this.host.api();
    if (!api)
      return {
        error: inst
          ? `☁ The office isn't connected to Factory, so ${info.name}'s computer ${info.cloud?.computerName} is still there: delete it in Factory`
          : `☁ The office isn't connected to Factory, so ${info.name}'s session ${deleteSession ? 'is still there' : 'keeps going'} on ${info.cloud?.computerName ?? 'Factory'}`,
      };
    const p = `/sessions/${enc(sid)}`;
    const asked = this.now();
    const interrupt = () => this.whileNew(info, () => api.post(`${p}/interrupt`, {}));
    let sErr: string | undefined;
    try {
      if (busy && !inst) await interrupt();
      if (deleteSession) await this.whileNew(info, () => api.delete(p));
    } catch (err) {
      if (!alreadyGone(err, info.createdAt, asked)) sErr = (err as Error).message;
    }
    if (deleteSession && !sErr) this.opts.sessionDeleted?.(sid);
    if (inst) {
      const name = info.cloud?.computerName ?? 'computer';
      if (!(await this.deleteInstance(api, info.cloud!.computerId))) {
        if (busy) await interrupt().catch(() => undefined);
        return { error: `☁ Couldn't delete ${info.name}'s computer ${name}: delete it in the Computers window${sErr ? `. Its session: ${sErr}` : ''}` };
      }
      if (sErr) return { error: `☁ ${info.name}'s computer ${name} was deleted, but its session wasn't: ${sErr}` };
      return { note: deleteSession ? `🗑️ ${info.name}'s computer ${name} and its session were deleted` : `🗑️ ${info.name}'s computer ${name} was deleted; its session stays archived in Factory` };
    }
    return sErr ? { error: `☁ ${info.name}'s session: ${sErr}` } : { note: deleteSession ? `🗑️ ${info.name}'s Factory session was deleted` : `☁ ${info.name}'s session was stopped; it stays in Factory's sessions` };
  }
  private broken(floor: CloudFloor, id: string, why: string, now: number) {
    void (floor.cloud.update(id, (i) => {
      if (i.cloud) i.cloud = { ...i.cloud, error: why };
      i.activity = `☁ ${why[0].toUpperCase()}${why.slice(1)}`;
    }),
    floor.cloud.polled(id, undefined, {}, now));
    void (floor.cloud.setStatus(id, 'exited'), this.opts.onThreadChange?.(id));
  }
  private async pollOne(api: FactoryApi, floor: CloudFloor, info: WorkerInfo, now: number): Promise<void> {
    const id = info.id;
    const rev = this.st.revs.get(info.sessionId!);
    const sid = enc(info.sessionId!);
    const comps = this.opts.computers();
    const comp = comps && anyComputer(comps, info.cloud?.computerId);
    if (comps?.fetchedAt && !comps.error && !comp) return this.broken(floor, id, `its computer ${info.cloud?.computerName ?? ''} is no longer on Factory`.replace('  ', ' '), now);
    if (comp?.status === 'error') return this.broken(floor, id, `its computer ${comp.name} has a problem on Factory`, now);
    let s: Session;
    try {
      s = await api.get<Session>(`/sessions/${sid}`);
    } catch (err) {
      if (err instanceof FactoryError && err.status === 404 && (floor.cloud.seen(id) || now - info.createdAt > NEW_SESSION_GRACE_MS)) return this.broken(floor, id, 'its session is gone from Factory', now);
      throw err;
    }
    let turn: fc.CloudTurn = floor.cloud.turn(id) ?? {};
    const count = Number(s?.messageCount) || 0;
    const updatedAt = Number(s?.updatedAt) || 0;
    if (this.stream && (turn.backgroundSince !== undefined || turn.completedAt !== undefined) && this.st.revs.get(info.sessionId!) === rev) {
      const sample = await this.stream.workingState(info.sessionId!);
      if (sample && this.st.revs.get(info.sessionId!) === rev && turn === floor.cloud.turn(id) && !this.st.asks.has(info.sessionId!) && !this.st.wait.has(info.sessionId!)) {
        this.streamState(info.sessionId!, sample.workingState, sample.activity);
        this.opts.onThreadChange?.(id);
      }
      turn = floor.cloud.turn(id) ?? {};
    }
    if (this.live(info.sessionId!, turn) || this.st.revs.get(info.sessionId!) !== rev) return floor.cloud.polled(id, { count, updatedAt }, turn, now);
    let mapped = fc.cloudStatus({ status: String(s?.status ?? ''), messageCount: count }, turn, now);
    const seen = floor.cloud.seen(id);
    const moved = !seen || seen.count !== count || seen.updatedAt !== updatedAt;
    const watching = mapped.status === 'working' && turn.sentAt !== undefined && s?.status === 'idle';
    const awaiting = mapped.status === undefined && turn.replyBy !== undefined && now < turn.replyBy;
    let messages: unknown[] | undefined;
    if (count > 0 && (moved || watching || awaiting || (mapped.status === 'done' && info.status !== 'done')))
      try {
        const r = await api.get<{ messages?: unknown[] }>(`/sessions/${sid}/messages`, { limit: 20 });
        messages = Array.isArray(r?.messages) ? r.messages : undefined;
      } catch {}
    if (this.live(info.sessionId!, floor.cloud.turn(id)) || this.st.revs.get(info.sessionId!) !== rev || floor.cloud.turn(id) !== turn) {
      if (messages) void (this.threads.absorb(info.sessionId!, messages), this.opts.onThreadChange?.(id));
      return floor.cloud.polled(id, { count, updatedAt }, floor.cloud.turn(id) ?? {}, now);
    }
    // REST has no idle activity. The reply that launched background work is not its result.
    if (turn.backgroundSince !== undefined && s.status === 'idle') {
      const newest = record(messages?.[0]);
      if (newest.role !== 'assistant' || !(Number(newest.createdAt) > turn.backgroundSince + fc.CLOCK_SKEW_MS)) mapped = { status: 'working', turn };
    }
    const after = turn.sentAt !== undefined ? turn.sentAt - fc.CLOCK_SKEW_MS : turn.replyAfter;
    const replied = !!messages && fc.answeredByAssistant(messages, after);
    if (watching && replied) mapped = { status: 'done', turn: {} };
    const next: WorkerStatus | undefined = mapped.status ?? (info.status === 'exited' || info.status === 'offline' ? 'idle' : undefined);
    if (next === 'done' && !replied) mapped = { ...mapped, turn: { replyBy: now + 90_000, ...(after !== undefined ? { replyAfter: after } : {}) } };
    else if (awaiting && replied) mapped = { ...mapped, turn: {} };
    reportModel(this.opts, floor, info, s?.sessionSettings?.model);
    floor.cloud.update(id, (i) => {
      if (i.cloud?.error) {
        i.cloud = { ...i.cloud, error: undefined };
        if (i.activity?.startsWith('☁ ')) i.activity = i.task?.summary ?? 'Waiting for a prompt';
      }
      if (comp && i.cloud && comp.name !== i.cloud.computerName) i.cloud = { ...i.cloud, computerName: comp.name };
      if (isAgentEffort(s?.sessionSettings?.reasoningEffort)) i.activeEffort = s.sessionSettings.reasoningEffort;
      if (typeof s?.title === 'string' && s.title.trim()) i.title = clip(s.title, 120);
      if (!messages) return;
      if (next === 'working' || (next === undefined && i.status === 'working')) {
        const t = fc.latestTool(messages);
        if (t) void ((i.activity = t.activity), (i.action = t.action));
      } else if ((next === 'done' || awaiting) && replied) {
        const r = fc.latestReply(messages);
        if (r) void ((i.activity = clip(r, 80)), i.task && (i.task = { ...i.task, summary: clip(r, 140) }));
      }
    });
    if (messages) {
      this.threads.absorb(info.sessionId!, messages);
      const frame = cloudScreen(mergeMessages([], list(messages, messageOf)));
      if (frame) floor.cloud.setScreen(id, frame);
    }
    floor.cloud.polled(id, { count, updatedAt }, mapped.turn, now);
    if (next && !(this.st.asks.has(info.sessionId!) || this.st.wait.has(info.sessionId!))) floor.cloud.setStatus(id, next);
    if (messages || next) this.opts.onThreadChange?.(id);
  }
  async poll(api: FactoryApi): Promise<void> {
    void this.stream?.sync();
    const now = this.now();
    const jobs: Promise<void>[] = [];
    for (const floor of this.opts.floors())
      for (const info of floor.cloud.list()) {
        if (!info.sessionId) continue;
        const busy = info.status === 'working' || info.status === 'starting' || this.awaitingReply(floor, info.id, now);
        const wait = busy && !this.live(info.sessionId, floor.cloud.turn(info.id)) ? 0 : 60_000 - this.fastInterval;
        if (this.st.due.delete(info.id) || now - floor.cloud.polledAt(info.id) >= wait) jobs.push(this.pollOne(api, floor, info, now));
      }
    if (!jobs.length) return void (!this.slice.fetchedAt && this.set({ fetchedAt: now, error: undefined }));
    const results = await Promise.allSettled(jobs);
    const failed = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as Error] : []));
    const rejected = failed.find((e) => e instanceof FactoryError && e.status === 401);
    if (rejected) throw rejected;
    if (failed.length === results.length) throw failed[0];
    this.set({ fetchedAt: now, error: failed.length ? failed[0].message : undefined });
  }
}
export function mountCloud(registry: FactoryRegistry, opts: Omit<CloudOptions, 'computers' | 'environments' | 'computerMade' | 'computerDeleted'>) {
  const feature = registry.register(
    (host) =>
      new CloudFeature(host, {
        ...opts,
        computers: () => registry.feature('computers')?.state(),
        environments: () => registry.feature('environments')?.state(),
        computerMade: (c) => (registry.feature('computers') as ComputersFeature | undefined)?.track(c),
        computerDeleted: (id) => (registry.feature('computers') as ComputersFeature | undefined)?.forget(id),
        sessionDeleted: (id) => (registry.feature('sessions') as SessionsFeature | undefined)?.forget(id),
      }),
  ) as CloudFeature;
  const errStr = (err: unknown, fb: string) => (err instanceof Error ? err.message : fb);
  const message = (msg: WorkerMsg, ctx: CloudMessageContext): boolean => {
    const found = feature.find(msg.workerId);
    if (!found) return false;
    const { floor, info } = found;
    if (msg.t === 'worker.attach') void (floor.cloud.attach(info.id, ctx.client), ctx.done?.(undefined, info.id));
    else if (msg.t === 'worker.detach') void (floor.cloud.detach(info.id, ctx.client), ctx.done?.(undefined, info.id));
    else if (msg.t === 'worker.kill') {
      opts.toast(floor.id, `${ctx.who} sent ${info.name} home`);
      void feature.sendHome(info.id, msg.deleteSession === true).then(
        ({ note, error }) => {
          if (note) opts.toast(floor.id, note);
          if (error) opts.toast(floor.id, error, 'warn');
          ctx.done?.(error, info.id);
        },
        (e) => ctx.done?.(errStr(e, 'The office could not confirm sending the worker home.'), info.id),
      );
    } else if (msg.t === 'worker.prompt') {
      const issue = Number.isInteger(msg.issue) && (msg.issue as number) > 0 ? (msg.issue as number) : undefined;
      void feature.send(info.id, str(msg.prompt, 20_000), imageIds(msg.images)).then(
        (why) => {
          if (why) {
            const error = why instanceof Error ? why.message : why;
            return ctx.warn(error), ctx.done?.(error, info.id);
          }
          ctx.done?.(undefined, info.id);
          if (issue) void (opts.toast(floor.id, `${ctx.who} handed issue #${issue} to ${info.name}`), ctx.takeIssue?.(issue));
        },
        (e) => ctx.done?.(errStr(e, 'The office could not confirm the prompt.'), info.id),
      );
    } else if (msg.t === 'worker.interrupt') {
      const api = feature.api();
      if (!api) void (ctx.warn(NOT_CONNECTED), ctx.done?.(NOT_CONNECTED, info.id));
      else
        void feature.interrupt(api, info.id).then(
          () => ctx.done?.(undefined, info.id),
          (e) => {
            const why = `☁ Couldn't interrupt ${info.name}: ${errStr(e, 'Factory did not answer')}`;
            void (ctx.warn(why), ctx.done?.(why, info.id));
          },
        );
    } else if (msg.t === 'worker.answer') {
      const hasChoice = typeof msg.choice === 'number';
      const hasChoices = Array.isArray(msg.choices) && msg.choices.every((n) => typeof n === 'number');
      const hasText = typeof msg.text === 'string';
      const error =
        !msg.menu || typeof msg.menu !== 'object'
          ? 'The question changed or was already answered. Your answer was not sent.'
          : msg.choices !== undefined && !hasChoices
            ? 'Send checkbox selections as numbered choices.'
            : (hasChoice ? hasChoices || hasText : !hasChoices && !hasText)
              ? 'Send one choice, a checkbox selection, or a typed answer.'
              : undefined;
      if (error) ctx.done?.(error, info.id);
      else
        void feature.answer(info.id, msg.menu, { ...(hasChoice ? { choice: msg.choice } : {}), ...(hasChoices ? { choices: msg.choices } : {}), ...(hasText ? { text: msg.text } : {}) }).then(
          (why) => ctx.done?.(why, info.id),
          () => ctx.done?.('The office could not confirm the answer.', info.id),
        );
    } else if (msg.t === 'worker.resume') void (ctx.warn(`☁ Checking ${info.name}'s session on Factory again`), feature.recheck(info.id), ctx.done?.(undefined, info.id));
    else if (msg.t === 'term.input' || msg.t === 'term.resize' || msg.t === 'changes.unwatch') ctx.done?.(`${info.name} has no local terminal.`, info.id);
    else {
      const error = cloudRefusal(info, msg.t);
      void (ctx.warn(error), ctx.done?.(error, info.id));
    }
    return true;
  };
  const withApi = async <T>(fn: (api: FactoryApi) => Promise<T>): Promise<T | string> => {
    const api = feature.api();
    if (!api) return NOT_CONNECTED;
    try {
      return await fn(api);
    } catch (e) {
      return errStr(e, 'Factory did not answer');
    }
  };
  return {
    feature,
    message,
    hire: (body: Record<string, unknown>, by: string, checkModel?: () => string | undefined) => withApi((api) => feature.hire(api, body, by, checkModel)),
    prepareSsh: (body: Record<string, unknown>) => withApi((api) => feature.prepareSsh(api, body)),
    releaseSsh: async (t: fc.SshWorker): Promise<string | undefined> =>
      !t.instance
        ? undefined
        : !feature.api()
          ? `☁ ${t.computerName} is still there: connect the office to Factory and delete the computer`
          : (await feature.releaseSsh(feature.api()!, t))
            ? undefined
            : `☁ Couldn't delete ${t.computerName} on Factory`,
    find: (id: string) => feature.find(id),
    thread: (id: string, before?: number) => feature.thread(id, before),
  };
}
