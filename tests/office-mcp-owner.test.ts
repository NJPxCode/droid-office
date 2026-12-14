import './helpers/neutral-shell.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { RemoteWorkers } from '../src/server/remote-workers.js';
import { RemoteOffice, type RemoteFloor } from '../src/server/remote-office.js';
import { remoteMcpListener } from '../src/server/remote-mcp-http.js';
import { createOfficeMcp, type OfficeMcpFloor } from '../src/server/office-mcp/index.js';
import { OWNER_ACTIONS, findWorker, pickFloor, roster, type OwnerAction, type OwnerFloor, type OwnerOffice, type OwnerReply } from '../src/server/office-mcp/owner.js';
import { OWNER_TOOLS } from '../src/server/office-mcp/owner-tools.js';
import { z } from 'zod';
import { WhiteboardStore } from '../src/server/whiteboard.js';
import { loadConfig } from '../src/server/config.js';
import { startServer } from '../src/server/server.js';
import { SUBAGENT_DEFAULTS, type ServerMsg, type WorkerInfo } from '../src/shared/protocol.js';
import { DESKS } from '../src/shared/layout.js';
import { readMenu } from '../src/shared/asks.js';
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
const worker = (id: string, name: string, extra: Partial<WorkerInfo> = {}): WorkerInfo => ({
  id,
  name,
  kind: 'agent',
  deskId: 'desk-1',
  color: '#888',
  status: 'idle',
  acked: true,
  createdAt: 1,
  createdBy: 'Owner',
  cols: 100,
  rows: 30,
  open: false,
  ...extra,
});
const building = (): OwnerFloor[] => [
  { id: 'f-app', name: 'app', workers: [worker('grok', 'Grok', { remote: true, deskId: 'desk-1' }), worker('b-1', 'Byte', { lead: 'grok', deskId: 'desk-2', createdAt: 2 })] },
  {
    id: 'f-api',
    name: 'api',
    workers: [
      worker('pixel', 'Pixel', { deskId: 'desk-3', task: { name: 'Fix login', summary: 'The session expires' }, activeModel: 'opus', activeEffort: 'high', worktree: { path: 'w', branch: 'office/pixel', base: 'abc' } }),
      worker('b-2', 'Byte', { deskId: 'desk-4' }),
    ],
  },
  { id: 'f-docs', name: 'docs', workers: [worker('sh', 'Sandy 🐚', { kind: 'shell', deskId: 'desk-5' })] },
];
test('the building roster spans floors in elevator order, with desks, tasks, models and whose subagent each is', () => {
  const all = roster(building(), 'grok');
  assert.deepEqual(
    all.map((w) => [w.name, w.floorNumber, w.floor]),
    [
      ['Grok', 1, 'f-app'],
      ['Byte', 1, 'f-app'],
      ['Pixel', 2, 'f-api'],
      ['Byte', 2, 'f-api'],
      ['Sandy 🐚', 3, 'f-docs'],
    ],
  );
  const [grok, byte, pixel] = all;
  void (assert.equal(grok.you, true), assert.equal(grok.remote, true), assert.deepEqual([byte.yours, byte.lead], [true, { id: 'grok', name: 'Grok' }]), assert.equal(pixel.yours, false));
  void (assert.equal(pixel.task, 'Fix login: The session expires'), assert.deepEqual([pixel.model, pixel.effort, pixel.worktree], ['opus', 'high', { branch: 'office/pixel' }]));
  void (assert.equal(pixel.desk, DESKS.find((d) => d.id === 'desk-3')?.label ?? 'desk-3'),
  assert.deepEqual(
    roster(building(), 'grok', 'f-api').map((w) => w.id),
    ['pixel', 'b-2'],
  ));
});
test('floors resolve by id, elevator number or name; workers by id or name, refusing ambiguity and unknown names', () => {
  const floors = building();
  for (const ref of ['f-api', '2', 'API']) assert.deepEqual(pickFloor(floors, ref), { floor: floors[1], number: 2 });
  assert.match(pickFloor(floors, '4') as string, /No floor 4\. Floors: 1 app \(f-app\), 2 api \(f-api\), 3 docs \(f-docs\)/);
  const pixel = findWorker(floors, 'pixel');
  void (assert.ok(typeof pixel !== 'string'), assert.deepEqual([pixel.worker.id, pixel.number], ['pixel', 2]), assert.match(findWorker(floors, 'Byte') as string, /several floors \(1 app: b-1, 2 api: b-2\)/));
  void (assert.equal((findWorker(floors, 'Byte', '2') as { worker: WorkerInfo }).worker.id, 'b-2'), assert.equal((findWorker(floors, 'B-1') as { worker: WorkerInfo }).worker.id, 'b-1', 'an id works case-insensitively'));
  assert.equal((findWorker(floors, 'sandy') as { worker: WorkerInfo }).worker.id, 'sh', 'a shell answers to its name without the shell mark');
  void (assert.match(findWorker(floors, 'Nobody') as string, /No worker called Nobody in the building/), assert.match(findWorker(floors, 'Pixel', 'app') as string, /No worker called Pixel on that floor/));
  const repeated = floors.map((f) => ({ ...f, name: 'same' }));
  void (assert.match(pickFloor(repeated, 'same') as string, /Several floors are called same/), assert.deepEqual(pickFloor(repeated, '2'), { floor: repeated[1], number: 2 }));
  const numericName = floors.map((f, i) => ({ ...f, name: i === 2 ? '1' : f.name }));
  void (assert.match(pickFloor(numericName, '1') as string, /both an elevator number/), assert.deepEqual(pickFloor(numericName, 'f-docs'), { floor: numericName[2], number: 3 }));
});
async function remoteRig(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'owner-mcp-'));
  const cleanups: (() => void | Promise<void>)[] = [];
  t.after(async () => {
    try {
      for (const fn of cleanups.reverse()) await fn();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
  const store = new RemoteWorkers(dir);
  const people = new Map<string, WorkerInfo>();
  const whiteboard = new WhiteboardStore(dir);
  cleanups.push(() => whiteboard.stop());
  const team = { handle: async () => ({ status: 200, body: { canHire: true, subagents: 0, max: 4, wakeLead: true } }), cannotHire: () => undefined, hasNews: () => false, inbox: () => [], onWorkerGone() {} };
  const visits = { handle: () => ({ status: 403, body: { error: 'off' } }), cannotVisit: () => 'Visits are off', onWorkerGone() {} };
  const floor = {
    id: 'f-app',
    dir,
    def: { name: 'app' },
    workers: {
      list: () => [...people.values()],
      get: (id: string) => people.get(id),
      authenticate: () => undefined,
      remoteSeat: () => DESKS.find((d) => ![...people.values()].some((w) => w.deskId === d.id))!.id,
      attachRemote: (w: WorkerInfo) => void people.set(w.id, w),
      detachRemote: (id: string) => void people.delete(id),
      releaseRemoteLead() {},
      remoteStatus() {},
    },
    team,
    visits,
    whiteboard,
  } as unknown as RemoteFloor;
  const office = new RemoteOffice(store, () => [floor]);
  cleanups.push(() => office.stop());
  const grok = office.add('Grok');
  people.set('b-1', worker('b-1', 'Byte', { lead: grok.worker.id, deskId: 'desk-2', createdAt: Number.MAX_SAFE_INTEGER }));
  const calls: { msg: Record<string, unknown>; floor?: string; by: string }[] = [];
  const floors = () => [{ id: 'f-app', name: 'app', workers: [...people.values()] }, ...building().slice(1)];
  const answers: Record<string, (msg: Record<string, unknown>) => OwnerReply> = {};
  const owner: OwnerOffice = {
    floors,
    mission: () => [{ worker: grok.worker, team: [] }],
    tail: (id, lines, floorId) => (id === 'office-shell' ? (floorId === 'f-api' ? 'npm test\nok' : undefined) : id === 'pixel' ? `last ${lines} lines of Pixel` : undefined),
    act: async (by, msg, opts) => (calls.push({ msg, floor: opts?.floor, by: by.name }), answers[msg.t]?.(msg) ?? { notes: [] }),
  };
  const hostname = 'office.example.ts.net';
  const server = remoteMcpListener({ remote: office, owner, remoteTransport: { hostname: () => hostname, owner: () => undefined }, settings: () => ({ ...SUBAGENT_DEFAULTS }), floor: () => undefined });
  void (server.listen(0, '127.0.0.1'), await once(server, 'listening'), cleanups.push(async () => void (server.closeAllConnections(), await new Promise<void>((resolve) => server.close(() => resolve())))));
  const client = new Client({ name: 'owner-test', version: '1' });
  cleanups.push(() => client.close());
  const url = new URL('/office/mcp', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  await client.connect(new StreamableHTTPClientTransport(url, { fetch: proxyFetch, requestInit: { headers: { host: `${hostname}:8443`, Authorization: `Bearer ${grok.token}`, 'x-droid-office-worker-id': grok.worker.id } } }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { error: r.isError === true, text: (r.content as { text?: string }[]).map((c) => c.text ?? '').join('\n'), data: r.structuredContent };
  };
  return { client, call, calls, answers, owner, grok: grok.worker, people, dir };
}
test('an external worker sees the whole building and every worker’s terminal through the Office MCP', async (t) => {
  const r = await remoteRig(t);
  const names = (await r.client.listTools()).tools.map((x) => x.name);
  for (const name of ['office_roster', 'office_look', 'office_send_home', ...OWNER_TOOLS.map((tool) => tool.name)]) assert.ok(names.includes(name), name);
  void (assert.ok(!names.includes('office_owner'), 'no untyped owner gateway'), assert.match(r.client.getInstructions()!, /owner-level access/));
  const who = await r.call('office_whoami');
  void (assert.match(who.text, /Owner access: yes/), assert.doesNotMatch(who.text, /office_owner/), assert.equal(who.data?.ownerAccess, true));
  const all = await r.call('office_roster');
  void (assert.equal(all.error, false, all.text), assert.match(all.text, /^Floor 1: app \(f-app\), 1 worker\n {2}Byte \(b-1\) \[your subagent\], idle/));
  assert.match(all.text, /Floor 2: api \(f-api\), 2 workers\n {2}Pixel \(pixel\), idle\n {4}Task: Fix login: The session expires/);
  void (assert.match(all.text, /Floor 3: docs \(f-docs\), 1 worker\n {2}Sandy 🐚 \(sh\) \[shell\], idle/), assert.match(all.text, /\n\nMission Control\n {2}Grok \(.+\) \[you, external\], Mission Control, offline/));
  void (assert.equal((all.data!.workers as unknown[]).length, 4), assert.equal((all.data!.mission as unknown[]).length, 1));
  void (assert.deepEqual((all.data!.mission as Array<Record<string, unknown>>)[0], { id: r.grok.id, name: 'Grok', status: 'offline', teamCount: 0 }), assert.equal('workerLabelsEnabled' in all.data!, false));
  const compactPixel = (all.data!.workers as Array<Record<string, unknown>>).find((w) => w.id === 'pixel')!;
  for (const dropped of ['floorName', 'floorNumber', 'desk', 'you', 'worktree', 'model', 'effort', 'deepLink', 'cwd']) assert.equal(dropped in compactPixel, false, `compact office_roster drops ${dropped}`);
  assert.equal(compactPixel.branch, 'office/pixel');
  const fullRoster = await r.call('office_roster', { detail: 'full' });
  void (assert.equal(fullRoster.error, false, fullRoster.text), assert.match(fullRoster.text, /Floor 2: api \(f-api\), 2 workers\n {2}Pixel \(pixel\), .*, idle, opus high\n {4}Task: Fix login: The session expires/));
  assert.equal(fullRoster.data!.workerLabelsEnabled, true);
  const fullPixel = (fullRoster.data!.workers as Array<Record<string, unknown>>).find((w) => w.id === 'pixel')!;
  void (assert.equal(fullPixel.model, 'opus'), assert.ok(typeof fullPixel.deepLink === 'string'));
  const withLinks = await r.call('office_roster', { include: ['links'] });
  const linkedPixel = (withLinks.data!.workers as Array<Record<string, unknown>>).find((w) => w.id === 'pixel')!;
  void (assert.ok(typeof linkedPixel.deepLink === 'string', 'include: ["links"] adds deepLink in compact mode'), assert.equal('model' in linkedPixel, false, 'include: ["links"] stays compact'));
  const one = await r.call('office_roster', { floor: '3' });
  void (assert.deepEqual(
    (one.data!.workers as { id: string }[]).map((w) => w.id),
    ['sh'],
  ),
  assert.match((await r.call('office_roster', { floor: 'attic' })).text, /No floor attic/));
  const lookDefault = await r.call('office_look', { name: 'Pixel' });
  void (assert.equal(lookDefault.error, false, lookDefault.text), assert.equal(lookDefault.data?.lines, 0, 'agent workers default to lines: 0'));
  void (assert.match(lookDefault.text, /Pixel on floor 2 \(api\):\n\nState: idle/), assert.doesNotMatch(lookDefault.text, /last .* lines of Pixel/));
  const lookFive = await r.call('office_look', { name: 'Pixel', lines: 5 });
  void (assert.match(lookFive.text, /Pixel on floor 2 \(api\):\n\nlast 5 lines of Pixel/), assert.equal('text' in lookFive.data!, false, 'office_look does not duplicate terminal text in structuredContent'));
  void (assert.equal(lookFive.data?.tail, 5), assert.equal(lookFive.data?.terminalBytes, Buffer.byteLength('last 5 lines of Pixel', 'utf8')));
  const lookShell = await r.call('office_look', { name: 'office-shell', floor: 'api' });
  void (assert.match(lookShell.text, /api's shell:\n\nnpm test/), assert.equal(lookShell.data?.tail, 40, 'office-shell keeps default 40 lines'), assert.equal('text' in lookShell.data!, false));
  void (assert.equal((await r.call('office_look', { name: 'Byte' })).error, true, 'a repeated name needs a floor or id'), assert.equal(r.calls.length, 0, 'reading the building takes no owner action'));
});
test('Mission Control is discoverable before a session and building agents cannot control each other', async (t) => {
  const r = await remoteRig(t);
  const bot = worker('other-bot', 'Orchestrator', { remote: true, deskId: '' });
  const dormant = worker('orchestrator', 'Orchestrator', { deskId: '', activity: 'Ready for its first prompt' });
  r.owner.mission = () => [
    { worker: bot, team: [] },
    { worker: dormant, team: [] },
    { worker: r.grok, team: [] },
  ];
  const compactRoster = await r.call('office_roster');
  assert.match(compactRoster.text, /Orchestrator \(orchestrator\) \[orchestrator\]/);
  const fullRoster = await r.call('office_roster', { detail: 'full' });
  assert.match(fullRoster.text, /Ready for its first prompt/);
  const lookZero = await r.call('office_look', { name: 'orchestrator' });
  void (assert.equal(lookZero.error, false, 'default lines: 0 reads dormant Orchestrator structured state'), assert.match(lookZero.text, /Orchestrator in Mission Control:\n\nState: idle/));
  const lookTerm = await r.call('office_look', { name: 'orchestrator', lines: 20 });
  void (assert.equal(lookTerm.error, true), assert.match(lookTerm.text, /has no terminal yet/, 'the fixed id never resolves to the bot with the same name'));
  for (const id of ['orchestrator', 'other-bot', r.grok.id])
    for (const [name, args] of [
      ['office_worker_prompt', { workerId: id, prompt: 'Do something' }],
      ['office_worker_interrupt', { workerId: id }],
      ['office_send_home', { name: id }],
      ['office_worker_answer', { workerId: id, menu: { choices: [{ number: 1, label: 'Yes' }], freeText: false }, choice: 1 }],
    ] as const) {
      const result = await r.call(name, args);
      void (assert.equal(result.error, true, name), assert.match(result.text, /building agent in Mission Control/, name));
    }
  void (assert.equal(r.calls.length, 0, 'no refused action reached the owner handler'), assert.equal((await r.call('office_worker_thread', { workerId: 'orchestrator' })).error, false));
  assert.equal(r.calls[0].msg.workerId, 'orchestrator');
  const outside = await r.call('office_worker_thread', { workerId: 'other-bot' });
  void (assert.equal(outside.error, true), assert.match(outside.text, /runs outside this office, so it has no conversation to read/), assert.doesNotMatch(outside.text, /may read it/));
  assert.equal(r.calls.length, 1, 'a bot’s thread asks the owner handler for nothing');
});
test('office_look bounds worker and boss-shell output while preserving the latest text', async (t) => {
  const r = await remoteRig(t);
  const long = `${'older\n'.repeat(10_000)}latest output`;
  r.owner.tail = () => long;
  for (const args of [
    { name: 'Pixel', lines: 400 },
    { name: 'office-shell', floor: 'api', lines: 400 },
  ]) {
    const result = await r.call('office_look', args);
    void (assert.equal(result.error, false), assert.equal('text' in (result.data ?? {}), false, 'terminal text stays in content only'), assert.equal(result.data?.tail, 400), assert.equal(result.data?.truncated, true));
    void (assert.equal(result.data?.terminalBytes, 48_000), assert.match(result.text, /\[Truncated: latest 48,000 characters\]/), assert.ok(result.text.endsWith('latest output')), assert.ok(result.text.length < 48_100));
  }
});
test('office_send_home sends anyone home through the owner’s path, keeping the worktree unless asked', async (t) => {
  const r = await remoteRig(t);
  r.answers['worker.worktree'] = (msg) => ({ notes: [], reply: { t: 'worker.worktree', workerId: String(msg.workerId), state: { exists: true, dirty: 1, ahead: 3, unpushed: 2 } } as ServerMsg });
  r.answers['worker.kill'] = (msg) => (msg.workerId === 'ghost' ? { error: 'No such worker', notes: [] } : { notes: [`Grok sent ${msg.workerId === 'pixel' ? 'Pixel' : 'Sandy 🐚'} home`, "Kept Pixel's worktree and branch office/pixel"] });
  const sent = await r.call('office_send_home', { name: 'pixel' });
  assert.equal(sent.error, false, sent.text);
  assert.deepEqual(
    r.calls.map((c) => [c.msg.t, c.msg.workerId, c.msg.cleanup, c.by]),
    [
      ['worker.worktree', 'pixel', undefined, 'Grok'],
      ['worker.kill', 'pixel', 'keep', 'Grok'],
    ],
    'cleanup defaults to keep, after reading what the worktree holds',
  );
  assert.match(sent.text, /Sent Pixel home from floor 2 \(api\), cleanup keep\.\nIts worktree had 1 uncommitted file and 2 commits on no remote\.\nGrok sent Pixel home/);
  void (assert.deepEqual((sent.data as { worktree: { unpushed: number } }).worktree.unpushed, 2), (r.calls.length = 0), assert.equal((await r.call('office_send_home', { name: 'Sandy', cleanup: 'all' })).error, false));
  void (assert.deepEqual(
    r.calls.map((c) => [c.msg.t, c.msg.cleanup]),
    [['worker.kill', 'all']],
    'a worker without a worktree has nothing to inspect; all is passed only when asked',
  ),
  (r.calls.length = 0));
  const unknown = await r.call('office_send_home', { name: 'Nobody' });
  void (assert.equal(unknown.error, true), assert.match(unknown.text, /No worker called Nobody in the building\. office_roster lists everyone/), assert.equal(r.calls.length, 0, 'an unknown name sends nothing'));
  assert.match((await r.call('office_send_home', { name: 'Byte' })).text, /several floors/);
  assert.equal((await r.call('office_send_home', { name: 'Pixel', cleanup: 'everything' })).error, true, 'only keep, worktree or all');
  const self = await r.call('office_send_home', { name: r.grok.id });
  void (assert.equal(self.error, true, 'a building agent cannot send itself home through MCP'), assert.match(self.text, /building agent in Mission Control/), assert.match(self.text, /office_send_home is not available/));
  assert.notEqual(r.calls.at(-1)?.msg.workerId, r.grok.id);
});
test('focused owner tools report refusal, pending, unconfirmed and bounded replies', async (t) => {
  const r = await remoteRig(t);
  void ((r.answers['worker.prompt'] = () => ({ error: 'No such worker', notes: [] })), (r.answers['worker.spawn'] = () => ({ pending: true, notes: [] })));
  r.answers['worker.interrupt'] = () => ({ unconfirmed: true, notes: [] });
  r.answers['thread.read'] = () => ({ notes: [], reply: { t: 'thread.snapshot', workerId: 'b-1', text: 'x'.repeat(70_000) } as unknown as ServerMsg });
  const refused = await r.call('office_worker_prompt', { workerId: 'pixel', prompt: 'hi' });
  void (assert.equal(refused.error, true), assert.match(refused.text, /office_worker_prompt refused: No such worker/));
  assert.match((await r.call('office_worker_spawn', { floor: 'app' })).text, /started; no outcome yet/);
  const silent = await r.call('office_worker_interrupt', { workerId: 'pixel' });
  void (assert.equal(silent.error, false), assert.match(silent.text, /neither refused nor confirmed/, 'silence is not reported as done'), assert.equal(silent.data?.status, 'unconfirmed'));
  const big = await r.call('office_worker_thread', { workerId: 'b-1' });
  void (assert.match(big.text, /\[Truncated: \d+ more characters\]$/), assert.equal(r.calls.length, 4));
  void (assert.equal((await r.call('office_owner', { action: 'worker.spawn', args: {} })).error, true, 'old gateway cannot be called'), assert.equal(r.calls.length, 4));
});
const actionInputs: Record<Exclude<OwnerAction, 'worker.kill' | 'worker.worktree'>, Record<string, unknown>> = {
  'worker.spawn': { floor: 'app' },
  'worker.prompt': { workerId: 'pixel', prompt: 'Continue' },
  'worker.answer': {
    workerId: 'pixel',
    menu: {
      choices: [
        { number: 1, label: 'Yes' },
        { number: 2, label: 'No' },
      ],
      freeText: false,
    },
    choice: 1,
  },
  'worker.interrupt': { workerId: 'pixel' },
  'thread.read': { workerId: 'pixel' },
};
test('every retained owner tool has a strict self-contained schema', async (t) => {
  const r = await remoteRig(t);
  assert.deepEqual(new Set([...OWNER_TOOLS.map((tool) => tool.action), 'worker.kill', 'worker.worktree']), new Set(OWNER_ACTIONS));
  assert.equal(new Set(OWNER_TOOLS.map((tool) => tool.name)).size, OWNER_TOOLS.length);
  const listed = (await r.client.listTools()).tools;
  for (const entry of OWNER_TOOLS) {
    const definition = listed.find((tool) => tool.name === entry.name)!;
    void (assert.ok(definition, entry.name), assert.equal(definition.inputSchema.additionalProperties, false, entry.name), assert.ok(!('args' in (definition.inputSchema.properties ?? {})), entry.name));
    void (assert.ok(!('action' in (definition.inputSchema.properties ?? {})), entry.name), assert.doesNotMatch(definition.description ?? '', /protocol\.ts|ClientMsg/));
    const args = actionInputs[entry.action as Exclude<OwnerAction, 'worker.kill' | 'worker.worktree'>];
    const result = await r.call(entry.name, args);
    assert.equal(result.error, false, `${entry.name}: ${result.text}`);
    const sent = r.calls.at(-1)!;
    void (assert.equal(sent.msg.t, entry.action, entry.name), assert.equal(sent.by, 'Grok'));
    if (entry.scope === 'worker') assert.equal(sent.floor, 'f-api', entry.name);
    if (entry.scope === 'floor') assert.equal(sent.floor, 'f-app', entry.name);
    const count = r.calls.length;
    void (assert.equal((await r.call(entry.name, { ...args, unexpected: true })).error, true, entry.name), assert.equal(r.calls.length, count, 'unknown fields cannot reach the bridge'));
  }
  assert.equal(r.calls.length, OWNER_TOOLS.length);
  for (const entry of OWNER_TOOLS) assert.doesNotThrow(() => z.toJSONSchema(entry.inputSchema, { io: 'input' }));
});
test('office_worker_answer forwards the exact captured review snapshot', async (t) => {
  const r = await remoteRig(t);
  const menu = readMenu(readFileSync(new URL('../android/core/src/androidHostTest/resources/askuser-1.7.1-review.txt', import.meta.url), 'utf8').split('\n'))!;
  const result = await r.call('office_worker_answer', { workerId: 'pixel', menu, choice: 1 });
  void (assert.equal(result.error, false), assert.deepEqual(r.calls.at(-1), { by: 'Grok', floor: 'f-api', msg: { t: 'worker.answer', workerId: 'pixel', menu, choice: 1 } }));
});
test('focused tools resolve names, bind target floors and generate internal request ids', async (t) => {
  const r = await remoteRig(t);
  await r.call('office_worker_prompt', { workerId: 'Pixel', floor: '2', prompt: 'Continue' });
  void (assert.deepEqual(r.calls.at(-1), { by: 'Grok', floor: 'f-api', msg: { t: 'worker.prompt', workerId: 'pixel', prompt: 'Continue' } }), await r.call('office_worker_thread', { workerId: 'Pixel', before: 10 }));
  void (assert.equal(r.calls.at(-1)?.msg.before, 10), assert.equal(typeof r.calls.at(-1)?.msg.request, 'string'));
  const count = r.calls.length;
  for (const [name, args] of [
    ['office_worker_prompt', { workerId: 'Byte', prompt: 'Continue' }],
    ['office_worker_prompt', { workerId: 'Pixel', floor: 'app', prompt: 'Continue' }],
    ['office_worker_prompt', { workerId: 'Nobody', prompt: 'Continue' }],
    ['office_worker_spawn', { floor: 'missing' }],
  ] as const)
    assert.equal((await r.call(name, args)).error, true, name);
  assert.equal(r.calls.length, count, 'ambiguous, unknown or mismatched targets cannot act');
});
test('nested and conditional arguments are rejected before owner actions', async (t) => {
  const r = await remoteRig(t);
  const invalid: [string, Record<string, unknown>][] = [
    ['office_worker_thread', { workerId: 'pixel', before: -1 }],
    ['office_worker_spawn', { kind: 'cloud' }],
    ['office_worker_spawn', { kind: 'agent', cloud: { computerId: 'one' } }],
    ['office_worker_spawn', { kind: 'cloud', cloud: { computerId: 'one', environmentId: 'two' } }],
    ['office_worker_spawn', { kind: 'cloud', cloud: { computerId: 'one', extra: true } }],
    ['office_worker_answer', { ...actionInputs['worker.answer'], text: 'Yes' }],
    ['office_worker_answer', { workerId: 'pixel', menu: { choices: [], freeText: false }, choice: 1 }],
    ['office_worker_spawn', { model: 'bad model' }],
    ['office_worker_spawn', { model: 'x'.repeat(257) }],
    ['office_worker_spawn', { images: ['not-an-upload-id'] }],
    ['office_worker_spawn', { images: Array(11).fill('0123456789abcdef') }],
  ];
  for (const [name, args] of invalid) assert.equal((await r.call(name, args)).error, true, name);
  assert.equal(r.calls.length, 0);
});
test('send-home preserves cloud deletion capability and never claims uncertain dismissal succeeded', async (t) => {
  const r = await remoteRig(t);
  void (await r.call('office_send_home', { name: 'Sandy', deleteSession: true }), assert.equal(r.calls.at(-1)?.msg.deleteSession, true), (r.answers['worker.kill'] = () => ({ notes: [], unconfirmed: true })));
  const uncertain = await r.call('office_send_home', { name: 'Sandy' });
  void (assert.equal(uncertain.data?.status, 'unconfirmed'), assert.doesNotMatch(uncertain.text, /Sent .* home|key no longer works/), (r.answers['worker.kill'] = () => ({ notes: [], pending: true })));
  assert.equal((await r.call('office_send_home', { name: 'Sandy' })).data?.status, 'pending');
  r.answers['worker.worktree'] = () => ({ notes: [], reply: { t: 'worker.worktree', workerId: 'pixel', state: { exists: true, dirty: 2, ahead: 3, unpushed: 1 } } });
  for (const outcome of ['pending', 'unconfirmed'] as const) {
    r.answers['worker.kill'] = () => ({ notes: [], [outcome]: true });
    const result = await r.call('office_send_home', { name: 'Pixel', cleanup: 'all' });
    void (assert.equal(result.data?.status, outcome), assert.equal(result.data?.worker, 'pixel'), assert.equal(result.data?.floor, 'f-api'), assert.equal(result.data?.cleanup, 'all'));
    void (assert.equal(result.data?.deleteSession, false), assert.ok(result.data), assert.equal((result.data.worktree as { dirty: number }).dirty, 2));
    void (assert.match(result.text, /2 uncommitted files and 1 commit on no remote/), assert.doesNotMatch(result.text, /^Sent/));
  }
});
test('local workers never get owner access', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'owner-local-'));
  const cleanups: (() => void | Promise<void>)[] = [];
  t.after(async () => {
    try {
      for (const fn of cleanups.reverse()) await fn();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
  const whiteboard = new WhiteboardStore(dir);
  cleanups.push(() => whiteboard.stop());
  const me = worker('local', 'Ada');
  const acted: string[] = [];
  const owner: OwnerOffice = { floors: building, mission: () => [], tail: () => 'x', act: async (_by, msg) => (acted.push(msg.t), { notes: [] }) };
  const floor = {
    id: 'f-app',
    name: 'app',
    dir,
    workers: { authenticate: (id: string, token: string) => (id === 'local' && token === 'tok' ? me : undefined), get: (id: string) => (id === 'local' ? me : undefined), list: () => [me] },
    team: { handle: async () => ({ status: 200, body: {} }), cannotHire: () => 'no', hasNews: () => false },
    visits: { handle: () => ({ status: 403, body: {} }), cannotVisit: () => 'off' },
    whiteboard,
  } as unknown as OfficeMcpFloor;
  const mcp = createOfficeMcp({ owner, floor: () => floor, settings: () => ({ ...SUBAGENT_DEFAULTS }) });
  const server = createServer((req, res) => void mcp.handle(req, res));
  void (server.listen(0, '127.0.0.1'), await once(server, 'listening'), cleanups.push(async () => void (server.closeAllConnections(), await new Promise<void>((resolve) => server.close(() => resolve())))));
  const client = new Client({ name: 'local-test', version: '1' });
  cleanups.push(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/office/mcp`), { requestInit: { headers: { Authorization: 'Bearer tok', 'x-droid-office-worker-id': 'local' } } }));
  const names = (await client.listTools()).tools.map((x) => x.name);
  for (const name of ['office_roster', 'office_look', 'office_send_home', ...OWNER_TOOLS.map((tool) => tool.name)]) {
    assert.ok(!names.includes(name), name);
    const result = await client.callTool({ name, arguments: {} });
    void (assert.equal(result.isError, true, name), assert.match(JSON.stringify(result.content), /Only building agents have owner access/, name));
  }
  const guessed = await client.callTool({ name: 'office_send_home', arguments: { name: 'Pixel' } });
  void (assert.equal(guessed.isError, true), assert.match(JSON.stringify(guessed.content), /Only building agents have owner access/), assert.doesNotMatch(client.getInstructions()!, /owner-level access/));
  assert.deepEqual(acted, []);
});
test('owner actions from an external worker run through the owner’s own handler on any floor, attributed to it', { timeout: 60_000 }, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'owner-office-'));
  let office: Awaited<ReturnType<typeof startServer>> | undefined;
  let ws: WebSocket | undefined;
  t.after(async () => {
    try {
      ws?.terminate();
      if (office) {
        const closed = once(office.server, 'close');
        void (office.shutdown(), office.server.closeAllConnections(), await closed, await delay(100));
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
  const project = path.join(root, 'project');
  const home = path.join(root, 'home');
  for (const d of [project, home]) void (mkdirSync(d, { recursive: true }), execFileSync('git', ['init', '-q'], { cwd: d }));
  const cfg = loadConfig([project, '--home', home, '--projects', root, '--weather', 'clear', '--host', '127.0.0.1']);
  void ((cfg.port = 0), (office = await startServer(cfg)));
  const grok = worker('remote-grok', 'Grok', { remote: true, color: '#123456' });
  const first = office.owner.floors()[0];
  const base = `ws://127.0.0.1:${(office.server.address() as AddressInfo).port}/ws?name=Owner&floor=${first.id}`;
  const msgs: ServerMsg[] = [];
  void ((ws = new WebSocket(base, { origin: base.replace('ws:', 'http:').split('/ws')[0] })), ws.on('message', (raw) => msgs.push(JSON.parse(String(raw)))), await once(ws, 'open'));
  const added = new Promise<void>((resolve) =>
    ws.on('message', (raw) => {
      if ((JSON.parse(String(raw)) as ServerMsg).t === 'floor.added') resolve();
    }),
  );
  void (ws.send(JSON.stringify({ t: 'floor.add', dir: home })), await added);
  const second = office.owner.floors()[1];
  assert.ok(second, 'the project floor and the added one');
  const hired = await office.owner.act(grok, { t: 'worker.spawn', deskId: 'auto', kind: 'shell' }, { floor: second.id });
  void (assert.equal(hired.error, undefined, JSON.stringify(hired)), assert.ok(hired.workerId), assert.deepEqual(hired.notes, ['Grok opened a shell at a desk']));
  const shell = office.owner.floors()[1].workers.find((w) => w.id === hired.workerId)!;
  assert.ok(shell, 'it sits on the floor it was hired for');
  const missing = await office.owner.act(grok, { t: 'worker.kill', workerId: 'nobody', cleanup: 'keep' });
  assert.equal(missing.error, 'No such worker');
  const interrupted = await office.owner.act(grok, { t: 'worker.interrupt', workerId: 'nobody' });
  assert.equal(interrupted.error, 'No such worker');
  const aborted = new AbortController();
  void (aborted.abort(), assert.equal((await office.owner.act(grok, { t: 'thread.read', workerId: shell.id, request: 'r' }, { signal: aborted.signal })).pending, true, 'an already cancelled call returns at once'));
  const thread = await office.owner.act(grok, { t: 'thread.read', workerId: shell.id, request: 'r' });
  void (assert.equal(thread.reply?.t, 'thread.snapshot', 'an action with an answer gets it back'), assert.equal(thread.unconfirmed, undefined, 'its answer confirms it, including a refused shell thread'));
  const sent = await office.owner.act(grok, { t: 'worker.kill', workerId: shell.id, cleanup: 'keep' });
  void (assert.equal(sent.error, undefined, JSON.stringify(sent)), assert.ok(sent.notes.includes(`Grok sent ${shell.name} home`), sent.notes.join('; ')));
  assert.equal(
    office.owner.floors().some((f) => f.workers.some((w) => w.id === shell.id)),
    false,
  );
  assert.equal(
    msgs.some((m) => m.t === 'toast' && m.text === `Grok sent ${shell.name} home`),
    false,
    'the owner standing on another floor gets that floor’s toasts only',
  );
});
