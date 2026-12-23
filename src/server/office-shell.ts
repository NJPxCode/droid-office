import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { OFFICE_SHELL_ID } from '../shared/office-shell.js';
import type { TerminalCheckpoint, TerminalSnapshot } from '../shared/terminal-snapshot.js';
import { DropStore } from './drops.js';
import { periodicTail, plainTail, terminalTail } from './history.js';
import { type PtyHost, SCROLLBACK, type Pty } from './ptys.js';
import { ServerTerminal, setTerminalResponder } from './screen.js';
import { interactiveShell } from './shell-integration.js';
import { snapshotScreen, type ScreenFrame } from './screen-frame.js';
import { childEnv, DEFAULT_COLS, DEFAULT_ROWS, defaultShell } from './workers.js';
const COLS = DEFAULT_COLS;
const ROWS = DEFAULT_ROWS;
const SCREEN_INTERVAL_MS = 250;
const KEYFRAME_MS = 8000;
const SAVE_SCROLLBACK_MS = 15_000;
const FAST_EXIT_MS = 1000;
export type ShellFrame = ScreenFrame;
export type ShellEvents = { previewNeeded?(): boolean; screen(frame: ShellFrame): unknown; data(data: string, connectionIds: string[]): void; resize?(cols: number, rows: number, targets: string[]): void };
export class OfficeShell {
  terminalContext(): { cwd: string; pid?: number } {
    return { cwd: this.dir, pid: this.pty?.pid };
  }
  private pty?: Pty;
  private term?: ServerTerminal;
  private cols = COLS;
  private rows = ROWS;
  private requestedSize?: { cols: number; rows: number };
  private readonly subscribers = new Set<string>();
  private screenDirty = false;
  private lastLines: string[] = [];
  private keyframeAt = 0;
  private needsKeyframe = false;
  private closing = false;
  private started = false;
  private spawnedAt = 0;
  private fails = 0;
  private restartTimer?: NodeJS.Timeout;
  private screenTimer?: NodeJS.Timeout;
  private keyframeTimer?: NodeJS.Timeout;
  private saveTimer?: NodeJS.Timeout;
  private saveGeneration = 0;
  private readonly statePath: string;
  private readonly scrollPath: string;
  private readonly drops: DropStore;
  constructor(
    private readonly dir: string,
    dataDir: string,
    private readonly host: PtyHost,
    private readonly events: ShellEvents,
    private readonly shellIntegration: () => boolean = () => true,
  ) {
    void ((this.statePath = path.join(dataDir, 'shell.json')), (this.scrollPath = path.join(dataDir, 'shell.ansi')), (this.drops = new DropStore(dataDir)));
  }
  async start() {
    if (this.started || this.closing) return;
    this.started = true;
    const saved = this.loadState();
    if (saved?.ptyId) {
      const adopted = await this.host.attach(saved.ptyId);
      if (adopted && !this.closing) {
        void ((this.cols = adopted.cols || this.cols), (this.rows = adopted.rows || this.rows), this.openTerm(adopted.snapshot), this.follow(adopted.pty), this.saveState());
        return;
      }
    }
    const before = this.loadScroll();
    this.spawn(before ? `${before}\r\n` : undefined);
  }
  shutdown(keep: boolean) {
    if (this.closing) return;
    void ((this.closing = true), clearTimeout(this.screenTimer), clearTimeout(this.keyframeTimer), clearTimeout(this.saveTimer), clearTimeout(this.restartTimer), (this.screenTimer = undefined), (this.keyframeTimer = undefined));
    void ((this.saveTimer = undefined), this.saveScrollback(true));
    if (keep && this.pty?.id) {
      void (this.saveState(), (this.pty = undefined), this.term?.dispose());
      return;
    }
    try {
      this.pty?.kill();
    } catch {
      // already gone
    }
    void ((this.pty = undefined), this.term?.dispose(), this.saveState());
  }
  fullScreen(): ShellFrame | null {
    if (!this.term) return null;
    if (this.screenDirty) this.lastLines = [];
    const frame = snapshotScreen(this.term, []);
    return frame ? { ...frame, full: true } : null;
  }
  attach(clientId: string): TerminalSnapshot | undefined {
    if (!this.term) return undefined;
    const shared = [...this.subscribers].some((id) => id !== clientId);
    return this.subscribers.add(clientId), { ...this.term.checkpoint(), shared };
  }
  detach(clientId: string) {
    this.subscribers.delete(clientId);
  }
  write(data: string) {
    this.pty?.write(data);
  }
  tail(lines: number): string | undefined {
    return this.term ? plainTail(this.term, lines) : undefined;
  }
  resize(cols: number, rows: number) {
    if (!this.pty || !this.term) return;
    void ((cols = clamp(Math.floor(cols), 20, 400)), (rows = clamp(Math.floor(rows), 5, 200)));
    const cur = this.requestedSize ?? { cols: this.cols, rows: this.rows };
    if (cols === cur.cols && rows === cur.rows) return;
    this.requestedSize = { cols, rows };
    try {
      this.pty.resize(cols, rows);
      if (!this.pty.onResize) {
        void ((this.cols = cols), (this.rows = rows), (this.requestedSize = undefined), this.term.resize(cols, rows));
        if (this.subscribers.size) this.events.resize?.(cols, rows, [...this.subscribers]);
        void (this.markDirty(), (this.lastLines = []), this.saveState());
      }
    } catch {
      // it may have exited between the checks
    }
  }
  drop(name: string, type: string, body: Buffer): string | undefined {
    return this.drops.save(OFFICE_SHELL_ID, name, type, body);
  }
  private spawn(prelude?: string) {
    if (this.closing) return;
    this.openTerm(prelude);
    const shell = defaultShell();
    const args = process.platform === 'win32' && !process.env.SHELL ? [] : ['-l'];
    const env = childEnv();
    void ((env.TERM = 'xterm-256color'), (env.COLORTERM = 'truecolor'));
    let proc: Pty;
    try {
      proc = this.host.spawn({ ...interactiveShell(shell, args, this.shellIntegration()), cwd: this.dir, env, cols: this.cols, rows: this.rows, prelude });
    } catch (err) {
      void (this.fails++, this.note(`\r\n\x1b[31mFailed to start the shell: ${(err as Error).message}\x1b[0m\r\n`), (this.restartTimer = setTimeout(() => this.respawn(), this.fails > 4 ? 10_000 : 2000)));
      this.restartTimer.unref?.();
      return;
    }
    void (this.follow(proc), this.saveState());
  }
  private respawn() {
    if (this.closing) return;
    const before = this.term ? terminalTail(this.term, SCROLLBACK) : this.loadScroll();
    this.spawn(before ? `${before}\r\n` : undefined);
  }
  private openTerm(initial?: string | TerminalCheckpoint) {
    const term = new ServerTerminal({ cols: this.cols, rows: this.rows, scrollback: SCROLLBACK, onWriteParsed: () => void this.markDirty() });
    void (this.term?.dispose(), (this.term = term), (this.requestedSize = undefined), (this.lastLines = []), (this.needsKeyframe = false), clearTimeout(this.keyframeTimer), (this.keyframeTimer = undefined), this.markDirty());
    if (typeof initial === 'string') term.write(initial);
    else if (initial) term.restore(initial);
  }
  private follow(proc: Pty) {
    void ((this.pty = proc), (this.spawnedAt = Date.now()));
    if (!proc.id && this.term)
      setTerminalResponder(this.term, (reply) => {
        if (this.pty === proc) proc.write(reply);
      });
    proc.onResize?.((cols, rows) => {
      if (this.pty !== proc || !this.term) return;
      void ((this.cols = cols), (this.rows = rows));
      if (this.requestedSize && this.requestedSize.cols === cols && this.requestedSize.rows === rows) this.requestedSize = undefined;
      void (this.term.resize(cols, rows), this.markDirty(), (this.lastLines = []));
      if (this.subscribers.size) this.events.resize?.(cols, rows, [...this.subscribers]);
      this.saveState();
    });
    proc.onData((data) => {
      void (this.term?.write(data), this.markDirty(), this.markUnsaved(), (this.fails = 0));
      if (this.subscribers.size) this.events.data(data, [...this.subscribers]);
    });
    proc.onExit(({ exitCode }) => {
      if (this.pty !== proc || this.closing) return;
      this.pty = undefined;
      const fast = Date.now() - this.spawnedAt < FAST_EXIT_MS;
      void ((this.fails = fast ? this.fails + 1 : 0), this.note(`\r\n\x1b[2m[shell exited with code ${exitCode} — starting another]\x1b[0m\r\n`));
      const wait = this.fails > 4 ? 10_000 : fast ? FAST_EXIT_MS : 200;
      void ((this.restartTimer = setTimeout(() => this.respawn(), wait)), this.restartTimer.unref?.());
    });
  }
  private note(text: string) {
    void (this.term?.write(text), this.markDirty(), this.markUnsaved());
    if (this.subscribers.size) this.events.data(text, [...this.subscribers]);
  }
  private markDirty() {
    this.screenDirty = true;
    if (this.closing || this.screenTimer) return;
    this.screenTimer = setTimeout(() => void ((this.screenTimer = undefined), this.flush()), SCREEN_INTERVAL_MS);
  }
  private markUnsaved() {
    if (this.closing || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.saveScrollback(false);
    }, SAVE_SCROLLBACK_MS);
  }
  private flush() {
    if (!this.term || this.closing) return;
    const now = Date.now();
    if (this.needsKeyframe && now - this.keyframeAt > KEYFRAME_MS) void ((this.keyframeAt = now), (this.needsKeyframe = false), (this.lastLines = []), (this.screenDirty = true));
    if (!this.screenDirty) return;
    this.screenDirty = false;
    if (this.events.previewNeeded?.() === false) {
      if (this.lastLines.length) this.lastLines = [];
      return;
    }
    const frame = snapshotScreen(this.term, this.lastLines);
    if (frame) {
      if (frame.full) this.keyframeAt = now;
      if (this.events.screen(frame) === true) {
        this.needsKeyframe = true;
        if (!this.keyframeTimer) this.keyframeTimer = setTimeout(() => void ((this.keyframeTimer = undefined), this.flush()), KEYFRAME_MS + 25);
      }
    }
  }
  private saveState() {
    try {
      writeFileSync(this.statePath, JSON.stringify({ ptyId: this.pty?.id, cols: this.cols, rows: this.rows }), { mode: 0o600 });
    } catch {
      // disk trouble shouldn't take the floor down
    }
  }
  private loadState(): { ptyId?: string; cols?: number; rows?: number } | undefined {
    try {
      if (!existsSync(this.statePath)) return undefined;
      const saved = JSON.parse(readFileSync(this.statePath, 'utf8')) as { ptyId?: unknown; cols?: unknown; rows?: unknown };
      if (typeof saved.cols === 'number') this.cols = clamp(Math.floor(saved.cols), 20, 400);
      if (typeof saved.rows === 'number') this.rows = clamp(Math.floor(saved.rows), 5, 200);
      return { ptyId: typeof saved.ptyId === 'string' ? saved.ptyId : undefined, cols: this.cols, rows: this.rows };
    } catch {
      return undefined;
    }
  }
  private async saveScrollback(shutdown: boolean) {
    const term = this.term;
    if (!term) return;
    const generation = ++this.saveGeneration;
    try {
      const data = shutdown ? terminalTail(term, SCROLLBACK) : await periodicTail(term, SCROLLBACK);
      if (generation !== this.saveGeneration || term !== this.term) return;
      if (data) writeFileSync(this.scrollPath, data, { mode: 0o600 });
      else rmSync(this.scrollPath, { force: true });
    } catch {
      // disk trouble shouldn't take the floor down
    }
  }
  private loadScroll(): string | undefined {
    try {
      return existsSync(this.scrollPath) ? readFileSync(this.scrollPath, 'utf8') : undefined;
    } catch {
      return undefined;
    }
  }
}
function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}
