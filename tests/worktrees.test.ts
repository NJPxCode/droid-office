import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Changes } from '../src/server/changes.js';
import { Worktrees } from '../src/server/worktrees.js';
import { githubPulls } from '../src/server/github.js';
import type { ChangesState } from '../src/shared/protocol.js';
import { inspectGit, pushedSha, workerDiff } from '../src/server/team-inspect.js';
import type { WorkerInfo } from '../src/shared/protocol.js';
import { SUBAGENT_DEFAULTS } from '../src/shared/protocol.js';
import { Team, type TeamWorkers } from '../src/server/team.js';
function fixture(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'office-worktrees-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const origin = path.join(root, 'origin.git');
  run(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const dir = path.join(root, 'project');
  void (run(root, 'clone', '-q', origin, dir), run(dir, 'checkout', '-q', '-b', 'main'), writeFileSync(path.join(dir, 'a.txt'), 'a'), run(dir, 'add', '.'), run(dir, 'commit', '-qm', 'a'));
  run(dir, 'push', '-q', '-u', 'origin', 'main');
  const github = path.join(root, 'github');
  run(root, 'clone', '-q', origin, github);
  const commit = (cwd: string, file: string) => (writeFileSync(path.join(cwd, file), file), run(cwd, 'add', '.'), run(cwd, 'commit', '-qm', file), run(cwd, 'rev-parse', 'HEAD'));
  const merge = (file: string) => {
    run(github, 'pull', '-q', '--ff-only');
    const sha = commit(github, file);
    return run(github, 'push', '-q', 'origin', 'main'), sha;
  };
  return { root, dir, git: (...args: string[]) => run(dir, ...args), commit: (file: string) => commit(dir, file), merge };
}
test('a fresh Send Home check covers every path group and counts cross-group renames once', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const wt = await trees.addForHire('inspect', 'main');
  if (typeof wt === 'string') throw new Error(wt);
  const dir = path.join(f.dir, wt.path);
  const inspect = async (count: number) => {
    const state = await trees.inspect(wt, undefined, true);
    assert.equal(state.error, undefined);
    assert.equal(state.dirty, count);
    assert.deepEqual(state, await trees.inspect(wt));
  };
  await inspect(0);
  writeFileSync(path.join(dir, 'a.txt'), 'b');
  await inspect(1);
  writeFileSync(path.join(dir, 'a.txt'), 'a');
  f.git('config', 'status.showUntrackedFiles', 'no');
  for (const name of ['inner', 'src', 'z', '.dot', 'UPPER', '日本語', 'line\nbreak']) {
    const folder = path.join(dir, name);
    mkdirSync(folder);
    for (const file of ['one', 'two']) writeFileSync(path.join(folder, file), 'test');
    await inspect(1);
    rmSync(folder, { recursive: true });
  }
  execFileSync('git', ['mv', 'a.txt', 'z.txt'], { cwd: dir });
  await inspect(1);
});
test('charged dismissal removes the named branch created before seating but keeps pre-existing branches', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  f.git('branch', 'preserve');
  f.git('branch', 'review-one');
  f.git('branch', '-m', 'review-one', 'previous-review');
  const wt = await trees.addForHire('named', 'main', undefined, f.dir, 'review-one');
  if (typeof wt === 'string') throw new Error(wt);
  const ownership = trees.ownership(wt.branch);
  ownership.createdAt += 2;
  execFileSync('git', ['switch', '-q', 'preserve'], { cwd: path.join(f.dir, wt.path) });
  assert.equal(await trees.dismiss(wt, f.dir, ownership), undefined);
  assert.equal(f.git('branch', '--list', 'review-one'), '');
  assert.equal(f.git('rev-parse', 'preserve'), f.git('rev-parse', 'main'));
});
test('charged dismissal follows a renamed branch without deleting a replacement at its old name', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const wt = await trees.addForHire('named', 'main', undefined, f.dir, 'review-one');
  if (typeof wt === 'string') throw new Error(wt);
  const ownership = trees.ownership(wt.branch);
  f.git('-C', wt.path, 'branch', '-m', 'review-two');
  const followed = await trees.followed(wt);
  assert.equal(followed.branch, 'review-two');
  const unrelated = f.git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'unpublished');
  f.git('branch', 'review-one', unrelated);
  assert.equal(await trees.dismiss(followed, f.dir, ownership), undefined);
  assert.equal(f.git('branch', '--list', 'review-two'), '');
  assert.equal(f.git('rev-parse', 'review-one'), unrelated);
});
for (const mode of ['shot', 'all', 'automatic'])
  test(`${mode} cleanup keeps a deleted and recreated branch even when it starts at the same commit`, async (t) => {
    const f = fixture(t);
    const trees = new Worktrees(f.dir);
    f.git('branch', 'existing');
    const wt = await trees.addForHire('named', 'main', undefined, f.dir, 'review-one');
    if (typeof wt === 'string') throw new Error(wt);
    const ownership = trees.ownership(wt.branch);
    f.git('-C', wt.path, 'switch', '-q', 'existing');
    f.git('branch', '-D', wt.branch);
    f.git('branch', wt.branch, wt.base);
    f.git('-C', wt.path, 'switch', '-q', wt.branch);
    if (mode !== 'automatic') f.git('-C', wt.path, 'commit', '--allow-empty', '-qm', 'unpublished');
    const tip = f.git('rev-parse', wt.branch);
    if (mode === 'shot') assert.equal(await trees.dismiss(wt, f.dir, ownership), undefined);
    else if (mode === 'all') assert.equal((await trees.sendHome(wt, 'all', ownership)).error, undefined);
    else assert.equal((await trees.removeClean(wt, false, f.dir, ownership)).error, undefined);
    assert.equal(f.git('rev-parse', wt.branch), tip);
  });
for (const mode of ['all', 'automatic'])
  for (const reused of [false, true])
    test(`${mode} cleanup ${reused ? 'keeps a replacement of' : 'removes'} a worker-created secondary branch`, async (t) => {
      const f = fixture(t);
      const trees = new Worktrees(f.dir);
      const wt = await trees.addForHire('named', 'main');
      if (typeof wt === 'string') throw new Error(wt);
      const ownership = trees.ownership(wt.branch);
      f.git('-C', wt.path, 'switch', '-qc', 'fix-x');
      if (reused) {
        f.git('-C', wt.path, 'switch', '-q', wt.branch);
        f.git('branch', '-D', 'fix-x');
        f.git('branch', 'fix-x', mode === 'all' ? f.git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'unpublished') : 'main');
        f.git('-C', wt.path, 'switch', '-q', 'fix-x');
      }
      const tip = f.git('rev-parse', 'fix-x');
      const result = mode === 'all' ? await trees.sendHome(wt, 'all', ownership) : await trees.removeClean(wt, false, f.dir, ownership);
      assert.equal(result.error, undefined);
      assert.equal(f.git('branch', '--list', '--format=%(objectname)', 'fix-x'), reused ? tip : '');
    });
