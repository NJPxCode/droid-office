import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { OfficeShell } from '../src/server/office-shell.js';
import { PTY_PROTOCOL, PtyHost, type Pty, type PtyExit } from '../src/server/ptys.js';
import { ServerTerminal } from '../src/server/screen.js';
import { WorkerManager } from '../src/server/workers.js';
import { TERMINAL_CHECKPOINT_FORMAT } from '../src/shared/terminal-snapshot.js';
function tmpDir(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'droid-office-ghostty-pty-'));
  return mkdirSync(path.join(dir, '.droid-office'), { recursive: true }), t.after(() => rmSync(dir, { recursive: true, force: true })), dir;
}
class FakeHostedPty implements Pty {
  readonly id = 'hosted-1';
  readonly pid = 4242;
  private dataCbs: ((data: string) => void)[] = [];
  private resizeCbs: ((cols: number, rows: number) => void)[] = [];
  private exitCbs: ((e: PtyExit) => void)[] = [];
  readonly resizeCalls: [number, number][] = [];
  write(_data: string) {}
  resize(cols: number, rows: number) {
    this.resizeCalls.push([cols, rows]);
  }
  kill() {}
  onData(cb: (data: string) => void) {
    this.dataCbs.push(cb);
  }
  onResize(cb: (cols: number, rows: number) => void) {
    this.resizeCbs.push(cb);
  }
  onExit(cb: (e: PtyExit) => void) {
    this.exitCbs.push(cb);
  }
  pushData(data: string) {
    for (const cb of this.dataCbs) cb(data);
  }
  pushResized(cols: number, rows: number) {
    for (const cb of this.resizeCbs) cb(cols, rows);
  }
}
class FakeLocalPty implements Pty {
  readonly pid = 4243;
  private dataCbs: ((data: string) => void)[] = [];
  private exitCbs: ((e: PtyExit) => void)[] = [];
  readonly resizeCalls: [number, number][] = [];
  write(_data: string) {}
  resize(cols: number, rows: number) {
    this.resizeCalls.push([cols, rows]);
  }
  kill() {}
  onData(cb: (data: string) => void) {
    this.dataCbs.push(cb);
  }
  onExit(cb: (e: PtyExit) => void) {
    this.exitCbs.push(cb);
  }
  pushData(data: string) {
    for (const cb of this.dataCbs) cb(data);
  }
}
const fakeHost = (pty: Pty): PtyHost => ({ ready: async () => {}, spawn: () => pty, attach: async () => undefined, close: () => {} }) as unknown as PtyHost;
test('PTY_PROTOCOL refreshes detached hosts for the graphics anchor handlers', () => void assert.equal(PTY_PROTOCOL, 9));
test('WorkerManager orders hosted mirror resize and events.resize at the host resized boundary, while local PTYs stay synchronous', async (t) => {
  const hostedDir = tmpDir(t);
  const hostedPty = new FakeHostedPty();
  const hostedLog: string[] = [];
  const hostedMgr = new WorkerManager(
    hostedDir,
    path.join(hostedDir, '.droid-office'),
    'droid',
    [],
    { url: 'http://127.0.0.1:0', token: 'tok' },
    {
      update: () => {},
      remove: () => {},
      data: (_id, data, targets) => hostedLog.push(`data:${data}:${targets.join(',')}`),
      resize: (_id, cols, rows, targets) => hostedLog.push(`resize:${cols}x${rows}:${targets.join(',')}`),
      screen: () => {},
      toast: () => {},
    },
    undefined,
    undefined,
    undefined,
    true,
  );
  void (t.mock.method(hostedMgr.terminals, 'spawn', () => hostedPty), t.after(() => hostedMgr.shutdown()));
  const info = hostedMgr.spawn('desk-1', 'owner', undefined, false, 'shell');
  assert.notEqual(typeof info, 'string');
  if (typeof info === 'string') return;
  const initialSnap = hostedMgr.attach(info.id, 'client-a');
  assert.equal(initialSnap?.format, TERMINAL_CHECKPOINT_FORMAT);
  const oldCols = initialSnap!.cols;
  const oldRows = initialSnap!.rows;
  void (hostedMgr.resize(info.id, 90, 24), assert.deepEqual(hostedPty.resizeCalls, [[90, 24]]), assert.deepEqual(hostedLog, [], 'hosted resize does not emit before host resized acknowledgement'));
  void (assert.equal(hostedMgr.attach(info.id, 'client-b')?.cols, oldCols, 'mirror keeps old grid until host ack arrives'), hostedPty.pushData('before'), hostedPty.pushResized(90, 24), hostedPty.pushData('after'));
  assert.deepEqual(hostedLog, ['data:before:client-a,client-b', 'resize:90x24:client-a,client-b', 'data:after:client-a,client-b']);
  const afterSnap = hostedMgr.attach(info.id, 'client-c');
  void (assert.equal(afterSnap?.format, TERMINAL_CHECKPOINT_FORMAT), assert.deepEqual([afterSnap?.cols, afterSnap?.rows], [90, 24]));
  const localDir = tmpDir(t);
  const localPty = new FakeLocalPty();
  const localLog: string[] = [];
  const localMgr = new WorkerManager(
    localDir,
    path.join(localDir, '.droid-office'),
    'droid',
    [],
    { url: 'http://127.0.0.1:0', token: 'tok' },
    {
      update: () => {},
      remove: () => {},
      data: (_id, data, targets) => localLog.push(`data:${data}:${targets.join(',')}`),
      resize: (_id, cols, rows, targets) => localLog.push(`resize:${cols}x${rows}:${targets.join(',')}`),
      screen: () => {},
      toast: () => {},
    },
    undefined,
    undefined,
    undefined,
    true,
  );
  void (t.mock.method(localMgr.terminals, 'spawn', () => localPty), t.after(() => localMgr.shutdown()));
  const localInfo = localMgr.spawn('desk-1', 'owner', undefined, false, 'shell');
  assert.notEqual(typeof localInfo, 'string');
  if (typeof localInfo === 'string') return;
  void (localMgr.attach(localInfo.id, 'client-1'), localMgr.resize(localInfo.id, 88, 22), localPty.pushData('post'), assert.deepEqual(localLog, ['resize:88x22:client-1', 'data:post:client-1']));
  void (assert.equal(localMgr.attach(localInfo.id, 'client-2')?.cols, 88), assert.equal(localMgr.attach(localInfo.id, 'client-2')?.rows, 22), assert.equal(oldRows > 0, true));
});
test('real PtyHost delivers binary ghostty-v1 checkpoints on adopt and streams ordered resized events', async (t) => {
  const dir = tmpDir(t);
  const dataDir = path.join(dir, '.droid-office');
  const host1 = new PtyHost(dataDir, () => {});
  let host2: PtyHost | undefined;
  t.after(() => void (host2?.stop(), host1.stop()));
  const ok1 = await host1.connect();
  assert.equal(ok1, true, 'connected to live ptyhost');
  const script = `
    process.stdout.write('\\x1b[?1006hREADY\\r\\n');
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => {
      if (d.includes('EXIT')) process.exit(0);
      process.stdout.write('ECHO:' + d.trim() + '\\r\\n');
    });
  `;
  const pty1 = host1.spawn({
    file: process.execPath,
    args: ['-e', script],
    cwd: dir,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_V8_COVERAGE')), ELECTRON_RUN_AS_NODE: '1' } as Record<string, string>,
    cols: 80,
    rows: 20,
  });
  assert.ok(pty1.id, 'hosted PTY has a persistent session id');
  const events: string[] = [];
  let sawReady!: () => void;
  const readyP = new Promise<void>((r) => void (sawReady = r));
  let sawResized!: () => void;
  const resizedP = new Promise<void>((r) => void (sawResized = r));
  void (pty1.onResize?.((cols, rows) => void (events.push(`resized:${cols}x${rows}`), sawResized())),
  pty1.onData((d) => {
    events.push(`data:${d}`);
    if (d.includes('READY')) sawReady();
  }),
  await readyP);
  void (pty1.resize(92, 26), await resizedP, assert.ok(events.includes('resized:92x26'), 'real PtyHost emits ordered resized acknowledgement'));
  const id = pty1.id!;
  void (host1.detach(), (host2 = new PtyHost(dataDir, () => {})));
  const ok2 = await host2.connect();
  assert.equal(ok2, true, 'reconnected to existing detached ptyhost');
  const adopted = await host2.attach(id);
  void (assert.ok(adopted, 'session survives reconnect'), assert.equal(adopted.snapshot.format, TERMINAL_CHECKPOINT_FORMAT), assert.deepEqual([adopted.cols, adopted.rows], [92, 26]));
  assert.deepEqual([adopted.snapshot.cols, adopted.snapshot.rows], [92, 26]);
  const mirror = new ServerTerminal({ cols: adopted.cols, rows: adopted.rows });
  void (t.after(() => mirror.dispose()), mirror.restore(adopted.snapshot), assert.equal(mirror.core.getMode(1006), true, 'SGR mouse mode survives real PtyHost binary checkpoint'));
  let sawEcho!: () => void;
  const echoP = new Promise<void>((r) => void (sawEcho = r));
  let suffix = '';
  void (adopted.pty.onData((d) => {
    void ((suffix += d), mirror.write(d));
    if (suffix.includes('ECHO:PING')) sawEcho();
  }),
  adopted.pty.write('PING\n'),
  await echoP);
  void (assert.equal(suffix.includes('READY'), false, 'suffix contains only post-checkpoint bytes with zero duplicate gap'), adopted.pty.write('EXIT\n'));
});
test('an off-floor preview taken between broadcasts receives a row that changes back', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const dir = tmpDir(t);
  const pty = new FakeHostedPty();
  const lines: string[] = [];
  const manager = new WorkerManager(
    dir,
    path.join(dir, '.droid-office'),
    'droid',
    [],
    { url: 'http://127.0.0.1:0', token: 'tok' },
    {
      update() {},
      remove() {},
      data() {},
      toast() {},
      screen: (_id, frame) => lines.push(JSON.stringify(frame.lines)),
    },
  );
  t.after(() => manager.shutdown());
  t.mock.method(manager.terminals, 'spawn', () => pty);
  const worker = manager.spawn('desk-1', 'owner', undefined, false, 'shell');
  assert.ok(typeof worker !== 'string');
  pty.pushData('menu A');
  t.mock.timers.tick(250);
  assert.match(lines[0], /menu A/);
  pty.pushData('\rmenu B');
  assert.match(JSON.stringify(manager.fullScreen(worker.id)?.lines), /menu B/);
  pty.pushData('\rmenu A');
  t.mock.timers.tick(250);
  assert.match(lines[1], /menu A/);
});
test('Boss Shell skips unwatched previews without interrupting output or reusing a stale delta', async (t) => {
  const dir = tmpDir(t);
  const pty = new FakeHostedPty();
  let watching = true;
  const frames: boolean[] = [];
  const stream: string[] = [];
  const shell = new OfficeShell(dir, path.join(dir, '.droid-office'), fakeHost(pty), {
    previewNeeded: () => watching,
    screen: (frame) => frames.push(frame.full),
    data: (chunk) => stream.push(chunk),
  });
  t.after(() => shell.shutdown(false));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await shell.start();
  shell.attach('reader');
  const write = (text: string) => {
    pty.pushData(text);
    t.mock.timers.tick(250);
  };
  write('first');
  watching = false;
  write('\rsecond');
  write(' line');
  assert.deepEqual(frames, [true]);
  assert.equal(stream.join(''), 'first\rsecond line');
  watching = true;
  assert.match(JSON.stringify(shell.fullScreen()?.lines), /second line/);
  write('\rfirst\x1b[K');
  write(' again');
  assert.deepEqual(frames, [true, true, false]);
  pty.pushData('\rintermediate');
  assert.match(JSON.stringify(shell.fullScreen()?.lines), /intermediate/);
  write('\rfirst again\x1b[K');
  assert.deepEqual(frames, [true, true, false, true]);
});
test('Boss Shell shutdown flushes new output even while an older checkpoint is saving', async (t) => {
  const dir = tmpDir(t);
  const data = path.join(dir, '.droid-office');
  const pty = new FakeHostedPty();
  const shell = new OfficeShell(dir, data, fakeHost(pty), { screen() {}, data() {} });
  t.after(() => shell.shutdown(false));
  await shell.start();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  pty.pushData('history\r\n'.repeat(300));
  t.mock.timers.tick(15_000);
  pty.pushData('last command');
  shell.shutdown(true);
  const saved = () => readFileSync(path.join(data, 'shell.ansi'), 'utf8');
  assert.match(saved(), /last command/);
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.match(saved(), /last command/);
});
test('Boss Shell keeps the newest periodic save after clearing a large history', async (t) => {
  const dir = tmpDir(t);
  const data = path.join(dir, '.droid-office');
  const pty = new FakeHostedPty();
  const shell = new OfficeShell(dir, data, fakeHost(pty), { screen() {}, data() {} });
  t.after(() => shell.shutdown(false));
  await shell.start();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  pty.pushData('history\r\n'.repeat(300));
  t.mock.timers.tick(15_000);
  pty.pushData('\x1b[3J\x1b[2J\x1b[Hnew screen');
  t.mock.timers.tick(15_000);
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.match(readFileSync(path.join(data, 'shell.ansi'), 'utf8'), /new screen/);
});
test('OfficeShell orders hosted mirror resize and events.resize at the host resized boundary, while local PTYs stay synchronous', async (t) => {
  const hostedDir = tmpDir(t);
  const hostedPty = new FakeHostedPty();
  const hostedLog: string[] = [];
  const hostedShell = new OfficeShell(hostedDir, path.join(hostedDir, '.droid-office'), fakeHost(hostedPty), {
    screen: () => {},
    data: (data, targets) => hostedLog.push(`data:${data}:${targets.join(',')}`),
    resize: (cols, rows, targets) => hostedLog.push(`resize:${cols}x${rows}:${targets.join(',')}`),
  });
  void (t.after(() => hostedShell.shutdown()), await hostedShell.start());
  const snap0 = hostedShell.attach('c1');
  assert.equal(snap0?.format, TERMINAL_CHECKPOINT_FORMAT);
  const startCols = snap0!.cols;
  void (hostedShell.resize(100, 30), assert.deepEqual(hostedPty.resizeCalls, [[100, 30]]), assert.deepEqual(hostedLog, []), assert.equal(hostedShell.attach('c2')?.cols, startCols), hostedPty.pushData('old'));
  void (hostedPty.pushResized(100, 30), hostedPty.pushData('new'), assert.deepEqual(hostedLog, ['data:old:c1,c2', 'resize:100x30:c1,c2', 'data:new:c1,c2']), assert.equal(hostedShell.attach('c3')?.cols, 100));
  const localDir = tmpDir(t);
  const localPty = new FakeLocalPty();
  const localLog: string[] = [];
  const localShell = new OfficeShell(localDir, path.join(localDir, '.droid-office'), fakeHost(localPty), {
    screen: () => {},
    data: (data, targets) => localLog.push(`data:${data}:${targets.join(',')}`),
    resize: (cols, rows, targets) => localLog.push(`resize:${cols}x${rows}:${targets.join(',')}`),
  });
  void (t.after(() => localShell.shutdown()), await localShell.start(), localShell.attach('c1'), localShell.resize(96, 28), localPty.pushData('next'), assert.deepEqual(localLog, ['resize:96x28:c1', 'data:next:c1']));
  assert.equal(localShell.attach('c2')?.cols, 96);
});
