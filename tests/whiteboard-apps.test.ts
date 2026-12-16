import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { ORCHESTRATOR_ID } from '../src/shared/mission-control.js';
import { SUBAGENT_DEFAULTS, type ServerMsg } from '../src/shared/protocol.js';
import { renderMarkdownArtifact } from '../src/shared/whiteboard/markdown-artifact.js';
import { findCard, type Author, type BuildState, type Op } from '../src/shared/whiteboard.js';
import { WhiteboardStore, type WhiteboardOptions } from '../src/server/whiteboard.js';
import {
  APP_MARKER,
  AppError,
  JobLimit,
  appSignature,
  buildEnv,
  cleanLog,
  findToolchain,
  initMarkdown,
  installedTreeMatches,
  needsInstall,
  satisfiesRange,
  type AppBuildOptions,
  type ToolchainResult,
} from '../src/server/whiteboard-apps.js';
import type { Client } from '../src/server/server-runtime/client.js';
import { createWhiteboardPresenter } from '../src/server/server-runtime/whiteboard-present.js';
import { TEMPLATE_LOCK, writeAppTemplate } from '../src/server/whiteboard-app-template.js';
import { stubTemplate } from './helpers/app-stub.js';
const REPO = path.resolve(import.meta.dirname, '..');
const PIXEL: Author = { kind: 'worker', id: 'w1', name: 'Pixel', color: '#ff8800' };
function dirs(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'droid-office-apps-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = path.join(root, 'checkout');
  const cards = path.join(checkout, '.droid-office', 'cards', PIXEL.kind === 'worker' ? PIXEL.id : 'owner');
  return mkdirSync(cards, { recursive: true }), { root, checkout, cards };
}
async function waitFor(check: () => boolean, ms = 30_000, what = 'condition') {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const open = (checkout: string, apps: AppBuildOptions, opts: WhiteboardOptions = {}) => new WhiteboardStore(checkout, { linkPollMs: 60, linkDebounceMs: 20, ...opts, apps: { limit: new JobLimit(2), debounceMs: 60, ...apps } });
const card = (store: WhiteboardStore, id = 'c1') => findCard(store.board, id)!;
const state = (store: WhiteboardStore, id = 'c1'): BuildState | undefined => findCard(store.board, id)?.link?.app?.build?.state;
const page = (store: WhiteboardStore, id = 'c1') => {
  const c = findCard(store.board, id)!;
  const ref = c.content!.files[c.content!.entry];
  return store.readBlob(ref.hash)!.toString('utf8');
};
function stubStore(t: { after(fn: () => void): void }, apps: AppBuildOptions = {}) {
  const d = dirs(t);
  const stub = stubTemplate(d.root);
  const store = open(d.checkout, { templateDir: () => stub.dir, toolchain: stub.toolchain, ...apps });
  return t.after(() => store.stop()), { ...d, ...stub, store };
}
const args = (dir: string) => (existsSync(path.join(dir, '.npm-args')) ? readFileSync(path.join(dir, '.npm-args'), 'utf8').trim().split('\n') : []);
const builds = (dir: string) => args(dir).filter((a) => a.startsWith('run build')).length;
async function initStub(t: { after(fn: () => void): void }, apps: AppBuildOptions = {}) {
  const s = stubStore(t, apps);
  const out = await s.store.apps.init({ card: 'c1', title: 'Planner', folder: s.cards, author: PIXEL });
  return { ...s, app: out.dir };
}
test('engines ranges: the pinned Vite range and the usual comparators', () => {
  const vite = '^20.19.0 || >=22.12.0';
  void (assert.equal(satisfiesRange('20.19.0', vite), true), assert.equal(satisfiesRange('20.18.9', vite), false), assert.equal(satisfiesRange('21.7.0', vite), false));
  void (assert.equal(satisfiesRange('22.12.0', vite), true), assert.equal(satisfiesRange('v26.8.2', vite), true), assert.equal(satisfiesRange('18.0.0', '>=18 <19'), true));
  void (assert.equal(satisfiesRange('1.2.9', '~1.2.3'), true), assert.equal(satisfiesRange('1.3.0', '~1.2.3'), false), assert.equal(satisfiesRange('0.2.5', '^0.2.3'), true));
  assert.equal(satisfiesRange('0.3.0', '^0.2.3'), false);
});
test('build logs lose terminal escapes and keep their last 4 KB', () => {
  assert.equal(cleanLog('\u001b[31merror\u001b[0m TS2304\r\n\u001b]0;title\u0007done'), 'error TS2304\ndone');
  const long = cleanLog('x'.repeat(10_000));
  assert.equal(long.length, 4096);
});
test('the toolchain check refuses a missing node or npm, a node outside Vite’s range, and an npm on another node', async (t) => {
  const { root } = dirs(t);
  const tpl = path.join(root, 'tpl');
  void (mkdirSync(tpl), writeFileSync(path.join(tpl, TEMPLATE_LOCK), JSON.stringify({ packages: { 'node_modules/vite': { engines: { node: '^20.19.0 || >=22.12.0' } } } })));
  const fake = (name: string, body: string) => {
    const f = path.join(root, name);
    return writeFileSync(f, `#!/bin/sh\n${body}\n`), chmodSync(f, 0o755), f;
  };
  const oldNode = fake('old-node', 'echo v18.20.0');
  const goodNode = fake('good-node', 'echo v22.12.0');
  const npmOther = fake('npm-other', 'echo \'{"npm":"11.0.0","node":"24.0.0"}\'');
  const npmSame = fake('npm-same', 'echo \'{"npm":"11.0.0","node":"22.12.0"}\'');
  const none = await findToolchain(tpl, () => null);
  void (assert.equal(none.ok, false), assert.match(!none.ok ? none.reason : '', /can't find `node`.*Install Node\.js/));
  const noNpm = await findToolchain(tpl, (c) => (c === 'node' ? goodNode : null));
  assert.match(!noNpm.ok ? noNpm.reason : '', /can't find `npm`/);
  const old = await findToolchain(tpl, (c) => (c === 'node' ? oldNode : npmSame));
  assert.match(!old.ok ? old.reason : '', /needs Node\.js \^20\.19\.0 \|\| >=22\.12\.0.*v18\.20\.0/);
  const other = await findToolchain(tpl, (c) => (c === 'node' ? goodNode : npmOther));
  assert.match(!other.ok ? other.reason : '', /runs on Node\.js v24\.0\.0, not the v22\.12\.0/);
  const ok = await findToolchain(tpl, (c) => (c === 'node' ? goodNode : npmSame));
  assert.equal(ok.ok, true);
  if (ok.ok) void (assert.equal(ok.tools.env.ELECTRON_RUN_AS_NODE, undefined), assert.equal(ok.tools.env.PATH?.split(path.delimiter)[0], root, "the found node's folder comes first"));
});
test('install rules: no node_modules or no marker always installs; a stale marker with npm’s matching tree is renewed', (t) => {
  const { root } = dirs(t);
  const dir = path.join(root, 'app');
  mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  const lock = { name: 'a', lockfileVersion: 3, packages: { '': { name: 'a' }, 'node_modules/x': { version: '1.0.0', integrity: 'sha512-a' } } };
  writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(lock));
  const tree = { name: 'a', lockfileVersion: 3, packages: { 'node_modules/x': { version: '1.0.0', integrity: 'sha512-a' } } };
  void (writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), JSON.stringify(tree)), mkdirSync(path.join(dir, 'node_modules', 'x')));
  void (writeFileSync(path.join(dir, 'node_modules', 'x', 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' })), assert.equal(installedTreeMatches(dir), true), assert.equal(needsInstall(dir), true));
  void (writeFileSync(path.join(dir, APP_MARKER), 'stale'), assert.equal(needsInstall(dir), false), assert.notEqual(readFileSync(path.join(dir, APP_MARKER), 'utf8'), 'stale'), assert.equal(needsInstall(dir), false));
  void (writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ ...lock, packages: { ...lock.packages, 'node_modules/y': { version: '2.0.0' } } })), assert.equal(needsInstall(dir), true));
  void (writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(lock)), rmSync(path.join(dir, 'node_modules'), { recursive: true }), assert.equal(needsInstall(dir), true));
});
test('the source signature skips dist, hidden names and node_modules, but sees .env files', (t) => {
  const { root } = dirs(t);
  const dir = path.join(root, 'app');
  void (mkdirSync(path.join(dir, 'src'), { recursive: true }), writeFileSync(path.join(dir, 'src', 'App.tsx'), 'a'));
  const sig = appSignature(dir);
  for (const [rel, body] of [
    ['dist/index.html', 'x'],
    ['.office-build/3/index.html', 'x'],
    ['node_modules/x/index.js', 'x'],
    ['.cache', 'x'],
    [APP_MARKER, 'x'],
  ])
    void (mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }), writeFileSync(path.join(dir, rel), body), assert.equal(appSignature(dir), sig, `${rel} isn't a source`));
  writeFileSync(path.join(dir, '.env.local'), 'VITE_X=1');
  const withEnv = appSignature(dir);
  void (assert.notEqual(withEnv, sig), writeFileSync(path.join(dir, 'src', 'App.tsx'), 'b'), assert.notEqual(appSignature(dir), withEnv));
});
test('a real init: the template is copied, installed with npm and built with Vite; saves rebuild; output folders and dist do not; a broken edit keeps the last build and tells the worker once', async (t) => {
  const { root, checkout, cards } = dirs(t);
  const tpl = path.join(root, 'template');
  void (writeAppTemplate(REPO, tpl), assert.ok(existsSync(path.join(tpl, TEMPLATE_LOCK)) && !existsSync(path.join(tpl, 'package-lock.json')), 'the packaged app keeps the template lockfile'));
  const found = await findToolchain(tpl);
  if (!found.ok) {
    t.skip(found.reason);
    return;
  }
  const notices: { author: Author; text: string }[] = [];
  const first: [string, boolean][] = [];
  const toolchain = async (): Promise<ToolchainResult> => ({ ok: true, tools: { ...found.tools, env: { ...found.tools.env, NODE_ENV: 'production' } } });
  const store = open(checkout, { templateDir: () => tpl, toolchain, notice: (author, text) => notices.push({ author, text }), onFirstBuild: (c, ok) => void first.push([c, ok]) });
  t.after(() => store.stop());
  const started = Date.now();
  const out = await store.apps.init({ card: 'c1', title: 'Little planner', folder: cards, author: PIXEL });
  void (assert.ok(Date.now() - started < 3000, 'init returns before the install'), assert.equal(out.dir, path.join(cards, 'little-planner')), assert.ok(out.files.includes(path.join(out.dir, 'src', 'App.tsx'))));
  const instructions = path.join(out.dir, 'AGENTS.md');
  void (assert.ok(out.files.includes(instructions)), assert.deepEqual(readFileSync(instructions), readFileSync(path.join(REPO, 'templates', 'whiteboard-app', 'AGENTS.md'))));
  void (assert.match(readFileSync(path.join(out.dir, 'index.html'), 'utf8'), /<title>Little planner<\/title>/), assert.ok(existsSync(path.join(out.dir, 'src', 'fonts', 'Geist-Variable.woff2'))));
  void (assert.ok(existsSync(path.join(out.dir, 'package-lock.json')) && !existsSync(path.join(out.dir, TEMPLATE_LOCK)), 'the card folder gets a normal lockfile'), assert.equal(state(store), 'installing'));
  void (assert.equal(card(store).content?.format, 'app'), assert.match(page(store), /Installing/), assert.deepEqual(card(store).link, { ...card(store).link, path: out.dir, dir: true, status: 'ok', author: PIXEL }));
  void (await waitFor(() => state(store) === 'ok', 60_000, 'the first build'), execFileSync(found.tools.npm, ['run', 'check'], { cwd: out.dir, env: found.tools.env }), assert.equal(card(store).content?.format, 'app'));
  assert.ok(existsSync(path.join(out.dir, APP_MARKER)), 'a finished install leaves its marker');
  void (assert.ok(!existsSync(path.join(out.dir, '.office-build')) || readdirSync(path.join(out.dir, '.office-build')).length === 0, 'the published output is deleted'), assert.deepEqual(first, [['c1', true]]));
  const builtSig = card(store).link?.app?.builtSig;
  assert.equal(builtSig, appSignature(out.dir));
  const js = () =>
    Object.entries(card(store).content!.files)
      .filter(([p]) => p.endsWith('.js'))
      .map(([, f]) => store.readBlob(f.hash)!.toString('utf8'))
      .join('\n');
  assert.match(js(), /Looks good/);
  const app = path.join(out.dir, 'src', 'App.tsx');
  void (writeFileSync(app, readFileSync(app, 'utf8').replace('Looks good', 'Ship it')), await waitFor(() => /Ship it/.test(js()), 30_000, 'the rebuild'), assert.equal(state(store), 'ok'));
  const rev = store.board.rev;
  void (execFileSync(found.tools.npm, ['run', 'build'], { cwd: out.dir, env: found.tools.env, stdio: 'ignore' }), assert.ok(existsSync(path.join(out.dir, 'dist', 'index.html'))));
  void (mkdirSync(path.join(out.dir, '.office-build', '99'), { recursive: true }), writeFileSync(path.join(out.dir, '.office-build', '99', 'x'), 'x'), await sleep(600), await store.apps.idle());
  assert.equal(store.board.rev, rev, 'nothing was built or committed');
  const good = js();
  void (writeFileSync(app, 'export function App() { return <div>{</div>; }\n'), await waitFor(() => state(store) === 'failed', 30_000, 'the failure'), assert.equal(js(), good));
  const log = card(store).link?.app?.build?.log ?? '';
  void (assert.match(log, /npm run build exited with code/), assert.doesNotMatch(log, /\u001b/), assert.equal(notices.length, 1), assert.deepEqual(notices[0].author, PIXEL));
  void (assert.match(notices[0].text, /app card "Little planner" \(c1\) failed to build/), writeFileSync(app, 'export function App() { return <div>{</div>; }\n// still broken\n'), await sleep(500));
  void (await store.apps.idle(), assert.equal(state(store), 'failed'), assert.equal(notices.length, 1, 'once per failing streak'), assert.equal(card(store).link?.app?.builtSig !== appSignature(out.dir), true));
  void (writeFileSync(path.join(out.dir, APP_MARKER), 'stale'), assert.equal(needsInstall(out.dir), false), store.stop(), writeFileSync(app, readFileSync(path.join(tpl, 'src', 'App.tsx'), 'utf8')));
  const again = open(checkout, { templateDir: () => tpl, toolchain });
  void (t.after(() => again.stop()), again.start(), await waitFor(() => state(again) === 'ok', 30_000, 'the fixed build after restart'));
  const settled = again.board.rev;
  again.stop();
  const third = open(checkout, { templateDir: () => tpl, toolchain });
  void (t.after(() => third.stop()), third.start(), await sleep(500), await third.apps.idle(), assert.equal(third.board.rev, settled, 'unchanged sources: no build'));
});
test('a stub build: runs with the office env minus ELECTRON_RUN_AS_NODE, install scripts on, and the exact commands', async (t) => {
  void ((process.env.ELECTRON_RUN_AS_NODE = '1'), t.after(() => delete process.env.ELECTRON_RUN_AS_NODE));
  const d = dirs(t);
  const stub = stubTemplate(d.root);
  const env = buildEnv(process.execPath, path.join(d.root, 'npm'));
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  const store = open(d.checkout, {
    templateDir: () => stub.dir,
    toolchain: async () => ({ ok: true, tools: { node: process.execPath, npm: path.join(d.root, 'npm'), nodeVersion: process.versions.node, env: { ...env, OFFICE_SECRET_SETTING: 'kept' } } }),
  });
  t.after(() => store.stop());
  const out = await store.apps.init({ card: 'c1', title: 'Env', folder: d.cards, author: PIXEL });
  await waitFor(() => state(store) === 'ok', 10_000, 'the stub build');
  const [ci, build, ...rest] = args(out.dir);
  void (assert.equal(ci, 'ci --include=dev --prefer-offline --no-audit --no-fund'), assert.match(build, /^run build -- --outDir \.office-build\/[0-9a-f-]+ --emptyOutDir$/), assert.deepEqual(rest, []));
  const seen = readFileSync(path.join(out.dir, '.seen-env'), 'utf8');
  void (assert.match(seen, /^OFFICE_SECRET_SETTING=kept$/m), assert.doesNotMatch(seen, /^ELECTRON_RUN_AS_NODE=/m), assert.match(page(store), /v1/));
});
test('five quick saves build once; a save during a build queues exactly one more, and the older build publishes with its own signature', async (t) => {
  const s = await initStub(t, { debounceMs: 150 });
  void (await waitFor(() => state(s.store) === 'ok', 10_000), assert.equal(builds(s.app), 1));
  for (let i = 2; i <= 6; i++) void (writeFileSync(path.join(s.app, 'index.html'), `<p>v${i}</p>`), await sleep(25));
  void (await waitFor(() => /v6/.test(page(s.store)), 10_000), await s.store.apps.idle(), assert.equal(builds(s.app), 2, 'one build for five settled saves'));
  void (writeFileSync(path.join(s.app, 'build.sh'), 'mkdir -p "$2"\ncp index.html "$2/index.html"\nsleep 0.6\n'), await waitFor(() => builds(s.app) === 3, 10_000));
  const sigAtStart = appSignature(s.app);
  void (await sleep(150), writeFileSync(path.join(s.app, 'index.html'), '<p>v7</p>'), await waitFor(() => findCard(s.store.board, 'c1')!.link!.app!.builtSig === sigAtStart, 10_000, 'the older build'));
  void (assert.match(page(s.store), /v6/), await waitFor(() => /v7/.test(page(s.store)), 10_000, 'the rerun'), await s.store.apps.idle(), assert.equal(builds(s.app), 4, 'exactly one rerun'));
  assert.equal(card(s.store).link?.app?.builtSig, appSignature(s.app));
});
test('a build killed by a signal, exiting non-zero or writing nothing publishes nothing; a timeout kills its whole process group', async (t) => {
  const notices: string[] = [];
  const s = await initStub(t, { buildTimeoutMs: 800, notice: (_a, text) => notices.push(text) });
  await waitFor(() => state(s.store) === 'ok', 10_000);
  const good = page(s.store);
  const failWith = async (script: string, expect: RegExp) => {
    void (writeFileSync(path.join(s.app, 'build.sh'), script), await waitFor(() => state(s.store) === 'failed' && expect.test(card(s.store).link?.app?.build?.log ?? ''), 10_000, String(expect)));
    assert.equal(page(s.store), good);
  };
  void (await failWith('echo "error TS1005: oops" >&2\nexit 3\n', /exited with code 3/), assert.equal(notices.length, 1), assert.match(notices[0], /error TS1005: oops/));
  void (await failWith('kill -9 $$\n', /was killed \(SIGKILL\)/), await failWith('echo no output\n', /the `build` script must end in `vite build`/));
  await failWith('sleep 30 &\necho $! > .sleeper\nwait\n', /took longer than 1 s/);
  const pid = Number(readFileSync(path.join(s.app, '.sleeper'), 'utf8'));
  await waitFor(
    () => {
      try {
        return process.kill(pid, 0), false;
      } catch {
        return true;
      }
    },
    5000,
    'the child sleep to die with its group',
  );
  void (await failWith('mkdir -p "$2"\ncp index.html "$2/index.html"\ni=0; while [ $i -lt 501 ]; do echo $i > "$2/f$i.txt"; i=$((i+1)); done\n', /500 files/), writeFileSync(path.join(s.root, 'outside.txt'), 'secret'));
  await failWith(`mkdir -p "$2"\ncp index.html "$2/index.html"\nln -s ${JSON.stringify(path.join(s.root, 'outside.txt'))} "$2/leak.txt"\n`, /outside the folder/);
  assert.equal(notices.length, 1, 'one notice for the whole streak');
});
test('turning builds off cancels a running build and blocks its publish; init is refused; turning them on builds what changed', async (t) => {
  let on = true;
  const s = await initStub(t, { enabled: () => on });
  void (await waitFor(() => state(s.store) === 'ok', 10_000), writeFileSync(path.join(s.app, 'build.sh'), 'mkdir -p "$2"\ncp index.html "$2/index.html"\nsleep 1\n'));
  void (writeFileSync(path.join(s.app, 'index.html'), '<p>v2</p>'), await waitFor(() => state(s.store) === 'building', 10_000), (on = false), s.store.apps.settingsChanged(), assert.equal(state(s.store), 'off'));
  void (await sleep(1300), await s.store.apps.idle(), assert.match(page(s.store), /v1/, 'the cancelled build never published'), assert.equal(state(s.store), 'off'));
  await assert.rejects(s.store.apps.init({ card: 'c2', title: 'Nope', folder: s.cards, author: PIXEL }), (e: Error) => e instanceof AppError && /App cards are off/.test(e.message));
  void (writeFileSync(path.join(s.app, 'index.html'), '<p>v3</p>'), await sleep(300), await s.store.apps.idle(), assert.match(page(s.store), /v1/, 'saves do not build while off'), (on = true));
  void (s.store.apps.settingsChanged(), await waitFor(() => /v3/.test(page(s.store)) && state(s.store) === 'ok', 10_000));
});
test('removing a card during a build kills it and publishes nothing; a relinked card is not published to', async (t) => {
  const s = await initStub(t);
  void (await waitFor(() => state(s.store) === 'ok', 10_000), writeFileSync(path.join(s.app, 'build.sh'), 'sleep 30 &\necho $! > .sleeper\nwait\n'), await waitFor(() => existsSync(path.join(s.app, '.sleeper')), 10_000));
  const pid = Number(readFileSync(path.join(s.app, '.sleeper'), 'utf8'));
  assert.equal(s.store.applyOffice([{ op: 'card.rm', card: 'c1' } as Op]).kind, 'ack');
  void (await waitFor(
    () => {
      try {
        return process.kill(pid, 0), false;
      } catch {
        return true;
      }
    },
    5000,
    'the build to be killed',
  ),
  assert.ok(existsSync(s.app), 'removing a card leaves its folder'));
  const two = await s.store.apps.init({ card: 'c2', title: 'Two', folder: s.cards, author: PIXEL });
  void (await waitFor(() => state(s.store, 'c2') === 'ok', 10_000), writeFileSync(path.join(two.dir, 'build.sh'), 'echo $$ > .leader\nsleep 1\nmkdir -p "$2"\necho "<p>old job</p>" > "$2/index.html"\n'));
  void (writeFileSync(path.join(two.dir, 'index.html'), '<p>v2</p>'), await waitFor(() => existsSync(path.join(two.dir, '.leader')), 10_000));
  const leader = Number(readFileSync(path.join(two.dir, '.leader'), 'utf8'));
  const plain = path.join(s.cards, 'plain');
  void (mkdirSync(plain), writeFileSync(path.join(plain, 'index.html'), '<p>plain</p>'));
  const relink = { op: 'card.linkTo', card: 'c2', path: plain, dir: true } as unknown as Op;
  void (assert.equal(s.store.apply({ epoch: s.store.issueEpoch(), seq: 1, ops: [relink] }, PIXEL, 'agent').kind, 'ack'), await waitFor(() => !alive(leader), 800, 'the relinked build to be killed'));
  void (await waitFor(() => /plain/.test(page(s.store, 'c2')), 10_000, 'the plain link to load'), await sleep(1200), await s.store.apps.idle(), assert.doesNotMatch(page(s.store, 'c2'), /old job/));
  assert.notEqual(card(s.store, 'c2').content?.format, 'app');
  const three = await s.store.apps.init({ card: 'c3', title: 'Three', folder: s.cards, author: PIXEL });
  void (await waitFor(() => state(s.store, 'c3') === 'ok', 10_000), writeFileSync(path.join(three.dir, 'build.sh'), 'echo $$ >> .leaders\nsleep 1\nmkdir -p "$2"\ncp index.html "$2/index.html"\n'));
  void (writeFileSync(path.join(three.dir, 'index.html'), '<p>v2</p>'), await waitFor(() => existsSync(path.join(three.dir, '.leaders')), 10_000));
  const first = Number(readFileSync(path.join(three.dir, '.leaders'), 'utf8').trim().split('\n')[0]);
  const other: Author = { kind: 'worker', id: 'w2', name: 'Nibble', color: '#44cc88' };
  assert.equal(s.store.applyOffice([{ op: 'card.link', card: 'c3', link: { ...card(s.store, 'c3').link!, author: other } }], other).kind, 'ack');
  void (await waitFor(() => !alive(first), 800, 'the old owner’s build to be killed'), await waitFor(() => /v2/.test(page(s.store, 'c3')) && state(s.store, 'c3') === 'ok', 10_000, 'the new owner’s build'));
  assert.deepEqual(card(s.store, 'c3').stamps.content?.author, other);
});
test('a restart retries an interrupted install, and an interrupted reinstall leaves no marker', async (t) => {
  const d = dirs(t);
  const stub = stubTemplate(d.root);
  const store = open(d.checkout, { templateDir: () => stub.dir, toolchain: stub.toolchain, installTimeoutMs: 400 });
  writeFileSync(path.join(stub.dir, 'install.sh'), 'mkdir -p node_modules\nsleep 30\n');
  const out = await store.apps.init({ card: 'c1', title: 'Slow', folder: d.cards, author: PIXEL });
  void (await waitFor(() => state(store) === 'failed', 10_000, 'the install timeout'), assert.ok(existsSync(path.join(out.dir, 'node_modules'))));
  void (assert.ok(!existsSync(path.join(out.dir, APP_MARKER)), 'an interrupted install leaves no marker'), store.stop(), writeFileSync(path.join(out.dir, 'install.sh'), 'mkdir -p node_modules\necho ok\n'));
  const again = open(d.checkout, { templateDir: () => stub.dir, toolchain: stub.toolchain });
  void (t.after(() => again.stop()), again.start(), await waitFor(() => state(again) === 'ok', 10_000, 'the retried install and build'), assert.equal(args(out.dir).filter((a) => a.startsWith('ci')).length, 2));
  void (assert.ok(existsSync(path.join(out.dir, APP_MARKER))), again.stop());
  const lock = { name: 'stub', lockfileVersion: 3, packages: { '': {}, 'node_modules/z': { version: '1.0.0' } } };
  writeFileSync(path.join(out.dir, 'package-lock.json'), JSON.stringify(lock));
  writeFileSync(
    path.join(out.dir, 'install.sh'),
    `mkdir -p node_modules/z\necho '{"name":"z","version":"1.0.0"}' > node_modules/z/package.json\necho '${JSON.stringify({ name: 'stub', lockfileVersion: 3, packages: { 'node_modules/z': { version: '1.0.0' } } })}' > node_modules/.package-lock.json\nsleep 30\n`,
  );
  const third = open(d.checkout, { templateDir: () => stub.dir, toolchain: stub.toolchain, installTimeoutMs: 400 });
  void (t.after(() => third.stop()), third.start(), await waitFor(() => state(third) === 'failed', 10_000, 'the interrupted reinstall'), assert.ok(!existsSync(path.join(out.dir, APP_MARKER)), 'the old marker is gone'));
  void (assert.equal(installedTreeMatches(out.dir), true, 'npm’s leftover record matches the new lockfile'), third.stop(), writeFileSync(path.join(out.dir, 'install.sh'), 'echo ok\n'));
  const fourth = open(d.checkout, { templateDir: () => stub.dir, toolchain: stub.toolchain });
  void (t.after(() => fourth.stop()), fourth.start(), await waitFor(() => state(fourth) === 'ok', 10_000, 'the reinstall after restart'), assert.equal(args(out.dir).filter((a) => a.startsWith('ci')).length, 4));
  assert.ok(existsSync(path.join(out.dir, APP_MARKER)));
});
test('a failing first build drops the pending present; init names a free folder', async (t) => {
  const first: [string, boolean][] = [];
  const notices: string[] = [];
  const d = dirs(t);
  const stub = stubTemplate(d.root);
  writeFileSync(path.join(stub.dir, 'build.sh'), 'exit 1\n');
  const store = open(d.checkout, { templateDir: () => stub.dir, toolchain: stub.toolchain, onFirstBuild: (c, ok) => (first.push([c, ok]), true), notice: (_a, text) => notices.push(text) });
  void (t.after(() => store.stop()), mkdirSync(path.join(d.cards, 'planner')));
  const out = await store.apps.init({ card: 'c1', title: 'Planner', folder: d.cards, author: PIXEL });
  void (assert.equal(out.dir, path.join(d.cards, 'planner-2'), 'never overwrites'), await waitFor(() => state(store) === 'failed', 10_000), assert.doesNotMatch(page(store), /Installing/));
  void (assert.deepEqual(first, [['c1', false]]), assert.match(notices[0], /wasn't opened beside the owner/));
  const orchestrator: Author = { kind: 'worker', id: ORCHESTRATOR_ID, name: 'Orchestrator', color: '#888888' };
  void (await store.apps.init({ card: 'c2', title: 'Orchestrator app', folder: d.cards, author: orchestrator }), await waitFor(() => state(store, 'c2') === 'failed', 10_000));
  void (assert.match(card(store, 'c2').link?.app?.build?.log ?? '', /exited with code 1/), assert.equal(notices.length, 1));
});
test('a pruned app folder breaks the link and keeps the last build; checkout exports that build as a plain folder card', async (t) => {
  const s = await initStub(t);
  void (await waitFor(() => state(s.store) === 'ok', 10_000), rmSync(s.app, { recursive: true, force: true }), await waitFor(() => card(s.store).link?.status === 'broken', 10_000, 'the broken link'));
  assert.match(page(s.store), /v1/, 'the last build stays');
  const out = s.store.checkout('c1', { folder: s.cards, actor: PIXEL });
  assert.ok(out.ok, JSON.stringify(out));
  if (!out.ok) return;
  void (assert.equal(out.path, path.join(s.cards, 'c1')), assert.match(out.notes.join('\n'), /source wasn't kept/), assert.match(readFileSync(path.join(out.path, 'index.html'), 'utf8'), /v1/));
  const link = card(s.store).link!;
  void (assert.equal(link.dir, true), assert.equal(link.status, 'ok'), assert.equal(link.app, undefined, 'the export is a plain folder card'), writeFileSync(path.join(out.path, 'index.html'), '<p>edited export</p>'));
  void (await waitFor(() => /edited export/.test(page(s.store)), 10_000, 'the plain link to follow its file'), await s.store.apps.idle());
  assert.ok(!existsSync(path.join(out.path, '.npm-args')), 'nothing builds the export');
});
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0), true;
  } catch {
    return false;
  }
};
const logOf = (store: WhiteboardStore, id = 'c1') => card(store, id).link?.app?.build?.log ?? '';
test('a timed-out job is killed as a group even after its leader exits, and a timed-out install or build never marks or publishes', async (t) => {
  const s = await initStub(t, { buildTimeoutMs: 500 });
  await waitFor(() => state(s.store) === 'ok', 10_000);
  const good = page(s.store);
  void (writeFileSync(path.join(s.app, 'build.sh'), 'mkdir -p "$2"\necho "<p>late</p>" > "$2/index.html"\nsleep 4 &\necho $! > .sleeper\n'), writeFileSync(path.join(s.app, 'index.html'), '<p>v2</p>'));
  const started = Date.now();
  void (await waitFor(() => state(s.store) === 'failed', 10_000, 'the build timeout'), assert.ok(Date.now() - started < 3000, `failed at the timeout, not when the child let go (${Date.now() - started} ms)`));
  void (assert.match(logOf(s.store), /npm run build took longer than/), assert.equal(page(s.store), good, 'a timed-out build publishes nothing'));
  const pid = Number(readFileSync(path.join(s.app, '.sleeper'), 'utf8'));
  await waitFor(() => !alive(pid), 3000, 'the child to die with its group');
  const d = dirs(t);
  const stub = stubTemplate(d.root);
  writeFileSync(path.join(stub.dir, 'install.sh'), 'mkdir -p node_modules\nsleep 4 &\necho $! > .sleeper\n');
  const store = open(d.checkout, { templateDir: () => stub.dir, toolchain: stub.toolchain, installTimeoutMs: 500 });
  t.after(() => store.stop());
  const out = await store.apps.init({ card: 'c1', title: 'Slow install', folder: d.cards, author: PIXEL });
  void (await waitFor(() => state(store) === 'failed', 10_000, 'the install timeout'), assert.match(logOf(store), /npm ci took longer than/));
  void (assert.ok(!existsSync(path.join(out.dir, APP_MARKER)), 'a timed-out install leaves no marker'), assert.equal(builds(out.dir), 0, 'nothing builds after a timed-out install'));
  const installPid = Number(readFileSync(path.join(out.dir, '.sleeper'), 'utf8'));
  await waitFor(() => !alive(installPid), 3000, 'the install child to die with its group');
});
test('a child left holding a finished job’s output is killed soon after its leader exits, so it never holds the job slot', async (t) => {
  const s = await initStub(t);
  void (await waitFor(() => state(s.store) === 'ok', 10_000), writeFileSync(path.join(s.app, 'build.sh'), 'mkdir -p "$2"\ncp index.html "$2/index.html"\nsleep 30 &\necho $! > .sleeper\n'));
  void (writeFileSync(path.join(s.app, 'index.html'), '<p>v2</p>'), await waitFor(() => /v2/.test(page(s.store)) && state(s.store) === 'ok', 10_000, 'the build to publish'));
  const pid = Number(readFileSync(path.join(s.app, '.sleeper'), 'utf8'));
  void (assert.equal(alive(pid), false, 'the stray child was killed'), writeFileSync(path.join(s.app, 'build.sh'), 'mkdir -p "$2"\ncp index.html "$2/index.html"\n'));
  void (writeFileSync(path.join(s.app, 'index.html'), '<p>v3</p>'), await waitFor(() => /v3/.test(page(s.store)), 10_000, 'the next build to get the slot'));
});
test('a restarted office never publishes an earlier run’s leftover output', async (t) => {
  const d = dirs(t);
  const stub = stubTemplate(d.root);
  const store = open(d.checkout, { templateDir: () => stub.dir, toolchain: stub.toolchain });
  const out = await store.apps.init({ card: 'c1', title: 'Stale', folder: d.cards, author: PIXEL });
  void (await waitFor(() => state(store) === 'ok', 10_000), store.stop());
  for (const n of ['1', '2']) void (mkdirSync(path.join(out.dir, '.office-build', n), { recursive: true }), writeFileSync(path.join(out.dir, '.office-build', n, 'index.html'), '<p>stale</p>'));
  void (writeFileSync(path.join(out.dir, 'build.sh'), 'echo wrote nothing\n'), writeFileSync(path.join(out.dir, 'index.html'), '<p>v2</p>'));
  const again = open(d.checkout, { templateDir: () => stub.dir, toolchain: stub.toolchain });
  void (t.after(() => again.stop()), again.start(), await waitFor(() => state(again) === 'failed', 10_000, 'the empty build to fail'), assert.match(logOf(again), /wrote nothing/), assert.match(page(again), /v1/));
  void (assert.doesNotMatch(page(again), /stale/), assert.deepEqual(existsSync(path.join(out.dir, '.office-build')) ? readdirSync(path.join(out.dir, '.office-build')) : [], [], 'leftovers are cleared'));
});
test('a job that throws (marker I/O or a board commit) moves the card to failed and leaves no unhandled rejection', async (t) => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => void unhandled.push(e);
  void (process.on('unhandledRejection', onUnhandled), t.after(() => process.off('unhandledRejection', onUnhandled)));
  const errors: string[] = [];
  const realError = console.error;
  void ((console.error = (...a: unknown[]) => void errors.push(a.map(String).join(' '))), t.after(() => (console.error = realError)));
  const s = await initStub(t);
  await waitFor(() => state(s.store) === 'ok', 10_000);
  const good = page(s.store);
  void (rmSync(path.join(s.app, 'node_modules'), { recursive: true }), rmSync(path.join(s.app, APP_MARKER)), mkdirSync(path.join(s.app, APP_MARKER)), writeFileSync(path.join(s.app, 'index.html'), '<p>v2</p>'));
  void (await waitFor(() => state(s.store) === 'failed', 10_000, 'the marker failure'), assert.match(logOf(s.store), /EISDIR|directory/i), assert.equal(page(s.store), good));
  rmSync(path.join(s.app, APP_MARKER), { recursive: true });
  const real = s.store.applyOffice.bind(s.store);
  s.store.applyOffice = (ops, actor, blobs) => {
    if (ops.some((o) => o.op === 'card.content')) throw new Error('disk full');
    return real(ops, actor, blobs);
  };
  void (writeFileSync(path.join(s.app, 'index.html'), '<p>v3</p>'), await waitFor(() => state(s.store) === 'failed' && /disk full/.test(logOf(s.store)), 10_000, 'the commit failure'), assert.equal(page(s.store), good));
  void ((s.store.applyOffice = () => {
    throw new Error('store gone');
  }),
  writeFileSync(path.join(s.app, 'index.html'), '<p>v4</p>'));
  void (await waitFor(() => errors.some((e) => /store gone/.test(e)), 10_000, 'the logged failure'), await s.store.apps.idle(), await sleep(50), assert.deepEqual(unhandled, []));
});
test('the source signature sees edits at any depth and survives a symlink loop', (t) => {
  const { root } = dirs(t);
  const dir = path.join(root, 'app');
  const deep = path.join(dir, 'src', ...Array.from({ length: 14 }, (_, i) => `d${i}`));
  void (mkdirSync(deep, { recursive: true }), writeFileSync(path.join(deep, 'x.ts'), 'a'), symlinkSync('..', path.join(dir, 'src', 'loop')));
  const sig = appSignature(dir);
  void (writeFileSync(path.join(deep, 'x.ts'), 'bb'), assert.notEqual(appSignature(dir), sig, 'a 15-level-deep source counts'));
});
test('install rules: optional packages for other platforms may be absent, and installed packages must be the locked ones', (t) => {
  const { root } = dirs(t);
  const dir = path.join(root, 'app');
  const foreign = process.platform === 'win32' ? 'linux' : 'win32';
  const lock = {
    name: 'a',
    lockfileVersion: 3,
    packages: {
      '': { name: 'a' },
      'node_modules/x': { version: '1.0.0', integrity: 'sha512-x' },
      'node_modules/@esbuild/foreign': { version: '0.1.0', optional: true, os: [foreign], cpu: ['x64'] },
      'node_modules/@esbuild/arch': { version: '0.1.0', optional: true, cpu: [`!${process.arch}`] },
      'node_modules/opt': { version: '2.0.0', optional: true },
    },
  };
  const installed = { 'node_modules/x': '1.0.0', 'node_modules/opt': '2.0.0' };
  void (mkdirSync(path.join(dir, 'node_modules'), { recursive: true }), writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(lock)));
  const tree = (pkgs: Record<string, string>) => {
    for (const [k, version] of Object.entries(pkgs)) void (mkdirSync(path.join(dir, k), { recursive: true }), writeFileSync(path.join(dir, k, 'package.json'), JSON.stringify({ name: k.slice('node_modules/'.length), version })));
    writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), JSON.stringify({ name: 'a', lockfileVersion: 3, packages: Object.fromEntries(Object.entries(pkgs).map(([k, version]) => [k, { version }])) }));
  };
  void (tree(installed), assert.equal(installedTreeMatches(dir), true, 'other platforms’ optional packages are not installed here'), writeFileSync(path.join(dir, APP_MARKER), 'stale'));
  void (assert.equal(needsInstall(dir), false), rmSync(path.join(dir, 'node_modules', 'opt'), { recursive: true }), tree({ 'node_modules/x': '1.0.0' }), assert.equal(installedTreeMatches(dir), false), tree(installed));
  void (writeFileSync(path.join(dir, 'node_modules', 'x', 'package.json'), JSON.stringify({ name: 'x', version: '1.0.1' })), assert.equal(installedTreeMatches(dir), false));
});
test('the Markdown starter renders its button and hides its comment', (t) => {
  const { cards } = dirs(t);
  const file = initMarkdown(cards, 'Plan');
  const md = readFileSync(file, 'utf8');
  const html = renderMarkdownArtifact(md, { title: 'Plan' }).replace(/<script\b[\s\S]*?<\/script>/g, '');
  void (assert.match(html, /data-wb-action="approve"/), assert.match(html, /data-wb-ping="Approved"/), assert.doesNotMatch(html, /Hidden note|presses it|\[\/\/\]|action: approve/, 'the comment stays hidden'));
  assert.match(html, /Write here/);
});
test('init with a pending present: the first good build sends it through the presenter, a failing first build drops it', async (t) => {
  const sent: ServerMsg[] = [];
  let store: WhiteboardStore | undefined;
  const owner = { id: 'owner', dashboard: true, floor: 'f1', ws: { readyState: WebSocket.OPEN } } as unknown as Client;
  const presenter = createWhiteboardPresenter({
    subagents: { settings: { ...SUBAGENT_DEFAULTS } },
    companion: { on: true },
    clients: new Map([['owner', owner]]),
    sendTo: (_c, msg) => void sent.push(msg),
    hasCard: (_f, id) => !!(store && findCard(store.board, id)),
  });
  const notices: string[] = [];
  const s = stubStore(t, { onFirstBuild: (id, ok) => (ok ? Boolean(presenter.flushPending('f1', id)) : presenter.dropPending('f1', id)), notice: (_a, text) => void notices.push(text) });
  store = s.store;
  const floor = { id: 'f1', name: 'Main' };
  const by = { id: 'w1', name: 'Pixel', color: '#ff8800' };
  void (await s.store.apps.init({ card: 'c1', title: 'Good', folder: s.cards, author: PIXEL }), presenter.queuePending(floor, 'c1', by), assert.equal(sent.length, 0, 'nothing presents on the placeholder'));
  void (await waitFor(() => state(s.store) === 'ok', 10_000), assert.deepEqual(sent, [{ t: 'whiteboard.present', floor: 'f1', card: 'c1', by }]), writeFileSync(path.join(s.dir, 'build.sh'), 'exit 1\n'));
  void (await s.store.apps.init({ card: 'c2', title: 'Bad', folder: s.cards, author: PIXEL }), presenter.queuePending(floor, 'c2', by), await waitFor(() => state(s.store, 'c2') === 'failed', 10_000));
  void (assert.equal(sent.length, 1, 'a failed first build presents nothing'), assert.equal(presenter.dropPending('f1', 'c2'), false, 'and the pending present is gone'));
  assert.match(notices[0], /wasn't opened beside the owner/);
});
test('shared template cache primes npm ci once, clones node_modules into matching app cards with zero idle polling, and still runs npm ci when package-lock diverges', async (t) => {
  const { root, checkout, cards } = dirs(t);
  const stub = stubTemplate(root);
  const cacheDir = path.join(root, 'app-cache');
  const installs = path.join(root, 'install-count');
  writeFileSync(path.join(stub.dir, 'install.sh'), `echo x >> ${JSON.stringify(installs)}\nmkdir -p node_modules/pkg\necho '{"name":"pkg","version":"1.0.0"}' > node_modules/pkg/package.json\n`);
  const store = new WhiteboardStore(checkout, { linkDebounceMs: 20, apps: { templateDir: () => stub.dir, toolchain: stub.toolchain, cacheDir, limit: new JobLimit(2), debounceMs: 40 } });
  t.after(() => store.stop());
  const first = await store.apps.init({ card: 'c1', title: 'One', folder: cards, author: PIXEL });
  const second = await store.apps.init({ card: 'c2', title: 'Two', folder: cards, author: PIXEL });
  await waitFor(() => state(store, 'c1') === 'ok' && state(store, 'c2') === 'ok', 10_000, 'both cached app builds');
  assert.equal(store.linkPolling, false, 'healthy app links do not run background polling');
  if (process.platform === 'darwin') {
    const count = readFileSync(installs, 'utf8').trim().split('\n').length;
    void (assert.equal(count, 1, 'shared template cache ran npm ci only once across both cards'),
    assert.equal(args(first.dir).filter((a) => a.startsWith('ci')).length, 0),
    assert.equal(args(second.dir).filter((a) => a.startsWith('ci')).length, 0));
    // Each card has an independent node_modules directory (mutating one never mutates the other or cache).
    writeFileSync(path.join(first.dir, 'node_modules', 'only-in-one.txt'), 'local');
    assert.equal(existsSync(path.join(second.dir, 'node_modules', 'only-in-one.txt')), false);
    // Diverging package-lock.json triggers per-card npm ci.
    writeFileSync(path.join(second.dir, 'package-lock.json'), JSON.stringify({ name: 'stub', lockfileVersion: 3, packages: { '': {}, 'node_modules/extra': { version: '2.0.0' } } }));
    await waitFor(() => args(second.dir).some((a) => a.startsWith('ci')), 10_000, 'per-card npm ci on diverged lockfile');
    await waitFor(() => state(store, 'c2') === 'ok', 10_000, 'rebuild after diverged lockfile');
  }
});
