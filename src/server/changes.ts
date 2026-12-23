import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ImageResult } from './decor.js';
import { changedImageType, type ChangedFile, type ChangeStatus, type ChangesState } from '../shared/protocol.js';
import { githubPulls } from './github.js';
import type { PullHost } from './forge.js';
import { Worktrees } from './worktrees.js';
import { checkoutDirty, choosePullBase, pushBranch } from './open-pull.js';
const POLL_MS = 10_000;
const UNHOOKED_POLL_MS = 2000;
const MAX_FILES = 400;
const MAX_DIFF = 200_000;
const MAX_COUNT_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export type ChangesTarget = {
  name: string;
  cwd: string;
  rel: string;
  worktreeBase?: string;
  baseBranch?: string | null;
  prBaseFallback?: string | null;
  openPull?(branch: string): { number: number; url: string } | undefined;
  refreshGitHub?(): void;
  hooked?: boolean;
};
export type ChangesEvents = { state(state: ChangesState, clients: string[]): void; toast(text: string, level: 'info' | 'warn' | 'error', workerId?: string): void; refreshGitHub(): void };
type Watch = { workerId: string; repo?: string; clients: Set<string>; timer?: NodeJS.Timeout; polling: boolean; again?: boolean; last?: ChangesState; lastKey?: string; busy?: string };
class GitError extends Error {}
type Result = { out: string; err: string; code: number };
const run = (cmd: string, args: string[], cwd: string, timeout = 30_000): Promise<Result> =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (err, stdout, stderr) => {
      if (!err) return resolve({ out: stdout, err: stderr, code: 0 });
      const e = err as NodeJS.ErrnoException & { code?: number | string; killed?: boolean };
      if (typeof e.code === 'number') return resolve({ out: stdout, err: stderr, code: e.code });
      if (e.code === 'ENOENT') return reject(new GitError(`${cmd} is not installed on the server`));
      if (e.killed) return reject(new GitError(`${cmd} ${args[0]} took more than ${Math.round(timeout / 1000)}s and was stopped`));
      reject(new GitError(String(e.message || err)));
    });
  });
const runBytes = (cmd: string, args: string[], cwd: string, maxBytes: number, timeout = 30_000): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, encoding: 'buffer', maxBuffer: maxBytes, timeout, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const e = err as NodeJS.ErrnoException & { code?: number | string; killed?: boolean };
      if (typeof e.code === 'number') return reject(new GitError(reason({ out: '', err: stderr.toString('utf8'), code: e.code }, `${cmd} ${args[0]} failed`)));
      if (e.code === 'ENOENT') return reject(new GitError(`${cmd} is not installed on the server`));
      if (e.killed) return reject(new GitError(`${cmd} ${args[0]} took more than ${Math.round(timeout / 1000)}s and was stopped`));
      reject(new GitError(String(e.message || err)));
    });
  });