for (const mode of ['all', 'shot'])
  test(`${mode} cleanup leaves another worker's retained branch intact after inspection`, async (t) => {
    const f = fixture(t);
    const trees = new Worktrees(f.dir);
    const first = await trees.addForHire('first', 'main');
    if (typeof first === 'string') throw new Error(first);
    const ownership = trees.ownership(first.branch);
    const other = await trees.addForHire('other', 'main', undefined, f.dir, 'review-b');
    if (typeof other === 'string') throw new Error(other);
    f.git('-C', other.path, 'commit', '--allow-empty', '-qm', 'unpublished');
    const tip = f.git('rev-parse', other.branch);
    assert.equal((await trees.sendHome(other, 'worktree', trees.ownership(other.branch))).error, undefined);
    f.git('-C', first.path, 'switch', '-q', other.branch);
    if (mode === 'shot') assert.equal(await trees.dismiss(first, f.dir, ownership), undefined);
    else assert.equal((await trees.sendHome(first, 'all', ownership)).error, undefined);
    assert.equal(f.git('branch', '--list', '--format=%(objectname)', other.branch), tip);
    assert.equal(f.git('branch', '--list', first.branch), '');
  });
for (const mode of ['all', 'shot'])
  for (const start of ['unpublished', 'main', 'detached'])
    test(`${mode} cleanup keeps an external branch created from ${start} in the checkout second`, async (t) => {
      const f = fixture(t);
      const trees = new Worktrees(f.dir);
      const wt = await trees.addForHire('first', 'main');
      if (typeof wt === 'string') throw new Error(wt);
      const ownership = trees.ownership(wt.branch);
      const tip = start === 'main' ? f.git('rev-parse', 'main') : f.git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'unpublished');
      if (start === 'detached') {
        f.git('switch', '-q', '--detach', tip);
        f.git('-C', wt.path, 'switch', '-q', '--detach', tip);
      }
      const env = { ...process.env, GIT_COMMITTER_DATE: `@${ownership.createdAt} +0000` };
      execFileSync('git', ['branch', 'external', start === 'detached' ? 'HEAD' : start === 'main' ? 'main' : tip], { cwd: f.dir, env });
      execFileSync('git', ['switch', '-q', 'external'], { cwd: path.join(f.dir, wt.path), env });
      if (mode === 'shot') assert.equal(await trees.dismiss(wt, f.dir, ownership), undefined);
      else assert.equal((await trees.sendHome(wt, 'all', ownership)).error, undefined);
      assert.equal(f.git('branch', '--list', '--format=%(objectname)', 'external'), tip);
    });
for (const mode of ['all', 'shot'])
  for (const floor of ['main', 'detached'])
    test(`${mode} cleanup keeps a rescue branch cut elsewhere from the worker's unpublished HEAD with the floor on ${floor}`, async (t) => {
      const f = fixture(t);
      const trees = new Worktrees(f.dir);
      const wt = await trees.addForHire('first', 'main');
      if (typeof wt === 'string') throw new Error(wt);
      const ownership = trees.ownership(wt.branch);
      f.git('-C', wt.path, 'commit', '--allow-empty', '-qm', 'unpublished');
      const tip = f.git('rev-parse', wt.branch);
      const env = { ...process.env, GIT_COMMITTER_DATE: `@${ownership.createdAt} +0000` };
      f.git('switch', '-q', '--detach', tip);
      execFileSync('git', ['branch', 'rescue', 'HEAD'], { cwd: f.dir, env });
      if (floor === 'main') f.git('switch', '-q', 'main');
      execFileSync('git', ['switch', '-q', 'rescue'], { cwd: path.join(f.dir, wt.path), env });
      if (mode === 'shot') assert.equal(await trees.dismiss(wt, f.dir, ownership), undefined);
      else assert.equal((await trees.sendHome(wt, 'all', ownership)).error, undefined);
      assert.equal(f.git('branch', '--list', '--format=%(objectname)', 'rescue'), tip);
    });
for (const target of ['detached', 'revisited', 'replaced'])
  test(`charged dismissal finds the renamed hired branch with a ${target} HEAD`, async (t) => {
    const f = fixture(t);
    const trees = new Worktrees(f.dir);
    f.git('branch', 'x');
    f.git('branch', 'y');
    const wt = await trees.addForHire('first', 'main');
    if (typeof wt === 'string') throw new Error(wt);
    const ownership = trees.ownership(wt.branch);
    f.git('-C', wt.path, 'branch', '-m', 'renamed');
    if (target === 'replaced') {
      f.git('branch', wt.branch, 'main');
      f.git('-C', wt.path, 'switch', '-q', wt.branch);
    } else for (const branch of target === 'detached' ? ['--detach'] : ['x', 'y', 'x']) f.git('-C', wt.path, 'switch', '-q', branch);
    assert.equal(await trees.dismiss(wt, f.dir, ownership), undefined);
    if (target === 'replaced') assert.equal(f.git('rev-parse', wt.branch), wt.base);
    assert.equal(f.git('branch', '--list', '--format=%(refname:short)', 'renamed', 'x', 'y'), 'x\ny');
  });
for (const name of ['review-one', 'review-two'])
  for (const switchBack of [false, true])
    test(`a rename outside the worktree releases ${name} when the worker switches away${switchBack ? ' and back' : ''}`, async (t) => {
      const f = fixture(t);
      const trees = new Worktrees(f.dir);
      f.git('branch', 'existing');
      const wt = await trees.addForHire('named', 'main', undefined, f.dir, 'review-one');
      if (typeof wt === 'string') throw new Error(wt);
      const ownership = trees.ownership(wt.branch);
      if (name !== wt.branch) f.git('-C', wt.path, 'branch', '-m', name);
      f.git('-C', wt.path, 'switch', '-q', 'existing');
      f.git('branch', '-m', name, 'review-three');
      const unrelated = f.git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'unpublished');
      f.git('branch', name, unrelated);
      if (switchBack) f.git('-C', wt.path, 'switch', '-q', name);
      assert.equal(await trees.dismiss(wt, f.dir, ownership), undefined);
      assert.equal(f.git('rev-parse', name), unrelated);
      assert.equal(f.git('rev-parse', 'existing'), f.git('rev-parse', 'main'));
    });
