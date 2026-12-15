import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BundledSkillEntry, BundledSkillsState } from '../shared/protocol.js';
import { isValidDroidModel } from './agents.js';
export const BUNDLED_SKILL_MARK =
  '<!-- Managed by Droid Office (⚙️ Settings → Workers → Bundled skills). Edits here are overwritten on startup; turn Bundled skills off there to remove them, or keep your own copy in ~/.agents/skills/ to override. -->';
const MANAGED_MANIFEST = '.droid-office-managed.json';
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/i;
export type BundledSkillFile = { relPath: string; content: Buffer; executable: boolean };
export type BundledSkillSpec = { name: string; description: string; userInvocable: boolean; disableModelInvocation: boolean; files: BundledSkillFile[] };
type ManagedManifest = { version: 1; files: Record<string, string> };
export function findBundledSkillsDir(url = import.meta.url): string | undefined {
  let dir = path.dirname(fileURLToPath(url));
  for (let i = 0; i < 6; i++, dir = path.dirname(dir)) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: unknown };
      if (pkg.name === 'droid-office') {
        const candidate = path.join(dir, 'skills');
        return existsSync(candidate) && statSync(candidate).isDirectory() ? candidate : undefined;
      }
    } catch {
      // walk up
    }
  }
  return undefined;
}
export function parseSkillFrontmatter(markdown: string): { name: string; description: string; userInvocable: boolean; disableModelInvocation: boolean; bodyOffset: number } | undefined {
  const match = FRONTMATTER_RE.exec(markdown);
  if (!match) return undefined;
  let name = '';
  let description = '';
  let userInvocable = true;
  let disableModelInvocation = false;
  for (const rawLine of match[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = stripYamlQuotes(line.slice(colon + 1).trim());
    if (key === 'name') name = value;
    else if (key === 'description') description = value;
    else if (key === 'user-invocable') userInvocable = value.toLowerCase() !== 'false';
    else if (key === 'disable-model-invocation') disableModelInvocation = value.toLowerCase() === 'true';
  }
  return !name || !description ? undefined : { name, description, userInvocable, disableModelInvocation, bodyOffset: match[0].length };
}
function stripYamlQuotes(value: string): string {
  const quote = value[0];
  return value.length >= 2 && (quote === '"' || quote === "'") && value.endsWith(quote) ? value.slice(1, -1) : value;
}
export function withManagedMark(markdown: string): string {
  if (markdown.includes(BUNDLED_SKILL_MARK)) return markdown;
  const parsed = parseSkillFrontmatter(markdown);
  if (!parsed) return `${BUNDLED_SKILL_MARK}\n\n${markdown}`;
  const head = markdown.slice(0, parsed.bodyOffset).replace(/\r?\n?$/, '\n');
  const rest = markdown.slice(parsed.bodyOffset).replace(/^\r?\n/, '');
  return `${head}${BUNDLED_SKILL_MARK}\n\n${rest}`;
}
function collectFiles(rootDir: string, relDir = ''): BundledSkillFile[] {
  const dir = relDir ? path.join(rootDir, relDir) : rootDir;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const out: BundledSkillFile[] = [];
  for (const entry of entries) {
    if (entry.name === '.DS_Store' || entry.name === MANAGED_MANIFEST) continue;
    const relPath = relDir ? path.posix.join(relDir, entry.name) : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(rootDir, relPath));
    else if (entry.isFile()) {
      const st = statSync(full);
      const raw = readFileSync(full);
      const content = relPath === 'SKILL.md' ? Buffer.from(withManagedMark(raw.toString('utf8')), 'utf8') : raw;
      out.push({ relPath, content, executable: (st.mode & 0o111) !== 0 });
    }
  }
  return out;
}
export function discoverBundledSkills(sourceDir = findBundledSkillsDir()): BundledSkillSpec[] {
  if (!sourceDir || !existsSync(sourceDir)) return [];
  const specs: BundledSkillSpec[] = [];
  const seen = new Set<string>();
  for (const entry of readdirSync(sourceDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(sourceDir, entry.name);
    const skillFile = path.join(skillDir, 'SKILL.md');
    if (!existsSync(skillFile)) continue;
    const parsed = parseSkillFrontmatter(readFileSync(skillFile, 'utf8'));
    if (!parsed || !SKILL_NAME_RE.test(parsed.name) || seen.has(parsed.name)) continue;
    seen.add(parsed.name);
    specs.push({ name: parsed.name, description: parsed.description, userInvocable: parsed.userInvocable, disableModelInvocation: parsed.disableModelInvocation, files: collectFiles(skillDir) });
  }
  return specs.sort((a, b) => a.name.localeCompare(b.name)), specs;
}
export function defaultCompatSkillDirs(skillsDir: string): string[] {
  if (path.basename(skillsDir) !== 'skills') return [];
  const factoryDir = path.dirname(skillsDir);
  if (path.basename(factoryDir) !== '.factory') return [];
  const home = path.dirname(factoryDir);
  return [path.join(home, '.agents', 'skills'), path.join(home, '.agent', 'skills')];
}
const sha256 = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex');
function readManifest(dir: string): ManagedManifest | undefined {
  try {
    const raw = JSON.parse(readFileSync(path.join(dir, MANAGED_MANIFEST), 'utf8')) as Partial<ManagedManifest>;
    if (raw.version === 1 && raw.files && typeof raw.files === 'object' && !Array.isArray(raw.files)) {
      const files: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw.files)) if (typeof k === 'string' && typeof v === 'string' && isSafeRelPath(k)) files[k] = v;
      return { version: 1, files };
    }
  } catch {
    // missing or malformed
  }
  return undefined;
}
function isSafeRelPath(relPath: string): boolean {
  if (!relPath || path.isAbsolute(relPath) || relPath.includes('\0') || relPath.includes('\\') || relPath.includes(':')) return false;
  const parts = relPath.split('/');
  return parts.every((p) => p !== '' && p !== '.' && p !== '..');
}
function hasManagedSkillMark(skillFile: string): boolean {
  try {
    return readFileSync(skillFile, 'utf8').includes(BUNDLED_SKILL_MARK);
  } catch {
    return false;
  }
}
function pruneEmptyDirs(dir: string, stopAt: string) {
  let current = path.resolve(dir);
  const root = path.resolve(stopAt);
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  while (current === root || current.startsWith(prefix)) {
    try {
      if (readdirSync(current).length > 0) break;
      rmdirSync(current);
    } catch {
      break;
    }
    if (current === root) break;
    current = path.dirname(current);
  }
}
export function removeManagedSkill(targetDir: string): string | undefined {
  if (!existsSync(targetDir)) return undefined;
  const skillFile = path.join(targetDir, 'SKILL.md');
  const manifest = readManifest(targetDir);
  const hasSkillFile = existsSync(skillFile);
  const markedSkill = hasSkillFile && hasManagedSkillMark(skillFile);
  if (hasSkillFile && !markedSkill) return undefined;
  if (!manifest && !markedSkill) return undefined;
  try {
    const toRemove = new Set<string>(manifest ? Object.keys(manifest.files) : []);
    if (markedSkill) toRemove.add('SKILL.md');
    for (const rel of toRemove) {
      if (!isSafeRelPath(rel)) continue;
      const full = path.join(targetDir, ...rel.split('/'));
      if (rel !== 'SKILL.md' && manifest && existsSync(full)) {
        const expectedHash = manifest.files[rel];
        if (expectedHash && sha256(readFileSync(full)) !== expectedHash) continue;
      }
      void (rmSync(full, { force: true }), pruneEmptyDirs(path.dirname(full), targetDir));
    }
    if (manifest) rmSync(path.join(targetDir, MANAGED_MANIFEST), { force: true });
    return pruneEmptyDirs(targetDir, targetDir), undefined;
  } catch (err) {
    return `Couldn't remove bundled skill at ${targetDir}: ${(err as Error).message}`;
  }
}
function writeFileIfChanged(full: string, content: Buffer, executable: boolean) {
  const mode = executable ? 0o755 : 0o644;
  let sameContent = false;
  let sameMode = false;
  try {
    const existing = readFileSync(full);
    sameContent = existing.equals(content);
    const st = statSync(full);
    sameMode = ((st.mode & 0o111) !== 0) === executable;
  } catch {
    // missing
  }
  if (sameContent && sameMode) return;
  mkdirSync(path.dirname(full), { recursive: true });
  if (!sameContent) writeFileSync(full, content, { mode });
  chmodSync(full, mode);
}
export type SyncBundledSkillsOptions = { skillsDir: string | undefined; sourceDir?: string; on: boolean; disabled: readonly string[]; reviewModel?: string; compatDirs?: readonly string[] };
export type SyncBundledSkillsResult = { entries: BundledSkillEntry[]; problems: string[] };
export function syncBundledSkills(options: SyncBundledSkillsOptions): SyncBundledSkillsResult {
  const specs = discoverBundledSkills(options.sourceDir);
  const disabledSet = new Set(options.disabled);
  const problems: string[] = [];
  const entries: BundledSkillEntry[] = [];
  const baseEntry = (spec: BundledSkillSpec, enabled: boolean) => ({ name: spec.name, description: spec.description, userInvocable: spec.userInvocable, enabled });
  if (!options.skillsDir) {
    for (const spec of specs) {
      const enabled = options.on && !disabledSet.has(spec.name);
      entries.push({ ...baseEntry(spec, enabled), status: enabled ? 'installed' : 'disabled' });
    }
    return { entries, problems };
  }
  const compatDirs = options.compatDirs ?? defaultCompatSkillDirs(options.skillsDir);
  for (const retiredName of ['sol-loop', 'modernize', 'takeover']) {
    const retired = removeManagedSkill(path.join(options.skillsDir, retiredName));
    if (retired) problems.push(retired);
  }
  for (const spec of specs) {
    const targetDir = path.join(options.skillsDir, spec.name);
    const skillFile = path.join(targetDir, 'SKILL.md');
    const enabled = options.on && !disabledSet.has(spec.name);
    const compatBase = compatDirs.find((d) => existsSync(path.join(d, spec.name, 'SKILL.md')));
    if (compatBase) {
      const compatOverride = path.join(compatBase, spec.name);
      const problem = removeManagedSkill(targetDir);
      if (problem) problems.push(problem);
      entries.push({ ...baseEntry(spec, enabled), status: 'overridden', overriddenBy: compatOverride });
      continue;
    }
    if (existsSync(skillFile) && !hasManagedSkillMark(skillFile)) {
      void (rmSync(path.join(targetDir, MANAGED_MANIFEST), { force: true }), entries.push({ ...baseEntry(spec, enabled), status: 'overridden', overriddenBy: targetDir }));
      continue;
    }
    if (!enabled) {
      const problem = removeManagedSkill(targetDir);
      if (problem) problems.push(problem);
      entries.push({ ...baseEntry(spec, false), status: problem ? 'error' : 'disabled', ...(problem ? { error: problem } : {}) });
      continue;
    }
    try {
      const previous = readManifest(targetDir);
      const nextFiles: Record<string, string> = {};
      for (const file of spec.files) {
        const full = path.join(targetDir, ...file.relPath.split('/'));
        const content = spec.name === 'review-loop' && file.relPath === 'reviewer.json' && options.reviewModel ? Buffer.from(`${JSON.stringify({ model: options.reviewModel })}\n`) : file.content;
        void (writeFileIfChanged(full, content, file.executable), (nextFiles[file.relPath] = sha256(content)));
      }
      if (previous)
        for (const oldRel of Object.keys(previous.files)) {
          if (Object.hasOwn(nextFiles, oldRel) || !isSafeRelPath(oldRel)) continue;
          const oldFull = path.join(targetDir, ...oldRel.split('/'));
          void (rmSync(oldFull, { force: true }), pruneEmptyDirs(path.dirname(oldFull), targetDir));
        }
      const manifestBody = Buffer.from(`${JSON.stringify({ version: 1, files: nextFiles } satisfies ManagedManifest, null, 2)}\n`, 'utf8');
      void (writeFileIfChanged(path.join(targetDir, MANAGED_MANIFEST), manifestBody, false), entries.push({ ...baseEntry(spec, true), status: 'installed' }));
    } catch (err) {
      const message = `Couldn't install bundled skill ${spec.name} into ${targetDir}: ${(err as Error).message}`;
      void (problems.push(message), entries.push({ ...baseEntry(spec, true), status: 'error', error: message }));
    }
  }
  return { entries, problems };
}
type SavedBundledSkills = { on: boolean; disabled: string[]; reviewModel?: string; by?: string; at?: number };
export class BundledSkills {
  private saved: SavedBundledSkills;
  private path: string;
  private entries: BundledSkillEntry[] = [];
  constructor(
    dataDir: string,
    private skillsDir: string | undefined,
    private onState: (state: BundledSkillsState) => void,
    private opts: { sourceDir?: string; compatDirs?: readonly string[] } = {},
  ) {
    void ((this.path = path.join(dataDir, 'bundled-skills.json')), (this.saved = this.restore()));
    this.entries = syncBundledSkills({ skillsDir: undefined, sourceDir: this.opts.sourceDir, on: this.saved.on, disabled: this.saved.disabled }).entries;
  }
  get on(): boolean {
    return this.saved.on;
  }
  state(): BundledSkillsState {
    return { on: this.saved.on, disabled: [...this.saved.disabled], reviewModel: this.saved.reviewModel, skills: this.entries.map((e) => ({ ...e })), ...(this.saved.by ? { by: this.saved.by, at: this.saved.at } : {}) };
  }
  sync(): string[] {
    const result = syncBundledSkills({ skillsDir: this.skillsDir, sourceDir: this.opts.sourceDir, on: this.saved.on, disabled: this.saved.disabled, reviewModel: this.saved.reviewModel, compatDirs: this.opts.compatDirs });
    return (this.entries = result.entries), result.problems;
  }
  set(raw: { on?: unknown; disabled?: unknown; reviewModel?: unknown }, by: string): string[] {
    const reviewModel = raw.reviewModel === null ? undefined : (raw.reviewModel ?? this.saved.reviewModel);
    if (reviewModel !== undefined && !isValidDroidModel(reviewModel)) return ['Invalid review model ID.'];
    const known = new Set(this.entries.map((e) => e.name));
    const on = typeof raw.on === 'boolean' ? raw.on : this.saved.on;
    const disabled = Array.isArray(raw.disabled) ? [...new Set(raw.disabled.filter((v): v is string => typeof v === 'string' && known.has(v)))].sort((a, b) => a.localeCompare(b)) : this.saved.disabled;
    void ((this.saved = { on, disabled, reviewModel, by, at: Date.now() }), this.persist());
    const problems = this.sync();
    return this.onState(this.state()), problems;
  }
  private restore(): SavedBundledSkills {
    try {
      const raw = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<SavedBundledSkills>;
      const on = typeof raw.on === 'boolean' ? raw.on : true;
      const names = Array.isArray(raw.disabled) ? raw.disabled.filter((v): v is string => typeof v === 'string' && !!v.trim()) : [];
      const disabled = [...new Set(names.map((name) => (name === 'sol-loop' ? 'review-loop' : name)).filter((name) => name !== 'modernize' && name !== 'takeover'))].sort((a, b) => a.localeCompare(b));
      const state: SavedBundledSkills = { on, disabled };
      if (isValidDroidModel(raw.reviewModel)) state.reviewModel = raw.reviewModel;
      if (typeof raw.by === 'string') void ((state.by = raw.by), (state.at = typeof raw.at === 'number' ? raw.at : 0));
      return state;
    } catch {
      return { on: true, disabled: [] };
    }
  }
  private persist() {
    try {
      void (mkdirSync(path.dirname(this.path), { recursive: true }), writeFileSync(this.path, JSON.stringify(this.saved, null, 2), { mode: 0o600 }));
    } catch {
      // disk issues shouldn't take the office down
    }
  }
}
