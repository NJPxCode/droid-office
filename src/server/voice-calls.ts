import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { GEMINI_LIVE_MODEL } from '../shared/voice-relay.js';
import { readTokens, voiceCost, voiceTotals, type VoiceCallRecord, type VoiceCallsState, type VoiceVia } from '../shared/voice-cost.js';
const DAY_MS = 86_400_000;
/** Calls kept: about a year, and no more than this many. */
const KEEP_MS = 400 * DAY_MS;
const MAX_CALLS = 2000;
const SAVE_MS = 1000;
const CALL_ID = /^[\w-]{8,64}$/;
const MODEL_ID = /^[\w-][\w.-]{0,63}$/;
const VIA: readonly VoiceVia[] = ['web', 'android', 'quick-send'];
/** The longest call a report may describe. */
const MAX_CALL_MS = 7 * DAY_MS;
/**
 * What a companion reports about its call: everything so far, so a lost report is made up by the next. Times are
 * lengths measured on the companion's clock (`elapsed` since the call started, as of sending, and a hung-up call's
 * `duration`), so the office places the call on its own clock whatever the companion's says.
 */
export type VoiceUsageReport = { call?: unknown; elapsed?: unknown; duration?: unknown; turns?: unknown; tokens?: unknown; model?: unknown };
type Data = { v: 1; calls: VoiceCallRecord[] };
const time = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : undefined);
const length = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= MAX_CALL_MS ? Math.round(n) : undefined);
function parse(text: string): VoiceCallRecord[] {
  const raw = JSON.parse(text) as Partial<Data>;
  if (raw?.v !== 1 || !Array.isArray(raw.calls)) return [];
  return raw.calls.flatMap((c) => {
    const tokens = readTokens(c?.tokens);
    const startedAt = time(c?.startedAt);
    if (!tokens || !startedAt || typeof c.id !== 'string' || !CALL_ID.test(c.id) || !VIA.includes(c.via) || typeof c.model !== 'string') return [];
    const updatedAt = time(c.updatedAt) ?? startedAt;
    // A call still open when the office stopped ended by its last report.
    const endedAt = time(c.endedAt) ?? updatedAt;
    return [
      { id: c.id, via: c.via, model: c.model, startedAt, endedAt, updatedAt, turns: Number.isSafeInteger(c.turns) && c.turns >= 0 ? c.turns : 0, tokens, ...(typeof c.cost === 'number' && Number.isFinite(c.cost) ? { cost: c.cost } : {}) },
    ];
  });
}
/**
 * Every voice call's Gemini Live usage and estimated cost, in the office's `voice-calls.json`. A call is recorded
 * from the companion's first report, on the model that report names (its session's, so a later settings change never
 * relabels or reprices it; one the office has no rates for keeps its name with the cost unknown, and a report naming
 * no model records the default Live model); each later report carries its totals so far, so one lost on a dropped office
 * connection is made up by the next. A call whose companion disconnects without hanging up ends at its last report,
 * unless the companion comes back and reports again.
 */
export class VoiceCallLedger {
  private calls: VoiceCallRecord[] = [];
  /** Calls still open, by the connection that reports them. */
  private open = new Map<string, string>();
  private dirty = false;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(
    private readonly file: string | undefined,
    private readonly now: () => number = Date.now,
  ) {
    if (file)
      try {
        this.calls = parse(readFileSync(file, 'utf8'));
      } catch {
        // A fresh office or an unreadable file starts empty.
      }
  }
  /** Records a companion's report. Undefined when it isn't a valid one. */
  report(client: string, via: VoiceVia, r: VoiceUsageReport): VoiceCallRecord | undefined {
    const now = this.now();
    const tokens = readTokens(r.tokens);
    const elapsed = length(r.elapsed);
    const duration = r.duration === undefined ? undefined : length(r.duration);
    const turns = typeof r.turns === 'number' && Number.isSafeInteger(r.turns) && r.turns >= 0 ? r.turns : undefined;
    if (typeof r.call !== 'string' || !CALL_ID.test(r.call) || !tokens || elapsed === undefined || turns === undefined) return undefined;
    if (r.duration !== undefined && (duration === undefined || duration > elapsed)) return undefined;
    let c = this.calls.find((x) => x.id === r.call);
    if (!c) this.calls.push((c = { id: r.call, via, model: typeof r.model === 'string' && MODEL_ID.test(r.model) ? r.model : GEMINI_LIVE_MODEL, startedAt: now - elapsed, updatedAt: now, turns: 0, tokens }));
    const endedAt = duration === undefined ? undefined : Math.min(now, c.startedAt + duration);
    // A late report from before the latest one doesn't roll the totals back.
    if (turns >= c.turns) void ((c.turns = turns), (c.tokens = tokens));
    const cost = voiceCost(c.model, c.tokens);
    void ((c.updatedAt = now), cost === undefined ? delete c.cost : (c.cost = cost));
    if (endedAt !== undefined) void ((c.endedAt = endedAt), this.open.delete(c.id));
    else void (delete c.endedAt, this.open.set(c.id, client));
    this.changed(endedAt !== undefined);
    return { ...c };
  }
  /** A companion's office connection closed: its open calls end at their last report unless it reports again. */
  disconnected(client: string) {
    for (const [id, owner] of this.open) {
      if (owner !== client) continue;
      this.open.delete(id);
      const c = this.calls.find((x) => x.id === id);
      if (c && !c.endedAt) void ((c.endedAt = c.updatedAt), this.changed(true));
    }
  }
  state(): VoiceCallsState {
    return voiceTotals(this.calls, this.now());
  }
  private changed(now: boolean) {
    this.dirty = true;
    if (now) return this.save();
    if (this.timer) return;
    this.timer = setTimeout(() => this.save(), SAVE_MS);
    this.timer.unref?.();
  }
  save() {
    void (clearTimeout(this.timer), (this.timer = undefined));
    if (!this.dirty || !this.file) return;
    const oldest = this.now() - KEEP_MS;
    this.calls = this.calls.filter((c) => c.startedAt >= oldest || this.open.has(c.id)).slice(-MAX_CALLS);
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      void (writeFileSync(tmp, JSON.stringify({ v: 1, calls: this.calls } satisfies Data), { mode: 0o600 }), renameSync(tmp, this.file), (this.dirty = false));
    } catch (err) {
      console.error(`droid-office: couldn't save ${this.file}: ${(err as Error).message}`);
    }
  }
}
