import type { MissionControlState } from './mission-control.js';
import type { WorkerInfo, WorkerStatus } from './protocol.js';
import type { ThreadEntry } from './worker-thread.js';
/** The Gemini Live model that answers voice calls. */
export const GEMINI_LIVE_MODEL = 'gemini-live-1';
/** Gemini's tools on the call: she is the Orchestrator, so her deep thinking, her team checks and her worker control. Each companion runs them against the office protocol. */
export const VOICE_TOOLS = { think: 'think_deeper', workers: 'check_workers', thread: 'read_worker_thread', message: 'message_worker', stopWork: 'stop_work' } as const;
/** Tool names declared in a BidiGenerateContent setup, or undefined when the setup omits tools. */
export function declaredVoiceTools(setup: unknown): string[] | undefined {
  const groups = (setup as { tools?: unknown } | undefined)?.tools;
  if (!Array.isArray(groups)) return undefined;
  const names: string[] = [];
  for (const g of groups) {
    const decls = (g as { functionDeclarations?: unknown } | undefined)?.functionDeclarations;
    if (!Array.isArray(decls)) continue;
    for (const d of decls) {
      const name = (d as { name?: unknown } | undefined)?.name;
      if (typeof name === 'string') names.push(name);
    }
  }
  return names;
}
/** Longest Orchestrator reply handed to Gemini to speak. */
export const VOICE_REPLY_MAX = 6000;
/** Starts something Gemini became aware of without a pending call, such as a worker's report: hers to weave in when it matters, in her own words. */
export const VOICE_UPDATE_PREFIX = '[Something you just became aware of. Weave it into what you are saying when it matters, in your own words.]';
/**
 * Starts text written before running more tools when nothing written later answers the same request.
 * A segment can end at a steered follow-up as well as at the end of a turn, so it doesn't say the turn ended.
 */
export const VOICE_EARLIER_PREFIX = '[You wrote this earlier, before running more tools, and wrote nothing later for that request.]';
const BUSY: readonly WorkerStatus[] = ['starting', 'working'];
const lastSeq = (entries: readonly ThreadEntry[]): number | undefined => (entries.length ? entries[entries.length - 1].seq : undefined);
/** Whitespace, divider runs (`---`, `***`, `═══`, `— — —`) and ellipses; any other character, such as `#` or `?`, is an answer. */
const FILLER = /\.{3,}|[\s…\-_*=~—–─═]/gu;
const speaks = (e: ThreadEntry) => e.role === 'assistant' && e.kind === 'text' && (e.text ?? '').replace(FILLER, '') !== '';
/** A plan update that went through, directly or from a Script whose every step is one, comes after an answer without acting on it. */
const plans = (e: ThreadEntry, entries: readonly ThreadEntry[]) => {
  if (e.error) return false;
  if (e.name === 'TodoWrite') return true;
  if (e.name !== 'Script') return false;
  const steps = entries.filter((x) => x.scriptId === e.id);
  return steps.length > 0 && steps.every((x) => x.name === 'TodoWrite' && !x.error);
};
/**
 * The Orchestrator's last text with something to say, with the text written right before it, so narration such as
 * "Checking the folder now." before a later tool call isn't spoken. `earlier` marks text that tool calls other than
 * a plan update followed: it may be an answer or a promise the turn never reported back on. Wake notes from its
 * team don't appear in the Thread, so the run is bounded by tools, the owner's messages and notices. Entries at or
 * before `after` were already delivered. Text past the cap keeps its end, where the outcome is.
 */
