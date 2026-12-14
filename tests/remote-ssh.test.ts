import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { dropOnSshWorker, prepareSshLaunch, REMOTE_STAGE_SCRIPT, validateStaged, type SshLaunchRequest } from '../src/server/worker-runtime/remote-ssh.js';
import { sshSendHomeCopy, sshWhere } from '../src/shared/factory-cloud.js';
import { SSH_REMOTE_DIR } from '../src/server/worker-runtime/hook-transport.js';
import { buildSshDroidSettings } from '../src/server/worker-runtime/launch-settings.js';
import { newWorker, type Worker } from '../src/server/worker-runtime/state.js';
import { WorkerStateStore } from '../src/server/worker-runtime/persistence.js';
import type { WorkerInfo } from '../src/shared/protocol.js';
import { cloudSpawn } from '../src/client/ui/factory-cloud.js';
const request = (): SshLaunchRequest => ({
  target: { computerId: 'computer-1', computerName: 'orb', provider: 'e2b', cwd: "/srv/owner's project", remoteUser: 'factory-user' },
  workerId: 'abcdef123456',
  hookUrl: 'http://127.0.0.1:45678',
  hookToken: 'hook-token',
  agentCmd: 'droid',
  agentPath: '/usr/local/bin/droid',
  args: ['--auto', 'high', '--resume', 'session 1'],
  settings: '{"hooks":{}}',
  apiKey: 'fk-secret',
  systemPrompt: 'Work in the remote checkout.',
});
test('SSH terminal drops keep the exact bytes and return only the path of the private remote file', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'office-remote-drop-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agentPath = path.join(home, 'droid');
  const launch = request();
  void ((launch.agentPath = agentPath), (launch.target.remoteUser = userInfo().username));
  const cli = `#!/bin/sh
[ "$#" = 5 ] && [ "$1 $2 $3 $4" = 'computer ssh orb --' ] || exit 2
export HOME="\${0%/*}"
`;
  writeFileSync(agentPath, `${cli}exec /bin/sh -c "$5"\n`, { mode: 0o700 });
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0, 0x80]);
  const file = await dropOnSshWorker(launch, '../../capturé (final)', 'image/png', bytes);
  const dir = path.join(home, '.droid-office', 'workers', launch.workerId, 'drops');
  void (assert.equal(path.dirname(file), dir), assert.match(path.basename(file), /^[a-f0-9]{8}-capture-final\.png$/), assert.deepEqual(readFileSync(file), bytes), assert.equal(statSync(dir).mode & 0o777, 0o700));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  await assert.rejects(dropOnSshWorker({ ...launch, target: { ...launch.target, remoteUser: `${userInfo().username}-old` } }, 'notes.txt', 'text/plain', bytes), /SSH login no longer matches/);
  void (writeFileSync(agentPath, `${cli}exec /bin/sh -c "$5" </dev/null\n`), await assert.rejects(dropOnSshWorker(launch, 'notes.txt', 'text/plain', bytes), /Incomplete terminal drop/));
  void (writeFileSync(agentPath, `${cli}cat >/dev/null\nprintf '%s\\n' '"/tmp/not-the-uploaded-file"'\n`), await assert.rejects(dropOnSshWorker(launch, 'notes.txt', 'text/plain', bytes), /invalid file path/));
});
test('SSH launch uses Factory proxy, a private reverse tunnel, remote settings, cwd and resume', async () => {
  let stagedPort = 0;
  const launch = await prepareSshLaunch(request(), async (_request, port) => ((stagedPort = port), { dir: '/home/factory-user/.droid-office/workers/abcdef123456', user: 'factory-user', droid: '/usr/local/bin/droid' }));
  void (assert.equal(launch.file, 'ssh'), assert.ok(launch.args.includes('-tt')), assert.ok(launch.args.includes('ExitOnForwardFailure=yes')), assert.ok(launch.args.includes('IdentitiesOnly=yes')));
  void (assert.ok(launch.args.includes(path.join(homedir(), '.factory', '.ssh', 'id_ed25519'))), assert.ok(launch.args.includes(`UserKnownHostsFile=${path.join(homedir(), '.factory', '.ssh', 'known_hosts')}`)));
  const proxy = launch.args.find((arg) => arg.startsWith('ProxyCommand='));
  void (assert.match(proxy!, /computer ssh 'orb' --proxy --port 22$/), assert.ok(launch.args.includes('HostKeyAlias=factory-orb')));
  const forward = launch.args[launch.args.indexOf('-R') + 1];
  void (assert.equal(forward, `127.0.0.1:${stagedPort}:127.0.0.1:45678`), assert.equal(launch.args.at(-3), '--'), assert.equal(launch.args.at(-2), 'factory-user@localhost'));
  const command = launch.args.at(-1)!;
  assert.ok(command.startsWith("cd '/srv/owner'\\''s project' && . "));
  assert.ok(command.includes(". '/home/factory-user/.droid-office/workers/abcdef123456/auth.sh' && rm -f '/home/factory-user/.droid-office/workers/abcdef123456/auth.sh' && exec env"));
  void (assert.ok(!command.includes('fk-secret'), 'the Factory key never appears in local SSH arguments'), assert.match(command, /'DROID_OFFICE_WORKER_ID=abcdef123456'/));
  assert.match(command, new RegExp(`'DROID_OFFICE_HOOK_URL=http://127\\.0\\.0\\.1:${stagedPort}'`));
  assert.match(command, /'--settings' '\/home\/factory-user\/\.droid-office\/workers\/abcdef123456\/settings\.json'/);
  void (assert.match(command, /'--append-system-prompt-file' '\/home\/factory-user\/\.droid-office\/workers\/abcdef123456\/system\.md'/), assert.match(command, /'--resume' 'session 1'/));
  assert.ok(!command.includes(homedir()), 'no office-machine path leaks into the remote command');
});
function stagePayload(connectionUrl = 'http://127.0.0.1:23456/office/mcp') {
  const marker = SSH_REMOTE_DIR;
  return {
    workerId: 'abcdef123456',
    settings: JSON.stringify(
      buildSshDroidSettings({ showTokenUsageIndicator: true, hooks: { showHookOutput: false, SessionStart: [{ hooks: [{ command: '/Users/owner/local.sh' }] }] } }, { SessionStart: [{ hooks: [{ command: `node ${marker}/hook.cjs` }] }] }),
    ),
    systemPrompt: 'Remote system prompt',
    hook: '// office hook',
    hookVersion: 2,
    apiKey: "fk-test'quoted",
    connection: {
      type: 'http',
      url: connectionUrl,
      oauth: false,
      headers: { Authorization: 'Bearer $' + '{DROID_OFFICE_HOOK_TOKEN}', 'x-droid-office-worker-id': '$' + '{DROID_OFFICE_WORKER_ID}', 'x-droid-office-url': 'http://127.0.0.1:45678' },
    },
  };
}
const stage = (home: string, payload: unknown) => spawnSync(process.execPath, ['-e', REMOTE_STAGE_SCRIPT], { input: JSON.stringify(payload), encoding: 'utf8', env: { ...process.env, HOME: home } });
test('remote staging replaces its directory marker and merges only the office MCP entry', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'office-remote-stage-'));
  void (t.after(() => rmSync(home, { recursive: true, force: true })), mkdirSync(path.join(home, '.factory'), { recursive: true }));
  writeFileSync(path.join(home, '.factory', 'mcp.json'), JSON.stringify({ other: true, mcpServers: { github: { type: 'http', url: 'https://github.example' } } }));
  const first = stage(home, stagePayload());
  assert.equal(first.status, 0, first.stderr);
  const result = JSON.parse(first.stdout.trim()) as { dir: string; user: string; droid: string };
  const dir = path.join(home, '.droid-office', 'workers', 'abcdef123456');
  void (assert.equal(result.dir, dir), assert.ok(result.user), assert.ok(result.droid));
  const settings = readFileSync(path.join(dir, 'settings.json'), 'utf8');
  void (assert.ok(settings.includes(`${dir}/hook.cjs`)), assert.ok(!settings.includes(SSH_REMOTE_DIR)));
  const parsedSettings = JSON.parse(settings);
  void (assert.equal(parsedSettings.showTokenUsageIndicator, true), assert.equal(parsedSettings.hooks.showHookOutput, false), assert.equal(parsedSettings.sessionDefaultSettings.autonomyLevel, 'high'));
  void (assert.equal(parsedSettings.hasSeenMissionOnboarding, true), assert.equal(readFileSync(path.join(dir, 'hook.cjs'), 'utf8'), '// office hook'));
  void (assert.equal(readFileSync(path.join(dir, 'system.md'), 'utf8'), 'Remote system prompt'), assert.equal(readFileSync(path.join(dir, 'auth.sh'), 'utf8'), "export FACTORY_API_KEY='fk-test'\\''quoted'\n"));
  assert.equal(statSync(path.join(dir, 'auth.sh')).mode & 0o777, 0o600);
  const profile = JSON.parse(readFileSync(path.join(home, '.factory', 'mcp.json'), 'utf8'));
  void (assert.equal(profile.other, true), assert.equal(profile.mcpServers.github.url, 'https://github.example'), assert.equal(profile.mcpServers['droid-office'].url, 'http://127.0.0.1:23456/office/mcp'));
  assert.equal(profile.mcpServers['droid-office'].headers.Authorization, 'Bearer $' + '{DROID_OFFICE_HOOK_TOKEN}');
  const resumed = stage(home, stagePayload('http://127.0.0.1:34567/office/mcp'));
  void (assert.equal(resumed.status, 0, resumed.stderr), assert.equal(JSON.parse(readFileSync(path.join(home, '.factory', 'mcp.json'), 'utf8')).mcpServers['droid-office'].url, 'http://127.0.0.1:34567/office/mcp'));
});
test('remote staging honors Office MCP off and removes only its own old entry', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'office-remote-stage-off-'));
  void (t.after(() => rmSync(home, { recursive: true, force: true })), assert.equal(stage(home, stagePayload()).status, 0));
  const off = stagePayload();
  void (delete (off as Partial<ReturnType<typeof stagePayload>>).connection, delete (off as Partial<ReturnType<typeof stagePayload>>).apiKey);
  const disabled = stage(home, off);
  void (assert.equal(disabled.status, 0, disabled.stderr), assert.equal(existsSync(path.join(home, '.droid-office', 'workers', 'abcdef123456', 'auth.sh')), false));
  assert.equal(JSON.parse(readFileSync(path.join(home, '.factory', 'mcp.json'), 'utf8')).mcpServers['droid-office'], undefined);
  const foreignHome = mkdtempSync(path.join(tmpdir(), 'office-remote-stage-off-foreign-'));
  void (t.after(() => rmSync(foreignHome, { recursive: true, force: true })), mkdirSync(path.join(foreignHome, '.factory'), { recursive: true }));
  const file = path.join(foreignHome, '.factory', 'mcp.json');
  const foreign = { mcpServers: { 'droid-office': { type: 'http', url: 'https://owner-managed.example' } } };
  writeFileSync(file, JSON.stringify(foreign));
  const skipped = stage(foreignHome, off);
  void (assert.equal(skipped.status, 0, skipped.stderr), assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), foreign));
});
test('remote staging refuses a foreign droid-office MCP entry without replacing it', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'office-remote-foreign-'));
  void (t.after(() => rmSync(home, { recursive: true, force: true })), mkdirSync(path.join(home, '.factory'), { recursive: true }));
  const file = path.join(home, '.factory', 'mcp.json');
  const foreign = { mcpServers: { 'droid-office': { type: 'http', url: 'https://owner-managed.example' } } };
  writeFileSync(file, JSON.stringify(foreign));
  const result = stage(home, stagePayload());
  void (assert.notEqual(result.status, 0), assert.match(result.stderr, /entry the office does not own/), assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), foreign));
});
test('the hire payload keeps Factory sessions and SSH workers on their own protocol paths', () => {
  const base = { computerId: 'computer-1', computerName: 'orb', cwd: '~/project' };
  const session = cloudSpawn('auto', 'fix it', { model: 'claude-haiku-5-5', effort: 'low', images: [], cloud: { ...base, mode: 'session' } });
  void (assert.deepEqual(session.cloud, { computerId: 'computer-1', cwd: '~/project' }), assert.equal('ssh' in session, false), assert.equal(session.kind, undefined));
  const ssh = cloudSpawn('desk-1', 'fix it', { model: 'claude-haiku-5-5', effort: 'low', images: ['0123456789abcdef'], cloud: { ...base, mode: 'ssh' } });
  void (assert.deepEqual(ssh.ssh, { computerId: 'computer-1', cwd: '~/project' }), assert.equal('cloud' in ssh, false), assert.equal(ssh.worktree, undefined), assert.equal('images' in ssh, false));
});
test('validateStaged rejects option-like SSH users and control characters in remote paths', () => {
  assert.deepEqual(validateStaged({ dir: '/home/u/.droid-office/workers/abcdef123456', user: 'factory-user', droid: '/usr/local/bin/droid' }), {
    dir: '/home/u/.droid-office/workers/abcdef123456',
    user: 'factory-user',
    droid: '/usr/local/bin/droid',
  });
  void (assert.throws(() => validateStaged({ dir: '/tmp/a', user: '-oProxyCommand=evil', droid: 'droid' })), assert.throws(() => validateStaged({ dir: '/tmp/a', user: 'bad user', droid: 'droid' })));
  void (assert.throws(() => validateStaged({ dir: '/tmp/a\nb', user: 'factory-user', droid: 'droid' })), assert.throws(() => validateStaged({ dir: '/tmp/a', user: 'factory-user', droid: 'droid\nrm -rf /' })));
  void (assert.equal(sshWhere({ computerName: 'web-1', environmentName: 'web' }), 'web'), assert.equal(sshWhere({ computerName: 'orb' }), 'orb'));
  assert.match(sshSendHomeCopy('Byte', { computerName: 'orb' }), /remote Droid CLI on orb/);
  assert.match(sshSendHomeCopy('Byte', { computerName: 'web-1', environmentName: 'web', instance: true }), /web \(web-1\) is deleted/);
});
test('worker persistence restores SSH metadata and its hosted PTY claim', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-remote-state-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const context = { deskless: false, cols: 136, rows: 39, color: '#fff', buildingKnown: () => false, heldDesk: () => false };
  const store = new WorkerStateStore(dir, context);
  const info: WorkerInfo = {
    id: 'abcdef123456',
    kind: 'agent',
    name: 'Pixel',
    deskId: 'desk-1',
    color: '#fff',
    status: 'working',
    acked: true,
    createdBy: 'test',
    createdAt: 1,
    sessionId: 'remote-session',
    cols: 136,
    rows: 39,
    open: false,
    ssh: { computerId: 'computer-1', computerName: 'orb', provider: 'e2b', cwd: '/srv/project', remoteUser: 'factory-user', environmentId: 'env-1', environmentName: 'Project', instance: true },
  };
  const worker = newWorker(info, 'saved-hook-token');
  void ((worker.pty = { id: 'pty-remote' } as Worker['pty']), store.save([worker], { closing: false, stopping: false, onShutdown: false }));
  const restored = new Map<string, Worker>();
  new WorkerStateStore(dir, context).restore(restored);
  const saved = restored.get(info.id)!;
  void (assert.deepEqual(saved.info.ssh, info.ssh), assert.equal(saved.info.sessionId, 'remote-session'), assert.equal(saved.saved?.ptyId, 'pty-remote'), assert.equal(saved.hookToken, 'saved-hook-token'));
});
