import { execFile, execFileSync, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { WIKI_DEFAULT_MODEL, WIKI_JOB_ERROR_LINES, WIKI_JOB_LINES, type DroidModel, type FactoryWikiJob } from '../../shared/factory-wiki.js';
import { redact } from '../jira.js';
import { HttpError } from './feature.js';
export type WikiFloorDef = { id: string; dir: string; repo?: string; name: string };
type Spawn = (command: string, args: readonly string[], options: Parameters<typeof nodeSpawn>[2]) => ChildProcess;
type Git = (args: string[], cwd: string, timeoutMs?: number) => Promise<string>;
export type WikiRunnerOptions = {
  command: () => string | null;
  env: () => Record<string, string>;
  onChange(floorId: string, what: 'state' | 'lines'): void;
  onEnd?(floorId: string, job: FactoryWikiJob): void;
  spawn?: Spawn;
  git?: Git;
  help?: (command: string) => Promise<string>;
  killTree?: (pid: number, signal: NodeJS.Signals) => void;
  isWikiProcess?: (pid: number) => boolean;
  now?: () => number;
  graceMs?: number;
  platform?: NodeJS.Platform;
};
export const WIKI_WORKTREE = 'wiki-run';
export const WIKI_UPLOAD_RULE = 'Upload targets are already decided: Factory cloud yes, GitHub wiki tab no. Run droid wiki-upload with --upload-to factory, never with github in --upload-to, and do not push to the repository’s GitHub wiki.';
const MARKER = 'wiki-run.json';
const SETTINGS = 'wiki-run-settings.json';
const RUN_MODELS = 'wiki-run-models.json';
const RUN_MODELS_MAX = 50;
const MODELS_MS = 10 * 60_000;
const GRACE_MS = 10_000;
const FETCH_TIMEOUT_MS = 120_000;
const LINE_MAX = 240;
const NO_WIKI_URL = 'droid-office-no-github-wiki://blocked/';
type Live = { job: FactoryWikiJob; floor: WikiFloorDef; child?: ChildProcess; cancelled?: boolean; abandoned?: boolean; killTimer?: ReturnType<typeof setTimeout>; tail: string[]; partial: string };
const defaultGit: Git = (args, cwd, timeoutMs = 30_000) =>
  new Promise((resolve, reject) =>
    execFile('git', args, { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) =>
      err ? reject(new Error((stderr || err.message).trim().split('\n').pop() || err.message)) : resolve(stdout.trim()),
    ),
  );
const defaultKillTree = (platform: NodeJS.Platform) => (pid: number, signal: NodeJS.Signals) => {
  if (platform === 'win32') return void execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => {});
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {}
  }
};
function defaultIsWikiProcess(pid: number): boolean {
  try {
    process.kill(pid, 0);
    const args = execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 });
    return /\bexec\b/.test(args) && args.includes('/wiki');
  } catch {
    return false;
  }
}
const clipLine = (s: string) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > LINE_MAX ? `${one.slice(0, LINE_MAX - 1)}…` : one;
};
const cmdArg = (a: string) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
const describeTool = (name: string, input: unknown) => {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const detail = [i.command, i.file_path, i.path, i.pattern, i.url, i.description, i.query].find((v) => typeof v === 'string' && v.trim());
  return detail ? `${name} ${detail}` : name;
};
export function readWikiEvent(line: string): { lines: string[]; sessionId?: string; runId?: string; error?: boolean } {
  const out: { lines: string[]; sessionId?: string; runId?: string; error?: boolean } = { lines: [] };
  const text = line.trim();
  if (!text) return out;
  const runIn = (s: string) => /Wiki run ID:\s*([\w-]{6,})/i.exec(s)?.[1] ?? /app\.factory\.ai\/wiki\/([\w-]{6,})/i.exec(s)?.[1];
  let e: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') throw new Error();
    e = parsed as Record<string, unknown>;
  } catch {
    out.lines.push(clipLine(text));
    const id = runIn(text);
    if (id) out.runId = id;
    return out;
  }
  if (typeof e.session_id === 'string' && e.session_id) out.sessionId = e.session_id;
  const body = (v: unknown) => (typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v));
  if (e.type === 'tool_call') out.lines.push(clipLine(describeTool(String(e.toolName ?? e.toolId ?? 'tool'), e.parameters)));
  else if (e.type === 'tool_result') {
    const v = body(e.value ?? e.content ?? e.result);
    out.runId = runIn(v);
    if (out.runId) out.lines.push(`Uploaded wiki run ${out.runId}`);
    if (e.isError === true || e.is_error === true) out.lines.push(clipLine(`✗ ${v.split('\n').find((l) => l.trim()) ?? 'a tool failed'}`));
  } else if (e.type === 'message' && e.role !== 'user') {
    const v = body(e.text);
    const first = v.split('\n').find((l) => l.trim());
    if (first) out.lines.push(clipLine(first));
    out.runId = runIn(v);
  } else if (e.type === 'completion') {
    const v = body(e.finalText);
    out.runId = runIn(v);
    const first = v.split('\n').find((l) => l.trim());
    if (first) out.lines.push(clipLine(first));
  } else if (e.type === 'error') void ((out.error = true), out.lines.push(clipLine(`✗ ${body(e.message ?? e.error ?? 'error')}`)));
  if (!out.runId) delete out.runId;
  return out;
}
export function parseDroidModels(help: string): DroidModel[] {
  const details = new Map<string, { efforts?: string[]; defaultEffort?: string }>();
  const models: DroidModel[] = [];
  let section: 'factory' | 'custom' | 'details' | undefined;
  for (const raw of help.split('\n')) {
    const line = raw.trimEnd();
    if (/^\S/.test(line)) {
      section = /^Available Models:/i.test(line) ? 'factory' : /^Custom Models:/i.test(line) ? 'custom' : /^Model details:/i.test(line) ? 'details' : undefined;
      continue;
    }
    if (!section || !line.trim()) continue;
    if (section === 'details') {
      const m = /^\s*-\s*(.+?):\s*supports reasoning:\s*\w+;\s*supported:\s*\[([^\]]*)\];\s*default:\s*([\w-]+)/i.exec(line);
      if (m)
        details.set(m[1].trim(), {
          efforts: m[2]
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          defaultEffort: m[3],
        });
    } else {
      const m = /^\s+(\S+)\s{2,}(.+)$/.exec(line);
      if (m && !/\[Deprecated\]/i.test(m[2])) models.push({ id: m[1], name: m[2].replace(/\s*\(default\)\s*$/i, '').trim(), ...(section === 'custom' ? { custom: true } : {}) });
    }
  }
  return models.map((m) => ({ ...m, ...details.get(m.name) }));
}
export function wikiRunSettings(model: Pick<DroidModel, 'id' | 'defaultEffort'>) {
  const s: Record<string, string> = {};
  for (const tier of ['light', 'medium', 'heavy']) {
    s[`${tier}Model`] = model.id;
    if (model.defaultEffort) s[`${tier}ReasoningEffort`] = model.defaultEffort;
  }
  return { subagentAutonomyLevel: 'high', subagentModelSettings: s };
}
export function wikiGitBlock(origin: string, env: Record<string, string | undefined> = {}): Record<string, string> {
  const m = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(origin.trim());
  if (!m) return {};
  const slug = `${m[1]}/${m[2]}`;
  const wikis = [`https://github.com/${slug}.wiki`, `http://github.com/${slug}.wiki`, `git@github.com:${slug}.wiki`, `ssh://git@github.com/${slug}.wiki`];
  const from = Number.parseInt(env.GIT_CONFIG_COUNT ?? '', 10) || 0;
  const out: Record<string, string> = { GIT_CONFIG_COUNT: String(from + wikis.length) };
  return wikis.forEach((url, i) => ((out[`GIT_CONFIG_KEY_${from + i}`] = `url.${NO_WIKI_URL}.insteadOf`), (out[`GIT_CONFIG_VALUE_${from + i}`] = url))), out;
}
export class WikiRunner {
  private live = new Map<string, Live>();
  private adopted = new Set<string>();
  private spawn: Spawn;
  private git: Git;
  private killTree: (pid: number, signal: NodeJS.Signals) => void;
  private isWikiProcess: (pid: number) => boolean;
  private now: () => number;
  private platform: NodeJS.Platform;
  private help: (command: string) => Promise<string>;
  private modelList?: { at: number; models: Promise<DroidModel[]> };
  private runModels = new Map<string, Record<string, { model: string; modelName?: string }>>();
  constructor(private opts: WikiRunnerOptions) {
    void ((this.spawn = opts.spawn ?? (nodeSpawn as Spawn)), (this.git = opts.git ?? defaultGit), (this.platform = opts.platform ?? process.platform));
    this.help =
      opts.help ??
      ((command) =>
        new Promise((resolve, reject) =>
          execFile(command, ['exec', '--help'], { env: this.opts.env(), encoding: 'utf8', timeout: 20_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, shell: this.platform === 'win32' && /\.(cmd|bat)$/i.test(command) }, (err, stdout) =>
            err && !stdout ? reject(err) : resolve(stdout),
          ),
        ));
    void ((this.killTree = opts.killTree ?? defaultKillTree(this.platform)), (this.isWikiProcess = opts.isWikiProcess ?? defaultIsWikiProcess), (this.now = opts.now ?? Date.now));
  }
  job = (floorId: string) => this.live.get(floorId)?.job;
  modelOf = (floor: WikiFloorDef, runId: string) => this.modelsOf(floor)[runId];
  busy = (): boolean => [...this.live.values()].some((l) => l.job.state === 'starting' || l.job.state === 'running');
  private dataDir = (floor: WikiFloorDef) => path.join(floor.dir, '.droid-office');
  models(): Promise<DroidModel[]> {
    const command = this.opts.command();
    if (!command) return Promise.resolve([]);
    if (!this.modelList || this.now() - this.modelList.at > MODELS_MS) this.modelList = { at: this.now(), models: this.help(command).then(parseDroidModels, () => []) };
    return this.modelList.models;
  }
  private modelsOf(floor: WikiFloorDef): Record<string, { model: string; modelName?: string }> {
    let m = this.runModels.get(floor.id);
    if (!m) {
      try {
        const raw = JSON.parse(readFileSync(path.join(this.dataDir(floor), RUN_MODELS), 'utf8'));
        m = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      } catch {
        m = {};
      }
      this.runModels.set(floor.id, m ?? {});
    }
    return m ?? {};
  }
  private rememberModel(live: Live) {
    const { runId, model, modelName } = live.job;
    if (!runId || !model) return;
    const kept = Object.fromEntries(Object.entries({ ...this.modelsOf(live.floor), [runId]: { model, ...(modelName ? { modelName } : {}) } }).slice(-RUN_MODELS_MAX));
    this.runModels.set(live.floor.id, kept);
    try {
      writeFileSync(path.join(this.dataDir(live.floor), RUN_MODELS), JSON.stringify(kept));
    } catch {}
  }
  adopt(floor: WikiFloorDef) {
    if (this.adopted.has(floor.id)) return;
    this.adopted.add(floor.id);
    const marker = path.join(this.dataDir(floor), MARKER);
    let left: { pid?: number; startedAt?: number; by?: string; model?: string; modelName?: string } | undefined;
    try {
      left = JSON.parse(readFileSync(marker, 'utf8'));
    } catch {}
    if (!left && !existsSync(path.join(this.dataDir(floor), WIKI_WORKTREE))) return;
    if (left?.pid && this.isWikiProcess(left.pid)) this.killTree(left.pid, 'SIGKILL');
    void (void this.removeWorktree(floor), rmSync(marker, { force: true }), rmSync(path.join(this.dataDir(floor), SETTINGS), { force: true }));
    if (left && !this.live.has(floor.id)) {
      this.live.set(floor.id, {
        floor,
        tail: [],
        partial: '',
        job: {
          state: 'lost',
          by: typeof left.by === 'string' ? left.by : 'Someone',
          startedAt: typeof left.startedAt === 'number' ? left.startedAt : 0,
          endedAt: this.now(),
          lines: [],
          ...(typeof left.model === 'string' ? { model: left.model } : {}),
          ...(typeof left.modelName === 'string' ? { modelName: left.modelName } : {}),
          error: 'The office stopped while /wiki was running, which ended that run. Generate it again.',
        },
      });
      this.opts.onChange(floor.id, 'state');
    }
  }
  start(floor: WikiFloorDef, by: string, key: string, model: DroidModel = { id: WIKI_DEFAULT_MODEL, name: WIKI_DEFAULT_MODEL }): FactoryWikiJob {
    this.adopt(floor);
    const was = this.live.get(floor.id);
    if (was && (was.job.state === 'starting' || was.job.state === 'running')) throw new HttpError(409, `/wiki is already running for ${floor.name}, started by ${was.job.by}.`);
    const command = this.opts.command();
    if (!command) throw new HttpError(409, 'The office can’t find its Droid command, so it can’t run /wiki. Install the Droid CLI, or say where it is with --agent.');
    const live: Live = { floor, tail: [], partial: '', job: { state: 'starting', by, startedAt: this.now(), lines: ['Fetching the default branch…'], model: model.id, modelName: model.name } };
    return this.live.set(floor.id, live), this.opts.onChange(floor.id, 'state'), void this.run(live, command, key, model), live.job;
  }
  cancel(floorId: string, by: string): boolean {
    const live = this.live.get(floorId);
    if (!live || (live.job.state !== 'starting' && live.job.state !== 'running')) return false;
    void ((live.cancelled = true), (live.job = { ...live.job, lines: [...live.job.lines, `Stopping (${by})…`].slice(-WIKI_JOB_LINES) }), this.opts.onChange(floorId, 'lines'));
    const pid = live.child?.pid;
    if (pid) void (this.killTree(pid, 'SIGTERM'), (live.killTimer = setTimeout(() => this.killTree(pid, 'SIGKILL'), this.opts.graceMs ?? GRACE_MS)).unref?.());
    return true;
  }
  stopAll() {
    for (const live of this.live.values()) {
      if (live.job.state !== 'starting' && live.job.state !== 'running') continue;
      live.abandoned = true;
      if (live.child?.pid) this.killTree(live.child.pid, 'SIGKILL');
    }
  }
  private async run(live: Live, command: string, key: string, model: DroidModel) {
    const { floor } = live;
    const worktree = path.join(this.dataDir(floor), WIKI_WORKTREE);
    let ref: string;
    try {
      await this.git(['fetch', '--quiet', 'origin'], floor.dir, FETCH_TIMEOUT_MS).catch((err) => this.lines(live, [`Couldn’t fetch origin (${(err as Error).message}); using what’s here.`]));
      ref = await this.defaultRef(floor.dir);
      if (live.cancelled) return this.end(live, 'cancelled');
      void (await this.removeWorktree(floor), await this.git(['worktree', 'add', '--detach', '--force', worktree, ref], floor.dir));
      live.job.commit = (await this.git(['rev-parse', '--short', 'HEAD'], worktree).catch(() => '')) || undefined;
    } catch (err) {
      return this.end(live, 'failed', `Couldn’t make a clean checkout of the default branch: ${(err as Error).message}`);
    }
    if (live.cancelled || live.abandoned) return this.end(live, 'cancelled');
    const origin = await this.git(['remote', 'get-url', 'origin'], worktree).catch(() => '');
    if (live.cancelled || live.abandoned) return this.end(live, 'cancelled');
    const settings = path.join(this.dataDir(floor), SETTINGS);
    const args = ['exec', '--auto', 'high', '-m', model.id, '--settings', settings, '--append-system-prompt', WIKI_UPLOAD_RULE, '--output-format', 'stream-json', '--tag', 'droid-office-wiki', '--cwd', worktree, `/wiki ${WIKI_UPLOAD_RULE}`];
    const shell = this.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
    const env = this.opts.env();
    const note = { startedAt: live.job.startedAt, by: live.job.by, model: model.id, modelName: model.name };
    let child: ChildProcess;
    try {
      void (writeFileSync(settings, JSON.stringify(wikiRunSettings(model))), writeFileSync(path.join(this.dataDir(floor), MARKER), JSON.stringify(note)));
      child = this.spawn(command, shell ? args.map(cmdArg) : args, {
        cwd: worktree,
        env: { ...env, ...wikiGitBlock(origin, env), FACTORY_API_KEY: key },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: this.platform !== 'win32',
        windowsHide: true,
        shell,
      });
    } catch (err) {
      return this.end(live, 'failed', `Couldn’t start ${path.basename(command)}: ${(err as Error).message}`);
    }
    live.child = child;
    if (child.pid) writeFileSync(path.join(this.dataDir(floor), MARKER), JSON.stringify({ pid: child.pid, ...note }));
    live.job = { ...live.job, state: 'running', lines: [...live.job.lines, `Running /wiki on ${ref}${live.job.commit ? ` (${live.job.commit})` : ''} with ${model.name}…`].slice(-WIKI_JOB_LINES) };
    this.opts.onChange(floor.id, 'state');
    const read = (chunk: Buffer | string) => {
      const parts = redact(live.partial + chunk.toString(), [key]).split('\n');
      live.partial = parts.pop() ?? '';
      const shown: string[] = [];
      for (const p of parts) {
        const ev = readWikiEvent(p);
        if (ev.sessionId && !live.job.sessionId) live.job.sessionId = ev.sessionId;
        if (ev.runId) live.job.runId = ev.runId;
        shown.push(...ev.lines);
      }
      if (shown.length) this.lines(live, shown);
    };
    void (child.stdout?.on('data', read), child.stderr?.on('data', read));
    let ended = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null, err?: Error) => {
      if (ended) return;
      ended = true;
      if (live.killTimer) clearTimeout(live.killTimer);
      if (live.abandoned) return;
      if (live.partial) read('\n');
      if (live.cancelled) return this.end(live, 'cancelled');
      if (err) return this.end(live, 'failed', `Couldn’t run ${path.basename(command)}: ${redact(err.message, [key])}`);
      if (code === 0) return this.end(live, 'done');
      this.end(live, 'failed', [`/wiki didn’t finish: ${signal ? `it was stopped (${signal})` : `it exited with ${code}`}.`, ...live.tail.slice(-WIKI_JOB_ERROR_LINES)].join('\n'));
    };
    void (child.on('error', (err) => finish(null, null, err)), child.on('close', (code, signal) => finish(code, signal)));
  }
  private async defaultRef(dir: string): Promise<string> {
    const head = await this.git(['rev-parse', '--abbrev-ref', 'origin/HEAD'], dir).catch(() => '');
    if (head && head !== 'origin/HEAD') return head;
    for (const ref of ['origin/main', 'origin/master'])
      if (
        await this.git(['rev-parse', '--verify', '--quiet', ref], dir).then(
          () => true,
          () => false,
        )
      )
        return ref;
    throw new Error('origin has no default branch the office can find (origin/HEAD, main or master)');
  }
  private async removeWorktree(floor: WikiFloorDef) {
    const worktree = path.join(this.dataDir(floor), WIKI_WORKTREE);
    void (await this.git(['worktree', 'remove', '--force', worktree], floor.dir).catch(() => undefined), rmSync(worktree, { recursive: true, force: true }));
    await this.git(['worktree', 'prune'], floor.dir).catch(() => undefined);
  }
  private lines(live: Live, more: string[]) {
    const add = more.filter((l, i) => l !== (i ? more[i - 1] : live.job.lines.at(-1)));
    if (!add.length) return;
    void ((live.tail = [...live.tail, ...add].slice(-WIKI_JOB_ERROR_LINES)), (live.job = { ...live.job, lines: [...live.job.lines, ...add].slice(-WIKI_JOB_LINES) }), this.opts.onChange(live.floor.id, 'lines'));
  }
  private end(live: Live, state: 'done' | 'failed' | 'cancelled', error?: string) {
    if (this.live.get(live.floor.id) !== live || live.abandoned) return;
    const lines = state === 'cancelled' ? [...live.job.lines, 'Stopped.'] : state === 'done' ? [...live.job.lines, 'Done: the wiki is uploaded.'] : live.job.lines;
    void ((live.job = { ...live.job, state, endedAt: this.now(), lines: lines.slice(-WIKI_JOB_LINES), ...(error ? { error } : {}) }), (live.child = undefined));
    if (state === 'done') this.rememberModel(live);
    void (rmSync(path.join(this.dataDir(live.floor), MARKER), { force: true }), rmSync(path.join(this.dataDir(live.floor), SETTINGS), { force: true }), void this.removeWorktree(live.floor));
    void (this.opts.onChange(live.floor.id, 'state'), this.opts.onEnd?.(live.floor.id, live.job));
  }
}
