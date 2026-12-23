import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync } from 'node:fs';
import http from 'node:http';
export type PortState = 'office' | 'other' | 'free';
export type OfficeOptions = { runtime: string; cli: string; args: string[]; port: number; env: NodeJS.ProcessEnv; log: string; timeoutMs?: number; onSpawn?: (child: ChildProcess) => void };
export type Office = { url: string; exited: Promise<number | null>; stop(keepWorkers: boolean): Promise<void> };
export type OwnOfficeOptions = { port: number; runtime: string; cli: string; pollMs?: number };
const STOP_GRACE_MS = 8000;
const CHECKOUT_GRACE_MS = 90_000;
// A second signal tells the daemon to exit immediately, even during checkout rollback.
function stopOnce(stop: Office['stop']): Office['stop'] {
  let pending: Promise<void> | undefined;
  return (keepWorkers) => (pending ??= stop(keepWorkers));
}
export function officeRestarter(stop: Office['stop'], open: () => Promise<void>, blocked: () => boolean) {
  let restarting = false;
  return async (changeFolder?: () => Promise<boolean>) => {
    if (restarting || blocked()) return;
    restarting = true;
    try {
      if (changeFolder && (!(await changeFolder()) || blocked())) return;
      await stop(!changeFolder);
      if (!blocked()) await open();
    } finally {
      restarting = false;
    }
  };
}
// Windows can outlive an office restart. Send only to the current app-spawned daemon; it owns the opt-in.
let errorTarget: ChildProcess | undefined;
export function forwardDesktopErrors(child: ChildProcess) {
  errorTarget = child;
  child.once('disconnect', () => {
    if (errorTarget === child) errorTarget = undefined;
  });
}
export function reportDesktopError(surface: 'mac' | 'mac-companion', kind: string, failure: string | { reason: string; exitCode: number }, cause?: unknown) {
  if (!errorTarget?.connected) return;
  try {
    const reason = typeof failure === 'string' ? failure : `${failure.reason} (exit ${failure.exitCode})`;
    const stack = cause instanceof Error ? cause.stack : undefined;
    errorTarget.send({ t: 'desktop.error', surface, kind, reason, ...(stack ? { stack } : {}) }, () => {});
  } catch {
    // A closing IPC channel must not interrupt recovery or startup failure handling.
  }
}
export const probePort = (port: number, timeoutMs = 1500): Promise<PortState> =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: timeoutMs }, (res) => {
      let body = '';
      void (res.setEncoding('utf8'),
      res.on('data', (c: string) => {
        body += c;
        if (body.length > 64 * 1024) res.destroy();
      }));
      res.on('close', () => resolve(res.statusCode === 200 && body.includes('<title>Droid Office</title>') ? 'office' : 'other'));
    });
    void (req.on('timeout', () => req.destroy(new Error('timeout'))), req.on('error', (err: NodeJS.ErrnoException) => resolve(err.code === 'ECONNREFUSED' ? 'free' : 'other')));
  });