test('cancelled checkouts remove an untouched fetched tip but preserve commits made in the worktree', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const ahead = f.merge('ahead');
  f.git('fetch', 'origin');
  const made = await trees.addForHire('ahead', 'main');
  if (typeof made === 'string') throw new Error(made);
  assert.equal(made.base, ahead);
  assert.equal(await trees.cancelHire(made), undefined);
  assert.equal(f.git('branch', '--list', made.branch), '');
  const next = await trees.addForHire('changed', 'main');
  if (typeof next === 'string') throw new Error(next);
  f.git('-C', next.path, 'commit', '--allow-empty', '-qm', 'keep this');
  assert.match((await trees.cancelHire(next)) ?? '', /Kept/);
  assert.equal(f.git('-C', next.path, 'log', '-1', '--format=%s'), 'keep this');
});
test('a failed post-checkout hook only rolls back a clean worktree owned by the hire', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const hook = path.join(f.dir, '.git', 'hooks', 'post-checkout');
  f.git('config', 'core.hooksPath', path.dirname(hook));
  const fail = (command: string) => writeFileSync(hook, `#!/bin/sh\n${command}\nexit 1\n`, { mode: 0o755 });
  const folder = (slug: string) => path.join(f.dir, '.droid-office/worktrees', slug);
  fail('');
  assert.match(String(await trees.addForHire('clean', 'main')), /Could not create/);
  assert.equal(existsSync(folder('clean')), false);
  assert.equal(f.git('branch', '--list', 'office/clean'), '');
  fail('echo keep > untracked');
  assert.match(String(await trees.addForHire('dirty', 'main')), /Kept/);
  assert.equal(readFileSync(path.join(folder('dirty'), 'untracked'), 'utf8'), 'keep\n');
  fail('git -c user.name=t -c user.email=t@t commit -qm advanced --allow-empty');
  assert.match(String(await trees.addForHire('tip', 'main')), /Kept/);
  assert.equal(f.git('log', '-1', '--format=%s', 'office/tip'), 'advanced');
  assert.doesNotMatch(f.git('worktree', 'list', '--porcelain'), /locked/);
  unlinkSync(hook);
  f.git('worktree', 'add', '--lock', '--reason', 'owner', '-b', 'office/other', folder('other'));
  assert.match(String(await trees.addForHire('other', 'main')), /Could not create/);
  assert.match(f.git('worktree', 'list', '--porcelain'), /locked owner/);
});
test('a checkout hook can release the hire lock or replace it with its own', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const hook = path.join(f.dir, '.git', 'hooks', 'post-checkout');
  f.git('config', 'core.hooksPath', path.dirname(hook));
  const unlock = '#!/bin/sh\ngit worktree unlock .\n';
  writeFileSync(hook, unlock, { mode: 0o755 });
  assert.equal(typeof (await trees.addForHire('released', 'main')), 'object');
  writeFileSync(hook, `${unlock}git worktree lock --reason owner .\n`);
  assert.match(String(await trees.addForHire('locked', 'main')), /Kept the locked worktree/);
  assert.match(f.git('worktree', 'list', '--porcelain'), /locked owner/);
  mkdirSync(path.join(f.dir, '.droid-office/worktrees/empty'));
  assert.match(String(await trees.addForHire('empty', 'main')), /already exists/);
  assert.equal(f.git('branch', '--list', 'office/empty'), '');
});
test('MCP worktree creation accepts a new named branch but refuses collisions and invalid names', (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const made = trees.create('named', undefined, f.dir, 'checkout', 'feat/named');
  assert.notEqual(typeof made, 'string');
  if (typeof made === 'string') return;
  void (assert.equal(made.branch, 'feat/named'), assert.match(String(trees.create('collision', undefined, f.dir, 'checkout', 'feat/named')), /already exists/));
  void (assert.equal(existsSync(path.join(f.dir, '.droid-office/worktrees/collision')), false), assert.match(String(trees.create('invalid', undefined, f.dir, 'checkout', '--invalid')), /Could not create/));
});
test('MCP cleanup refuses the checkout, dirty/untracked and detached worktrees, and keeps branches unless asked', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  assert.match((await trees.removeClean({ path: '.', branch: 'main' }, false)).error!, /main checkout/);
  const made = trees.create('safe');
  if (typeof made === 'string') throw new Error(made);
  const cwd = path.join(f.dir, made.path);
  void (writeFileSync(path.join(cwd, 'a.txt'), 'dirty'), assert.match((await trees.removeClean(made, true)).error!, /uncommitted/), assert.ok(existsSync(cwd)), writeFileSync(path.join(cwd, 'a.txt'), 'a'));
  void (writeFileSync(path.join(cwd, 'untracked.txt'), 'keep'), assert.match((await trees.removeClean(made, false)).error!, /uncommitted/), unlinkSync(path.join(cwd, 'untracked.txt')));
  void (execFileSync('git', ['switch', '--detach'], { cwd, stdio: 'ignore' }), assert.match((await trees.removeClean(made, true)).error!, /detached/));
  void (execFileSync('git', ['switch', made.branch], { cwd, stdio: 'ignore' }), assert.equal((await trees.removeClean(made, true)).error, undefined), assert.equal(existsSync(cwd), false));
  assert.equal(f.git('branch', '--list', '--format=%(refname:short)', made.branch), made.branch);
  const remove = trees.create('delete-branch');
  if (typeof remove === 'string') throw new Error(remove);
  void (assert.equal((await trees.removeClean(remove, false)).error, undefined), assert.equal(f.git('branch', '--list', remove.branch), ''));
});
test('dismissal refuses a .git pointer linked to a different worker', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const first = trees.create('first');
  const second = trees.create('second');
  if (typeof first === 'string') throw new Error(first);
  if (typeof second === 'string') throw new Error(second);
  const pointer = path.join(f.dir, first.path, '.git');
  unlinkSync(pointer);
  symlinkSync(path.join(f.dir, second.path, '.git'), pointer);
  assert.equal(await trees.canPrune(first), false);
  assert.match((await trees.sendHome(first, 'all')).error!, /could not verify/);
  assert.ok(existsSync(pointer));
  assert.equal(f.git('-C', second.path, 'branch', '--show-current'), second.branch);
});
test('worker diffs distinguish working changes and last commits, bound output and refuse option injection', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const made = trees.create('diff');
  if (typeof made === 'string') throw new Error(made);
  const cwd = path.join(f.dir, made.path);
  const w = { id: 'sub', worktree: made } as WorkerInfo;
  writeFileSync(path.join(cwd, 'a.txt'), 'working change\n');
  let diff = await workerDiff(f.dir, w);
  void (assert.match(diff.diff, /working change/), assert.match(diff.stat, /a.txt/), assert.equal(diff.truncated, false), assert.equal(await pushedSha(f.dir, w), undefined));
  void (assert.equal(await pushedSha(f.dir, { id: 'shared' } as WorkerInfo), undefined), await assert.rejects(workerDiff(f.dir, w, '--output=/tmp/no'), /leading dash/));
  void (await assert.rejects(workerDiff(f.dir, w, 'unknown-ref'), /revision/), execFileSync('git', ['branch', '--set-upstream-to=origin/main', made.branch], { cwd, stdio: 'ignore' }));
  void (assert.equal(await pushedSha(f.dir, w), undefined, 'the unchanged origin/main base is not a worker push'), f.commit('next.txt'), execFileSync('git', ['merge', '--ff-only', 'main'], { cwd, stdio: 'ignore' }));
  void (assert.equal(await pushedSha(f.dir, w), undefined, 'a stale tracking ref must not be reported as the new work'), execFileSync('git', ['push', '-u', 'origin', made.branch], { cwd, stdio: 'ignore' }));
  assert.equal(await pushedSha(f.dir, w), execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim(), 'an upstream matching the changed HEAD supplies provenance');
  void ((diff = await workerDiff(f.dir, w, undefined, 1)), assert.match(diff.diff, /next.txt/), assert.doesNotMatch(diff.diff, /working change/));
  void (writeFileSync(path.join(cwd, 'a.txt'), `${'a large line\n'.repeat(10_000)}`), (diff = await workerDiff(f.dir, w)), assert.equal(diff.truncated, true), assert.ok(Buffer.byteLength(diff.diff) <= 48_000));
  const capped = await inspectGit(cwd, ['diff', '--no-ext-diff'], 40);
  assert.equal(capped.truncated, true);
});
test('diff inspection refuses a plain floor nested inside a Git checkout without exposing parent changes', async (t) => {
  const f = fixture(t);
  const floor = path.join(f.dir, 'plain-floor');
  void (mkdirSync(floor), writeFileSync(path.join(f.dir, 'a.txt'), 'outside the plain floor'));
  assert.match((await inspectGit(floor, ['diff', 'HEAD', '--'])).text, /outside the plain floor/, 'Git itself discovers the enclosing checkout');
  const lead = { id: 'lead', name: 'Lead', kind: 'agent', status: 'done' } as WorkerInfo;
  const sub = { id: 'sub', name: 'Sub', kind: 'agent', status: 'done', lead: lead.id } as WorkerInfo;
  const workers: TeamWorkers = {
    list: () => [lead, sub],
    get: (id) => [lead, sub].find((w) => w.id === id),
    officeDefault: undefined,
    deskOccupied: () => false,
    hire: () => 'unused',
    prompt: () => undefined,
    resume: () => undefined,
    kill: async () => ({}),
    tail: () => undefined,
  };
  const team = new Team(workers, { dataDir: floor, dir: floor, git: false, settings: () => SUBAGENT_DEFAULTS, toast: () => {} });
  t.after(() => team.stop());
  for (const options of [{}, { base: 'HEAD' }, { commits: 1 }]) {
    const result = await team.handle(lead, { action: 'diff', worker: sub.id, ...options });
    void (assert.equal(result.status, 400), assert.match(String(result.body.error), /require a Git floor/), assert.equal('diff' in result.body, false));
  }
});
test('forks copy staged, unstaged, binary, deleted, executable and untracked files without touching the source', async (t) => {
  const f = fixture(t);
  void (writeFileSync(path.join(f.dir, 'removed.txt'), 'remove me'), writeFileSync(path.join(f.dir, 'image.bin'), Buffer.from([0, 1, 2])), writeFileSync(path.join(f.dir, '.gitignore'), '.env\n.droid-office/\n'));
  void (f.git('add', '.'), f.git('commit', '-qm', 'snapshot inputs'), writeFileSync(path.join(f.dir, 'a.txt'), 'staged\n'), f.git('add', 'a.txt'), writeFileSync(path.join(f.dir, 'a.txt'), 'staged\nand unstaged\n'));
  void (writeFileSync(path.join(f.dir, 'image.bin'), Buffer.from([0, 255, 17, 0])), chmodSync(path.join(f.dir, 'a.txt'), 0o755), unlinkSync(path.join(f.dir, 'removed.txt')));
  const odd = 'a folder/untracked\nfile.txt';
  void (mkdirSync(path.join(f.dir, 'a folder')), writeFileSync(path.join(f.dir, odd), 'new file'), symlinkSync('a.txt', path.join(f.dir, 'link')), writeFileSync(path.join(f.dir, '.env'), 'LOCAL=source'));
  const head = f.git('rev-parse', 'HEAD');
  const status = f.git('status', '--porcelain=v1', '-z');
  const staged = f.git('diff', '--cached', '--binary');
  const unstaged = f.git('diff', '--binary');
  const index = readFileSync(path.join(f.dir, '.git', 'index'));
  const trees = new Worktrees(f.dir);
  trees.saveBranch('missing-floor-override');
  const made = await trees.fork('twin', f.dir);
  assert.ok(typeof made !== 'string', String(made));
  if (typeof made === 'string') return;
  const target = path.join(f.dir, made.path);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: target, encoding: 'utf8' }).trim();
  void (assert.equal(made.base, head, 'does not fetch or use the floor override'), assert.equal(git('rev-parse', 'HEAD'), head), assert.equal(git('diff', '--cached', '--binary'), staged));
  void (assert.equal(git('diff', '--binary'), unstaged), assert.deepEqual(readFileSync(path.join(target, 'image.bin')), Buffer.from([0, 255, 17, 0])));
  void (assert.equal(readFileSync(path.join(target, odd), 'utf8'), 'new file'), assert.equal(readlinkSync(path.join(target, 'link')), 'a.txt'), assert.equal(existsSync(path.join(target, 'removed.txt')), false));
  void (assert.equal(existsSync(path.join(target, '.env')), false, 'ignored files are left to the normal setup'), assert.equal(existsSync(path.join(target, '.droid-office')), false, 'runtime state is never copied'));
  void (assert.deepEqual(readFileSync(path.join(f.dir, '.git', 'index')), index), assert.equal(f.git('status', '--porcelain=v1', '-z'), status), assert.equal(f.git('rev-parse', 'HEAD'), head));
  void (assert.equal(f.git('stash', 'list'), ''), writeFileSync(path.join(target, 'a.txt'), 'alternative'), assert.equal(readFileSync(path.join(f.dir, 'a.txt'), 'utf8'), 'staged\nand unstaged\n'));
});
test('forks start at a detached source HEAD and preserve staged additions deleted from the working tree', async (t) => {
  const f = fixture(t);
  void (f.git('switch', '--detach', '-q'), writeFileSync(path.join(f.dir, 'new.txt'), 'indexed'), f.git('add', 'new.txt'), unlinkSync(path.join(f.dir, 'new.txt')));
  const made = await new Worktrees(f.dir).fork('detached-twin', f.dir);
  assert.ok(typeof made !== 'string', String(made));
  if (typeof made === 'string') return;
  const target = path.join(f.dir, made.path);
  void (assert.equal(execFileSync('git', ['show', ':new.txt'], { cwd: target, encoding: 'utf8' }), 'indexed'), assert.equal(existsSync(path.join(target, 'new.txt')), false));
});
test('forks refuse unresolved conflicts and changed gitlinks without making a new branch', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  void (f.git('switch', '-q', '-c', 'conflicting'), writeFileSync(path.join(f.dir, 'a.txt'), 'other'), f.git('commit', '-qam', 'other edit'), f.git('switch', '-q', 'main'));
  void (writeFileSync(path.join(f.dir, 'a.txt'), 'main'), f.git('commit', '-qam', 'main edit'), assert.throws(() => f.git('merge', 'conflicting')));
  void (assert.match(String(await trees.fork('conflicted', f.dir)), /conflicts before forking/), assert.equal(trees.branchState('office/conflicted'), 'gone'), f.git('merge', '--abort'));
  void (f.git('update-index', '--add', '--cacheinfo', `160000,${f.git('rev-parse', 'HEAD')},submodule`), assert.match(String(await trees.fork('submodule', f.dir)), /submodule changes before forking/));
  assert.equal(trees.branchState('office/submodule'), 'gone');
});
test('a fork refuses an intervening git add even when HEAD stays put', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const create = trees.addForHire.bind(trees);
  trees.addForHire = async (...args) => {
    writeFileSync(path.join(f.dir, 'a.txt'), 'changed during checkout');
    f.git('add', 'a.txt');
    return create(...args);
  };
  assert.match(String(await trees.fork('index-race', f.dir)), /source index changed/);
  assert.equal(trees.branchState('office/index-race'), 'gone');
  assert.equal(f.git('show', ':a.txt'), 'changed during checkout');
});
test('forking untracked files refuses a linked parent created by a checkout hook', async (t) => {
  const f = fixture(t);
  const outside = path.join(f.root, 'outside');
  mkdirSync(outside);
  mkdirSync(path.join(f.dir, 'notes'));
  writeFileSync(path.join(f.dir, 'notes', 'draft'), 'local');
  const hook = path.join(f.dir, '.git', 'hooks', 'post-checkout');
  f.git('config', 'core.hooksPath', path.dirname(hook));
  writeFileSync(hook, `#!/bin/sh\nln -s '${outside}' notes\n`, { mode: 0o755 });
  assert.match(String(await new Worktrees(f.dir).fork('link', f.dir)), /Could not fork.*Kept the changed worktree/s);
  assert.equal(existsSync(path.join(outside, 'draft')), false);
});
test('a failed fork preserves a file created in its destination during checkout', async (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.dir, 'untracked'), 'source');
  const trees = new Worktrees(f.dir);
  const create = trees.addForHire.bind(trees);
  trees.addForHire = async (...args) => {
    const made = await create(...args);
    if (typeof made !== 'string') writeFileSync(path.join(f.dir, made.path, 'untracked'), 'collision');
    return made;
  };
  assert.match(String(await trees.fork('broken-twin', f.dir)), /Could not fork.*Kept the changed worktree/s);
  assert.equal(readFileSync(path.join(f.dir, '.droid-office', 'worktrees', 'broken-twin', 'untracked'), 'utf8'), 'collision');
  assert.equal(readFileSync(path.join(f.dir, 'untracked'), 'utf8'), 'source');
});
test('a failed fork removes its untouched checkout and branch when a source file disappears', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  writeFileSync(path.join(f.dir, 'untracked'), 'source');
  const create = trees.addForHire.bind(trees);
  trees.addForHire = async (...args) => {
    const made = await create(...args);
    unlinkSync(path.join(f.dir, 'untracked'));
    return made;
  };
  assert.match(String(await trees.fork('broken-twin', f.dir)), /Could not fork/);
  assert.equal(existsSync(path.join(f.dir, '.droid-office', 'worktrees', 'broken-twin')), false);
  assert.equal(trees.branchState('office/broken-twin'), 'gone');
});
test('floor branch initialization creates a readable setting without pinning the repository default', (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  void (assert.equal(existsSync(trees.branchFile), false), trees.ensureBranchFile(), assert.deepEqual(JSON.parse(readFileSync(trees.branchFile, 'utf8')), { branch: null }));
  void (assert.equal(trees.selectedBranch(), undefined), assert.equal(trees.baseBranch(), 'main'), f.git('branch', 'release/next'), f.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release/next'));
  void (new Worktrees(f.dir).ensureBranchFile(), assert.equal(trees.baseBranch(), 'release/next', 'a later repository-default change still applies'));
  assert.deepEqual(JSON.parse(readFileSync(trees.branchFile, 'utf8')), { branch: null });
});
test('floor branch initialization leaves every existing setting untouched', (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  mkdirSync(path.dirname(trees.branchFile), { recursive: true });
  for (const saved of ['{\n  "branch": "release/next"\n}\n', '{"branch":null}\n', '{broken', '']) void (writeFileSync(trees.branchFile, saved), trees.ensureBranchFile(), assert.equal(readFileSync(trees.branchFile, 'utf8'), saved));
});
test('floor branch initialization reports filesystem errors instead of hiding them', (t) => {
  const f = fixture(t);
  void (writeFileSync(path.join(f.dir, '.droid-office'), 'not a directory'), assert.throws(() => new Worktrees(f.dir).ensureBranchFile(), { code: 'EEXIST' }));
});
test('a saved floor branch overrides main and checkout starts, survives new instances, and resets to the default', async (t) => {
  const f = fixture(t);
  f.git('switch', '-q', '-c', 'release/next');
  const release = f.commit('release.txt');
  void (f.git('push', '-q', 'origin', 'release/next'), f.git('switch', '-q', 'main'));
  const trees = new Worktrees(f.dir);
  void (assert.equal(trees.baseBranch(), 'main'), trees.saveBranch('release/next'), assert.equal(new Worktrees(f.dir).selectedBranch(), 'release/next'));
  void (assert.equal(trees.defaultBranch(), 'main', 'the forge default is unchanged'), assert.equal(trees.baseBranch(), 'release/next'), assert.ok(trees.branches().includes('release/next')), await trees.fetch('main'));
  for (const start of ['main', 'checkout'] as const) {
    const made = trees.create(`picked-${start}`, undefined, f.dir, start);
    assert.notEqual(typeof made, 'string', String(made));
    if (typeof made === 'string') return;
    void (assert.equal(made.from, 'release/next'), assert.equal(made.base, release), assert.ok(!trees.branches().includes(made.branch), 'a branch checked out in a worker worktree is not a selectable floor base'));
  }
  void (assert.equal(f.git('branch', '--show-current'), 'main', 'worktree creation never moves the checkout'), assert.equal(trees.freshen().branch, 'release/next'));
  void (assert.equal(trees.delivered([{ state: 'MERGED', headRefName: 'release/next', headRefOid: release }]), false, 'never settle away from the selected base'), trees.saveBranch(null));
  void (assert.equal(new Worktrees(f.dir).selectedBranch(), undefined), assert.equal(trees.freshen().branch, 'main'));
});
test('invalid and missing saved floor branches never become arbitrary worktree bases', (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  for (const branch of ['--detach', '@{-1}', 'bad name', 'bad..branch']) assert.throws(() => trees.saveBranch(branch), /Invalid branch/);
  void (trees.saveBranch('gone'), assert.match(String(trees.create('missing', undefined, f.dir, 'main')), /selected floor branch gone no longer exists/));
  void (writeFileSync(path.join(f.dir, '.droid-office', 'floor-branch.json'), '{broken'), assert.equal(trees.selectedBranch(), undefined));
});
test("a worktree starts from the PR merged on origin, not from the project's stale checkout", async (t) => {
  const f = fixture(t);
  const stale = f.git('rev-parse', 'HEAD');
  const merged = f.merge('fix.txt');
  const trees = new Worktrees(f.dir);
  assert.equal(f.git('rev-parse', 'origin/main'), stale);
  const fetching = trees.fetch();
  void (assert.ok(fetching, 'fetches the first time'), await fetching, assert.equal(f.git('rev-parse', 'origin/main'), merged), assert.equal(trees.fetch(), undefined));
  const made = trees.create('rex-1');
  assert.ok(typeof made !== 'string', String(made));
  if (typeof made === 'string') return;
  void (assert.equal(made.base, merged), assert.equal(made.from, 'main'), assert.equal(made.note, undefined), assert.ok(existsSync(path.join(f.dir, made.path, 'fix.txt')), 'the worktree has the merged fix'));
  assert.equal(f.git('rev-parse', 'HEAD'), stale);
});
test('a project ahead of origin (commits not pushed yet) still branches from its HEAD', async (t) => {
  const f = fixture(t);
  const local = f.commit('wip.txt');
  const trees = new Worktrees(f.dir);
  await trees.fetch();
  const made = trees.create('rex-2');
  assert.ok(typeof made !== 'string', String(made));
  if (typeof made === 'string') return;
  void (assert.equal(made.base, local), assert.equal(made.note, undefined));
});
test("when both moved on, it starts from origin's and says what it left out", async (t) => {
  const f = fixture(t);
  const merged = f.merge('fix.txt');
  void (f.commit('wip1.txt'), f.commit('wip2.txt'));
  const trees = new Worktrees(f.dir);
  await trees.fetch();
  const made = trees.create('rex-3');
  assert.ok(typeof made !== 'string', String(made));
  if (typeof made === 'string') return;
  void (assert.equal(made.base, merged), assert.match(made.note ?? '', /origin\/main.*2 commits on main/));
});
test('without an origin, or offline, it branches from HEAD as before', async (t) => {
  const f = fixture(t);
  void (f.merge('fix.txt'), f.git('remote', 'set-url', 'origin', path.join(f.root, 'nowhere.git')));
  const trees = new Worktrees(f.dir);
  await trees.fetch();
  const made = trees.create('rex-4');
  assert.ok(typeof made !== 'string', String(made));
  if (typeof made === 'string') return;
  void (assert.equal(made.base, f.git('rev-parse', 'HEAD')), f.git('remote', 'remove', 'origin'));
  const again = new Worktrees(f.dir);
  assert.equal(again.fetch(), undefined, 'nothing to fetch from');
  const other = again.create('rex-5');
  assert.ok(typeof other !== 'string', String(other));
  if (typeof other === 'string') return;
  assert.equal(other.base, f.git('rev-parse', 'HEAD'));
});
test('on a detached HEAD there is no branch to fetch', (t) => {
  const f = fixture(t);
  f.git('checkout', '-q', '--detach');
  const trees = new Worktrees(f.dir);
  assert.equal(trees.fetch(), undefined);
  const made = trees.create('rex-6');
  assert.ok(typeof made !== 'string', String(made));
  if (typeof made === 'string') return;
  void (assert.equal(made.base, f.git('rev-parse', 'HEAD')), assert.equal(made.from, undefined));
});
test("the Changes window doesn't count PRs merged on origin as the worker's changes", async (t) => {
  const f = fixture(t);
  f.merge('fix.txt');
  const trees = new Worktrees(f.dir);
  await trees.fetch();
  const made = trees.create('rex-7');
  assert.ok(typeof made !== 'string', String(made));
  if (typeof made === 'string') return;
  const cwd = path.join(f.dir, made.path);
  void (writeFileSync(path.join(cwd, 'mine.txt'), 'mine'), execFileSync('git', ['add', 'mine.txt'], { cwd }), execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'mine'], { cwd }));
  const target = { name: 'Rex', cwd, rel: made.path, worktreeBase: made.base };
  const changes = new Changes(
    'main',
    () => target,
    () => undefined,
    { state() {}, toast() {}, refreshGitHub() {} },
  );
  t.after(() => changes.stop());
  const state = await (changes as unknown as { compute(id: string, t: typeof target): Promise<{ files: { path: string }[]; ahead: number; error?: string }> }).compute('w1', target);
  void (assert.equal(state.error, undefined),
  assert.deepEqual(
    state.files.map((x) => x.path),
    ['mine.txt'],
  ),
  assert.equal(state.ahead, 1));
});
test('a worktree deleted with its branch comes back from origin when it was pushed', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const made = trees.create('rex-9');
  assert.ok(typeof made !== 'string', String(made));
  const abs = path.join(f.dir, made.path);
  const run = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: abs, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  void (writeFileSync(path.join(abs, 'pushed.txt'), 'pushed'), run('add', '.'), run('commit', '-qm', 'pushed'), run('push', '-q', 'origin', made.branch));
  const pushed = run('rev-parse', 'HEAD');
  void (assert.equal(trees.branchState(made.branch), 'here'), rmSync(abs, { recursive: true, force: true }), f.git('worktree', 'prune'), f.git('branch', '-D', made.branch));
  void (assert.equal(trees.branchState(made.branch), 'origin'), assert.deepEqual(await trees.restore(made), { from: 'origin' }), assert.equal(run('rev-parse', 'HEAD'), pushed));
  void (assert.equal(run('rev-parse', '--abbrev-ref', 'HEAD'), made.branch), rmSync(abs, { recursive: true, force: true }), f.git('worktree', 'prune'), f.git('checkout', '-q', made.branch));
  const refused = await trees.restore(made);
  assert.ok('error' in refused && /already (checked out|used by worktree)/.test(refused.error), JSON.stringify(refused));
});
test("with 'main', a worktree is cut from origin's latest main whatever branch the checkout is on", async (t) => {
  const f = fixture(t);
  f.git('checkout', '-q', '-b', 'feature');
  const wip = f.commit('wip.txt');
  const merged = f.merge('fix.txt');
  const trees = new Worktrees(f.dir);
  void (assert.equal(trees.defaultBranch(), 'main'), await trees.fetch('main'), assert.equal(f.git('rev-parse', 'origin/main'), merged));
  const made = trees.create('rex-10', undefined, f.dir, 'main');
  assert.ok(typeof made !== 'string', String(made));
  if (typeof made === 'string') return;
  void (assert.equal(made.base, merged), assert.equal(made.from, 'main'), assert.ok(!existsSync(path.join(f.dir, made.path, 'wip.txt')), "the checkout's own branch isn't in it"));
  void (assert.equal(f.git('rev-parse', '--abbrev-ref', 'HEAD'), 'feature'), assert.equal(f.git('rev-parse', 'HEAD'), wip));
  const own = trees.create('rex-11');
  assert.ok(typeof own !== 'string', String(own));
  if (typeof own === 'string') return;
  void (assert.equal(own.base, wip), assert.equal(own.from, 'feature'));
});
test("the default branch is origin/HEAD's when it's set, else main or master", async (t) => {
  const f = fixture(t);
  void (f.git('branch', 'trunk'), f.git('push', '-q', 'origin', 'trunk'));
  const trees = new Worktrees(f.dir);
  void (assert.equal(trees.defaultBranch(), 'main'), f.git('remote', 'set-head', 'origin', 'trunk'), assert.equal(trees.defaultBranch(), 'trunk'));
  assert.equal(await trees.pushedBranch(['main'], 'feature'), 'main');
  assert.equal(await trees.pushedBranch(['unpublished'], 'feature'), 'trunk');
  assert.equal(await trees.pushedBranch([], 'trunk'), undefined);
  f.git('remote', 'set-head', 'origin', '--delete');
  f.git('switch', '--detach', '-q');
  assert.equal(await trees.pushedBranch([], 'feature'), 'main');
  f.git('branch', '-r', '-d', 'origin/main');
  f.git('push', '-q', 'origin', 'HEAD:refs/heads/master');
  assert.equal(await trees.pushedBranch([], 'feature'), undefined);
  f.git('branch', '-D', 'main');
  assert.equal(await trees.pushedBranch([], 'feature'), 'master');
  f.git('remote', 'remove', 'origin');
  assert.equal(await trees.pushedBranch([], 'feature'), undefined);
  const bare = mkdtempSync(path.join(tmpdir(), 'office-no-main-'));
  void (t.after(() => rmSync(bare, { recursive: true, force: true })), execFileSync('git', ['init', '-q', '-b', 'dev', bare]), assert.equal(new Worktrees(bare).defaultBranch(), undefined));
});
test('a start names a branch, a branch only on origin, or a commit, read from where the lead is', async (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const lead = trees.create('lead-1');
  assert.ok(typeof lead !== 'string', String(lead));
  if (typeof lead === 'string') return;
  const cwd = path.join(f.dir, lead.path);
  void (writeFileSync(path.join(cwd, 'lead.txt'), 'lead'), execFileSync('git', ['add', '.'], { cwd }), execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'lead'], { cwd }));
  const leadHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  void (assert.deepEqual(trees.resolve('HEAD', cwd), { commit: leadHead, branch: lead.branch }), assert.deepEqual(trees.resolve('HEAD'), { commit: f.git('rev-parse', 'HEAD'), branch: 'main' }));
  assert.deepEqual(trees.resolve(lead.branch), { commit: leadHead, branch: lead.branch });
  const merged = f.merge('fix.txt');
  void (await trees.fetch('main'), assert.deepEqual(trees.resolve('origin/main'), { commit: merged, branch: 'main' }), f.git('push', '-q', 'origin', `${lead.branch}:only-there`), f.git('fetch', '-q', 'origin'));
  void (assert.deepEqual(trees.resolve('only-there'), { commit: leadHead, branch: 'only-there' }), assert.deepEqual(trees.resolve(leadHead.slice(0, 10)), { commit: leadHead }));
  assert.equal(trees.resolve('no-such-branch'), undefined);
  const sub = trees.create('sub-1', undefined, f.dir, trees.resolve('HEAD', cwd)!);
  assert.ok(typeof sub !== 'string', String(sub));
  if (typeof sub === 'string') return;
  void (assert.equal(sub.base, leadHead), assert.equal(sub.from, lead.branch), assert.ok(existsSync(path.join(f.dir, sub.path, 'lead.txt')), 'it has what the lead committed'));
});
test("freshening switches a clean checkout to main and brings it up to origin's", async (t) => {
  const f = fixture(t);
  void (f.git('checkout', '-q', '-b', 'feature'), f.commit('wip.txt'), writeFileSync(path.join(f.dir, 'notes.txt'), 'mine'));
  const merged = f.merge('fix.txt');
  const trees = new Worktrees(f.dir);
  void (await trees.fetch('main'), assert.deepEqual(trees.freshen(), { main: 'main', branch: 'main', switchedFrom: 'feature' }), assert.equal(f.git('rev-parse', '--abbrev-ref', 'HEAD'), 'main'));
  void (assert.equal(f.git('rev-parse', 'HEAD'), merged), assert.ok(existsSync(path.join(f.dir, 'notes.txt'))), assert.deepEqual(trees.freshen(), { main: 'main', branch: 'main' }));
  writeFileSync(path.join(f.dir, 'a.txt'), 'edited');
  const next = f.merge('more.txt');
  void (await new Worktrees(f.dir).fetch('main'), assert.deepEqual(trees.freshen(), { main: 'main', branch: 'main' }), assert.equal(f.git('rev-parse', 'HEAD'), next));
  assert.equal(f.git('status', '--porcelain', '--untracked-files=no'), 'M a.txt');
});
test("freshening leaves the checkout alone when that would get in someone's way, and says why", async (t) => {
  const f = fixture(t);
  void (f.git('checkout', '-q', '-b', 'feature'), f.merge('fix.txt'));
  const trees = new Worktrees(f.dir);
  await trees.fetch('main');
  const head = f.git('rev-parse', 'HEAD');
  const stays = (r: ReturnType<Worktrees['freshen']>, why: RegExp) => void (assert.match(r.kept ?? '', why), assert.equal(r.switchedFrom, undefined), assert.equal(f.git('rev-parse', 'HEAD'), head));
  void (stays(trees.freshen(['Pixel']), /^Pixel is working in it$/), stays(trees.freshen(['Pixel', 'Byte', 'Sparks']), /^Pixel, Byte and Sparks are working in it$/), writeFileSync(path.join(f.dir, 'a.txt'), 'edited'));
  void (stays(trees.freshen(), /^it has 1 uncommitted change on feature$/), f.git('checkout', '-q', '--', 'a.txt'), writeFileSync(path.join(f.dir, 'fix.txt'), 'mine'));
  void (stays(trees.freshen(), /git wouldn't switch it to main: .*fix\.txt/s), rmSync(path.join(f.dir, 'fix.txt')), f.git('checkout', '-q', '--detach'), stays(trees.freshen(), /isn't on a branch/));
  void (f.git('checkout', '-q', 'feature'), f.git('checkout', '-q', 'main'));
  const local = f.commit('local.txt');
  f.git('checkout', '-q', 'feature');
  const r = trees.freshen();
  void (assert.equal(r.switchedFrom, 'feature'), assert.match(r.kept ?? '', /main here has 1 commit that origin doesn't have/), assert.equal(f.git('rev-parse', 'HEAD'), local));
});
test('workers at rest keep the checkout on their branch, but not from fast-forwarding main', async (t) => {
  const f = fixture(t);
  f.merge('fix.txt');
  const trees = new Worktrees(f.dir);
  void (await trees.fetch('main'), assert.deepEqual(trees.freshen([], ['Pixel']), { main: 'main', branch: 'main' }), assert.equal(f.git('rev-parse', 'HEAD'), f.git('rev-parse', 'origin/main')));
  void (f.git('checkout', '-q', '-b', 'feature'), f.merge('more.txt'), await new Worktrees(f.dir).fetch('main'));
  const r = trees.freshen([], ['Pixel']);
  void (assert.match(r.kept ?? '', /^Pixel is working in it$/), assert.equal(f.git('rev-parse', '--abbrev-ref', 'HEAD'), 'feature'), assert.equal(trees.freshen([], []).switchedFrom, 'feature'));
});
test("a branch counts as delivered once a merged pull request ends at the commit it's on", (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const merged = (oid?: string) => [{ state: 'MERGED', headRefName: 'feature', headRefOid: oid }];
  void (assert.equal(trees.delivered(merged('x')), false, 'main is never delivered'), f.git('checkout', '-q', '-b', 'feature'), f.commit('work.txt'));
  const head = f.git('rev-parse', 'HEAD');
  void (assert.equal(trees.delivered([]), false), assert.equal(trees.delivered([{ state: 'OPEN', headRefName: 'feature', headRefOid: head }]), false));
  void (assert.equal(trees.delivered(merged('0'.repeat(40))), false, 'it has moved past what merged'), assert.equal(trees.delivered(merged(head)), true));
  assert.equal(trees.delivered([{ state: 'MERGED', headRefName: 'other', headRefOid: head }]), false);
});
test("a start point behind its branch on origin is moved up to origin's, and only then", async (t) => {
  const f = fixture(t);
  const stale = f.git('rev-parse', 'HEAD');
  const merged = f.merge('fix.txt');
  const trees = new Worktrees(f.dir);
  void (assert.deepEqual(trees.caughtUp({ commit: stale, branch: 'main' }), { commit: stale, branch: 'main' }), await trees.refresh('main'));
  void (assert.deepEqual(trees.caughtUp({ commit: stale, branch: 'main' }), { commit: merged, branch: 'main' }), assert.deepEqual(trees.caughtUp({ commit: merged, branch: 'main' }), { commit: merged, branch: 'main' }));
  void (assert.deepEqual(trees.caughtUp({ commit: stale }), { commit: stale }), assert.deepEqual(trees.caughtUp({ commit: stale, branch: 'office/x' }), { commit: stale, branch: 'office/x' }));
  assert.equal(trees.refresh('office/x'), undefined);
});
test('freshening waits out a merge under way', (t) => {
  const f = fixture(t);
  void (f.git('checkout', '-q', '-b', 'feature'), writeFileSync(path.join(f.dir, 'a.txt'), 'feature'), f.git('commit', '-qam', 'feature'), f.git('checkout', '-q', 'main'));
  void (writeFileSync(path.join(f.dir, 'a.txt'), 'main'), f.git('commit', '-qam', 'main'), f.merge('fix.txt'), f.git('fetch', '-q', 'origin'), assert.throws(() => f.git('merge', '-q', 'feature')));
  const r = new Worktrees(f.dir).freshen();
  assert.match(r.kept ?? '', /merge, rebase or cherry-pick is under way/);
});
for (const mode of ['switch', 'create', 'merge', 'local'] as const)
  test(`freshening preserves ignored files during ${mode}`, async (t) => {
    const f = fixture(t);
    const merged = f.merge('config.txt');
    const trees = new Worktrees(f.dir);
    await trees.fetch('main');
    if (mode !== 'merge') f.git('switch', '-q', '-c', 'feature');
    if (mode === 'create') f.git('branch', '-D', 'main');
    if (mode === 'local') void (f.git('branch', '-f', 'main', merged), f.git('remote', 'remove', 'origin'));
    void (writeFileSync(path.join(f.dir, '.git', 'info', 'exclude'), '/config.txt\n'), writeFileSync(path.join(f.dir, 'config.txt'), 'local configuration'));
    const before = f.git('rev-parse', 'HEAD');
    const branch = f.git('rev-parse', '--abbrev-ref', 'HEAD');
    const result = trees.freshen();
    void (assert.match(result.kept ?? '', /config\.txt/), assert.equal(result.switchedFrom, undefined), assert.equal(readFileSync(path.join(f.dir, 'config.txt'), 'utf8'), 'local configuration'));
    void (assert.equal(f.git('rev-parse', 'HEAD'), before), assert.equal(f.git('rev-parse', '--abbrev-ref', 'HEAD'), branch));
  });
test('an explicit origin ref fetches that branch, including one outside a single-branch clone', async (t) => {
  const f = fixture(t);
  f.git('switch', '-q', '-c', 'feature');
  const stale = f.git('rev-parse', 'origin/main');
  const merged = f.merge('latest-main.txt');
  const trees = new Worktrees(f.dir);
  void (await trees.fetchRef('origin/main'), assert.equal(trees.resolve('origin/main')?.commit, merged), assert.notEqual(merged, stale), assert.equal(f.git('rev-parse', '--abbrev-ref', 'HEAD'), 'feature'));
  void (assert.equal(trees.fetchRef('origin/main'), undefined, 'a burst shares the fetched branch'), f.git('config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main'));
  void (f.git('push', '-q', 'origin', 'main:only-origin'), assert.equal(trees.resolve('only-origin'), undefined));
  const fetching = trees.fetchRef('only-origin');
  void (assert.ok(fetching), assert.equal(trees.fetchRef('origin/only-origin'), fetching), await fetching, assert.equal(trees.resolve('only-origin')?.commit, f.git('rev-parse', 'main')));
  assert.equal(f.git('rev-parse', '--abbrev-ref', 'HEAD'), 'feature');
});
test('explicit local branches, tags, commits and a lead’s HEAD need no fetch', (t) => {
  const f = fixture(t);
  const trees = new Worktrees(f.dir);
  const lead = trees.create('local-lead');
  assert.ok(typeof lead !== 'string');
  const cwd = path.join(f.dir, lead.path);
  const head = f.git('rev-parse', 'HEAD');
  f.git('tag', 'v1');
  for (const ref of ['HEAD', 'main', lead.branch, 'v1', head, `${head}~0`, 'two words']) assert.equal(trees.fetchRef(ref, cwd), undefined, ref);
});
for (const published of [false, true])
  test(`the Changes PR ${published ? 'targets a published lead' : 'falls back from an unpublished lead'}, without changing its diff base`, async (t) => {
    const f = fixture(t);
    const trees = new Worktrees(f.dir);
    const lead = trees.create('pr-lead');
    assert.ok(typeof lead !== 'string');
    const leadDir = path.join(f.dir, lead.path);
    void (writeFileSync(path.join(leadDir, 'plan.txt'), 'plan'), f.git('-C', leadDir, 'add', 'plan.txt'), f.git('-C', leadDir, 'commit', '-qm', 'plan'));
    if (published) f.git('-C', leadDir, 'push', '-q', 'origin', lead.branch);
    const sub = trees.create('pr-sub', undefined, f.dir, trees.resolve('HEAD', leadDir)!);
    assert.ok(typeof sub !== 'string');
    const cwd = path.join(f.dir, sub.path);
    void (writeFileSync(path.join(cwd, 'work.txt'), 'work'), f.git('-C', cwd, 'add', 'work.txt'), f.git('-C', cwd, 'commit', '-qm', 'work'));
    const target = { name: 'Sub', cwd, rel: sub.path, worktreeBase: sub.base, baseBranch: sub.from, prBaseFallback: 'unpublished-checkout' };
    const bases: (string | undefined)[] = [];
    const changes = new Changes(
      'unpublished-checkout',
      () => target,
      () => undefined,
      { state() {}, toast() {}, refreshGitHub() {} },
      {
        ...githubPulls,
        createPull: async (_cwd, _head, base) => (assert.ok(f.git('ls-remote', '--heads', 'origin', `refs/heads/${base}`), 'the PR base exists on origin'), bases.push(base), { number: 1, url: 'https://example.invalid/pull/1' }),
      },
    );
    t.after(() => changes.stop());
    const state = await (changes as unknown as { compute(w: { workerId: string }, t: typeof target): Promise<ChangesState> }).compute({ workerId: 'sub' }, target);
    void (assert.equal(state.error, undefined),
    assert.deepEqual(
      state.files.map((f) => f.path),
      ['work.txt'],
    ),
    assert.equal(state.ahead, 1),
    assert.equal(state.prBase, published ? lead.branch : 'main'));
    void (assert.equal(await changes.pullRequest('sub', 'Subtask', 'A task', 'test'), undefined), assert.deepEqual(bases, [published ? lead.branch : 'main']));
  });
