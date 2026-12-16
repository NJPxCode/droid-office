import { writeFakeNode } from './helpers/fake-node.js';
import './helpers/neutral-shell.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { loadConfig } from '../src/server/config.js';
import { ChatProfile } from '../src/server/chat-profile.js';
import { HireSessions, hireSessions } from '../src/server/hire-sessions.js';
import { startServer } from '../src/server/server.js';
import { readMenu } from '../src/shared/asks.js';
import { CHAT_ATTACHMENT_PATH, CHAT_PROFILE_PATH, type ChatAttachment, type ChatOwnerProfile } from '../src/shared/floor-chat.js';
import { GUEST_WS_PROTOCOL, type GuestAuditPage, type GuestLinkCreated, type GuestLinksState, type GuestPreset } from '../src/shared/guest-links.js';
import type { ClientMsg, ServerMsg } from '../src/shared/protocol.js';
const DNS = 'office.guest-test.ts.net';
const GUEST_ORIGIN = `https://${DNS}`;
const EXPECTED_TAILSCALE = [/^status --json$/, /^(serve|funnel) status --json$/, /^funnel --bg --yes --https=443 http:\/\/127\.0\.0\.1:\d+$/, /^funnel --yes --https=443 off$/];
function stubTailscale(dir: string): { bin: string; log: string } {
  const bin = path.join(dir, 'tailscale');
  const log = path.join(dir, 'tailscale.log');
  const mapping = path.join(dir, 'tailscale-serve.json');
  const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${DNS}.`, TailscaleIPs: ['100.101.102.103'] }, CurrentTailnet: { MagicDNSEnabled: true } });
  const key = `${DNS}:443`;
  writeFileSync(
    bin,
    `#!/bin/sh
case "$*" in
  "status --json") echo "$*" >> '${log}'; printf '%s' '${status}'; exit 0 ;;
  "serve status --json"|"funnel status --json") echo "$*" >> '${log}'; if [ -f '${mapping}' ]; then cat '${mapping}'; else printf '{}'; fi; exit 0 ;;
  "funnel --bg --yes --https=443 http://127.0.0.1:"*)
    echo "$*" >> '${log}'
    printf '{"TCP":{"443":{"HTTPS":true}},"Web":{"${key}":{"Handlers":{"/":{"Proxy":"%s"}}}},"AllowFunnel":{"${key}":true}}' "$5" > '${mapping}'
    exit 0 ;;
  "funnel --yes --https=443 off") echo "$*" >> '${log}'; rm -f '${mapping}'; exit 0 ;;
