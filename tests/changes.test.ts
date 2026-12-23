import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Changes, insideCheckout, type ChangesTarget } from '../src/server/changes.js';
import type { ChangesState } from '../src/shared/protocol.js';
function fixture(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'office-changes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'repo');
  mkdirSync(path.join(dir, 'assets'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  void (git('init', '-q', '-b', 'main'), writeFileSync(path.join(dir, 'assets', 'logo.png'), 'old picture'), writeFileSync(path.join(dir, 'assets', 'gone.gif'), 'deleted picture'));
  void (writeFileSync(path.join(dir, 'README.md'), '# demo\n'), git('add', '.'), git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'));
  const target: ChangesTarget = { name: 'Worker 1', cwd: dir, rel: '' };
  const changes = new Changes(
    'main',
    (id) => (id === 'w1' ? target : undefined),
    () => undefined,
    { state() {}, toast() {}, refreshGitHub() {} },
  );
  return t.after(() => changes.stop()), { root, dir, changes, git, target };
}
test('Changes pairs raw statuses with line counts across renames, unusual names, binary and type changes', async (t) => {
  const { dir, git, target } = fixture(t);
  const renamed = 'a\tname\nwith spaces';
  git('mv', 'README.md', renamed);
  rmSync(path.join(dir, 'assets/gone.gif'));
  rmSync(path.join(dir, 'assets/logo.png'));
  symlinkSync(renamed, path.join(dir, 'assets/logo.png'));
  writeFileSync(path.join(dir, 'bin'), Buffer.from([0, 1]));
  writeFileSync(path.join(dir, 'lines\tfile'), 'one\ntwo\nthree\n');
  git('add', '-A');
  const state = await new Promise<ChangesState>((resolve) => {
    const watch = new Changes(
      'main',
      () => target,
      () => undefined,
      { state: resolve, toast() {}, refreshGitHub() {} },
    );
    t.after(() => watch.stop());
    watch.watch('w1', 'owner');
  });
  assert.equal(state.error, undefined);
  assert.deepEqual(Object.fromEntries(state.files.map((f) => [f.path, [f.status, f.from, f.additions, f.deletions, f.binary]])), {
    [renamed]: ['R', 'README.md', 0, 0, false],
    'assets/gone.gif': ['D', undefined, 0, 1, false],
    'assets/logo.png': ['T', undefined, 2, 1, false],
    bin: ['A', undefined, 0, 0, true],
    'lines\tfile': ['A', undefined, 3, 0, false],
  });
});
test('Changes counts untracked text across chunks and checks only the binary prefix', async (t) => {
  const { dir, target } = fixture(t);
  const contents = { empty: '', single: 'text', multiple: 'a\nb\n', binary: `${'a'.repeat(7999)}\0\n`, long: `${'a'.repeat(7999)}\n\0${'b'.repeat(65535)}\nend`, large: 'x'.repeat(8 * 1024 * 1024 + 1) };
  for (const [file, text] of Object.entries(contents)) writeFileSync(path.join(dir, file), text);
  const state = await new Promise<ChangesState>((resolve) => {
    const watch = new Changes(
      'main',
      () => target,
      () => undefined,
      { state: resolve, toast() {}, refreshGitHub() {} },
    );
    t.after(() => watch.stop());
    watch.watch('w1', 'owner');
  });
  assert.deepEqual(Object.fromEntries(state.files.map((f) => [f.path, [f.additions, f.binary]])), {
    empty: [0, false],
    single: [1, false],
    multiple: [2, false],
    binary: [0, true],
    long: [3, false],
    large: [0, false],
  });
});
test('Changes recounts an untracked replacement with the same size and modification time', async (t) => {
  const { dir, target, root } = fixture(t);
  const file = path.join(dir, 'notes');
  const replacement = path.join(root, 'replacement');
  writeFileSync(file, 'one\n');
  writeFileSync(replacement, 'a\nb\n');
  for (const p of [file, replacement]) utimesSync(p, 1000, 1000);
  let next = Promise.withResolvers<ChangesState>();
  const watch = new Changes(
    'main',
    () => target,
    () => undefined,
    { state: (s) => next.resolve(s), toast() {}, refreshGitHub() {} },
  );
  t.after(() => watch.stop());
  watch.watch('w1', 'owner');
  const before = (await next.promise).files[0];
  assert.equal(before.additions, 1);
  next = Promise.withResolvers<ChangesState>();
  renameSync(replacement, file);
  watch.touched('w1');
  const after = (await next.promise).files[0];
  assert.equal(after.additions, 2);
  assert.notEqual(after.sig, before.sig);
});
test('a file outside the checkout, by .. or by a link, is refused', async (t) => {
  const { root, dir, changes } = fixture(t);
  const outside = path.join(root, 'outside');
  void (mkdirSync(outside), writeFileSync(path.join(outside, 'secret.png'), 'secret'), assert.equal(await insideCheckout(dir, 'assets/logo.png'), realpathSync(path.join(dir, 'assets', 'logo.png'))));
  void (assert.equal(await insideCheckout(dir, '../outside/secret.png'), undefined), assert.equal(await insideCheckout(dir, path.join(outside, 'secret.png')), undefined));
  void (assert.equal(await insideCheckout(dir, 'missing.png'), undefined), symlinkSync(outside, path.join(dir, 'link'), 'junction'), assert.equal(await insideCheckout(dir, 'link/secret.png'), undefined));
  const r = await changes.file('w1', 'link/secret.png', 'new');
  assert.ok('error' in r && r.status === 404);
});
test('the preview serves both sides of a changed picture, and nothing outside the list of changes', async (t) => {
  const { root, dir, changes } = fixture(t);
  void (writeFileSync(path.join(dir, 'assets', 'logo.png'), 'new picture'), writeFileSync(path.join(dir, 'assets', 'hero.webp'), 'added picture'), writeFileSync(path.join(dir, 'notes.txt'), 'not a picture'));
  rmSync(path.join(dir, 'assets', 'gone.gif'));
  const text = async (side: 'old' | 'new', p: string) => {
    const r = await changes.file('w1', p, side);
    return 'error' in r ? r : { type: r.type, body: r.body.toString('utf8') };
  };
  void (assert.deepEqual(await text('old', 'assets/logo.png'), { type: 'image/png', body: 'old picture' }), assert.deepEqual(await text('new', 'assets/logo.png'), { type: 'image/png', body: 'new picture' }));
  void (assert.deepEqual(await text('new', 'assets/hero.webp'), { type: 'image/webp', body: 'added picture' }), assert.equal(((await text('old', 'assets/hero.webp')) as { status: number }).status, 404));
  void (assert.deepEqual(await text('old', 'assets/gone.gif'), { type: 'image/gif', body: 'deleted picture' }), assert.equal(((await text('new', 'assets/gone.gif')) as { status: number }).status, 404));
  void (assert.equal(((await text('new', 'notes.txt')) as { status: number }).status, 415), writeFileSync(path.join(root, 'secret.png'), 'secret'));
  for (const p of ['README.png', '../secret.png', path.join(root, 'secret.png')]) assert.equal(((await text('new', p)) as { status: number }).status, 404, p);
  assert.equal(((await changes.file('nobody', 'assets/logo.png', 'new')) as { status: number }).status, 404);
});
