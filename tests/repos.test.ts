import { writeFakeNode } from './helpers/fake-node.js';
import './helpers/neutral-shell.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Changes } from '../src/server/changes.js';
import { excludeFromGit } from '../src/server/config.js';
import { landedWorkers } from '../src/server/leave-on-merge.js';
import { WorkerManager, relatedBlock, withRelated, workspaceNames, type RepoSource, type WorkerEvents } from '../src/server/workers.js';
import { Worktrees } from '../src/server/worktrees.js';
import { writeOverride } from '../src/server/worktree-setup.js';
import type { ChangesState, GhPull, WorkerInfo } from '../src/shared/protocol.js';
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function project(root: string, name: string): string {
  const bare = path.join(root, 'remotes', `${name}.git`);
  void (mkdirSync(bare, { recursive: true }), git(bare, 'init', '-q', '--bare', '-b', 'main'));
  const dir = path.join(root, 'projects', name);
  void (mkdirSync(dir, { recursive: true }), git(dir, 'init', '-q', '-b', 'main'), git(dir, 'config', 'user.email', 'test@example.com'), git(dir, 'config', 'user.name', 'Test'));
  void (git(dir, 'config', 'commit.gpgsign', 'false'), writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`), git(dir, 'add', '-A'), git(dir, 'commit', '-q', '-m', 'first'));
  git(dir, 'remote', 'add', 'origin', `https://github.com/acme/${name}.git`);
  git(dir, 'config', `url.${bare}.pushInsteadOf`, `https://github.com/acme/${name}.git`);
  return git(dir, 'push', '-q', 'origin', 'main'), excludeFromGit(dir), dir;
}
const fakeAgent = `#!/usr/bin/env node
// The task namer runs droid exec and waits out its timeout on a process that doesn't exit.
if (process.argv.includes('--output-format')) process.exit(1);
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
let top = null;
try { top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
fs.appendFileSync(process.env.FAKE_AGENT_LOG, JSON.stringify({ cwd: process.cwd(), ceiling: process.env.GIT_CEILING_DIRECTORIES, top }) + '\\n');
setInterval(() => {}, 1000);
`;
const fakeGh = `#!/usr/bin/env node
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const file = process.env.GH_STATE;
const st = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { prs: [] };
const a = process.argv.slice(2);
const opt = (n) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
const repo = () => execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim().replace(/^https:\\/\\/(?:[^@/]+@)?github\\.com\\//, '').replace(/\\.git$/, '');
const done = (out, code = 0) => { fs.writeFileSync(file, JSON.stringify(st)); process.stdout.write(out); process.exit(code); };
if (a[0] === 'pr' && a[1] === 'list') done(JSON.stringify(st.prs.filter((p) => p.repo === repo() && p.head === opt('--head') && p.state === 'OPEN').slice(0, 1).map((p) => ({ number: p.number, url: p.url }))));
if (a[0] === 'pr' && a[1] === 'create') {
  const r = repo();
  const number = st.prs.filter((p) => p.repo === r).length + 1;
  const url = 'https://github.com/' + r + '/pull/' + number;
  st.prs.push({ repo: r, number, url, head: opt('--head'), base: opt('--base'), title: opt('--title'), body: opt('--body'), state: 'OPEN' });
  done(url + '\\n');
}
const pr = st.prs.find((p) => p.url === a[2]);
if (a[0] === 'pr' && a[1] === 'view' && pr) done(pr.body + '\\n');
if (a[0] === 'pr' && a[1] === 'edit' && pr) { pr.body = opt('--body'); done(''); }
done('', 1);
`;
type Fixture = {
  root: string;
  a: string;
  b: string;
  c: string;
  log: string;
  agent: string;
  ghState: string;
  starts(): { cwd: string; ceiling?: string; top: string | null }[];
  prs(): { repo: string; number: number; url: string; head: string; base?: string; title: string; body: string }[];
};
function fixture(t: { after(fn: () => void): void }): Fixture {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'droid-office-repos-')));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  const agent = path.join(bin, 'fake-agent');
  void (writeFakeNode(agent, fakeAgent, 0o755), writeFakeNode(path.join(bin, 'gh'), fakeGh, 0o755), writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 }));
  const log = path.join(root, 'starts.jsonl');
  writeFileSync(log, '');
  const ghState = path.join(root, 'gh.json');
  const saved = { PATH: process.env.PATH, FAKE_AGENT_LOG: process.env.FAKE_AGENT_LOG, GH_STATE: process.env.GH_STATE };
  void ((process.env.PATH = `${bin}${path.delimiter}${saved.PATH ?? ''}`), (process.env.FAKE_AGENT_LOG = log), (process.env.GH_STATE = ghState));
  t.after(() => {
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    a: project(root, 'web'),
    b: project(root, 'api'),
    c: project(root, 'admin'),
    log,
    agent,
    ghState,
    starts: () => {
      const text = readFileSync(log, 'utf8');
      const lines = text.split('\n');
      if (text.length > 0 && !text.endsWith('\n')) lines.pop();
      return lines.filter(Boolean).map((l) => JSON.parse(l));
    },
    prs: () => (existsSync(ghState) ? JSON.parse(readFileSync(ghState, 'utf8')).prs : []),
  };
}
const events: WorkerEvents = { update() {}, remove() {}, data() {}, screen() {}, toast() {} };
function manager(f: Fixture, t: { after(fn: () => void): void }, on: WorkerEvents = events): WorkerManager {
  const data = path.join(f.a, '.droid-office');
  mkdirSync(data, { recursive: true });
  const workers = new WorkerManager(f.a, data, f.agent, [], { url: 'http://127.0.0.1:1', token: '' }, on);
  return t.after(() => workers.shutdown()), workers;
}
const source = (floor: string, dir: string): RepoSource => ({ floor, name: path.basename(dir), repo: `acme/${path.basename(dir)}`, dir });
async function waitFor<T>(read: () => T, ok: (v: T) => boolean, timeout = 5000): Promise<T> {
  const end = Date.now() + timeout;
  let v = read();
  while (!ok(v) && Date.now() < end) void (await new Promise((r) => setTimeout(r, 25)), (v = read()));
  return assert.ok(ok(v), 'timed out'), v;
}
test('a worker across repositories gets a workspace with a worktree of each on one branch, and starts in it', async (t) => {
  const f = fixture(t);
  const workers = manager(f, t);
  writeFileSync(path.join(f.b, '.env.local'), 'API=local\n');
  const pending = workers.spawnIsolated('desk-1', 'Cody', undefined, 'agent', undefined, undefined, [], () => undefined, undefined, undefined, [source('floor-api', f.b), source('floor-admin', f.c)]);
  assert.equal(workers.ownDesk('desk-1'), true);
  assert.equal(workers.list().length, 0);
  const w = await pending;
  assert.equal(typeof w, 'object', String(w));
  if (typeof w === 'string') return;
  const slug = w.worktree!.branch.replace(/^office\//, '');
  const ws = path.join(f.a, '.droid-office', 'worktrees', slug);
  assert.equal(w.worktree!.path, path.join('.droid-office', 'worktrees', slug, 'web'));
  assert.deepEqual(
    w.repos!.map((r) => [r.floor, r.name, r.path, r.branch, r.from]),
    [
      ['floor-api', 'api', path.join('.droid-office', 'worktrees', slug, 'api'), w.worktree!.branch, 'main'],
      ['floor-admin', 'admin', path.join('.droid-office', 'worktrees', slug, 'admin'), w.worktree!.branch, 'main'],
    ],
  );
  for (const [name, dir] of [
    ['web', f.a],
    ['api', f.b],
    ['admin', f.c],
  ]) {
    assert.equal(git(path.join(ws, name), 'rev-parse', '--abbrev-ref', 'HEAD'), w.worktree!.branch);
    assert.equal(realpathSync(path.resolve(path.join(ws, name), git(path.join(ws, name), 'rev-parse', '--git-common-dir'))), realpathSync(path.join(dir, '.git')));
  }
  const brief = readFileSync(path.join(ws, 'AGENTS.md'), 'utf8');
  for (const line of ['`web/`: acme/web, cut from main', '`api/`: acme/api, cut from main', '`admin/`: acme/admin', w.worktree!.branch, 'acme/web#12']) assert.ok(brief.includes(line), line);
  assert.ok(!brief.includes('{{'), brief);
  const [start] = await waitFor(
    () => f.starts(),
    (s) => s.length === 1,
  );
  assert.equal(readFileSync(path.join(ws, 'api', '.env.local'), 'utf8'), 'API=local\n');
  assert.equal(existsSync(path.join(ws, 'web', '.env.local')), false);
  void (assert.equal(realpathSync(start.cwd), ws), assert.equal(start.top, null), assert.equal(start.ceiling, path.dirname(ws)));
  for (const dir of [f.a, f.b, f.c]) {
    const data = path.join(dir, '.droid-office');
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, 'worktree-setup.json'), JSON.stringify({ setup: 'echo ready > rebuilt.txt', copy: [] }));
  }
  rmSync(path.join(ws, 'api'), { recursive: true });
  assert.equal((await workers.rebuild(w.id)).rebuilt, true);
  // Rebuilding includes a real worktree setup and a second process launch under coverage.
  await waitFor(
    () => f.starts(),
    (s) => s.length === 2,
    20_000,
  );
  assert.equal(readFileSync(path.join(ws, 'api', 'rebuilt.txt'), 'utf8').trim(), 'ready');
  for (const name of ['web', 'admin']) assert.equal(existsSync(path.join(ws, name, 'rebuilt.txt')), false);
  workers.shutdown();
  const again = manager(f, t);
  assert.deepEqual(
    again.get(w.id)?.repos?.map((r) => r.name),
    ['api', 'admin'],
  );
});
for (const mode of ['shot', 'all', 'automatic'] as const)
  test(`${mode} dismissal preserves a branch created before the worker took its seat`, async (t) => {
    const f = fixture(t);
    const workers = manager(f, t);
    const original = Worktrees.prototype.addForHire;
    t.mock.method(Worktrees.prototype, 'addForHire', async function (this: Worktrees, ...args: Parameters<typeof original>) {
      const result = await original.apply(this, args);
      if (args[2] === 'web') git(f.a, 'branch', 'independent');
      return result;
    });
    const w = await workers.spawnIsolated('desk-1', 'Cody', undefined, 'agent', undefined, undefined, [], () => undefined, undefined, undefined, [source('floor-api', f.b)]);
    if (typeof w === 'string') throw new Error(w);
    git(path.join(f.a, w.worktree!.path), 'switch', 'independent');
    git(path.join(f.a, w.repos![0].path), 'switch', '-c', 'worker-change');
    assert.equal((await workers.kill(w.id, mode === 'all' ? 'all' : undefined, undefined, undefined, mode === 'shot')).error, undefined);
    assert.equal(git(f.a, 'branch', '--list', 'independent'), 'independent');
    assert.equal(git(f.b, 'branch', '--list', 'worker-change'), '');
    assert.equal(git(f.a, 'branch', '--list', 'office/*'), '');
  });
