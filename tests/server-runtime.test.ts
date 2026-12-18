import test from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { WebSocket } from 'ws';
import type { Floor } from '../src/server/floor.js';
import type { DevicesStore } from '../src/server/devices.js';
import type { Client } from '../src/server/server-runtime/client.js';
import { createClientTransport } from '../src/server/server-runtime/transport.js';
import { createHttpHandler } from '../src/server/server-runtime/http.js';
import { isFloorHttpPath } from '../src/server/server-runtime/floor-http.js';
import { voiceSessionConfig } from '../src/server/voice-settings.js';
import { defaultVoiceSettings } from '../src/shared/voice-settings.js';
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
  slow.ws.bufferedAmount = 4 * 1024 * 1024 + 1;
  let generation = 0;
  const floor = { id: 'a', workers: { get: () => ({ status: 'needs_input' }), fullScreen: () => ({ cols: 80, rows: 24, seq: generation, lines: {} }) } } as unknown as Floor;
  const floors = new Map([[floor.id, floor]]);
  const clients = new Map([local, remote, slow].map((c) => [c.client.id, c.client]));
  const transport = createClientTransport({ clients, floors });
  void (t.after(() => transport.clearOffFloorScreens()), transport.broadcastOffFloorScreen(floor, 'worker'), (generation = 1), transport.broadcastOffFloorScreen(floor, 'worker'), (generation = 2));
  void (transport.broadcastOffFloorScreen(floor, 'worker'), assert.equal(remote.sent.length, 1), t.mock.timers.tick(49), assert.equal(remote.sent.length, 1), t.mock.timers.tick(1), assert.equal(remote.sent.length, 2));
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
test('/api/voice/calls serves every owner session the office lets in: paired, or an office link without pairing', async () => {
  const state = { calls: [], today: { calls: 1 } };
  const { calls, handler } = httpContext({
    access: (req) => (req.url?.includes('d=') ? { ok: true, device: { id: 'browser', kind: 'browser' }, header: false } : req.url?.includes('t=') ? { ok: true } : { ok: false }),
    voiceCalls: () => state,
  });
  const hit = async (path: string, method = 'GET') => {
    const { res, output } = response();
    await handler(request(path, method), res);
    return { ...output, body: output.body ? JSON.parse(output.body) : undefined };
  };
  await hit('/api/voice/calls');
  assert.deepEqual(calls, ['refused']);
  const link = await hit('/api/voice/calls?t=office-link');
  void (assert.equal(link.status, 200), assert.deepEqual(link.body, state));
  const paired = await hit('/api/voice/calls?d=paired-token');
  void (assert.equal(paired.status, 200), assert.deepEqual(paired.body, state));
  const post = await hit('/api/voice/calls?d=paired-token', 'POST');
  void (assert.equal(post.status, 405), assert.equal(new Headers(post.headers).get('allow'), 'GET'));
});
test('/api/voice/settings serves the voice settings to owner sessions, never the key', async () => {
  const state = { model: 'gemini-4-live', off: ['read_terminal'], envKey: 'AIza…abcd' };
  const { calls, handler } = httpContext({ access: (req) => (req.url?.includes('t=') ? { ok: true } : { ok: false }), voiceSettings: () => state as never });
  const hit = async (path: string, method = 'GET') => {
    const { res, output } = response();
    await handler(request(path, method), res);
    return { ...output, body: output.body ? JSON.parse(output.body) : undefined };
  };
  void (await hit('/api/voice/settings'), assert.deepEqual(calls, ['refused']));
  const ok = await hit('/api/voice/settings?t=office-link');
  void (assert.equal(ok.status, 200), assert.deepEqual(ok.body, state));
  assert.equal((await hit('/api/voice/settings?t=office-link', 'POST')).status, 405);
});
test('/api/voice/office and /api/voice/terminal answer owner GETs without an Origin header and forward query params', async () => {
  const officeSnap = { orchestrator: { status: 'idle' }, floors: [{ name: 'web', workers: [] }] };
  const seen: { office?: string; terminal?: [string, string | undefined, number | undefined] } = {};
  const { calls, handler } = httpContext({
    access: (req) => (req.url?.includes('t=') ? { ok: true } : { ok: false }),
    voiceOffice: (floor) => ((seen.office = floor), officeSnap),
    voiceTerminal: (name, floor, lines) => ((seen.terminal = [name, floor, lines]), { worker: name, floor, status: 'working', lines: 1, terminal: 'ok' }),
  });
  const hit = async (path: string, method = 'GET', origin?: string) => {
    const { res, output } = response();
    await handler(request(path, method, origin), res);
    return { ...output, body: output.body ? JSON.parse(output.body) : undefined };
  };
  void (await hit('/api/voice/office'), assert.deepEqual(calls, ['refused'], 'the owner gate still applies'));
  assert.equal((await hit('/api/voice/office?t=link', 'POST', 'http://localhost:1234')).status, 405);
  const office = await hit('/api/voice/office?t=link&floor=web');
  void (assert.equal(office.status, 200, 'a same-origin browser GET carries no Origin'), assert.deepEqual(office.body, officeSnap), assert.equal(seen.office, 'web'));
  const terminal = await hit('/api/voice/terminal?t=link&name=Kai&floor=web&lines=25');
  void (assert.equal(terminal.status, 200), assert.deepEqual(seen.terminal, ['Kai', 'web', 25]), assert.equal(terminal.body.terminal, 'ok'));
  assert.equal((await hit('/api/voice/terminal?t=link&name=Kai', 'POST', 'http://localhost:1234')).status, 405);
  const { res, output } = response();
  await handler(request('/api/voice/scrollback?t=link&name=Kai', 'GET'), res);
  assert.notEqual(output.status, 200, 'the old route is gone');
});
test('/api/voice/stop takes only an owner POST with the office Origin or a paired device header', async () => {
  const stops: [string | undefined, string | undefined][] = [];
  const { handler } = httpContext({
    access: (req) => (req.url?.includes('d=') ? { ok: true, device: { id: 'phone', kind: 'phone' }, header: req.headers['x-device'] === '1' } : req.url?.includes('t=') ? { ok: true } : { ok: false }),
    voiceStop: (name, floor) => (stops.push([name, floor]), name ? { stopped: name, floor: floor ?? 'web', result: `I stopped ${name}’s current turn on web.` } : { error: 'Nothing was stopped.' }),
  });
  const hit = async (path: string, method: string, body: unknown, origin?: string, headers: Record<string, string> = {}) => {
    const { res, output } = response();
    const req = Object.assign(Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]), request(path, method, origin));
    Object.assign(req.headers, headers);
    await handler(req, res);
    return { ...output, body: output.body ? JSON.parse(output.body) : undefined };
  };
  const get = await hit('/api/voice/stop?t=link', 'GET', {});
  void (assert.equal(get.status, 405), assert.equal(new Headers(get.headers).get('allow'), 'POST'));
  assert.equal((await hit('/api/voice/stop?t=link', 'POST', { name: 'Kai' })).status, 403, 'no Origin');
  assert.equal((await hit('/api/voice/stop?t=link', 'POST', { name: 'Kai' }, 'https://foreign.example')).status, 403, 'another site');
  assert.equal((await hit('/api/voice/stop?d=tok', 'POST', { name: 'Kai' })).status, 403, 'a device token without its header');
  for (const raw of ['', 'not json', '42', 'null', '[]', '"Kai"', '{"name":123}', '{"floor":["web"]}'])
    assert.equal((await hit('/api/voice/stop?t=link', 'POST', raw, 'http://localhost:1234')).status, 400, `an unreadable body (${JSON.stringify(raw)}) never defaults to stopping the Orchestrator`);
  assert.deepEqual(stops, [], 'nothing refused was stopped');
  const ok = await hit('/api/voice/stop?t=link', 'POST', { name: ' Kai ', floor: 'web', extra: 1 }, 'http://localhost:1234');
  void (assert.equal(ok.status, 200), assert.deepEqual(ok.body, { stopped: 'Kai', floor: 'web', result: 'I stopped Kai’s current turn on web.' }));
  const phone = await hit('/api/voice/stop?d=tok', 'POST', {}, undefined, { 'x-device': '1' });
  void (assert.equal(phone.status, 200), assert.deepEqual(phone.body, { error: 'Nothing was stopped.' }));
  assert.deepEqual(stops, [
    ['Kai', 'web'],
    [undefined, undefined],
  ]);
});
test('/api/live/session requires an owner POST and distinguishes a missing key from a failed mint', async (t) => {
  let key: string | undefined;
  const { handler } = httpContext({ voiceSession: () => voiceSessionConfig(defaultVoiceSettings(), { office: key }) });
  const mint = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: `API key not valid: ${key}` } }, { status: 400 }));
  const hit = async (method: string, origin?: string) => {
    const { res, output } = response();
    const req = Object.assign(Readable.from([Buffer.from('{"handle":"not valid"}')]), request('/api/live/session', method, origin));
    await handler(req, res);
    return { ...output, body: JSON.parse(output.body) };
  };
  const get = await hit('GET');
  assert.equal(get.status, 405);
  assert.equal(new Headers(get.headers).get('allow'), 'POST');
  assert.equal((await hit('POST')).status, 403);
  const missing = await hit('POST', 'http://localhost:1234');
  assert.equal(missing.status, 409);
  assert.equal(missing.body.noKey, true);
  assert.equal(mint.mock.callCount(), 0);
  key = 'test-office-key';
  const failed = await hit('POST', 'http://localhost:1234');
  assert.equal(failed.status, 502);
  assert.deepEqual(failed.body, { error: 'Gemini refused the voice session (400): API key not valid: [redacted]' });
  assert.equal(mint.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(String(mint.mock.calls[0].arguments[1]?.body)).bidiGenerateContentSetup.sessionResumption, {});
});
test('/api/live/session mints a new call with the voice settings and lets a resumed call keep its own', async (t) => {
  const settings = { model: 'gemini-4-live', off: ['check_office' as const], thinkingLevel: 'HIGH' as const };
  const { handler } = httpContext({ voiceSession: () => voiceSessionConfig(settings, { office: 'test-office-key' }) });
  const mint = t.mock.method(globalThis, 'fetch', async () => Response.json({ name: 'auth_tokens/test' }));
  const hit = async (body: unknown) => {
    const { res, output } = response();
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), request('/api/live/session', 'POST', 'http://localhost:1234'));
    await handler(req, res);
    const setup = JSON.parse(String(mint.mock.calls.at(-1)?.arguments[1]?.body)).bidiGenerateContentSetup;
    return {
      session: JSON.parse(output.body),
      model: setup.model,
      tools: setup.tools[0].functionDeclarations.map((d: { name: string }) => d.name),
      thinkingLevel: setup.generationConfig?.thinkingConfig?.thinkingLevel,
    };
  };
  const fresh = await hit({});
  void (assert.equal(fresh.model, 'models/gemini-4-live'), assert.deepEqual(fresh.tools, ['escalate', 'read_terminal', 'stop_work']), assert.equal(fresh.thinkingLevel, 'HIGH'));
  void (assert.equal(fresh.session.model, 'gemini-4-live'), assert.deepEqual(fresh.session.tools, fresh.tools));
  const resumed = await hit({ handle: 'h1', model: 'gemini-live-1', tools: ['escalate', 'check_office', 'read_terminal'], thinkingLevel: 'MINIMAL' });
  void (assert.equal(resumed.model, 'models/gemini-live-1'), assert.deepEqual(resumed.tools, ['escalate', 'check_office', 'read_terminal']), assert.equal(resumed.thinkingLevel, 'MINIMAL'));
  const resumedFallback = await hit({ handle: 'h1', thinkingLevel: 'XHIGH' });
  assert.equal(resumedFallback.thinkingLevel, 'HIGH');
  const ignored = await hit({ model: 'gemini-live-1', tools: ['escalate'], thinkingLevel: 'MINIMAL' });
  void (assert.equal(ignored.model, 'models/gemini-4-live', 'only a resumed call keeps its own'), assert.deepEqual(ignored.tools, ['escalate', 'read_terminal', 'stop_work']), assert.equal(ignored.thinkingLevel, 'HIGH'));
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
