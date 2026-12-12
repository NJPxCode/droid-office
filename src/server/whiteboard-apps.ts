// App cards (docs/whiteboard.md, App cards): a Vite, React and TypeScript project the office copies
// into a worker's card folder, installs and builds after every settled save, storing each good
// build as the card's content. There is no dev server: the card always shows a stored build.
//
// In the app folder:
//   .office-installed     sha256 of package-lock.json when the office's last `npm ci` closed with 0
//   .office-build/<id>/   one build's output, under a name no other run uses; the folder is
//                         emptied before each build and the output deleted once it's read
//
// A build runs the folder's own `npm run build` with the office's environment, as the owner's user:
// the same access the worker has in its own terminal.

import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ORCHESTRATOR_ID } from '../shared/mission-control.js';
import { escapeHtml, slugify } from '../shared/whiteboard/artifact-shared.js';
import { findCard, MAX_BUILD_LOG, type Author, type Board, type BuildState, type CardLink, type Op } from '../shared/whiteboard.js';
import { sourceAppDir } from './hot-reload.js';
import { TEMPLATE_LOCK } from './whiteboard-app-template.js';
import { LoadError, loadPackage, pageFromText } from './whiteboard-assets.js';
import type { ApplyOutcome } from './whiteboard/storage.js';
import { resolveCommand } from './worker-runtime/process.js';

export const APP_DEBOUNCE_MS = 300;
export const APP_INSTALL_TIMEOUT_MS = 300_000;
export const APP_BUILD_TIMEOUT_MS = 120_000;
/** How many installs and builds run at once, across every card and floor. */
export const MAX_APP_JOBS = 2;
export const APP_OUT_DIR = '.office-build';
export const APP_MARKER = '.office-installed';
/** What `init` names as the files to edit. */
export const APP_FILES = ['src/App.tsx', 'src/app.css', 'src/whiteboard.ts', 'index.html', 'AGENTS.md'];
/** How long a finished job's leader waits for children still holding its output before they're killed. */
export const APP_STRAY_GRACE_MS = 2000;
const TOOLCHAIN_TTL_MS = 30_000;
const OUTPUT_KEEP = 64 * 1024;

export class AppError extends Error {}

/** The shipped template (`npm run build` writes it), from the running office's own install. */
export function appTemplateDir(): string | undefined {
  const app = sourceAppDir();
  const dir = app && path.join(app, 'dist', 'templates', 'whiteboard-app');
  return dir && existsSync(path.join(dir, 'package.json')) ? dir : undefined;
}

// ---- The node and npm the builds run on ----

export interface Toolchain {
  node: string;
  npm: string;
  /** `node -v` without the v. */
  nodeVersion: string;
  env: NodeJS.ProcessEnv;
}
export type ToolchainResult = { ok: true; tools: Toolchain } | { ok: false; reason: string };

function parseVersion(v: string): number[] | undefined {
  const m = /^v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?/.exec(v.trim());
  if (!m) return undefined;
  return [m[1], m[2], m[3]].map((p) => (p === undefined || p === 'x' || p === '*' ? Number.NaN : Number(p)));
}

function cmp(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  return 0;
}

/** Whether `version` satisfies an npm `engines` range: `||` sets of `^`, `~`, `>=`, `>`, `<=`, `<`, `=` or bare comparators. */
export function satisfiesRange(version: string, range: string): boolean {
  const v = parseVersion(version);
  if (!v || v.some(Number.isNaN)) return false;
  return range.split('||').some((set) => {
    const parts = set.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return true;
    return parts.every((part) => {
      const m = /^(\^|~|>=|<=|>|<|=)?\s*(.+)$/.exec(part);
      if (!m) return false;
      const want = parseVersion(m[2]);
      if (!want) return false;
      const lo = want.map((n) => (Number.isNaN(n) ? 0 : n));
      const op = m[1] ?? '';
      if (op === '>=') return cmp(v, lo) >= 0;
      if (op === '>') return cmp(v, lo) > 0;
      if (op === '<=') return cmp(v, lo) <= 0;
      if (op === '<') return cmp(v, lo) < 0;
      const fixed = want.filter((n) => !Number.isNaN(n)).length;
      let hi: number[];
      if (op === '^') {
        const first = lo.findIndex((n, i) => n !== 0 || i === fixed - 1 || i === 2);
        hi = lo.map((n, i) => (i < first ? n : i === first ? n + 1 : 0));
      } else if (op === '~') hi = fixed >= 2 ? [lo[0], lo[1] + 1, 0] : [lo[0] + 1, 0, 0];
      else if (fixed === 3) return cmp(v, lo) === 0;
      else hi = fixed === 2 ? [lo[0], lo[1] + 1, 0] : [lo[0] + 1, 0, 0];
      return cmp(v, lo) >= 0 && cmp(v, hi) < 0;
    });
  });
}

