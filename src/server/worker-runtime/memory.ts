import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { SubagentSettings } from '../../shared/protocol.js';
import { officeSays } from '../../shared/prompts.js';
import { readLiveScreen, screenMessages } from '../../shared/thread-live.js';
import type { TrackedTerminalPosition } from '@wterm/core';
import { screenBuffer } from '../history.js';
import type { ServerTerminal } from '../screen.js';

export type MemoryMode = NonNullable<SubagentSettings['memoryChecks']>;
export const MEMORY_REMINDER = officeSays(
  'If you are still blocked on access, credentials, a location, ownership or how to proceed, check memory for that specific issue. Respect permissions and keep secrets private. Ignore this if resolved or inapplicable.',
);

const program = `import fcntl, json, subprocess, sys
sys.path.insert(0, sys.argv[1])
import decider
resident = (decider.ROOT / ".office.lock").open("a")
fcntl.flock(resident, fcntl.LOCK_EX | fcntl.LOCK_NB)
with decider.exclusive():
    agent = decider.load()
    decider.decide("Ready.", agent)
print("ready")
for line in sys.stdin:
    admitted = False
    try:
        with decider.exclusive():
            admitted = True
            answer = decider.decide(json.loads(line), agent)
    except (OSError, MemoryError, subprocess.SubprocessError):
        if admitted:
            raise
        answer = False
    print("remind" if answer else "ok")`;

// Share the queue across all floors. The local runtime also checks machine
// pressure and takes an interprocess lock before it imports MLX.
export class MemoryDecisions {
  private pending = 0;
  private tail = Promise.resolve();
  constructor(private readonly score: (text: string) => Promise<boolean>) {}

  submit(text: string, current: () => boolean, steer: () => void) {
    if (this.pending >= 8) return;
    this.pending++;
    const deadline = Date.now() + 2000;
    this.tail = this.tail
      .then(async () => {
        try {
          if (current() && Date.now() < deadline && (await this.score(text)) && Date.now() < deadline && current()) steer();
        } finally {
          this.pending--;
        }
      })
      .catch(() => {});
    return this.tail;
  }
}

export class MemoryChecks {
  mode: MemoryMode = 'off';
  private child?: ChildProcess;
  private stopping = false;
  private retry?: NodeJS.Timeout;
  private answer?: (positive: boolean) => void;
  private readonly runtime: string;
  private readonly python: string;
  readonly decisions = new MemoryDecisions((text) => this.score(text));

  constructor(private readonly home: string) {
    this.runtime = path.join(home, '.factory', 'memcheck');
    this.python = path.join(this.runtime, '.venv', 'bin', 'python');
  }

  get installed() {
    return existsSync(this.python) && existsSync(path.join(this.runtime, 'decider.py'));
  }

  setMode(mode: MemoryMode) {
    this.mode = mode;
    if (mode === 'off') {
      clearTimeout(this.retry);
      this.retry = undefined;
      this.stopping = !!this.child;
      this.child?.kill('SIGKILL');
      return;
    }
    if (this.child || this.retry || !this.installed) return;
    const child = spawn(this.python, ['-I', '-u', '-c', program, this.runtime], { cwd: this.runtime, env: { HOME: this.home, PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'ignore'] });
    this.child = child;
    const kill = () => child.kill('SIGKILL');
    const startup = setTimeout(kill, 3500).unref();
    child.once('error', kill);
    child.stdin.on('error', kill);
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (line === 'ready') clearTimeout(startup);
      else if (line === 'ok' || line === 'remind') this.answer?.(line === 'remind');
    });
    child.once('close', () => {
      clearTimeout(startup);
      this.answer?.(false);
      this.child = undefined;
      if (this.stopping) {
        this.stopping = false;
        this.setMode(this.mode);
      } else if (this.mode !== 'off') {
        this.retry = setTimeout(() => {
          this.retry = undefined;
          this.setMode(this.mode);
        }, 15_000).unref();
      }
    });
  }

  private score(text: string): Promise<boolean> {
    const child = this.child;
    if (!child?.stdin || child.killed) return Promise.resolve(false);
    // Exactly one request can be in flight. Kill a stalled process so a late
    // response cannot be mistaken for the next worker's decision.
    return new Promise((resolve) => {
      const timeout = setTimeout(() => child.kill('SIGKILL'), 1500).unref();
      this.answer = (positive) => {
        clearTimeout(timeout);
        this.answer = undefined;
        resolve(positive && !child.killed);
      };
      const input = text.length > 32768 ? `${text.slice(0, 16384)}\n${text.slice(-16383)}` : text;
      child.stdin?.write(`${JSON.stringify(input)}\n`);
    });
  }
}

