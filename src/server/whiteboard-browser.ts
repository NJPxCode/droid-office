import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, BrowserContextOptions } from 'playwright-core';
import { runAsNode } from './workers.js';
const SHELL = 'chromium-headless-shell';
const INSTALL_ARGS = ['install', '--only-shell', 'chromium'];
const INSTALL_TIMEOUT_MS = 15 * 60_000;
const OUTPUT_TAIL = 4000;
export type BrowsersPathEnv = { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; home?: string };
export function browsersPath({ platform = process.platform, env = process.env, home = os.homedir() }: BrowsersPathEnv = {}): string {
  const override = env.DROID_OFFICE_BROWSERS_PATH?.trim();
  if (override) return path.resolve(override.startsWith('~') ? path.join(home, override.slice(1)) : override);
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA?.trim() || path.win32.join(home, 'AppData', 'Local');
    return path.win32.join(local, 'droid-office', 'browsers');
  }
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Caches', 'droid-office', 'browsers');
  const xdg = env.XDG_CACHE_HOME?.trim();
  return path.posix.join(xdg && path.posix.isAbsolute(xdg) ? xdg : path.posix.join(home, '.cache'), 'droid-office', 'browsers');
}
const require = createRequire(import.meta.url);
const packageDir = () => path.dirname(require.resolve('playwright-core/package.json'));
const playwrightCli = () => path.join(packageDir(), 'cli.js');
export type Pinned = { revision: string; version: string };
export function pinnedBrowser(): Pinned {
  const list = JSON.parse(readFileSync(path.join(packageDir(), 'browsers.json'), 'utf8')) as { browsers: { name: string; revision: string; browserVersion?: string }[] };
  const entry = list.browsers.find((b) => b.name === SHELL);
  if (!entry) throw new Error(`playwright-core lists no ${SHELL} to install`);
  return { revision: entry.revision, version: entry.browserVersion ?? '' };
}
export const revisionDir = (folder: string, revision: string): string => path.join(folder, `${SHELL.replace(/-/g, '_')}-${revision}`);
function findExecutable(dir: string): string | null {
  const name = process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell';
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name, name);
      if (entry.isDirectory() && existsSync(file)) return file;
    }
  } catch {}
  return null;
}
export type BrowserErrorKind = 'not-installed' | 'download-failed' | 'missing-libraries' | 'sandbox-blocked' | 'sandbox-root' | 'other';
export type BrowserFailure = { kind: BrowserErrorKind; summary: string; fix: string; detail: string; at: number };
export class BrowserError extends Error {
  readonly kind: BrowserErrorKind;
  readonly summary: string;
  readonly fix: string;
  readonly detail: string;
  constructor(f: Omit<BrowserFailure, 'at'>) {
    super(f.kind === 'other' ? f.detail : [f.summary, f.fix].filter(Boolean).join('\n\n'));
    void ((this.name = 'BrowserError'), (this.kind = f.kind), (this.summary = f.summary), (this.fix = f.fix), (this.detail = f.detail));
  }
}
export const installCommand = (): string => 'droid-office browser install';
export const installDepsCommand = (node = process.execPath, cli = playwrightCli()): string => `sudo "${node}" "${cli}" install-deps chromium`;
const apparmorCommand = (): string => ['droid-office browser apparmor-profile | sudo tee /etc/apparmor.d/droid-office-chromium', 'sudo apparmor_parser -r /etc/apparmor.d/droid-office-chromium'].join('\n');
export type Classify = { platform?: NodeJS.Platform; depsCommand?: string };
export function classifyLaunchError(message: string, { platform = process.platform, depsCommand }: Classify = {}): Omit<BrowserFailure, 'at'> {
  const detail = message.trim();
  if (/Executable doesn't exist/i.test(detail))
    return { kind: 'not-installed', summary: "Chromium isn't downloaded yet, so cards can't be rendered.", fix: `Download it (about 100 MB, no admin rights needed) with:\n  ${installCommand()}`, detail };
  if (/No usable sandbox|setuid sandbox|SUID sandbox|Failed to move to new namespace|user namespace|apparmor/i.test(detail) && platform === 'linux')
    return {
      kind: 'sandbox-blocked',
      summary: "Chromium's sandbox is blocked: this Linux restricts unprivileged user namespaces (Ubuntu 23.10 and later do, through AppArmor). The office never turns the sandbox off.",
      fix: `With admin rights, install an AppArmor profile for the browser (deploy/provision.sh does this on an AWS box):\n  ${apparmorCommand().split('\n').join('\n  ')}`,
      detail,
    };
  if (/Running as root without --no-sandbox/i.test(detail)) return { kind: 'sandbox-root', summary: "Chromium's sandbox doesn't run as root, and the office never turns the sandbox off.", fix: 'Run the office as a regular user.', detail };
  if (/error while loading shared libraries|cannot open shared object file|Host system is missing dependencies|install-deps/i.test(detail))
    return { kind: 'missing-libraries', summary: 'Chromium needs system libraries this machine does not have.', fix: `With admin rights, install them with:\n  ${depsCommand ?? installDepsCommand()}`, detail };
  return { kind: 'other', summary: 'Chromium did not start.', fix: '', detail };
}
export function classifyInstallError(output: string): Omit<BrowserFailure, 'at'> {
  const detail = output.trim() || 'the download command failed without saying why';
  const network = /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|Download fail|socket hang up|timed out|proxy|certificate/i.test(detail);
  return {
    kind: 'download-failed',
    summary: network ? "Chromium couldn't be downloaded: the download server wasn't reachable." : "Chromium couldn't be downloaded.",
    fix: `Check your network (a proxy goes in HTTPS_PROXY), then try again with:\n  ${installCommand()}`,
    detail,
  };
}
export type BrowserStatus = { installed: boolean; revision: string; version: string; path: string; executable: string | null; installing: boolean; lastError: BrowserFailure | null };
let lastError: BrowserFailure | null = null;
const fail = (f: Omit<BrowserFailure, 'at'>): BrowserError => ((lastError = { ...f, at: Date.now() }), new BrowserError(f));
export function browserStatus(): BrowserStatus {
  const folder = browsersPath();
  let pinned: Pinned = { revision: '', version: '' };
  try {
    pinned = pinnedBrowser();
  } catch (err) {
    lastError ??= { kind: 'other', summary: "Chromium's version couldn't be read.", fix: '', detail: (err as Error).message, at: Date.now() };
  }
  const dir = pinned.revision ? revisionDir(folder, pinned.revision) : '';
  const installed = dir !== '' && existsSync(path.join(dir, 'INSTALLATION_COMPLETE'));
  return { installed, ...pinned, path: folder, executable: installed ? findExecutable(dir) : null, installing: installing !== null, lastError };
}
export type InstallProgress = { phase: 'starting' | 'downloading' | 'done'; percent?: number; message: string };
export type EnsureOptions = { onProgress?: (p: InstallProgress) => void; install?: (folder: string, emit: (p: InstallProgress) => void) => Promise<void> };
let installing: { done: Promise<BrowserStatus>; listeners: Set<(p: InstallProgress) => void>; last: InstallProgress } | null = null;
const PERCENT = /(\d{1,3})% of ([\d.]+ [KMG]iB)/;
const DOWNLOADING = /Downloading (.+?)(?: from |$)/;
export function parseProgress(line: string, what = 'Chromium'): InstallProgress | null {
  const bar = PERCENT.exec(line);
  if (bar) return { phase: 'downloading', percent: Math.min(100, Number(bar[1])), message: `Downloading ${what}: ${bar[1]}% of ${bar[2]}` };
  const start = DOWNLOADING.exec(line.replace(/\u001b\[[0-9;]*m/g, ''));
  return start ? { phase: 'downloading', message: `Downloading ${downloadName(start[1])}` } : null;
}
function downloadName(line: string): string {
  return /chrom/i.test(line) ? 'Chromium' : (line.split(' ')[0] ?? 'Chromium');
}
const runInstall = (folder: string, emit: (p: InstallProgress) => void): Promise<void> =>
  new Promise((resolve, reject) => {
    const asNode = runAsNode().sh ? { ELECTRON_RUN_AS_NODE: '1' } : {};
    const child = spawn(process.execPath, [playwrightCli(), ...INSTALL_ARGS], { env: { ...process.env, ...asNode, PLAYWRIGHT_BROWSERS_PATH: folder }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let tail = '';
    let pending = '';
    let what = 'Chromium';
    const take = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      tail = (tail + text).slice(-OUTPUT_TAIL);
      const lines = (pending + text).split(/[\r\n]+/);
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const p = parseProgress(line, what);
        if (!p) continue;
        if (p.percent === undefined) what = p.message.slice('Downloading '.length);
        emit(p);
      }
    };
    void (child.stdout.on('data', take), child.stderr.on('data', take));
    const timer = setTimeout(() => void ((tail += '\nthe download took more than 15 minutes and was stopped'), child.kill('SIGKILL')), INSTALL_TIMEOUT_MS);
    child.once('error', (err) => void (clearTimeout(timer), reject(new Error(err.message))));
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(tail.trim() || `exit ${code ?? signal}`));
    });
  });