/** The pinned Vite's own `engines.node`, read from the template's lockfile. */
export function viteNodeRange(templateDir: string): string | undefined {
  try {
    const lock = JSON.parse(readFileSync(path.join(templateDir, TEMPLATE_LOCK), 'utf8')) as { packages?: Record<string, { engines?: { node?: unknown } }> };
    const range = lock.packages?.['node_modules/vite']?.engines?.node;
    return typeof range === 'string' ? range : undefined;
  } catch {
    return undefined;
  }
}

/** The office's environment for a build: the found node's and npm's folders first on PATH, and no ELECTRON_RUN_AS_NODE. */
export function buildEnv(node: string, npm: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  delete out.ELECTRON_RUN_AS_NODE;
  const dirs = new Set<string>();
  for (const d of [path.dirname(node), path.dirname(npm), ...(env.PATH ?? '').split(path.delimiter)]) if (d) dirs.add(d);
  out.PATH = [...dirs].join(path.delimiter);
  return out;
}

function capture(cmd: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 15_000): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: null, out: (e as Error).message });
      return;
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout?.on('data', (b: Buffer) => (out += b.toString('utf8')));
    child.stderr?.on('data', (b: Buffer) => (out += b.toString('utf8')));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: null, out: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

/**
 * Finds the node and npm app builds run on: the office's PATH (which the Mac app merges with the
 * login shell's), then the login shell's. Refuses a node outside the pinned Vite's `engines.node`,
 * and an npm that reports running on another node.
 */
export async function findToolchain(templateDir: string, resolve: (cmd: string) => string | null = resolveCommand): Promise<ToolchainResult> {
  const range = viteNodeRange(templateDir) ?? '>=20.19.0';
  const node = resolve('node');
  if (!node) return { ok: false, reason: `App cards need Node.js ${range} and npm, and the office can't find \`node\` on its PATH or the login shell's. Install Node.js (https://nodejs.org) and try again.` };
  const npm = resolve('npm');
  if (!npm) return { ok: false, reason: `App cards need npm, and the office can't find \`npm\` on its PATH or the login shell's (node is ${node}). Install npm with Node.js (https://nodejs.org) and try again.` };
  const env = buildEnv(node, npm);
  const v = await capture(node, ['-v'], env);
  const nodeVersion = v.out.trim().replace(/^v/, '');
  if (v.code !== 0 || !parseVersion(nodeVersion)) return { ok: false, reason: `${node} -v failed: ${v.out.trim().slice(0, 300) || `exit ${v.code}`}` };
  if (!satisfiesRange(nodeVersion, range)) return { ok: false, reason: `App cards build with Vite, which needs Node.js ${range}; ${node} is v${nodeVersion}. Install a newer Node.js and try again.` };
  const n = await capture(npm, ['version', '--json'], env);
  let npmNode: unknown;
  try {
    npmNode = (JSON.parse(n.out) as { node?: unknown }).node;
  } catch {
    // reported below
  }
  if (n.code !== 0 || typeof npmNode !== 'string') return { ok: false, reason: `\`${npm} version --json\` failed: ${n.out.trim().slice(0, 300) || `exit ${n.code}`}` };
  if (npmNode !== nodeVersion) return { ok: false, reason: `${npm} runs on Node.js v${npmNode}, not the v${nodeVersion} at ${node}. Put one Node.js install first on your PATH and try again.` };
  return { ok: true, tools: { node, npm, nodeVersion, env } };
}

// ---- What a build reads ----

/**
 * An app folder's source signature: every file except hidden names, node_modules and the root's
 * dist, plus the root's .env and .env.* (which Vite reads). A hash, so a link can hold it.
 */
