import { sshWhere } from '../shared/factory-cloud';
import { ORCHESTRATOR_ID } from '../shared/mission-control';
import type { WorkerInfo } from '../shared/protocol';
import { workerActivity } from '../shared/status';
export function workerKind(w: WorkerInfo): string {
  if (w.id === ORCHESTRATOR_ID) return 'Orchestrator · Mission Control';
  return w.remote ? 'External bot · Mission Control' : w.cloud ? 'Droid · Factory' : w.ssh ? `Droid · SSH ${sshWhere(w.ssh)}` : w.kind === 'shell' ? 'Shell' : 'Droid';
}
export function doingLine(w: WorkerInfo): string {
  if (w.task?.generated || w.lost || w.cloud?.error) return workerActivity(w) ?? w.task?.name ?? w.title ?? 'Waiting for a task';
  return (w.status === 'needs_input' ? w.activity : undefined) ?? w.task?.name ?? w.title ?? w.activity ?? (w.kind === 'shell' ? 'Shell' : 'Waiting for a task');
}
