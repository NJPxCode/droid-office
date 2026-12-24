import { PROMPT_IMAGE_ID, PROMPT_IMAGES_MAX } from '../../shared/drops.js';
import { FINISH_HIRES, workerMessageVars } from '../../shared/prompts.js';
import type { WorkerInfo } from '../../shared/protocol.js';
import { isAsleep } from '../../shared/status.js';
import { restoreStoredImages } from '../office-images.js';
import { officePrompt } from '../prompts.js';
import { pushedSha } from '../team-inspect.js';
import { isActiveTeammate, type WakeLeadView, type WakePacket, type WakeTeammate, type WakeVerdict } from '../wake-filter.js';
import { formatBlockingSteerWarning, type BlockingToolState } from '../worker-queue.js';
import { clip, newsWords, no, noteAreas, ok, str, teamDeliveryReply } from './formatting.js';
import { buildWorkerResult, cloneWorkerResult, parseWorkerResult, prNumberFromUrl } from './results.js';
import { HOLD_MAX_MS, OPTION_MAX, OPTIONS_MAX, TASK_MAX, TYPING_MS, type TeamDelivery, type TeamEvent, type TeamReply, type TeamRuntimeContext } from './types.js';
export const gateOn = (ctx: TeamRuntimeContext): boolean => Boolean(ctx.opts.wakeFilter?.active());
export async function decideWake(ctx: TeamRuntimeContext, packet: WakePacket): Promise<WakeVerdict> {
  try {
    return await ctx.opts.wakeFilter!.decide(packet);
  } catch {
    return { traffic: 'wake_immediately', source: 'fail_open', reason: 'noise gate failed' };
  }
}
export function localTeammates(ctx: TeamRuntimeContext, lead: string, rich = false): WakeTeammate[] {
  if (!rich) return ctx.teamOf(lead).map((w) => ({ id: w.id, name: w.name, status: w.status }));
  return ctx.board(lead).map((m) => ({
    id: m.id,
    name: m.name,
    status: m.status,
    ...(m.task ? { task: m.task } : {}),
    ...(m.areas.length ? { areas: [...m.areas] } : {}),
    ...(m.note ? { note: m.note.text } : {}),
    ...(m.report ? { report: { kind: m.report.kind, summary: m.report.summary, ...(m.result ? { status: m.result.status } : {}) } } : {}),
  }));
}
export const wakeTeammates = (ctx: TeamRuntimeContext, lead: string, exclude: string | undefined, rich: boolean): WakeTeammate[] =>
  [...localTeammates(ctx, lead, rich), ...(ctx.opts.teammatesElsewhere?.(lead, rich) ?? [])].filter((t) => t.id !== exclude);
