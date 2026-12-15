import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { watch } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { writeFakeNode } from './helpers/fake-node.js';
import { WorkerLabels, type LabelWorker } from '../src/server/worker-labels.js';
import { labelEnvironment, LabelModelError, labelValue, parseLabel, WorkerLabelModel, type LabelInput } from '../src/server/worker-label-model.js';
import { WORKER_LABEL_DEFAULTS, type WorkerLabelSettings } from '../src/shared/worker-labels.js';
import type { WorkerTask } from '../src/shared/protocol.js';
const task: WorkerTask = { name: 'Worker Conversation Labels', summary: 'Checking final updates', generated: true };
function rig(t: TestContext, manual = false, reading?: (source: { sessionId: string }) => Promise<void>) {
  let now = 1_000_000;
  let settings = { ...WORKER_LABEL_DEFAULTS };
  let workers: LabelWorker[] = [];
  const text = new Map<string, string>();
  const calls: { input: LabelInput; signal: AbortSignal; resolve: (task: WorkerTask) => void; reject: (error: Error) => void }[] = [];
  const applied: WorkerTask[] = [];
  let reads = 0;
  const idle: (() => void)[] = [];
  const service = new WorkerLabels({
    settings: () => settings,
    workers: () => workers,
    read: async (source) => (reads++, await reading?.(source), await new Promise<void>((resolve) => setTimeout(resolve, Math.floor(Math.random() * 4))), text.get(source.sessionId)),
    generate: (input, _settings, signal) =>
      new Promise((resolve, reject) => {
        calls.push({ input, signal, resolve, reject });
        if (!manual) resolve({ ...task });
      }),
    now: () => now,
    changed: (state) => {
      if (!state.running) for (const done of idle.splice(0)) done();
    },
  });
  t.after(() => service.stop());
  return {
    service,
    calls,
    text,
    applied,
    reads: () => reads,
    advance: (ms: number) => void (now += ms),
    settings: (next: Partial<WorkerLabelSettings>) => void ((settings = { ...settings, ...next }), service.settingsChanged()),
    workers: (next: LabelWorker[]) => void (workers = next),
    worker: (id = 'floor:worker', sessionId = 'session') => {
      const w: LabelWorker = { id, sessionId, cwd: '/project', epoch: 0, status: 'working', apply: (value) => void (applied.push(value), (w.task = value)) };
      return workers.push(w), text.set(sessionId, 'user: Fix final updates\n\nassistant: Checking final updates'), w;
    },
    idle: () => (service.state().running ? new Promise<void>((resolve) => idle.push(resolve)) : Promise.resolve()),
  };
}
test('one global fair queue limits all floors to two calls and coalesces workers', async (t) => {
  const r = rig(t, true);
  void (r.worker('first:a', 'a'), r.worker('second:b', 'b'), r.worker('third:c', 'c'), await r.service.tick(), assert.equal(r.calls.length, 2), assert.equal(r.service.state().queued, 1), await r.service.tick());
  assert.equal(r.calls.length, 2, 'no duplicate calls while either worker is running');
  const done = r.idle();
  void (r.calls[0].resolve(task),
  r.calls[1].resolve(task),
  await new Promise<void>((resolve) => {
    const check = () => (r.calls.length === 3 ? resolve() : setImmediate(check));
    check();
  }),
  r.calls[2].resolve(task));
  void (await done, assert.equal(r.applied.length, 3), assert.equal(r.service.state().queued, 0));
});
test('a queue slot opening during an async scan cannot requeue the now-running worker', async (t) => {
  let pause = false;
  let started!: () => void;
  let release!: () => void;
  const reading = new Promise<void>((resolve) => void (started = resolve));
  const blocked = new Promise<void>((resolve) => void (release = resolve));
  const r = rig(t, true, async (source) => {
    if (source.sessionId === 'c' && pause) void (started(), await blocked);
  });
  void (r.worker('first:a', 'a'), r.worker('second:b', 'b'));
  const third = r.worker('third:c', 'c');
  void (await r.service.tick(), (third.status = 'done'), (pause = true));
  const scan = r.service.tick();
  void (await reading,
  r.calls[0].resolve(task),
  await new Promise<void>((resolve) => {
    const check = () => (r.calls.length === 3 ? resolve() : setImmediate(check));
    check();
  }),
  release(),
  await scan);
  const queued = r.service.state().queued;
  if (queued) r.settings({ on: false });
  const done = r.idle();
  void (r.calls[1].resolve(task), r.calls[2].resolve(task), await done, assert.equal(queued, 0, 'the running worker must not leave a duplicate paid call queued'), assert.equal(r.calls.length, 3));
});
for (const change of ['clear', 'session', 'cwd', 'remove', 'settings', 'stop'] as const)
  test(`drops a late result after ${change}`, async (t) => {
    const r = rig(t, true);
    const worker = r.worker();
    await r.service.tick();
    const done = r.idle();
    if (change === 'clear') worker.epoch++;
    if (change === 'session') worker.sessionId = 'new-session';
    if (change === 'cwd') worker.cwd = '/replacement';
    if (change === 'remove') r.workers([]);
    if (change === 'settings') r.settings({ on: false });
    const stopped = change === 'stop' ? r.service.stop() : undefined;
    r.calls[0].resolve(task);
    if (stopped) await stopped;
    else await done;
    assert.equal(r.applied.length, 0);
  });
