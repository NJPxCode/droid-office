import { existsSync } from 'node:fs';
import path from 'node:path';
import { DESK_BY_ID, nearestFreeSeat } from '../../shared/layout.js';
import { workerMessageVars } from '../../shared/prompts.js';
import type { WorkerInfo } from '../../shared/protocol.js';
import { isAsleep } from '../../shared/status.js';
import { isBuildingAgent, MISSION_CONTROL_DOOR } from '../building-agent.js';
import { analyzeCheckoutSafety } from '../floor-watch.js';
import { modelList } from '../model-policy.js';
import { officePrompt } from '../prompts.js';
import { workerDiff } from '../team-inspect.js';
import { canonicalPath, currentBranch, handoffStart, integrateWorker, verifyPushed, workerBranch, workerCwd } from '../team-integrate.js';
import { parseAttachImages } from './delivery.js';
import { clip, no, ok, str } from './formatting.js';
import { fetchCatalogue, refuseModel, resolveModelChoice } from './models.js';
import { FROM_MAX, READ_MAX, REVIEW_VERDICTS, TASK_MAX, TITLE_MAX, type ReviewVerdict, type TeamMember, type TeamReply, type TeamRuntimeContext, type WorkerResult, type WorkerReview } from './types.js';
export function handleWatch(ctx: TeamRuntimeContext, lead: WorkerInfo, b: Record<string, unknown>): TeamReply {
  if (lead.lead) return no(403, 'Subagents cannot watch floor workers; only leads and building agents use team_watch.');
  if (b.watch !== undefined && typeof b.watch !== 'boolean') return no(400, 'watch takes true or false.');
  const enable = b.watch !== false;
  const candidates = ctx.workers.list().filter((w) => w.id !== lead.id && !w.remote);
  let refs: unknown[];
  if (b.all === true) {
    if (b.worker !== undefined || b.workers !== undefined) return no(400, 'Choose exactly one of worker, workers, or all: true.');
    refs = enable ? candidates.filter((w) => !w.lead && !w.cloud).map((w) => w.id) : [...(ctx.watched.get(lead.id) ?? [])];
    if (!refs.length) {
      const safety = ctx.opts.git ? analyzeCheckoutSafety([ctx.floorTreeContext()]) : undefined;
      return ok({
        watch: enable,
        results: [],
        watching: ctx.watchedOf(lead.id).map((w) => ctx.member(w, lead.id, safety?.perWorker.get(w.id))),
        note: enable ? 'No independent workers on this floor to watch.' : 'You were not watching any workers on this floor.',
      });
    }
  } else if (Array.isArray(b.workers)) {
    if (b.worker !== undefined || !b.workers.length) return no(400, 'Choose exactly one of worker, workers, or all: true.');
    refs = b.workers;
  } else if (typeof b.worker === 'string' && b.worker.trim()) refs = [b.worker];
  else return no(400, 'Choose worker, workers, or all: true for team_watch.');
  const seen = new Set<string>();
  const results: Array<{ id: string; name?: string; watching?: boolean; note?: string; error?: string; worker?: TeamMember }> = [];
  let changed = false;
  const safety = ctx.opts.git ? analyzeCheckoutSafety([ctx.floorTreeContext()]) : undefined;
  for (const ref of refs) {
    const want = typeof ref === 'string' ? ref.trim().toLowerCase() : '';
    if (!want) {
      results.push({ id: String(ref), error: 'Empty worker reference.' });
      continue;
    }
    if (want === lead.id.toLowerCase()) {
      results.push({ id: lead.id, name: lead.name, error: 'You cannot watch yourself.' });
      continue;
    }
    const matches = candidates.filter((w) => w.id.toLowerCase() === want || w.name.toLowerCase() === want || w.name.replace(/ 🐚$/, '').toLowerCase() === want);
    if (matches.length !== 1) {
      results.push({ id: String(ref), error: matches.length ? `${String(ref)} matches multiple workers on this floor; use the worker id.` : `No worker called ${String(ref)} on this floor.` });
      continue;
    }
    const w = matches[0];
    if (seen.has(w.id)) continue;
    seen.add(w.id);
    if (w.lead === lead.id) {
      if (!enable) results.push({ id: w.id, name: w.name, error: `${w.name} is your hired subagent, not a watched independent worker; use team_dismiss when finished.` });
      else results.push({ id: w.id, name: w.name, watching: true, note: 'Already reporting to you as your subagent.', worker: ctx.member(w, lead.id, safety?.perWorker.get(w.id)) });
      continue;
    }
    if (w.lead && enable) {
      const boss = ctx.workers.get(w.lead)?.name ?? w.lead;
      results.push({ id: w.id, name: w.name, error: `${w.name} is a subagent of ${boss}, not an independent floor worker.` });
      continue;
    }
    if (enable) {
      let set = ctx.watched.get(lead.id);
      if (!set) void ((set = new Set()), ctx.watched.set(lead.id, set));
      if (!set.has(w.id)) void (set.add(w.id), (changed = true));
      ctx.known.set(w.id, { name: w.name, lead: w.lead, status: w.status, prNumber: w.pr?.number });
      if (w.pr && !ctx.pullStates.has(`${w.id}:${w.pr.number}`)) void (ctx.pullStates.set(`${w.id}:${w.pr.number}`, 'open'), (changed = true));
      results.push({ id: w.id, name: w.name, watching: true, worker: ctx.member(w, lead.id, safety?.perWorker.get(w.id)) });
    } else {
      const set = ctx.watched.get(lead.id);
      if (set?.delete(w.id)) {
        changed = true;
        if (!set.size) ctx.watched.delete(lead.id);
      }
      results.push({ id: w.id, name: w.name, watching: false });
    }
  }
  if (changed) ctx.persist();
  const okAny = results.some((r) => !r.error);
  if (!okAny && results.length === 1) return no(results[0].error?.includes('No worker called') ? 404 : 409, results[0].error!);
  if (!okAny) return no(409, results.map((r) => `${r.name ?? r.id}: ${r.error}`).join('\n'));
  return ok({ watch: enable, results, watching: ctx.watchedOf(lead.id).map((w) => ctx.member(w, lead.id, safety?.perWorker.get(w.id))) });
}
export async function handleHire(ctx: TeamRuntimeContext, lead: WorkerInfo, b: Record<string, unknown>): Promise<TeamReply> {
  const why = ctx.cannotHire(lead);
  if (why) return no(403, why);
  const task = str(b.task, TASK_MAX).trim();
  if (!task) return no(400, 'The subagent needs a task: provide its brief in team_hire');
  const images = parseAttachImages(ctx, b.images);
  if (images && !Array.isArray(images)) return images;
  const s = ctx.opts.settings();
  const asked = typeof b.model === 'string' ? b.model.trim() : '';
  const list = modelList(s);
  const catalogue = await fetchCatalogue(ctx);
  const choice = resolveModelChoice(ctx, b, catalogue?.defaultModel, list);
  if (typeof choice === 'string') return no(400, choice);
  const refused = await refuseModel(ctx, choice.model, !!asked, list, catalogue);
  if (refused) return no(409, refused);
  const building = isBuildingAgent(lead);
  const full = () => {
    if (building) return undefined;
    const n = ctx.teamOf(lead.id).length;
    return n >= s.maxPerLead ? `You have ${n} subagents, the most one lead has at once in this office: use team with action dismiss and its name only when both worker and worktree are no longer needed` : undefined;
  };
  const tooMany = full();
  if (tooMany) return no(409, tooMany);
  if (b.worktree === true && !ctx.opts.git) return no(400, "This floor's project isn't a git checkout, so subagents can't have worktrees: set worktree: false in team_hire");
  const worktree = (typeof b.worktree === 'boolean' ? b.worktree : b.structured === true ? true : s.worktree) && ctx.opts.git;
  let from = typeof b.from === 'string' && b.from.trim() ? b.from.trim() : undefined;
  let handoff: Awaited<ReturnType<typeof handoffStart>> | undefined;
  if (from && worktree && (from.startsWith('worker:') || path.isAbsolute(from)))
    try {
      const source = from.startsWith('worker:') ? ctx.resolve(lead, from.slice(7)) : ctx.workers.list().find((w) => w.worktree && existsSync(workerCwd(ctx.opts.dir, w)) && canonicalPath(workerCwd(ctx.opts.dir, w)) === canonicalPath(from!));
      if (typeof source === 'string') return no(404, source);
      void ((handoff = await handoffStart(ctx.opts.dir, source ? workerCwd(ctx.opts.dir, source) : from, source)), (from = handoff.commit));
    } catch (err) {
      return no(400, (err as Error).message);
    }
  const branch = typeof b.branch === 'string' ? b.branch.trim() : undefined;
  if (branch !== undefined && (!worktree || branch.length > 200 || !/^[^-\s][^\s]*$/.test(branch))) return no(400, 'branch requires a fresh worktree and a valid local branch name');
  if (from !== undefined) {
    if (!worktree) return no(400, 'from is where a subagent’s own worktree starts: hire it with a worktree, or leave from out');
    if (from.length > FROM_MAX || !/^[^-\s][^\s]*$/.test(from)) return no(400, `from takes a branch, tag or commit (got ${clip(from, 40)})`);
  }
  if (worktree) await ctx.workers.fetchStart?.(lead.id, from);
  const still = ctx.workers.get(lead.id);
  if (!still) return no(410, "You've left the floor");
  const after = full();
  if (after) return no(409, after);
  const at = DESK_BY_ID.get(still.deskId) ?? (building ? MISSION_CONTROL_DOOR : undefined);
  const nearest = (taken: (id: string) => boolean) => (at ? nearestFreeSeat(at.x, at.z, taken) : undefined);
  const seat = ctx.workers.pickSeat ? ctx.workers.pickSeat(nearest) : nearest((id) => ctx.workers.deskOccupied(id));
  if (!seat) return no(409, 'Every desk and bean bag on this floor is taken: dismiss a subagent you are done with, or ask the person to send someone home');
  const brief = handoff
    ? `${task}\n\nHandoff: continue from ${handoff.name}'s branch ${handoff.branch} at ${handoff.commit}. Your fresh worktree includes committed work only; the original worker and its uncommitted files stay where they are.`
    : task;
  let info: WorkerInfo | string;
  if (images?.length) info = ctx.workers.hire(seat.id, still.name, brief, worktree, choice, still.id, from, branch, images);
  else if (branch === undefined) info = ctx.workers.hire(seat.id, still.name, brief, worktree, choice, still.id, from);
  else info = ctx.workers.hire(seat.id, still.name, brief, worktree, choice, still.id, from, branch);
  if (typeof info === 'string') return no(409, info);
  const title = str(b.title, TITLE_MAX).trim();
  if (title) ctx.workers.setTask(info.id, { name: title, summary: clip(task, 120) });
  void (ctx.known.set(info.id, { name: info.name, lead: still.id, status: info.status }), ctx.rememberSubagent(ctx.workers.get(info.id) ?? info));
  ctx.opts.toast(`🧭 ${still.name} hired ${info.name} at ${seat.label}${title ? `: ${title}` : ''}`, 'info', info.id, [still]);
  return ok({ worker: ctx.member(ctx.workers.get(info.id) ?? info), worktree: info.worktree ? path.resolve(ctx.opts.dir, info.worktree.path) : ctx.opts.dir, branch: info.worktree?.branch ?? null, ...(handoff ? { handoff } : {}) });
}
export async function handleMerge(ctx: TeamRuntimeContext, lead: WorkerInfo, b: Record<string, unknown>): Promise<TeamReply> {
  if (lead.ssh) return no(409, 'SSH workers cannot integrate through the office: ask for the remote branch and integrate it from a local checkout.');
  const w = ctx.resolve(lead, b.worker);
  if (typeof w === 'string') return no(404, w);
  if (w.ssh) return no(409, `${w.name} works on ${w.ssh.computerName}. Ask it for its remote branch; the office cannot read or merge that checkout.`);
  if (w.lead !== lead.id && !ctx.canControlWatched(lead)) return no(403, `${w.name} is an independent floor worker: floor peers can watch and inspect it, while only its lead or a building agent can integrate it.`);
  if (!ctx.opts.git) return no(400, 'Integration requires a Git floor.');
  if (b.mode !== undefined && b.mode !== 'merge' && b.mode !== 'cherry-pick') return no(400, 'mode takes merge or cherry-pick.');
  if (b.target !== undefined && (typeof b.target !== 'string' || !b.target.trim())) return no(400, 'target takes an existing local branch.');
  if (b.commits !== undefined && (!Array.isArray(b.commits) || !b.commits.length || b.commits.length > 1000 || b.commits.some((c) => typeof c !== 'string' || !c || c.length > 200)))
    return no(400, 'commits takes 1–1000 commit revisions in application order.');
  if (b.commits !== undefined && b.mode !== 'cherry-pick') return no(400, 'commits requires mode: cherry-pick.');
  if (isBuildingAgent(lead) && !b.target) return no(400, 'Building agents have no branch: name the target local branch to integrate into.');
  try {
    const target = typeof b.target === 'string' ? b.target.trim() : await currentBranch(workerCwd(ctx.opts.dir, lead));
    const result = await integrateWorker(ctx.opts.dir, w, { target, mode: b.mode === 'cherry-pick' ? 'cherry-pick' : 'merge', commits: b.commits as string[] | undefined, lead: lead.id, workers: ctx.workers.list() });
    return { status: result.status === 'ok' ? 200 : 409, body: { worker: w.id, ...result } };
  } catch (err) {
    const summary = (err as Error).message;
    return { status: 400, body: { status: 'failed', summary, error: summary, remaining: ['Correct the repository or revision error before retrying.'] } satisfies WorkerResult & Record<string, unknown> };
  }
}
export async function handleOpenPull(ctx: TeamRuntimeContext, lead: WorkerInfo, b: Record<string, unknown>): Promise<TeamReply> {
  if (lead.ssh) return no(409, 'SSH workers cannot open PRs through the office: commit and open the PR from the remote checkout instead.');
  const w = ctx.resolve(lead, b.worker);
  if (typeof w === 'string') return no(404, w);
  if (w.ssh) return no(409, `${w.name} works on ${w.ssh.computerName}. Ask it to commit and open the PR from that remote checkout.`);
  if (w.lead !== lead.id && !ctx.canControlWatched(lead)) return no(403, `${w.name} is an independent floor worker: floor peers can watch and inspect it, while only its lead or a building agent can open PRs for it.`);
  if (!ctx.opts.git || !ctx.opts.pulls) return no(400, 'This floor cannot open pull requests.');
  const title = str(b.title, 200).trim();
  if (!title) return no(400, 'Provide the pull request title.');
  if (b.base !== undefined && (typeof b.base !== 'string' || !b.base.trim() || b.base.trim().startsWith('-'))) return no(400, 'base takes a target branch without a leading dash.');
  try {
    const branch = await workerBranch(ctx.opts.dir, w);
    const base = (typeof b.base === 'string' ? b.base.trim() : (w.worktree?.from ?? ctx.opts.baseBranch?.()))?.replace(/^origin\//, '');
    if (base?.startsWith('-')) return no(400, 'base takes a target branch without a leading dash.');
    try {
      await verifyPushed(ctx.opts.dir, w, branch);
    } catch (err) {
      return {
        status: 409,
        body: {
          status: 'blocked',
          summary: `Cannot open a PR from ${branch}: ${(err as Error).message}`,
          remaining: [`Push the committed branch ${branch} to origin and confirm its remote HEAD matches.`],
          worktree: workerCwd(ctx.opts.dir, w),
        } satisfies WorkerResult & Record<string, unknown>,
      };
    }
    const pr = await ctx.opts.pulls.createPull(workerCwd(ctx.opts.dir, w), branch, base, title, str(b.body, TASK_MAX));
    void ((w.pr = pr), ctx.onPullState(w, { number: pr.number, url: pr.url, title, state: 'open' }, { excludeLead: lead.id }), ctx.opts.onPull?.(w.id, pr));
    return ok({ status: 'ok', worker: w.id, branch, pr, artifacts: { prUrl: pr.url, prNumber: pr.number }, summary: `Opened ${pr.url} from ${branch}.` } satisfies WorkerResult & Record<string, unknown>);
  } catch (err) {
    const summary = (err as Error).message;
    return { status: 400, body: { status: 'failed', summary, error: summary, remaining: ['Read the forge error before retrying PR creation.'] } satisfies WorkerResult & Record<string, unknown> };
  }
}
export async function handleDiff(ctx: TeamRuntimeContext, caller: WorkerInfo, b: Record<string, unknown>): Promise<TeamReply> {
  const resolved = ctx.resolveWithFormer(caller, b.worker);
  if ('status' in resolved) return resolved;
  if (resolved.live?.ssh) return no(409, `${resolved.live.name} works on ${resolved.live.ssh.computerName}. Ask it for its remote diff; the office cannot read that checkout.`);
  if (!ctx.opts.git) return no(400, 'Worker diffs require a Git floor; plain folders cannot inspect an enclosing checkout.');
  if (b.commits !== undefined && (typeof b.commits !== 'number' || !Number.isInteger(b.commits) || b.commits < 1 || b.commits > 1000)) return no(400, 'commits takes the last 1–1000 commits through HEAD.');
  if (b.base !== undefined && typeof b.base !== 'string') return no(400, 'base takes a branch, tag or commit.');
  if (b.base !== undefined && b.commits !== undefined) return no(400, 'Choose base or commits, not both.');
  const target = resolved.live ?? { id: resolved.record.id, name: resolved.record.name, worktree: resolved.record.worktree, dismissed: true };
  try {
    return ok(await workerDiff(ctx.opts.dir, target, typeof b.base === 'string' ? b.base : undefined, typeof b.commits === 'number' ? b.commits : undefined));
  } catch (err) {
    return no(400, (err as Error).message);
  }
}
export async function handleLog(ctx: TeamRuntimeContext, caller: WorkerInfo, b: Record<string, unknown>): Promise<TeamReply> {
  const w = ctx.resolve(caller, b.worker);
  if (typeof w === 'string') return no(404, w);
  await ctx.recheckIfRetrying([w]);
  const tail = Number.isInteger(b.tail) ? Math.min(READ_MAX, Math.max(0, b.tail as number)) : 100;
  const terminal = tail > 0 ? ctx.workers.tail(w.id, tail) : undefined;
  const inspection = ctx.inspectWorker(w);
  const now = ctx.now();
  const queue = ctx.workers.queueState?.(w.id, now);
  const blocking = ctx.workers.blockingTool?.(w.id, now);
  return ok({
    worker: w.id,
    tail,
    activity: w.activity ?? null,
    action: w.action ?? null,
    ...(queue?.count ? { queuedMessages: queue } : {}),
    ...(blocking ? { blockingTool: blocking } : {}),
    terminal: terminal?.slice(-48_000) ?? null,
    truncated: (terminal?.length ?? 0) > 48_000,
    inspection,
  });
}
export function handleReview(ctx: TeamRuntimeContext, lead: WorkerInfo, b: Record<string, unknown>): TeamReply {
  const resolved = ctx.resolveWithFormer(lead, b.worker);
  if ('status' in resolved) return resolved;
  const { live: w, record } = resolved;
  if (w && w.lead !== lead.id && !ctx.canControlWatched(lead)) return no(403, `${w.name} is an independent floor worker: floor peers can watch and inspect it, while only its lead or a building agent can review it.`);
  if (typeof b.verdict !== 'string' || !(REVIEW_VERDICTS as readonly string[]).includes(b.verdict)) return no(400, `verdict must be one of ${REVIEW_VERDICTS.join(', ')}.`);
  const verdict = b.verdict as ReviewVerdict;
  const notes = str(b.notes, TASK_MAX).trim();
  if (!notes) return no(400, 'Provide notes for team_review.');
  if (b.notify !== undefined && typeof b.notify !== 'boolean') return no(400, 'notify takes true or false.');
  const last = [...ctx.log].reverse().find((e) => e.worker === record.id && e.lead === lead.id && (e.kind === 'report' || e.kind === 'question' || (e.watched && (e.kind === 'done' || e.kind === 'pr'))));
  if (!last) return no(409, `${record.name} has not reported a result to review yet.`);
  const review: WorkerReview = { verdict, notes, by: lead.name, at: ctx.now() };
  void ((last.review = review), ctx.persist());
  if (w) ctx.emit({ type: 'worker', worker: w });
  const icon = verdict === 'approve' ? '✅' : verdict === 'request_changes' ? '🔁' : '💬';
  ctx.opts.toast(`${icon} ${lead.name} reviewed ${record.name} (${verdict}): “${clip(notes, 90)}”`, 'info', record.id, [lead]);
  const shouldNotify = typeof b.notify === 'boolean' ? b.notify : verdict === 'request_changes';
  let notified = false;
  let notifyNote: string | undefined;
  if (shouldNotify)
    if (!w) notifyNote = `${record.name} was already sent home; hire a follow-up subagent if changes are needed.`;
    else if (w.status === 'starting') notifyNote = `${w.name} is still starting up; send follow-up with team_message once ready.`;
    else if (w.status === 'needs_input') notifyNote = `${w.name} is waiting on an answer in its own terminal (${w.activity ?? 'a prompt'}).`;
    else {
      const message = officePrompt(ctx.opts.prompts, 'subagent.message', { from: lead.name, ...workerMessageVars(`Review verdict: ${verdict}\n\n${notes}`) });
      const err = isAsleep(w.status) ? ctx.workers.resume(w.id, message) : ctx.workers.prompt(w.id, message);
      if (err) notifyNote = `${w.name}: ${err}`;
      else void ((notified = true), ctx.reported.delete(w.id), ctx.spoke.delete(w.id), ctx.settleQuestions(w.id));
    }
  return ok({ worker: w ? ctx.member(ctx.workers.get(w.id) ?? w, lead.id) : ctx.formerMember(record), review: { ...review }, reportSeq: last.seq, notified, ...(notifyNote ? { notifyNote } : {}) });
}
export async function handleDismiss(ctx: TeamRuntimeContext, lead: WorkerInfo, b: Record<string, unknown>): Promise<TeamReply> {
  const w = ctx.resolve(lead, b.worker);
  if (typeof w === 'string') return no(404, w);
  if (w.lead !== lead.id) return no(409, `${w.name} is a watched floor worker, not your hired subagent. Call team_watch with watch: false to stop watching, or office_send_home only when the owner asks to dismiss it.`);
  if (b.pruneWorktree !== undefined && typeof b.pruneWorktree !== 'boolean') return no(400, 'pruneWorktree takes true or false.');
  if (b.keepBranch !== undefined && typeof b.keepBranch !== 'boolean') return no(400, 'keepBranch takes true or false.');
  if (b.keepBranch === false && b.pruneWorktree !== true) return no(400, 'keepBranch: false requires pruneWorktree: true.');
  const safe = b.pruneWorktree !== undefined || b.keepBranch !== undefined;
  if (safe && !ctx.workers.dismiss) return no(409, 'Safe worktree cleanup is unavailable on this floor; no worker was dismissed');
  ctx.rememberSubagent(w);
  let result: { note?: string; error?: string };
  ctx.sending.set(w.id, 'lead');
  try {
    result = await (safe ? ctx.workers.dismiss!(w.id, b.pruneWorktree === true, b.keepBranch !== false) : ctx.workers.kill(w.id));
  } finally {
    ctx.sending.delete(w.id);
  }
  const { note, error } = result;
  if (error) return no(409, `${w.name}: ${error}`);
  return ctx.persist(), ctx.opts.toast(`👋 ${lead.name} sent ${w.name} home${note ? `. ${note}` : ''}`, 'info', undefined, [lead, w]), ok({ name: w.name, ...(note ? { note } : {}) });
}
