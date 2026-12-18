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

export type PendingExecute = { pid: number; toolUseId: string; startTime: number };

// After handoff the TUI owns the session. Only Execute entries marked as owing a
// wake count; Droid marks a fireAndForget Execute this way too, including a server
// that never exits, until the process ends or the entry ages out.
export function pendingExecutes(session: string, now: number, file = LEDGER): PendingExecute[] {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return [];
    const rows = JSON.parse(readFileSync(file, 'utf8'))?.processes;
    if (!Array.isArray(rows)) return [];
    return rows
      .filter(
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
      .map((p) => ({ pid: p.pid as number, toolUseId: p.toolUseId as string, startTime: p.startTime as number }));
  } catch {
    return [];
  }
}