test('a chatty worker still gets its snapshot label, with newer text eligible at the next interval', async (t) => {
  const r = rig(t, true);
  const worker = r.worker();
  void (await r.service.tick(), r.text.set(worker.sessionId, 'assistant: A newer activity during inference'));
  const done = r.idle();
  void (r.calls[0].resolve(task), await done, assert.equal(r.applied.length, 1), assert.equal(r.reads(), 1, 'publishing a valid snapshot does not reread the conversation'), r.advance(60_000), await r.service.tick());
  void (assert.equal(r.calls.length, 2), assert.match(r.calls[1].input.text, /newer activity/));
  const updated = r.idle();
  void (r.calls[1].resolve(task), await updated);
});
test('failures keep the successful label, back off, and recover without a model fallback', async (t) => {
  const r = rig(t, true);
  const worker = r.worker();
  void ((worker.task = { ...task }), await r.service.tick());
  let done = r.idle();
  void (r.calls[0].reject(new LabelModelError('Connect a Factory API key.')), await done, assert.equal(r.service.state().error, 'Connect a Factory API key.'), assert.deepEqual(worker.task, task), r.advance(59_999));
  void (await r.service.tick(), assert.equal(r.calls.length, 1), r.advance(1), await r.service.tick(), (done = r.idle()), r.calls[1].resolve(task), await done, assert.equal(r.service.state().error, undefined));
  assert.equal(r.applied.length, 1);
});
test('cancels removed jobs, aborts settings changes, and does nothing while disabled', async (t) => {
  const r = rig(t, true);
  void (r.worker(), await r.service.tick(), r.workers([]), await r.service.tick(), assert.equal(r.calls[0].signal.aborted, true), r.settings({ on: false }), r.calls[0].resolve(task), await r.idle());
  void (r.worker('new', 'new'), await r.service.tick(), assert.equal(r.calls.length, 1));
});
test('validates generated JSON and never converts object values into labels', () => {
  assert.deepEqual(parseLabel('```json\n{"name":"Worker Labels","summary":"Checking tests"}\n```'), { name: 'Worker Labels', summary: 'Checking tests', generated: true });
  assert.equal(parseLabel(JSON.stringify({ name: 'x'.repeat(100), summary: 'y'.repeat(300) })).name.length, 60);
  for (const value of ['not JSON', '{}', 'null', '{"name":{},"summary":"x"}', '{"name":"x","summary":[]}']) assert.throws(() => parseLabel(value), LabelModelError);
});
test('structured SDK labels require both strings and normalize visible text without parsing an embedded reply', () => {
  assert.deepEqual(labelValue({ name: ' Worker Conversation\nLabels ', summary: 'Checking\u200b final updates' }), task);
  for (const value of [undefined, null, JSON.stringify(task), { name: 'subject' }, { name: 'subject', summary: {} }]) assert.throws(() => labelValue(value), LabelModelError);
});
test('an isolated SDK daemon gets only the selected model, and startup failures clean up without exposing stderr', { skip: process.platform === 'win32' }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-label-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const droid = path.join(dir, 'droid');
  const settingsPath = path.join(dir, 'settings.json');
  const selected = { id: 'custom:b' };
  writeFileSync(settingsPath, JSON.stringify({ customModels: [{ id: 'custom:a' }, selected], hooksDisabled: false, cloudSessionSync: true }));
  writeFakeNode(
    droid,
    `
    const fs = require('node:fs');
    const path = require('node:path');
    const home = process.env.HOME;
    const settings = JSON.parse(fs.readFileSync(path.join(home, '.factory', 'settings.json'), 'utf8'));
    fs.writeFileSync(path.join(__dirname, 'seen'), JSON.stringify({
      home, settings, args: process.argv.slice(2), ipc: process.connected,
      isolated: fs.realpathSync(home) === process.cwd(), selectedKey: process.env.FACTORY_API_KEY === 'selected-key'
    }));
    console.error('Startup failed: private diagnostic');
    process.exitCode = 1;
  `,
  );
  const model = new WorkerLabelModel({ droid: () => droid, key: () => 'selected-key', system: () => '', settingsPath });
  const generate = (signal: AbortSignal) => model.generate({ text: 'user: Check the SDK' }, { ...WORKER_LABEL_DEFAULTS, model: selected.id }, signal);
  await assert.rejects(generate(AbortSignal.abort()), /cancelled/);
  const seen = path.join(dir, 'seen');
  assert.equal(existsSync(seen), false);
  await assert.rejects(generate(new AbortController().signal), (error) => {
    assert.ok(error instanceof LabelModelError);
    assert.match(error.message, /local Droid installation/);
    assert.doesNotMatch(error.message, /private diagnostic/);
    return true;
  });
  const { home, ...observed } = JSON.parse(readFileSync(seen, 'utf8'));
  assert.deepEqual(observed, { settings: { hooksDisabled: true, cloudSessionSync: false, customModels: [selected] }, args: ['daemon', '--listen', 'ipc'], ipc: true, isolated: true, selectedKey: true });
  assert.equal(existsSync(home), false);
});
test('cancelling during daemon startup drains the helper and removes its HOME before returning', { skip: process.platform === 'win32' }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-label-abort-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const droid = path.join(dir, 'droid');
  writeFakeNode(
    droid,
    `
    const fs = require('node:fs');
    const path = require('node:path');
    const watcher = fs.watch(__dirname, () => {
      if (fs.existsSync(path.join(__dirname, 'stop'))) watcher.close();
    });
    fs.writeFileSync(path.join(__dirname, 'home'), process.env.HOME);
    fs.writeFileSync(path.join(__dirname, 'started'), '');
  `,
  );
  const controller = new AbortController();
  const model = new WorkerLabelModel({ droid: () => droid, key: () => 'selected-key', system: () => '' });
  const events = watch(dir, { signal: AbortSignal.timeout(10_000) });
  const result = assert.rejects(model.generate({ text: 'user: test' }, WORKER_LABEL_DEFAULTS, controller.signal), /cancelled/);
  for await (const event of events) if (event.filename === 'started') break;
  controller.abort();
  writeFileSync(path.join(dir, 'stop'), '');
  await result;
  assert.equal(existsSync(readFileSync(path.join(dir, 'home'), 'utf8')), false);
});
test('isolated SDK environment overrides inherited Office markers without breaking Factory endpoints', () => {
  const env = labelEnvironment(
    { PATH: '/bin', NEBULA_ID: 'session', DROID_OFFICE_WORKER_ID: 'worker', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect', FACTORY_API_BASE_URL: 'https://api.factory.ai', FACTORY_API_KEY: 'old' },
    '/scratch',
    'selected-key',
  );
  void (assert.equal(env.HOME, '/scratch'), assert.equal(env.XDG_CONFIG_HOME, '/scratch/config'), assert.equal(env.NEBULA_ID, ''), assert.equal(env.DROID_OFFICE_WORKER_ID, ''));
  void (assert.equal(env.ELECTRON_RUN_AS_NODE, ''), assert.equal(env.NODE_OPTIONS, ''), assert.equal(env.FACTORY_API_BASE_URL, 'https://api.factory.ai'), assert.equal(env.FACTORY_API_KEY, 'selected-key'));
});
test('SDK refuses missing Droid or Office key instead of falling back to the personal login', async () => {
  const controller = new AbortController();
  const absent = new WorkerLabelModel({ droid: () => null, key: () => undefined, system: () => '' });
  await assert.rejects(absent.generate({ text: 'assistant: Checking tests' }, WORKER_LABEL_DEFAULTS, controller.signal), /Install Droid/);
  const noKey = new WorkerLabelModel({ droid: () => '/bin/droid', key: () => undefined, system: () => '' });
  await assert.rejects(noKey.generate({ text: 'assistant: Checking tests' }, WORKER_LABEL_DEFAULTS, controller.signal), /Connect a Factory API key/);
});
test('persisted visible-text digests skip unchanged labels after a scheduler reset', async (t) => {
  const r = rig(t);
  const worker = r.worker();
  void (await r.service.tick(), await r.idle(), assert.match(worker.task?.textHash ?? '', /^[a-f0-9]{64}$/), r.settings({ intervalSeconds: 120 }), await r.service.tick(), await r.idle(), assert.equal(r.calls.length, 1));
});
