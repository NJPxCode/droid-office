import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { cp, lstat, mkdir } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { LostBranch, WorktreeState } from '../shared/protocol.js';
import { FloorCheckout } from './worktrees/checkout.js';
import { dismiss, inspect, list, removeClean, sendHome, wouldLose, type ExistingWorktrees } from './worktrees/existing.js';
import { branchLogIdentity, BRANCH_PREFIX, WORKTREES_DIR, gitError, real, resolveGitDirs, within } from './worktrees/paths.js';
import type { ListedWorktree, SentHome, WorktreeOwnership, WorktreeRef, WorktreeStart } from './worktrees/types.js';
export type { WorktreeCleanup, WorktreeState } from '../shared/protocol.js';
export { WORKSPACE_FILES, WORKTREES_DIR, describeWork, gitError, workspaceOf } from './worktrees/paths.js';
export type { Freshened, ListedWorktree, SentHome, WorktreeOwnership, WorktreeRef, WorktreeStart } from './worktrees/types.js';
const execFileP = promisify(execFile);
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
  private planAdd(slug: string, sub: string | undefined, root: string, start: WorktreeStart, requestedBranch?: string, lock?: string) {
    const { base, from, note } = this.startOf(start);
    const rel = path.join(WORKTREES_DIR, slug, sub ?? '');
    const branch = requestedBranch ?? `${BRANCH_PREFIX}${slug}`;
    const fastSafeBranch = !requestedBranch && /^[a-z0-9][a-z0-9._-]*$/i.test(slug) && !slug.includes('..') && !slug.endsWith('.lock') && !slug.endsWith('.');
    if (!fastSafeBranch) this.gitSync(['check-ref-format', '--branch', branch]);
    const dir = path.resolve(root, rel);
    const options = [...(lock ? ['--lock', '--reason', lock] : []), '-b', branch, dir, base];
    // Multi-project hires already run one checkout per repository concurrently.
    const args = sub && lock ? ['worktree', 'add', ...options] : this.addArgs(...options);
    return { args, ref: { path: rel, branch, base, from, note }, dir };
  }
  create(slug: string, sub?: string, root = this.dir, start: WorktreeStart = 'checkout', requestedBranch?: string) {
    try {
      const { args, ref } = this.planAdd(slug, sub, root, start, requestedBranch);
      this.gitSync(args);
      return ref;
    } catch (err) {
      return `Could not create a git worktree: ${gitError(err)}`;
    }
  }
  async addForHire(slug: string, start: WorktreeStart, sub?: string, home = this.dir, branch?: string) {
    try {
      // A failing post-checkout hook leaves a registered worktree. Only roll back our own add.
      const lock = `Droid Office hire ${randomUUID()}`;
      const { args, ref, dir } = this.planAdd(slug, sub, home, start, branch, lock);
      if (existsSync(dir)) throw new Error(`The folder ${dir} already exists`);
      const failure = await this.git(args).then(() => undefined, gitError);
      const dirs = resolveGitDirs(dir);
      if (!dirs || real(dirs.commonDir) !== this.commonDir()) throw new Error(failure ?? `Could not verify the checkout at ${dir}`);
      const file = path.join(dirs.gitDir, 'locked');
      const reason = existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined;
      if (reason === lock) await this.git(['worktree', 'unlock', dir]);
      else if (failure || reason !== undefined) throw new Error(failure ?? `Kept the locked worktree at ${dir}`);
      if (failure) {
        const kept = await this.cancelHire(ref, home);
        return `Could not create a git worktree: ${failure}${kept ? `. ${kept}` : ''}`;
      }
      return ref;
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
  async fork(slug: string, source: string, sub?: string, root = this.dir) {
    let made: Exclude<ReturnType<Worktrees['create']>, string> | undefined;
    const git = async (args: string[], cwd = source, input?: Buffer) => {
      const run = execFileP('git', args, { cwd, encoding: 'buffer', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 64 * 1024 * 1024, timeout: 20_000 });
      // A rejected patch can close the pipe early. Report Git's stderr in that case.
      run.child.stdin?.on('error', () => {}).end(input);
      return (await run).stdout;
    };
    try {
      const at = this.resolve('HEAD', source);
      const dirs = resolveGitDirs(source);
      if (!at || !dirs || real(dirs.commonDir) !== this.commonDir()) return 'The source is not a worktree of this repository';
      const index = path.join(dirs.gitDir, 'index');
      const before = statSync(index, { bigint: true, throwIfNoEntry: false });
      const validateSource = async () => {
        if ((await this.git(['rev-parse', 'HEAD'], source)) !== at.commit) throw new Error('The source commit changed during the fork');
        const now = statSync(index, { bigint: true, throwIfNoEntry: false });
        if (now?.ino !== before?.ino || now?.ctimeNs !== before?.ctimeNs || now?.size !== before?.size) throw new Error('The source index changed during the fork');
      };
      if ((await git(['ls-files', '--unmerged'])).length) return 'Resolve the source worktree conflicts before forking';
      // Inspect Git's mode records from the same scan as the patch. With -z, a double NUL
      // separates those records from the patch, even for filenames containing newlines.
      const patch = async (...args: string[]) => {
        const diff = await git(['diff', ...args, '--raw', '-z', '--patch', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', '--', '.', ':(exclude).droid-office']);
        if (!diff.length) return diff;
        const end = diff.indexOf('\0\0');
        if (end < 0) throw new Error('Missing patch after Git diff records');
        const records = diff.toString('utf8', 0, end).split('\0');
        for (let i = 0; i < records.length; i += / [RC]\d+$/.test(records[i]) ? 3 : 2) {
          if (/^:(?:160000 |\d{6} 160000 )/.test(records[i])) throw new Error('Commit or clean up submodule changes before forking');
        }
        return diff.subarray(end + 2);
      };
      const [staged, unstaged, files] = await Promise.all([patch('--cached', at.commit), patch(), git(['ls-files', '--others', '--exclude-standard', '-z'])]);
      const untracked = files
        .toString()
        .split('\0')
        .filter((f) => f && f !== '.droid-office' && !f.startsWith('.droid-office/'));
      const result = await this.addForHire(slug, at, sub, root);
      if (typeof result === 'string') return result;
      made = result;
      const target = path.resolve(root, made.path);
      if (staged.length) await git(['apply', '--index', '--binary', '-'], target, staged);
      if (unstaged.length) await git(['apply', '--binary', '-'], target, unstaged);
      for (const file of untracked) {
        const dest = path.join(target, file);
        let parent = target;
        for (const part of file.split('/').slice(0, -1)) {
          parent = path.join(parent, part);
          try {
            await mkdir(parent);
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || !(await lstat(parent)).isDirectory()) throw err;
          }
        }
        await cp(path.join(source, file), dest, { dereference: false, verbatimSymlinks: true, errorOnExist: true, force: false });
      }
      await validateSource();
      return { ...made, validateSource };
    } catch (err) {
      const kept = made && (await this.cancelHire(made, root));
      return [`Could not fork the git worktree: ${gitError(err)}`, kept].filter(Boolean).join('. ');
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
    const [a, b] = await Promise.all([this.creation(branch), this.creation(than)]);
    return !!a && !!b && a.at >= b.at;
  }
  private async creation(branch: string) {
    const log = await this.git(['log', '-g', '--date=unix', '--format=%H %gd %gs', `refs/heads/${branch}`, '--']).catch(() => '');
    const first = /^([a-f0-9]+) \S+@\{(\d+)\} branch: Created from /.exec(log.slice(log.lastIndexOf('\n') + 1));
    return first ? { tip: first[1], at: Number(first[2]) } : undefined;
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
      reflog: branchLogIdentity(this.commonDir(), branch),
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
  inspect(wt: WorktreeRef, landed?: string, fresh = false): Promise<WorktreeState> {
    return inspect(this.existing, wt, landed, fresh);
  }
  async canPrune(wt: WorktreeRef): Promise<boolean> {
    if (!wt.path) return false;
    const abs = path.resolve(this.dir, wt.path);
    try {
      // Team dismissal delegates branch safety to git branch -d. Walking every
      // local and remote commit here only delays stopping the worker.
      const [head, known, dirty] = await Promise.all([
        this.git(['rev-parse', '--git-common-dir', '--abbrev-ref', 'HEAD'], abs),
        this.hasBranch(wt.branch),
        this.git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal'], abs),
      ]);
      const [dir, branch] = head.split('\n');
      return known && !dirty && !!branch && branch !== 'HEAD' && real(path.resolve(abs, dir)) === this.commonDir();
    } catch {
      return false;
    }
  }
  sendHome(wt: WorktreeRef, cleanup: 'worktree' | 'all', ownership?: WorktreeOwnership): Promise<SentHome> {
    return sendHome(this.existing, wt, cleanup, ownership);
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
    creation: (branch) => this.creation(branch),
    inspect: (wt) => this.inspect(wt),
    owns: (abs) => this.owns(abs),
  };
}
