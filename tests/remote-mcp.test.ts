import './helpers/neutral-shell.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { Readable } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Answers } from '../src/server/answers.js';
import { MAX_KEYS, RemoteWorkers } from '../src/server/remote-workers.js';
import { RemoteOffice, type RemoteFloor } from '../src/server/remote-office.js';
import { REMOTE_MCP_FILE, RemoteMcp, remoteMcpListener } from '../src/server/remote-mcp-http.js';
import { acceptsOnlyJson, createOfficeMcp, tailnetIdentity } from '../src/server/office-mcp/index.js';
import { planServe, serveFailure, TailscaleCli, type CliRun } from '../src/server/tailscale.js';
import { remoteMcpConfig } from '../src/shared/remote-mcp.js';
import { Team, type TeamWorkers } from '../src/server/team.js';
import { Visits } from '../src/server/visits.js';
import { WhiteboardStore } from '../src/server/whiteboard.js';
import { WorkerManager } from '../src/server/workers.js';
import { workerLeft } from '../src/server/floor.js';
import type { BuildingAgents } from '../src/server/building-agent.js';
import { SUBAGENT_DEFAULTS, type WorkerInfo } from '../src/shared/protocol.js';
import { DESKS } from '../src/shared/layout.js';
import { mcpTelemetry } from './helpers/mcp-telemetry.js';
type Cleanup = { after(fn: () => void | Promise<void>): void };
const proxyFetch: typeof fetch = async (input, init) => {
  const req = new Request(input, init);
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.from(await req.arrayBuffer());
  return new Promise((resolve, reject) => {
    const outgoing = request(req.url, { method: req.method, headers: Object.fromEntries(req.headers), signal: req.signal }, (incoming) => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(incoming.headers)) if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      const status = incoming.statusCode ?? 500;
      resolve(new Response([204, 205, 304].includes(status) ? null : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>), { status, headers }));
    });
    void (outgoing.on('error', reject), outgoing.end(body));
  });
};
const owns = (store: RemoteWorkers, id: string, token: string) => store.resolve(token)?.id === id;
function temporary(t: Cleanup) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'remote-mcp-'));
  return t.after(() => rmSync(dir, { recursive: true, force: true })), dir;
}
function rig(t: Cleanup) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'remote-mcp-'));
  const store = new RemoteWorkers(dir);
  const settings = { ...SUBAGENT_DEFAULTS, visits: true, maxPerLead: 3 };
  let now = 1000;
  const floors: RemoteFloor[] = [];
  const office = new RemoteOffice(store, () => floors);
  const maps: Map<string, WorkerInfo>[] = [];
  const teams: Team[] = [];
  const visits: Visits[] = [];
  let seq = 0;
  for (const id of ['alpha', 'beta']) {
    const data = path.join(dir, id);
    mkdirSync(data);
    const people = new Map<string, WorkerInfo>();
    maps.push(people);
    const get = (id: string) => people.get(id) ?? store.identity(id);
    const workers: TeamWorkers & RemoteFloor['workers'] = {
      list: () => [...people.values()],
      get: (id) => people.get(id),
      authenticate: () => undefined,
      releaseLead: (id) => {
        for (const w of people.values()) if (w.lead === id) delete w.lead;
      },
      officeDefault: undefined,
      deskOccupied: (id) => [...people.values()].some((w) => w.deskId === id),
      hire: (deskId, _by, _prompt, _worktree, _choice, lead) => {
        const w: WorkerInfo = { id: `sub-${++seq}`, name: 'Byte', kind: 'agent', deskId, lead, color: '#888', status: 'idle', acked: true, createdAt: now, createdBy: 'test', cols: 100, rows: 30, open: false };
        return people.set(w.id, w), w;
      },
      prompt: (wid, text) => (store.identity(wid) ? store.enqueue(wid, text, id) : undefined),
      resume: (wid, text) => (text && store.identity(wid) ? store.enqueue(wid, text, id) : undefined),
      kill: async (wid) => (people.delete(wid), {}),
      tail: () => 'working',
      setTask() {},
    };
    const team = new Team({ ...workers, get }, { dataDir: data, dir: data, git: false, settings: () => settings, toast() {}, now: () => now });
    teams.push(team);
    const visit = new Visits({ ...workers, get, tell: workers.prompt, cancelTurn: () => false, turnScreen: () => undefined }, { on: () => settings.visits, emit() {}, now: () => now });
    void (visits.push(visit), floors.push({ id, dir: data, def: { name: id }, workers, team, visits: visit, whiteboard: new WhiteboardStore(data) }));
  }
  const remote = office.add('Grok');
  t.after(() => {
    for (const f of floors) f.whiteboard.stop();
    for (const team of teams) team.stop();
    for (const v of visits) v.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const floor = (id: string) => {
    const f = floors.find((x) => x.workers.get(id));
    return f ? { ...f, name: f.def.name } : undefined;
  };
  const local = (i: number, name: string): WorkerInfo => {
    const w: WorkerInfo = { id: `local-${++seq}`, name, kind: 'agent', deskId: DESKS[10 + seq].id, color: '#888', status: 'idle', acked: true, createdAt: now, createdBy: 'test', cols: 100, rows: 30, open: false };
    return maps[i].set(w.id, w), w;
  };
  return {
    dir,
    store,
    office,
    settings,
    remote,
    maps,
    floors,
    teams,
    visits,
    floor,
    local,
    advance: (ms: number) => {
      now += ms;
      for (const v of visits) v.tick(now);
    },
  };
}
async function listening(t: Cleanup, server: ReturnType<typeof createServer>) {
  void (server.listen(0, '127.0.0.1'), await once(server, 'listening'), t.after(async () => void (server.closeAllConnections(), await new Promise<void>((resolve) => server.close(() => resolve())))));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
test('remote credentials and explicit inbox acknowledgments persist, rotate and revoke', (t) => {
  const dir = temporary(t);
  const store = new RemoteWorkers(dir);
  const { worker, token } = store.add('Grok');
  void (assert.equal(owns(store, worker.id, token), true), assert.equal(owns(store, worker.id, 'wrong'), false), assert.equal(store.enqueue(worker.id, 'hello', 'alpha'), undefined));
  const first = store.inbox(worker.id);
  assert.equal(store.inbox(worker.id).messages.length, 1);
  const restarted = new RemoteWorkers(dir);
  void (assert.deepEqual(restarted.inbox(worker.id), first), assert.equal(statSync(path.join(dir, 'remote-workers.json')).mode & 0o777, 0o600));
  void (assert.equal(restarted.token(worker.id), token, 'Settings can show a bot its connection again'), assert.ok(!JSON.stringify(restarted.list()).includes(token)));
  const newToken = restarted.rotate(worker.id);
  void (assert.equal(owns(restarted, worker.id, token), false), assert.equal(owns(restarted, worker.id, newToken), true), restarted.inbox(worker.id, [first.messages[0].id]));
  void (assert.equal(new RemoteWorkers(dir).inbox(worker.id).messages.length, 0), restarted.remove(worker.id), assert.equal(owns(restarted, worker.id, newToken), false));
  assert.equal(new RemoteWorkers(dir).identity(worker.id), undefined);
});
test('named keys act as their bot, record when they were last used, and revoke on their own', (t) => {
  const dir = temporary(t);
  const store = new RemoteWorkers(dir);
  const { worker, token } = store.add('Grok');
  const other = store.add('Claw');
  void (assert.deepEqual(store.resolve(token), { id: worker.id, key: 'main' }, 'the main key alone names its bot'), assert.deepEqual(store.resolve(other.token), { id: other.worker.id, key: 'main' }));
  assert.equal(store.resolve('wrong'), undefined);
  const laptop = store.addKey(worker.id, 'laptop');
  void (assert.deepEqual(store.resolve(laptop.token), { id: worker.id, key: laptop.key.id }), assert.equal(owns(store, worker.id, laptop.token), true));
  void (assert.equal(owns(store, other.worker.id, laptop.token), false, 'a key is scoped to its own bot'), assert.throws(() => store.addKey(worker.id, 'Laptop'), /already has a key/));
  void (assert.throws(() => store.addKey(worker.id, '  '), /name/), assert.equal(store.token(worker.id, laptop.key.id), laptop.token));
  void (assert.ok(!JSON.stringify(store.list()).includes(laptop.token), 'listing never carries a key'), store.touch(worker.id, laptop.key.id, 1_000_000), store.touch(worker.id, 'main', 1_000_000));
  store.touch(worker.id, laptop.key.id, 1_030_000);
  const saved = new RemoteWorkers(dir).list().find((r) => r.id === worker.id)!;
  void (assert.equal(saved.lastUsedAt, 1_000_000), assert.equal(saved.keys[0].lastUsedAt, 1_000_000, 'saved at most once a minute'), store.touch(worker.id, laptop.key.id, 1_060_000));
  void (assert.equal(new RemoteWorkers(dir).list().find((r) => r.id === worker.id)!.keys[0].lastUsedAt, 1_060_000), store.touch(worker.id, laptop.key.id, 500_000));
  void (assert.equal(store.list().find((r) => r.id === worker.id)!.keys[0].lastUsedAt, 500_000, 'a clock set back still records the use'), store.rotate(worker.id));
  assert.equal(store.list().find((r) => r.id === worker.id)!.lastUsedAt, undefined, 'a new main key has not been used yet');
  void (assert.equal(owns(store, worker.id, laptop.token), true, 'rotating the main key leaves named keys alone'), store.revokeKey(worker.id, laptop.key.id), assert.equal(store.resolve(laptop.token), undefined));
  assert.throws(() => store.revokeKey(worker.id, laptop.key.id), /No such key/);
  for (let i = 0; i < MAX_KEYS; i++) store.addKey(worker.id, `client ${i}`);
  assert.throws(() => store.addKey(worker.id, 'one more'), /at most/);
  const old = temporary(t);
  const legacy = { id: 'remote-old', floor: 'alpha', deskId: 'desk-1', name: 'Old', createdAt: 1, token: 'a'.repeat(64), inbox: [] };
  writeFileSync(path.join(old, 'remote-workers.json'), JSON.stringify([legacy]));
  const loaded = new RemoteWorkers(old);
  void (assert.deepEqual(loaded.resolve('a'.repeat(64)), { id: 'remote-old', key: 'main' }), assert.deepEqual(loaded.list()[0].keys, []));
});
test('full inbox refuses new delivery rather than silently losing old messages; corrupt state fails closed', (t) => {
  const dir = temporary(t);
  const store = new RemoteWorkers(dir);
  const { worker } = store.add('Grok');
  for (let i = 0; i < 500; i++) assert.equal(store.enqueue(worker.id, String(i)), undefined);
  void (assert.match(store.enqueue(worker.id, 'overflow')!, /full/), assert.equal(store.inbox(worker.id, [], 500).messages.length, 500), writeFileSync(path.join(dir, 'remote-workers.json'), '{bad'));
  assert.throws(() => new RemoteWorkers(dir), /not reset/);
});
test('a building lead leads teams on every floor from no desk, with the owner’s hiring access', async (t) => {
  const r = rig(t);
  const id = r.remote.worker.id;
  const first = await r.teams[0].handle(r.remote.worker, { action: 'hire', task: 'Work on alpha' });
  void (assert.equal(first.status, 200), assert.equal(r.maps[0].has(id) || r.maps[1].has(id), false, 'it sits at no floor’s desk'));
  const worker = r.store.identity(id)!;
  assert.equal(worker.deskId, '');
  const second = await r.teams[1].handle(worker, { action: 'hire', task: 'Work on beta' });
  void (assert.equal(second.status, 200), assert.equal((await r.teams[1].handle(worker, { action: 'hire', task: 'More work' })).status, 200));
  void (assert.equal((await r.teams[1].handle(worker, { action: 'hire', task: 'Past the per-lead limit' })).status, 200, 'the owner hires past maxPerLead, and so does an external worker'), (r.settings.on = false));
  void ((r.settings.models = [{ id: 'cheap-model', note: 'fast mechanical tasks' }]), assert.equal(r.teams[1].cannotHire(worker), undefined, 'Subagents off does not stop an external worker'));
  const disallowed = await r.teams[1].handle(worker, { action: 'hire', task: 'Unallowed model', model: 'claude-sonnet-4-6' });
  void (assert.equal(disallowed.status, 400, 'the Subagents model list limits external bots too'), assert.match(String(disallowed.body.error), /claude-sonnet-4-6 isn't one of the models[\s\S]*cheap-model/));
  const disallowedDefault = await r.teams[1].handle(worker, { action: 'hire', task: 'Omitted model with no allowed default' });
  void (assert.equal(disallowedDefault.status, 400), assert.match(String(disallowedDefault.body.error), /allowed models \(cheap-model\)/));
  assert.equal((await r.teams[1].handle(worker, { action: 'hire', task: 'Allowed model', model: 'cheap-model' })).status, 200);
  const modelsBody = (await r.teams[1].handle(worker, { action: 'models' })).body as { restricted: boolean; models: { id: string; note?: string }[] };
  void (assert.equal(modelsBody.restricted, true), assert.deepEqual(modelsBody.models, [{ id: 'cheap-model', name: 'cheap-model', note: 'fast mechanical tasks' }]));
  const me = (await r.teams[1].handle(worker, { action: 'whoami' })).body;
  void (assert.equal('max' in me, false, 'whoami reports no team size limit to an external worker'), assert.equal(me.models, 1, 'whoami reports the active model allowlist count'));
  const local = { ...worker, id: 'local', remote: undefined, deskId: 'desk-9' } as WorkerInfo;
  void (assert.match(r.teams[1].cannotHire(local)!, /turned off/, 'a local worker keeps the owner’s Subagents setting'), (r.settings.on = true), delete r.settings.models);
  const sub = r.maps[0].get((first.body.worker as WorkerInfo).id)!;
  assert.equal((await r.teams[0].handle(sub, { action: 'report', text: 'Alpha finished' })).status, 200);
  const inbox = r.office.inbox(id);
  void (assert.match(inbox.messages[0].text, /Alpha finished/), assert.equal(inbox.messages[0].floor, 'alpha'));
  const status = await r.office.team(worker, { action: 'status' });
  void (assert.equal((status.body.team as unknown[]).length, 5), assert.equal(r.office.inbox(id).messages.length, 1, 'status does not consume a remote report'));
  assert.equal((await r.office.team(worker, { action: 'send', worker: sub.id, text: 'Please continue' })).status, 200);
  assert.equal((await r.office.team(worker, { action: 'send', worker: 'Byte', text: 'Ambiguous' })).status, 409);
  const broadcast = await r.office.team(worker, { action: 'send', all: true, text: 'Shared API changed.' });
  void (assert.equal((broadcast.body.results as unknown[]).length, 5), assert.equal((broadcast.body.results as { floor: string }[])[0].floor, 'alpha'));
  const subset = await r.office.team(worker, { action: 'send', workers: [sub.id], text: 'Update your caller.' });
  void (assert.equal((subset.body.results as { id: string }[])[0].id, sub.id), assert.equal((subset.body.results as unknown[]).length, 1));
  const singleFloor = await r.office.team(worker, { action: 'send', all: true, floor: 'alpha', text: 'Alpha only.' });
  void (assert.equal((singleFloor.body.results as unknown[]).length, 1), r.office.inbox(id, [inbox.messages[0].id]), assert.equal(r.office.inbox(id).messages.length, 0), r.office.revoke(id));
  void (assert.equal(r.maps[0].get(sub.id)?.lead, undefined, 'its subagents carry on as independent workers'), assert.ok([...r.maps[1].values()].every((w) => w.lead !== id)));
  assert.equal(r.store.identity(id), undefined);
});
test('building broadcasts validate empty teams and text, canonicalize aliases, and fail if nobody receives', async (t) => {
  const r = rig(t);
  const lead = r.remote.worker;
  assert.match((await r.office.team(lead, { action: 'send', all: true, text: '' })).body.error as string, /Provide text/);
  assert.match((await r.office.team(lead, { action: 'send', all: true, text: 'Nobody.' })).body.error as string, /No subagents/);
  const hire = await r.office.team(lead, { action: 'hire', repo: 'alpha', task: 'One', worktree: false });
  const sub = hire.body.worker as WorkerInfo;
  const once = await r.office.team(lead, { action: 'send', workers: ['Byte', 'byte', sub.id, sub.id.toUpperCase()], text: 'Only once.' });
  const results = once.body.results as { id: string; name: string; floor: string }[];
  void (assert.equal(once.status, 200), assert.equal(results.length, 1), assert.equal(results[0].id, sub.id), assert.equal(results[0].name, 'Byte'), assert.equal(results[0].floor, 'alpha'));
  r.maps[0].get(sub.id)!.status = 'starting';
  for (const targets of [{ all: true }, { workers: ['Byte', 'missing'] }]) {
    const failed = await r.office.team(lead, { action: 'send', ...targets, text: 'Cannot deliver.' });
    void (assert.equal(failed.status, 409), assert.match(failed.body.error as string, /every recipient failed/));
  }
});
test('remote hires select an open task repository and inspection resolves across floors', async (t) => {
  const r = rig(t);
  const lead = r.remote.worker;
  const hire = await r.office.team(lead, { action: 'hire', repo: 'beta', task: 'Inspect beta', worktree: false });
  assert.equal(hire.status, 200);
  const sub = hire.body.worker as WorkerInfo;
  void (assert.equal(r.maps[1].has(sub.id), true), assert.equal(r.maps[0].has(sub.id), false));
  const log = await r.office.team(lead, { action: 'log', worker: sub.id, tail: 10 });
  void (assert.equal(log.body.terminal, 'working'), assert.equal((await r.office.team(lead, { action: 'hire', repo: 'missing', task: 'No' })).status, 404));
  assert.equal((await r.office.team(lead, { action: 'log', worker: 'missing', tail: 10 })).status, 404);
  const unnamed = await r.office.team(lead, { action: 'hire', task: 'No floor named', worktree: false });
  void (assert.equal(unnamed.status, 400, 'a building agent has no floor of its own to hire on'), assert.match(String(unnamed.body.error), /Name the floor/));
  const byPath = await r.office.team(lead, { action: 'hire', repo: r.floors[0].dir, task: 'By path', worktree: false });
  void (assert.equal(byPath.status, 200), assert.equal(r.maps[0].has((byPath.body.worker as WorkerInfo).id), true));
  const byName = await r.office.team(lead, { action: 'hire', repo: 'ALPHA', task: 'By name', worktree: false });
  void (assert.equal(byName.status, 200), assert.equal(r.maps[0].has((byName.body.worker as WorkerInfo).id), true));
});
test('a building agent hires through MCP by naming a floor, and a structured task needs no invented base branch', async (t) => {
  const r = rig(t);
  const hostname = 'office.example.ts.net';
  const server = remoteMcpListener({ answers: new Answers(), remote: r.office, remoteTransport: { hostname: () => hostname, owner: () => undefined }, floor: r.floor, settings: () => r.settings });
  const url = new URL('/office/mcp', await listening(t, server));
  const client = new Client({ name: 'building-hire-test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(url, { fetch: proxyFetch, requestInit: { headers: { host: `${hostname}:8443`, Authorization: `Bearer ${r.remote.token}`, 'x-droid-office-worker-id': r.remote.worker.id } } }));
  const call = async (args: Record<string, unknown>) => {
    const result = await client.callTool({ name: 'team_hire', arguments: args });
    return { ...result, text: (result.content as { type: string; text?: string }[]).map((c) => c.text ?? '').join('\n'), body: result.structuredContent as Record<string, any> };
  };
  const unnamed = await call({ title: 'Count the tests', brief: 'Count tests/*.test.ts and report the number.', worktree: false });
  void (assert.equal(unnamed.isError, true), assert.match(unnamed.text, /names the floor/), assert.match(unnamed.text, /office_floors/));
  const hired = await call({ title: 'Count the tests', brief: 'Count tests/*.test.ts and report the number.', floor: 'beta', worktree: false });
  assert.equal(hired.isError, undefined, hired.text);
  void (assert.equal(r.maps[1].has(hired.body.worker.id), true, 'the worker landed on the floor the building agent named'), assert.equal(r.maps[0].has(hired.body.worker.id), false));
  const structured = await call({ task: { title: 'Inspect alpha', brief: 'Read the checkout and report what it is.', repo: 'alpha' }, worktree: false });
  void (assert.equal(structured.isError, undefined, structured.text), assert.equal(r.maps[0].has(structured.body.worker.id), true));
  r.settings.models = [
    { id: 'custom:GPT-5.4-Pro-0', note: 'architecture' },
    { id: 'custom:GLM-5.1-3', note: 'mechanical' },
  ];
  const modelsRes = await client.callTool({ name: 'team_models', arguments: {} });
  const modelsText = (modelsRes.content as { type: string; text?: string }[]).map((c) => c.text ?? '').join('\n');
  void (assert.equal((modelsRes.structuredContent as Record<string, any>).restricted, true), assert.match(modelsText, /Settings restrict subagent models to the listed picks\./));
  void (assert.match(modelsText, /custom:GPT-5\.4-Pro-0[\s\S]*architecture/), assert.match(modelsText, /Default: none on the allowed list \(pass model explicitly\)\./));
  const disallowed = await call({ title: 'Disallowed model', brief: 'Try sonnet.', floor: 'beta', model: 'claude-sonnet-4-6', worktree: false });
  void (assert.equal(disallowed.isError, true), assert.match(disallowed.text, /claude-sonnet-4-6 isn't one of the models[\s\S]*\(custom:GPT-5\.4-Pro-0, custom:GLM-5\.1-3\)/));
  const allowed = await call({ title: 'Allowed model', brief: 'Use GLM.', floor: 'beta', model: 'custom:GLM-5.1-3', worktree: false });
  assert.equal(allowed.isError, undefined, allowed.text);
});
test('a building agent’s team tools take a floor by id, name or path, and refuse a shared name, two floors at once and a bare seq', async (t) => {
  const r = rig(t);
  void ((r.floors[0].def.name = 'Web'), (r.floors[1].def.name = 'API'));
  const hostname = 'office.example.ts.net';
  const server = remoteMcpListener({ answers: new Answers(), remote: r.office, remoteTransport: { hostname: () => hostname, owner: () => undefined }, floor: r.floor, settings: () => r.settings });
  const url = new URL('/office/mcp', await listening(t, server));
  const client = new Client({ name: 'building-floor-test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(url, { fetch: proxyFetch, requestInit: { headers: { host: `${hostname}:8443`, Authorization: `Bearer ${r.remote.token}` } } }));
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return { error: result.isError === true, text: (result.content as { text?: string }[]).map((c) => c.text ?? '').join('\n'), body: (result.structuredContent ?? {}) as Record<string, any> };
  };
  const ticket = { title: 'Count the tests', brief: 'Count tests/*.test.ts and report the number.', worktree: false };
  const hired = await call('team_hire', { ...ticket, floor: 'api' });
  void (assert.equal(hired.error, false, hired.text), assert.equal(r.maps[1].has(hired.body.worker.id), true));
  for (const floor of ['beta', 'API', r.floors[1].dir]) {
    const status = await call('team_status', { floor, verbose: false });
    void (assert.equal(status.error, false, `${floor}: ${status.text}`),
    assert.deepEqual(
      status.body.workers.map((w: { id: string }) => w.id),
      [hired.body.worker.id],
      floor,
    ));
    assert.equal(status.body.cursor, 'team:beta:0', 'one floor’s cursor');
  }
  assert.equal((await call('team_message', { worker: hired.body.worker.id, floor: 'API', text: 'Carry on' })).error, false);
  assert.match((await call('team_status', { floor: 'attic' })).text, /No open floor attic\. office_floors lists them: Web \(alpha\), API \(beta\)\./);
  const before = r.maps[0].size + r.maps[1].size;
  const split = await call('team_hire', { task: { title: 'Ticket', brief: 'Read it', repo: 'alpha' }, floor: 'beta', worktree: false });
  void (assert.equal(split.error, true), assert.match(split.text, /floor and task\.repo name different floors \(API and Web\)/), (r.floors[0].def.name = 'app'), (r.floors[1].def.name = 'App'));
  const shared = await call('team_hire', { ...ticket, floor: 'app' });
  void (assert.equal(shared.error, true), assert.match(shared.text, /Several open floors are called app\. Use the floor id: alpha, beta\./), assert.equal((await call('team_status', { floor: 'APP' })).error, true));
  assert.equal(r.maps[0].size + r.maps[1].size, before, 'neither refusal hired anyone');
  for (const [name, args] of [
    ['team_status', { since: '3' }],
    ['team_wait', { since: '3', timeoutSec: 1 }],
    ['team_report_get', { id: '3' }],
  ] as const) {
    const bare = await call(name, args);
    void (assert.equal(bare.error, true, `${name} has no floor of its own to read a bare seq on`), assert.match(bare.text, /team:<floor>:<seq>/, name));
  }
});
test('floor workers do not visit building agents, which walk nowhere', (t) => {
  const r = rig(t);
  const a = r.local(0, 'Alice');
  const g = r.remote.worker;
  const ask = r.visits[0].handle(a, { action: 'visit', kind: 'ask', worker: g.id, text: 'Are you ready?' });
  void (assert.ok(ask.status >= 400, 'a building agent is not on the floor’s visit roster'), r.advance(60_000), assert.deepEqual(r.office.inbox(g.id).messages, []));
});
test('real MCP transport enforces host, tailnet identity, remote bearer auth, revocation, and route isolation', async (t) => {
  const r = rig(t);
  const hostname = 'office.example.ts.net';
  const owner = 'owner@example.com';
  const server = remoteMcpListener({ answers: new Answers(), remote: r.office, remoteTransport: { hostname: () => hostname, owner: () => owner }, floor: r.floor, settings: () => r.settings });
  const origin = await listening(t, server);
  const url = new URL('/office/mcp', origin);
  const headers = { host: `${hostname}:8443`, 'tailscale-user-login': owner, Authorization: `Bearer ${r.remote.token}`, 'x-droid-office-worker-id': r.remote.worker.id };
  assert.equal((await proxyFetch(url, { method: 'POST', headers: { ...headers, host: 'evil.example' }, body: '{}' })).status, 403);
  assert.equal((await proxyFetch(url, { method: 'POST', headers: { ...headers, 'tailscale-user-login': 'friend@example.com' }, body: '{}' })).status, 403, 'a shared-in user is not one of the owner’s devices');
  assert.equal((await proxyFetch(url, { method: 'POST', headers: { ...headers, 'tailscale-funnel-request': '?1' }, body: '{}' })).status, 403, 'Funnel traffic is public');
  assert.equal((await proxyFetch(url, { method: 'POST', headers: { ...headers, Origin: `https://${hostname}` }, body: '{}' })).status, 403);
  const wrongKey = await proxyFetch(url, { method: 'POST', headers: { ...headers, Authorization: 'Bearer wrong' }, body: '{}' });
  void (assert.equal(wrongKey.status, 401), assert.equal(((await wrongKey.json()) as { code: string }).code, 'bad_token', 'a bot that names itself is told its key is wrong, not its id'));
  const stranger = await proxyFetch(url, { method: 'POST', headers: { ...headers, Authorization: 'Bearer wrong', 'x-droid-office-worker-id': 'remote-nobody' }, body: '{}' });
  assert.equal(((await stranger.json()) as { code: string }).code, 'unknown_worker_id');
  for (const route of ['/hooks/droid', '/office/remote-workers', '/']) assert.equal((await fetch(new URL(route, origin), { headers })).status, 404);
  const client = new Client({ name: 'remote-test', version: '1' });
  void (t.after(() => client.close()), await client.connect(new StreamableHTTPClientTransport(url, { fetch: proxyFetch, requestInit: { headers } })));
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('office_inbox') && names.includes('team_hire') && names.includes('office_status'));
  void (assert.ok(!names.includes('team_report') && !names.includes('office_move') && !names.includes('visit_message')), assert.match(client.getInstructions()!, /office machine/));
  const who = await client.callTool({ name: 'office_whoami', arguments: {} });
  void (assert.equal(who.structuredContent?.floor, null, 'Mission Control is no floor'), assert.equal(who.structuredContent?.room, 'Mission Control'), (r.settings.officeMcp = false));
  void (await assert.rejects(client.listTools(), /Active remote worker/), (r.settings.officeMcp = true), r.store.rotate(r.remote.worker.id), await assert.rejects(client.listTools(), /Active remote worker/));
  assert.equal(tailnetIdentity(new Headers(), owner), true, 'a tagged device of the tailnet carries no login');
  assert.equal(tailnetIdentity(new Headers({ 'tailscale-user-login': 'OWNER@example.com' }), owner), true);
  void (assert.equal(tailnetIdentity(new Headers({ 'tailscale-user-login': 'friend@example.com' }), owner), false), assert.equal(tailnetIdentity(new Headers({ 'tailscale-funnel-request': '?1' }), owner), false));
});
test('a remote lead gets structured status, cursors, waits and questions across every floor its teams are on', async (t) => {
  const r = rig(t);
  const hostname = 'office.example.ts.net';
  const id = r.remote.worker.id;
  const alpha = (await r.teams[0].handle(r.remote.worker, { action: 'hire', task: 'Work on alpha' })).body.worker as WorkerInfo;
  const beta = (await r.teams[1].handle(r.remote.worker, { action: 'hire', task: 'Work on beta' })).body.worker as WorkerInfo;
  const server = remoteMcpListener({ answers: new Answers(), remote: r.office, remoteTransport: { hostname: () => hostname, owner: () => undefined }, floor: r.floor, settings: () => r.settings });
  const url = new URL('/office/mcp', await listening(t, server));
  const client = new Client({ name: 'remote-test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(url, { fetch: proxyFetch, requestInit: { headers: { host: `${hostname}:8443`, Authorization: `Bearer ${r.remote.token}`, 'x-droid-office-worker-id': id } } }));
  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })).structuredContent as Record<string, any>;
  const who = await client.callTool({ name: 'office_whoami', arguments: {} });
  void (assert.equal(who.structuredContent?.subagents, 2, 'identity counts its teams on every floor'), assert.match(JSON.stringify(who.content), /no team size limit\. Subagents: 2 \(1 on alpha, 1 on beta\)/));
  assert.ok(
    (await client.listTools()).tools.some((tool) => tool.name === 'team_wait'),
    'an external worker has no wake notes, so it may wait',
  );
  const first = await call('team_status', { verbose: false });
  void (assert.deepEqual(
    first.workers.map((w: { id: string; floor: string }) => `${w.id}@${w.floor}`),
    [`${alpha.id}@alpha`, `${beta.id}@beta`],
  ),
  assert.equal(first.cursor, 'team:alpha:0,team:beta:0'));
  assert.equal((await call('team_status', { worker: alpha.id, verbose: false })).cursor, 'team:alpha:0,team:beta:0', 'a named status cursor covers every floor, so a building-wide status can reuse it');
  assert.equal((await r.teams[0].handle(r.maps[0].get(alpha.id)!, { action: 'report', text: 'Which API?', question: true, options: ['REST', 'GraphQL'] })).status, 200);
  const news = await call('team_status', { since: first.cursor, verbose: false });
  void (assert.deepEqual(
    news.news.map((e: { id: string; kind: string }) => `${e.kind} ${e.id}`),
    ['question team:alpha:1'],
  ),
  assert.deepEqual((await call('team_status', { since: news.cursor })).news, []));
  const [question] = (await call('questions_list')).questions;
  void (assert.equal(question.id, 'team:alpha:1'), assert.equal(question.floor, 'alpha'));
  const waiting = call('team_wait', { until: ['report'], since: news.cursor, timeoutSec: 20 });
  void (await new Promise((resolve) => setTimeout(resolve, 100)), assert.equal((await r.teams[1].handle(r.maps[1].get(beta.id)!, { action: 'report', text: 'Beta finished' })).status, 200));
  const woke = await waiting;
  void (assert.equal(woke.reason, 'report'),
  assert.deepEqual(
    woke.events.map((e: { id: string; floor: string }) => `${e.id}@${e.floor}`),
    ['team:beta:1@beta'],
  ),
  assert.equal(woke.cursor, 'team:alpha:1,team:beta:1'));
  void (assert.equal(r.teams[0].watchers() + r.teams[1].watchers(), 0), assert.equal(r.office.inbox(id).messages.length, 2, 'a remote wait consumes nothing; office_inbox still acknowledges'));
  assert.equal((await call('team_report_get', { worker: beta.id })).report.text, 'Beta finished');
  assert.deepEqual(await call('question_answer', { questionId: question.id, optionId: '2' }), { answered: true, questionId: 'team:alpha:1', worker: alpha.id });
  assert.deepEqual((await call('questions_list')).questions, []);
});
test('a bot that sends only its key gets its worker id from the office, and any named key connects as it', async (t) => {
  const r = rig(t);
  const hostname = 'office.example.ts.net';
  const server = remoteMcpListener({ answers: new Answers(), remote: r.office, remoteTransport: { hostname: () => hostname, owner: () => undefined }, floor: r.floor, settings: () => r.settings });
  const url = new URL('/office/mcp', await listening(t, server));
  const base = { host: `${hostname}:8443` };
  const seen: (string | null)[] = [];
  const watching: typeof fetch = async (input, init) => {
    const response = await proxyFetch(input, init);
    return seen.push(response.headers.get('x-droid-office-worker-id')), response;
  };
  const client = new Client({ name: 'key-only', version: '1' });
  void (t.after(() => client.close()), await client.connect(new StreamableHTTPClientTransport(url, { fetch: watching, requestInit: { headers: { ...base, Authorization: `Bearer ${r.remote.token}` } } })));
  assert.match(client.getInstructions()!, new RegExp(`worker id ${r.remote.worker.id}`), 'initialize says which worker the key is');
  void (assert.ok((await client.listTools()).tools.some((tool) => tool.name === 'office_inbox')), assert.ok(seen.length && seen.every((id) => id === r.remote.worker.id), 'every response carries the issued id'));
  assert.ok(r.store.list()[0].lastUsedAt, 'the main key recorded its use');
  const other = r.office.add('Claw');
  const mismatched = await proxyFetch(url, { method: 'POST', headers: { ...base, Authorization: `Bearer ${r.remote.token}`, 'x-droid-office-worker-id': other.worker.id }, body: '{}' });
  assert.equal(mismatched.status, 401, 'a hand-made id must be the key’s own');
  const wrong = await proxyFetch(url, { method: 'POST', headers: { ...base, Authorization: 'Bearer wrong' }, body: '{}' });
  void (assert.equal(wrong.status, 401), assert.equal(((await wrong.json()) as { code: string }).code, 'bad_token', 'a remote key names its bot, so no worker id header is missing'));
  const laptop = r.store.addKey(r.remote.worker.id, 'laptop');
  const named = new Client({ name: 'laptop', version: '1' });
  t.after(() => named.close());
  await named.connect(new StreamableHTTPClientTransport(url, { fetch: proxyFetch, requestInit: { headers: { ...base, Authorization: `Bearer ${laptop.token}`, 'x-droid-office-worker-id': r.remote.worker.id } } }));
  assert.equal((await named.callTool({ name: 'office_status', arguments: { status: 'working', activity: 'From the laptop' } })).isError, undefined);
  void (assert.equal(r.store.identity(r.remote.worker.id)?.activity, 'From the laptop', 'the named key acts as its bot'), assert.ok(r.store.list().find((b) => b.id === r.remote.worker.id)!.keys[0].lastUsedAt));
  void (r.store.revokeKey(r.remote.worker.id, laptop.key.id), await assert.rejects(named.listTools(), /Active remote worker/), assert.ok((await client.listTools()).tools.length, 'the main key still works'));
});
test('Accept: application/json gets one plain JSON-RPC body; clients that also accept SSE get SSE as before', async (t) => {
  const r = rig(t);
  const hostname = 'office.example.ts.net';
  const { telemetry, events } = mcpTelemetry();
  const server = remoteMcpListener({ telemetry, answers: new Answers(), remote: r.office, remoteTransport: { hostname: () => hostname, owner: () => undefined }, floor: r.floor, settings: () => r.settings });
  const url = new URL('/office/mcp', await listening(t, server));
  const auth = { host: `${hostname}:8443`, Authorization: `Bearer ${r.remote.token}`, 'Content-Type': 'application/json' };
  const post = (accept: string | undefined, body: unknown, version = true) =>
    proxyFetch(url, { method: 'POST', headers: { ...auth, ...(accept ? { Accept: accept } : {}), ...(version ? { 'MCP-Protocol-Version': '2025-06-18' } : {}) }, body: JSON.stringify(body) });
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'curl', version: '1' } } };
  const plain = await post('application/json', init, false);
  void (assert.equal(plain.status, 200), assert.match(plain.headers.get('content-type')!, /^application\/json/), assert.equal(plain.headers.get('x-droid-office-worker-id'), r.remote.worker.id));
  const hello = (await plain.json()) as { id: number; result: { instructions: string; serverInfo: { name: string } } };
  void (assert.equal(hello.id, 1), assert.equal(hello.result.serverInfo.name, 'droid-office'), assert.match(hello.result.instructions, new RegExp(r.remote.worker.id)));
  const list = (await (await post('application/json', { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()) as { result: { tools: { name: string }[] } };
  assert.ok(list.result.tools.some((tool) => tool.name === 'office_whoami'));
  const call = (await (await post(undefined, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'office_whoami', arguments: {} } })).json()) as { result: { structuredContent: { you: { id: string } } } };
  assert.equal(call.result.structuredContent.you.id, r.remote.worker.id, 'no Accept header at all is a plain JSON client too');
  const streamed = await post('application/json, text/event-stream', { jsonrpc: '2.0', id: 4, method: 'tools/list' });
  void (assert.equal(streamed.status, 200), assert.match(streamed.headers.get('content-type')!, /^text\/event-stream/), assert.equal(streamed.headers.get('x-droid-office-worker-id'), r.remote.worker.id));
  assert.match(await streamed.text(), /^event: message\ndata: \{"result":\{"tools":/m);
  assert.equal((await post('text/html', { jsonrpc: '2.0', id: 5, method: 'tools/list' })).status, 406, 'a client that takes neither is still refused');
  const stale = await proxyFetch(url, { method: 'POST', headers: { ...auth, Accept: 'application/json', 'MCP-Protocol-Version': '1999-01-01' }, body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/list' }) });
  assert.equal(stale.status, 400);
  const diagnosed = (await stale.json()) as { code: string; hint: string; error: unknown };
  void (assert.equal(diagnosed.code, 'bad_protocol_version', 'plain JSON clients get the same diagnostics as streamed ones'), assert.ok(diagnosed.hint && diagnosed.error));
  const denied = await proxyFetch(url, { method: 'POST', headers: { ...auth, Authorization: 'Bearer wrong-key' }, body: JSON.stringify(init) });
  assert.equal(denied.status, 401);
  const requests = events.filter((e) => e.type === 'mcp.request');
  assert.ok(requests.every((e) => e.d.remote));
  assert.deepEqual(
    requests.map((e) => [e.d.method, e.d.status]),
    [
      ['initialize', 200],
      ['tools/list', 200],
      ['tools/call', 200],
      ['tools/list', 200],
      ['tools/list', 406],
      ['tools/list', 400],
      ['initialize', 401],
    ],
  );
  assert.deepEqual([requests[5].d.code, requests[6].d.code, requests[6].d.body], ['bad_protocol_version', 'bad_token', init]);
  const calls = events.filter((e) => e.type === 'mcp.tool_call');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].d.caller, { id: r.remote.worker.id, name: r.remote.worker.name, kind: 'bot' });
  assert.deepEqual([calls[0].worker, calls[0].floor, calls[0].d.args, calls[0].d.result], [r.remote.worker.id, undefined, {}, call.result]);
  assert.ok(!JSON.stringify(events).includes(r.remote.token));
  assert.doesNotMatch(JSON.stringify(events), /wrong-key|authorization|x-droid-office-worker-id/i);
  assert.equal(acceptsOnlyJson(new Request('http://x/', { method: 'POST', headers: { Accept: 'application/json;q=0.9' } })), true);
  assert.equal(acceptsOnlyJson(new Request('http://x/', { method: 'POST', headers: { Accept: '*/*' } })), true);
  assert.equal(acceptsOnlyJson(new Request('http://x/', { method: 'POST', headers: { Accept: 'text/event-stream' } })), false);
  assert.equal(acceptsOnlyJson(new Request('http://x/', { method: 'GET', headers: { Accept: 'application/json' } })), false);
});
test('a plain JSON client can hold team_wait open and gets one JSON body when news arrives', async (t) => {
  const r = rig(t);
  const hostname = 'office.example.ts.net';
  const sub = (await r.teams[0].handle(r.remote.worker, { action: 'hire', task: 'Work on alpha' })).body.worker as WorkerInfo;
  const server = remoteMcpListener({ answers: new Answers(), remote: r.office, remoteTransport: { hostname: () => hostname, owner: () => undefined }, floor: r.floor, settings: () => r.settings });
  const url = new URL('/office/mcp', await listening(t, server));
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'team_wait', arguments: { until: ['report'], timeoutSec: 20 }, _meta: { progressToken: 1 } } };
  const waiting = proxyFetch(url, {
    method: 'POST',
    headers: { host: `${hostname}:8443`, Authorization: `Bearer ${r.remote.token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'MCP-Protocol-Version': '2025-06-18' },
    body: JSON.stringify(call),
  });
  for (let i = 0; i < 500 && r.teams[0].watchers() !== 1; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  void (assert.equal(r.teams[0].watchers(), 1), assert.equal((await r.teams[0].handle(r.maps[0].get(sub.id)!, { action: 'report', text: 'Done' })).status, 200));
  const response = await waiting;
  assert.match(response.headers.get('content-type')!, /^application\/json/);
  const body = (await response.json()) as { id: number; result: { structuredContent: { matched: boolean; reason: string } } };
  void (assert.equal(body.id, 1), assert.deepEqual([body.result.structuredContent.matched, body.result.structuredContent.reason], [true, 'report']), assert.equal(r.teams[0].watchers(), 0));
});
test('remote status starts at the current news, advances per caller, and timestamps each item', async (t) => {
  const r = rig(t);
  const worker = r.remote.worker;
  await r.teams[0].handle(worker, { action: 'hire', task: 'Fix the report' });
  const sub = r.maps[0].get('sub-1')!;
  void (await r.teams[0].handle(sub, { action: 'report', text: 'An old report' }), r.advance(86_400_000));
  const hostname = 'office.example.ts.net';
  const server = remoteMcpListener({ answers: new Answers(), remote: r.office, remoteTransport: { hostname: () => hostname, owner: () => undefined }, floor: r.floor, settings: () => r.settings });
  const origin = await listening(t, server);
  const connect = async () => {
    const client = new Client({ name: 'remote-news-test', version: '1' });
    t.after(() => client.close());
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/office/mcp', origin), { fetch: proxyFetch, requestInit: { headers: { host: `${hostname}:8443`, Authorization: `Bearer ${r.remote.token}`, 'x-droid-office-worker-id': worker.id } } }),
    );
    return client;
  };
  let client = await connect();
  const status = (args: Record<string, unknown> = { detail: 'full' }) => client.callTool({ name: 'team_status', arguments: args });
  const baseline = await status();
  void (assert.deepEqual(baseline.structuredContent?.news, [], 'a new caller does not replay historical news, even after hiring'), assert.ok(baseline.structuredContent));
  assert.equal((baseline.structuredContent.workers as { lastReportText: string }[])[0].lastReportText, 'An old report', 'the status snapshot retains the report');
  assert.deepEqual((await status()).structuredContent?.news, []);
  const other = r.office.add('Other bot').worker;
  void (await r.office.team(other, { action: 'status' }), await r.teams[0].handle(sub, { action: 'report', text: 'A new report' }));
  void (assert.deepEqual((await r.office.team(other, { action: 'status' })).body.events, [], 'another caller sees no foreign news'), await client.close(), (client = await connect()));
  const fresh = await status();
  const news = fresh.structuredContent?.news as { text: string; at: string }[];
  assert.deepEqual(
    news.map((e) => [e.text, e.at]),
    [['A new report', '1970-01-02T00:00:01.000Z']],
    'reconnecting does not reset the cursor',
  );
  void (assert.match(JSON.stringify(fresh.content), /\[1970-01-02T00:00:01\.000Z\] Worker report from Byte/), assert.deepEqual((await status()).structuredContent?.news, [], 'each report appears once in status'));
  assert.deepEqual((await client.callTool({ name: 'team_status', arguments: {} })).structuredContent?.news, [], 'the status tool retains the per-caller cursor');
  await r.teams[0].handle(sub, { action: 'report', text: 'A question', question: true });
  const question = await status();
  void (assert.match(JSON.stringify(question.content), /\[1970-01-02T00:00:01\.000Z\] Worker question from Byte/), assert.equal((question.structuredContent?.news as unknown[] | undefined)?.length, 1));
  void ((sub.status = 'working'), r.teams[0].onWorker(sub), (sub.status = 'needs_input'), r.teams[0].onWorker(sub));
  assert.equal(r.office.inbox(worker.id).messages.length, 4, 'status retains the separate explicit-ack inbox');
});
test('remote status cursors survive restart independently for each caller', async (t) => {
  const r = rig(t);
  const worker = r.remote.worker;
  void (await r.teams[0].handle(worker, { action: 'status' }), await r.teams[0].handle(worker, { action: 'hire', task: 'Fix the report' }));
  const sub = r.maps[0].get('sub-1')!;
  void (r.teams[0].onWorker(sub), await r.teams[0].handle(sub, { action: 'report', text: 'Before restart' }));
  const other = r.office.add('Other bot').worker;
  void (await r.teams[0].handle(other, { action: 'status' }), r.teams[0].stop());
  const floor = r.floors[0];
  const saved = JSON.parse(readFileSync(path.join(floor.dir, 'team.json'), 'utf8'));
  void (assert.equal(saved.statusCursors[worker.id], 0, 'the original caller cursor is persisted alongside idle times'), assert.equal(saved.statusCursors[other.id], 1), assert.equal(saved.idleSince[sub.id], 1000));
  const restarted = new Team({ ...floor.workers, get: (id) => floor.workers.get(id) ?? r.store.identity(id) } as TeamWorkers, { dataDir: floor.dir, dir: floor.dir, git: false, settings: () => r.settings, toast() {}, now: () => 1234 });
  t.after(() => restarted.stop());
  const read = async () => (await restarted.handle(worker, { action: 'status' })).body.events as { text: string }[];
  assert.deepEqual(
    (await read()).map((e) => e.text),
    ['Before restart'],
    'another caller did not advance this cursor',
  );
  const snapshot = await restarted.handle(worker, { action: 'status' });
  const restored = (snapshot.body.team as { idleSince: number; idleForMs: number }[])[0];
  void (assert.equal(restored.idleSince, 1000, 'idle time survives the same restore as the remote cursor'), assert.equal(restored.idleForMs, 234), assert.deepEqual(await read(), []));
  void (await restarted.handle(sub, { action: 'report', text: 'After restart' }),
  assert.deepEqual(
    (await read()).map((e) => e.text),
    ['After restart'],
  ));
});
test('a kinds-filtered remote status leaves the news it filters out for the next status', async (t) => {
  const r = rig(t);
  const worker = r.remote.worker;
  void (await r.teams[0].handle(worker, { action: 'status' }), await r.teams[0].handle(worker, { action: 'hire', task: 'Fix the report' }));
  const sub = r.maps[0].get('sub-1')!;
  void (r.teams[0].onWorker(sub), await r.teams[0].handle(sub, { action: 'report', text: 'Done' }), await r.teams[0].handle(sub, { action: 'report', text: 'Which API?', question: true }));
  const kinds = async (filter?: string[]) => ((await r.teams[0].handle(worker, { action: 'status', ...(filter ? { kinds: filter } : {}) })).body.events as { kind: string; text: string }[]).map((e) => `${e.kind} ${e.text}`);
  assert.deepEqual(await kinds(['question']), ['question Which API?']);
  void (assert.deepEqual(await kinds(), ['report Done', 'question Which API?'], 'the report it filtered out is still news; the question after it may repeat'), assert.deepEqual(await kinds(), []));
});
test('unchanged remote status polls do not rewrite team state', async (t) => {
  const r = rig(t);
  const persist = t.mock.method(r.teams[0] as unknown as { persist(): void }, 'persist');
  const worker = r.remote.worker;
  void (await r.teams[0].handle(worker, { action: 'status' }), assert.equal(persist.mock.callCount(), 1, 'the first baseline is persisted, including a zero cursor'));
  void (await r.teams[0].handle(worker, { action: 'status' }), assert.equal(persist.mock.callCount(), 1, 'an unchanged cursor needs no write'));
});
test('remote tokens never authenticate on the local hook MCP', async (t) => {
  const r = rig(t);
  const local = createOfficeMcp({ answers: new Answers(), floor: r.floor, settings: () => r.settings });
  const origin = await listening(
    t,
    createServer((req, res) => void local.handle(req, res)),
  );
  const response = await fetch(`${origin}/office/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${r.remote.token}`, 'x-droid-office-worker-id': r.remote.worker.id }, body: '{}' });
  assert.equal(response.status, 401);
});
const REMOTE_DOC = 'docs/guide/remote-mcp.md';
type Schema = { type?: string | string[]; enum?: unknown[]; items?: Schema; anyOf?: Schema[]; description?: string; default?: unknown; properties?: Record<string, Schema>; required?: string[] };
const cell = (text: string) => text.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|');
function schemaType(s: Schema): string {
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(' \\| ');
  return s.anyOf ? s.anyOf.map(schemaType).join(' \\| ') : s.type === 'array' ? `${s.items ? schemaType(s.items) : 'any'}[]` : Array.isArray(s.type) ? s.type.join(' \\| ') : (s.type ?? 'any');
}
function argRow(name: string, s: Schema, required: boolean): string {
  const need = required ? 'yes' : s.default === undefined ? 'no' : `no, default \`${JSON.stringify(s.default)}\``;
  return `| \`${name}\` | ${schemaType(s)} | ${need} | ${cell(s.description ?? '')} |`;
}
function docEntry(tool: { name: string; description?: string; inputSchema: Schema }): string {
  const props = Object.entries(tool.inputSchema.properties ?? {});
  const table = props.length ? ['| Argument | Type | Required | Description |', '| --- | --- | --- | --- |', ...props.map(([n, s]) => argRow(n, s, !!tool.inputSchema.required?.includes(n)))].join('\n') : 'No arguments.';
  return `### \`${tool.name}\`\n\n${tool.description ?? ''}\n\n${table}`;
}
test('external-bot tools/list returns exactly the supported tools and their documented arguments', async (t) => {
  const r = rig(t);
  const hostname = 'office.example.ts.net';
  const owner = { mission: () => [], tail: () => undefined, act: async () => ({ notes: [] }) };
  const server = remoteMcpListener({ answers: new Answers(), owner, remote: r.office, remoteTransport: { hostname: () => hostname, owner: () => undefined }, floor: r.floor, settings: () => r.settings });
  const url = new URL('/office/mcp', await listening(t, server));
  const client = new Client({ name: 'doc-sync', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(url, { fetch: proxyFetch, requestInit: { headers: { host: `${hostname}:8443`, Authorization: `Bearer ${r.remote.token}` } } }));
  const listed = (await client.listTools()).tools as unknown as { name: string; description?: string; inputSchema: Schema }[];
  const expected = [
    'office_whoami',
    'office_floors',
    'office_inbox',
    'office_status',
    'team_models',
    'team_hire',
    'team_watch',
    'team_status',
    'team_wait',
    'team_message',
    'team_review',
    'team_report_get',
    'questions_list',
    'question_answer',
    'worker_diff',
    'worker_log',
    'worker_model',
    'team_dismiss',
    'team_merge',
    'team_pr',
    'office_roster',
    'office_look',
    'office_send_home',
    'office_worker_spawn',
    'office_worker_interrupt',
    'office_worker_prompt',
    'office_worker_answer',
    'office_worker_thread',
    'whiteboard_read',
  ];
  void (assert.equal(listed.length, 29), assert.deepEqual(new Set(listed.map((tool) => tool.name)), new Set(expected)));
  t.diagnostic(
    `external-bot tools/list: ${listed.length} tools, exact set equality passed: ${listed
      .map((tool) => tool.name)
      .sort()
      .join(', ')}`,
  );
  void ((r.settings.on = false), (r.settings.visits = false), assert.deepEqual(new Set((await client.listTools()).tools.map((tool) => tool.name)), new Set(expected)));
  for (const name of [
    'office_move',
    'visit_message',
    'visit_reply',
    'team',
    'models_list',
    'whiteboard_guide',
    'whiteboard_card',
    'whiteboard_state',
    'whiteboard_marks',
    'whiteboard_apply',
    'visit_roster',
    'visit_look',
    'team_report',
    'office_whiteboard_ping',
    'office_owner',
    'office_terminal_write',
    'office_floor_add',
  ]) {
    const refused = await client.callTool({ name, arguments: {} });
    void (assert.equal(refused.isError, true, name), assert.ok(['permission_denied', 'unknown_tool'].includes(String(refused.structuredContent?.code)), name));
  }
  let doc = '';
  try {
    doc = readFileSync(new URL(`../${REMOTE_DOC}`, import.meta.url), 'utf8');
  } catch {
    // Reported below as a missing Tools section.
  }
  const section = doc.split(/^## Tools$/m)[1]?.split(/^## /m)[0] ?? '';
  const documented = new Map(
    section
      .split(/^### /m)
      .slice(1)
      .map((s) => [/^`([^`]+)`/.exec(s)?.[1] ?? s.split('\n')[0], s] as const),
  );
  const problems: string[] = [];
  if (!section) problems.push('Add a "## Tools" section with one "### `tool_name`" heading per tool.');
  for (const tool of listed) {
    const entry = documented.get(tool.name);
    if (!entry) {
      problems.push(`Add this under "## Tools":\n\n${docEntry(tool)}`);
      continue;
    }
    for (const [name, s] of Object.entries(tool.inputSchema.properties ?? {}))
      if (!entry.includes(`| \`${name}\` |`)) problems.push(`Add this row to the argument table of ### \`${tool.name}\`:\n\n${argRow(name, s, !!tool.inputSchema.required?.includes(name))}`);
  }
  for (const name of documented.keys()) if (!listed.some((tool) => tool.name === name)) problems.push(`Remove ### \`${name}\` from "## Tools": tools/list no longer has it.`);
  if (problems.length) assert.fail(`${REMOTE_DOC} is out of sync with tools/list for a remote bot:\n\n${problems.join('\n\n')}\n`);
});
const DNS = 'office-mac.tail08b849.ts.net';
const STATUS = {
  BackendState: 'Running',
  Self: { DNSName: `${DNS}.`, TailscaleIPs: ['100.101.102.103', 'fd7a:115c:a1e0::1'], UserID: 4463762094514452 },
  User: { '4463762094514452': { ID: 4463762094514452, LoginName: 'owner@example.com', DisplayName: 'Office Owner' } },
  CurrentTailnet: { Name: 'owner@example.com', MagicDNSSuffix: 'tail08b849.ts.net', MagicDNSEnabled: true },
};
const SKEW = 'Warning: client version "1.104.2-te26db7a57" != tailscaled server version "1.104.4-t938213198-gd38c96d6a"\n';
const servedAt = (port: number, proxy: string) => ({ TCP: { [port]: { HTTPS: true } }, Web: { [`${DNS}:${port}`]: { Handlers: { '/': { Proxy: proxy } } } } });
function fakeTailscale(start: { TCP?: Record<string, unknown>; Web?: Record<string, unknown> } = {}, up = true) {
  const state = { serve: { TCP: { ...start.TCP }, Web: { ...start.Web } } as { TCP: Record<string, unknown>; Web: Record<string, unknown> }, up, calls: [] as string[][] };
  const run: CliRun = async (_bin, args) => {
    state.calls.push(args);
    if (!state.up) return { ok: false, stdout: '', stderr: 'failed to connect to local tailscaled; it doesn’t appear to be running\n' };
    if (args[0] === 'status') return { ok: true, stdout: JSON.stringify(STATUS), stderr: SKEW };
    if (args[0] === 'serve' && args[1] === 'status') return { ok: true, stdout: Object.keys(state.serve.TCP).length ? JSON.stringify(state.serve, null, 2) : '{}\n', stderr: SKEW };
    const port = Number(args.find((a) => a.startsWith('--https='))?.slice('--https='.length));
    if (args.at(-1) === 'off') void (delete state.serve.TCP[port], delete state.serve.Web[`${DNS}:${port}`]);
    else {
      const next = servedAt(port, args.at(-1)!);
      void (Object.assign(state.serve.TCP, next.TCP), Object.assign(state.serve.Web, next.Web));
    }
    return { ok: true, stdout: '', stderr: SKEW };
  };
  return { ...state, state, cli: () => new TailscaleCli(['tailscale'], run) };
}
test('Serve ports: the office reuses its own mapping, reclaims its old one and never takes another service’s', () => {
  const other = { port: 8443, proxy: 'http://127.0.0.1:3000', funnel: false };
  assert.deepEqual(planServe([other], 'http://127.0.0.1:4611'), { port: 8444, existing: false });
  assert.deepEqual(planServe([other, { port: 8444, proxy: 'http://127.0.0.1:4611', funnel: false }], 'http://127.0.0.1:4611'), { port: 8444, existing: true });
  assert.deepEqual(planServe([{ port: 8445, proxy: 'http://127.0.0.1:5000', funnel: false }], 'http://127.0.0.1:4611', 8445, 'http://127.0.0.1:5000'), { port: 8445, existing: false });
  assert.deepEqual(planServe([{ port: 8445, proxy: 'http://127.0.0.1:5000', funnel: false }], 'http://127.0.0.1:4611', 8445, 'http://127.0.0.1:6000'), { port: 8443, existing: false });
  assert.deepEqual(serveFailure(`${SKEW}error: cannot serve web; already serving TCP\n`), { message: 'error: cannot serve web; already serving TCP' });
});
test('the office serves external workers on its tailnet by itself, keeps the URL across restarts and unserves only its own mapping', async (t) => {
  const r = rig(t);
  const ts = fakeTailscale(servedAt(8443, 'http://127.0.0.1:3000'));
  const opts = { dataDir: r.dir, office: r.office, mcp: { floor: r.floor, settings: () => r.settings }, floors: () => r.floors.map((f) => ({ id: f.id, name: f.def.name })), backendPort: 0, log() {} };
  const first = new RemoteMcp({ ...opts, cli: ts.cli() });
  t.after(() => first.stop());
  const on = await first.start();
  void (assert.equal(on.on, true, 'on by default'), assert.equal(on.status, 'serving'), assert.equal(on.url, `https://${DNS}:8444/office/mcp`, 'another service keeps 8443'));
  assert.equal(ts.state.calls.filter((c) => c[1] === '--bg').length, 1);
  const bot = on.bots.find((b) => b.id === r.remote.worker.id)!;
  assert.deepEqual(bot.connection, { url: on.url, headers: { Authorization: `Bearer ${r.remote.token}`, 'x-droid-office-worker-id': r.remote.worker.id } });
  assert.match(remoteMcpConfig(bot.connection!), /"type": "http"/);
  const backend = (ts.state.serve.Web[`${DNS}:8444`] as { Handlers: { '/': { Proxy: string } } }).Handlers['/'].Proxy;
  const client = new Client({ name: 'bot', version: '1' });
  t.after(() => client.close());
  const headers = { ...bot.connection!.headers, host: `${DNS}:8444`, 'tailscale-user-login': 'owner@example.com' };
  await client.connect(new StreamableHTTPClientTransport(new URL('/office/mcp', backend), { fetch: proxyFetch, requestInit: { headers } }));
  assert.ok((await client.listTools()).tools.some((tool) => tool.name === 'office_inbox'));
  const added = first.add('Claw');
  const claw = added.bots.find((b) => b.name === 'Claw')!;
  assert.equal(claw.floor, undefined, 'a bot sits on no floor');
  const rotated = first.rotate(claw.id).bots.find((b) => b.id === claw.id)!;
  assert.notEqual(rotated.connection!.headers.Authorization, claw.connection!.headers.Authorization);
  const keyed = first.addKey(claw.id, 'relay').bots.find((b) => b.id === claw.id)!;
  void (assert.equal(keyed.keys[0].name, 'relay'), assert.match(keyed.keys[0].connection!.headers.Authorization, /^Bearer [a-f0-9]{64}$/));
  assert.notEqual(keyed.keys[0].connection!.headers.Authorization, rotated.connection!.headers.Authorization, 'a named key is its own credential');
  void (assert.equal(keyed.keys[0].connection!.headers['x-droid-office-worker-id'], claw.id), assert.deepEqual(first.revokeKey(claw.id, keyed.keys[0].id).bots.find((b) => b.id === claw.id)!.keys, []));
  void (assert.equal(
    first.revoke(claw.id).bots.some((b) => b.id === claw.id),
    false,
  ),
  first.stop());
  const again = new RemoteMcp({ ...opts, cli: ts.cli() });
  void (t.after(() => again.stop()), assert.equal((await again.start()).url, on.url, 'same URL after a restart'));
  assert.equal(ts.state.calls.filter((c) => c[1] === '--bg').length, 1, 'the mapping tailscaled kept is reused');
  const off = await again.set(false);
  void (assert.equal(off.status, 'off'), assert.equal(off.url, undefined), assert.deepEqual(Object.keys(ts.state.serve.TCP), ['8443'], 'the other service is untouched'));
  assert.equal(JSON.parse(readFileSync(path.join(r.dir, REMOTE_MCP_FILE), 'utf8')).on, false);
  const stillOff = new RemoteMcp({ ...opts, cli: ts.cli() });
  void (assert.equal((await stillOff.start()).status, 'off'), assert.equal((await stillOff.set(true)).url, on.url, 'turned back on, at the same address'), stillOff.stop());
});
test('without Tailscale the office still opens, says why, and serves once Tailscale is up', async (t) => {
  const r = rig(t);
  const ts = fakeTailscale({}, false);
  const service = new RemoteMcp({ dataDir: r.dir, office: r.office, mcp: { floor: r.floor, settings: () => r.settings }, cli: ts.cli(), backendPort: 0, log() {} });
  t.after(() => service.stop());
  const down = await service.start();
  void (assert.equal(down.status, 'unavailable'), assert.match(down.reason!, /Tailscale isn’t running/), assert.equal(down.bots[0].connection, undefined), (ts.state.up = true));
  const up = await service.refresh();
  void (assert.equal(up.status, 'serving'), assert.equal(up.url, `https://${DNS}:8443/office/mcp`));
});
test('while Tailscale waits on the owner, opening Settings does not run serve again', async (t) => {
  const r = rig(t);
  const calls: string[][] = [];
  const run: CliRun = async (_bin, args) => {
    calls.push(args);
    if (args[0] === 'status') return { ok: true, stdout: JSON.stringify(STATUS), stderr: '' };
    if (args[1] === 'status') return { ok: true, stdout: '{}\n', stderr: '' };
    return { ok: false, stdout: 'Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=nXXXX\n', stderr: '' };
  };
  const service = new RemoteMcp({ dataDir: r.dir, office: r.office, mcp: { floor: r.floor, settings: () => r.settings }, cli: new TailscaleCli(['tailscale'], run), backendPort: 0, retryMs: 60_000, log() {} });
  t.after(() => service.stop());
  const waiting = await service.start();
  void (assert.equal(waiting.status, 'unavailable'), assert.equal(waiting.fixUrl, 'https://login.tailscale.com/f/serve?node=nXXXX'));
  const serves = () => calls.filter((c) => c[1] === '--bg').length;
  assert.equal(serves(), 1);
  const again = await service.refresh();
  void (assert.equal(again.fixUrl, waiting.fixUrl), assert.equal(serves(), 1, 'the admin link is still the answer; serve would only block on it again'));
});
test('a building lead’s subagents on a real floor report to it from no desk, and removing the bot frees them', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'remote-floors-'));
  const store = new RemoteWorkers(dir);
  const { worker: grok } = store.add('Grok');
  void (mkdirSync(path.join(dir, 'alpha')), writeFileSync(path.join(dir, 'alpha', 'workers.json'), JSON.stringify([{ id: 'sub', kind: 'agent', name: 'Byte', deskId: 'desk-2', lead: grok.id }])));
  const settings = { ...SUBAGENT_DEFAULTS, visits: true, maxPerLead: 3 };
  const now = 1000;
  const floors: RemoteFloor[] = [];
  const office = new RemoteOffice(store, () => floors);
  const managers: WorkerManager[] = [];
  const updates: WorkerInfo[] = [];
  const agents: BuildingAgents = { identity: (id) => store.identity(id), known: (id) => !!store.identity(id), tell: (id, text, floor) => store.enqueue(id, text, floor) };
  t.after(() => {
    for (const f of floors) void (f.whiteboard.stop(), (f.team as Team).stop(), (f.visits as Visits).stop());
    for (const m of managers) m.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const open = (id: string) => {
    const data = path.join(dir, id);
    mkdirSync(data, { recursive: true });
    const floor = {} as RemoteFloor;
    const m = new WorkerManager(
      dir,
      data,
      'missing-test-agent',
      [],
      { url: 'http://127.0.0.1:1', token: '' },
      { update: (w) => updates.push({ ...w }), remove: (wid) => workerLeft(wid, agents, floor), data() {}, screen() {}, toast() {} },
      undefined,
      undefined,
      undefined,
      true,
      { agents, floor: id },
    );
    managers.push(m);
    const get = (wid: string) => m.get(wid) ?? m.buildingIdentity(wid);
    const team = new Team(
      {
        list: () => m.list(),
        get,
        deskOccupied: (d) => m.deskOccupied(d),
        officeDefault: undefined,
        hire: () => 'No hiring in this test',
        prompt: (wid, text) => m.tell(wid, text),
        resume: (wid, text) => m.resume(wid, text),
        kill: (wid) => m.kill(wid),
        tail: (wid, lines) => m.tail(wid, lines),
        setTask: (wid, task) => m.setTask(wid, task),
      },
      { dataDir: data, dir: data, git: false, settings: () => settings, toast() {}, now: () => now },
    );
    const visits = new Visits(
      {
        list: () => m.list(),
        get: (wid) => m.get(wid),
        tail: (wid, lines) => m.tail(wid, lines),
        prompt: (wid, text) => m.prompt(wid, text),
        tell: (wid, text) => m.tell(wid, text),
        resume: (wid, text) => m.resume(wid, text),
        cancelTurn: (wid) => m.cancelTurn(wid),
        turnScreen: (wid) => m.turnScreen(wid),
      },
      { on: () => settings.visits, emit() {}, now: () => now },
    );
    return Object.assign(floor, { id, dir: data, def: { name: id }, workers: m, team, visits, whiteboard: new WhiteboardStore(data) }), floors.push(floor), floor;
  };
  const alpha = open('alpha');
  void (open('beta'), assert.equal((await alpha.team.handle(alpha.workers.get('sub')!, { action: 'report', text: 'Alpha finished' })).status, 200));
  void (assert.equal(alpha.team.inbox(grok.id).length, 1, 'the floor keeps its report to the lead'), assert.ok(office.inbox(grok.id).messages.some((m) => /Alpha finished/.test(m.text) && m.floor === 'alpha')));
  void (assert.ok(
    floors.every((f) => f.workers.list().every((w) => !w.remote)),
    'no floor lists a building agent',
  ),
  assert.ok(
    updates.every((w) => !w.remote),
    'no worker.update carries one',
  ));
  void (store.report(grok.id, 'working', 'Reading the issue'), assert.deepEqual([store.identity(grok.id)?.status, store.identity(grok.id)?.activity], ['working', 'Reading the issue']));
  void (assert.equal(new RemoteWorkers(dir).identity(grok.id)?.status, 'offline', 'what it reported is gone after a restart, until it reports again'), office.revoke(grok.id));
  void (assert.equal(store.identity(grok.id), undefined), assert.equal(alpha.workers.get('sub')?.lead, undefined, 'its subagents carry on as independent workers'));
});
test('old seated bots load without a desk, and floors tell them through their inbox without a terminal', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'remote-manager-'));
  writeFileSync(path.join(dir, 'remote-workers.json'), JSON.stringify([{ id: 'remote-old', floor: 'beta', deskId: 'desk-1', name: 'Grok', createdAt: 1, token: 'b'.repeat(64), inbox: [] }]));
  const store = new RemoteWorkers(dir);
  const worker = store.identity('remote-old')!;
  void (assert.equal(worker.deskId, '', 'its old desk is free'), assert.equal(worker.remote, true));
  const data = path.join(dir, 'alpha');
  void (mkdirSync(data), writeFileSync(path.join(data, 'workers.json'), JSON.stringify([{ id: 'sub', kind: 'agent', name: 'Byte', deskId: 'desk-2', lead: worker.id }])));
  const managers: WorkerManager[] = [];
  t.after(() => {
    for (const m of managers) m.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const agents: BuildingAgents = { identity: (id) => store.identity(id), known: (id) => !!store.identity(id), tell: (id, text, floor) => store.enqueue(id, text, floor) };
  const make = (floor: string) => {
    const data = path.join(dir, floor);
    mkdirSync(data, { recursive: true });
    const m = new WorkerManager(dir, data, 'missing-test-agent', [], { url: 'http://127.0.0.1:1', token: '' }, { update() {}, remove() {}, data() {}, screen() {}, toast() {} }, undefined, undefined, undefined, true, { agents, floor });
    return managers.push(m), m;
  };
  const claimed = [
    { id: worker.id, kind: 'agent', name: 'Grok', deskId: 'desk-3' },
    { id: 'orchestrator', kind: 'agent', name: 'Orchestrator', deskId: 'desk-4' },
  ];
  void (mkdirSync(path.join(dir, 'gamma')), writeFileSync(path.join(dir, 'gamma', 'workers.json'), JSON.stringify(claimed)), (agents.known = (id) => id === 'orchestrator' || !!store.identity(id)));
  const gamma = make('gamma');
  void (assert.deepEqual(gamma.list(), [], 'a floor seats nobody under a building agent’s id'), assert.equal(gamma.authenticate('orchestrator', ''), undefined), gamma.shutdown());
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(dir, 'gamma', 'workers.json'), 'utf8')).map((w: { id: string }) => w.id),
    claimed.map((w) => w.id),
    'the records stay on disk',
  );
  const alpha = make('alpha');
  const beta = make('beta');
  void (assert.equal(alpha.get('sub')?.lead, worker.id), assert.equal(beta.get(worker.id), undefined, 'not in a floor’s worker list'), assert.equal(beta.buildingIdentity(worker.id)?.remote, true));
  void (assert.equal(beta.authenticate(worker.id, 'b'.repeat(64)), undefined), assert.equal(beta.threadSession(worker.id), undefined), assert.equal(beta.agentFolder(worker.id), undefined));
  void (assert.equal(alpha.tell(worker.id, 'Report from alpha'), undefined), assert.equal(store.inbox(worker.id).messages[0].floor, 'alpha'), assert.match(beta.resume(worker.id)!, /not started from a floor/));
  void (beta.shutdown(), assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'beta', 'workers.json'), 'utf8')), []), assert.equal(new RemoteWorkers(dir).workers().length, 1));
});
