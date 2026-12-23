import { writeFakeNode } from './fake-node.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SCREEN_SETTLE_MS } from '../../src/server/droid-screen.js';
import { WorkerManager, type WorkerEvents } from '../../src/server/workers.js';
import type { WorkerInfo } from '../../src/shared/protocol.js';
export type Invocation = { pid: number; kind: string; args: string[]; cwd: string; stdin?: string; env: { workerId?: string; hookToken?: string; hookUrl?: string; path?: string; ceiling?: string } };
export type Fixture = { root: string; data: string; log: string; droid: string; managers: WorkerManager[]; read(): Invocation[]; close(): void };
export function isolateAgentEnvironment(f: Fixture, t: { after(fn: () => void): void }) {
  const previous: Record<string, string | undefined> = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
  };
  const home = path.join(f.root, 'home');
  const config = path.join(f.root, 'config');
  void ((process.env.PATH = `${path.dirname(f.droid)}${path.delimiter}${previous.PATH ?? ''}`), (process.env.HOME = home), (process.env.USERPROFILE = home), (process.env.XDG_CONFIG_HOME = config));
  void ((process.env.XDG_DATA_HOME = path.join(f.root, 'xdg-data')), (process.env.XDG_STATE_HOME = path.join(f.root, 'xdg-state')), (process.env.XDG_CACHE_HOME = path.join(f.root, 'xdg-cache')));
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('DROID_OFFICE_')) continue;
    if (/(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET|PASSWORD|CREDENTIAL|TOKEN)/i.test(key)) void ((previous[key] = process.env[key]), delete process.env[key]);
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
}
const fakeAgent = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const log = process.env.FAKE_AGENT_LOG;
const kind = path.basename(process.env.FAKE_ARGV0 || process.argv[1]);
const args = process.argv.slice(2);
const record = (extra = {}) => fs.appendFileSync(log, JSON.stringify({
  kind,
  args,
  pid: process.pid,
  cwd: process.cwd(),
  ...extra,
  env: {
    workerId: process.env.DROID_OFFICE_WORKER_ID,
    hookToken: process.env.DROID_OFFICE_HOOK_TOKEN,
    hookUrl: process.env.DROID_OFFICE_HOOK_URL,
    path: process.env.PATH,
    ceiling: process.env.GIT_CEILING_DIRECTORIES,
  },
}) + '\\n');
record();

