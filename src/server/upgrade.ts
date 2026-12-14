import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UpgradeState, VersionInfo } from '../shared/protocol.js';
function findAppDir(): string | undefined {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++, dir = path.dirname(dir)) {
    try {
      if (JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).name === 'droid-office') return dir;
    } catch {
      // keep looking
    }
  }
  return undefined;
}
const APP_DIR = findAppDir() ?? process.cwd();
const STAGE = path.join(APP_DIR, '.upgrade');
const CHECK_EVERY_MS = 15 * 60_000;
const SHOW_CHANGES = 15;
const tail = (s: string, lines = 25) => s.trim().split('\n').slice(-lines).join('\n');
const run = (cmd: string, args: string[], opts: { cwd?: string; timeout?: number } = {}): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd: opts.cwd ?? APP_DIR, timeout: opts.timeout ?? 60_000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (err, out, errOut) => {
      if (err) reject(new Error(tail(`${out}\n${errOut}`) || err.message));
      else resolve(out.trim());
    });
  });
function gitSync(args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd: APP_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return undefined;
  }
}
function parseVersion(line: string | undefined): VersionInfo | undefined {
  if (!line) return undefined;
  const [sha, subject, date] = line.split('\0');
  return { sha, subject, date };
}
const VERSION_FORMAT = '--format=%h%x00%s%x00%cI';
async function keepWorkersThroughRestart() {
  if (process.platform !== 'linux') return;
  let cgroup: string;
  try {
    cgroup = readFileSync('/proc/self/cgroup', 'utf8');
  } catch {
    return;
  }
  const unit = /:\/system\.slice\/([^/\n]+\.service)$/m.exec(cgroup)?.[1];
  if (!unit || (await run('systemctl', ['show', '--property=KillMode', '--value', unit])) === 'process') return;
  await run('sudo', ['-n', 'sh', '-c', 'mkdir -p "$1" && printf "[Service]\\nKillMode=process\\n" > "$1/keep-workers.conf" && systemctl daemon-reload', 'sh', `/etc/systemd/system/${unit}.d`]);
}
export class Upgrader {
  readonly state: UpgradeState;
  readonly version: string;
  private branch?: string;
  private latestSha?: string;
  private checking?: Promise<void>;
  private timer?: NodeJS.Timeout;
  constructor(
    private emit: (state: UpgradeState) => void,
    private restart: () => void,
  ) {
    const current = existsSync(path.join(APP_DIR, '.git')) ? parseVersion(gitSync(['log', '-1', VERSION_FORMAT, 'HEAD'])) : undefined;
    let pkg = '0.0.0';
    try {
      pkg = JSON.parse(readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')).version ?? pkg;
    } catch {
      // keep the default
    }
    this.version = current?.sha ?? pkg;
    const branch = current ? gitSync(['rev-parse', '--abbrev-ref', 'HEAD']) : undefined;
    const enabled = process.env.DROID_OFFICE_SELF_UPDATE === '1' && !!branch && branch !== 'HEAD';
    void ((this.branch = enabled ? branch : undefined), (this.state = { available: enabled, current, phase: 'idle' }));
    if (!enabled) return;
    void (void rm(STAGE, { recursive: true, force: true }), (this.timer = setInterval(() => void this.check(), CHECK_EVERY_MS)), setTimeout(() => void this.check(), 10_000));
  }
  stop() {
    clearInterval(this.timer);
  }
  private get busy() {
    return this.state.phase === 'building' || this.state.phase === 'restarting';
  }
  private set(patch: Partial<UpgradeState>) {
    void (Object.assign(this.state, patch), this.emit(this.state));
  }
  check(): Promise<void> {
    return !this.branch || this.busy ? Promise.resolve() : ((this.checking ??= this.fetchLatest(this.branch).finally(() => (this.checking = undefined))), this.checking);
  }
  private async fetchLatest(branch: string) {
    this.set({ checking: true, ...(this.state.phase === 'failed' ? { phase: 'idle', error: undefined } : {}) });
    try {
      await run('git', ['fetch', '--quiet', '--depth', '50', 'origin', branch]);
      const [head, fetched] = await Promise.all([run('git', ['rev-parse', 'HEAD']), run('git', ['rev-parse', 'FETCH_HEAD'])]);
      if (head === fetched) {
        void ((this.latestSha = undefined), this.set({ checking: false, checkedAt: Date.now(), latest: undefined, changes: undefined, behind: undefined, error: undefined }));
        return;
      }
      const [latest, behind, log] = await Promise.all([
        run('git', ['log', '-1', VERSION_FORMAT, fetched]),
        run('git', ['rev-list', '--count', `${head}..${fetched}`]),
        run('git', ['log', '-n', String(SHOW_CHANGES), '--format=%h%x00%s', `${head}..${fetched}`]),
      ]);
      this.latestSha = fetched;
      this.set({
        checking: false,
        checkedAt: Date.now(),
        latest: parseVersion(latest),
        behind: Number(behind) || undefined,
        changes: log
          .split('\n')
          .filter(Boolean)
          .map((l) => {
            const [sha, subject] = l.split('\0');
            return { sha, subject };
          }),
        error: undefined,
      });
    } catch (err) {
      this.set({ checking: false, checkedAt: Date.now(), error: `Couldn't check for updates: ${(err as Error).message}` });
    }
  }
  async start(by: string): Promise<string | undefined> {
    if (!this.branch) return "This office can't upgrade itself (it wasn't installed by deploy/aws.sh)";
    if (this.busy) return 'An upgrade is already running';
    await this.check();
    if (this.busy) return 'An upgrade is already running';
    const sha = this.latestSha;
    return !sha ? (this.state.error ?? 'The office is already up to date') : (this.set({ phase: 'building', by, error: undefined }), void this.build(sha), undefined);
  }
  private async build(sha: string) {
    const next = path.join(STAGE, 'next');
    const old = path.join(STAGE, 'old');
    try {
      void (await rm(STAGE, { recursive: true, force: true }), await mkdir(next, { recursive: true }), await run('sh', ['-c', 'git archive "$1" | tar -x -C "$2"', 'sh', sha, next]));
      await run('npm', ['install', '--no-audit', '--no-fund'], { cwd: next, timeout: 15 * 60_000 });
      for (const f of ['dist/server/server/cli.js', 'dist/public/index.html']) if (!existsSync(path.join(next, f))) throw new Error(`the build didn't produce ${f}`);
      void (await run('git', ['reset', '--quiet', '--hard', sha]), await mkdir(old));
      for (const d of ['dist', 'node_modules']) {
        if (existsSync(path.join(APP_DIR, d))) await rename(path.join(APP_DIR, d), path.join(old, d));
        await rename(path.join(next, d), path.join(APP_DIR, d));
      }
    } catch (err) {
      void (await rm(STAGE, { recursive: true, force: true }).catch(() => {}), this.set({ phase: 'failed', error: `The upgrade failed, so the office stays on ${this.state.current?.sha}.\n\n${(err as Error).message}` }));
      return;
    }
    void (this.set({ phase: 'restarting' }), await keepWorkersThroughRestart().catch((err) => console.warn(`droid-office: workers will be resumed after the restart, not kept running: ${(err as Error).message}`)));
    setTimeout(this.restart, 1500);
  }
}
