import type { ClientMsg, WorkerInfo } from '../shared/protocol';
import { isAsleep, isBusy } from '../shared/status';
export const WAND_SHIP_REACH = 2.5;
export const WAND_SHIP_COOLDOWN = 3000;
export type WandAim = { workerId: string | null; distance: number };
export const wandWorker = (aim: WandAim | null, reach = Infinity): string | null => (aim && aim.distance <= reach ? aim.workerId : null);
export function wandShipRequest(worker: WorkerInfo | undefined, prompt: string): Extract<ClientMsg, { t: 'worker.prompt' }> | string {
  if (!worker) return 'That worker has gone home';
  if (worker.kind === 'shell') return 'Ship it needs an office agent';
  if (worker.lost) return `Restore ${worker.name}'s worktree before asking it to ship`;
  if (isAsleep(worker.status) || worker.status === 'starting' || worker.cloud?.error) return `${worker.name} is not ready for a shipping prompt`;
  return !prompt.trim() ? 'The Ship it prompt is empty' : { t: 'worker.prompt', workerId: worker.id, prompt, ...(!worker.cloud && isBusy(worker.status) ? { queue: true } : {}) };
}
