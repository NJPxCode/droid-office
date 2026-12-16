import type { RunState } from '../../../shared/pipelines';
import { strokeSvg } from './dom';

export const jiraLogo = () =>
  strokeSvg('<path fill="currentColor" stroke="none" d="M9 1h12a2 2 0 0 1 2 2v12a6 6 0 0 1-6-6V7h-2a6 6 0 0 1-6-6ZM5 9h8a2 2 0 0 1 2 2v8a5 5 0 0 1-5-5 5 5 0 0 1-5-5ZM1 16h5a2 2 0 0 1 2 2v5a4 4 0 0 1-4-4 4 4 0 0 1-3-3Z"/>', { size: 15 });

export function forgeLogo(gitlab: boolean) {
  const path = gitlab
    ? 'M23.6 9.6 20.3 1a.8.8 0 0 0-1.5 0l-2.3 7H7.6L5.2 1a.8.8 0 0 0-1.5 0L.4 9.6a6.1 6.1 0 0 0 2.1 7l9.5 7 9.5-7a6.1 6.1 0 0 0 2.1-7ZM12 20 3.5 11.5 8 14l4 6 4-6 4.5-2.5Z'
    : 'M12 .3a12 12 0 0 0-3.8 23.4c.6.1.82-.26.82-.58v-2.24c-3.34.73-4.04-1.42-4.04-1.42-.55-1.39-1.34-1.76-1.34-1.76-1.09-.74.08-.73.08-.73 1.21.09 1.84 1.24 1.84 1.24 1.07 1.84 2.81 1.31 3.5 1 .11-.78.42-1.31.76-1.61-2.66-.3-5.46-1.33-5.46-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18a4.64 4.64 0 0 1 1.24 3.22c0 4.61-2.81 5.62-5.48 5.92.43.37.81 1.1.81 2.22v3.31c0 .32.22.69.83.57A12 12 0 0 0 12 .3Z';
  return strokeSvg(`<path fill="currentColor" stroke="none" d="${path}"/>`, { size: 15 });
}

const paths: Record<RunState, string> = {
  success: '<circle cx="12" cy="12" r="10" fill="currentColor"/><path stroke="var(--bg)" stroke-width="2.6" d="m7 12 3.3 3.3L17 8.7"/>',
  failure: '<circle cx="12" cy="12" r="10" fill="currentColor"/><path stroke="var(--bg)" stroke-width="2.6" d="m8.5 8.5 7 7m0-7-7 7"/>',
  pending: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  running: '<circle cx="12" cy="12" r="10"/><path d="M12 6a6 6 0 0 1 0 12Z" fill="currentColor"/>',
  cancelled: '<circle cx="12" cy="12" r="10"/><path d="m5 5 14 14"/>',
  skipped: '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/>',
};
export const runIcon = (state: RunState, size = 16) => strokeSvg(paths[state], { size, className: `run-icon ${state}`, strokeWidth: 2 });
