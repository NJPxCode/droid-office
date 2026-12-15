import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const LEDGER = path.join(homedir(), '.factory', 'state', 'background-processes.json');
const MAX_AGE = 2 * 60 * 60_000;

function alive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

// After handoff the TUI owns the session. Only Execute entries marked as owing a
// wake count, not a fireAndForget request, its output text, or a detached server.
export function awaitingExecute(session: string, now: number, file = LEDGER): boolean {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return false;
    const rows = JSON.parse(readFileSync(file, 'utf8'))?.processes;
    return (
      Array.isArray(rows) &&
      rows.some(
        (p) =>
          p?.sessionId === session &&
          p.updateStop === 'owes_completion' &&
          typeof p.toolUseId === 'string' &&
          !!p.toolUseId &&
          typeof p.startTime === 'number' &&
          p.startTime <= now &&
          now - p.startTime < MAX_AGE &&
          alive(p.parentPid) &&
          alive(p.pid),
      )
    );
  } catch {
    return false;
  }
}
