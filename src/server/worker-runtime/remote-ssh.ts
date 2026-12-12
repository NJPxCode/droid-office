import { execFile } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import type { SshWorker } from '../../shared/factory-cloud.js';
import { DROP_NAME, dropName } from '../drops.js';
import { hookScript, HOOK_VERSION, SSH_REMOTE_DIR } from './hook-transport.js';
import { resolveCommand, shq } from './process.js';

const SSH_TIMEOUT_MS = 90_000;

export interface SshLaunchRequest {
  target: SshWorker;
  workerId: string;
  hookUrl: string;
  hookToken: string;
  /** The office's local Droid command, which also provides `computer ssh`. */
  agentCmd: string;
  agentPath: string | null;
  /** Enforced Droid arguments, including --auto high and any resume id. */
  args: readonly string[];
  /** Output of WorkerLaunchSettings.sshDroidSettings. */
  settings: string;
  /** Match local Office MCP semantics: stage or remove only the office-owned profile entry. */
  officeMcp?: boolean;
  /** The connected Factory key, used only by the remote Droid child when its CLI has no login. */
  apiKey?: string;
  systemPrompt?: string;
}

export interface SshLaunch {
  file: string;
  args: string[];
}

interface Staged {
  dir: string;
  user: string;
  droid: string;
}

type Stage = (request: SshLaunchRequest, port: number) => Promise<Staged>;

/** Prepare a real OpenSSH process whose remote command is an interactive Droid CLI. */
export async function prepareSshLaunch(request: SshLaunchRequest, stage: Stage = stageRemote): Promise<SshLaunch> {
  const port = randomInt(20_000, 60_000);
  const remote = await stage(request, port);
  const droid = resolveCommand(request.agentCmd) ?? request.agentPath ?? request.agentCmd;
  const home = homedir();
  const identity = path.join(home, '.factory', '.ssh', 'id_ed25519');
  const knownHosts = path.join(home, '.factory', '.ssh', 'known_hosts');
  const proxy = `${shq(droid)} computer ssh ${shq(request.target.computerName)} --proxy --port 22`;
  const hookPort = new URL(request.hookUrl).port;
  if (!hookPort) throw new Error('The office hook URL has no port for the SSH reverse tunnel');
  const remoteCommand = remoteDroidCommand(request, remote, port);
  return {
    file: 'ssh',
    args: [
      '-tt',
      '-i',
      identity,
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      `ProxyCommand=${proxy}`,
      '-o',
      `HostKeyAlias=factory-${request.target.computerName}`,
      '-o',
      'StrictHostKeyChecking=accept-new',
      '-o',
      `UserKnownHostsFile=${knownHosts}`,
      '-o',
      'LogLevel=ERROR',
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=3',
      '-R',
      `127.0.0.1:${port}:127.0.0.1:${hookPort}`,
      '--',
      `${remote.user}@localhost`,
      remoteCommand,
    ],
  };
}

function remoteDroidCommand(request: SshLaunchRequest, remote: Staged, port: number): string {
  const args = ['--settings', `${remote.dir}/settings.json`, ...(request.systemPrompt ? ['--append-system-prompt-file', `${remote.dir}/system.md`] : []), ...request.args];
  const env = ['TERM=xterm-256color', 'COLORTERM=truecolor', `DROID_OFFICE_WORKER_ID=${request.workerId}`, `DROID_OFFICE_HOOK_TOKEN=${request.hookToken}`, `DROID_OFFICE_HOOK_URL=http://127.0.0.1:${port}`];
  const cd = request.target.cwd ? `cd ${shq(request.target.cwd)}` : 'cd';
  const authFile = `${remote.dir}/auth.sh`;
  // Keep the Factory key out of local SSH arguments. The one-shot file is removed before Droid starts.
  const auth = request.apiKey ? `. ${shq(authFile)} && rm -f ${shq(authFile)} && ` : '';
  return `${cd} && ${auth}exec env ${env.map(shq).join(' ')} ${shq(remote.droid)} ${args.map(shq).join(' ')}`;
}

