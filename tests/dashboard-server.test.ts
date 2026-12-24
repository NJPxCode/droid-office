import { writeFakeNode } from './helpers/fake-node.js';
import './helpers/neutral-shell.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadConfig } from '../src/server/config.js';
import { Store } from '../src/client/state.js';
import { leaveFloorTerminals, startServer } from '../src/server/server.js';
import { readTelemetry, type TelemetryEvent } from '../src/server/telemetry/store.js';
import { HOOK_VERSION } from '../src/server/workers.js';
import { WorkerThreadReader } from '../src/server/worker-thread.js';
import { Worktrees } from '../src/server/worktrees.js';
import { DevicesStore } from '../src/server/devices.js';
import { OFFICE_MCP_PATH, OFFICE_MCP_WORKER_HEADER } from '../src/server/office-mcp/index.js';
import { ORCHESTRATOR_ID } from '../src/shared/mission-control.js';
import { ROOF } from '../src/shared/rooftop.js';
import { splitImages } from '../src/shared/drops.js';
import type { ClientMsg, ServerMsg } from '../src/shared/protocol.js';
import { OWNER_AUTHOR } from '../src/shared/whiteboard.js';
import type { PairingState } from '../src/shared/devices.js';
import { tailnetProxy } from './tailnet-proxy.js';
async function office(t: TestContext, home?: string, agent?: string) {
  const dir = home ?? mkdtempSync(path.join(os.tmpdir(), 'dashboard-'));
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let stopped = false;
  const stop = async (keep = false) => {
    if (stopped || !server) return;
    stopped = true;
    const closing = once(server.server, 'close');
    const stoppedOffice = server.shutdown(keep);
    void (server.server.closeAllConnections(), await closing, await stoppedOffice);
  };
  if (!home)
    void (t.after(async () => {
      try {
        await stop();
      } finally {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      }
    }),
    execFileSync('git', ['init', '-q'], { cwd: dir }));
  else t.after(() => stop());
  const cfg = loadConfig(['--home', dir, '--projects', dir, dir, '--weather', 'clear', '--host', '0.0.0.0', ...(agent ? ['--agent', agent] : [])]);
  void ((cfg.port = 0), (server = await startServer(cfg)));
  const port = (server.server.address() as AddressInfo).port;
  return { server, dir, stop, base: `http://127.0.0.1:${port}`, port };
}
function socket(t: TestContext, base: string, query: string, origin = base) {
  const ws = new WebSocket(`${base.replace('http:', 'ws:')}/ws?${query}`, { origin });
  t.after(() => ws.terminate());
  const messages: ServerMsg[] = [];
  const listeners = new Set<() => void>();
  ws.on('message', (data) => void (messages.push(JSON.parse(String(data))), listeners.forEach((fn) => fn())));
  function wait<T extends ServerMsg['t']>(type: T, predicate: (msg: Extract<ServerMsg, { t: T }>) => boolean = () => true): Promise<Extract<ServerMsg, { t: T }>> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const found = messages.find((m): m is Extract<ServerMsg, { t: T }> => m.t === type && predicate(m as Extract<ServerMsg, { t: T }>));
        if (!found) return;
        void (clearTimeout(timer), listeners.delete(check), resolve(found));
      };
      const timer = setTimeout(() => void (listeners.delete(check), reject(Error(`Timed out waiting for ${type}`))), 8000);
      void (listeners.add(check), check());
    });
  }
  const send = (msg: ClientMsg) => ws.send(JSON.stringify(msg));
  return { ws, messages, wait, send };
}
test('settings confirm autosaves after the broadcast and reject invalid changes', async (t) => {
  const { base } = await office(t);
  const client = socket(t, base, 'name=Owner');
  const initial = await client.wait('welcome');
  const send = async (requestId: string, msg: ClientMsg, ok = true) => {
    client.send({ ...msg, requestId });
    const result = await client.wait('action.result', (m) => m.requestId === requestId);
    assert.equal(result.ok, ok, result.error);
  };
  await send('limit', { t: 'machine.limit', limit: 7 });
  assert.ok(client.messages.some((m) => m.t === 'machine' && m.state.limit === 7));
  await send('invalid', { t: 'machine.limit', limit: -1 }, false);
  await send('default', { t: 'prompts.agent', choice: { model: 'glm-5.3-flash' } });
  assert.ok(client.messages.some((m) => m.t === 'prompts' && m.state.agent?.model === 'glm-5.3-flash'));
  await send('team', { t: 'subagents.set', settings: { ...initial.subagents, maxPerLead: 2 } });
  assert.ok(client.messages.some((m) => m.t === 'subagents' && m.state.maxPerLead === 2));
  await send('branch', { t: 'freshMain.set', on: true });
  await send('same', { t: 'freshMain.set', on: true });
  await send('leave', { t: 'leaveOnMerge.set', on: false });
  const reopened = await socket(t, base, 'client=dashboard').wait('welcome');
  assert.equal(reopened.machine.limit, 7);
  assert.equal(reopened.prompts.agent?.model, 'glm-5.3-flash');
  assert.equal(reopened.subagents.maxPerLead, 2);
});
test('worktree setup arrives with the floor, confirms edits across owners and refuses stale, malformed and cross-floor writes', async (t) => {
  const first = await office(t);
  const owner = socket(t, first.base, 'name=Owner');
  const dashboard = socket(t, first.base, 'client=dashboard');
  const initial = (await owner.wait('worktreeSetup')).state;
  const { floor } = await dashboard.wait('welcome');
  assert.equal(initial.floor, floor);
  assert.equal((await dashboard.wait('worktreeSetup')).state.revision, initial.revision);
  const setup = { setup: 'echo first', copy: ['/local'] };
  const write = async (requestId: string, change: typeof setup, requestFloor = initial.floor) => {
    owner.send({ t: 'worktreeSetup.set', requestId, requestFloor, setup: change, revision: initial.revision });
    return owner.wait('action.result', (m) => m.requestId === requestId);
  };
  assert.equal((await write('wrong', setup, 'not-this-floor')).ok, false);
  assert.equal((await write('oversize', { ...setup, setup: 'x'.repeat(2001) })).ok, false);
  assert.equal((await write('saved', setup)).ok, true);
  const other = (await dashboard.wait('worktreeSetup', (m) => m.state.override?.setup === setup.setup)).state;
  assert.deepEqual(other.resolved.copy, setup.copy);
  assert.equal((await write('stale', { ...setup, setup: 'ignored' })).ok, false);
  const hire = { t: 'worker.spawn', deskId: 'auto', kind: 'agent', prompt: 'Check setup', requestFloor: initial.floor } as const;
  owner.send({ ...hire, requestId: 'stale-hire', worktree: true, setupRevision: initial.revision });
  assert.match((await owner.wait('action.result', (m) => m.requestId === 'stale-hire')).error!, /setup changed/);
  owner.send({ ...hire, requestId: 'shared-hire', worktree: false, setupRevision: other.revision });
  assert.match((await owner.wait('action.result', (m) => m.requestId === 'shared-hire')).error!, /own worktree/);
  dashboard.send({ t: 'worktreeSetup.set', setup: null, requestId: 'reset', revision: other.revision });
  assert.equal((await dashboard.wait('action.result', (m) => m.requestId === 'reset')).ok, true);
  assert.equal(existsSync(path.join(first.dir, '.droid-office/worktree-setup.json')), false);
});
test('shutdown drains an unfinished companion hire without leaving a checkout or starting a worker', async (t) => {
  const { dir, base, server, stop } = await office(t);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' });
  git('commit', '--allow-empty', '-qm', 'start');
  const before = git('worktree', 'list', '--porcelain');
  const original = Worktrees.prototype.addForHire;
  let ready!: () => void;
  const checkout = new Promise<void>((resolve) => (ready = resolve));
  let resume!: () => void;
  const finish = new Promise<void>((resolve) => (resume = resolve));
  t.mock.method(Worktrees.prototype, 'addForHire', async function (this: Worktrees, ...args: Parameters<typeof original>) {
    const result = await original.apply(this, args);
    ready();
    await finish;
    return result;
  });
  const owner = socket(t, base, 'client=dashboard');
  const { floor } = await owner.wait('welcome');
  owner.send({ t: 'worker.spawn', deskId: 'auto', kind: 'shell', worktree: true, requestFloor: floor, requestId: 'pending' });
  await checkout;
  const closing = stop(true);
  resume();
  await closing;
  assert.equal(git('worktree', 'list', '--porcelain'), before);
  assert.equal(git('branch', '--list', 'office/*'), '');
  assert.equal(server.floors()[0].workers.list().length, 0);
});
test('a workspace hire holds secondary branches and refuses a replacement floor at the same path', async (t) => {
  const { dir, base, server } = await office(t);
  const owner = socket(t, base, 'client=dashboard');
  const { floor } = await owner.wait('welcome');
  const project = path.join(dir, 'other');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  git(dir, 'init', '-q', project);
  for (const root of [dir, project]) git(root, 'commit', '--allow-empty', '-qm', 'start');
  owner.send({ t: 'floor.add', dir: project });
  const { floor: id } = await owner.wait('floor.added');
  assert.ok(id);
  const other = server.floors().find((f) => f.id === id)!;
  await other.ready;
  const original = Worktrees.prototype.addForHire;
  let ready!: () => void;
  const checkout = new Promise<void>((resolve) => (ready = resolve));
  let resume!: () => void;
  const finish = new Promise<void>((resolve) => (resume = resolve));
  t.mock.method(Worktrees.prototype, 'addForHire', async function (this: Worktrees, ...args: Parameters<typeof original>) {
    const result = await original.apply(this, args);
    if (args[2] === 'other') ready();
    await finish;
    return result;
  });
  owner.send({ t: 'worker.spawn', deskId: 'auto', kind: 'agent', worktree: true, requestFloor: floor, requestId: 'pending', repos: [id] });
  const result = owner.wait('action.result', (m) => m.requestId === 'pending');
  try {
    await Promise.race([checkout, result.then((m) => assert.fail(m.error ?? 'hire finished early'))]);
    assert.equal(other.workers.reservedDesks.size, 0);
    assert.match((await other.workers.selectBranch(null)) ?? '', /checkout to finish/);
    owner.send({ t: 'floor.remove', floor: id, addedAt: other.def.addedAt, requestId: 'remove' });
    assert.ok((await owner.wait('action.result', (m) => m.requestId === 'remove')).ok);
    owner.send({ t: 'floor.add', dir: project, requestId: 'again' });
    assert.ok((await owner.wait('action.result', (m) => m.requestId === 'again')).ok);
  } finally {
    resume();
  }
  assert.match((await result).error!, /workspace project changed/);
  assert.doesNotMatch((await other.workers.selectBranch('missing')) ?? '', /checkout to finish/);
  for (const root of [dir, project]) assert.equal(git(root, 'branch', '--list', 'office/*'), '');
});
test('a passive dashboard gets the exact terminal checkpoint and ordered output across another window’s resize', async (t) => {
  const { base } = await office(t);
  const owner = socket(t, base, 'client=dashboard');
  void (await owner.wait('welcome'), owner.send({ t: 'worker.spawn', deskId: 'auto', kind: 'shell', requestId: 'geometry' }));
  const { workerId } = await owner.wait('action.result', (msg) => msg.requestId === 'geometry');
  void (assert.ok(workerId), owner.send({ t: 'worker.attach', workerId }), await owner.wait('term.snapshot', (msg) => msg.workerId === workerId));
  owner.send({ t: 'term.input', workerId, data: "stty -echo; printf '\\033[?1049hBEF%s\\033[38;2;' 'ORE'; IFS= read -r _; stty size; stty echo\r" });
  await owner.wait('term.data', (msg) => msg.workerId === workerId && msg.data.includes('\x1b[38;2;'));
  const passive = socket(t, base, 'client=dashboard');
  void (await passive.wait('welcome'), passive.send({ t: 'worker.attach', workerId, additional: true }));
  const checkpoint = await passive.wait('term.snapshot', (msg) => msg.workerId === workerId);
  void (assert.equal(checkpoint.format, 'ghostty-v1'), assert.equal(checkpoint.shared, true), assert.equal(checkpoint.continuation?.sequence, '\x1b[38;2;'));
  assert.equal(checkpoint.additional, undefined, 'a new socket must restore every view');
  passive.send({ t: 'worker.attach', workerId, additional: true });
  const log = await passive.wait('term.snapshot', (msg) => msg.workerId === workerId && msg.additional === true);
  assert.deepEqual(log, { ...checkpoint, additional: true });
  owner.send({ t: 'term.resize', workerId, cols: 69, rows: 17 });
  const size = await passive.wait('term.geometry', (msg) => msg.workerId === workerId && msg.cols === 69 && msg.rows === 17);
  owner.send({ t: 'term.input', workerId, data: '\r' });
  const output = await passive.wait('term.data', (msg) => msg.workerId === workerId && msg.data.includes('17 69'));
  const index = (msg: ServerMsg) => passive.messages.indexOf(msg);
  assert.ok(index(checkpoint) < index(size) && index(size) < index(output));
});
test('shell integration broadcasts to owners, persists across restart, and reads the switch at launch', async (t) => {
  const zsh = '/bin/zsh';
  const hasZsh = existsSync(zsh);
  if (hasZsh) {
    const config = mkdtempSync(path.join(os.tmpdir(), 'office-zdotdir-'));
    const previous = { SHELL: process.env.SHELL, ZDOTDIR: process.env.ZDOTDIR };
    t.after(() => {
      for (const [key, value] of Object.entries(previous))
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      rmSync(config, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    });
    void (writeFileSync(path.join(config, '.zshenv'), 'startup_context=$ZSH_EVAL_CONTEXT\n'), (process.env.SHELL = zsh), (process.env.ZDOTDIR = config));
  }
  const first = await office(t);
  const owner = socket(t, first.base, 'name=Owner');
  const store = new Store();
  const seen: boolean[] = [];
  store.on('shellIntegration', () => seen.push(store.shellIntegration.on));
  const initial = await owner.wait('welcome');
  void (assert.deepEqual(initial.shellIntegration, { on: true }), store.apply(initial));
  const other = socket(t, first.base, 'client=dashboard');
  void (await other.wait('welcome'), owner.ws.send(JSON.stringify({ t: 'shellIntegration.set', on: 'false', requestId: 'malformed' })));
  assert.equal((await owner.wait('action.result', (m) => m.requestId === 'malformed')).ok, false);
  async function probe(client: ReturnType<typeof socket>, workerId: string, expected: string) {
    const boss = workerId === 'office-shell';
    void (client.send(boss ? { t: 'shell.attach' } : { t: 'worker.attach', workerId }), await client.wait('term.snapshot', (m) => m.workerId === workerId));
    const data = `printf '\\nStartup[%s]\\n' "$startup_context"\r`;
    void (client.send(boss ? { t: 'shell.input', data } : { t: 'term.input', workerId, data }), await client.wait('term.data', (m) => m.workerId === workerId && m.data.includes(`Startup[${expected}]`)));
  }
  owner.send({ t: 'shellIntegration.set', on: false });
  const update = await other.wait('shellIntegration');
  void (store.apply(update), assert.deepEqual(seen, [true, false]));
  const { state } = update;
  void (assert.equal(state.on, false), assert.ok(state.at && state.by));
  if (hasZsh) {
    void (await probe(owner, 'office-shell', 'file:file'), owner.send({ t: 'worker.spawn', kind: 'shell', deskId: 'auto', requestId: 'new' }));
    const hired = await owner.wait('action.result', (m) => m.requestId === 'new');
    void (assert.ok(hired.workerId, hired.error), await probe(owner, hired.workerId, 'file'));
  }
  await first.stop();
  const second = await office(t, first.dir);
  const restored = socket(t, second.base, 'name=Owner');
  const afterRestart = await restored.wait('welcome');
  void (assert.deepEqual(afterRestart.shellIntegration, state), store.apply(afterRestart));
  if (hasZsh) await probe(restored, 'office-shell', 'file');
  void (restored.send({ t: 'shellIntegration.set', on: true }), store.apply(await restored.wait('shellIntegration')), assert.deepEqual(seen, [true, false, false, true]), await second.stop());
});
test('Mission Control readiness updates on one connected client after sign-in and Office MCP changes', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mission-readiness-'));
  const agent = path.join(dir, 'droid');
  const signedIn = path.join(dir, 'signed-in');
  writeFileSync(
    agent,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo '0.249.0'; exit 0; fi
if [ "$1" = "doctor" ]; then
  if [ -f '${signedIn}' ]; then
    printf '%s' '{"ok":true,"results":[{"id":"auth.verify","status":"pass","detail":"authenticated as o***@example.com via stored login session"}]}'
  else
    printf '%s' '{"ok":true,"results":[{"id":"auth.verify","status":"warn","detail":"not signed in"}]}'
  fi
  exit 0
fi
exit 0
`,
    { mode: 0o700 },
  );
  const { base } = await office(t, dir, agent);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const client = socket(t, base, 'client=dashboard');
  const welcome = await client.wait('welcome');
  assert.match(welcome.missionControl?.orchestrator.blocked ?? '', /Droid isn’t ready/);
  if (welcome.setup.droid.signedIn !== false) void (client.send({ t: 'setup.check' }), await client.wait('setup', (m) => m.state.droid.signedIn === false));
  void (writeFileSync(signedIn, ''), client.send({ t: 'setup.check' }), await client.wait('missionControl', (m) => !m.state.orchestrator.blocked), (client.messages.length = 0));
  void (client.send({ t: 'subagents.set', settings: { ...welcome.subagents, officeMcp: false } }), await client.wait('missionControl', (m) => !!m.state.orchestrator.blocked?.includes('Office MCP')));
  void ((client.messages.length = 0), client.send({ t: 'subagents.set', settings: { ...welcome.subagents, officeMcp: true } }), await client.wait('missionControl', (m) => !m.state.orchestrator.blocked));
  void ((client.messages.length = 0), rmSync(signedIn), client.send({ t: 'setup.check' }), await client.wait('missionControl', (m) => !!m.state.orchestrator.blocked?.includes('Droid isn’t ready')));
  void (assert.equal(client.ws.readyState, WebSocket.OPEN), assert.equal(welcome.missionControl?.orchestrator.agent, undefined, 'readiness changes need no first prompt or PTY'));
});
test('a ride keeps the Orchestrator’s terminal open and still due the snapshot a slow link was waiting for', () => {
  const c = { attached: new Set(['w-1', ORCHESTRATOR_ID, 'office-shell']), stale: new Set(['w-1', ORCHESTRATOR_ID]) };
  void (leaveFloorTerminals(c), assert.deepEqual([[...c.attached], [...c.stale]], [[ORCHESTRATOR_ID], [ORCHESTRATOR_ID]]));
  const floorOnly = { attached: new Set(['w-1']), stale: new Set(['w-1']) };
  void (leaveFloorTerminals(floorOnly), assert.deepEqual([floorOnly.attached.size, floorOnly.stale.size], [0, 0]));
});
const signedInDroid = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('0.249.0'); process.exit(0); }
// Trimmed auth.verify body from tests/setup-droid-state.test.ts's real Droid doctor output.
if (args[0] === 'doctor') { process.stdout.write('{"ok":true,"results":[{"id":"auth.verify","status":"pass","detail":"authenticated as o***@example.com via stored login session"}]}'); process.exit(0); }
if (args.includes('--output-format')) process.exit(0);
fs.appendFileSync(process.env.FAKE_AGENT_LOG, JSON.stringify({ workerId: process.env.DROID_OFFICE_WORKER_ID, hookToken: process.env.DROID_OFFICE_HOOK_TOKEN, hookUrl: process.env.DROID_OFFICE_HOOK_URL }) + '\\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => fs.appendFileSync(process.env.FAKE_AGENT_LOG, JSON.stringify({ workerId: process.env.DROID_OFFICE_WORKER_ID, stdin: chunk }) + '\\n'));
process.stdin.resume();
`;
type Launch = { workerId: string; hookToken: string; hookUrl: string; stdin?: string };
async function missionOffice(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mission-office-'));
  const clients: Client[] = [];
  let running: Awaited<ReturnType<typeof office>> | undefined;
  const before = process.env.FAKE_AGENT_LOG;
  t.after(async () => {
    try {
      void (await Promise.allSettled(clients.map((c) => c.close())), await running?.stop());
    } finally {
      if (before === undefined) delete process.env.FAKE_AGENT_LOG;
      else process.env.FAKE_AGENT_LOG = before;
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const agent = path.join(dir, 'droid');
  writeFakeNode(agent, signedInDroid, 0o700);
  const log = path.join(dir, 'launches.jsonl');
  void (writeFileSync(log, ''), (process.env.FAKE_AGENT_LOG = log));
  const records = (): Launch[] =>
    readFileSync(log, 'utf8')
      .split('\n')
      // A poll can land mid-append; a finished record ends with a newline.
      .slice(0, -1)
      .map((line) => JSON.parse(line) as Launch);
  const launches = () => records().filter((l) => l.stdin === undefined);
  const typed = (workerId: string) =>
    [
      ...records()
        .filter((l) => l.workerId === workerId && l.stdin !== undefined)
        .map((l) => l.stdin)
        .join('')
        .matchAll(/\x1b\[200~([\s\S]*?)\x1b\[201~/g),
    ].map((m) => m[1]);
  const launched = async (workerId: string, count = 1): Promise<Launch> => {
    const end = Date.now() + 8000;
    for (;;) {
      const mine = launches().filter((l) => l.workerId === workerId);
      if (mine.length >= count) return mine[count - 1];
      if (Date.now() > end) assert.fail(`timed out waiting for launch ${count} of ${workerId}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const mcp = async (launch: Launch) => {
    const client = new Client({ name: 'mission-office', version: '1' });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(OFFICE_MCP_PATH, launch.hookUrl), { requestInit: { headers: { [OFFICE_MCP_WORKER_HEADER]: launch.workerId, Authorization: `Bearer ${launch.hookToken}` } } }));
    return async (name: string, args: Record<string, unknown> = {}) => {
      const r = await client.callTool({ name, arguments: args });
      return { error: r.isError === true, text: (r.content as { text?: string }[]).map((c) => c.text ?? '').join('\n'), data: (r.structuredContent ?? {}) as Record<string, unknown> };
    };
  };
  const hook = async (launch: Launch, event: string, extra: Record<string, unknown> = {}) => {
    const res = await fetch(`${launch.hookUrl}/hooks/droid?worker=${launch.workerId}&event=${event}&v=${HOOK_VERSION}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${launch.hookToken}` },
      body: JSON.stringify({ session_id: `session-${launch.workerId}`, hook_event_name: event, ...extra }),
    });
    return assert.equal(res.status, 200, event), res.text();
  };
  running = await office(t, dir, agent);
  return {
    dir,
    launched,
    typed,
    mcp,
    hook,
    get base() {
      return running!.base;
    },
    get server() {
      return running!.server;
    },
    async restart() {
      void (await running!.stop(true), (running = await office(t, dir, agent)));
    },
  };
}
async function ownerWindow(t: TestContext, base: string) {
  const owner = socket(t, base, 'name=Owner');
  const welcome = await owner.wait('welcome');
  if (welcome.missionControl?.orchestrator.blocked) void (owner.send({ t: 'setup.check' }), await owner.wait('missionControl', (m) => !m.state.orchestrator.blocked));
  return owner;
}
test('team hires honor the requested base and branch and cancel if the lead leaves during checkout', async (t) => {
  const o = await missionOffice(t);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: o.dir, encoding: 'utf8' }).trim();
  git('commit', '--allow-empty', '-qm', 'base');
  git('branch', 'review-base');
  git('commit', '--allow-empty', '-qm', 'later');
  const owner = await ownerWindow(t, o.base);
  owner.send({ t: 'worker.spawn', deskId: 'auto', requestId: 'lead' });
  const id = (await owner.wait('action.result', (m) => m.requestId === 'lead')).workerId!;
  const lead = await o.mcp(await o.launched(id));
  const hire = (branch: string) => lead('team_hire', { task: { title: 'Review', brief: 'Check the base', baseBranch: 'review-base', branch } });
  const first = await hire('review-one');
  assert.equal(first.error, false, first.text);
  assert.equal(git('rev-parse', 'review-one'), git('rev-parse', 'review-base'));
  const workers = o.server.floors()[0].workers;
  assert.equal(workers.get((first.data.worker as { id: string }).id)?.lead, id);
  const update = await owner.wait('worker.update', (m) => m.worker.lead === id);
  assert.equal(update.worker.task?.name, 'Review');
  assert.match(update.worker.task!.summary, /^Check the base Repository:/);
  const original = Worktrees.prototype.addForHire;
  const checkout = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  t.mock.method(Worktrees.prototype, 'addForHire', async function (this: Worktrees, ...args: Parameters<typeof original>) {
    const result = await original.apply(this, args);
    checkout.resolve();
    await finish.promise;
    return result;
  });
  const pending = hire('review-two');
  try {
    await Promise.race([checkout.promise, pending.then((r) => assert.fail(r.text))]);
    assert.equal(workers.reservedDesks.size, 1);
    assert.equal((await workers.kill(id)).error, undefined);
  } finally {
    finish.resolve();
  }
  assert.equal((await pending).error, true);
  assert.equal(workers.reservedDesks.size, 0);
  assert.equal(git('branch', '--list', 'review-two'), '');
});
test('pending team checkouts reserve the last slot and recheck explicit and default models before launch', async (t) => {
  const o = await missionOffice(t);
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-qm', 'base'], { cwd: o.dir });
  const owner = await ownerWindow(t, o.base);
  const { subagents } = await owner.wait('welcome');
  const settings = async (model: string) => {
    owner.send({ t: 'subagents.set', settings: { ...subagents, maxPerLead: 1, agent: { model: 'glm-5.3-flash' }, models: [{ id: model }] } });
    await owner.wait('subagents', (m) => m.state.models?.[0].id === model && m.state.maxPerLead === 1);
    owner.messages.splice(0);
  };
  owner.send({ t: 'worker.spawn', deskId: 'auto', requestId: 'lead' });
  const id = (await owner.wait('action.result', (m) => m.requestId === 'lead')).workerId!;
  const lead = await o.mcp(await o.launched(id));
  const workers = o.server.floors()[0].workers;
  const hire = (model?: string) => lead('team_hire', { title: 'Review', brief: 'Check this', worktree: true, model });
  const original = Worktrees.prototype.addForHire;
  for (const model of ['glm-5.3-flash', undefined]) {
    await settings('glm-5.3-flash');
    const checkout = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const gate = t.mock.method(Worktrees.prototype, 'addForHire', async function (this: Worktrees, ...args: Parameters<typeof original>) {
      const result = await original.apply(this, args);
      if (gate.mock.callCount() === 1) {
        checkout.resolve();
        await finish.promise;
      }
      return result;
    });
    const pending = hire(model);
    try {
      await Promise.race([checkout.promise, pending.then((r) => assert.fail(r.text))]);
      assert.match((await hire(model)).text, /most one lead/);
      assert.equal(gate.mock.callCount(), 1);
      await settings('other-model');
    } finally {
      finish.resolve();
      gate.mock.restore();
    }
    const refused = await pending;
    assert.equal(refused.error, true, refused.text);
    assert.match(refused.text, /other-model/);
    assert.equal(workers.reservedDesks.size, 0);
    assert.equal(workers.list().length, 1);
  }
  await settings('glm-5.3-flash');
  assert.equal((await hire()).error, false);
});
test('the building roster can fork an idle worker without visiting the source floor', async (t) => {
  const o = await missionOffice(t);
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-qm', 'initial'], { cwd: o.dir });
  const owner = await ownerWindow(t, o.base);
  owner.send({ t: 'worker.spawn', deskId: 'auto', requestId: 'source' });
  const workerId = (await owner.wait('action.result', (m) => m.requestId === 'source')).workerId!;
  await o.hook(await o.launched(workerId), 'SessionStart');
  const dash = socket(t, o.base, 'client=dashboard');
  const { floor: requestFloor } = await dash.wait('welcome');
  const other = path.join(o.dir, 'notes');
  mkdirSync(other);
  dash.send({ t: 'floor.add', dir: other });
  const { floor } = await dash.wait('floor.added');
  assert.ok(floor && floor !== requestFloor);
  dash.send({ t: 'floor.go', floor });
  await dash.wait('floor.enter', (m) => m.arrival.floor === floor);
  dash.send({ t: 'worker.fork', requestFloor, workerId, requestId: 'fork' });
  const result = await dash.wait('action.result', (m) => m.requestId === 'fork');
  assert.ok(result.ok && result.workerId, result.error);
  assert.equal(
    o.server
      .floors()
      .find((f) => f.id === requestFloor)
      ?.workers.get(result.workerId)?.forkedFrom?.workerId,
    workerId,
  );
});
test('local telemetry follows the owner switch across boots and joins Droid actions and MCP without copying session content', async (t) => {
  const o = await missionOffice(t);
  const owner = await ownerWindow(t, o.base);
  const off = (await owner.wait('telemetry')).state;
  const dataDir = path.dirname(off.path);
  assert.equal(off.on, false);
  owner.send({ t: 'worker.spawn', deskId: 'auto', requestId: 'before' });
  const workerId = (await owner.wait('action.result', (m) => m.requestId === 'before')).workerId!;
  const launch = await o.launched(workerId);
  const call = await o.mcp(launch);
  assert.equal((await call('team_status')).error, false);
  assert.equal(existsSync(off.path), false);
  const dash = socket(t, o.base, 'client=dashboard');
  assert.equal((await dash.wait('welcome')).localOwner, true);
  await dash.wait('telemetry');
  dash.send({ t: 'telemetry.set', on: true, requestId: 'enable' });
  assert.equal((await dash.wait('action.result', (m) => m.requestId === 'enable')).ok, true);
  await owner.wait('telemetry', (m) => m.state.on);
  await dash.wait('telemetry', (m) => m.state.on);
  dash.send({ t: 'chat.send', floor: o.server.floors()[0].id, text: 'Keep office chat', requestId: 'chat' });
  assert.equal((await dash.wait('action.result', (m) => m.requestId === 'chat')).ok, true);
  const sessionId = `session-${workerId}`;
  await o.hook(launch, 'SessionStart');
  const aid = 'click-1';
  const prompt = 'Droid-only request 🌿';
  dash.send({ t: 'telemetry.batch', events: [{ type: 'ui.click', worker: workerId, aid, d: { el: 'send' } }] });
  dash.send({ t: 'worker.prompt', workerId, prompt, aid, requestId: 'send' });
  assert.equal((await dash.wait('action.result', (m) => m.requestId === 'send')).ok, true);
  await o.hook(launch, 'UserPromptSubmit', { prompt });
  await o.hook(launch, 'PostToolUse', { tool_name: 'Execute', tool_input: { command: 'Droid-only command' }, tool_response: { stdout: 'Droid-only output' } });
  assert.equal((await call('team_status')).error, false);
  assert.equal((await call('team_hire', { title: 'Droid-only argument', worktree: 42 })).error, true);
  dash.send({ t: 'worker.attach', workerId, stream: false });
  dash.send({ t: 'term.input', workerId, data: 'Droid-only ' });
  dash.send({ t: 'term.input', workerId, data: 'input\r' });
  dash.send({ t: 'worker.prompt', workerId, prompt, requestId: 'wrong', requestFloor: 'gone' });
  const failed = await dash.wait('action.result', (m) => m.requestId === 'wrong');
  assert.equal(failed.ok, false);
  await o.hook(launch, 'SessionStart', { session_id: 'new-session', source: 'compact' });
  dash.send({ t: 'term.input', workerId, data: 'Droid-only' });
  dash.send({ t: 'term.input', workerId, data: 'Droid-only next', requestId: 'next', aid: 'key' });
  assert.equal((await dash.wait('action.result', (m) => m.requestId === 'next')).ok, true);
  await o.hook(launch, 'Stop', { session_id: 'new-session', last_assistant_message: 'Droid-only reply' });
  await o.restart();
  const next = socket(t, o.base, 'client=dashboard&mac=1&reconnect=1');
  assert.equal((await next.wait('telemetry')).state.on, true);
  next.send({ t: 'telemetry.set', on: false, requestId: 'disable' });
  await next.wait('telemetry', (m) => !m.state.on);
  const events: TelemetryEvent[] = [];
  for await (const e of readTelemetry(dataDir)) events.push(e);
  const chat = events.find((e) => e.type === 'ws.action' && e.rid === 'chat')!;
  assert.equal((chat.d.message as { text: string }).text, 'Keep office chat');
  const click = events.find((e) => e.type === 'ui.click')!;
  const action = events.find((e) => e.type === 'ws.action' && e.rid === 'send')!;
  assert.deepEqual([click.worker, click.sessionId], [workerId, sessionId]);
  assert.ok(click.cid && click.cid === action.cid && action.aid === aid && action.worker === workerId && action.ms >= click.ms);
  assert.equal(action.surface, 'dashboard');
  assert.deepEqual([action.sessionId, action.d.length, action.d.message], [sessionId, prompt.length, undefined]);
  assert.equal(events.find((e) => e.type === 'ws.action' && e.rid === 'wrong')?.d.error, failed.error);
  assert.ok(events.some((e) => e.type === 'ws.out' && e.aid === aid && e.sessionId === sessionId && e.d.t === 'action.result'));
  assert.ok(events.some((e) => e.type === 'worker.lifecycle' && e.worker === workerId && e.sessionId === sessionId && e.d.to === 'working'));
  assert.ok(events.some((e) => e.type === 'worker.lifecycle' && e.sessionId === 'new-session' && e.d.event === 'session'));
  const inputs = events.filter((e) => e.type === 'ws.input');
  assert.deepEqual(
    inputs.map((e) => [e.sessionId, e.aid, e.rid, e.d.length, e.d.count, e.d.data]),
    [
      [sessionId, undefined, undefined, 17, 2, undefined],
      ['new-session', undefined, undefined, 10, 1, undefined],
      ['new-session', 'key', 'next', 15, 1, undefined],
    ],
  );
  const calls = events.filter((e) => e.type === 'mcp.tool_call');
  assert.deepEqual(
    calls.map((e) => [e.sessionId, e.d.tool, e.d.outcome, e.d.errorCode]),
    [
      [sessionId, 'team_status', 'ok', undefined],
      [sessionId, 'team_hire', 'invalid', 'bad_argument'],
    ],
  );
  assert.ok((calls[1].d.issues as { path: string[]; code: string }[]).some((issue) => issue.path[0] === 'worktree' && issue.code === 'invalid_type'));
  assert.doesNotMatch(JSON.stringify(events), /Droid-only|worker\.update|turn_done|"(?:model|effort|prompt|payload|args|result|body)":/);
  assert.ok(!JSON.stringify(events).includes(launch.hookToken));
  assert.equal(new Set(events.map((e) => e.boot)).size, 2);
  assert.ok(events.some((e) => e.type === 'ws.session' && e.d.event === 'reconnect'));
  assert.equal(events.at(-1)?.d.event, 'off');
  next.send({ t: 'telemetry.delete', requestId: 'clear' });
  assert.equal((await next.wait('action.result', (m) => m.requestId === 'clear')).ok, true);
  assert.deepEqual(readdirSync(off.path), []);
});
test('only Shell terminals retain input and commands; unbound, refused and queued Droid sends stay metadata-only', async (t) => {
  const o = await missionOffice(t);
  const owner = await ownerWindow(t, o.base);
  const dataDir = path.dirname((await owner.wait('telemetry')).state.path);
  const act = async (msg: ClientMsg) => {
    owner.send({ ...msg, requestId: msg.t });
    return owner.wait('action.result', (m) => m.requestId === msg.t);
  };
  assert.ok((await act({ t: 'telemetry.set', on: true })).ok);
  const { workerId } = await act({ t: 'worker.spawn', deskId: 'auto', kind: 'shell' });
  assert.ok(workerId);
  owner.send({ t: 'worker.attach', workerId });
  owner.send({ t: 'term.input', workerId, data: 'ec' });
  owner.send({ t: 'term.input', workerId, data: 'ho hi\r' });
  assert.ok((await act({ t: 'worker.prompt', workerId, prompt: 'echo shell-command' })).ok);
  owner.send({ t: 'shell.attach' });
  owner.send({ t: 'shell.input', data: 'echo office-shell\r' });
  owner.send({ t: 'worker.spawn', deskId: 'auto', prompt: 'private-hire', requestId: 'hire' });
  const agent = (await owner.wait('action.result', (m) => m.requestId === 'hire')).workerId!;
  assert.ok(agent);
  owner.send({ t: 'term.input', workerId: agent, data: 'private-before-start' });
  owner.send({ t: 'worker.prompt', workerId: 'missing', prompt: 'private-missing' });
  owner.send({ t: 'worker.fork', workerId: 'missing', prompt: 'private-fork' });
  owner.send({ t: 'worker.answer', workerId: 'missing', menu: { choices: [], question: 'private-menu', freeText: true }, text: 'private-answer' });
  owner.send({ t: 'worker.queue', workerId: 'missing', action: 'delete', text: 'private-queue' });
  owner.send({ t: 'worker.setting', workerId: 'missing', setting: 'model', value: 'private-model', effort: 'high' });
  owner.send({ t: 'orchestrator.prompt', requestFloor: 'gone', prompt: 'private-orchestrator' });
  owner.send({ t: 'automation.result', id: 'state', ok: true, value: { workers: [{ prompt: 'private-snapshot' }] } });
  await o.hook(await o.launched(agent), 'SessionStart');
  owner.send({ t: 'telemetry.set', on: false, requestId: 'disable' });
  await owner.wait('action.result', (m) => m.requestId === 'disable');
  const events: TelemetryEvent[] = [];
  for await (const event of readTelemetry(dataDir)) events.push(event);
  const input = events.filter((e) => e.type === 'ws.input');
  assert.deepEqual(input.find((e) => e.worker === workerId)?.d.data, 'echo hi\r');
  assert.equal(input.find((e) => e.d.t === 'shell.input')?.d.data, 'echo office-shell\r');
  assert.equal(input.find((e) => e.worker === agent)?.d.length, 20);
  const command = events.find((e) => e.type === 'ws.action' && e.worker === workerId && e.d.t === 'worker.prompt')!;
  assert.equal((command.d.message as { prompt: string }).prompt, 'echo shell-command');
  assert.ok(events.some((e) => e.rid === 'hire' && e.worker === agent && e.d.length === 12));
  assert.ok(events.some((e) => e.worker === agent && e.sessionId === `session-${agent}`));
  assert.doesNotMatch(JSON.stringify(events), /private-/);
});
test('Mac Quick Send reports refusals and sends a building-wide prompt only once', { skip: process.platform !== 'darwin' }, async (t) => {
  const o = await missionOffice(t);
  const owner = await ownerWindow(t, o.base);
  const run = promisify(execFile);
  const binary = path.join(o.dir, 'quick-send');
  await run('swiftc', ['native/quick-send/Office.swift', 'tests/helpers/quick-send.swift', '-o', binary]);
  const send = async (prompt: string, ...images: string[]) => (await run(binary, [new URL(o.base).port, prompt, ...images])).stdout.trim();
  const png = 'src/client/public/icons/icon-192.png';
  const jpg = 'android/docs/unpaired.jpg';
  const staged = path.join(o.dir, '.droid-office/orchestrator/.droid-office/drops/staged');
  const enable = async (on: boolean) => {
    const requestId = String(on);
    owner.send({ t: 'orchestrator.set', settings: { on }, requestId });
    assert.equal((await owner.wait('action.result', (m) => m.requestId === requestId)).ok, true);
  };
  await enable(false);
  assert.match(await send('Plan the release'), /Orchestrator is off/);
  assert.match(await send('', png), /Orchestrator is off/);
  assert.deepEqual(readdirSync(staged), []);
  await enable(true);
  assert.match(await send('Not without both images', png, 'package.json'), /Only PNG/);
  assert.deepEqual(readdirSync(staged), []);
  assert.equal(await send('Plan the release', png, jpg), '');
  const session = await o.launched(ORCHESTRATOR_ID);
  await o.hook(session, 'SessionStart', { source: 'startup' });
  const end = Date.now() + 8000;
  while (!o.typed(ORCHESTRATOR_ID).length && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 25));
  const prompts = o.typed(ORCHESTRATOR_ID);
  assert.equal(prompts.length, 1);
  const delivered = splitImages(prompts[0]);
  assert.equal(delivered?.text, 'Plan the release');
  assert.deepEqual(
    delivered.paths.map((p) => readFileSync(p)),
    [readFileSync(png), readFileSync(jpg)],
  );
  assert.deepEqual(readdirSync(staged), []);
  assert.equal(await o.hook(session, 'UserPromptSubmit', { prompt: prompts[0] }), '');
});
test('the Orchestrator finds Mission Control in office_roster and may read only its own terminal there', async (t) => {
  const o = await missionOffice(t);
  const owner = await ownerWindow(t, o.base);
  void (owner.send({ t: 'orchestrator.prompt', prompt: 'Plan the release', requestId: 'first' }), assert.equal((await owner.wait('action.result', (m) => m.requestId === 'first')).ok, true));
  const call = await o.mcp(await o.launched(ORCHESTRATOR_ID));
  const roster = await call('office_roster');
  void (assert.equal(roster.error, false, roster.text), assert.match(roster.text, /\n\nMission Control\n {2}Orchestrator \(orchestrator\) \[you, orchestrator\], Mission Control, /));
  const mission = roster.data.mission as { id: string; name: string; status: string; teamCount: number }[];
  assert.deepEqual(
    mission.map((a) => a.id),
    [ORCHESTRATOR_ID],
  );
  const look = await call('office_look', { name: ORCHESTRATOR_ID });
  void (assert.equal(look.error, false, look.text), assert.equal(look.data.missionControl, true));
  const home = await call('office_send_home', { name: ORCHESTRATOR_ID });
  void (assert.equal(home.error, true), assert.match(home.text, /building agent in Mission Control/));
});
test('a read of the Orchestrator’s conversation and a resize of its terminal each get a receipt', async (t) => {
  const o = await missionOffice(t);
  const owner = await ownerWindow(t, o.base);
  owner.send({ t: 'thread.read', workerId: ORCHESTRATOR_ID, request: 'page', requestId: 'read' });
  void (assert.equal((await owner.wait('thread.snapshot', (m) => m.request === 'page')).error, 'The Orchestrator has no conversation yet.'), await owner.wait('action.result', (m) => m.requestId === 'read'));
  void (owner.send({ t: 'orchestrator.prompt', prompt: 'Plan the release', requestId: 'first' }), assert.equal((await owner.wait('action.result', (m) => m.requestId === 'first')).ok, true));
  const call = await o.mcp(await o.launched(ORCHESTRATOR_ID));
  void (owner.send({ t: 'worker.attach', workerId: ORCHESTRATOR_ID, requestId: 'open' }), assert.equal((await owner.wait('action.result', (m) => m.requestId === 'open')).ok, true));
  void (owner.send({ t: 'term.resize', workerId: ORCHESTRATOR_ID, cols: 100, rows: 30, requestId: 'size' }), await owner.wait('action.result', (m) => m.requestId === 'size'));
  await owner.wait('term.geometry', (m) => m.workerId === ORCHESTRATOR_ID && m.cols === 100 && m.rows === 30);
  const [{ worker }] = o.server.owner.mission();
  assert.deepEqual([worker.cols, worker.rows], [100, 30]);
  const thread = await call('office_worker_thread', { workerId: ORCHESTRATOR_ID });
  void (assert.equal(thread.data.pending, undefined, thread.text), assert.match(thread.text, /no conversation yet/));
  const reader = new WorkerThreadReader(o.dir);
  const read = reader.read.bind(reader);
  t.mock.method(WorkerThreadReader.prototype, 'read', read);
  owner.send({ t: 'worker.spawn', deskId: 'auto', requestId: 'local' });
  const local = (await owner.wait('action.result', (m) => m.requestId === 'local')).workerId!;
  for (const workerId of [ORCHESTRATOR_ID, local]) {
    const sessionId = `session-${workerId}`;
    const transcript = path.join(o.dir, `${sessionId}.jsonl`);
    const row = { type: 'message', id: 'reply', message: { role: 'assistant', content: `Visible response from ${workerId}` } };
    writeFileSync(transcript, `${JSON.stringify({ type: 'session_start', id: sessionId })}\n${JSON.stringify(row)}\n`);
    await o.hook(await o.launched(workerId), 'SessionStart', { source: 'startup', transcript_path: transcript });
    for (const before of [undefined, 100]) {
      const page = await call('office_worker_thread', { workerId, before });
      assert.equal(page.data.pending, undefined, page.text);
      assert.ok(page.text.includes(`Visible response from ${workerId}`), page.text);
    }
  }
});
test('a prompt from a floor injects that floor once via UserPromptSubmit, keeping the typed prompt and Thread clean', async (t) => {
  const o = await missionOffice(t);
  const owner = await ownerWindow(t, o.base);
  const floor = o.server.floors()[0];
  void (owner.send({ t: 'orchestrator.prompt', prompt: 'Get all open PRs merged', requestId: 'first' }), assert.equal((await owner.wait('action.result', (m) => m.requestId === 'first')).ok, true));
  const session = await o.launched(ORCHESTRATOR_ID);
  await o.hook(session, 'SessionStart', { source: 'startup' });
  const until = async <T>(read: () => T | undefined | false) => {
    const end = Date.now() + 8000;
    for (;;) {
      const v = read();
      if (v) return v;
      if (Date.now() > end) assert.fail('timed out');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const hint = `Droid Office notice: The owner sent this from the ${floor.def.name} floor (${floor.dir}).`;
  const typed = await until(() => o.typed(ORCHESTRATOR_ID)[0]);
  assert.equal(typed, 'Get all open PRs merged', 'the typed prompt contains only the owner’s words');
  const reply = JSON.parse(await o.hook(session, 'UserPromptSubmit', { prompt: typed })) as { hookSpecificOutput?: { hookEventName?: string; additionalContext?: string } };
  assert.deepEqual(reply, { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: hint } });
  void (assert.equal(o.server.owner.mission()[0].worker.activity, 'Get all open PRs merged', 'the card shows what the owner typed'), await o.hook(session, 'Stop'));
  void (owner.send({ t: 'worker.prompt', workerId: ORCHESTRATOR_ID, prompt: 'And the issues', requestId: 'second' }), assert.equal((await owner.wait('action.result', (m) => m.requestId === 'second')).ok, true));
  const second = await until(() => o.typed(ORCHESTRATOR_ID)[1]);
  void (assert.equal(second, 'And the issues'), assert.equal(await o.hook(session, 'UserPromptSubmit', { prompt: second }), '', 'the same floor again adds nothing'));
});
test('office_worker_spawn gives the Orchestrator the model list team_hire gives it, and leaves the owner’s own hires alone', async (t) => {
  const o = await missionOffice(t);
  const owner = await ownerWindow(t, o.base);
  const subagents = (await owner.wait('welcome')).subagents;
  void (owner.send({ t: 'orchestrator.prompt', prompt: 'Plan the release', requestId: 'first' }), assert.equal((await owner.wait('action.result', (m) => m.requestId === 'first')).ok, true));
  const lead = await o.mcp(await o.launched(ORCHESTRATOR_ID));
  const floor = o.server.floors()[0].id;
  const spawn = (model?: string) => lead('office_worker_spawn', { floor, ...(model ? { model } : {}) });
  const models = async (picks: { id: string; note?: string }[], agent?: { model: string }) => {
    owner.send({ t: 'subagents.set', settings: { ...subagents, models: picks, ...(agent ? { agent } : {}) } });
    await owner.wait('subagents', (m) => m.state.models?.length === picks.length && m.state.agent?.model === agent?.model);
  };
  void (assert.equal((await spawn('any-model')).error, false, 'an empty list allows any model'), await models([{ id: 'glm-5.3-flash', note: 'tests and docs' }], { model: 'default-model' }));
  const refused = await spawn('other-model');
  void (assert.equal(refused.error, true), assert.match(refused.text, /other-model isn't one of the models this office lets subagents use[\s\S]*team_models \(glm-5\.3-flash\)/));
  const refusedDefault = await spawn('default-model');
  assert.equal(refusedDefault.error, true, 'a configured subagent default outside the allowlist is rejected too');
  assert.match(refusedDefault.text, /default-model isn't one of the models[\s\S]*\(glm-5\.3-flash\)/);
  const refusedOmitted = await spawn();
  void (assert.equal(refusedOmitted.error, true, 'omitting model when the resolved default is outside the allowlist is rejected'), assert.match(refusedOmitted.text, /allowed models \(glm-5\.3-flash\) from team_models/));
  const cloudOmitted = await lead('office_worker_spawn', { floor, kind: 'cloud', cloud: { computerId: 'c-1' } });
  void (assert.equal(cloudOmitted.error, true, 'omitting model on cloud spawn without an allowed default is rejected'), assert.match(cloudOmitted.text, /allowed models \(glm-5\.3-flash\) from team_models/));
  const hires = () =>
    o.server
      .floors()[0]
      .workers.list()
      .filter((w) => w.createdBy !== 'owner').length;
  const before = hires();
  void (assert.equal((await spawn('glm-5.3-flash')).error, false, 'a listed model'), owner.send({ t: 'prompts.agent', choice: { model: 'glm-5.3-flash' } }));
  void (await owner.wait('prompts', (m) => m.state.agent?.model === 'glm-5.3-flash'), assert.equal((await spawn()).error, false, 'omitting model succeeds when the configured office default is on the allowlist'));
  assert.equal(hires(), before + 2, 'the refused hires started nobody');
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-qm', 'base'], { cwd: o.dir });
  const original = Worktrees.prototype.addForHire;
  for (const model of ['glm-5.3-flash', undefined]) {
    const gate = t.mock.method(Worktrees.prototype, 'addForHire', async function (this: Worktrees, ...args: Parameters<typeof original>) {
      const result = await original.apply(this, args);
      owner.messages.splice(0);
      await models([{ id: 'other-model' }]);
      return result;
    });
    const result = await lead('office_worker_spawn', { floor, model, worktree: true });
    assert.equal(gate.mock.callCount(), 1);
    gate.mock.restore();
    assert.equal(result.error, true, result.text);
    assert.match(result.text, /other-model/);
    assert.equal(hires(), before + 2);
    owner.messages.splice(0);
    await models([{ id: 'glm-5.3-flash', note: 'tests and docs' }], { model: 'default-model' });
  }
  const cloud = await lead('office_worker_spawn', { floor, kind: 'cloud', model: 'other-model', cloud: { computerId: 'c-1' } });
  void (assert.equal(cloud.error, true), assert.match(cloud.text, /isn't one of the models[\s\S]*\(glm-5\.3-flash\)/, 'a cloud worker is held to the list too'));
  const shown = await lead('team_models');
  void (assert.match(shown.text, /glm-5\.3-flash/), assert.doesNotMatch(shown.text, /other-model/), assert.doesNotMatch(shown.text, /default-model/));
  void (owner.send({ t: 'worker.spawn', deskId: 'auto', model: 'other-model', requestFloor: floor, requestId: 'mine' }), assert.equal((await owner.wait('action.result', (m) => m.requestId === 'mine')).ok, true));
});
async function orchestratorTeam(t: TestContext) {
  const o = await missionOffice(t);
  const owner = await ownerWindow(t, o.base);
  void (owner.send({ t: 'orchestrator.prompt', prompt: 'Plan the release', requestId: 'first' }), assert.equal((await owner.wait('action.result', (m) => m.requestId === 'first')).ok, true));
  const lead = await o.mcp(await o.launched(ORCHESTRATOR_ID));
  const hired = await lead('team_hire', { title: 'Count the tests', brief: 'Count the test files and report.', floor: o.server.floors()[0].id, worktree: false });
  assert.equal(hired.error, false, hired.text);
  const id = (hired.data.worker as { id: string }).id;
  const sub = await o.mcp(await o.launched(id));
  const leadOf = () => o.server.floors()[0].workers.get(id)?.lead;
  return assert.equal(leadOf(), ORCHESTRATOR_ID), { o, owner, lead, sub, id, leadOf };
}
test('a Stop the office holds for the Orchestrator carries its own team’s news, never another lead’s', async (t) => {
  const { o, owner, sub, id } = await orchestratorTeam(t);
  const session = await o.launched(ORCHESTRATOR_ID);
  const mine = o.server.floors()[0].workers.get(id)!.name;
  owner.send({ t: 'worker.spawn', deskId: 'auto', requestId: 'hire', requestFloor: o.server.floors()[0].id });
  const other = (await owner.wait('action.result', (m) => m.requestId === 'hire')).workerId!;
  const otherLead = await o.mcp(await o.launched(other));
  const hired = await otherLead('team_hire', { title: 'Run lint', brief: 'Run lint and report.', worktree: false });
  assert.equal(hired.error, false, hired.text);
  const theirs = hired.data.worker as { id: string; name: string };
  const otherSub = await o.mcp(await o.launched(theirs.id));
  void (await o.hook(session, 'SessionStart'), await o.hook(session, 'UserPromptSubmit', { prompt: 'Plan the release' }), assert.equal((await sub('team_report', { text: 'Found the tests folder' })).error, false));
  assert.equal((await otherSub('team_report', { text: 'Lint is clean' })).error, false);
  const held = JSON.parse(await o.hook(session, 'Stop')) as { decision: string; reason: string };
  void (assert.equal(held.decision, 'block'), assert.ok(held.reason.includes(`${mine} reported back.`), held.reason), assert.ok(!held.reason.includes(theirs.name), held.reason));
});
test('the Orchestrator’s team survives it being off across an office restart, and reports to it again once it is on', async (t) => {
  const { o, owner, sub, id, leadOf } = await orchestratorTeam(t);
  void (assert.equal((await sub('team_report', { text: 'Found the tests folder' })).error, false), owner.send({ t: 'orchestrator.set', settings: { on: false }, requestId: 'off' }));
  assert.equal((await owner.wait('action.result', (m) => m.requestId === 'off')).ok, true);
  const silent = await sub('team_report', { text: 'Counted 12 test files' });
  void (assert.equal(silent.error, true), assert.match(silent.text, /no lead to report to/, 'its team reports to nobody while it is off'), assert.equal(leadOf(), ORCHESTRATOR_ID), await o.restart());
  assert.equal(leadOf(), ORCHESTRATOR_ID, 'an office that opens with it off keeps its team');
  const back = await ownerWindow(t, o.base);
  void (back.send({ t: 'orchestrator.set', settings: { on: true }, requestId: 'on' }), assert.equal((await back.wait('action.result', (m) => m.requestId === 'on')).ok, true));
  const state = await back.wait('missionControl', (m) => m.state.orchestrator.settings.on);
  assert.deepEqual(
    state.state.orchestrator.agent?.team.map((m) => m.id),
    [id],
  );
  const heard = await sub('team_report', { text: 'Counted 12 test files' });
  void (assert.equal(heard.error, false, heard.text), assert.match(heard.text, /Reported to Orchestrator/));
  const lead = await o.mcp(await o.launched(ORCHESTRATOR_ID, 2));
  const status = await lead('team_status');
  void (assert.match(status.text, /Found the tests folder/, 'news it had not read when it went off is still its own'), assert.match(status.text, /Counted 12 test files/));
});
test('a restarted Orchestrator keeps its team across an office restart that comes before its next prompt', async (t) => {
  const { o, owner, id, leadOf } = await orchestratorTeam(t);
  void (owner.send({ t: 'orchestrator.reset', requestId: 'new' }), assert.equal((await owner.wait('action.result', (m) => m.requestId === 'new')).ok, true), await o.restart(), assert.equal(leadOf(), ORCHESTRATOR_ID));
  const back = await ownerWindow(t, o.base);
  void (back.send({ t: 'orchestrator.prompt', prompt: 'Where were we?', requestId: 'next' }), assert.equal((await back.wait('action.result', (m) => m.requestId === 'next')).ok, true));
  const lead = await o.mcp(await o.launched(ORCHESTRATOR_ID, 2));
  const status = await lead('team_status');
  void (assert.equal(status.error, false, status.text),
  assert.deepEqual(
    (status.data.workers as { id: string }[]).map((w) => w.id),
    [id],
  ));
});
test('a restart spawns a fresh Orchestrator session at once, and its team reports to that session', async (t) => {
  const { o, owner, sub, id } = await orchestratorTeam(t);
  const old = await o.launched(ORCHESTRATOR_ID);
  void ((owner.messages.length = 0), owner.send({ t: 'orchestrator.reset', requestId: 'new' }), assert.equal((await owner.wait('action.result', (m) => m.requestId === 'new')).ok, true));
  const fresh = await o.launched(ORCHESTRATOR_ID, 2);
  assert.notEqual(fresh.hookToken, old.hookToken, 'a new process');
  const restarted = (await owner.wait('missionControl', (m) => m.state.orchestrator.agent?.worker.prompt === undefined && !!m.state.orchestrator.agent)).state.orchestrator;
  assert.deepEqual(
    restarted.team.map((m) => m.id),
    [id],
    'every client still sees whose team it is',
  );
  const reported = await sub('team_report', { text: 'Counted 12 test files' });
  void (assert.equal(reported.error, false, reported.text), assert.match(reported.text, /Reported to Orchestrator/), owner.send({ t: 'orchestrator.prompt', prompt: 'Where were we?', requestId: 'next' }));
  void (assert.equal((await owner.wait('action.result', (m) => m.requestId === 'next')).ok, true), assert.equal((await o.launched(ORCHESTRATOR_ID, 2)).hookToken, fresh.hookToken));
  const lead = await o.mcp(fresh);
  const status = await lead('team_status');
  assert.match(status.text, /Counted 12 test files/);
  const more = await lead('team_hire', { title: 'Count the docs', brief: 'Count the docs and report.', floor: o.server.floors()[0].id, worktree: false });
  assert.equal(more.error, false, more.text);
  assert.deepEqual(
    (await owner.wait('missionControl', (m) => m.state.orchestrator.agent?.team.length === 2)).state.orchestrator.agent?.team.map((m) => m.id),
    [id, (more.data.worker as { id: string }).id],
  );
});
test('enabled models sync to every device and new connections, with invalid changes refused', async (t) => {
  const { base, dir } = await office(t);
  const desktop = socket(t, base, '');
  const web = socket(t, base, 'client=dashboard');
  const phone = socket(t, base, 'client=mobile');
  const welcome = await desktop.wait('welcome');
  void (assert.deepEqual(welcome.enabledModels, null), assert.equal(welcome.hideNativeModels, false), assert.equal(welcome.workerAnswerMultiSelect, true), await web.wait('welcome'), await phone.wait('welcome'));
  void (desktop.send({ t: 'models.enable', id: null, on: false, requestId: 'disable-all' }), assert.equal((await desktop.wait('action.result', (m) => m.requestId === 'disable-all')).ok, true));
  // Two windows switch different models without waiting for each other.
  void (desktop.send({ t: 'models.enable', id: 'gpt-6.1-sol', on: true }), web.send({ t: 'models.enable', id: 'claude-opus-5-5', on: true }));
  for (const client of [desktop, web, phone]) await client.wait('models.enabled', (m) => m.ids?.length === 2);
  desktop.send({ t: 'models.enable', id: 'claude-opus-5-5', on: false });
  for (const client of [desktop, web, phone]) await client.wait('models.enabled', (m) => m.ids?.length === 1 && m.ids[0] === 'gpt-6.1-sol');
  void (desktop.send({ t: 'models.hideNative', hidden: true, requestId: 'hide-native' }), assert.equal((await desktop.wait('action.result', (m) => m.requestId === 'hide-native')).ok, true));
  for (const client of [desktop, web, phone]) {
    const msg = await client.wait('models.enabled', (m) => m.hideNative === true);
    assert.deepEqual(msg.ids, ['gpt-6.1-sol']);
  }
  const fresh = socket(t, base, '');
  const freshWelcome = await fresh.wait('welcome');
  void (assert.deepEqual(freshWelcome.enabledModels, ['gpt-6.1-sol']), assert.equal(freshWelcome.hideNativeModels, true));
  void (desktop.ws.send(JSON.stringify({ t: 'models.hideNative', hidden: 'yes', requestId: 'invalid-native' })), await desktop.wait('toast', (m) => m.text.includes('native Factory models')));
  assert.equal((await desktop.wait('action.result', (m) => m.requestId === 'invalid-native')).ok, false);
  void (desktop.ws.send(JSON.stringify({ t: 'models.enable', id: 'two words', on: true, requestId: 'invalid-model' })), await desktop.wait('toast', (m) => m.text.includes('valid model')));
  assert.equal((await desktop.wait('action.result', (m) => m.requestId === 'invalid-model')).ok, false);
  const temporary = path.join(dir, '.droid-office/enabled-models.json.tmp');
  void (mkdirSync(temporary), desktop.send({ t: 'models.enable', id: null, on: true, requestId: 'failed-save' }));
  const failed = await desktop.wait('action.result', (m) => m.requestId === 'failed-save');
  void (assert.equal(failed.ok, false), assert.match(failed.error ?? '', /Could not save/), rmSync(temporary, { recursive: true }));
  void (assert.deepEqual(JSON.parse(readFileSync(path.join(dir, '.droid-office/enabled-models.json'), 'utf8')), { hideNative: true, ids: ['gpt-6.1-sol'] }), desktop.send({ t: 'models.enable', id: null, on: false }));
  for (const client of [desktop, web, phone]) await client.wait('models.enabled', (m) => m.ids?.length === 0 && m.hideNative === true);
  desktop.send({ t: 'models.enable', id: null, on: true });
  for (const client of [desktop, web, phone]) await client.wait('models.enabled', (m) => m.ids === null && m.hideNative === false);
});
test('host update routes require office access and same-origin writes, with clear source-host fallback', async (t) => {
  const { base, server } = await office(t);
  const state = await fetch(`${base}/api/host/update`);
  void (assert.equal(state.status, 200), assert.equal((await state.json()).supported, false));
  const post = (body: string, headers: Record<string, string> = {}) => fetch(`${base}/api/host/update`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
  assert.equal((await post('{"action":"check"}')).status, 403, 'a write requires an own request even on loopback');
  void (assert.equal((await post('{"action":"check"}', { Origin: 'https://foreign.example' })).status, 403), assert.equal((await post('not json', { Origin: base })).status, 400));
  void (assert.equal((await post('{"action":"install"}', { Origin: base })).status, 400), assert.equal((await post('{"action":"exec"}', { Origin: base })).status, 400));
  void (assert.equal((await post('{"action":"check"}', { Origin: base })).status, 409), assert.equal((await fetch(`${base}/api/host/update`, { method: 'DELETE' })).status, 405));
  const paired = server.devices.pair('Phone')!;
  const headers = { Authorization: `Bearer ${paired.token}` };
  void (assert.equal((await fetch(`${base}/api/host/update`, { headers })).status, 200), assert.equal((await post('{"action":"check"}', headers)).status, 409, 'native paired phones may write without Origin'));
  void (server.devices.forget(paired.device.id), assert.equal((await fetch(`${base}/api/host/update`, { headers })).status, 401));
  const remote = await tailnetProxy(t, server.server);
  assert.equal((await remote.fetch(`${remote.base}/api/host/update`)).status, 401);
});
test('removing a live floor stops its shell, purges its board and workers, and reopens empty', async (t) => {
  const { base, dir, server } = await office(t);
  const owner = socket(t, base, 'client=dashboard');
  const { floor: first } = await owner.wait('welcome');
  const project = path.join(dir, 'notes');
  void (mkdirSync(project), owner.send({ t: 'floor.add', dir: project }));
  const { floor: id } = await owner.wait('floor.added');
  void (assert.ok(id), owner.send({ t: 'floor.go', floor: id }), await owner.wait('floor.enter', (m) => m.arrival.floor === id));
  const floor = server.floors().find((f) => f.id === id)!;
  await floor.ready;
  const remove = { t: 'floor.remove', floor: id, addedAt: floor.def.addedAt } as const;
  void (assert.equal(floor.cloud.hold('desk-1'), undefined), owner.send({ ...remove, requestId: 'busy' }), assert.match((await owner.wait('action.result', (m) => m.requestId === 'busy')).error!, /cloud worker hire/));
  void (floor.cloud.release('desk-1'), owner.send({ t: 'worker.spawn', kind: 'shell', deskId: 'auto', requestId: 'hire' }));
  const hire = await owner.wait('action.result', (m) => m.requestId === 'hire');
  void (assert.ok(hire.workerId, hire.error), owner.send({ t: 'worker.attach', workerId: hire.workerId }), await owner.wait('term.snapshot', (m) => m.workerId === hire.workerId));
  const board = floor.whiteboard;
  assert.equal(board.apply({ epoch: board.issueEpoch(), seq: 1, ops: [{ op: 'card.create', card: 'canvas', kind: 'canvas', title: 'Note' }] }, OWNER_AUTHOR, 'window').kind, 'ack');
  const data = path.join(project, '.droid-office');
  const key = readFileSync(path.join(data, 'whiteboard/key'));
  assert.equal(JSON.parse(readFileSync(path.join(data, 'workers.json'), 'utf8'))[0].id, hire.workerId);
  const uploads = [];
  for (const endpoint of ['term/drop', 'prompt/image', 'whiteboard/blob']) {
    const incoming = once(server.server, 'request');
    const req = http.request(`${base}/api/${endpoint}?floor=${id}&worker=${hire.workerId}&name=test.png`, { method: 'POST', headers: { origin: base, 'content-type': 'image/png' } });
    const response = once(req, 'response');
    void (req.write(Buffer.from('89504e470d0a1a0a', 'hex')), await incoming, uploads.push({ req, response }));
  }
  void (owner.send({ ...remove, requestId: 'remove' }), assert.ok((await owner.wait('action.result', (m) => m.requestId === 'remove')).ok), await owner.wait('floor.enter', (m) => m.arrival.floor === first));
  assert.match(String(floor.workers.spawn('desk-1', 'Owner', undefined, false, 'shell')), /closing/);
  for (const file of ['whiteboard', 'workers.json', 'scrollback', 'team.json']) assert.ok(!existsSync(path.join(data, file)), file);
  void (assert.ok(existsSync(path.join(dir, '.droid-office/whiteboard/key'))), owner.send({ t: 'floor.add', dir: project, requestId: 'again' }));
  assert.ok((await owner.wait('action.result', (m) => m.requestId === 'again')).ok);
  const reopened = server.floors().find((f) => f.dir === project)!;
  void (await reopened.ready, owner.send({ ...remove, requestId: 'stale' }), assert.match((await owner.wait('action.result', (m) => m.requestId === 'stale')).error!, /has changed/));
  for (const { req, response } of uploads) {
    req.end('payload');
    const [res] = await response;
    void (res.resume(), assert.equal(res.statusCode, 404));
  }
  void (assert.ok(!existsSync(path.join(data, 'drops', hire.workerId))), assert.deepEqual(reopened.everyone(), []), assert.deepEqual(reopened.whiteboard.board.cards, []));
  void (assert.notDeepEqual(readFileSync(path.join(data, 'whiteboard/key')), key), assert.equal(board.applyOffice([{ op: 'card.rm', card: 'canvas' }]).kind, 'rejected'));
  assert.ok(!existsSync(path.join(data, 'whiteboard/board.json')));
});
test('floor moves from a companion update every client and the next welcome, with invalid moves refused', async (t) => {
  const { base, dir, server } = await office(t);
  const desktop = socket(t, base, '');
  const mobile = socket(t, base, 'client=mobile');
  const initial = await desktop.wait('welcome');
  await mobile.wait('welcome');
  const addedDir = path.join(dir, 'notes');
  void (mkdirSync(addedDir), mobile.send({ t: 'floor.add', dir: addedDir }));
  const added = await mobile.wait('floor.added');
  assert.ok(added.floor, added.error);
  const first = initial.floors[0].id;
  void (mobile.send({ t: 'floor.reorder', floor: added.floor, before: first, requestId: 'move-floor' }), assert.equal((await mobile.wait('action.result', (m) => m.requestId === 'move-floor')).ok, true));
  const changed = await desktop.wait('floors', (m) => m.floors[0]?.id === added.floor);
  assert.equal((await mobile.wait('floors', (m) => m.floors[0]?.id === added.floor)).floors[0].id, added.floor);
  assert.deepEqual(
    changed.floors.map((f) => f.id),
    [added.floor, ...initial.floors.map((f) => f.id)],
  );
  const fresh = socket(t, base, '');
  void (assert.equal((await fresh.wait('welcome')).floor, added.floor, 'new connections arrive on the new first floor'), assert.equal(server.floors()[0].id, added.floor, 'live floor readers use the canonical order'));
  void (assert.deepEqual(
    (await fresh.wait('welcome')).floors.map((f) => f.id),
    changed.floors.map((f) => f.id),
  ),
  mobile.send({ t: 'floor.reorder', floor: added.floor, before: 'gone', requestId: 'stale-floor' }));
  void (assert.equal((await mobile.wait('action.result', (m) => m.requestId === 'stale-floor')).ok, false), mobile.ws.send(JSON.stringify({ t: 'floor.reorder', floor: added.floor, before: 12, requestId: 'bad-floor' })));
  void (assert.equal((await mobile.wait('action.result', (m) => m.requestId === 'bad-floor')).ok, false), assert.equal(JSON.parse(readFileSync(path.join(dir, '.droid-office/floors.json'), 'utf8'))[0].id, added.floor));
});
test('browser pairing preserves phone flow, refuses foreign origins and local management, survives restart and revokes active sockets', async (t) => {
  const first = await office(t);
  const { base, server, dir } = first;
  const headers = { origin: base, 'content-type': 'application/json' };
  assert.equal((await fetch(`${base}/api/mobile/pair`, { method: 'POST', body: '{"kind":"browser"}' })).status, 403);
  assert.equal((await fetch(`${base}/api/mobile/pair`, { method: 'POST', headers: { ...headers, origin: 'https://foreign.test' }, body: '{"kind":"browser"}' })).status, 403);
  const res = await fetch(`${base}/api/mobile/pair`, { method: 'POST', headers, body: '{"kind":"browser","device":"Desktop"}' });
  assert.equal(res.status, 200);
  const pair = (await res.json()) as { token: string; device: { id: string; kind: string; name: string } };
  void (assert.equal(pair.device.kind, 'browser'), assert.equal(pair.device.name, 'Desktop'));
  const query = `d=${pair.token}&client=dashboard`;
  const browser = socket(t, base, query);
  assert.equal((await browser.wait('welcome')).localOwner, false);
  for (const type of ['telemetry.set', 'telemetry.open', 'telemetry.delete'] as const) {
    browser.send({ t: type, on: true, requestId: type });
    assert.equal((await browser.wait('action.result', (m) => m.requestId === type)).ok, false);
  }
  const hello = await fetch(`${base}/api/mobile/hello?d=${pair.token}`);
  void (assert.equal(hello.status, 200), assert.equal((await fetch(`${base}/api/mobile/pairing?d=${pair.token}`, { headers: { 'sec-fetch-site': 'same-origin' } })).status, 403));
  assert.equal((await fetch(`${base}/api/mobile/devices/${pair.device.id}?d=${pair.token}`, { method: 'DELETE', headers })).status, 403);
  assert.equal((await fetch(`${base}/api/mobile/hello?d=${pair.token}`, { headers: { origin: 'https://foreign.test' } })).status, 403);
  const refused = new WebSocket(`${base.replace('http:', 'ws:')}/ws?${query}`, { origin: 'https://foreign.test' });
  refused.on('error', () => {});
  const rejected = await once(refused, 'unexpected-response');
  void (assert.equal(rejected[1].statusCode, 401), refused.terminate());
  const disk = readFileSync(path.join(dir, '.droid-office/devices.json'), 'utf8');
  void (assert.ok(!disk.includes(pair.token)), assert.equal(new DevicesStore(path.join(dir, '.droid-office')).verify(pair.token)?.kind, 'browser'));
  const oldLanToken = server.lanToken;
  await first.stop();
  const second = await office(t, dir);
  void (assert.notEqual(second.server.lanToken, oldLanToken), assert.equal((await fetch(`${second.base}/dashboard`)).status, 200));
  assert.equal((await fetch(`${second.base}/api/mobile/hello?d=${pair.token}`)).status, 200);
  const restored = socket(t, second.base, query);
  await restored.wait('welcome');
  const closed = once(restored.ws, 'close');
  void (assert.equal((await fetch(`${second.base}/api/mobile/devices/${pair.device.id}`, { method: 'DELETE', headers: { origin: second.base } })).status, 200), assert.equal((await closed)[0], 4401));
  void (assert.equal((await fetch(`${second.base}/api/mobile/hello?d=${pair.token}`)).status, 401), assert.equal((await fetch(`${second.base}/api/health?d=invalid`)).status, 401));
  assert.equal((await fetch(`${second.base}/dashboard`)).status, 200, 'revocation never blocks the generic bootstrap');
});
test('the status route counts connected phones and browsers for this Mac only', async (t) => {
  const { base } = await office(t);
  const scene = socket(t, base, '');
  const web = socket(t, base, 'client=dashboard');
  const pair = (await (await fetch(`${base}/api/mobile/pair`, { method: 'POST', body: '{"device":"Phone"}' })).json()) as { token: string };
  const phone = socket(t, base, `d=${pair.token}`);
  const again = socket(t, base, `d=${pair.token}`);
  await Promise.all([scene, web, phone, again].map((c) => c.wait('welcome')));
  const status = (await (await fetch(`${base}/api/status`)).json()) as Record<string, unknown>;
  assert.deepEqual({ ...status, floors: undefined }, { workers: 0, working: 0, needsInput: 0, done: 0, phones: 1, browsers: 2, floors: undefined, waiting: [] });
  void (assert.ok(Number.isInteger(status.floors) && (status.floors as number) >= 1), assert.equal((await fetch(`${base}/api/status`, { headers: { authorization: `Bearer ${pair.token}` } })).status, 403));
  void (assert.equal((await fetch(`${base}/api/status`, { headers: { origin: 'https://foreign.test' } })).status, 403), assert.equal(await statusFor(base, 'foreign.test'), 403));
  assert.equal(await statusFor(base, 'localhost'), 200);
});
function statusFor(base: string, host: string): Promise<number> {
  const url = new URL('/api/status', base);
  return new Promise((resolve, reject) => void http.get({ host: url.hostname, port: url.port, path: url.pathname, headers: { host: `${host}:${url.port}` } }, (res) => void (res.resume(), resolve(res.statusCode ?? 0))).on('error', reject));
}
function namedRequest(port: number, method: string, pathname: string, name: string, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathname,
        method,
        headers: {
          host: `${name}:${port}`,
          origin: `http://${name}:${port}`,
          ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        void (res.on('data', (c) => chunks.push(c)), res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })));
      },
    );
    void (req.on('error', reject), req.end(body));
  });
}
function namedUpgrade(port: number, name: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/ws',
      headers: {
        host: `${name}:${port}`,
        origin: `http://${name}:${port}`,
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'),
      },
    });
    void (req.on('upgrade', (res, socket) => void (socket.destroy(), resolve(res.statusCode ?? 101))), req.on('response', (res) => void (res.resume(), resolve(res.statusCode ?? 0))), req.on('error', reject), req.end());
  });
}
test('a DNS-rebound Host and Origin is not the owner, and a loopback Host still is', async (t) => {
  const { port } = await office(t);
  const rebound = 'evil.example';
  const pair = await namedRequest(port, 'POST', '/api/mobile/pair', rebound, '{"device":"rebind"}');
  void (assert.equal(pair.status, 403), assert.equal(pair.body.includes('token'), false), assert.equal((await namedRequest(port, 'GET', '/api/guest-links', rebound)).status, 403));
  void (assert.equal((await namedRequest(port, 'GET', '/api/remote-mcp', rebound)).status, 403), assert.equal(await namedUpgrade(port, rebound), 403));
  for (const name of ['localhost', '127.0.0.1', '[::1]']) {
    const paired = await namedRequest(port, 'POST', '/api/mobile/pair', name, `{"device":"${name}"}`);
    void (assert.equal(paired.status, 200, name), assert.equal(paired.body.includes('"token"'), true, name), assert.equal((await namedRequest(port, 'GET', '/api/guest-links', name)).status, 200, name));
    void (assert.equal((await namedRequest(port, 'GET', '/api/remote-mcp', name)).status, 200, name), assert.equal(await namedUpgrade(port, name), 101, name));
  }
});
test('the web companion switch refuses browsers while off, keeps their pairing, leaves phones alone and survives a restart', async (t) => {
  const first = await office(t);
  const { base, dir } = first;
  const own = { origin: base, 'content-type': 'application/json' };
  const state = (await (await fetch(`${base}/api/mobile/pairing`, { headers: { 'sec-fetch-site': 'same-origin' } })).json()) as PairingState;
  void (assert.equal(state.companion, true), assert.equal(state.local, `http://localhost:${first.port}`), assert.equal(state.reachable, false, 'tests do not enable real Tailscale Serve'));
  assert.equal(typeof state.tailscale, 'boolean');
  const pair = (await (await fetch(`${base}/api/mobile/pair`, { method: 'POST', headers: own, body: '{"kind":"browser","device":"Desktop"}' })).json()) as { token: string };
  const phone = (await (await fetch(`${base}/api/mobile/pair`, { method: 'POST', body: '{"device":"Phone"}' })).json()) as { token: string };
  const browser = socket(t, base, `d=${pair.token}&client=dashboard`);
  await browser.wait('welcome');
  const local = socket(t, base, 'client=dashboard');
  await local.wait('welcome');
  const tab = socket(t, base, 'name=Owner');
  void (await tab.wait('welcome'), assert.equal((await fetch(`${base}/api/mobile/companion`, { method: 'PUT', headers: own, body: '{"on":"no"}' })).status, 400));
  assert.equal((await fetch(`${base}/api/mobile/companion?d=${phone.token}`, { method: 'PUT', headers: own, body: '{"on":false}' })).status, 403, 'a phone cannot turn it off');
  const closed = Promise.all([once(browser.ws, 'close'), once(local.ws, 'close')]);
  const off = await fetch(`${base}/api/mobile/companion`, { method: 'PUT', headers: own, body: '{"on":false}' });
  void (assert.equal(off.status, 200), assert.equal(((await off.json()) as PairingState).companion, false));
  for (const [code] of await closed) assert.equal(code, 4403);
  assert.equal(tab.ws.readyState, WebSocket.OPEN, 'the office’s own page stays connected');
  const refusedHello = await fetch(`${base}/api/mobile/hello?client=dashboard`);
  void (assert.equal(refusedHello.status, 403), assert.equal(((await refusedHello.json()) as { companionOff?: boolean }).companionOff, true));
  assert.equal((await fetch(`${base}/api/mobile/hello?d=${pair.token}`)).status, 403);
  assert.equal((await fetch(`${base}/api/mobile/pair`, { method: 'POST', headers: own, body: '{"kind":"browser"}' })).status, 403);
  void (assert.equal((await fetch(`${base}/api/mobile/hello?d=${phone.token}`)).status, 200, 'phones are not the companion'), assert.equal((await fetch(`${base}/api/mobile/hello`)).status, 200));
  assert.equal((await fetch(`${base}/dashboard`)).status, 200, 'the bootstrap page still loads and explains');
  for (const query of [`d=${pair.token}&client=dashboard`, 'client=dashboard']) {
    const refused = new WebSocket(`${base.replace('http:', 'ws:')}/ws?${query}`, { origin: base });
    void (refused.on('error', () => {}), assert.equal((await once(refused, 'unexpected-response'))[1].statusCode, 401), refused.terminate());
  }
  void (assert.match(readFileSync(path.join(dir, '.droid-office/web-companion.json'), 'utf8'), /"on": false/), await first.stop());
  const second = await office(t, dir);
  assert.equal((await fetch(`${second.base}/api/mobile/hello?d=${pair.token}`)).status, 403, 'off stays off across a restart');
  assert.equal((await fetch(`${second.base}/api/mobile/companion`, { method: 'PUT', headers: { ...own, origin: second.base }, body: '{"on":true}' })).status, 200);
  assert.equal((await fetch(`${second.base}/api/mobile/hello?d=${pair.token}`)).status, 200, 'the pairing outlived the switch');
  const back = socket(t, second.base, `d=${pair.token}&client=dashboard`);
  await back.wait('welcome');
});

test('a Quick Call opened after the 3D office leaves automation with the office tab', async (t) => {
  const { base } = await office(t);
  const tab = socket(t, base, 'name=Owner');
  await tab.wait('welcome');
  const call = socket(t, base, `name=Owner&floor=${encodeURIComponent(ROOF)}&client=quick-call`);
  await call.wait('welcome');
  const reply = fetch(`${base}/api/automation`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmd: 'state', timeout: 5000 }) });
  const run = await tab.wait('automation.run');
  tab.send({ t: 'automation.result', id: run.id, ok: true, value: 'office' });
  const res = await reply;
  assert.deepEqual([res.status, await res.json()], [200, { ok: true, value: 'office' }]);
  assert.equal(
    call.messages.some((m) => m.t === 'automation.run'),
    false,
  );
});
