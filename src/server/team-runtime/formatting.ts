import path from 'node:path';
import { DESK_BY_ID } from '../../shared/layout.js';
import { failureReason, markFailure } from '../office-mcp/failure.js';
import type { WorkerInfo } from '../../shared/protocol.js';
import type { BlockingToolState, WorkerQueueState } from '../worker-queue.js';
import type { WorkerInspection } from '../worker-status.js';
import { cloneWorkerResult, settled, str } from './results.js';
import { NEWS, PROGRESS_NEWS, WEIGHT, type SubagentRecord, type TeamBoardMember, type TeamDelivery, type TeamEvent, type TeamMember, type TeamNote, type TeamReply } from './types.js';
export { str };
export const ok = (body: Record<string, unknown>): TeamReply => ({ status: 200, body });
export const no = (status: number, error: string, reason?: 'starting' | 'needs_input'): TeamReply => ({ status, body: markFailure({ error }, reason) });
export const clip = (s: string, n: number) => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
};
export const noteAreas = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .filter((a): a is string => typeof a === 'string')
        .map((a) => str(a, 200).trim())
        .filter(Boolean)
        .slice(0, 20)
    : [];
export function teamDeliveryReply(results: TeamDelivery[]): TeamReply {
  const sent = results.some((r) => r.delivery);
  const errors = results.map((r) => `${r.name ?? r.id}${r.floor ? ` (${r.floor})` : ''}: ${r.error}`).join('\n');
  if (sent) return ok({ results });
  const reason = results.length ? failureReason(results[0]) : undefined;
  const body = { results, error: `No messages delivered: every recipient failed.\n${errors}` };
  if (reason && results.every((r) => failureReason(r) === reason)) markFailure(body, reason);
  return { status: 409, body };
}
export const teamBoardText = (members: TeamBoardMember[]): string =>
  members
    .map((w) =>
      [
        `${w.name} (${w.id}): ${w.state}${w.task ? `, ${w.task}` : ''}${w.branch ? `, branch ${w.branch}` : ''}.`,
        ...(w.areas.length ? [`Areas: ${w.areas.join(', ')}.`] : []),
        ...(w.activity ? [`Doing: ${w.activity}.`] : []),
        ...(w.note ? [`Note: ${w.note.text}`] : []),
        ...(w.report ? [`Latest ${w.report.kind}${w.result ? ` (${w.result.status})` : ''}: ${w.report.summary}`] : []),
      ].join(' '),
    )
    .join('\n');
