import type { GhPull, WorkerInfo, WorkerStatus } from './protocol.js';
export const isAsleep = (status: WorkerStatus): boolean => status === 'exited' || status === 'offline';
export const isBusy = (status: WorkerStatus): boolean => status === 'starting' || status === 'working' || status === 'needs_input';
export const needsOwnerInput = (w: Pick<WorkerInfo, 'status' | 'lead'>): boolean => w.status === 'needs_input';
export const needsOwnerAttention = (w: Pick<WorkerInfo, 'status' | 'lead' | 'acked'>): boolean => needsOwnerInput(w) || (!w.lead && w.status === 'done' && !w.acked);
export type StatusMark = 'working' | 'starting' | 'ready' | 'needs_you' | 'blocked' | 'done' | 'done_new' | 'asleep';
export function statusMark(status: WorkerStatus, acked = true, blocked = false): StatusMark {
  if (blocked) return 'blocked';
  return status === 'idle' ? 'ready' : status === 'needs_input' ? 'needs_you' : status === 'done' ? (acked ? 'done' : 'done_new') : status === 'exited' || status === 'offline' ? 'asleep' : status;
}
export const STATUS_MARK_WORD: Record<StatusMark, string> = { working: 'Working', starting: 'Starting', ready: 'Ready', needs_you: 'Needs you', blocked: 'Blocked', done: 'Done', done_new: 'Done · new', asleep: 'Asleep' };
export const alertDetail = (w: WorkerInfo): string | undefined => (w.status === 'needs_input' ? (w.activity ?? w.task?.summary) : (w.task?.summary ?? w.prompt));
export const workerActivity = (w: WorkerInfo): string | undefined =>
  w.lost ? 'Worktree missing' : w.cloud?.error ? w.cloud.error : w.status === 'needs_input' || !w.task?.generated ? (w.activity ?? w.task?.summary) : (w.task.summary ?? w.activity);
export type WorkerPr = { state: 'open' | 'merged'; number: number };
export function workerPr(w: WorkerInfo, pulls: GhPull[]): WorkerPr | undefined {
  const seen = pulls.filter((p) => w.pr?.number === p.number || (w.worktree && w.worktree.branch === p.headRefName)).map((p) => ({ number: p.number, state: p.state }));
  if (w.pr && !seen.some((p) => p.number === w.pr?.number)) seen.push({ number: w.pr.number, state: 'OPEN' });
  const open = seen.find((p) => p.state === 'OPEN' || p.state === 'DRAFT');
  if (open) return { state: 'open', number: open.number };
  const merged = seen.find((p) => p.state === 'MERGED');
  return merged && { state: 'merged', number: merged.number };
}
