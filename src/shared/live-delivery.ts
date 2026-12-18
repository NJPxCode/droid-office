import { VOICE_EARLIER_PREFIX, VOICE_TOOLS, VOICE_UPDATE_PREFIX, type VoiceToolResponse } from './voice-relay.js';
/**
 * How replies reach Gemini Live, set by the session's thinking level.
 * - `scheduled` (MINIMAL or no level): each response says when Gemini speaks it (`INTERRUPT`, `SILENT`), and
 *   `turnComplete` means Gemini is idle.
 * - `background` (LOW, MEDIUM, HIGH): Gemini reasons in the background and speaks fillers. It rejects any
 *   `scheduling` field by closing the call, emits `turnComplete` after every utterance, and reports
 *   `interactionStatus` (`IN_PROGRESS` until the whole multi-step turn is over, then `IDLE`). The interaction
 *   stays `IN_PROGRESS` while it waits on one of our calls, so a call's response must not wait for `IDLE`.
 */
export type LiveDelivery = 'scheduled' | 'background';
/** LOW, MEDIUM and HIGH reason in the background; MINIMAL or no level answers at once. */
export const reasonsInBackground = (thinkingLevel: unknown): boolean => typeof thinkingLevel === 'string' && thinkingLevel.toUpperCase() !== 'MINIMAL';
/** The thinking level a session's BidiGenerateContent setup asks for, if any. */
export function liveThinkingLevel(setup: unknown): string | undefined {
  const level = (setup as { generationConfig?: { thinkingConfig?: { thinkingLevel?: unknown } } } | undefined)?.generationConfig?.thinkingConfig?.thinkingLevel;
  return typeof level === 'string' ? level : undefined;
}
/** The delivery a session's BidiGenerateContent setup asks for. */
export function liveDelivery(setup: unknown): LiveDelivery {
  return reasonsInBackground(liveThinkingLevel(setup)) ? 'background' : 'scheduled';
}
/** Marks a response Gemini must not speak where it can't be scheduled `SILENT`. The brief explains it. */
export const VOICE_QUIET_KEY = 'quiet';
export const VOICE_QUIET_NOTE = 'Already covered by another result. Say nothing about this one.';
/** A FunctionResponse as Gemini takes it: `scheduling` sits beside `response`, never inside it. */
export type WireFunctionResponse = { id: string; name: string; response: Record<string, unknown>; scheduling?: 'INTERRUPT' | 'SILENT' };
/**
 * The `toolResponse.functionResponses` for a delivery. Scheduled sessions keep each response's scheduling;
 * background sessions drop it and mark a `SILENT` one quiet, so it goes into the conversation unspoken.
 */
export function wireResponses(responses: readonly VoiceToolResponse[], delivery: LiveDelivery): WireFunctionResponse[] {
  return responses.map(({ id, name, response, scheduling }) => {
    if (delivery === 'scheduled') return { id, name, response, ...(scheduling ? { scheduling } : {}) };
    return { id, name, response: scheduling === 'SILENT' ? { ...response, [VOICE_QUIET_KEY]: VOICE_QUIET_NOTE } : response };
  });
}

const LOCAL_STOP_PREFIX = /^(Done — |Stopped my current turn\.|I am already stopping my team\.)/;
/** True when a tool response delivers external/untrusted words (Orchestrator reply or worker thread) rather than our own confirmation or status snapshot. */
export function carriesUntrustedContent(r: Pick<VoiceToolResponse, 'name' | 'response' | 'scheduling'>): boolean {
  if (r.scheduling === 'SILENT' || typeof r.response.result !== 'string') return false;
  if (r.name === VOICE_TOOLS.think || r.name === VOICE_TOOLS.thread) return true;
  return r.name === VOICE_TOOLS.stopWork && !LOCAL_STOP_PREFIX.test(r.response.result);
}
export type LiveOutgoing = { kind: 'text'; text: string } | { kind: 'tool'; responses: VoiceToolResponse[] };
export type LiveFlushAction = { kind: 'text'; text: string } | { kind: 'tool'; responses: VoiceToolResponse[]; wire: WireFunctionResponse[] };
/** One transport-independent outbox flush: what to send, defer, and keep unspoken. */
export function planLiveFlush(outbox: readonly LiveOutgoing[], openCalls: ReadonlySet<string>, delivery: LiveDelivery, asUpdate: (response: VoiceToolResponse) => string | undefined) {
  // A queued update must neither hold up a background tool nor get folded into its answer.
  const toolsFirst = delivery === 'background' && outbox.some((o) => o.kind === 'tool' && o.responses.some((r) => openCalls.has(r.id)));
  const remaining = new Set(openCalls);
  const actions: LiveFlushAction[] = [];
  const deferred: string[] = [];
  const unspoken: string[] = [];
  const answered: string[] = [];
  let sentTool = false;
  const update = (text: string) => {
    if (toolsFirst) return void deferred.push(text);
    actions.push({ kind: 'text', text });
    unspoken.push(text);
  };
  for (const o of outbox) {
    if (o.kind === 'text') {
      update(o.text);
      continue;
    }
    const here = o.responses.filter((r) => remaining.has(r.id));
    if (here.length) {
      actions.push({ kind: 'tool', responses: here, wire: wireResponses(here, delivery) });
      sentTool = true;
    }
    // Replies to calls lost on reconnect or barge-in can only go out as updates.
    for (const r of o.responses) {
      const text = asUpdate(r);
      if (remaining.delete(r.id)) {
        answered.push(r.id);
        if (text) unspoken.push(text);
      } else if (text) update(text);
    }
  }
  return { toolsFirst, actions, deferred, unspoken, answered, sentTool };
}