export function emptyComposer(rows: string[]) {
  let line = rows.length - 1;
  while (line >= 0 && !/^\s*│\s?[>›]/.test(rows[line])) line--;
  return line >= 0 && /^\s*│\s?[>›]\s*(?:Enter to steer · Ctrl\+Enter to queue)?\s*│\s*$/.test(rows[line]) && /^\s*╰─+╯\s*$/.test(rows[line + 1] ?? '');
}

export class ReplyTracker {
  private newest = -1;
  private anchor?: TrackedTerminalPosition;
  private candidate = '';
  private since = 0;
  constructor(private readonly core?: ServerTerminal['core']) {}

  dispose() {
    this.anchor?.dispose();
  }

  read(rows: string[], base: number, mode: MemoryMode, now: number, baseline = false) {
    const screen = readLiveScreen(rows);
    const ready: { text: string; thought: boolean }[] = [];
    if (screen.side) return { ready, pending: false, streaming: false };
    let pending = false;
    let streaming = false;
    // A tracked row follows scrollback eviction even when consecutive replies are identical.
    if (this.anchor) this.newest = this.anchor.resolve()?.row ?? -1;
    const previous = this.newest;
    for (const block of screenMessages(screen.transcript)) {
      const row = base + block.row;
      const thought = block.kind === 'thinking';
      if (row <= this.newest) continue;
      if (!baseline && mode !== 'off' && (!thought || mode === 'thoughts')) {
        if (!block.closed) {
          if (!block.text || screen.working === (thought ? 'thinking' : 'streaming_assistant_message')) {
            streaming = true;
            continue;
          }
          const signature = block.kind + block.text;
          if (signature !== this.candidate) {
            this.candidate = signature;
            this.since = now;
          }
          if (now - this.since < 240) {
            pending = true;
            continue;
          }
        }
        if (block.text) ready.push({ text: block.text, thought });
      }
      this.newest = row;
      this.candidate = '';
    }
    if (previous !== this.newest) {
      this.anchor?.dispose();
      this.anchor = this.core?.trackPosition?.({ row: this.newest, col: 0 }) ?? undefined;
    }
    return { ready, pending, streaming };
  }
}

export function watchReplies(term: ServerTerminal, checks: MemoryChecks, valid: () => boolean, enabled: () => boolean, steer: () => void, epoch: () => number) {
  let tracker = new ReplyTracker(term.core);
  let timer: NodeJS.Timeout | undefined;
  let streaming = false;
  let suffix = '';
  const schedule = () => {
    timer ??= setTimeout(sample, 90).unref();
  };
  function sample(baseline = false) {
    timer = undefined;
    if (!valid()) return;
    // Include scrollback so a tool panel following a reply in the same PTY
    // write cannot push its marker off the top before the first sample.
    const buf = screenBuffer(term.screenView('normal'));
    const start = Math.max(0, buf.length - 160);
    const rows = Array.from({ length: buf.length - start }, (_, i) => buf.getLine(start + i)?.translateToString(true) ?? '');
    const result = tracker.read(rows, start, enabled() ? checks.mode : 'off', Date.now(), baseline);
    streaming = result.streaming;
    for (const { text, thought } of result.ready) {
      const input = epoch();
      const active = () => valid() && enabled() && epoch() === input && checks.mode !== 'off' && (!thought || checks.mode === 'thoughts');
      void checks.decisions.submit(text, active, steer);
    }
    if (result.pending) schedule();
  }
  function dispose() {
    clearTimeout(timer);
    tracker.dispose();
  }
  sample(true);
  return {
    dispose,
    write(data: string) {
      const chunk = suffix + data;
      suffix = chunk.slice(-8);
      if (streaming || chunk.includes('⛬') || chunk.includes('Thinking:')) schedule();
    },
    resize() {
      dispose();
      tracker = new ReplyTracker(term.core);
      sample(true);
    },
  };
}
