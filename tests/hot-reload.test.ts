import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { HotReload } from '../src/server/hot-reload.js';
function fixture(t: TestContext) {
  const dir = mkdtempSync(path.resolve('tests/.hot-reload-'));
  const put = (name: string, content: string) => void (mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }), writeFileSync(path.join(dir, name), content));
  void (put('package.json', JSON.stringify({ name: 'droid-office', type: 'module' })), put('vite.config.ts', 'export default { root: "src/client" };'));
  void (put('src/client/index.html', '<html><head></head><body>source</body></html>'), put('src/client/main.ts', 'export const value = 1;'), put('src/shared/logic.ts', 'export const limit = 2;'));
  void (put('src/server/main.ts', 'export const server = 3;'), put('dist/public/index.html', 'original'), put('dist/public/assets/original.js', 'original asset'));
  const dataDir = path.join(dir, 'data');
  return t.after(() => rmSync(dir, { recursive: true, force: true })), { dir, put, dataDir, publicDir: path.join(dir, 'dist/public') };
}
async function until(ok: () => boolean, message = 'reload state did not settle') {
  const deadline = Date.now() + 5000;
  while (!ok()) void (assert.ok(Date.now() < deadline, message), await delay(10));
}
async function office(t: TestContext, build?: (output: string, signal: AbortSignal) => Promise<void>) {
  const f = fixture(t);
  let builds = 0;
  const reload = new HotReload({
    appDir: f.dir,
    dataDir: f.dataDir,
    publicDir: f.publicDir,
    pollMs: 15,
    settleMs: 30,
    build: async (out, signal) => {
      builds++;
      if (build) return build(out, signal);
      void (mkdirSync(path.join(out, 'assets')), writeFileSync(path.join(out, 'index.html'), `build ${builds}`), writeFileSync(path.join(out, 'assets', `chunk-${builds}.js`), String(builds)));
    },
  });
  return t.after(() => reload.stop()), await reload.start(), { ...f, reload, builds: () => builds };
}
test('successful builds publish atomically, retain old chunks, persist the setting, and clean up owned builds', async (t) => {
  const f = await office(t);
  assert.equal(f.reload.state().enabled, false);
  const before = f.reload.state().revision;
  void (assert.equal(await f.reload.setEnabled(true), undefined), await until(() => f.reload.state().revision !== before));
  const firstDir = f.reload.publicDir;
  void (assert.equal(readFileSync(path.join(firstDir, 'index.html'), 'utf8'), 'build 1'), assert.equal(readFileSync(path.join(f.publicDir, 'index.html'), 'utf8'), 'original'));
  assert.equal(JSON.parse(readFileSync(path.join(f.dataDir, 'hot-reload.json'), 'utf8')).enabled, true);
  const second = f.reload.state().revision;
  void (f.put('src/client/main.ts', 'export const value = 2;'), await until(() => f.reload.state().revision !== second), assert.equal(readFileSync(f.reload.file('/assets/chunk-1.js')!, 'utf8'), '1'));
  void (assert.equal(readFileSync(f.reload.file('/assets/original.js')!, 'utf8'), 'original asset'), assert.equal(f.reload.file('/../package.json'), undefined));
  void (assert.equal(f.reload.file('/assets/../../package.json'), undefined), assert.equal(f.reload.file('/missing'), undefined), assert.equal(f.reload.file('/assets'), undefined));
  void (assert.equal(f.reload.state().restartRequired, false), assert.ok(f.reload.state().lastBuiltAt));
  const resumed = new HotReload({ appDir: f.dir, dataDir: f.dataDir, publicDir: f.publicDir, build: async () => {} });
  void (assert.equal(resumed.state().enabled, true), await f.reload.stop(), assert.equal(existsSync(firstDir), false), assert.equal(existsSync(f.publicDir), true));
});
test('compiler failures keep the last good client, retry on edits, and allow a manual retry', async (t) => {
  let broken = false;
  const f = await office(t, async (out) => {
    if (broken) throw new Error('Type error in game logic');
    writeFileSync(path.join(out, 'index.html'), 'good');
  });
  void (await f.reload.setEnabled(true), await until(() => !!f.reload.state().lastBuiltAt));
  const good = f.reload.state().revision;
  const goodDir = f.reload.publicDir;
  void ((broken = true), f.put('src/client/main.ts', 'broken'), await until(() => f.reload.state().phase === 'error'), assert.match(f.reload.state().error!, /Type error/), assert.equal(f.reload.state().revision, good));
  assert.equal(f.reload.publicDir, goodDir);
  const builds = f.builds();
  void (await delay(100), assert.equal(f.builds(), builds, 'do not repeatedly compile unchanged broken source'), (broken = false), assert.equal(f.reload.rebuild(), undefined));
  void (await until(() => f.reload.state().revision !== good), assert.equal(f.reload.state().error, undefined));
  const retry = f.reload.state().revision;
  void ((broken = true), f.put('src/client/main.ts', 'broken again'), await until(() => f.reload.state().phase === 'error'), (broken = false), f.put('src/client/main.ts', 'fixed'));
  await until(() => f.reload.state().revision !== retry);
});
test('incomplete output and unsavable settings are reported without changing the active client', async (t) => {
  const f = await office(t, async () => {});
  const before = f.reload.state().revision;
  void (await f.reload.setEnabled(true), await until(() => f.reload.state().phase === 'error'), assert.match(f.reload.state().error!, /index.html/), assert.equal(f.reload.state().revision, before));
  const badDir = path.join(f.dir, 'not-a-directory');
  writeFileSync(badDir, 'file');
  const bad = new HotReload({ appDir: f.dir, dataDir: badDir, publicDir: f.publicDir, build: async () => {} });
  void (assert.match((await bad.setEnabled(true))!, /Could not save/), assert.equal(bad.state().enabled, false));
});
