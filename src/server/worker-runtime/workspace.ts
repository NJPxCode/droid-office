import { existsSync, mkdirSync, writeFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { WorkerInfo, WorkerRepo } from '../../shared/protocol.js';
import { WORKSPACE_FILES, WORKTREES_DIR, Worktrees, describeWork, workspaceOf, type WorktreeCleanup, type WorktreeRef, type WorktreeStart, type WorktreeState } from '../worktrees.js';
import { officePrompt, type PromptSource } from '../prompts.js';
import { hireSetupStep, setupStep, writePlan, type SetupStep } from '../worktree-setup.js';
import { readHeadBranch } from '../floor-watch.js';
import { branchLogIdentity } from '../worktrees/paths.js';
import { midTurn, type Worker } from './state.js';
import type { RepoSource, WorkerEvents } from './contracts.js';
import { originRepo } from './pr-workflow.js';
import { clearCardFolders } from '../whiteboard/card-files.js';
type Worktree = NonNullable<WorkerInfo['worktree']>;
type WorkspaceDependencies = {
  readonly cwd: (info: WorkerInfo) => string;
  readonly dataDir: string;
  readonly dir: string;
  readonly emitUpdate: (w: Worker) => void;
  readonly events: WorkerEvents;
  readonly persist: (onShutdown?: boolean) => void;
  readonly plain: boolean;
  readonly prompts: PromptSource | undefined;
  readonly resume: (id: string, prompt?: string | undefined, images?: readonly string[] | undefined) => string | undefined;
  readonly setupScript: string | undefined;
  readonly trees: Worktrees;
  readonly workers: Map<string, Worker>;
};
export function createWorkspace(ctx: WorkspaceDependencies) {
  function planSetup(id: string, wt: Worktree, others: WorkerRepo[] | undefined, rebuilt?: Set<string>): string | undefined {
    const many = !!others?.length;
    return saveSetup(id, [
      !rebuilt || rebuilt.has(ctx.dir) ? setupStep(ctx.dir, path.join(ctx.dir, wt.path), ctx.dataDir, many ? path.basename(wt.path) : undefined) : undefined,
      ...(others ?? []).map((r) => (!rebuilt || rebuilt.has(r.dir) ? setupStep(r.dir, path.join(ctx.dir, r.path), path.join(r.dir, '.droid-office'), r.name) : undefined)),
    ]);
  }
  function saveSetup(id: string, planned: (SetupStep | undefined)[]) {
    try {
      if (!ctx.setupScript || !existsSync(ctx.setupScript)) throw new Error('The setup script is unavailable. Restart the office to recreate it.');
      const steps = planned.filter((s): s is SetupStep => !!s);
      return steps.length ? writePlan(ctx.dataDir, id, steps) : undefined;
    } catch (err) {
      ctx.events.toast(`Worktree setup could not start: ${(err as Error).message} The worker will start without setup.`, 'warn', id);
      return undefined;
    }
  }
  type Checkout = Exclude<ReturnType<Worktrees['create']>, string>;
  function workspaceProjects(repos: RepoSource[], start: WorktreeStart) {
    const seen = new Map<string, string>();
    const own = ctx.trees.commonDir();
    if (!own) return "This floor's project isn't a git checkout";
    seen.set(own, "this floor's project");
    const names = workspaceNames([ctx.dir, ...repos.map((r) => r.dir)]);
    const projects = [{ trees: ctx.trees, name: names[0], dir: ctx.dir, start }];
    for (const r of repos) {
      const trees = new Worktrees(r.dir);
      const common = trees.commonDir();
      if (!common) return `${r.name} isn't a git checkout`;
      const twin = seen.get(common);
      if (twin) return `${r.name} is the same repository as ${twin}`;
      seen.set(common, r.name);
      projects.push({ trees, name: names[projects.length], dir: r.dir, start: typeof start === 'object' ? 'checkout' : start });
    }
    return projects;
  }
  function makeWorkspace(slug: string, repos: RepoSource[], start: WorktreeStart = 'checkout') {
    const projects = workspaceProjects(repos, start);
    if (typeof projects === 'string') return projects;
    const made: { trees: Worktrees; ref: WorktreeRef }[] = [];
    const fail = (why: string) => (
      void (async () => {
        for (const m of made.reverse()) await m.trees.sendHome(m.ref, 'all');
        removeEmptyWorkspace(path.join(ctx.dir, WORKTREES_DIR, slug));
      })(),
      why
    );
    const checkouts: Checkout[] = [];
    for (const project of projects) {
      const wt = project.trees.create(slug, project.name, ctx.dir, project.start);
      if (typeof wt === 'string') return fail(`${project.name}: ${wt}`);
      made.push({ trees: project.trees, ref: { ...wt, path: path.relative(project.dir, path.join(ctx.dir, wt.path)) } });
      checkouts.push(wt);
    }
    try {
      return finishWorkspace(repos, checkouts);
    } catch (err) {
      return fail(`Could not write the workspace's brief: ${(err as Error).message}`);
    }
  }
  async function addWorkspace(slug: string, repos: RepoSource[], start: WorktreeStart, branch?: string) {
    if (!repos.length) {
      const wt = await ctx.trees.addForHire(slug, start, undefined, ctx.dir, branch);
      if (typeof wt === 'string') return wt;
      const plan = await hireSetupStep(ctx.dir, path.join(ctx.dir, wt.path), ctx.dataDir);
      const finish = () => {
        plan.validate();
        return { prepared: wt, ownership: { [ctx.dir]: ctx.trees.ownership(wt.branch) } };
      };
      return { cancel: () => ctx.trees.cancelHire(wt), finish, setup: (id: string) => saveSetup(id, [plan.step]) };
    }
    const projects = workspaceProjects(repos, start);
    if (typeof projects === 'string') return projects;
    const dir = path.join(ctx.dir, WORKTREES_DIR, slug);
    try {
      mkdirSync(path.dirname(dir), { recursive: true });
      mkdirSync(dir);
    } catch (err) {
      return `Could not create the workspace: ${(err as Error).message}`;
    }
    const results = await Promise.all(projects.map((p) => p.trees.addForHire(slug, p.start, p.name, ctx.dir)));
    const cancel = async () => {
      const kept = await Promise.all(results.map((wt, i) => (typeof wt === 'string' ? undefined : projects[i].trees.cancelHire(wt, ctx.dir))));
      removeEmptyWorkspace(dir);
      return kept.filter(Boolean).join('. ');
    };
    const checkouts: Checkout[] = [];
    const errors: string[] = [];
    for (const [i, wt] of results.entries()) {
      if (typeof wt === 'string') errors.push(`${projects[i].name}: ${wt}`);
      else checkouts.push(wt);
    }
    if (errors.length) return [...errors, await cancel()].filter(Boolean).join('. ');
    const plans: Awaited<ReturnType<typeof hireSetupStep>>[] = [];
    // Copy-only setups can walk large untracked trees. Bound concurrent Git listings.
    for (let i = 0; i < projects.length; i += 3) {
      const batch = projects.slice(i, i + 3).map((p, j) => hireSetupStep(p.dir, path.join(ctx.dir, checkouts[i + j].path), i + j === 0 ? ctx.dataDir : path.join(p.dir, '.droid-office'), p.name));
      plans.push(...(await Promise.all(batch)));
    }
    const finish = () => {
      for (const plan of plans) plan.validate();
      // Hooks and other terminals can create branches while a sibling is checking out.
      const ownership = Object.fromEntries(projects.map((p, i) => [p.dir, p.trees.ownership(checkouts[i].branch)]));
      return { prepared: finishWorkspace(repos, checkouts), ownership };
    };
    return {
      cancel,
      finish,
      setup: (id: string) =>
        saveSetup(
          id,
          plans.map((p) => p.step),
        ),
    };
  }
  function finishWorkspace(repos: RepoSource[], [first, ...rest]: Checkout[]) {
    const { note, ...primary } = first;
    const notes = note ? [`${path.basename(primary.path)} ${note}`] : [];
    const others: WorkerRepo[] = rest.map((wt, i) => {
      const r = repos[i];
      const name = path.basename(wt.path);
      if (wt.note) notes.push(`${name} ${wt.note}`);
      return { floor: r.floor, name, repo: r.repo, dir: r.dir, path: wt.path, branch: wt.branch, base: wt.base, from: wt.from };
    });
    writeBrief(
      primary,
      repos.map((r, i) => ({ name: others[i].name, project: r.repo ?? r.name, from: others[i].from })),
    );
    return { worktree: primary, repos: others, notes };
  }
  function writeBrief(primary: { path: string; branch: string; from?: string }, others: { name: string; project: string; from?: string }[], rebuild = false) {
    const home = originRepo(ctx.dir) ?? path.basename(ctx.dir);
    const line = (folder: string, project: string, from?: string, extra = '') => `- \`${folder}/\`: ${project}${from ? `, cut from ${from}` : ''}${extra}`;
    const brief = officePrompt(ctx.prompts, 'worker.repos', {
      branch: primary.branch,
      home,
      repos: [line(path.basename(primary.path), home, primary.from, " (this floor's project)"), ...others.map((o) => line(o.name, o.project, o.from))].join('\n'),
    });
    for (const file of WORKSPACE_FILES) writeFileSync(path.join(ctx.dir, path.dirname(primary.path), file), `${brief.trim()}\n`, { flag: rebuild ? 'w' : 'wx' });
  }
  async function dismissWorktrees(w: Worker): Promise<{ note?: string; error?: string }> {
    let trees: ReturnType<typeof treesOf>;
    try {
      trees = treesOf(w.info);
    } catch (err) {
      return { error: `Couldn't delete ${w.info.name}'s worktrees: ${(err as Error).message}` };
    }
    const errors = (
      await Promise.all(
        trees.map(async (t) => {
          try {
            const error = await t.trees.dismiss(t.ref, ctx.dir, w.worktreeOwnership?.[t.dir]);
            return error && `${t.name}: ${error}`;
          } catch (err) {
            return `${t.name}: ${(err as Error).message}`;
          }
        }),
      )
    ).filter((e): e is string => !!e);
    if (errors.length) return { error: `Couldn't delete all of ${w.info.name}'s worktrees: ${errors.join('; ')}` };
    if (w.info.repos?.length) clearWorkspace(path.join(ctx.dir, workspaceOf(w.info)!));
    return { note: `Deleted ${w.info.name}'s worktrees and owned branches` };
  }
  async function clearRepos({ info, worktreeOwnership }: Worker, cleanup: WorktreeCleanup | undefined, landed?: string, landedRepos?: Record<string, string | undefined>): Promise<{ note?: string; error?: string }> {
    const trees = treesOf(info, landed, landedRepos);
    const { name } = info;
    const branch = info.worktree!.branch;
    const where = trees.map((t) => t.name).join(', ');
    if (!cleanup) {
      const held = (await Promise.all(trees.map(async (t) => ({ name: t.name, work: describeWork(await t.trees.inspect(t.ref, t.landed)) })))).filter((t) => t.work);
      if (held.length) return { note: `Kept ${name}'s worktrees and branch ${branch} in ${where} — ${held.map((t) => `${t.name} has ${t.work}`).join('; ')}` };
      cleanup = 'all';
    }
    if (cleanup === 'keep') return { note: `Kept ${name}'s worktrees and branch ${branch} in ${where}` };
    const sent = await Promise.all(trees.map(async (t) => ({ name: t.name, ...(await t.trees.sendHome(t.ref, cleanup, worktreeOwnership?.[t.dir])) })));
    const errors = sent.filter((t) => t.error).map((t) => `${t.name}: ${t.error}`);
    return errors.length ? { error: `Couldn't delete all of ${name}'s worktrees: ${errors.join('; ')}` } : (clearWorkspace(path.join(ctx.dir, workspaceOf(info)!)), { note: reposHomeNote(name, branch, where, sent) });
  }
  function treesOf(info: WorkerInfo, landed?: string, landedRepos?: Record<string, string | undefined>): { name: string; dir: string; trees: Worktrees; ref: WorktreeRef; landed?: string }[] {
    const wt = info.worktree!;
    return [
      { name: path.basename(wt.path), dir: ctx.dir, trees: ctx.trees, ref: wt, landed },
      ...(info.repos ?? []).map((r) => ({ name: r.name, dir: r.dir, trees: new Worktrees(r.dir), ref: { path: path.relative(r.dir, path.join(ctx.dir, r.path)), branch: r.branch, base: r.base }, landed: landedRepos?.[r.floor] })),
    ];
  }
  async function holdsWork(id: string, landed?: string, landedRepos?: Record<string, string | undefined>): Promise<boolean> {
    const info = ctx.workers.get(id)?.info;
    if (!info?.worktree) return false;
    const states = await Promise.all(treesOf(info, landed, landedRepos).map(async (t) => describeWork(await t.trees.inspect(t.ref, t.landed))));
    return states.some(Boolean);
  }
  async function inspectWorktree(id: string): Promise<WorktreeState | undefined> {
    const w = ctx.workers.get(id);
    const info = w?.info;
    if (!w || !info?.worktree) return undefined;
    if (!info.repos?.length) return await syncBranch(w), ctx.trees.inspect(info.worktree, undefined, Date.now() - info.createdAt < 60_000);
    const repos = await Promise.all(treesOf(info).map(async (t) => ({ name: t.name, state: await t.trees.inspect(t.ref) })));
    const sum = (k: 'dirty' | 'ahead' | 'unpushed') => repos.reduce((n, r) => n + r.state[k], 0);
    const errors = repos.filter((r) => r.state.error).map((r) => `${r.name}: ${r.state.error}`);
    return { exists: repos.every((r) => r.state.exists), dirty: sum('dirty'), ahead: sum('ahead'), unpushed: sum('unpushed'), error: errors.length ? errors.join('; ') : undefined, repos };
  }
  async function syncBranches(): Promise<void> {
    if (!ctx.plain) {
      const live = readHeadBranch(ctx.dir);
      if (live.found && live.branch) ctx.events.checkout?.(live.branch);
    }
    await Promise.all([...ctx.workers.values()].map((w) => syncBranch(w)));
  }
  async function syncBranch(w: Worker): Promise<void> {
    const wt = w.info.worktree;
    if (!wt || w.info.repos?.length) return;
    if (!wt.made) {
      const head = readHeadBranch(path.join(ctx.dir, wt.path));
      if (head.found && head.branch === wt.branch) return;
    }
    const now = await current(wt);
    if (now === wt || ctx.workers.get(w.info.id) !== w || w.info.worktree !== wt) return;
    void ((w.info.worktree = now), ctx.emitUpdate(w), ctx.persist());
  }
  async function current(wt: Worktree): Promise<Worktree> {
    const now = await ctx.trees.followed(wt);
    return now === wt ? wt : { ...wt, branch: now.branch, made: now.made };
  }
  function checkLost(w: Worker, recheck = false): boolean {
    const { info } = w;
    if (!info.worktree || (existsSync(path.join(ctx.dir, info.worktree.path)) && !info.repos?.some((r) => !existsSync(path.join(ctx.dir, r.path))))) {
      if (info.lost) void ((info.lost = undefined), ctx.emitUpdate(w));
      return false;
    }
    if (info.lost && !recheck) return true;
    const branch = ctx.trees.branchState(info.worktree.branch);
    if (branch !== info.lost?.branch) void ((info.lost = { branch }), ctx.emitUpdate(w));
    return true;
  }
  function watchFolder(w: Worker) {
    if (!w.info.worktree || w.rebuilding) return;
    const was = !!w.info.lost;
    if (!checkLost(w) && was && !w.pty) ctx.resume(w.info.id);
  }
  async function rebuild(id: string): Promise<{ rebuilt?: boolean; note?: string; error?: string }> {
    const w = ctx.workers.get(id);
    if (!w) return { error: 'No such worker' };
    const { info } = w;
    if (!info.worktree) return { error: `${info.name} works in the main checkout` };
    if (w.rebuilding) return {};
    const missing = checkLost(w);
    const froms: string[] = [];
    if (missing) {
      const across = !!info.repos?.length;
      const rebuilt = (w.rebuiltDirs ??= new Set<string>());
      w.rebuilding = true;
      try {
        for (const t of treesOf(info)) {
          if (t.ref.path && existsSync(path.resolve(t.dir, t.ref.path))) continue;
          const r = await t.trees.restore(t.ref);
          const which = across ? `${t.name}'s ` : '';
          if ('error' in r) return { error: `Couldn't rebuild ${info.name}'s worktree${across ? ` of ${t.name}` : ''}: ${r.error}` };
          rebuilt.add(t.dir);
          const ownership = w.worktreeOwnership?.[t.dir];
          if (ownership && !t.ref.made && r.from !== 'here') {
            ownership.reflog = branchLogIdentity(t.trees.commonDir(), t.ref.branch);
            ctx.persist();
          }
          if (r.from === 'origin') froms.push(`${which}${t.ref.branch} came back from origin`);
          if (r.from === 'gone') froms.push(`${which}${t.ref.branch} was deleted too, so it starts again from where it began`);
        }
        if (across) {
          try {
            writeBrief(
              info.worktree,
              info.repos!.map((r) => ({ name: r.name, project: r.repo ?? r.name, from: r.from })),
              true,
            );
          } catch {
            // The worktrees are what it needs; the brief only says which folder is which.
          }
        }
        w.setupPlan = planSetup(id, info.worktree, info.repos, rebuilt);
        w.rebuiltDirs = undefined;
      } finally {
        w.rebuilding = false;
      }
    }
    if (missing && !checkLost(w)) restartIn(w);
    if (!missing) {
      if (!w.pty) ctx.resume(id);
      return { note: `${info.name}'s worktree is already there` };
    }
    return { rebuilt: true, note: froms.join('; ') || undefined };
  }
  function restartIn(w: Worker) {
    const proc = w.pty;
    if (proc) {
      if (midTurn(w)) w.interrupted = true;
      w.pty = undefined;
      try {
        proc.kill();
      } catch {
        // already gone
      }
    }
    ctx.resume(w.info.id);
  }
  return { planSetup, saveSetup, makeWorkspace, addWorkspace, writeBrief, dismissWorktrees, clearRepos, treesOf, holdsWork, inspectWorktree, syncBranches, syncBranch, current, checkLost, watchFolder, rebuild };
}
export function reposHomeNote(name: string, branch: string, where: string, sent: { name: string; note?: string }[]): string {
  const notes = sent.map((t) => t.note);
  if (notes.every((n) => n === `worktree and branch ${branch}`)) return `Deleted ${name}'s worktrees and branch ${branch} in ${where}`;
  if (notes.every((n) => n === `worktree and kept branch ${branch}`)) return `Deleted ${name}'s worktrees in ${where} and kept branch ${branch}`;
  return `Deleted ${name}'s worktrees in ${where}: ${sent.map((t) => `${t.name} ${t.note}`).join('; ')}`;
}
export function workspaceNames(dirs: string[]): string[] {
  const used = new Set<string>();
  return dirs.map((dir) => {
    let base =
      path
        .basename(path.resolve(dir))
        .replace(/[^\w.-]+/g, '-')
        .replace(/^[.-]+/, '') || 'project';
    if (WORKSPACE_FILES.has(base)) base = `${base}-repo`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-${n}`;
    return used.add(name.toLowerCase()), name;
  });
}
export function removeEmptyWorkspace(abs: string) {
  try {
    rmdirSync(abs);
  } catch {
    // A hook or another process may have left files here.
  }
}
export function clearWorkspace(abs: string) {
  clearCardFolders(abs);
  try {
    for (const name of readdirSync(abs)) if (WORKSPACE_FILES.has(name)) unlinkSync(path.join(abs, name));
    rmdirSync(abs);
  } catch {
    // already gone, or something else is in it: it stays
  }
}
