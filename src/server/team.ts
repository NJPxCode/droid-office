// A floor's leads and their subagents. Any ordinary agent without a lead can hire
// subagents through the authenticated Office MCP team tools. A subagent is a real worker: it sits at the free desk nearest
// its lead, with its own laptop and terminal, and its WorkerInfo.lead says whose it is. This keeps
// what the lead hasn't heard yet: its subagents' reports and questions, and when one finishes a
// turn, needs input in its terminal, stops or leaves. A lead at rest is told when there's news
// (SubagentSettings.wakeLead), or polls its team's status without blocking.

import path from 'node:path';
import { DESK_BY_ID } from '../shared/layout.js';
import type { WorkerInfo } from '../shared/protocol.js';
import { isBuildingAgent } from './building-agent.js';
import { analyzeCheckoutSafety, type FloorTreeContext } from './floor-watch.js';
import { modelList } from './model-policy.js';
import { officePrompt } from './prompts.js';
import { flushHolds, gateEvent, gateOn, handleNote, handleReport, handleSend, localTeammates, recheckHolds, releaseHolds, scheduleNudge, unnudged, wakeContext, wakeLead, wakePacket } from './team-runtime/delivery.js';
import { clip, formatBoardMember, formatSiblingSnapshot, formatStatusEvent, newsWords, no, ok, teamBoardText, teamDeliveryReply } from './team-runtime/formatting.js';
import { buildFormerMember, buildLiveMember, formerMatches, formerRecords, handleStatus, inspectWorker, recheckIfRetrying, rememberSubagent, resolveWithFormer, resolveWorker } from './team-runtime/members.js';
import { handleModels, handleSwitchModel, refuseSpawnModel } from './team-runtime/models.js';
import { persistTeamState, restoreTeamState, type TeamPersistedState } from './team-runtime/persistence.js';
import { cloneTeamEvent, cloneWorkerResult, settled } from './team-runtime/results.js';
import { handleDiff, handleDismiss, handleHire, handleLog, handleMerge, handleOpenPull, handleReview, handleWatch } from './team-runtime/review-merge.js';
import {
  LOG_MAX,
  TEAM_EVENT_KINDS,
  type KnownWorker,
  type ProviderQuotaSummary,
  type ResultStatus,
  type ReviewVerdict,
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
  type WorkerReview,
} from './team-runtime/types.js';
import type { WakeLeadView, WakePacket, WakeTeammate } from './wake-filter.js';
import type { WorkerInspection } from './worker-status.js';

export { settled, TEAM_EVENT_KINDS, teamBoardText, teamDeliveryReply };
export type {
  ProviderQuotaSummary,
  ResultStatus,
  ReviewVerdict,
  TeamBoardMember,
  TeamDelivery,
  TeamEvent,
  TeamEventKind,
  TeamMember,
  TeamModel,
  TeamNote,
  TeamOptions,
  TeamReply,
  TeamSignal,
  TeamState,
  TeamViews,
  TeamWorkers,
  WorkerResult,
  WorkerReview,
};

export class Team {
  private log: TeamEvent[] = [];
  private listeners = new Set<(signal: TeamSignal) => void>();
  private seq = 0;
  /** Remote status polls advance independently of the explicitly acknowledged inbox. */
  private statusCursors = new Map<string, number>();
  /** Per lead: the last event it has been woken for. */
  private nudged = new Map<string, number>();
  private timers = new Map<string, NodeJS.Timeout>();
  /** The last status, name, lead and PR seen of each worker, to tell what changed. */
  private known = new Map<string, KnownWorker>();
  /** Independent floor workers (or other leads' workers) followed by each lead via team_watch. */
  private watched = new Map<string, Set<string>>();
  /** Last known PR state per `${workerId}:${prNumber}`, so PR opens/merges/closes fire once without startup noise. */
  private pullStates = new Map<string, 'open' | 'merged' | 'closed'>();
  private startedAt: number;
  /** Subagents that have reported in the turn they're in, whose turn ending is no news. */
  private reported = new Set<string>();
  /** Subagents that reported or asked their lead something in the turn they're in: their turn may end (see beforeStop). */
  private spoke = new Set<string>();
  /** Workers being sent home, and by whom: a lead knows when it did it, and hears when the owner did. */
  private sending = new Map<string, 'lead' | 'owner'>();
  private path: string;
  private stopped = false;
  private now: () => number;
  private idleSince = new Map<string, number>();
  private notes = new Map<string, TeamNote>();
  private subagents = new Map<string, SubagentRecord>();
  /** Per lead: the max-hold ceiling of its held batch. */
  private holdTimers = new Map<string, NodeJS.Timeout>();
  /** Gated events whose noise gate answer has not come back yet. */
  private pendingGates = new Set<number>();
  private readonly runtimeCtx: TeamRuntimeContext;