esac
echo "UNEXPECTED $*" >> '${log}'
echo "tailscale stub: unexpected call: $*" >&2
exit 64
`,
  );
  return chmodSync(bin, 0o755), writeFileSync(log, ''), { bin, log };
}
function tailscaleCalls(log: string): string[] {
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  for (const call of calls)
    assert.ok(
      EXPECTED_TAILSCALE.some((re) => re.test(call)),
      `unexpected tailscale call: ${call}`,
    );
  return calls;
}
function watch(t: TestContext, ws: WebSocket) {
  t.after(() => ws.terminate());
  const messages: ServerMsg[] = [];
  const listeners = new Set<() => void>();
  let closed: { code: number; reason: string } | undefined;
  ws.on('message', (data) => {
    messages.push(JSON.parse(String(data)));
    for (const fn of listeners) fn();
  });
  void (ws.on('close', (code, reason) => {
    closed = { code, reason: String(reason) };
    for (const fn of listeners) fn();
  }),
  ws.on('error', () => undefined));
  const until = <T>(find: () => T | undefined, what: string, ms = 10_000): Promise<T> =>
    new Promise((resolve, reject) => {
      const check = () => {
        const found = find();
        if (found === undefined) return;
        void (clearTimeout(timer), listeners.delete(check), resolve(found));
      };
      const timer = setTimeout(() => void (listeners.delete(check), reject(new Error(`Timed out waiting for ${what}`))), ms);
      void (listeners.add(check), check());
    });
  function wait<T extends ServerMsg['t']>(type: T, pred: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true) {
    return until(() => messages.find((m): m is Extract<ServerMsg, { t: T }> => m.t === type && pred(m as Extract<ServerMsg, { t: T }>)), type);
  }
  let n = 0;
  const opened = once(ws, 'open');
  opened.catch(() => undefined);
  const send = (msg: ClientMsg) => ws.send(JSON.stringify(msg));
  const act = (msg: ClientMsg) => {
    const requestId = `r${++n}-${Math.random().toString(36).slice(2)}`;
    return send({ ...msg, requestId }), wait('action.result', (m) => m.requestId === requestId);
  };
  return { ws, messages, wait, until, send, act, closed: () => closed, opened };
}
async function rig(t: TestContext, { commits = false, session = 'process.stdin.resume();' } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'guest-ws-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const { bin, log } = stubTailscale(root);
  const home = path.join(root, 'home');
  const projects = path.join(root, 'projects');
  const alpha = path.join(projects, 'alpha');
  const beta = path.join(projects, 'beta');
  for (const dir of [home, alpha, beta]) {
    mkdirSync(dir, { recursive: true });
    if (dir !== home) execFileSync('git', ['init', '-q'], { cwd: dir });
    if (dir !== home && commits) execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir });
  }
  const cfg = loadConfig([alpha, '--home', home, '--projects', projects, '--weather', 'clear', '--host', '127.0.0.1', '--tailscale-bin', bin]);
  void (assert.equal(cfg.tailscaleBin, bin), (cfg.port = 0));
  if (commits) {
    const fake = path.join(root, 'fake-droid');
    void (writeFakeNode(fake, `if (process.argv[2] === '--version' || process.argv[2] === 'doctor') process.exit(1);\n${session}\n`, 0o755), (cfg.agentCmd = fake));
  }
  cfg.guestSharing = true;
  const office = await startServer(cfg);
  t.after(async () => {
    const closing = once(office.server, 'close');
    void (await office.shutdown(), office.server.closeAllConnections(), await closing, await delay(100));
  });
  const base = `http://127.0.0.1:${(office.server.address() as AddressInfo).port}`;
  const api = async <T>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const res = await fetch(`${base}${p}`, { method, headers: { origin: base, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: (await res.json()) as T };
  };
  const owner = watch(t, new WebSocket(`${base.replace('http:', 'ws:')}/ws?client=dashboard&name=Owner`, { origin: base }));
  const welcome = await owner.wait('welcome');
  const alphaId = welcome.floor!;
  const added = await owner.act({ t: 'floor.add', dir: beta });
  assert.equal(added.ok, true, added.error);
  const betaId = (await owner.wait('floor.added', (m) => m.dir === beta)).floor!;
  const hire = async () => {
    const r = await owner.act({ t: 'worker.spawn', deskId: 'auto', kind: 'shell' });
    return assert.equal(r.ok, true, r.error), r.workerId!;
  };
  const a1 = await hire();
  const a2 = await hire();
  const a3 = await hire();
  void (owner.send({ t: 'floor.go', floor: betaId }), await owner.wait('floor.enter', (m) => m.floor === betaId));
  const b1 = await hire();
  void (owner.send({ t: 'floor.go', floor: alphaId }), await owner.wait('floor.enter', (m) => m.floor === alphaId && m.workers.length === 3));
  const on = await api<GuestLinksState>('PUT', '/api/guest-links', { on: true });
  assert.equal(on.status, 200);
  for (let i = 0; i < 100; i++) {
    const s = await api<GuestLinksState>('GET', '/api/guest-links');
    if (s.body.transport.status === 'serving') break;
    await delay(50);
  }
  const backend = (JSON.parse(readFileSync(path.join(cfg.dataDir, 'guest-funnel.json'), 'utf8')) as { backendPort: number }).backendPort;
  assert.ok(tailscaleCalls(log).includes(`funnel --bg --yes --https=443 http://127.0.0.1:${backend}`));
  const link = async (label: string, preset: GuestPreset, extra: { floorId?: string; floorIds?: string[]; workerId?: string } = {}) => {
    const r = await api<GuestLinkCreated>('POST', '/api/guest-links', { label, preset, expiry: 'never', ...extra });
    return assert.equal(r.status, 200, JSON.stringify(r.body)), { id: r.body.link.id, token: new URL(r.body.url).hash.slice('#g='.length) };
  };
  const guest = (token: string, query = 'client=dashboard') => watch(t, new WebSocket(`ws://127.0.0.1:${backend}/ws?${query}`, [GUEST_WS_PROTOCOL, token], { headers: { host: `${DNS}`, origin: GUEST_ORIGIN } }));
  return { office, root, dataDir: cfg.dataDir, base, backend, api, owner, tailscaleLog: log, alphaId, betaId, alphaDir: alpha, a1, a2, a3, b1, link, guest };
}
test('the owner can save and clear an office-wide chat profile, but a guest cannot edit it', async (t) => {
  const r = await rig(t);
  const link = await r.link('Guest', 'edit-office');
  const guest = r.guest(link.token);
  assert.deepEqual((await guest.wait('chat.owner')).profile, { name: 'Owner' });
  const picture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY5QAAAAASUVORK5CYII=';
  assert.equal((await r.api('PUT', CHAT_PROFILE_PATH, { name: 'Jones', picture: 'https://example.com/avatar.png' })).status, 400);
  const saved = { name: 'Jones', picture };
  assert.deepEqual(await r.api<ChatOwnerProfile>('PUT', CHAT_PROFILE_PATH, { ...saved, name: ' Jones ' }), { status: 200, body: saved });
  void (assert.deepEqual((await guest.wait('chat.owner', (m) => m.profile.name === 'Jones')).profile, saved), assert.deepEqual((await r.api('GET', CHAT_PROFILE_PATH)).body, saved));
  void (assert.deepEqual(new ChatProfile(r.dataDir).get(), saved, 'a new store reads the saved profile'), assert.ok((await r.owner.act({ t: 'chat.send', floor: r.alphaId, text: 'Hello' })).ok));
  void (assert.deepEqual((await guest.wait('chat.message')).message.from, { id: 'owner', name: 'Jones' }), guest.send({ t: 'floor.go', floor: r.betaId }));
  assert.deepEqual((await guest.wait('chat.owner', (m) => m.floor === r.betaId)).profile, saved);
  const req = request(`http://127.0.0.1:${r.backend}${CHAT_PROFILE_PATH}`, { method: 'PUT', headers: { host: `${DNS}`, origin: GUEST_ORIGIN, authorization: `Bearer ${link.token}`, 'content-type': 'application/json' } });
  const response = once(req, 'response');
  req.end(JSON.stringify({ name: 'Not the owner' }));
  const [res] = (await response) as [IncomingMessage];
  void (assert.equal(res.statusCode, 404), res.resume(), assert.deepEqual((await r.api('GET', CHAT_PROFILE_PATH)).body, saved));
  void (assert.deepEqual((await r.api('PUT', CHAT_PROFILE_PATH, { name: '' })).body, { name: 'Owner' }), assert.deepEqual(new ChatProfile(r.dataDir).get(), { name: 'Owner' }));
});
test('an edit-office guest cannot receive, control or inject local telemetry', async (t) => {
  const r = await rig(t);
  const host = watch(t, new WebSocket(`${r.base.replace('http:', 'ws:')}/ws`, { origin: r.base }));
  await host.wait('welcome');
  const guest = r.guest((await r.link('Guest', 'edit-office')).token);
  await guest.wait('welcome');
  assert.equal((await host.act({ t: 'telemetry.set', on: true })).ok, true);
  for (const msg of [{ t: 'telemetry.set', on: false }, { t: 'telemetry.batch', events: [] }, { t: 'telemetry.open' }, { t: 'telemetry.delete' }] satisfies ClientMsg[]) {
    assert.equal((await guest.act(msg)).ok, false);
  }
  assert.equal(
    guest.messages.some((m) => m.t === 'telemetry'),
    false,
  );
  assert.equal((await host.act({ t: 'telemetry.delete' })).ok, true);
});
test('an edit-office guest cannot read or change the office-wide shell integration switch', async (t) => {
  const r = await rig(t);
  const guest = r.guest((await r.link('Guest', 'edit-office')).token);
  void (assert.equal('shellIntegration' in (await guest.wait('welcome')), false), assert.equal((await guest.act({ t: 'shellIntegration.set', on: false })).ok, false));
  const observer = watch(t, new WebSocket(`${r.base.replace('http:', 'ws:')}/ws`, { origin: r.base }));
  void (assert.deepEqual((await observer.wait('welcome')).shellIntegration, { on: true }), assert.equal((await r.owner.act({ t: 'shellIntegration.set', on: false })).ok, true));
  void (await r.owner.wait('shellIntegration', (m) => !m.state.on),
  guest.send({ t: 'ping', at: 1 }),
  await guest.wait('pong'),
  assert.equal(
    guest.messages.some((m) => m.t === 'shellIntegration'),
    false,
  ));
});
test('a worker across repositories comes and goes without a frame to a floor link that never saw it', { timeout: 60_000 }, async (t) => {
  const r = await rig(t, { commits: true });
  const { owner, alphaId, betaId } = r;
  const vf = r.guest((await r.link('Viewer - alpha', 'view-floor', { floorId: alphaId })).token);
  const vo = r.guest((await r.link('Viewer - office', 'view-office')).token);
  void (await vf.wait('welcome'), await vo.wait('welcome'));
  const hired = await owner.act({ t: 'worker.spawn', deskId: 'auto', kind: 'agent', worktree: true, repos: [betaId] });
  assert.equal(hired.ok, true, hired.error);
  const id = hired.workerId!;
  const seen = await owner.wait('worker.update', (m) => m.worker.id === id && !!m.worker.repos?.length);
  void (assert.deepEqual(
    seen.worker.repos?.map((x) => x.floor),
    [betaId],
  ),
  await vo.wait('worker.update', (m) => m.worker.id === id));
  const sent = await owner.act({ t: 'worker.kill', workerId: id, cleanup: 'all' });
  void (assert.equal(sent.ok, true, sent.error), await vo.wait('worker.remove', (m) => m.workerId === id), await vo.wait('building.remove', (m) => m.workerId === id && m.floor === alphaId));
  void (vf.send({ t: 'ping', at: 2 }),
  await vf.wait('pong'),
  assert.deepEqual(
    vf.messages.filter((m) => JSON.stringify(m).includes(id)),
    [],
    'no frame names it',
  ));
});
test('only the owner can resume a local session once across floors or fork it without consuming its history', async (t) => {
  const r = await rig(t, { commits: true });
  const { owner, alphaId, betaId } = r;
  const root = path.join(r.root, 'home', '.factory', 'sessions');
  const sessions = new HireSessions(root);
  const lookup = t.mock.method(hireSessions, 'resolve', (id: string) => sessions.resolve(id));
  const id = '9ae5fe2b-a9a2-40ae-8887-97c79ccdf750';
  const cwd = path.join(r.root, 'other-project');
  const dir = path.join(root, cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
  const transcript = path.join(dir, `${id}.jsonl`);
  mkdirSync(dir, { recursive: true });
  const history = [JSON.stringify({ type: 'session_start', id, cwd, title: 'Previous project' }), JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'An old request' }] } }), ''].join('\n');
  writeFileSync(transcript, history);
  writeFileSync(path.join(dir, `${id}.settings.json`), JSON.stringify({ model: 'claude-haiku-5-5', reasoningEffort: 'medium' }));
  const request = { t: 'worker.spawn', deskId: 'auto', cwd: r.root, model: 'auto', effort: 'max' } as const;
  const hire = { ...request, resumeSessionId: id };
  const fork = { ...request, forkSessionId: id };
  const guest = r.guest((await r.link('Editor', 'edit-office')).token);
  await guest.wait('welcome');
  for (const choice of [hire, fork]) {
    assert.match((await guest.act(choice)).error ?? '', /owner/);
    for (const options of [{ kind: 'shell' }, { kind: 'cloud' }, { cloud: {} }, { ssh: {} }] as const) assert.match((await owner.act({ ...choice, ...options })).error ?? '', /local Droid/);
  }
  assert.match((await owner.act({ ...hire, forkSessionId: id })).error ?? '', /not both/);
  assert.equal(lookup.mock.callCount(), 0);
  for (const invalid of ['', '../file', '--last', id.replace('9ae5', '1ae5')]) {
    assert.equal((await owner.act({ ...hire, resumeSessionId: invalid })).ok, false);
    assert.equal((await owner.act({ ...fork, forkSessionId: invalid })).ok, false);
  }
  const second = watch(t, new WebSocket(`${r.base.replace('http:', 'ws:')}/ws?client=dashboard&name=Owner`, { origin: r.base }));
  await second.wait('welcome');
  second.send({ t: 'floor.go', floor: betaId });
  await second.wait('floor.enter', (m) => m.floor === betaId);
  const replies = await Promise.all([owner.act(hire), second.act(hire)]);
  assert.equal(replies.filter((reply) => reply.ok).length, 1, JSON.stringify(replies));
  assert.match(replies.find((reply) => !reply.ok)?.error ?? '', /already uses/);
  const workerId = replies.find((reply) => reply.ok)!.workerId!;
  const floor = r.office.floors().find((f) => f.id === (replies[0].ok ? alphaId : betaId))!;
  const worker = floor.workers.get(workerId)!;
  assert.equal(worker.sessionId, id);
  assert.equal(worker.model, 'claude-haiku-5-5');
  assert.equal(worker.effort, 'medium');
  assert.equal(worker.prompt, undefined);
  assert.equal(floor.workers.agentFolder(workerId), floor.dir);
  const [winner, other] = replies[0].ok ? [owner, second] : [second, owner];
  const gate = floor.workers.modelGate;
  floor.workers.modelGate = (model) => (model === worker.model ? 'Saved model unavailable' : undefined);
  assert.equal((await winner.act(fork)).error, 'Saved model unavailable');
  floor.workers.modelGate = gate;
  const copy = await winner.act(fork);
  assert.ok(copy.ok, copy.error);
  const twin = floor.workers.get(copy.workerId!)!;
  assert.equal(twin.sessionId, undefined);
  assert.equal(twin.model, worker.model);
  assert.equal(twin.effort, worker.effort);
  assert.equal(twin.prompt, undefined);
  assert.equal(floor.workers.agentFolder(twin.id), floor.dir);
  assert.ok((await winner.act({ t: 'worker.kill', workerId: twin.id, deleteSession: true })).ok);
  assert.equal(worker.sessionId, id);
  assert.equal(readFileSync(transcript, 'utf8'), history);
  assert.ok(floor.workers.halt(workerId));
  assert.equal((await other.act(hire)).ok, false, 'an exited worker still owns its session');
  assert.ok((await winner.act({ t: 'worker.kill', workerId, deleteSession: true })).ok);
  assert.equal(readFileSync(transcript, 'utf8'), history);
  assert.ok((await other.act(hire)).ok, 'the session can be hired again after dismissal');
});
test('guests read workers through their Thread: no terminal stream, no resizing, and no shells', { timeout: 60_000 }, async (t) => {
  const r = await rig(t, { commits: true });
  const { owner, alphaId, a1 } = r;
  const hired = await owner.act({ t: 'worker.spawn', deskId: 'auto', kind: 'agent' });
  assert.equal(hired.ok, true, hired.error);
  const agent = hired.workerId!;
  await owner.wait('worker.update', (m) => m.worker.id === agent);
  const listed = await r.api<GuestLinksState>('GET', '/api/guest-links');
  const alpha = listed.body.targets.find((f) => f.id === alphaId)!;
  assert.deepEqual(
    alpha.workers.map((w) => w.id),
    [agent],
  );
  const toShell = await r.api<{ error: string }>('POST', '/api/guest-links', { label: 'Shell', preset: 'view-worker', floorId: alphaId, workerId: a1, expiry: 'never' });
  assert.equal(toShell.status, 400);
  const ef = r.guest((await r.link('Alex - alpha', 'edit-floor', { floorId: alphaId })).token);
  const welcome = await ef.wait('welcome');
  void (assert.deepEqual(
    welcome.workers.map((w) => w.id),
    [agent],
    'the floor’s shells never reach a guest',
  ),
  owner.send({ t: 'worker.attach', workerId: agent }));
  void (await owner.wait('term.snapshot', (m) => m.workerId === agent), ef.send({ t: 'worker.attach', workerId: agent }));
  const typed = await ef.act({ t: 'term.input', workerId: agent, data: 'guest-keys\r' });
  void (assert.equal(typed.ok, true, 'an edit guest still types keys, as its Thread does'), owner.send({ t: 'term.input', workerId: agent, data: 'owner-echo\r' }));
  await owner.wait('term.data', (m) => m.workerId === agent && m.data.includes('owner-echo'));
  const resized = await ef.act({ t: 'term.resize', workerId: agent, cols: 40, rows: 10 });
  void (assert.equal(resized.ok, false, 'a guest never resizes the owner’s terminal'), assert.equal((await ef.act({ t: 'worker.spawn', deskId: 'auto', kind: 'shell' })).ok, false, 'a guest never hires a shell'));
  void (ef.send({ t: 'ping', at: 3 }),
  await ef.wait('pong'),
  assert.deepEqual(
    ef.messages.filter((m) => m.t === 'term.snapshot' || m.t === 'term.data').map((m) => m.t),
    [],
    'no terminal frame reaches the guest',
  ));
  assert.deepEqual(
    ef.messages.filter((m) => JSON.stringify(m).includes(a1)),
    [],
    'no frame names a shell',
  );
});
test('a worker viewer can chat, type and share a file with their floor, but not another floor or after their worker leaves', async (t) => {
  const r = await rig(t, { commits: true });
  const { owner, alphaId, betaId } = r;
  const hired = await owner.act({ t: 'worker.spawn', deskId: 'auto', kind: 'agent' });
  assert.ok(hired.ok, hired.error);
  const link = await r.link('Alice', 'view-worker', { floorId: alphaId, workerId: hired.workerId });
  const worker = r.guest(link.token);
  const betaLink = await r.link('Bob', 'view-floor', { floorId: betaId });
  const beta = r.guest(betaLink.token);
  void (assert.deepEqual((await worker.wait('chat.snapshot')).you, { id: link.id, name: 'Alice' }), assert.deepEqual((await beta.wait('chat.snapshot')).messages, []));
  const secondTab = r.guest(link.token);
  void (await secondTab.wait('chat.snapshot'), worker.send({ t: 'chat.typing', floor: alphaId, typing: true }));
  const presence = await owner.wait('chat.presence', (m) => m.members.some((p) => p.typing));
  assert.deepEqual(
    presence.members.map((p) => [p.name, p.typing]),
    [
      ['Owner', false],
      ['Alice', true],
    ],
  );
  const attachment = async (token: string, floor: string, query: string, bytes?: string) => {
    const req = request(`http://127.0.0.1:${r.backend}${CHAT_ATTACHMENT_PATH}?floor=${floor}&${query}`, { method: bytes === undefined ? 'GET' : 'POST', headers: { host: `${DNS}`, origin: GUEST_ORIGIN, authorization: `Bearer ${token}` } });
    const response = once(req, 'response');
    req.end(bytes);
    const [res] = (await response) as [IncomingMessage];
    const chunks: Buffer[] = [];
    for await (const chunk of res) chunks.push(chunk);
    return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() };
  };
  const uploaded = await attachment(link.token, alphaId, 'name=agenda.txt', 'Schedule a design review');
  assert.equal(uploaded.status, 200);
  const file: ChatAttachment = JSON.parse(uploaded.body);
  const query = `id=${file.id}`;
  assert.equal((await attachment(link.token, alphaId, query)).status, 404, 'not published until sent');
  assert.ok((await worker.act({ t: 'chat.send', floor: alphaId, text: 'Agenda for people', attachment: file.id })).ok);
  const sent = (await owner.wait('chat.message', (m) => m.message.text === 'Agenda for people')).message;
  void (assert.deepEqual(sent.from, { id: link.id, name: 'Alice' }), assert.deepEqual(sent.attachments, [{ id: file.id, name: 'agenda.txt', size: 24, image: false }]));
  const downloaded = await attachment(link.token, alphaId, query);
  void (assert.equal(downloaded.body, 'Schedule a design review'), assert.match(downloaded.headers['content-disposition']!, /^attachment;/), assert.equal((await attachment(betaLink.token, alphaId, query)).status, 404));
  void (assert.equal((await attachment(link.token, betaId, 'name=wrong.txt', 'elsewhere')).status, 404), assert.equal((await worker.act({ t: 'chat.send', floor: betaId, text: 'wrong floor' })).ok, false));
  assert.ok((await owner.act({ t: 'chat.send', floor: alphaId, text: 'See you there' })).ok);
  assert.equal((await secondTab.wait('chat.message', (m) => m.message.text === 'See you there')).message.from.name, 'Owner');
  const other = r.guest((await r.link('Casey', 'view-office')).token);
  void (assert.deepEqual(
    (await other.wait('chat.snapshot')).messages.map((m) => m.text),
    ['Agenda for people', 'See you there'],
  ),
  other.send({ t: 'floor.go', floor: betaId }));
  assert.deepEqual((await other.wait('chat.snapshot', (m) => m.floor === betaId)).messages, []);
  const since = other.messages.length;
  void (assert.ok((await owner.act({ t: 'worker.kill', workerId: hired.workerId!, cleanup: 'all' })).ok), assert.equal((await attachment(link.token, alphaId, query)).status, 404));
  void (assert.equal((await worker.act({ t: 'chat.send', floor: alphaId, text: 'no longer on this floor' })).ok, false), assert.ok((await owner.act({ t: 'chat.send', floor: alphaId, text: 'After departure' })).ok));
  for (const s of [worker, beta, other]) void (s.send({ t: 'ping', at: 456 }), await s.wait('pong', (m) => m.at === 456), assert.ok(!s.messages.some((m) => m.t === 'chat.message' && m.message.text === 'After departure')));
  for (const messages of [beta.messages, other.messages.slice(since)]) assert.ok(!messages.some((m) => (m.t === 'chat.message' || m.t === 'chat.presence') && m.floor === alphaId));
});
test('the PTY gets only the prompts, and accepted guest inputs are attributed in the audit', async (t) => {
  const screen = ['  Execute: pwd', '', '> 1. Yes, allow', '  2. Yes, and always allow low risk commands', '  3. No, cancel', '', '  ↑↓ navigate   Enter select   Esc cancel'];
  const session = String.raw`
const fs = require('node:fs');
const { DROID_OFFICE_HOOK_URL: url, DROID_OFFICE_WORKER_ID: id, DROID_OFFICE_HOOK_TOKEN: token } = process.env;
async function hook(event, fields = {}) {
  const res = await fetch(url + '/hooks/droid?worker=' + id + '&v=2&event=' + event, { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ session_id: 'floor-chat-test', hook_event_name: event, ...fields }) });
  if (!res.ok) throw Error(event + ': ' + res.status);
}
let typed = '', asked = false;
process.stdin.setRawMode(true);
process.stdin.on('data', async (data) => {
  fs.appendFileSync(__dirname + '/typed', data);
  typed += data;
  if (!asked && typed.split('\r').length >= 3 && typed.includes('\x1b[201~')) {
    asked = true;
    process.stdout.write('\x1b[2J\x1b[H' + ${JSON.stringify(screen.join('\r\n'))});
    await hook('PreToolUse', { tool_name: 'Execute', tool_input: { command: 'pwd' } });
    await hook('Notification', { notification_type: 'permission_prompt' });
  } else if (asked && data.toString() === '\r') {
    await hook('PostToolUse', { tool_name: 'Execute' });
  }
});
hook('SessionStart');`;
  const r = await rig(t, { commits: true, session });
  const { alphaId: floor, owner } = r;
  const hired = await owner.act({ t: 'worker.spawn', deskId: 'auto', kind: 'agent' });
  assert.ok(hired.ok, hired.error);
  const workerId = hired.workerId!;
  await owner.wait('worker.update', (m) => m.worker.id === workerId && m.worker.sessionId === 'floor-chat-test');
  const view = r.guest((await r.link('Reader', 'view-floor', { floorId: floor })).token);
  const edit = r.guest((await r.link('Taylor', 'edit-floor', { floorId: floor })).token);
  for (const s of [view, edit]) await s.wait('chat.snapshot');
  void (await view.act({ t: 'thread.watch', workerId, on: true }), assert.ok((await edit.act({ t: 'chat.send', floor, text: 'Humans only: meeting at noon' })).ok));
  const prompt = { t: 'worker.prompt', workerId, prompt: 'Check the folder.' } as const;
  assert.equal((await view.act(prompt)).ok, false);
  for (const s of [owner, edit]) assert.ok((await s.act(prompt)).ok);
  await owner.wait('worker.update', (m) => m.worker.id === workerId && m.worker.ask?.kind === 'permission');
  const approve = { t: 'worker.answer', workerId, menu: readMenu(screen)!, choice: 1 } as const;
  assert.equal((await view.act(approve)).ok, false);
  const accepted = await edit.act(approve);
  assert.ok(accepted.ok, accepted.error);
  const { body } = await r.api<GuestAuditPage>('GET', '/api/guest-links/audit');
  assert.deepEqual(
    body.entries.map((e) => [e.linkLabel, e.action, e.target.workerId, e.detail]),
    [
      ['Taylor', 'permission.approve', workerId, 'pwd: Yes, allow'],
      ['Taylor', 'prompt', workerId, prompt.prompt],
    ],
  );
  const raw = readFileSync(path.join(r.root, 'typed'), 'utf8');
  void (assert.deepEqual(
    [...raw.matchAll(/\x1b\[200~([\s\S]*?)\x1b\[201~/g)].map((m) => m[1]),
    [prompt.prompt, prompt.prompt],
  ),
  assert.doesNotMatch(raw, /Taylor|Owner|Reader|Humans only|meeting at noon/));
});
