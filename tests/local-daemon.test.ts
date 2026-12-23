import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AutonomyLevel, DroidInteractionMode } from '@factory/droid-sdk';
import {
  buildOfficeMcpServers,
  decryptFactoryAuthV2,
  isJwtExpired,
  LocalDaemon,
  matchesDaemonCommand,
  readFactoryWorkOsAuth,
  type LocalDaemonAuth,
  type LocalDaemonSdkClient,
  type LocalInitializeSessionOptions,
  type SessionProvisioner,
  type SpawnedDaemonProcess,
} from '../src/server/local-daemon.js';
import { syncOfficeMcpConnection } from '../src/server/office-mcp/index.js';
import { WorkerManager } from '../src/server/workers.js';
function encryptAuthV2(payload: Record<string, unknown>, key: Buffer): string {
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}
function fakeJwt(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ sub: 'user_1', exp: expSeconds })).toString('base64url');
  return `${header}.${body}.sig`;
}
function fakeClientDouble() {
  let connected = false;
  const calls: { method: string; args: unknown }[] = [];
  const trusted = new Set<string>();
  const closeHandlers: (() => void)[] = [];
  const errorHandlers: ((err: Error) => void)[] = [];
  let sessionSeq = 0;
  const client: LocalDaemonSdkClient = {
    async connect(url: string) {
      void (calls.push({ method: 'connect', args: url }), (connected = true));
    },
    disconnect() {
      void (calls.push({ method: 'disconnect', args: undefined }), (connected = false));
    },
    destroy() {
      void (calls.push({ method: 'destroy', args: undefined }), (connected = false));
    },
    isConnected() {
      return connected;
    },
    async authenticate(params) {
      return calls.push({ method: 'authenticate', args: params }), { success: true } as Awaited<ReturnType<LocalDaemonSdkClient['authenticate']>>;
    },
    async checkFolderTrust(params) {
      calls.push({ method: 'checkFolderTrust', args: params });
      return { isTrusted: trusted.has(params.path), trustRootPath: trusted.has(params.path) ? params.path : null } as Awaited<ReturnType<LocalDaemonSdkClient['checkFolderTrust']>>;
    },
    async trustFolder(params) {
      return calls.push({ method: 'trustFolder', args: params }), trusted.add(params.path), { success: true, trustRootPath: params.path } as Awaited<ReturnType<LocalDaemonSdkClient['trustFolder']>>;
    },
    async initializeSession(params) {
      calls.push({ method: 'initializeSession', args: params });
      const sessionId = params.sessionId ?? `sid-${++sessionSeq}`;
      return {
        sessionId,
        settings: {
          modelId: params.modelId,
          reasoningEffort: params.reasoningEffort,
          interactionMode: params.interactionMode,
          autonomyLevel: params.autonomyLevel,
          disabledToolIds: params.disabledToolIds,
          systemPrompt: params.systemPrompt,
        },
        session: { id: sessionId, title: params.title, cwd: params.cwd },
      } as unknown as Awaited<ReturnType<LocalDaemonSdkClient['initializeSession']>>;
    },
    async closeSession(params) {
      return calls.push({ method: 'closeSession', args: params }), { success: true } as unknown as Awaited<ReturnType<LocalDaemonSdkClient['closeSession']>>;
    },
    onConnectionClose(handler) {
      return (
        closeHandlers.push(handler),
        () => {
          const i = closeHandlers.indexOf(handler);
          if (i >= 0) closeHandlers.splice(i, 1);
        }
      );
    },
    onConnectionError(handler) {
      return (
        errorHandlers.push(handler),
        () => {
          const i = errorHandlers.indexOf(handler);
          if (i >= 0) errorHandlers.splice(i, 1);
        }
      );
    },
  };
  return { client, calls, trusted, drop: () => closeHandlers.forEach((h) => h()) };
}
function fakeSpawnedProcess(pid: number): SpawnedDaemonProcess & { emitExit(code: number | null, signal: NodeJS.Signals | null): void } {
  const exitHandlers: ((...args: unknown[]) => void)[] = [];
  return {
    pid,
    unref() {},
    once(event, listener) {
      if (event === 'exit') exitHandlers.push(listener);
      return this;
    },
    emitExit(code, signal) {
      for (const h of exitHandlers.splice(0)) h(code, signal);
    },
  };
}
function fakeAgentFixture(t: test.TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'local-daemon-worker-'));
  const dataDir = path.join(root, '.droid-office');
  mkdirSync(dataDir, { recursive: true });
  const log = path.join(root, 'launches.jsonl');
  const body = path.join(root, 'fake-droid.mjs');
  const script = path.join(root, 'fake-droid');
  writeFileSync(
    body,
    `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  workerId: process.env.DROID_OFFICE_WORKER_ID,
  hookUrl: process.env.DROID_OFFICE_HOOK_URL,
  hookToken: process.env.DROID_OFFICE_HOOK_TOKEN,
  factoryApiKey: process.env.FACTORY_API_KEY,
}) + '\\n');
setInterval(() => {}, 10_000);
`,
  );
  void (writeFileSync(script, `#!/bin/sh\nunset NODE_V8_COVERAGE\nexec '${process.execPath}' '${body}' "$@"\n`, { mode: 0o755 }), chmodSync(script, 0o755));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const launches = (): { args: string[]; cwd: string; workerId?: string; hookUrl?: string; hookToken?: string; factoryApiKey?: string }[] =>
    !existsSync(log)
      ? []
      : readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line));
  return { root, dataDir, script, launches };
}
async function waitFor<T>(read: () => T, check: (v: T) => boolean, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = read();
    if (check(v)) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  return read();
}
test('decryptFactoryAuthV2, isJwtExpired, and readFactoryWorkOsAuth handle keychain and keyfile credentials', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'factory-auth-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const factoryDir = path.join(home, '.factory');
  mkdirSync(factoryDir, { recursive: true });
  const key = randomBytes(32);
  const accessToken = fakeJwt(Math.floor(Date.now() / 1000) + 3600);
  const expiredToken = fakeJwt(Math.floor(Date.now() / 1000) - 30);
  void (assert.equal(isJwtExpired(accessToken), false), assert.equal(isJwtExpired(expiredToken), true));
  const cipher = encryptAuthV2({ access_token: accessToken, refresh_token: 'ref_1', active_organization_id: 'org_42' }, key);
  const decrypted = decryptFactoryAuthV2(cipher, key);
  void (assert.equal(decrypted.access_token, accessToken), assert.equal(decrypted.active_organization_id, 'org_42'), writeFileSync(path.join(factoryDir, 'auth.v2.file'), cipher));
  writeFileSync(path.join(factoryDir, 'auth.v2.key'), key.toString('base64'));
  const fromFile = await readFactoryWorkOsAuth({ home, platform: 'darwin', disableKeyring: true });
  void (assert.equal(fromFile?.access_token, accessToken), assert.equal(fromFile?.active_organization_id, 'org_42'));
  const keychainKey = randomBytes(32);
  const keychainToken = fakeJwt(Math.floor(Date.now() / 1000) + 7200);
  writeFileSync(path.join(factoryDir, 'auth.v2.loginkeychain'), encryptAuthV2({ access_token: keychainToken }, keychainKey));
  const fromKeychain = await readFactoryWorkOsAuth({ home, platform: 'darwin', readKeychainKey: async () => keychainKey.toString('base64') });
  assert.equal(fromKeychain?.access_token, keychainToken);
});
test('buildOfficeMcpServers matches syncOfficeMcpConnection server name and omits oauth', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-mcp-contract-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mcpFile = path.join(dir, 'mcp.json');
  const hookUrl = 'http://127.0.0.1:4601';
  const err = await syncOfficeMcpConnection(mcpFile, hookUrl, true);
  assert.equal(err, undefined);
  const profile = JSON.parse(readFileSync(mcpFile, 'utf8')) as { mcpServers: Record<string, { url: string; type: string }> };
  const daemonServers = buildOfficeMcpServers({ hookUrl, workerHookToken: 'tok-123', workerId: 'w-1', enabled: true });
  void (assert.ok(daemonServers && daemonServers.length === 1), assert.equal(daemonServers[0].name, 'droid-office'));
  assert.ok(profile.mcpServers[daemonServers[0].name], 'daemon MCP server name matches profile mcp.json entry for zero-churn TUI resume');
  void (assert.equal(daemonServers[0].url, profile.mcpServers['droid-office'].url), assert.equal('oauth' in daemonServers[0], false, 'oauth key must be omitted for @factory/droid-sdk'));
  assert.equal(buildOfficeMcpServers({ hookUrl, workerHookToken: 'tok-123', workerId: 'w-1', enabled: false }), undefined);
});
test('concurrent prewarm and hires share one cold daemon startup and can retry a failure', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'local-daemon-start-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  let picks = 0;
  let spawns = 0;
  const daemon = new LocalDaemon({
    dataDir,
    env: () => ({ FACTORY_API_KEY: 'fk-test-key' }),
    agentCmd: '/usr/local/bin/droid',
    resolveDroidPath: (cmd) => cmd,
    pickPort: async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (++picks === 1) throw new Error('no port');
      return 49123;
    },
    spawnDaemon: () => fakeSpawnedProcess(41000 + ++spawns),
    createClient: () => fakeClientDouble().client,
    killPid() {},
  });
  t.after(() => daemon.stop());
  await assert.rejects(daemon.prewarm(), /no port/);
  await Promise.all([daemon.prewarm(), daemon.ensureStarted(), daemon.ensureStarted()]);
  assert.equal(spawns, 1);
  assert.equal(picks, 2);
});
test('LocalDaemon provisions 0-turn sessions with full settings, disabledToolIds, and preserveEmptyDraft closeSession before handoff', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'local-daemon-prov-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const cwd = path.join(dataDir, 'worktree');
  mkdirSync(cwd, { recursive: true });
  const spawned: { droidPath: string; args: string[]; env: Record<string, string> }[] = [];
  const killed: number[] = [];
  const alivePids = new Set<number>();
  const clients: ReturnType<typeof fakeClientDouble>[] = [];
  let nextPid = 41000;
  const emptyHome = path.join(dataDir, 'empty-home');
  mkdirSync(emptyHome, { recursive: true });
  const makeDaemon = (apiKey: string) =>
    new LocalDaemon({
      dataDir,
      home: emptyHome,
      env: () => ({ PATH: '/usr/bin:/bin' }),
      agentCmd: '/usr/local/bin/droid',
      apiKey: () => apiKey,
      resolveDroidPath: (cmd) => cmd,
      pickPort: async () => 49123,
      isPidAlive: (pid) => alivePids.has(pid),
      killPid: (pid) => void (killed.push(pid), alivePids.delete(pid)),
      spawnDaemon: (droidPath, args, env) => {
        spawned.push({ droidPath, args, env });
        const pid = ++nextPid;
        return alivePids.add(pid), fakeSpawnedProcess(pid);
      },
      createClient: (_auth: LocalDaemonAuth) => {
        const d = fakeClientDouble();
        return clients.push(d), d.client;
      },
    });
  const daemon = makeDaemon('fk-test-key');
  const provisioned = await daemon.provisionSession({
    cwd,
    modelId: 'claude-haiku-5-5',
    reasoningEffort: 'medium',
    title: 'Byte',
    workerSystemPrompt: 'You are Byte.',
    mcp: { hookUrl: 'http://127.0.0.1:4699', workerHookToken: 'secret-tok', workerId: 'w-byte', enabled: true },
    denyTask: true,
  });
  void (assert.equal(provisioned.sessionId, 'sid-1'), assert.equal(spawned.length, 1), assert.deepEqual(spawned[0].args, ['daemon', '--port', '49123', '--host', '127.0.0.1']));
  void (assert.equal(spawned[0].env.FACTORY_API_KEY, 'fk-test-key'), assert.equal(existsSync(daemon.stateFile), true));
  const methodOrder = clients[0].calls.map((c) => c.method);
  assert.deepEqual(methodOrder, ['connect', 'authenticate', 'checkFolderTrust', 'trustFolder', 'initializeSession', 'closeSession']);
  const initCall = clients[0].calls.find((c) => c.method === 'initializeSession')?.args as Record<string, unknown>;
  void (assert.equal(initCall.cwd, path.resolve(cwd)), assert.equal(initCall.modelId, 'claude-haiku-5-5'), assert.equal(initCall.reasoningEffort, 'medium'), assert.equal(initCall.title, 'Byte'));
  void (assert.equal(initCall.interactionMode, DroidInteractionMode.Auto), assert.equal(initCall.autonomyLevel, AutonomyLevel.High), assert.equal(initCall.skipPermissionsUnsafe, true));
  void (assert.deepEqual(initCall.disabledToolIds, ['Task']), assert.deepEqual(initCall.systemPrompt, { type: 'preset', preset: 'droid', append: 'You are Byte.' }));
  assert.equal(initCall.mcpServers, undefined, '0-turn provisionSession skips throwaway MCP handshake because closeSession discards in-memory MCP before droid resume');
  const closeCall = clients[0].calls.find((c) => c.method === 'closeSession')?.args as Record<string, unknown>;
  assert.deepEqual(closeCall, { sessionId: 'sid-1', preserveEmptyDraft: true });
  const nestedWorktree = path.join(cwd, '.droid-office', 'worktrees', 'w-2');
  mkdirSync(nestedWorktree, { recursive: true });
  await daemon.provisionSession({ cwd: nestedWorktree, denyTask: false, mcp: { hookUrl: 'http://127.0.0.1:4699', workerHookToken: 'secret-tok', workerId: 'w-2', enabled: false } });
  const secondInit = clients[0].calls.filter((c) => c.method === 'initializeSession')[1].args as Record<string, unknown>;
  void (assert.equal(secondInit.disabledToolIds, undefined), assert.equal(secondInit.mcpServers, undefined));
  assert.equal(clients[0].calls.filter((c) => c.method === 'checkFolderTrust').length, 1, 'ancestor folder trust skips child worktree checkFolderTrust RPCs');
  assert.equal(clients[0].calls.filter((c) => c.method === 'trustFolder').length, 1, 'folder trust is cached');
  await daemon.initializeSession({ cwd: nestedWorktree, mcp: { hookUrl: 'http://127.0.0.1:4699', workerHookToken: 'secret-tok', workerId: 'w-direct', enabled: true } });
  const directInit = clients[0].calls.filter((c) => c.method === 'initializeSession')[2].args as Record<string, unknown>;
  assert.deepEqual(directInit.mcpServers, [
    {
      type: 'http',
      name: 'droid-office',
      url: 'http://127.0.0.1:4699/office/mcp',
      headers: [
        { name: 'Authorization', value: 'Bearer secret-tok' },
        { name: 'x-droid-office-worker-id', value: 'w-direct' },
        { name: 'x-droid-office-url', value: 'http://127.0.0.1:4699' },
      ],
    },
  ]);
  void (daemon.disconnect(), assert.equal(alivePids.has(41001), true));
  const reattached = makeDaemon('fk-test-key');
  void (await reattached.ensureStarted(), assert.equal(spawned.length, 1, 'reattached to existing persisted daemon'), reattached.stop(), assert.deepEqual(killed, [41001]));
  assert.equal(existsSync(daemon.stateFile), false);
});
test('WorkerManager routes fresh local hires and subagents through sessionProvisioner -> droid resume, keeps shell/resume untouched, and handles abort/error', async (t) => {
  const f = fakeAgentFixture(t);
  const workers = new WorkerManager(f.root, f.dataDir, f.script, [], { url: 'http://127.0.0.1:4777', token: '' }, { update() {}, remove() {}, data() {}, screen() {}, toast() {} }, undefined, undefined, undefined, true);
  t.after(() => workers.shutdown());
  const calls: { opts: LocalInitializeSessionOptions }[] = [];
  let seq = 0;
  let holdPending: ((sid: string) => void) | undefined;
  let holdNext = false;
  let failNext: Error | undefined;
  const provisioner: SessionProvisioner = {
    async provisionSession(opts) {
      calls.push({ opts });
      if (failNext) {
        const err = failNext;
        failNext = undefined;
        throw err;
      }
      if (holdNext) {
        holdNext = false;
        const sid = await new Promise<string>((resolve) => void (holdPending = resolve));
        return { sessionId: sid, settings: {}, session: {} };
      }
      return { sessionId: `sdk-sid-${++seq}`, settings: {}, session: {} };
    },
  };
  workers.sessionProvisioner = provisioner;
  const rootWorker = workers.spawn('desk-1', 'owner', 'Build feature', false, 'agent', 'claude-haiku-5-5', 'medium');
  assert.notEqual(typeof rootWorker, 'string');
  if (typeof rootWorker === 'string') return;
  const afterRoot = await waitFor(f.launches, (l) => l.length === 1);
  void (assert.equal(calls.length, 1), assert.equal(calls[0].opts.mcp, undefined, '0-turn provisioning omits throwaway daemon MCP config'), assert.equal(calls[0].opts.modelId, 'claude-haiku-5-5'));
  void (assert.equal(calls[0].opts.reasoningEffort, 'medium'), assert.equal(calls[0].opts.denyTask, true), assert.equal(calls[0].opts.workerSystemPrompt, undefined));
  void (assert.equal(workers.get(rootWorker.id)?.sessionId, 'sdk-sid-1'), assert.equal(afterRoot[0].args[0], 'resume'), assert.equal(afterRoot[0].args[1], 'sdk-sid-1'), assert.equal(afterRoot[0].args[2], '--settings'));
  assert.equal(afterRoot[0].args.includes('--append-system-prompt-file'), false, 'systemPrompt is already baked into session state');
  void (assert.equal(afterRoot[0].args.includes('--auto'), false, 'autonomy is already baked into session state'), assert.ok(afterRoot[0].hookToken, 'resumed TUI receives its worker hook token'));
  const sub = workers.spawn('desk-2', 'lead', 'Subtask brief', false, 'agent', 'claude-haiku-5-5', undefined, [], rootWorker.id);
  assert.notEqual(typeof sub, 'string');
  if (typeof sub === 'string') return;
  const afterSub = await waitFor(f.launches, (l) => l.length === 2);
  void (assert.equal(calls.length, 2), assert.equal(calls[1].opts.denyTask, true), assert.match(calls[1].opts.workerSystemPrompt ?? '', /team_report/), assert.equal(afterSub[1].args[0], 'resume'));
  assert.equal(afterSub[1].args[1], 'sdk-sid-2');
  const shellWorker = workers.spawn('desk-3', 'owner', undefined, false, 'shell');
  void (assert.notEqual(typeof shellWorker, 'string'), assert.equal(calls.length, 2, 'shell hires never touch LocalDaemon'), (failNext = new Error('daemon unavailable')));
  const failed = workers.spawn('desk-4', 'owner', 'Will fail');
  assert.notEqual(typeof failed, 'string');
  if (typeof failed === 'string') return;
  void (await waitFor(
    () => workers.get(failed.id)?.status,
    (status) => status === 'exited',
  ),
  assert.equal(workers.get(failed.id)?.status, 'exited'));
  void (assert.equal(f.launches().length, 2, 'failed provisioning spawns no PTY'), (holdNext = true));
  const aborted = workers.spawn('desk-5', 'owner', 'Aborted mid-provision');
  assert.notEqual(typeof aborted, 'string');
  if (typeof aborted === 'string') return;
  void (await waitFor(
    () => calls.length,
    (n) => n === 4,
  ),
  await workers.kill(aborted.id),
  holdPending?.('sdk-sid-aborted'),
  await new Promise((r) => setTimeout(r, 100)));
  assert.equal(f.launches().length, 2, 'killed worker does not spawn a PTY after provisioning resolves');
});
test('LocalDaemon resolves inherited FACTORY_API_KEY from env when no stored key or WorkOS file exists', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'local-daemon-env-key-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const home = path.join(root, 'empty-home');
  const cwd = path.join(root, 'worktree');
  void (mkdirSync(dataDir, { recursive: true }), mkdirSync(home, { recursive: true }), mkdirSync(cwd, { recursive: true }));
  const spawned: { env: Record<string, string> }[] = [];
  const clients: ReturnType<typeof fakeClientDouble>[] = [];
  const alivePids = new Set<number>();
  let pidSeq = 42000;
  const daemon = new LocalDaemon({
    dataDir,
    home,
    agentCmd: '/usr/local/bin/droid',
    resolveDroidPath: (cmd) => cmd,
    env: () => ({ PATH: '/usr/bin:/bin', FACTORY_API_KEY: '  fk-env-only-secret  ' }),
    pickPort: async () => 49222,
    isPidAlive: (pid) => alivePids.has(pid),
    killPid: (pid) => void alivePids.delete(pid),
    spawnDaemon: (_droidPath, _args, env) => {
      spawned.push({ env });
      const pid = ++pidSeq;
      return alivePids.add(pid), fakeSpawnedProcess(pid);
    },
    createClient: () => {
      const d = fakeClientDouble();
      return clients.push(d), d.client;
    },
  });
  t.after(() => daemon.stop());
  const auth = await daemon.resolveAuth();
  assert.equal(auth.kind, 'api-key');
  if (auth.kind === 'api-key') void (assert.equal(auth.apiKey, 'fk-env-only-secret'), assert.equal(auth.token, 'fk-env-only-secret'));
  const provisioned = await daemon.provisionSession({ cwd });
  void (assert.equal(provisioned.sessionId, 'sid-1'), assert.equal(spawned.length, 1), assert.equal(spawned[0].env.FACTORY_API_KEY, 'fk-env-only-secret'));
  const initCall = clients[0].calls.find((c) => c.method === 'initializeSession')?.args as Record<string, unknown>;
  assert.equal(initCall.token, 'fk-env-only-secret');
});
test('LocalDaemon matches executable + --port before signaling persisted PIDs and forgets exited children', async (t) => {
  assert.equal(matchesDaemonCommand('/usr/local/bin/droid daemon --port 49123 --host 127.0.0.1', '/usr/local/bin/droid', 49123), true);
  assert.equal(matchesDaemonCommand('/Applications/My App/droid daemon --port 49123 --host 127.0.0.1', '/Applications/My App/droid', 49123), true);
  assert.equal(matchesDaemonCommand('/usr/bin/python3 watch.py --droid daemon --port 49123', '/usr/local/bin/droid', 49123), false, 'unrelated process mentioning droid and daemon is rejected');
  assert.equal(matchesDaemonCommand('/usr/local/bin/droid daemon --port 37643 --host 127.0.0.1', '/usr/local/bin/droid', 49123), false, 'daemon on another port is rejected');
  assert.equal(matchesDaemonCommand('/usr/local/bin/droid resume sid-1 --port 49123', '/usr/local/bin/droid', 49123), false, 'non-daemon subcommand is rejected');
  assert.equal(matchesDaemonCommand('/usr/local/bin/droid-other daemon --port 49123', '/usr/local/bin/droid', 49123), false, 'prefix-spoofed executable is rejected');
  const dataDir = mkdtempSync(path.join(tmpdir(), 'local-daemon-stale-pid-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const emptyHome = path.join(dataDir, 'empty-home');
  mkdirSync(emptyHome, { recursive: true });
  const stateFile = path.join(dataDir, 'droid-daemon.json');
  const killed: number[] = [];
  const alivePids = new Set<number>([55555, 55556]);
  const fakePs = new Map<number, string>([
    [55555, '/usr/bin/python3 helper.py --droid daemon --port 49999'],
    [55556, '/usr/local/bin/droid daemon --port 37643 --host 127.0.0.1'],
  ]);
  const spawnedChildren: ReturnType<typeof fakeSpawnedProcess>[] = [];
  const clientDoubles: ReturnType<typeof fakeClientDouble>[] = [];
  let nextPid = 43000;
  const makeDaemon = () =>
    new LocalDaemon({
      dataDir,
      home: emptyHome,
      env: () => ({ PATH: '/usr/bin:/bin' }),
      agentCmd: '/usr/local/bin/droid',
      apiKey: () => 'fk-test-key',
      resolveDroidPath: (cmd) => cmd,
      pickPort: async () => 49333,
      isPidAlive: (pid) => alivePids.has(pid),
      verifyDaemonPid: (info) => matchesDaemonCommand(fakePs.get(info.pid) ?? '', info.droidPath, info.port),
      killPid: (pid) => void (killed.push(pid), alivePids.delete(pid)),
      spawnDaemon: () => {
        const pid = ++nextPid;
        alivePids.add(pid);
        const child = fakeSpawnedProcess(pid);
        return spawnedChildren.push(child), child;
      },
      createClient: () => {
        const d = fakeClientDouble();
        return clientDoubles.push(d), d.client;
      },
    });
  writeFileSync(stateFile, JSON.stringify({ pid: 55555, port: 49999, droidPath: '/usr/local/bin/droid', authFingerprint: 'stale', startedAt: Date.now() }));
  const first = makeDaemon();
  void (first.stop(), assert.deepEqual(killed, [], 'unrelated process with droid/daemon in args must not be signaled on stop()'), assert.equal(existsSync(stateFile), false, 'stale droid-daemon.json is cleaned up'));
  writeFileSync(stateFile, JSON.stringify({ pid: 55556, port: 49998, droidPath: '/usr/local/bin/droid', authFingerprint: 'mismatch', startedAt: Date.now() }));
  const second = makeDaemon();
  void (await second.ensureStarted(), assert.deepEqual(killed, [], 'mismatched-port daemon must not be signaled when replacing daemon'), assert.equal(alivePids.has(55556), true), second.stop());
  assert.deepEqual(killed, [43001], 'live PID spawned by this LocalDaemon is tracked and signaled on stop()');
  const third = makeDaemon();
  await third.ensureStarted();
  const child = spawnedChildren.at(-1)!;
  const exitedPid = child.pid!;
  void (assert.equal(exitedPid, 43002), child.emitExit(0, null), clientDoubles.at(-1)!.drop(), alivePids.add(exitedPid), fakePs.set(exitedPid, '/usr/bin/sleep 60'), third.stop());
  assert.deepEqual(killed, [43001], 'exited child PID is cleared from verifiedPids and not signaled after recycling');
});
test('LocalDaemon aligns credential precedence with local CLI and hands off saved Office API key to resumed TUI', async (t) => {
  const f = fakeAgentFixture(t);
  const home = mkdtempSync(path.join(tmpdir(), 'local-daemon-precedence-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const factoryDir = path.join(home, '.factory');
  mkdirSync(factoryDir, { recursive: true });
  const prevAmbient = process.env.FACTORY_API_KEY;
  void (delete process.env.FACTORY_API_KEY,
  t.after(() => {
    if (prevAmbient === undefined) delete process.env.FACTORY_API_KEY;
    else process.env.FACTORY_API_KEY = prevAmbient;
  }));
  const workosKey = randomBytes(32);
  const workosJwt = fakeJwt(Math.floor(Date.now() / 1000) + 3600);
  writeFileSync(path.join(factoryDir, 'auth.v2.file'), encryptAuthV2({ access_token: workosJwt, active_organization_id: 'org_cli' }, workosKey));
  writeFileSync(path.join(factoryDir, 'auth.v2.key'), workosKey.toString('base64'));
  let ambientEnv: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', FACTORY_DISABLE_KEYRING: '1', FACTORY_API_KEY: 'fk-ambient-env' };
  let savedOfficeKey: string | undefined = 'fk-office-saved';
  const spawnedEnvs: Record<string, string>[] = [];
  const alivePids = new Set<number>();
  let pidSeq = 44000;
  const makeDaemon = (daemonHome: string) =>
    new LocalDaemon({
      dataDir: path.join(daemonHome, 'daemon-data'),
      home: daemonHome,
      platform: 'darwin',
      agentCmd: '/usr/local/bin/droid',
      apiKey: () => savedOfficeKey,
      env: () => ambientEnv,
      resolveDroidPath: (cmd) => cmd,
      pickPort: async () => 49444,
      isPidAlive: (pid) => alivePids.has(pid),
      killPid: (pid) => alivePids.delete(pid),
      spawnDaemon: (_droidPath, _args, env) => {
        spawnedEnvs.push({ ...env });
        const pid = ++pidSeq;
        return alivePids.add(pid), fakeSpawnedProcess(pid);
      },
      createClient: () => fakeClientDouble().client,
    });
  const envDaemon = makeDaemon(home);
  t.after(() => envDaemon.stop());
  const envAuth = await envDaemon.resolveAuth();
  assert.equal(envAuth.kind, 'api-key');
  if (envAuth.kind === 'api-key') void (assert.equal(envAuth.apiKey, 'fk-ambient-env'), assert.equal(envAuth.source, 'env'));
  const envProv = await envDaemon.provisionSession({ cwd: f.root });
  void (assert.equal(envProv.env, undefined, 'ambient FACTORY_API_KEY is already in child env'), (ambientEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin', FACTORY_DISABLE_KEYRING: '1' }));
  const workosDaemon = makeDaemon(home);
  t.after(() => workosDaemon.stop());
  const workosAuth = await workosDaemon.resolveAuth();
  void (assert.equal(workosAuth.kind, 'workos'), assert.equal(workosAuth.token, workosJwt));
  const workers = new WorkerManager(f.root, f.dataDir, f.script, [], { url: 'http://127.0.0.1:4780', token: '' }, { update() {}, remove() {}, data() {}, screen() {}, toast() {} }, undefined, undefined, undefined, true);
  void (t.after(() => workers.shutdown()), (workers.sessionProvisioner = workosDaemon));
  const workosWorker = workers.spawn('desk-1', 'owner', 'WorkOS hire');
  assert.notEqual(typeof workosWorker, 'string');
  const afterWorkos = await waitFor(f.launches, (l) => l.length === 1);
  assert.equal(spawnedEnvs.at(-1)?.FACTORY_API_KEY, undefined, 'WorkOS daemon strips FACTORY_API_KEY');
  assert.equal(afterWorkos[0].factoryApiKey, undefined, 'WorkOS-provisioned TUI launches without saved Office key');
  const emptyHome = mkdtempSync(path.join(tmpdir(), 'local-daemon-office-only-'));
  t.after(() => rmSync(emptyHome, { recursive: true, force: true }));
  const officeDaemon = makeDaemon(emptyHome);
  t.after(() => officeDaemon.stop());
  const officeAuth = await officeDaemon.resolveAuth();
  assert.equal(officeAuth.kind, 'api-key');
  if (officeAuth.kind === 'api-key') void (assert.equal(officeAuth.apiKey, 'fk-office-saved'), assert.equal(officeAuth.source, 'office'));
  workers.sessionProvisioner = officeDaemon;
  const officeWorker = workers.spawn('desk-2', 'owner', 'Office-key-only hire');
  assert.notEqual(typeof officeWorker, 'string');
  const afterOffice = await waitFor(f.launches, (l) => l.length === 2);
  void (assert.equal(spawnedEnvs.at(-1)?.FACTORY_API_KEY, 'fk-office-saved', 'saved-key fallback daemon receives FACTORY_API_KEY'), assert.equal(afterOffice[1].args[0], 'resume'));
  void (assert.equal(afterOffice[1].factoryApiKey, 'fk-office-saved', 'resumed TUI receives FACTORY_API_KEY from provisioned handoff env'), (savedOfficeKey = undefined));
});
test('WorkerManager.halt cancels in-flight provisioning and fences stale completions across off->on races', async (t) => {
  const f = fakeAgentFixture(t);
  const workers = new WorkerManager(f.root, f.dataDir, f.script, [], { url: 'http://127.0.0.1:4778', token: '' }, { update() {}, remove() {}, data() {}, screen() {}, toast() {} }, undefined, undefined, undefined, true);
  t.after(() => workers.shutdown());
  const resolvers: ((sid: string) => void)[] = [];
  workers.sessionProvisioner = {
    async provisionSession() {
      const sid = await new Promise<string>((resolve) => void resolvers.push(resolve));
      return { sessionId: sid, settings: {}, session: {} };
    },
  };
  const worker = workers.spawn('desk-1', 'owner', 'Task 1');
  assert.notEqual(typeof worker, 'string');
  if (typeof worker === 'string') return;
  void (await waitFor(
    () => resolvers.length,
    (n) => n === 1,
  ),
  assert.equal(workers.halt(worker.id), true),
  assert.equal(workers.get(worker.id)?.status, 'exited'));
  void (assert.equal(workers.resume(worker.id, 'Task 2'), undefined),
  await waitFor(
    () => resolvers.length,
    (n) => n === 2,
  ),
  assert.equal(workers.get(worker.id)?.status, 'starting'),
  resolvers[0]('sdk-sid-stale'));
  void (await new Promise((r) => setTimeout(r, 80)), assert.equal(f.launches().length, 0, 'stale provisioning completion must not spawn a PTY'));
  void (assert.equal(workers.get(worker.id)?.sessionId, undefined, 'stale provisioning completion must not set sessionId'), resolvers[1]('sdk-sid-live'));
  const launched = await waitFor(f.launches, (l) => l.length === 1);
  void (assert.equal(workers.get(worker.id)?.sessionId, 'sdk-sid-live'), assert.equal(launched[0].args[0], 'resume'), assert.equal(launched[0].args[1], 'sdk-sid-live'));
  const second = workers.spawn('desk-2', 'owner', 'Task 3');
  assert.notEqual(typeof second, 'string');
  if (typeof second === 'string') return;
  void (await waitFor(
    () => resolvers.length,
    (n) => n === 3,
  ),
  assert.equal(workers.halt(second.id), true),
  assert.equal(workers.get(second.id)?.status, 'exited'),
  resolvers[2]('sdk-sid-halted'));
  void (await new Promise((r) => setTimeout(r, 80)), assert.equal(f.launches().length, 1, 'halted worker never spawns a PTY'), assert.equal(workers.get(second.id)?.status, 'exited'));
});
test('WorkerManager preserves worktree setupPlan after provisioning failure so resume() still runs setup', async (t) => {
  const f = fakeAgentFixture(t);
  const git = (args: string[]) => execFileSync('git', args, { cwd: f.root, encoding: 'utf8', stdio: 'pipe' });
  void (git(['init', '-b', 'main']), git(['config', 'user.email', 'test@example.com']), git(['config', 'user.name', 'Test User']));
  void (writeFileSync(path.join(f.root, '.droid-office.json'), JSON.stringify({ worktree: { setup: 'echo setup-ok > setup-ran.txt' } })), git(['add', '.droid-office.json']), git(['commit', '-m', 'init']));
  const workers = new WorkerManager(f.root, f.dataDir, f.script, [], { url: 'http://127.0.0.1:4779', token: '' }, { update() {}, remove() {}, data() {}, screen() {}, toast() {} });
  t.after(() => workers.shutdown());
  let failFirst = true;
  workers.sessionProvisioner = {
    async provisionSession() {
      if (failFirst) {
        failFirst = false;
        throw new Error('transient daemon error');
      }
      return { sessionId: 'sdk-sid-retry', settings: {}, session: {} };
    },
  };
  const w = workers.spawn('desk-1', 'owner', 'Worktree task', true, 'agent');
  assert.notEqual(typeof w, 'string');
  if (typeof w === 'string') return;
  assert.ok(w.worktree, 'worktree created for fresh hire');
  const worktreeDir = path.join(f.root, w.worktree.path);
  const marker = path.join(worktreeDir, 'setup-ran.txt');
  void (await waitFor(
    () => workers.get(w.id)?.status,
    (status) => status === 'exited',
  ),
  assert.equal(f.launches().length, 0),
  assert.equal(existsSync(marker), false, 'setup did not run during failed provisioning'));
  assert.equal(workers.resume(w.id), undefined);
  const launched = await waitFor(f.launches, (l) => l.length === 1);
  void (assert.equal(launched[0].args[0], 'resume'), assert.equal(launched[0].args[1], 'sdk-sid-retry'));
  assert.equal(
    await waitFor(
      () => existsSync(marker),
      (ok) => ok,
    ),
    true,
    'worktree setup command ran on resume() retry after failed provisioning',
  );
  assert.equal(readFileSync(marker, 'utf8').trim(), 'setup-ok');
});