export function ensureBrowser({ onProgress, install = runInstall }: EnsureOptions = {}): Promise<BrowserStatus> {
  const status = browserStatus();
  if (status.installed) return Promise.resolve(status);
  if (installing) {
    if (onProgress) void (installing.listeners.add(onProgress), onProgress(installing.last));
    return installing.done;
  }
  const listeners = new Set<(p: InstallProgress) => void>();
  if (onProgress) listeners.add(onProgress);
  const state = { done: Promise.resolve(status), listeners, last: { phase: 'starting', message: 'Starting the Chromium download' } as InstallProgress };
  const emit = (p: InstallProgress) => {
    state.last = p;
    for (const fn of listeners)
      try {
        fn(p);
      } catch {}
  };
  state.done = (async () => {
    emit(state.last);
    try {
      await install(status.path, emit);
    } catch (err) {
      throw fail(classifyInstallError((err as Error).message));
    }
    const after = { ...browserStatus(), installing: false };
    if (!after.installed) throw fail(classifyInstallError(`the download finished, but ${revisionDir(after.path, after.revision)} is incomplete`));
    return (lastError = null), emit({ phase: 'done', percent: 100, message: 'Chromium is installed' }), after;
  })().finally(() => void (installing = null));
  return (installing = state), state.done.catch(() => {}), state.done;
}
export function warmBrowser(onProgress?: (p: InstallProgress) => void): void {
  if (browserStatus().installed) return;
  ensureBrowser({ onProgress }).catch(() => {});
}
let browser: Promise<Browser> | null = null;
export function launchBrowser(): Promise<Browser> {
  if (browser) return browser;
  const started = (async () => {
    const status = browserStatus();
    if (!status.installed || !status.executable) throw fail(classifyLaunchError(`Executable doesn't exist in ${status.path} (chromium-headless-shell ${status.revision} is not downloaded)`));
    let playwright: typeof import('playwright-core');
    try {
      playwright = await import('playwright-core');
    } catch (err) {
      throw fail({ kind: 'other', summary: "Playwright couldn't be loaded.", fix: '', detail: (err as Error).message });
    }
    try {
      const b = await playwright.chromium.launch({ headless: true, chromiumSandbox: true, executablePath: status.executable, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
      return (
        (lastError = null),
        b.once('disconnected', () => {
          if (browser === started) browser = null;
        }),
        b
      );
    } catch (err) {
      throw fail(classifyLaunchError((err as Error).message));
    }
  })();
  return (
    (browser = started),
    started.catch(() => {
      if (browser === started) browser = null;
    }),
    started
  );
}
export async function closeBrowser(): Promise<void> {
  const running = browser;
  browser = null;
  if (!running) return;
  try {
    await (await running).close();
  } catch {}
}
export type IsolatedContextOptions = Omit<BrowserContextOptions, 'permissions' | 'serviceWorkers' | 'acceptDownloads' | 'storageState' | 'recordVideo' | 'recordHar'>;
export const newIsolatedContext = (b: Browser, options: IsolatedContextOptions = {}): Promise<BrowserContext> => b.newContext({ ...options, permissions: [], serviceWorkers: 'block', acceptDownloads: false });
export function apparmorProfile(folder = browsersPath()): string {
  const escaped = folder.replace(/[\\"*?[\]{}^,]/g, '\\$&').replace(/\/+$/, '');
  const profile = (name: string, glob: string) => `profile ${name} "${escaped}/${glob}" flags=(unconfined) {\n  userns,\n\n  include if exists <local/${name}>\n}`;
  return [
    '# Droid Office: lets the Chromium the Whiteboard renders with use unprivileged user namespaces, which its sandbox needs.',
    'abi <abi/4.0>,',
    'include <tunables/global>',
    '',
    profile('droid-office-chromium-shell', 'chromium_headless_shell-*/*/chrome-headless-shell'),
    '',
    profile('droid-office-chromium', 'chromium-*/*/chrome'),
    '',
  ].join('\n');
}
const BROWSER_HELP = `Usage: droid-office browser <command>

The Chromium the Whiteboard renders cards with.

Commands:
  install           Download it into the shared folder (about 100 MB, no admin rights)
  status [--json]   Say whether it is installed
  path              Print the shared folder (env DROID_OFFICE_BROWSERS_PATH moves it)
  apparmor-profile  Print the AppArmor profile Ubuntu 23.10+ needs for its sandbox
`;
export async function browserCommand(args: string[], out: (s: string) => void = (s) => process.stdout.write(s)): Promise<number> {
  const [cmd, ...rest] = args;
  switch (cmd) {
    case 'install': {
      let last = -1;
      try {
        const s = await ensureBrowser({
          onProgress: (p) => {
            const step = p.percent === undefined ? -1 : Math.floor(p.percent / 10);
            if (p.percent === undefined ? p.phase !== 'done' : step !== last) out(`${p.message}\n`);
            last = step;
          },
        });
        return out(`Chromium ${s.version} is installed in ${s.path}\n`), 0;
      } catch (err) {
        process.stderr.write(`droid-office: ${(err as Error).message}\n`);
        if (err instanceof BrowserError && err.kind !== 'other') process.stderr.write(`\n${err.detail.split('\n').slice(-6).join('\n')}\n`);
        return 1;
      }
    }
    case 'status': {
      const s = browserStatus();
      return out(rest.includes('--json') ? `${JSON.stringify(s)}\n` : `${s.installed ? 'installed' : 'not installed'}: Chromium ${s.version} (revision ${s.revision}) in ${s.path}\n`), 0;
    }
    case 'path':
      out(`${browsersPath()}\n`);
      return 0;
    case 'apparmor-profile':
      out(`${apparmorProfile()}\n`);
      return 0;
    case '-h':
    case '--help':
    case undefined:
      out(BROWSER_HELP);
      return cmd === undefined ? 2 : 0;
    default:
      process.stderr.write(`droid-office: unknown browser command "${cmd}"\n\n${BROWSER_HELP}`);
      return 2;
  }
}
