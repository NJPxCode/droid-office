import type { WorkerStatus } from '../shared/protocol.js';
export type DroidScreen = 'busy' | 'asking' | 'idle';
export const SCREEN_SETTLE_MS = 4000;
const LIVE_ROWS = 8;
const ABOVE_BOX_ROWS = 8;
const ASKING = /inspect approval details|ESC stop (?:agent|droid)/i;
const BUSY = /Press ESC to stop|^\s*[\u2800-\u28ff]\s+.+\(Please wait\)\s*$/i;
const AT_REST = /\? for help/;
const BOX_TOP = /^\s*╭─+(?: [^─]+ ─+)?╮\s*$/;
const BOX_BOTTOM = /^\s*╰─+╯\s*$/;
const BOX_ROW = /^\s*│.*│\s*$/;
export function readDroidScreen(rows: readonly string[]): DroidScreen | undefined {
  const nonempty = rows.filter((r) => r.trim());
  let footerRow = nonempty.length - 1;
  while (footerRow >= 0 && !AT_REST.test(nonempty[footerRow])) footerRow--;
  let bottom = footerRow - 1;
  while (bottom >= 0 && footerRow - bottom <= 3 && !BOX_BOTTOM.test(nonempty[bottom])) bottom--;
  const hasBottom = bottom >= 0 && BOX_BOTTOM.test(nonempty[bottom]);
  let top = bottom - 1;
  if (hasBottom) while (top >= 0 && BOX_ROW.test(nonempty[top])) top--;
  const hasBox = hasBottom && footerRow >= nonempty.length - LIVE_ROWS && BOX_TOP.test(nonempty[top] ?? '');
  const live = hasBox ? [...nonempty.slice(Math.max(0, top - ABOVE_BOX_ROWS), top), ...nonempty.slice(footerRow)] : nonempty.slice(-LIVE_ROWS);
  const last = (re: RegExp) => {
    for (let i = live.length - 1; i >= 0; i--) if (re.test(live[i])) return i;
    return -1;
  };
  const footer = last(AT_REST);
  return last(ASKING) > footer ? 'asking' : last(BUSY) >= 0 ? 'busy' : footer >= 0 ? 'idle' : undefined;
}
export function screenStatus(status: WorkerStatus, screen: DroidScreen, quiet: boolean): WorkerStatus | undefined {
  if (screen === 'asking') return status === 'working' || status === 'done' || status === 'idle' ? 'needs_input' : undefined;
  return screen === 'busy' ? (!quiet && (status === 'needs_input' || status === 'done' || status === 'idle') ? 'working' : undefined) : quiet && (status === 'working' || status === 'needs_input') ? 'done' : undefined;
}
