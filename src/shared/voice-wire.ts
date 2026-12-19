/**
 * The office-hosted voice call (`/ws/voice`). The office holds the Gemini Live session and the relay to the
 * Orchestrator; the companion only streams its microphone up and plays Gemini's speech back, showing what the
 * office says. Binary frames carry audio: 16 kHz mono PCM16 up, 24 kHz mono PCM16 down, little-endian.
 */
export const VOICE_CALL_PATH = '/ws/voice';

export type VoiceAudioFormat = 'mp3' | 'wav';
export type VoiceSentenceKey = { generationId: string; messageId: string; sentenceIndex: number };
export type VoiceWordTiming = { text: string; startMs: number; endMs: number };
export type VoicePlaybackProgress = VoiceSentenceKey & {
  /** Report completion once the sentence actually finishes playing. Word counts are relative to this sentence and include only fully played words. */
  completed: boolean;
  wordsHeard?: number;
};
export type VoiceHistoryMessage = { messageId: string; sentences: { sentenceIndex: number; text: string }[] };

/** All narration frames are JSON. Clients must send start after upgrading. Closing the socket also ends the call. */
export type VoiceClientMessage =
  | { t: 'start' }
  | { t: 'end' }
  | { t: 'type'; text: string }
  | ({ t: 'playback-progress' } & VoicePlaybackProgress)
  | { t: 'interrupt'; generationId: string; turnId?: string; progress?: VoicePlaybackProgress }
  | { t: 'stop-speaking'; generationId: string }
  | { t: 'replay'; messageId?: string }
  | { t: 'history' };

/** The server owns work status. Clients show speaking and hide the composer only while playback is audible. */
export type VoiceServerMessage =
  | { t: 'started'; startedAt: number; generationId: string }
  | { t: 'state'; phase: 'idle' | 'working' | 'waiting'; turnId?: string; work?: VoiceCallWork }
  /** Clears playback and invalidates frames/progress from older generations, including on replay. */
  | { t: 'playback-reset'; generationId: string }
  | { t: 'message'; generationId: string; messageId: string; replay: boolean }
  | ({ t: 'sentence'; text: string; words?: VoiceWordTiming[] } & VoiceSentenceKey)
  /** Concatenate decoded data by chunkIndex (starting at zero) through final for one independently decodable sentence. */
  | ({ t: 'audio'; format: VoiceAudioFormat; sampleRate: number; chunkIndex: number; final: boolean; data: string } & VoiceSentenceKey)
  | { t: 'history'; messages: VoiceHistoryMessage[] }
  | { t: 'error'; text: string }
  | { t: 'ended'; text: string; failed: boolean };

const object = (v: unknown): Record<string, unknown> | undefined => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 160;
const index = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
function progress(v: unknown): VoicePlaybackProgress | undefined {
  const p = object(v);
  if (!p || !id(p.generationId) || !id(p.messageId) || !index(p.sentenceIndex) || typeof p.completed !== 'boolean' || (p.wordsHeard !== undefined && !index(p.wordsHeard))) return;
  return { generationId: p.generationId, messageId: p.messageId, sentenceIndex: p.sentenceIndex, completed: p.completed, ...(p.wordsHeard === undefined ? {} : { wordsHeard: p.wordsHeard }) };
}
export function parseVoiceClientMessage(raw: string): VoiceClientMessage | undefined {
  let v: Record<string, unknown> | undefined;
  try {
    v = object(JSON.parse(raw));
  } catch {
    return;
  }
  switch (v?.t) {
    case 'start':
    case 'end':
    case 'history':
      return { t: v.t };
    case 'type':
      if (typeof v.text === 'string' && v.text.length <= 20_000 && v.text.trim()) return { t: v.t, text: v.text };
      return;
    case 'replay':
      if (v.messageId === undefined || id(v.messageId)) return { t: v.t, ...(v.messageId === undefined ? {} : { messageId: v.messageId }) };
      return;
    case 'stop-speaking':
      if (id(v.generationId)) return { t: v.t, generationId: v.generationId };
      return;
    case 'interrupt': {
      const heard = progress(v.progress);
      if (id(v.generationId) && (v.turnId === undefined || id(v.turnId)) && (v.progress === undefined || heard?.generationId === v.generationId)) return { t: v.t, generationId: v.generationId, turnId: v.turnId, progress: heard };
      return;
    }
    case 'playback-progress': {
      const heard = progress(v);
      if (heard) return { t: v.t, ...heard };
    }
  }
}

export const VOICE_MIC_RATE = 16_000;
export const VOICE_SPEAKER_RATE = 24_000;
/** What the call is doing, for the dock's header. */
export type VoiceCallPhase = 'connecting' | 'listening' | 'hearing' | 'speaking' | 'working' | 'waiting' | 'reconnecting';
export type VoiceNoteTone = 'info' | 'sent' | 'warn';
/** What the Orchestrator and its team are on, for the dock's work strip. `timed` while a turn from this call runs, so the dock shows its clock. */
export type VoiceCallWork = { label: string; paused: boolean; timed: boolean; team: { name: string; floor: string; doing?: string }[]; more: number };
/** From the companion. Closing the socket hangs up too. */
export type VoiceCallUp = { t: 'type'; text: string } | { t: 'hangup' };
/** A companion's JSON message, or undefined when it is neither a hang-up nor typed text. */
export function parseVoiceCallUp(raw: string): VoiceCallUp | undefined {
  let m: { t?: unknown; text?: unknown } | null;
  try {
    m = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (m?.t === 'hangup') return { t: 'hangup' };
  if (m?.t === 'type' && typeof m.text === 'string') return { t: 'type', text: m.text };
  return undefined;
}
/** The work strip's label while only the Orchestrator's team works: up to three names, then a count. */
export function stillWorkingLabel(names: readonly string[]): string {
  const shown = names.slice(0, 3);
  const listed = shown.length < 3 ? shown.join(' and ') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
  return `${listed}${names.length > 3 ? ` and ${names.length - 3} more` : ''} ${names.length === 1 ? 'is' : 'are'} still working`;
}
/** To the companion. */
export type VoiceCallDown =
  /** Gemini is listening. `resumed` after a reconnect that kept the conversation. */
  | { t: 'ready'; resumed: boolean }
  /** The dock's header and work strip. `reading` is a reply or question the dock already shows. `cost` is formatted, absent when the model's rates are unknown. */
  | { t: 'state'; phase: VoiceCallPhase; reading?: 'reply' | 'question'; cost?: string; work?: VoiceCallWork }
  /** The owner's words as Gemini heard them, streamed. */
  | { t: 'heard'; text: string }
  /** Gemini's words, streamed; none while it reads out a reply the dock shows. */
  | { t: 'said'; text: string }
  /** Gemini finished or was cut off: the next words start new lines. */
  | { t: 'turn' }
  /** The owner barged in: drop the speech still queued. */
  | { t: 'interrupted' }
  /** The Orchestrator started a working turn. */
  | { t: 'working' }
  | { t: 'note'; text: string; tone: VoiceNoteTone }
  /** An Orchestrator reply, or an update nobody on the call asked for. */
  | { t: 'reply'; text: string; update: boolean }
  /** The call is over. `text` says why, with its length and cost; `failed` when it didn't end by hanging up. */
  | { t: 'ended'; text: string; failed: boolean };
