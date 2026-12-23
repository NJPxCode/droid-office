import path from 'node:path';
import { DESK_BY_ID } from '../shared/layout.js';
import { FINISH_HIRES } from '../shared/prompts.js';
import type { WorkerInfo } from '../shared/protocol.js';
import { isBuildingAgent } from './building-agent.js';
import { analyzeCheckoutSafety, type FloorTreeContext } from './floor-watch.js';
import { modelList } from './model-policy.js';
import { officePrompt } from './prompts.js';
import { finishCheck, flushHolds, gateEvent, gateOn, handleNote, handleReport, handleSend, localTeammates, recheckHolds, releaseHolds, scheduleNudge, unnudged, wakeContext, wakeLead, wakePacket } from './team-runtime/delivery.js';
import { clip, formatBoardMember, formatSiblingSnapshot, formatStatusEvent, newsWords, no, ok, teamBoardText, teamDeliveryReply } from './team-runtime/formatting.js';
import { buildFormerMember, buildLiveMember, formerMatches, handleStatus, inspectWorker, recheckIfRetrying, rememberSubagent, resolveWithFormer, resolveWorker } from './team-runtime/members.js';
import { handleModels, handleSwitchModel, refuseSpawnModel } from './team-runtime/models.js';
import { persistTeamState, restoreTeamState, type TeamPersistedState } from './team-runtime/persistence.js';
import { cloneTeamEvent, cloneWorkerResult, settled } from './team-runtime/results.js';
import { handleDiff, handleDismiss, handleHire, handleLog, handleMerge, handleOpenPull, handleWatch } from './team-runtime/review-merge.js';
import {
  LOG_MAX,
  TEAM_EVENT_KINDS,
  type FinishCheck,
  type KnownWorker,
  type ProviderQuotaSummary,
  type ResultStatus,
  type SubagentRecord,
  type TeamBoardMember,
  type TeamDelivery,
  type TeamEvent,
  type TeamEventKind,
  type TeamMember,
  type TeamModel,
  type TeamNote,
  type TeamOptions,
  type TeamReply,
  type TeamRuntimeContext,
  type TeamSignal,
  type TeamState,
  type TeamViews,
  type TeamWorkers,
  type WorkerResult,
} from './team-runtime/types.js';
import type { WakeLeadView, WakePacket, WakeTeammate } from './wake-filter.js';
import type { WorkerInspection } from './worker-status.js';
export { settled, TEAM_EVENT_KINDS, teamBoardText, teamDeliveryReply };
export type { ProviderQuotaSummary, ResultStatus, TeamBoardMember, TeamDelivery, TeamEvent, TeamEventKind, TeamMember, TeamModel, TeamNote, TeamOptions, TeamReply, TeamSignal, TeamState, TeamViews, TeamWorkers, WorkerResult };
export class Team {
  private log: TeamEvent[] = [];
  private listeners = new Set<(signal: TeamSignal) => void>();
  private seq = 0;
  private statusCursors = new Map<string, number>();
  private nudged = new Map<string, number>();
  private timers = new Map<string, NodeJS.Timeout>();
  private known = new Map<string, KnownWorker>();
  private watched = new Map<string, Set<string>>();
  private pullStates = new Map<string, 'open' | 'merged' | 'closed'>();
  private startedAt: number;
  private reported = new Set<string>();
  private spoke = new Set<string>();
  private sending = new Map<string, 'lead' | 'owner'>();
  private path: string;
  private stopped = false;
  private now: () => number;
  private idleSince = new Map<string, number>();
  private notes = new Map<string, TeamNote>();
  private subagents = new Map<string, SubagentRecord>();
  private holdTimers = new Map<string, NodeJS.Timeout>();
  private pendingGates = new Set<number>();
  private finishChecks = new Map<string, FinishCheck>();
  private readonly runtimeCtx: TeamRuntimeContext;
  constructor(
    private workers: TeamWorkers,
    private opts: TeamOptions,
  ) {
    void ((this.path = path.join(opts.dataDir, 'team.json')), (this.now = opts.now ?? Date.now), (this.startedAt = this.now()), (this.runtimeCtx = this.createRuntimeContext()), this.restore());
    for (const w of workers.list()) {
      void (this.known.set(w.id, { name: w.name, lead: w.lead, status: w.status, prNumber: w.pr?.number }), rememberSubagent(this.runtimeCtx, w));
      if (w.pr && !this.pullStates.has(`${w.id}:${w.pr.number}`)) this.pullStates.set(`${w.id}:${w.pr.number}`, 'open');
      if ((w.status === 'idle' || w.status === 'done') && !this.idleSince.has(w.id)) this.idleSince.set(w.id, this.now());
    }
  }
  private createRuntimeContext(): TeamRuntimeContext {
    const self = this;
    return {
      get workers() {
        return self.workers;
      },
      get opts() {
        return self.opts;
      },
      get now() {
        return self.now;
      },
      get log() {
        return self.log;
      },
      set log(value: TeamEvent[]) {
        self.log = value;
      },
      nudged: this.nudged,
      finishChecks: this.finishChecks,
      timers: this.timers,
      known: this.known,
      watched: this.watched,
      pullStates: this.pullStates,
      reported: this.reported,
      spoke: this.spoke,
      sending: this.sending,
      idleSince: this.idleSince,
      notes: this.notes,
      subagents: this.subagents,
      holdTimers: this.holdTimers,
      pendingGates: this.pendingGates,
      persist: () => this.persist(),
      emit: (signal) => this.emit(signal),
      push: (e, gated) => this.push(e, gated),
      nextTurn: (worker) => this.nextTurn(worker),
      scheduleNudge: (lead) => scheduleNudge(this.runtimeCtx, lead),
      recheckHolds: (lead) => this.recheckHolds(lead),
      releaseHolds: (lead) => releaseHolds(this.runtimeCtx, lead),
      teamOf: (leadId) => this.teamOf(leadId),
      watchedOf: (leadId) => this.watchedOf(leadId),
      followedOf: (leadId) => this.followedOf(leadId),
      watchersOf: (workerId) => this.watchersOf(workerId),
      resolve: (lead, ref) => resolveWorker(this.runtimeCtx, lead, ref),
      resolveWithFormer: (lead, ref) => resolveWithFormer(this.runtimeCtx, lead, ref),
      rememberSubagent: (w) => rememberSubagent(this.runtimeCtx, w),
      member: (w, leadId, warnings) => buildLiveMember(this.runtimeCtx, w, leadId, warnings),
      formerMember: (rec) => buildFormerMember(this.runtimeCtx, rec),
      board: (lead) => this.board(lead),
      canControlWatched: (lead) => this.canControlWatched(lead),
      cannotHire: (w) => this.cannotHire(w),
      hireLimit: (w) => this.hireLimit(w),
      floorTreeContext: () => this.floorTreeContext(),
      onPullState: (w, pr, opts) => this.onPullState(w, pr, opts),
      inspectWorker: (w, precomputed) => this.inspectWorker(w, precomputed),
      recheckIfRetrying: (workers) => this.recheckIfRetrying(workers),
    };
  }
  private persistedState(): TeamPersistedState {
    const self = this;
    return {
      get log() {
        return self.log;
      },
      set log(value: TeamEvent[]) {
        self.log = value;
      },
      get seq() {
        return self.seq;
      },
      set seq(value: number) {
        self.seq = value;
      },
      nudged: this.nudged,
      idleSince: this.idleSince,
      statusCursors: this.statusCursors,
      notes: this.notes,
      subagents: this.subagents,
      watched: this.watched,
      pullStates: this.pullStates,
      finishChecks: this.finishChecks,
    };
  }
  isWatching(leadId: string, workerId: string): boolean {
    return this.watched.get(leadId)?.has(workerId) ?? false;
  }
  private watchersOf(workerId: string): string[] {
    const out: string[] = [];
    for (const [leadId, ids] of this.watched) if (ids.has(workerId)) out.push(leadId);
    return out;
  }
  private recipientsOf(w: Pick<WorkerInfo, 'id' | 'lead'>): string[] {
    const out = new Set<string>();
    if (w.lead) out.add(w.lead);
    for (const [leadId, ids] of this.watched) if (ids.has(w.id)) out.add(leadId);
    return [...out];
  }
  private floorTreeContext(): FloorTreeContext & { workers: WorkerInfo[] } {
    return {
      id: this.opts.floorId ?? '',
      name: this.opts.floorName ?? path.basename(this.opts.dir),
      dir: this.opts.dir,
      plain: !this.opts.git,
      branch: this.opts.checkoutBranch?.(),
      baseBranch: this.opts.baseBranch?.(),
      workers: this.workers.list(),
    };
  }
  onWorker(w: WorkerInfo) {
    this.observe(w);
    if (w.lead || this.watchersOf(w.id).length) this.emit({ type: 'worker', worker: w });
    if (w.lead) this.recheckHolds(w.lead);
  }
  private observe(w: WorkerInfo) {
    const prev = this.known.get(w.id);
    void (this.known.set(w.id, { name: w.name, lead: w.lead, status: w.status, prNumber: w.pr?.number, ...(w.prOpening ? { prOpening: true } : {}) }), rememberSubagent(this.runtimeCtx, w));
    if (w.pr && w.pr.number !== prev?.prNumber && !this.pullStates.has(`${w.id}:${w.pr.number}`)) this.onPullState(w, { number: w.pr.number, url: w.pr.url, state: 'open' });
    if (w.status !== 'idle' && w.status !== 'done') this.idleSince.delete(w.id);
    else if (!this.idleSince.has(w.id)) this.idleSince.set(w.id, this.now());
    const resting = w.status === 'idle' || w.status === 'done';
    // A PR attempt ends without a status change.
    if (prev?.prOpening && !w.prOpening && w.lead && resting) scheduleNudge(this.runtimeCtx, w.lead);
    if (!prev || prev.status === w.status) return;
    this.persist();
    if (w.status === 'working' && (prev.status === 'done' || prev.status === 'idle')) this.nextTurn(w.id);
    if (w.status === 'done' || w.status === 'idle') {
      this.leadRested(w.id);
      if (w.lead) scheduleNudge(this.runtimeCtx, w.lead);
    }
    const recipients = this.recipientsOf(w);
    if (!recipients.length || prev.status === 'offline') return;
    let kind: TeamEventKind | undefined;
    if (w.status === 'done' && (prev.status === 'working' || prev.status === 'needs_input')) {
      if (this.reported.delete(w.id)) return;
      kind = 'done';
    } else if (w.status === 'needs_input') kind = 'needs_input';
    else if (w.status === 'exited') kind = 'stopped';
    if (!kind) return;
    const text = kind === 'needs_input' ? w.activity : kind === 'done' ? (w.task?.summary ?? w.activity) : w.exitCode !== undefined ? `exit code ${w.exitCode}` : undefined;
    for (const leadId of recipients) {
      const gating = kind === 'done' && leadId === w.lead && gateOn(this.runtimeCtx);
      const packet = gating ? wakePacket(this.runtimeCtx, 'done', leadId, w, { text: text ?? 'Finished its turn without sending a report.' }) : undefined;
      const event = this.push({ lead: leadId, worker: w.id, name: w.name, kind, ...(text ? { text } : {}), ...(leadId !== w.lead ? { watched: true as const } : {}) }, gating);
      if (packet) void gateEvent(this.runtimeCtx, event, packet);
    }
  }
  onPullState(w: WorkerInfo, pr: { number: number; url: string; title?: string; state: 'open' | 'merged' | 'closed'; createdAt?: number }, opts?: { excludeLead?: string; initialScan?: boolean }) {
    const key = `${w.id}:${pr.number}`;
    const prev = this.pullStates.get(key);
    if (prev === pr.state) return;
    if (opts?.initialScan && !prev && (pr.state !== 'open' || w.createdAt < this.startedAt)) {
      void (this.pullStates.set(key, pr.state), this.persist());
      return;
    }
    const createdByWorker = !opts?.initialScan && pr.createdAt !== undefined && Number.isFinite(pr.createdAt) && pr.createdAt >= w.createdAt;
    if (!prev && pr.state !== 'open' && !createdByWorker) {
      void (this.pullStates.set(key, pr.state), this.persist());
      return;
    }
    void (this.pullStates.set(key, pr.state), this.persist());
    const recipients = this.recipientsOf(w).filter((leadId) => leadId !== opts?.excludeLead);
    if (!recipients.length) return;
    const verb = pr.state === 'open' ? 'Opened' : pr.state === 'merged' ? 'Merged' : 'Closed';
    const summary = `${verb} PR #${pr.number}${pr.title ? `: ${clip(pr.title, 140)}` : ''} (${pr.url})`;
    const status: ResultStatus = pr.state === 'closed' ? 'partial' : 'ok';
    const result: WorkerResult = { status, summary, artifacts: { prNumber: pr.number, prUrl: pr.url } };
    for (const leadId of recipients) this.push({ lead: leadId, worker: w.id, name: w.name, kind: 'pr', text: summary, prUrl: pr.url, result: cloneWorkerResult(result), ...(leadId !== w.lead ? { watched: true as const } : {}) });
  }
  nextTurn(id: string) {
    if (this.finishChecks.delete(id)) this.persist();
    void (this.reported.delete(id), this.spoke.delete(id), this.settleQuestions(id));
  }
  onWorkerGone(id: string) {
    const previous = this.known.get(id);
    const by = this.sending.get(id);
    const recipients = new Set<string>();
    if (previous?.lead) recipients.add(previous.lead);
    for (const [watcher, ids] of this.watched) if (ids.has(id)) recipients.add(watcher);
    for (const leadId of recipients)
      if ((leadId !== previous?.lead || by !== 'lead') && (this.workers.get(leadId) || this.workers.buildingAgent?.(leadId)))
        this.push({ lead: leadId, worker: id, name: previous?.name ?? id, kind: by === 'owner' ? 'sent_home' : 'left', ...(leadId !== previous?.lead ? { watched: true as const } : {}) });
    void (this.known.delete(id), this.idleSince.delete(id), clearTimeout(this.holdTimers.get(id)), this.holdTimers.delete(id));
    const hadNote = this.notes.delete(id);
    const hadSubagent = this.subagents.has(id);
    let droppedFormer = false;
    for (const [subId, rec] of this.subagents) if (rec.lead === id) void (this.subagents.delete(subId), (droppedFormer = true));
    const ownRec = this.subagents.get(id);
    if (ownRec && !this.workers.get(ownRec.lead) && !this.workers.buildingAgent?.(ownRec.lead)) void (this.subagents.delete(id), (droppedFormer = true));
    let hadWatch = this.watched.delete(id);
    for (const [watcher, ids] of this.watched)
      if (ids.delete(id)) {
        hadWatch = true;
        if (!ids.size) this.watched.delete(watcher);
      }
    let hadPullState = false;
    for (const key of [...this.pullStates.keys()]) if (key.startsWith(`${id}:`)) void (this.pullStates.delete(key), (hadPullState = true));
    this.reported.delete(id);
    this.spoke.delete(id);
    const hadCheck = this.finishChecks.delete(id);
    const before = this.log.length;
    void ((this.log = this.log.filter((e) => (e.lead !== id ? true : (this.pendingGates.delete(e.seq), false)))), this.nudged.delete(id));
    const hadCursor = this.statusCursors.delete(id);
    void (clearTimeout(this.timers.get(id)), this.timers.delete(id));
    if (this.log.length !== before || hadCursor || hadNote || hadSubagent || droppedFormer || hadWatch || hadPullState || hadCheck) this.persist();
    if (previous?.lead) this.recheckHolds(previous.lead);
  }
  sendingHome<T>(id: string, by: 'lead' | 'owner', send: () => T): T {
    this.sending.set(id, by);
    try {
      return send();
    } finally {
      this.sending.delete(id);
    }
  }
  stop() {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const t of this.holdTimers.values()) clearTimeout(t);
    void (this.holdTimers.clear(), this.pendingGates.clear());
  }
  eventBySeq(seq: number): TeamEvent | undefined {
    const found = this.log.find((e) => e.seq === seq);
    return found ? { ...found } : undefined;
  }
  subscribe(listener: (signal: TeamSignal) => void): () => void {
    return this.listeners.add(listener), () => this.listeners.delete(listener);
  }
  watchers(): number {
    return this.listeners.size;
  }
  latest(): number {
    return this.seq;
  }
  news(lead: string, filter: { after?: number; kinds?: ReadonlySet<TeamEventKind>; workers?: ReadonlySet<string>; unread?: boolean } = {}): TeamEvent[] {
    return this.log.filter((e) => e.lead === lead && e.seq > (filter.after ?? 0) && (!filter.unread || !e.seen) && (!filter.kinds || filter.kinds.has(e.kind)) && (!filter.workers || filter.workers.has(e.worker))).map(cloneTeamEvent);
  }
  markSeen(lead: string, seqs: Iterable<number>) {
    const ids = new Set(seqs);
    let changed = false;
    for (const e of this.log) if (e.lead === lead && ids.has(e.seq) && !e.seen) void ((e.seen = true), (changed = true));
    if (changed) this.persist();
  }
  questions(lead: string): TeamEvent[] {
    return this.news(lead, { kinds: new Set(['question']) }).filter((e) => !e.answered && (this.workers.get(e.worker)?.lead === lead || this.isWatching(lead, e.worker)));
  }
  reports(lead: string, ref?: string): TeamEvent[] {
    const want = ref?.trim().toLowerCase();
    return this.news(lead, { kinds: new Set(['report', 'question']) }).filter((e) => !want || e.worker === want || e.name.toLowerCase() === want || e.name.replace(/ 🐚$/, '').toLowerCase() === want);
  }
  roster(lead: string): TeamMember[] {
    const safety = this.opts.git ? analyzeCheckoutSafety([this.floorTreeContext()]) : undefined;
    return this.followedOf(lead).map((w) => buildLiveMember(this.runtimeCtx, w, lead, safety?.perWorker.get(w.id)));
  }
  beforePrompt(w: WorkerInfo): string | undefined {
    return finishCheck(this.runtimeCtx, w, 'prompt')?.text;
  }
  beforeStop(w: WorkerInfo): string | undefined {
    if (this.opts.settings().officeMcp === false) return undefined;
    const lead = w.lead ? this.workers.get(w.lead) : undefined;
    if (lead) return this.spoke.has(w.id) ? undefined : officePrompt(this.opts.prompts, 'subagent.report', { lead: lead.name });
    if (!this.opts.settings().wakeLead) return undefined;
    const news = unnudged(this.runtimeCtx, w.id);
    const check = finishCheck(this.runtimeCtx, w, 'stop');
    check?.delivered();
    if (!news.length) return check?.text;
    void (this.nudged.set(w.id, news[news.length - 1].seq), this.persist());
    return [officePrompt(this.opts.prompts, 'subagent.nudge', { news: newsWords(news) }), check?.text].filter(Boolean).join('\n\n');
  }
  leadRested(lead: string) {
    // Droid skips beforeStop on a Stop that follows a Stop reminder, so rest is the remaining checkpoint.
    if (unnudged(this.runtimeCtx, lead).length || this.teamOf(lead).length) scheduleNudge(this.runtimeCtx, lead);
  }
  hasNews(lead: string): boolean {
    return this.log.some((event) => event.lead === lead && !event.seen);
  }
  inbox(lead: string, ack: readonly number[] = []): TeamEvent[] {
    const ids = new Set(ack);
    for (const e of this.log) if (e.lead === lead && ids.has(e.seq)) e.seen = true;
    if (ids.size) this.persist();
    return this.log.filter((e) => e.lead === lead && !e.seen).map((e) => ({ ...e }));
  }
  async handle(caller: WorkerInfo, raw: unknown): Promise<TeamReply> {
    const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    switch (b.action) {
      case 'whoami':
        return ok(this.whoami(caller));
      case 'status':
        return await handleStatus(
          this.runtimeCtx,
          caller,
          b,
          (w) => this.whoami(w),
          (l, s, k) => this.statusNews(l, s, k),
          this.seq,
        );
      case 'board':
        return ok({ members: this.board(caller.lead ?? caller.id), you: caller.id });
      case 'note':
        return await handleNote(this.runtimeCtx, caller, b);
      case 'hire':
        return handleHire(this.runtimeCtx, caller, b);
      case 'models':
        return handleModels(this.runtimeCtx, caller);
      case 'models_list':
        return handleModels(this.runtimeCtx, caller, true);
      case 'merge':
        return handleMerge(this.runtimeCtx, caller, b);
      case 'pr':
        return handleOpenPull(this.runtimeCtx, caller, b);
      case 'diff':
        return handleDiff(this.runtimeCtx, caller, b);
      case 'log':
        return handleLog(this.runtimeCtx, caller, b);
      case 'send':
        return handleSend(this.runtimeCtx, caller, b);
      case 'switch_model':
        return handleSwitchModel(this.runtimeCtx, caller, b);
      case 'watch':
        return handleWatch(this.runtimeCtx, caller, b);
      case 'dismiss':
        return handleDismiss(this.runtimeCtx, caller, b);
      case 'report':
        return handleReport(this.runtimeCtx, caller, b);
      default:
        return no(400, 'Unknown action: use whoami, status, watch, hire, models, send, switch_model, dismiss or report');
    }
  }
  hireLimit(w: WorkerInfo): string | undefined {
    if (isBuildingAgent(w)) return undefined;
    const n = this.teamOf(w.id).length;
    return n >= this.opts.settings().maxPerLead ? `You have ${n} subagents, the most one lead has at once in this office. ${FINISH_HIRES}` : undefined;
  }
  cannotHire(w: WorkerInfo): string | undefined {
    if (w.lead) {
      const boss = this.workers.get(w.lead)?.name ?? 'your lead';
      return `You're a subagent of ${boss}, and subagents can't hire their own: do your task yourself, or ask ${boss} with team_report and question: true`;
    }
    if (w.ssh) return 'SSH workers cannot hire office subagents: do the focused task itself in the remote checkout, or ask the owner to hire a local worker';
    if (isBuildingAgent(w)) return undefined;
    const s = this.opts.settings();
    return !s.on ? 'Subagents are turned off in this office (⚙️ Settings → Subagents & visits)' : w.kind !== 'agent' ? 'Only agents hire subagents' : undefined;
  }
  private whoami(w: WorkerInfo): Record<string, unknown> {
    const s = this.opts.settings();
    const why = this.cannotHire(w);
    const lead = w.lead ? this.workers.get(w.lead) : undefined;
    const team = this.teamOf(w.id).length;
    const watching = this.watchedOf(w.id).length;
    return {
      you: { id: w.id, name: w.name, desk: DESK_BY_ID.get(w.deskId)?.label ?? w.deskId, role: lead ? 'subagent' : team ? 'lead' : 'worker' },
      ...(lead ? { lead: { id: lead.id, name: lead.name } } : {}),
      canHire: !why,
      ...(why ? { why } : {}),
      subagents: team,
      ...(watching ? { watching } : {}),
      ...(isBuildingAgent(w) ? {} : { max: s.maxPerLead }),
      worktree: s.worktree && this.opts.git,
      wakeLead: s.wakeLead,
      ...(modelList(s) ? { models: modelList(s)!.length } : {}),
    };
  }
  async refuseSpawnModel(caller: WorkerInfo, model?: string, cloud = false): Promise<string | undefined> {
    return refuseSpawnModel(this.runtimeCtx, caller, model, cloud);
  }
  private teamOf(leadId: string): WorkerInfo[] {
    return this.workers
      .list()
      .filter((w) => w.lead === leadId)
      .sort((a, b) => a.createdAt - b.createdAt);
  }
  private watchedOf(leadId: string): WorkerInfo[] {
    const ids = this.watched.get(leadId);
    return !ids?.size
      ? []
      : this.workers
          .list()
          .filter((w) => w.lead !== leadId && ids.has(w.id))
          .sort((a, b) => a.createdAt - b.createdAt);
  }
  private followedOf(leadId: string): WorkerInfo[] {
    const ids = this.watched.get(leadId);
    return this.workers
      .list()
      .filter((w) => w.lead === leadId || !!ids?.has(w.id))
      .sort((a, b) => a.createdAt - b.createdAt);
  }
  board(lead: string): TeamBoardMember[] {
    return this.teamOf(lead)
      .map((w) => buildLiveMember(this.runtimeCtx, w, lead))
      .map((w) => formatBoardMember(w, this.notes.get(w.id)));
  }
  siblingSnapshot(lead: string, exclude: string): string | undefined {
    return formatSiblingSnapshot(this.board(lead).filter((w) => w.id !== exclude));
  }
  localTeammates(lead: string, rich = false): WakeTeammate[] {
    return localTeammates(this.runtimeCtx, lead, rich);
  }
  wakeLead(lead: string): WakeLeadView {
    return wakeLead(this.runtimeCtx, lead);
  }
  wakeContext(lead: string, sender: WorkerInfo): Pick<WakePacket, 'lead' | 'sender' | 'teammates'> {
    return wakeContext(this.runtimeCtx, lead, sender);
  }
  recheckHolds(lead: string) {
    recheckHolds(this.runtimeCtx, lead);
  }
  flushHolds() {
    flushHolds(this.runtimeCtx);
  }
  inspectWorker(w: WorkerInfo, precomputed?: { last?: TeamEvent; open?: TeamEvent }): WorkerInspection {
    return inspectWorker(this.runtimeCtx, w, precomputed);
  }
  async recheckIfRetrying(workers: readonly WorkerInfo[]): Promise<void> {
    return recheckIfRetrying(this.runtimeCtx, workers);
  }
  formerMatches(lead: string, ref: string): { id: string; name: string; worktree?: { path: string; branch: string; base?: string; from?: string } }[] {
    return formerMatches(this.runtimeCtx, lead, ref);
  }
  private canControlWatched(lead: WorkerInfo): boolean {
    return isBuildingAgent(lead) || Boolean(this.workers.buildingAgent?.(lead.id));
  }
  private remoteStatusNews(lead: string, kinds?: ReadonlySet<TeamEventKind>): TeamEvent[] {
    const previous = this.statusCursors.get(lead);
    const after = previous ?? this.seq;
    const news = this.log.filter((e) => e.lead === lead && !e.seen && e.seq > after);
    const skipped = kinds && news.find((e) => !kinds.has(e.kind));
    const next = skipped ? skipped.seq - 1 : this.seq;
    if (previous !== next) void (this.statusCursors.set(lead, next), this.persist());
    return news.filter((e) => !kinds || kinds.has(e.kind)).map(cloneTeamEvent);
  }
  private statusNews(lead: WorkerInfo, since: number | undefined, kinds: ReadonlySet<TeamEventKind> | undefined) {
    if (lead.remote) return since === undefined ? this.remoteStatusNews(lead.id, kinds) : this.news(lead.id, { after: since, kinds });
    const news = this.news(lead.id, since === undefined ? { unread: true, kinds } : { after: since, kinds });
    return (
      this.markSeen(
        lead.id,
        news.map((e) => e.seq),
      ),
      news.map(formatStatusEvent)
    );
  }
  private push(e: Omit<TeamEvent, 'seq' | 'at' | 'gate'>, gated = false): TeamEvent {
    const event: TeamEvent = { ...e, seq: ++this.seq, at: this.now(), ...(gated ? { gate: 'held' as const } : {}) };
    this.log.push(event);
    this.noteOutcome(event);
    if (this.log.length > LOG_MAX) {
      const heard = this.log.findIndex((x) => x.seen);
      this.log.splice(heard >= 0 ? heard : 0, 1);
    }
    if (gated) this.pendingGates.add(event.seq);
    // News that wakes its lead brings everything held for it along.
    else releaseHolds(this.runtimeCtx, e.lead);
    this.persist();
    if (!gated) scheduleNudge(this.runtimeCtx, e.lead);
    return this.emit({ type: 'event', event: { ...event } }), event;
  }
  private emit(signal: TeamSignal) {
    for (const listener of [...this.listeners])
      try {
        listener(signal);
      } catch (err) {
        console.error('Team listener failed:', err);
      }
  }
  // Kept outside the bounded log so eviction cannot drop a hire's finished turn.
  private noteOutcome(e: TeamEvent) {
    if (e.watched || this.known.get(e.worker)?.lead !== e.lead) return;
    const entry: FinishCheck = { ...this.finishChecks.get(e.worker) };
    const unfinished = e.kind === 'report' && (e.progress || (e.result && e.result.status !== 'ok'));
    // A question waits for the next turn; an unfinished report waits for a final report, even if the office restarts before the hire settles.
    if (e.kind === 'question' || unfinished) void ((entry.wait = entry.wait === 'question' || e.kind === 'question' ? 'question' : 'report'), delete entry.ready);
    else if (e.kind === 'report' && entry.wait !== 'question') void (delete entry.wait, (entry.ready = e.seq));
    else if ((e.kind === 'done' && !entry.wait) || (e.kind === 'pr' && entry.ready !== undefined)) entry.ready = e.seq;
    else return;
    this.finishChecks.set(e.worker, entry);
  }
  private settleQuestions(worker: string) {
    let changed = false;
    for (const e of this.log) if (e.worker === worker && e.kind === 'question' && !e.answered) void ((e.answered = true), (changed = true));
    if (changed) this.persist();
  }
  private restore() {
    restoreTeamState(this.persistedState(), this.path, this.workers, this.now);
  }
  private persist() {
    if (this.stopped) return;
    persistTeamState(this.persistedState(), this.path);
  }
}
