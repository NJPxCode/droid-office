import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { WEATHERS, type Weather } from '../shared/protocol.js';
import { MAX_WORKER_LIMIT, parseWorkerLimit } from './machine.js';
export type Config = {
  dir: string;
  dataDir: string;
  projectsDir: string;
  homeFloor?: string;
  skillsDir?: string;
  remoteMcp?: boolean;
  tailnetHttps?: boolean;
  guestSharing?: boolean;
  geminiLiveKey?: string;
  telemetry?: boolean;
  tailscaleBin?: string;
  renders?: boolean;
  projects?: string;
  project?: string;
  host: string;
  port: number;
  agentCmd: string;
  agentArgs: string[];
  tls?: { cert: string; key: string };
  trustProxy: boolean;
  maxWorkers?: number;
  city?: string;
  weather?: Weather;
};
const HELP = `droid-office — a 3D office where you hire Droid workers at desks and work in their live terminals

Usage:
  droid-office [options]
  droid-office [dir] [options]
  droid-office setup [--projects <dir>] [--project <repo>]...
  droid-office prune [dir] [--dry-run] [--force]
  droid-office browser <install|status|path|apparmor-profile>
  droid-office telemetry <status|tail|around|trace|mcp|clicks|errors> [options]

Runs the office. Every project is a floor of the building: ride the elevator and
pick one of the git checkouts you already have in your workspace folder. The
office uses it where it is (it never clones or copies a repository). Workers,
terminals and boards on a floor all belong to that checkout.

The first time it starts in a terminal with no floors, it walks you through
which folder your projects are in and which of them to open first.

Started from anywhere, the office keeps its data in --home. Given a [dir] (or
started in a project where an office already ran), it keeps its data in
<dir>/.droid-office as it always has, and that project starts out as a floor
(it can be taken off in the elevator like any other).

Commands:
  telemetry               Read local usage and diagnostics (see telemetry --help).
                          Off unless enabled in Settings → Office & floors.
                          DROID_OFFICE_TELEMETRY=on or off overrides Settings.
  setup                   Pick the folder your projects are in and which of them
                          are floors: a walkthrough in a terminal, or just
                          --projects / --project for scripts (see setup --help)
  prune                   Remove leftover worker worktrees (.droid-office/worktrees/)
                          and their office/* branches. Anything with uncommitted
                          changes or unpushed commits is kept unless --force is given.
  browser                 The Chromium the Whiteboard renders cards with. "browser
                          install" downloads it (about 100 MB, no admin rights) into
                          one shared folder (env DROID_OFFICE_BROWSERS_PATH moves it;
                          default <your cache folder>/droid-office/browsers)

Options:
      --home <dir>        Where the office keeps its data when no [dir] is given
                          (default ~/droid-office, env DROID_OFFICE_HOME)
      --projects <dir>    The workspace folder: where the office looks for your
                          existing git checkouts to offer as floors. Default a
                          code folder in your home folder (~/Workspace, ~/code,
                          ~/repos…), else the home folder. Env
                          DROID_OFFICE_PROJECTS. Also settable from ⚙️ Settings
                          in the office
  -p, --port <n>          Port to listen on (default 4600, env PORT)
  -H, --host <addr>       Legacy option; the local listener always binds 127.0.0.1.
                          Remote access uses Tailscale HTTPS only.
      --agent <cmd>       The Droid command (default "droid", env DROID_OFFICE_AGENT)
      --agent-args <str>  Extra args for Droid, e.g. "--disable-builtin-skills"
      --tls-cert <file>   Serve HTTPS with this certificate (PEM)
      --tls-key <file>    ...and this private key (PEM)
      --self-signed       Serve HTTPS with a generated self-signed certificate
      --trust-proxy       Trust X-Forwarded-* headers on the local listener
      --max-workers <n>   Run at most this many workers at once, across every
                          floor (env DROID_OFFICE_MAX_WORKERS). Hiring past it
                          is refused. It can be lowered from ⚙️
                          Settings, but not raised past this
      --city <name>       Put the office in a real city, e.g. "Berlin" or
                          "Portland, Oregon" (env DROID_OFFICE_CITY): the weather
                          outside follows its live forecast from open-meteo.com
                          (it is always night). Without it the weather is made up
      --weather <kind>    Pin the weather: clear, cloudy, rain, storm, snow or
                          fog (env DROID_OFFICE_WEATHER)
      --tailscale-bin <file>
                          Run only this tailscale executable (an absolute path),
                          never one on PATH or an installed Tailscale. For
                          testing against a stub CLI (env DROID_OFFICE_TAILSCALE_BIN)
  -h, --help              Show this help
`;
function takeValue(args: string[], i: number, flag: string): string {
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) void (console.error(`droid-office: ${flag} needs a value`), process.exit(2));
  return v;
}
function splitArgs(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
export const officeHome = (): string => path.resolve(process.env.DROID_OFFICE_HOME || path.join(os.homedir(), 'droid-office'));
export function telemetryOverride(): boolean | undefined {
  const value = process.env.DROID_OFFICE_TELEMETRY?.trim().toLowerCase();
  return value === 'on' || value === '1' ? true : value === 'off' || value === '0' ? false : undefined;
}
export function telemetryDataDir(project?: string, home?: string): string {
  const cwd = process.cwd();
  const local = !home && !process.env.DROID_OFFICE_HOME && existsSync(path.join(cwd, '.droid-office', 'config.json'));
  return path.resolve(project || home || (local ? cwd : officeHome()), '.droid-office');
}
const CODE_FOLDERS = ['Workspace', 'workspace', 'Developer', 'code', 'Code', 'projects', 'Projects', 'repos', 'src', 'dev', 'git', 'GitHub', 'github'];
export function suggestedFolder(fallback: string, home = os.homedir()): string {
  let names: string[] = [];
  try {
    names = readdirSync(home);
  } catch {
    return fallback;
  }
  for (const name of CODE_FOLDERS) {
    const dir = path.join(home, name);
    try {
      if (names.includes(name) && statSync(dir).isDirectory()) return dir;
    } catch {
      // a broken link
    }
  }
  return fallback;
}
export const defaultProjectsDir = (): string => suggestedFolder(os.homedir());
function resolveGitCommonDir(dir: string): string | undefined {
  try {
    const dotGit = path.join(dir, '.git');
    let gitDir = dotGit;
    if (statSync(dotGit).isFile()) {
      const pointer = readFileSync(dotGit, 'utf8').trim();
      const match = /^gitdir:\s*(.+)$/.exec(pointer);
      if (!match) return undefined;
      gitDir = path.resolve(dir, match[1]);
    }
    const commonFile = path.join(gitDir, 'commondir');
    if (existsSync(commonFile)) {
      const rel = readFileSync(commonFile, 'utf8').trim();
      if (rel) return path.resolve(gitDir, rel);
    }
    return gitDir;
  } catch {
    return undefined;
  }
}
export function excludeFromGit(dir: string) {
  try {
    const gitDir = resolveGitCommonDir(dir) ?? path.resolve(dir, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    const exclude = path.join(gitDir, 'info', 'exclude');
    const cur = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    if (!cur.split('\n').some((l) => l.trim() === '.droid-office/' || l.trim() === '.droid-office'))
      void (mkdirSync(path.dirname(exclude), { recursive: true }), appendFileSync(exclude, `${cur && !cur.endsWith('\n') ? '\n' : ''}.droid-office/\n`));
  } catch {
    // not a git repo; nothing to exclude
  }
}
export function loadConfig(argv: string[]): Config {
  let project = '';
  let home = officeHome();
  let homeGiven = !!process.env.DROID_OFFICE_HOME;
  let projects = process.env.DROID_OFFICE_PROJECTS ? path.resolve(process.env.DROID_OFFICE_PROJECTS) : '';
  let port = Number(process.env.PORT) || 4600;
  const host = '127.0.0.1';
  let agentCmd = process.env.DROID_OFFICE_AGENT || 'droid';
  let agentArgs: string[] = splitArgs(process.env.DROID_OFFICE_AGENT_ARGS || '');
  let tlsCert = '';
  let tlsKey = '';
  let selfSigned = false;
  let trustProxy = false;
  let maxWorkers = process.env.DROID_OFFICE_MAX_WORKERS || '';
  let city = process.env.DROID_OFFICE_CITY || '';
  let weather = process.env.DROID_OFFICE_WEATHER || '';
  let tailscaleBin = process.env.DROID_OFFICE_TAILSCALE_BIN || '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '-h':
      case '--help':
        process.stdout.write(HELP);
        return process.exit(0);
      case '-p':
      case '--port':
        port = Number(takeValue(argv, i++, a));
        break;
      case '-H':
      case '--host':
        takeValue(argv, i++, a);
        break;
      case '--agent':
        agentCmd = takeValue(argv, i++, a);
        break;
      case '--agent-args':
        if (argv[i + 1] === undefined) takeValue(argv, i, a);
        agentArgs = splitArgs(argv[++i]);
        break;
      case '--tls-cert':
        tlsCert = takeValue(argv, i++, a);
        break;
      case '--tls-key':
        tlsKey = takeValue(argv, i++, a);
        break;
      case '--self-signed':
        selfSigned = true;
        break;
      case '--trust-proxy':
        trustProxy = true;
        break;
      case '--max-workers':
        maxWorkers = takeValue(argv, i++, a);
        break;
      case '--home':
        home = path.resolve(takeValue(argv, i++, a));
        homeGiven = true;
        break;
      case '--projects':
        projects = path.resolve(takeValue(argv, i++, a));
        break;
      case '--city':
        city = takeValue(argv, i++, a);
        break;
      case '--weather':
        weather = takeValue(argv, i++, a);
        break;
      case '--tailscale-bin':
        tailscaleBin = takeValue(argv, i++, a);
        break;
      default:
        if (a.startsWith('-')) void (console.error(`droid-office: unknown option ${a}\n`), process.stderr.write(HELP), process.exit(2));
        project = path.resolve(a);
    }
  }
  const cwd = process.cwd();
  if (!project && !homeGiven && cwd !== home && existsSync(path.join(cwd, '.droid-office', 'config.json'))) project = cwd;
  if (project && !existsSync(project)) void (console.error(`droid-office: directory not found: ${project}`), process.exit(2));
  const dir = project || home;
  const projectsDir = defaultProjectsDir();
  if (!Number.isInteger(port) || port <= 0 || port > 65535) void (console.error('droid-office: invalid --port'), process.exit(2));
  const workerLimit = maxWorkers ? parseWorkerLimit(maxWorkers) : undefined;
  if (maxWorkers && workerLimit === undefined) void (console.error(`droid-office: --max-workers needs a whole number from 1 to ${MAX_WORKER_LIMIT}, e.g. --max-workers 6`), process.exit(2));
  weather = weather.trim().toLowerCase();
  if (weather && !(WEATHERS as readonly string[]).includes(weather)) void (console.error(`droid-office: --weather is one of ${WEATHERS.join(', ')}`), process.exit(2));
  if (tailscaleBin && (!path.isAbsolute(tailscaleBin) || !existsSync(tailscaleBin) || !statSync(tailscaleBin).isFile()))
    void (console.error(`droid-office: --tailscale-bin needs the absolute path of an executable file, not ${JSON.stringify(tailscaleBin)}`), process.exit(2));
  const dataDir = path.join(dir, '.droid-office');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (project) excludeFromGit(dir);
  const cfgPath = path.join(dataDir, 'config.json');
  writeFileSync(cfgPath, '{}\n', { mode: 0o600 });
  let tls: Config['tls'];
  if (tlsCert || tlsKey) {
    if (!tlsCert || !tlsKey) void (console.error('droid-office: --tls-cert and --tls-key go together'), process.exit(2));
    tls = { cert: readFileSync(tlsCert, 'utf8'), key: readFileSync(tlsKey, 'utf8') };
  } else if (selfSigned) tls = { cert: '', key: '' };
  return {
    dir,
    dataDir,
    telemetry: telemetryOverride(),
    projectsDir,
    projects: projects || undefined,
    project: project || undefined,
    host,
    port,
    agentCmd,
    agentArgs,
    tls,
    trustProxy,
    maxWorkers: workerLimit,
    city: city.trim() || undefined,
    weather: (weather as Weather) || undefined,
    tailscaleBin: tailscaleBin || undefined,
  };
}
export async function ensureSelfSigned(cfg: Config): Promise<void> {
  if (!cfg.tls || cfg.tls.cert) return;
  const certPath = path.join(cfg.dataDir, 'tls-cert.pem');
  const keyPath = path.join(cfg.dataDir, 'tls-key.pem');
  if (existsSync(certPath) && existsSync(keyPath)) {
    cfg.tls = { cert: readFileSync(certPath, 'utf8'), key: readFileSync(keyPath, 'utf8') };
    return;
  }
  const selfsigned = await import('selfsigned');
  const gen = (selfsigned as any).generate ?? (selfsigned as any).default?.generate;
  const pems = await gen([{ name: 'commonName', value: 'droid-office' }], { days: 825, keySize: 2048 });
  void (writeFileSync(certPath, pems.cert, { mode: 0o600 }), writeFileSync(keyPath, pems.private, { mode: 0o600 }), (cfg.tls = { cert: pems.cert, key: pems.private }));
}
