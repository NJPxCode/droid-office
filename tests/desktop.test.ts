import './helpers/neutral-shell.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { type ChildProcess, spawn } from 'node:child_process';
import http from 'node:http';
import * as nodeModule from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { glBackend, gpuReport } from '../src/desktop/gpu.ts';
import { companionEditMenu } from '../src/desktop/edit-menu.js';
import { companionNavigation, companionWindowOpenAction, linkAction } from '../src/desktop/links.ts';
import { forwardDesktopErrors, isOwnOffice, logTail, officeRestarter, ownOffice, probePort, startOffice } from '../src/desktop/office.js';
import { officeRuntime } from '../src/desktop/runtime.ts';
import { DEFAULT_PORT, defaultOfficeDir, isolatedPortOk, loadSettings, officeArgs, saveSettings, startedInProject } from '../src/desktop/settings.ts';
import { desktopEnv, fencedEnv, loginShellEnv, mergeEnv } from '../src/desktop/shell-path.ts';
import { formatStartupFailure, nativeModuleFailure, sharedTextureFailure } from '../src/desktop/startup-failure.js';
import { briefError, type UpdatePhase, updateBusy, updateView } from '../src/desktop/update-view.ts';
import { runAsNode } from '../src/server/workers.ts';
function tmp(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'desktop-test-'));
  return t.after(() => rmSync(dir, { recursive: true, force: true })), dir;
}
test('Restart and Change Office Folder share one restart and quit cancels reopening during checkout cleanup', async () => {
  let quitting = false;
  const events: string[] = [];
  let finish!: () => void;
  const restart = officeRestarter(
    async (keep) => {
      events.push(keep ? 'keep' : 'stop');
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
    async () => void events.push('open'),
    () => quitting,
  );
  const first = restart();
  await restart();
  await restart(async () => assert.fail('must not choose a folder while restarting'));
  finish();
  await first;
  assert.deepEqual(events, ['keep', 'open']);
  const next = restart(async () => true);
  await restart();
  quitting = true;
  finish();
  await next;
  assert.deepEqual(events, ['keep', 'open', 'stop']);
});
const listen = (handler: http.RequestListener): Promise<{ port: number; close: () => Promise<void> }> =>
  new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as AddressInfo).port, close: () => new Promise((r) => server.close(() => r())) }));
  });
