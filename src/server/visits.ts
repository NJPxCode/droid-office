import { randomBytes } from 'node:crypto';
import { DESK_BY_ID } from '../shared/layout.js';
import type { ServerMsg, WorkerInfo } from '../shared/protocol.js';
import type { GuestNamed } from '../shared/guest-policy.js';
import type { DroidScreen } from './droid-screen.js';
import { isAsleep, isBusy } from '../shared/status.js';
import { type Visit, type VisitKind, type VisitPhase, VISIT_KINDS, visitRoute, visitWalkMs } from '../shared/visits.js';
import { officePrompt, type PromptSource } from './prompts.js';
import { workerMessageVars } from '../shared/prompts.js';
export type VisitWorkers = {
  list(): WorkerInfo[];
  get(id: string): WorkerInfo | undefined;
  tail(id: string, lines: number): string | undefined;
  prompt(id: string, text: string): string | undefined;
  tell?(id: string, text: string): string | undefined;
  resume(id: string, text: string): string | undefined;
  cancelTurn(id: string): boolean;
  turnScreen(id: string): DroidScreen | undefined;
};
export type VisitOptions = {
  on(): boolean;
  emit(msg: Extract<ServerMsg, { t: 'visits' } | { t: 'visit_say' }>): void;
  toast?(text: string, level: 'info' | 'warn', workerId?: string, about?: readonly GuestNamed[]): void;
  prompts?: PromptSource;
  now?: () => number;
};
export type VisitReply = { status: number; body: Record<string, unknown> };
export type VisitResult = { ok: boolean; delivered?: boolean; queued?: boolean; error?: string };
export type RosterEntry = { id: string; name: string; desk: string; status: WorkerInfo['status']; busy: boolean; task?: string; activity?: string; you?: true; visiting?: string };
type Run = {
  visit: Visit;
  visitorName: string;
  visitorDesk: string;
  visitorDeskId: string;
  hostName: string;
  hostDesk: string;
  hostDeskId: string;
  text: string;
  title?: string;
  urgent: boolean;
  walkMs: number;
  after?: string;
  deadline?: number;
  delivered?: boolean;
  answeredAt?: number;
  questionError?: string;
  result?: VisitResult;
};
type Note = { visit: string; from: string; fromName: string; fromDesk: string; kind: VisitKind | 'reply'; urgent: boolean; text: string; title?: string; interruptedAt?: number; question?: Run };
const TEXT_MAX = 20_000;
const TITLE_MAX = 80;
const LINES_DEFAULT = 80;
const LINES_MAX = 400;
export const ASK_REPLY_MS = 30 * 60_000;
export const TALK_MIN_MS = 3000;
export const TALK_MAX_MS = 12_000;
const TYPING_MS = 5000;
const GAP_MS = 2000;
const SETTLE_MS = 15_000;
export const URGENT_WAIT_MS = 5000;
const KEEP_MS = 10 * 60_000;
const TICK_MS = 250;
const URGENT_LINE = "Delivery: urgent. The sender requested cancellation of your running turn. Handle promptly without overriding the owner's task.";
const ok = (body: Record<string, unknown>): VisitReply => ({ status: 200, body });
const no = (status: number, error: string): VisitReply => ({ status, body: { error } });
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').slice(0, max).trim() : '');
const clip = (s: string, n: number) => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
};
const deskLabel = (deskId: string) => DESK_BY_ID.get(deskId)?.label ?? deskId;
const whole = (v: unknown, max: number, fallback: number) => (Number.isInteger(v) ? Math.min(max, Math.max(1, v as number)) : fallback);
const outVisiting = (r: Run) => r.after === undefined && r.visit.phase !== 'returning';
const SAYING: Record<VisitKind, { what: string; verb: string; icon: string }> = {
  tell: { what: 'message', verb: 'told', icon: '💬' },
  ask: { what: 'question', verb: 'asked', icon: '❓' },
  handoff: { what: 'task', verb: 'handed a task to', icon: '📦' },
};
export function waitWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 90 ? `${s} seconds` : `about ${Math.round(s / 60)} minutes`;
}
export const independent = (w: WorkerInfo): boolean => w.kind === 'agent' && !w.lead && !w.cloud;
export class Visits {
  private runs = new Map<string, Run>();
  private questions = new Map<string, Run>();
  private ended = new Map<string, { run: Run; at: number; why?: string }>();
  private inbox = new Map<string, Note[]>();
  private last = new Map<string, { at: number; sawWork: boolean }>();
  private timer?: NodeJS.Timeout;
  private started = false;
  private dirty = false;
  private now: () => number;
  constructor(
    private workers: VisitWorkers,
    private opts: VisitOptions,
  ) {
    this.now = opts.now ?? Date.now;
  }
  start() {
    void ((this.started = true), this.syncTimer());
  }
  stop() {
    void ((this.started = false), this.syncTimer());
  }
  private syncTimer() {
    const active = this.started && (this.runs.size > 0 || this.questions.size > 0 || this.inbox.size > 0 || this.ended.size > 0);
    if (!active) {
      if (this.timer) void (clearInterval(this.timer), (this.timer = undefined));
      return;
    }
    if (!this.timer) void ((this.timer = setInterval(() => this.tick(), TICK_MS)), this.timer.unref?.());
  }
  list(): Visit[] {
    return [...this.runs.values()].filter((r) => r.after === undefined).map((r) => ({ ...r.visit }));
  }
  participants(id: string): { visitor: string; host: string } | undefined {
    const visit = (this.runs.get(id) ?? this.questions.get(id) ?? this.ended.get(id)?.run)?.visit;
    return visit && { visitor: visit.visitor, host: visit.host };
  }
  cannotVisit(w: WorkerInfo): string | undefined {
    if (!this.opts.on()) return 'Visits between workers are turned off in this office (⚙️ Settings → Subagents & visits → Visits)';
    if (w.lead) {
      const boss = this.workers.get(w.lead)?.name ?? 'your lead';
      return `You're a subagent of ${boss}: subagents don't visit other workers or see the roster. Ask ${boss} with team_report and question: true instead`;
    }
    return !independent(w) ? 'Only agents at a desk on this floor visit other workers' : undefined;
  }
  handle(caller: WorkerInfo, raw: unknown): VisitReply {
    const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const why = this.cannotVisit(caller);
    if (why) return no(403, why);
    const reply = this.act(caller, b);
    return this.syncTimer(), this.flush(), reply;
  }
  onWorker(w: WorkerInfo) {
    const last = this.last.get(w.id);
    if (last && w.status === 'working') last.sawWork = true;
  }
  onWorkerGone(id: string) {
    const now = this.now();
    for (const run of [...this.questions.values()])
      if (run.visit.visitor === id || run.visit.host === id) this.closeQuestion(run, `${this.workers.get(id)?.name ?? (run.visit.visitor === id ? run.visitorName : run.hostName)} left the floor`, now);
    for (const run of this.runs.values())
      if (run.visit.visitor === id) void (this.end(run, now, `${run.visitorName} left the floor`), (this.dirty = true));
      else if (run.visit.host === id) this.fail(run, `${run.hostName} left the floor`, now);
    void (this.inbox.delete(id), this.last.delete(id));
    for (const host of [...this.inbox.keys()]) this.keepNotes(host, (n) => n.from !== id);
    void (this.syncTimer(), this.flush());
  }
  tick(now = this.now()) {
    if (!this.opts.on()) {
      for (const run of this.runs.values()) if (!run.result) this.fail(run, 'Visits were turned off in this office', now);
      for (const run of [...this.questions.values()]) this.closeQuestion(run, 'Visits were turned off in this office', now);
      this.inbox.clear();
    }
    for (const run of [...this.questions.values()])
      if (run.deadline !== undefined && now >= run.deadline) this.closeQuestion(run, 'This ask expired: questions stay open for 30 minutes after delivery. Use visit_message to ask again or send a tell.', now);
    for (const run of [...this.runs.values()]) this.step(run, now);
    for (const host of [...this.inbox.keys()]) this.deliver(host, now);
    for (const [id, e] of this.ended) if (now - e.at > KEEP_MS) this.ended.delete(id);
    void (this.syncTimer(), this.flush());
  }
  private flush() {
    if (!this.dirty) return;
    void ((this.dirty = false), this.opts.emit({ t: 'visits', visits: this.list() }));
  }
  private act(caller: WorkerInfo, b: Record<string, unknown>): VisitReply {
    switch (b.action) {
      case 'whoami':
        return ok(this.whoami(caller));
      case 'roster':
        return ok({ ...this.whoami(caller), roster: this.roster(caller) });
      case 'visit':
        return this.begin(caller, b);
      case 'look': {
        const host = this.resolve(caller, b.worker);
        if (!('id' in host)) return host;
        const text = this.workers.tail(host.id, whole(b.lines, LINES_MAX, LINES_DEFAULT));
        return text === undefined ? no(409, `${host.name} has no terminal yet: it's ${host.status}`) : ok({ host: host.name, text });
      }
      case 'reply':
        return this.reply(caller, b);
      default:
        return no(400, 'Unknown action: use whoami, roster, visit, look or reply');
    }
  }
  private whoami(w: WorkerInfo): Record<string, unknown> {
    const away = [...this.runs.values()].find((r) => r.visit.visitor === w.id && outVisiting(r));
    const waiting = this.inbox.get(w.id)?.length ?? 0;
    return { you: { id: w.id, name: w.name, desk: deskLabel(w.deskId) }, ...(away ? { visiting: { visit: away.visit.id, host: away.hostName, kind: away.visit.kind } } : {}), ...(waiting ? { queued: waiting } : {}) };
  }
  private roster(caller: WorkerInfo): RosterEntry[] {
    const at = new Map<string, string>();
    for (const r of this.runs.values()) if (outVisiting(r)) at.set(r.visit.visitor, r.hostName);
    return this.workers
      .list()
      .filter(independent)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((w) => ({
        id: w.id,
        name: w.name,
        desk: deskLabel(w.deskId),
        status: w.status,
        busy: isBusy(w.status),
        ...(w.task ? { task: w.task.name } : {}),
        ...(w.activity ? { activity: w.activity } : {}),
        ...(w.id === caller.id ? { you: true as const } : {}),
        ...(at.has(w.id) ? { visiting: at.get(w.id) } : {}),
      }));
  }
  private resolve(caller: WorkerInfo, ref: unknown): WorkerInfo | VisitReply {
    const want = typeof ref === 'string' ? ref.trim().toLowerCase() : '';
    if (!want) return no(400, 'Name the worker to visit: visit_roster lists who is here');
    const found = this.workers.list().find((w) => w.id === want || w.name.toLowerCase() === want);
    if (!found) return no(404, `No one called ${clip(String(ref), 40)} on this floor's roster: visit_roster lists who you can visit`);
    if (found.id === caller.id) return no(400, "That's you: visit someone else");
    if (found.lead) return no(403, `${found.name} is a subagent: subagents can't be visited, and only their own lead reaches them`);
    return !independent(found) ? no(403, `${found.name} isn't an agent at a desk here, so it can't be visited`) : found;
  }
  private begin(caller: WorkerInfo, b: Record<string, unknown>): VisitReply {
    const kind = b.kind as VisitKind;
    if (!VISIT_KINDS.includes(kind)) return no(400, `A visit is one of ${VISIT_KINDS.join(', ')}`);
    const host = this.resolve(caller, b.worker);
    if (!('id' in host)) return host;
    const text = str(b.text, TEXT_MAX);
    if (!text) return no(400, `Give the ${SAYING[kind].what} in visit_message's text parameter`);
    const mine = [...this.runs.values()].filter((r) => r.visit.visitor === caller.id);
    const busy = mine.find((r) => r.after !== undefined || r.visit.phase !== 'returning');
    if (busy) return no(409, `You're already on a visit to ${busy.hostName} (${busy.visit.id}): one at a time`);
    const now = this.now();
    const back = mine.find((r) => r.after === undefined);
    const id = `v-${randomBytes(4).toString('hex')}`;
    const run: Run = {
      visit: { id, visitor: caller.id, host: host.id, kind, phase: 'walking', slot: 0, since: now },
      visitorName: caller.name,
      visitorDesk: deskLabel(caller.deskId),
      visitorDeskId: caller.deskId,
      hostName: host.name,
      hostDesk: deskLabel(host.deskId),
      hostDeskId: host.deskId,
      text,
      urgent: b.urgent === true,
      walkMs: 0,
    };
    const title = str(b.title, TITLE_MAX);
    if (kind === 'handoff' && title) run.title = title;
    if (back) run.after = back.visit.id;
    this.runs.set(id, run);
    if (kind === 'ask') this.questions.set(id, run);
    if (!back) this.appear(run, now);
    return ok({ visit: id, kind, host: { id: host.id, name: host.name, desk: run.hostDesk }, ...(back ? { after: this.homeIn(back, now) } : { walkMs: run.walkMs }), queued: true });
  }
  private reply(caller: WorkerInfo, b: Record<string, unknown>): VisitReply {
    const id = typeof b.visit === 'string' ? b.visit.trim() : '';
    const text = str(b.text, TEXT_MAX);
    const run = this.questions.get(id) ?? this.runs.get(id) ?? this.ended.get(id)?.run;
    if (!run || run.visit.host !== caller.id || run.visit.kind !== 'ask') return no(404, `No question ${clip(id, 20) || '(none given)'} is addressed to you: the visit id is in the message that asked it`);
    if (!text) return no(400, 'Give the answer in visit_reply’s text parameter');
    const now = this.now();
    if (run.deadline !== undefined && now >= run.deadline && this.questions.has(id)) this.closeQuestion(run, 'This ask expired: questions stay open for 30 minutes after delivery. Use visit_message to send a tell instead.', now);
    if (run.questionError) return no(409, run.questionError);
    if (run.answeredAt !== undefined) return no(409, `You already answered this ask. Use visit_message to tell ${run.visitorName} anything else`);
    if (!this.questions.has(id)) return no(409, 'This ask is no longer open. Use visit_message to send a tell instead');
    if (!run.delivered) return no(409, 'This question has not been delivered to your session yet');
    void ((run.answeredAt = now), this.questions.delete(id));
    const notes = this.inbox.get(run.visit.visitor) ?? [];
    const note: Note = { visit: id, from: caller.id, fromName: caller.name, fromDesk: deskLabel(caller.deskId), kind: 'reply', urgent: false, text, question: run };
    void (notes.push(note), this.inbox.set(run.visit.visitor, notes));
    const error = this.deliver(run.visit.visitor, now);
    if (error && !notes.includes(note)) return no(409, `Couldn't deliver your answer to ${run.visitorName}: ${error}. Retry visit_reply when its session is available`);
    if (!this.runs.has(id)) this.ended.set(id, { run, at: now });
    void (this.opts.emit({ t: 'visit_say', visit: id, worker: caller.id, text }), this.opts.toast?.(`💬 ${caller.name} answered ${run.visitorName}: “${clip(text, 90)}”`, 'info', caller.id, [{ id: run.visit.visitor }]));
    return ok({ visit: id, to: run.visitorName, ...(notes.includes(note) ? { queued: true } : { delivered: true }) });
  }
  private reopen(run: Run, note: Note, error: string) {
    if (run.questionError) return;
    void ((run.answeredAt = undefined), this.questions.set(run.visit.id, run));
    this.opts.toast?.(`Couldn't get ${note.fromName}'s answer to ${run.visitorName}: ${error}. The question is open again.`, 'warn', note.from, [{ id: run.visit.visitor }]);
  }
  private closeQuestion(run: Run, error: string, now: number) {
    void (this.questions.delete(run.visit.id), (run.questionError = error), this.dropNote(run.visit.host, run.visit.id));
    if (!this.runs.has(run.visit.id)) this.ended.set(run.visit.id, { run, at: now, why: error });
    if (!run.delivered && this.runs.has(run.visit.id)) this.fail(run, error, now);
  }
  private homeIn(run: Run, now: number): number {
    const spent = now - run.visit.since;
    if (run.visit.phase === 'returning') return Math.max(0, (run.visit.returnMs ?? run.walkMs) - spent);
    let stay = 0;
    if (run.visit.phase === 'talking') stay = TALK_MIN_MS - spent;
    else if (run.visit.phase === 'walking') stay = run.walkMs - spent;
    return Math.max(0, stay) + run.walkMs;
  }
  private appear(run: Run, now: number) {
    run.after = undefined;
    if (run.visit.kind === 'ask') run.deadline = now + ASK_REPLY_MS;
    const taken = new Set([...this.runs.values()].filter((r) => r !== run && r.after === undefined && r.visit.host === run.visit.host).map((r) => r.visit.slot));
    let slot = 0;
    while (taken.has(slot)) slot++;
    void ((run.visit.slot = slot), (run.walkMs = visitWalkMs(visitRoute(run.visitorDeskId, run.hostDeskId, slot))), this.setPhase(run, 'walking', now));
  }
  private setPhase(run: Run, phase: VisitPhase, now: number) {
    if (phase === 'returning' && run.visit.phase === 'walking') run.visit.returnMs = Math.min(run.walkMs, Math.max(0, now - run.visit.since));
    void ((run.visit.phase = phase), (run.visit.since = now), (this.dirty = true));
  }
  private end(run: Run, now: number, why?: string) {
    void (this.runs.delete(run.visit.id), this.ended.set(run.visit.id, { run, at: now, why }));
  }
  private fail(run: Run, error: string, now: number) {
    if (!run.result) run.result = { ok: false, error };
    if (run.visit.kind === 'ask') void (this.questions.delete(run.visit.id), (run.questionError = error));
    this.dropNote(run.visit.host, run.visit.id);
    if (run.after !== undefined) this.end(run, now);
    else if (run.visit.phase !== 'returning') this.setPhase(run, 'returning', now);
  }
  private step(run: Run, now: number) {
    const { visit } = run;
    if (run.after !== undefined) {
      if (this.runs.has(run.after)) return;
      const host = this.workers.get(visit.host);
      if (!host || !independent(host)) {
        this.fail(run, `${run.hostName} isn't on the floor any more`, now);
        return;
      }
      this.appear(run, now);
      return;
    }
    const spent = now - visit.since;
    switch (visit.phase) {
      case 'walking':
        if (spent >= run.walkMs) this.arrive(run, now);
        return;
      case 'talking':
        if ((run.delivered || run.result) && spent >= TALK_MIN_MS) void ((run.result ??= { ok: true, delivered: true }), this.setPhase(run, 'returning', now));
        else if (spent >= TALK_MAX_MS) void ((run.result ??= { ok: true, queued: true }), this.setPhase(run, 'returning', now));
        return;
      case 'returning':
        if (spent >= (visit.returnMs ?? run.walkMs)) void (this.end(run, now), (this.dirty = true));
        return;
    }
  }
  private arrive(run: Run, now: number) {
    const { visit } = run;
    void (this.setPhase(run, 'talking', now), this.opts.emit({ t: 'visit_say', visit: visit.id, worker: visit.visitor, text: run.title ? `${run.title}: ${run.text}` : run.text }));
    const note: Note = { visit: visit.id, from: visit.visitor, fromName: run.visitorName, fromDesk: run.visitorDesk, kind: visit.kind, urgent: run.urgent, text: run.text, ...(run.title ? { title: run.title } : {}) };
    const notes = this.inbox.get(visit.host) ?? [];
    const at = note.urgent ? notes.findIndex((n) => !n.urgent) : -1;
    if (at >= 0) notes.splice(at, 0, note);
    else notes.push(note);
    this.inbox.set(visit.host, notes);
    const { icon, verb } = SAYING[visit.kind];
    void (this.opts.toast?.(`${icon} ${run.visitorName} ${verb} ${run.hostName}${run.urgent ? ' (urgent)' : ''}: “${clip(run.text, 90)}”`, 'info', visit.visitor, [{ id: visit.host }]), this.deliver(visit.host, now));
  }
  private dropNote(host: string, visit: string) {
    this.keepNotes(host, (n) => n.visit !== visit);
  }
  private keepNotes(host: string, keep: (n: Note) => boolean) {
    const notes = this.inbox.get(host);
    if (!notes) return;
    const kept = notes.filter(keep);
    if (kept.length) this.inbox.set(host, kept);
    else this.inbox.delete(host);
  }
  private deliver(hostId: string, now: number) {
    const notes = this.inbox.get(hostId);
    const note = notes?.[0];
    if (!notes || !note) return;
    const host = this.workers.get(hostId);
    if (!host) return;
    if (!host.remote && this.mustWait(hostId, host, note, now)) return;
    const text = this.noteText(note);
    const err = host.remote ? this.workers.prompt(hostId, text) : isAsleep(host.status) ? this.workers.resume(hostId, text) : !note.urgent && this.workers.tell ? this.workers.tell(hostId, text) : this.workers.prompt(hostId, text);
    notes.shift();
    if (!notes.length) this.inbox.delete(hostId);
    const run = note.kind === 'reply' ? undefined : (this.runs.get(note.visit) ?? this.questions.get(note.visit));
    if (err) {
      if (run) this.fail(run, `Couldn't get it to ${host.name}: ${err}`, now);
      if (note.question) this.reopen(note.question, note, err);
      return err;
    }
    this.last.set(hostId, { at: now, sawWork: false });
    if (run) {
      run.delivered = true;
      if (run.visit.kind === 'ask') run.deadline = now + ASK_REPLY_MS;
    }
  }
  private mustWait(hostId: string, host: WorkerInfo, note: Note, now: number): boolean {
    const last = this.last.get(hostId);
    if (last && now - last.at < GAP_MS) return true;
    if (!note.urgent && last && !last.sawWork && now - last.at < SETTLE_MS) return true;
    if (host.lastInputAt !== undefined && now - host.lastInputAt < TYPING_MS && !(last && host.lastInputAt <= last.at + 1000)) return true;
    if (this.workers.turnScreen(hostId) === 'asking') return true;
    switch (host.status) {
      case 'starting':
      case 'needs_input':
        return true;
      case 'working':
        if (!note.urgent) return false;
        if (note.interruptedAt === undefined) {
          note.interruptedAt = now;
          if (this.workers.cancelTurn(hostId)) return true;
        }
        return this.workers.turnScreen(hostId) !== 'idle' && now - note.interruptedAt < URGENT_WAIT_MS;
    }
    return false;
  }
  private noteText(n: Note): string {
    return officePrompt(this.opts.prompts, `visit.${n.kind}`, {
      from: n.fromName,
      desk: n.fromDesk,
      ...workerMessageVars(`${n.title ?? ''}\n${n.text}`),
      text: n.text,
      urgent: n.urgent ? URGENT_LINE : '',
      visit: n.visit,
      title: n.title ? `Task: ${n.title}` : '',
      wait: n.kind === 'ask' ? waitWords(ASK_REPLY_MS) : '',
    });
  }
}
