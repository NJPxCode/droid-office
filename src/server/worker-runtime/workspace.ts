import { existsSync, writeFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { WorkerInfo, WorkerRepo } from '../../shared/protocol.js';
import { WORKSPACE_FILES, WORKTREES_DIR, Worktrees, describeWork, workspaceOf, type WorktreeCleanup, type WorktreeRef, type WorktreeStart, type WorktreeState } from '../worktrees.js';
import { officePrompt, type PromptSource } from '../prompts.js';
import { setupStep, writePlan, type SetupStep } from '../worktree-setup.js';
import { readHeadBranch } from '../floor-watch.js';
import { midTurn, type Worker } from './state.js';

import type { RepoSource, WorkerEvents } from './contracts.js';
import { originRepo } from './pr-workflow.js';
import { clearCardFolders } from '../whiteboard/card-files.js';
type Worktree = NonNullable<WorkerInfo['worktree']>;

interface WorkspaceDependencies {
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
}

export function createWorkspace(ctx: WorkspaceDependencies) {
  /**
   * The plan that makes a new worker's worktrees ready (each repository's own, across repositories),
   * written for its terminal to run; nothing when no step has anything to do.
   */
  function planSetup(id: string, wt: Worktree, others: WorkerRepo[] | undefined, source?: WorkerInfo): string | undefined {
    if (!ctx.setupScript) return undefined;
    try {
      const many = !!others?.length;
      const steps = [
        setupStep(source?.worktree ? path.join(ctx.dir, source.worktree.path) : ctx.dir, path.join(ctx.dir, wt.path), ctx.dataDir, many ? path.basename(wt.path) : undefined),
        ...(others ?? []).map((r, i) => setupStep(source?.repos?.[i] ? path.join(ctx.dir, source.repos[i].path) : r.dir, path.join(ctx.dir, r.path), path.join(r.dir, '.droid-office'), r.name)),
      ].filter((s): s is SetupStep => !!s);
      return steps.length ? writePlan(ctx.dataDir, id, steps) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The workspace of a worker across repositories: `.droid-office/worktrees/<slug>`, with a worktree of
   * this floor's project and of each of `repos` in it, all on office/<slug>, and a brief for the agent
   * (the 'worker.repos' prompt, as AGENTS.md). All or nothing: when one repository
   * can't have its worktree, the ones already made are taken out again.
   */
  function makeWorkspace(slug: string, repos: RepoSource[], start: WorktreeStart = 'checkout'): { worktree: NonNullable<WorkerInfo['worktree']>; repos: WorkerRepo[]; notes: string[] } | string {
    // A branch can only be checked out once per repository, and two floors can be checkouts of the same one.
    const seen = new Map<string, string>();
    const own = ctx.trees.commonDir();
    if (!own) return "This floor's project isn't a git checkout";
    seen.set(own, "this floor's project");
    for (const r of repos) {
      const common = new Worktrees(r.dir).commonDir();
      if (!common) return `${r.name} isn't a git checkout`;
      const twin = seen.get(common);
      if (twin) return `${r.name} is the same repository as ${twin}`;
      seen.set(common, r.name);
    }
    const names = workspaceNames([ctx.dir, ...repos.map((r) => r.dir)]);
    const made: { trees: Worktrees; ref: WorktreeRef }[] = [];
    const fail = (why: string) => {
      // Fresh branches with nothing on them: nothing is lost taking them out again.
      void (async () => {
        for (const m of made.reverse()) await m.trees.sendHome(m.ref, 'all');
        clearWorkspace(path.join(ctx.dir, WORKTREES_DIR, slug));
      })();
      return why;
    };
    const first = ctx.trees.create(slug, names[0], ctx.dir, start);
    if (typeof first === 'string') return fail(first);
    const { note, ...primary } = first;
    const notes = note ? [`${names[0]} ${note}`] : [];
    made.push({ trees: ctx.trees, ref: primary });
    const others: WorkerRepo[] = [];
    for (const [i, r] of repos.entries()) {
      const trees = new Worktrees(r.dir);
      // A commit names this repository's history alone: the others start from their own branch.
      const wt = trees.create(slug, names[i + 1], ctx.dir, typeof start === 'object' ? 'checkout' : start);
      if (typeof wt === 'string') return fail(`${r.name}: ${wt}`);
      if (wt.note) notes.push(`${names[i + 1]} ${wt.note}`);
      made.push({ trees, ref: { ...wt, path: path.relative(r.dir, path.join(ctx.dir, wt.path)) } });
      others.push({ floor: r.floor, name: names[i + 1], repo: r.repo, dir: r.dir, path: wt.path, branch: wt.branch, base: wt.base, from: wt.from });
    }
    try {
      writeBrief(
        primary,
        repos.map((r, i) => ({ name: names[i + 1], project: r.repo ?? r.name, from: others[i].from })),
      );
    } catch (err) {
      return fail(`Could not write the workspace's brief: ${(err as Error).message}`);
    }
    return { worktree: primary, repos: others, notes };
  }

  /**
   * The brief in the workspace of a worker across repositories, which folder is which project (the
   * 'worker.repos' prompt), as AGENTS.md. `primary` is its own floor's worktree, in the
   * workspace like `others`. Throws when it can't be written.
   */
  function writeBrief(primary: { path: string; branch: string; from?: string }, others: { name: string; project: string; from?: string }[]) {
    const home = originRepo(ctx.dir) ?? path.basename(ctx.dir);
    const line = (folder: string, project: string, from?: string, extra = '') => `- \`${folder}/\`: ${project}${from ? `, cut from ${from}` : ''}${extra}`;
    const brief = officePrompt(ctx.prompts, 'worker.repos', {
      branch: primary.branch,
      home,
      repos: [line(path.basename(primary.path), home, primary.from, " (this floor's project)"), ...others.map((o) => line(o.name, o.project, o.from))].join('\n'),
    });
    for (const file of WORKSPACE_FILES) writeFileSync(path.join(ctx.dir, path.dirname(primary.path), file), `${brief.trim()}\n`);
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

  /** Sending home a worker across repositories: what `kill` does with a worktree, for each of its worktrees, and then its workspace. */
  async function clearRepos(info: WorkerInfo, cleanup: WorktreeCleanup | undefined, landed?: string, landedRepos?: Record<string, string | undefined>): Promise<{ note?: string; error?: string }> {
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
    const sent = await Promise.all(trees.map(async (t) => ({ name: t.name, ...(await t.trees.sendHome(t.ref, cleanup)) })));
    const errors = sent.filter((t) => t.error).map((t) => `${t.name}: ${t.error}`);
    if (errors.length) return { error: `Couldn't delete all of ${name}'s worktrees: ${errors.join('; ')}` };
    clearWorkspace(path.join(ctx.dir, workspaceOf(info)!));
    return { note: reposHomeNote(name, branch, where, sent) };
  }

  /**
   * Each worktree a worker across repositories has, its own floor's first: its folder in the
   * workspace, git plumbing for its repository, its worktree in that repository's terms, and the
   * commit its merged pull request delivered, when known.
   */
  function treesOf(info: WorkerInfo, landed?: string, landedRepos?: Record<string, string | undefined>): { name: string; dir: string; trees: Worktrees; ref: WorktreeRef; landed?: string }[] {
    const wt = info.worktree!;
    return [
      { name: path.basename(wt.path), dir: ctx.dir, trees: ctx.trees, ref: wt, landed },
      ...(info.repos ?? []).map((r) => ({
        name: r.name,
        dir: r.dir,
        trees: new Worktrees(r.dir),
        ref: { path: path.relative(r.dir, path.join(ctx.dir, r.path)), branch: r.branch, base: r.base },
        landed: landedRepos?.[r.floor],
      })),
    ];
  }

  /**
   * Whether any worktree of a worker across repositories holds work its merged pull requests didn't
   * deliver (`landed` and `landedRepos`, as for kill): then it doesn't go home by itself yet.
   */
  async function holdsWork(id: string, landed?: string, landedRepos?: Record<string, string | undefined>): Promise<boolean> {
    const info = ctx.workers.get(id)?.info;
    if (!info?.worktree) return false;
    const states = await Promise.all(treesOf(info, landed, landedRepos).map(async (t) => describeWork(await t.trees.inspect(t.ref, t.landed))));
    return states.some(Boolean);
  }

  /** What a worker's worktree holds, so whoever sends it home knows what deleting it would lose. */
  async function inspectWorktree(id: string): Promise<WorktreeState | undefined> {
    const w = ctx.workers.get(id);
    const info = w?.info;
    if (!w || !info?.worktree) return undefined;
    if (!info.repos?.length) {
      await syncBranch(w);
      return ctx.trees.inspect(info.worktree);
    }
    const repos = await Promise.all(treesOf(info).map(async (t) => ({ name: t.name, state: await t.trees.inspect(t.ref) })));
    const sum = (k: 'dirty' | 'ahead' | 'unpushed') => repos.reduce((n, r) => n + r.state[k], 0);
    const errors = repos.filter((r) => r.state.error).map((r) => `${r.name}: ${r.state.error}`);
    return { exists: repos.every((r) => r.state.exists), dirty: sum('dirty'), ahead: sum('ahead'), unpushed: sum('unpushed'), error: errors.length ? errors.join('; ') : undefined, repos };
  }

  /** Every worker's worktree branch, looked at again (see syncBranch): for when new pull requests may have come in. */
  async function syncBranches(): Promise<void> {
    if (!ctx.plain) {
      const live = readHeadBranch(ctx.dir);
      if (live.found && live.branch) ctx.events.checkout?.(live.branch);
    }
    await Promise.all([...ctx.workers.values()].map((w) => syncBranch(w)));
  }

  /**
   * Keeps `worktree.branch` on the branch the worktree is actually on. Agents often make their own
   * (`git checkout -b fix-x`, because the task or the repo's instructions say to) and open the pull
   * request from there, and the PR badge, O at the desk and sending it home go by it. A worker across
   * repositories keeps the branch it was given in each (see openPrs).
   */
  async function syncBranch(w: Worker): Promise<void> {
    const wt = w.info.worktree;
    if (!wt || w.info.repos?.length) return;
    const now = await current(wt);
    // Sent home meanwhile, or another look got there first.
    if (now === wt || ctx.workers.get(w.info.id) !== w || w.info.worktree !== wt) return;
    w.info.worktree = now;
    ctx.emitUpdate(w);
    ctx.persist();
  }

  /** A worktree on the branch it's on now (see Worktrees.followed); the same one when nothing moved. */
  async function current(wt: Worktree): Promise<Worktree> {
    const now = await ctx.trees.followed(wt);
    if (now === wt) return wt;
    return { ...wt, branch: now.branch, made: now.made };
  }

  /**
   * Whether the folder a worker works in (its worktree, or its workspace across repositories) is gone:
   * deleted outside the office. It's then marked lost (WorkerInfo.lost) for whoever comes to its desk,
   * instead of failing to start over and over; once the folder is back, it isn't any more.
   */
  function checkLost(w: Worker, recheck = false): boolean {
    const { info } = w;
    if (!info.worktree || existsSync(ctx.cwd(info))) {
      if (info.lost) {
        info.lost = undefined;
        ctx.emitUpdate(w);
      }
      return false;
    }
    // Where its branch is only changes by hand: looked at again when someone tries to start it.
    if (info.lost && !recheck) return true;
    const branch = ctx.trees.branchState(info.worktree.branch);
    if (branch !== info.lost?.branch) {
      info.lost = { branch };
      ctx.emitUpdate(w);
    }
    return true;
  }

  /**
   * Every so often: a worktree deleted under a worker marks it lost, and one put back by hand
   * (`git worktree add` at the same place) sets an asleep worker back to work.
   */
  function watchFolder(w: Worker) {
    if (!w.info.worktree || w.rebuilding) return;
    const was = !!w.info.lost;
    if (!checkLost(w) && was && !w.pty) ctx.resume(w.info.id);
  }

  /**
   * Puts a lost worker's worktree back where it was (see Worktrees.restore) and starts it again,
   * carrying on its conversation; across repositories, each worktree that's gone and the workspace's
   * brief.
   * Resolves to whether it `rebuilt` anything, with a note on where a branch came back from (or why
   * there was nothing to do), or to what went wrong.
   */
  async function rebuild(id: string): Promise<{ rebuilt?: boolean; note?: string; error?: string }> {
    const w = ctx.workers.get(id);
    if (!w) return { error: 'No such worker' };
    const { info } = w;
    if (!info.worktree) return { error: `${info.name} works in the main checkout` };
    if (w.rebuilding) return {};
    const folder = ctx.cwd(info);
    const wasLost = !!info.lost || checkLost(w);
    const froms: string[] = [];
    if (!existsSync(folder)) {
      const across = !!info.repos?.length;
      w.rebuilding = true;
      try {
        for (const t of treesOf(info)) {
          if (t.ref.path && existsSync(path.resolve(t.dir, t.ref.path))) continue;
          const r = await t.trees.restore(t.ref);
          const which = across ? `${t.name}'s ` : '';
          if ('error' in r) return { error: `Couldn't rebuild ${info.name}'s worktree${across ? ` of ${t.name}` : ''}: ${r.error}` };
          if (r.from === 'origin') froms.push(`${which}${t.ref.branch} came back from origin`);
          if (r.from === 'gone') froms.push(`${which}${t.ref.branch} was deleted too, so it starts again from where it began`);
        }
        if (across) {
          try {
            writeBrief(
              info.worktree,
              info.repos!.map((r) => ({ name: r.name, project: r.repo ?? r.name, from: r.from })),
            );
          } catch {
            // The worktrees are what it needs; the brief only says which folder is which.
          }
        }
      } finally {
        w.rebuilding = false;
      }
    }
    if (wasLost && !checkLost(w)) restartIn(w);
    if (!wasLost) {
      if (!w.pty) ctx.resume(id);
      return { note: `${info.name}'s worktree is already there` };
    }
    return { rebuilt: true, note: froms.join('; ') || undefined };
  }

  /**
   * Starts a worker in its folder again: an asleep one wakes up, and one whose process was left running
   * in the folder deleted from under it starts over in the new one, carrying on its conversation.
   */
  function restartIn(w: Worker) {
    const proc = w.pty;
    if (proc) {
      if (midTurn(w)) w.interrupted = true;
      // Gone before it exits, so the exit handler knows it was the office and stays quiet.
      w.pty = undefined;
      try {
        proc.kill();
      } catch {
        // already gone
      }
    }
    ctx.resume(w.info.id);
  }

  return { planSetup, makeWorkspace, writeBrief, dismissWorktrees, clearRepos, treesOf, holdsWork, inspectWorktree, syncBranches, syncBranch, current, checkLost, watchFolder, rebuild };
}

/**
 * Sending every repository home. When each one deleted or kept the same branch, the sentence is the
 * one a single branch would get; otherwise each repository says what `sendHome` did.
 */
export function reposHomeNote(name: string, branch: string, where: string, sent: { name: string; note?: string }[]): string {
  const notes = sent.map((t) => t.note);
  if (notes.every((n) => n === `worktree and branch ${branch}`)) return `Deleted ${name}'s worktrees and branch ${branch} in ${where}`;
  if (notes.every((n) => n === `worktree and kept branch ${branch}`)) return `Deleted ${name}'s worktrees in ${where} and kept branch ${branch}`;
  return `Deleted ${name}'s worktrees in ${where}: ${sent.map((t) => `${t.name} ${t.note}`).join('; ')}`;
}

/**
 * The folder each checkout gets in a workspace: its folder's name, made safe, with -2, -3… when two
 * checkouts share one (owner-a/api and owner-b/api).
 */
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
    used.add(name.toLowerCase());
    return name;
  });
}

/** Takes a workspace folder away once its worktrees are gone: only the brief the office wrote, never anything else left in it. */
export function clearWorkspace(abs: string) {
  clearCardFolders(abs);
  try {
    for (const name of readdirSync(abs)) if (WORKSPACE_FILES.has(name)) unlinkSync(path.join(abs, name));
    rmdirSync(abs);
  } catch {
    // already gone, or something else is in it: it stays
  }
}
