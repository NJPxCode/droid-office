import type { SubagentSettings } from '../../shared/protocol.js';
import { officeSays } from '../../shared/prompts.js';
import { readLiveScreen, screenMessages } from '../../shared/thread-live.js';
import type { TrackedTerminalPosition } from '@wterm/core';
import { screenBuffer } from '../history.js';
import type { ServerTerminal } from '../screen.js';
import { callGeminiDecisions, type GeminiDecisionsStore } from '../gemini-decisions.js';
import { memoryQuestions, remoteReminder } from './memory-policy.js';

export type MemoryMode = NonNullable<SubagentSettings['memoryChecks']>;
export const MEMORY_REMINDER = officeSays('If you are still blocked or relying on an assumption about access, configuration, ownership or how to proceed, check memory for that specific issue. Ignore this if you are not blocked.');

const GEMINI_TIMEOUT_MS = 2500;

export class MemoryDecisions {
  private pending = 0;
  private tail = Promise.resolve();
  constructor(
    private readonly score: (text: string) => Promise<boolean>,
    private readonly session?: () => AbortSignal,
  ) {}

  submit(text: string, current: () => boolean, steer: () => void) {
    if (this.pending >= 8) return;
    this.pending++;
    const signal = this.session?.();
    const deadline = Date.now() + 500 + GEMINI_TIMEOUT_MS;
    const active = () => !signal?.aborted && current() && Date.now() < deadline;
    this.tail = this.tail
      .then(async () => {
        try {
          if (active() && (await this.score(text)) && active()) steer();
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
  private apiKey?: string;
  private session = new AbortController();
  readonly decisions = new MemoryDecisions(
    (text) => this.score(text),
    () => this.session.signal,
  );

  constructor(private readonly gemini?: Pick<GeminiDecisionsStore, 'apiKey' | 'rejected'>) {}

  get signal() {
    return this.session.signal;
  }

  connectionChanged() {
    this.setMode(this.mode);
  }

  setMode(mode: MemoryMode) {
    const apiKey = mode !== 'off' && !this.gemini?.rejected() ? this.gemini?.apiKey() : undefined;
    const reset = mode !== this.mode || this.apiKey !== apiKey;
    this.mode = mode;
    this.apiKey = apiKey;
    if (reset) {
      const previous = this.session;
      this.session = new AbortController();
      previous.abort();
    }
  }

  private async score(text: string): Promise<boolean> {
    if (this.mode === 'off') return false;
    const apiKey = this.apiKey;
    if (!apiKey || this.gemini?.apiKey() !== apiKey || this.gemini.rejected()) return false;
    return callGeminiDecisions({ apiKey, input: text, questions: memoryQuestions, timeoutMs: GEMINI_TIMEOUT_MS, signal: this.signal }).then(
      (r) => r.ok && !r.blockedReason && this.gemini?.apiKey() === apiKey && !this.gemini.rejected() && remoteReminder(text, r.answers),
    );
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

  nextRow() {
    return (this.anchor ? (this.anchor.resolve()?.row ?? -1) : this.newest) + 1;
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
  let resizedUntil = 0;
  let reprinting = false;
  const schedule = () => {
    timer ??= setTimeout(() => (reprinting ? reset() : sample()), 90).unref();
  };
  function sample(baseline = false) {
    timer = undefined;
    if (!valid()) return;
    // Start after the last completed marker, not a fixed distance from the
    // bottom: a long reply or tool panel can fill the whole viewport.
    const buf = screenBuffer(term.screenView('normal'));
    const start = Math.min(buf.length, tracker.nextRow());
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
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    reprinting = false;
    suffix = '';
    tracker.dispose();
    tracker = new ReplyTracker(term.core);
    sample(true);
  }
  function changed() {
    reset();
    checks.signal.addEventListener('abort', changed, { once: true });
  }
  checks.signal.addEventListener('abort', changed, { once: true });
  sample(true);
  return {
    dispose() {
      clearTimeout(timer);
      tracker.dispose();
      checks.signal.removeEventListener('abort', changed);
    },
    write(data: string) {
      const chunk = suffix + data;
      suffix = chunk.slice(-8);
      // SIGWINCH can cause a delayed clear and replay after the PTY resize.
      if (Date.now() < resizedUntil && (reprinting || chunk.includes('\x1b[2J') || chunk.includes('\x1b[3J'))) {
        reprinting = true;
        clearTimeout(timer);
        timer = undefined;
      }
      if (reprinting || streaming || chunk.includes('⛬') || chunk.includes('Thinking:')) schedule();
    },
    resize() {
      reset();
      resizedUntil = Date.now() + 1000;
    },
  };
}