async function freePort(): Promise<number> {
  const s = await listen(() => {});
  return await s.close(), s.port;
}
test('the login shell environment is read from between the markers, whatever the rc files print', () => {
  const B = '__DROID_OFFICE_ENV_BEGIN__';
  const E = '__DROID_OFFICE_ENV_END__';
  assert.deepEqual(fencedEnv(`Last login: today\nwelcome!\n${B}PATH=/a:/b\0NOTE=two\nlines\0EQ=a=b\0${E}\n`), { PATH: '/a:/b', NOTE: 'two\nlines', EQ: 'a=b' });
  void (assert.deepEqual(fencedEnv(`${B}OLD=1\0${E} ${B}NEW=2\0${E}`), { NEW: '2' }), assert.deepEqual(fencedEnv(`${B}=x\0no-equals\0BAD-NAME=1\0OK=\0${E}`), { OK: '' }));
  void (assert.equal(fencedEnv('no markers'), undefined), assert.equal(fencedEnv(`${B}PATH=/a:/b`), undefined), assert.equal(fencedEnv(`${B}${E}`), undefined));
});
test("the office gets the login shell's environment over the app's, with PATH merged and a UTF-8 locale", () => {
  const app = { PATH: '/usr/bin:/bin', HOME: '/home/me', XPC_SERVICE_NAME: 'app', EDITOR: 'nano' };
  const login = { PATH: '/opt/homebrew/bin:/usr/bin', HOME: '/home/me', JAVA_HOME: '/jdk', EDITOR: 'vim', PWD: '/tmp', OLDPWD: '/', SHLVL: '2', _: '/usr/bin/env' };
  const env = mergeEnv(app, login, '/home/me');
  void (assert.equal(env.JAVA_HOME, '/jdk'), assert.equal(env.EDITOR, 'vim'), assert.equal(env.XPC_SERVICE_NAME, 'app'));
  for (const k of ['PWD', 'OLDPWD', 'SHLVL', '_']) assert.equal(env[k], undefined, k);
  void (assert.ok(env.PATH?.startsWith('/opt/homebrew/bin:/usr/bin:/bin:/home/me/.local/bin:'), env.PATH), assert.equal(env.LANG, 'en_US.UTF-8'));
  void (assert.equal(mergeEnv({ ...app, LC_ALL: 'de_DE.UTF-8' }, undefined, '/home/me').LANG, undefined), assert.equal(mergeEnv(app, { LANG: 'fr_FR.UTF-8' }, '/home/me').LANG, 'fr_FR.UTF-8'));
  assert.ok(mergeEnv(app, undefined, '/home/me').PATH?.split(':').includes('/opt/homebrew/bin'));
});
test('a login shell answers with its environment, and a missing shell with nothing', async () => {
  const shell = process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh';
  const got = await loginShellEnv(shell);
  void (assert.ok(got?.PATH?.split(':').includes('/bin'), `got ${got?.PATH}`), assert.equal(await loginShellEnv('/no/such/shell'), undefined));
  const env = await desktopEnv({ SHELL: shell, PATH: '/usr/bin:/bin', DROID_OFFICE_TEST_MARK: 'kept' });
  void (assert.equal(env.DROID_OFFICE_TEST_MARK, 'kept'), assert.ok(env.PATH?.split(':').includes('/bin')));
});
test("the office's own pages stay in the app; other links open in the browser or nowhere", () => {
  const origin = 'http://localhost:4600';
  void (assert.equal(linkAction('http://localhost:4600/?floor=home', origin), 'app'), assert.equal(linkAction('https://github.com/nikships/droid-office/pull/1', origin), 'browser'));
  void (assert.equal(linkAction('http://localhost:3000/', origin), 'browser'), assert.equal(linkAction('mailto:someone@example.com', origin), 'browser'), assert.equal(linkAction('file:///etc/passwd', origin), 'ignore'));
  void (assert.equal(linkAction('javascript:alert(1)', origin), 'ignore'), assert.equal(linkAction('not a url', origin), 'ignore'));
});
test('settings survive a round trip and ignore what makes no sense', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'nested', 'settings.json');
  void (assert.deepEqual(loadSettings(file), {}), saveSettings(file, { officeDir: '/x/office', port: 4700, menuBarExplained: true, notify: false, mode: 'companion' }));
  assert.deepEqual(loadSettings(file), { officeDir: '/x/office', port: 4700, menuBarExplained: true, notify: false, mode: 'companion' });
  const companionBounds = { x: -900, y: 36, width: 870, height: 620, maximized: false, fullScreen: true };
  void (saveSettings(file, { mode: 'companion', companionBounds }), assert.deepEqual(loadSettings(file), { mode: 'companion', companionBounds }));
  void (writeFileSync(file, JSON.stringify({ mode: 'companion', companionBounds: { ...companionBounds, x: null } })), assert.deepEqual(loadSettings(file), { mode: 'companion' }));
  void (writeFileSync(file, JSON.stringify({ officeDir: 3, port: 99999, menuBarExplained: 'yes', notify: 'no', mode: 'both' })), assert.deepEqual(loadSettings(file), {}), writeFileSync(file, '{not json'));
  void (assert.deepEqual(loadSettings(file), {}), assert.equal(DEFAULT_PORT, 4600), assert.equal(defaultOfficeDir('/home/me'), path.join('/home/me', 'droid-office')));
});
test('an office opens the same way on every launch: as its home, unless it was started in it as a project', (t) => {
  const home = tmp(t);
  const plain = path.join(home, 'plain');
  const project = path.join(home, 'project');
  const takenOff = path.join(home, 'taken-off');
  const office = defaultOfficeDir(home);
  for (const d of [plain, project, takenOff, office]) mkdirSync(path.join(d, '.droid-office'), { recursive: true });
  void (writeFileSync(path.join(plain, '.droid-office', 'config.json'), '{}\n'), writeFileSync(path.join(plain, '.droid-office', 'floors.json'), JSON.stringify([{ id: 'home', dir: home }])));
  writeFileSync(path.join(project, '.droid-office', 'floors.json'), JSON.stringify([{ id: 'project', dir: project }]));
  writeFileSync(path.join(takenOff, '.droid-office', 'local-floor.json'), JSON.stringify({ dir: takenOff }));
  void (writeFileSync(path.join(office, '.droid-office', 'floors.json'), JSON.stringify([{ id: 'droid-office', dir: office }])), assert.equal(startedInProject(plain), false));
  void (assert.equal(startedInProject(project), true), assert.equal(startedInProject(takenOff), true), assert.equal(startedInProject(path.join(home, 'missing')), false));
  void (assert.deepEqual(officeArgs(plain, 4600, home), ['--home', plain, '--port', '4600']), assert.deepEqual(officeArgs(project, 4601, home), [project, '--port', '4601']));
  void (assert.deepEqual(officeArgs(takenOff, 4600, home), [takenOff, '--port', '4600']), assert.deepEqual(officeArgs(office, 4600, home), ['--home', office, '--port', '4600']));
});
test('a port is free, held by the office, or held by something else', async (t) => {
  const office = await listen((_req, res) => res.end('<!doctype html><title>Droid Office</title>'));
  const other = await listen((_req, res) => res.end('<title>Something else</title>'));
  void (t.after(() => Promise.all([office.close(), other.close()])), assert.equal(await probePort(office.port), 'office'), assert.equal(await probePort(other.port), 'other'));
  assert.equal(await probePort(await freePort()), 'free');
});
function fakeCli(dir: string, behaviour: 'serve' | 'fail'): string {
  const file = path.join(dir, `fake-cli-${behaviour}.mjs`);
  writeFileSync(
    file,
    behaviour === 'fail'
      ? `console.log('port taken'); process.exit(1);\n`
      : `import http from 'node:http';
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
console.log('args ' + process.argv.slice(2).join(' ') + ' node-mode ' + process.env.ELECTRON_RUN_AS_NODE);
if (process.send) process.on('message', (message) => process.send(message));
const server = http.createServer((_q, r) => r.end('<title>Droid Office</title>')).listen(port, '127.0.0.1');
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {
  if (process.argv.includes('--drain')) {
    process.send({ t: 'office.drainingHires' });
    process.once('message', () => process.exit(0));
    return;
  }
  console.log('stopped by ' + sig); server.close(); process.exit(0);
});
`,
  );
  return file;
}
test('desktop quit gives a pending Git checkout time to roll back before killing the daemon', async (t) => {
  const dir = tmp(t);
  const port = await freePort();
  let child!: ChildProcess;
  const office = await startOffice({
    runtime: process.execPath,
    cli: fakeCli(dir, 'serve'),
    args: ['--port', String(port), '--drain'],
    port,
    env: process.env,
    log: path.join(dir, 'office.log'),
    onSpawn: (c) => {
      child = c;
    },
  });
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const draining = once(child, 'message', { signal: AbortSignal.timeout(5000) });
  const stop = office.stop(true);
  await draining;
  assert.equal(office.stop(false), stop);
  t.mock.timers.tick(61_000);
  child.send('finished');
  await stop;
  assert.equal(await office.exited, 0);
});
test('an office that exits as it starts is reported with the end of its log', async (t) => {
  const dir = tmp(t);
  const port = await freePort();
  const log = path.join(dir, 'office.log');
  await assert.rejects(startOffice({ runtime: process.execPath, cli: fakeCli(dir, 'fail'), args: [], port, env: process.env, log }), /stopped as it started \(exit 1\)[\s\S]*port taken/);
  void (assert.equal(logTail(log), 'port taken'), assert.equal(logTail(path.join(dir, 'missing.log')), ''));
});
test('an office the app started before is recognised by its command line, whatever its arguments', () => {
  const runtime = '/Applications/Droid Office.app/Contents/Frameworks/Droid Office Helper.app/Contents/MacOS/Droid Office Helper';
  const cli = '/Applications/Droid Office.app/Contents/Resources/app/bin/droid-office.js';
  void (assert.equal(isOwnOffice(`${runtime} ${cli} /Users/me --port 4600`, runtime, cli), true), assert.equal(isOwnOffice(`${runtime} ${cli}`, runtime, cli), true));
  void (assert.equal(isOwnOffice(`node bin/droid-office.js /Users/me --port 4600`, runtime, cli), false, 'a checkout run by hand is not the app’s'), assert.equal(isOwnOffice(`${runtime} ${cli}.bak --port 4600`, runtime, cli), false));
});
test('an office the app left running is found on its port and stopped with the signal that keeps its workers', async (t) => {
  const dir = tmp(t);
  const port = await freePort();
  const cli = fakeCli(dir, 'serve');
  const log = path.join(dir, 'orphan.log');
  const out = openSync(log, 'w');
  const orphan = spawn(process.execPath, [cli, '--port', String(port)], { stdio: ['ignore', out, out], detached: true });
  void (closeSync(out), orphan.unref(), t.after(() => void (orphan.exitCode === null && orphan.kill('SIGKILL'))));
  while ((await probePort(port)) !== 'office') await new Promise((r) => setTimeout(r, 20));
  void (assert.equal(await ownOffice({ port, runtime: process.execPath, cli: path.join(dir, 'other-cli.mjs') }), undefined, 'another program on the port is left alone'),
  assert.equal(await ownOffice({ port: await freePort(), runtime: process.execPath, cli }), undefined));
  const own = await ownOffice({ port, runtime: process.execPath, cli, pollMs: 20 });
  if (!own) return assert.fail('the orphaned office was not recognised');
  assert.equal(own.url, `http://localhost:${port}/`);
  const stop = own.stop(true);
  assert.equal(own.stop(false), stop);
  await stop;
  void (assert.equal(await own.exited, null), assert.equal(await probePort(port), 'free'), assert.match(readFileSync(log, 'utf8'), /stopped by SIGTERM/));
});
test('commands written for workers run Electron as Node only under the Mac app', () => {
  assert.deepEqual(runAsNode({ ...process.versions, electron: '44.5.1' }), { sh: 'ELECTRON_RUN_AS_NODE=1 ', cmd: 'set "ELECTRON_RUN_AS_NODE=1" & ' });
  const { electron: _, ...plainNode } = process.versions as NodeJS.ProcessVersions & { electron?: string };
  assert.deepEqual(runAsNode(plainNode as NodeJS.ProcessVersions), { sh: '', cmd: '' });
});
test('a failed control-channel setup stops the spawned office instead of leaking it', async (t) => {
  const dir = tmp(t);
  const port = await freePort();
  let spawned: import('node:child_process').ChildProcess | undefined;
  await assert.rejects(
    startOffice({
      runtime: process.execPath,
      cli: fakeCli(dir, 'serve'),
      args: ['--port', String(port)],
      port,
      env: process.env,
      log: path.join(dir, 'failed-control.log'),
      onSpawn: (child) => {
        spawned = child;
        throw new Error('Control setup failed');
      },
    }),
    /Control setup failed/,
  );
  void (assert.ok(spawned?.killed), assert.equal(await probePort(port), 'free'));
});
export const app = { exit: (_code: number) => {}, getPath: () => '' };
export const dialog = { showMessageBoxSync: () => {} };
test('presenter failures send the full reason and original stack over the office IPC without changing the startup log or exit', { skip: !nodeModule.registerHooks }, async (t) => {
  const dir = tmp(t);
  t.mock.method(app, 'getPath', () => dir);
  const exit = t.mock.method(app, 'exit');
  const hooks = nodeModule.registerHooks({
    resolve(specifier, context, next) {
      return specifier === 'electron' ? { url: import.meta.url, shortCircuit: true } : next(specifier, context);
    },
  });
  const { failStartup, StartupAborted } = await import('../src/desktop/startup.js').finally(() => hooks.deregister());
  const port = await freePort();
  let child!: ChildProcess;
  const office = await startOffice({
    runtime: process.execPath,
    cli: fakeCli(dir, 'serve'),
    args: ['--port', String(port)],
    port,
    env: process.env,
    log: path.join(dir, 'office.log'),
    onSpawn: (c) => void ((child = c), forwardDesktopErrors(c)),
  });
  t.after(() => office.stop(true));
  const error = new Error(`Metal refused a frame\n${'x'.repeat(1024)}`);
  for (const failure of [nativeModuleFailure(error), sharedTextureFailure(`submit: ${error.message}`, error)]) {
    const reply = once(child, 'message', { signal: AbortSignal.timeout(5000) });
    assert.throws(() => failStartup(failure), StartupAborted);
    const [message] = await reply;
    assert.deepEqual(message, { t: 'desktop.error', surface: 'mac', kind: failure.kind, reason: formatStartupFailure(failure), stack: error.stack });
    assert.ok(message.reason.includes(error.message));
  }
  assert.doesNotMatch(readFileSync(path.join(dir, 'startup.log'), 'utf8'), /\n +at /);
  await office.stop(true);
  assert.throws(() => failStartup(sharedTextureFailure('no texture')), StartupAborted);
  assert.deepEqual(
    exit.mock.calls.map((c) => c.arguments),
    [[1], [1], [1]],
  );
});
test('the Mac app runs its office on the helper binary, which has no Dock icon, and falls back to Electron itself', () => {
  const main = '/Applications/Droid Office.app/Contents/MacOS/Droid Office';
  const helper = '/Applications/Droid Office.app/Contents/Frameworks/Droid Office Helper.app/Contents/MacOS/Droid Office Helper';
  void (assert.equal(
    officeRuntime(main, 'darwin', (p) => p === helper),
    helper,
  ),
  assert.equal(
    officeRuntime(main, 'darwin', () => false),
    main,
  ),
  assert.equal(
    officeRuntime(main, 'win32', () => true),
    main,
  ));
  assert.equal(
    officeRuntime('/usr/local/bin/node', 'darwin', () => true),
    '/usr/local/bin/node',
  );
});
test('the update window offers an update, then shows its download and the restart, in one flow', () => {
  const available = updateView({ kind: 'available', version: '0.2.5' }, '0.2.1');
  void (assert.equal(available.title, 'Droid Office 0.2.5 is available'), assert.match(available.detail!, /You have 0\.2\.1/));
  void (assert.deepEqual(
    available.buttons.map((b) => [b.action, b.label, Boolean(b.primary)]),
    [
      ['later', 'Later', false],
      ['install', 'Install and Restart', true],
    ],
  ),
  assert.equal(available.escape, 'later'));
  assert.equal(available.progress, undefined);
  const starting = updateView({ kind: 'downloading', version: '0.2.5', transferred: 0, total: 0 }, '0.2.1');
  void (assert.equal(starting.progress, 0), assert.equal(starting.detail, 'Starting the download…'));
  const halfway = updateView({ kind: 'downloading', version: '0.2.5', transferred: 49_200_000, total: 98_400_000 }, '0.2.1');
  void (assert.equal(halfway.progress, 0.5), assert.equal(halfway.detail, '49.2 MB of 98.4 MB (50%)'), assert.deepEqual(halfway.buttons, [{ action: 'cancel', label: 'Cancel' }]), assert.equal(halfway.escape, 'cancel'));
  assert.equal(updateView({ kind: 'downloading', version: '0.2.5', transferred: 120, total: 100 }, '0.2.1').progress, 1);
  for (const kind of ['preparing', 'restarting'] as const) {
    const view = updateView({ kind, version: '0.2.5' }, '0.2.1');
    void (assert.equal(view.progress, 'indeterminate', kind), assert.deepEqual(view.buttons, [], kind), assert.equal(view.escape, undefined, kind));
  }
});
test('a manual check says what it found in the same window', () => {
  const checking = updateView({ kind: 'checking' }, '0.2.1');
  void (assert.equal(checking.progress, 'indeterminate'), assert.equal(checking.escape, 'close'), assert.equal(updateView({ kind: 'latest' }, '0.2.1').detail, 'Droid Office 0.2.1 is the newest version.'));
  assert.equal(updateView({ kind: 'unpackaged' }, '0.2.1').buttons[0]!.action, 'close');
  const checkFailed = updateView({ kind: 'error', during: 'check', message: 'offline' }, '0.2.1');
  void (assert.equal(checkFailed.title, "Couldn't check for updates"),
  assert.equal(checkFailed.detail, 'offline'),
  assert.deepEqual(
    checkFailed.buttons.map((b) => b.action),
    ['close', 'retry'],
  ));
  assert.equal(updateView({ kind: 'error', during: 'download', version: '0.2.5', message: 'reset' }, '0.2.1').title, "Droid Office 0.2.5 didn't install");
  const busy: UpdatePhase[] = [{ kind: 'checking' }, { kind: 'downloading', version: '1', transferred: 0, total: 0 }, { kind: 'preparing', version: '1' }, { kind: 'restarting', version: '1' }];
  for (const phase of busy) assert.equal(updateBusy(phase), true, phase.kind);
  void (assert.equal(updateBusy({ kind: 'available', version: '1' }), false), assert.equal(updateBusy({ kind: 'latest' }), false));
});
test('update errors are cut to their first line for the window', () => {
  assert.equal(briefError('HttpError: 404\n"method: GET url: https://example.test"\nHeaders: {…}'), 'HttpError: 404');
  void (assert.equal(briefError('\n\n  net::ERR_INTERNET_DISCONNECTED  \n'), 'net::ERR_INTERNET_DISCONNECTED'), assert.equal(briefError(''), 'Unknown error'));
  const long = briefError('x'.repeat(500));
  void (assert.equal(long.length, 240), assert.ok(long.endsWith('…')));
});
const GPU_INFO = {
  auxAttributes: {
    displayType: 'ANGLE_METAL',
    glImplementationParts: '(gl=egl-angle,angle=metal)',
    glRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Pro, Version 26.7.1 (Build 25G241))',
    glVersion: 'OpenGL ES 3.0 (ANGLE 2.1.28489 git hash: e71c7344f185)',
    inProcessGpu: false,
    maxMsaaSamples: '8',
    sandboxed: true,
    skiaBackendType: 'GraphiteDawnMetal',
  },
  gpuDevice: [
    {
      active: true,
      deviceId: 0,
      deviceString: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Pro, Version 26.7.1 (Build 25G241))',
      driverVendor: 'Apple',
      driverVersion: '26.7.1',
      gpuPreference: 0,
      vendorId: 4203,
      vendorString: 'Google Inc. (Apple)',
    },
  ],
  machineModelName: 'Mac',
};
const GPU_STATUS = { webgl: 'enabled', gpu_compositing: 'enabled', webgpu: 'enabled', skia_graphite: 'enabled_on' };
test('the GPU report says which GPU and which WebGL backend the app draws with', () => {
  assert.equal(
    gpuReport(GPU_INFO, GPU_STATUS, new Date('2026-10-13T12:00:00Z')),
    [
      'Droid Office GPU report, 2026-10-13T12:00:00.000Z',
      'GPU: ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Pro, Version 26.7.1 (Build 25G241))',
      'WebGL backend: ANGLE on Metal (gl=egl-angle,angle=metal), display ANGLE_METAL',
      'Compositor: Skia GraphiteDawnMetal',
      'GL: OpenGL ES 3.0 (ANGLE 2.1.28489 git hash: e71c7344f185)',
      'Driver: 26.7.1',
      'Max MSAA samples: 8',
      'GPU process: its own, sandboxed',
      'Machine: Mac',
      'Features:',
      '  gpu_compositing: enabled',
      '  skia_graphite: enabled_on',
      '  webgl: enabled',
      '  webgpu: enabled',
      '',
    ].join('\n'),
  );
});
test('the GPU report copes with what basic info and a missing GPU process leave out', () => {
  void (assert.equal(glBackend('(gl=none,angle=none)'), undefined), assert.equal(glBackend('(gl=egl-angle,angle=swiftshader)'), 'ANGLE on swiftshader'), assert.equal(glBackend('(gl=desktop-gl)'), 'desktop-gl'));
  assert.equal(glBackend(undefined), undefined);
  const report = gpuReport(null, {}, new Date(0));
  void (assert.match(report, /^GPU: unknown$/m), assert.match(report, /^WebGL backend: unknown$/m), assert.doesNotMatch(report, /Features:/));
});
test('a run with its own userData attaches only to a running office, never on the default port', () => {
  void (assert.equal(isolatedPortOk(4677, 'office'), true), assert.equal(isolatedPortOk(4677, 'free'), false), assert.equal(isolatedPortOk(4677, 'other'), false));
  assert.equal(isolatedPortOk(DEFAULT_PORT, 'office'), false);
});
test('companion navigation cannot escape into files, custom schemes or other office endpoints', () => {
  const origin = 'http://localhost:4600/';
  for (const url of ['http://localhost:4600/dashboard', 'http://localhost:4600/dashboard#worker=lead']) assert.equal(companionNavigation(url, origin), 'allow');
  for (const url of ['https://example.com/', 'mailto:owner@example.com', 'http://example.com/']) assert.equal(companionNavigation(url, origin), 'external');
  for (const url of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'droid-office://thread/a?floor=b',
    'http://localhost:4600/',
    'http://localhost:4600/api/status',
    'http://localhost:4600/dashboard?d=token',
    'http://user:pass@localhost:4600/dashboard',
    'not a URL',
  ])
    assert.equal(companionNavigation(url, origin), 'deny', url);
});
test('companion new-window links allow the default browser or mail handler, even on the office origin', () => {
  const officeUrl = 'http://localhost:4600/';
  for (const url of ['http://localhost:4600/dashboard', 'http://localhost:4600/dashboard?d=link', 'http://example.com/', 'https://example.com/', 'mailto:owner@example.com'])
    assert.equal(companionWindowOpenAction(url, officeUrl), 'browser');
  for (const url of ['file:///tmp/file', 'javascript:void(0)', 'droid-office://thread/a', 'https://user@example.com', 'https://:pass@example.com', '/dashboard', 'bad URL'])
    assert.equal(companionWindowOpenAction(url, officeUrl), 'ignore', url);
});
test('the companion Edit menu uses the focused native edit roles instead of fixed target callbacks', () => {
  const menu = companionEditMenu();
  assert.equal(menu.label, 'Edit');
  assert.deepEqual(menu.submenu, [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'delete' }, { role: 'selectAll' }]);
});