export function newsWords(news: TeamEvent[]): string {
  const latest = new Map<string, TeamEvent>();
  for (const e of news) {
    const had = latest.get(e.worker);
    if (!had || WEIGHT[e.kind] >= WEIGHT[had.kind]) latest.set(e.worker, e);
  }
  return [...latest.values()].map((e) => `${e.name} ${e.progress ? PROGRESS_NEWS : e.watched && e.kind === 'done' ? 'finished its turn' : NEWS[e.kind]}.`).join(' ');
}
export const formatBoardMember = (w: TeamMember, note: TeamNote | undefined): TeamBoardMember => ({
  id: w.id,
  name: w.name,
  status: w.status,
  state: w.state,
  ...(w.task ? { task: w.task } : {}),
  ...(w.activity ? { activity: clip(w.activity, 200) } : {}),
  ...(w.worktree ? { branch: w.worktree.branch } : {}),
  areas: [...(note?.areas ?? [])],
  ...(note?.text ? { note: { text: note.text, at: note.at } } : {}),
  ...(w.report ? { report: { summary: clip(w.report.result?.summary ?? w.report.text, 300), kind: w.report.question ? 'question' : w.report.progress ? 'progress' : 'report', at: w.report.at } } : {}),
  ...(w.report?.result ? { result: { status: w.report.result.status, summary: clip(w.report.result.summary, 300) } } : {}),
});
export function formatSiblingSnapshot(siblings: TeamBoardMember[]): string | undefined {
  if (!siblings.length) return undefined;
  const lines = siblings.map((w) =>
    teamBoardText([
      {
        ...w,
        task: w.task ? clip(w.task, 80) : undefined,
        activity: w.activity ? clip(w.activity, 120) : undefined,
        areas: w.areas.length ? [clip(w.areas.join(', '), 180)] : [],
        note: w.note ? { ...w.note, text: clip(w.note.text, 180) } : undefined,
        report: w.report ? { ...w.report, summary: clip(w.report.summary, 180) } : undefined,
      },
    ]),
  );
  const text = lines.join('\n');
  return `## Siblings at hire time\n${text.length > 2400 ? `${text.slice(0, 2399)}…` : text}`;
}
export const formatStatusEvent = (e: TeamEvent) => ({
  seq: e.seq,
  kind: e.kind,
  worker: e.worker,
  name: e.name,
  at: e.at,
  ...(e.text ? { text: e.text } : {}),
  ...(e.options ? { options: e.options } : {}),
  ...(e.pushedSha ? { pushedSha: e.pushedSha } : {}),
  ...(e.prUrl ? { prUrl: e.prUrl } : {}),
  ...(e.progress ? { progress: true as const } : {}),
  ...(e.watched ? { watched: true as const } : {}),
  ...(e.result ? { result: cloneWorkerResult(e.result) } : {}),
});
function formatReportSummary(last: TeamEvent | undefined): TeamMember['report'] | undefined {
  if (!last?.text) return undefined;
  return {
    text: last.text,
    question: last.kind === 'question',
    at: last.at,
    seq: last.seq,
    ...(last.pushedSha ? { pushedSha: last.pushedSha } : {}),
    ...(last.prUrl ? { prUrl: last.prUrl } : {}),
    ...(last.progress ? { progress: true as const } : {}),
    ...(last.images?.length ? { images: last.images.map((img) => ({ ...img })) } : {}),
    ...(last.result ? { result: cloneWorkerResult(last.result) } : {}),
  };
}
export function formatLiveMember(input: {
  worker: WorkerInfo;
  dir: string;
  watched: boolean;
  note: TeamNote | undefined;
  last: TeamEvent | undefined;
  open: TeamEvent | undefined;
  awaitingJob: boolean;
  inspection: WorkerInspection;
  loc: { cwd?: string; branch?: string; sharedCheckout?: boolean };
  warnings?: readonly string[];
  idleSince?: number;
  now: () => number;
  queue?: WorkerQueueState;
  blocking?: BlockingToolState;
}): TeamMember {
  const { worker: w, dir, watched, note, last, open, awaitingJob, inspection, loc, warnings, idleSince, now, queue, blocking } = input;
  const model = w.activeModel ?? w.model;
  const effort = w.activeEffort ?? w.effort;
  const asking = w.status === 'needs_input' && w.ask?.kind === 'question';
  const report = formatReportSummary(last);
  return {
    id: w.id,
    name: w.name,
    status: w.status,
    state: open || asking ? 'blocked_on_question' : w.status,
    desk: DESK_BY_ID.get(w.deskId)?.label ?? w.deskId,
    ...(watched ? { watched: true as const } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(w.worktree ? { worktree: { path: path.join(dir, w.worktree.path), branch: w.worktree.branch, from: w.worktree.from ?? w.worktree.base?.slice(0, 7) } } : {}),
    ...(loc.cwd ? { cwd: loc.cwd } : {}),
    ...(loc.branch ? { branch: loc.branch } : {}),
    ...(loc.sharedCheckout ? { sharedCheckout: true as const } : {}),
    ...(warnings?.length ? { warnings: [...warnings] } : {}),
    ...(w.activity ? { activity: w.activity } : {}),
    ...(w.task ? { task: w.task.name } : {}),
    ...(inspection.taskLabel ? { taskLabel: inspection.taskLabel } : {}),
    ...(inspection.plan ? { plan: inspection.plan } : {}),
    ...(inspection.currentTool ? { currentTool: inspection.currentTool } : {}),
    ...(inspection.lastTool ? { lastTool: inspection.lastTool } : {}),
    ...(inspection.lastActivityAt ? { lastActivityAt: inspection.lastActivityAt, silentForMs: inspection.silentForMs } : {}),
    ...(inspection.queued ? { queued: inspection.queued } : {}),
    ...(inspection.retryingModel ? { retryingModel: inspection.retryingModel } : {}),
    ...(inspection.modelError ? { modelError: inspection.modelError } : {}),
    ...(inspection.modelStatus ? { modelStatus: inspection.modelStatus } : {}),
    ...(note?.areas.length ? { areas: [...note.areas] } : {}),
    ...(note?.text ? { note: { text: note.text, at: note.at } } : {}),
    ...(w.pr ? { pr: w.pr } : {}),
    ...(inspection.pr ? { prStatus: inspection.pr } : {}),
    ...(inspection.ci ? { ci: inspection.ci } : {}),
    ...(inspection.releaseRun ? { releaseRun: inspection.releaseRun } : {}),
    settled: settled(w),
    ...(report ? { report } : {}),
    ...(open ? { openQuestion: open.seq } : {}),
    ...(awaitingJob ? { awaitingJob: true as const } : {}),
    ...((w.status === 'idle' || w.status === 'done') && idleSince !== undefined ? { idleSince, idleForMs: Math.max(0, now() - idleSince) } : {}),
    ...(queue?.count ? { queuedMessages: queue } : {}),
    ...(blocking ? { blockingTool: blocking } : {}),
  };
}
export function formatFormerMember(rec: SubagentRecord, dir: string, last: TeamEvent | undefined): TeamMember {
  const report = formatReportSummary(last);
  return {
    id: rec.id,
    name: rec.name,
    status: 'exited',
    state: 'exited',
    desk: rec.deskId ? (DESK_BY_ID.get(rec.deskId)?.label ?? rec.deskId) : 'sent home',
    ...(rec.model ? { model: rec.model } : {}),
    ...(rec.effort ? { effort: rec.effort } : {}),
    ...(rec.worktree ? { worktree: { path: path.resolve(dir, rec.worktree.path), branch: rec.worktree.branch, ...((rec.worktree.from ?? rec.worktree.base) ? { from: rec.worktree.from ?? rec.worktree.base?.slice(0, 7) } : {}) } } : {}),
    ...(rec.task ? { task: rec.task } : {}),
    ...(rec.pr ? { pr: rec.pr } : {}),
    settled: true,
    ...(report ? { report } : {}),
  };
}
