import { execFileSync, spawn } from 'node:child_process';
import { type Dirent, accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FLOOR_PALETTES, MAX_FLOORS, type CloneUrl, forgeOf, forgeWords, normalizeRepo, parseCloneUrl } from '../shared/floors.js';
import { moveFloor } from '../shared/floor-order.js';
import type { FolderChoice, ProjectsDirState, RepoChoice } from '../shared/protocol.js';
import { isGitlabHost } from './gitlab.js';
import { FloorCleanup, writeRegistry } from './floor-cleanup.js';
export type FloorDef = { id: string; name: string; repo?: string; dir: string; palette: number; addedBy: string; addedAt: number };
type PickedDir = { dir: string; by: string; at: number };
type LocalOff = { dir: string; by: string; at: number };
export type FolderListing = { dir: string; shown: string; git: boolean; blocked?: string; parent?: string; folders: FolderChoice[]; more?: boolean; error?: string };
const MAX_FOLDERS = 500;
const REPOS_TTL_MS = 30_000;
const MAX_REPOS = 1000;
const SCAN_DEPTH = 4;
const SCAN_ENTRIES = 20_000;
const SCAN_SKIP = new Set(['node_modules', 'Library', 'Applications', 'Movies', 'Music', 'Pictures', 'Downloads', 'AppData']);
const CLONE_TIMEOUT_MS = 300_000;
const MAX_CLONE_OUTPUT = 16_384;
export class Building {
  private defs: FloorDef[] = [];
  private file: string;
  private pickedFile: string;
  private picked?: PickedDir;
  private repoCache?: { at: number; repos: Promise<RepoChoice[]> };
  private cloning = new Set<string>();
  private local?: { dir: string; repo?: string };
  private localId?: string;
  private localFile: string;
  private homeDir = path.resolve(os.homedir());
  private localOff?: LocalOff;
  private loadedAll = false;
  private cleanup: FloorCleanup;
  constructor(
    dataDir: string,
    private defaultProjectsDir: string,
  ) {
    void ((this.file = path.join(dataDir, 'floors.json')), (this.cleanup = new FloorCleanup(dataDir)), (this.pickedFile = path.join(dataDir, 'projects-folder.json')), (this.localFile = path.join(dataDir, 'local-floor.json')));
    void (this.load(), this.loadPicked(), this.loadLocalOff());
  }
  get projectsDir(): string {
    return this.picked?.dir ?? this.defaultProjectsDir;
  }
  recoverRemovedFloors(home = this.homeDir) {
    if (this.loadedAll) return this.cleanup.recover(this.defs, home, this.localOff?.dir);
  }
  projectsDirState(): ProjectsDirState {
    return { dir: tildify(this.projectsDir), custom: !!this.picked, by: this.picked?.by, at: this.picked?.at };
  }
  setProjectsDir(raw: string, by: string): string | undefined {
    const text = raw.trim();
    let dir = this.defaultProjectsDir;
    if (text) {
      const typed = untildify(text);
      if (!path.isAbsolute(typed)) return 'Use a full path, like ~/Workspace';
      dir = path.resolve(typed);
    }
    if (dir !== this.defaultProjectsDir) {
      const why = unreadable(dir);
      if (why) return why;
    }
    void ((this.picked = dir === this.defaultProjectsDir ? undefined : { dir, by, at: Date.now() }), (this.repoCache = undefined));
    try {
      writeFileSync(this.pickedFile, JSON.stringify(this.picked ?? {}, null, 2), { mode: 0o600 });
    } catch (err) {
      console.error(`droid-office: couldn't save the workspace folder: ${(err as Error).message}`);
    }
    return undefined;
  }
  list(): FloorDef[] {
    const seen = new Set<string>();
    const active: FloorDef[] = [];
    for (const def of this.defs) {
      const key = checkoutKey(def.dir);
      if (seen.has(key)) continue;
      void (seen.add(key), active.push(def));
    }
    return active;
  }
  reorder(floor: string, before: string | null): string | undefined {
    const ordered = moveFloor(this.list(), floor, before);
    if (!ordered) return 'That floor is no longer in the building. Reopen the floor list and try again.';
    const next = ordered.flatMap((f) => this.defs.filter((d) => checkoutKey(d.dir) === checkoutKey(f.dir)));
    return next.length === this.defs.length && next.every((d, i) => d === this.defs[i]) ? undefined : this.replace(next) ? undefined : "Couldn't save the floor order. Nothing was reordered.";
  }
  private replace(next: FloorDef[]): boolean {
    try {
      writeRegistry(this.file, next);
    } catch (err) {
      return console.error(`droid-office: couldn't save the floors: ${(err as Error).message}`), false;
    }
    return (this.defs = next), true;
  }
  ensureLocal(dir: string, by: string): FloorDef | undefined {
    const abs = path.resolve(dir);
    const known = this.knownCheckout(abs);
    this.local = { dir: abs, repo: known?.repo ?? originRepo(abs) };
    if (known) {
      this.localId = known.id;
      if (this.localOff) this.setLocalOff(undefined);
      return known;
    }
    if (this.localOff && checkoutKey(this.localOff.dir) === checkoutKey(abs)) return undefined;
    const def = this.newDef(path.basename(abs), this.local.repo, abs, by);
    return !this.replace([def, ...this.defs]) ? undefined : ((this.localId = def.id), def);
  }
  ensureHome(home = os.homedir()): FloorDef | undefined {
    const dir = path.resolve(home);
    this.homeDir = dir;
    const known = this.knownCheckout(dir);
    if (known) return known;
    if (this.list().length >= MAX_FLOORS) return console.error(`droid-office: the building is full (${MAX_FLOORS} floors), so the home floor (${tildify(dir)}) can't be added`), undefined;
    const def = this.newDef('Home', originRepo(dir), dir, 'the office');
    return !this.replace([...this.defs, def]) ? undefined : def;
  }
  isHome(id: string): boolean {
    const def = this.defs.find((d) => d.id === id);
    return !!def && checkoutKey(def.dir) === checkoutKey(this.homeDir);
  }
  hasProjects(): boolean {
    return this.defs.some((d) => !this.isHome(d.id));
  }
  isLocal(id: string): boolean {
    return id === this.localId;
  }
  remove(id: string, by = '?', close?: () => void, identity?: string): FloorDef | string {
    const def = this.defs.find((d) => d.id === id);
    if (!def) return 'No such floor';
    if (this.isHome(id)) return `${def.name} is the home floor: it's always in the building`;
    const opened = this.list().some((d) => d.id === id);
    const key = checkoutKey(def.dir);
    const next = this.defs.filter((d) => (opened ? checkoutKey(d.dir) !== key : d.id !== id));
    try {
      if (identity && !opened) throw new Error('The floor folder has changed. Restart the office first.');
      if (opened) this.cleanup.record(def.dir, this.isLocal(id), identity);
      if (this.isLocal(id)) this.setLocalOff({ dir: this.local?.dir ?? def.dir, by, at: Date.now() });
    } catch (err) {
      return `Couldn't remove ${def.name}: ${(err as Error).message}`;
    }
    if (!this.replace(next)) return "Couldn't save the floors. Nothing was removed.";
    if (this.isLocal(id)) this.localId = undefined;
    close?.();
    try {
      if (opened) this.cleanup.finish(def.dir, next, this.homeDir, true);
    } catch (err) {
      return console.error(`droid-office: couldn't clean ${def.dir}: ${(err as Error).message}`), `Removed ${def.name}, but cleanup couldn't finish. The office will retry on restart or before adding it back.`;
    }
    return def;
  }
  async addFolder(input: string, by: string) {
    try {
      const stopped = await this.cleanup.probe(untildify(input.trim()));
      return this.add(input, by, stopped);
    } catch (err) {
      return `Couldn't add the floor: ${(err as Error).message}`;
    }
  }
  add(input: string, by: string, stopped?: string): FloorDef | string {
    const text = input.trim();
    if (!text) return 'Pick a project from the list, browse to a folder, or type its full path, like ~/Workspace/my-project';
    const typed = untildify(text);
    if (!path.isAbsolute(typed)) return 'Use the folder’s full path, like ~/Workspace/my-project';
    const dir = path.resolve(typed);
    const shown = tildify(dir);
    if (!existsSync(dir)) return `${shown} doesn't exist`;
    const git = isCheckout(dir);
    const why = plainProblem(dir) ?? (git ? this.outsideWorkspace(dir) : undefined);
    if (why) return why;
    const known = this.knownCheckout(dir);
    if (known) return `${shown} already has a floor (${known.name})`;
    if (this.list().length >= MAX_FLOORS) return `The building is full (${MAX_FLOORS} floors)`;
    try {
      this.cleanup.finish(dir, this.defs, this.homeDir, stopped);
    } catch (err) {
      return `Couldn't finish cleaning the removed floor: ${(err as Error).message}`;
    }
    const repo = git ? originRepo(dir) : undefined;
    const def = this.newDef(repo?.split('/').pop() ?? path.basename(dir), repo, dir, by);
    if (!this.replace([...this.defs, def])) return "Couldn't save the floors. Nothing was added.";
    if (this.localOff && checkoutKey(this.localOff.dir) === checkoutKey(dir)) void ((this.localId = def.id), this.setLocalOff(undefined));
    return def;
  }
  isCloneUrl(raw: string): boolean {
    return Boolean(parseCloneUrl(raw, isGitlabHost));
  }
  async cloneAndAdd(rawUrl: string, by: string): Promise<FloorDef | string> {
    const parsed = parseCloneUrl(rawUrl, isGitlabHost);
    if (!parsed) return 'Use a valid GitHub or GitLab repository URL, like https://github.com/owner/repo';
    const root = path.resolve(this.projectsDir);
    const targetDir = path.resolve(root, parsed.name);
    if (!within(targetDir, root) || targetDir === root) return 'Invalid repository name';
    if (existsSync(targetDir)) {
      const existingRepo = isCheckout(targetDir) ? originRepo(targetDir) : undefined;
      if (existingRepo?.toLowerCase() === parsed.repo.toLowerCase()) return this.addFolder(targetDir, by);
      const shown = tildify(targetDir);
      return existingRepo ? `${shown} already exists (${existingRepo}). Pick another workspace folder or add it directly.` : `${shown} already exists. Remove or rename it, or pick another workspace folder.`;
    }
    if (this.list().length >= MAX_FLOORS) return `The building is full (${MAX_FLOORS} floors)`;
    if (this.cloning.has(targetDir)) return `Already cloning ${parsed.repo} into ${tildify(targetDir)}`;
    if (!existsSync(root))
      try {
        mkdirSync(root, { recursive: true });
      } catch (err) {
        return `Couldn't create ${tildify(root)}: ${(err as Error).message}`;
      }
    try {
      if (!statSync(root).isDirectory()) return `${tildify(root)} isn't a folder`;
      accessSync(root, constants.R_OK | constants.W_OK | constants.X_OK);
    } catch {
      return `${tildify(root)} isn't a folder the office can write to`;
    }
    this.cloning.add(targetDir);
    try {
      const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
      const gitRes = await runCloneCommand('git', ['clone', '--', parsed.cloneUrl, targetDir], root, gitEnv);
      if (!gitRes.ok || !isCheckout(targetDir)) {
        cleanupPartialClone(targetDir);
        if (gitRes.enoent) return "git is not installed on the office's machine";
        if (parsed.ssh || !shouldFallbackToForgeCli(gitRes.output)) return friendlyCloneError(parsed, gitRes.output);
        const cliRes =
          parsed.forge === 'gitlab'
            ? await runCloneCommand('glab', ['repo', 'clone', parsed.cloneUrl, targetDir], root, { ...gitEnv, GLAB_NO_PROMPT: '1', NO_PROMPT: '1', GLAB_PAGER: 'cat', PAGER: 'cat', NO_COLOR: '1' })
            : await runCloneCommand('gh', ['repo', 'clone', parsed.repo, targetDir], root, { ...gitEnv, GH_PROMPT_DISABLED: '1' });
        if (!cliRes.ok || !isCheckout(targetDir)) {
          cleanupPartialClone(targetDir);
          const detail = !cliRes.enoent && !cliRes.ok && cliRes.output ? cliRes.output : gitRes.output;
          return friendlyCloneError(parsed, detail);
        }
      }
      return (this.repoCache = undefined), this.addFolder(targetDir, by);
    } finally {
      this.cloning.delete(targetDir);
    }
  }
  private knownCheckout(dir: string): FloorDef | undefined {
    const key = checkoutKey(dir);
    return this.defs.find((d) => checkoutKey(d.dir) === key);
  }
  async repos(refresh = false): Promise<RepoChoice[]> {
    const cached = this.repoCache;
    if (cached && !refresh && Date.now() - cached.at < REPOS_TTL_MS) return cached.repos;
    const repos = findCheckouts(this.projectsDir);
    return (this.repoCache = { at: Date.now(), repos }), repos;
  }
  private outsideWorkspace(dir: string): string | undefined {
    const back = this.localOff && path.resolve(this.localOff.dir) === dir;
    return back || within(realPath(dir), realPath(this.projectsDir)) ? undefined : `${tildify(dir)} isn't in the workspace folder (${tildify(this.projectsDir)}). Pick another workspace folder in ⚙️ Settings`;
  }
  async folders(raw?: string): Promise<FolderListing> {
    const text = raw?.trim() ?? '';
    const typed = text ? untildify(text) : this.projectsDir;
    if (!path.isAbsolute(typed)) return { dir: this.projectsDir, shown: tildify(this.projectsDir), git: false, folders: [], error: 'Use a full path, like ~/Workspace' };
    const dir = path.resolve(typed);
    const up = path.dirname(dir);
    const git = isCheckout(dir);
    const blocked = (existsSync(dir) ? plainProblem(dir) : undefined) ?? (git ? this.outsideWorkspace(dir) : undefined);
    const base = { dir, shown: tildify(dir), git, ...(blocked ? { blocked } : {}), ...(up !== dir ? { parent: up } : {}) };
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return { ...base, folders: [], error: `${base.shown} can't be opened` };
    }
    const visible = entries.filter((e) => !e.name.startsWith('.')).map((e) => ({ e, full: path.join(dir, e.name) }));
    const isDir = await Promise.all(
      visible.map(
        ({ e, full }) =>
          e.isDirectory() ||
          (e.isSymbolicLink() &&
            stat(full).then(
              (s) => s.isDirectory(),
              () => false,
            )),
      ),
    );
    const folders: FolderChoice[] = visible.filter((_, i) => isDir[i]).map(({ e, full }) => ({ name: e.name, dir: full, git: false }));
    folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    const listed = folders.slice(0, MAX_FOLDERS);
    for (const f of listed) f.git = isCheckout(f.dir);
    return { ...base, folders: listed, ...(folders.length > MAX_FOLDERS ? { more: true } : {}) };
  }
  private newDef(name: string, repo: string | undefined, dir: string, by: string): FloorDef {
    const taken = new Set(this.defs.map((d) => d.id));
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'floor';
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    const used = new Set(this.defs.map((d) => d.palette));
    const free = FLOOR_PALETTES.findIndex((_, i) => !used.has(i));
    const palette = free >= 0 ? free : this.defs.length % FLOOR_PALETTES.length;
    return { id, name, repo, dir, palette, addedBy: by, addedAt: Date.now() };
  }
  private load() {
    if (!existsSync(this.file)) return;
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<FloorDef>[];
      if (!Array.isArray(saved)) return;
      const ids = new Set<string>();
      for (const s of saved) {
        if (typeof s.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(s.id) || ids.has(s.id) || typeof s.dir !== 'string' || !path.isAbsolute(s.dir)) continue;
        ids.add(s.id);
        this.defs.push({
          id: s.id,
          name: typeof s.name === 'string' && s.name ? s.name.slice(0, 100) : path.basename(s.dir),
          repo: normalizeRepo(s.repo),
          dir: s.dir,
          palette: Number.isInteger(s.palette) && (s.palette as number) >= 0 ? (s.palette as number) : 0,
          addedBy: typeof s.addedBy === 'string' ? s.addedBy : '?',
          addedAt: typeof s.addedAt === 'number' ? s.addedAt : Date.now(),
        });
      }
      this.loadedAll = this.defs.length === saved.length;
    } catch (err) {
      console.error(`droid-office: ${this.file} couldn't be read, so the building starts empty: ${(err as Error).message}`);
    }
  }
  private loadPicked() {
    try {
      const saved = JSON.parse(readFileSync(this.pickedFile, 'utf8')) as Partial<PickedDir>;
      if (typeof saved.dir === 'string' && path.isAbsolute(saved.dir)) this.picked = { dir: saved.dir, by: typeof saved.by === 'string' ? saved.by : '?', at: typeof saved.at === 'number' ? saved.at : Date.now() };
    } catch {
      // never picked: the default
    }
  }
  private loadLocalOff() {
    try {
      const saved = JSON.parse(readFileSync(this.localFile, 'utf8')) as Partial<LocalOff>;
      if (typeof saved.dir === 'string' && path.isAbsolute(saved.dir)) this.localOff = { dir: saved.dir, by: typeof saved.by === 'string' ? saved.by : '?', at: typeof saved.at === 'number' ? saved.at : Date.now() };
    } catch {
      // never taken off
    }
  }
  private setLocalOff(off: LocalOff | undefined) {
    try {
      if (off) writeRegistry(this.localFile, off);
      else rmSync(this.localFile, { force: true });
      this.localOff = off;
    } catch (err) {
      if (off) throw err;
      console.error(`droid-office: couldn't save ${this.localFile}: ${(err as Error).message}`);
    }
  }
}
export function tildify(p: string): string {
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
}
function untildify(p: string): string {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
}
function within(dir: string, parent: string): boolean {
  const rel = path.relative(parent, dir);
  return !rel || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
export function isCheckout(dir: string): boolean {
  return existsSync(path.join(dir, '.git'));
}
function plainProblem(dir: string): string | undefined {
  const shown = tildify(dir);
  const real = realPath(dir);
  if (path.dirname(real) === real) return `${shown} is the top of the disk: pick a folder in it`;
  if (real.split(path.sep).includes('.droid-office')) return `${shown} is inside the office's own data`;
  try {
    if (!statSync(dir).isDirectory()) return `${shown} isn't a folder`;
    accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    return `${shown} isn't a folder the office can read and write`;
  }
  return undefined;
}
function unreadable(dir: string): string | undefined {
  try {
    if (!statSync(dir).isDirectory()) return `${tildify(dir)} isn't a folder`;
    accessSync(dir, constants.R_OK | constants.X_OK);
  } catch {
    return `${tildify(dir)} isn't a folder the office can read`;
  }
  return undefined;
}
function realPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}
function checkoutKey(dir: string): string {
  return realPath(path.resolve(dir));
}
function remoteRepo(url: string): string | undefined {
  if (/github\.com[/:]/i.test(url)) return normalizeRepo(url);
  const host = /^(?:(?:https?|ssh|git):\/\/)?(?:[\w.~%-]+@)?([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(?::\d+)?[/:]/.exec(url.trim())?.[1];
  return host && isGitlabHost(host) ? normalizeRepo(url) : undefined;
}
export function originRepo(dir: string): string | undefined {
  if (!isCheckout(dir)) return undefined;
  const configured = configOrigin(dir);
  if (configured) {
    const parsed = remoteRepo(configured);
    if (parsed) return parsed;
  }
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
    return remoteRepo(url);
  } catch {
    return undefined;
  }
}
export function configOrigin(dir: string): string | undefined {
  let configPath = path.join(dir, '.git', 'config');
  try {
    const dotGit = path.join(dir, '.git');
    if (statSync(dotGit).isFile()) {
      const pointer = readFileSync(dotGit, 'utf8').trim();
      const match = /^gitdir:\s*(.+)$/.exec(pointer);
      if (match) {
        const gitDir = path.resolve(dir, match[1]);
        const commonFile = path.join(gitDir, 'commondir');
        const commonDir = existsSync(commonFile) ? path.resolve(gitDir, readFileSync(commonFile, 'utf8').trim()) : gitDir;
        configPath = path.join(commonDir, 'config');
      }
    }
  } catch {
    // fall back to default path
  }
  let text: string;
  try {
    text = readFileSync(configPath, 'utf8');
  } catch {
    return undefined;
  }
  let inOrigin = false;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t.startsWith('[')) inOrigin = /^\[remote\s+"origin"\]/.test(t);
    else if (inOrigin) {
      const m = /^url\s*=\s*(.+)$/.exec(t);
      if (m) return m[1].trim();
    }
  }
  return undefined;
}
async function findCheckouts(root: string): Promise<RepoChoice[]> {
  const found: RepoChoice[] = [];
  let budget = SCAN_ENTRIES;
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (found.length >= MAX_REPOS || budget <= 0) return;
    const git = await stat(path.join(dir, '.git')).catch(() => undefined);
    if (git) {
      const url = configOrigin(dir);
      const repo = url ? remoteRepo(url) : undefined;
      found.push({ name: repo ?? path.basename(dir), dir, repo, forge: forgeOf(repo), activeAt: git.mtime.toISOString() });
      return;
    }
    if (depth >= SCAN_DEPTH) return;
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    budget -= entries.length;
    for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.') && !SCAN_SKIP.has(e.name)) await visit(path.join(dir, e.name), depth + 1);
  };
  return await visit(root, 0), found.sort((a, b) => (b.activeAt ?? '').localeCompare(a.activeAt ?? '') || a.dir.localeCompare(b.dir));
}
type CloneCommandResult = { ok: boolean; output: string; enoent?: boolean };
function cleanupPartialClone(targetDir: string) {
  try {
    rmSync(targetDir, { recursive: true, force: true });
  } catch {
    // best-effort cleanup after failed clone
  }
}
function runCloneCommand(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs = CLONE_TIMEOUT_MS): Promise<CloneCommandResult> {
  return new Promise((resolve) => {
    let settled = false;
    let output = '';
    let timedOut = false;
    let killTimer: NodeJS.Timeout | undefined;
    const finish = (result: CloneCommandResult) => {
      if (settled) return;
      void ((settled = true), clearTimeout(timer));
      if (killTimer) clearTimeout(killTimer);
      resolve(result);
    };
    const append = (chunk: Buffer | string) => {
      output += String(chunk);
      if (output.length > MAX_CLONE_OUTPUT) output = output.slice(-MAX_CLONE_OUTPUT);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return finish({ ok: false, output: (err as Error).message, enoent: code === 'ENOENT' });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // already exited
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // already exited
        }
      }, 5000);
    }, timeoutMs);
    void (child.stderr?.on('data', append), child.stdout?.on('data', append));
    child.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      finish({ ok: false, output: err.message, enoent: code === 'ENOENT' });
    });
    child.on('close', (code) => {
      if (timedOut) return finish({ ok: false, output: 'Cloning timed out after 5 minutes' });
      finish({ ok: code === 0, output: output.trim() });
    });
  });
}
function shouldFallbackToForgeCli(raw: string): boolean {
  return /authentication|could not read username|terminal prompts disabled|repository not found|project not found|access denied|permission denied|403|401|404/i.test(raw);
}
function friendlyCloneError(parsed: Pick<CloneUrl, 'forge' | 'repo' | 'ssh'>, raw: string): string {
  const { site, cli } = forgeWords(parsed.forge);
  const { repo, ssh } = parsed;
  if (/timed out/i.test(raw)) return `Cloning ${repo} timed out. Try again or clone it manually in a terminal.`;
  if (/permission denied \(publickey\)|host key verification failed/i.test(raw)) return `SSH authentication failed for ${repo}. Check your SSH key on the office's machine, or paste the HTTPS URL instead.`;
  if (/authentication failed|could not read username|terminal prompts disabled|invalid username or token|unauthorized|no token/i.test(raw))
    return `Couldn't authenticate with ${site} to clone ${repo}. Sign in with \`${cli} auth login\` or configure git credentials on the office's machine.`;
  if (/repository not found|project not found|does not exist|could not resolve to a repository|404/i.test(raw))
    return ssh
      ? `Couldn't find ${repo} on ${site}. Check the URL and your SSH access to the repository.`
      : `Couldn't find ${repo} on ${site}. Check the URL and your ${site} access (sign in with \`${cli} auth login\` for private repositories).`;
  if (/could not resolve host|unable to access|failed to connect|network is unreachable/i.test(raw)) return `Couldn't reach ${site} to clone ${repo}. Check the office's network connection.`;
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^cloning into /i.test(l));
  const detail = lines.slice(-2).join(' ');
  return detail ? `Couldn't clone ${repo}: ${detail}` : `Couldn't clone ${repo}`;
}
