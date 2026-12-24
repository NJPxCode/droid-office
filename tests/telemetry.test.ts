import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Client } from '../src/server/server-runtime/client.js';
import { Telemetry } from '../src/server/telemetry.js';
import { readTelemetry, TelemetryStore, telemetryStatus, type TelemetryEvent } from '../src/server/telemetry/store.js';

function office(t: TestContext) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'telemetry-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  return { dataDir, version: '1.2.3', clients: () => 0, workers: () => [], changed: () => {} };
}
async function rows(dir: string) {
  const events: TelemetryEvent[] = [];
  for await (const event of readTelemetry(dir)) events.push(event);
  return events;
}
test('rotation retains the newest complete rows under both caps, even after a torn write or restart', async (t) => {
  const { dataDir } = office(t);
  const state = await telemetryStatus(dataDir, true);
  mkdirSync(state.path, { mode: 0o700 });
  const old = path.join(state.path, `${Date.now() - 2 * 86400000}-aa.jsonl`);
  writeFileSync(old, 'old\n');
  const store = new TelemetryStore(state, '1', () => {}, { segmentBytes: 520, maxBytes: 1450, days: 1 });
  store.mark('start');
  await store.flush();
  assert.equal(existsSync(old), false);
  for (let i = 0; i < 40; i++) store.record({ src: 'ui', surface: 'office', type: 'ui.click', d: { i, text: '🌿'.repeat(50) } });
  await store.flush();
  const files = readdirSync(state.path)
    .sort()
    .map((name) => path.join(state.path, name));
  assert.ok(files.length > 1 && state.bytes <= 1450);
  for (const f of files) assert.equal(statSync(f).mode & 0o777, 0o600);
  assert.equal(
    state.bytes,
    files.reduce((n, f) => n + statSync(f).size, 0),
  );
  appendFileSync(files.at(-1)!, '{"v":1');
  const restarted = new TelemetryStore(state, '2', () => {});
  restarted.mark('start');
  await restarted.flush();
  const retained = await rows(dataDir);
  assert.ok(retained.some((e) => e.d.i === 39));
  assert.ok(!retained.some((e) => e.d.i === 1));
  assert.ok(retained.some((e) => e.d.event === 'rotation'));
  assert.equal(retained[0].at, state.oldest);
  assert.equal(retained.at(-1)?.boot, restarted.boot);
  assert.notEqual(store.boot, restarted.boot);
  assert.equal(store.dropped, 0);
});
test('writes serialize across concurrent flushes, count overflow and recover from a broken directory', async (t) => {
  const { dataDir } = office(t);
  const state = await telemetryStatus(dataDir, true);
  const store = new TelemetryStore(state, '1', () => {});
  writeFileSync(state.path, 'unrelated');
  store.mark('start');
  await store.flush();
  assert.match(state.error!, /EEXIST/);
  assert.equal((await telemetryStatus(dataDir, true)).on, false);
  rmSync(state.path);
  for (let i = 0; i < 2050; i++) store.mark(String(i));
  const writing = store.flush();
  store.mark('stop');
  await Promise.all([writing, store.flush(), store.flush()]);
  const events = await rows(dataDir);
  assert.equal(state.error, undefined);
  assert.equal(events.length, 2050);
  assert.equal(new Set(events.map((e) => e.id)).size, events.length);
  assert.deepEqual(events.at(-2)?.d, { event: 'drops', count: 3, version: '1' });
  assert.equal(events.at(-1)?.d.event, 'stop');
});
test('override locks recording; failed persistence never activates diagnostics or writes an event', async (t) => {
  const options = office(t);
  const original = console.error;
  const locked = await Telemetry.start({ ...options, override: false });
  await assert.rejects(locked.control({ t: 'telemetry.set', on: true }, 'owner'), /DROID_OFFICE_TELEMETRY/);
  await locked.stop();
  assert.deepEqual(readdirSync(options.dataDir), []);
  mkdirSync(path.join(options.dataDir, 'telemetry.json'));
  const normal = await Telemetry.start(options);
  await assert.rejects(normal.control({ t: 'telemetry.set', on: true }, 'owner'));
  assert.equal(normal.enabled, false);
  assert.equal(console.error, original);
  await normal.stop();
  assert.deepEqual(await rows(options.dataDir), []);
});
test('internal owner receipts keep failures on the agent surface without suppressing browser results', async (t) => {
  const options = office(t);
  const tel = await Telemetry.start({ ...options, override: true });
  t.after(() => tel.stop());
  const bridge = { id: 'internal', floor: 'f1', owner: {} } as Client;
  const browser = { id: 'browser', floor: 'f1', surface: 'dashboard' } as Client;
  tel.run({ by: 'mcp', worker: 'lead' }, () => {
    tel.out(bridge, { t: 'action.result', requestId: 'sent', ok: true });
    tel.out(bridge, { t: 'action.result', requestId: 'failed', ok: false, error: 'No such worker' });
    tel.out(bridge, { t: 'toast', level: 'warn', text: 'warning' });
    tel.out(bridge, { t: 'toast', level: 'error', text: 'error' });
    tel.out(browser, { t: 'toast', level: 'warn', text: 'warning' });
  });
  tel.out(browser, { t: 'action.result', requestId: 'sent', ok: true });
  tel.out(browser, { t: 'action.result', requestId: 'failed', ok: false, error: 'No such worker' });
  await tel.stop();
  const out = (await rows(options.dataDir)).filter((row) => row.type === 'ws.out');
  assert.deepEqual(
    out.map(({ surface, rid, d }) => [surface, rid ?? d.level, d.error ?? d.ok ?? d.text]),
    [
      ['agent', 'failed', 'No such worker'],
      ['agent', 'warn', 'warning'],
      ['agent', 'error', 'error'],
      ['dashboard', 'warn', 'warning'],
      ['dashboard', 'sent', true],
      ['dashboard', 'failed', 'No such worker'],
    ],
  );
});
test('credentials disappear from nested args, free text, error stacks and desktop IPC, leaving the rest intact', async (t) => {
  const options = office(t);
  const before = process.env.FACTORY_API_KEY;
  process.env.FACTORY_API_KEY = 'environment-canary';
  t.after(() => {
    if (before === undefined) delete process.env.FACTORY_API_KEY;
    else process.env.FACTORY_API_KEY = before;
  });
  writeFileSync(path.join(options.dataDir, 'factory.json'), JSON.stringify({ key: 'connection-canary' }));
  writeFileSync(path.join(options.dataDir, 'jira.json'), 'null');
  writeFileSync(path.join(options.dataDir, 'remote-workers.json'), JSON.stringify([{ grokBot: { webhookToken: 'nested-canary' } }]));
  const original = console.warn;
  const monitor = process.listenerCount('uncaughtExceptionMonitor');
  const tel = await Telemetry.start({ ...options, override: true });
  t.after(() => tel.stop());
  assert.equal(tel.enabled, true);
  const echoed = { prompt: 'run the entire report\nnow', key: 'ordinary', authorization: 'custom auth-canary', apiKey: 'api-canary', hookToken: 'hook-canary', guestToken: 'guest-canary' };
  const d = {
    args: echoed,
    result: { structuredContent: echoed, text: JSON.stringify(echoed) },
    body: `Bearer bearer-canary https://example.org/?t=pair-canary connection-canary environment-canary nested-canary ${'ab'.repeat(32)}`,
    circular: {},
  };
  d.circular = d;
  tel.record({ src: 'mcp', surface: 'agent', type: 'mcp.tool_call', d });
  tel.run({ worker: 'w1', floor: 'f1', by: 'agent' }, () => console.warn('worker failed', new Error('read timed out')));
  process.emit('message', { t: 'desktop.error', surface: 'mac', kind: 'renderer', reason: 'lost', stack: 'at line 12\nAuthorization: Basic desktop-canary' }, undefined);
  await tel.stop();
  assert.equal(console.warn, original);
  assert.equal(process.listenerCount('uncaughtExceptionMonitor'), monitor);
  const events = await rows(options.dataDir);
  const log = readdirSync(tel.state.path)
    .map((f) => readFileSync(path.join(tel.state.path, f), 'utf8'))
    .join('');
  assert.doesNotMatch(log, /canary|(?:ab){32}/);
  const call = events.find((e) => e.type === 'mcp.tool_call')!;
  assert.deepEqual(call.d.args, { prompt: echoed.prompt, key: 'ordinary' });
  assert.deepEqual((call.d.result as typeof d.result).structuredContent, call.d.args);
  const err = events.find((e) => e.type === 'server.error')!;
  assert.equal(err.worker, 'w1');
  assert.equal(err.floor, 'f1');
  assert.match(String(err.d.stack), /read timed out[\s\S]*telemetry.test.ts/);
  assert.match(String(events.find((e) => e.type === 'desktop.error')?.d.stack), /at line 12/);
});
