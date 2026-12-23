import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createDecipheriv, createHash, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { AutonomyLevel, createWebSocketDaemonClient, type DaemonClient, DroidInteractionMode, LOCAL_MACHINE_ID, MachineType, type ReasoningEffort, SDK_VERSION } from '@factory/droid-sdk';
import type { AgentEffort } from '../shared/protocol.js';
import { childEnv, resolveAgent } from './worker-runtime/process.js';
const RESERVED_DAEMON_PORTS = new Set([37643, 41723]);
const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const KEYCHAIN_SERVICE = 'Factory CLI';
const KEYCHAIN_ACCOUNT = 'auth-encryption-key-security-cli';
const AES_KEY_BYTES = 32;
const AES_IV_BYTES = 16;
const AES_TAG_BYTES = 16;
const JWT_EXPIRY_SKEW_MS = 60_000;
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
export type PersistedDaemonInfo = { pid: number; port: number; droidPath: string; authFingerprint: string; startedAt?: number };
export type LocalDaemonAuth = { kind: 'api-key'; apiKey: string; token: string; fingerprint: string; source: 'env' | 'office' } | { kind: 'workos'; token: string; activeOrganizationId?: string; fingerprint: string };
export type FactoryWorkOsCredentials = { access_token: string; refresh_token?: string; active_organization_id?: string | null };
export type OfficeMcpConnectionConfig = { hookUrl: string; workerHookToken: string; workerId: string; enabled?: boolean };
export type DaemonHttpMcpServer = { type: 'http'; name: string; url: string; headers: { name: string; value: string }[] };
export type LocalInitializeSessionOptions = { cwd: string; modelId?: string; reasoningEffort?: AgentEffort | ReasoningEffort; title?: string; workerSystemPrompt?: string; mcp?: OfficeMcpConnectionConfig; denyTask?: boolean };
export type ProvisionedSession = { sessionId: string; settings: Record<string, unknown>; session: Record<string, unknown>; env?: Record<string, string> };
export type SessionProvisioner = { provisionSession(options: LocalInitializeSessionOptions): Promise<ProvisionedSession> };
export type LocalDaemonSdkClient = Pick<
  DaemonClient,
  'connect' | 'disconnect' | 'destroy' | 'isConnected' | 'authenticate' | 'initializeSession' | 'closeSession' | 'checkFolderTrust' | 'trustFolder' | 'onConnectionClose' | 'onConnectionError'
