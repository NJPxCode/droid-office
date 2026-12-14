import type { WorkerInfo } from '../shared/protocol.js';
import { needsOwnerAttention } from '../shared/status.js';
export const STATUS_WAITING_MAX = 20;
export type StatusWaiting = { id: string; name: string; status: 'needs_input' | 'done'; floor: string; floorName: string; task?: string; since: number };
export type OfficeStatus = { workers: number; working: number; needsInput: number; done: number; phones: number; browsers: number; floors: number; waiting: StatusWaiting[] };
export type StatusConnection = { device?: string; phone: boolean };
export type StatusFloor = { id: string; name: string; workers: Iterable<Pick<WorkerInfo, 'id' | 'name' | 'kind' | 'status' | 'acked' | 'lead' | 'waitingSince' | 'createdAt'> & { task?: { name: string } }> };
export const waitingStatus = (w: Pick<WorkerInfo, 'kind' | 'status' | 'acked' | 'lead'>): 'needs_input' | 'done' | undefined =>
  w.kind === 'shell' || !needsOwnerAttention(w) ? undefined : w.status === 'needs_input' ? 'needs_input' : w.status === 'done' && !w.acked ? 'done' : undefined;
export function officeStatus(floors: Iterable<StatusFloor>, connections: Iterable<StatusConnection>, missionControl: StatusFloor['workers'] = []): OfficeStatus {
  const out: OfficeStatus = { workers: 0, working: 0, needsInput: 0, done: 0, phones: 0, browsers: 0, floors: 0, waiting: [] };
  const wait = (w: Parameters<typeof waitingStatus>[0] & Pick<WorkerInfo, 'id' | 'name' | 'waitingSince' | 'createdAt'> & { task?: { name: string } }, floor: string, floorName: string) => {
    const waiting = waitingStatus(w);
    if (waiting === 'needs_input') out.needsInput++;
    if (waiting === 'done') out.done++;
    if (!waiting) return;
    const task = w.task?.name.trim();
    out.waiting.push({ id: w.id, name: w.name, status: waiting, floor, floorName, ...(task ? { task } : {}), since: w.waitingSince ?? w.createdAt });
  };
  for (const f of floors) {
    out.floors++;
    for (const w of f.workers) {
      out.workers++;
      if (w.status === 'working') out.working++;
      wait(w, f.id, f.name);
    }
  }
  for (const w of missionControl) wait(w, '', 'Mission Control');
  void (out.waiting.sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || a.since - b.since || a.id.localeCompare(b.id)), (out.waiting.length = Math.min(out.waiting.length, STATUS_WAITING_MAX)));
  const phones = new Set<string>();
  for (const c of connections)
    if (c.phone && c.device) phones.add(c.device);
    else out.browsers++;
  return (out.phones = phones.size), out;
}
