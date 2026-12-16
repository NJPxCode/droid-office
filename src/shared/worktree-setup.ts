export const SETUP_FILE = '.droid-office.json';
export const INCLUDE_FILE = '.worktreeinclude';
export const DEFAULT_COPY: readonly string[] = ['/.env', '/.env.*'];
export type WorktreeSetupFile = { setup?: string; copy?: string[] };
export type SetupChoice = { setup: string; copy: string[] };
export type WorktreeSetupOverride = SetupChoice & { by?: string; at?: number; automatic?: boolean };
export type SetupChange = SetupChoice | 'automatic' | null;
export type DetectedSetup = { setup: string; from: string[] };
export type SetupSource = 'office' | 'repo' | 'detected' | 'default' | 'none';
export type ResolvedSetup = { setup?: string; setupFrom: SetupSource; detectedFrom?: string[]; copy: string[]; copyFrom: SetupSource };
export type SetupInputs = { repo?: WorktreeSetupFile & { error?: string }; include?: string[]; detected?: DetectedSetup; suggestion?: DetectedSetup; error?: string };
export type WorktreeSetupState = SetupInputs & {
  floor: string;
  git: boolean;
  branch?: string;
  override?: WorktreeSetupOverride;
  resolved: ResolvedSetup;
  warning?: 'missing' | 'invalid' | 'failed';
  revision: string;
  task?: string;
};
export const COMMAND_LIMIT = 2000;
export const PATTERN_LIMIT = 50;
export const PATTERN_LENGTH = 300;
export function setupProblem(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return 'Invalid worktree setup.';
  const { setup, copy } = value as Partial<SetupChoice>;
  if (typeof setup !== 'string' || setup.length > COMMAND_LIMIT || setup.includes('\0')) return `Enter a setup command of at most ${COMMAND_LIMIT} characters without null bytes.`;
  if (!Array.isArray(copy) || copy.length > PATTERN_LIMIT || copy.some((p) => typeof p !== 'string' || p.length > PATTERN_LENGTH || /[\0\r\n]/.test(p)))
    return `Enter up to ${PATTERN_LIMIT} file patterns, each on one line and at most ${PATTERN_LENGTH} characters.`;
  return undefined;
}
const LOCKFILES: readonly { files: string[]; setup: string; js?: boolean }[] = [
  { files: ['bun.lock', 'bun.lockb'], setup: 'bun install --frozen-lockfile', js: true },
  { files: ['pnpm-lock.yaml'], setup: 'pnpm install --frozen-lockfile', js: true },
  { files: ['yarn.lock'], setup: 'yarn install', js: true },
  { files: ['package-lock.json', 'npm-shrinkwrap.json'], setup: 'npm ci', js: true },
  { files: ['uv.lock'], setup: 'uv sync' },
  { files: ['poetry.lock'], setup: 'poetry install' },
  { files: ['Pipfile.lock'], setup: 'pipenv sync --dev' },
  { files: ['Gemfile.lock'], setup: 'bundle install' },
  { files: ['composer.lock'], setup: 'composer install' },
  { files: ['mix.lock'], setup: 'mix deps.get' },
];
export function detectSetup(has: (file: string) => boolean): DetectedSetup | undefined {
  const steps: string[] = [];
  const from: string[] = [];
  let js = false;
  for (const l of LOCKFILES) {
    if (l.js && js) continue;
    const file = l.files.find(has);
    if (!file) continue;
    if (l.js) js = true;
    void (steps.push(l.setup), from.push(file));
  }
  return steps.length ? { setup: steps.join(' && '), from } : undefined;
}
const MANIFESTS: Record<string, string> = {
  'uv.lock': 'pyproject.toml',
  'poetry.lock': 'pyproject.toml',
  'Pipfile.lock': 'Pipfile',
  'Gemfile.lock': 'Gemfile',
  'composer.lock': 'composer.json',
  'mix.lock': 'mix.exs',
};
export const PROJECT_FILES = [...new Set([...LOCKFILES.flatMap((l) => l.files), 'package.json', ...Object.values(MANIFESTS)])];
// Only suggest commands for tracked project roots. Never interpolate arbitrary Git filenames into a shell.
export function suggestNestedSetup(files: ReadonlySet<string>): DetectedSetup | undefined {
  const dirs = new Set<string>();
  for (const file of files) {
    const i = file.lastIndexOf('/');
    if (i < 0 || !LOCKFILES.some((l) => l.files.includes(file.slice(i + 1)))) continue;
    const dir = file.slice(0, i);
    if (dir.split('/').some((p) => !/^[a-z0-9_][a-z0-9_.-]*$/i.test(p) || /^(node_modules|vendor|dist|build|fixtures?|tests?|examples?|templates?|third_party)$/i.test(p))) continue;
    dirs.add(dir);
  }
  const steps: string[] = [];
  const from: string[] = [];
  for (const dir of [...dirs].sort()) {
    const plan = detectSetup((name) => files.has(`${dir}/${name}`) && files.has(`${dir}/${MANIFESTS[name] ?? 'package.json'}`));
    if (!plan) continue;
    steps.push(`(cd ./${dir} && ${plan.setup})`);
    from.push(...plan.from.map((name) => `${dir}/${name}`));
    if (steps.length > 8) return undefined;
  }
  const setup = steps.join(' && ');
  return setup && setup.length <= COMMAND_LIMIT ? { setup, from } : undefined;
}
export function parseSetupFile(text: string): WorktreeSetupFile | { error: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { error: `${SETUP_FILE} isn't valid JSON` };
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { error: `${SETUP_FILE} should contain an object` };
  const wt = (json as Record<string, unknown>).worktree;
  if (wt === undefined) return {};
  if (!wt || typeof wt !== 'object' || Array.isArray(wt)) return { error: `"worktree" in ${SETUP_FILE} should be an object` };
  const { setup, copy } = wt as Record<string, unknown>;
  if (setup !== undefined && (typeof setup !== 'string' || setup.includes('\0'))) return { error: `"worktree.setup" in ${SETUP_FILE} should be a string without null bytes` };
  if (copy !== undefined && (!Array.isArray(copy) || copy.some((p) => typeof p !== 'string' || /[\0\r\n]/.test(p)))) return { error: `"worktree.copy" in ${SETUP_FILE} should be a list of single-line strings` };
  const out: WorktreeSetupFile = {};
  if (setup !== undefined) out.setup = setup.trim();
  if (copy !== undefined) out.copy = cleanPatterns(copy as string[]);
  return out;
}
export const parsePatterns = (text: string): string[] => cleanPatterns(text.split(/\r?\n/));
export function cleanPatterns(list: string[]): string[] {
  return [...new Set(list.map((p) => p.trim()).filter((p) => p && !p.startsWith('#')))];
}
export function resolveSetup(o: { override?: WorktreeSetupOverride; repo?: WorktreeSetupFile; include?: string[]; detected?: DetectedSetup }): ResolvedSetup {
  const cmd: Pick<ResolvedSetup, 'setup' | 'setupFrom' | 'detectedFrom'> = o.override
    ? { setup: o.override.setup.trim() || undefined, setupFrom: o.override.setup.trim() ? 'office' : 'none' }
    : o.repo?.setup !== undefined
      ? { setup: o.repo.setup || undefined, setupFrom: o.repo.setup ? 'repo' : 'none' }
      : o.detected
        ? { setup: o.detected.setup, setupFrom: 'detected', detectedFrom: o.detected.from }
        : { setupFrom: 'none' };
  const fromRepo = [...(o.repo?.copy ?? []), ...(o.include ?? [])];
  const copy: Pick<ResolvedSetup, 'copy' | 'copyFrom'> = o.override
    ? { copy: cleanPatterns(o.override.copy), copyFrom: 'office' }
    : o.repo?.copy !== undefined || o.include !== undefined
      ? { copy: cleanPatterns(fromRepo), copyFrom: 'repo' }
      : { copy: [...DEFAULT_COPY], copyFrom: 'default' };
  return { ...cmd, ...copy };
}
export function describeSetup(r: ResolvedSetup, code = (s: string) => `\`${s}\``): string {
  const run = r.setup ? `runs ${code(r.setup)}${r.setupFrom === 'detected' && r.detectedFrom?.length ? ` (from ${r.detectedFrom.join(' and ')})` : ''}` : 'runs no setup command';
  const copy = r.copy.length ? `copies ${r.copy.map(code).join(', ')} from the checkout` : 'copies nothing';
  return `${run} and ${copy}`;
}
