import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import type { LostBranch, WorktreeState } from '../shared/protocol.js';
import { FloorCheckout } from './worktrees/checkout.js';
import { dismiss, inspect, list, removeClean, sendHome, wouldLose, type ExistingWorktrees } from './worktrees/existing.js';
import { BRANCH_PREFIX, WORKTREES_DIR, gitError, real, resolveGitDirs, within } from './worktrees/paths.js';
import type { ListedWorktree, SentHome, WorktreeOwnership, WorktreeRef, WorktreeStart } from './worktrees/types.js';
export type { WorktreeCleanup, WorktreeState } from '../shared/protocol.js';
export { WORKSPACE_FILES, WORKTREES_DIR, describeWork, gitError, workspaceOf } from './worktrees/paths.js';
export type { Freshened, ListedWorktree, SentHome, WorktreeOwnership, WorktreeRef, WorktreeStart } from './worktrees/types.js';
export class Worktrees extends FloorCheckout {
  constructor(dir: string, plain = false) {
    super(dir, plain);
  }
  private addArgs(...args: string[]): string[] {
    // Git defaults to serial checkout. Leave explicit settings and the small-checkout threshold alone.
    const workers = Math.min(4, availableParallelism());
    const add = ['worktree', 'add', ...args];
    if (workers === 1 || this.gitSync(['config', '--default', '', '--get', 'checkout.workers'])) return add;
    return ['-c', `checkout.workers=${workers}`, ...add];
  }
  create(slug: string, sub?: string, root = this.dir, start: WorktreeStart = 'checkout', requestedBranch?: string): (Required<Omit<WorktreeRef, 'made'>> & { from?: string; note?: string }) | string {
    const made = this.createOwned(slug, sub, root, start, requestedBranch);
    if (typeof made === 'string') return made;
    const { ownership: _ownership, ...ref } = made;
    return ref;
  }
  private planAdd(slug: string, sub: string | undefined, root: string, start: WorktreeStart, requestedBranch?: string, lock?: string) {
    const { base, from, note, existingHeads } = this.startOf(start);
    const rel = path.join(WORKTREES_DIR, slug, sub ?? '');
    const branch = requestedBranch ?? `${BRANCH_PREFIX}${slug}`;
    const fastSafeBranch = !requestedBranch && /^[a-z0-9][a-z0-9._-]*$/i.test(slug) && !slug.includes('..') && !slug.endsWith('.lock') && !slug.endsWith('.');
    if (!fastSafeBranch) this.gitSync(['check-ref-format', '--branch', branch]);
    const dir = path.resolve(root, rel);
    const options = [...(lock ? ['--lock', '--reason', lock] : []), '-b', branch, dir, base];
    // Multi-project hires already run one checkout per repository concurrently.
    const args = sub && lock ? ['worktree', 'add', ...options] : this.addArgs(...options);
    const finish = () => {
      const ownership: WorktreeOwnership = existingHeads ? { branch, existing: existingHeads.filter((b) => b !== branch), createdAt: Math.floor(Date.now() / 1000) } : this.ownership(branch);
      return { path: rel, branch, base, from, note, ownership };
    };
    return { args, finish, dir };
  }
  createOwned(slug: string, sub?: string, root = this.dir, start: WorktreeStart = 'checkout', requestedBranch?: string) {
    try {
      const { args, finish } = this.planAdd(slug, sub, root, start, requestedBranch);
      this.gitSync(args);
      return finish();
    } catch (err) {
      return `Could not create a git worktree: ${gitError(err)}`;
    }
  }
  async addForHire(slug: string, start: WorktreeStart, sub?: string, home = this.dir) {
    try {
      // A failing post-checkout hook leaves a registered worktree. Only roll back our own add.
      const lock = `Droid Office hire ${randomUUID()}`;
      const { args, finish, dir } = this.planAdd(slug, sub, home, start, undefined, lock);
      if (existsSync(dir)) throw new Error(`The folder ${dir} already exists`);
      const failure = await this.git(args).then(() => undefined, gitError);
      const dirs = resolveGitDirs(dir);
      if (!dirs || real(dirs.commonDir) !== this.commonDir()) throw new Error(failure ?? `Could not verify the checkout at ${dir}`);
      const file = path.join(dirs.gitDir, 'locked');
      const reason = existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined;
      if (reason === lock) await this.git(['worktree', 'unlock', dir]);
      else if (failure || reason !== undefined) throw new Error(failure ?? `Kept the locked worktree at ${dir}`);
      if (failure) {
        const kept = await this.cancelHire(finish(), home);
        return `Could not create a git worktree: ${failure}${kept ? `. ${kept}` : ''}`;
      }
      return finish();
    } catch (err) {
      return `Could not create a git worktree: ${gitError(err)}`;
    }
  }
  async cancelHire(wt: { path: string; branch: string; base: string }, home = this.dir): Promise<string | undefined> {
    const dir = path.resolve(home, wt.path);
    try {
      const dirs = resolveGitDirs(dir);
      if (!within(path.join(real(home), WORKTREES_DIR), real(dir)) || !dirs || real(dirs.commonDir) !== this.commonDir()) return `Kept the changed worktree at ${wt.path}`;
      if ((await this.branchOf({ ...wt, path: path.relative(this.dir, dir) })) !== wt.branch || (await this.git(['rev-parse', 'HEAD'], dir)) !== wt.base) return `Kept the changed worktree at ${wt.path}`;
      // Never force-remove a checkout: post-checkout hooks may have written files or commits.
      if (await this.git(['status', '--porcelain', '--ignored', '--untracked-files=all'], dir)) return `Kept the changed worktree at ${wt.path}`;
      await this.git(['worktree', 'remove', dir]);
      // A fetched base may be ahead of HEAD. Delete only the unused ref still at that exact commit.
      const ref = `refs/heads/${wt.branch}`;
      if (await this.git(['for-each-ref', '--format=%(worktreepath)%(symref)', ref])) return `Kept branch ${wt.branch} because it is in use`;
      await this.git(['update-ref', '--no-deref', '-d', ref, wt.base]);
    } catch (err) {
      return `Could not finish cleanup of ${wt.branch}: ${gitError(err)}`;
    }
  }
  fork(slug: string, source: string, sub?: string, root = this.dir): ReturnType<Worktrees['create']> {
    let made: Exclude<ReturnType<Worktrees['create']>, string> | undefined;
    const git = (args: string[], cwd = source, input?: Buffer) => execFileSync('git', args, { cwd, input, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 64 * 1024 * 1024, timeout: 20_000, stdio: ['pipe', 'pipe', 'pipe'] });
    try {
      const at = this.resolve('HEAD', source);
      if (!at || new Worktrees(source).commonDir() !== this.commonDir()) return 'The source is not a worktree of this repository';
      if (git(['diff', '--name-only', '--diff-filter=U']).length) return 'Resolve the source worktree conflicts before forking';
      const gitlinks = [git(['diff', '--cached', '--raw', 'HEAD', '--ignore-submodules=none']), git(['diff', '--raw', '--ignore-submodules=none'])];
      if (gitlinks.some((diff) => /^:.*160000/m.test(diff.toString()))) return 'Commit or clean up submodule changes before forking';
      const options = ['--binary', '--full-index', '--no-ext-diff', '--no-textconv'];
      const staged = git(['diff', '--cached', ...options, at.commit, '--', '.', ':(exclude).droid-office']);
      const unstaged = git(['diff', ...options, '--', '.', ':(exclude).droid-office']);
      const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'])
        .toString()
        .split('\0')
        .filter((f) => f && f !== '.droid-office' && !f.startsWith('.droid-office/'));
      const result = this.create(slug, sub, root, at);
      if (typeof result === 'string') return result;
      made = result;
      const target = path.resolve(root, made.path);
      if (staged.length) git(['apply', '--index', '--binary', '-'], target, staged);
      if (unstaged.length) git(['apply', '--binary', '-'], target, unstaged);
      for (const file of untracked) {
        const dest = path.join(target, file);
        void (mkdirSync(path.dirname(dest), { recursive: true }), cpSync(path.join(source, file), dest, { dereference: false, verbatimSymlinks: true, errorOnExist: true, force: false }));
      }
      return made;
    } catch (err) {
      let cleanup = '';
      if (made)
        try {
          void (this.gitSync(['worktree', 'remove', '--force', path.resolve(root, made.path)]), this.gitSync(['branch', '-D', made.branch]));
        } catch (error) {
          cleanup = `; could not clean up the incomplete fork: ${gitError(error)}`;
        }
      return `Could not fork the git worktree: ${gitError(err)}${cleanup}`;
    }
  }
  async branchOf(wt: WorktreeRef): Promise<string | undefined> {
    if (!wt.path) return undefined;
    const abs = path.join(this.dir, wt.path);
    if (!existsSync(abs)) return undefined;
    const b = await this.git(['rev-parse', '--abbrev-ref', 'HEAD'], abs).catch(() => '');
    return b && b !== 'HEAD' ? b : undefined;
  }
  async madeSince(branch: string, than: string): Promise<boolean> {
    const [a, b] = await Promise.all([this.createdAt(branch), this.createdAt(than)]);
    return a !== undefined && b !== undefined && a >= b;
  }
  private async createdAt(branch: string): Promise<number | undefined> {
    const log = await this.git(['log', '-g', '--date=unix', '--format=%gd %gs', `refs/heads/${branch}`, '--']).catch(() => '');
    const first = /@\{(\d+)\} branch: Created from /.exec(log.split('\n').filter(Boolean).pop() ?? '');
    return first ? Number(first[1]) : undefined;
  }
  branchState(branch: string): LostBranch {
    const has = (ref: string) => {
      try {
        return this.gitSync(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]), true;
      } catch {
        return false;
      }
    };
    return has(`refs/heads/${branch}`) ? 'here' : has(`refs/remotes/origin/${branch}`) ? 'origin' : 'gone';
  }
  async restore(wt: WorktreeRef): Promise<{ from: LostBranch } | { error: string }> {
    if (!wt.path) return { error: 'it has no folder to put back' };
    const abs = path.join(this.dir, wt.path);
    try {
      await this.git(['worktree', 'prune']);
      const from = this.branchState(wt.branch);
      if (from === 'here') await this.git(this.addArgs(abs, wt.branch));
      else if (from === 'origin') await this.git(this.addArgs('-b', wt.branch, abs, `refs/remotes/origin/${wt.branch}`));
      else {
        const base =
          wt.base &&
          (await this.git(['cat-file', '-e', `${wt.base}^{commit}`]).then(
            () => true,
            () => false,
          ))
            ? wt.base
            : 'HEAD';
        await this.git(this.addArgs('-b', wt.branch, abs, base));
      }
      return { from };
    } catch (err) {
      return { error: gitError(err) };
    }
  }
  async hasBranch(branch: string): Promise<boolean> {
    return this.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(
      () => true,
      () => false,
    );
  }
  ownership(branch: string): WorktreeOwnership {
    return {
      branch,
      existing: this.gitSync(['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
        .split('\n')
        .filter((b) => b && b !== branch),
      createdAt: Math.floor(Date.now() / 1000),
    };
  }
  async renamedTo(from: string, branch: string): Promise<boolean> {
    const log = await this.git(['log', '-g', '--format=%gs', `refs/heads/${branch}`, '--']).catch(() => '');
    return log.split('\n').includes(`Branch: renamed refs/heads/${from} to refs/heads/${branch}`);
  }
  async followed(wt: WorktreeRef): Promise<WorktreeRef> {
    const live = await this.branchOf(wt);
    if (!live) return wt;
    let made = wt.made ?? (live === wt.branch ? undefined : wt.branch);
    if (made === live || (made && (await this.renamedTo(made, live)))) made = undefined;
    return live === wt.branch && made === wt.made ? wt : { ...wt, branch: live, made };
  }
  wouldLose(branch: string, besides: string[] = []): Promise<string> {
    return wouldLose(this.existing, branch, besides);
  }
  inspect(wt: WorktreeRef, landed?: string): Promise<WorktreeState> {
    return inspect(this.existing, wt, landed);
  }
  sendHome(wt: WorktreeRef, cleanup: 'worktree' | 'all'): Promise<SentHome> {
    return sendHome(this.existing, wt, cleanup);
  }
  removeClean(wt: WorktreeRef, keepBranch: boolean, home = this.dir, ownership?: WorktreeOwnership): Promise<SentHome> {
    return removeClean(this.existing, wt, keepBranch, home, ownership);
  }
  dismiss(wt: WorktreeRef, home = this.dir, ownership?: WorktreeOwnership): Promise<string | undefined> {
    return dismiss(this.existing, wt, home, ownership);
  }
  list(): Promise<{ worktrees: ListedWorktree[]; branches: string[]; strays: string[]; elsewhere: Map<string, string> }> {
    return list(this.existing);
  }
  owns(abs: string): boolean {
    return within(path.join(this.root, WORKTREES_DIR), real(abs));
  }
  private readonly existing: ExistingWorktrees = {
    dir: this.dir,
    root: this.root,
    git: (args, cwd) => this.git(args, cwd),
    currentBranch: () => this.currentBranch(),
    commonDir: () => this.commonDir(),
    hasBranch: (branch) => this.hasBranch(branch),
    branchOf: (wt) => this.branchOf(wt),
    followed: (wt) => this.followed(wt),
    wouldLose: (branch, besides) => this.wouldLose(branch, besides),
    madeSince: (branch, than) => this.madeSince(branch, than),
    renamedTo: (from, branch) => this.renamedTo(from, branch),
    createdAt: (branch) => this.createdAt(branch),
    inspect: (wt) => this.inspect(wt),
    owns: (abs) => this.owns(abs),
  };
}
