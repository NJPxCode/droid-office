import test from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { WebSocket } from 'ws';
import type { Floor } from '../src/server/floor.js';
import type { DevicesStore } from '../src/server/devices.js';
import type { Client } from '../src/server/server-runtime/client.js';
import type { ServerMsg } from '../src/shared/protocol.js';
import { createClientTransport } from '../src/server/server-runtime/transport.js';
import { createHttpHandler } from '../src/server/server-runtime/http.js';
import { isFloorHttpPath } from '../src/server/server-runtime/floor-http.js';
import { VOICE_API, defaultVoiceNarrationSettings } from '../src/shared/voice-settings.js';
function connection(id: string, floor = 'a') {
  const sent: unknown[] = [];
  let pings = 0;
  let terminated = 0;
  const ws = {
    readyState: WebSocket.OPEN as number,
    bufferedAmount: 0,
    send(data: unknown) {
      sent.push(JSON.parse(String(data)));
    },
    close() {},
    ping() {
      pings++;
    },
    terminate() {
      terminated++;
    },
  };
  const client: Client = { id, ws, floor, peer: { name: id, color: '#4f86f7' }, attached: new Set(), stale: new Set(), lastGongAt: 0, isAlive: true, dashboard: false, requests: new Set(), boards: new Map() };
  return { client, ws, sent, pings: () => pings, terminated: () => terminated };
}
test('transport preserves floor routing, exclusions and exact droppable buffer threshold', () => {
  const a = connection('a');
  const b = connection('b', 'b');
  const closed = connection('closed');
  closed.ws.readyState = WebSocket.CLOSED;
  const clients = new Map([a, b, closed].map((c) => [c.client.id, c.client]));
  const transport = createClientTransport({ clients, floors: new Map() });
  const floor = { id: 'a' } as Floor;
  const msg = { t: 'pong' as const, at: 1, now: 2 };
  void ((b.ws.bufferedAmount = 4 * 1024 * 1024), assert.equal(transport.broadcast(msg, 'a', true), false), assert.deepEqual(b.sent, [msg], 'the exact threshold still sends'), assert.equal(a.sent.length, 0));
  void (assert.equal(closed.sent.length, 0), b.ws.bufferedAmount++, assert.equal(transport.broadcast(msg, 'a', true), true), assert.equal(b.sent.length, 1), assert.equal(transport.toFloor(floor, msg, true), false));
  void (assert.deepEqual(a.sent, [msg]), assert.equal(transport.broadcast(msg), false, 'non-droppable messages ignore backpressure'), assert.equal(b.sent.length, 2));
});
test('companion previews keep the styled grid but omit laptop-only history and graphics', () => {
  const office = connection('office');
  const web = connection('web');
  const phone = connection('phone');
  const guest = connection('guest');
  guest.client.dashboard = true;
  guest.client.guest = {
    linkId: 'link',
    label: 'Guest',
    preset: 'view-worker',
    floorId: 'a',
    workerId: 'other',
    session: { preset: 'view-worker', write: false, scope: 'worker', floorId: 'a', workerId: 'other', missionControl: false },
  };
  web.client.dashboard = true;
  phone.client.device = 'paired';
  const clients = new Map([web, office, phone, guest].map((c) => [c.client.id, c.client]));
  const transport = createClientTransport({ clients, floors: new Map() });
  const screen: ServerMsg = { t: 'screen', workerId: 'worker', cols: 80, rows: 24, lines: { 0: [['menu', 2, -1, 1]] }, cursor: [3, 0], full: true };
  const frame: ServerMsg = {
    ...screen,
    above: [[['history', -1, -1, 0]]],
    placements: [{ id: 7, x: 1, y: 0, cols: 1, rows: 1, srcCol: 0, srcRow: 0, totalCols: 1, totalRows: 1 }],
    images: { 7: { format: 24, width: 1, height: 1, data: 'AAAA' } },
  };
  transport.toFloor({ id: 'a' } as Floor, frame);
  for (const c of clients.values()) transport.sendTo(c, frame);
  assert.deepEqual(office.sent, [frame, frame]);
  assert.deepEqual(web.sent, [screen, screen]);
  assert.deepEqual(phone.sent, [screen, screen]);
  assert.deepEqual(guest.sent, [], 'a cached preview must not bypass the guest grant');
  transport.toFloor({ id: 'a' } as Floor, { ...frame, workerId: 'other' });
  assert.deepEqual(guest.sent, [{ ...screen, workerId: 'other' }]);
});
test('terminal delivery marks stale once, resnapshots attached terminals after recovery, and stops timers', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const a = connection('a');
  const clients = new Map([[a.client.id, a.client]]);
  const transport = createClientTransport({ clients, floors: new Map() });
  const attached: string[] = [];
  const seen: string[] = [];
  const stop = transport.startTimers((wid) => (attached.push(wid), { data: 'current screen', cols: 80, rows: 24, shared: true }), { seen: (id: string) => seen.push(id) } as DevicesStore);
  void (t.after(stop), (a.client.device = 'phone'), a.client.attached.add('worker'), (a.ws.bufferedAmount = 8 * 1024 * 1024), transport.termData('worker', 'first', ['missing', a.client.id]));
  void (assert.equal(a.sent.length, 1, 'the exact terminal threshold sends'), a.ws.bufferedAmount++, transport.termData('worker', 'skipped', [a.client.id]), assert.deepEqual([...a.client.stale], ['worker']));
  void ((a.ws.bufferedAmount = 0), transport.termData('worker', 'also skipped until snapshot', [a.client.id]), a.client.stale.add('detached'), (a.ws.bufferedAmount = 1024 * 1024 + 1), t.mock.timers.tick(1000));
  void (assert.equal(attached.length, 0), a.ws.bufferedAmount--, t.mock.timers.tick(1000), assert.deepEqual(attached, ['worker']), assert.equal(a.client.stale.size, 0));
  void (assert.deepEqual(a.sent.at(-1), { t: 'term.snapshot', workerId: 'worker', data: 'current screen', cols: 80, rows: 24, shared: true }), t.mock.timers.tick(18_000), assert.equal(a.pings(), 1));
  void (assert.deepEqual(seen, ['phone']), t.mock.timers.tick(20_000), assert.equal(a.terminated(), 1, 'missing pong terminates rather than pinging again'), stop(), t.mock.timers.tick(40_000));
  void (assert.equal(a.pings(), 1), assert.equal(a.terminated(), 1));
});
test('off-floor screen coalescing uses the latest frame and cancels removed-worker and shutdown work', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const local = connection('local');
  const remote = connection('remote', 'b');
  const slow = connection('slow', 'b');
  const second = connection('second', 'c');
  const closed = connection('closed', 'c');
  closed.ws.readyState = WebSocket.CLOSED;
  slow.ws.bufferedAmount = 4 * 1024 * 1024 + 1;
  let generation = 0;
  const reads: number[] = [];
  const floor = { id: 'a', workers: { get: () => ({ status: 'needs_input' }), fullScreen: () => (reads.push(generation), { cols: 80, rows: 24, seq: generation, lines: {} }) } } as unknown as Floor;
  const floors = new Map([[floor.id, floor]]);
  const clients = new Map([local, closed, slow].map((c) => [c.client.id, c.client]));
  const transport = createClientTransport({ clients, floors });
  transport.broadcastOffFloorScreen(floor, 'worker');
  assert.deepEqual(reads, []);
  t.mock.timers.tick(50);
  for (const c of [remote, second]) clients.set(c.client.id, c.client);
  void (t.after(() => transport.clearOffFloorScreens()), transport.broadcastOffFloorScreen(floor, 'worker'), (generation = 1), transport.broadcastOffFloorScreen(floor, 'worker'), (generation = 2));
  void (transport.broadcastOffFloorScreen(floor, 'worker'), assert.equal(remote.sent.length, 1), t.mock.timers.tick(49), assert.equal(remote.sent.length, 1), t.mock.timers.tick(1), assert.equal(remote.sent.length, 2));
  assert.deepEqual(reads, [0, 2]);
  assert.deepEqual(second.sent, remote.sent);
  void (assert.equal((remote.sent[1] as { seq: number }).seq, 2), assert.equal(local.sent.length, 0), assert.equal(slow.sent.length, 0), transport.broadcastOffFloorScreen(floor, 'worker'));
  void (transport.clearOffFloorThrottle('worker'), t.mock.timers.tick(50), assert.equal(remote.sent.length, 2), transport.broadcastOffFloorScreen(floor, 'worker'), transport.broadcastOffFloorScreen(floor, 'worker'));
  void (floors.delete(floor.id), t.mock.timers.tick(50), assert.equal(remote.sent.length, 3, 'a removed floor never flushes its pending frame'), floors.set(floor.id, floor));
  void (transport.broadcastOffFloorScreen(floor, 'worker'), transport.broadcastOffFloorScreen(floor, 'worker'), transport.clearOffFloorScreens());
  const before = remote.sent.length;
  void (t.mock.timers.tick(1000), assert.equal(remote.sent.length, before));
});
function response() {
  const output = { status: 0, body: '', headers: {} };
  const res = {
    headersSent: false,
    writeHead(status: number, headers: object = {}) {
      return (output.status = status), (output.headers = headers), (this.headersSent = true), this;
    },
    end(body = '') {
      return (output.body = body), this;
    },
  } as unknown as ServerResponse;
  return { res, output };
}
const request = (url: string, method = 'GET', origin?: string): IncomingMessage => ({ url, method, headers: { host: 'localhost:1234', ...(origin ? { origin } : {}) }, socket: { remoteAddress: '127.0.0.1' } }) as IncomingMessage;
function httpContext(overrides: Partial<Parameters<typeof createHttpHandler>[0]> = {}) {
  const calls: string[] = [];
  const context = {
    cfg: { trustProxy: false },
    companion: { on: true },
    devices: { seen: () => calls.push('seen') },
    access: () => (calls.push('access'), { ok: true }),
    ownPage: () => false,
    publicFile: () => undefined,
    floorRequest: async () => void calls.push('floor'),
    serveCard: () => calls.push('card'),
    refuseHttp: () => calls.push('refused'),
    ...overrides,
  } as unknown as Parameters<typeof createHttpHandler>[0];
  return { calls, handler: createHttpHandler(context) };
}
test('HTTP capability routes bypass office auth, while floor APIs do not', async () => {
  const { calls, handler } = httpContext({ access: () => ({ ok: false }) });
  void (await handler(request('/whiteboard/c/any-cap/index.html'), response().res), assert.deepEqual(calls, ['card']), await handler(request('/api/docs'), response().res), assert.deepEqual(calls, ['card', 'refused']));
});
test('HTTP rejects foreign origins before floor resource dispatch', async () => {
  const { calls, handler } = httpContext();
  const { res, output } = response();
  void (await handler(request('/api/docs', 'GET', 'https://foreign.example'), res), assert.equal(output.status, 403), assert.deepEqual(calls, ['access']));
});
test('voice settings and provider lists are read-only for owner links; only same-origin or paired-header writes run', async () => {
  const settings = defaultVoiceNarrationSettings();
  const got: unknown[] = [];
  const { calls, handler } = httpContext({
    access: (req) => ({ ok: req.url?.includes('t=') === true }),
    voice: {
      settings: () => ({ settings, rewriteConfigured: false, hasRewriteKey: false }),
      change: (body) => (got.push(body), { settings, rewriteConfigured: true, hasRewriteKey: true }),
      providers: async () => ({ providers: [], localModels: [] }),
      setup: async () => ({ workerId: 'worker', floorId: 'floor' }),
      test: async () => ({ format: 'wav', sampleRate: 24000, data: 'AA==' }),
    },
  });
  const hit = async (url: string, method = 'GET', origin?: string, body = '') => {
    const r = response();
    const req = Object.assign(Readable.from([Buffer.from(body)]), request(url, method, origin));
    await handler(req, r.res);
    return { ...r.output, body: r.output.body ? JSON.parse(r.output.body) : undefined };
  };
  await hit(VOICE_API.settings);
  assert.deepEqual(calls, ['refused']);
  assert.deepEqual((await hit(`${VOICE_API.settings}?t=owner`)).body, { settings, rewriteConfigured: false, hasRewriteKey: false });
  assert.deepEqual((await hit(`${VOICE_API.providers}?t=owner`)).body, { providers: [], localModels: [] });
  assert.equal((await hit(`${VOICE_API.settings}?t=owner`, 'POST', undefined, '{"profileId":"plain"}')).status, 403);
  assert.deepEqual(got, []);
  assert.equal((await hit(`${VOICE_API.settings}?t=owner`, 'POST', 'http://localhost:1234', '{"profileId":"plain"}')).status, 200);
  assert.deepEqual(got, [{ profileId: 'plain' }]);
});
test('asynchronous extracted floor failures retain the HTTP handler error response', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const { handler } = httpContext({
    floorRequest: async () => {
      throw new Error('resource failure');
    },
  });
  const { res, output } = response();
  void (await handler(request('/api/docs'), res), assert.equal(output.status, 500), assert.deepEqual(JSON.parse(output.body), { error: 'Internal error' }), assert.equal(errors.mock.callCount(), 1));
});
test('floor route selection preserves method fallthrough and prefix semantics', () => {
  const writes = ['/api/term/drop', '/api/prompt/image', '/api/decor/picture', '/api/changes/file', '/api/factory/x', '/api/docs-extra', '/api/whiteboard/blob'];
  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) for (const route of writes) assert.equal(isFloorHttpPath(route, method), true, `${method} ${route}`);
  const reads = ['/api/thread/image', '/api/jira/ticket', '/api/search', '/api/gh/pull'];
  for (const route of reads) void (assert.equal(isFloorHttpPath(route, 'GET'), true, route), assert.equal(isFloorHttpPath(route, 'POST'), false, route));
  for (const route of ['/', '/index.html', '/api/health', '/api/factory', '/api/whiteboard', '/api/jira/ticket/extra']) assert.equal(isFloorHttpPath(route, 'GET'), false, route);
});
test('/api/agents/droid/commands resolves worker, orchestrator, and floor folders and 404s unknown or empty targets', async () => {
  const asked: string[] = [];
  const { handler } = httpContext({
    orchestrator: { cwd: '/orch' } as never,
    floors: new Map([['f1', { id: 'f1', dir: '/repo-floor' } as never]]),
    workersOf: (id: string) => (id === 'w1' ? ({ agentFolder: () => '/repo-worker' } as never) : undefined),
    droidCommands: { get: async (cwd?: string) => (asked.push(cwd ?? ''), [{ name: 'full-send', description: 'Ship end to end', source: 'skill' as const }]), forget: () => {} },
  });
  const hit = async (url: string) => {
    const r = response();
    return await handler(request(url), r.res), { status: r.output.status, body: JSON.parse(r.output.body) };
  };
  void (assert.equal((await hit('/api/agents/droid/commands?floor=f1')).status, 200), assert.equal((await hit('/api/agents/droid/commands?worker=w1')).status, 200));
  void (assert.equal((await hit('/api/agents/droid/commands?worker=orchestrator')).status, 200), assert.deepEqual(asked, ['/repo-floor', '/repo-worker', '/orch']));
  void (assert.equal((await hit('/api/agents/droid/commands?floor=missing')).status, 404), assert.equal((await hit('/api/agents/droid/commands?floor=f1&worker=')).status, 404));
  void (assert.equal((await hit('/api/agents/droid/commands?worker=unknown')).status, 404), assert.equal((await hit('/api/agents/droid/commands')).status, 404));
});
