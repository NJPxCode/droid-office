export const SETUP_FILE = '.droid-office.json';
export const INCLUDE_FILE = '.worktreeinclude';
export const DEFAULT_COPY: readonly string[] = ['/.env', '/.env.*'];
export type WorktreeSetupFile = { setup?: string; copy?: string[] };
export type WorktreeSetupOverride = { setup: string; copy: string[]; by?: string; at?: number };
export type SetupSource = 'office' | 'repo' | 'detected' | 'default' | 'none';
export type ResolvedSetup = { setup?: string; setupFrom: SetupSource; detectedFrom?: string[]; copy: string[]; copyFrom: SetupSource };
export type WorktreeSetupState = { floor: string; git: boolean; repo?: WorktreeSetupFile & { error?: string }; include?: string[]; detected?: { setup: string; from: string[] }; override?: WorktreeSetupOverride; resolved: ResolvedSetup };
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
export function detectSetup(has: (file: string) => boolean): { setup: string; from: string[] } | undefined {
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
export function parseSetupFile(text: string): WorktreeSetupFile | { error: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    return { error: `${SETUP_FILE} isn't valid JSON: ${(err as Error).message}` };
  }
  const wt = json && typeof json === 'object' ? (json as Record<string, unknown>).worktree : undefined;
  if (wt === undefined) return {};
  if (!wt || typeof wt !== 'object' || Array.isArray(wt)) return { error: `"worktree" in ${SETUP_FILE} should be an object` };
  const { setup, copy } = wt as Record<string, unknown>;
  if (setup !== undefined && typeof setup !== 'string') return { error: `"worktree.setup" in ${SETUP_FILE} should be a string` };
  if (copy !== undefined && (!Array.isArray(copy) || copy.some((p) => typeof p !== 'string'))) return { error: `"worktree.copy" in ${SETUP_FILE} should be a list of strings` };
  const out: WorktreeSetupFile = {};
  if (setup !== undefined) out.setup = setup.trim();
  if (copy !== undefined) out.copy = cleanPatterns(copy as string[]);
  return out;
}
export const parsePatterns = (text: string): string[] => cleanPatterns(text.split(/\r?\n/));
function cleanPatterns(list: string[]): string[] {
  return [...new Set(list.map((p) => p.trim()).filter((p) => p && !p.startsWith('#')))];
}
export function resolveSetup(o: { override?: WorktreeSetupOverride; repo?: WorktreeSetupFile; include?: string[]; detected?: { setup: string; from: string[] } }): ResolvedSetup {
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