/** One throwaway CLI SSH connection stages files and reports the remote user/home/Droid path. */
async function stageRemote(request: SshLaunchRequest, port: number): Promise<Staged> {
  const connection = {
    type: 'http',
    url: `http://127.0.0.1:${port}/office/mcp`,
    oauth: false,
    headers: {
      Authorization: 'Bearer $' + '{DROID_OFFICE_HOOK_TOKEN}',
      'x-droid-office-worker-id': '$' + '{DROID_OFFICE_WORKER_ID}',
      // Unlike the URL above, this identifies the office to the MCP server after forwarding.
      'x-droid-office-url': request.hookUrl,
    },
  };
  const payload = JSON.stringify({
    workerId: request.workerId,
    settings: request.settings,
    systemPrompt: request.systemPrompt,
    hook: hookScript(),
    hookVersion: HOOK_VERSION,
    apiKey: request.apiKey,
    connection: request.officeMcp === false ? undefined : connection,
  });
  const result = await runRemote(request, `node -e ${shq(REMOTE_STAGE_SCRIPT)}`, payload, 'prepare the SSH worker');
  try {
    const staged = JSON.parse(result.trim().split('\n').pop()!) as Partial<Staged>;
    return validateStaged(staged);
  } catch {
    throw new Error(`SSH staging on ${request.target.computerName} returned an unreadable response`);
  }
}

/** Store a terminal drop on the host that can open it, independently of the worker's PTY tunnel. */
export async function dropOnSshWorker(request: Pick<SshLaunchRequest, 'target' | 'workerId' | 'agentPath' | 'agentCmd'>, name: string, type: string, body: Buffer): Promise<string> {
  const file = `${randomBytes(4).toString('hex')}-${dropName(name, type)}`;
  const command = `node -e ${shq(REMOTE_DROP_SCRIPT)} ${shq(request.workerId)} ${shq(file)} ${body.length} ${shq(request.target.remoteUser ?? '')}`;
  const result = await runRemote(request, command, body, 'drop a file into the SSH terminal');
  const expected = `/.droid-office/workers/${request.workerId}/drops/${file}`;
  try {
    const kept: unknown = JSON.parse(result.trim().split('\n').pop()!);
    if (typeof kept === 'string' && path.posix.isAbsolute(kept) && path.posix.normalize(kept) === kept && kept.endsWith(expected) && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(kept)) return kept;
  } catch {
    // A malformed reply must never be pasted into the terminal.
  }
  throw new Error('SSH terminal drop returned an invalid file path');
}

const SAFE_SSH_USER = /^[a-z_][a-z0-9_.-]*$/i;
const UNSAFE_STAGED_PATH = /[\0\r\n]/;

/** Rejects malformed remote staging payloads before they reach OpenSSH arguments or shell quoting. */
export function validateStaged(staged: Partial<Staged>): Staged {
  if (
    typeof staged.dir !== 'string' ||
    !staged.dir ||
    UNSAFE_STAGED_PATH.test(staged.dir) ||
    typeof staged.user !== 'string' ||
    !SAFE_SSH_USER.test(staged.user) ||
    typeof staged.droid !== 'string' ||
    !staged.droid ||
    UNSAFE_STAGED_PATH.test(staged.droid)
  ) {
    throw new Error('incomplete response');
  }
  return { dir: staged.dir, user: staged.user, droid: staged.droid };
}