  constructor(
    private workers: TeamWorkers,
    private opts: TeamOptions,
  ) {
    this.path = path.join(opts.dataDir, 'team.json');
    this.now = opts.now ?? Date.now;
    this.startedAt = this.now();
    this.runtimeCtx = this.createRuntimeContext();
    this.restore();
    for (const w of workers.list()) {
      this.known.set(w.id, { name: w.name, lead: w.lead, status: w.status, prNumber: w.pr?.number });
      rememberSubagent(this.runtimeCtx, w);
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
      settleQuestions: (worker) => this.settleQuestions(worker),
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
    };
  }

  /** Whether `leadId` currently watches `workerId` via team_watch. */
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

  /** A worker on the floor changed: a subagent's turn may have ended, or a lead may have come to rest with news. */
  onWorker(w: WorkerInfo) {
    this.observe(w);
    // After any news it made, so a waiter sees the event before the state it left behind.
    if (w.lead || this.watchersOf(w.id).length) this.emit({ type: 'worker', worker: w });
    if (w.lead) this.recheckHolds(w.lead);
  }

  private observe(w: WorkerInfo) {
    const prev = this.known.get(w.id);
    this.known.set(w.id, { name: w.name, lead: w.lead, status: w.status, prNumber: w.pr?.number });
    rememberSubagent(this.runtimeCtx, w);
    if (w.pr && w.pr.number !== prev?.prNumber && !this.pullStates.has(`${w.id}:${w.pr.number}`)) {
      this.onPullState(w, { number: w.pr.number, url: w.pr.url, state: 'open' });
    }
    if (w.status !== 'idle' && w.status !== 'done') this.idleSince.delete(w.id);
    else if (!this.idleSince.has(w.id)) this.idleSince.set(w.id, this.now());
    if (!prev || prev.status === w.status) return;
    this.persist();
    if (w.status === 'working' && (prev.status === 'done' || prev.status === 'idle')) this.nextTurn(w.id);
    if ((w.status === 'done' || w.status === 'idle') && unnudged(this.runtimeCtx, w.id).length) scheduleNudge(this.runtimeCtx, w.id);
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

  /** Records a pull request state transition for `w` and wakes its lead and any watching leads. */
  onPullState(w: WorkerInfo, pr: { number: number; url: string; title?: string; state: 'open' | 'merged' | 'closed'; createdAt?: number }, opts?: { excludeLead?: string; initialScan?: boolean }) {
    const key = `${w.id}:${pr.number}`;
    const prev = this.pullStates.get(key);
    if (prev === pr.state) return;
    if (opts?.initialScan && !prev && (pr.state !== 'open' || w.createdAt < this.startedAt)) {
      this.pullStates.set(key, pr.state);
      this.persist();
      return;
    }
    const createdByWorker = !opts?.initialScan && pr.createdAt !== undefined && Number.isFinite(pr.createdAt) && pr.createdAt >= w.createdAt;
    if (!prev && pr.state !== 'open' && !createdByWorker) {
      this.pullStates.set(key, pr.state);
      this.persist();
      return;
    }
    this.pullStates.set(key, pr.state);
    this.persist();
    const recipients = this.recipientsOf(w).filter((leadId) => leadId !== opts?.excludeLead);
    if (!recipients.length) return;
    const verb = pr.state === 'open' ? 'Opened' : pr.state === 'merged' ? 'Merged' : 'Closed';
    const summary = `${verb} PR #${pr.number}${pr.title ? `: ${clip(pr.title, 140)}` : ''} (${pr.url})`;
    const status: ResultStatus = pr.state === 'closed' ? 'partial' : 'ok';
    const result: WorkerResult = { status, summary, artifacts: { prNumber: pr.number, prUrl: pr.url } };
    for (const leadId of recipients) {
      this.push({
        lead: leadId,
        worker: w.id,
        name: w.name,
        kind: 'pr',
        text: summary,
        prUrl: pr.url,
        result: cloneWorkerResult(result),
        ...(leadId !== w.lead ? { watched: true as const } : {}),
      });
    }
  }

  /** A worker started a new turn: what it reported in the last one doesn't count for this one. */
  nextTurn(id: string) {
    this.reported.delete(id);
    this.spoke.delete(id);
    this.settleQuestions(id);
  }

  /** A worker left the floor: forget it and discard its own news. */
  onWorkerGone(id: string) {
    const previous = this.known.get(id);
    const by = this.sending.get(id);
    const recipients = new Set<string>();
    if (previous?.lead) recipients.add(previous.lead);
    for (const [watcher, ids] of this.watched) if (ids.has(id)) recipients.add(watcher);
    for (const leadId of recipients) {
      if ((leadId !== previous?.lead || by !== 'lead') && (this.workers.get(leadId) || this.workers.buildingAgent?.(leadId))) {
        this.push({
          lead: leadId,
          worker: id,
          name: previous?.name ?? id,
          kind: by === 'owner' ? 'sent_home' : 'left',
          ...(leadId !== previous?.lead ? { watched: true as const } : {}),
        });
      }
    }
    this.known.delete(id);
    this.idleSince.delete(id);
    clearTimeout(this.holdTimers.get(id));
    this.holdTimers.delete(id);
    const hadNote = this.notes.delete(id);
    const hadSubagent = this.subagents.has(id);
    let droppedFormer = false;
    for (const [subId, rec] of this.subagents) {
      if (rec.lead === id) {
        this.subagents.delete(subId);
        droppedFormer = true;
      }
    }
    const ownRec = this.subagents.get(id);
    if (ownRec && !this.workers.get(ownRec.lead) && !this.workers.buildingAgent?.(ownRec.lead)) {
      this.subagents.delete(id);
      droppedFormer = true;
    }
    let hadWatch = this.watched.delete(id);
    for (const [watcher, ids] of this.watched) {
      if (ids.delete(id)) {
        hadWatch = true;
        if (!ids.size) this.watched.delete(watcher);
      }
    }
    let hadPullState = false;
    for (const key of [...this.pullStates.keys()]) {
      if (key.startsWith(`${id}:`)) {
        this.pullStates.delete(key);
        hadPullState = true;
      }
    }
    this.reported.delete(id);
    this.spoke.delete(id);
    const before = this.log.length;
    this.log = this.log.filter((e) => {
      if (e.lead !== id) return true;
      this.pendingGates.delete(e.seq);
      return false;
    });
    this.nudged.delete(id);
    const hadCursor = this.statusCursors.delete(id);
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    if (this.log.length !== before || hadCursor || hadNote || hadSubagent || droppedFormer || hadWatch || hadPullState) this.persist();
    if (previous?.lead) this.recheckHolds(previous.lead);
  }

  /** Runs `send`, which may send worker `id` home, so its lead hears who did it. */
  sendingHome<T>(id: string, by: 'lead' | 'owner', send: () => T): T {
    // WorkerManager.kill removes the worker before its first await, so only the synchronous part needs the mark.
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
    this.holdTimers.clear();
    this.pendingGates.clear();
  }

  /** A copy of the recorded event `seq` as it stands now (gate released, review or seen state updated). */
  eventBySeq(seq: number): TeamEvent | undefined {
    const found = this.log.find((e) => e.seq === seq);
    return found ? { ...found } : undefined;
  }

  /** Hears every new event and every subagent change on this floor until the returned function is called. */
  subscribe(listener: (signal: TeamSignal) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** How many subscribers are listening, so tests can tell that a wait cleaned up. */
  watchers(): number {
    return this.listeners.size;
  }

  /** The last event seq on this floor: a cursor that skips everything said so far. */
  latest(): number {
    return this.seq;
  }

  /** `lead`'s events after `after` (all it still keeps when unset), heard or not, without changing what it has heard. */
  news(lead: string, filter: { after?: number; kinds?: ReadonlySet<TeamEventKind>; workers?: ReadonlySet<string>; unread?: boolean } = {}): TeamEvent[] {
    return this.log.filter((e) => e.lead === lead && e.seq > (filter.after ?? 0) && (!filter.unread || !e.seen) && (!filter.kinds || filter.kinds.has(e.kind)) && (!filter.workers || filter.workers.has(e.worker))).map(cloneTeamEvent);
  }

  /** Marks these of `lead`'s events heard, as a status read does. */
  markSeen(lead: string, seqs: Iterable<number>) {
    const ids = new Set(seqs);
    let changed = false;
    for (const e of this.log)
      if (e.lead === lead && ids.has(e.seq) && !e.seen) {
        e.seen = true;
        changed = true;
      }
    if (changed) this.persist();
  }

  /** Questions `lead`'s current subagents (or watched workers) asked with team_report that nobody has answered yet. */
  questions(lead: string): TeamEvent[] {
    return this.news(lead, { kinds: new Set(['question']) }).filter((e) => !e.answered && (this.workers.get(e.worker)?.lead === lead || this.isWatching(lead, e.worker)));
  }

  /** What `lead`'s subagents reported or asked, oldest first, kept even after one leaves; `ref` picks one subagent by id or name. */
  reports(lead: string, ref?: string): TeamEvent[] {
    const want = ref?.trim().toLowerCase();
    return this.news(lead, { kinds: new Set(['report', 'question']) }).filter((e) => !want || e.worker === want || e.name.toLowerCase() === want || e.name.replace(/ 🐚$/, '').toLowerCase() === want);
  }

  /** `lead`'s subagents and watched floor workers as team tools show them. */
  roster(lead: string): TeamMember[] {
    const safety = this.opts.git ? analyzeCheckoutSafety([this.floorTreeContext()]) : undefined;
    return this.followedOf(lead).map((w) => buildLiveMember(this.runtimeCtx, w, lead, safety?.perWorker.get(w.id)));
  }

  /**
   * What a worker whose turn is ending is told instead of stopping (see WorkerManager.beforeStop): a
   * subagent that hasn't reported this turn, to report to its lead; a lead, its team's news it hasn't
   * been woken for, which then needs no waking.
   */
  beforeStop(w: WorkerInfo): string | undefined {
    // Both ask for an Office MCP tool, which refuses every call while it's off.
    if (this.opts.settings().officeMcp === false) return undefined;
    const lead = w.lead ? this.workers.get(w.lead) : undefined;
    if (lead) return this.spoke.has(w.id) ? undefined : officePrompt(this.opts.prompts, 'subagent.report', { lead: lead.name });
    if (!this.opts.settings().wakeLead) return undefined;
    const news = unnudged(this.runtimeCtx, w.id);
    if (!news.length) return undefined;
    this.nudged.set(w.id, news[news.length - 1].seq);
    this.persist();
    return officePrompt(this.opts.prompts, 'subagent.nudge', { news: newsWords(news) });
  }

  /** A lead that isn't on this floor (a building agent) came to rest: news it hasn't been woken for wakes it now. */
  leadRested(lead: string) {
    if (unnudged(this.runtimeCtx, lead).length) scheduleNudge(this.runtimeCtx, lead);
  }

  /** A former lead can still drain final reports and departures after hiring is disabled. */
  hasNews(lead: string): boolean {
    return this.log.some((event) => event.lead === lead && !event.seen);
  }

  /** Whether `lead` currently manages a team (active or former subagents, watched workers, or unread team news). */
  isManaging(lead: string): boolean {
    return this.followedOf(lead).length > 0 || this.hasNews(lead) || formerRecords(this.runtimeCtx, lead).length > 0;
  }

  /** Remote inbox acknowledgments are explicit and survive a lost HTTP response. */
  inbox(lead: string, ack: readonly number[] = []): TeamEvent[] {
    const ids = new Set(ack);
    for (const e of this.log) if (e.lead === lead && ids.has(e.seq)) e.seen = true;
    if (ids.size) this.persist();
    return this.log.filter((e) => e.lead === lead && !e.seen).map((e) => ({ ...e }));
  }

  /** A team operation from an authenticated office worker. */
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
      case 'review':
        return handleReview(this.runtimeCtx, caller, b);
      case 'dismiss':
        return handleDismiss(this.runtimeCtx, caller, b);
      case 'report':
        return handleReport(this.runtimeCtx, caller, b);
      default:
        return no(400, 'Unknown action: use whoami, status, watch, hire, models, send, switch_model, review, dismiss or report');
    }
  }

