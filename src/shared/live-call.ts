import { VOICE_TOOLS, VOICE_UPDATE_PREFIX, type VoiceToolCall, type VoiceToolResponse } from './voice-relay.js';
import type { LiveUsageMetadata } from './voice-cost.js';
import { carriesUntrustedContent, LiveReplies, LiveTurns, liveDelivery, planLiveFlush, type LiveDelivery, type LiveOutgoing } from './live-delivery.js';
const SETUP_MS = 15_000;
/** How long after the owner's last heard word they may still be talking: replies wait that long. */
const HEARING_MS = 1_200;
/** How long a reply waits for Gemini to answer what the owner just said, so the owner's request goes first. */
const ANSWER_MS = 5_000;
/** Longest a reply waits on the microphone saying the owner talks (background noise must not hold it forever). */
const TALKING_CAP_MS = 10_000;
/** What Gemini should say for a reply she can no longer answer as a call. The relay's own errors aren't hers either way. */
const asUpdate = (r: VoiceToolResponse) => {
  const said = r.name === VOICE_TOOLS.workers || r.name === VOICE_TOOLS.thread || r.scheduling === 'SILENT' ? undefined : r.response.result;
  return typeof said === 'string' ? `${VOICE_UPDATE_PREFIX} ${said}` : undefined;
};
export type LiveEvents = {
  ready(resumed: boolean): void;
  /** Gemini's speech: base64 24 kHz mono PCM16. */
  audio(data: string): void;
  /** The owner's words as Gemini heard them, streamed. */
  heard(text: string): void;
  /** Gemini's spoken words, streamed. */
  said(text: string): void;
  /** Gemini finished or was cut off: close the current transcript lines. */
  turnEnded(interrupted: boolean): void;
  interrupted(): void;
  toolCall(calls: VoiceToolCall[]): void;
  toolCancelled(ids: string[]): void;
  /** Gemini's usage for the turn in progress; the message completing a turn carries its final report. */
  usage(usage: LiveUsageMetadata): void;
  /** The call dropped for good. */
  ended(error?: string): void;
  reconnecting(): void;
  /**
   * The owner is talking right now, by the microphone's level. Gemini transcribes an utterance only once it ends,
   * so a reply handed over mid-utterance would be lost under a new request that Gemini answers instead.
   */
  talking?(): boolean;
};
export class LiveCallError extends Error {
  constructor(
    message: string,
    readonly noKey = false,
  ) {
    super(message);
  }
}
/** Where one Gemini connection goes and the setup it sends first. `headers` are for transports that can send them. */
export type LiveTarget = { url: string; setup: unknown; headers?: Record<string, string> };
export type LiveSocketEvents = { opened(): void; text(data: string): void; closed(code: number, reason: string): void; failed(): void };
/** One socket to Gemini. `close` stops its events. */
export type LiveSocket = { readonly open: boolean; send(data: string): void; close(code?: number, reason?: string): void };
/** How a companion reaches Gemini: the browser through a token the office mints, the office with its own key. */
export type LiveTransport = {
  /** Throws {@link LiveCallError} when no session can start. A handle resumes an earlier call. */
  connect(handle?: string): Promise<LiveTarget>;
  open(target: LiveTarget, on: LiveSocketEvents): LiveSocket;
};
/**
 * One Gemini Live call. It reconnects by itself when Google drains the connection, keeping the conversation.
 * Replies and updates wait until Gemini can take them (see {@link LiveTurns}: one sent mid-sentence is often
 * never spoken) and survive a reconnect; answers to the old connection's calls go out as spoken updates.
 */
