import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { WorkerInfo, WorkerRepo } from '../../shared/protocol.js';
import { WORKTREES_DIR, type Worktrees, type WorktreeRef } from '../worktrees.js';
import { DESK_BY_ID, type DeskDef } from '../../shared/layout.js';
import { forkRefusal, nearestForkSeat } from '../../shared/worker-fork.js';
import { readDroidScreen } from '../droid-screen.js';
import type { Capacity } from '../machine.js';
import { pickUniqueForkName } from '../floor-watch.js';
import { newWorker, screenRows, type Worker } from './state.js';
import type { WorkerHolds } from './contracts.js';
import { clearWorkspace } from './workspace.js';
type WorkerForkDependencies = {
  readonly capacity: Capacity | undefined;
  readonly closing: () => boolean;
  readonly dir: string;
  readonly holds: () => WorkerHolds | undefined;
  readonly launch: (w: Worker, prompt: string | undefined, resumeSessionId: string | undefined) => void;
  readonly modelGate: (model: string | undefined) => string | undefined;
  readonly persist: (onShutdown?: boolean) => void;
  readonly pickSeat: (choose: (taken: (id: string) => boolean) => DeskDef | undefined) => DeskDef | undefined;
  readonly plain: boolean;
  readonly planSetup: (id: string, wt: { path: string; branch: string; base: string; from?: string | undefined; made?: string | undefined }, others: WorkerRepo[] | undefined, source?: WorkerInfo | undefined) => string | undefined;
  readonly selectingBranch: () => boolean;
  readonly trees: Worktrees;
  readonly treesOf: (info: WorkerInfo, landed?: string | undefined, landedRepos?: Record<string, string | undefined> | undefined) => { name: string; dir: string; trees: Worktrees; ref: WorktreeRef; landed?: string | undefined }[];
  readonly workers: Map<string, Worker>;
  readonly writeBrief: (primary: { path: string; branch: string; from?: string | undefined }, others: { name: string; project: string; from?: string | undefined }[]) => void;
};
export function createWorkerFork(ctx: WorkerForkDependencies) {
  async function fork(id: string, by: string, prompt?: string): Promise<WorkerInfo | string> {
    if (ctx.closing() || ctx.selectingBranch()) return 'Wait for the office to finish restarting or switching branches';
    const source = ctx.workers.get(id);
    if (!source) return 'No such worker';
    const modelError = ctx.modelGate(source.info.activeModel ?? source.info.model);
    if (modelError) return modelError;
    const why = forkRefusal(source.info);
    if (why) return why;
    const screen = source.term && readDroidScreen(screenRows(source.term));
    if (screen === 'busy' || screen === 'asking') return 'Wait until its turn ends before forking';
    if (source.launchPrompt || source.settingUp) return 'Wait for its first prompt and worktree setup to finish';
    const full = ctx.capacity?.full();
    if (full) return full;
    const sourceDesk = DESK_BY_ID.get(source.info.deskId);
    if (!sourceDesk) return 'The source desk is no longer on this floor';
    const seat = ctx.pickSeat((desk) => nearestForkSeat(sourceDesk, desk));
    if (!seat) return 'Every desk and bean bag on this floor is taken';
    const sameFloorNames = [...ctx.workers.values()].map((w) => w.info.name).concat([...(ctx.holds()?.names() ?? [])]);
    const name = pickUniqueForkName(source.info.name, sameFloorNames, ctx.holds()?.liveNamesElsewhere?.() ?? [], ctx.holds()?.allNamesElsewhere?.() ?? []);
    const twinId = randomBytes(6).toString('hex');
    const slug = `fork-${twinId}`;
    const many = !!source.info.repos?.length;
    const originals = ctx.plain ? [] : source.info.worktree ? ctx.treesOf(source.info) : [{ name: path.basename(ctx.dir), dir: ctx.dir, trees: ctx.trees, ref: undefined }];
    const made: { trees: Worktrees; ref: WorktreeRef }[] = [];
    let primary: WorkerInfo['worktree'];
    const others: WorkerRepo[] = [];
    try {
      for (const [i, original] of originals.entries()) {
        const cwd = original.ref?.path ? path.resolve(original.dir, original.ref.path) : original.dir;
        const wt = original.trees.fork(slug, cwd, many ? original.name : undefined, ctx.dir);
        if (typeof wt === 'string') throw new Error(wt);
        made.push({ trees: original.trees, ref: { ...wt, path: path.relative(original.dir, path.join(ctx.dir, wt.path)) } });
        if (i === 0) primary = { ...wt, from: source.info.worktree?.from ?? wt.from };
        else others.push({ ...source.info.repos![i - 1], ...wt, from: source.info.repos![i - 1].from ?? wt.from, pr: undefined });
      }
      if (many)
        ctx.writeBrief(
          primary!,
          others.map((r) => ({ name: r.name, project: r.repo ?? r.name, from: r.from })),
        );
    } catch (err) {
      const errors: string[] = [];
      for (const m of made.reverse()) {
        const result = await m.trees.sendHome(m.ref, 'all');
        if (result.error) errors.push(result.error);
      }
      if (many) clearWorkspace(path.join(ctx.dir, WORKTREES_DIR, slug));
      return `${(err as Error).message}${errors.length ? `; incomplete fork cleanup failed: ${errors.join('; ')}` : ''}`;
    }
    const text = prompt?.trim() || undefined;
    const info: WorkerInfo = {
      id: twinId,
      kind: 'agent',
      model: source.info.activeModel ?? source.info.model,
      effort: source.info.activeModel ? source.info.activeEffort : source.info.effort,
      deskId: seat.id,
      name,
      color: source.info.color,
      status: 'starting',
      acked: true,
      createdBy: by,
      createdAt: Date.now(),
      prompt: text ?? source.info.prompt,
      task: source.info.task ? { ...source.info.task } : undefined,
      worktree: primary,
      repos: many ? others : undefined,
      forkedFrom: { workerId: id, name: source.info.name, sessionId: source.info.sessionId! },
      cols: source.info.cols,
      rows: source.info.rows,
      open: false,
    };
    const w = newWorker(info);
    w.pendingFork = { sessionId: source.info.sessionId!, prompt: text };
    if (primary) void ((w.worktreeOwnership = Object.fromEntries(ctx.treesOf(info).map((t) => [t.dir, t.trees.ownership(t.ref.branch)]))), (w.setupPlan = ctx.planSetup(twinId, primary, info.repos, source.info)));
    return ctx.workers.set(twinId, w), ctx.persist(), ctx.launch(w, text, undefined), info;
  }
  return { fork };
}
