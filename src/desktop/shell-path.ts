import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
const BEGIN = '__DROID_OFFICE_ENV_BEGIN__';
const END = '__DROID_OFFICE_ENV_END__';
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SHELL_SESSION = new Set(['PWD', 'OLDPWD', 'SHLVL', '_', 'ELECTRON_RUN_AS_NODE']);
export function fencedEnv(stdout: string): Record<string, string> | undefined {
  const start = stdout.lastIndexOf(BEGIN);
  const end = start < 0 ? -1 : stdout.indexOf(END, start + BEGIN.length);
  if (end < 0) return undefined;
  const env: Record<string, string> = {};
  for (const entry of stdout.slice(start + BEGIN.length, end).split('\0')) {
    const eq = entry.indexOf('=');
    const name = entry.slice(0, eq);
    if (eq > 0 && NAME.test(name)) env[name] = entry.slice(eq + 1);
  }
  return Object.keys(env).length ? env : undefined;
}
export function mergePath(...lists: (string | undefined)[]): string {
  const seen = new Set<string>();
  for (const list of lists) for (const dir of (list ?? '').split(path.delimiter)) if (dir) seen.add(dir);
  return [...seen].join(path.delimiter);
}
export const knownDirs = (home = os.homedir()) => [
  path.join(home, '.local', 'bin'),
  path.join(home, '.factory', 'bin'),
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  '/usr/local/bin',
  path.join(home, '.npm-global', 'bin'),
  path.join(home, '.bun', 'bin'),
  path.join(home, '.cargo', 'bin'),
  path.join(home, 'go', 'bin'),
  path.join(home, '.volta', 'bin'),
  path.join(home, '.asdf', 'shims'),
];
export const loginShellEnv = (shell: string, timeoutMs = 8000): Promise<Record<string, string> | undefined> =>
  new Promise((resolve) => execFile(shell, ['-ilc', `printf '%s' '${BEGIN}'; /usr/bin/env -0; printf '%s' '${END}'`], { timeout: timeoutMs, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (_e, stdout) => resolve(fencedEnv(stdout ?? ''))));
export function mergeEnv(env: NodeJS.ProcessEnv, login: Record<string, string> | undefined, home = os.homedir()): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const [k, v] of Object.entries(login ?? {})) if (!SHELL_SESSION.has(k)) out[k] = v;
  out.PATH = mergePath(login?.PATH, env.PATH, knownDirs(home).join(path.delimiter));
  if (!out.LANG && !out.LC_ALL && !out.LC_CTYPE) out.LANG = 'en_US.UTF-8';
  return out;
}
export const desktopEnv = async (env: NodeJS.ProcessEnv = process.env) => mergeEnv(env, await loginShellEnv(env.SHELL || '/bin/zsh'));