function lastSaid(entries: readonly ThreadEntry[], after: number): { text: string; earlier: boolean } | undefined {
  let end = entries.length;
  let earlier = false;
  // A tool call still running after the last text (a turn stopped mid-way) means no reply yet. A plan update, a
  // divider or blank text the Orchestrator closes its turn with doesn't follow up on the text before it.
  while (end > 0 && !speaks(entries[end - 1])) {
    const e = entries[--end];
    if (e.kind !== 'tool') continue;
    if (e.output === undefined && e.resultSeq === undefined && !e.error) return undefined;
    if (!plans(e, entries)) earlier = true;
  }
  let start = end;
  while (start > 0 && entries[start - 1].role === 'assistant' && (entries[start - 1].kind === 'text' || entries[start - 1].kind === 'thinking')) start--;
  const said = entries
    .slice(start, end)
    .filter((e) => e.seq > after && speaks(e))
    .map((e) => e.text!.trim())
    .join('\n\n');
  if (!said) return undefined;
  return { text: said.length > VOICE_REPLY_MAX ? `…${said.slice(-VOICE_REPLY_MAX)}` : said, earlier };
}
/** What the Orchestrator said at the end of its latest turn, labeled when it ran more tools after saying it. */
export function orchestratorReply(entries: readonly ThreadEntry[], after = -1): string | undefined {
  const said = lastSaid(entries, after);
  return said && (said.earlier ? `${VOICE_EARLIER_PREFIX} ${said.text}` : said.text);
}
const STATUS_WORDS: Record<WorkerStatus, string> = { starting: 'starting', idle: 'idle', working: 'working', needs_input: 'waiting for the owner', done: 'turn ended', exited: 'stopped', offline: 'offline' };
/** What the Orchestrator asks the owner while it waits on them, for the dock. */
export function orchestratorAsks(w: Pick<WorkerInfo, 'status' | 'ask'> | undefined): string | undefined {
  if (w?.status !== 'needs_input' || !w.ask) return undefined;
  if (w.ask.kind === 'permission') return `I want permission to use ${w.ask.tool}${w.ask.command ? ` (${w.ask.command})` : ''}.`;
  const q = w.ask.questions.map((x) => (x.options.length ? `${x.question} Options: ${x.options.join('; ')}.` : x.question));
  return `I ask: ${q.join(' ')}`;
}
/** What the Orchestrator is blocked on, for Gemini to tell the owner without answering it. */
export function orchestratorWaiting(w: Pick<WorkerInfo, 'status' | 'ask'> | undefined): string | undefined {
  const asks = orchestratorAsks(w);
  if (!asks) return undefined;
  return w?.ask?.kind === 'permission'
    ? `${asks} It can't be approved by voice: say it has to be approved or refused on screen with Answer it. Never approve, refuse or pass on an answer yourself.`
    : `${asks} It can't be answered by voice: say it has to be answered on screen with Answer it. Never answer it, pick an option, use think_deeper for it or say you sent an answer.`;
}
const TOOL_WORDS: Record<string, string> = {
  Read: 'Reading a file',
  Grep: 'Searching the code',
  Glob: 'Finding files',
  LS: 'Listing files',
  Execute: 'Running a command',
  Edit: 'Editing a file',
  MultiEdit: 'Editing a file',
  Create: 'Writing a file',
  ApplyPatch: 'Editing files',
  ToolSearch: 'Looking up its tools',
  Script: 'Running a script',
  TodoWrite: 'Updating its plan',
  WebSearch: 'Searching the web',
  FetchUrl: 'Reading a web page',
  Task: 'Running a subagent',
  AskUser: 'Asking you a question',
  team_hire: 'Hiring a worker',
  team_report: 'Reporting back',
  team_report_get: 'Reading a report',
  team_status: 'Checking on its team',
  team_wait: 'Waiting for its team',
  team_message: 'Messaging its team',
  worker_diff: 'Reviewing changes',
  office_floors: 'Looking at the floors',
};
/** What a worker is doing, in words: a bare tool name becomes a verb ("droid-office__team_report" → "Reporting back"); a described activity, such as a command, stays as it is. */
export function activityWords(activity: string | undefined): string | undefined {
  const a = activity?.trim();
  if (!a) return undefined;
  // A tool's activity reads "Execute: ls -p …": its name says what it is doing.
  const tool = /^([\w-]+):\s/.exec(a)?.[1];
  const bare = (tool ?? a).replace(/^[\w-]+__/, '');
  if (TOOL_WORDS[bare]) return TOOL_WORDS[bare];
  return /^[\w-]+$/.test(bare) ? bare.replace(/[_-]+/g, ' ') : a;
}
const spoken = activityWords;
const active = (status: WorkerStatus) => status === 'working' || status === 'starting';
type WorkerSnapshot = { name: string; floor?: string; status: string; task?: string; doing?: string };
const snapshotOf = (m: MissionControlState['orchestrator']['team'][number]): WorkerSnapshot => {
  const what = active(m.status) ? spoken(m.activity) : undefined;
  return { name: m.name, floor: m.floorName, status: STATUS_WORDS[m.status], ...(m.title ? { task: m.title } : {}), ...(what ? { doing: what } : {}) };
};
/** The answer to check_workers: what she and her team are doing, read from Mission Control state. Activity is only reported while it is current. */
export function orchestratorStatus(state: MissionControlState | undefined, now = Date.now()): { self: WorkerSnapshot & { waitingOn?: string; workingForSeconds?: number }; team: WorkerSnapshot[] } | { error: string } {
  const o = state?.orchestrator;
  if (!o) return { error: 'unknown: not connected to the office' };
  if (!o.settings.on) return { error: 'off. The owner turns it on in Settings, Orchestrator.' };
  const w = o.agent?.worker;
  const waiting = orchestratorWaiting(w);
  const doing = w && active(w.status) ? spoken(w.activity) : undefined;
  return {
    self: {
      name: 'you',
      status: o.blocked ? `can't start: ${o.blocked}` : w ? STATUS_WORDS[w.status] : 'ready for its first request',
      ...(doing ? { doing } : {}),
      ...(w?.status === 'working' && w.workingSince ? { workingForSeconds: Math.max(0, Math.round((now - w.workingSince) / 1000)) } : {}),
      ...(waiting ? { waitingOn: waiting } : {}),
    },
    team: o.team.map(snapshotOf),
  };
}
/** Resolves a spoken name against her own team (case-insensitive): the named worker, or the honest not-found the tools answer with. */
export function teamWorker(state: MissionControlState | undefined, name: string): MissionControlState['orchestrator']['team'][number] | undefined {
  return state?.orchestrator.team.find((m) => m.name.toLowerCase() === name.trim().toLowerCase());
}
type ResolvedWorker = MissionControlState['orchestrator']['team'][number];
/** A spoken name (and optional floor) resolved against her team: one worker, or why none can be picked. A duplicate name is ambiguous, never guessed. */
function resolveWorker(state: MissionControlState | undefined, raw: string, rawFloor?: string): { worker: ResolvedWorker } | { error: string } {
  const wanted = raw.trim().toLowerCase();
  const matches = (state?.orchestrator.team ?? []).filter((m) => m.name.trim().toLowerCase() === wanted);
  if (!matches.length) return { error: `I have no worker named ${raw.trim()} on my team.` };
  if (matches.length === 1) return { worker: matches[0] };
  const floorWanted = rawFloor?.trim().toLowerCase();
  const floors = [...new Set(matches.map((m) => m.floorName).filter(Boolean))];
  if (floorWanted) {
    const byFloor = matches.filter((m) => m.floorName.trim().toLowerCase() === floorWanted || m.floor.trim().toLowerCase() === floorWanted);
    if (byFloor.length === 1) return { worker: byFloor[0] };
    if (byFloor.length > 1) return { error: `I have more than one worker named ${raw.trim()} on ${rawFloor?.trim()}. Which one do you mean?` };
    return { error: `I have no worker named ${raw.trim()} on ${rawFloor?.trim()}.${floors.length ? ` I have ${raw.trim()} on ${floors.join(' and ')}.` : ''}` };
  }
  return {
    error: floors.length > 1 ? `I have more than one worker named ${raw.trim()} on my team (${floors.join(', ')}). Which floor do you mean?` : `I have more than one worker named ${raw.trim()} on my team. Which one do you mean?`,
  };
}
const THREAD_SPEECH_MAX = 1200;
const ACTIVITY_BUDGET = 400;
/** What read_worker_thread hands Gemini: recent activity and the last thing the worker said, capped for speech while keeping activity and the message ending. */
export function condenseWorkerThread(name: string, entries: readonly ThreadEntry[]): string {
  const recent = entries.slice(-12);
  // The last thing she said may sit far behind her latest tools: find it over the whole page, then look at the tail.
  const saidAt = entries.reduce((at, e, i) => (speaks(e) ? i : at), -1);
  const said = saidAt >= 0 ? lastSaid(entries.slice(0, saidAt + 1), -1)?.text?.trim() : undefined;
  const lines = recent
    .filter((e) => e.kind === 'tool' || speaks(e) || e.role === 'user')
    .slice(-8)
    .map((e) => (e.kind === 'tool' ? (activityWords(e.name ?? e.text) ?? 'working') : (e.text ?? '').trim()))
    .filter(Boolean);
  const maxBody = Math.max(200, THREAD_SPEECH_MAX - name.length - 2);
  let activity = '';
  if (lines.length) {
    const activityCap = Math.min(ACTIVITY_BUDGET, maxBody);
    const kept: string[] = [];
    for (let i = lines.length - 1; i >= 0; i--) {
      const item = lines[i].length > 140 ? `…${lines[i].slice(-139)}` : lines[i];
      const candidate = `Recent activity: ${[item, ...kept].join(' · ')}`;
      if (candidate.length > activityCap && kept.length) break;
      kept.unshift(item);
      activity = candidate.length > activityCap ? `Recent activity: …${candidate.slice('Recent activity: '.length).slice(-(activityCap - 'Recent activity: …'.length))}` : candidate;
    }
  }
  let last = '';
  if (said) {
    const budget = Math.max(0, maxBody - (activity ? activity.length + 1 : 0));
    const full = `Last said: ${said}`;
    if (full.length <= budget) last = full;
    else if (budget > 'Last said: …'.length) last = `Last said: …${said.slice(-(budget - 'Last said: …'.length))}`;
  }
  const tail = [last, activity].filter(Boolean).join('\n');
  return tail ? `${name}: ${tail}` : `${name} has said nothing yet.`;
}
/** Who on the Orchestrator's team is still working, for an honest answer to "stop". */
function teamAtWork(state: MissionControlState | undefined): string[] {
  return (state?.orchestrator.team ?? []).filter((m) => active(m.status)).map((m) => `${m.name} (${m.floorName})`);
}
/** Outcome of messaging a team worker: a plain string is a refusal, `{ note }` means it was sent or queued with a caveat to relay, and `undefined` means normal delivery. */
export type VoiceMessageResult = string | { note: string } | undefined;
export type VoiceToolCall = { id: string; name: string; args?: Record<string, unknown> };
/** `scheduling` is when Gemini speaks it: `SILENT` adds it to the conversation unspoken. Background sessions can't schedule, so delivery rewrites it (see `live-delivery.ts`). */
export type VoiceToolResponse = { id: string; name: string; response: Record<string, unknown>; scheduling?: 'INTERRUPT' | 'SILENT' };
/** What the companion does for the relay. Every companion implements these with its own transport. */
export type VoiceRelayHost = {
  /** Sends `orchestrator.prompt` with `voice: true` and optional recent direct-worker context; resolves to the office's refusal, if any. */
  prompt(text: string, typed?: boolean, context?: string): Promise<string | undefined>;
  /** Stops the Orchestrator's turn; resolves to the office's refusal, if any. */
  interrupt(): Promise<string | undefined>;
  /** Reads through every entry newer than `after`; the initial watermark needs only the latest page. */
  readThread(after?: number): Promise<readonly ThreadEntry[]>;
  /** Reads a team worker's thread for read_worker_thread; resolves to entries, or refusal text. `id` is the worker the relay resolved by name. Absent, the tool refuses honestly. */
  readWorkerThread?(name: string, id?: string): Promise<readonly ThreadEntry[] | string>;
  /** Messages a team worker for message_worker; resolves to refusal text, `{ note }` when accepted with a delivery caveat, or undefined when it went through normally. `id` is the worker the relay resolved by name. Absent, the tool refuses honestly. */
  messageWorker?(name: string, text: string, id?: string): Promise<VoiceMessageResult>;
  /** Stops a named team worker for stop_work; resolves to refusal text, or undefined when it stopped. `id` is the worker the relay resolved by name. Absent, the tool refuses honestly. */
  stopWorker?(name: string, id?: string): Promise<string | undefined>;
  mission(): MissionControlState | undefined;
  respond(responses: VoiceToolResponse[]): void;
  /** Speaks an update to the owner with no tool call to answer, as text input to Gemini. */
  update(text: string): void;
  /** Tools enabled for this call's session. Omitted means all relay tools are allowed. */
  tools?(): readonly string[] | undefined;
  /** For the companion's transcript. */
  event?(e: VoiceRelayEvent): void;
  now?(): number;
};
export type VoiceRelayEvent = { kind: 'sent'; text: string; typed?: boolean } | { kind: 'refused'; text: string } | { kind: 'working' } | { kind: 'replied'; text: string; update: boolean } | { kind: 'asking' } | { kind: 'stopped' };
/** A request the Orchestrator hasn't answered. `id` is Gemini's call id, absent when the owner typed it. `since` is the newest Thread entry when it was sent. */
type Pending = { id?: string; name?: string; text: string; since: number; at: number; typed?: boolean };
/** How long a request may wait while the Orchestrator rests without taking it. */
const UNTAKEN_MS = 90_000;
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const isOwner = (e: ThreadEntry) => e.role === 'user' && e.kind === 'text';
const isTurnEnd = (e: ThreadEntry) => e.kind === 'notice' && (e.id.startsWith('turn:') || /^Turn (ended|cancelled)/.test(e.text?.trim() ?? ''));
/** This owner message starts with the request (the notices ride outside it). */
const carries = (e: ThreadEntry, p: Pending) => e.seq > p.since && isOwner(e) && norm(e.text ?? '').startsWith(norm(p.text).slice(0, 60));
/**
 * The requests an owner message carries, oldest first: usually one, several only when queued prompts were
 * merged into one message. A repeated request ("Yes", "Yes") is taken once per message.
 */
