import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { EventInput } from '../src/server/telemetry/store.js';

function office(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'telemetry-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function cli(home: string, ...args: string[]) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/server/cli.ts', 'telemetry', ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, DROID_OFFICE_HOME: home, DROID_OFFICE_TELEMETRY: 'off', TZ: 'America/New_York' },
    maxBuffer: 4 * 1024 ** 2,
    timeout: 15_000,
  });
  assert.ifError(result.error);
  return result;
}
function output(home: string, ...args: string[]) {
  const { status, stdout, stderr } = cli(home, ...args);
  assert.equal(status, 0, stderr);
  assert.equal(stderr, '');
  return stdout;
}
function query(home: string, ...args: string[]) {
  const text = output(home, ...args);
  return text
    ? text
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];
}
function segment(home: string, entries: (EventInput & { at: number })[]) {
  const dir = path.join(home, '.droid-office', 'telemetry');
  mkdirSync(dir, { recursive: true });
  const start = entries[0].at;
  const boot = start.toString(16).padStart(16, '0');
  const rows = entries.map(({ at, ...entry }, i) => ({ v: 1, id: `${boot}-${i + 1}`, at: new Date(at).toISOString(), ms: at - start, boot, ...entry }));
  writeFileSync(path.join(dir, `${start}-${boot}0000000001.jsonl`), rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  return rows;
}
const click: EventInput = { src: 'ui', surface: 'office', type: 'ui.click', cid: 'c1', aid: 'a1', floor: 'office', d: { el: 'resume', tag: 'button', label: 'Resume', view: 'desk' } };
const action: EventInput = {
  src: 'ws',
  surface: 'office',
  type: 'ws.action',
  cid: 'c1',
  aid: 'a1',
  rid: 'r1',
  worker: 'w1',
  floor: 'office',
  d: { t: 'worker.resume', message: { t: 'worker.resume', workerId: 'w1' }, ok: true, durationMs: 3 },
};
const call: EventInput = { src: 'mcp', surface: 'agent', type: 'mcp.tool_call', worker: 'w1', floor: 'office', d: { tool: 'office_inbox', args: {}, result: { content: [] }, durationMs: 2, outcome: 'ok' } };

test('telemetry reads the selected office without initializing it, even when recording is off', (t) => {
  const home = office(t);
  const project = path.join(home, 'project');
  const [event] = segment(project, [{ ...click, at: Date.now() }]);
  const status = JSON.parse(output(home, 'status', '--project', project));
  assert.deepEqual(status, { on: false, locked: true, path: path.join(project, '.droid-office', 'telemetry'), bytes: Buffer.byteLength(JSON.stringify(event)) + 1, oldest: event.at });
  assert.deepEqual(query(home, 'tail', '--home', project), [event]);
  assert.deepEqual(query(home, 'tail'), []);
  assert.equal(JSON.parse(output(home, 'status')).bytes, 0);
  assert.deepEqual(readdirSync(home), ['project']);
  assert.deepEqual(readdirSync(path.join(project, '.droid-office')), ['telemetry']);
});

test('tail intersects exact filters; trace follows an action across segments without a default cutoff', (t) => {
  const home = office(t);
  const now = Date.now();
  const [pressed] = segment(home, [{ ...click, at: now - 3_600_000 }]);
  const [resumed] = segment(home, [{ ...action, at: now - 3_599_990 }]);
  const recent = segment(home, [
    { ...click, aid: 'a2', at: now - 30 },
    { ...action, aid: 'a2', at: now - 20 },
    { ...action, aid: 'a2', worker: 'w2', at: now - 10 },
    { ...action, aid: 'a3', at: now },
  ]);
  assert.deepEqual(query(home, 'tail'), recent);
  assert.deepEqual(query(home, 'tail', '--since', '30m', '--worker', 'w1', '--aid', 'a2', '--type', 'ws.action'), [recent[1]]);
  assert.deepEqual(query(home, 'trace', '--aid', 'a1'), [pressed, resumed]);
  assert.deepEqual(query(home, 'trace', '--aid', 'a1', '--since', '30m'), []);
});

test('session queries join exact IDs across boots, point at the worktree JSONL and survive its removal', (t) => {
  const home = office(t);
  const sessionId = 'f07f9c58-03aa-487b-a001-c83ccada3512';
  const now = Date.now();
  const [first] = segment(home, [{ ...action, sessionId, at: now - 86400000 }]);
  const [last] = segment(home, [
    { ...call, sessionId, at: now, d: { tool: 'team_status', outcome: 'ok' } },
    { ...action, sessionId: `${sessionId}-other`, at: now + 1 },
    { ...click, at: now + 2 },
  ]);
  const dir = path.join(home, '.factory', 'sessions', '-projects-office-.droid-office-worktrees-Jay');
  mkdirSync(dir, { recursive: true });
  const transcript = path.join(dir, `${sessionId}.jsonl`);
  writeFileSync(transcript, 'transcript text stays outside the query');
  assert.deepEqual(query(home, 'trace', '--session', sessionId), [
    { ...first, transcript },
    { ...last, transcript },
  ]);
  assert.deepEqual(query(home, 'around', last.at, '--session', sessionId, '--worker', 'w1'), [{ ...last, transcript }]);
  rmSync(transcript);
  assert.deepEqual(query(home, 'trace', '--session', sessionId, '--aid', 'a1'), [{ ...first, transcript: null }]);
});

test('around uses local wall time, includes both endpoints, and intersects an explicit ISO cutoff', (t) => {
  const home = office(t);
  const at = Date.parse('2026-12-16T06:05:00Z');
  const rows = segment(
    home,
    [-300_001, -300_000, 0, 300_000, 300_001].map((offset) => ({ ...click, at: at + offset })),
  );
  assert.deepEqual(query(home, 'around', '2026-12-16 01:05', '--window', '5m'), rows.slice(1, 4));
  assert.deepEqual(query(home, 'around', rows[2].at, '--since', rows[2].at), rows.slice(2, 4));
});

test('mcp, clicks and errors return complete matching events rather than summaries', (t) => {
  const home = office(t);
  const now = Date.now();
  const [old] = segment(home, [{ ...call, at: now - 2 * 86_400_000, d: { tool: 'office_inbox', outcome: 'refused', errorCode: 'permission_denied' } }]);
  const [pressed, ok, denied, failed, ui, ws, toast] = segment(home, [
    { ...click, at: now - 60 },
    { ...call, at: now - 50 },
    { ...call, type: 'mcp.request', at: now - 40, d: { method: 'tools/call', status: 401, code: 'unknown_worker_id' } },
    { ...call, at: now - 30, d: { tool: 'team_note', outcome: 'invalid', issues: [{ code: 'invalid_type', path: ['text'] }] } },
    { ...click, type: 'ui.error', at: now - 20, d: { name: 'TypeError', message: 'Disconnected' } },
    { ...action, at: now - 10, d: { t: 'worker.resume', ok: false, error: 'Worker not found' } },
    { ...action, type: 'ws.out', at: now, d: { t: 'toast', level: 'error', text: 'Worker not found' } },
  ]);
  assert.deepEqual(query(home, 'mcp', '--since', '7d'), [old, ok, denied, failed]);
  assert.deepEqual(query(home, 'clicks'), [pressed]);
  assert.deepEqual(query(home, 'errors'), [denied, failed, ui, ws, toast]);
  assert.deepEqual(query(home, 'errors', '--since', '7d', '--type', 'mcp.tool_call'), [old, failed]);
});

test('errors includes failed nudges and completed setups with failures, not routine coordination', (t) => {
  const home = office(t);
  const lifecycle = { src: 'server', surface: 'agent', type: 'worker.lifecycle', worker: 'w1', at: Date.now() } as const;
  const rows = segment(home, [
    { ...lifecycle, d: { event: 'nudge', outcome: 'failed' } },
    { ...lifecycle, d: { event: 'setup', phase: 'done', failures: 1 } },
    { ...lifecycle, d: { event: 'nudge', outcome: 'delivered' } },
    { ...lifecycle, d: { event: 'nudge', outcome: 'held' } },
    { ...lifecycle, d: { event: 'stop', outcome: 'blocked' } },
    { ...lifecycle, d: { event: 'setup', phase: 'done', failures: 0 } },
    { ...lifecycle, d: { event: 'setup', phase: 'start', failures: 1 } },
  ]);
  assert.deepEqual(query(home, 'tail', '--type', 'worker.lifecycle'), rows);
  assert.deepEqual(query(home, 'errors', '--type', 'worker.lifecycle'), rows.slice(0, 2));
});

test('errors excludes only the stateless MCP GET probe among failed requests', (t) => {
  const home = office(t);
  const request = { ...call, type: 'mcp.request', at: Date.now() } as const;
  const probe = { method: 'GET', status: 405, code: -32000 };
  const rows = segment(home, [
    { ...request, d: probe },
    { ...request, d: { ...probe, method: 'POST' } },
    { ...request, d: { ...probe, code: -32600 } },
    { ...request, d: { ...probe, status: 400 } },
    { ...request, d: { method: 'GET', status: 401, code: 'bad_token' } },
    { ...request, d: { ...probe, status: 500 } },
  ]);
  assert.deepEqual(query(home, 'mcp'), rows);
  assert.deepEqual(query(home, 'errors', '--type', 'mcp.request'), rows.slice(1));
});

test('a large final MCP result reaches piped stdout intact', (t) => {
  const home = office(t);
  const content = [{ type: 'text', text: 'one line\n'.repeat(150_000) }];
  const [event] = segment(home, [{ ...call, at: Date.now(), d: { ...call.d, result: { content } } }]);
  const stdout = output(home, 'mcp');
  assert.equal(stdout.length, JSON.stringify(event).length + 1);
  assert.deepEqual(JSON.parse(stdout), event);
});

test('a storage error fails the query instead of reporting empty history', (t) => {
  const home = office(t);
  writeFileSync(path.join(home, '.droid-office'), 'not a directory');
  const { status, stdout, stderr } = cli(home, 'tail');
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /ENOTDIR/);
});

test('help and actionable usage errors are separate from JSONL and never open an office', (t) => {
  const home = office(t);
  assert.match(output(home, '--help'), /trace --aid/);
  for (const [problem, ...args] of [
    ['delete', 'delete'],
    ['--aid', 'trace'],
    ['--session', 'trace', '--session', '../escape'],
    ['filters', 'status', '--session', 'abc'],
    ['--since', 'tail', '--since', '30'],
    ['--window', 'around', '2026-12-16 01:05', '--window', '0m'],
    ['timestamp', 'around', '2026-02-31 01:05'],
    ['--worker', 'tail', '--worker'],
    ['--home', 'status', '--home', home, '--project', home],
  ]) {
    const { status, stdout, stderr } = cli(home, ...args);
    assert.equal(status, 2, stderr);
    assert.equal(stdout, '');
    assert.ok(stderr.includes(problem), stderr);
  }
  assert.deepEqual(readdirSync(home), []);
});
