import type { WorkerInfo, WorkerStatus } from '../../shared/protocol';
import { statusIcon, workerStatusIcon } from '../ui/svg/status-icons';
import { h } from '../ui/dom';
export const workerDot = (w: WorkerInfo, plain = false) => statusDot(w.status, w.color, plain);
export function statusDot(status: WorkerStatus, color: string, plain = false) {
  const el = h(plain ? 'span.dash-dot.plain' : 'span.dash-dot', { 'data-status': status, 'aria-hidden': 'true' });
  return el.style.setProperty('--who', color), el;
}
export { statusIcon, workerStatusIcon };