export class LiveCall {
  private ws?: LiveSocket;
  private handle?: string;
  private closed = false;
  private ready = false;
  /** When Gemini can take a reply, by the session's thinking level. */
  private turns = new LiveTurns('scheduled');
  private calls = new Set<string>();
  private outbox: LiveOutgoing[] = [];
  /** When the current hold for the owner's talking began. */
  private talkingSince = 0;
  /** Settles a connection still setting up, so hanging up mid-setup ends it at once. */
  private abort?: (why: string) => void;
  /** When a reply or update last actually reached Gemini (ms), for replay and read-back matching. */
  handedAt = 0;
  /** When untrusted words (an Orchestrator reply/update or worker thread) last actually reached Gemini (ms). */
  untrustedAt = 0;
  /** When the owner's words were last heard: a reply handed over mid-sentence is lost under them. */
  private heardAt = 0;
  /** The owner spoke and Gemini hasn't answered yet: its answer may be the owner's request, which goes before any reply. */
  private unanswered = false;
  private hearing?: ReturnType<typeof setTimeout>;
  /** Replies not yet heard survive reconnects; a barge-in hands them over again. */
  private replies = new LiveReplies();
  constructor(
    private readonly on: LiveEvents,
    private readonly transport: LiveTransport,
  ) {}
  async start(): Promise<void> {
    await this.connect(false);
  }
  private async connect(resuming: boolean): Promise<void> {
    const target = await this.transport.connect(resuming ? this.handle : undefined);
    if (this.closed) return;
    void ((this.ready = false), (this.turns = new LiveTurns(liveDelivery(target.setup))), this.calls.clear());
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let ws: LiveSocket | undefined;
      // A failed attempt is dropped whole: its close event must not start another resume.
      const fail = (why: string) => {
        if (settled) return;
        void ((settled = true), clearTimeout(timer), (this.abort = undefined));
        try {
          ws?.close();
        } catch {
          /* already closed */
        }
        reject(new LiveCallError(why));
      };
      const timer = setTimeout(() => fail('Gemini didn’t answer. Try calling again.'), SETUP_MS);
      this.abort = fail;
      ws = this.transport.open(target, {
        opened: () => ws?.send(JSON.stringify({ setup: target.setup })),
        failed: () => fail('Couldn’t connect to Gemini.'),
        closed: (code, reason) => {
          if (!settled) return fail(reason ? `Gemini closed the call: ${reason}` : 'Gemini closed the call before it started.');
          if (this.ws === ws) this.dropped(code, reason);
        },
        text: (raw) => {
          let m: Record<string, any>;
          try {
            m = JSON.parse(raw);
          } catch {
            return;
          }
          if (this.ws !== ws || !ws) return;
          if (m.setupComplete) {
            void ((settled = true), clearTimeout(timer), (this.abort = undefined), (this.ready = true), resolve(), this.on.ready(resuming), this.flush());
            return;
          }
          this.message(m, ws);
        },
      });
      this.ws = ws;
    });
  }
  private message(m: Record<string, any>, ws: LiveSocket) {
    if (m.sessionResumptionUpdate?.resumable !== false && typeof m.sessionResumptionUpdate?.newHandle === 'string') this.handle = m.sessionResumptionUpdate.newHandle;
    // Usage rides on the message that completes the turn, so read it before closing that turn.
    if (m.usageMetadata) this.on.usage(m.usageMetadata as LiveUsageMetadata);
    if (m.goAway) return void this.resume(ws);
    this.turns.seen(m, Date.now());
    if (m.toolCall?.functionCalls?.length) {
      const calls = m.toolCall.functionCalls as VoiceToolCall[];
      for (const c of calls) this.calls.add(c.id);
      this.unanswered = false;
      this.on.toolCall(calls);
    }
    if (m.toolCallCancellation?.ids?.length) {
      const ids = m.toolCallCancellation.ids as string[];
      // A reply waiting in the outbox for a cancelled call is spoken as an update instead.
      for (const id of ids) this.calls.delete(id);
      this.on.toolCancelled(ids);
    }
    const sc = m.serverContent;
    if (!sc) return;
    if (sc.interrupted) this.on.interrupted();
    const parts = sc.modelTurn?.parts ?? [];
    if (parts.length || sc.outputTranscription?.text) this.unanswered = false;
    if (sc.inputTranscription?.text) void ((this.heardAt = Date.now()), (this.unanswered = true));
    if (sc.turnComplete) this.unanswered = false;
    const replay = this.replies.seen(m, this.turns.delivery);
    if (replay.length) this.outbox.unshift(...replay.map((text) => ({ kind: 'text' as const, text })));
    for (const part of parts) if (part.inlineData?.data && String(part.inlineData.mimeType ?? '').startsWith('audio/')) this.on.audio(part.inlineData.data);
    if (sc.inputTranscription?.text) this.on.heard(sc.inputTranscription.text);
    if (sc.outputTranscription?.text) this.on.said(sc.outputTranscription.text);
    if (sc.turnComplete || sc.interrupted) this.on.turnEnded(!!sc.interrupted);
    if (sc.turnComplete || sc.interrupted || sc.interactionStatus === 'IDLE') this.flush();
  }
  private dropped(code: number, reason: string) {
    if (this.closed) return;
    if (this.handle) return void this.resume();
    this.end(code === 1008 ? 'The call timed out.' : reason ? `The call dropped: ${reason}` : 'The call dropped.');
  }
  private async resume(old?: LiveSocket) {
    if (this.closed) return;
    this.on.reconnecting();
    const prev = old ?? this.ws;
    void ((this.ws = undefined), (this.ready = false));
    try {
      prev?.close(1000);
    } catch {
      /* already closed */
    }
    let error = 'The call dropped.';
    for (let attempt = 0; attempt < 3 && !this.closed; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1000 * attempt));
      if (this.closed) return;
      try {
        return void (await this.connect(true));
      } catch (err) {
        error = err instanceof Error ? err.message : error;
        if (err instanceof LiveCallError && err.noKey) break;
      }
    }
    this.end(error);
  }
  private flush() {
    const ws = this.ws;
    if (!this.ready || !ws?.open || !this.outbox.length) return;
    const plan = planLiveFlush(this.outbox, this.calls, this.turns.delivery, asUpdate);
    const turn = this.turns.hold({ text: !plan.toolsFirst, openCalls: this.calls.size }, Date.now());
    if (turn === Infinity) return;
    if (turn > 0) return void (clearTimeout(this.hearing), (this.hearing = setTimeout(() => this.flush(), turn)));
    // The owner is mid-sentence: wait until they pause.
    if (!this.on.talking?.()) this.talkingSince = 0;
    else if (Date.now() - (this.talkingSince ||= Date.now()) < TALKING_CAP_MS) return void (clearTimeout(this.hearing), (this.hearing = setTimeout(() => this.flush(), 250)));
    // Then until Gemini answers them (capped), so a request in their words reaches the relay before this reply does.
    const talking = Math.max(this.heardAt + HEARING_MS, this.unanswered ? this.heardAt + ANSWER_MS : 0) - Date.now();
    if (talking > 0) return void (clearTimeout(this.hearing), (this.hearing = setTimeout(() => this.flush(), talking)));
    void ((this.outbox = plan.deferred.map((text) => ({ kind: 'text' as const, text }))), (this.talkingSince = 0));
    for (const id of plan.answered) this.calls.delete(id);
    for (const action of plan.actions) {
      if (action.kind === 'text') ws.send(JSON.stringify({ realtimeInput: { text: action.text } }));
      else ws.send(JSON.stringify({ toolResponse: { functionResponses: action.wire } }));
    }
    // A flush that hands nothing over (a stale response dropped) must not start a wait or forget what is unspoken.
    if (plan.sentTool || plan.unspoken.length) void (this.turns.handed(Date.now()), this.replies.handed(plan.unspoken, this.turns.delivery));
    if (plan.unspoken.length) this.handedAt = Date.now();
    if (plan.actions.some((a) => a.kind === 'text' || a.responses.some(carriesUntrustedContent))) this.untrustedAt = Date.now();
    if (this.outbox.length) this.flush();
  }
  /** Base64 16 kHz mono PCM16 from the owner's microphone. */
  sendAudioData(data: string) {
    if (!this.ready || !this.ws?.open) return;
    this.ws.send(JSON.stringify({ realtimeInput: { audio: { data, mimeType: 'audio/pcm;rate=16000' } } }));
  }
  /** Text for Gemini, sent when it is free to take it. */
  sendText(text: string) {
    this.queue({ kind: 'text', text });
  }
  respond(responses: VoiceToolResponse[]) {
    this.queue({ kind: 'tool', responses });
  }
  private queue(o: LiveOutgoing) {
    void (this.outbox.push(o), this.flush());
  }
  /** How replies reach Gemini on the current connection, read from the setup it was locked to. */
  get delivery(): LiveDelivery {
    return this.turns.delivery;
  }
  /** Ends the call from our side. */
  close() {
    if (this.closed) return;
    void ((this.closed = true), (this.outbox = []), clearTimeout(this.hearing), this.abort?.('The call ended.'));
    const ws = this.ws;
    this.ws = undefined;
    try {
      ws?.close(1000, 'Call ended');
    } catch {
      /* already closed */
    }
  }
  private end(error?: string) {
    if (this.closed) return;
    this.close();
    this.on.ended(error);
  }
}