export function appSignature(dir: string, mode: 'build' | 'poll' = 'build'): string {
  const h = createHash('sha256');
  // Folders are walked once each by identity, so a symlink loop ends without a depth limit.
  const walked = new Set<string>();
  const stat = (f: string) => {
    try {
      const s = statSync(f, { bigint: true });
      // Two quick saves can share a size and both timestamps. Check small files on a settled save,
      // without reading large assets or making the idle two-second poll read every app's contents.
      const digest = mode === 'build' && s.isFile() && s.size <= 1024n * 1024n ? sha256File(f) : undefined;
      return { text: `${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}:${s.isDirectory() ? 'd' : 'f'}${digest ?? ''}`, dir: s.isDirectory() ? `${s.dev}:${s.ino}` : undefined };
    } catch {
      return { text: '-', dir: undefined };
    }
  };
  const root = stat(dir).dir;
  if (root) walked.add(root);
  const walk = (d: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(d).sort();
    } catch {
      h.update(`${d}:-|`);
      return;
    }
    for (const n of names) {
      const env = depth === 0 && (n === '.env' || n.startsWith('.env.'));
      if ((n.startsWith('.') && !env) || n === 'node_modules' || (depth === 0 && n === 'dist')) continue;
      const f = path.join(d, n);
      const s = stat(f);
      h.update(`${f}:${s.text}|`);
      if (s.dir && !walked.has(s.dir)) {
        walked.add(s.dir);
        walk(f, depth + 1);
      }
    }
  };
  walk(dir, 0);
  return h.digest('hex');
}

function sha256File(file: string): string | undefined {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return undefined;
  }
}

interface LockEntry {
  version?: string;
  integrity?: string;
  link?: boolean;
  optional?: boolean;
  devOptional?: boolean;
  os?: unknown;
  cpu?: unknown;
  libc?: unknown;
}

/** npm's `os`/`cpu`/`libc` rule: a value passes unless it's excluded with `!value` or missing from a list of allowed values. */
function allows(list: unknown, value: string | undefined): boolean {
  if (!Array.isArray(list)) return true;
  const values = list.filter((v): v is string => typeof v === 'string');
  if (value !== undefined && values.includes(`!${value}`)) return false;
  const only = values.filter((v) => !v.startsWith('!'));
  return !only.length || (value !== undefined && only.includes(value));
}