function runRemote({ target, agentPath, agentCmd }: Pick<SshLaunchRequest, 'target' | 'agentPath' | 'agentCmd'>, command: string, input: string | Buffer, action: string): Promise<string> {
  const droid = agentPath ?? resolveCommand(agentCmd) ?? agentCmd;
  const args = ['computer', 'ssh', target.computerName, '--', command];
  return new Promise((resolve, reject) => {
    const child = execFile(droid, args, { timeout: SSH_TIMEOUT_MS, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      const detail = stderr.trim().split('\n').slice(-12).join('\n') || `exit ${String(error.code ?? 'unknown')}`;
      reject(new Error(`Could not ${action}: ${detail}`));
    });
    // A failed connection can close the pipe during a large upload. execFile reports the exit.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

const REMOTE_DROP_SCRIPT = String.raw`
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const [id, name, size, user] = process.argv.slice(1);
if (!/^[a-f0-9]{12}$/.test(id || '') || !/^${DROP_NAME}$/.test(name || '')) throw new Error('Invalid terminal drop destination');
if (user && os.userInfo().username !== user) throw new Error('The Factory SSH login no longer matches the worker');
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  const bytes = Buffer.concat(chunks);
  if (bytes.length !== Number(size)) throw new Error('Incomplete terminal drop');
  const dir = path.join(os.homedir(), '.droid-office', 'workers', id, 'drops');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  process.stdout.write(JSON.stringify(file) + '\n');
});
`;

/** Runs remotely with Node; no repository files are read or changed. */
export const REMOTE_STAGE_SCRIPT = String.raw`
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => input += chunk);
process.stdin.on('end', () => {
  const payload = JSON.parse(input);
  if (!/^[a-f0-9]{12}$/.test(payload.workerId || '')) throw new Error('Invalid office worker id');
  if (typeof payload.settings !== 'string' || typeof payload.hook !== 'string' || (payload.apiKey !== undefined && (typeof payload.apiKey !== 'string' || !payload.apiKey)) || (payload.connection !== undefined && (!payload.connection || typeof payload.connection !== 'object' || Array.isArray(payload.connection)))) throw new Error('Invalid office launch payload');
  const home = os.homedir();
  const dir = path.join(home, '.droid-office', 'workers', payload.workerId);
  fs.mkdirSync(path.join(dir, 'hook-spool'), { recursive: true, mode: 0o700 });
  const write = (name, body) => {
    const file = path.join(dir, name);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  write('settings.json', payload.settings.replaceAll('${SSH_REMOTE_DIR}', dir));
  write('hook.cjs', payload.hook);
  if (payload.systemPrompt) write('system.md', payload.systemPrompt);
  if (payload.apiKey) {
    const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
    write('auth.sh', 'export FACTORY_API_KEY=' + quote(payload.apiKey) + '\n');
  } else fs.rmSync(path.join(dir, 'auth.sh'), { force: true });
  const mcpFile = path.join(home, '.factory', 'mcp.json');
  const writeProfile = (profile) => {
    fs.mkdirSync(path.dirname(mcpFile), { recursive: true, mode: 0o700 });
    const tmp = mcpFile + '.office-tmp';
    fs.writeFileSync(tmp, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, mcpFile);
  };
  let profile;
  try { profile = JSON.parse(fs.readFileSync(mcpFile, 'utf8')); } catch (error) {
    if (error.code !== 'ENOENT' && payload.connection) throw new Error('Could not read the remote Factory MCP profile');
  }
  const validProfile = profile && typeof profile === 'object' && !Array.isArray(profile);
  if (payload.connection && profile !== undefined && !validProfile) throw new Error('The remote Factory MCP profile is not a JSON object');
  const servers = validProfile && profile.mcpServers && typeof profile.mcpServers === 'object' && !Array.isArray(profile.mcpServers) ? profile.mcpServers : {};
  const existing = servers['droid-office'];
  const headers = existing && existing.headers || {};
  const owned = existing && headers.Authorization === 'Bearer \${DROID_OFFICE_HOOK_TOKEN}' && headers['x-droid-office-worker-id'] === '\${DROID_OFFICE_WORKER_ID}';
  if (payload.connection) {
    if (existing && !owned) throw new Error('The remote Factory MCP profile has a droid-office entry the office does not own');
    profile = validProfile ? profile : {};
    profile.mcpServers = { ...servers, 'droid-office': payload.connection };
    writeProfile(profile);
  } else if (owned) {
    delete servers['droid-office'];
    profile.mcpServers = servers;
    writeProfile(profile);
  }
  let droid = 'droid';
  try {
    const found = cp.execFileSync('/bin/sh', ['-lc', 'command -v droid'], { encoding: 'utf8' }).trim().split('\n').pop();
    if (found) droid = found;
  } catch {}
  process.stdout.write(JSON.stringify({ dir, user: os.userInfo().username, droid }) + '\n');
});
`;