function carried(e: ThreadEntry, pending: readonly Pending[], taken: readonly Pending[]): Pending[] {
  const out: Pending[] = [];
  let rest = norm(e.text ?? '');
  for (;;) {
    const p = pending.find((x) => !taken.includes(x) && !out.includes(x) && e.seq > x.since && rest.startsWith(norm(x.text).slice(0, 60)));
    if (!p) return out;
    void (out.push(p), (rest = rest.slice(norm(p.text).length).trim()));
    if (!rest) return out;
  }
}
/** Where the office steered a note (a team update, a report reminder) into the turn: what came before it answered the owner. */
const isOfficeMark = (e: ThreadEntry) => e.kind === 'notice' && e.id.startsWith('office:');
const isCancelled = (e: ThreadEntry) => isTurnEnd(e) && (e.id.endsWith(':cancelled') || /cancelled/.test(e.text ?? ''));
/** A stretch of the Thread answering one owner message (or none, for a turn its team's note started). */
type Segment = { owner?: ThreadEntry; entries: ThreadEntry[]; complete: boolean; cancelled?: boolean };
/**
 * Splits the Thread after `after` at each owner message and each turn end. A segment is complete when a turn end
 * or the next owner message closes it; the last one also when the Orchestrator rests.
 */
function segments(entries: readonly ThreadEntry[], after: number, resting: boolean): Segment[] {
  const out: Segment[] = [];
  let cur: Segment | undefined;
  /** Where the current turn's segments begin: a stopped turn silences all of them. */
  let turn = 0;
  for (const e of entries) {
    if (e.seq <= after) continue;
    if (isOwner(e)) {
      if (cur) cur.complete = true;
      out.push((cur = { owner: e, entries: [e], complete: false }));
      continue;
    }
    if (isOfficeMark(e)) {
      // Only once something was written: a note steered in before any reply leaves the request waiting for it.
      if (cur && orchestratorReply(cur.entries)) void ((cur.complete = true), out.push((cur = { entries: [], complete: false })));
      continue;
    }
    if (!cur) out.push((cur = { entries: [], complete: false }));
    cur.entries.push(e);
    if (!isTurnEnd(e)) continue;
    void ((cur.complete = true), (cur = undefined));
    if (isCancelled(e)) for (const s of out.slice(turn)) s.cancelled = true;
    turn = out.length;
  }
  if (cur && resting) cur.complete = true;
  return out;
}
/**
 * The bridge between Gemini's tool calls and the Orchestrator. Requests go out as voice prompts. When a turn
 * ends, each request gets the reply written after its own message in the Thread, and a turn nobody on the call
 * asked for, such as one a note from its team started, is spoken as an update.
 */