let libcFamily: string | undefined | null = null;
function libc(): string | undefined {
  if (libcFamily === null) {
    const header = process.platform === 'linux' ? (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header : undefined;
    libcFamily = process.platform !== 'linux' ? undefined : header?.glibcVersionRuntime ? 'glibc' : 'musl';
  }
  return libcFamily;
}

/** Whether npm installs a package with these `os`, `cpu` and `libc` fields on this machine (libc only means Linux). */
function forThisMachine(p: LockEntry): boolean {
  if (!allows(p.os, process.platform) || !allows(p.cpu, process.arch)) return false;
  if (p.libc === undefined) return true;
  return process.platform === 'linux' && allows(p.libc, libc());
}

function installedVersion(dir: string, key: string): string | undefined {
  try {
    const v = (JSON.parse(readFileSync(path.join(dir, key, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the installed tree is the one `package-lock.json` locks: npm's record of it
 * (`node_modules/.package-lock.json`) and each installed package's own version agree with the lock.
 * Optional packages for other platforms (esbuild's and Rollup's binaries) aren't expected.
 */
export function installedTreeMatches(dir: string): boolean {
  type Lock = { packages?: Record<string, LockEntry> };
  let lock: Lock;
  let tree: Lock;
  try {
    lock = JSON.parse(readFileSync(path.join(dir, 'package-lock.json'), 'utf8')) as Lock;
    tree = JSON.parse(readFileSync(path.join(dir, 'node_modules', '.package-lock.json'), 'utf8')) as Lock;
  } catch {
    return false;
  }
  const have = tree.packages ?? {};
  const want = new Set<string>();
  for (const [k, p] of Object.entries(lock.packages ?? {})) {
    if (k === '' || ((p.optional || p.devOptional) && !forThisMachine(p))) continue;
    want.add(k);
    const t = have[k];
    if (!t || t.version !== p.version || (t.integrity && p.integrity && t.integrity !== p.integrity)) return false;
    if (!p.link && k.includes('node_modules/') && installedVersion(dir, k) !== p.version) return false;
  }
  return Object.keys(have).every((k) => want.has(k));
}

/**
 * Whether the office installs before a build: always without node_modules or the office's marker
 * (a missing marker means its last install never finished, so nothing there is trusted). With a
 * stale marker, a tree npm says matches the lockfile was the worker's own install: the marker is
 * renewed and nothing runs.
 */
export function needsInstall(dir: string): boolean {
  if (!existsSync(path.join(dir, 'node_modules'))) return true;
  let marker: string;
  try {
    marker = readFileSync(path.join(dir, APP_MARKER), 'utf8').trim();
  } catch {
    return true;
  }
  const lock = sha256File(path.join(dir, 'package-lock.json'));
  if (lock && marker === lock) return false;
  if (lock && installedTreeMatches(dir)) {
    writeFileSync(path.join(dir, APP_MARKER), lock);
    return false;
  }
  return true;
}

// ---- Running a job ----

/** Terminal escapes and control characters out, carriage returns as new lines, the last 4 KB kept. */
export function cleanLog(raw: string, max = MAX_BUILD_LOG): string {
  const text = raw
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[@-Z\\-_]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > max ? text.slice(text.length - max) : text;
}

/** The line a failure notice quotes: the first that says error, else the first nonempty one. */
export function firstErrorLine(log: string): string {
  const lines = log.split('\n').map((l) => l.trim());
  return (lines.find((l) => /\berror\b|\bERR!|✘|failed/i.test(l)) ?? lines.find(Boolean) ?? '').slice(0, 300);
}

interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  output: string;
  error?: string;
}

/**
 * Runs one command in its own process group, with no shell. `onKill` gets what kills the group until
 * the job closes. Once the leader exits, children still holding its output get APP_STRAY_GRACE_MS
 * before the group is killed; the result is still the leader's.
 */
function runGroup(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, onKill: (kill: () => void) => void): Promise<RunResult> {
  return new Promise((resolve) => {
    let output = '';
    let timedOut = false;
    const keep = (b: Buffer) => {
      output += b.toString('utf8');
      if (output.length > OUTPUT_KEEP * 2) output = output.slice(-OUTPUT_KEEP);
    };
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, { cwd, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: null, signal: null, timedOut, output, error: (e as Error).message });
      return;
    }
    let closed = false;
    const kill = () => {
      if (!closed) killGroup(child);
    };
    onKill(kill);
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    timer.unref?.();
    let grace: NodeJS.Timeout | undefined;
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    let spawnError: string | undefined;
    child.on('error', (e) => (spawnError = e.message));
    child.on('exit', () => {
      grace = setTimeout(kill, APP_STRAY_GRACE_MS);
      grace.unref?.();
    });
    child.on('close', (code, signal) => {
      closed = true;
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({ code, signal, timedOut, output, ...(spawnError ? { error: spawnError } : {}) });
    });
  });
}

/** Kills a job's process group, which outlives its leader while any child is left. */
export function killGroup(child: ChildProcess): void {
  try {
    if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
    else child.kill('SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // gone already
    }
  }
}

/** A limit on jobs running at once, shared by every floor's app cards. */
export class JobLimit {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(readonly max: number) {}

  acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const grant = () => {
        this.active++;
        let done = false;
        resolve(() => {
          if (done) return;
          done = true;
          this.active--;
          this.waiting.shift()?.();
        });
      };
      if (this.active < this.max) grant();
      else this.waiting.push(grant);
    });
  }
}

export const appJobLimit = new JobLimit(MAX_APP_JOBS);

// ---- Cards ----

export interface AppHost {
  getBoard(): Board;
  applyOffice(ops: Op[], actor?: Author, blobs?: Map<string, Buffer>): ApplyOutcome;
}

export interface AppBuildOptions {
  /** ⚙️ Settings → Subagents & visits → Build app cards automatically. */
  enabled?: () => boolean;
  /** Tells a floor worker about a failing build; the floor leaves the Orchestrator and dismissed workers out. */
  notice?: (author: Author, text: string) => void;
  /**
   * A card's first build finished (`ok`) or failed: its pending present goes now or is dropped.
   * True when a present was waiting, so a failure notice can say it was dropped.
   */
  onFirstBuild?: (card: string, ok: boolean) => boolean | undefined;
  toolchain?: () => Promise<ToolchainResult>;
  templateDir?: () => string | undefined;
  limit?: JobLimit;
  debounceMs?: number;
  installTimeoutMs?: number;
  buildTimeoutMs?: number;
  now?: () => number;
}

interface Job {
  gen: number;
  cancelled: boolean;
  /** Kills the running install's or build's process group. */
  kill?: () => void;
}

interface Slot {
  timer?: NodeJS.Timeout;
  job?: Job;
  /** A change came in during the job: run once more after it. */
  rerun: boolean;
  force: boolean;
  /** The source signature the last job started from. */
  seen?: string;
  /** The link the slot belongs to, so a relink starts afresh. */
  path: string;
  author: string;
  /** The last finished job failed: its worker was told, and hears nothing more until a build succeeds. */
  failing: boolean;
}

const authorKey = (a: Author) => (a.kind === 'owner' ? 'owner' : `w:${a.id}`);

export interface InitApp {
  card: string;
  title: string;
  /** The caller's card folder, `<working folder>/.droid-office/cards/<worker id>`. */
  folder: string;
  name?: string;
  author: Author;
}

/** A folder or file name for `init`: the given name, else a slug of the title. */
export function initName(title: string, name?: string): string {
  const raw = (name ?? '').trim();
  if (raw) {
    if (raw.length > 80 || raw.startsWith('.') || /[\\/\u0000-\u001f]/.test(raw)) throw new AppError(`name must be a plain folder or file name (no slashes, not hidden): ${JSON.stringify(raw)}`);
    return raw;
  }
  const slug = slugify(title);
  return slug === 'section' ? 'app' : slug;
}

/** `<folder>/<name><ext>`, or `<name>-2<ext>` and on, whichever isn't taken. */
export function freePath(folder: string, name: string, ext = ''): string {
  for (let i = 1; ; i++) {
    const p = path.join(folder, `${i === 1 ? name : `${name}-${i}`}${ext}`);
    if (!existsSync(p)) return p;
  }
}

/**
 * The Markdown `init` template: frontmatter, an H1, a hidden comment (a link reference definition,
 * which renders nothing) and a `wb-actions` fence with one button.
 */
export function markdownTemplate(title: string): string {
  const fence = '```';
  return `---
theme: dark
---

# ${title.replace(/\n/g, ' ')}

Write here. Every save updates the card.

[//]: # "Hidden note: the wb-actions fence below is a button that pings you when the owner presses it. Change its label and ping, add more objects to the list, or remove the fence."

${fence}wb-actions
[{ "action": "approve", "label": "Approve", "ping": "Approved", "primary": true }]
${fence}
`;
}

/** Writes the Markdown template into the card folder; the caller links it like any card file. */
export function initMarkdown(folder: string, title: string, name?: string): string {
  const base = initName(title, name).replace(/\.(md|markdown)$/i, '');
  const file = freePath(folder, base, '.md');
  writeFileSync(file, markdownTemplate(title), { flag: 'wx' });
  return file;
}

function appPlaceholder(title: string, state: BuildState) {
  const message = state === 'installing' ? 'Installing…' : state === 'building' ? 'Building…' : state === 'off' ? 'Builds off' : 'Waiting for the first successful build';
  const page = pageFromText(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="dark"><title>${escapeHtml(title)}</title>
<style>:root{color-scheme:dark}body{margin:0;color:#aaa;font:500 14px/1.5 system-ui,sans-serif}main{padding:clamp(16px,5vw,40px);overflow-wrap:anywhere}h1{font-size:22px;color:#fff;margin:0 0 8px}</style>
</head><body><main data-wb-id="installing"><h1>${escapeHtml(title)}</h1>${message}</main></body></html>`);
  page.content.format = 'app';
  return page;
}

/**
 * A floor's app cards: one job slot per card (an install or a build), at most MAX_APP_JOBS jobs
 * office-wide, builds 300 ms after the last change, and a build published only by the job that
 * made it, on a card still linked as it was.
 */
export class AppBuilds {
  private readonly slots = new Map<string, Slot>();
  private gen = 0;
  private stopped = false;
  private readonly pending = new Set<Promise<void>>();
  private readonly now: () => number;
  private toolchainCache?: { at: number; result: Promise<ToolchainResult> };

  constructor(
    private readonly host: AppHost,
    private readonly opts: AppBuildOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.opts.enabled?.() ?? true;
  }

  private templateDir(): string | undefined {
    return this.opts.templateDir ? this.opts.templateDir() : appTemplateDir();
  }

  /** The node and npm builds use, looked up again at most every 30 s. */
  toolchain(): Promise<ToolchainResult> {
    if (this.opts.toolchain) return this.opts.toolchain();
    const now = this.now();
    if (!this.toolchainCache || now - this.toolchainCache.at > TOOLCHAIN_TTL_MS) {
      const dir = this.templateDir();
      this.toolchainCache = { at: now, result: dir ? findToolchain(dir) : Promise.resolve({ ok: false, reason: "This office has no app template (run `npm run build` in the office's checkout)." }) };
    }
    return this.toolchainCache.result;
  }

  /** Why `init` can't make an app card now, or undefined when it can. */
  async refusal(): Promise<string | undefined> {
    if (!this.enabled) return 'App cards are off (⚙️ Settings → Subagents & visits → Build app cards automatically). Write a Markdown or HTML card file instead, or ask the owner to turn them on.';
    if (!this.templateDir()) return "This office has no app template (run `npm run build` in the office's checkout).";
    const tc = await this.toolchain();
    return tc.ok ? undefined : tc.reason;
  }

  /**
   * Copies the template into the card folder and makes the card at once with an "Installing…" page
   * and an app link; the install and first build run in the background.
   */
  async init(o: InitApp): Promise<{ dir: string; files: string[] }> {
    const why = await this.refusal();
    if (why) throw new AppError(why);
    const template = this.templateDir()!;
    mkdirSync(o.folder, { recursive: true });
    const dir = freePath(o.folder, initName(o.title, o.name));
    const staging = path.join(o.folder, `.init-${randomBytes(6).toString('hex')}`);
    try {
      cpSync(template, staging, { recursive: true, filter: (src) => !/[\\/](node_modules|dist|\.office-build)$/.test(src) && !src.endsWith(APP_MARKER) });
      renameSync(path.join(staging, TEMPLATE_LOCK), path.join(staging, 'package-lock.json'));
      const index = path.join(staging, 'index.html');
      writeFileSync(index, readFileSync(index, 'utf8').replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(o.title)}</title>`));
      renameSync(staging, dir);
    } catch (e) {
      rmSync(staging, { recursive: true, force: true });
      throw new AppError(`Couldn't copy the app template into ${dir}: ${(e as Error).message}`);
    }
    const page = appPlaceholder(o.title, 'installing');
    const link: CardLink = { path: dir, dir: true, status: 'ok', author: o.author, app: { build: { state: 'installing', at: this.now() } } };
    const out = this.host.applyOffice(
      [
        { op: 'card.create', card: o.card, kind: 'html', title: o.title, content: page.content },
        { op: 'card.link', card: o.card, link },
      ],
      o.author,
      page.blobs,
    );
    if (out.kind !== 'ack') {
      rmSync(dir, { recursive: true, force: true });
      throw new AppError(out.reason === 'invalid' ? out.error.reason : 'The board changed; try again.');
    }
    this.changed(o.card, true, 0);
    return { dir, files: APP_FILES.map((f) => path.join(dir, f)) };
  }

  private appLink(cardId: string): CardLink | undefined {
    const link = findCard(this.host.getBoard(), cardId)?.link;
    return link?.app ? link : undefined;
  }

  private slot(cardId: string, link: CardLink): Slot {
    let s = this.slots.get(cardId);
    if (s && (s.path !== link.path || s.author !== authorKey(link.author))) {
      this.cancel(cardId);
      s = undefined;
    }
    if (!s) {
      s = { rerun: false, force: false, path: link.path, author: authorKey(link.author), failing: link.app?.build?.state === 'failed' };
      this.slots.set(cardId, s);
    }
    return s;
  }

  /**
   * The app folder may have changed (a watcher event, a poll, or startup with `force`): a build
   * starts once changes settle, if the source signature moved. Cheap: it only resets a timer.
   */
  changed(cardId: string, force = false, delay = this.opts.debounceMs ?? APP_DEBOUNCE_MS): void {
    if (this.stopped) return;
    const link = this.appLink(cardId);
    if (!link) return;
    const s = this.slot(cardId, link);
    if (force) s.force = true;
    if (s.job) {
      s.rerun = true;
      return;
    }
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      s.timer = undefined;
      this.track(this.settle(cardId, s).catch((e: unknown) => this.crashed(cardId, s, e)));
    }, delay);
    s.timer.unref?.();
  }

  private track(p: Promise<void>) {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }

  /** A job threw (file I/O or a board commit): the card shows it failed if it still can, and nothing is rethrown. */
  private crashed(cardId: string, s: Slot, e: unknown): void {
    const why = `The office couldn't finish this job: ${e instanceof Error ? e.message : String(e)}`;
    console.error(`droid-office: app card ${cardId}: ${why}`);
    if (this.stopped || this.slots.get(cardId) !== s) return;
    try {
      const link = this.appLink(cardId);
      if (link && link.path === s.path && authorKey(link.author) === s.author) this.fail(cardId, s, link, !link.app?.builtSig, why);
    } catch (e2) {
      console.error(`droid-office: app card ${cardId} couldn't be marked failed: ${e2 instanceof Error ? e2.message : String(e2)}`);
    }
  }

  private async settle(cardId: string, s: Slot): Promise<void> {
    if (this.slots.get(cardId) !== s || s.job) return;
    const link = this.appLink(cardId);
    if (!link) return;
    const sig = appSignature(link.path);
    if (!s.force && sig === s.seen) return;
    s.force = false;
    await this.runJob(cardId, s);
  }

  private async runJob(cardId: string, s: Slot): Promise<void> {
    const job: Job = { gen: ++this.gen, cancelled: false };
    s.job = job;
    s.rerun = false;
    const release = await (this.opts.limit ?? appJobLimit).acquire();
    try {
      if (!job.cancelled && !this.stopped) await this.work(cardId, s, job);
    } finally {
      release();
      if (s.job === job) s.job = undefined;
      if (s.rerun && !job.cancelled && !this.stopped && this.slots.get(cardId) === s) {
        s.rerun = false;
        this.changed(cardId);
      }
    }
  }

  private live(cardId: string, s: Slot, job: Job): CardLink | undefined {
    if (job.cancelled || this.stopped || this.slots.get(cardId) !== s) return undefined;
    const link = this.appLink(cardId);
    return link && link.path === s.path && authorKey(link.author) === s.author ? link : undefined;
  }

  private setBuild(cardId: string, link: CardLink, state: BuildState, log?: string, extra: Partial<CardLink> = {}): void {
    const app = { ...link.app, build: { state, at: this.now(), ...(log ? { log } : {}) } };
    const ops: Op[] = [{ op: 'card.link', card: cardId, link: { ...link, ...extra, app } }];
    // Before the first working version there is only a placeholder. Don't leave it saying “Installing…” on failure.
    const page = app.builtSig ? undefined : appPlaceholder(findCard(this.host.getBoard(), cardId)!.title, state);
    if (page) ops.unshift({ op: 'card.content', card: cardId, content: page.content, viaLink: true });
    this.host.applyOffice(ops, link.author, page?.blobs);
  }

  private async work(cardId: string, s: Slot, job: Job): Promise<void> {
    let link = this.live(cardId, s, job);
    if (!link) return;
    const dir = link.path;
    if (!this.enabled) {
      if (link.app?.build?.state !== 'off') this.setBuild(cardId, link, 'off');
      return;
    }
    let st: ReturnType<typeof statSync> | undefined;
    try {
      st = statSync(dir);
    } catch {
      // the folder is gone (a pruned worktree): the card keeps its last build
    }
    if (!st?.isDirectory()) {
      const reason = `${dir} doesn't exist`;
      if (link.status !== 'broken' || link.reason !== reason) this.host.applyOffice([{ op: 'card.link', card: cardId, link: { ...link, status: 'broken', reason } }], link.author);
      return;
    }
    const sig = appSignature(dir);
    s.seen = sig;
    const first = !link.app?.builtSig;
    if (sig === link.app?.builtSig) {
      if (link.app.build?.state !== 'ok' || link.status !== 'ok') this.setBuild(cardId, link, 'ok', undefined, { status: 'ok', reason: undefined });
      return;
    }
    const tc = await this.toolchain();
    link = this.live(cardId, s, job);
    if (!link) return;
    if (!tc.ok) return this.fail(cardId, s, link, first, tc.reason);
    const { npm, env } = tc.tools;
    if (needsInstall(dir)) {
      if (link.app?.build?.state !== 'installing') this.setBuild(cardId, link, 'installing', undefined, { status: 'ok', reason: undefined });
      rmSync(path.join(dir, APP_MARKER), { force: true });
      const lock = sha256File(path.join(dir, 'package-lock.json'));
      const r = await runGroup(npm, ['ci', '--include=dev', '--prefer-offline', '--no-audit', '--no-fund'], dir, env, this.opts.installTimeoutMs ?? APP_INSTALL_TIMEOUT_MS, (kill) => (job.kill = kill));
      job.kill = undefined;
      link = this.live(cardId, s, job);
      if (!link) return;
      if (r.timedOut || r.code !== 0 || r.signal) return this.fail(cardId, s, link, first, outcome('npm ci', r, this.opts.installTimeoutMs ?? APP_INSTALL_TIMEOUT_MS), r.output);
      if (lock) writeFileSync(path.join(dir, APP_MARKER), lock);
    }
    link = this.live(cardId, s, job);
    if (!link) return;
    this.setBuild(cardId, link, 'building', undefined, { status: 'ok', reason: undefined });
    // A name no earlier run used, in a folder cleared of what interrupted runs left, so only this build's output can be published.
    const rel = path.join(APP_OUT_DIR, `${job.gen}-${randomBytes(6).toString('hex')}`);
    const out = path.join(dir, rel);
    rmSync(path.join(dir, APP_OUT_DIR), { recursive: true, force: true });
    try {
      const r = await runGroup(npm, ['run', 'build', '--', '--outDir', rel, '--emptyOutDir'], dir, env, this.opts.buildTimeoutMs ?? APP_BUILD_TIMEOUT_MS, (kill) => (job.kill = kill));
      job.kill = undefined;
      // Publishing happens here, in the close handler's continuation, before this slot's next job.
      link = this.live(cardId, s, job);
      if (!link) return;
      if (!this.enabled) return;
      if (r.timedOut || r.code !== 0 || r.signal) return this.fail(cardId, s, link, first, outcome('npm run build', r, this.opts.buildTimeoutMs ?? APP_BUILD_TIMEOUT_MS), r.output);
      if (!hasFiles(out)) return this.fail(cardId, s, link, first, `The build exited 0 but wrote nothing to ${rel}: the \`build\` script must end in \`vite build\` (the office appends --outDir).`, r.output);
      let loaded: ReturnType<typeof loadPackage>;
      try {
        loaded = loadPackage(out, 'index.html');
      } catch (e) {
        return this.fail(cardId, s, link, first, `The build can't go on the card: ${e instanceof LoadError ? e.message : (e as Error).message}`, r.output);
      }
      const content = { ...loaded.content, format: 'app' as const };
      const app = { builtSig: sig, build: { state: 'ok' as const, at: this.now() } };
      const done = this.host.applyOffice(
        [
          { op: 'card.content', card: cardId, content, viaLink: true },
          { op: 'card.link', card: cardId, link: { ...link, status: 'ok', reason: undefined, app } },
        ],
        link.author,
        loaded.blobs,
      );
      if (done.kind !== 'ack') return this.fail(cardId, s, link, first, `The build can't go on the card: ${done.reason === 'invalid' ? done.error.reason : done.reason}`, r.output);
      s.failing = false;
      if (first) this.opts.onFirstBuild?.(cardId, true);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }

  private fail(cardId: string, s: Slot, link: CardLink, first: boolean, why: string, output = ''): void {
    const log = cleanLog(`${why}\n\n${output}`);
    const streak = s.failing;
    s.failing = true;
    this.setBuild(cardId, link, 'failed', log, { status: 'ok', reason: undefined });
    const dropped = first ? this.opts.onFirstBuild?.(cardId, false) === true : false;
    // The Orchestrator reads its cards' build status in whiteboard_read instead of being interrupted.
    if (streak || !this.opts.notice || (link.author.kind === 'worker' && link.author.id === ORCHESTRATOR_ID)) return;
    const card = findCard(this.host.getBoard(), cardId);
    const errLine = firstErrorLine(cleanLog(output)) || firstErrorLine(why);
    this.opts.notice(
      link.author,
      `Droid Office notice: app card "${card?.title ?? cardId}" (${cardId}) failed to build\n${why === errLine ? why : `${why}\n${errLine}`}\nThe card keeps its last good build${dropped ? ", and it wasn't opened beside the owner" : ''}. Read the whole log with whiteboard_read { cards: ["${cardId}"] }, fix ${link.path}, and save: the office rebuilds by itself. You hear about this streak only once.`,
    );
  }

  private cancel(cardId: string): void {
    const s = this.slots.get(cardId);
    if (!s) return;
    clearTimeout(s.timer);
    if (s.job) {
      s.job.cancelled = true;
      s.job.kill?.();
    }
    this.slots.delete(cardId);
  }

  /** After a commit: cards that are gone, or no longer the same app link, lose their jobs; a card relinked to another app link (a takeover) builds afresh for it. */
  sync(): void {
    for (const [id, s] of this.slots) {
      const link = this.appLink(id);
      if (link && link.path === s.path && authorKey(link.author) === s.author) continue;
      this.cancel(id);
      if (link) this.changed(id, true);
    }
  }

  /** The owner turned app builds on or off: off cancels every job and shows `off`; on builds what changed meanwhile. */
  settingsChanged(): void {
    if (this.stopped) return;
    const on = this.enabled;
    for (const card of this.host.getBoard().cards) {
      if (!card.link?.app) continue;
      if (on) {
        if (card.link.app.build?.state === 'off') this.changed(card.id, true, 0);
        continue;
      }
      this.cancel(card.id);
      if (card.link.app.build?.state !== 'off') this.setBuild(card.id, card.link, 'off');
    }
  }

  /** Tests and shutdown: resolves once no job runs or waits. */
  async idle(): Promise<void> {
    for (;;) {
      if ([...this.slots.values()].some((s) => s.timer)) await new Promise((r) => setTimeout(r, 10));
      else if (this.pending.size) await Promise.allSettled([...this.pending]);
      else return;
    }
  }

  stop(): void {
    this.stopped = true;
    for (const id of [...this.slots.keys()]) this.cancel(id);
  }
}

function outcome(what: string, r: RunResult, timeoutMs: number): string {
  if (r.timedOut) return `${what} took longer than ${Math.round(timeoutMs / 1000)} s and was stopped.`;
  if (r.error && r.code === null && !r.signal) return `${what} couldn't start: ${r.error}`;
  if (r.signal) return `${what} was killed (${r.signal}).`;
  return `${what} exited with code ${r.code}.`;
}

function hasFiles(dir: string): boolean {
  try {
    return lstatSync(dir).isDirectory() && readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}
