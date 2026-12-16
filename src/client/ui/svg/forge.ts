import type { RunState } from '../../../shared/pipelines';
import { strokeSvg } from './dom';

const paths: Record<RunState, string> = {
  success: '<circle cx="12" cy="12" r="10" fill="currentColor"/><path stroke="var(--bg)" stroke-width="2.6" d="m7 12 3.3 3.3L17 8.7"/>',
  failure: '<circle cx="12" cy="12" r="10" fill="currentColor"/><path stroke="var(--bg)" stroke-width="2.6" d="m8.5 8.5 7 7m0-7-7 7"/>',
  pending: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  running: '<circle cx="12" cy="12" r="10"/><path d="M12 6a6 6 0 0 1 0 12Z" fill="currentColor"/>',
  cancelled: '<circle cx="12" cy="12" r="10"/><path d="m5 5 14 14"/>',
  skipped: '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/>',
};
export const runIcon = (state: RunState, size = 16) => strokeSvg(paths[state], { size, className: `run-icon ${state}`, strokeWidth: 2 });
