import { threadContextUsage, type ThreadContextUsage, type ThreadLiveWorking } from '../../shared/thread-live.js';
import { retryLabel } from '../thread-live.js';
import { record } from './cloud-stream-messages.js';

const RETRY_CLEAR = new Set([
  'assistant_text_delta',
  'thinking_text_delta',
  'create_message',
  'tool_call',
  'tool_result',
  'tool_progress_update',
  'tool_execution_phase_changed',
  'droid_working_state_changed',
  'agent_turn_completed',
  'error',
]);
const SAMPLE_INTERVAL = 15_000;
const CONTEXT_TTL = 60_000;
const RETRY_TTL = 120_000;

export class CloudThreadLive {
  private retry?: string;
  private retryTimer?: NodeJS.Timeout;
  private working?: ThreadLiveWorking;
  private completed?: string;
  private context?: ThreadContextUsage;
  private expiry?: NodeJS.Timeout;
  private wake?: NodeJS.Timeout;
  private nextSample = 0;
  private dirty = true;
  private pending = false;
  private generation = 0;
  private closed = false;

  constructor(
    private now: () => number,
    private changed: () => void,
  ) {}

  state(value: unknown) {
    const compacting = this.working === 'compacting_conversation';
    this.working = value === 'thinking' || value === 'streaming_assistant_message' || value === 'executing_tool' || value === 'compacting_conversation' ? value : undefined;
    if (value === 'idle' || compacting !== (this.working === 'compacting_conversation')) this.invalidate();
  }

  notify(n: Record<string, unknown>) {
    if (typeof n.type !== 'string') return;
    const turn = typeof n.turnId === 'string' ? n.turnId : undefined;
    if (n.type === 'llm_retry') {
      if (turn && turn === this.completed) return;
      this.clearRetry();
      this.retry = retryLabel(n.attempt, n.reason);
      this.retryTimer = setTimeout(() => {
        this.clearRetry();
        this.changed();
      }, RETRY_TTL).unref();
      this.changed();
      return;
    }
    if (n.type === 'create_message' && record(n.message).sessionRename !== undefined) return;
    if (this.retry && RETRY_CLEAR.has(n.type)) {
      this.clearRetry();
      this.changed();
    }
    if (n.type === 'agent_turn_completed') {
      this.completed = turn;
      this.state('idle');
    } else if (n.type === 'droid_working_state_changed') this.state(n.newState);
    else if (n.type === 'settings_updated' || (n.type === 'create_message' && record(n.message).role === 'user')) {
      this.invalidate();
      this.changed();
    } else if (n.type === 'tool_result' || n.type === 'create_message') this.dirty = true;
  }

  read(sample?: () => Promise<unknown>) {
    if (sample && this.dirty && !this.pending) {
      const delay = this.nextSample - this.now();
      if (delay <= 0) void this.sample(sample);
      else
        this.wake ??= setTimeout(() => {
          this.wake = undefined;
          this.changed();
        }, delay).unref();
    }
    return { retry: this.retry, context: this.context, ...(this.working ? { working: this.working } : {}) };
  }

  close() {
    this.closed = true;
    this.clearRetry();
    this.invalidate();
  }

  private clearRetry() {
    clearTimeout(this.retryTimer);
    this.retry = undefined;
  }

  private invalidate() {
    clearTimeout(this.expiry);
    clearTimeout(this.wake);
    this.wake = undefined;
    this.generation++;
    this.context = undefined;
    this.dirty = true;
  }

  private async sample(read: () => Promise<unknown>) {
    const generation = this.generation;
    this.pending = true;
    this.dirty = false;
    this.nextSample = this.now() + SAMPLE_INTERVAL;
    try {
      const stats = record(await read());
      if (generation !== this.generation) return;
      const context = threadContextUsage(stats.used, stats.limit);
      if (!context) return;
      this.context = context;
      clearTimeout(this.expiry);
      this.expiry = setTimeout(() => {
        this.context = undefined;
        this.changed();
      }, CONTEXT_TTL).unref();
      this.changed();
    } catch {
      // Older daemons can stream a session without supporting context stats.
    } finally {
      this.pending = false;
      if (this.dirty && generation !== this.generation && !this.closed) this.changed();
    }
  }
}
