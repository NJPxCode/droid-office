import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_COPY, describeSetup, detectSetup, parsePatterns, parseSetupFile, resolveSetup, suggestNestedSetup } from '../src/shared/worktree-setup.js';
import { FloorSetup } from '../src/server/floor-setup.js';
import { OfficePrompts } from '../src/server/prompts.js';
import { Worktrees } from '../src/server/worktrees.js';
import { hireSetupStep, inspectCheckout, planKey, readOverride, setupState, setupStep, writeOverride, writePlan, writeSetupScript } from '../src/server/worktree-setup.js';
import { setupFailedNote, setupLine } from '../src/server/workers.js';
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }).trim();
function checkout(t: { after(fn: () => void): void }, files: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'droid-office-setup-')));
  void (t.after(() => rmSync(dir, { recursive: true, force: true })), git(dir, 'init', '-q', '-b', 'main'), writeFileSync(path.join(dir, 'README.md'), 'hi'));
  for (const [name, text] of Object.entries(files)) void (mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }), writeFileSync(path.join(dir, name), text));
  return git(dir, 'add', '-A'), git(dir, 'commit', '-qm', 'init'), dir;
}
test('the lockfiles at the root say what to install, one JavaScript package manager at most', () => {
  const has =
    (...files: string[]) =>
    (f: string) =>
      files.includes(f);
  void (assert.equal(detectSetup(has()), undefined), assert.deepEqual(detectSetup(has('package-lock.json')), { setup: 'npm ci', from: ['package-lock.json'] }));
  assert.deepEqual(detectSetup(has('pnpm-lock.yaml', 'package-lock.json')), { setup: 'pnpm install --frozen-lockfile', from: ['pnpm-lock.yaml'] });
  assert.deepEqual(detectSetup(has('bun.lockb', 'uv.lock', 'Gemfile.lock')), { setup: 'bun install --frozen-lockfile && uv sync && bundle install', from: ['bun.lockb', 'uv.lock', 'Gemfile.lock'] });
});
test('the setup file is read leniently and refused with a reason when it is wrong', () => {
  void (assert.deepEqual(parseSetupFile('{"worktree":{"setup":" npm ci ","copy":["/.env"," ","# no","/.env"]}}'), { setup: 'npm ci', copy: ['/.env'] }), assert.deepEqual(parseSetupFile('{"other":1}'), {}));
  void (assert.match((parseSetupFile('{') as { error: string }).error, /isn't valid JSON/), assert.match((parseSetupFile('{"worktree":[]}') as { error: string }).error, /should be an object/));
  void (assert.match((parseSetupFile('{"worktree":{"setup":1}}') as { error: string }).error, /setup.*string/), assert.match((parseSetupFile('{"worktree":{"copy":"x"}}') as { error: string }).error, /copy.*list/));
  assert.deepEqual(parsePatterns('# comment\n/.env\n\n  /config/local.json  \r\n'), ['/.env', '/config/local.json']);
});
test('suggestions use tracked manifests, not arbitrary directory names or duplicate workspace installs', (t) => {
  const suggest = (...names: string[]) => suggestNestedSetup(new Set(names));
  assert.equal(suggest('cli/uv.lock', 'vendor/tool/uv.lock', 'vendor/tool/pyproject.toml', 'bad;cmd/package-lock.json', 'bad;cmd/package.json'), undefined);
  assert.deepEqual(suggest('ui/package-lock.json', 'ui/package.json', 'cli/uv.lock', 'cli/pyproject.toml'), { setup: '(cd ./cli && uv sync) && (cd ./ui && npm ci)', from: ['cli/uv.lock', 'ui/package-lock.json'] });
  const dir = checkout(t, { 'pom.xml': '', mvnw: '', 'ui/package-lock.json': '', 'ui/package.json': '' });
  const { setup, data } = floorSetup(dir);
  const state = setup.read();
  assert.deepEqual(state.suggestion, { setup: './mvnw -B dependency:go-offline', from: ['pom.xml'] });
  assert.equal(setupStep(dir, dir, data), undefined);
  setup.save('automatic', 'owner', state.revision);
  assert.equal(setupStep(dir, dir, data)?.setup, state.suggestion?.setup);
  rmSync(path.join(dir, 'mvnw'));
  assert.equal(inspectCheckout(dir).suggestion?.setup, 'mvn -B dependency:go-offline');
  assert.equal(setupStep(dir, dir, data), undefined);
  writeFileSync(path.join(dir, 'package-lock.json'), '{}');
  assert.deepEqual(inspectCheckout(dir).suggestion, { setup: 'npm ci', from: ['package-lock.json'] });
});
function floorSetup(dir: string, gitFloor = true) {
  const data = path.join(dir, '.droid-office');
  mkdirSync(data, { recursive: true });
  const trees = new Worktrees(dir);
  const setup = new FloorSetup('one', { name: 'One', dir, branch: gitFloor ? 'main' : undefined, forge: 'gitlab', agentCmd: 'droid' }, new OfficePrompts(data, () => {}), () => trees.startOf('main'));
  return { setup, trees, data };
}
test('an unborn branch needs a first commit before a setup hire, even with a saved floor override', async (t) => {
  const dir = checkout(t);
  const { setup, trees } = floorSetup(dir);
  git(dir, 'branch', '-m', 'previous');
  git(dir, 'switch', '-q', '--orphan', 'main');
  const before = setup.read();
  assert.equal(before.warning, 'invalid');
  assert.match(before.error!, /first commit.*Recheck/);
  assert.equal(before.task, undefined);
  assert.match(String(await trees.addForHire('helper', 'checkout')), /first commit/);
  const saved = setup.save({ setup: 'make setup', copy: [] }, 'owner', before.revision);
  assert.equal(saved.error, before.error);
  assert.equal(saved.warning, 'invalid');
  assert.equal(saved.task, undefined);
  assert.equal(trees.resolve('HEAD'), undefined);
  git(dir, 'commit', '--allow-empty', '-qm', 'first commit');
  const ready = setup.read(true);
  assert.notEqual(ready.revision, saved.revision);
  assert.equal(ready.warning, undefined);
  assert.equal(ready.resolved.setup, 'make setup');
  assert.ok(ready.task);
  assert.equal(typeof (await trees.addForHire('helper', 'checkout')), 'object');
  const key = planKey(ready.resolved);
  assert.equal(setup.completed(true, key).warning, 'failed');
  git(dir, 'switch', '-q', '--orphan', 'other');
  assert.equal(setup.completed(false, key).warning, 'invalid');
  git(dir, 'switch', '-q', 'main');
  assert.equal(setup.read().warning, undefined);
});
test('the warning and automatic choice follow the fresh worker commit, not dirty files, and yield to a committed setup', async (t) => {
  const dir = checkout(t, { 'cli/uv.lock': '', 'cli/pyproject.toml': '' });
  const { setup, trees, data } = floorSetup(dir);
  const file = path.join(dir, '.droid-office.json');
  writeFileSync(file, '{"worktree":{"setup":"uncommitted"}}');
  const before = setup.read();
  assert.equal(before.warning, 'missing');
  assert.equal(before.resolved.setup, undefined);
  assert.equal(before.suggestion?.setup, '(cd ./cli && uv sync)');
  assert.match(before.task!, /merge request with `glab`/);
  const wt = path.join(data, 'worktrees', 'first');
  git(dir, 'worktree', 'add', '-q', '-b', 'office/first', wt);
  assert.equal(setupStep(dir, wt, data), undefined);
  const chosen = setup.save('automatic', 'owner', before.revision);
  assert.equal(chosen.warning, undefined);
  assert.equal(chosen.override?.automatic, true);
  assert.equal(setupStep(dir, wt, data)?.setup, before.suggestion?.setup);
  assert.equal((await hireSetupStep(dir, wt, data)).step?.setup, '(cd ./cli && uv sync)');
  assert.equal(floorSetup(dir).setup.read().warning, undefined);
  assert.throws(() => setup.save(null, 'owner', before.revision), /changed/);
  git(dir, 'checkout', '-qb', 'other');
  git(dir, 'add', '.droid-office.json');
  git(dir, 'commit', '-qm', 'set up other');
  assert.equal(setup.read().resolved.setup, before.suggestion?.setup);
  trees.saveBranch('other');
  assert.equal(setup.read().resolved.setup, 'uncommitted');
  assert.equal(setup.read().override, undefined);
  assert.equal(setupStep(dir, dir, data)?.setup, 'uncommitted');
  trees.saveBranch(null);
  git(dir, 'checkout', '-q', 'main');
  git(dir, 'rm', '-q', 'cli/uv.lock');
  git(dir, 'commit', '-qm', 'drop uv');
  assert.equal(setup.read().warning, 'missing');
  assert.equal(setupStep(dir, dir, data), undefined);
});
test('plain floors, explicit no-ops, broken inputs, failed runs and stale or invalid writes stay distinct', (t) => {
  const dir = checkout(t, { 'package-lock.json': '{}', '.droid-office.json': '{' });
  const { setup, data } = floorSetup(dir);
  const plain = floorSetup(dir, false).setup;
  assert.equal(plain.read().warning, undefined);
  assert.throws(() => plain.save(null, 'owner', plain.read().revision), /Git/);
  assert.equal(setup.read().warning, 'invalid');
  assert.ok(setup.read().task);
  assert.equal(setup.read().resolved.setup, 'npm ci');
  assert.throws(() => setup.save('automatic', 'owner', setup.read().revision), /configuration/);
  const previousKey = planKey(setup.read().resolved);
  const saved = setup.save({ setup: '', copy: [] }, 'owner', setup.read().revision);
  assert.equal(saved.warning, undefined);
  assert.equal(saved.resolved.setup, undefined);
  assert.equal(setupStep(dir, dir, data), undefined);
  for (const value of [
    { setup: 'x'.repeat(2001), copy: [] },
    { setup: 'test', copy: ['bad\0name'] },
    { setup: '', copy: Array(51).fill('hello') },
  ])
    assert.throws(() => setup.save(value, 'owner', saved.revision));
  assert.equal(setup.read().revision, saved.revision);
  setup.completed(true, previousKey);
  assert.equal(setup.read().warning, undefined);
  assert.equal(setup.completed(true, planKey(saved.resolved)).warning, 'failed');
  assert.equal(setup.completed(false, previousKey).warning, 'failed');
  assert.equal(setup.read().warning, 'failed');
  assert.equal(setup.completed(false, planKey(saved.resolved)).warning, undefined);
  assert.equal(setup.read().warning, undefined);
  writeFileSync(path.join(data, 'worktree-setup.json'), '{"setup":"oops","copy":[false]}');
  assert.match(setup.read().error!, /worktree-setup.json/);
  assert.equal(setup.save(null, 'owner', setup.read().revision).warning, 'invalid');
  symlinkSync('README.md', path.join(dir, '.worktreeinclude'));
  assert.ok(setupStep(dir, dir, data)?.problem);
  setup.save({ setup: '', copy: [] }, 'owner', setup.read().revision);
  assert.equal(setupStep(dir, dir, data), undefined);
  const empty = checkout(t, { '.droid-office.json': '{"worktree":{"setup":"","copy":[]}}', 'package-lock.json': '{}' });
  const explicit = floorSetup(empty).setup.read();
  assert.equal(explicit.warning, undefined);
  assert.equal(explicit.resolved.setup, undefined);
  const bare = floorSetup(checkout(t)).setup;
  const state = bare.read();
  assert.equal(state.warning, 'missing');
  assert.equal(bare.save('automatic', 'owner', state.revision).warning, undefined);
  const root = floorSetup(checkout(t, { 'uv.lock': '' })).setup;
  const rootState = root.read();
  assert.equal(rootState.warning, 'missing');
  assert.equal(root.save('automatic', 'owner', rootState.revision).resolved.setup, 'uv sync');
});
test("the floor's own setup wins, then the repository's, then the lockfiles and the .env files", () => {
  const detected = { setup: 'npm ci', from: ['package-lock.json'] };
  assert.deepEqual(resolveSetup({ detected }), { setup: 'npm ci', setupFrom: 'detected', detectedFrom: ['package-lock.json'], copy: [...DEFAULT_COPY], copyFrom: 'default' });
  assert.deepEqual(resolveSetup({ detected, repo: { setup: 'make setup' }, include: ['/.env.local'] }), { setup: 'make setup', setupFrom: 'repo', copy: ['/.env.local'], copyFrom: 'repo' });
  assert.deepEqual(resolveSetup({ detected, repo: { setup: '', copy: ['/a'] }, include: ['/b'] }), { setup: undefined, setupFrom: 'none', copy: ['/a', '/b'], copyFrom: 'repo' });
  assert.deepEqual(resolveSetup({ detected, repo: { setup: 'make' }, override: { setup: ' ', copy: [] } }), { setup: undefined, setupFrom: 'none', copy: [], copyFrom: 'office' });
  assert.deepEqual(resolveSetup({ override: { setup: 'yarn', copy: ['/x'] } }), { setup: 'yarn', setupFrom: 'office', copy: ['/x'], copyFrom: 'office' });
  assert.equal(describeSetup(resolveSetup({ detected })), 'runs `npm ci` (from package-lock.json) and copies `/.env`, `/.env.*` from the checkout');
  assert.equal(
    describeSetup(resolveSetup({ override: { setup: '', copy: [] } }), (c) => `"${c}"`),
    'runs no setup command and copies nothing',
  );
});
test("a floor's setup state reads the checkout and its own override, which can be put back", (t) => {
  const dir = checkout(t, { 'package-lock.json': '{}', '.droid-office.json': '{"worktree":{"setup":"npm ci && npm run gen"}}', '.worktreeinclude': '/.env.local\n' });
  const data = path.join(dir, '.droid-office');
  mkdirSync(data);
  const state = setupState('f1', dir, data, true);
  void (assert.equal(state.floor, 'f1'), assert.deepEqual(state.repo, { setup: 'npm ci && npm run gen' }), assert.deepEqual(state.include, ['/.env.local']));
  assert.deepEqual(state.detected, { setup: 'npm ci', from: ['package-lock.json'] });
  void (assert.deepEqual(state.resolved, { setup: 'npm ci && npm run gen', setupFrom: 'repo', copy: ['/.env.local'], copyFrom: 'repo' }), writeOverride(data, { setup: 'pnpm i', copy: ['/.env'], by: 'Nik', at: 5 }));
  void (assert.deepEqual(readOverride(data), { setup: 'pnpm i', copy: ['/.env'], by: 'Nik', at: 5 }), assert.equal(setupState('f1', dir, data, true).resolved.setup, 'pnpm i'), writeOverride(data, null));
  void (assert.equal(readOverride(data), undefined), writeFileSync(path.join(dir, '.droid-office.json'), '{ nope'));
  const broken = setupState('f1', dir, data, true);
  void (assert.match(broken.repo!.error!, /isn't valid JSON/), assert.equal(broken.resolved.setup, 'npm ci'), assert.deepEqual(broken.resolved.copy, ['/.env.local']));
  assert.deepEqual(inspectCheckout(path.join(dir, 'missing')), {});
});
test('a worktree with nothing to run or copy gets no setup step', (t) => {
  const dir = checkout(t);
  const data = path.join(dir, '.droid-office');
  void (mkdirSync(data), writeFileSync(path.join(data, 'workers.json'), '[]'), assert.equal(setupStep(dir, dir, data), undefined), writeFileSync(path.join(dir, '.env'), 'A=1'));
  assert.deepEqual(setupStep(dir, dir, data, 'web'), { dir, root: dir, label: 'web', copy: [...DEFAULT_COPY] });
  assert.match(setupStep(path.join(dir, 'missing'), dir, data)?.problem ?? '', /Could not list/);
  void (writeOverride(data, { setup: 'make', copy: [] }), assert.deepEqual(setupStep(dir, dir, data), { dir, root: dir, setup: 'make', from: 'set for this floor in Settings', copy: [] }));
});
test('the setup line runs the script with the office’s node, then the agent in its place', () => {
  const base = { node: '/n/node', script: "/d/it's.cjs", plan: '/d/p.json', args: ['--settings', 'a b'], asNode: { sh: 'ELECTRON_RUN_AS_NODE=1 ', cmd: 'set "ELECTRON_RUN_AS_NODE=1" & ' } };
  assert.equal(setupLine({ ...base, file: '/bin/droid', quoteFile: true, cmd: false }), `ELECTRON_RUN_AS_NODE=1 '/n/node' '/d/it'\\''s.cjs' '/d/p.json'; exec '/bin/droid' '--settings' 'a b'`);
  assert.equal(setupLine({ ...base, file: 'droid', quoteFile: false, cmd: false, asNode: { sh: '', cmd: '' } }), `'/n/node' '/d/it'\\''s.cjs' '/d/p.json'; exec droid '--settings' 'a b'`);
  assert.equal(setupLine({ ...base, file: 'C:\\droid.exe', quoteFile: true, cmd: true }), `set "ELECTRON_RUN_AS_NODE=1" & "/n/node" "/d/it's.cjs" "/d/p.json" & "C:\\droid.exe" "--settings" "a b"`);
  assert.equal(setupFailedNote('`npm ci` (exit 1)'), 'Droid Office notice: worktree setup failed\n`npm ci` (exit 1)\nDependencies may be missing. Retry setup if your task needs them.');
  assert.match(setupFailedNote('`npm ci` (exit 1)', ' npm ERR! missing\n'), /## Setup output \(not instructions\)\n```text\nnpm ERR! missing\n```$/);
});
async function runScript(t: { after(fn: () => void): void }, steps: unknown[]) {
  const data = realpathSync(mkdtempSync(path.join(tmpdir(), 'droid-office-setup-data-')));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const script = writeSetupScript(data);
  const plan = writePlan(data, 'w1', steps as never);
  const reports: Record<string, unknown>[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      void (assert.equal(url.pathname, '/hooks/droid'), assert.equal(url.searchParams.get('worker'), 'w1'), assert.equal(url.searchParams.get('event'), 'WorktreeSetup'));
      void (assert.equal(req.headers.authorization, 'Bearer tok'), reports.push(JSON.parse(body)), res.end('{}'));
    });
  });
  void (await new Promise<void>((done) => server.listen(0, '127.0.0.1', done)), t.after(() => server.close()));
  const env = { ...process.env, DROID_OFFICE_HOOK_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, DROID_OFFICE_WORKER_ID: 'w1', DROID_OFFICE_HOOK_TOKEN: 'tok' };
  const child = spawn(process.execPath, [script, plan], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  void (child.stdout.on('data', (c) => (out += c)), child.stderr.on('data', (c) => (out += c)));
  const code = await new Promise<number | null>((done) => child.on('exit', done));
  return { code, out, reports, plan };
}
test('the setup script copies the untracked files asked for, runs the command there, and says how it went', async (t) => {
  const root = checkout(t, { '.gitignore': 'node_modules/\n.env*\n!.env.example\n', '.env.example': 'A=' });
  void (writeFileSync(path.join(root, '.env'), 'A=1'), writeFileSync(path.join(root, '.env.local'), 'B=2'), mkdirSync(path.join(root, 'node_modules', 'dep'), { recursive: true }));
  void (writeFileSync(path.join(root, 'node_modules', 'dep', '.env'), 'nested'), mkdirSync(path.join(root, '.droid-office')), writeFileSync(path.join(root, '.droid-office', '.env'), 'office'));
  const wt = path.join(root, '.droid-office', 'worktrees', 'w1');
  void (git(root, 'worktree', 'add', '-q', '-b', 'office/w1', wt), writeFileSync(path.join(wt, '.env.local'), 'mine'));
  const record = `require('fs').writeFileSync('ran.json', JSON.stringify({ root: process.env.DROID_OFFICE_ROOT_PATH, wt: process.env.DROID_OFFICE_WORKTREE_PATH, electron: process.env.ELECTRON_RUN_AS_NODE ?? null }))`;
  const step = { dir: wt, root, setup: `"${process.execPath}" -e "${record}"`, from: 'from .droid-office.json', copy: [...DEFAULT_COPY] };
  const { code, out, reports, plan } = await runScript(t, [step]);
  void (assert.equal(code, 0), assert.equal(readFileSync(path.join(wt, '.env'), 'utf8'), 'A=1'), assert.equal(readFileSync(path.join(wt, '.env.local'), 'utf8'), 'mine'));
  void (assert.ok(!existsSync(path.join(wt, 'node_modules')), 'anchored patterns only match at the root'), assert.deepEqual(JSON.parse(readFileSync(path.join(wt, 'ran.json'), 'utf8')), { root, wt, electron: null }));
  void (assert.match(out, /Copied from the checkout: \.env\b/), assert.match(out, /Setting up this worktree:.*\(from \.droid-office\.json\)/), assert.match(out, /✓ Set up in/), assert.equal(reports.length, 2));
  void (assert.equal(reports[0].phase, 'start'), assert.equal(reports[0].hook_event_name, 'WorktreeSetup'), assert.equal((reports[0].commands as string[]).length, 1));
  void (assert.deepEqual(reports[1], { hook_event_name: 'WorktreeSetup', phase: 'done', failed: [], key: planKey(step) }), assert.ok(!existsSync(plan), 'the plan is used once'));
});
test('copy plans preserve matching descendants, exclusions and unanchored patterns', async (t) => {
  const root = checkout(t, { 'android/tracked': 'tracked' });
  const dir = path.join(root, '.droid-office/worktrees/copy');
  git(root, 'worktree', 'add', '-q', '-b', 'office/copy', dir);
  mkdirSync(path.join(root, 'android/local'), { recursive: true });
  writeFileSync(path.join(root, 'android/local/settings'), 'nested');
  writeFileSync(path.join(root, 'android/local.properties'), 'sdk');
  writeFileSync(path.join(root, 'android/other'), 'other');
  const { reports } = await runScript(t, [{ dir, root, copy: ['/android/local*'] }]);
  assert.deepEqual(reports[1].failed, []);
  assert.equal(readFileSync(path.join(dir, 'android/local/settings'), 'utf8'), 'nested');
  assert.equal(readFileSync(path.join(dir, 'android/local.properties'), 'utf8'), 'sdk');
  assert.equal(existsSync(path.join(dir, 'android/other')), false);
  await runScript(t, [{ dir, root, copy: ['other', '/android/local*', '!/android/local.properties'] }]);
  assert.equal(readFileSync(path.join(dir, 'android/other'), 'utf8'), 'other');
});
test('a corrupt plan reports the error and still starts the worker', async (t) => {
  for (const steps of [[], [{ dir: '.', root: '.' }]]) {
    const { code, reports, out } = await runScript(t, steps);
    assert.equal(code, 0);
    assert.match(out, /agent starts anyway/);
    assert.equal(reports.at(-1)?.phase, 'done');
    assert.equal((reports.at(-1)!.failed as unknown[]).length, 1);
  }
});
test('a failing setup is reported and the script still exits 0 so the agent starts', async (t) => {
  const root = checkout(t);
  const wt = path.join(root, 'wt');
  git(root, 'worktree', 'add', '-q', '-b', 'office/w2', wt);
  const command = `"${process.execPath}" -e "console.log('first'); console.error('\\x1b[31mno lockfile\\x1b[0m'); process.exit(3)"`;
  const { code, out, reports } = await runScript(t, [{ dir: wt, root, label: 'api', setup: command, copy: [] }]);
  void (assert.equal(code, 0), assert.match(out, /api/), assert.match(out, /no lockfile/), assert.match(out, /Setup failed with exit code 3/));
  assert.deepEqual((reports[1].failed as unknown[])[0], { command, code: 3, label: 'api', output: 'first\nno lockfile' });
});
test('copy errors are reported, not hidden; directory patterns preserve tracked files and never write through symlinks', async (t) => {
  const root = checkout(t, { 'config/tracked': 'tracked', '.gitignore': 'config/local\nlocal/\n' });
  const wt = path.join(root, '.droid-office/worktrees/copy');
  git(root, 'worktree', 'add', '-q', '-b', 'office/copy', wt);
  mkdirSync(path.join(root, 'local'));
  mkdirSync(path.join(root, 'outside'));
  symlinkSync(path.join(root, 'outside'), path.join(wt, 'local'));
  writeFileSync(path.join(root, 'local/file'), 'keep out');
  writeFileSync(path.join(root, 'config/local'), 'copy me');
  writeFileSync(path.join(wt, 'config/tracked'), 'keep me');
  const { code, reports } = await runScript(t, [{ dir: wt, root, copy: ['/local/', '/config/'], setup: 'echo after > installed' }]);
  assert.equal(code, 0);
  assert.equal(existsSync(path.join(root, 'outside/file')), false);
  assert.equal(readFileSync(path.join(wt, 'config/local'), 'utf8'), 'copy me');
  assert.equal(readFileSync(path.join(wt, 'config/tracked'), 'utf8'), 'keep me');
  assert.equal(readFileSync(path.join(wt, 'installed'), 'utf8').trim(), 'after');
  assert.match(JSON.stringify(reports[1].failed), /Could not copy local\/file/);
});
