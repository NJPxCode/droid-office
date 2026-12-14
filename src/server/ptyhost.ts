import { readFileSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import * as pty from '@lydell/node-pty';
import { PTY_PROTOCOL, SCROLLBACK, readMessages, type FromHost, type SpawnOpts, type ToHost } from './ptys.js';
import { ServerTerminal, setTerminalResponder } from './screen.js';
const ORPHAN_MS = 30 * 60_000;
const UNCLAIMED_MS = 30_000;
type Session = { id: string; proc: pty.IPty; term: ServerTerminal; cols: number; rows: number; title: string; attached: boolean; exitCode?: number };
const [socketPath, infoPath] = process.argv.slice(2);
const token: string = JSON.parse(readFileSync(infoPath, 'utf8')).token;
const sessions = new Map<string, Session>();
let office: net.Socket | null = null;
let stopping = false;
let idleTimer: NodeJS.Timeout | undefined;
process.title = 'droid-office-ptys';
process.on('uncaughtException', (err) => console.error('pty host:', err));
function send(msg: FromHost) {
  if (office && !office.destroyed) office.write(`${JSON.stringify(msg)}\n`);
}
function live(): number {
  let n = 0;
  for (const s of sessions.values()) if (s.exitCode === undefined) n++;
  return n;
}
const drop = (s: Session) => void void (sessions.delete(s.id), s.term.dispose());
function orphaned() {
  clearTimeout(idleTimer);
  if (!live()) process.exit(0);
  idleTimer = setTimeout(stopAll, ORPHAN_MS);
}
function stopAll() {
  void ((stopping = true), server.close());
  let n = 0;
  for (const s of sessions.values()) {
    if (s.exitCode !== undefined) continue;
    n++;
    try {
      s.proc.kill();
    } catch {
      // already gone
    }
  }
  if (!n) process.exit(0);
  setTimeout(() => process.exit(0), 3000);
}
function spawn(id: string, opts: SpawnOpts) {
  let proc: pty.IPty;
  try {
    proc = pty.spawn(opts.file, opts.args, { name: 'xterm-256color', cols: opts.cols, rows: opts.rows, cwd: opts.cwd, env: opts.env });
  } catch (err) {
    send({ t: 'exit', id, exitCode: -1, error: (err as Error).message });
    return;
  }
  const s: Session = { id, proc, term: undefined as unknown as ServerTerminal, cols: opts.cols, rows: opts.rows, title: '', attached: true };
  const term = new ServerTerminal({ cols: opts.cols, rows: opts.rows, scrollback: SCROLLBACK, onTitleChange: (title) => void (s.title = title) });
  s.term = term;
  if (opts.prelude) term.write(opts.prelude);
  setTerminalResponder(term, (reply) => {
    if (s.exitCode === undefined) {
      try {
        proc.write(reply);
      } catch {
        // exited between checks
      }
    }
  });
  void (sessions.set(id, s),
  proc.onData((data) => {
    term.write(data);
    if (s.attached) send({ t: 'data', id, data });
  }));
  proc.onExit(({ exitCode }) => {
    s.exitCode = exitCode;
    if (s.attached) void (send({ t: 'exit', id, exitCode }), drop(s));
    if (stopping ? !live() : !office && !live()) process.exit(0);
  });
  send({ t: 'spawned', id, pid: proc.pid });
}
function attach(id: string) {
  const s = sessions.get(id);
  if (!s || s.exitCode !== undefined) {
    if (s) drop(s);
    send({ t: 'gone', id });
    return;
  }
  s.attached = true;
  const snapshot = s.term.checkpoint();
  send({ t: 'attached', id, pid: s.proc.pid, cols: s.cols, rows: s.rows, title: s.title, snapshot });
}
function onMessage(msg: ToHost) {
  switch (msg.t) {
    case 'spawn':
      if (!stopping && !sessions.has(msg.id)) spawn(msg.id, msg.opts);
      break;
    case 'attach':
      attach(msg.id);
      break;
    case 'write':
      sessions.get(msg.id)?.proc.write(msg.data);
      break;
    case 'resize': {
      const s = sessions.get(msg.id);
      if (!s || s.exitCode !== undefined) break;
      try {
        void (s.proc.resize(msg.cols, msg.rows), s.term.resize(msg.cols, msg.rows), (s.cols = msg.cols), (s.rows = msg.rows));
        if (s.attached) send({ t: 'resized', id: msg.id, cols: msg.cols, rows: msg.rows });
      } catch {
        // exited between checks
      }
      break;
    }
    case 'kill': {
      const s = sessions.get(msg.id);
      if (!s) break;
      if (s.exitCode !== undefined) drop(s);
      else {
        try {
          s.proc.kill();
        } catch {
          // already gone
        }
      }
      break;
    }
    case 'stop':
      stopAll();
      break;
  }
}
const server = net.createServer((sock) => {
  let authed = false;
  sock.on('error', () => {});
  readMessages(sock, (msg: ToHost) => {
    if (authed) {
      if (office === sock) onMessage(msg);
      return;
    }
    if (msg.t !== 'hello' || !safeEq(String(msg.token ?? ''), token)) {
      sock.destroy();
      return;
    }
    authed = true;
    if (office && office !== sock) office.destroy();
    void ((office = sock), clearTimeout(idleTimer));
    for (const s of sessions.values()) s.attached = false;
    send({ t: 'ready', version: PTY_PROTOCOL, sessions: [...sessions.keys()] });
  });
  sock.on('close', () => {
    if (office !== sock) return;
    office = null;
    for (const s of sessions.values()) s.attached = false;
    if (!stopping) orphaned();
  });
});
const taken = await new Promise<boolean>((resolve) => {
  const probe = net.createConnection(socketPath);
  void (probe.on('connect', () => void (probe.destroy(), resolve(true))), probe.on('error', () => resolve(false)));
});
if (taken) process.exit(0);
try {
  unlinkSync(socketPath);
} catch {
  // none
}
process.umask(0o077);
server.listen(socketPath);
idleTimer = setTimeout(() => {
  if (!office && !live()) process.exit(0);
}, UNCLAIMED_MS);
function safeEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
