import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { WORKSPACE_FILES, WORKTREES_DIR, Worktrees, describeWork, gitError } from './worktrees.js';
const HELP = `droid-office prune — remove leftover worker worktrees and branches

Usage:
  droid-office prune [dir] [options]

Removes the worktrees under ${WORKTREES_DIR}/ and the office/* branches that
no worker of the office in [dir] (default: current directory) uses any more.
Anything with uncommitted changes, or with commits that no remote has, is kept
and listed, so nothing is lost by accident. Only workers recorded by the office
are protected; processes running outside the office are not checked, so stop
them before pruning.
A worker across several projects has
worktrees of them in its own floor's workspace: they're kept while the office
there still lists it, and pruning each project clears them out after.

Options:
  -n, --dry-run   Show what would be removed and change nothing
  -f, --force     Remove leftovers even when they hold work
  -h, --help      Show this help
`;
type SavedWorker = { name?: string; worktree?: { path: string; branch: string; base?: string; made?: string }; repos?: { path?: string; branch?: string }[] };
function savedWorkers(dir: string): SavedWorker[] {
  try {
    const saved = JSON.parse(readFileSync(path.join(dir, '.droid-office', 'workers.json'), 'utf8'));
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}
function workspaceLeft(abs: string): 'empty' | string[] | undefined {
  let names: string[];
  try {
    names = readdirSync(abs);
  } catch {
    return undefined;
  }
  const trees = names.filter((n) => existsSync(path.join(abs, n, '.git')));
  return trees.length ? trees : names.every((n) => WORKSPACE_FILES.has(n) && statSync(path.join(abs, n)).isFile()) ? 'empty' : undefined;
}
export async function prune(argv: string[]): Promise<number> {
  let dir = process.cwd();
  let dryRun = false;
  let force = false;
  for (const a of argv)
    if (a === '-h' || a === '--help') return process.stdout.write(HELP), 0;
    else if (a === '-n' || a === '--dry-run') dryRun = true;
    else if (a === '-f' || a === '--force') force = true;
    else if (a.startsWith('-')) return console.error(`droid-office prune: unknown option ${a}\n`), process.stderr.write(HELP), 2;
    else dir = path.resolve(a);
  if (!existsSync(dir)) return console.error(`droid-office prune: directory not found: ${dir}`), 2;
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], { cwd: dir, stdio: 'ignore' });
  } catch {
    return console.error(`droid-office prune: not a git repository: ${dir}`), 1;
  }
  const ownerOfBranch = new Map<string, string>();
  const ownerOfPath = new Map<string, string>();
  for (const w of savedWorkers(dir)) {
    if (!w.worktree) continue;
    ownerOfBranch.set(w.worktree.branch, w.name ?? 'a worker');
    if (w.worktree.made) ownerOfBranch.set(w.worktree.made, w.name ?? 'a worker');
    ownerOfPath.set(path.normalize(w.worktree.path), w.name ?? 'a worker');
    if (w.repos?.length) ownerOfPath.set(path.normalize(path.dirname(w.worktree.path)), w.name ?? 'a worker');
  }
  const trees = new Worktrees(dir);
  const { worktrees, branches, strays, elsewhere } = await trees.list();
  const emptied = new Set<string>();
  let removed = 0;
  let kept = 0;
  const line = (status: string, what: string, why: string) => console.log(`  ${status.padEnd(12)} ${what.padEnd(32)} ${why}`);
  const keep = (what: string, why: string) => void (kept++, line('kept', what, why));
  const drop = async (what: string, why: string, act: () => Promise<string | undefined>) => {
    const err = dryRun ? undefined : await act();
    if (err) void (kept++, line('failed', what, err));
    else void (removed++, line(dryRun ? 'would remove' : 'removed', what, why));
  };
  console.log(`\n  droid-office prune — ${dir}${dryRun ? ' (dry run)' : ''}\n`);
  const withWorktree = new Set<string>();
  for (const wt of worktrees) {
    if (wt.branch) withWorktree.add(wt.branch);
    const ref = { path: wt.path, branch: wt.branch ?? wt.head };
    const label = wt.branch ?? `${wt.path} (detached)`;
    const owner = (wt.branch && ownerOfBranch.get(wt.branch)) || ownerOfPath.get(path.normalize(wt.path));
    if (owner) {
      keep(label, `${owner}'s — send ${owner} home from the office to clean it up`);
      continue;
    }
    const work = describeWork(await trees.inspect(ref));
    if (work && !force) {
      keep(label, `${work} — --force removes it anyway`);
      continue;
    }
    await drop(label, work ? `${work} (forced)` : 'clean, nothing unpushed', async () => (await trees.sendHome(ref, wt.branch ? 'all' : 'worktree')).error);
    if (path.dirname(path.normalize(wt.path)) !== path.normalize(WORKTREES_DIR)) emptied.add(path.dirname(wt.path));
  }
  for (const [branch, abs] of elsewhere) {
    withWorktree.add(branch);
    const at = abs.lastIndexOf(`${path.sep}${WORKTREES_DIR}${path.sep}`);
    if (at < 0) {
      keep(branch, `checked out at ${abs}`);
      continue;
    }
    const office = abs.slice(0, at);
    const owner = savedWorkers(office).find((w) => w.worktree?.branch === branch || w.repos?.some((r) => r.branch === branch));
    if (owner) {
      const name = owner.name ?? 'a worker';
      keep(branch, `${name}'s, in ${abs} — send ${name} home from the office there to clean it up`);
      continue;
    }
    const ref = { path: path.relative(dir, abs), branch };
    const work = describeWork(await trees.inspect(ref));
    if (work && !force) {
      keep(branch, `${work}, in ${abs} — --force removes it anyway`);
      continue;
    }
    await drop(branch, `${work ? `${work} (forced)` : 'clean, nothing unpushed'}, in ${abs}`, async () => (await trees.sendHome(ref, 'all')).error);
  }
  for (const branch of branches) {
    if (withWorktree.has(branch)) continue;
    const owner = ownerOfBranch.get(branch);
    if (owner) {
      keep(branch, `${owner}'s — its worktree is gone, but the office still lists the worker`);
      continue;
    }
    const work = describeWork(await trees.inspect({ branch }));
    if (work && !force) {
      keep(branch, `${work} — --force removes it anyway`);
      continue;
    }
    await drop(branch, work ? `${work} (forced); its worktree was already gone` : 'branch only, its worktree was already gone', async () => (await trees.sendHome({ branch }, 'all')).error);
  }
  for (const rel of [...strays, ...[...emptied].filter((e) => !strays.includes(e) && workspaceLeft(path.join(dir, e)) === 'empty')]) {
    const owner = ownerOfPath.get(path.normalize(rel));
    if (owner) {
      keep(rel, `${owner}'s folder`);
      continue;
    }
    const left = workspaceLeft(path.join(dir, rel));
    if (Array.isArray(left)) {
      keep(rel, `a workspace with worktrees of other projects in it (${left.join(', ')}) — run droid-office prune in those projects`);
      continue;
    }
    if (left === 'empty') {
      await drop(rel, 'an empty workspace', async () => {
        try {
          return await rm(path.join(dir, rel), { recursive: true, force: true }), undefined;
        } catch (err) {
          return gitError(err);
        }
      });
      continue;
    }
    if (!force) {
      keep(rel, 'a folder git does not list as a worktree — --force deletes it');
      continue;
    }
    await drop(rel, 'a folder git did not list as a worktree (forced)', async () => {
      try {
        return await rm(path.join(dir, rel), { recursive: true, force: true }), undefined;
      } catch (err) {
        return gitError(err);
      }
    });
  }
  if (!worktrees.length && !branches.length && !strays.length && !elsewhere.size) console.log(`  nothing under ${WORKTREES_DIR}/ and no office/* branches — all clean`);
  return console.log(`\n  ${removed} ${dryRun ? 'to remove' : 'removed'}, ${kept} kept.\n`), 0;
}
