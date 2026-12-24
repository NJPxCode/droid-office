import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { Answers } from '../src/server/answers.js';
import {
  createOfficeMcp,
  OFFICE_MCP_OFFICE_HEADER,
  OFFICE_MCP_PATH,
  OFFICE_MCP_WORKER_HEADER,
  officeAccess,
  officeAnswers,
  officeResult,
  syncOfficeMcpConnection,
  type OfficeMcpDeps,
  type OfficeMcpFloor,
} from '../src/server/office-mcp/index.js';
import { Team, type TeamWorkers } from '../src/server/team.js';
import { Visits } from '../src/server/visits.js';
import { WhiteboardStore } from '../src/server/whiteboard.js';
import { Subagents } from '../src/server/subagents.js';
import { SUBAGENT_DEFAULTS, type WorkerInfo } from '../src/shared/protocol.js';
import { mcpTelemetry } from './helpers/mcp-telemetry.js';
const worker = (id: string, extra: Partial<WorkerInfo> = {}): WorkerInfo => ({
  id,
  name: id,
  kind: 'agent',
  deskId: 'desk-1',
  color: '#ff8800',
  status: 'idle',
  acked: true,
  createdBy: 'test',
  createdAt: 1,
  cols: 100,
  rows: 30,
  open: false,
  ...extra,
});
function temporary(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-mcp-'));
  return t.after(() => rmSync(dir, { recursive: true, force: true })), dir;
}
async function rig(t: { after(fn: () => void | Promise<void>): void }, probes = true, deps: Pick<OfficeMcpDeps, 'orchestrator' | 'telemetry'> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-mcp-'));
  const settings = { ...SUBAGENT_DEFAULTS };
  const people = new Map([
    ['lead', worker('lead')],
    ['sub', worker('sub', { lead: 'lead', deskId: 'desk-2', worktree: { path: '.droid-office/worktrees/sub', branch: 'office/sub', base: 'abc' } })],
    ['shell', worker('shell', { kind: 'shell' })],
    ['cloud', worker('cloud', { kind: 'cloud' })],
  ]);
  const tokens = new Map([...people.keys()].map((id) => [id, `test-token-${id}`]));
  const workers: TeamWorkers & OfficeMcpFloor['workers'] = {
    list: () => [...people.values()],
    get: (id) => people.get(id),
    authenticate: (id, token) => (tokens.get(id) === token ? people.get(id) : undefined),
    officeDefault: undefined,
    deskOccupied: () => false,
    hire: () => 'Not used by this test',
    prompt: () => undefined,
    resume: () => undefined,
    kill: async () => ({}),
    tail: () => '',
  };
  const team = new Team(workers, { dataDir: dir, dir, git: true, settings: () => settings, toast() {} });
  const visits = new Visits({ ...workers, cancelTurn: () => false, turnScreen: () => undefined }, { on: () => settings.visits, emit() {} });
  const whiteboard = new WhiteboardStore(dir);
  const floor: OfficeMcpFloor = { id: 'floor', name: 'Test floor', dir, workers, team, visits, whiteboard };
  let office: ReturnType<typeof createOfficeMcp> | undefined;
  const http = createServer((req, res) => {
    if (req.url === OFFICE_MCP_PATH && office) void office.handle(req, res);
    else res.writeHead(404).end();
  });
  void (http.listen(0, '127.0.0.1'), await once(http, 'listening'));
  const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  office = createOfficeMcp({ answers: new Answers(), hookUrl: origin, settings: () => settings, floor: (id) => (people.has(id) ? floor : undefined), ...deps });
  if (probes) {
    for (const [name, access] of Object.entries({ test_hire: officeAccess.mayHire, test_team: officeAccess.team, test_report: officeAccess.subagent, test_visit: officeAccess.visits }))
      office.tool({ name, description: 'Permission probe', inputSchema: z.object({}) }, access, () => officeResult('allowed'));
    office.tool({ name: 'test_error', description: 'Error probe', inputSchema: z.object({}) }, officeAccess.worker, () => {
      throw new Error('private diagnostic stack must not reach the model');
    });
  }
  const url = new URL(OFFICE_MCP_PATH, origin);
  const clients: Client[] = [];
  t.after(async () => {
    void (await Promise.all(clients.map((c) => c.close())), http.closeAllConnections(), await new Promise<void>((resolve) => http.close(() => resolve())), team.stop(), visits.stop(), whiteboard.stop());
    rmSync(dir, { recursive: true, force: true });
  });
  const connect = async (id?: string, token = id ? tokens.get(id) : undefined, via = url, headers: Record<string, string> = {}) => {
    const client = new Client({ name: 'office-test', version: '1.0.0' });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(via, { requestInit: { headers: { ...(id ? { [OFFICE_MCP_WORKER_HEADER]: id } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } } }));
    return client;
  };
  return { dir, settings, people, tokens, connect, url, origin, office, workers, team, whiteboard };
}
test('real MCP integrates and hands off committed worker work, then returns structured conflicts', async (t) => {
  const r = await rig(t, false);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (cwd: string, file: string, value: string) => (writeFileSync(path.join(cwd, file), value), git(cwd, 'add', file), git(cwd, 'commit', '-qm', `Change ${file}`), git(cwd, 'rev-parse', 'HEAD'));
  void (git(r.dir, 'init', '-q', '-b', 'main'), git(r.dir, 'config', '--local', 'user.name', 'droid-office-tests'), git(r.dir, 'config', '--local', 'user.email', 'tests@droid-office.local'));
  writeFileSync(path.join(r.dir, '.git', 'info', 'exclude'), '*\n!shared.txt\n!feature.txt\n');
  const base = commit(r.dir, 'shared.txt', 'base\n');
  const sub = r.people.get('sub')!;
  const cwd = path.join(r.dir, sub.worktree!.path);
  void (git(r.dir, 'worktree', 'add', '-b', 'office/sub', cwd), (sub.worktree!.base = base));
  const sha = commit(cwd, 'feature.txt', 'worker feature\n');
  const client = await r.connect('lead');
  const landed = await client.callTool({ name: 'team_merge', arguments: { worker: 'sub' } });
  void (assert.notEqual(landed.isError, true), assert.ok(landed.structuredContent), assert.equal(landed.structuredContent?.status, 'ok'));
  void (assert.equal((landed.structuredContent.artifacts as { mergeCommit: string }).mergeCommit, sha), assert.match(JSON.stringify(landed.content), /Landed office\/sub on main/));
  assert.doesNotMatch(JSON.stringify(landed.content), /team_dismiss/);
  assert.ok(r.people.has('sub'), 'a local integration is not permission to terminate the worker');
  let hiredFrom: string | undefined;
  r.workers.hire = (deskId, _by, _brief, _worktree, _choice, lead, { from }) => ((hiredFrom = from), worker('fixer', { deskId, lead, worktree: { path: '.droid-office/worktrees/fixer', branch: 'office/fixer', base: from } }));
  const handoff = await client.callTool({ name: 'team_hire', arguments: { task: { title: 'Follow up', brief: 'Continue the feature', repo: r.dir, baseBranch: 'worker:sub' } } });
  void (assert.notEqual(handoff.isError, true), assert.ok(handoff.structuredContent), assert.equal(hiredFrom, sha), assert.equal((handoff.structuredContent.handoff as { commit: string }).commit, sha));
  commit(cwd, 'shared.txt', 'worker edit\n');
  const before = commit(r.dir, 'shared.txt', 'lead edit\n');
  const blocked = await client.callTool({ name: 'team_merge', arguments: { worker: 'sub' } });
  assert.doesNotMatch(JSON.stringify(blocked.content), /team_dismiss/);
  void (assert.equal(blocked.isError, true), assert.ok(blocked.structuredContent), assert.equal(blocked.structuredContent?.status, 'blocked'), assert.equal(blocked.structuredContent?.code, 'merge_conflict'));
  const [conflict] = blocked.structuredContent.conflicts as { path: string; hunks: { ours: string; theirs: string }[] }[];
  void (assert.equal(conflict.path, 'shared.txt'), assert.equal(conflict.hunks[0].ours, 'lead edit\n'), assert.equal(conflict.hunks[0].theirs, 'worker edit\n'));
  void (assert.match(String(blocked.structuredContent?.remaining), /merge --continue.*merge --abort/), assert.equal(git(r.dir, 'rev-parse', 'HEAD'), before), git(r.dir, 'merge', '--abort'));
});
test('the HTTP MCP refuses missing, mismatched and non-agent identities', async (t) => {
  const r = await rig(t);
  void (await assert.rejects(r.connect(), /Office MCP requires/), await assert.rejects(r.connect('lead', 'test-token-sub'), /Office MCP requires/));
  await assert.rejects(r.connect('missing', 'test-token-lead'), /Office MCP requires/);
  for (const id of ['shell', 'cloud']) await assert.rejects(r.connect(id), /Office MCP requires/);
  const response = await fetch(r.url, { method: 'POST', headers: { [OFFICE_MCP_WORKER_HEADER]: 'lead', Authorization: 'test-token-lead' } });
  assert.equal(response.status, 401, 'a bare token is not a bearer credential');
  const rebound = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(r.url, { method: 'POST', headers: { host: 'attacker.example', [OFFICE_MCP_WORKER_HEADER]: 'lead', Authorization: 'Bearer test-token-lead' } }, (res) => void (res.resume(), resolve(res.statusCode)));
    void (req.on('error', reject), req.end('{}'));
  });
  assert.equal(rebound, 403, 'a page that rebinds its own name to loopback is refused');
});
test('a floor token cannot impersonate the reserved Orchestrator id, even if its floor claims that id', async (t) => {
  const agent = worker('orchestrator', { name: 'Orchestrator', deskId: '' });
  const { telemetry, events } = mcpTelemetry();
  const r = await rig(t, false, { telemetry, orchestrator: { cwd: '/office/orchestrator', authenticate: (id, token) => (id === agent.id && token === 'orchestrator-own-hook-token' ? agent : undefined) } });
  void (r.people.set('orchestrator', worker('orchestrator')), r.tokens.set('orchestrator', 'floor-own-hook-token'), await assert.rejects(r.connect('orchestrator'), /Office MCP requires/));
  await assert.rejects(r.connect('orchestrator', 'test-token-lead'), /Office MCP requires/);
  const client = await r.connect('orchestrator', 'orchestrator-own-hook-token');
  const identity = await client.callTool({ name: 'office_whoami', arguments: {} });
  void (assert.equal(identity.structuredContent?.floor, null), assert.equal(identity.structuredContent?.cwd, '/office/orchestrator'), assert.equal(identity.structuredContent?.room, 'Mission Control'));
  assert.ok(!(await client.listTools()).tools.some((tool) => tool.name === 'office_status'));
  const call = events.find((e) => e.type === 'mcp.tool_call')!;
  assert.deepEqual(call.d.caller, { id: agent.id, name: agent.name, kind: 'orchestrator' });
  assert.equal(call.floor, undefined);
});
test("a worker reaching another local office's endpoint is routed to its own office", async (t) => {
  const relay = mcpTelemetry();
  const destination = mcpTelemetry();
  const [here, there] = await Promise.all([rig(t, true, { telemetry: relay.telemetry }), rig(t, true, { telemetry: destination.telemetry })]);
  there.tokens.set('lead', 'token-of-the-other-office');
  const routed = await here.connect('lead', 'token-of-the-other-office', here.url, { [OFFICE_MCP_OFFICE_HEADER]: there.origin });
  const identity = await routed.callTool({ name: 'office_whoami', arguments: {} });
  assert.equal(identity.structuredContent?.cwd, there.dir, "served by the worker's own office");
  assert.deepEqual(relay.events, []);
  assert.equal(destination.events.filter((e) => e.type === 'mcp.request' && e.d.method === 'tools/call').length, 1);
  assert.equal(destination.events.filter((e) => e.type === 'mcp.tool_call').length, 1);
  await assert.rejects(here.connect('lead', 'token-of-the-other-office'), /Office MCP requires/, 'without its office, the token is foreign here');
  const local = await here.connect('lead', undefined, here.url, { [OFFICE_MCP_OFFICE_HEADER]: here.origin });
  assert.equal((await local.callTool({ name: 'office_whoami', arguments: {} })).structuredContent?.cwd, here.dir);
  const remote = await here.connect('lead', undefined, here.url, { [OFFICE_MCP_OFFICE_HEADER]: 'http://example.com:4600' });
  assert.equal((await remote.callTool({ name: 'office_whoami', arguments: {} })).structuredContent?.cwd, here.dir, 'only loopback offices are routing targets');
  const gone = createServer();
  void (gone.listen(0, '127.0.0.1'), await once(gone, 'listening'));
  const dead = `http://127.0.0.1:${(gone.address() as AddressInfo).port}`;
  await new Promise<void>((resolve) => gone.close(() => resolve()));
  const refused = await fetch(here.url, { method: 'POST', headers: { [OFFICE_MCP_OFFICE_HEADER]: dead, 'content-type': 'application/json' }, body: '{}' });
  void (assert.equal(refused.status, 502), assert.equal(await officeAnswers(here.url.href), true), assert.equal(await officeAnswers(new URL(OFFICE_MCP_PATH, dead).href), false));
  assert.equal(await officeAnswers('https://example.com/office/mcp'), false);
});
test('a local worker client that accepts only JSON gets one JSON body, and an SSE client still streams', async (t) => {
  const r = await rig(t);
  const post = (accept: string, id: number) =>
    fetch(r.url, {
      method: 'POST',
      headers: { [OFFICE_MCP_WORKER_HEADER]: 'lead', Authorization: 'Bearer test-token-lead', Accept: accept, 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'office_whoami', arguments: {} } }),
    });
  const plain = await post('application/json', 1);
  assert.match(plain.headers.get('content-type')!, /^application\/json/);
  const body = (await plain.json()) as { id: number; result: { structuredContent: { cwd: string } } };
  void (assert.equal(body.id, 1), assert.equal(body.result.structuredContent.cwd, r.dir));
  const streamed = await post('application/json, text/event-stream', 2);
  void (assert.match(streamed.headers.get('content-type')!, /^text\/event-stream/), assert.match(await streamed.text(), /^data: .*"id":2/m));
});
test('MCP telemetry keeps bodies only without a Factory session, even when the session changes during a call', async (t) => {
  const { telemetry, events, context } = mcpTelemetry();
  telemetry.enabled = false;
  const r = await rig(t, false, { telemetry });
  const scopes: unknown[] = [];
  const worker = r.people.get('sub')!;
  r.office.tool({ name: 'test_echo', description: 'Echo', inputSchema: z.object({ text: z.string().trim() }) }, officeAccess.worker, async ({ text }) => {
    await Promise.resolve();
    scopes.push(context.getStore());
    if (worker.sessionId) worker.sessionId = 'successor';
    return officeResult(`Received ${text}`, { echo: { text } });
  });
  const sub = await r.connect('sub', undefined, r.url, { 'x-private': 'header-only-secret' });
  const args = { text: '  Hello  ', extra: { unparsed: [1, 2] } };
  const call = () => sub.callTool({ name: 'test_echo', arguments: args });
  const off = await call();
  assert.deepEqual(events, []);
  telemetry.enabled = true;
  const result = await call();
  assert.deepEqual(result, off);
  assert.deepEqual(scopes, [undefined, { by: 'mcp', worker: 'sub', floor: 'floor', sessionId: undefined }]);
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.deepEqual([event.src, event.surface, event.worker, event.floor], ['mcp', 'agent', 'sub', 'floor']);
    assert.ok(typeof event.d.durationMs === 'number' && event.d.durationMs >= 0);
  }
  const tool = events.find((e) => e.type === 'mcp.tool_call')!.d;
  assert.deepEqual([tool.tool, tool.outcome, tool.args, tool.result], ['test_echo', 'ok', args, result]);
  assert.deepEqual(tool.caller, { id: 'sub', name: 'sub', kind: 'subagent', lead: 'lead' });
  const rpc = events.find((e) => e.type === 'mcp.request')!.d;
  assert.deepEqual([rpc.method, rpc.status, rpc.remote], ['tools/call', 200, false]);
  assert.deepEqual((rpc.body as { params: { arguments: unknown } }).params.arguments, args);
  assert.doesNotMatch(JSON.stringify(events), /test-token-sub|header-only-secret|authorization|x-droid-office-worker-id/i);

  events.length = 0;
  worker.sessionId = 'original';
  const local = await sub.callTool({ name: 'test_echo', arguments: args, _meta: { tool_use_id: 'use-123' } });
  assert.deepEqual(local, off);
  assert.deepEqual(scopes.at(-1), { by: 'mcp', worker: 'sub', floor: 'floor', sessionId: 'original' });
  assert.equal((await sub.callTool({ name: 'test_echo', arguments: { text: 42 } })).isError, true);
  assert.equal((await sub.callTool({ name: 'no_such_tool', arguments: args })).isError, true);
  const calls = events.filter((e) => e.type === 'mcp.tool_call');
  assert.deepEqual(
    calls.map((e) => [e.sessionId, e.d.toolUseId, e.d.outcome, e.d.errorCode]),
    [
      ['original', 'use-123', 'ok', undefined],
      ['successor', undefined, 'invalid', 'bad_argument'],
      ['successor', undefined, 'refused', 'unknown_tool'],
    ],
  );
  assert.deepEqual(
    events.filter((e) => e.type === 'mcp.request').map((e) => [e.sessionId, e.d.tool, e.d.status]),
    [
      ['original', 'test_echo', 200],
      ['successor', 'test_echo', 200],
      ['successor', 'no_such_tool', 200],
    ],
  );
  for (const { d } of events) {
    assert.ok(typeof d.durationMs === 'number' && d.durationMs >= 0);
    assert.ok(!('args' in d || 'result' in d || 'body' in d));
  }
  assert.doesNotMatch(JSON.stringify(events), /Hello|Received|unparsed/);
});
test('an SSE wait streams immediately and records a disconnect as a cancelled call, not a validation failure', { timeout: 5000 }, async (t) => {
  const { telemetry, events } = mcpTelemetry();
  const r = await rig(t, false, { telemetry });
  r.settings.wakeLead = false;
  const completed = new Promise<void>((resolve) => {
    const record = telemetry.record;
    telemetry.record = (event) => {
      record(event);
      if (event.type === 'mcp.tool_call') resolve();
    };
  });
  const response = await fetch(r.url, {
    method: 'POST',
    headers: { [OFFICE_MCP_WORKER_HEADER]: 'lead', Authorization: 'Bearer test-token-lead', Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'team_wait', arguments: { until: ['report'], timeoutSec: 30 } } }),
  });
  assert.match(response.headers.get('content-type')!, /^text\/event-stream/);
  assert.equal(r.team.watchers(), 1);
  await response.body!.cancel();
  await completed;
  assert.equal(r.team.watchers(), 0);
  const calls = events.filter((e) => e.type === 'mcp.tool_call');
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].d.tool, calls[0].d.outcome], ['team_wait', 'cancelled']);
  assert.match(JSON.stringify(calls[0].d.result), /Wait cancelled/);
});
test('the server registers office tools without test probes', async (t) => {
  const r = await rig(t, false);
  const client = await r.connect('lead');
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  void (assert.ok(names.includes('office_whoami')), assert.ok(names.every((name) => !name.startsWith('test_'))));
});
test('internal workers retain the tools removed from remote-bot MCP under their existing permissions', async (t) => {
  const r = await rig(t, false);
  const lead = await r.connect('lead');
  const names = new Set((await lead.listTools()).tools.map((tool) => tool.name));
  for (const name of ['team', 'models_list', 'visit_roster', 'visit_look', 'whiteboard_read', 'whiteboard_card', 'whiteboard_state', 'whiteboard_marks', 'whiteboard_apply']) assert.ok(names.has(name), name);
  assert.ok(!names.has('team_report'), 'only subagents report to a lead');
  const subagent = await r.connect('sub');
  assert.ok((await subagent.listTools()).tools.some((tool) => tool.name === 'team_report'));
});
test('a real HTTP MCP client reads office identity and server instructions', async (t) => {
  const r = await rig(t);
  const lead = await r.connect('lead');
  void (assert.equal(lead.getServerVersion()?.name, 'droid-office'), assert.match(lead.getInstructions() ?? '', /owner's instructions outrank/));
  const result = await lead.callTool({ name: 'office_whoami', arguments: {} });
  void (assert.equal(result.isError, undefined), assert.equal(result.structuredContent?.canHire, true), assert.equal(result.structuredContent?.canVisit, true), assert.equal(result.structuredContent?.subagents, 1));
  void (assert.equal(result.structuredContent?.cwd, r.dir), assert.deepEqual(result.structuredContent?.floor, { id: 'floor', name: 'Test floor' }), assert.match(JSON.stringify(result.content), /lead/));
  const sub = await r.connect('sub');
  const identity = await sub.callTool({ name: 'office_whoami', arguments: {} });
  assert.equal(identity.structuredContent?.canHire, false);
  assert.equal(identity.structuredContent?.canVisit, false);
  assert.equal(identity.structuredContent?.cwd, path.join(r.dir, '.droid-office/worktrees/sub'));
  assert.deepEqual(identity.structuredContent?.lead, { id: 'lead', name: 'lead' });
});
test('discovery and direct calls apply the same permissions per caller, including live changes', async (t) => {
  const r = await rig(t);
  const [lead, sub] = await Promise.all([r.connect('lead'), r.connect('sub')]);
  const names = async (client: Client) =>
    (await client.listTools()).tools
      .map((tool) => tool.name)
      .filter((name) => name === 'office_whoami' || name.startsWith('test_'))
      .sort();
  void (assert.deepEqual(await names(lead), ['office_whoami', 'test_error', 'test_hire', 'test_team', 'test_visit']), assert.deepEqual(await names(sub), ['office_whoami', 'test_error', 'test_report']));
  const forbidden = await sub.callTool({ name: 'test_hire', arguments: {} });
  void (assert.equal(forbidden.isError, true), assert.match(JSON.stringify(forbidden.content), /subagent/), assert.equal((await lead.callTool({ name: 'test_report', arguments: {} })).isError, true));
  void ((r.settings.on = false), (r.settings.visits = false), assert.deepEqual(await names(lead), ['office_whoami', 'test_error', 'test_team']));
  void (assert.ok(
    (await lead.listTools()).tools.some((tool) => tool.name === 'team'),
    'an existing lead keeps team status when hiring is off',
  ),
  r.people.delete('sub'));
  void (assert.deepEqual(await names(lead), ['office_whoami', 'test_error']), assert.equal((await lead.callTool({ name: 'test_visit', arguments: {} })).isError, true), (r.settings.officeMcp = false));
  void (await assert.rejects(lead.listTools(), /Office MCP requires/), (r.settings.officeMcp = true), r.tokens.delete('lead'));
  await assert.rejects(lead.callTool({ name: 'office_whoami', arguments: {} }), /Office MCP requires/);
});
test('MCP telemetry names a delivery refusal only when every target has the same known reason', async (t) => {
  const { telemetry, events } = mcpTelemetry();
  const r = await rig(t, false, { telemetry });
  r.people.get('lead')!.sessionId = 'bound';
  r.people.get('sub')!.status = 'starting';
  const second = worker('other', { lead: 'lead', status: 'starting' });
  r.people.set(second.id, second);
  const client = await r.connect('lead');
  const send = async (target: object, reason?: string, success = false) => {
    const result = await client.callTool({ name: 'team_message', arguments: { ...target, text: 'private-message' } });
    const call = events.findLast((e) => e.type === 'mcp.tool_call')!.d;
    assert.equal(call.outcome, success ? 'ok' : 'error');
    assert.equal(call.errorCode, success ? undefined : 'conflict');
    assert.equal(call.reason, reason);
    assert.equal('reason' in call, !!reason);
    assert.doesNotMatch(JSON.stringify(result), /"reason"/);
  };
  await send({ worker: 'sub' }, 'starting');
  await send({ all: true }, 'starting');
  second.status = 'needs_input';
  await send({ worker: second.id }, 'needs_input');
  await send({ all: true });
  await send({ workers: ['sub', 'private-unknown'] });
  second.status = 'idle';
  await send({ all: true }, undefined, true);
  assert.doesNotMatch(JSON.stringify(events), /private-|still starting up|waiting on an answer/);
});
test('MCP telemetry distinguishes report image scope and empty cards without copying paths or inputs', async (t) => {
  const { telemetry, events } = mcpTelemetry();
  const r = await rig(t, false, { telemetry });
  r.people.get('sub')!.sessionId = 'bound';
  const client = await r.connect('sub');
  const card = 'c-private';
  const author = { kind: 'worker' as const, id: 'sub', name: 'Worker', color: '#fff' };
  assert.equal(r.whiteboard.apply({ epoch: r.whiteboard.issueEpoch(), seq: 1, ops: [{ op: 'card.create', card, title: 'Empty', kind: 'canvas' }] }, author, 'agent').kind, 'ack');
  const outside = path.join(temporary(t), 'private-file.png');
  writeFileSync(outside, 'not read outside permitted roots');
  t.mock.method(os, 'tmpdir', () => r.dir);
  for (const [image, reason] of [
    [outside, 'image_scope'],
    [card, 'card_no_image'],
    ['private-missing.png', undefined],
  ] as const) {
    const result = await client.callTool({ name: 'team_report', arguments: { text: 'private-report', images: [image] } });
    assert.equal(result.structuredContent?.code, 'bad_argument');
    const call = events.findLast((e) => e.type === 'mcp.tool_call')!.d;
    assert.equal(call.errorCode, 'bad_argument');
    assert.equal(call.reason, reason);
    assert.doesNotMatch(JSON.stringify(result), /"reason"/);
  }
  assert.doesNotMatch(JSON.stringify(events), /private|Image path|contains no PNG/);
});
test('tool failures return useful errors without internal diagnostics', async (t) => {
  const { telemetry, events } = mcpTelemetry();
  const r = await rig(t, true, { telemetry });
  const client = await r.connect('lead');
  const result = await client.callTool({ name: 'test_error', arguments: {} });
  void (assert.equal(result.isError, true), assert.match(JSON.stringify(result.content), /Read the current state/), assert.doesNotMatch(JSON.stringify(result), /private diagnostic|Error:|at /));
  r.office.tool({ name: 'test_count', description: 'Argument probe', inputSchema: z.object({ count: z.number() }) }, officeAccess.worker, ({ count }) => officeResult(String(count)));
  const invalid = await client.callTool({ name: 'test_count', arguments: { count: 'three' } });
  void (assert.equal(invalid.isError, true), assert.match(JSON.stringify(invalid.content), /Invalid arguments for test_count/));
  const unknown = await client.callTool({ name: 'no_such_tool', arguments: {} });
  void (assert.equal(unknown.isError, true), assert.equal(unknown.structuredContent?.code, 'unknown_tool'), assert.equal(invalid.structuredContent?.code, 'bad_argument'));
  assert.equal(result.structuredContent?.code, 'internal_error');
  assert.throws(() => r.office.tool({ name: 'test_error', description: 'Duplicate', inputSchema: z.object({}) }, officeAccess.worker, () => officeResult('no')), /Duplicate/);
  const hidden = await client.callTool({ name: 'test_report', arguments: {} });
  const missing = await client.callTool({ name: 'team_status', arguments: { worker: 'missing' } });
  const calls = events.filter((e) => e.type === 'mcp.tool_call').map((e) => e.d);
  assert.deepEqual(
    calls.map((d) => [d.tool, d.outcome, d.errorCode, d.result]),
    [
      ['test_error', 'error', 'internal_error', result],
      ['test_count', 'invalid', 'bad_argument', invalid],
      ['no_such_tool', 'refused', 'unknown_tool', unknown],
      ['test_report', 'refused', 'permission_denied', hidden],
      ['team_status', 'error', 'unknown_worker', missing],
    ],
  );
  assert.deepEqual(calls[0].caller, { id: 'lead', name: 'lead', kind: 'worker' });
  const error = calls[0].error as Error;
  assert.equal(error.name, 'Error');
  assert.equal(error.message, 'private diagnostic stack must not reach the model');
  assert.match(error.stack!, /Error: private diagnostic stack[\s\S]+at /);
  assert.deepEqual(calls[1].args, { count: 'three' });
  const issues = calls[1].issues as z.ZodIssue[];
  assert.deepEqual(
    issues.map(({ path, code }) => [path, code]),
    [[['count'], 'invalid_type']],
  );
  assert.match(issues[0].message, /number/);

  r.people.get('lead')!.sessionId = 'bound';
  events.length = 0;
  assert.deepEqual(await client.callTool({ name: 'test_error', arguments: {} }), result);
  const failure = events.find((e) => e.type === 'mcp.tool_call')!;
  assert.deepEqual([failure.sessionId, failure.d.outcome, failure.d.errorCode, failure.d.error], ['bound', 'error', 'internal_error', { name: 'Error' }]);
  assert.doesNotMatch(JSON.stringify(events), /private diagnostic|Read the current state/);
});
test('split team tools have strict action-specific schemas and retain the deprecated alias', async (t) => {
  const r = await rig(t);
  const client = await r.connect('lead');
  const listed = (await client.listTools()).tools;
  for (const name of ['team_status', 'team_message', 'team_dismiss', 'models_list', 'worker_diff', 'worker_log']) {
    const tool = listed.find((tool) => tool.name === name);
    void (assert.ok(tool, name), assert.equal(tool.inputSchema.additionalProperties, false, name));
  }
  assert.match(listed.find((tool) => tool.name === 'team')!.description!, /Deprecated/);
  assert.equal((await client.callTool({ name: 'team_message', arguments: { worker: 'sub' } })).structuredContent?.code, 'bad_argument');
  assert.equal((await client.callTool({ name: 'team_status', arguments: { text: 'not a status argument' } })).isError, true);
  assert.equal((await client.callTool({ name: 'team_status', arguments: { worker: 'missing' } })).structuredContent?.code, 'unknown_worker');
  assert.equal((await client.callTool({ name: 'team_message', arguments: { worker: 'sub', text: 'Follow up' } })).isError, undefined);
  const snapshot = await client.callTool({ name: 'team_status', arguments: { worker: 'sub' } });
  void (assert.ok(snapshot.structuredContent), assert.equal((snapshot.structuredContent.workers as { id: string }[])[0].id, 'sub'));
  const terminal = await client.callTool({ name: 'worker_log', arguments: { worker: 'sub', tail: 20 } });
  void (assert.equal('terminal' in (terminal.structuredContent ?? {}), false), assert.equal(terminal.structuredContent?.tail, 20), assert.equal(terminal.structuredContent?.terminalBytes, 0));
  assert.equal((await client.callTool({ name: 'worker_log', arguments: { worker: 'sub', tail: 401 } })).isError, true);
  assert.equal((await client.callTool({ name: 'worker_diff', arguments: { worker: 'sub', base: 'HEAD', commits: 1 } })).isError, true);
  assert.equal((await client.callTool({ name: 'worker_diff', arguments: { worker: 'sub', base: '--output=/tmp/no' } })).isError, true);
  let dismissal: unknown;
  r.workers.dismiss = async (...args) => ((dismissal = args), { note: 'Kept worktree' });
  assert.equal((await client.callTool({ name: 'team_dismiss', arguments: { worker: 'sub', keepBranch: false } })).isError, true);
  const dismissed = await client.callTool({ name: 'team_dismiss', arguments: { worker: 'sub' } });
  void (assert.equal(dismissed.isError, undefined), assert.deepEqual(dismissal, ['sub', false, true]));
});
test('worker_model is Change Model for leads: it passes the /model words to the team and says what it picked', async (t) => {
  const r = await rig(t);
  const lead = await r.connect('lead');
  const tool = (await lead.listTools()).tools.find((x) => x.name === 'worker_model');
  void (assert.ok(tool, 'a lead with a subagent lists worker_model'), assert.equal(tool.annotations?.title, 'Change Model'), assert.equal(tool.inputSchema.additionalProperties, false));
  assert.equal(
    (await (await r.connect('sub')).listTools()).tools.some((x) => x.name === 'worker_model'),
    false,
    'a subagent has no team to switch',
  );
  const asked: unknown[] = [];
  const sub = r.people.get('sub')!;
  t.mock.method(r.team, 'handle', async (_caller: WorkerInfo, body: Record<string, unknown>) => {
    asked.push(body);
    return body.model === 'droidproxy sol'
      ? { status: 200, body: { worker: { ...sub, desk: 'Desk 2', state: 'idle' }, model: { id: 'custom:droidproxy:gpt-6.1-sol', name: 'DroidProxy: GPT 6.1 Sol' }, applied: 'next_launch' } }
      : { status: 200, body: { worker: { ...sub, desk: 'Desk 2', state: 'working' }, model: { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }, effort: 'high', applied: 'now', otherMatches: [{ id: 'gpt-6-sol', name: 'GPT-6 Sol' }] } };
  });
  const now = await lead.callTool({ name: 'worker_model', arguments: { worker: 'sub', model: 'Sol', effort: 'high' } });
  assert.deepEqual(asked[0], { action: 'switch_model', worker: 'sub', model: 'Sol', effort: 'high' });
  assert.equal((now.content as { text: string }[])[0].text, 'sub now runs GPT-6.1 Sol (gpt-6.1-sol) at high effort.\nOther matches: GPT-6 Sol (gpt-6-sol). Pass one of those ids to pick it instead.');
  const later = await lead.callTool({ name: 'worker_model', arguments: { worker: 'sub', model: 'droidproxy sol' } });
  assert.equal((later.content as { text: string }[])[0].text, 'sub is asleep: it launches on DroidProxy: GPT 6.1 Sol (custom:droidproxy:gpt-6.1-sol) when it next wakes.');
  assert.equal((await lead.callTool({ name: 'worker_model', arguments: { worker: 'sub', model: 'sol', effort: 'turbo' } })).isError, true);
  assert.equal((await lead.callTool({ name: 'worker_model', arguments: { worker: 'sub', model: 'sol', floor: 'elsewhere' } })).isError, true, 'floor workers stay on their floor');
});
test('Gone team errors identify an unknown worker rather than a bad argument', async (t) => {
  const r = await rig(t);
  const client = await r.connect('lead');
  t.mock.method(r.team, 'handle', async () => ({ status: 410, body: { error: 'The lead left the floor' } }));
  const result = await client.callTool({ name: 'team_status', arguments: {} });
  void (assert.equal(result.isError, true), assert.equal(result.structuredContent?.code, 'unknown_worker'));
});
test('full model discovery distinguishes owner restrictions from unavailable models in prose', async (t) => {
  const r = await rig(t);
  const client = await r.connect('lead');
  t.mock.method(r.team, 'handle', async () => ({
    status: 200,
    body: {
      models: [
        { id: 'opus', name: 'Opus', enabled: false },
        { id: 'custom:mine', name: 'Mine', enabled: false, cannotRun: 'Switched off in Droid.' },
      ],
    },
  }));
  const result = await client.callTool({ name: 'models_list', arguments: {} });
  void (assert.match(JSON.stringify(result.content), /Not allowed: opus: Opus/), assert.match(JSON.stringify(result.content), /Unavailable: custom:mine: Mine/));
});
test('structured hire controls base and branch and immediately returns its worktree', async (t) => {
  const r = await rig(t);
  const client = await r.connect('lead');
  let brief = '';
  r.workers.hire = (_desk, _by, prompt, worktree, _choice, lead, { from, branch }) => {
    void ((brief = prompt), assert.equal(worktree, true), assert.equal(lead, 'lead'), assert.equal(from, 'main'), assert.equal(branch, 'feat/ticket'));
    return worker('new', { lead, worktree: { path: '.droid-office/worktrees/new', branch: branch!, base: 'abc' } });
  };
  const task = { title: 'Ticket', brief: 'Fix the bug', repo: r.dir, baseBranch: 'main', branch: 'feat/ticket', prNumber: 375, acceptanceCriteria: ['Regression tests pass'] };
  const result = await client.callTool({ name: 'team_hire', arguments: { task } });
  void (assert.equal(result.isError, undefined), assert.equal(result.structuredContent?.worktree, path.join(r.dir, '.droid-office/worktrees/new')), assert.equal(result.structuredContent?.branch, 'feat/ticket'));
  void (assert.match(brief, /Regression tests pass/), assert.match(brief, /Pull request: #375/));
  for (const args of [{}, { task, from: 'other' }, { task, worktree: false }, { task: { ...task, repo: '/another/repo' } }])
    assert.equal((await client.callTool({ name: 'team_hire', arguments: args })).structuredContent?.code, 'bad_argument');
});
test('a structured task with no baseBranch of its own starts from the base named with from', async (t) => {
  const r = await rig(t);
  const client = await r.connect('lead');
  const bases: (string | undefined)[] = [];
  r.workers.hire = (_desk, _by, _prompt, _worktree, _choice, lead, { from }) => (bases.push(from), worker('new', { lead, worktree: { path: '.droid-office/worktrees/new', branch: 'office/new', base: 'abc' } }));
  const task = { title: 'Ticket', brief: 'Fix the bug', repo: r.dir };
  for (const args of [{ task, from: 'release' }, { task }, { task: { ...task, baseBranch: 'release' }, from: 'release' }]) {
    const hired = await client.callTool({ name: 'team_hire', arguments: args });
    assert.equal(hired.isError, undefined, JSON.stringify(hired.content));
  }
  assert.deepEqual(bases, ['release', undefined, 'release']);
});
test('from and task.baseBranch are one setting: origin/main agrees with main, and different bases are refused naming both', async (t) => {
  const r = await rig(t);
  const client = await r.connect('lead');
  const bases: (string | undefined)[] = [];
  r.workers.hire = (_desk, _by, _prompt, _worktree, _choice, lead, { from }) => (bases.push(from), worker('new', { lead, worktree: { path: '.droid-office/worktrees/new', branch: 'office/new', base: 'abc' } }));
  const task = { title: 'Ticket', brief: 'Fix the bug', repo: r.dir, baseBranch: 'main', branch: 'feat/ticket' };
  for (const args of [
    { task, from: 'origin/main' },
    { task, from: 'main' },
    { task: { ...task, baseBranch: 'origin/main' }, from: 'main' },
  ]) {
    const hired = await client.callTool({ name: 'team_hire', arguments: args });
    assert.equal(hired.isError, undefined, JSON.stringify(hired.content));
  }
  assert.deepEqual(bases, ['main', 'main', 'origin/main'], 'the structured task’s baseBranch is the one the hire uses');
  const refused = await client.callTool({ name: 'team_hire', arguments: { task: { ...task, baseBranch: 'dev' }, from: 'origin/main' } });
  assert.equal(refused.structuredContent?.code, 'bad_argument');
  assert.match(JSON.stringify(refused.content), /from \(origin\/main\) and task\.baseBranch \(dev\) name different bases\. They set the same thing, so give only one\./);
  void (assert.equal((await client.callTool({ name: 'team_hire', arguments: { task, from: 'origin/dev' } })).structuredContent?.code, 'bad_argument'), assert.equal(bases.length, 3, 'a refused hire starts nothing'));
  const tools = (await client.listTools()).tools.find((tool) => tool.name === 'team_hire')!;
  const props = tools.inputSchema.properties as Record<string, { description?: string; properties?: Record<string, { description?: string }> }>;
  void (assert.match(props.from.description!, /same setting as task\.baseBranch/), assert.match(props.task.properties!.baseBranch.description!, /same setting as from/));
});
test('ordinary workers may hire through MCP but subagents cannot list or invoke nested hiring', async (t) => {
  const r = await rig(t, false);
  Object.assign(r.settings, { deskWorkers: false });
  const [root, sub] = await Promise.all([r.connect('lead'), r.connect('sub')]);
  let hires = 0;
  r.workers.hire = (_desk, _by, _prompt, _worktree, _choice, lead) => (hires++, worker('new', { lead, deskId: 'desk-3' }));
  const rootTools = (await root.listTools()).tools.map((tool) => tool.name);
  void (assert.ok(rootTools.includes('team_hire')), assert.equal((await root.callTool({ name: 'office_whoami', arguments: {} })).structuredContent?.canHire, true));
  const hired = await root.callTool({ name: 'team_hire', arguments: { title: 'Read source', brief: 'Read the source', worktree: false } });
  void (assert.equal(hired.isError, undefined, JSON.stringify(hired.content)), assert.equal(hires, 1), assert.ok(!(await sub.listTools()).tools.some((tool) => tool.name === 'team_hire')));
  assert.equal((await sub.callTool({ name: 'office_whoami', arguments: {} })).structuredContent?.canHire, false);
  const nested = await sub.callTool({ name: 'team_hire', arguments: { title: 'Nested helper', brief: 'Nested helper', worktree: false } });
  void (assert.equal(nested.isError, true), assert.equal(nested.structuredContent?.code, 'permission_denied'), assert.equal(hires, 1, 'a direct call cannot bypass discovery permissions'));
  void ((r.people.get('sub')!.remote = true), assert.ok(r.team.cannotHire(r.people.get('sub')!), 'external identities cannot bypass the no-nested rule'));
});
test('reports preserve structured pushed SHA and PR URL alongside prose', async (t) => {
  const r = await rig(t);
  const [lead, sub] = await Promise.all([r.connect('lead'), r.connect('sub')]);
  const pushedSha = 'a'.repeat(40);
  const prUrl = 'https://github.com/nikships/droid-office/pull/375';
  const report = await sub.callTool({ name: 'team_report', arguments: { text: 'All done', pushedSha, prUrl } });
  assert.equal(report.structuredContent?.pushedSha, pushedSha);
  const status = await lead.callTool({ name: 'team_status', arguments: { include: ['reports'] } });
  assert.ok(status.structuredContent);
  const member = (status.structuredContent.workers as { result: { artifacts: { commits?: string[]; prUrl?: string } } }[])[0];
  void (assert.deepEqual(member.result.artifacts.commits, [pushedSha]), assert.equal(member.result.artifacts.prUrl, prUrl));
  const news = status.structuredContent?.news as { pushedSha: string; prUrl: string }[];
  void (assert.equal(news[0].pushedSha, pushedSha), assert.equal(news[0].prUrl, prUrl));
});
test('HTTP authentication and SDK argument errors carry code and hint without changing status', async (t) => {
  const { telemetry, events } = mcpTelemetry();
  const r = await rig(t, true, { telemetry });
  const base = { [OFFICE_MCP_WORKER_HEADER]: 'lead', Authorization: 'Bearer test-token-lead' };
  const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  for (const [headers, code] of [
    [{}, 'missing_token'],
    [{ Authorization: base.Authorization }, 'missing_worker_id'],
    [{ ...base, [OFFICE_MCP_WORKER_HEADER]: 'missing' }, 'unknown_worker_id'],
    [{ ...base, Authorization: 'Bearer wrong' }, 'bad_token'],
  ] as const) {
    const response = await fetch(r.url, { method: 'POST', headers, body: JSON.stringify(rpc) });
    assert.equal(response.status, 401);
    const body = await response.json();
    void (assert.equal(body.code, code), assert.ok(body.hint));
    const event = events.at(-1)!;
    assert.deepEqual([event.type, event.worker, event.d.method, event.d.status, event.d.code, event.d.body], ['mcp.request', undefined, 'tools/list', 401, code, undefined]);
  }
  const response = await fetch(r.url, {
    method: 'POST',
    headers: { ...base, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', 'MCP-Protocol-Version': '1999-01-01' },
    body: JSON.stringify(rpc),
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  void (assert.equal(body.code, 'bad_protocol_version'), assert.ok(body.hint), assert.ok(body.error, 'SDK JSON-RPC error remains'));
  assert.equal(events.length, 5);
  const event = events.at(-1)!;
  assert.deepEqual([event.type, event.worker, event.d.method, event.d.status, event.d.code, event.d.body], ['mcp.request', 'lead', 'tools/list', 400, 'bad_protocol_version', rpc]);
  const refused = await fetch(r.url, {
    method: 'POST',
    headers: { ...base, Authorization: 'Bearer wrong' },
    body: JSON.stringify({ ...rpc, method: 'tools/call', params: { name: 'team_report', arguments: { text: 'private report' } } }),
  });
  assert.equal(refused.status, 401);
  await refused.text();
  const denied = events.at(-1)!;
  assert.deepEqual([denied.type, denied.worker, denied.d.tool, denied.d.status, denied.d.code, denied.d.body], ['mcp.request', undefined, 'team_report', 401, 'bad_token', undefined]);
  const truncated = await fetch(r.url, { method: 'POST', headers: { ...base, Authorization: 'Bearer wrong' }, body: '{"method":"tools/call","params":{"arguments":{"text":"private report' });
  assert.equal(truncated.status, 401);
  await truncated.text();
  const malformed = events.at(-1)!;
  assert.deepEqual([malformed.d.method, malformed.d.status, malformed.d.code, malformed.d.body], ['POST', 401, 'bad_token', undefined]);
  assert.doesNotMatch(JSON.stringify(events), /private report|wrong|test-token|authorization|x-droid-office-worker-id/i);
});
test('rewritten SDK errors discard stale body framing while retaining protocol headers and JSON-RPC errors', async (t) => {
  const r = await rig(t);
  const headers = { [OFFICE_MCP_WORKER_HEADER]: 'lead', Authorization: 'Bearer test-token-lead', Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
  const sdk = (r.office as unknown as { mcp: { fetch(request: Request): Promise<Response> } }).mcp;
  const original = await sdk.fetch(new Request(r.url, { method: 'POST', headers, body: '{}' }));
  assert.equal(original.status, 400);
  const body = await original.json();
  t.mock.method(sdk, 'fetch', async () => Response.json(body, { status: 400, headers: { 'content-length': '1', 'content-encoding': 'gzip', 'MCP-Protocol-Version': '2025-06-18' } }));
  const response = await fetch(r.url, { method: 'POST', headers, body: '{}' });
  void (assert.equal(response.status, 400), assert.equal(response.headers.get('content-encoding'), null), assert.notEqual(response.headers.get('content-length'), '1'));
  assert.equal(response.headers.get('MCP-Protocol-Version'), '2025-06-18');
  const rewritten = await response.json();
  void (assert.deepEqual(rewritten.error, body.error), assert.equal(rewritten.code, 'bad_argument'), assert.ok(rewritten.hint));
});
test('Office MCP defaults on and survives old clients and persisted settings', (t) => {
  const dir = temporary(t);
  const make = () => new Subagents(dir, () => {});
  const settings = make();
  void (assert.equal(settings.settings.officeMcp, true), assert.equal(settings.set({ officeMcp: false }, 'test'), undefined), assert.equal(make().state().officeMcp, false), settings.set({ on: false }, 'old client'));
  assert.equal(settings.settings.officeMcp, false, 'an older client does not turn MCP back on');
});
test('the Droid profile merges only office-owned config and removes it when off', async (t) => {
  const dir = temporary(t);
  const file = path.join(dir, '.factory', 'mcp.json');
  mkdirSync(path.dirname(file));
  const other = { type: 'http', url: 'https://example.com/mcp', headers: { 'x-test': 'kept' } };
  writeFileSync(file, JSON.stringify({ custom: 'kept', mcpServers: { other } }));
  const dead = async () => false;
  assert.equal(await syncOfficeMcpConnection(file, 'http://127.0.0.1:1234', true, dead), undefined);
  const read = () => JSON.parse(readFileSync(file, 'utf8'));
  const config = read();
  void (assert.equal(config.custom, 'kept'), assert.deepEqual(config.mcpServers.other, other));
  assert.deepEqual(config.mcpServers['droid-office'], {
    type: 'http',
    url: 'http://127.0.0.1:1234/office/mcp',
    oauth: false,
    headers: { Authorization: `Bearer \${DROID_OFFICE_HOOK_TOKEN}`, [OFFICE_MCP_WORKER_HEADER]: `\${DROID_OFFICE_WORKER_ID}`, [OFFICE_MCP_OFFICE_HEADER]: `\${DROID_OFFICE_HOOK_URL}` },
  });
  const before = readFileSync(file, 'utf8');
  void (assert.equal(await syncOfficeMcpConnection(file, 'http://127.0.0.1:1234', true, dead), undefined), assert.equal(readFileSync(file, 'utf8'), before));
  const probed: string[] = [];
  const alive = async (url: string) => (probed.push(url), true);
  void (assert.equal(await syncOfficeMcpConnection(file, 'http://127.0.0.1:5678', true, alive), undefined), assert.deepEqual(probed, ['http://127.0.0.1:1234/office/mcp']));
  void (assert.equal(readFileSync(file, 'utf8'), before), assert.equal(await syncOfficeMcpConnection(file, 'http://127.0.0.1:5678', false, alive), undefined));
  void (assert.equal(readFileSync(file, 'utf8'), before, "turning Office MCP off elsewhere leaves this office's entry"), assert.equal(await syncOfficeMcpConnection(file, 'http://127.0.0.1:5678', true, dead), undefined));
  void (assert.equal(read().mcpServers['droid-office'].url, 'http://127.0.0.1:5678/office/mcp'), assert.equal(await syncOfficeMcpConnection(file, 'http://127.0.0.1:5678', false, dead), undefined));
  assert.deepEqual(read(), { custom: 'kept', mcpServers: { other } });
  writeFileSync(
    file,
    JSON.stringify({ mcpServers: { 'droid-office': { type: 'http', url: 'http://127.0.0.1:1234/office/mcp', headers: { Authorization: `Bearer \${DROID_OFFICE_HOOK_TOKEN}`, [OFFICE_MCP_WORKER_HEADER]: `\${DROID_OFFICE_WORKER_ID}` } } } }),
  );
  void (assert.equal(await syncOfficeMcpConnection(file, 'http://127.0.0.1:5678', true, alive), undefined), assert.equal(read().mcpServers['droid-office'].url, 'http://127.0.0.1:5678/office/mcp'));
});
test('profile creation, absent config and malformed or foreign entries do not clobber user files', async (t) => {
  const dir = temporary(t);
  const file = path.join(dir, 'factory', 'mcp.json');
  void (assert.equal(await syncOfficeMcpConnection(undefined, 'http://127.0.0.1:1234', true), undefined), assert.equal(await syncOfficeMcpConnection(file, 'http://127.0.0.1:1234', false), undefined));
  void (assert.equal(existsSync(file), false), assert.equal(await syncOfficeMcpConnection(file, 'http://127.0.0.1:1234', true), undefined));
  for (const content of ['{broken', '[]', '{"mcpServers":[]}', JSON.stringify({ mcpServers: { 'droid-office': { type: 'stdio', command: 'my-server' } } })]) {
    void (writeFileSync(file, content), assert.match((await syncOfficeMcpConnection(file, 'http://127.0.0.1:1234', true)) ?? '', /unchanged/), assert.equal(readFileSync(file, 'utf8'), content));
    void (assert.match((await syncOfficeMcpConnection(file, 'http://127.0.0.1:1234', false)) ?? '', /unchanged/), assert.equal(readFileSync(file, 'utf8'), content));
  }
  const blocked = path.join(dir, 'file');
  void (writeFileSync(blocked, 'not a folder'), assert.match((await syncOfficeMcpConnection(path.join(blocked, 'mcp.json'), 'http://127.0.0.1:1234', true)) ?? '', /could not/));
});
