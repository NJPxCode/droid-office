import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  INCLUDE_FILE,
  PROJECT_FILES,
  SETUP_FILE,
  cleanPatterns,
  detectSetup,
  parsePatterns,
  parseSetupFile,
  resolveSetup,
  setupProblem,
  suggestNestedSetup,
  type SetupInputs,
  type WorktreeSetupOverride,
  type WorktreeSetupState,
} from '../shared/worktree-setup.js';
const OVERRIDE_FILE = 'worktree-setup.json';
const SCRIPT_FILE = 'worktree-setup.cjs';
const PLANS_DIR = 'setup';
const MAX_CONFIG_BYTES = 64 * 1024;
export type SetupStep = { dir: string; root: string; label?: string; setup?: string; from?: string; copy: string[]; problem?: string };
export function readOverride(dataDir: string): WorktreeSetupOverride | undefined {
  try {
    const file = path.join(dataDir, OVERRIDE_FILE);
    const st = lstatSync(file);
    if (!st.isFile() || st.size > MAX_CONFIG_BYTES) throw new Error();
    const o = JSON.parse(readFileSync(file, 'utf8')) as WorktreeSetupOverride;
    if (setupProblem(o) || (o.automatic !== undefined && typeof o.automatic !== 'boolean')) throw new Error();
    return { setup: o.setup.trim(), copy: cleanPatterns(o.copy), by: typeof o.by === 'string' ? o.by : undefined, at: typeof o.at === 'number' ? o.at : undefined, ...(o.automatic ? { automatic: true } : {}) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`Could not read .droid-office/${OVERRIDE_FILE}. Save a new setup or reset this floor.`);
  }
}
export function writeOverride(dataDir: string, override: WorktreeSetupOverride | null) {
  const file = path.join(dataDir, OVERRIDE_FILE);
  if (!override) return rmSync(file, { force: true });
  const issue = setupProblem(override);
  if (issue) throw new Error(issue);
  const json = JSON.stringify(override, null, 2);
  if (Buffer.byteLength(json) > MAX_CONFIG_BYTES) throw new Error('This setup is too large. Use a script for long commands.');
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, json, { flag: 'wx', mode: 0o600 });
  try {
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}
function inspect(has: (name: string) => boolean, read: (name: string) => string | undefined): SetupInputs {
  const out: SetupInputs = {};
  try {
    const file = read(SETUP_FILE);
    if (file !== undefined) out.repo = parseSetupFile(file);
    const include = read(INCLUDE_FILE);
    if (include !== undefined) {
      if (include.includes('\0')) throw new Error();
      out.include = parsePatterns(include);
    }
    const detected = detectSetup(has);
    if (detected) out.detected = detected;
    if (!hasRepoSetup(out) && !out.repo?.error) {
      if (detected) out.suggestion = detected;
      else if (has('pom.xml')) out.suggestion = { setup: `${has('mvnw') ? './mvnw' : 'mvn'} -B dependency:go-offline`, from: ['pom.xml'] };
    }
  } catch {
    out.error = `Could not read the worktree configuration. Check that ${SETUP_FILE} and ${INCLUDE_FILE} are regular text files up to 64 KB.`;
  }
  return out;
}
export function inspectCheckout(dir: string): SetupInputs {
  const stat = (name: string) => lstatSync(path.join(dir, name), { throwIfNoEntry: false });
  return inspect(
    (name) => !!stat(name)?.isFile(),
    (name) => {
      const st = stat(name);
      if (!st) return undefined;
      if (!st.isFile() || st.size > MAX_CONFIG_BYTES) throw new Error();
      return readFileSync(path.join(dir, name), 'utf8');
    },
  );
}
function gitRead(dir: string, args: string[], maxBuffer = 16 * 1024 * 1024): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 5000, maxBuffer, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
}
// The shared checkout can be dirty or on another branch. Preview the same commit worktree add would use.
export function inspectCommit(dir: string, base: string): SetupInputs {
  const entries = new Map<string, string>();
  for (const entry of gitRead(dir, ['ls-tree', '-z', base, '--', SETUP_FILE, INCLUDE_FILE, 'pom.xml', 'mvnw', ...PROJECT_FILES]).split('\0')) {
    const separator = entry.indexOf('\t');
    if (separator > 0) entries.set(entry.slice(separator + 1), entry.slice(0, separator));
  }
  const has = (name: string) => entries.get(name)?.startsWith('100') === true;
  const inputs = inspect(has, (name) => {
    if (!entries.has(name)) return undefined;
    if (!has(name)) throw new Error();
    return gitRead(dir, ['cat-file', 'blob', `${base}:${name}`], MAX_CONFIG_BYTES);
  });
  inspectProjects(inputs, dir, base);
  return inputs;
}
const needsProjects = (inputs: SetupInputs) => !inputs.suggestion && !inputs.error && !inputs.repo?.error && !hasRepoSetup(inputs);
const PROJECT_ERROR = 'Could not check the tracked projects for automatic setup. Recheck the floor or choose a custom command.';
const EMPTY_TREE = ['hash-object', '-t', 'tree', '--stdin'];
// ls-tree doesn't support glob pathspecs. Diff against Git's empty tree to filter by name and retain file modes.
function projectArgs(empty: string, base: string) {
  return ['diff-tree', '--no-renames', '--raw', '-r', '-z', empty.trim(), base, '--', ...PROJECT_FILES.map((name) => `:(glob)**/${name}`)];
}
function projectSuggestion(listing: string) {
  const entries = listing.split('\0');
  const files = new Set<string>();
  for (let i = 0; i + 1 < entries.length; i += 2) if (entries[i].startsWith(':000000 100')) files.add(entries[i + 1]);
  return suggestNestedSetup(files);
}
function inspectProjects(inputs: SetupInputs, dir: string, base: string) {
  if (!needsProjects(inputs)) return;
  try {
    inputs.suggestion = projectSuggestion(gitRead(dir, projectArgs(gitRead(dir, EMPTY_TREE), base)));
  } catch {
    inputs.error = PROJECT_ERROR;
  }
}
const hasRepoSetup = (inputs: SetupInputs) => inputs.repo?.setup !== undefined || inputs.repo?.copy !== undefined;
export function planKey(plan: Pick<SetupStep, 'setup' | 'copy'>) {
  return createHash('sha256')
    .update(JSON.stringify([plan.setup, plan.copy]))
    .digest('hex')
    .slice(0, 20);
}
function settings(dataDir: string): { saved?: WorktreeSetupOverride; overrideError?: string } {
  try {
    return { saved: readOverride(dataDir) };
  } catch (err) {
    return { overrideError: (err as Error).message };
  }
}
export function setupState(floor: string, checkout: string, dataDir: string, git: boolean, preview?: SetupInputs, branch?: string): WorktreeSetupState {
  const inputs = preview ?? (git ? inspectCheckout(checkout) : {});
  const config = git ? settings(dataDir) : undefined;
  if (!preview && config?.saved?.automatic) inspectProjects(inputs, checkout, 'HEAD');
  return resolveState(floor, git, inputs, config ?? {}, branch);
}
function resolveState(floor: string, git: boolean, inputs: SetupInputs, { saved, overrideError }: ReturnType<typeof settings>, branch?: string): WorktreeSetupState {
  const configured = hasRepoSetup(inputs);
  const error = overrideError ?? (saved && !saved.automatic ? undefined : inputs.error);
  const fallback = resolveSetup(inputs);
  // A reviewed suggestion is not a permanent override. A committed setup takes over and a changed plan needs review.
  const matches = !configured && !error && !inputs.repo?.error && saved?.setup === (inputs.suggestion?.setup ?? fallback.setup ?? '') && JSON.stringify(saved.copy) === JSON.stringify(fallback.copy);
  const override = saved?.automatic && !matches ? undefined : saved;
  const resolved = override ? resolveSetup({ override }) : fallback;
  const warning = !git ? undefined : error || (!override && inputs.repo?.error) ? 'invalid' : !configured && !override ? 'missing' : undefined;
  const revision = createHash('sha256')
    .update(JSON.stringify([floor, branch, inputs, saved, error]))
    .digest('hex')
    .slice(0, 20);
  return { floor, git, ...inputs, branch, override, resolved, warning, error, revision };
}
function setupCandidate(root: string, dir: string, state: WorktreeSetupState, label?: string): SetupStep {
  const r = state.resolved;
  const problem = state.error ?? (!state.override ? state.repo?.error : undefined);
  const from = r.setupFrom === 'office' ? 'set for this floor in Settings' : r.setupFrom === 'repo' ? `from ${SETUP_FILE}` : r.setupFrom === 'detected' ? `from ${r.detectedFrom?.join(' and ')}` : undefined;
  return { dir, root, ...(label ? { label } : {}), ...(r.setup ? { setup: r.setup, from } : {}), copy: r.copy, ...(problem ? { problem } : {}) };
}
// Limit Git's walk to possible top-level names. The original ignore patterns still decide every match.
function copyPaths(patterns: string[]): string[] {
  const prefixes = new Set<string>();
  for (const pattern of patterns) {
    const prefix = /^\/([\w.-]+)/.exec(pattern)?.[1];
    if (!prefix || prefix === '.' || prefix === '..') return ['.'];
    prefixes.add(`:(icase)${prefix}*`);
  }
  return [...prefixes];
}
function copyArgs(patterns: string[]) {
  return ['ls-files', '-z', '--others', '--ignored', ...patterns.map((p) => `--exclude=${p}`), '--', ...copyPaths(patterns), ':(exclude).droid-office'];
}
const COPY_LIMIT = 64 * 1024 * 1024;
const COPY_ERROR = 'Could not list the files to copy from the checkout.';
const hasCopies = (listed: string) => listed.split('\0').some((e) => e && !e.endsWith('/') && !e.split('/').some((p) => p === '.droid-office' || p === '.git'));
export function setupStep(root: string, dir: string, dataDir: string, label?: string): SetupStep | undefined {
  const step = setupCandidate(root, dir, setupState('', dir, dataDir, true), label);
  if (step.setup || step.problem) return step;
  try {
    return step.copy.length && hasCopies(gitRead(step.root, copyArgs(step.copy), COPY_LIMIT)) ? step : undefined;
  } catch {
    return { ...step, problem: COPY_ERROR };
  }
}
const execFileAsync = promisify(execFile);
async function gitReadAsync(cwd: string, args: string[], maxBuffer = 16 * 1024 * 1024) {
  const read = execFileAsync('git', args, { cwd, encoding: 'utf8', timeout: 5000, maxBuffer, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
  read.child.stdin?.end();
  return (await read).stdout;
}
export async function hireSetupStep(root: string, dir: string, dataDir: string, label?: string) {
  const config = settings(dataDir);
  const inputs = inspectCheckout(dir);
  if (config.saved?.automatic && needsProjects(inputs)) {
    try {
      const empty = await gitReadAsync(dir, EMPTY_TREE);
      inputs.suggestion = projectSuggestion(await gitReadAsync(dir, projectArgs(empty, 'HEAD')));
    } catch {
      inputs.error = PROJECT_ERROR;
    }
  }
  const step = await checkCopies(setupCandidate(root, dir, resolveState('', true, inputs, config), label));
  return {
    step,
    validate() {
      if (JSON.stringify(config) !== JSON.stringify(settings(dataDir))) throw new Error('Worktree setup changed during checkout. Hire again to use the new settings.');
    },
  };
}
async function checkCopies(step: SetupStep): Promise<SetupStep | undefined> {
  if (step.setup || step.problem) return step;
  if (!step.copy.length) return undefined;
  try {
    return hasCopies(await gitReadAsync(step.root, copyArgs(step.copy), COPY_LIMIT)) ? step : undefined;
  } catch {
    return { ...step, problem: COPY_ERROR };
  }
}
export const planFile = (dataDir: string, workerId: string) => path.join(dataDir, PLANS_DIR, `${workerId}.json`);
export function writePlan(dataDir: string, workerId: string, steps: SetupStep[]): string {
  const file = planFile(dataDir, workerId);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const planned = steps.map((step) => (step.copy?.length ? { ...step, paths: copyPaths(step.copy) } : step));
  return writeFileSync(file, JSON.stringify({ steps: planned, key: steps.length === 1 ? planKey(steps[0]) : undefined }), { mode: 0o600 }), file;
}
export function writeSetupScript(dataDir: string): string {
  const file = path.join(dataDir, SCRIPT_FILE);
  return writeFileSync(file, SETUP_SCRIPT, { mode: 0o600 }), file;
}
const SETUP_SCRIPT = `'use strict';
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const dim = (s) => '\\x1b[2m' + s + '\\x1b[0m';
const say = (s) => process.stdout.write(s + '\\n');

function report(body) {
  return new Promise((done) => {
    const { DROID_OFFICE_HOOK_URL: base, DROID_OFFICE_WORKER_ID: worker, DROID_OFFICE_HOOK_TOKEN: token } = process.env;
    if (!base || !worker || !token) return done();
    const url = new URL(base + '/hooks/droid');
    url.searchParams.set('worker', worker);
    url.searchParams.set('event', 'WorktreeSetup');
    const req = http.request(url, { method: 'POST', timeout: 3000, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' } }, (res) => {
      res.resume();
      res.on('end', done);
    });
    req.on('error', () => done());
    req.on('timeout', () => req.destroy());
    req.end(JSON.stringify({ hook_event_name: 'WorktreeSetup', ...body }));
  });
}

function copy(step) {
  if (!step.copy.length) return;
  const args = ['ls-files', '-z', '--others', '--ignored', ...step.copy.map(p => '--exclude=' + p), '--', ...(step.paths ?? ['.']), ':(exclude).droid-office'];
  const listed = execFileSync('git', args, { cwd: step.root, encoding: 'utf8', timeout: 10000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\\0');
  const copied = [];
  const errors = [];
  for (const rel of listed) {
    const parts = rel.split('/');
    if (!rel || rel.endsWith('/') || parts.some(p => p === '.droid-office' || p === '.git' || p === '..')) continue;
    const to = path.join(step.dir, rel);
    try {
      // A different branch may have a symlink where the checkout has a directory.
      let parent = step.dir;
      for (const part of parts.slice(0, -1)) {
        parent = path.join(parent, part);
        const st = fs.lstatSync(parent, { throwIfNoEntry: false });
        if (!st) fs.mkdirSync(parent);
        else if (!st.isDirectory()) throw new Error('Destination parent is not a directory');
      }
      if (fs.lstatSync(to, { throwIfNoEntry: false })) continue;
      const source = path.join(step.root, rel);
      const st = fs.lstatSync(source);
      if (!st.isFile() && !st.isSymbolicLink()) throw new Error('Not a regular file or symlink');
      fs.cpSync(source, to, { force: false, errorOnExist: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
      copied.push(rel);
    } catch (err) {
      errors.push('Could not copy ' + rel + ': ' + err.message);
    }
  }
  if (copied.length) say(dim('Copied from the checkout: ' + copied.join(', ')));
  if (errors.length) throw new Error(errors.slice(0, 10).join('\\n'));
}

// Piped rather than inherited so the end of what it printed can go to the office: Droid clears the
// terminal when it starts.
function run(step, env) {
  return new Promise((done) => {
    let tail = '';
    const keep = (chunk) => {
      process.stdout.write(chunk);
      tail = (tail + chunk.toString()).slice(-6000);
    };
    const child = spawn(step.setup, { cwd: step.dir, env, shell: true, stdio: ['inherit', 'pipe', 'pipe'] });
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.on('error', (err) => done({ code: 127, tail: tail + String(err.message) }));
    child.on('close', (code) => done({ code: code === null ? 1 : code, tail }));
  });
}

async function main() {
  const file = process.argv[2];
  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.rmSync(file, { force: true });
    if (!Array.isArray(plan.steps) || !plan.steps.length || plan.steps.some(s =>
      !s || !path.isAbsolute(s.root) || !path.isAbsolute(s.dir) || !Array.isArray(s.copy) ||
      s.copy.some(p => typeof p !== 'string') || (s.setup !== undefined && typeof s.setup !== 'string')
    )) throw new Error();
  } catch {
    const output = 'Could not read the worktree setup plan. The agent starts anyway.';
    say(output);
    return report({ phase: 'done', failed: [{ command: 'Read setup plan', code: 1, output }] });
  }
  const steps = plan.steps;
  const commands = steps.filter((s) => s.setup).map((s) => s.setup);
  await report({ phase: 'start', commands });
  const failed = [];
  for (const step of steps) {
    if (step.label) say('\\x1b[1m' + step.label + '\\x1b[0m');
    const problem = (command, output) => {
      say(output);
      failed.push({ command, code: 1, label: step.label, output: output.slice(-2000) });
    };
    if (step.problem) problem('Read worktree setup', step.problem);
    try {
      copy(step);
    } catch (err) {
      problem('Copy local files', err.message);
    }
    if (!step.setup) continue;
    say('\\x1b[1;38;5;208m› Setting up this worktree:\\x1b[0m ' + step.setup + (step.from ? dim(' (' + step.from + ')') : ''));
    const started = Date.now();
    const env = { ...process.env, DROID_OFFICE_ROOT_PATH: step.root, DROID_OFFICE_WORKTREE_PATH: step.dir };
    delete env.ELECTRON_RUN_AS_NODE;
    const { code, tail } = await run(step, env).catch(err => ({ code: 127, tail: err.message }));
    const took = Math.round((Date.now() - started) / 1000) + 's';
    if (code === 0) say('\\x1b[32m✓ Set up in ' + took + '\\x1b[0m');
    else {
      const output = tail.replace(/\\x1b\\[[0-9;?]*[A-Za-z]/g, '').replace(/\\r/g, '').trim().split('\\n').slice(-40).join('\\n');
      failed.push({ command: step.setup, code, label: step.label, output });
      say('\\x1b[31m✗ Setup failed with exit code ' + code + ' after ' + took + '. The agent starts anyway.\\x1b[0m');
    }
  }
  say('');
  await report({ phase: 'done', failed, key: plan.key });
}

main().then(
  () => process.exit(0),
  async () => {
    const output = 'Could not finish worktree setup. The agent starts anyway.';
    say(output);
    await report({ phase: 'done', failed: [{ command: 'Run setup plan', code: 1, output }] }).catch(() => {});
    process.exit(0);
  },
);
`;