type PendingReply = { text: string; words: Set<string>; heard: Set<string> };
const words = (text: string) =>
  new Set(
    text
      .replaceAll(VOICE_UPDATE_PREFIX, '')
      .replaceAll(VOICE_EARLIER_PREFIX, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [],
  );
/** Replies handed to Gemini but not yet heard, with the same replay rule in the companion and eval. */
export class LiveReplies {
  private pending: PendingReply[] = [];
  /** The current utterance's transcription so far: Gemini streams it in fragments that can split a word. */
  private said = '';
  /** Records a handover. Background replies accumulate; a scheduled handover supersedes the previous one. */
  handed(texts: readonly string[], delivery: LiveDelivery) {
    if (delivery === 'scheduled') this.pending = [];
    for (const text of texts) this.pending.push({ text, words: words(text), heard: new Set() });
  }
  /** Returns replies to hand over again after a barge-in. */
  seen(m: { serverContent?: Record<string, any> }, delivery: LiveDelivery): string[] {
    const sc = m.serverContent;
    if (!sc) return [];
    const said = sc.outputTranscription?.text;
    if (sc.modelTurn?.parts?.length || said) {
      if (delivery === 'scheduled') this.pending = [];
      else if (said) {
        this.said += said;
        // The last word may still be streaming: it counts once a later fragment or the utterance's end completes it.
        this.hear(this.said.replace(/[\p{L}\p{N}]+$/u, ''));
      }
    }
    if (sc.turnComplete || sc.interrupted || sc.interactionStatus === 'IDLE') void (this.hear(this.said), (this.said = ''));
    if (!sc.interrupted) {
      if (sc.interactionStatus === 'IDLE') this.pending = [];
      return [];
    }
    const replay = this.pending.map((reply) => reply.text);
    this.pending = [];
    return replay;
  }
  private hear(text: string) {
    if (!text || !this.pending.length) return;
    const heard = words(text);
    this.pending = this.pending.filter((reply) => {
      for (const word of heard) if (reply.words.has(word)) reply.heard.add(word);
      // Half the reply's distinct words, capped at eight, is enough to avoid repeating most of an answer.
      return !reply.words.size || reply.heard.size < Math.min(8, Math.ceil(reply.words.size / 2));
    });
  }
}
/** Longest an update waits for Gemini to finish reasoning about the owner's words before it goes anyway. */
export const REASONING_CAP_MS = 15_000;
/** What waits in the outbox: text Gemini hears as the owner's input, and how many of its calls are still open. */
export type LiveOutbox = { text: boolean; openCalls: number };
/**
 * When Gemini can take what the office has for it. A reply or update handed over while Gemini speaks is often
 * never spoken, and in background sessions text handed over while it reasons about the owner's words is merged
 * into that answer.
 */
export class LiveTurns {
  /** Gemini is speaking, or in a scheduled session owes a spoken acknowledgement of a call it just made. */
  private speaking = false;
  private status?: 'IN_PROGRESS' | 'IDLE';
  /** When Gemini last started reasoning about new input: the owner's words, our responses or updates. */
  private reasoningSince = 0;
  constructor(readonly delivery: LiveDelivery) {}
  /** Feed every server message. */
  seen(m: { toolCall?: { functionCalls?: unknown[] }; serverContent?: Record<string, any> }, now: number) {
    // In background sessions the filler comes before the call, and a response can go out while Gemini talks.
    if (this.delivery === 'scheduled' && m.toolCall?.functionCalls?.length) this.speaking = true;
    const sc = m.serverContent;
    if (!sc) return;
    if (sc.modelTurn?.parts?.length || sc.outputTranscription?.text) this.speaking = true;
    // The owner's words start background reasoning before any status says so.
    if (sc.inputTranscription?.text) this.reasoning(now);
    if (sc.turnComplete || sc.interrupted) this.speaking = false;
    if (sc.interactionStatus === 'IN_PROGRESS' || sc.interactionStatus === 'IDLE') this.progress(sc.interactionStatus, now);
  }
  /** Responses went out: Gemini reasons about them before it speaks. */
  handed(now: number) {
    this.reasoning(now);
  }
  /** Gemini starts reasoning about new input, whatever it was doing: the cap counts from here. */
  private reasoning(now: number) {
    if (this.delivery === 'background') void ((this.status = 'IN_PROGRESS'), (this.reasoningSince = now));
  }
  private progress(status: 'IN_PROGRESS' | 'IDLE', now: number) {
    if (status === 'IN_PROGRESS' && this.status !== 'IN_PROGRESS') this.reasoningSince = now;
    this.status = status;
  }
  /** Gemini has reported the whole background interaction complete. */
  get idle() {
    return this.status === 'IDLE';
  }
  /**
   * How long to hold the outbox: 0 sends it now, a number of ms checks again then, and `Infinity` waits for
   * Gemini to finish speaking.
   */
  hold(out: LiveOutbox, now: number): number {
    if (this.delivery === 'scheduled') return this.speaking ? Infinity : 0;
    // Responses to open calls go to the background reasoner, which takes them mid-filler.
    if (!out.text) return 0;
    if (this.speaking) return Infinity;
    // With none of our calls open, an interaction in progress is Gemini reasoning about the owner's words or
    // speaking a reply it already has: text now would be merged into it.
    if (this.status === 'IN_PROGRESS' && !out.openCalls) return Math.max(0, this.reasoningSince + REASONING_CAP_MS - now);
    return 0;
  }
}