export async function fetchStatus(url: string, timeoutMs = 1500): Promise<unknown> {
  try {
    const res = await fetch(new URL('api/status', url), { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? await res.json() : undefined;
  } catch {
    return undefined;
  }
}
const output = (file: string, args: string[]): Promise<string | undefined> => new Promise((resolve) => void execFile(file, args, { timeout: 3000 }, (err, stdout) => resolve(err ? undefined : stdout)));
export const isOwnOffice = (command: string, runtime: string, cli: string): boolean => command === `${runtime} ${cli}` || command.startsWith(`${runtime} ${cli} `);
// An office this app started can outlive it (a crash, or an older app that left it running), and the next launch finds it already listening.
export async function ownOffice(o: OwnOfficeOptions): Promise<Office | undefined> {
  const pid = Number((await output('lsof', ['-nP', '-t', `-iTCP:${o.port}`, '-sTCP:LISTEN']))?.trim().split('\n')[0]);
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  const command = (await output('ps', ['-ww', '-o', 'command=', '-p', String(pid)]))?.trim();
  if (!command || !isOwnOffice(command, o.runtime, o.cli)) return undefined;
  let gone = false;
  const exited = new Promise<number | null>((resolve) => {
    const timer = setInterval(() => {
      try {
        process.kill(pid, 0);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EPERM') void (clearInterval(timer), (gone = true), resolve(null));
      }
    }, o.pollMs ?? 500);
  });
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(pid, name);
    } catch {
      // already gone
    }
  };
  return {
    url: `http://localhost:${o.port}/`,
    exited,
    stop: stopOnce(async (keepWorkers) => {
      if (gone) return;
      signal(keepWorkers ? 'SIGTERM' : 'SIGINT');
      // An orphan has no IPC channel to tell us it is draining hires.
      const timer = setTimeout(() => signal('SIGKILL'), CHECKOUT_GRACE_MS);
      void (await exited, clearTimeout(timer));
    }),
  };
}
export function logTail(file: string, lines = 12): string {
  try {
    return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
}
export async function startOffice(o: OfficeOptions): Promise<Office> {
  const out = openSync(o.log, 'w', 0o600);
  let child: ChildProcess;
  try {
    child = spawn(o.runtime, [o.cli, ...o.args], { env: { ...o.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: o.onSpawn ? ['ignore', out, out, 'ipc'] : ['ignore', out, out] });
  } finally {
    closeSync(out);
  }
  let exitCode: number | null | undefined;
  const exited = new Promise<number | null>((resolve) => void (child.once('exit', (code, signal) => resolve((exitCode = code ?? (signal ? null : 0)))), child.once('error', () => resolve((exitCode = null)))));
  try {
    o.onSpawn?.(child);
  } catch (err) {
    void (child.kill('SIGKILL'), await exited);
    throw err;
  }
  let wakePoll: (() => void) | undefined;
  const onChildMsg = (msg: unknown) => {
    if (msg && typeof msg === 'object' && (msg as { t?: unknown }).t === 'office.listening') wakePoll?.();
  };
  child.on('message', onChildMsg);
  const deadline = Date.now() + (o.timeoutMs ?? 90_000);
  let waitMs = 20;
  try {
    while (exitCode === undefined) {
      if ((await probePort(o.port)) === 'office') break;
      if (Date.now() > deadline) {
        child.kill('SIGKILL');
        throw new Error(`the office didn't open on port ${o.port} in time.\n\n${logTail(o.log)}`);
      }
      const sleepMs = Math.min(waitMs, Math.max(10, deadline - Date.now()));
      waitMs = Math.min(250, waitMs * 2);
      await new Promise<void>((r) => {
        const timer = setTimeout(() => void ((wakePoll = undefined), r()), sleepMs);
        wakePoll = () => void (clearTimeout(timer), (wakePoll = undefined), r());
      });
    }
  } finally {
    child.off('message', onChildMsg);
  }
  if (exitCode !== undefined) throw new Error(`the office stopped as it started (exit ${exitCode ?? 'signal'}).\n\n${logTail(o.log)}`);
  return {
    url: `http://localhost:${o.port}/`,
    exited,
    stop: stopOnce(async (keepWorkers) => {
      if (exitCode !== undefined) return;
      const force = () => child.kill('SIGKILL');
      let timer = setTimeout(force, STOP_GRACE_MS);
      const draining = (msg: unknown) => {
        if (!msg || typeof msg !== 'object' || !('t' in msg) || msg.t !== 'office.drainingHires') return;
        // Allow Git's 60s checkout timeout plus rollback, without delaying an ordinary quit.
        child.off('message', draining);
        clearTimeout(timer);
        timer = setTimeout(force, CHECKOUT_GRACE_MS);
      };
      child.on('message', draining);
      child.kill(keepWorkers ? 'SIGTERM' : 'SIGINT');
      await exited;
      child.off('message', draining);
      clearTimeout(timer);
    }),
  };
}