export class VoiceRelay {
  private pending: Pending[] = [];
  private busy = false;
  private closed = false;
  private reading?: Promise<void>;
  private rereadAfter = false;
  /** The Orchestrator is in a working turn whose end carries a reply. */
  private turn = false;
  /** When the current working turn began: a stop ends only the requests sent before it. */
  private turnAt = 0;
  /** Its working time: it grows whenever a working turn ends, even one the debounced state never showed resting. */
  private worked?: number;
  /** Its session: a restart numbers the Thread from the start again. */
  private session?: string;
  /** The newest Thread entry already accounted for: replies are only what comes after it. */
  private after = -1;
  /** What the Orchestrator waits on that Gemini was last told, so it is told once. */
  private told?: string;
  /** Direct worker actions taken on this call that the Orchestrator hasn't seen yet. */
  private directNotes: { at: number; text: string }[] = [];
  private sweep?: ReturnType<typeof setTimeout>;
  constructor(private readonly host: VoiceRelayHost) {
    const w = host.mission()?.orchestrator.agent?.worker;
    void ((this.busy = BUSY.includes(w?.status as WorkerStatus)), (this.turn = w?.status === 'working'), (this.turnAt = this.now()), (this.worked = w?.workedMs), (this.session = sessionOf(w)));
    this.mark();
  }
  private now() {
    return (this.host.now ?? Date.now)();
  }
  /** Requests still waiting on the Orchestrator. */
  get waiting(): number {
    return this.pending.length;
  }
  get working(): boolean {
    return this.busy;
  }
  toolCall(calls: readonly VoiceToolCall[]) {
    if (this.closed) return;
    const list = this.host.tools?.();
    const enabled = list ? new Set(list) : undefined;
    for (const call of calls) {
      const known = Object.values(VOICE_TOOLS).includes(call.name as (typeof VOICE_TOOLS)[keyof typeof VOICE_TOOLS]);
      if (!known) {
        this.host.respond([{ id: call.id, name: call.name, response: { error: `No tool named ${call.name}.` } }]);
        continue;
      }
      if (enabled && !enabled.has(call.name)) {
        const fallback = enabled.has(VOICE_TOOLS.think) ? ` Use ${VOICE_TOOLS.think} instead.` : '';
        this.host.respond([{ id: call.id, name: call.name, response: { error: `${call.name} is disabled for this call.${fallback}` } }]);
        continue;
      }
      if (call.name === VOICE_TOOLS.workers) this.checkWorkers(call);
      else if (call.name === VOICE_TOOLS.thread) void this.readThread(call);
      else if (call.name === VOICE_TOOLS.message) void this.messageWorker(call);
      else if (call.name === VOICE_TOOLS.stopWork) void this.stopWork(call);
      else void this.ask(call);
    }
  }
  /** The owner typed this: it goes to the Orchestrator as written, without Gemini rewording it. */
  typed(text: string): Promise<void> {
    return this.send(text.trim(), undefined, true);
  }
  /** Gemini cancelled these calls (the owner barged in): their replies become spoken updates. */
  cancelled(ids: readonly string[]) {
    for (const p of this.pending) if (p.id && ids.includes(p.id)) p.id = undefined;
  }
  /** A new Gemini connection can't answer the old one's calls: replies to them become spoken updates. */
  reconnected() {
    for (const p of this.pending) p.id = undefined;
  }
  /** The call connected: if the Orchestrator is already waiting on the owner, Gemini says so first. */
  started() {
    const waiting = orchestratorWaiting(this.host.mission()?.orchestrator.agent?.worker);
    this.told = waiting;
    if (waiting) void (this.host.event?.({ kind: 'asking' }), this.update(waiting));
  }
  close() {
    void ((this.closed = true), clearTimeout(this.sweep), (this.pending = []));
  }
  /** Feed every Mission Control change. */
  missionChanged() {
    if (this.closed) return;
    const w = this.host.mission()?.orchestrator.agent?.worker;
    const status = w?.status;
    const now = BUSY.includes(status as WorkerStatus);
    const session = sessionOf(w);
    if (session !== this.session) {
      // A restarted Orchestrator writes a new Thread: nothing in it was heard yet.
      void ((this.session = session), (this.after = -1), (this.worked = undefined), this.pending.forEach((p) => (p.since = -1)));
    }
    // workedMs grows when a working turn ends: that catches a turn whose resting state the office debounced away.
    const ended = w?.workedMs !== undefined && this.worked !== undefined && w.workedMs > this.worked;
    if (w?.workedMs !== undefined) this.worked = w.workedMs;
    if (status !== 'needs_input') this.told = undefined;
    if (ended || (!now && this.turn)) void ((this.turn = false), this.settle());
    if (status === 'working' && !this.turn) void ((this.turn = true), (this.turnAt = this.now()), this.host.event?.({ kind: 'working' }));
    this.busy = now;
    this.schedule();
  }
  /** Notes the newest entry so a reply can't repeat one the call already heard. */
  private mark() {
    void this.host
      .readThread()
      .then((entries) => {
        const newest = lastSeq(entries);
        if (newest !== undefined && !this.reading) this.after = Math.max(this.after, newest);
      })
      .catch(() => undefined);
  }
  private reply(call: VoiceToolCall, response: Record<string, unknown>) {
    if (this.closed) return;
    this.host.respond([{ id: call.id, name: call.name, response, scheduling: 'INTERRUPT' }]);
  }
  private async ask(call: VoiceToolCall) {
    const text = typeof call.args?.request === 'string' ? call.args.request.trim() : '';
    if (!text) return this.host.respond([{ id: call.id, name: call.name, response: { error: 'The request was empty. Ask the owner what to send.' } }]);
    return this.send(text, call);
  }
  private recordDirect(text: string) {
    const now = this.now();
    this.directNotes = [...this.directNotes.filter((n) => now - n.at < 10 * 60_000).slice(-4), { at: now, text }];
  }
  private directContext(): string | undefined {
    const now = this.now();
    this.directNotes = this.directNotes.filter((n) => now - n.at < 10 * 60_000);
    return this.directNotes.length ? `Recent direct actions you took on this call (the Orchestrator was not notified separately):\n${this.directNotes.map((n) => `- ${n.text}`).join('\n')}` : undefined;
  }
  private async send(text: string, call?: VoiceToolCall, typed = false) {
    if (!text || this.closed) return;
    const w = this.host.mission()?.orchestrator.agent?.worker;
    // Pasting into an open menu would answer it with these words. The owner answers menus in the office.
    const waiting = w?.status === 'needs_input' ? orchestratorWaiting(w) : undefined;
    // Recorded before the office confirms, so a cancel that arrives meanwhile still applies.
    const p: Pending = { id: call?.id, name: call?.name, text, since: this.after, at: this.now(), ...(typed ? { typed } : {}) };
    if (!waiting) this.pending.push(p);
    const context = waiting ? undefined : this.directContext();
    const refused = waiting ? `Nothing was sent. ${waiting}` : await this.host.prompt(text, typed, context).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    if (this.closed) return;
    if (refused) {
      this.pending = this.pending.filter((x) => x !== p);
      this.host.event?.({ kind: 'refused', text: waiting ? `Not sent. The Orchestrator is waiting for your answer: give it on screen with Answer it.` : `Not sent: ${refused}` });
      // The owner sees a typed message's refusal in the dock; only Gemini's own calls need an answer.
      if (p.id) this.reply({ id: p.id, name: p.name ?? VOICE_TOOLS.think }, { error: `I couldn't get that through: ${refused}` });
      return;
    }
    if (context) this.directNotes = [];
    this.host.event?.({ kind: 'sent', text, ...(typed ? { typed } : {}) });
    this.schedule();
  }
  /** check_workers: her own snapshot, or one team worker's status when named. An unknown name is answered honestly, never guessed. */
  private checkWorkers(call: VoiceToolCall) {
    const raw = typeof call.args?.name === 'string' ? call.args.name.trim() : '';
    const floor = typeof call.args?.floor === 'string' ? call.args.floor.trim() : undefined;
    if (!raw) {
      const status = orchestratorStatus(this.host.mission(), this.now());
      return this.reply(call, 'error' in status ? { error: status.error } : { result: status });
    }
    if (/^(you|yourself|orchestrator)$/i.test(raw)) {
      const status = orchestratorStatus(this.host.mission(), this.now());
      return this.reply(call, 'error' in status ? { error: status.error } : { result: status.self });
    }
    const resolved = resolveWorker(this.host.mission(), raw, floor);
    if ('error' in resolved) return this.reply(call, { error: resolved.error });
    return this.reply(call, { result: snapshotOf(resolved.worker) });
  }
  /** read_worker_thread: condenses a team worker's thread for speech; host refusal text and a missing host answer honestly. */
  private async readThread(call: VoiceToolCall) {
    const raw = typeof call.args?.name === 'string' ? call.args.name.trim() : '';
    const floor = typeof call.args?.floor === 'string' ? call.args.floor.trim() : undefined;
    if (!raw) return this.reply(call, { error: 'Which worker? Ask the owner who they mean.' });
    const resolved = resolveWorker(this.host.mission(), raw, floor);
    if ('error' in resolved) return this.reply(call, { error: resolved.error });
    const worker = resolved.worker;
    if (!this.host.readWorkerThread) return this.reply(call, { error: `I can't read ${worker.name}'s thread from here.` });
    const thread = await this.host.readWorkerThread(worker.name, worker.id).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    if (this.closed) return;
    if (typeof thread === 'string') return this.reply(call, { error: thread });
    return this.reply(call, { result: condenseWorkerThread(worker.name, thread) });
  }
  /** message_worker: sends a message to a team worker; the host's refusal is the answer. */
  private async messageWorker(call: VoiceToolCall) {
    const raw = typeof call.args?.name === 'string' ? call.args.name.trim() : '';
    const text = typeof call.args?.message === 'string' ? call.args.message.trim() : '';
    const floor = typeof call.args?.floor === 'string' ? call.args.floor.trim() : undefined;
    if (!raw || !text) return this.reply(call, { error: 'Nothing was sent. Name the worker and the message.' });
    const resolved = resolveWorker(this.host.mission(), raw, floor);
    if ('error' in resolved) return this.reply(call, { error: resolved.error });
    const worker = resolved.worker;
    if (!this.host.messageWorker) return this.reply(call, { error: `I can't message ${worker.name} from here.` });
    const outcome = await this.host.messageWorker(worker.name, text, worker.id).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    if (this.closed) return;
    if (typeof outcome === 'string' && outcome) {
      this.host.event?.({ kind: 'refused', text: `Not sent to ${worker.name}: ${outcome}` });
      return this.reply(call, { error: `Nothing was sent to ${worker.name}: ${outcome}` });
    }
    const label = worker.floorName ? ` (${worker.floorName})` : '';
    const note = typeof outcome === 'object' ? outcome?.note : undefined;
    if (note) {
      this.recordDirect(`Queued message for ${worker.name}${label}: ${text.slice(0, 300)} (${note})`);
      return this.reply(call, { result: note });
    }
    this.recordDirect(`Sent message to ${worker.name}${label}: ${text.slice(0, 300)}`);
    return this.reply(call, { result: `Done — I've told ${worker.name}: ${text}` });
  }
  /** stop_work: no name stops her own turn (the existing flow); a team worker's name stops them through the host; her own name is the no-name flow. */
  private async stopWork(call: VoiceToolCall) {
    const raw = typeof call.args?.name === 'string' ? call.args.name.trim() : '';
    const floor = typeof call.args?.floor === 'string' ? call.args.floor.trim() : undefined;
    if (!raw || /^(you|yourself|orchestrator)$/i.test(raw)) return this.stop(call);
    const resolved = resolveWorker(this.host.mission(), raw, floor);
    if ('error' in resolved) return this.reply(call, { error: resolved.error });
    const worker = resolved.worker;
    if (!this.host.stopWorker) return this.reply(call, { error: `I can't stop ${worker.name} from here.` });
    const refused = await this.host.stopWorker(worker.name, worker.id).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    if (this.closed) return;
    if (refused) {
      this.host.event?.({ kind: 'refused', text: `Not stopped: ${worker.name}: ${refused}` });
      return this.reply(call, { error: `Nothing was stopped: ${worker.name}: ${refused}` });
    }
    this.recordDirect(`Stopped ${worker.name}${worker.floorName ? ` (${worker.floorName})` : ''}'s current turn`);
    return this.reply(call, { result: `Done — I've stopped ${worker.name}'s current work.` });
  }
  private async stop(call: VoiceToolCall) {
    // A second "stop" must not cancel the turn in which the Orchestrator is stopping its team.
    if (this.pending.some((p) => p.name === VOICE_TOOLS.stopWork)) {
      return this.reply(call, { result: 'I am already stopping my team. I will say so when they have stopped.' });
    }
    const w = this.host.mission()?.orchestrator.agent?.worker;
    const team = teamAtWork(this.host.mission());
    if (w?.status !== 'working') {
      // Its team is still at work: the Orchestrator is the one who can stop them, so ask it to.
      if (team.length && w?.status !== 'needs_input') return this.send(`Stop every worker on your team that is still working (${team.join(', ')}) and tell me when they have stopped.`, call);
      this.host.event?.({ kind: 'refused', text: w?.status === 'needs_input' ? 'Nothing to stop: the Orchestrator is waiting for your answer.' : 'Nothing to stop: the Orchestrator and its team are at rest.' });
      return this.reply(call, { error: w?.status === 'needs_input' ? `Nothing was stopped. ${orchestratorWaiting(w)}` : 'Nothing was stopped: I and my team are not working on anything.' });
    }
    const refused = await this.host.interrupt().catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    if (this.closed) return;
    if (refused) {
      this.host.event?.({ kind: 'refused', text: `Not stopped: ${refused}` });
      return this.reply(call, { error: `Nothing was stopped: ${refused}` });
    }
    // The stopped turn's requests are over: they get no reply of their own. Ones queued behind it still run.
    const stopped = this.pending.filter((p) => p.at <= this.turnAt);
    this.pending = this.pending.filter((p) => !stopped.includes(p));
    this.host.event?.({ kind: 'stopped' });
    const still = team.length ? ` My workers are still working: ${team.join(', ')}. If you want them stopped too, I can stop them once you say yes.` : '';
    this.host.respond([
      { id: call.id, name: call.name, response: { result: `Stopped my current turn.${still}` }, scheduling: 'INTERRUPT' },
      ...stopped.filter((p) => p.id).map((p): VoiceToolResponse => ({ id: p.id!, name: p.name ?? VOICE_TOOLS.think, response: { result: 'You stopped this before I replied.' }, scheduling: 'SILENT' })),
    ]);
  }
  private update(text: string) {
    if (this.closed) return;
    this.host.update(`${VOICE_UPDATE_PREFIX} ${text}`);
  }
  /** A request the Orchestrator never took (its prompt was lost, or a turn end went unseen) is let go. */
  private schedule() {
    clearTimeout(this.sweep);
    if (this.closed || !this.pending.length) return;
    this.sweep = setTimeout(() => {
      // A request queued behind a working turn or an open menu is still on its way.
      const status = this.host.mission()?.orchestrator.agent?.worker?.status;
      if (this.busy || this.reading || status === 'needs_input') return this.schedule();
      void this.settle().then(() => {
        if (this.closed) return;
        const old = this.pending.filter((p) => this.now() - p.at >= UNTAKEN_MS);
        this.pending = this.pending.filter((p) => !old.includes(p));
        for (const p of old) if (p.id) this.reply({ id: p.id, name: p.name ?? VOICE_TOOLS.think }, { error: 'I haven’t picked this up. You can check it in the office.' });
        this.schedule();
      });
    }, UNTAKEN_MS / 3);
    // Node: an open request doesn't keep the process alive.
    (this.sweep as unknown as { unref?: () => void }).unref?.();
  }
  /** A turn ended: hand each finished segment's reply to whoever asked for it. */
  private settle(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.reading) return void (this.rereadAfter = true), this.reading;
    this.reading = (async () => {
      do {
        this.rereadAfter = false;
        let done: Segment[] = [];
        // Droid can finish writing its transcript a moment after the turn ends.
        for (let attempt = 0; attempt < 4; attempt++) {
          if (attempt) await new Promise((r) => setTimeout(r, 500 * attempt));
          const entries = await this.host.readThread(this.after).catch(() => [] as readonly ThreadEntry[]);
          if (this.closed) return;
          const newest = lastSeq(entries);
          // A fresh session numbers its entries from the start again.
          if (newest !== undefined && newest < this.after) void ((this.after = -1), this.pending.forEach((p) => (p.since = -1)));
          const resting = !BUSY.includes(this.host.mission()?.orchestrator.agent?.worker?.status as WorkerStatus);
          const all = segments(entries, this.after, resting);
          const open = all.findIndex((s) => !s.complete);
          done = open < 0 ? all : all.slice(0, open);
          // A request the Thread shows, with no reply after its last tool call yet, waits a moment for the transcript to
          // catch up (a stopped turn writes none, and a question waiting on the owner is already known).
          if (
            done.some((s) => s.cancelled || lastSaid(s.entries, -1)?.earlier === false) ||
            this.host.mission()?.orchestrator.agent?.worker?.status === 'needs_input' ||
            !this.pending.some((p) => all.some((s) => s.owner && carries(s.owner, p)))
          )
            break;
        }
        if (this.closed) return;
        const last = done.at(-1)?.entries.at(-1) ?? done.at(-1)?.owner;
        if (last) this.after = Math.max(this.after, last.seq);
        this.deliver(done);
      } while (this.rereadAfter && !this.closed);
    })().finally(() => (this.reading = undefined));
    return this.reading;
  }
  private deliver(done: Segment[]) {
    const took: Pending[] = [];
    const said: string[] = [];
    for (const s of done) {
      if (s.owner) took.push(...carried(s.owner, this.pending, took));
      // A stopped turn's narration isn't a reply.
      const reply = s.cancelled ? undefined : orchestratorReply(s.entries);
      if (reply) said.push(reply);
    }
    const w = this.host.mission()?.orchestrator.agent?.worker;
    const waiting = orchestratorWaiting(w);
    const fresh = waiting && waiting !== this.told ? waiting : undefined;
    if (waiting) this.told = waiting;
    // A turn nobody asked for that wrote nothing new has nothing to say.
    if (!said.length && !fresh && !took.length) return;
    this.pending = this.pending.filter((p) => !took.includes(p));
    const reply = said.join('\n\n');
    const stopped = done.at(-1)?.cancelled;
    const shown = reply || (waiting ? 'I am waiting for your answer.' : stopped ? 'I was stopped before I replied.' : 'My turn ended without a reply.');
    const text = [reply || (waiting ? undefined : shown), fresh].filter(Boolean).join('\n\n');
    const asked = took.filter((p) => p.id);
    const [newest, ...older] = [...asked].reverse();
    // Gemini reads a joined reply only for what it was asked aloud: name what the owner typed so it reads all of it.
    const typed = took.filter((p) => p.typed).map((p) => `“${p.text}”`);
    const also = typed.length ? { alsoAnswers: `This reply also answers what you typed in the dock: ${typed.join(', ')}. Read all of it.` } : {};
    // A reply to a typed request answers the owner too, though Gemini hears it as an update. A question
    // alone shows in the dock's needs-you bar, not as a reply.
    if (reply || !waiting) this.host.event?.({ kind: 'replied', text: shown, update: !took.length });
    else if (fresh) this.host.event?.({ kind: 'asking' });
    if (!newest) return text ? this.update(text) : undefined;
    this.host.respond([
      { id: newest.id!, name: newest.name ?? VOICE_TOOLS.think, response: { result: text || shown, ...also }, scheduling: 'INTERRUPT' },
      ...older.map((p): VoiceToolResponse => ({ id: p.id!, name: p.name ?? VOICE_TOOLS.think, response: { result: 'I answered this together with the newer request.' }, scheduling: 'SILENT' })),
    ]);
  }
}
const sessionOf = (w: Pick<WorkerInfo, 'sessionId' | 'createdAt'> | undefined) => (w?.sessionId ? `${w.createdAt}:${w.sessionId}` : undefined);
