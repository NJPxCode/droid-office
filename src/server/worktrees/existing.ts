import { existsSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import type { WorktreeState } from '../../shared/protocol.js';
import { branchLogIdentity, BRANCH_PREFIX, WORKTREES_DIR, describeWork, gitError, isDir, linkedCheckout, real, within } from './paths.js';
import type { ListedWorktree, SentHome, WorktreeOwnership, WorktreeRef } from './types.js';
export type ExistingWorktrees = {
  dir: string;
  root: string;
  git(args: string[], cwd?: string): Promise<string>;
  currentBranch(): string | undefined;
  commonDir(): string | undefined;
  hasBranch(branch: string): Promise<boolean>;
  branchOf(wt: WorktreeRef): Promise<string | undefined>;
  followed(wt: WorktreeRef): Promise<WorktreeRef>;
  wouldLose(branch: string, besides?: string[]): Promise<string>;
  madeSince(branch: string, than: string): Promise<boolean>;
  creation(branch: string): Promise<{ tip: string; at: number; from: string; current: string } | undefined>;
  inspect(wt: WorktreeRef): Promise<WorktreeState>;
  owns(abs: string): boolean;
};
export async function wouldLose(ctx: ExistingWorktrees, branch: string, besides: string[] = []): Promise<string> {
  const state: WorktreeState = { exists: false, dirty: 0, ahead: 0, unpushed: 0 };
  try {
    state.unpushed = Number(await ctx.git(['rev-list', '--count', branch, '--not', 'HEAD', '--remotes', ...besides, '--']));
  } catch (err) {
    state.error = gitError(err);
  }
  return describeWork(state);
}
async function statusForInspection(ctx: ExistingWorktrees, abs: string, fresh: boolean) {
  const status = ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal'];
  if (!fresh || availableParallelism() < 3) return ctx.git(status, abs);
  // Git rehashes files whose timestamps match a new index. Divide that work across
  // three readers, including every other name in the complement (dotfiles, Unicode…).
  const groups = ['[a-i]*', '[j-s]*'];
  const parts = await Promise.all([...groups.map((pattern) => ctx.git([...status, '--', `:(top)${pattern}`], abs)), ctx.git([...status, '--', '.', ...groups.map((pattern) => `:(top,exclude)${pattern}`)], abs)]);
  // Only a full scan can pair a rename across groups. Simple modifications and
  // untracked directories stay entirely inside a single top-level group.
  const result = parts.filter(Boolean).join('\n');
  if (!result) return '';
  return result.split('\n').some((line) => !/^(?:\?\?| ?M|MM) /.test(line)) ? ctx.git(status, abs) : result;
}
export async function inspect(ctx: ExistingWorktrees, wt: WorktreeRef, landed?: string, fresh = false): Promise<WorktreeState> {
  const abs = wt.path ? path.join(ctx.dir, wt.path) : undefined;
  const exists = !!abs && existsSync(abs);
  const state: WorktreeState = { exists, dirty: 0, ahead: 0, unpushed: 0 };
  try {
    const [status, known, originalExists] = await Promise.all([
      exists ? statusForInspection(ctx, abs!, fresh) : '',
      landed &&
        /^[0-9a-f]{40,64}$/.test(landed) &&
        ctx.git(['cat-file', '-e', `${landed}^{commit}`]).then(
          () => true,
          () => false,
        ),
      wt.made && wt.made !== wt.branch && ctx.hasBranch(wt.made),
    ]);
    state.dirty = status.split('\n').filter(Boolean).length;
    const made = wt.made && originalExists ? [wt.made] : [];
    const head = exists ? await ctx.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], abs).catch(() => '') : '';
    const tips = [wt.branch, ...made, ...(head ? [head] : [])];
    const [unpushed, ahead] = await Promise.all([
      ctx.git(['rev-list', '--count', ...tips, '--not', 'HEAD', '--remotes', ...(known && landed ? [landed] : [])]),
      ctx.git(['rev-list', '--count', ...tips, '--not', wt.base ?? 'HEAD']).catch(() => undefined),
    ]);
    state.unpushed = Number(unpushed);
    state.ahead = Number(ahead ?? unpushed);
  } catch (err) {
    state.error = gitError(err);
  }
  return state;
}
// A branch created after hire can still belong to a different worker. Match its
// creation to this worktree's checkout, and stop trusting the name once left.
async function checkoutHistory(ctx: ExistingWorktrees, wt: WorktreeRef, ownership: WorktreeOwnership, live: string | undefined) {
  const previous = new Set<string>();
  const abs = wt.path && path.resolve(ctx.dir, wt.path);
  const originalName = live === ownership.branch;
  if (!abs || !existsSync(abs) || (originalName && branchLogIdentity(ctx.commonDir(), live) === ownership.reflog)) return { previous, secondary: false };
  const [log, created] = await Promise.all([ctx.git(['reflog', 'show', '--date=unix', '--format=%H %gd %gs', 'HEAD'], abs).catch(() => ''), live && !originalName && !ownership.existing.includes(live) ? ctx.creation(live) : undefined]);
  let matched = false;
  const lines = log.split('\n');
  for (const [i, line] of lines.entries()) {
    const move = /^([a-f0-9]+) HEAD@\{(\d+)\} checkout: moving from (\S+) to (\S+)$/.exec(line);
    const from = move?.[3] ?? / Branch: renamed refs\/heads\/(\S+) to refs\/heads\//.exec(line)?.[1];
    if (!from || from === move?.[4]) continue;
    previous.add(from);
    if (!created || !move || from !== ownership.branch || move[4] !== live || created.at < ownership.createdAt || created.at !== Number(move[2]) || created.tip !== move[1]) continue;
    // Only follow a fork directly from the hired branch. An explicit floor ref
    // at the same tip is indistinguishable from switching to an external branch.
    const prior = lines[i + 1]?.split(' ', 1)[0];
    matched = created.from === 'HEAD' ? prior === created.tip : !!prior && prior !== created.tip && created.tip === wt.base && created.from === ctx.currentBranch();
  }
  // A branch advanced outside this checkout need not appear in its HEAD log.
  if (!matched || !live || previous.has(live) || !created || !log.startsWith(`${created.current} `) || ownership.reflog !== branchLogIdentity(ctx.commonDir(), ownership.branch)) return { previous, secondary: false };
  // Git records the starting commit but not which checkout created the ref.
  // A detached floor HEAD is not a lasting reference to that commit.
  const floor = ctx.currentBranch();
  const retained = floor && floor !== ownership.branch && floor !== live ? [`refs/heads/${floor}`] : [];
  const unpublished = await ctx.git(['rev-list', '-1', created.tip, '--not', '--remotes', ...retained, '--']).catch(() => undefined);
  return { previous, secondary: unpublished === '' };
}
export async function sendHome(ctx: ExistingWorktrees, wt: WorktreeRef, cleanup: 'worktree' | 'all', ownership?: WorktreeOwnership): Promise<SentHome> {
  const cur = await ctx.followed(wt);
  const common = ownership && cleanup === 'all' ? ctx.commonDir() : undefined;
  const liveLog = branchLogIdentity(common, cur.branch);
  const hiredLog = cur.made ? branchLogIdentity(common, cur.made) : liveLog;
  let mode = cleanup;
  let gone = cur;
  let keptBranch: string | undefined;
  let keptWhy: string | undefined;
  if (mode === 'all' && ownership && (!ownership.reflog || ownership.reflog !== hiredLog)) {
    mode = 'worktree';
    keptBranch = cur.branch;
  } else if (mode === 'all' && cur.made)
    if (!(await ctx.hasBranch(cur.made))) void ((mode = 'worktree'), (keptBranch = cur.branch));
    else {
      const work = await ctx.wouldLose(cur.made, [cur.branch]);
      if (work) void ((keptBranch = cur.made), (keptWhy = work));
      if (ownership ? (await checkoutHistory(ctx, cur, ownership, cur.branch)).secondary : await ctx.madeSince(cur.branch, cur.made)) {
        if (work) gone = { ...cur, made: undefined };
      } else if (work) mode = 'worktree';
      else void ((gone = { ...cur, branch: cur.made, made: undefined }), (keptBranch = undefined), (keptWhy = undefined));
    }
  else if (mode === 'worktree') keptBranch = cur.branch;
  const extra = mode === 'all' && gone.made && gone.made !== gone.branch ? gone.made : undefined;
  const kept = keptBranch ? `${mode === 'all' ? ', and' : ' and'} kept branch ${keptBranch}${keptWhy ? ` — it has ${keptWhy}` : ''}` : '';
  const note = mode === 'all' ? `worktree and branch ${gone.branch}${kept}` : `worktree${kept}`;
  try {
    if (gone.path) {
      const abs = path.join(ctx.dir, gone.path);
      if (existsSync(abs)) {
        if (!linkedCheckout(abs, ctx.commonDir())) throw new Error('could not verify the worktree belongs to this repository');
        try {
          await ctx.git(['worktree', 'remove', '--force', '--force', abs]);
        } catch (err) {
          if (!ctx.owns(abs)) throw err;
          await rm(abs, { recursive: true, force: true });
        }
      }
    }
    await ctx.git(['worktree', 'prune']);
    if (mode === 'all') {
      const expected = gone.branch === cur.branch ? liveLog : hiredLog;
      if (ownership && (!expected || branchLogIdentity(common, gone.branch) !== expected)) return { note: `worktree and kept unverified branch ${gone.branch}` };
      await ctx.git(['branch', '-D', gone.branch]);
      if (extra && (!ownership || branchLogIdentity(common, extra) === hiredLog)) await ctx.git(['branch', '-D', extra]).catch(() => undefined);
    }
    return { note };
  } catch (err) {
    return { error: gitError(err) };
  }
}
export async function removeClean(ctx: ExistingWorktrees, wt: WorktreeRef, keepBranch: boolean, home = ctx.dir, ownership?: WorktreeOwnership): Promise<SentHome> {
  try {
    const cur = await ctx.followed(wt);
    if (!cur.path || !within(path.join(real(home), WORKTREES_DIR), real(path.resolve(ctx.dir, cur.path)))) throw new Error('refusing to remove the main checkout or a worktree outside the owning office');
    const abs = path.resolve(ctx.dir, cur.path);
    if (!linkedCheckout(abs, ctx.commonDir())) throw new Error('could not verify the worktree belongs to this repository');
    if (!(await ctx.branchOf(cur))) throw new Error('keep a detached worktree until its commits are on a local branch');
    if (await ctx.git(['status', '--porcelain', '--untracked-files=normal'], abs)) throw new Error('worktree has uncommitted changes; commit them or keep the worktree');
    let expected = ownership?.reflog;
    if (ownership && !keepBranch && cur.made && (await checkoutHistory(ctx, cur, ownership, cur.branch)).secondary) expected = branchLogIdentity(ctx.commonDir(), cur.branch);
    await ctx.git(['worktree', 'remove', abs]);
    if (!keepBranch) {
      if (ownership && (!expected || expected !== branchLogIdentity(ctx.commonDir(), cur.branch))) return { note: `Removed worktree; kept unverified branch ${cur.branch}` };
      if (cur.branch === ctx.currentBranch() || (ownership?.existing.includes(cur.branch) && cur.branch !== ownership.branch)) return { note: `Removed worktree; kept pre-existing branch ${cur.branch}` };
      try {
        await ctx.git(['branch', '-d', cur.branch]);
      } catch {
        return { note: `Removed worktree; kept branch ${cur.branch} because Git refused safe deletion` };
      }
    }
    return { note: `Removed worktree${keepBranch ? `; kept branch ${cur.branch}` : ` and branch ${cur.branch}`}` };
  } catch (err) {
    return { error: gitError(err) };
  }
}
export async function dismiss(ctx: ExistingWorktrees, wt: WorktreeRef, home = ctx.dir, ownership?: WorktreeOwnership): Promise<string | undefined> {
  try {
    if (!wt.path) throw new Error('the worker has no owned worktree folder');
    const abs = path.resolve(ctx.dir, wt.path);
    if (!within(path.join(real(home), WORKTREES_DIR), real(abs))) throw new Error('refusing to delete a worktree outside the owning office');
    if (existsSync(abs) && !linkedCheckout(abs, ctx.commonDir())) throw new Error('could not verify the worktree belongs to this repository');
    const branches = new Map<string, string>();
    const common = ctx.commonDir();
    if (ownership?.reflog) {
      const live = existsSync(abs) ? await ctx.branchOf(wt) : undefined;
      // A switch can leave the hired branch behind under a new name. Only inspect HEAD
      // history in that case, never scan every branch's reflog on the usual path.
      const { previous, secondary } = await checkoutHistory(ctx, wt, ownership, live);
      const candidates = previous.add(ownership.branch).add(wt.branch);
      if (live) candidates.add(live);
      for (const branch of candidates) {
        if (ownership.existing.includes(branch)) continue;
        const identity = branchLogIdentity(common, branch);
        if (!identity) continue;
        if (identity === ownership.reflog || (secondary && branch === live)) branches.set(branch, identity);
      }
    }
    if (existsSync(abs))
      try {
        await ctx.git(['worktree', 'remove', '--force', '--force', abs]);
      } catch (err) {
        if (!within(path.join(real(home), WORKTREES_DIR), real(abs))) throw err;
        await rm(abs, { recursive: true, force: true });
      }
    await ctx.git(['worktree', 'prune']);
    const errors: string[] = [];
    for (const [branch, identity] of branches) {
      if (branch === ctx.currentBranch() || identity !== branchLogIdentity(common, branch)) continue;
      try {
        await ctx.git(['branch', '-D', branch]);
      } catch (err) {
        errors.push(`${branch}: ${gitError(err)}`);
      }
    }
    return errors.length ? errors.join('; ') : undefined;
  } catch (err) {
    return gitError(err);
  }
}
export async function list(ctx: ExistingWorktrees): Promise<{ worktrees: ListedWorktree[]; branches: string[]; strays: string[]; elsewhere: Map<string, string> }> {
  const home = path.join(ctx.root, WORKTREES_DIR);
  const worktrees: ListedWorktree[] = [];
  const elsewhere = new Map<string, string>();
  let cur: ListedWorktree | undefined;
  let abs = '';
  for (const line of (await ctx.git(['worktree', 'list', '--porcelain'])).split('\n')) {
    if (line.startsWith('worktree ')) {
      void ((abs = real(line.slice('worktree '.length))), (cur = within(home, abs) ? { path: path.relative(ctx.root, abs), head: '' } : undefined));
      if (cur) worktrees.push(cur);
    } else if (cur && line.startsWith('HEAD ')) cur.head = line.slice('HEAD '.length);
    else if (line.startsWith('branch ')) {
      const branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
      if (cur) cur.branch = branch;
      else if (branch.startsWith(BRANCH_PREFIX)) elsewhere.set(branch, abs);
    }
  }
  const branches = (await ctx.git(['for-each-ref', '--format=%(refname:short)', `refs/heads/${BRANCH_PREFIX}`])).split('\n').filter(Boolean);
  const known = worktrees.map((w) => path.join(ctx.root, w.path));
  const strays = existsSync(home)
    ? readdirSync(home)
        .map((n) => path.join(home, n))
        .filter((p) => !known.some((k) => k === p || within(p, k)) && isDir(p))
        .map((p) => path.relative(ctx.root, p))
    : [];
  return { worktrees, branches, strays, elsewhere };
}
