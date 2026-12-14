import { factoryModelTier } from '../../shared/factory-limits.js';
import type { WorkerInfo } from '../../shared/protocol.js';
import { isSubscriptionModel } from '../../shared/subscriptions.js';
import type { DroidModelOption } from '../droid-models.js';
import { analyzeCheckoutSafety, buildOtherFloorWorkers, workerLocation } from '../floor-watch.js';
import { buildWorkerInspection, inspectTerminalRetry, type WorkerInspection } from '../worker-status.js';
import { formatFormerMember, formatLiveMember, no, ok } from './formatting.js';
import { fetchCatalogue } from './models.js';
import { cloneWorkerResult } from './results.js';
import { LOG_MAX, READ_MAX, TEAM_EVENT_KINDS, type SubagentRecord, type TeamEvent, type TeamEventKind, type TeamMember, type TeamReply, type TeamRuntimeContext, type TeamState } from './types.js';
export function rememberSubagent(ctx: TeamRuntimeContext, w: WorkerInfo): SubagentRecord | undefined {
  if (!w.lead) return undefined;
  const prev = ctx.subagents.get(w.id);
  const model = w.activeModel ?? w.model ?? prev?.model;
  const effort = w.activeEffort ?? w.effort ?? prev?.effort;
  const task = w.task?.name ?? prev?.task;
  const worktree = w.worktree ? { path: w.worktree.path, branch: w.worktree.branch, ...(w.worktree.base ? { base: w.worktree.base } : {}), ...(w.worktree.from ? { from: w.worktree.from } : {}) } : prev?.worktree;
  const pr = w.pr ? { ...w.pr } : prev?.pr;
  const rec: SubagentRecord = {
    id: w.id,
    name: w.name,
    lead: w.lead,
    ...(w.deskId ? { deskId: w.deskId } : prev?.deskId ? { deskId: prev.deskId } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(task ? { task } : {}),
    ...(worktree ? { worktree } : {}),
    ...(pr ? { pr } : {}),
  };
  void (ctx.subagents.delete(w.id), ctx.subagents.set(w.id, rec));
  if (ctx.subagents.size > LOG_MAX * 2) {
    let evicted = false;
    for (const [key] of ctx.subagents)
      if (!ctx.workers.get(key)) {
        void (ctx.subagents.delete(key), (evicted = true));
        break;
      }
    if (!evicted) {
      const oldest = ctx.subagents.keys().next().value;
      if (oldest) ctx.subagents.delete(oldest);
    }
  }
  return rec;
}
export function formerRecords(ctx: TeamRuntimeContext, lead: string): SubagentRecord[] {
  const active = new Set(ctx.teamOf(lead).map((w) => w.id));
  const map = new Map<string, SubagentRecord>();
  for (const rec of ctx.subagents.values()) if (rec.lead === lead && !active.has(rec.id)) map.set(rec.id, rec);
  for (const e of ctx.log) if (e.lead === lead && !e.watched && !active.has(e.worker) && !map.has(e.worker)) map.set(e.worker, { id: e.worker, name: e.name, lead: e.lead });
  return [...map.values()];
}
export function formerMatches(ctx: TeamRuntimeContext, lead: string, ref: string): { id: string; name: string; worktree?: { path: string; branch: string; base?: string; from?: string } }[] {
  const want = ref.trim().toLowerCase();
  if (!want) return [];
  const all = formerRecords(ctx, lead);
  const exact = all.filter((r) => r.id.toLowerCase() === want);
  const matched = exact.length ? exact : all.filter((r) => r.name.toLowerCase() === want || r.name.replace(/ 🐚$/, '').toLowerCase() === want);
  return matched.map((r) => ({ id: r.id, name: r.name, ...(r.worktree ? { worktree: { ...r.worktree } } : {}) }));
}
export function resolveWorker(ctx: TeamRuntimeContext, lead: WorkerInfo, ref: unknown): WorkerInfo | string {
  const want = typeof ref === 'string' ? ref.trim().toLowerCase() : '';
  if (!want) return 'Name the subagent: team with action status shows your team';
  const team = ctx.followedOf(lead.id);
  const found = team.find((w) => w.id === want || w.name.toLowerCase() === want || w.name.replace(/ 🐚$/, '').toLowerCase() === want);
  if (found) return found;
  const other = ctx.workers.list().find((w) => w.id === want || w.name.toLowerCase() === want || w.name.replace(/ 🐚$/, '').toLowerCase() === want);
  if (other) return `${other.name} isn't one of your subagents${team.length ? `: yours are ${team.map((w) => w.name).join(', ')}` : ''}. Call team_watch to follow an independent floor worker.`;
  return `No subagent called ${String(ref)}${team.length ? `: yours are ${team.map((w) => w.name).join(', ')}` : ': you have none'}`;
}
export function resolveWithFormer(ctx: TeamRuntimeContext, lead: WorkerInfo, ref: unknown): { live?: WorkerInfo; record: SubagentRecord } | TeamReply {
  const want = typeof ref === 'string' ? ref.trim().toLowerCase() : '';
  if (!want) return no(404, 'Name the subagent: team with action status shows your team');
  const team = ctx.teamOf(lead.id);
  const found = team.find((w) => w.id === want || w.name.toLowerCase() === want || w.name.replace(/ 🐚$/, '').toLowerCase() === want);
  if (found) return { live: found, record: rememberSubagent(ctx, found)! };
  const watchedFound = ctx.watchedOf(lead.id).find((w) => w.id === want || w.name.toLowerCase() === want || w.name.replace(/ 🐚$/, '').toLowerCase() === want);
  if (watchedFound) return { live: watchedFound, record: { id: watchedFound.id, name: watchedFound.name, lead: watchedFound.lead ?? lead.id, deskId: watchedFound.deskId } };
  const former = formerRecords(ctx, lead.id);
  const byId = former.find((r) => r.id.toLowerCase() === want);
  if (byId) return { record: byId };
  const byName = former.filter((r) => r.name.toLowerCase() === want || r.name.replace(/ 🐚$/, '').toLowerCase() === want);
  if (byName.length === 1) return { record: byName[0] };
  if (byName.length > 1) return no(409, `${String(ref).trim()} names more than one former subagent: use the worker id.`);
  const err = resolveWorker(ctx, lead, ref);
  return no(404, typeof err === 'string' ? err : 'No such subagent');
}
export function inspectWorker(ctx: TeamRuntimeContext, w: WorkerInfo, precomputed?: { last?: TeamEvent; open?: TeamEvent }): WorkerInspection {
  const now = ctx.now();
  const reversed = precomputed ? undefined : [...ctx.log].reverse();
  const last = precomputed ? precomputed.last : reversed?.find((e) => e.worker === w.id && (e.kind === 'report' || e.kind === 'question'));
  const open = precomputed ? precomputed.open : reversed?.find((e) => e.worker === w.id && e.kind === 'question' && !e.answered && e.lead === w.lead);
  const asking = w.status === 'needs_input' && w.ask?.kind === 'question';
  const state: TeamState = open || asking ? 'blocked_on_question' : w.status;
  const model = w.activeModel ?? w.model;
  return buildWorkerInspection({
    worker: w,
    state,
    runtime: ctx.workers.runtime?.(w.id),
    availability: model ? ctx.opts.availability?.(model) : undefined,
    usage: model ? ctx.opts.usage?.(model, now) : undefined,
    factory: ctx.opts.factory?.(),
    pulls: ctx.opts.pullItems?.(),
    pipelines: ctx.opts.pipelineState?.(),
    labelsOn: ctx.opts.labelsOn?.() ?? true,
    report: last?.text
      ? {
          text: last.text,
          question: last.kind === 'question',
          ...(last.progress ? { progress: true as const } : {}),
          at: last.at,
          ...(last.prUrl ? { prUrl: last.prUrl } : {}),
          ...(last.result ? { result: cloneWorkerResult(last.result) } : {}),
          ...(last.review ? { review: { ...last.review } } : {}),
        }
      : undefined,
    now,
  });
}
export async function recheckIfRetrying(ctx: TeamRuntimeContext, workers: readonly WorkerInfo[]): Promise<void> {
  const checks = new Set<() => Promise<void>>();
  let known: Map<string, DroidModelOption> | undefined;
  for (const w of workers) {
    const model = w.activeModel ?? w.model;
    if (!model) continue;
    const rt = ctx.workers.runtime?.(w.id);
    if (!inspectTerminalRetry(rt?.screenRows, w.status, Boolean(rt?.currentTool))) continue;
    if (isSubscriptionModel(model) && ctx.opts.recheckModels) checks.add(ctx.opts.recheckModels);
    if (ctx.opts.recheckFactoryLimits && factoryModelTier({ id: model })) {
      known ??= new Map((await fetchCatalogue(ctx))?.models.map((m) => [m.id, m]));
      const descriptor = known.get(model);
      if (!descriptor?.custom) checks.add(ctx.opts.recheckFactoryLimits);
    }
  }
  await Promise.allSettled([...checks].map((check) => check()));
}
export function buildLiveMember(ctx: TeamRuntimeContext, w: WorkerInfo, leadId?: string, warnings?: readonly string[]): TeamMember {
  rememberSubagent(ctx, w);
  const targetLead = leadId ?? w.lead;
  const watched = Boolean(leadId && w.lead !== leadId);
  const note = ctx.notes.get(w.id);
  const reversed = [...ctx.log].reverse();
  const last = reversed.find((e) => e.worker === w.id && (e.kind === 'report' || e.kind === 'question'));
  const open = targetLead ? reversed.find((e) => e.worker === w.id && e.kind === 'question' && !e.answered && e.lead === targetLead) : undefined;
  const awaitingJob = Boolean((w.status === 'idle' || w.status === 'done') && last?.progress && !ctx.log.some((e) => e.worker === w.id && e.seq > last.seq));
  const inspection = inspectWorker(ctx, w, { last, open });
  const loc = workerLocation(w, ctx.floorTreeContext());
  const now = ctx.now();
  return formatLiveMember({
    worker: w,
    dir: ctx.opts.dir,
    watched,
    note,
    last,
    open,
    awaitingJob,
    inspection,
    loc,
    warnings,
    idleSince: ctx.idleSince.get(w.id),
    now: ctx.now,
    queue: ctx.workers.queueState?.(w.id, now),
    blocking: ctx.workers.blockingTool?.(w.id, now),
  });
}
export function buildFormerMember(ctx: TeamRuntimeContext, rec: SubagentRecord): TeamMember {
  const last = [...ctx.log].reverse().find((e) => e.worker === rec.id && e.lead === rec.lead && (e.kind === 'report' || e.kind === 'question'));
  return formatFormerMember(rec, ctx.opts.dir, last);
}
export async function handleStatus(
  ctx: TeamRuntimeContext,
  lead: WorkerInfo,
  b: Record<string, unknown>,
  whoami: (w: WorkerInfo) => Record<string, unknown>,
  statusNews: (lead: WorkerInfo, since: number | undefined, kinds: ReadonlySet<TeamEventKind> | undefined) => unknown[],
  latest: number,
): Promise<TeamReply> {
  const named = b.worker !== undefined ? resolveWorker(ctx, lead, b.worker) : undefined;
  if (typeof named === 'string') return no(404, named);
  const selected = named ? [named] : ctx.followedOf(lead.id);
  await recheckIfRetrying(ctx, selected);
  const lines = Number.isInteger(b.lines) ? Math.min(READ_MAX, Math.max(1, b.lines as number)) : undefined;
  const floorCtx = ctx.floorTreeContext();
  const safety = ctx.opts.git ? analyzeCheckoutSafety([floorCtx]) : undefined;
  const team = selected.map((w) => {
    const member = buildLiveMember(ctx, w, lead.id, safety?.perWorker.get(w.id));
    if (lines === undefined) return member;
    const text = ctx.workers.tail(w.id, lines);
    return { ...member, ...(text === undefined ? { terminalUnavailable: `${w.name} has no terminal yet: it's ${w.status}` } : { terminal: text }) };
  });
  const otherWorkers = named ? undefined : buildOtherFloorWorkers(floorCtx, lead.id, new Set(selected.map((w) => w.id)), new Map(floorCtx.workers.map((w) => [w.id, w.name] as const)));
  const since = Number.isSafeInteger(b.since) && (b.since as number) >= 0 ? (b.since as number) : undefined;
  const kinds = Array.isArray(b.kinds) ? new Set(b.kinds.filter((k): k is TeamEventKind => TEAM_EVENT_KINDS.includes(k as TeamEventKind))) : undefined;
  return ok({ ...whoami(lead), team, ...(otherWorkers?.length ? { otherWorkers } : {}), events: statusNews(lead, since, kinds), latest });
}
