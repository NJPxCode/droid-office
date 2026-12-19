import type { VoicePlaybackProgress, VoiceSentenceKey, VoiceServerMessage, VoiceWordTiming } from '../../shared/voice-wire';

type Sentence = Extract<VoiceServerMessage, { t: 'sentence' }>;
type AudioChunk = Extract<VoiceServerMessage, { t: 'audio' }>;
type Queued = { sentence: Sentence; parts: Uint8Array[]; nextChunk: number; final?: boolean; buffer?: AudioBuffer; failed?: boolean };
type Playing = { sentence: Sentence; source: AudioBufferSourceNode; startedAt: number; duration: number };
type SpeakerEvents = {
  caption?(text: string): void;
  progress?(progress: VoicePlaybackProgress): void;
  error?(text: string): void;
};

function chunkBytes(data: string): Uint8Array {
  const raw = atob(data);
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
}

export const fullyPlayedWords = (words: readonly VoiceWordTiming[], elapsedMs: number): number => words.filter(({ endMs }) => endMs <= elapsedMs).length;
const sentenceId = ({ messageId, sentenceIndex }: VoiceSentenceKey) => JSON.stringify([messageId, sentenceIndex]);

export class Speaker {
  private readonly ctx = new AudioContext();
  private generation?: string;
  private readonly queue = new Map<string, Queued>();
  private readonly seen = new Set<string>();
  private playing?: Playing;
  private awaitingReset = false;
  private timer?: ReturnType<typeof setInterval>;
  private reported?: VoicePlaybackProgress;

  constructor(private readonly events: SpeakerEvents) {
    this.ctx.onstatechange = () => this.playNext();
    this.resume();
  }

  resume() {
    if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') void this.ctx.resume().catch(() => undefined);
  }

  reset(generation?: string) {
    this.generation = generation;
    this.awaitingReset = false;
    this.seen.clear();
    this.clearPlayback();
  }

  cut() {
    this.awaitingReset = true;
    this.clearPlayback();
  }

  continueAfterError() {
    if (!this.awaitingReset) return;
    this.awaitingReset = false;
    this.playNext();
  }

  private clearPlayback() {
    const playing = this.playing;
    this.playing = this.reported = undefined;
    this.queue.clear();
    clearInterval(this.timer);
    if (playing) {
      playing.source.onended = null;
      playing.source.stop();
      playing.source.disconnect();
      this.events.caption?.('');
    }
  }

  sentence(sentence: Sentence) {
    if (sentence.generationId !== this.generation) return;
    const id = sentenceId(sentence);
    if (this.seen.has(id)) return;
    this.seen.add(id);
    this.queue.set(id, { sentence, parts: [], nextChunk: 0 });
  }

  async audio(chunk: AudioChunk) {
    if (chunk.generationId !== this.generation) return;
    const id = sentenceId(chunk);
    const item = this.queue.get(id);
    if (!item || item.final || item.failed || chunk.chunkIndex < item.nextChunk) return;
    try {
      if (chunk.chunkIndex !== item.nextChunk) throw new Error('Missing audio chunk');
      item.parts.push(chunkBytes(chunk.data));
      item.nextChunk++;
      if (!chunk.final) return;
      item.final = true;
      const file = new Uint8Array(item.parts.reduce((n, part) => n + part.length, 0));
      let offset = 0;
      for (const part of item.parts) {
        file.set(part, offset);
        offset += part.length;
      }
      item.parts = [];
      const buffer = await this.ctx.decodeAudioData(file.buffer);
      // A reset may replace the same message and sentence while its previous file is decoding.
      if (this.queue.get(id) !== item) return;
      item.buffer = buffer;
    } catch {
      if (this.queue.get(id) !== item) return;
      item.failed = true;
      item.parts = [];
      this.events.error?.('Couldn’t play a narrated sentence.');
    }
    this.playNext();
  }

  get speaking() {
    return this.playing !== undefined;
  }

  progress(completed = false): VoicePlaybackProgress | undefined {
    const playing = this.playing;
    if (!playing) return this.reported;
    const { generationId, messageId, sentenceIndex, words } = playing.sentence;
    const elapsed = completed ? playing.duration : Math.min(playing.duration, Math.max(0, this.ctx.currentTime - playing.startedAt));
    return { generationId, messageId, sentenceIndex, completed, ...(words ? { wordsHeard: fullyPlayedWords(words, elapsed * 1000) } : {}) };
  }

  private report(completed = false) {
    const progress = this.progress(completed);
    if (!progress) return;
    const last = this.reported;
    if (last && sentenceId(last) === sentenceId(progress) && last.completed === progress.completed && last.wordsHeard === progress.wordsHeard) return;
    this.reported = progress;
    this.events.progress?.(progress);
  }

  private playNext() {
    if (this.awaitingReset || this.playing || this.ctx.state !== 'running') return;
    for (const [id, item] of this.queue) {
      if (item.failed) {
        this.queue.delete(id);
        continue;
      }
      if (!item.buffer) return;
      this.queue.delete(id);
      const source = this.ctx.createBufferSource();
      source.buffer = item.buffer;
      const startedAt = this.ctx.currentTime;
      const playing = { sentence: item.sentence, source, startedAt, duration: item.buffer.duration };
      this.playing = playing;
      source.connect(this.ctx.destination);
      source.onended = () => {
        if (this.playing !== playing) return;
        this.report(true);
        clearInterval(this.timer);
        source.disconnect();
        this.playing = undefined;
        this.playNext();
        if (!this.playing) this.events.caption?.('');
      };
      source.start(startedAt);
      this.events.caption?.(item.sentence.text);
      this.report();
      if (item.sentence.words) this.timer = setInterval(() => this.report(), 80);
      return;
    }
  }

  close() {
    this.reset();
    this.ctx.onstatechange = null;
    void this.ctx.close().catch(() => undefined);
  }
}

export function playVoicePreview(data: string, format: 'mp3' | 'wav') {
  const url = URL.createObjectURL(new Blob([chunkBytes(data) as Uint8Array<ArrayBuffer>], { type: format === 'mp3' ? 'audio/mpeg' : 'audio/wav' }));
  return { url, dispose: () => URL.revokeObjectURL(url) };
}
