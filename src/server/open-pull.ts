import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Worktrees } from './worktrees.js';
const execFileP = promisify(execFile);
export type PullBaseFacts = { from?: string; configured?: string; current?: string; defaultBranch?: string };
export const choosePullBase = (trees: Worktrees, head: string, facts: PullBaseFacts): Promise<string | undefined> => trees.pushedBranch([facts.from, facts.configured, facts.current, facts.defaultBranch], head);
export const checkoutDirty = async (cwd: string): Promise<boolean> => (await git(['status', '--porcelain=v1', '-z', '-uall'], cwd)) !== '';
export async function pushBranch(cwd: string, head: string, timeoutMs: number): Promise<void> {
  const remotes = (await git(['remote'], cwd)).split('\n').filter(Boolean);
  const remote = remotes.includes('origin') ? 'origin' : remotes[0];
  if (!remote) throw new Error('This project has no git remote to push to');
  await git(['push', '-u', remote, head], cwd, timeoutMs);
}
function git(args: string[], cwd: string, timeout = 30_000): Promise<string> {
  return execFileP('git', args, { cwd, encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 }).then(
    ({ stdout }) => stdout.replace(/\n$/, ''),
    (err: { stderr?: string; message?: string; killed?: boolean }) => {
      if (err.killed) throw new Error(`git ${args[0]} took more than ${Math.round(timeout / 1000)}s and was stopped`);
      const line = String(err.stderr || err.message || err)
        .trim()
        .split('\n')
        .filter(Boolean)
        .pop();
      throw new Error(line || `git ${args[0]} failed`);
    },
  );
}