process.stdout.write('fake-agent-ready\\r\\n');
// FAKE_AGENT_SCREENS: screens to draw in turn, the first at once and the next on each key.
const screens = JSON.parse(process.env.FAKE_AGENT_SCREENS || '[]');
const draw = () => screens.length && process.stdout.write('\\x1b[2J\\x1b[H' + screens.shift().join('\\r\\n'));
draw();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  record({ stdin: chunk });
  draw();
});
process.stdin.resume();
const delay = Number(process.env.FAKE_AGENT_EXIT_MS || 0);
if (delay > 0) setTimeout(() => process.exit(0), delay).unref();
`;
export function fixture(): Fixture {
  const root = mkdtempSync(path.join(tmpdir(), 'droid-office-workers-'));
  const data = path.join(root, 'data');
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'invocations.jsonl');
  const droid = path.join(bin, 'droid');
  void (mkdirSync(data, { recursive: true }), mkdirSync(bin, { recursive: true }), writeFakeNode(droid, fakeAgent, 0o700), writeFileSync(log, ''));
  const managers: WorkerManager[] = [];
  return {
    root,
    data,
    log,
    droid,
    managers,
    read() {
      if (!existsSync(log)) return [];
      const text = readFileSync(log, 'utf8');
      const lines = text.split('\n');
      if (text.length > 0 && !text.endsWith('\n')) lines.pop();
      return lines.filter(Boolean).map((line) => JSON.parse(line) as Invocation);
    },
    close() {
      for (const workers of managers) workers.shutdown();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
export const events = (updates: WorkerInfo[]): WorkerEvents => ({ update: (info) => updates.push(info), remove() {}, data() {}, screen() {}, toast() {} });
export function managed(f: Fixture, ...args: ConstructorParameters<typeof WorkerManager>) {
  const workers = new WorkerManager(...args);
  return f.managers.push(workers), workers;
}
export const manager = (f: Fixture, updates: WorkerInfo[], args = ['--from-test']) => managed(f, f.root, f.data, f.droid, args, { url: 'http://127.0.0.1:1', token: '' }, events(updates));
export async function waitFor<T>(read: () => T, predicate: (value: T) => boolean, timeout = 4000): Promise<T> {
  const end = Date.now() + timeout;
  let value = read();
  while (!predicate(value) && Date.now() < end) void (await new Promise((resolve) => setTimeout(resolve, 25)), (value = read()));
  return assert.ok(predicate(value), 'timed out waiting for fake agent state'), value;
}
export function pastedInto(f: Fixture, launch: Invocation): string[] {
  const stdin = f
    .read()
    .filter((r) => r.stdin !== undefined && r.env.hookToken === launch.env.hookToken)
    .map((r) => r.stdin)
    .join('');
  return [...stdin.matchAll(/\x1b\[200~([\s\S]*?)\x1b\[201~/g)].map((m) => m[1]);
}
export async function startedWith(f: Fixture, workers: WorkerManager, launch: Invocation, session: string): Promise<string | undefined> {
  const before = pastedInto(f, launch).length;
  assert.equal(workers.hookReply(launch.env.workerId!, launch.env.hookToken!, 'SessionStart', { session_id: session, hook_event_name: 'SessionStart' }) !== undefined, true);
  const end = Date.now() + 1000;
  while (pastedInto(f, launch).length === before && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 25));
  return pastedInto(f, launch)[before];
}
export async function liveWorker(t: { after(fn: () => void): void }, session: string) {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const oldLog = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    if (oldLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = oldLog;
    f.close();
  }));
  const updates: WorkerInfo[] = [];
  const workers = manager(f, updates);
  t.after(() => workers.shutdown());
  const worker = workers.spawn('desk-1', 'test', 'fix the login');
  if (typeof worker === 'string') throw new Error(worker);
  const token = (await waitFor(f.read, (x) => x.some((r) => r.kind === 'droid' && r.args.includes('--settings')))).find((r) => r.kind === 'droid' && r.args.includes('--settings'))!.env.hookToken!;
  const hook = (event: string, extra: Record<string, unknown> = {}, from = session) => workers.hookReply(worker.id, token, event, { session_id: from, hook_event_name: event, ...extra }) !== undefined;
  const status = () => workers.get(worker.id)?.status;
  return { workers, worker, hook, status, updates, data: f.data, f, token };
}
export async function show(workers: WorkerManager, id: string, text: string, lastRow = text) {
  const occurrences = () => (workers.tail(id, 2000) ?? '').split(lastRow).length;
  const before = occurrences();
  workers.write(id, `${text}\r`);
  for (let i = 0; i < 200 && occurrences() <= before; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(occurrences() > before, `the terminal shows new output: ${text}`);
}
export async function showIdle(workers: WorkerManager, id: string) {
  const rows = [
    '    ↳ done',
    '⛬  Done.',
    ' Auto (Off) · all actions require approval        Sonnet 5.5 (High)',
    '╭──────────────────────────────────────────────────────────────╮',
    '│ >                                                            │',
    '╰──────────────────────────────────────────────────────────────╯',
    '[⏱ 6s, context: 4%] ? for help                     MCP ✓ | IDE ◌',
    '/private/tmp/proj | master',
  ];
  await show(workers, id, rows.join('\r'), rows.at(-1)!);
}
export async function settleIdle(workers: WorkerManager, id: string) {
  await showIdle(workers, id);
  const now = Date.now();
  void (workers.reconcile(now), workers.reconcile(now + SCREEN_SETTLE_MS));
}
export const launchesOf = (f: Fixture) => f.read().filter((r) => r.kind === 'droid' && r.args.includes('--settings') && r.stdin === undefined);
export const setupLaunchTimeout = 15_000;
export function carryOnFixture(t: { after(fn: () => void): void }) {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const oldLog = process.env.FAKE_AGENT_LOG;
  return (
    (process.env.FAKE_AGENT_LOG = f.log),
    t.after(() => {
      if (oldLog === undefined) delete process.env.FAKE_AGENT_LOG;
      else process.env.FAKE_AGENT_LOG = oldLog;
      f.close();
    }),
    f
  );
}
export async function hireInState(f: Fixture, workers: WorkerManager, deskId: string, session: string, state: 'working' | 'needs_input' | 'done') {
  const before = launchesOf(f).length;
  const worker = workers.spawn(deskId, 'test', `task for ${session}`);
  assert.notEqual(typeof worker, 'string');
  if (typeof worker === 'string') throw new Error(worker);
  const token = (
    await waitFor(
      () => launchesOf(f),
      (x) => x.length > before,
    )
  ).at(-1)?.env.hookToken as string;
  const hook = (event: string, extra: Record<string, unknown> = {}) => assert.equal(workers.hookReply(worker.id, token, event, { session_id: session, hook_event_name: event, ...extra }) !== undefined, true);
  hook('SessionStart', { source: 'startup' });
  await waitFor(() => f.read().some((r) => r.env.hookToken === token && /[\r\n]/.test(r.stdin ?? '')), Boolean);
  hook('UserPromptSubmit', { prompt: `task for ${session}` });
  if (state === 'needs_input') hook('Notification', { notification_type: 'permission_prompt' });
  if (state === 'done') void (hook('Stop', {}), await settleIdle(workers, worker.id));
  return assert.equal(workers.get(worker.id)?.status, state), worker;
}
export function forkRepository(f: Fixture, dir = f.root) {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  void (mkdirSync(dir, { recursive: true }), git('init', '-q', '-b', 'main'), writeFileSync(path.join(dir, '.gitignore'), '.droid-office/\ndata/\nbin/\nhome/\nconfig/\nother/\nxdg-*/\n*.jsonl\n.env\n'));
  void (writeFileSync(path.join(dir, '.droid-office.json'), JSON.stringify({ worktree: { setup: '', copy: ['/.env'] } })), writeFileSync(path.join(dir, 'file.txt'), 'committed'), git('add', '.'));
  return git('commit', '-qm', 'init'), git;
}