function reason(r: Result, fallback: string): string {
  const lines = r.err
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const line = lines.find((l) => /^(fatal|error):/i.test(l)) ?? lines[lines.length - 1];
  return line ? line.replace(/^(fatal|error):\s*/i, '') : fallback;
}
async function git(args: string[], cwd: string, timeout?: number): Promise<string> {
  const r = await run('git', args, cwd, timeout);
  if (r.code !== 0) throw new GitError(reason(r, `git ${args[0]} failed`));
  return r.out.replace(/\n$/, '');
}
async function gitMaybe(args: string[], cwd: string): Promise<string | undefined> {
  try {
    return await git(args, cwd);
  } catch {
    return undefined;
  }
}
function fields(out: string): string[] {
  const f = out.split('\0');
  if (f[f.length - 1] === '') f.pop();
  return f;
}
async function diffFiles(cwd: string, ref: string | undefined, counts: boolean): Promise<Map<string, ChangedFile>> {
  const refs = ref ? [ref] : [];
  // Git writes the raw records first, then the line counts for that same diff.
  const records = fields(await git(['diff', '--raw', ...(counts ? ['--numstat', '--no-abbrev'] : []), '-M', '-z', ...refs], cwd));
  const files = new Map<string, ChangedFile>();
  let i = 0;
  while (records[i]?.startsWith(':')) {
    const header = records[i++];
    const kind = header[header.lastIndexOf(' ') + 1];
    const renamed = kind === 'R' || kind === 'C';
    const from = renamed ? records[i++] : undefined;
    const p = records[i++];
    if (p === undefined) break;
    const status: ChangeStatus = renamed ? 'R' : kind === 'A' || kind === 'D' || kind === 'T' ? kind : 'M';
    // A deletion has no filesystem timestamp. Use the compared blob and modes
    // from this exact diff, including when it falls back to HEAD or the index.
    files.set(p, { path: p, from, status, additions: 0, deletions: 0, binary: false, uncommitted: false, sig: header });
  }
  while (i < records.length) {
    const [a, d, ...name] = records[i++].split('\t');
    const p0 = name.join('\t');
    const p = p0 === '' ? records[(i += 2) - 1] : p0;
    const f = p === undefined ? undefined : files.get(p);
    if (!f) continue;
    if (a === '-') f.binary = true;
    else void ((f.additions = Number(a) || 0), (f.deletions = Number(d) || 0));
  }
  return files;
}
function dirtyFiles(status: string): Map<string, ChangedFile> {
  const files = new Map<string, ChangedFile>();
  const sf = fields(status);
  for (let i = 0; i < sf.length; ) {
    const rec = sf[i++];
    const xy = rec.slice(0, 2);
    const p = rec.slice(3);
    const renamed = /[RC]/.test(xy);
    const from = renamed ? sf[i++] : undefined;
    const kind: ChangeStatus = xy === '??' ? '?' : renamed ? 'R' : xy.includes('D') ? 'D' : xy.includes('A') ? 'A' : xy.includes('T') ? 'T' : 'M';
    files.set(p, { path: p, from, status: kind, additions: 0, deletions: 0, binary: false, uncommitted: true, sig: '' });
  }
  return files;
}
async function countLines(file: string, buf: Buffer): Promise<{ lines: number; binary: boolean } | undefined> {
  try {
    const s = await stat(file);
    if (!s.isFile() || !s.size || s.size > MAX_COUNT_BYTES) return { lines: 0, binary: false };
    const handle = await open(file, 'r');
    try {
      let total = 0;
      let lines = 0;
      let last = 10;
      while (total < s.size) {
        const length = Math.min(s.size - total, total < 8000 ? 8000 - total : buf.length);
        const { bytesRead } = await handle.read(buf, 0, length);
        if (!bytesRead) return undefined;
        if (total < 8000 && buf.subarray(0, bytesRead).includes(0)) return { lines: 0, binary: true };
        for (let i = 0; i < bytesRead; i++) if (buf[i] === 10) lines++;
        last = buf[bytesRead - 1];
        total += bytesRead;
      }
      return { lines: lines + Number(last !== 10), binary: false };
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}
export async function insideCheckout(cwd: string, file: string): Promise<string | undefined> {
  try {
    const root = await realpath(cwd);
    const abs = await realpath(path.resolve(root, file));
    const rel = path.relative(root, abs);
    return !rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? undefined : abs;
  } catch {
    return undefined;
  }
}
async function signature(file: string): Promise<string> {
  try {
    const s = await stat(file, { bigint: true });
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch {
    return '';
  }
}
const watchKey = (workerId: string, repo?: string) => (repo ? `${workerId} ${repo}` : workerId);
const openedKey = (repo: string | undefined, branch: string) => `${repo ?? ''}\n${branch}`;
export class Changes {
  private watches = new Map<string, Watch>();
  private opened = new Map<string, { number: number; url: string }>();
  constructor(
    private baseBranch: string | undefined,
    private target: (workerId: string, repo?: string) => ChangesTarget | undefined,
    private openPull: (branch: string) => { number: number; url: string } | undefined,
    private events: ChangesEvents,
    private pulls: PullHost = githubPulls,
  ) {
    if (baseBranch === 'HEAD') this.baseBranch = undefined;
  }
  watch(workerId: string, clientId: string, repo?: string) {
    const key = watchKey(workerId, repo);
    const w = this.entry(workerId, repo);
    void ((w.timer ??= setInterval(() => void this.poll(key), this.target(workerId, repo)?.hooked ? POLL_MS : UNHOOKED_POLL_MS)), w.clients.add(clientId));
    if (w.last) this.events.state(w.last, [clientId]);
    void this.poll(key, true);
  }
  unwatch(workerId: string, clientId: string, repo?: string) {
    this.unwatchKey(watchKey(workerId, repo), clientId);
  }
  unwatchAll(clientId: string) {
    for (const key of [...this.watches.keys()]) this.unwatchKey(key, clientId);
  }
  touched(workerId: string) {
    for (const [key, w] of this.watches) if (w.workerId === workerId && w.clients.size) void this.poll(key, true);
  }
  forget(workerId: string) {
    for (const [key, w] of [...this.watches]) if (w.workerId === workerId) this.drop(key);
  }
  stop() {
    for (const key of [...this.watches.keys()]) this.drop(key);
  }
  async diff(workerId: string, filePath: string, repo?: string): Promise<{ diff: string; truncated: boolean } | string> {
    const t = this.target(workerId, repo);
    if (!t) return 'No such worker';
    const match = await this.changedFile(t, filePath);
    if (typeof match === 'string') return match;
    const { file, commit } = match;
    try {
      let out: string;
      if (file.status === '?') {
        const r = await run('git', ['diff', '--no-index', '--', '/dev/null', file.path], t.cwd);
        if (r.code > 1) throw new GitError(reason(r, 'git diff failed'));
        out = r.out;
      } else out = (await this.comparison(t, file, commit)).diff;
      const truncated = out.length > MAX_DIFF;
      return { diff: truncated ? out.slice(0, MAX_DIFF) : out, truncated };
    } catch (err) {
      return (err as Error).message;
    }
  }
  async file(workerId: string, filePath: string, side: 'old' | 'new', repo?: string): Promise<ImageResult> {
    if (!changedImageType(filePath)) return { status: 415, error: 'Only pictures can be previewed' };
    const t = this.target(workerId, repo);
    if (!t) return { status: 404, error: 'No such worker' };
    const match = await this.changedFile(t, filePath);
    if (typeof match === 'string') return { status: 404, error: match };
    const { file, commit } = match;
    const name = side === 'old' ? (file.from ?? file.path) : file.path;
    const type = changedImageType(name);
    if (!type) return { status: 415, error: 'Only pictures can be previewed' };
    try {
      if (side === 'new') {
        if (file.status === 'D') return { status: 404, error: 'That file was deleted' };
        const abs = await insideCheckout(t.cwd, name);
        if (!abs) return { status: 404, error: 'That file is not in the checkout' };
        const s = await stat(abs);
        if (!s.isFile()) return { status: 404, error: 'That is not a file' };
        return s.size > MAX_IMAGE_BYTES ? { status: 413, error: `That picture is over ${MAX_IMAGE_BYTES / 1024 / 1024} MB` } : { type, body: await readFile(abs) };
      }
      if (file.status === '?' || file.status === 'A') return { status: 404, error: 'That file is new' };
      const object = `${(await this.comparison(t, file, commit)).commit ?? ''}:${name}`;
      const size = Number(await git(['cat-file', '-s', object], t.cwd));
      return size > MAX_IMAGE_BYTES ? { status: 413, error: `That picture is over ${MAX_IMAGE_BYTES / 1024 / 1024} MB` } : { type, body: await runBytes('git', ['cat-file', 'blob', object], t.cwd, MAX_IMAGE_BYTES + 1) };
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 404, error: 'That file is gone' } : { status: 500, error: (err as Error).message };
    }
  }
  async commit(workerId: string, message: string, who: string, repo?: string): Promise<string | undefined> {
    const msg = message.trim();
    if (!msg) return 'The commit needs a message';
    return this.action(workerId, repo, 'Committing…', async (t) => {
      void (await git(['add', '-A'], t.cwd), await git(['commit', '-q', '-m', msg], t.cwd, 120_000));
      const subject = msg.split('\n')[0];
      this.events.toast(`${who} committed “${subject.length > 60 ? `${subject.slice(0, 59)}…` : subject}” at ${t.name}'s desk`, 'info', workerId);
    });
  }
  async discard(workerId: string, filePath: string | undefined, who: string, repo?: string): Promise<string | undefined> {
    return this.action(workerId, repo, 'Discarding…', async (t, w) => {
      if (filePath !== undefined) {
        const dirty = dirtyFiles(await git(['status', '--porcelain=v1', '-z', '-uall'], t.cwd));
        const file = dirty.get(filePath) ?? [...dirty.values()].find((f) => f.from === filePath);
        if (!file) return 'That file has no uncommitted changes';
        if (file.status === '?' && (await gitMaybe(['cat-file', '-e', `HEAD:${file.path}`], t.cwd)) === undefined) await git(['clean', '-f', '--', file.path], t.cwd);
        else await git(['restore', '--source=HEAD', '--staged', '--worktree', '--', ...(file.from ? [file.from] : []), file.path], t.cwd);
        this.events.toast(`${who} discarded the changes to ${path.basename(file.path)} at ${t.name}'s desk`, 'info', workerId);
      } else {
        const n = w.last?.files.filter((f) => f.uncommitted).length ?? 0;
        void (await git(['reset', '-q', '--hard'], t.cwd), await git(['clean', '-fd'], t.cwd));
        this.events.toast(`${who} discarded ${n ? `${n} uncommitted change${n > 1 ? 's' : ''}` : 'the uncommitted changes'} at ${t.name}'s desk`, 'info', workerId);
      }
      return undefined;
    });
  }
  async pullRequest(workerId: string, title: string, body: string, who: string, repo?: string): Promise<string | undefined> {
    if (!title.trim()) return 'The pull request needs a title';
    return this.action(workerId, repo, 'Pushing the branch and opening a pull request…', async (t, w) => {
      const s = await this.compute(w, t);
      if (s.error) return s.error;
      if (!s.branch || !s.prBase) return "This checkout isn't on a branch of its own";
      if (s.pr) return `There's already a pull request for ${s.branch}: ${s.pr.url}`;
      if (await checkoutDirty(t.cwd)) return 'Commit the changes first';
      if (!s.ahead) return `${s.branch} has no commits that ${s.prBase} lacks`;
      await pushBranch(t.cwd, s.branch, 120_000);
      const { number, url } = await this.pulls.createPull(t.cwd, s.branch, s.prBase, title.trim(), body);
      void (this.opened.set(openedKey(repo, s.branch), { number, url }), this.events.toast(`${who} opened a pull request for ${t.name}: ${url}`, 'info', workerId));
      if (t.refreshGitHub) t.refreshGitHub();
      else this.events.refreshGitHub();
      return undefined;
    });
  }
  private drop(key: string) {
    const w = this.watches.get(key);
    if (!w) return;
    void (clearInterval(w.timer), this.watches.delete(key));
  }
  private unwatchKey(key: string, clientId: string) {
    const w = this.watches.get(key);
    if (!w) return;
    w.clients.delete(clientId);
    if (!w.clients.size && !w.busy) this.drop(key);
  }
  private entry(workerId: string, repo?: string): Watch {
    const key = watchKey(workerId, repo);
    let w = this.watches.get(key);
    if (!w) void ((w = { workerId, repo, clients: new Set(), polling: false }), this.watches.set(key, w));
    return w;
  }
  private async changedFile(t: ChangesTarget, filePath: string) {
    try {
      const { base, list } = await this.scan(t, false);
      const file = list.find((f) => f.path === filePath);
      return file ? { file, commit: base.commit } : 'That file has no changes';
    } catch (err) {
      return String((err as Error).message ?? err);
    }
  }
  private async comparison(t: ChangesTarget, file: ChangedFile, base: string): Promise<{ diff: string; commit?: string }> {
    for (const commit of file.uncommitted ? [base, 'HEAD', undefined] : [base]) {
      const diff = await git(['diff', '-M', ...(commit ? [commit] : []), '--', ...(file.from ? [file.from] : []), file.path], t.cwd);
      if (diff || !file.uncommitted || commit === undefined) return { diff, commit };
    }
    return { diff: '', commit: base };
  }
  private async action(workerId: string, repo: string | undefined, label: string, fn: (t: ChangesTarget, w: Watch) => Promise<string | undefined>): Promise<string | undefined> {
    const t = this.target(workerId, repo);
    if (!t) return 'No such worker';
    const key = watchKey(workerId, repo);
    const w = this.entry(workerId, repo);
    if (w.busy) return `Hold on — still ${w.busy.toLowerCase().replace(/…$/, '')}`;
    w.busy = label;
    if (w.last) this.push(w, { ...w.last, busy: label });
    let error: string | undefined;
    try {
      error = await fn(t, w);
    } catch (err) {
      error = err instanceof GitError ? err.message : String((err as Error).message ?? err);
    }
    void ((w.busy = undefined), (w.lastKey = undefined), await this.poll(key, true));
    if (!w.clients.size) this.drop(key);
    return error;
  }
  private async poll(key: string, now = false) {
    const w = this.watches.get(key);
    if (!w || (!now && !w.clients.size)) return;
    if (w.polling) {
      if (now) w.again = true;
      return;
    }
    w.polling = true;
    try {
      const t = this.target(w.workerId, w.repo);
      const state = t ? await this.compute(w, t) : errorState(w, '', 'No such worker');
      if (w.busy) state.busy = w.busy;
      const key = JSON.stringify({ ...state, at: 0 });
      if (key !== w.lastKey) void ((w.lastKey = key), this.push(w, state));
      w.last = state;
    } finally {
      w.polling = false;
      if (w.again && this.watches.get(key) === w) void ((w.again = false), void this.poll(key, true));
    }
  }
  private push(w: Watch, state: ChangesState) {
    w.last = state;
    if (w.clients.size) this.events.state(state, [...w.clients]);
  }
  private async baseCommit(t: ChangesTarget) {
    const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD'], t.cwd).catch(() => {
      throw new GitError('No commits yet');
    });
    const branch = (await gitMaybe(['rev-parse', '--abbrev-ref', 'HEAD'], t.cwd)) || 'HEAD';
    const onBranch = branch !== 'HEAD';
    const baseBranch = t.baseBranch === undefined ? this.baseBranch : t.baseBranch === 'HEAD' ? undefined : (t.baseBranch ?? undefined);
    let refs: string[] = [];
    let label = 'HEAD';
    if (baseBranch && branch !== baseBranch && (await gitMaybe(['rev-parse', '--verify', '--quiet', `refs/heads/${baseBranch}`], t.cwd))) {
      const remote = `refs/remotes/origin/${baseBranch}`;
      void ((refs = (await gitMaybe(['rev-parse', '--verify', '--quiet', remote], t.cwd)) ? [baseBranch, remote] : [baseBranch]), (label = baseBranch));
    } else if (t.worktreeBase && branch !== baseBranch) void ((refs = [t.worktreeBase]), (label = t.worktreeBase.slice(0, 7)));
    else {
      const up = await gitMaybe(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], t.cwd);
      if (up) void ((refs = [up]), (label = up));
    }
    const commit = (refs.length && (await gitMaybe(['merge-base', 'HEAD', ...refs], t.cwd))) || head;
    return { commit, label, branch: onBranch ? branch : undefined, baseBranch };
  }
  private async scan(t: ChangesTarget, counts: boolean) {
    const base = await this.baseCommit(t);
    const [files, status] = await Promise.all([diffFiles(t.cwd, base.commit, counts), git(['status', '--porcelain=v1', '-z', '-uall'], t.cwd)]);
    const dirty = dirtyFiles(status);
    const missing = [...dirty.values()].filter((f) => f.status !== '?' && !files.has(f.path));
    for (const ref of ['HEAD', undefined]) {
      if (!missing.length) break;
      const fallback = await diffFiles(t.cwd, ref, counts);
      for (let i = missing.length - 1; i >= 0; i--) {
        const f = fallback.get(missing[i].path);
        if (f) void (files.set(f.path, f), missing.splice(i, 1));
      }
    }
    for (const f of dirty.values()) {
      if (f.status === '?' || !files.has(f.path)) files.set(f.path, f);
      files.get(f.path)!.uncommitted = true;
      const old = f.from === undefined ? undefined : files.get(f.from);
      if (old) old.uncommitted = true;
    }
    const all = [...files.values()].sort((a, b) => Number(b.uncommitted) - Number(a.uncommitted) || a.path.localeCompare(b.path));
    const list = all.slice(0, MAX_FILES);
    return { base, list, more: all.length - list.length };
  }
  private async compute({ workerId, repo, last }: Watch, t: ChangesTarget): Promise<ChangesState> {
    try {
      const { base, list, more } = await this.scan(t, true);
      const trees = new Worktrees(t.cwd);
      const named = (b: string | null | undefined) => (b && b !== 'HEAD' ? b : undefined);
      const configured = t.openPull ? undefined : this.baseBranch;
      const prBase = base.branch && base.branch !== base.baseBranch ? await choosePullBase(trees, base.branch, { from: named(t.baseBranch), configured, current: named(t.prBaseFallback) }) : undefined;
      const previous = new Map(last?.files.filter((f) => f.status === '?' && f.sig).map((f) => [f.path, f]));
      const pending = list.values();
      await Promise.all(
        Array.from({ length: Math.min(8, list.length) }, async () => {
          let buffer: Buffer | undefined;
          for (const f of pending) {
            const abs = path.join(t.cwd, f.path);
            const stamp = f.status === 'D' ? '' : await signature(abs);
            if (f.status !== '?') {
              f.sig = createHash('sha256')
                .update(`${stamp}\0${f.sig}\0${f.from ?? ''}`)
                .digest('base64url');
              continue;
            }
            f.sig = stamp;
            if (!f.sig) continue;
            const old = previous.get(f.path);
            if (old?.sig === f.sig) {
              f.additions = old.additions;
              f.binary = old.binary;
              continue;
            }
            const counts = await countLines(abs, (buffer ??= Buffer.allocUnsafe(64 * 1024)));
            if (!counts || (await signature(abs)) !== f.sig) f.sig = '';
            if (counts) void ((f.additions = counts.lines), (f.binary = counts.binary));
          }
        }),
      );
      const ahead = Number(await gitMaybe(['rev-list', '--count', `${base.commit}..HEAD`], t.cwd)) || 0;
      const subject = ahead ? await gitMaybe(['log', '-1', '--format=%s'], t.cwd) : undefined;
      const pr = base.branch ? (this.opened.get(openedKey(repo, base.branch)) ?? (t.openPull ?? this.openPull)(base.branch)) : undefined;
      return { workerId, ...(repo ? { repo } : {}), dir: t.rel, branch: base.branch ?? 'HEAD', base: base.label, ahead, subject, files: list, more, prBase, pr, at: Date.now() };
    } catch (err) {
      return errorState({ workerId, repo }, t.rel, err instanceof GitError ? err.message : String((err as Error).message ?? err));
    }
  }
}
function errorState({ workerId, repo }: { workerId: string; repo?: string }, dir: string, error: string): ChangesState {
  return { workerId, ...(repo ? { repo } : {}), dir, base: 'HEAD', ahead: 0, files: [], more: 0, error, at: Date.now() };
}
