import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { DESK_BY_ID, type DeskDef } from '../shared/layout.js';
import type { WorkerInfo } from '../shared/protocol.js';
import { isAsleep } from '../shared/status.js';
import { workspaceOf } from './worktrees.js';
export type FloorTreeContext = { id: string; name: string; dir?: string; branch?: string; baseBranch?: string; plain?: boolean };
export type RosterTreeWarning = { kind: 'shared_tree' | 'on_main_branch'; floor: string; floorName: string; cwd?: string; branch?: string; workers: { id: string; name: string }[]; message: string };
export type OtherFloorWorker = {
  id: string;
  name: string;
  floor: string;
  floorName?: string;
  desk: string;
  kind: WorkerInfo['kind'];
  status: WorkerInfo['status'];
  task?: string;
  doing?: string;
  cwd?: string;
  branch?: string;
  sharedCheckout?: true;
  pr?: { number: number; url: string };
  lead?: { id: string; name: string };
  warnings?: string[];
};
function canonicalTreeKey(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}
export function readHeadBranch(dir: string): { found: true; branch?: string } | { found: false } {
  try {
    const dotGit = path.join(dir, '.git');
    let gitDir = dotGit;
    if (statSync(dotGit).isFile()) {
      const pointer = readFileSync(dotGit, 'utf8').trim();
      const match = /^gitdir:\s*(.+)$/.exec(pointer);
      if (!match) return { found: false };
      gitDir = path.resolve(dir, match[1]);
    }
    const head = readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    return { found: true, ...(ref?.[1] ? { branch: ref[1] } : {}) };
  } catch {
    return { found: false };
  }
}
export function workerLocation(w: WorkerInfo, floor: FloorTreeContext): { cwd?: string; branch?: string; sharedCheckout?: true } {
  if (w.remote) return {};
  if (w.ssh) return w.ssh.cwd ? { cwd: w.ssh.cwd } : {};
  if (w.cloud) return w.cloud.cwd ? { cwd: w.cloud.cwd } : {};
  const rel = workspaceOf(w);
  const cwd = floor.dir ? (rel ? path.resolve(floor.dir, rel) : path.resolve(floor.dir)) : undefined;
  let branch: string | undefined;
  if (w.worktree) {
    const live = cwd ? readHeadBranch(cwd) : { found: false as const };
    branch = live.found ? (live.branch ?? w.worktree.branch) : w.worktree.branch;
  } else if (!floor.plain) {
    const live = floor.dir ? readHeadBranch(floor.dir) : { found: false as const };
    branch = live.found ? live.branch : floor.branch;
  }
  const sharedCheckout = !w.worktree && !floor.plain && w.kind === 'agent' ? (true as const) : undefined;
  return { ...(cwd ? { cwd } : {}), ...(branch ? { branch } : {}), ...(sharedCheckout ? { sharedCheckout } : {}) };
}
const isLiveWriter = (w: WorkerInfo): boolean => w.kind === 'agent' && !w.remote && !w.cloud && !w.ssh && !isAsleep(w.status);
export const isProtectedBaseBranch = (branch: string | undefined, baseBranch?: string): boolean => (!branch ? false : branch === 'main' || branch === 'master' ? true : Boolean(baseBranch && branch === baseBranch));
export function analyzeCheckoutSafety(floors: readonly (FloorTreeContext & { workers: readonly WorkerInfo[] })[]): { perWorker: Map<string, string[]>; warnings: RosterTreeWarning[] } {
  const perWorker = new Map<string, string[]>();
  const warnings: RosterTreeWarning[] = [];
  const addWorkerWarning = (id: string, text: string) => {
    let list = perWorker.get(id);
    if (!list) void ((list = []), perWorker.set(id, list));
    list.push(text);
  };
  type WriterEntry = { w: WorkerInfo; floor: FloorTreeContext; cwd?: string; branch?: string };
  const byTree = new Map<string, WriterEntry[]>();
  const onBase = new Map<string, WriterEntry[]>();
  for (const floor of floors) {
    if (floor.plain) continue;
    for (const w of floor.workers) {
      if (!isLiveWriter(w)) continue;
      const loc = workerLocation(w, floor);
      const entry: WriterEntry = { w, floor, cwd: loc.cwd, branch: loc.branch };
      const treeKey = loc.cwd ? `dir:${canonicalTreeKey(loc.cwd)}` : w.worktree ? `wt:${floor.id}:${w.worktree.path}` : `checkout:${floor.id}`;
      let group = byTree.get(treeKey);
      if (!group) void ((group = []), byTree.set(treeKey, group));
      group.push(entry);
      if (isProtectedBaseBranch(loc.branch, floor.baseBranch)) {
        const baseKey = `${floor.id}:${loc.branch}`;
        let baseGroup = onBase.get(baseKey);
        if (!baseGroup) void ((baseGroup = []), onBase.set(baseKey, baseGroup));
        baseGroup.push(entry);
      }
    }
  }
  for (const entries of byTree.values()) {
    if (entries.length < 2) continue;
    const first = entries[0];
    const shownTree = first.cwd ?? `${first.floor.name} checkout`;
    const noWorktree = entries.every((e) => !e.w.worktree);
    const branches = [...new Set(entries.map((e) => e.branch).filter((b): b is string => !!b))];
    const commonBranch = branches.length === 1 ? branches[0] : undefined;
    warnings.push({
      kind: 'shared_tree',
      floor: first.floor.id,
      floorName: first.floor.name,
      ...(first.cwd ? { cwd: first.cwd } : {}),
      ...(commonBranch ? { branch: commonBranch } : {}),
      workers: entries.map((e) => ({ id: e.w.id, name: e.w.name })),
      message: `${entries.map((e) => `${e.w.name} (${e.w.id})`).join(', ')} share working tree ${shownTree}${noWorktree ? ' without isolated worktrees' : ''}${commonBranch ? ` on ${commonBranch}` : ''}.`,
    });
    for (const entry of entries) {
      const others = entries.filter((o) => o.w.id !== entry.w.id);
      addWorkerWarning(entry.w.id, `Shares working tree ${shownTree}${!entry.w.worktree ? ' (no worktree)' : ''} with ${others.map((o) => `${o.w.name} (${o.w.id})`).join(', ')}`);
    }
  }
  for (const entries of onBase.values()) {
    const first = entries[0];
    const branch = first.branch!;
    const allShared = entries.every((e) => !e.w.worktree);
    warnings.push({
      kind: 'on_main_branch',
      floor: first.floor.id,
      floorName: first.floor.name,
      ...(allShared && first.cwd ? { cwd: first.cwd } : {}),
      branch,
      workers: entries.map((e) => ({ id: e.w.id, name: e.w.name })),
      message: `${entries.map((e) => `${e.w.name} (${e.w.id})`).join(', ')} ${entries.length === 1 ? 'is' : 'are'} on ${branch}${allShared ? ` in shared checkout${first.cwd ? ` (${first.cwd})` : ''} without a worktree` : ''}.`,
    });
    for (const entry of entries)
      addWorkerWarning(entry.w.id, !entry.w.worktree ? `On ${branch} in shared checkout${entry.cwd ? ` (${entry.cwd})` : ''} with no worktree` : `Sitting on base branch ${branch}${entry.cwd ? ` (${entry.cwd})` : ''}`);
  }
  return { perWorker, warnings };
}
export function buildOtherFloorWorkers(floor: FloorTreeContext & { workers: readonly WorkerInfo[] }, callerId: string, inTeamIds: ReadonlySet<string>, leadNames?: ReadonlyMap<string, string>): OtherFloorWorker[] {
  const { perWorker } = analyzeCheckoutSafety([floor]);
  return [...floor.workers]
    .filter((w) => w.id !== callerId && !inTeamIds.has(w.id) && !w.remote)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((w): OtherFloorWorker => {
      const loc = workerLocation(w, floor);
      const warnings = perWorker.get(w.id);
      return {
        id: w.id,
        name: w.name,
        floor: floor.id,
        ...(floor.name ? { floorName: floor.name } : {}),
        desk: DESK_BY_ID.get(w.deskId)?.label ?? w.deskId,
        kind: w.kind,
        status: w.status,
        ...(w.task ? { task: w.task.summary ? `${w.task.name}: ${w.task.summary}` : w.task.name } : w.title ? { task: w.title } : {}),
        ...(w.activity ? { doing: w.activity } : {}),
        ...loc,
        ...(w.pr ? { pr: w.pr } : {}),
        ...(w.lead ? { lead: { id: w.lead, name: leadNames?.get(w.lead) ?? w.lead } } : {}),
        ...(warnings?.length ? { warnings } : {}),
      };
    });
}
export function formatOtherFloorWorkers(workers: readonly OtherFloorWorker[], verbose = true): string[] {
  if (!workers.length) return [];
  const header = 'Other workers on floor (not in your team; call team_watch to follow):';
  if (!verbose)
    return [
      header,
      ...workers.map(
        (w) =>
          `  ${w.name} (${w.id}), ${w.desk}, ${w.status}${w.cwd ? `, ${w.cwd}${w.sharedCheckout ? ' (no worktree)' : ''}` : ''}${w.branch ? `, branch ${w.branch}` : ''}${w.pr ? `, PR ${w.pr.url}` : ''}${w.warnings?.length ? ` [Warning: ${w.warnings.join('; ')}]` : ''}`,
      ),
    ];
  return [
    header,
    ...workers.map((w) =>
      [
        `  ${w.name} (${w.id})${w.floorName ? ` on ${w.floorName}` : ''}${w.lead ? ` [subagent of ${w.lead.name}]` : w.kind === 'shell' ? ' [shell]' : w.kind === 'cloud' ? ' [cloud]' : ''}, ${w.desk}, ${w.status}`,
        ...(w.task ? [`    Task: ${w.task}`] : []),
        ...(w.doing ? [`    Doing: ${w.doing}`] : []),
        ...(w.cwd ? [`    Directory: ${w.cwd}${w.sharedCheckout ? ' (shared checkout, no worktree)' : ''}`] : []),
        ...(w.branch ? [`    Branch: ${w.branch}${w.pr ? `, PR ${w.pr.url}` : ''}`] : w.pr ? [`    PR: ${w.pr.url}`] : []),
        ...(w.warnings?.length ? [`    Warning: ${w.warnings.join('; ')}`] : []),
      ].join('\n'),
    ),
  ];
}
const baseWorkerName = (name: string): string => name.replace(/ 🐚$/, '');
export function pickUniqueWorkerName(pool: readonly string[], sameFloorNames: Iterable<string>, otherLiveNames: Iterable<string> = [], otherAllNames: Iterable<string> = []): string {
  const mustAvoid = new Set<string>();
  for (const name of sameFloorNames) void (mustAvoid.add(name), mustAvoid.add(baseWorkerName(name)));
  for (const name of otherLiveNames) void (mustAvoid.add(name), mustAvoid.add(baseWorkerName(name)));
  const preferAvoid = new Set(mustAvoid);
  for (const name of otherAllNames) void (preferAvoid.add(name), preferAvoid.add(baseWorkerName(name)));
  const completelyFree = pool.find((n) => !preferAvoid.has(n));
  if (completelyFree) return completelyFree;
  const liveFree = pool.find((n) => !mustAvoid.has(n));
  if (liveFree) return liveFree;
  for (let k = 1; ; k++) {
    const candidate = `Worker ${k}`;
    if (!preferAvoid.has(candidate)) return candidate;
  }
}
export function pickUniqueForkName(sourceName: string, sameFloorNames: Iterable<string>, otherLiveNames: Iterable<string> = [], otherAllNames: Iterable<string> = []): string {
  const mustAvoid = new Set([...sameFloorNames, ...otherLiveNames]);
  const preferAvoid = new Set([...mustAvoid, ...otherAllNames]);
  const stem = `${sourceName} ⑂`;
  if (!preferAvoid.has(stem)) return stem;
  for (let n = 2; ; n++) {
    const candidate = `${stem} ${n}`;
    if (!preferAvoid.has(candidate)) return candidate;
  }
}
export function pickUniqueSeat(choose: (taken: (id: string) => boolean) => DeskDef | undefined, occupiedHere: (id: string) => boolean, occupiedLiveElsewhere?: (id: string) => boolean): DeskDef | undefined {
  if (occupiedLiveElsewhere) {
    const unique = choose((id) => occupiedHere(id) || occupiedLiveElsewhere(id));
    if (unique) return unique;
  }
  return choose(occupiedHere);
}
