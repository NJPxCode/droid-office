import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { WorkerInfo, WorkerRepo } from '../../shared/protocol.js';
import { WORKTREES_DIR, type Worktrees, type WorktreeRef } from '../worktrees.js';
import { hireSetupStep } from '../worktree-setup.js';
import { DESK_BY_ID, type DeskDef } from '../../shared/layout.js';
import { forkRefusal, nearestForkSeat } from '../../shared/worker-fork.js';
import { readDroidScreen } from '../droid-screen.js';
import type { Capacity } from '../machine.js';
import { pickUniqueForkName } from '../floor-watch.js';
import { newWorker, screenRows, type Worker } from './state.js';
import type { WorkerHolds } from './contracts.js';
import { removeEmptyWorkspace, type createWorkspace } from './workspace.js';
type WorkerForkDependencies = {
  readonly capacity: Capacity | undefined;
  readonly closing: () => boolean;
  readonly dataDir: string;
  readonly dir: string;
  readonly holds: () => WorkerHolds | undefined;
  readonly launch: (w: Worker, prompt: string | undefined, resumeSessionId: string | undefined) => void;
  readonly modelGate: (model: string | undefined) => string | undefined;
  readonly persist: (onShutdown?: boolean) => void;
  readonly pickSeat: (choose: (taken: (id: string) => boolean) => DeskDef | undefined) => DeskDef | undefined;
  readonly plain: boolean;
  readonly reservations: Map<string, string>;
  readonly localDeskOccupied: (id: string) => boolean;
  readonly saveSetup: ReturnType<typeof createWorkspace>['saveSetup'];
  readonly selectingBranch: () => boolean;
  readonly trees: Worktrees;
  readonly treesOf: (info: WorkerInfo, landed?: string | undefined, landedRepos?: Record<string, string | undefined> | undefined) => { name: string; dir: string; trees: Worktrees; ref: WorktreeRef; landed?: string | undefined }[];
  readonly workers: Map<string, Worker>;
  readonly writeBrief: (primary: { path: string; branch: string; from?: string | undefined }, others: { name: string; project: string; from?: string | undefined }[]) => void;
};
export function createWorkerFork(ctx: WorkerForkDependencies) {
  function refusal(source: Worker) {
    if (ctx.closing() || ctx.selectingBranch()) return 'Wait for the office to finish restarting or switching branches';
    const modelError = ctx.modelGate(source.info.activeModel ?? source.info.model);
    if (modelError) return modelError;
    const why = forkRefusal(source.info);
    if (why) return why;
    const screen = source.term && readDroidScreen(screenRows(source));
    if (screen === 'busy' || screen === 'asking' || source.inFlight.size || source.queued) return 'Wait until its turn ends before forking';
    if (source.launchPrompt || source.settingUp) return 'Wait for its first prompt and worktree setup to finish';
    return ctx.capacity?.full();
  }
  async function fork(id: string, by: string, prompt?: string, check?: () => string | undefined): Promise<WorkerInfo | string> {
    const source = ctx.workers.get(id);
    if (!source) return 'No such worker';
    const why = refusal(source);
    if (why) return why;
    const sessionId = source.info.sessionId!;
    const { taskEpoch, turnEpoch, inputEpoch } = source;
    const sourceDesk = DESK_BY_ID.get(source.info.deskId);
    if (!sourceDesk) return 'The source desk is no longer on this floor';
    const seat = ctx.pickSeat((desk) => nearestForkSeat(sourceDesk, desk));
    if (!seat) return 'Every desk and bean bag on this floor is taken';
    const sameFloorNames = [...ctx.workers.values()].map((w) => w.info.name).concat([...ctx.reservations.values()], [...(ctx.holds()?.names() ?? [])]);
    const name = pickUniqueForkName(source.info.name, sameFloorNames, ctx.holds()?.liveNamesElsewhere?.() ?? [], ctx.holds()?.allNamesElsewhere?.() ?? []);
    const twinId = randomBytes(6).toString('hex');
    const slug = `fork-${twinId}`;
    const many = !!source.info.repos?.length;
    const originals = ctx.plain ? [] : source.info.worktree ? ctx.treesOf(source.info) : [{ name: path.basename(ctx.dir), dir: ctx.dir, trees: ctx.trees, ref: undefined }];
    if (originals.some((o) => o.ref?.path && !existsSync(path.resolve(o.dir, o.ref.path)))) return 'The source is not a worktree of this repository';
    const made: { trees: Worktrees; ref: NonNullable<WorkerInfo['worktree']>; validateSource: () => Promise<void> }[] = [];
    const plans: Awaited<ReturnType<typeof hireSetupStep>>[] = [];
    let ownership: Worker['worktreeOwnership'];
    let primary: WorkerInfo['worktree'];
    const others: WorkerRepo[] = [];
    const folder = path.join(ctx.dir, WORKTREES_DIR, slug);
    if (many) {
      mkdirSync(path.dirname(folder), { recursive: true });
      mkdirSync(folder);
    }
    ctx.reservations.set(seat.id, name);
    try {
      try {
        for (const [i, original] of originals.entries()) {
          const cwd = original.ref?.path ? path.resolve(original.dir, original.ref.path) : original.dir;
          const label = many ? original.name : undefined;
          const result = await original.trees.fork(slug, cwd, label, ctx.dir);
          if (typeof result === 'string') throw new Error(result);
          const { validateSource, ...wt } = result;
          made.push({ trees: original.trees, ref: wt, validateSource });
          if (i === 0) primary = { ...wt, from: source.info.worktree?.from ?? wt.from };
          else others.push({ ...source.info.repos![i - 1], ...wt, from: source.info.repos![i - 1].from ?? wt.from, pr: undefined });
          plans.push(await hireSetupStep(cwd, path.join(ctx.dir, wt.path), i === 0 ? ctx.dataDir : path.join(original.dir, '.droid-office'), label));
        }
        if (made.length) await Promise.all(made.map((m) => m.validateSource()));
      } finally {
        ctx.reservations.delete(seat.id);
      }
      if (ctx.workers.get(id) !== source || source.info.sessionId !== sessionId || source.taskEpoch !== taskEpoch || source.turnEpoch !== turnEpoch || source.inputEpoch !== inputEpoch)
        throw new Error('The source worker changed during the fork');
      const rejected = check?.() ?? refusal(source);
      if (rejected) throw new Error(rejected);
      if (ctx.localDeskOccupied(seat.id)) throw new Error('That desk is taken');
      for (const plan of plans) plan.validate();
      if (primary) ownership = Object.fromEntries(made.map((m, i) => [originals[i].dir, m.trees.ownership(m.ref.branch)]));
      if (many)
        ctx.writeBrief(
          primary!,
          others.map((r) => ({ name: r.name, project: r.repo ?? r.name, from: r.from })),
        );
    } catch (err) {
      const kept = await Promise.all(made.map((m) => m.trees.cancelHire(m.ref, ctx.dir)));
      if (many) removeEmptyWorkspace(folder);
      return [(err as Error).message, ...kept].filter(Boolean).join('. ');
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
      forkedFrom: { workerId: id, name: source.info.name, sessionId },
      cols: source.info.cols,
      rows: source.info.rows,
      open: false,
    };
    const w = newWorker(info);
    w.pendingFork = { sessionId, prompt: text };
    w.worktreeOwnership = ownership;
    if (primary)
      w.setupPlan = ctx.saveSetup(
        twinId,
        plans.map((p) => p.step),
      );
    ctx.workers.set(twinId, w);
    ctx.launch(w, text, undefined);
    if (!w.pty && !w.provisioning) ctx.persist();
    return info;
  }
  return { fork };
}