>;
export type SpawnedDaemonProcess = { pid?: number; unref(): void; once(event: 'exit' | 'error', listener: (...args: unknown[]) => void): unknown };
export type LocalDaemonOptions = {
  dataDir: string;
  agentCmd?: string | (() => string);
  apiKey?: () => string | undefined;
  home?: string;
  platform?: NodeJS.Platform;
  env?: () => Record<string, string>;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  resolveDroidPath?: (cmd: string) => string | null;
  pickPort?: () => Promise<number>;
  isPidAlive?: (pid: number) => boolean;
  verifyDaemonPid?: (info: Pick<PersistedDaemonInfo, 'pid' | 'port' | 'droidPath'>) => boolean;
  killPid?: (pid: number, signal?: NodeJS.Signals) => void;
  spawnDaemon?: (droidPath: string, args: string[], env: Record<string, string>, logFile: string) => SpawnedDaemonProcess;
  createClient?: (auth: LocalDaemonAuth) => LocalDaemonSdkClient;
  readKeychainKey?: () => Promise<string | null>;
  refreshWorkOsAuth?: (droidPath: string, env: Record<string, string>) => Promise<void>;
};
export function decryptFactoryAuthV2(ciphertext: string, key: Buffer): FactoryWorkOsCredentials {
  if (key.length !== AES_KEY_BYTES) throw new Error(`Invalid Factory auth key length: expected ${AES_KEY_BYTES}, got ${key.length}`);
  const parts = ciphertext.trim().split(':');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) throw new Error('Invalid encrypted Factory auth format');
  const iv = Buffer.from(parts[0], 'base64');
  const tag = Buffer.from(parts[1], 'base64');
  const encrypted = Buffer.from(parts[2], 'base64');
  if (iv.length !== AES_IV_BYTES || tag.length !== AES_TAG_BYTES) throw new Error('Invalid Factory auth IV or auth tag length');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const json = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  const parsed = record(JSON.parse(json));
  if (typeof parsed.access_token !== 'string' || !parsed.access_token.trim()) throw new Error('Decrypted Factory credentials contain no access_token');
  return {
    access_token: parsed.access_token.trim(),
    ...(typeof parsed.refresh_token === 'string' && parsed.refresh_token.trim() ? { refresh_token: parsed.refresh_token.trim() } : {}),
    ...(typeof parsed.active_organization_id === 'string' || parsed.active_organization_id === null ? { active_organization_id: parsed.active_organization_id } : {}),
  };
}
export function isJwtExpired(token: string, now = Date.now(), skewMs = JWT_EXPIRY_SKEW_MS): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return false;
    const payload = record(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
    return typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) ? false : now >= payload.exp * 1000 - skewMs;
  } catch {
    return false;
  }
}
const readMacKeychainAuthKey = (): Promise<string | null> =>
  new Promise((resolve) => {
    execFile('/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w'], { encoding: 'utf8', timeout: 5_000 }, (err, stdout) => {
      if (err) {
        resolve(null);
        return;
      }
      const trimmed = stdout.replace(/\r?\n$/, '').trim();
      resolve(trimmed || null);
    });
  });
const defaultRefreshWorkOsAuth = (droidPath: string, env: Record<string, string>): Promise<void> =>
  new Promise((resolve) => void execFile(droidPath, ['doctor', '--json', '--checks', 'auth'], { encoding: 'utf8', timeout: 30_000, env }, () => resolve()));
function decodeBase64Key(raw: string | null | undefined): Buffer | null {
  if (!raw?.trim()) return null;
  const buf = Buffer.from(raw.trim(), 'base64');
  return buf.length === AES_KEY_BYTES ? buf : null;
}
function tryReadText(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}
type WorkOsAuthDetail = { kind: 'keychain' | 'keyfile'; filePath: string; cipher: string; keyText?: string; creds: FactoryWorkOsCredentials };
async function readFactoryWorkOsAuthDetail(opts: { home: string; platform: NodeJS.Platform; disableKeyring?: boolean; readKeychainKey?: () => Promise<string | null> }): Promise<WorkOsAuthDetail | null> {
  const factoryDir = path.join(opts.home, '.factory');
  if (!opts.disableKeyring && opts.platform === 'darwin') {
    const keychainFile = path.join(factoryDir, 'auth.v2.loginkeychain');
    const cipher = tryReadText(keychainFile);
    if (cipher !== null) {
      try {
        const keyB64 = await (opts.readKeychainKey ?? readMacKeychainAuthKey)();
        const key = decodeBase64Key(keyB64);
        if (key) return { kind: 'keychain', filePath: keychainFile, cipher, creds: decryptFactoryAuthV2(cipher, key) };
      } catch {
        // fall back to keyfile-v2
      }
    }
  }
  const authFile = path.join(factoryDir, 'auth.v2.file');
  const keyFile = path.join(factoryDir, 'auth.v2.key');
  const cipher = tryReadText(authFile);
  const keyText = tryReadText(keyFile);
  if (cipher === null || keyText === null) return null;
  try {
    const key = decodeBase64Key(keyText);
    return !key ? null : { kind: 'keyfile', filePath: authFile, cipher, keyText, creds: decryptFactoryAuthV2(cipher, key) };
  } catch {
    return null;
  }
}
export const readFactoryWorkOsAuth = async (opts: { home: string; platform: NodeJS.Platform; disableKeyring?: boolean; readKeychainKey?: () => Promise<string | null> }): Promise<FactoryWorkOsCredentials | null> =>
  (await readFactoryWorkOsAuthDetail(opts))?.creds ?? null;
