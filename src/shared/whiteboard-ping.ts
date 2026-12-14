import { wantsCsiEnter } from './csi-enter.js';
import type { WorkerInfo } from './protocol.js';
import type { Author, Card } from './whiteboard.js';
export type PingHow = 'type' | 'resume' | 'queue';
export type PingEligibility = { ok: true; how: PingHow } | { ok: false; reason: string; busy?: true };
export function pingEligibility(w: WorkerInfo): PingEligibility {
  if (w.kind === 'cloud') return { ok: false, reason: `${w.name} runs on a Factory computer, which can't reach this office's Whiteboard yet.` };
  if (w.kind === 'shell') return { ok: false, reason: `${w.name} is a plain shell, not an agent.` };
  if (w.lost) return { ok: false, reason: `${w.name}'s worktree is gone, so it can't start. Rebuild it first.` };
  if (w.status === 'idle' || w.status === 'done') return { ok: true, how: 'type' };
  if (w.status === 'exited' || w.status === 'offline') return { ok: true, how: 'resume' };
  if (w.status === 'working') return wantsCsiEnter(w.kind) ? { ok: true, how: 'queue' } : { ok: false, busy: true, reason: `${w.name} is busy and can't queue a message. Ping it when it's free.` };
  return w.status === 'starting' ? { ok: false, reason: `${w.name} is still starting.` } : { ok: false, reason: `${w.name} is waiting on an answer in its terminal. Answer it there first.` };
}
export type ButtonTarget = { ok: true; id: string; name: string } | { ok: false; reason: string };
export const buttonAuthor = (card: Pick<Card, 'stamps' | 'link'>): Author | undefined => (card.link ? card.link.author : card.stamps.content?.author);
export function buttonTarget(card: Pick<Card, 'stamps' | 'link'>, workers: Iterable<WorkerInfo>): ButtonTarget {
  const by = buttonAuthor(card);
  if (by?.kind !== 'worker') return { ok: false, reason: 'You made this page, so its buttons have no worker to tell.' };
  let w: WorkerInfo | undefined;
  for (const x of workers) if (x.id === by.id) w = x;
  if (!w) return { ok: false, reason: `${by.name} is no longer on this floor.` };
  if (w.kind !== 'agent') return { ok: false, reason: `${w.name} can't take messages from the Whiteboard.` };
  return w.lost ? { ok: false, reason: `${w.name}'s worktree is gone. Rebuild it first.` } : { ok: true, id: w.id, name: w.name };
}
export type ButtonDelivery = 'tell' | 'resume' | 'hold';
export const buttonDelivery = (w: WorkerInfo): ButtonDelivery => (w.remote ? 'tell' : w.status === 'exited' || w.status === 'offline' ? 'resume' : w.status === 'starting' || w.status === 'needs_input' ? 'hold' : 'tell');