export function wakeLead(ctx: TeamRuntimeContext, lead: string): WakeLeadView {
  const w = ctx.workers.get(lead);
  const view = ctx.opts.leadView?.(lead);
  const steps = view?.steps ?? ctx.workers.runtime?.(lead)?.todoSteps?.map((s) => ({ content: s.content, status: s.status }));
  const tail = view?.tail ?? ctx.workers.tail(lead, 30);
  const task = view?.task ?? (w?.task ? `${w.task.name}: ${w.task.summary}` : undefined);
  const building = view?.building ?? ctx.workers.buildingAgent?.(lead);
  const status = view?.status ?? w?.status;
  return { id: lead, name: view?.name ?? w?.name ?? lead, ...(building ? { building: true } : {}), ...(status ? { status } : {}), ...(task ? { task } : {}), ...(steps?.length ? { steps } : {}), ...(tail ? { tail } : {}) };
}
export function wakeContext(ctx: TeamRuntimeContext, lead: string, sender: WorkerInfo): Pick<WakePacket, 'lead' | 'sender' | 'teammates'> {
  const areas = ctx.notes.get(sender.id)?.areas;
  return {
    lead: wakeLead(ctx, lead),
    sender: { id: sender.id, name: sender.name, ...(sender.task ? { task: `${sender.task.name}: ${sender.task.summary}` } : {}), ...(areas?.length ? { areas: [...areas] } : {}) },
    teammates: wakeTeammates(ctx, lead, sender.id, true),
  };
}
export const wakePacket = (ctx: TeamRuntimeContext, channel: WakePacket['channel'], lead: string, sender: WorkerInfo, message: WakePacket['message']): WakePacket => ({ channel, ...wakeContext(ctx, lead, sender), message });
export async function gateEvent(ctx: TeamRuntimeContext, event: TeamEvent, packet: WakePacket): Promise<WakeVerdict> {
  const verdict = await decideWake(ctx, packet);
  if (!ctx.pendingGates.delete(event.seq)) return verdict;
  const e = ctx.log.find((x) => x.seq === event.seq);
  if (e?.gate !== 'held') return verdict;
  if (verdict.traffic === 'hold_for_batch') {
    ctx.emit({ type: 'gate', event: { ...e }, traffic: 'hold_for_batch' });
    if (!ctx.holdTimers.has(e.lead)) {
      const timer = setTimeout(() => ctx.releaseHolds(e.lead), ctx.opts.holdMaxMs ?? HOLD_MAX_MS);
      void (timer.unref?.(), ctx.holdTimers.set(e.lead, timer));
    }
    ctx.recheckHolds(e.lead);
  } else if (verdict.traffic === 'record_silently' || verdict.traffic === 'block_and_coach') void ((e.gate = 'silent'), ctx.persist(), ctx.emit({ type: 'gate', event: { ...e }, traffic: 'record_silently' }));
  else ctx.releaseHolds(e.lead);
  return verdict;
}
export function recheckHolds(ctx: TeamRuntimeContext, lead: string): void {
  if (!ctx.log.some((e) => e.lead === lead && e.gate === 'held' && !ctx.pendingGates.has(e.seq))) return;
  if (wakeTeammates(ctx, lead, undefined, false).some(isActiveTeammate)) return;
  ctx.releaseHolds(lead);
}
export function flushHolds(ctx: TeamRuntimeContext): void {
  for (const lead of new Set(ctx.log.filter((e) => e.gate === 'held').map((e) => e.lead))) ctx.releaseHolds(lead);
}
export function releaseHolds(ctx: TeamRuntimeContext, lead: string): void {
  void (clearTimeout(ctx.holdTimers.get(lead)), ctx.holdTimers.delete(lead));
  const released = ctx.log.filter((e) => e.lead === lead && e.gate === 'held');
  if (!released.length) return;
  for (const e of released) void (delete e.gate, ctx.pendingGates.delete(e.seq));
  void (ctx.persist(), ctx.scheduleNudge(lead));
  for (const e of released) ctx.emit({ type: 'gate', event: { ...e }, traffic: 'wake_immediately' });
}
export function unnudged(ctx: TeamRuntimeContext, lead: string): TeamEvent[] {
  const after = ctx.nudged.get(lead) ?? 0;
  return ctx.log.filter((e) => e.lead === lead && !e.seen && !e.gate && e.seq > after);
}
function completion(ctx: TeamRuntimeContext, w: WorkerInfo) {
  if ((w.status !== 'done' && w.status !== 'idle') || w.ask || w.prOpening) return;
  const seq = ctx.finishChecks.get(w.id)?.ready;
  if (seq === undefined) return;
  for (const [key, state] of ctx.pullStates) if (state === 'open' && key.startsWith(`${w.id}:`)) return;
  // The bounded log evicts read events first, so a missing event was already read and released.
  const event = ctx.log.find((e) => e.seq === seq);
  if (event?.gate) return;
  return { seq, unread: Boolean(event && !event.seen) };
}
// Reading news is not a decision about the work. Keep the Stop checkpoint independent of the inbox cursor.
export function finishCheck(ctx: TeamRuntimeContext, lead: WorkerInfo, phase: 'prompt' | 'stop' | 'rest') {
  if (lead.lead || lead.remote || !ctx.opts.settings().officeMcp) return;
  const checks: { id: string; name: string; seq: number }[] = [];
  for (const w of ctx.teamOf(lead.id)) {
    const done = completion(ctx, w);
    if (!done) continue;
    const checked = ctx.finishChecks.get(w.id)?.checked;
    if (phase === 'prompt' && checked !== done.seq && ctx.opts.settings().wakeLead) continue;
    if (phase !== 'prompt' && checked === done.seq) continue;
    // Unread news already starts a turn with its own Stop checkpoint.
    if (phase === 'rest' && done.unread && done.seq > (ctx.nudged.get(lead.id) ?? 0)) continue;
    if (ctx.workers.queueState?.(w.id)?.count) continue;
    checks.push({ id: w.id, name: w.name, seq: done.seq });
  }
  if (!checks.length) return;
  const names = checks.map((w) => `${w.name} (${w.id})`).join(', ');
  const floor = ctx.opts.floorId ? ` on floor ${ctx.opts.floorId}` : '';
  return {
    text: `Droid Office notice: check your resting hires${floor}: ${names}. ${FINISH_HIRES} Verify first: a finished turn is not proof of a merge. If still waiting, end your turn without polling.`,
    delivered() {
      for (const { id, seq } of checks) {
        const entry = ctx.finishChecks.get(id);
        if (entry) entry.checked = seq;
      }
      ctx.persist();
    },
  };
}
export function scheduleNudge(ctx: TeamRuntimeContext, lead: string): void {
  if (ctx.timers.has(lead)) return;
  ctx.timers.set(
    lead,
    setTimeout(() => void (ctx.timers.delete(lead), nudgeLead(ctx, lead)), ctx.opts.nudgeDelayMs ?? 4000),
  );
}
export function nudgeLead(ctx: TeamRuntimeContext, leadId: string): void {
  if (!ctx.opts.settings().wakeLead) return;
  const lead = ctx.workers.get(leadId);
  if (lead?.kind !== 'agent' || lead.remote) return;
  const background = lead.status === 'working' && Boolean(ctx.workers.awaitingBackground?.(leadId));
  if (lead.status !== 'done' && lead.status !== 'idle' && !background) {
    // The next resting transition schedules this nudge again, so record what is waiting on it.
    const held = unnudged(ctx, leadId).length;
    if (held) ctx.opts.trace?.(leadId, { event: 'nudge', outcome: 'held', reason: `lead ${lead.status}`, news: held });
    return;
  }
  const news = unnudged(ctx, leadId);
  const check = finishCheck(ctx, lead, 'rest');
  if (!news.length && !check) return;
  if (lead.lastInputAt !== undefined && ctx.now() - lead.lastInputAt < TYPING_MS) {
    ctx.scheduleNudge(leadId);
    return;
  }
  const update = news.length ? officePrompt(ctx.opts.prompts, 'subagent.nudge', { news: newsWords(news) }) : undefined;
  const error = ctx.workers.prompt(leadId, [update, check?.text].filter(Boolean).join('\n\n'));
  ctx.opts.trace?.(leadId, { event: 'nudge', outcome: error ? 'failed' : 'delivered', news: news.length, check: Boolean(check), ...(background ? { background } : {}), ...(error ? { error } : {}) });
  if (error) return;
  check?.delivered();
  if (news.length) void (ctx.nudged.set(leadId, news[news.length - 1].seq), ctx.persist());
}
export function parseAttachImages(ctx: TeamRuntimeContext, raw: unknown): string[] | TeamReply | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return no(400, 'images takes an array of uploaded 16-hex image ids.');
  if (raw.length > PROMPT_IMAGES_MAX) return no(400, `At most ${PROMPT_IMAGES_MAX} images can be attached at once.`);
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !PROMPT_IMAGE_ID.test(item.trim())) return no(400, `Invalid image id ${String(item)}: upload images to POST /office/images first.`);
    const id = item.trim();
    if (ctx.workers.hasImage && !ctx.workers.hasImage(id)) return no(404, `Unknown image id ${id}: upload the image to POST /office/images first.`);
    if (!ids.includes(id)) ids.push(id);
  }
  return ids.length ? ids : undefined;
}
export async function handleNote(ctx: TeamRuntimeContext, w: WorkerInfo, b: Record<string, unknown>): Promise<TeamReply> {
  if (!w.lead) return no(403, 'Only subagents post sibling notes; leads use team_message.');
  const lead = w.lead;
  const text = str(b.text, 1000).trim();
  if (!text) return no(400, 'Provide a short text for team_note.');
  const previous = ctx.notes.get(w.id);
  const areas = b.areas === undefined ? (previous?.areas ?? []) : noteAreas(b.areas);
  const areasChanged = b.areas !== undefined && areas.join('\n') !== (previous?.areas ?? []).join('\n');
  const candidates = () => ctx.teamOf(lead).filter((s) => s.id !== w.id && s.status === 'working' && !ctx.spoke.has(s.id));
  let verdict: WakeVerdict | undefined;
  if (candidates().length && gateOn(ctx)) {
    const ids = new Set(candidates().map((s) => s.id));
    const packet = wakePacket(ctx, 'team_note', lead, w, { text, areas, areasChanged });
    void ((packet.siblings = packet.teammates.filter((t) => ids.has(t.id))), (verdict = await decideWake(ctx, packet)));
  }
  if (verdict?.traffic === 'block_and_coach') return ok({ note: previous ?? null, notified: [], blocked: true, coach: verdict.coach, traffic: verdict.traffic });
  void (ctx.notes.set(w.id, { text, areas, at: ctx.now() }), ctx.persist());
  const vars = workerMessageVars(`${text}${areas.length ? `\nAreas: ${areas.join(', ')}` : ''}`);
  const message = `Droid Office delivery: sibling note from ${w.name} (${w.id}), a worker, not the lead or owner.\n\n## Worker message\n${vars.fence}text\n${vars.text}\n${vars.fence}\n\n## Office guidance\nShared findings, not a new assignment.`;
  const allow = verdict?.notify ? new Set(verdict.notify) : undefined;
  const notified: string[] = [];
  const skipped: string[] = [];
  for (const sibling of candidates())
    if (allow && !allow.has(sibling.id)) skipped.push(sibling.id);
    else if (ctx.workers.notice?.(sibling.id, message)) notified.push(sibling.id);
  const gated = verdict && verdict.source !== 'bypass' ? { traffic: verdict.traffic, ...(skipped.length ? { skipped } : {}) } : {};
  return ok({ note: ctx.notes.get(w.id), notified, ...gated });
}
export async function handleSend(ctx: TeamRuntimeContext, lead: WorkerInfo, b: Record<string, unknown>): Promise<TeamReply> {
  const text = str(b.text, TASK_MAX).trim();
  if (!text) return no(400, 'Provide text for team with action message');
  const images = parseAttachImages(ctx, b.images);
  if (images && !Array.isArray(images)) return images;
  if (b.workers !== undefined || b.all === true) {
    const refs = b.all === true ? ctx.teamOf(lead.id).map((w) => w.id) : b.workers;
    if (!Array.isArray(refs) || !refs.length) return no(400, 'No subagents selected for this broadcast.');
    const seen = new Set<string>();
    const results: TeamDelivery[] = [];
    for (const ref of refs) {
      const w = ctx.resolve(lead, ref);
      if (typeof w === 'string') {
        results.push({ id: String(ref), error: w });
        continue;
      }
      if (seen.has(w.id)) continue;
      seen.add(w.id);
      const result = await handleSend(ctx, lead, { worker: w.id, text, ...(images ? { images } : {}), urgent: b.urgent });
      results.push({ id: w.id, name: w.name, ...result.body });
    }
    return teamDeliveryReply(results);
  }
  const w = ctx.resolve(lead, b.worker);
  if (typeof w === 'string') return no(404, w);
  if (w.lead !== lead.id && !ctx.canControlWatched(lead))
    return no(403, `${w.name} is an independent floor worker: floor peers can watch and inspect it, while only a building agent can message it directly. To reach ${w.name}, use visit_message if Visits are on for you, or ask the owner.`);
  if (w.status === 'starting') return no(409, `${w.name} is still starting up: try again in a few seconds`, w.status);
  if (w.status === 'needs_input') return no(409, `${w.name} is waiting on an answer in its own terminal (${w.activity ?? 'a prompt'}): someone has to answer it there, so tell the person`, w.status);
  const message = officePrompt(ctx.opts.prompts, 'subagent.message', { from: lead.name, ...workerMessageVars(text) });
  const asleep = isAsleep(w.status);
  const urgent = b.urgent === true;
  let err: string | undefined;
  let delivery: string;
  let blockingTool: BlockingToolState | undefined;
  let warning: string | undefined;
  if (urgent)
    if (w.status === 'working')
      if (ctx.workers.urgentPrompt) {
        const res = await ctx.workers.urgentPrompt(w.id, message, images);
        void ((err = res.error), (delivery = res.interrupted ? 'interrupted' : 'sent'));
      } else {
        const cancelled = Boolean(ctx.workers.cancelTurn?.(w.id));
        void ((err = ctx.workers.prompt(w.id, message, false, images)), (delivery = cancelled ? 'interrupted' : 'sent'));
      }
    else if (asleep) void ((err = ctx.workers.resume(w.id, message, images)), (delivery = 'resumed'));
    else {
      void ((err = ctx.workers.prompt(w.id, message, false, images)), (delivery = 'sent'));
    }
  else {
    blockingTool = w.status === 'working' ? ctx.workers.blockingTool?.(w.id, ctx.now()) : undefined;
    if (blockingTool) warning = formatBlockingSteerWarning(w.name, blockingTool);
    const noticed = w.status === 'working' && ctx.workers.notice?.(w.id, message, images);
    if (noticed) delivery = 'next_step';
    else if (asleep) void ((err = ctx.workers.resume(w.id, message, images)), (delivery = 'resumed'));
    else {
      void ((err = ctx.workers.prompt(w.id, message, false, images)), (delivery = 'sent'));
    }
  }
  if (err) return no(409, `${w.name}: ${err}`);
  ctx.nextTurn(w.id);
  return ok({ worker: ctx.member(ctx.workers.get(w.id) ?? w, lead.id), delivery, ...(images?.length ? { attachedImages: images } : {}), ...(blockingTool ? { blockingTool, warning } : {}) });
}
export async function handleReport(ctx: TeamRuntimeContext, w: WorkerInfo, b: Record<string, unknown>): Promise<TeamReply> {
  const lead = w.lead ? ctx.workers.get(w.lead) : undefined;
  if (!lead) return no(403, 'You have no lead to report to: say it in your own terminal instead');
  ctx.rememberSubagent(w);
  const text = str(b.text, TASK_MAX).trim();
  if (!text) return no(400, 'Provide text for team_report');
  if (b.pushedSha !== undefined && (typeof b.pushedSha !== 'string' || !/^[0-9a-f]{40,64}$/.test(b.pushedSha))) return no(400, 'pushedSha takes a full hexadecimal commit SHA.');
  if (b.prUrl !== undefined && (typeof b.prUrl !== 'string' || b.prUrl.length > 2000 || !URL.canParse(b.prUrl))) return no(400, 'prUrl takes a valid URL of at most 2000 characters.');
  const question = b.question === true;
  if (b.options !== undefined && !question) return no(400, 'options are only for a question: add question: true, or leave options out of a report.');
  if (b.progress !== undefined && typeof b.progress !== 'boolean') return no(400, 'progress takes true or false.');
  const progress = b.progress === true;
  if (progress && question) return no(400, 'A question already ends your turn waiting on an answer: leave progress out, or send the progress report separately.');
  const parsedResult = b.result === undefined ? undefined : parseWorkerResult(b.result);
  if (typeof parsedResult === 'string') return no(400, parsedResult);
  const options =
    question && Array.isArray(b.options)
      ? b.options
          .map((o) => str(o, OPTION_MAX).trim())
          .filter(Boolean)
          .slice(0, OPTIONS_MAX)
      : [];
  const sha = typeof b.pushedSha === 'string' ? b.pushedSha : await pushedSha(ctx.opts.dir, w);
  const prUrl = typeof b.prUrl === 'string' ? b.prUrl : (parsedResult?.artifacts?.prUrl ?? w.pr?.url ?? /https:\/\/(?:github\.com|gitlab\.com)\/[^\s)<>]+\/(?:pull|merge_requests)\/\d+/.exec(text)?.[0]);
  const resultPrUrl = parsedResult?.artifacts?.prUrl ?? prUrl;
  const prNumber = parsedResult?.artifacts?.prNumber ?? prNumberFromUrl(resultPrUrl) ?? (!resultPrUrl || resultPrUrl === w.pr?.url ? w.pr?.number : undefined);
  const result = buildWorkerResult(parsedResult, { status: question ? 'blocked' : progress ? 'partial' : 'ok', summary: clip(text, 240), prUrl: resultPrUrl, prNumber, sha });
  const images = restoreStoredImages(b.images);
  const provenance = { ...(sha ? { pushedSha: sha } : {}), ...(prUrl ? { prUrl } : {}), ...(images ? { images } : {}) };
  const gating = !question && gateOn(ctx);
  const packet = gating
    ? wakePacket(ctx, 'team_report', lead.id, w, {
        text,
        ...(progress ? { progress: true } : {}),
        resultStatus: result.status,
        ...(result.conflicts?.length ? { conflicts: result.conflicts.length } : {}),
        ...(sha ? { pushedSha: sha } : {}),
        ...(prUrl ? { prUrl } : {}),
        ...(parsedResult?.artifacts?.commits?.length ? { commits: parsedResult.artifacts.commits.length } : {}),
        ...(result.artifacts?.files?.length ? { files: result.artifacts.files.slice(0, 20) } : {}),
        ...(images?.length ? { images: images.length } : {}),
      })
    : undefined;
  const event = ctx.push({ lead: lead.id, worker: w.id, name: w.name, kind: question ? 'question' : 'report', text, ...(options.length ? { options } : {}), ...provenance, ...(progress ? { progress: true as const } : {}), result }, gating);
  for (const watcherId of ctx.watchersOf(w.id))
    if (watcherId !== lead.id)
      ctx.push({
        lead: watcherId,
        worker: w.id,
        name: w.name,
        kind: question ? 'question' : 'report',
        text,
        ...(options.length ? { options: [...options] } : {}),
        ...(sha ? { pushedSha: sha } : {}),
        ...(prUrl ? { prUrl } : {}),
        ...(images ? { images: images.map((i) => ({ ...i })) } : {}),
        ...(progress ? { progress: true as const } : {}),
        watched: true,
        result: cloneWorkerResult(result),
      });
  if (!question) ctx.reported.add(w.id);
  ctx.spoke.add(w.id);
  const verdict = packet ? await gateEvent(ctx, event, packet) : undefined;
  ctx.opts.toast(`${question ? `❓ ${w.name} asked ${lead.name}` : progress ? `⏳ ${w.name} reported progress to ${lead.name}` : `📨 ${w.name} reported to ${lead.name}`}: “${clip(text, 90)}”`, 'info', w.id, [lead]);
  return ok({ lead: lead.name, ...provenance, ...(progress ? { progress: true } : {}), result: cloneWorkerResult(result), ...(verdict && verdict.source !== 'bypass' ? { traffic: verdict.traffic } : {}) });
}
