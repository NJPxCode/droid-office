import type { WorkerInfo } from '../../../shared/protocol';
import { STATUS_MARK_WORD, type StatusMark, statusMark } from '../../../shared/status';
import { svgEl } from './dom';
function markShapes(mark: StatusMark): SVGElement[] {
  if (mark === 'working') return [3.1, 10, 16.9].map((x) => svgEl('rect', { x, y: 2, width: 4, height: 19, rx: 2 }));
  if (mark === 'starting') return [svgEl('path', { d: 'M12 3.4a8.6 8.6 0 1 1-8.6 8.6' })];
  if (mark === 'ready') return [svgEl('path', { d: 'm3.4 6.2 6.2 5.8-6.2 5.8' }), svgEl('path', { class: 'caret', d: 'M13 18.2h7.6' })];
  if (mark === 'needs_you' || mark === 'blocked') return [svgEl('g', {}, svgEl('path', { d: 'M12 3.8v10', 'stroke-width': 3.3 }), svgEl('circle', { cx: 12, cy: 19.7, r: 2 }))];
  return mark === 'done' || mark === 'done_new' ? [svgEl('path', { d: 'm3.4 12.5 6 6 11.2-12', pathLength: 1 })] : [svgEl('path', { d: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z', 'stroke-width': 2 })];
}
export function statusIcon(mark: StatusMark, size = 14): SVGSVGElement {
  const word = STATUS_MARK_WORD[mark];
  const title = svgEl('title');
  return (title.textContent = word), svgEl('svg', { class: 'dash-status', 'data-mark': mark, viewBox: '0 0 24 24', width: size, height: size, role: 'img', 'aria-label': word }, title, ...markShapes(mark));
}
export const workerStatusIcon = (w: Pick<WorkerInfo, 'status' | 'acked'>, size?: number, blocked = false): SVGSVGElement => statusIcon(statusMark(w.status, w.acked, blocked), size);
