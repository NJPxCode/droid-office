import type { WorkerStatus } from '../../shared/protocol.js';
import { parseUsageLimitScreen } from '../../shared/limit-auto-continue.js';
import { clipText } from './text.js';
import type { WorkerRetryStatus } from './types.js';
const AT_REST = /\? for help/;
const BOX_TOP = /^\s*╭─+╮\s*$/;
const BOX_BOTTOM = /^\s*╰─+╯\s*$/;
const BOX_ROW = /^\s*│.*│\s*$/;
const BUSY_SPINNER = /Press ESC to stop/i;
const RETRY_LINE = /Retrying the model request(?:\s*\(attempt\s*(\d+)(?:\s*(?:\/|of)\s*(\d+))?\))?[^\r\n]*/i;
const MODEL_ERROR_PATTERNS: readonly RegExp[] = [
  /Usage is exhausted for the model request\.?/i,
  /The model provider rate limited (?:the request|my requests)\.?/i,
  /All credentials for model [^\r\n]+? are cooling down[^\r\n]*/i,
  /\bmodel_cooldown\b[^\r\n]*/i,
  /\busage_limit_reached\b[^\r\n]*/i,
  /(?:\b402\b[^\r\n]*(?:exhaust|usage|quota|subscription)|(?:usage|quota|subscription)[^\r\n]*\b402\b)/i,
];
function liveAboveInputBox(rows: readonly string[]): { above: string[]; hasBusySpinner: boolean } {
  const nonempty = rows.filter((r) => r.trim());
  if (!nonempty.length) return { above: [], hasBusySpinner: false };
  let footerRow = nonempty.length - 1;
  while (footerRow >= 0 && !AT_REST.test(nonempty[footerRow])) footerRow--;
  let top = footerRow - 2;
  const hasBottom = footerRow >= 1 && BOX_BOTTOM.test(nonempty[footerRow - 1] ?? '');
  if (hasBottom) while (top >= 0 && BOX_ROW.test(nonempty[top])) top--;
  const hasBox = hasBottom && footerRow >= nonempty.length - 8 && top >= 0 && BOX_TOP.test(nonempty[top] ?? '');
  const above = hasBox ? nonempty.slice(Math.max(0, top - 10), top) : nonempty.slice(-10);
  const tail = hasBox ? [...above, ...nonempty.slice(footerRow)] : above;
  return { above, hasBusySpinner: tail.some((line) => BUSY_SPINNER.test(line)) };
}
export function inspectTerminalRetry(rows: readonly string[] | undefined, status: WorkerStatus, hasCurrentTool = false): WorkerRetryStatus | undefined {
  if (!rows?.length) return undefined;
  const { above, hasBusySpinner } = liveAboveInputBox(rows);
  if (!above.length) return undefined;
  if (status === 'working' && !hasCurrentTool)
    for (let i = above.length - 1; i >= 0; i--) {
      const m = RETRY_LINE.exec(above[i]);
      if (!m) continue;
      if (!hasBusySpinner && i < above.length - 4) continue;
      const attempt = m[1] ? Number(m[1]) : undefined;
      const maxAttempts = m[2] ? Number(m[2]) : undefined;
      const detail = clipText(m[0].replace(/\s*\(Press ESC to stop\)\s*$/i, ''), 140);
      return { retrying: true, ...(attempt !== undefined && Number.isSafeInteger(attempt) ? { attempt } : {}), ...(maxAttempts !== undefined && Number.isSafeInteger(maxAttempts) ? { maxAttempts } : {}), detail };
    }
  if (!hasCurrentTool) {
    const recent = above.slice(-5);
    for (let i = recent.length - 1; i >= 0; i--)
      for (const re of MODEL_ERROR_PATTERNS) {
        const m = re.exec(recent[i]);
        if (m) return { retrying: false, detail: clipText(m[0], 160) };
      }
    const limitHit = parseUsageLimitScreen(rows);
    if (limitHit && (status !== 'working' || limitHit.kind === 'standard_menu')) return { retrying: false, detail: clipText(limitHit.detail, 160) };
  }
  return undefined;
}
