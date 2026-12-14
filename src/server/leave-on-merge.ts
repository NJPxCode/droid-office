import type { GhPull, LeaveOnMergeState, WorkerInfo } from '../shared/protocol.js';
import { isBusy, workerPr, type WorkerPr } from '../shared/status.js';
import { SavedSwitch } from './saved-switch.js';
export class LeaveOnMerge extends SavedSwitch {
  constructor(dataDir: string, onState: (state: LeaveOnMergeState) => void) {
    super(dataDir, 'leave-on-merge.json', false, onState);
  }
}
export type Landed = { worker: WorkerInfo; pr: number; head?: string; heads?: Record<string, string | undefined>; prs?: string[] };
export function landedWorkers(workers: WorkerInfo[], pulls: GhPull[], pullsOf?: (floor: string) => GhPull[] | undefined): Landed[] {
  const out: Landed[] = [];
  for (const w of workers) {
    if (w.kind !== 'agent') continue;
    if (isBusy(w.status) || w.prOpening || w.open) continue;
    const pr = workerPr(w, pulls);
    if (w.repos?.length) {
      const landed = landedAcross(w, pr, pulls, pullsOf);
      if (landed) out.push(landed);
      continue;
    }
    if (pr?.state !== 'merged') continue;
    out.push({ worker: w, pr: pr.number, head: pulls.find((p) => p.number === pr.number)?.headRefOid });
  }
  return out;
}
function landedAcross(w: WorkerInfo, own: WorkerPr | undefined, pulls: GhPull[], pullsOf?: (floor: string) => GhPull[] | undefined): Landed | undefined {
  if (own?.state === 'open') return undefined;
  const heads: Record<string, string | undefined> = {};
  const prs: string[] = [];
  const numbers: number[] = [];
  if (own) void (prs.push(`${w.worktree ? w.worktree.path.split(/[\\/]/).pop() : 'its own'} #${own.number}`), numbers.push(own.number));
  for (const r of w.repos ?? []) {
    const theirs = (pullsOf?.(r.floor) ?? []).filter((p) => p.number === r.pr?.number || p.headRefName === r.branch);
    if (r.pr && !theirs.some((p) => p.number === r.pr?.number)) return undefined;
    if (theirs.some((p) => p.state === 'OPEN' || p.state === 'DRAFT')) return undefined;
    const merged = theirs.find((p) => p.state === 'MERGED');
    if (!merged) continue;
    void ((heads[r.floor] = merged.headRefOid), prs.push(`${r.name} #${merged.number}`), numbers.push(merged.number));
  }
  return !numbers.length ? undefined : { worker: w, pr: numbers[0], head: own && pulls.find((p) => p.number === own.number)?.headRefOid, heads, prs };
}
