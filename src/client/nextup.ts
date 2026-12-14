import type { WorkerInfo } from '../shared/protocol';
import { waitingOnSomeone } from './notify';
type Waiting = WorkerInfo & { status: 'needs_input' | 'done' };
const since = (w: WorkerInfo): number => w.waitingSince ?? w.createdAt;
export const waitingInOrder = (workers: Iterable<WorkerInfo>): Waiting[] => [...workers].filter(waitingOnSomeone).sort((a, b) => since(a) - since(b) || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
export function waitingLabel(waiting: readonly WorkerInfo[]): string {
  const needs = waiting.filter((w) => w.status === 'needs_input').length;
  const done = waiting.length - needs;
  return [needs && `🙋 ${needs} waiting`, done && `✅ ${done} done`].filter(Boolean).join(' · ');
}
export class NextUp {
  private visited = new Map<string, number>();
  next(workers: Iterable<WorkerInfo>, here?: string): Waiting | undefined {
    const waiting = waitingInOrder(workers);
    for (const [id, at] of this.visited) if (!waiting.some((w) => w.id === id && since(w) === at)) this.visited.delete(id);
    const others = waiting.filter((w) => w.id !== here);
    let pick = others.find((w) => !this.visited.has(w.id));
    if (!pick) void (this.visited.clear(), (pick = others[0] ?? waiting[0]));
    if (pick) this.visited.set(pick.id, since(pick));
    return pick;
  }
}