export function buildOfficeMcpServers(mcp?: OfficeMcpConnectionConfig): DaemonHttpMcpServer[] | undefined {
  if (!mcp || mcp.enabled === false) return undefined;
  const baseUrl = mcp.hookUrl.replace(/\/+$/, '');
  if (!baseUrl || !mcp.workerHookToken || !mcp.workerId) return undefined;
  return [
    {
      type: 'http',
      name: 'droid-office',
      url: `${baseUrl}/office/mcp`,
      headers: [
        { name: 'Authorization', value: `Bearer ${mcp.workerHookToken}` },
        { name: 'x-droid-office-worker-id', value: mcp.workerId },
        { name: 'x-droid-office-url', value: baseUrl },
      ],
    },
  ];
}
export async function pickFreeLoopbackPort(): Promise<number> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = net.createServer();
      void (server.unref(), server.once('error', reject));
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const picked = typeof addr === 'object' && addr ? addr.port : 0;
        server.close((err) => (err ? reject(err) : resolve(picked)));
      });
    });
    if (port > 0 && !RESERVED_DAEMON_PORTS.has(port)) return port;
  }
  throw new Error('Could not allocate a free loopback port for droid daemon');
}
function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    return process.kill(pid, 0), true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}
export function matchesDaemonCommand(commandLine: string, droidPath: string, port: number): boolean {
  const trimmed = commandLine.trim();
  if (!trimmed || !droidPath || !Number.isInteger(port) || port <= 0) return false;
  if (trimmed !== droidPath && !trimmed.startsWith(`${droidPath} `) && !trimmed.startsWith(`${droidPath}\t`)) return false;
  const rest = trimmed.slice(droidPath.length).trim();
  if (!rest) return false;
  const tokens = rest.split(/\s+/);
  if (tokens[0] !== 'daemon') return false;
  const portStr = String(port);
  for (let i = 1; i < tokens.length; i++) {
    if (tokens[i] === '--port' && tokens[i + 1] === portStr) return true;
    if (tokens[i] === `--port=${portStr}`) return true;
  }
  return false;
}
function defaultVerifyDaemonPid(info: Pick<PersistedDaemonInfo, 'pid' | 'port' | 'droidPath'>): boolean {
  if (!Number.isInteger(info.pid) || info.pid <= 0 || process.platform === 'win32') return false;
  try {
    const cmd = execFileSync('ps', ['-p', String(info.pid), '-o', 'command='], { encoding: 'utf8', timeout: 2_000 }).trim();
    return matchesDaemonCommand(cmd, info.droidPath, info.port);
  } catch {
    return false;
  }
}
function defaultKillPid(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(pid, signal);
  } catch {
    // already exited
  }
}
function defaultSpawnDaemon(droidPath: string, args: string[], env: Record<string, string>, logFile: string): ChildProcess {
  mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 });
  let fd: number | undefined;
  try {
    fd = openSync(logFile, 'a', 0o600);
  } catch {
    fd = undefined;
  }
  try {
    const child = spawn(droidPath, args, { cwd: path.parse(os.homedir()).root, detached: true, stdio: fd !== undefined ? ['ignore', fd, fd] : 'ignore', env });
    return child.unref(), child;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}
