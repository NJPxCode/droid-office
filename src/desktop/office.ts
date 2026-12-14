import { type ChildProcess, spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync } from 'node:fs';
import http from 'node:http';
export type PortState = 'office' | 'other' | 'free';
export type OfficeOptions = { runtime: string; cli: string; args: string[]; port: number; env: NodeJS.ProcessEnv; log: string; timeoutMs?: number; onSpawn?: (child: ChildProcess) => void };
export type Office = { url: string; child: ChildProcess; exited: Promise<number | null>; stop(keepWorkers: boolean): Promise<void> };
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
    child,
    exited,
    async stop(keepWorkers) {
      if (exitCode !== undefined) return;
      child.kill(keepWorkers ? 'SIGTERM' : 'SIGINT');
      const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
      void (await exited, clearTimeout(timer));
    },
  };
}
