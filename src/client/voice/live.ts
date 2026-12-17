import { withToken } from '../token';
import { VOICE_TOOLS, VOICE_UPDATE_PREFIX, type VoiceToolCall, type VoiceToolResponse } from '../../shared/voice-relay';
import type { LiveUsageMetadata } from '../../shared/voice-cost';
import { base64ToPcm, pcmToBase64 } from './audio';
const ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const SETUP_MS = 15_000;
/** How long after the owner's last heard word they may still be talking: replies wait that long. */
const HEARING_MS = 1_200;
/** How long a reply waits for Gemini to answer what the owner just said, so the owner's request goes first. */
const ANSWER_MS = 5_000;
/** Longest a reply waits on the microphone saying the owner talks (background noise must not hold it forever). */
const TALKING_CAP_MS = 10_000;
/** What Gemini should say for an Orchestrator reply it can no longer answer as a call. The relay's own errors aren't the Orchestrator's words. */
const asUpdate = (r: VoiceToolResponse) => {
  const said = r.name === VOICE_TOOLS.status || r.response.scheduling === 'SILENT' ? undefined : r.response.result;
  return typeof said === 'string' ? `${VOICE_UPDATE_PREFIX} ${said}` : undefined;
};
type Session = { token: string; model: string; setup: Record<string, unknown>; expiresAt: number };
export type LiveEvents = {
  ready(resumed: boolean): void;
  audio(pcm: Int16Array): void;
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
async function mint(handle?: string): Promise<Session> {
  let res: Response;
  try {
    res = await fetch(withToken('/api/live/session'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(handle ? { handle } : {}), credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw new LiveCallError('Couldn’t reach the office to start the call.');
  }
  const body = (await res.json().catch(() => ({}))) as Partial<Session> & { error?: string; noKey?: boolean };
  if (!res.ok || !body.token || !body.setup) throw new LiveCallError(body.error ?? `The office couldn’t start a call (${res.status}).`, !!body.noKey);
  return body as Session;
}
type Outgoing = { kind: 'tool'; responses: VoiceToolResponse[] } | { kind: 'text'; text: string };
/**
 * One Gemini Live call. It reconnects by itself when Google drains the connection, keeping the conversation.
 * Replies and updates wait until Gemini finishes the sentence it is saying (one sent mid-turn is often never
 * spoken) and survive a reconnect; answers to the old connection's calls go out as spoken updates.
 */
export class LiveCall {
  private ws?: WebSocket;
  private handle?: string;
  private closed = false;
  private ready = false;
  /** Gemini is in a turn: it called a tool or is speaking, and hasn't completed it. */
  private busy = false;
  private calls = new Set<string>();
  private outbox: Outgoing[] = [];
  /** When the current hold for the owner's talking began. */
  private talkingSince = 0;
  /** Settles a connection still setting up, so hanging up mid-setup ends it at once. */
  private abort?: (why: string) => void;
  /** When a reply or update last actually reached Gemini (ms). */
  handedAt = 0;
  /** When the owner's words were last heard: a reply handed over mid-sentence is lost under them. */
  private heardAt = 0;
  /** The owner spoke and Gemini hasn't answered yet: its answer may be the owner's request, which goes before any reply. */
  private unanswered = false;
  private hearing?: ReturnType<typeof setTimeout>;
  /** What was last handed over and not yet heard spoken: a barge-in before Gemini says a word re-sends it. */
  private unspoken: string[] = [];
  constructor(private readonly on: LiveEvents) {}
  async start(): Promise<void> {
    await this.connect(false);
  }
  private async connect(resuming: boolean): Promise<void> {
    const session = await mint(resuming ? this.handle : undefined);
    if (this.closed) return;
    const ws = new WebSocket(`${ENDPOINT}?access_token=${encodeURIComponent(session.token)}`);
    void ((this.ws = ws), (this.ready = false), (this.busy = false), this.calls.clear());
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      // A failed attempt is dropped whole: its close event must not start another resume.
      const fail = (why: string) => {
        if (settled) return;
        void ((settled = true), clearTimeout(timer), (this.abort = undefined), (ws.onopen = ws.onerror = ws.onclose = ws.onmessage = null));
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        reject(new LiveCallError(why));
      };
      const timer = setTimeout(() => fail('Gemini didn’t answer. Try calling again.'), SETUP_MS);
      this.abort = fail;
      ws.onopen = () => ws.send(JSON.stringify({ setup: session.setup }));
      ws.onerror = () => fail('Couldn’t connect to Gemini.');
      ws.onclose = (e) => {
        if (!settled) return fail(e.reason ? `Gemini closed the call: ${e.reason}` : 'Gemini closed the call before it started.');
        if (this.ws === ws) this.dropped(e);
      };
      ws.onmessage = async (e) => {
        const raw = typeof e.data === 'string' ? e.data : await (e.data as Blob).text();
        let m: Record<string, any>;
        try {
          m = JSON.parse(raw);
        } catch {
          return;
        }
        if (this.ws !== ws) return;
        if (m.setupComplete) {
          void ((settled = true), clearTimeout(timer), (this.abort = undefined), (this.ready = true), resolve(), this.on.ready(resuming), this.flush());
          return;
        }
        this.message(m, ws);
      };
    });
  }
  private message(m: Record<string, any>, ws: WebSocket) {
    if (m.sessionResumptionUpdate?.resumable !== false && typeof m.sessionResumptionUpdate?.newHandle === 'string') this.handle = m.sessionResumptionUpdate.newHandle;
    // Usage rides on the message that completes the turn, so read it before closing that turn.
    if (m.usageMetadata) this.on.usage(m.usageMetadata as LiveUsageMetadata);
    if (m.goAway) return void this.resume(ws);
    if (m.toolCall?.functionCalls?.length) {
      const calls = m.toolCall.functionCalls as VoiceToolCall[];
      for (const c of calls) this.calls.add(c.id);
      // Gemini acknowledges a call out loud next: a reply sent before that ends would be dropped.
      void ((this.busy = true), (this.unanswered = false));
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
    if (parts.length || sc.outputTranscription?.text) void ((this.busy = true), (this.unspoken = []), (this.unanswered = false));
    if (sc.inputTranscription?.text) void ((this.heardAt = Date.now()), (this.unanswered = true));
    if (sc.turnComplete) this.unanswered = false;
    if (sc.interrupted && this.unspoken.length) void (this.outbox.unshift(...this.unspoken.map((text) => ({ kind: 'text' as const, text }))), (this.unspoken = []));
    for (const part of parts) if (part.inlineData?.data && String(part.inlineData.mimeType ?? '').startsWith('audio/')) this.on.audio(base64ToPcm(part.inlineData.data));
    if (sc.inputTranscription?.text) this.on.heard(sc.inputTranscription.text);
    if (sc.outputTranscription?.text) this.on.said(sc.outputTranscription.text);
    if (sc.turnComplete || sc.interrupted) void ((this.busy = false), this.on.turnEnded(!!sc.interrupted), this.flush());
  }
  private dropped(e: CloseEvent) {
    if (this.closed) return;
    if (this.handle) return void this.resume();
    this.end(e.code === 1008 ? 'The call timed out.' : e.reason ? `The call dropped: ${e.reason}` : 'The call dropped.');
  }
  private async resume(old?: WebSocket) {
    if (this.closed) return;
    this.on.reconnecting();
    const prev = old ?? this.ws;
    void ((this.ws = undefined), (this.ready = false));
    if (prev) {
      prev.onclose = null;
      try {
        prev.close(1000);
      } catch {
        /* already closed */
      }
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
    if (!this.ready || this.busy || this.ws?.readyState !== WebSocket.OPEN || !this.outbox.length) return;
    // The owner is mid-sentence: wait until they pause.
    if (!this.on.talking?.()) this.talkingSince = 0;
    else if (Date.now() - (this.talkingSince ||= Date.now()) < TALKING_CAP_MS) return void (clearTimeout(this.hearing), (this.hearing = setTimeout(() => this.flush(), 250)));
    // Then until Gemini answers them (capped), so a request in their words reaches the relay before this reply does.
    const talking = Math.max(this.heardAt + HEARING_MS, this.unanswered ? this.heardAt + ANSWER_MS : 0) - Date.now();
    if (talking > 0) return void (clearTimeout(this.hearing), (this.hearing = setTimeout(() => this.flush(), talking)));
    const out = this.outbox;
    void ((this.outbox = []), (this.unspoken = []), (this.talkingSince = 0));
    for (const o of out) {
      if (o.kind === 'text') {
        this.ws.send(JSON.stringify({ realtimeInput: { text: o.text } }));
        this.unspoken.push(o.text);
        continue;
      }
      const here = o.responses.filter((r) => this.calls.has(r.id));
      if (here.length) this.ws.send(JSON.stringify({ toolResponse: { functionResponses: here } }));
      // Replies to calls lost on reconnect or barge-in can only go out as updates.
      for (const r of o.responses) {
        const text = asUpdate(r);
        const answered = this.calls.delete(r.id);
        if (!text) continue;
        if (!answered) this.ws.send(JSON.stringify({ realtimeInput: { text } }));
        this.unspoken.push(text);
      }
    }
    if (this.unspoken.length) this.handedAt = Date.now();
  }
  sendAudio(pcm: Int16Array) {
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ realtimeInput: { audio: { data: pcmToBase64(pcm), mimeType: 'audio/pcm;rate=16000' } } }));
  }
  /** Text for Gemini, sent when it is free to take it. */
  sendText(text: string) {
    this.queue({ kind: 'text', text });
  }
  respond(responses: VoiceToolResponse[]) {
    this.queue({ kind: 'tool', responses });
  }
  private queue(o: Outgoing) {
    void (this.outbox.push(o), this.flush());
  }
  get connected(): boolean {
    return this.ready && this.ws?.readyState === WebSocket.OPEN;
  }
  /** Ends the call from our side. */
  close() {
    if (this.closed) return;
    void ((this.closed = true), (this.outbox = []), clearTimeout(this.hearing), this.abort?.('The call ended.'));
    const ws = this.ws;
    this.ws = undefined;
    if (ws) {
      ws.onclose = null;
      try {
        ws.close(1000, 'Call ended');
      } catch {
        /* already closed */
      }
    }
  }
  private end(error?: string) {
    if (this.closed) return;
    this.close();
    this.on.ended(error);
  }
}
