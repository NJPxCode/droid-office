import './helpers/neutral-shell.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HOOK_VERSION, SPOOL_MAX_BYTES, STOP_GRACE_MS, type WorkerManager, setupFailedNote } from '../src/server/workers.js';
import { Team } from '../src/server/team.js';
import type { ToolRefresh } from '../src/server/hook-refresh.js';
import { Worktrees } from '../src/server/worktrees.js';
import type { PromptSource } from '../src/server/prompts.js';
import { CLEAR_DROID_QUEUE } from '../src/shared/droid-queue.js';
import { PROMPTS } from '../src/shared/prompts.js';
import { SUBAGENT_DEFAULTS, type GhPull, type WorkerInfo } from '../src/shared/protocol.js';
import {
  carryOnFixture,
  events,
  fixture,
  hireInState,
  type Invocation,
  isolateAgentEnvironment,
  launchesOf,
  liveWorker,
  managed,
  manager,
  pastedInto,
  settleIdle,
  setupLaunchTimeout,
  show,
  showIdle,
  startedWith,
  waitFor,
} from './helpers/workers-fixture.js';
test('runtime screens track resizes and new output without sharing mutable rows with readers', async (t) => {
  const { workers, worker } = await liveWorker(t, 'screen');
  const read = () => workers.runtime(worker.id)!.screenRows!;
  const initial = read();
  const lines = () => workers.screenLines(worker.id)!;
  assert.notEqual(lines().length, 12);
  assert.equal(workers.search('fresh output', 5).hits.length, 0);
  workers.resize(worker.id, 87, 12);
  await waitFor(read, (rows) => rows.length === 12);
  assert.equal(lines().length, 12);
  assert.notEqual(initial.length, 12);
  assert.equal(workers.search('fresh output', 5).hits.length, 0);
  await show(workers, worker.id, 'fresh output');
  lines().fill('changed by reader');
  assert.match(lines().join('\n'), /fresh output/);
  assert.equal(workers.search('fresh output', 5).hits[0].workerId, worker.id);
  const snapshot = read();
  assert.match(snapshot.join('\n'), /fresh output/);
  snapshot.fill('changed by reader');
  assert.match(read().join('\n'), /fresh output/);
});
test("a new worktree is set up in the worker's terminal before its agent starts, and a failed setup is passed on to it", async (t) => {
  const f = carryOnFixture(t);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }).trim();
  git(f.root, 'init', '-q', '-b', 'main');
  const mark = `require('fs').writeFileSync('set-up.txt', process.env.DROID_OFFICE_ROOT_PATH)`;
  writeFileSync(path.join(f.root, '.droid-office.json'), JSON.stringify({ worktree: { setup: `"${process.execPath}" -e "${mark}"` } }));
  void (writeFileSync(path.join(f.root, '.gitignore'), '.env\ndata/\nbin/\nhome/\nconfig/\n*.jsonl\n'), git(f.root, 'add', '.droid-office.json', '.gitignore'), git(f.root, 'commit', '-qm', 'init'));
  writeFileSync(path.join(f.root, '.env'), 'SECRET=1');
  const toasts: string[] = [];
  const workers = managed(f, f.root, f.data, f.droid, ['--from-test'], { url: 'http://127.0.0.1:1', token: '' }, { ...events([]), toast: (text) => toasts.push(text) });
  t.after(() => workers.shutdown());
  const worker = workers.spawn('desk-1', 'test', 'build the thing', true);
  assert.notEqual(typeof worker, 'string');
  if (typeof worker === 'string') return;
  const cwd = path.join(f.root, worker.worktree!.path);
  assert.equal(workers.get(worker.id)?.activity, 'Setting up its worktree');
  const launch = (
    await waitFor(
      () => launchesOf(f),
      (x) => x.length > 0,
      setupLaunchTimeout,
    )
  )[0];
  void (assert.equal(readFileSync(path.join(cwd, '.env'), 'utf8'), 'SECRET=1'), assert.equal(readFileSync(path.join(cwd, 'set-up.txt'), 'utf8'), f.root));
  const setupHook = (body: Record<string, unknown>) => workers.hookReply(worker.id, launch.env.hookToken!, 'WorktreeSetup', { hook_event_name: 'WorktreeSetup', ...body }) !== undefined;
  void (assert.equal(workers.hookReply(worker.id, 'wrong', 'WorktreeSetup', { hook_event_name: 'WorktreeSetup', phase: 'start' }) !== undefined, false), assert.equal(setupHook({ phase: 'later' }), false));
  void (assert.equal(setupHook({ phase: 'start', commands: ['npm ci'] }), true), assert.equal(workers.get(worker.id)?.activity, 'Setting up its worktree: npm ci'));
  void (assert.equal(setupHook({ phase: 'done', failed: [{ command: 'npm ci', code: 1, output: 'npm ERR! no lockfile' }] }), true), assert.equal(workers.get(worker.id)?.activity, undefined));
  void (assert.match(toasts.at(-1)!, /worktree setup failed: `npm ci` \(exit 1\)\. \w+'s first message says so, with the error\./), assert.equal(setupHook({ phase: 'done', failed: [] }), false));
  assert.equal(await startedWith(f, workers, launch, 'set-up'), `${setupFailedNote('`npm ci` (exit 1)', 'npm ERR! no lockfile')}\n\nbuild the thing`);
});
test('a worktree worker that makes its own branch is followed there: O finds the PR it opened, and sending it home tidies both branches', async (t) => {
  const f = carryOnFixture(t);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }).trim();
  void (git(f.root, 'init', '-q', '-b', 'main'), writeFileSync(path.join(f.root, 'a.txt'), 'a'), git(f.root, 'add', 'a.txt'), git(f.root, 'commit', '-qm', 'init'));
  writeFileSync(path.join(path.dirname(f.droid), 'gh'), `#!/bin/sh\ncase "$*" in *"--head fix-x "*) echo '[{"number":242,"url":"https://github.com/o/r/pull/242"}]';; *) echo '[]';; esac\n`, { mode: 0o700 });
  const updates: WorkerInfo[] = [];
  const workers = manager(f, updates);
  t.after(() => workers.shutdown());
  const worker = workers.spawn('desk-1', 'test', 'fix x on a new branch and open a PR', true);
  assert.notEqual(typeof worker, 'string');
  if (typeof worker === 'string') return;
  const office = worker.worktree!.branch;
  assert.match(office, /^office\//);
  const token = (
    await waitFor(
      () => launchesOf(f),
      (x) => x.length > 0,
    )
  )[0].env.hookToken!;
  const hook = (event: string, extra: Record<string, unknown> = {}) => assert.equal(workers.hookReply(worker.id, token, event, { session_id: 'own-branch', hook_event_name: event, ...extra }) !== undefined, true);
  void (hook('SessionStart', { source: 'startup' }), hook('UserPromptSubmit', { prompt: 'fix x on a new branch and open a PR' }));
  const cwd = path.join(f.root, worker.worktree!.path);
  void (git(cwd, 'checkout', '-qb', 'fix-x'), writeFileSync(path.join(cwd, 'x.txt'), 'x'), git(cwd, 'add', 'x.txt'), git(cwd, 'commit', '-qm', 'fix x'), hook('Stop', {}), await settleIdle(workers, worker.id));
  const info = await waitFor(
    () => workers.get(worker.id)!,
    (w) => w.worktree?.branch === 'fix-x',
  );
  void (assert.equal(info.worktree!.made, office), assert.equal(updates.at(-1)?.worktree?.branch, 'fix-x'));
  const saved = JSON.parse(readFileSync(path.join(f.data, 'workers.json'), 'utf8')) as WorkerInfo[];
  assert.deepEqual(saved.find((w) => w.id === worker.id)?.worktree, info.worktree);
  const pr = await workers.openPr(worker.id, 'Cody');
  assert.deepEqual(pr, { prs: [{ number: 242, url: 'https://github.com/o/r/pull/242', existed: true, dirty: false }], failed: [] });
  assert.deepEqual(workers.get(worker.id)?.pr, { number: 242, url: 'https://github.com/o/r/pull/242' });
  const home = await workers.kill(worker.id, 'all');
  void (assert.equal(home.error, undefined), assert.equal(home.note, `Deleted ${worker.name}'s worktree and branch fix-x`), assert.equal(git(f.root, 'branch', '--list', 'fix-x', office), ''));
  void (assert.ok(!existsSync(cwd)), execFileSync('git', ['branch', 'release'], { cwd: f.root, env: { ...process.env, GIT_COMMITTER_DATE: '@1000000000 +0000' } }));
  const other = workers.spawn('desk-2', 'test', 'look at the release branch', true);
  assert.notEqual(typeof other, 'string');
  if (typeof other === 'string') return;
  git(path.join(f.root, other.worktree!.path), 'checkout', '-q', 'release');
  const left = await workers.kill(other.id, 'all');
  assert.equal(left.note, `Deleted ${other.name}'s worktree and branch ${other.worktree!.branch}`);
  assert.equal(git(f.root, 'branch', '--list', '--format=%(refname:short)', 'release', other.worktree!.branch), 'release');
  const lead = workers.spawn('desk-1', 'test');
  if (typeof lead === 'string') throw new Error(lead);
  assert.match((await workers.dismissTeam(lead.id, true, false)).error!, /main checkout/);
  const named = workers.spawn('desk-2', 'test', 'inspect', true, 'agent', undefined, undefined, [], lead.id, undefined, 'main', 'feat/structured-task');
  if (typeof named === 'string') throw new Error(named);
  void (assert.equal(named.worktree!.branch, 'feat/structured-task'), (named.status = 'working'));
  const namedCwd = path.join(f.root, named.worktree!.path);
  void (writeFileSync(path.join(namedCwd, 'a.txt'), 'uncommitted'), assert.match((await workers.dismissTeam(named.id, true, true)).error!, /dirty/), assert.ok(workers.get(named.id), 'dirty preflight does not dismiss'));
  writeFileSync(path.join(namedCwd, 'a.txt'), 'a');
  git(namedCwd, 'switch', '-q', '--detach');
  assert.ok((await workers.dismissTeam(named.id, true, true)).error);
  assert.ok(workers.get(named.id), 'a detached checkout stays seated when pruning is refused');
  git(namedCwd, 'switch', '-q', named.worktree!.branch);
  const pointer = path.join(namedCwd, '.git');
  const savedPointer = readFileSync(pointer);
  writeFileSync(path.join(f.root, '.git', 'info', 'exclude'), '*\n');
  rmSync(pointer);
  writeFileSync(path.join(namedCwd, 'a.txt'), 'invisible to the parent');
  assert.equal(git(namedCwd, 'status', '--porcelain'), '');
  assert.ok((await workers.dismissTeam(named.id, true, true)).error);
  assert.ok(workers.get(named.id), 'a missing worktree pointer must not fall through to the clean parent');
  writeFileSync(pointer, savedPointer);
  writeFileSync(path.join(namedCwd, 'a.txt'), 'a');
  const removed = await workers.dismissTeam(named.id, true, true);
  void (assert.equal(removed.error, undefined),
  assert.equal(workers.get(named.id), undefined, 'a busy worker is sent home'),
  assert.equal(existsSync(namedCwd), false),
  assert.ok(git(f.root, 'branch', '--list', 'feat/structured-task'), 'keeps branch by default'));
  const kept = workers.spawn('desk-2', 'test', 'read', true);
  if (typeof kept === 'string') throw new Error(kept);
  void (assert.equal((await workers.dismissTeam(kept.id, false, true)).error, undefined), assert.equal(existsSync(path.join(f.root, kept.worktree!.path)), true), assert.equal(workers.get(kept.id), undefined));
  assert.equal((await workers.dismissTeam('unknown-worker', false, true)).error, 'Worker is no longer on this floor');
});
test("the office's branch keeps a worker's commits once it has moved on: the dialog warns, and sending it home never deletes them", async (t) => {
  const f = carryOnFixture(t);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }).trim();
  void (git(f.root, 'init', '-q', '-b', 'main'), writeFileSync(path.join(f.root, 'a.txt'), 'a'), git(f.root, 'add', 'a.txt'), git(f.root, 'commit', '-qm', 'init'));
  execFileSync('git', ['branch', 'release'], { cwd: f.root, env: { ...process.env, GIT_COMMITTER_DATE: '@1000000000 +0000' } });
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  const hire = (desk: string, ...checkout: string[]) => {
    const w = workers.spawn(desk, 'test', 'commit, then switch branches', true);
    if (typeof w === 'string') throw new Error(w);
    const cwd = path.join(f.root, w.worktree!.path);
    return writeFileSync(path.join(cwd, `${desk}.txt`), desk), git(cwd, 'add', `${desk}.txt`), git(cwd, 'commit', '-qm', `work at ${desk}`), git(cwd, 'checkout', '-q', ...checkout), { w, cwd, office: w.worktree!.branch };
  };
  const tip = (branch: string) => git(f.root, 'log', '-1', '--format=%s', branch);
  const a = hire('desk-1', 'release');
  void (assert.deepEqual(await workers.inspectWorktree(a.w.id), { exists: true, dirty: 0, ahead: 1, unpushed: 1 }), assert.equal(workers.get(a.w.id)?.worktree?.made, a.office));
  const sent = await workers.kill(a.w.id, 'all');
  void (assert.equal(sent.error, undefined), assert.equal(sent.note, `Deleted ${a.w.name}'s worktree and kept branch ${a.office} — it has 1 unpushed commit`), assert.ok(!existsSync(a.cwd)));
  void (assert.equal(tip(a.office), 'work at desk-1'), assert.equal(tip('release'), 'init'));
  const b = hire('desk-2', 'release');
  void (assert.equal((await workers.kill(b.w.id)).note, `Kept ${b.w.name}'s worktree and branch release — it has 1 unpushed commit`), assert.ok(existsSync(b.cwd)), assert.equal(tip(b.office), 'work at desk-2'));
  const c = hire('desk-3', '-b', 'fix-z', 'main');
  const own = await workers.kill(c.w.id, 'all');
  void (assert.equal(own.note, `Deleted ${c.w.name}'s worktree and branch fix-z, and kept branch ${c.office} — it has 1 unpushed commit`), assert.equal(git(f.root, 'branch', '--list', 'fix-z'), ''));
  assert.equal(tip(c.office), 'work at desk-3');
});
test('commits on a detached HEAD count as work: sending the worker home keeps them unless asked to delete', async (t) => {
  const f = carryOnFixture(t);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = (cwd: string, file: string) => {
    void (writeFileSync(path.join(cwd, file), file), git(cwd, 'add', file));
    let parent = '';
    try {
      parent = git(cwd, 'rev-parse', '--verify', '--quiet', 'HEAD');
    } catch {
      // the repository's first commit
    }
    const object = [
      `tree ${git(cwd, 'write-tree')}`,
      ...(parent ? [`parent ${parent}`] : []),
      'author Fixture <fixture@example.invalid> 1000000000 +0000',
      'committer Fixture <fixture@example.invalid> 1000000000 +0000',
      '',
      `add ${file}`,
      '',
    ].join('\n');
    const oid = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd, input: object, encoding: 'utf8' }).trim();
    return git(cwd, 'update-ref', 'HEAD', oid), oid;
  };
  void (git(f.root, 'init', '-q', '-b', 'main'), commit(f.root, 'a.txt'));
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  const hire = (desk: string) => {
    const w = workers.spawn(desk, 'test', 'work on a detached HEAD', true);
    if (typeof w === 'string') throw new Error(w);
    const cwd = path.join(f.root, w.worktree!.path);
    return git(cwd, 'checkout', '-q', '--detach'), { w, cwd, office: w.worktree!.branch };
  };
  const a = hire('desk-1');
  const sha = commit(a.cwd, 'detached.txt');
  assert.deepEqual(await workers.inspectWorktree(a.w.id), { exists: true, dirty: 0, ahead: 1, unpushed: 1 });
  void (assert.equal((await workers.kill(a.w.id)).note, `Kept ${a.w.name}'s worktree and branch ${a.office} — it has 1 unpushed commit`), assert.ok(existsSync(a.cwd)), assert.equal(git(a.cwd, 'rev-parse', 'HEAD'), sha));
  const b = hire('desk-2');
  assert.deepEqual(await workers.inspectWorktree(b.w.id), { exists: true, dirty: 0, ahead: 0, unpushed: 0 });
  void (assert.equal((await workers.kill(b.w.id)).note, `Deleted ${b.w.name}'s worktree and branch ${b.office}`), assert.ok(!existsSync(b.cwd)));
  const c = hire('desk-3');
  void (commit(c.cwd, 'asked.txt'), assert.equal((await workers.inspectWorktree(c.w.id))?.unpushed, 1), assert.equal((await workers.kill(c.w.id, 'all')).note, `Deleted ${c.w.name}'s worktree and branch ${c.office}`));
  assert.ok(!existsSync(c.cwd));
});
test("a worker that renames the office's branch goes home with it; one that deletes it leaves the branch it's on", async (t) => {
  const f = carryOnFixture(t);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }).trim();
  void (git(f.root, 'init', '-q', '-b', 'main'), writeFileSync(path.join(f.root, 'a.txt'), 'a'), git(f.root, 'add', 'a.txt'), git(f.root, 'commit', '-qm', 'init'));
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  const hire = (desk: string) => {
    const w = workers.spawn(desk, 'test', 'fix x and name the branch after it', true);
    if (typeof w === 'string') throw new Error(w);
    return { w, cwd: path.join(f.root, w.worktree!.path), office: w.worktree!.branch };
  };
  const a = hire('desk-1');
  const token = (
    await waitFor(
      () => launchesOf(f),
      (x) => x.length > 0,
    )
  )[0].env.hookToken!;
  const hook = (event: string, extra: Record<string, unknown> = {}) => assert.equal(workers.hookReply(a.w.id, token, event, { session_id: 'renamed', hook_event_name: event, ...extra }) !== undefined, true);
  void (hook('SessionStart', { source: 'startup' }), hook('UserPromptSubmit', { prompt: 'fix x and name the branch after it' }), writeFileSync(path.join(a.cwd, 'x.txt'), 'x'), git(a.cwd, 'add', 'x.txt'));
  void (git(a.cwd, 'commit', '-qm', 'fix x'), git(a.cwd, 'branch', '-m', 'fix-x'), hook('Stop', {}), await settleIdle(workers, a.w.id));
  const info = await waitFor(
    () => workers.get(a.w.id)!,
    (w) => w.worktree?.branch === 'fix-x',
  );
  assert.equal(info.worktree!.made, undefined);
  const sent = await workers.kill(a.w.id, 'all');
  void (assert.equal(sent.error, undefined), assert.equal(sent.note, `Deleted ${a.w.name}'s worktree and branch fix-x`), assert.equal(git(f.root, 'branch', '--list', 'fix-x', a.office), ''));
  assert.ok(!existsSync(a.cwd));
  const b = hire('desk-2');
  void (git(b.cwd, 'branch', '-m', 'fix-y'), assert.deepEqual(await workers.kill(b.w.id), { note: `Deleted ${b.w.name}'s worktree and branch fix-y` }));
  assert.equal(git(f.root, 'branch', '--list', 'fix-y', b.office), '');
  const c = hire('desk-3');
  void (git(c.cwd, 'checkout', '-qb', 'fix-w'), git(c.cwd, 'branch', '-D', c.office), assert.deepEqual(await workers.kill(c.w.id, 'all'), { note: `Deleted ${c.w.name}'s worktree and kept branch fix-w` }));
  void (assert.equal(git(f.root, 'branch', '--list', '--format=%(refname:short)', 'fix-w', c.office), 'fix-w'), assert.ok(!existsSync(c.cwd)));
});
test("only a branch the worker made is its own to delete, and the office's stays when it has commits that one doesn't", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-made-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  void (git('init', '-q', '-b', 'main'), writeFileSync(path.join(dir, 'a.txt'), 'a'), git('add', 'a.txt'), git('commit', '-qm', 'init'));
  execFileSync('git', ['branch', 'release'], { cwd: dir, env: { ...process.env, GIT_COMMITTER_DATE: '@1000000000 +0000' } });
  const trees = new Worktrees(dir);
  const made = trees.create('mochi-1234');
  assert.notEqual(typeof made, 'string');
  if (typeof made === 'string') return;
  const cwd = path.join(dir, made.path);
  const gitIn = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }).trim();
  void (writeFileSync(path.join(cwd, 'o.txt'), 'o'), gitIn('add', 'o.txt'), gitIn('commit', '-qm', 'on the office branch'), gitIn('checkout', '-qb', 'fix-y', 'main'), assert.equal(await trees.branchOf(made), 'fix-y'));
  void (assert.equal(await trees.madeSince('fix-y', made.branch), true), assert.equal(await trees.madeSince('release', made.branch), false), assert.equal(await trees.madeSince('main', made.branch), false));
  void (assert.equal((await trees.sendHome({ ...made, branch: 'fix-y', made: made.branch }, 'all')).error, undefined), assert.equal(git('branch', '--list', 'fix-y'), ''));
  assert.equal(git('branch', '--list', made.branch).replace(/^\*?\s+/, ''), made.branch);
});
test('a worker whose worktree was deleted outside the office waits, marked lost, instead of failing to start; rebuilding puts it back and it carries on', async (t) => {
  const f = carryOnFixture(t);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }).trim();
  void (git(f.root, 'init', '-q', '-b', 'main'), writeFileSync(path.join(f.root, 'a.txt'), 'a'), git(f.root, 'add', 'a.txt'), git(f.root, 'commit', '-qm', 'init'));
  const officeWith = (updates: WorkerInfo[], toasts: string[]) => managed(f, f.root, f.data, f.droid, ['--from-test'], { url: 'http://127.0.0.1:1', token: '' }, { ...events(updates), toast: (text) => toasts.push(text) });
  const before = officeWith([], []);
  const hire = async (deskId: string, session: string) => {
    const n = launchesOf(f).length;
    const w = before.spawn(deskId, 'test', `task for ${session}`, true);
    assert.notEqual(typeof w, 'string');
    if (typeof w === 'string') throw new Error(w);
    const token = (
      await waitFor(
        () => launchesOf(f),
        (x) => x.length > n,
      )
    ).at(-1)!.env.hookToken!;
    return assert.equal(before.hookReply(w.id, token, 'SessionStart', { session_id: session, hook_event_name: 'SessionStart' }) !== undefined, true), w;
  };
  const kept = await hire('desk-1', 'kept-branch');
  const gone = await hire('desk-2', 'gone-branch');
  const keptDir = path.join(f.root, kept.worktree!.path);
  void (writeFileSync(path.join(keptDir, 'work.txt'), 'work'), git(keptDir, 'add', 'work.txt'), git(keptDir, 'commit', '-qm', 'work'), before.shutdown(true), await new Promise((resolve) => setTimeout(resolve, 200)));
  void (rmSync(keptDir, { recursive: true, force: true }), rmSync(path.join(f.root, gone.worktree!.path), { recursive: true, force: true }), git(f.root, 'worktree', 'prune'));
  git(f.root, 'branch', '-D', gone.worktree!.branch);
  const updates: WorkerInfo[] = [];
  const toasts: string[] = [];
  const after = officeWith(updates, toasts);
  t.after(() => after.shutdown());
  const launched = launchesOf(f).length;
  void (await after.start(), await new Promise((resolve) => setTimeout(resolve, 200)), assert.equal(launchesOf(f).length, launched), assert.deepEqual(toasts, []));
  void (assert.deepEqual(after.get(kept.id)?.lost, { branch: 'here' }), assert.deepEqual(after.get(gone.id)?.lost, { branch: 'gone' }), assert.equal(after.get(kept.id)?.status, 'offline'));
  void (assert.match(after.resume(kept.id) ?? '', /worktree .* was deleted outside droid-office/), assert.equal(launchesOf(f).length, launched));
  writeFileSync(path.join(f.data, 'worktree-setup.json'), JSON.stringify({ setup: 'echo ready > rebuilt.txt', copy: [] }));
  void (assert.deepEqual(await after.rebuild(kept.id), { rebuilt: true, note: undefined }), assert.equal(git(keptDir, 'rev-parse', '--abbrev-ref', 'HEAD'), kept.worktree!.branch));
  void (assert.ok(existsSync(path.join(keptDir, 'work.txt'))), assert.equal(after.get(kept.id)?.lost, undefined));
  const resumed = await waitFor(
    () => launchesOf(f).slice(launched),
    (x) => x.length > 0,
  );
  assert.ok(resumed[0].args.includes('--resume') && resumed[0].args.includes('kept-branch'));
  assert.equal(readFileSync(path.join(keptDir, 'rebuilt.txt'), 'utf8').trim(), 'ready');
  const again = await after.rebuild(gone.id);
  void (assert.equal(again.rebuilt, true), assert.match(again.note ?? '', /was deleted too/), assert.equal(git(path.join(f.root, gone.worktree!.path), 'rev-parse', 'HEAD'), gone.worktree!.base));
  void (assert.equal(after.get(gone.id)?.lost, undefined), assert.deepEqual(toasts, []));
  await waitFor(
    () => launchesOf(f).slice(launched),
    (x) => x.length === 2,
  );
  assert.equal((await after.kill(gone.id, 'all')).error, undefined);
  assert.equal(git(f.root, 'branch', '--list', gone.worktree!.branch), '');
});
test('a share link guest streams a terminal or thread without opening or acknowledging it for the owner', async (t) => {
  const f = carryOnFixture(t);
  const updates: WorkerInfo[] = [];
  const workers = manager(f, updates);
  t.after(() => workers.shutdown());
  const done = await hireInState(f, workers, 'desk-1', 'finished-session', 'done');
  const before = updates.length;
  void (assert.ok(workers.attach(done.id, 'guest', false), 'the guest still gets the terminal'), assert.equal(workers.open(done.id, 'guest-thread', false), true));
  void (assert.deepEqual([workers.get(done.id)?.open, workers.get(done.id)?.acked], [false, false], 'still unseen'), assert.equal(updates.length, before, 'nothing about the worker changed'));
  void (workers.attach(done.id, 'owner'), assert.deepEqual([workers.get(done.id)?.open, workers.get(done.id)?.acked], [true, true]));
  const n = updates.length;
  void (workers.detach(done.id, 'guest'), workers.detach(done.id, 'guest-thread'), assert.equal(workers.get(done.id)?.open, true), assert.equal(updates.length, n), workers.detach(done.id, 'owner'));
  assert.equal(workers.get(done.id)?.open, false);
});
test('a worker restored from before subscriptions keeps its names, maps its last input time, and starts unopened', async (t) => {
  const f = carryOnFixture(t);
  writeFileSync(
    path.join(f.data, 'workers.json'),
    JSON.stringify([
      { id: 'legacy-1', kind: 'agent', deskId: 'desk-1', name: 'Legacy', color: '#fff', createdBy: 'Old Teammate', createdAt: 1000, viewers: ['Old Teammate'], viewerIds: ['ghost-connection'], lastInput: { by: 'Old Teammate', at: 4242 } },
      { id: 'legacy-2', kind: 'agent', deskId: 'desk-2', name: 'Legacy Two', color: '#fff', createdBy: 'Old Teammate', createdAt: 1000, lastInput: { by: 'Old Teammate' } },
    ]),
  );
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  const info = workers.get('legacy-1');
  void (assert.ok(info), assert.equal(info.createdBy, 'Old Teammate'), assert.equal(info.lastInputAt, 4242), assert.equal(info.open, false), assert.equal(workers.get('legacy-2')?.lastInputAt, undefined));
  void (assert.deepEqual([...(workers as unknown as { subscribers: Map<string, Set<string>> }).subscribers.keys()], []), workers.detachAll('ghost-connection'), assert.equal(workers.get('legacy-1')?.open, false));
  void (assert.ok(workers.attach('legacy-1', 'conn-a')), assert.equal(workers.get('legacy-1')?.open, true), workers.detachAll('conn-a'), assert.equal(workers.get('legacy-1')?.open, false));
  void (assert.equal(workers.resume('legacy-1'), undefined),
  await waitFor(
    () => launchesOf(f),
    (x) => x.length > 0,
  ));
});
test('a subagent sits down told who hired it and where it works; its lead goes on record with no office command on disk', async (t) => {
  const f = carryOnFixture(t);
  const bin = path.join(f.data, 'bin', 'team');
  void (mkdirSync(bin, { recursive: true }), writeFileSync(path.join(bin, 'office-workers'), '#!/bin/sh\n'));
  const workers = manager(f, [], []);
  t.after(() => workers.shutdown());
  const launches = (id: string) => launchesOf(f).filter((r) => r.env.workerId === id);
  assert.equal(existsSync(bin), false, 'the commands from before the Office MCP are deleted');
  const lead = workers.spawn('desk-1', 'Ada', 'Ship the login fix');
  assert.ok(typeof lead === 'object');
  if (typeof lead !== 'object') return;
  void (assert.equal(lead.lead, undefined), assert.match(workers.spawn('desk-3', lead.name, 'x', false, 'agent', undefined, undefined, [], 'nobody') as string, /lead has left/));
  assert.match(workers.spawn('desk-3', lead.name, 'x', false, 'shell', undefined, undefined, [], lead.id) as string, /an agent at a desk/);
  assert.match(workers.spawn('station-lead', lead.name, 'x', false, 'agent', undefined, undefined, [], lead.id) as string, /Unknown desk/);

  const context = '## Siblings at hire time\nByte: working, branch office/api.';
  workers.subagentContext = () => context;
  const sub = workers.spawn('desk-3', lead.name, 'Fix the redirect', false, 'agent', undefined, undefined, [], lead.id);
  assert.ok(typeof sub === 'object');
  if (typeof sub !== 'object') return;
  void (assert.equal(sub.lead, lead.id), assert.equal(sub.prompt, 'Fix the redirect', 'its card shows the task alone'));
  assert.match(workers.spawn('desk-4', sub.name, 'x', false, 'agent', undefined, undefined, [], sub.id) as string, /can't hire subagents of its own/);
  const [leadLaunch] = await waitFor(
    () => launches(lead.id),
    (l) => l.length === 1,
  );
  const [subLaunch] = await waitFor(
    () => launches(sub.id),
    (l) => l.length === 1,
  );
  assert.equal(await startedWith(f, workers, leadLaunch, 'lead-session'), 'Ship the login fix', 'a worker nobody hired is told nothing extra');
  const brief = (await startedWith(f, workers, subLaunch, 'sub-session')) ?? '';
  void (assert.match(brief, new RegExp(`^Droid Office role: ${sub.name}, subagent of ${lead.name} \\(a worker, not the owner\\)`)), assert.match(brief, /Your session starts in the project's main checkout/));
  assert.ok(brief.endsWith(`## Task from ${lead.name}\n\`\`\`text\nFix the redirect\n\`\`\`\n\n${context}`));
  assert.equal(workers.get(sub.id)?.prompt, 'Fix the redirect');
  const submit = (prompt: string) => workers.hookReply(sub.id, subLaunch.env.hookToken!, 'UserPromptSubmit', { session_id: 'sub-session', hook_event_name: 'UserPromptSubmit', prompt });
  submit(brief);
  assert.equal(workers.get(sub.id)?.activity, 'Fix the redirect', 'the roster shows the assignment, not Office instructions');
  submit('Fix the redirect and run the tests');
  assert.equal(workers.get(sub.id)?.activity, 'Fix the redirect and run the tests');
  for (const r of [leadLaunch, subLaunch]) assert.equal((r.env.path ?? '').split(path.delimiter).includes(bin), false, 'no office command folder is on the agent PATH');
  assert.equal((leadLaunch.env.path ?? '').split(path.delimiter).includes(path.join(f.data, 'bin')), false, 'nothing else is put in the data directory’s bin');
  void (await waitFor(
    () => workers.tail(sub.id, 20),
    (s) => !!s?.includes('Fix the redirect'),
  ),
  assert.equal(workers.tail('nobody', 20), undefined));
  void (workers.setTask(sub.id, { name: `  ${'Fix login '.repeat(10)}`, summary: 'Fix the redirect' }), assert.equal(workers.get(sub.id)?.task?.name.length, 60), workers.shutdown(true));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const saved = JSON.parse(readFileSync(path.join(f.data, 'workers.json'), 'utf8')) as WorkerInfo[];
  assert.equal(saved.find((w) => w.id === sub.id)?.lead, lead.id);
  writeFileSync(path.join(f.data, 'workers.json'), JSON.stringify([...saved, { ...saved.find((w) => w.id === sub.id), id: 'orphan', deskId: 'desk-6', name: 'Orphan', lead: 'gone' }]));
  const after = manager(f, [], []);
  void (t.after(() => after.shutdown()), assert.equal(after.get(sub.id)?.lead, lead.id), assert.equal(after.get('orphan')?.lead, undefined), assert.equal(after.get(sub.id)?.task?.name.length, 60));
  void (await after.kill(lead.id), assert.equal(after.get(sub.id)?.lead, undefined));
});
test('custom subagent briefs keep the lead task exactly once, with or without a text placeholder', async (t) => {
  const f = carryOnFixture(t);
  let custom = 'Office instructions for {{name}}. Task from {{lead}}:';
  const source: PromptSource = { text: (id) => (id === 'subagent.brief' ? custom : PROMPTS[id].text), agent: () => undefined };
  const workers = managed(f, f.root, f.data, f.droid, [], { url: 'http://127.0.0.1:1', token: '' }, events([]), undefined, undefined, source);
  t.after(() => workers.shutdown());
  const lead = workers.spawn('desk-1', 'test', 'Lead task');
  if (typeof lead === 'string') return assert.fail(lead);
  for (const [desk, template] of [
    ['desk-2', custom],
    ['desk-3', 'Task from {{lead}}:\n{{ text }}\nOffice instructions: report back.'],
  ]) {
    custom = template;
    const sub = workers.spawn(desk, lead.name, 'Use {{lead}} literally', false, 'agent', undefined, undefined, [], lead.id);
    if (typeof sub === 'string') return assert.fail(sub);
    const launch = (
      await waitFor(
        () => launchesOf(f),
        (ls) => ls.some((l) => l.env.workerId === sub.id),
      )
    ).find((l) => l.env.workerId === sub.id)!;
    const text = await startedWith(f, workers, launch, `custom-${desk}`);
    assert.equal(text?.split('Use {{lead}} literally').length, 2, 'task is included once without expanding its placeholders');
    assert.equal(text, desk === 'desk-2' ? `Office instructions for ${sub.name}. Task from ${lead.name}:\n\nUse {{lead}} literally` : `Task from ${lead.name}:\nUse {{lead}} literally\nOffice instructions: report back.`);
  }
});
test('team markings form with the first hire, survive restarts and the lead leaving, and never restore a lead', async (t) => {
  const f = carryOnFixture(t);
  const workers = manager(f, [], []);
  t.after(() => workers.shutdown());
  const hire = (desk: string, lead?: string) => {
    const w = workers.spawn(desk, 'Ada', 'work', false, 'agent', undefined, undefined, [], lead);
    return assert.ok(typeof w === 'object', String(w)), w as WorkerInfo;
  };
  const ada = hire('desk-1');
  const bo = hire('desk-5');
  assert.equal(ada.team, undefined, 'a worker who never hired wears nothing');
  const one = hire('desk-2', ada.id);
  const lead = workers.get(ada.id)!.team!;
  void (assert.deepEqual({ id: lead.id, role: lead.role, leadName: lead.leadName }, { id: ada.id, role: 'lead', leadName: ada.name }), assert.deepEqual(one.team, { ...lead, role: 'member' }));
  const two = hire('desk-3', ada.id);
  void (assert.deepEqual(two.team, one.team, 'a later subagent joins the same team'), assert.equal(workers.get(ada.id)!.team, lead, "the lead's markings don't change as the team grows"));
  const other = hire('desk-6', bo.id);
  const boTeam = workers.get(bo.id)!.team!;
  void (assert.notEqual(boTeam.accent, lead.accent), assert.notEqual(boTeam.emblem, lead.emblem), assert.equal(other.team?.id, bo.id), workers.shutdown(true), await new Promise((resolve) => setTimeout(resolve, 200)));
  const saved = JSON.parse(readFileSync(path.join(f.data, 'workers.json'), 'utf8')) as WorkerInfo[];
  assert.deepEqual(saved.find((w) => w.id === one.id)?.team, one.team);
  const after = manager(f, [], []);
  t.after(() => after.shutdown());
  for (const w of [ada, one, two, bo, other]) assert.deepEqual(after.get(w.id)?.team, (w.id === ada.id ? lead : w.id === bo.id ? boTeam : workers.get(w.id)?.team) ?? w.team);
  void (await after.kill(ada.id), assert.equal(after.get(one.id)?.lead, undefined), assert.deepEqual(after.get(one.id)?.team, one.team));
  const mine = after.spawn('desk-4', 'x', 'piece', false, 'agent', undefined, undefined, [], one.id) as WorkerInfo;
  const own = after.get(one.id)!.team!;
  void (assert.equal(own.role, 'lead'), assert.equal(own.id, one.id), assert.notEqual(`${own.accent}|${own.emblem}`, `${lead.accent}|${lead.emblem}`, 'its old team is still worn by its old teammate'));
  void (assert.notEqual(`${own.accent}|${own.emblem}`, `${boTeam.accent}|${boTeam.emblem}`), assert.deepEqual(mine.team, { ...own, role: 'member' }));
  assert.deepEqual(after.get(two.id)?.team, one.team, 'the teammate left behind keeps the old markings');
  const currentState = readFileSync(path.join(f.data, 'workers.json'), 'utf8');
  void (workers.shutdown(true), assert.equal(readFileSync(path.join(f.data, 'workers.json'), 'utf8'), currentState, 'shutting down the old manager again cannot replace its successor’s state'), after.shutdown(true));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const old = (JSON.parse(readFileSync(path.join(f.data, 'workers.json'), 'utf8')) as WorkerInfo[]).map(({ team: _, ...w }) => w);
  assert.equal(
    old.some((w) => w.id === ada.id),
    false,
    'the departed lead stays removed on disk',
  );
  assert.equal(old.find((w) => w.id === one.id)?.lead, undefined, 'the new lead no longer reports to the departed lead');
  void (assert.equal(old.find((w) => w.id === mine.id)?.lead, one.id, 'the new team survives shutdown'), writeFileSync(path.join(f.data, 'workers.json'), JSON.stringify(old)));
  const migrated = manager(f, [], []);
  void (t.after(() => migrated.shutdown()), assert.equal(migrated.get(one.id)?.team?.role, 'lead'), assert.deepEqual(migrated.get(mine.id)?.team, { ...migrated.get(one.id)!.team!, role: 'member' }));
  void (assert.equal(migrated.get(bo.id)?.team?.role, 'lead'), assert.equal(migrated.get(two.id)?.team, undefined, 'no history is invented for a subagent whose lead had already gone'));
  assert.equal(migrated.get(two.id)?.lead, undefined);
});
const typed = (records: Invocation[]) => records.map((r) => r.stdin ?? '').join('');
const PICTURE = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pixels')]);
test('pictures staged for a prompt are listed, numbered, after a new worker’s first prompt and after later ones', async (t) => {
  const f = fixture();
  const updates: WorkerInfo[] = [];
  isolateAgentEnvironment(f, t);
  const previousLog = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    if (previousLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previousLog;
    f.close();
  }));
  const workers = manager(f, updates);
  t.after(() => workers.shutdown());
  const launches = () => f.read().filter((r) => r.kind === 'droid' && r.args.includes('--settings') && r.stdin === undefined);
  assert.equal(workers.stageImage('notes.png', Buffer.from('not a picture')), undefined);
  const [a, b] = [workers.stageImage('first.png', PICTURE)!, workers.stageImage('second.png', PICTURE)!];
  assert.ok(a && b);
  const hired = workers.spawn('desk-2', 'test', 'What is wrong here?', false, 'agent', undefined, undefined, [], undefined, [a, b]);
  assert.equal(typeof hired, 'object');
  if (typeof hired === 'string') return;
  assert.equal(hired.prompt, 'What is wrong here?');
  const drops = path.join(f.data, 'drops', hired.id);
  const [first] = await waitFor(launches, (l) => l.length === 1);
  const given = (await startedWith(f, workers, first, 'pictures-session')) ?? '';
  assert.match(given, new RegExp(`^What is wrong here\\?\\n\\nImage 1: ${drops.replace(/[\\/^$.*+?()[\]{}|]/g, '\\$&')}[\\\\/][0-9a-f]{8}-first\\.png\\nImage 2: .*[0-9a-f]{8}-second\\.png$`));
  assert.deepEqual(readFileSync(given.match(/Image 1: (.*)/)![1]), PICTURE);
  const c = workers.stageImage('third.png', PICTURE)!;
  void (assert.equal(workers.prompt(hired.id, 'And this one?', [c]), undefined),
  await waitFor(
    () => f.read(),
    (records) => typed(records).includes('And this one?\n\nImage 1: '),
  ));
  const d = workers.stageImage('fourth.png', PICTURE)!;
  void (assert.equal(workers.prompt(hired.id, '  ', [d]), undefined), assert.equal(workers.get(hired.id)?.activity, 'See the attached images'));
  void (await waitFor(
    () => f.read(),
    (records) => typed(records).includes('\x1b[200~Image 1: '),
  ),
  assert.equal(workers.prompt(hired.id, '  ', []), 'Empty prompt'));
  void (assert.equal(workers.prompt(hired.id, '  ', ['ffffffffffffffff']), 'Empty prompt'), workers.unstage([a, b, c, d]), assert.deepEqual(workers.stageImage('x.png', PICTURE)?.length, 16));
  void (await workers.kill(hired.id), assert.ok(!existsSync(drops)));
});
test('a picture-only first prompt hires a worker with the list as its prompt', async (t) => {
  const f = fixture();
  const updates: WorkerInfo[] = [];
  isolateAgentEnvironment(f, t);
  const previousLog = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    if (previousLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previousLog;
    f.close();
  }));
  const workers = manager(f, updates);
  t.after(() => workers.shutdown());
  const a = workers.stageImage('shot.png', PICTURE)!;
  const info = workers.spawn('desk-1', 'Ada', '', false, 'agent', undefined, undefined, [], undefined, [a]);
  if (typeof info === 'string') return assert.fail(info);
  const hired = { info };
  assert.equal(typeof hired, 'object');
  if (typeof hired === 'string') return;
  assert.equal(hired.info.prompt, 'See the attached images');
  const [first] = await waitFor(
    () => f.read().filter((r) => r.kind === 'droid' && r.args.includes('--settings') && r.stdin === undefined),
    (l) => l.length === 1,
  );
  assert.match((await startedWith(f, workers, first, 'shot-session')) ?? '', /^Image 1: .*[0-9a-f]{8}-shot\.png$/);
});
test('fresh workers start from the latest main, the checkout moved only when nobody is in its way; subagents start where their lead is', async (t) => {
  const f = carryOnFixture(t);
  const forge = mkdtempSync(path.join(tmpdir(), 'office-fresh-forge-'));
  t.after(() => rmSync(forge, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const origin = path.join(forge, 'origin.git');
  void (git(forge, 'init', '-q', '--bare', '-b', 'main', origin), git(f.root, 'init', '-q', '-b', 'main'), writeFileSync(path.join(f.root, 'a.txt'), 'a'), git(f.root, 'add', 'a.txt'));
  void (git(f.root, 'commit', '-qm', 'init'), git(f.root, 'remote', 'add', 'origin', origin), git(f.root, 'push', '-q', '-u', 'origin', 'main'));
  const github = path.join(forge, 'github');
  git(forge, 'clone', '-q', origin, github);
  const merge = (file: string) => {
    void (git(github, 'pull', '-q', '--ff-only'), writeFileSync(path.join(github, file), file), git(github, 'add', '.'), git(github, 'commit', '-qm', file), git(github, 'push', '-q', 'origin', 'main'));
    return git(github, 'rev-parse', 'HEAD');
  };
  git(f.root, 'checkout', '-q', '-b', 'feature');
  const merged = merge('fix.txt');
  const toasts: string[] = [];
  const moved: string[] = [];
  const workers = managed(f, f.root, f.data, f.droid, ['--from-test'], { url: 'http://127.0.0.1:1', token: '' }, { ...events([]), toast: (text) => toasts.push(text), checkout: (b) => moved.push(b) });
  void (t.after(() => workers.shutdown()), assert.equal(workers.fetchBase(true), undefined), (workers.freshMain = () => true), await workers.fetchBase(true));
  const lead = workers.spawn('desk-1', 'test', 'lead the team', true);
  if (typeof lead === 'string') throw new Error(lead);
  void (assert.equal(lead.worktree?.base, merged), assert.equal(lead.worktree?.from, 'main'), assert.equal(git(f.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature'));
  const direct = workers.spawn('desk-2', 'test', 'look around');
  if (typeof direct === 'string') throw new Error(direct);
  void (assert.equal(git(f.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main'), assert.equal(git(f.root, 'rev-parse', 'HEAD'), merged), assert.deepEqual(moved, ['main']));
  assert.ok(toasts.includes(`🌿 Switched the checkout from feature to main for ${direct.name}`), toasts.join('\n'));
  void (await waitFor(
    () => launchesOf(f).filter((l) => l.env.workerId === direct.id),
    (x) => x.length > 0,
  ),
  git(f.root, 'checkout', '-q', 'feature'));
  const second = workers.spawn('desk-3', 'test', 'and another');
  if (typeof second === 'string') throw new Error(second);
  assert.equal(git(f.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature');
  assert.ok(toasts.includes(`🌿 ${second.name} starts on feature as it is, not the latest main: ${direct.name} is working in it`), toasts.join('\n'));
  const leadDir = path.join(f.root, lead.worktree!.path);
  void (writeFileSync(path.join(leadDir, 'plan.txt'), 'plan'), git(leadDir, 'add', 'plan.txt'), git(leadDir, 'commit', '-qm', 'plan'));
  const leadHead = git(leadDir, 'rev-parse', 'HEAD');
  void (merge('later.txt'), await new Worktrees(f.root).fetch('main'));
  const sub = workers.spawn('desk-4', 'test', 'a piece of it', true, 'agent', undefined, undefined, [], lead.id);
  if (typeof sub === 'string') throw new Error(sub);
  void (assert.equal(sub.worktree?.base, leadHead), assert.equal(sub.worktree?.from, lead.worktree?.branch));
  const picked = workers.spawn('desk-5', 'test', 'another piece', true, 'agent', undefined, undefined, [], lead.id, undefined, 'feature');
  if (typeof picked === 'string') throw new Error(picked);
  void (assert.equal(picked.worktree?.base, git(f.root, 'rev-parse', 'feature')), assert.equal(picked.worktree?.from, 'feature'));
  assert.match(String(workers.spawn('desk-6', 'test', 'x', true, 'agent', undefined, undefined, [], lead.id, undefined, 'nope')), /no branch, tag or commit called nope/);
  assert.match(String(workers.spawn('desk-6', 'test', 'x', false, 'agent', undefined, undefined, [], lead.id, undefined, 'feature')), /Only a subagent in its own worktree/);
  const quiet = workers.spawn('desk-6', 'test', 'read only', false, 'agent', undefined, undefined, [], lead.id);
  if (typeof quiet === 'string') throw new Error(quiet);
  void (assert.equal(git(f.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature'), (workers.freshMain = () => false));
  const remoteHead = merge('remote-only.txt');
  void (git(github, 'push', '-q', 'origin', 'main:remote-start'), assert.equal(await workers.fetchStart('missing-lead', 'origin/main'), undefined), assert.equal(workers.fetchStart(lead.id, 'HEAD'), undefined));
  await workers.fetchStart(lead.id, 'origin/remote-start');
  const remote = workers.spawn('desk-7', 'test', 'start from the remote', true, 'agent', undefined, undefined, [], lead.id, undefined, 'origin/remote-start');
  if (typeof remote === 'string') throw new Error(remote);
  void (assert.equal(remote.worktree?.base, remoteHead), assert.equal(remote.worktree?.from, 'remote-start'), assert.equal(git(f.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature'));
  void (git(f.root, 'branch', 'release/next', 'origin/main'), assert.match((await workers.selectBranch('release/next')) ?? '', /working in it/), assert.equal(workers.selectedBranch, undefined));
  for (const w of [direct, second, quiet]) await workers.kill(w.id);
  void (writeFileSync(path.join(f.root, 'a.txt'), 'uncommitted'), assert.match((await workers.selectBranch('release/next')) ?? '', /uncommitted/), assert.equal(workers.selectedBranch, undefined));
  writeFileSync(path.join(f.root, 'a.txt'), 'a');
  const switching = workers.selectBranch('release/next');
  const concurrent = workers.selectBranch('main');
  void (assert.match(String(workers.spawn('desk-8', 'test', 'wait')), /switch to finish/), assert.match((await concurrent) ?? '', /already in progress/), assert.equal(await switching, undefined));
  void (assert.equal(workers.baseBranch, 'release/next'), assert.equal(git(f.root, 'branch', '--show-current'), 'release/next'), assert.equal(new Worktrees(f.root).selectedBranch(), 'release/next'));
  const onFloor = workers.spawn('desk-8', 'test', 'from the selected branch', true);
  if (typeof onFloor === 'string') return assert.fail(onFloor);
  void (assert.equal(onFloor.worktree?.from, 'release/next'), git(f.root, 'switch', '-q', 'feature'));
  void ((workers.pullList = () => [{ state: 'MERGED', headRefName: 'feature', headRefOid: git(f.root, 'rev-parse', 'HEAD') }] as GhPull[]), await workers.settleCheckout());
  void (assert.equal(git(f.root, 'branch', '--show-current'), 'release/next'), assert.equal(await workers.selectBranch('missing'), 'Choose an existing local or origin branch'));
  void (assert.equal(await workers.selectBranch('--detach'), 'Choose an existing local or origin branch'), assert.equal(await workers.selectBranch(null), undefined), assert.equal(workers.selectedBranch, undefined));
  assert.equal(git(f.root, 'branch', '--show-current'), 'main');
});
test('the checkout goes back to main once its branch merged, and subagents of a lead on an old main start from the latest', async (t) => {
  const f = carryOnFixture(t);
  const forge = mkdtempSync(path.join(tmpdir(), 'office-settle-forge-'));
  t.after(() => rmSync(forge, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const origin = path.join(forge, 'origin.git');
  void (git(forge, 'init', '-q', '--bare', '-b', 'main', origin), git(f.root, 'init', '-q', '-b', 'main'), writeFileSync(path.join(f.root, 'a.txt'), 'a'), git(f.root, 'add', 'a.txt'));
  void (git(f.root, 'commit', '-qm', 'init'), git(f.root, 'remote', 'add', 'origin', origin), git(f.root, 'push', '-q', '-u', 'origin', 'main'));
  const github = path.join(forge, 'github');
  git(forge, 'clone', '-q', origin, github);
  const merge = (file: string) => {
    void (git(github, 'pull', '-q', '--ff-only'), writeFileSync(path.join(github, file), file), git(github, 'add', '.'), git(github, 'commit', '-qm', file), git(github, 'push', '-q', 'origin', 'main'));
    return git(github, 'rev-parse', 'HEAD');
  };
  const toasts: string[] = [];
  const workers = managed(f, f.root, f.data, f.droid, ['--from-test'], { url: 'http://127.0.0.1:1', token: '' }, { ...events([]), toast: (text) => toasts.push(text) });
  t.after(() => workers.shutdown());
  const branch = () => git(f.root, 'rev-parse', '--abbrev-ref', 'HEAD');
  void (git(f.root, 'checkout', '-q', '-b', 'feature'), writeFileSync(path.join(f.root, 'work.txt'), 'work'), git(f.root, 'add', 'work.txt'), git(f.root, 'commit', '-qm', 'work'));
  const head = git(f.root, 'rev-parse', 'HEAD');
  const merged = merge('squashed.txt');
  const pull = (state: string, oid = head) => ({ number: 7, state, headRefName: 'feature', headRefOid: oid }) as unknown as GhPull;
  let pulls: GhPull[] = [pull('OPEN')];
  workers.pullList = () => pulls;
  const first = workers.spawn('desk-1', 'test', 'merge it');
  if (typeof first === 'string') throw new Error(first);
  void (await waitFor(
    () => launchesOf(f).filter((l) => l.env.workerId === first.id),
    (x) => x.length > 0,
  ),
  (first.status = 'idle'),
  await workers.settleCheckout(),
  (workers.freshMain = () => true));
  void (await workers.settleCheckout(), assert.equal(branch(), 'feature'), (pulls = [pull('MERGED', merged)]), await workers.settleCheckout(), assert.equal(branch(), 'feature'), (pulls = [pull('MERGED')]));
  void (await workers.settleCheckout(), assert.equal(branch(), 'main'), assert.equal(git(f.root, 'rev-parse', 'HEAD'), merged));
  void (assert.ok(toasts.includes('🌿 Switched the checkout from feature to main: its pull request merged'), toasts.join('\n')), (workers.freshMain = () => false));
  const next = merge('later.txt');
  void (assert.notEqual(git(f.root, 'rev-parse', 'HEAD'), next), await new Worktrees(f.root).fetch('main'), assert.equal(workers.fetchStart(first.id), undefined));
  const sub = workers.spawn('desk-2', 'test', 'a piece of it', true, 'agent', undefined, undefined, [], first.id);
  if (typeof sub === 'string') throw new Error(sub);
  void (assert.equal(sub.worktree?.base, next), assert.equal(sub.worktree?.from, 'main'), assert.equal(git(f.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main'));
});
test('a log read ignores a trailing partial line', (t) => {
  const f = fixture();
  t.after(() => f.close());
  const done = { kind: 'droid', args: ['--settings'], env: {} };
  const torn = { kind: 'droid', args: [], env: {} };
  const tornLine = JSON.stringify(torn);
  void (writeFileSync(f.log, `${JSON.stringify(done)}\n${tornLine.slice(0, -1)}`), assert.deepEqual(f.read(), [done]), writeFileSync(f.log, `${JSON.stringify(done)}\n${tornLine}\n`));
  assert.deepEqual(f.read(), [done, torn]);
});
test('the hook command subscribes every event, says its version, and refuses Task both at provisioning and with a PreToolUse hook', async (t) => {
  const f = carryOnFixture(t);
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  let deny = true;
  workers.denyTask = () => deny;
  const provisioned: { denyTask?: boolean }[] = [];
  let seq = 0;
  workers.sessionProvisioner = {
    async provisionSession(options) {
      return provisioned.push({ denyTask: options.denyTask }), { sessionId: `prov-${++seq}`, settings: {}, session: {} };
    },
  };
  const settingsOf = async (deskId: string) => {
    const before = launchesOf(f).length;
    assert.notEqual(typeof workers.spawn(deskId, 'test', undefined), 'string');
    const launch = (
      await waitFor(
        () => launchesOf(f),
        (x) => x.length > before,
      )
    ).at(-1)!;
    return { args: launch.args, settings: JSON.parse(readFileSync(launch.args[launch.args.indexOf('--settings') + 1], 'utf8')) as { hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]> } };
  };
  const first = await settingsOf('desk-1');
  const events = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'SubagentStop', 'PreCompact'];
  assert.deepEqual(Object.keys(first.settings.hooks).sort(), [...events].sort(), 'only the events the office acts on');
  for (const event of events) {
    const office = first.settings.hooks[event]?.find((e) => !e.matcher);
    assert.match(office?.hooks[0].command ?? '', new RegExp(`event=${event}&v=${HOOK_VERSION}`), event);
  }
  const refusal = first.settings.hooks.PreToolUse.find((e) => e.matcher === 'Task');
  assert.ok(refusal, 'a PreToolUse Task deny hook');
  const decision = JSON.parse((await runHook(refusal.hooks[0].command, JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Task' }), {})).stdout);
  void (assert.equal(decision.hookSpecificOutput.hookEventName, 'PreToolUse'), assert.equal(decision.hookSpecificOutput.permissionDecision, 'deny'));
  void (assert.match(decision.hookSpecificOutput.permissionDecisionReason, /team_hire/), assert.deepEqual(first.args.slice(0, 3), ['resume', 'prov-1', '--settings']));
  void (assert.equal(provisioned[0].denyTask, true, 'denyTask defaults to true during provisioning'), (deny = false));
  const second = await settingsOf('desk-2');
  void (assert.equal(
    second.settings.hooks.PreToolUse.find((e) => e.matcher === 'Task'),
    undefined,
  ),
  assert.deepEqual(second.args.slice(0, 3), ['resume', 'prov-2', '--settings']));
  assert.equal(provisioned[1].denyTask, false, 'allowed in Settings, provisioning omits Task from disabledToolIds');
});
function runHook(command: string, body: string, env: Record<string, string>, args: string[] = []): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(args.length ? command : 'sh', args.length ? args : ['-c', command], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
    let stdout = '';
    void (child.stdout.setEncoding('utf8'), child.stdout.on('data', (c) => (stdout += c)), child.on('close', (code) => resolve({ code, stdout })), child.stdin.end(body));
  });
}
test('a hook prints what the office answers, and keeps what it cannot deliver in a capped spool', async (t) => {
  const f = carryOnFixture(t);
  const workers = manager(f, []);
  void (t.after(() => workers.shutdown()), assert.notEqual(typeof workers.spawn('desk-1', 'test', undefined), 'string'));
  const launch = (
    await waitFor(
      () => launchesOf(f),
      (x) => x.length > 0,
    )
  )[0];
  const settings = JSON.parse(readFileSync(launch.args[launch.args.indexOf('--settings') + 1], 'utf8'));
  const command: string = settings.hooks.Stop[0].hooks[0].command;
  const seen: string[] = [];
  let status = 200;
  let slow = false;
  const server = http.createServer(
    (req, res) =>
      void (seen.push(req.url ?? ''),
      req.resume(),
      req.on('end', () => {
        if (slow) return;
        void (res.writeHead(status), res.end(status === 200 ? '{"decision":"block","reason":"Droid Office notice"}' : '{}'));
      })),
  );
  void (await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)), t.after(() => server.close()));
  const port = (server.address() as { port: number }).port;
  const env = { DROID_OFFICE_WORKER_ID: 'w1', DROID_OFFICE_HOOK_TOKEN: 'tok', DROID_OFFICE_HOOK_URL: `http://127.0.0.1:${port}` };
  const body = JSON.stringify({ hook_event_name: 'Stop', session_id: 's1' });
  const spool = path.join(f.data, 'hook-spool', 'w1.jsonl');
  const rows = () =>
    existsSync(spool)
      ? readFileSync(spool, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const answered = await runHook(command, body, env);
  void (assert.equal(answered.stdout, '{"decision":"block","reason":"Droid Office notice"}'), assert.match(seen[0], /worker=w1&event=Stop&v=2/), assert.deepEqual(rows(), [], 'delivered: nothing spooled'));
  const script = path.join(f.data, 'hook.cjs');
  void (assert.equal((await runHook(process.execPath, body, env, [script, 'Stop', 'reply'])).stdout, '{"decision":"block","reason":"Droid Office notice"}'), assert.match(seen.at(-1)!, /event=Stop&v=2/));
  void (await runHook(process.execPath, body, env, [script, 'Stop']), assert.match(seen.at(-1)!, /event=Stop&v=0/, 'a legacy command is answered as one'), (slow = true));
  const late = await Promise.all([runHook(command, body, env), runHook(process.execPath, body, env, [script, 'Stop', 'reply'])]);
  void ((slow = false),
  assert.deepEqual(
    late.map((r) => [r.code, r.stdout]),
    [
      [0, ''],
      [0, ''],
    ],
  ),
  assert.equal(seen.length, 5),
  assert.deepEqual(rows(), [], 'taken late: nothing spooled'));
  void (server.closeAllConnections(), (status = 401), assert.equal((await runHook(command, body, env)).stdout, ''), await new Promise<void>((resolve) => server.close(() => resolve())));
  const down = await runHook(command, JSON.stringify({ hook_event_name: 'Stop', session_id: 's2' }), env);
  void (assert.equal(down.code, 0, 'a hook never fails its droid'), assert.equal(down.stdout, ''));
  void (assert.deepEqual(
    rows().map((r) => [r.event, r.token, r.payload.session_id]),
    [
      ['Stop', 'tok', 's1'],
      ['Stop', 'tok', 's2'],
    ],
  ),
  assert.equal(statSync(spool).mode & 0o777, 0o600));
  const big = JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 'big', pad: 'x'.repeat(200 * 1024) });
  for (let i = 0; i < 3; i++) await runHook(process.execPath, big, env, [script, 'PostToolUse', 'spool']);
  const kept = rows();
  void (assert.ok(statSync(spool).size <= SPOOL_MAX_BYTES), assert.equal(kept.length, 2, 'two of the big ones fit'), assert.ok(kept.every((r) => r.payload.session_id === 'big')));
});
test('hooks spooled while the office was down are replayed in order when it picks the worker back up', async (t) => {
  const f = carryOnFixture(t);
  const before = manager(f, []);
  await before.start();
  const worker = await hireInState(f, before, 'desk-1', 'spooled', 'working');
  const token = launchesOf(f).at(-1)!.env.hookToken!;
  before.shutdown(true);
  const dir = path.join(f.data, 'hook-spool');
  mkdirSync(dir, { recursive: true });
  const row = (event: string, at: number, extra: Record<string, unknown> = {}, from = token) => JSON.stringify({ event, at, token: from, payload: { session_id: 'spooled', hook_event_name: event, ...extra } });
  const now = Date.now();
  writeFileSync(
    path.join(dir, `${worker.id}.jsonl`),
    [
      row('PreToolUse', now, { tool_name: 'Execute', tool_input: { command: 'rm -rf build', riskLevel: 'high' } }),
      row('Stop', now + 1, {}, 'an-earlier-run'),
      'not json',
      row('Notification', now + 2, { notification_type: 'permission_prompt' }),
    ].join('\n'),
  );
  writeFileSync(path.join(dir, 'gone.jsonl'), row('Stop', now));
  const after = manager(f, []);
  void (t.after(() => after.shutdown()), assert.equal(existsSync(path.join(dir, 'gone.jsonl')), false, "a gone worker's spool is dropped"), await after.start());
  void (assert.equal(after.get(worker.id)?.status, 'needs_input', 'the permission prompt it raised while the office was down'), assert.equal(after.get(worker.id)?.activity, 'Approve high-risk command: rm -rf build'));
  assert.equal(existsSync(path.join(dir, `${worker.id}.jsonl`)), false, 'replayed once');
  const refusedAt = Date.now() - 1;
  assert.equal(after.hookReply(worker.id, token, 'PostToolUse', { session_id: 'spooled', hook_event_name: 'PostToolUse', tool_name: 'Execute' }) !== undefined, true);
  assert.equal(after.get(worker.id)?.status, 'working');
  void (writeFileSync(path.join(dir, `${worker.id}.jsonl`), [row('Stop', refusedAt), row('PreToolUse', Date.now() + 1000, { tool_name: 'Read', tool_input: { file_path: 'b.ts' } })].join('\n')), after.replaySpools());
  void (assert.equal(after.get(worker.id)?.activity, 'Read: b.ts'), t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 10 * STOP_GRACE_MS }), after.reconcile());
  assert.equal(after.get(worker.id)?.status, 'working', 'the stale Stop was skipped');
});
test('notices promised to a working droid outlive an office restart that keeps its terminal', async (t) => {
  const f = carryOnFixture(t);
  const before = manager(f, []);
  await before.start();
  const worker = await hireInState(f, before, 'desk-1', 'kept', 'working');
  const token = launchesOf(f).at(-1)!.env.hookToken!;
  const live = (workers: WorkerManager, event: string, extra: Record<string, unknown> = {}) => workers.hookReply(worker.id, token, event, { session_id: 'kept', hook_event_name: event, ...extra }, HOOK_VERSION);
  void (live(before, 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'a.ts' } }), assert.equal(before.notice(worker.id, 'Droid Office notice: from Ada'), true), before.shutdown(true));
  const after = manager(f, []);
  void (t.after(() => after.shutdown()), await after.start(), assert.equal(after.get(worker.id)?.status, 'working'));
  assert.deepEqual(JSON.parse(live(after, 'PostToolUse', { tool_name: 'Read' })!), { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Droid Office notice: from Ada' } });
});
test('sibling notes use real worker hooks without contaminating launch, permission, legacy or reported sessions', async (t) => {
  const { workers, worker, token, f } = await liveWorker(t, 'sibling-note');
  const lead: WorkerInfo = { ...worker, id: 'team-lead', name: 'Lead' };
  const author: WorkerInfo = { ...worker, id: 'author', name: 'Author', lead: lead.id };
  const member = (): WorkerInfo => ({ ...workers.get(worker.id)!, lead: lead.id });
  const reply = (event: string, extra: Record<string, unknown> = {}, version = HOOK_VERSION) => workers.hookReply(worker.id, token, event, { session_id: 'sibling-note', hook_event_name: event, ...extra }, version);
  const team = new Team(
    {
      list: () => [lead, author, member()],
      get: (id) => (id === lead.id ? lead : id === author.id ? author : id === worker.id ? member() : undefined),
      officeDefault: undefined,
      deskOccupied: () => false,
      hire: () => 'Unused',
      prompt: (id, text, queue) => workers.prompt(id, text, [], queue),
      notice: (id, text) => workers.notice(id, text),
      resume: (id, text) => workers.resume(id, text),
      kill: (id) => workers.kill(id),
      tail: (id, lines) => workers.tail(id, lines),
    },
    { dataDir: f.data, dir: f.root, git: false, settings: () => ({ ...SUBAGENT_DEFAULTS, wakeLead: false }), toast() {} },
  );
  void (t.after(() => team.stop()), (workers.beforeStop = () => team.beforeStop(member())));
  const note = () => team.handle(author, { action: 'note', text: 'Sibling finding, not a new task.' });
  void (assert.equal(member().status, 'starting'), await note(), assert.doesNotMatch(readFileSync(path.join(f.data, 'workers.json'), 'utf8'), /Sibling finding/));
  void (assert.doesNotMatch(reply('SessionStart', { source: 'startup' }) ?? '', /Sibling finding/), reply('UserPromptSubmit', { prompt: 'Continue.' }), await note());
  assert.match(JSON.parse(reply('PostToolUse', { tool_name: 'Read' })!).hookSpecificOutput.additionalContext, /sibling note from Author/);
  void (reply('Notification', { notification_type: 'permission_prompt', message: 'Approve command?' }), await note());
  void (assert.equal(reply('PostToolUse', { tool_name: 'Read' }), '', 'a permission menu did not gain queued input'), reply('UserPromptSubmit', { prompt: 'Legacy turn.' }, 0), await note());
  void (assert.equal(reply('PostToolUse', { tool_name: 'Read' }, 0), '', 'legacy hooks leave the note on the board only'), assert.doesNotMatch(readFileSync(path.join(f.data, 'workers.json'), 'utf8'), /Sibling finding/));
  void (reply('UserPromptSubmit', { prompt: 'Finish.' }), await team.handle(member(), { action: 'report', text: 'Finished.' }), await note());
  void (assert.equal(reply('Stop', { stop_hook_active: false }), '', 'a sibling cannot prolong reported work'), await settleIdle(workers, worker.id), await note());
  void (assert.doesNotMatch(readFileSync(path.join(f.data, 'workers.json'), 'utf8'), /Sibling finding/), assert.equal(workers.get(worker.id)?.prompt, 'fix the login'));
});
test('office notices reach a working droid with its next tool call or as its Stop is blocked, once', async (t) => {
  const { workers, worker, status, token, f } = await liveWorker(t, 'noticed');
  const reply = (event: string, extra: Record<string, unknown> = {}, version = HOOK_VERSION) => workers.hookReply(worker.id, token, event, { session_id: 'noticed', hook_event_name: event, ...extra }, version);
  void (assert.doesNotMatch(reply('SessionStart', { source: 'startup' }) ?? '', /notice: hi/), assert.equal(workers.notice(worker.id, 'Droid Office notice: hi'), false, 'at rest it is typed in instead'));
  void (reply('UserPromptSubmit', { prompt: 'fix the login' }), assert.equal(workers.notice(worker.id, 'Droid Office notice: hi'), true));
  assert.deepEqual(JSON.parse(reply('PostToolUse', { tool_name: 'Read' })!), { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Droid Office notice: hi' } });
  void (assert.equal(reply('PostToolUse', { tool_name: 'Read' }), '', 'handed over once'), workers.notice(worker.id, 'Look at card 3'));
  void (assert.equal(JSON.parse(reply('PostToolUse', { tool_name: 'Read' })!).hookSpecificOutput.additionalContext, 'Droid Office notice:\nLook at card 3'), workers.notice(worker.id, 'second'));
  let stops = 0;
  workers.beforeStop = () => (++stops === 1 ? 'Droid Office notice: report to your lead' : undefined);
  assert.deepEqual(JSON.parse(reply('Stop', { stop_hook_active: false })!), { decision: 'block', reason: 'Droid Office notice:\nsecond\n\nDroid Office notice: report to your lead' });
  void (assert.equal(status(), 'working'), workers.notice(worker.id, 'third'), assert.equal(reply('Stop', { stop_hook_active: true }), '', 'a Stop a block continued is never blocked again'));
  const launch = launchesOf(f).at(-1)!;
  void (t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 10 * STOP_GRACE_MS }),
  workers.reconcile(),
  assert.equal(status(), 'done'),
  await waitFor(
    () => pastedInto(f, launch),
    (p) => p.includes('third'),
  ));
  void (reply('UserPromptSubmit', { prompt: 'again' }), workers.notice(worker.id, 'fourth'), workers.write(worker.id, '\x1b'), assert.equal(reply('Stop', { stop_hook_active: false }), ''));
  void (reply('UserPromptSubmit', { prompt: 'and again' }, 0), assert.equal(workers.notice(worker.id, 'fifth'), false));
});
test('a cleared queue lets the next Stop finish the turn', async (t) => {
  const { workers, worker, status, token } = await liveWorker(t, 'cleared');
  const hook = (event: string, extra: Record<string, unknown> = {}) => workers.hookReply(worker.id, token, event, { session_id: 'cleared', hook_event_name: event, ...extra }, HOOK_VERSION);
  void (hook('SessionStart', { source: 'startup' }), hook('UserPromptSubmit', { prompt: 'first' }), workers.prompt(worker.id, 'then this', [], true), workers.write(worker.id, CLEAR_DROID_QUEUE), hook('Stop', {}));
  void (workers.reconcile(Date.now() + 10 * STOP_GRACE_MS), assert.equal(status(), 'done'), hook('UserPromptSubmit', { prompt: 'second' }), workers.prompt(worker.id, 'and this', [], true));
  void (await showIdle(workers, worker.id), hook('Stop', {}), workers.reconcile(Date.now() + 10 * STOP_GRACE_MS), assert.equal(status(), 'done'));
});
test("a worker's TodoWrite list is published as progress, kept until it's all done at the end of a turn, and cleared with its conversation", async (t) => {
  const { workers, worker, hook, status, f } = await liveWorker(t, 'todos');
  const list = (...statuses: string[]) => ({ todos: statuses.map((s, i) => ({ id: String(i + 1), status: s, content: ['alpha', 'beta', 'gamma'][i], priority: 'high' })) });
  const todos = () => workers.get(worker.id)?.todos;
  void (hook('SessionStart', { source: 'startup' }), hook('UserPromptSubmit', { prompt: 'work through the list' }));
  hook('PreToolUse', { tool_name: 'TodoWrite', tool_input: { todos: '1. [in_progress] alpha\n2. [pending] beta\n3. [pending] gamma' } });
  void (assert.equal(todos(), undefined, 'the list is taken from PostToolUse, which has it structured'), hook('PostToolUse', { tool_name: 'TodoWrite', tool_input: list('in_progress', 'pending', 'pending') }));
  void (assert.deepEqual(todos(), { done: 0, total: 3, current: 'alpha' }), hook('SessionStart', { source: 'startup', calling_session_id: 'todos' }, 'todos-sub'));
  void (hook('PostToolUse', { tool_name: 'TodoWrite', tool_input: list('completed', 'completed', 'completed') }, 'todos-sub'), assert.deepEqual(todos(), { done: 0, total: 3, current: 'alpha' }));
  void (hook('PostToolUse', { tool_name: 'TodoWrite', tool_input: list('completed', 'in_progress', 'pending') }), assert.deepEqual(todos(), { done: 1, total: 3, current: 'beta' }));
  const saved = () => (JSON.parse(readFileSync(path.join(f.data, 'workers.json'), 'utf8')) as WorkerInfo[]).find((w) => w.id === worker.id)?.todos;
  void (assert.deepEqual(saved(), { done: 1, total: 3, current: 'beta' }), hook('Stop', {}), workers.reconcile(Date.now() + 10 * STOP_GRACE_MS), assert.equal(status(), 'done'));
  void (assert.deepEqual(todos(), { done: 1, total: 3, current: 'beta' }, 'a list left unfinished stays up'), hook('UserPromptSubmit', { prompt: 'finish it' }));
  void (hook('PostToolUse', { tool_name: 'TodoWrite', tool_input: list('completed', 'completed', 'completed') }), assert.deepEqual(todos(), { done: 3, total: 3 }, 'a finished list shows for the rest of its turn'));
  void (hook('Stop', {}), workers.reconcile(Date.now() + 10 * STOP_GRACE_MS), assert.equal(status(), 'done'), assert.equal(todos(), undefined), hook('UserPromptSubmit', { prompt: 'a new list' }));
  void (hook('PostToolUse', { tool_name: 'TodoWrite', tool_input: list('in_progress', 'pending') }), assert.deepEqual(todos(), { done: 0, total: 2, current: 'alpha' }));
  void (hook('PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos: [] } }), assert.equal(todos(), undefined, 'an empty list clears it'));
  void (hook('PostToolUse', { tool_name: 'TodoWrite', tool_input: list('in_progress', 'pending') }), hook('SessionStart', { source: 'clear' }), assert.equal(todos(), undefined, '/clear starts a new conversation'));
  void (hook('UserPromptSubmit', { prompt: 'and again' }), hook('PostToolUse', { tool_name: 'TodoWrite', tool_input: list('completed', 'in_progress', 'pending') }), workers.shutdown());
  const restored = manager(f, []);
  void (t.after(() => restored.shutdown()), await restored.start(), assert.deepEqual(restored.get(worker.id)?.todos, { done: 1, total: 3, current: 'beta' }, 'a restarted office keeps it'));
});
test('a question or permission prompt is published whole from the hooks, and clears once answered', async (t) => {
  const { workers, worker, hook, status } = await liveWorker(t, 'asked');
  void (hook('SessionStart', { source: 'startup', transcript_path: '/tmp/sessions/-tmp-proj/asked.jsonl' }), assert.equal(workers.threadSession(worker.id)?.transcript, '/tmp/sessions/-tmp-proj/asked.jsonl'));
  hook('UserPromptSubmit', { prompt: 'ask me', transcript_path: '/tmp/sessions/-tmp-proj/someone-else.jsonl' });
  assert.equal(workers.threadSession(worker.id)?.transcript, '/tmp/sessions/-tmp-proj/asked.jsonl', "another session's file is not its own");
  const questionnaire = '1. [question] Which color?\n[topic] Color\n[option] Red\n[option] Blue\n\n2. [question] Which sizes? (multi)\n[topic] Sizes\n[option] S\n[option] M';
  void (hook('PreToolUse', { tool_name: 'AskUser', tool_input: { questionnaire } }), assert.equal(status(), 'needs_input'));
  assert.deepEqual(workers.get(worker.id)?.ask, {
    kind: 'question',
    questions: [
      { question: 'Which color?', topic: 'Color', options: ['Red', 'Blue'], multiSelect: false },
      { question: 'Which sizes?', topic: 'Sizes', options: ['S', 'M'], multiSelect: true },
    ],
  });
  void (assert.equal(workers.get(worker.id)?.activity, 'Which color? (+1 more)'), hook('Notification', { notification_type: 'elicitation_dialog', message: 'Factory CLI is asking the user 2 question(s)' }));
  void (assert.equal(workers.get(worker.id)?.activity, 'Which color? (+1 more)', 'the dialog notice keeps the question'), hook('PostToolUse', { tool_name: 'AskUser', tool_response: '[answer] Red' }));
  void (assert.equal(status(), 'working'), assert.equal(workers.get(worker.id)?.ask, undefined), hook('PreCompact', { trigger: 'auto' }), assert.equal(workers.get(worker.id)?.activity, 'Compacting its conversation'));
  void (hook('SessionStart', { source: 'compact' }), assert.equal(status(), 'working', 'compacting is inside the turn'), assert.equal(workers.get(worker.id)?.activity, undefined));
});
test("a tool call that changed the worker's files, branch or pull requests says so at once", async (t) => {
  const f = carryOnFixture(t);
  const refreshed: [string, ToolRefresh][] = [];
  const workers = managed(f, f.root, f.data, f.droid, ['--from-test'], { url: 'http://127.0.0.1:1', token: '' }, { ...events([]), tool: (id, r) => refreshed.push([id, r]) });
  t.after(() => workers.shutdown());
  const worker = await hireInState(f, workers, 'desk-1', 'tools', 'working');
  const token = launchesOf(f).at(-1)!.env.hookToken!;
  const post = (tool_name: string, tool_input: Record<string, unknown>) => workers.hookReply(worker.id, token, 'PostToolUse', { session_id: 'tools', hook_event_name: 'PostToolUse', tool_name, tool_input }) !== undefined;
  void (post('Read', { file_path: 'a.ts' }), post('Edit', { file_path: 'a.ts' }), post('Execute', { command: 'git push -u origin HEAD' }));
  assert.deepEqual(refreshed, [
    [worker.id, { changes: true }],
    [worker.id, { changes: true, board: true, pipelines: true }],
  ]);
});
test('switchModel drives /model in a running session, pins the model for a resume, and sets an asleep worker’s next launch', async (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const previous = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    f.close();
    if (previous === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previous;
  }));
  const workers = manager(f, []);
  const worker = workers.spawn('desk-1', 'owner', undefined, false, 'agent', 'claude-sonnet-5-5');
  if (typeof worker === 'string') throw new Error(worker);
  const launches = () => f.read().filter((r) => r.kind === 'droid' && r.env.workerId === worker.id && r.args.includes('--settings'));
  const pinned = (launch: Invocation) => JSON.parse(readFileSync(launch.args[launch.args.indexOf('--settings') + 1], 'utf8')).sessionDefaultSettings;
  const [first] = await waitFor(launches, (l) => l.length >= 1);
  workers.hookReply(worker.id, first.env.hookToken!, 'SessionStart', { session_id: 'droid-1', hook_event_name: 'SessionStart' });
  const driven: unknown[] = [];
  let answer: string | undefined = 'Droid has a dialog open. Close it in Raw TTY first.';
  t.mock.method(workers, 'setting', async (_id: string, want: unknown) => (driven.push(want), answer));
  assert.deepEqual(await workers.switchModel(worker.id, { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }), { error: 'Droid has a dialog open. Close it in Raw TTY first.' });
  void (assert.equal(workers.get(worker.id)?.model, 'claude-sonnet-5-5', 'a refused switch keeps the old model'), (answer = undefined));
  assert.deepEqual(await workers.switchModel(worker.id, { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }, 'high'), { applied: 'now' });
  assert.deepEqual(driven.at(-1), { setting: 'model', name: 'GPT-6.1 Sol', effort: 'high' }, 'the picker is driven by the name Droid lists');
  void (assert.deepEqual([workers.get(worker.id)?.model, workers.get(worker.id)?.effort, workers.get(worker.id)?.activeModel], ['gpt-6.1-sol', 'high', 'gpt-6.1-sol']), process.kill(first.pid, 'SIGTERM'));
  void (await waitFor(
    () => workers.get(worker.id)?.status,
    (status) => status === 'exited',
  ),
  assert.equal(workers.resume(worker.id), undefined));
  const [, second] = await waitFor(launches, (l) => l.length >= 2);
  void (assert.deepEqual(pinned(second), { interactionMode: 'auto', autonomyLevel: 'high', model: 'gpt-6.1-sol', reasoningEffort: 'high' }, 'a resume keeps the switched model'), process.kill(second.pid, 'SIGTERM'));
  await waitFor(
    () => workers.get(worker.id)?.status,
    (status) => status === 'exited',
  );
  const calls = driven.length;
  assert.deepEqual(await workers.switchModel(worker.id, { id: 'custom:droidproxy:gpt-6.1-sol', name: 'DroidProxy: GPT 6.1 Sol' }), { applied: 'next_launch' });
  void (assert.equal(driven.length, calls, 'an asleep worker has no picker to drive'), assert.equal(workers.resume(worker.id), undefined));
  const [, , third] = await waitFor(launches, (l) => l.length >= 3);
  assert.deepEqual(pinned(third), { interactionMode: 'auto', autonomyLevel: 'high', model: 'custom:droidproxy:gpt-6.1-sol' });
  assert.ok('error' in (await workers.switchModel(worker.id, { id: 'bad model\nid', name: 'x' })), 'an id Droid could not take is refused');
  workers.modelGate = (model) => (model === 'gpt-6.1-sol' ? 'GPT-6.1 Sol is out of quota' : undefined);
  assert.deepEqual(await workers.switchModel(worker.id, { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }), { error: 'GPT-6.1 Sol is out of quota' }, 'the office’s model gate applies as it does to a hire');
  assert.equal(workers.get(worker.id)?.model, 'custom:droidproxy:gpt-6.1-sol');
});
test('a tool the office refuses is denied through the hook and never opens a dialog', async (t) => {
  const { workers, worker, token } = await liveWorker(t, 'refused-ask');
  const reply = (event: string, extra: Record<string, unknown> = {}) => workers.hookReply(worker.id, token, event, { session_id: 'refused-ask', hook_event_name: event, ...extra }, HOOK_VERSION);
  workers.beforeTool = (_info, tool) => (tool === 'AskUser' ? 'Ask in your reply.' : undefined);
  reply('UserPromptSubmit', { prompt: 'ask me' });
  assert.deepEqual(JSON.parse(reply('PreToolUse', { tool_name: 'AskUser', tool_input: { questionnaire: '1. [question] red or blue?' } })!), {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Droid Office notice:\nAsk in your reply.' },
  });
  void (assert.equal(workers.get(worker.id)?.status, 'working'), assert.equal(workers.get(worker.id)?.ask, undefined));
  reply('PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'a.ts' } });
  assert.equal(workers.get(worker.id)?.action, 'read', 'other tools run as usual');
});