  /** Why `w` can't hire a subagent now, if it can't. */
  cannotHire(w: WorkerInfo): string | undefined {
    if (w.lead) {
      const boss = this.workers.get(w.lead)?.name ?? 'your lead';
      return `You're a subagent of ${boss}, and subagents can't hire their own: do your task yourself, or ask ${boss} with team_report and question: true`;
    }
    if (w.ssh) return 'SSH workers cannot hire office subagents: do the focused task itself in the remote checkout, or ask the owner to hire a local worker';
    // Building agents have the owner's access, and the owner hires whatever the Subagents settings say.
    if (isBuildingAgent(w)) return undefined;
    const s = this.opts.settings();
    if (!s.on) return 'Subagents are turned off in this office (⚙️ Settings → Subagents & visits)';
    if (w.kind !== 'agent') return 'Only agents hire subagents';
    return undefined;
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
      // Building agents have the owner's access, which no team size limits.
      ...(isBuildingAgent(w) ? {} : { max: s.maxPerLead }),
      worktree: s.worktree && this.opts.git,
      wakeLead: s.wakeLead,
      ...(modelList(s) ? { models: modelList(s)!.length } : {}),
    };
  }

  /**
   * Why `caller` can't spawn a worker on `model` (`undefined` when omitted) through office_worker_spawn:
   * outside the allowlist (resolved default included), or a model that can't run now. Undefined when it can.
   */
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
    if (!ids?.size) return [];
    return this.workers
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

  /** Metadata only: no terminal reads, Git commands, or lead inbox acknowledgments. */
  board(lead: string): TeamBoardMember[] {
    return this.teamOf(lead)
      .map((w) => buildLiveMember(this.runtimeCtx, w, lead))
      .map((w) => formatBoardMember(w, this.notes.get(w.id)));
  }

  /** Kept outside the lead's literal task, capped independently from the live board. */
  siblingSnapshot(lead: string, exclude: string): string | undefined {
    return formatSiblingSnapshot(this.board(lead).filter((w) => w.id !== exclude));
  }

  /** `lead`'s subagents on this floor for the noise gate; `rich` adds what team_board shows. */
  localTeammates(lead: string, rich = false): WakeTeammate[] {
    return localTeammates(this.runtimeCtx, lead, rich);
  }

  /** What `lead` waits on: its task, TodoWrite plan, status and recent terminal. */
  wakeLead(lead: string): WakeLeadView {
    return wakeLead(this.runtimeCtx, lead);
  }

  /** The lead view, team board and sender for one message from `sender` to `lead` (lead_notify builds its packet from this). */
  wakeContext(lead: string, sender: WorkerInfo): Pick<WakePacket, 'lead' | 'sender' | 'teammates'> {
    return wakeContext(this.runtimeCtx, lead, sender);
  }

  /** A held batch is complete once none of the lead's teammates is mid-turn: it wakes the lead once for all of it. */
  recheckHolds(lead: string) {
    recheckHolds(this.runtimeCtx, lead);
  }

  /** The noise gate stopped routing: every lead holding a batch on this floor hears it now. */
  flushHolds() {
    flushHolds(this.runtimeCtx);
  }

  /** Structured, noise-free state snapshot for any worker on this floor (`office_look`, `worker_log`, `team_status`). */
  inspectWorker(w: WorkerInfo, precomputed?: { last?: TeamEvent; open?: TeamEvent }): WorkerInspection {
    return inspectWorker(this.runtimeCtx, w, precomputed);
  }

  /** Recheck both providers for live retries and terminal quota failures, using each poller's throttle. */
  async recheckIfRetrying(workers: readonly WorkerInfo[]): Promise<void> {
    return recheckIfRetrying(this.runtimeCtx, workers);
  }

  /** Former subagents of `lead` matching `ref` by id or name, for post-dismissal diff and review across floors. */
  formerMatches(lead: string, ref: string): { id: string; name: string; worktree?: { path: string; branch: string; base?: string; from?: string } }[] {
    return formerMatches(this.runtimeCtx, lead, ref);
  }

  private canControlWatched(lead: WorkerInfo): boolean {
    return isBuildingAgent(lead) || Boolean(this.workers.buildingAgent?.(lead.id));
  }

  /**
   * First poll establishes a baseline; later polls return only this caller's newer events. Events already
   * acknowledged via office_inbox (`seen: true`) are omitted so status never replays handled news. A kinds
   * filter moves the cursor only up to the first event it leaves out, so that news stays unheard.
   */
  private remoteStatusNews(lead: string, kinds?: ReadonlySet<TeamEventKind>): TeamEvent[] {
    const previous = this.statusCursors.get(lead);
    const after = previous ?? this.seq;
    const news = this.log.filter((e) => e.lead === lead && !e.seen && e.seq > after);
    const skipped = kinds && news.find((e) => !kinds.has(e.kind));
    const next = skipped ? skipped.seq - 1 : this.seq;
    if (previous !== next) {
      this.statusCursors.set(lead, next);
      this.persist();
    }
    return news.filter((e) => !kinds || kinds.has(e.kind)).map(cloneTeamEvent);
  }

  /**
   * News for a status read: what the lead hasn't heard yet, or with `since` everything after that
   * cursor, including from subagents that already left. A local lead hears only what it was shown.
   */
  private statusNews(lead: WorkerInfo, since: number | undefined, kinds: ReadonlySet<TeamEventKind> | undefined) {
    // A remote lead's unheard news is its office_inbox; without since, status moves its own cursor instead.
    if (lead.remote) return since === undefined ? this.remoteStatusNews(lead.id, kinds) : this.news(lead.id, { after: since, kinds });
    const news = this.news(lead.id, since === undefined ? { unread: true, kinds } : { after: since, kinds });
    this.markSeen(
      lead.id,
      news.map((e) => e.seq),
    );
    return news.map(formatStatusEvent);
  }

  /** Records news for a lead; `gated` keeps it from waking the lead until the noise gate routes it. */
  private push(e: Omit<TeamEvent, 'seq' | 'at' | 'gate'>, gated = false): TeamEvent {
    const event: TeamEvent = { ...e, seq: ++this.seq, at: this.now(), ...(gated ? { gate: 'held' as const } : {}) };
    this.log.push(event);
    if (this.log.length > LOG_MAX) {
      // What's been heard goes first.
      const heard = this.log.findIndex((x) => x.seen);
      this.log.splice(heard >= 0 ? heard : 0, 1);
    }
    if (gated) this.pendingGates.add(event.seq);
    // News that wakes its lead brings everything held for it along.
    else releaseHolds(this.runtimeCtx, e.lead);
    this.persist();
    if (!gated) scheduleNudge(this.runtimeCtx, e.lead);
    this.emit({ type: 'event', event: { ...event } });
    return event;
  }

  private emit(signal: TeamSignal) {
    for (const listener of [...this.listeners]) {
      try {
        listener(signal);
      } catch (err) {
        console.error('Team listener failed:', err);
      }
    }
  }

  /** A subagent's open questions are over: its lead answered, or it started another turn. */
  private settleQuestions(worker: string) {
    let changed = false;
    for (const e of this.log)
      if (e.worker === worker && e.kind === 'question' && !e.answered) {
        e.answered = true;
        changed = true;
      }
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