test('a failed branch inventory rolls back all checkouts before seating', async (t) => {
  const f = fixture(t);
  const workers = manager(f, t);
  const original = Worktrees.prototype.ownership;
  let reads = 0;
  t.mock.method(Worktrees.prototype, 'ownership', function (this: Worktrees, branch: string) {
    if (++reads === 2) throw new Error('cannot list branches');
    return original.call(this, branch);
  });
  const result = await workers.spawnIsolated('desk-1', 'Cody', undefined, 'agent', undefined, undefined, [], () => undefined, undefined, undefined, [source('floor-api', f.b)]);
  assert.match(String(result), /cannot list branches/);
  for (const dir of [f.a, f.b]) assert.equal(git(dir, 'branch', '--list', 'office/*'), '');
  assert.equal(workers.ownDesk('desk-1'), false);
});
test('an override disabled during setup preflight cannot run on the new worker', async (t) => {
  const f = fixture(t);
  const workers = manager(f, t);
  const data = path.join(f.b, '.droid-office');
  mkdirSync(data, { recursive: true });
  writeOverride(data, { setup: 'echo obsolete', copy: [] });
  const result = await workers.spawnIsolated(
    'desk-1',
    'Cody',
    undefined,
    'agent',
    undefined,
    undefined,
    [],
    () => {
      writeOverride(data, { setup: '', copy: [] });
      return undefined;
    },
    undefined,
    undefined,
    [source('floor-api', f.b)],
  );
  assert.match(String(result), /setup changed/i);
  assert.equal(workers.list().length, 0);
  for (const dir of [f.a, f.b]) assert.equal(git(dir, 'branch', '--list', 'office/*'), '');
});
test('cancelled workspace hires clean every unchanged checkout and preserve hook output', async (t) => {
  const f = fixture(t);
  const workers = manager(f, t);
  const hire = () => workers.spawnIsolated('desk-1', 'Cody', undefined, 'agent', undefined, undefined, [], () => 'Floor changed', undefined, undefined, [source('floor-api', f.b), source('floor-admin', f.c)]);
  assert.equal(await hire(), 'Floor changed');
  for (const dir of [f.a, f.b, f.c]) assert.equal(git(dir, 'branch', '--list', 'office/*'), '');
  for (const dir of [f.b, f.c]) {
    const hook = path.join(dir, '.git/hooks/post-checkout');
    git(dir, 'config', 'core.hooksPath', path.dirname(hook));
    writeFileSync(hook, '#!/bin/sh\necho edited > README.md\nexit 1\n', { mode: 0o755 });
  }
  assert.match(String(await hire()), /api: Could not create.*Kept.*admin: Could not create.*Kept/s);
  assert.equal(workers.ownDesk('desk-1'), false);
  assert.equal(workers.list().length, 0);
  assert.equal(git(f.a, 'branch', '--list', 'office/*'), '');
  const kept = git(f.b, 'worktree', 'list', '--porcelain')
    .split('\n')
    .find((s) => s.startsWith('worktree ') && s.includes('.droid-office/worktrees/'));
  assert.ok(kept);
  assert.equal(readFileSync(path.join(kept.slice('worktree '.length), 'README.md'), 'utf8'), 'edited\n');
});
test('hiring across repositories needs its own worktree and different repositories, and leaves nothing behind when it fails', async (t) => {
  const f = fixture(t);
  const workers = manager(f, t);
  const hire = (repos: RepoSource[], worktree = true) => workers.spawn('desk-1', 'Cody', undefined, worktree, 'agent', undefined, undefined, repos);
  assert.match(String(hire([source('floor-api', f.b)], false)), /own worktree/);
  const twin = path.join(f.root, 'web-twin');
  void (git(f.a, 'worktree', 'add', '-q', twin, '-b', 'twin'), assert.match(String(hire([source('floor-twin', twin)])), /same repository/));
  assert.match(String(hire([source('floor-api', f.b), source('floor-api-2', f.b)])), /same repository/);
  const plain = path.join(f.root, 'projects', 'notes');
  void (mkdirSync(plain), assert.match(String(hire([source('floor-notes', plain)])), /isn't a git checkout/));
  const before = git(f.a, 'branch', '--list', 'office/*');
  git(f.b, 'branch', 'office/sprocket-0000');
  const failed = (workers as any).makeWorkspace('sprocket-0000', [source('floor-api', f.b)]);
  void (assert.match(String(failed), /^api: Could not create a git worktree/),
  await waitFor(
    () => git(f.a, 'branch', '--list', 'office/sprocket-0000'),
    (out) => out === '',
  ));
  void (assert.equal(git(f.a, 'branch', '--list', 'office/*'), before),
  await waitFor(
    () => existsSync(path.join(f.a, '.droid-office', 'worktrees', 'sprocket-0000')),
    (there) => !there,
  ));
  assert.equal(git(f.b, 'branch', '--list', 'office/sprocket-0000'), 'office/sprocket-0000', "api's own branch stays");
});
test('sending a worker across repositories home checks every worktree, and deletes them all and its workspace', async (t) => {
  const f = fixture(t);
  const removed: [string, string[] | undefined][] = [];
  const workers = manager(f, t, { ...events, remove: (id, _shot, repos) => removed.push([id, repos?.map((r) => r.floor)]) });
  const hire = () => workers.spawn('desk-1', 'Cody', undefined, true, 'agent', undefined, undefined, [source('floor-api', f.b)]) as WorkerInfo;
  const w = hire();
  const ws = path.join(f.a, '.droid-office', 'worktrees', w.worktree!.branch.slice('office/'.length));
  writeFileSync(path.join(ws, 'api', 'server.js'), 'wip\n');
  const state = await workers.inspectWorktree(w.id);
  void (assert.deepEqual(
    state?.repos?.map((r) => [r.name, r.state.dirty]),
    [
      ['web', 0],
      ['api', 1],
    ],
  ),
  assert.equal(state?.dirty, 1));
  const kept = await workers.kill(w.id);
  void (assert.match(kept.note ?? '', /Kept .*worktrees and branch office\/\S+ in web, api — api has 1 uncommitted change/), assert.ok(existsSync(path.join(ws, 'api', 'server.js'))));
  const w2 = hire();
  const ws2 = path.join(f.a, '.droid-office', 'worktrees', w2.worktree!.branch.slice('office/'.length));
  const done = await workers.kill(w2.id, 'all');
  void (assert.match(done.note ?? '', /Deleted .*worktrees and branch office\/\S+ in web, api/), assert.equal(existsSync(ws2), false), assert.equal(git(f.a, 'branch', '--list', w2.worktree!.branch), ''));
  void (assert.equal(git(f.b, 'branch', '--list', w2.worktree!.branch), ''),
  assert.deepEqual(removed, [
    [w.id, ['floor-api']],
    [w2.id, ['floor-api']],
  ]));
});
test('kill and sending a worker across repositories home make one branch decision, a deleted office branch included', async (t) => {
  const f = fixture(t);
  const workers = manager(f, t);
  const branches = (dir: string, ...names: string[]) => git(dir, 'branch', '--list', '--format=%(refname:short)', ...names);
  const workspace = (w: WorkerInfo) => path.join(f.a, '.droid-office', 'worktrees', w.worktree!.branch.slice('office/'.length));
  const one = workers.spawn('desk-1', 'Cody', undefined, true) as WorkerInfo;
  const oneDir = path.join(f.a, one.worktree!.path);
  void (git(oneDir, 'checkout', '-qb', 'fix-one'), git(oneDir, 'branch', '-D', one.worktree!.branch));
  void (assert.deepEqual(await workers.kill(one.id, 'all'), { note: `Deleted ${one.name}'s worktree and kept branch fix-one` }), assert.equal(branches(f.a, 'fix-one'), 'fix-one'), assert.ok(!existsSync(oneDir)));
  const many = workers.spawn('desk-2', 'Cody', undefined, true, 'agent', undefined, undefined, [source('floor-api', f.b)]) as WorkerInfo;
  const office = many.worktree!.branch;
  void (git(path.join(workspace(many), 'api'), 'checkout', '-qb', 'fix-api'), git(path.join(workspace(many), 'api'), 'branch', '-D', office));
  const across = await workers.kill(many.id, 'all');
  void (assert.equal(across.error, undefined), assert.equal(across.note, `Deleted ${many.name}'s worktrees in web, api: web worktree and branch ${office}; api worktree and kept branch fix-api`));
  void (assert.equal(branches(f.b, 'fix-api'), 'fix-api'), assert.equal(branches(f.a, office), ''), assert.equal(existsSync(workspace(many)), false));
  execFileSync('git', ['branch', 'release'], { cwd: f.b, env: { ...process.env, GIT_COMMITTER_DATE: '@1000000000 +0000' } });
  const held = workers.spawn('desk-3', 'Cody', undefined, true, 'agent', undefined, undefined, [source('floor-api', f.b)]) as WorkerInfo;
  const api = path.join(workspace(held), 'api');
  void (writeFileSync(path.join(api, 'held.js'), 'held\n'), git(api, 'add', '-A'), git(api, 'commit', '-q', '-m', 'only on the office branch'), git(api, 'checkout', '-q', 'release'));
  const kept = await workers.kill(held.id, 'all');
  assert.equal(kept.error, undefined);
  assert.equal(kept.note, `Deleted ${held.name}'s worktrees in web, api: web worktree and branch ${held.worktree!.branch}; api worktree and kept branch ${held.worktree!.branch} — it has 1 unpushed commit`);
  void (assert.equal(branches(f.b, 'release', held.worktree!.branch), `${held.worktree!.branch}\nrelease`), assert.equal(git(f.b, 'log', '-1', '--format=%s', held.worktree!.branch), 'only on the office branch'));
});
test('the list of related pull requests goes in once and is replaced after', () => {
  const block = relatedBlock(
    [
      { repo: 'web', url: 'https://github.com/acme/web/pull/3' },
      { repo: 'api', url: 'https://github.com/acme/api/pull/9' },
    ],
    'https://github.com/acme/api/pull/9',
    'office/pip-1',
  );
  assert.match(block, /- \*\*web\*\*: acme\/web#3\n- \*\*api\*\*: acme\/api#9 \(this one\)/);
  const once = withRelated('## Task\n\nDo it\n', block);
  assert.equal(once, `## Task\n\nDo it\n\n${block}`);
  const newer = relatedBlock([{ repo: 'web', url: 'https://github.com/acme/web/pull/3' }], 'x', 'office/pip-1');
  void (assert.equal(withRelated(`${once}\n\nsigned`, newer), `## Task\n\nDo it\n\n${newer}\n\nsigned`), assert.equal(withRelated('', block), block));
});
test("each checkout's folder in a workspace is named after it, once", () =>
  void assert.deepEqual(workspaceNames(['/p/acme/web', '/p/other/web', '/p/acme/api', '/x/.hidden', '/y/AGENTS.md', '/z/my repo']), ['web', 'web-2', 'api', 'hidden', 'AGENTS.md-repo', 'my-repo']));
test('the Changes window follows each repository of a worker across repositories against its own branch', async (t) => {
  const f = fixture(t);
  const wt = new Worktrees(f.b).create('pip-1', 'api', f.a);
  if (typeof wt === 'string') return assert.fail(wt);
  const cwd = path.join(f.a, wt.path);
  writeFileSync(path.join(cwd, 'new.js'), 'x\n');
  const states: ChangesState[] = [];
  const changes = new Changes(
    'trunk',
    (id, repo) => (id === 'w1' && repo === 'floor-api' ? { name: 'Pip', cwd, rel: wt.path, worktreeBase: wt.base, baseBranch: 'main', openPull: () => ({ number: 4, url: 'u' }) } : undefined),
    () => undefined,
    { state: (s) => states.push(s), toast() {}, refreshGitHub() {} },
  );
  void (t.after(() => changes.stop()), changes.watch('w1', 'c1', 'floor-api'));
  const [s] = await waitFor(
    () => states,
    (x) => x.length > 0,
  );
  void (assert.equal(s.repo, 'floor-api'), assert.equal(s.branch, 'office/pip-1'), assert.equal(s.base, 'main'), assert.equal(s.prBase, 'main'), assert.deepEqual(s.pr, { number: 4, url: 'u' }));
  void (assert.deepEqual(
    s.files.map((x) => [x.path, x.status]),
    [['new.js', '?']],
  ),
  assert.equal(await changes.commit('w1', 'Add new.js', 'Cody', 'floor-api'), undefined));
  void (assert.equal(git(cwd, 'log', '-1', '--format=%s'), 'Add new.js'), assert.equal(await changes.diff('w1', 'new.js'), 'No such worker'));
});
test('prune leaves a workspace with worktrees in it alone, and lists the other repository’s branch as checked out elsewhere', async (t) => {
  const f = fixture(t);
  const web = new Worktrees(f.a);
  const api = new Worktrees(f.b);
  void (assert.equal(typeof web.create('pip-1', 'web'), 'object'), assert.equal(typeof api.create('pip-1', 'api', f.a), 'object'));
  const listed = await web.list();
  void (assert.deepEqual(
    listed.worktrees.map((w) => [w.path, w.branch]),
    [[path.join('.droid-office', 'worktrees', 'pip-1', 'web'), 'office/pip-1']],
  ),
  assert.deepEqual(listed.strays, []));
  const theirs = await api.list();
  void (assert.deepEqual(theirs.worktrees, []), assert.deepEqual([...theirs.elsewhere], [['office/pip-1', path.join(f.a, '.droid-office', 'worktrees', 'pip-1', 'api')]]));
});
const pull = (number: number, state: string, headRefName: string, headRefOid?: string): GhPull => ({
  number,
  title: `PR ${number}`,
  state,
  isDraft: false,
  url: '',
  author: '',
  labels: [],
  reviewDecision: '',
  headRefName,
  headRefOid,
  baseRefName: 'main',
  createdAt: '',
  updatedAt: '',
  additions: 0,
  deletions: 0,
  checks: 'none',
  body: '',
  closes: [],
});
test('a worker across repositories goes home once its pull requests have merged and none is open, on any floor', () => {
  const w: WorkerInfo = {
    id: 'pip',
    kind: 'agent',
    deskId: 'desk-1',
    name: 'Pip',
    color: '#fff',
    status: 'done',
    acked: true,
    createdBy: 't',
    createdAt: 0,
    cols: 80,
    rows: 24,
    open: false,
    worktree: { path: '.droid-office/worktrees/pip-1/web', branch: 'office/pip-1', base: 'a' },
    repos: [{ floor: 'api', name: 'api', dir: '/api', path: '.droid-office/worktrees/pip-1/api', branch: 'office/pip-1', base: 'b', pr: { number: 9, url: '' } }],
  };
  const web = [pull(3, 'MERGED', 'office/pip-1', 'h3')];
  const floors = (api: GhPull[] | undefined) => (id: string) => (id === 'api' ? api : undefined);
  void (assert.deepEqual(landedWorkers([w], web, floors([pull(9, 'OPEN', 'office/pip-1')])), []), assert.deepEqual(landedWorkers([w], web, floors([])), []));
  assert.deepEqual(landedWorkers([w], web, floors(undefined)), []);
  assert.deepEqual(landedWorkers([w], web, floors([pull(9, 'MERGED', 'office/pip-1', 'h9')])), [{ worker: w, pr: 3, head: 'h3', heads: { api: 'h9' }, prs: ['web #3', 'api #9'] }]);
  const apiOnly = { ...w, repos: [{ ...w.repos![0] }] };
  assert.deepEqual(
    landedWorkers([apiOnly], [], floors([pull(9, 'MERGED', 'office/pip-1', 'h9')])).map((l) => l.prs),
    [['api #9']],
  );
  assert.deepEqual(landedWorkers([w], [pull(3, 'OPEN', 'office/pip-1')], floors([pull(9, 'MERGED', 'office/pip-1')])), []);
});
