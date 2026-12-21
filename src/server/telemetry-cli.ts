import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { telemetryDataDir } from './config.js';
import { DROID_SESSIONS_DIR, SESSION_ID } from './droid-session.js';
import { readTelemetry, type TelemetryEvent, telemetryStatus } from './telemetry/store.js';

const HELP = `Usage: droid-office telemetry <command> [options]

Read local telemetry without starting or changing the office. Queries print one
complete JSON event per line and exit; status prints one JSON object.

  status                            Recording state, path, size and oldest event
  tail [--since 30m]                Recent events (does not follow)
  around '2026-12-16 01:05' [--window 5m]
                                    Events up to 5m before and after a time
  trace --aid <ID> | --session <ID> All retained events for an action or Factory session
  mcp [--since 7d]                  MCP requests and tool calls
  clicks [--since 7d]               UI clicks
  errors [--since 24h]              Errors and failed requests or calls

Event filters (combine to narrow any query):
  --worker <ID>  --aid <ID>  --type <type>   Exact matches, e.g. --type ui.click
  --session <ID> Match sessionId and include the local Factory JSONL path as
                 transcript (null if unavailable). Never reads the transcript.
  --since <time>  Include events at or after a timestamp or a duration ago
                  (positive whole s, m, h or d). Use local 'YYYY-MM-DD HH:mm'
                  or ISO 8601, e.g. 2026-12-16T01:05:00Z, for timestamps.

All commands:
  --home <dir> | --project <dir>    Office home or project containing .droid-office
  -h, --help                        Show this help
`;

const defaults: Record<string, string | undefined> = { status: undefined, tail: '30m', around: undefined, trace: undefined, mcp: '7d', clicks: '7d', errors: '24h' };
const units: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
function duration(text: string, flag: string): number {
  const match = /^(\d+)([smhd])$/.exec(text);
  const ms = match ? Number(match[1]) * units[match[2]] : 0;
  if (!Number.isSafeInteger(ms) || ms <= 0) throw new Error(`${flag} needs a positive duration like 30s, 5m, 24h or 7d`);
  return ms;
}
function timestamp(text: string, flag: string): number {
  const ms = Date.parse(text.replace(' ', 'T'));
  if (!/^\d{4}-\d\d-\d\d(?:$|[ T]\d\d:\d\d)/.test(text) || !Number.isFinite(ms) || new Date(text.slice(0, 10)).toISOString().slice(0, 10) !== text.slice(0, 10)) {
    throw new Error(`${flag} needs a timestamp like '2026-12-16 01:05' or 2026-12-16T01:05:00Z`);
  }
  return ms;
}
function parse(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      home: { type: 'string' },
      project: { type: 'string' },
      worker: { type: 'string' },
      session: { type: 'string' },
      aid: { type: 'string' },
      type: { type: 'string' },
      since: { type: 'string' },
      window: { type: 'string' },
    },
  });
  const [command, ...rest] = positionals;
  if (!command || !Object.hasOwn(defaults, command)) throw new Error(command ? `unknown command "${command}"` : 'missing command');
  for (const [name, value] of Object.entries(values)) if (!value.trim()) throw new Error(`--${name} needs a value`);
  if (values.home && values.project) throw new Error('choose either --home or --project');
  if (command === 'status' && (values.worker || values.aid || values.session || values.type || values.since)) throw new Error('status does not accept event filters');
  if (values.session && !SESSION_ID.test(values.session)) throw new Error('--session needs a Factory session ID, not a path');
  if (command === 'trace' && !values.aid && !values.session) throw new Error('trace requires --aid <ID> or --session <ID>');
  if (command !== 'around' && values.window) throw new Error('--window is only for around');
  if (command !== 'around' && rest.length) throw new Error(`unexpected argument "${rest[0]}"`);

  const from = values.since ?? defaults[command];
  let since = from ? (/^\d{4}-/.test(from) ? timestamp(from, '--since') : Date.now() - duration(from, '--since')) : undefined;
  let until: number | undefined;
  if (command === 'around') {
    if (rest.length !== 1) throw new Error("around requires one timestamp, e.g. '2026-12-16 01:05'");
    const at = timestamp(rest[0], 'around');
    const window = duration(values.window ?? '5m', '--window');
    since = Math.max(at - window, since ?? -Infinity);
    until = at + window;
  }
  return { command, ...values, since, until };
}

async function transcriptPath(session: string) {
  for (const dir of await readdir(DROID_SESSIONS_DIR, { withFileTypes: true }).catch(() => [])) {
    if (!dir.isDirectory()) continue;
    const file = path.join(DROID_SESSIONS_DIR, dir.name, `${session}.jsonl`);
    if ((await lstat(file).catch(() => undefined))?.isFile()) return file;
  }
  return null;
}

function isFailure({ type, d }: TelemetryEvent): boolean {
  if (type.endsWith('.error') || d.error || d.level === 'error' || d.ok === false) return true;
  if (type === 'worker.lifecycle') {
    if (d.event === 'nudge') return d.outcome === 'failed';
    return d.event === 'setup' && d.phase === 'done' && typeof d.failures === 'number' && d.failures > 0;
  }
  if (type === 'mcp.tool_call') return typeof d.outcome === 'string' && d.outcome !== 'ok';
  // The stateless Office MCP endpoint declines the client's event stream probe.
  if (type === 'mcp.request' && d.method === 'GET' && d.status === 405 && d.code === -32000) return false;
  return typeof d.status === 'number' && d.status >= 400;
}

async function* lines({ command, project, home, worker, aid, session, type, since, until }: ReturnType<typeof parse>) {
  const dataDir = telemetryDataDir(project, home);
  if (command === 'status') {
    yield `${JSON.stringify(await telemetryStatus(dataDir))}\n`;
    return;
  }
  const transcript = session ? await transcriptPath(session) : undefined;
  for await (const event of readTelemetry(dataDir, since)) {
    if (until !== undefined && Date.parse(event.at) > until) continue;
    if ((worker && worker !== event.worker) || (aid && aid !== event.aid) || (session && session !== event.sessionId) || (type && type !== event.type)) continue;
    if (command === 'mcp' && !event.type.startsWith('mcp.')) continue;
    if (command === 'clicks' && event.type !== 'ui.click') continue;
    if (command === 'errors' && !isFailure(event)) continue;
    yield `${JSON.stringify(session ? { ...event, transcript } : event)}\n`;
  }
}

export async function telemetryCommand(args: string[]): Promise<number> {
  let output: string[] | AsyncIterable<string>;
  try {
    output = !args.length || args.includes('--help') || args.includes('-h') ? [HELP] : lines(parse(args));
  } catch (err) {
    console.error(`droid-office telemetry: ${(err as Error).message}\nSee droid-office telemetry --help`);
    return 2;
  }
  try {
    // Respect backpressure and flush the final row without closing the shell's stdout.
    await pipeline(output, process.stdout, { end: false });
    await new Promise<void>((resolve, reject) => process.stdout.write('', (err) => (err ? reject(err) : resolve())));
    return args.length ? 0 : 2;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EPIPE') return 0;
    console.error(`droid-office telemetry: ${(err as Error).message}`);
    return 1;
  }
}
