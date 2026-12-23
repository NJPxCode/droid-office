import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { WorktreeState } from '../../shared/protocol.js';
export const WORKTREES_DIR = path.join('.droid-office', 'worktrees');
export const BRANCH_PREFIX = 'office/';
export const WORKSPACE_FILES = new Set(['AGENTS.md']);
// Git moves the branch log on rename, but recreates it on delete and reuse, even at the same tip.
export function branchLogIdentity(commonDir: string | undefined, branch: string): string | undefined {
  if (!commonDir) return;
  const log = statSync(path.join(commonDir, 'logs/refs/heads', branch), { bigint: true, throwIfNoEntry: false });
  if (log?.isFile() && log.birthtimeNs > 0n) return `${log.dev}:${log.ino}:${log.birthtimeNs}`;
}
export const workspaceOf = (info: { worktree?: { path: string }; repos?: unknown[] }): string | undefined => (!info.worktree ? undefined : info.repos?.length ? path.dirname(info.worktree.path) : info.worktree.path);
export function describeWork(s: WorktreeState): string {
  if (s.error) return `could not check it (${s.error})`;
  const parts: string[] = [];
  if (s.dirty) parts.push(`${s.dirty} uncommitted change${s.dirty === 1 ? '' : 's'}`);
  if (s.unpushed) parts.push(`${s.unpushed} unpushed commit${s.unpushed === 1 ? '' : 's'}`);
  return parts.join(', ');
}
export function gitError(err: unknown): string {
  const e = err as { stderr?: string; message?: string };
  return (
    String(e.stderr || e.message || err)
      .trim()
      .split('\n')
      .filter(Boolean)
      .pop() ?? 'git failed'
  );
}
export function gitRefusal(err: unknown): string {
  const lines = String((err as { stderr?: string }).stderr ?? '').split('\n');
  const i = lines.findIndex((l) => /^(error|fatal):/.test(l));
  if (i < 0) return gitError(err);
  const why = lines[i].replace(/^(error|fatal):\s*/, '').replace(/:$/, '');
  const files = lines
    .slice(i + 1)
    .filter((l) => l.startsWith('\t'))
    .map((l) => l.trim());
  return !files.length ? why : `${why}: ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
}
export function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}
export function within(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
export function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
// Check both directions. With a missing .git pointer Git can silently walk up
// to the floor checkout; a copied pointer may identify a different worker.
export function linkedCheckout(dir: string, common: string | undefined): boolean {
  const dirs = resolveGitDirs(dir);
  if (!dirs || real(dirs.commonDir) !== common) return false;
  try {
    const target = readFileSync(path.join(dirs.gitDir, 'gitdir'), 'utf8').trim();
    return real(path.resolve(dirs.gitDir, target)) === path.join(real(dir), '.git');
  } catch {
    return false;
  }
}
export function resolveGitDirs(dir: string): { gitDir: string; commonDir: string } | undefined {
  try {
    const dotGit = path.join(dir, '.git');
    const st = statSync(dotGit);
    if (st.isDirectory()) return { gitDir: dotGit, commonDir: dotGit };
    if (!st.isFile()) return undefined;
    const match = /^gitdir:\s*(.+)$/.exec(readFileSync(dotGit, 'utf8').trim());
    if (!match) return undefined;
    const gitDir = path.resolve(dir, match[1]);
    const commonFile = path.join(gitDir, 'commondir');
    const commonDir = existsSync(commonFile) ? path.resolve(gitDir, readFileSync(commonFile, 'utf8').trim()) : gitDir;
    return { gitDir, commonDir };
  } catch {
    return undefined;
  }
}