function writePrivateJson(file: string, data: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  void (writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 }), chmodSync(tmp, 0o600), renameSync(tmp, file));
}
function readPersistedDaemonInfo(file: string): PersistedDaemonInfo | null {
  if (!existsSync(file)) return null;
  try {
    const raw = record(JSON.parse(readFileSync(file, 'utf8')));
    if (
      typeof raw.pid !== 'number' ||
      !Number.isInteger(raw.pid) ||
      raw.pid <= 0 ||
      typeof raw.port !== 'number' ||
      !Number.isInteger(raw.port) ||
      raw.port <= 0 ||
      typeof raw.droidPath !== 'string' ||
      !raw.droidPath ||
      typeof raw.authFingerprint !== 'string'
    )
      return null;
    return { pid: raw.pid, port: raw.port, droidPath: raw.droidPath, authFingerprint: raw.authFingerprint, ...(typeof raw.startedAt === 'number' ? { startedAt: raw.startedAt } : {}) };
  } catch {
    return null;
  }
}
export class LocalDaemon implements SessionProvisioner {
  readonly stateFile: string;
  readonly logFile: string;
  private client?: LocalDaemonSdkClient;
  private activeDaemon?: PersistedDaemonInfo;
  private activeAuth?: LocalDaemonAuth;
  private cachedWorkOs?: { kind: 'keychain' | 'keyfile'; filePath: string; cipher: string; keyText?: string; disableKeyring: boolean; creds: FactoryWorkOsCredentials };
  private starting?: Promise<void>;
  private stopped = false;
  private readonly trustedFolders = new Set<string>();
  private readonly verifiedPids = new Set<number>();
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly env: () => Record<string, string>;
  private readonly home: string;
  private readonly platform: NodeJS.Platform;
  private readonly isPidAlive: (pid: number) => boolean;
  private readonly verifyDaemonPid: (info: Pick<PersistedDaemonInfo, 'pid' | 'port' | 'droidPath'>) => boolean;
  private readonly killPid: (pid: number, signal?: NodeJS.Signals) => void;
  private readonly spawnDaemon: (droidPath: string, args: string[], env: Record<string, string>, logFile: string) => SpawnedDaemonProcess;
  private readonly pickPort: () => Promise<number>;
  private readonly resolveDroid: (cmd: string) => string | null;
  constructor(private readonly opts: LocalDaemonOptions) {
    void ((this.stateFile = path.join(opts.dataDir, 'droid-daemon.json')), (this.logFile = path.join(opts.dataDir, 'droid-daemon.log')), (this.now = opts.now ?? Date.now));
    void ((this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))), (this.env = opts.env ?? childEnv), (this.home = opts.home ?? os.homedir()), (this.platform = opts.platform ?? process.platform));
    void ((this.isPidAlive = opts.isPidAlive ?? defaultIsPidAlive), (this.verifyDaemonPid = opts.verifyDaemonPid ?? defaultVerifyDaemonPid), (this.killPid = opts.killPid ?? defaultKillPid));
    void ((this.spawnDaemon = opts.spawnDaemon ?? defaultSpawnDaemon), (this.pickPort = opts.pickPort ?? pickFreeLoopbackPort), (this.resolveDroid = opts.resolveDroidPath ?? resolveAgent));
  }
  info(): PersistedDaemonInfo | null {
    return this.activeDaemon ? { ...this.activeDaemon } : readPersistedDaemonInfo(this.stateFile);
  }
  isConnected(): boolean {
    return Boolean(this.client?.isConnected());
  }
  disconnect(): void {
    void ((this.cachedWorkOs = undefined), this.closeClient());
  }
  stop(): void {
    void ((this.stopped = true), (this.cachedWorkOs = undefined), this.trustedFolders.clear());
    const connectedPid = this.client?.isConnected() ? this.activeDaemon?.pid : undefined;
    this.closeClient();
    const persisted = this.activeDaemon ?? readPersistedDaemonInfo(this.stateFile);
    this.activeDaemon = undefined;
    if (persisted && (persisted.pid === connectedPid || this.canSignalPid(persisted))) void (this.killPid(persisted.pid, 'SIGTERM'), this.verifiedPids.delete(persisted.pid));
    this.removeStateFile();
  }
  private matchCachedWorkOs(disableKeyring: boolean): FactoryWorkOsCredentials | null {
    const cached = this.cachedWorkOs;
    if (!cached || cached.disableKeyring !== disableKeyring) return null;
    if (isJwtExpired(cached.creds.access_token, this.now())) return (this.cachedWorkOs = undefined), null;
    const cipher = tryReadText(cached.filePath);
    if (cipher === null || cipher !== cached.cipher) return (this.cachedWorkOs = undefined), null;
    if (cached.kind === 'keyfile') {
      const keyText = tryReadText(path.join(this.home, '.factory', 'auth.v2.key'));
      if (keyText === null || keyText !== cached.keyText) return (this.cachedWorkOs = undefined), null;
    }
    return cached.creds;
  }
  private async readWorkOsCached(disableKeyring: boolean): Promise<FactoryWorkOsCredentials | null> {
    const hit = this.matchCachedWorkOs(disableKeyring);
    if (hit) return hit;
    const detail = await readFactoryWorkOsAuthDetail({ home: this.home, platform: this.platform, disableKeyring, readKeychainKey: this.opts.readKeychainKey });
    if (!detail) return null;
    if (!isJwtExpired(detail.creds.access_token, this.now())) this.cachedWorkOs = { ...detail, disableKeyring };
    return detail.creds;
  }
  async resolveAuth(droidPath?: string): Promise<LocalDaemonAuth> {
    const baseEnv = this.env();
    const envKey = baseEnv.FACTORY_API_KEY?.trim();
    if (envKey) {
      const hash = createHash('sha256').update(envKey).digest('hex').slice(0, 16);
      return { kind: 'api-key', apiKey: envKey, token: envKey, fingerprint: `api-key:${hash}`, source: 'env' };
    }
    const disableKeyring = baseEnv.FACTORY_DISABLE_KEYRING === '1' || baseEnv.FACTORY_DISABLE_KEYRING === 'true';
    let creds = await this.readWorkOsCached(disableKeyring);
    if (creds && isJwtExpired(creds.access_token, this.now())) {
      this.cachedWorkOs = undefined;
      const resolvedDroid = droidPath ?? this.resolveDroidBinary();
      if (resolvedDroid) {
        await (this.opts.refreshWorkOsAuth ?? defaultRefreshWorkOsAuth)(resolvedDroid, baseEnv);
        const refreshed = await this.readWorkOsCached(disableKeyring);
        if (refreshed) creds = refreshed;
      }
    }
    if (creds && !isJwtExpired(creds.access_token, this.now())) return { kind: 'workos', token: creds.access_token, ...(creds.active_organization_id ? { activeOrganizationId: creds.active_organization_id } : {}), fingerprint: 'workos' };
    const officeKey = this.opts.apiKey?.()?.trim();
    if (officeKey) {
      const hash = createHash('sha256').update(officeKey).digest('hex').slice(0, 16);
      return { kind: 'api-key', apiKey: officeKey, token: officeKey, fingerprint: `api-key:${hash}`, source: 'office' };
    }
    if (creds) return { kind: 'workos', token: creds.access_token, ...(creds.active_organization_id ? { activeOrganizationId: creds.active_organization_id } : {}), fingerprint: 'workos' };
    throw new Error('Droid is not signed in and no Factory API key is configured.');
  }
  async prewarm(folderPath?: string): Promise<void> {
    if (this.stopped) return;
    await this.ensureStarted();
    if (folderPath && !this.stopped) await this.ensureFolderTrusted(folderPath);
  }
  async ensureStarted(): Promise<void> {
    // Reserve startup before resolving credentials. A waiting hire must still check for rotation.
    while (this.starting) await this.starting;
    if (this.stopped) throw new Error('LocalDaemon has been stopped');
    this.starting = this.ensureCurrentDaemon();
    try {
      await this.starting;
    } finally {
      this.starting = undefined;
    }
  }
  private async ensureCurrentDaemon(): Promise<void> {
    const droidPath = this.resolveDroidBinary();
    if (!droidPath) throw new Error('Droid CLI executable could not be found');
    const auth = await this.resolveAuth(droidPath);
    if (this.stopped) throw new Error('LocalDaemon has been stopped');
    if (this.client?.isConnected() && this.activeDaemon && this.activeDaemon.droidPath === droidPath && this.activeDaemon.authFingerprint === auth.fingerprint && this.sameToken(this.activeAuth, auth)) return;
    await this.startOrAttach(droidPath, auth);
  }
  private hasTrustedAncestor(resolved: string): boolean {
    let cur = resolved;
    for (;;) {
      if (this.trustedFolders.has(cur)) return true;
      const parent = path.dirname(cur);
      if (parent === cur) return false;
      cur = parent;
    }
  }
  private async ensureFolderTrustedWithClient(client: LocalDaemonSdkClient, resolved: string): Promise<void> {
    if (this.hasTrustedAncestor(resolved)) return;
    const status = await client.checkFolderTrust({ path: resolved });
    if (!status.isTrusted) {
      const trusted = await client.trustFolder({ path: resolved });
      if (trusted.trustRootPath) this.trustedFolders.add(trusted.trustRootPath);
    } else if (status.trustRootPath) this.trustedFolders.add(status.trustRootPath);
    this.trustedFolders.add(resolved);
  }
  async ensureFolderTrusted(folderPath: string): Promise<void> {
    const resolved = path.resolve(folderPath);
    if (this.hasTrustedAncestor(resolved)) return;
    const client = await this.readyClient();
    await this.ensureFolderTrustedWithClient(client, resolved);
  }
  private async initializeSessionWithClient(client: LocalDaemonSdkClient, options: LocalInitializeSessionOptions, includeMcp: boolean): Promise<ProvisionedSession> {
    const cwd = path.resolve(options.cwd);
    const token = this.requireToken();
    const mcpServers = includeMcp ? buildOfficeMcpServers(options.mcp) : undefined;
    const disabledToolIds = options.denyTask ? ['Task'] : undefined;
    const append = options.workerSystemPrompt?.trim() ? options.workerSystemPrompt : undefined;
    const result = await client.initializeSession({
      machineId: LOCAL_MACHINE_ID,
      cwd,
      token,
      skipPermissionsUnsafe: true,
      interactionMode: DroidInteractionMode.Auto,
      autonomyLevel: AutonomyLevel.High,
      disableInactivityTimeout: true,
      ...(options.modelId ? { modelId: options.modelId } : {}),
      ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort as ReasoningEffort } : {}),
      ...(options.title ? { title: options.title } : {}),
      ...(mcpServers ? { mcpServers } : {}),
      ...(disabledToolIds ? { disabledToolIds } : {}),
      ...(append ? { systemPrompt: { type: 'preset', preset: 'droid', append } } : {}),
    });
    const handoffEnv = this.activeAuth?.kind === 'api-key' && this.activeAuth.source === 'office' ? { FACTORY_API_KEY: this.activeAuth.apiKey } : undefined;
    return { sessionId: result.sessionId, settings: record(result.settings), session: record(result.session), ...(handoffEnv ? { env: handoffEnv } : {}) };
  }
  async initializeSession(options: LocalInitializeSessionOptions): Promise<ProvisionedSession> {
    const client = await this.readyClient();
    const cwd = path.resolve(options.cwd);
    return await this.ensureFolderTrustedWithClient(client, cwd), this.initializeSessionWithClient(client, options, true);
  }
  async closeSession(sessionId: string, opts?: { preserveEmptyDraft?: boolean }): Promise<void> {
    const client = await this.readyClient();
    await client.closeSession({ sessionId, ...(opts?.preserveEmptyDraft !== undefined ? { preserveEmptyDraft: opts.preserveEmptyDraft } : {}) });
  }
  async provisionSession(options: LocalInitializeSessionOptions): Promise<ProvisionedSession> {
    const client = await this.readyClient();
    const cwd = path.resolve(options.cwd);
    await this.ensureFolderTrustedWithClient(client, cwd);
    const provisioned = await this.initializeSessionWithClient(client, options, false);
    const closeClient = client.isConnected() ? client : await this.readyClient();
    return await closeClient.closeSession({ sessionId: provisioned.sessionId, preserveEmptyDraft: true }), provisioned;
  }
  private resolveDroidBinary(): string | null {
    const cmd = typeof this.opts.agentCmd === 'function' ? this.opts.agentCmd() : (this.opts.agentCmd ?? 'droid');
    return this.resolveDroid(cmd);
  }
  private sameToken(a: LocalDaemonAuth | undefined, b: LocalDaemonAuth): boolean {
    return Boolean(a && a.kind === b.kind && a.token === b.token && a.fingerprint === b.fingerprint && (a.kind !== 'api-key' || (b.kind === 'api-key' && a.source === b.source)));
  }
  private requireToken(): string {
    if (!this.activeAuth?.token) throw new Error('LocalDaemon is not authenticated');
    return this.activeAuth.token;
  }
  private async readyClient(): Promise<LocalDaemonSdkClient> {
    await this.ensureStarted();
    if (!this.client?.isConnected()) throw new Error('LocalDaemon WebSocket client is not connected');
    return this.client;
  }
  private makeClient(auth: LocalDaemonAuth): LocalDaemonSdkClient {
    if (this.opts.createClient) return this.opts.createClient(auth);
    return createWebSocketDaemonClient({
      machineType: MachineType.Local,
      getCredential: async () => (auth.kind === 'api-key' ? { apiKey: auth.apiKey } : { token: auth.token }),
      ...(auth.kind === 'workos' && auth.activeOrganizationId ? { getActiveOrganizationId: async () => auth.activeOrganizationId ?? null } : {}),
      clientSurface: 'sdk',
      requestTimeout: this.opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      transportConfig: { maxConnectRetries: 0, initialRetryDelayMs: 0, maxRetryDelayMs: 0, connectionTimeoutMs: Math.min(10_000, this.opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS) },
    });
  }
  private async startOrAttach(droidPath: string, auth: LocalDaemonAuth): Promise<void> {
    this.closeClient();
    const persisted = readPersistedDaemonInfo(this.stateFile);
    if (persisted) {
      const alive = this.isPidAlive(persisted.pid);
      const compatible = alive && persisted.droidPath === droidPath && persisted.authFingerprint === auth.fingerprint;
      if (compatible) {
        const attached = await this.tryConnectOnce(persisted, auth);
        if (attached) return;
      }
      if (alive && this.canSignalPid(persisted)) void (this.killPid(persisted.pid, 'SIGTERM'), this.verifiedPids.delete(persisted.pid));
      this.removeStateFile();
    }
    const port = await this.pickPort();
    if (this.stopped) throw new Error('LocalDaemon has been stopped');
    const baseEnv = this.env();
    const daemonEnv: Record<string, string> = { ...baseEnv, TERM: 'xterm-256color', FACTORY_MACHINE_TYPE: 'local', FACTORY_DROID_AUTO_UPDATE_ENABLED: 'false', DISABLE_AUTO_UPDATE: 'true' };
    delete daemonEnv.FACTORY_AIRGAP_ENABLED;
    if (auth.kind === 'api-key') daemonEnv.FACTORY_API_KEY = auth.apiKey;
    else delete daemonEnv.FACTORY_API_KEY;
    const args = ['daemon', '--port', String(port), '--host', '127.0.0.1'];
    const child = this.spawnDaemon(droidPath, args, daemonEnv, this.logFile);
    const spawnedPid = child.pid;
    let earlyExitError: Error | undefined;
    child.once('error', (err) => {
      if (spawnedPid) this.verifiedPids.delete(spawnedPid);
      earlyExitError = err instanceof Error ? err : new Error(String(err));
    });
    child.once('exit', (code, signal) => {
      if (spawnedPid) this.verifiedPids.delete(spawnedPid);
      earlyExitError = new Error(`droid daemon exited early (code=${String(code)}, signal=${String(signal)})`);
    });
    child.unref();
    if (!spawnedPid) throw new Error('Failed to spawn detached droid daemon (missing PID)');
    this.verifiedPids.add(spawnedPid);
    const recordInfo: PersistedDaemonInfo = { pid: spawnedPid, port, droidPath, authFingerprint: auth.fingerprint, startedAt: this.now() };
    writePrivateJson(this.stateFile, recordInfo);
    const timeoutMs = this.opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const deadline = this.now() + timeoutMs;
    let delayMs = this.opts.pollIntervalMs ?? 60;
    let lastError: unknown;
    while (!this.stopped && this.now() <= deadline) {
      if (earlyExitError) {
        this.removeStateFile();
        throw earlyExitError;
      }
      try {
        await this.connectAndAuthenticate(recordInfo, auth);
        if (this.stopped) {
          this.closeClient();
          break;
        }
        return;
      } catch (err) {
        lastError = err;
        if (earlyExitError) {
          this.removeStateFile();
          throw earlyExitError;
        }
        if (this.now() + delayMs > deadline) break;
        void (await this.sleep(delayMs), (delayMs = Math.min(250, Math.round(delayMs * 1.5))));
      }
    }
    if (this.verifiedPids.delete(spawnedPid)) this.killPid(spawnedPid, 'SIGTERM');
    this.removeStateFile();
    throw new Error(`Timed out connecting to droid daemon on 127.0.0.1:${port}${lastError instanceof Error ? `: ${lastError.message}` : ''}`);
  }
  private async tryConnectOnce(daemon: PersistedDaemonInfo, auth: LocalDaemonAuth): Promise<boolean> {
    try {
      return await this.connectAndAuthenticate(daemon, auth), true;
    } catch {
      return false;
    }
  }
  private async connectAndAuthenticate(daemon: PersistedDaemonInfo, auth: LocalDaemonAuth): Promise<void> {
    const client = this.makeClient(auth);
    this.wireClientHandlers(client);
    try {
      await client.connect(`ws://127.0.0.1:${daemon.port}`);
      await client.authenticate({
        ...(auth.kind === 'api-key' ? { apiKey: auth.apiKey } : { token: auth.token, ...(auth.kind === 'workos' && auth.activeOrganizationId ? { activeOrganizationId: auth.activeOrganizationId } : {}) }),
        caller: 'sdk',
        metadata: { sdk: { language: 'typescript', version: SDK_VERSION } },
      });
      void ((this.client = client), (this.activeDaemon = daemon), (this.activeAuth = auth));
    } catch (err) {
      try {
        void (client.disconnect(), client.destroy());
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }
  private wireClientHandlers(client: LocalDaemonSdkClient): void {
    const onDisconnect = () => {
      if (this.client !== client) return;
      void ((this.client = undefined), this.trustedFolders.clear());
    };
    void (client.onConnectionClose(onDisconnect),
    client.onConnectionError(() => {
      if (this.client === client && !client.isConnected()) onDisconnect();
    }));
  }
  private closeClient(): void {
    const client = this.client;
    void ((this.client = undefined), this.trustedFolders.clear());
    if (!client) return;
    try {
      void (client.disconnect(), client.destroy());
    } catch {
      // ignore disconnect errors
    }
  }
  private canSignalPid(info: PersistedDaemonInfo): boolean {
    return this.verifiedPids.has(info.pid) || this.verifyDaemonPid(info);
  }
  private removeStateFile(): void {
    try {
      rmSync(this.stateFile, { force: true });
    } catch {
      // already gone
    }
  }
}
