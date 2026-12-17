import WebSocket from 'ws';
import { mintGeminiLiveSession } from '../../src/server/gemini-live.js';
import { VOICE_UPDATE_PREFIX, type VoiceToolCall, type VoiceToolResponse } from '../../src/shared/voice-relay.js';
// The same endpoint the companions use: an ephemeral token can only open the setup it was minted for.
const ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
/** As in src/client/voice/live.ts: how long after the owner's last heard word they may still be talking. */
const HEARING_MS = 1_200;
/** How long a reply waits for Gemini to answer what the owner just said, so the owner's request goes first. */
const ANSWER_MS = 5_000;
/** Longest a reply waits on the microphone saying the owner talks. */
const TALKING_CAP_MS = 10_000;
/** What Gemini should say for an Orchestrator reply it can no longer answer as a call. The relay's own errors aren't the Orchestrator's words. */
const asUpdate = (r: VoiceToolResponse) => {
  const said = r.response.scheduling === 'SILENT' ? undefined : r.response.result;
  return typeof said === 'string' ? `${VOICE_UPDATE_PREFIX} ${said}` : undefined;
};
/** One thing that happened on the call, in order, with milliseconds since the call opened. */
export type CallEvent = { at: number } & (
  | { kind: 'owner-text'; text: string }
  | { kind: 'owner-audio'; text: string; seconds: number }
  | { kind: 'owner-typed'; text: string }
  | { kind: 'heard'; text: string }
  | { kind: 'said'; text: string }
  | { kind: 'audio'; seconds: number }
  | { kind: 'tool-call'; id: string; name: string; args?: Record<string, unknown> }
  | { kind: 'tool-cancelled'; ids: string[] }
  | { kind: 'tool-response'; id: string; name: string; response: Record<string, unknown> }
  | { kind: 'update'; text: string }
  | { kind: 'interrupted' }
  | { kind: 'turn-complete' }
  | { kind: 'orchestrator'; text: string }
);
type Distribute<T> = T extends unknown ? Omit<T, 'at'> : never;
export type CallEventInput = Distribute<CallEvent>;
/** A Gemini Live call over the office's real locked setup, driven from Node the way a companion drives it. */
export class LiveCall {
  readonly events: CallEvent[] = [];
  private ws!: WebSocket;
  private readonly started = Date.now();
  private lastActivity = Date.now();
  private speakingNow = false;
  private closed = false;
  private talking = false;
  private pump?: ReturnType<typeof setInterval>;
  /** As in src/client/voice/live.ts: Gemini is mid-turn, so replies and updates wait in the outbox until it completes. */
  private busy = false;
  private calls = new Set<string>();
  private outbox: ({ kind: 'text'; text: string } | { kind: 'tool'; responses: VoiceToolResponse[] })[] = [];
  /** When the outbox's oldest item was queued. */
  private queuedAt = 0;
  /** When the owner last spoke or typed, for the relay's ownerInputAt. */
  ownerAt = 0;
  /** When a reply or update last actually reached Gemini, for the relay's handedAt. */
  handedAt = 0;
  /** When the owner's words were last heard, and what was handed over but not yet heard spoken. */
  private heardAt = 0;
  /** The owner spoke and Gemini hasn't answered yet: its answer may be the owner's request, which goes before any reply. */
  private unanswered = false;
  private hearing?: ReturnType<typeof setTimeout>;
  private unspoken: string[] = [];
  /** When the owner's last words finished reaching Gemini, and when Gemini last completed a turn. */
  private ownerDoneAt = 0;
  private turnDoneAt = 0;
  onToolCall: (calls: VoiceToolCall[]) => void = () => {};
  onToolCancelled: (ids: string[]) => void = () => {};
  private constructor() {}
  static async open(key: string): Promise<LiveCall> {
    const session = await mintGeminiLiveSession(key);
    if ('error' in session) throw new Error(session.error);
    const call = new LiveCall();
    await call.connect(session.token, session.setup);
    return call;
  }
  private connect(token: string, setup: unknown): Promise<void> {
    const ws = new WebSocket(`${ENDPOINT}?access_token=${encodeURIComponent(token)}`);
    this.ws = ws;
    return new Promise((resolve, reject) => {
      let ready = false;
      const timer = setTimeout(() => reject(new Error('Gemini Live setup timed out')), 20_000);
      ws.on('open', () => ws.send(JSON.stringify({ setup })));
      ws.on('error', (err) => (ready ? undefined : (clearTimeout(timer), reject(err))));
      ws.on('close', (code, reason) => {
        this.closed = true;
        if (!ready) void (clearTimeout(timer), reject(new Error(`Gemini closed the call (${code}): ${reason.toString()}`)));
      });
      ws.on('message', (data) => {
        let m: Record<string, any>;
        try {
          m = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (m.setupComplete) return void ((ready = true), clearTimeout(timer), resolve());
        this.message(m);
      });
    });
  }
  log(e: CallEventInput) {
    this.events.push({ at: Date.now() - this.started, ...e } as CallEvent);
  }
  private message(m: Record<string, any>) {
    this.lastActivity = Date.now();
    if (m.toolCall?.functionCalls?.length) {
      const calls = m.toolCall.functionCalls as VoiceToolCall[];
      for (const c of calls) void (this.log({ kind: 'tool-call', id: c.id, name: c.name, args: c.args }), this.calls.add(c.id));
      void ((this.busy = true), (this.unanswered = false));
      this.onToolCall(calls);
    }
    if (m.toolCallCancellation?.ids?.length) {
      const ids = m.toolCallCancellation.ids as string[];
      this.log({ kind: 'tool-cancelled', ids });
      for (const id of ids) this.calls.delete(id);
      this.onToolCancelled(ids);
    }
    const sc = m.serverContent;
    if (!sc) return;
    if (sc.interrupted) this.log({ kind: 'interrupted' });
    if (sc.modelTurn?.parts?.length || sc.outputTranscription?.text) void ((this.busy = true), (this.unspoken = []), (this.unanswered = false));
    if (sc.inputTranscription?.text) void ((this.heardAt = Date.now()), (this.unanswered = true));
    if (sc.turnComplete) this.unanswered = false;
    if (sc.interrupted && this.unspoken.length) void (this.outbox.length || (this.queuedAt = Date.now()), this.outbox.unshift(...this.unspoken.map((text) => ({ kind: 'text' as const, text }))), (this.unspoken = []));
    let bytes = 0;
    for (const part of sc.modelTurn?.parts ?? []) if (part.inlineData?.data && String(part.inlineData.mimeType ?? '').startsWith('audio/')) bytes += Buffer.from(part.inlineData.data, 'base64').length;
    if (bytes) void ((this.speakingNow = true), this.mergeAudio(bytes / 48_000));
    if (sc.inputTranscription?.text) void ((this.ownerAt = Date.now()), this.stream('heard', sc.inputTranscription.text));
    if (sc.outputTranscription?.text) this.stream('said', sc.outputTranscription.text);
    if (sc.turnComplete || sc.interrupted) this.speakingNow = false;
    if (sc.turnComplete) this.log({ kind: 'turn-complete' });
    if (sc.turnComplete) this.turnDoneAt = Date.now();
    if (sc.turnComplete || sc.interrupted) void ((this.busy = false), this.flush());
  }
  private flush() {
    if (this.busy || this.closed || !this.outbox.length) return;
    // The owner is mid-sentence: wait until they pause (the companion reads this from the microphone's level).
    if (this.talking && Date.now() - this.queuedAt < TALKING_CAP_MS) return void (clearTimeout(this.hearing), (this.hearing = setTimeout(() => this.flush(), 250)));
    // Then until Gemini answers them (capped), so a request in their words reaches the relay before this reply does.
    const talking = Math.max(this.heardAt + HEARING_MS, this.unanswered ? this.heardAt + ANSWER_MS : 0) - Date.now();
    if (talking > 0) return void (clearTimeout(this.hearing), (this.hearing = setTimeout(() => this.flush(), talking)));
    const out = this.outbox;
    void ((this.outbox = []), (this.handedAt = Date.now()), (this.unspoken = []));
    for (const o of out) {
      if (o.kind === 'text') {
        this.log({ kind: 'update', text: o.text });
        this.send({ realtimeInput: { text: o.text } });
        this.unspoken.push(o.text);
        continue;
      }
      const here = o.responses.filter((r) => this.calls.has(r.id));
      for (const r of here) this.log({ kind: 'tool-response', ...r });
      if (here.length) this.send({ toolResponse: { functionResponses: here } });
      // Answers to calls Gemini no longer holds are spoken as updates; silent ones are dropped.
      for (const r of o.responses.filter((x) => !this.calls.has(x.id))) {
        const text = asUpdate(r);
        if (text) void (this.log({ kind: 'update', text }), this.send({ realtimeInput: { text } }));
      }
      // Should Gemini be cut off before saying a word, these go again as updates.
      for (const r of o.responses) {
        const text = asUpdate(r);
        if (text) this.unspoken.push(text);
        this.calls.delete(r.id);
      }
    }
    this.lastActivity = Date.now();
  }
  /** Transcription arrives in fragments: keep one event per stretch of speech. */
  private stream(kind: 'heard' | 'said', text: string) {
    const last = this.events.findLast(
      (e) => e.kind === 'heard' || e.kind === 'said' || e.kind === 'turn-complete' || e.kind === 'tool-call' || e.kind === 'tool-response' || e.kind === 'update' || e.kind === 'owner-text' || e.kind === 'interrupted',
    );
    if (last?.kind === kind) last.text += text;
    else this.log({ kind, text });
  }
  private mergeAudio(seconds: number) {
    const last = this.events.at(-1);
    if (last?.kind === 'audio') last.seconds += seconds;
    else this.log({ kind: 'audio', seconds });
  }
  private send(msg: unknown) {
    if (!this.closed && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }
  /** The owner's words as text, standing in for a perfect transcript of their speech. */
  say(text: string) {
    this.log({ kind: 'owner-text', text });
    this.ownerAt = this.ownerDoneAt = this.lastActivity = Date.now();
    // Stands in for finished speech: the transport treats it as words just heard.
    void ((this.heardAt = Date.now()), (this.unanswered = true));
    this.send({ realtimeInput: { text } });
  }
  /** Text for Gemini from the relay, sent when it is free to take it. */
  sendText(text: string) {
    this.queue({ kind: 'text', text });
  }
  respond(responses: VoiceToolResponse[]) {
    this.queue({ kind: 'tool', responses });
  }
  private queue(o: { kind: 'text'; text: string } | { kind: 'tool'; responses: VoiceToolResponse[] }) {
    if (!this.outbox.length) this.queuedAt = Date.now();
    void (this.outbox.push(o), this.flush());
  }
  /** Something is still waiting to reach Gemini. */
  get holding() {
    return this.outbox.length > 0;
  }
  /** Streams 16 kHz mono PCM in real time, the way a microphone would, then a moment of silence so voice detection ends the turn. */
  async speak(pcm: Int16Array, text: string, opts: { silenceMs?: number } = {}) {
    this.log({ kind: 'owner-audio', text, seconds: pcm.length / 16_000 });
    this.talking = true;
    try {
      await this.stream16k(pcm, opts.silenceMs ?? 1200);
    } finally {
      void ((this.talking = false), (this.ownerDoneAt = Date.now()));
    }
  }
  private async stream16k(pcm: Int16Array, silenceMs: number) {
    const chunk = 1600;
    const silence = new Int16Array(Math.round((silenceMs / 1000) * 16_000));
    const all = new Int16Array(pcm.length + silence.length);
    void (all.set(pcm), all.set(silence, pcm.length));
    const t0 = Date.now();
    for (let i = 0; i < all.length; i += chunk) {
      if (this.closed) return;
      const part = all.subarray(i, i + chunk);
      this.send({ realtimeInput: { audio: { data: Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString('base64'), mimeType: 'audio/pcm;rate=16000' } } });
      this.lastActivity = Date.now();
      const due = t0 + ((i + chunk) / 16_000) * 1000;
      await sleep(Math.max(0, due - Date.now()));
    }
  }
  /** Keeps a silent microphone streaming between utterances, as a companion with an open mic does. */
  openMic() {
    const b64 = Buffer.from(new Int16Array(1600).buffer).toString('base64');
    this.pump ??= setInterval(() => (this.talking ? undefined : this.send({ realtimeInput: { audio: { data: b64, mimeType: 'audio/pcm;rate=16000' } } })), 100);
  }
  /** Gemini is generating speech right now. */
  get speaking() {
    return this.speakingNow;
  }
  /** Waits until `cond` holds, up to `maxMs`. */
  async waitFor(cond: () => boolean, maxMs: number) {
    const end = Date.now() + maxMs;
    while (Date.now() < end && !this.closed) {
      if (cond()) return true;
      await sleep(100);
    }
    return false;
  }
  /** Waits until Gemini has been quiet for `quietMs` (and the caller's condition holds), up to `maxMs`. */
  async settle(opts: { quietMs?: number; maxMs?: number; until?: () => boolean } = {}) {
    const quiet = opts.quietMs ?? 2500;
    const end = Date.now() + (opts.maxMs ?? 60_000);
    while (Date.now() < end && !this.closed) {
      // Gemini can think for seconds before it answers the owner: wait for its turn (or 20 s of nothing).
      const answered = this.turnDoneAt > this.ownerDoneAt || Date.now() - this.ownerDoneAt > 20_000;
      if (answered && !this.speakingNow && !this.outbox.length && Date.now() - this.lastActivity >= quiet && (opts.until?.() ?? true)) return true;
      await sleep(200);
    }
    return false;
  }
  get isClosed() {
    return this.closed;
  }
  close() {
    this.closed = true;
    void (clearInterval(this.pump), clearTimeout(this.hearing));
    try {
      this.ws.close(1000, 'done');
    } catch {
      /* already closed */
    }
  }
}
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
