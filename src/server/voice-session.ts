import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import type { MissionControlState } from '../shared/mission-control.js';
import {
  parseVoiceClientMessage,
  stillWorkingLabel,
  type VoiceAudioFormat,
  type VoiceClientMessage,
  type VoiceHistoryMessage,
  type VoicePlaybackProgress,
  type VoiceSentenceKey,
  type VoiceServerMessage,
  type VoiceWordTiming,
} from '../shared/voice-wire.js';
import { caption } from './voice-rewrite.js';
import type { SynthesizedVoice } from './voice-providers.js';
import type { NarrationMessage } from './voice-transcript.js';

type Caller = { device?: string; dashboard: boolean };
type Audio = SynthesizedVoice & { format: VoiceAudioFormat; sampleRate: number };
type CallConfig = {
  rewrite(message: NarrationMessage, cancel: AbortSignal): Promise<string[]>;
  synth(text: string, cancel: AbortSignal): Promise<Audio>;
};
type Watcher = { start(): Promise<void>; wake(): void; close(): void };
export type VoiceOffice = {
  config(): Promise<CallConfig | { error: string }>;
  mission(): MissionControlState;
  turn(): { id?: string; working: boolean; waiting: boolean };
  prompt(text: string, device?: string, interruption?: string): string | undefined;
  interrupt(): boolean;
  watch(startedAt: number, message: (message: NarrationMessage) => void, rewound: (active: ReadonlySet<string>) => void): Watcher;
  now?(): number;
};
export type VoicePeer = { send(message: VoiceServerMessage): void; close(): void };
type Sentence = { spoken: string; text: string; audio?: Omit<Audio, 'audio'> & { file: string } };
type Narration = { messageId: string; sentences: Sentence[] };
type NarrationJob = NarrationMessage & { nextSentence?: number };
type Heard = { started: boolean; completed: boolean; words: number };
type Generation = {
  id: string;
  cancel: AbortController;
  sent: Map<string, Set<number>>;
  heard: Map<string, Map<number, Heard>>;
  last?: string;
  replayId?: string;
  replaying?: true;
};
const generation = (): Generation => ({ id: randomUUID(), cancel: new AbortController(), sent: new Map(), heard: new Map() });
const AUDIO_CHUNK_BYTES = 24 * 1024;
const MAX_SOCKET_BUFFER = 16 * 1024 * 1024;
const PING_MS = 15_000;
const PROMPT_RETRY_MS = 200;

function exactWords(words: VoiceWordTiming[], count: number) {
  return words
    .slice(0, count)
    .map((word) => word.text)
    .join(' ');
}

function interruptNote(now: number, latest?: Narration, heard?: Map<number, Heard>) {
  const lines = [`The owner interrupted at ${new Date(now).toISOString()}.`];
  if (latest) {
    for (const [i, sentence] of latest.sentences.entries()) {
      const playback = heard?.get(i);
      if (playback?.completed) lines.push(`Heard sentence ${i + 1}: ${JSON.stringify(sentence.text)}`);
      else if (playback?.words && sentence.audio?.words?.length) lines.push(`Heard up to ${JSON.stringify(exactWords(sentence.audio.words, playback.words))} in sentence ${i + 1}. Did not hear the rest of ${JSON.stringify(sentence.text)}`);
      else lines.push(`Did not hear sentence ${i + 1} in full: ${JSON.stringify(sentence.text)}`);
    }
  } else lines.push('No narration playback was reported.');
  return lines.join('\n').slice(0, 12_000);
}

export class VoiceSession {
  private watcher?: Watcher;
  private config?: CallConfig;
  private started = false;
  private starting = false;
  private ended = false;
  private shown = '';
  private interruptedTurn?: { id?: string };
  private pendingPrompt?: { text: string; turnId?: string };
  private promptRetry?: NodeJS.Timeout;
  private current = generation();
  private cacheDir?: Promise<string>;
  private queue: NarrationJob[] = [];
  private readonly history = new Map<string, Narration>();
  private active?: NarrationJob;
  private pendingNote?: string;

  constructor(
    private readonly office: VoiceOffice,
    private readonly peer: VoicePeer,
    private readonly closed: () => void,
    private readonly caller: Caller,
  ) {}

  command(raw: string) {
    if (this.ended) return;
    const message = parseVoiceClientMessage(raw);
    if (!message) return;
    if (message.t === 'end') return this.stop();
    if (message.t === 'start') return void this.start();
    if (!this.started) return;
    switch (message.t) {
      case 'history':
        return this.sendHistory();
      case 'type':
        return this.submit(message.text);
      case 'playback-progress':
        return this.progress(message);
      case 'stop-speaking':
        if (message.generationId === this.current.id) {
          this.resetPlayback(true, this.current.last ?? this.current.replayId ?? this.current.sent.keys().next().value ?? this.active?.id);
          this.next();
        }
        return;
      case 'interrupt':
        return this.interrupt(message);
      case 'replay':
        return void this.replay(message.messageId);
    }
  }

  private async start() {
    if (this.started || this.starting) return;
    this.starting = true;
    const startedAt = this.now();
    const state = this.office.mission().orchestrator;
    if (!state.settings.on) return this.stop('The Orchestrator is off. Turn it on in Settings \u2192 Orchestrator.', true);
    try {
      this.watcher = this.office.watch(
        startedAt,
        (message) => this.enqueue(message),
        (active) => this.rewound(active),
      );
      const [config] = await Promise.all([this.office.config(), this.watcher.start()]);
      if (this.ended) return;
      if ('error' in config) return this.stop(config.error, true);
      this.config = config;
      this.started = true;
      this.peer.send({ t: 'started', startedAt, generationId: this.current.id });
      this.missionChanged();
      this.next();
    } catch {
      this.stop('Could not start a narration call.', true);
    }
  }

  private now() {
    return (this.office.now ?? Date.now)();
  }

  wake() {
    this.watcher?.wake();
    this.flushPrompt();
  }

  missionChanged() {
    if (!this.started || this.ended) return;
    const mission = this.office.mission().orchestrator;
    if (!mission.settings.on) return this.stop('The Orchestrator was turned off.', true);
    const { working, waiting, id } = this.office.turn();
    if (id !== this.interruptedTurn?.id || !working) this.interruptedTurn = undefined;
    const team = mission.team.filter((m) => m.status === 'working' || m.status === 'starting');
    const phase = waiting ? 'waiting' : working ? 'working' : 'idle';
    const asked = mission.agent?.worker?.lastInputAt !== undefined;
    const msg: VoiceServerMessage = {
      t: 'state',
      phase,
      turnId: id,
      ...(waiting || working || team.length
        ? {
            work: {
              label: waiting ? 'Paused until you answer' : working ? (asked ? 'Working on your request' : 'Working on an update') : stillWorkingLabel(team.map((m) => m.name)),
              paused: waiting,
              timed: working && !waiting,
              team: team.slice(0, 4).map((m) => ({ name: m.name, floor: m.floorName, doing: m.activity || (m.status === 'starting' ? 'Starting' : undefined) })),
              more: Math.max(0, team.length - 4),
            },
          }
        : {}),
    };
    const json = JSON.stringify(msg);
    if (json !== this.shown) {
      this.shown = json;
      this.peer.send(msg);
    }
    this.flushPrompt();
  }

  private submit(text: string) {
    const { id, waiting } = this.office.turn();
    if (waiting) return this.error('Answer the Orchestrator\u2019s question in the office before sending a message.');
    if (this.pendingPrompt) return this.error('A message is already waiting for the interrupted turn to stop.');
    this.pendingPrompt = { text, turnId: id };
    this.flushPrompt();
  }

  private flushPrompt() {
    const prompt = this.pendingPrompt;
    if (this.ended || !prompt) return;
    const { id, waiting, working } = this.office.turn();
    if (waiting || working) {
      if (!waiting && working && prompt.turnId === id && (!this.interruptedTurn || this.interruptedTurn.id !== id) && this.cancelTurn(id)) {
        this.pendingNote ??= this.note();
        this.resetPlayback();
      }
      // Escape returns before Droid accepts another paste. The screen can settle without a Stop hook.
      this.promptRetry ??= setTimeout(() => {
        this.promptRetry = undefined;
        this.flushPrompt();
      }, PROMPT_RETRY_MS).unref();
      return;
    }
    clearTimeout(this.promptRetry);
    this.promptRetry = undefined;
    this.pendingPrompt = undefined;
    const error = this.office.prompt(prompt.text, this.caller.device, this.pendingNote);
    if (error) return this.error(error);
    this.pendingNote = undefined;
  }

  private cancelTurn(id?: string) {
    if (!this.office.interrupt()) return false;
    this.interruptedTurn = { id };
    return true;
  }

  private interrupt(message: Extract<VoiceClientMessage, { t: 'interrupt' }>) {
    const turn = this.office.turn();
    if (this.current.id !== message.generationId || turn.id !== message.turnId) return;
    if (message.progress) this.progress(message.progress);
    this.pendingNote = this.note();
    this.resetPlayback();
    if (turn.working) this.cancelTurn(turn.id);
  }

  private note() {
    const id = this.current.last;
    return interruptNote(this.now(), id ? this.history.get(id) : undefined, id ? this.current.heard.get(id) : undefined);
  }

  private progress(progress: VoicePlaybackProgress) {
    const current = this.current;
    if (progress.generationId !== current.id || !current.sent.get(progress.messageId)?.has(progress.sentenceIndex)) return;
    const sentence = this.history.get(progress.messageId)?.sentences[progress.sentenceIndex];
    if (!sentence?.audio) return;
    let heard = current.heard.get(progress.messageId);
    if (!heard) current.heard.set(progress.messageId, (heard = new Map()));
    const previous = heard.get(progress.sentenceIndex);
    const words = sentence.audio.words?.length ?? 0;
    const completed = progress.completed || previous?.completed === true;
    heard.set(progress.sentenceIndex, { started: true, completed, words: completed ? words : Math.max(previous?.words ?? 0, Math.min(progress.wordsHeard ?? 0, words)) });
    current.last = progress.messageId;
  }

  private resetPlayback(keepQueue = false, skip?: string, kept?: ReadonlySet<string>) {
    if (keepQueue) {
      const resume = new Map<string, NarrationJob>();
      const eligible = (id: string) => id !== skip && (!kept || kept.has(id));
      for (const [id, indices] of this.current.sent) {
        if (!eligible(id) || id === this.current.replayId) continue;
        const nextSentence = [...indices].find((index) => !this.current.heard.get(id)?.get(index)?.completed);
        if (nextSentence !== undefined) resume.set(id, { id, text: '', nextSentence });
      }
      if (this.active && eligible(this.active.id) && !resume.has(this.active.id)) {
        const sent = this.current.sent.get(this.active.id);
        resume.set(this.active.id, sent?.size ? { ...this.active, nextSentence: Math.max(...sent) + 1 } : this.active);
      }
      this.queue = [...resume.values(), ...this.queue];
    } else this.queue = [];
    this.current.cancel.abort();
    this.current = generation();
    this.active = undefined;
    this.peer.send({ t: 'playback-reset', generationId: this.current.id });
  }

  private rewound(kept: ReadonlySet<string>) {
    this.queue = this.queue.filter((m) => kept.has(m.id));
    if ((this.active && !kept.has(this.active.id)) || [...this.current.sent].some(([id, indices]) => !kept.has(id) && [...indices].some((index) => !this.current.heard.get(id)?.get(index)?.completed))) {
      this.resetPlayback(true, undefined, kept);
      this.next();
    }
  }

  private enqueue(message: NarrationMessage) {
    this.queue.push(message);
    this.next();
  }

  private next() {
    if (!this.started || this.ended || this.active || this.current.replaying || !this.config) return;
    const message = this.queue.shift();
    if (!message) return;
    const gen = this.current;
    this.active = message;
    void this.narrate(message, gen, this.config)
      .catch(() => {
        if (!gen.cancel.signal.aborted) this.error('Could not narrate this message.');
      })
      .finally(() => {
        if (this.current !== gen) return;
        this.active = undefined;
        this.next();
      });
  }

  private async narrate(message: NarrationJob, gen: Generation, config: CallConfig) {
    const signal = gen.cancel.signal;
    let item = this.history.get(message.id);
    if (!item) {
      const result = await config.rewrite(message, signal);
      signal.throwIfAborted();
      const sentences = result.map((spoken) => ({ spoken, text: caption(spoken) })).filter((s) => s.text);
      if (!sentences.length) return;
      item = { messageId: message.id, sentences };
    }
    let announced = false;
    for (let index = message.nextSentence ?? 0; index < item.sentences.length; index++) {
      const sentence = item.sentences[index];
      const cached = !!sentence.audio;
      let audio: Buffer;
      try {
        if (sentence.audio) audio = await readFile(sentence.audio.file, { signal });
        else {
          const { audio: bytes, ...info } = await config.synth(sentence.spoken, signal);
          signal.throwIfAborted();
          const dir = await (this.cacheDir ??= mkdtemp(path.join(tmpdir(), 'office-voice-history-')).catch((error: unknown) => {
            this.cacheDir = undefined;
            throw error;
          }));
          const file = path.join(dir, randomUUID());
          await writeFile(file, bytes, { mode: 0o600, signal });
          signal.throwIfAborted();
          sentence.audio = { ...info, file };
          audio = bytes;
        }
      } catch {
        if (signal.aborted) return;
        this.error('The voice provider could not synthesize a sentence.');
        continue;
      }
      signal.throwIfAborted();
      if (!announced) {
        announced = true;
        this.history.set(message.id, item);
        this.peer.send({ t: 'message', generationId: gen.id, messageId: message.id, replay: false });
      }
      this.deliver(gen, item, index, audio);
      if (!cached) this.sendHistory(item);
    }
  }

  private deliver(gen: Generation, item: Narration, sentenceIndex: number, bytes: Buffer) {
    const sentence = item.sentences[sentenceIndex];
    const audio = sentence.audio;
    if (!audio) return;
    const key: VoiceSentenceKey = { generationId: gen.id, messageId: item.messageId, sentenceIndex };
    this.peer.send({ t: 'sentence', ...key, text: sentence.text, words: audio.words });
    for (let start = 0; start < bytes.length; start += AUDIO_CHUNK_BYTES) {
      const end = Math.min(start + AUDIO_CHUNK_BYTES, bytes.length);
      this.peer.send({ t: 'audio', ...key, format: audio.format, sampleRate: audio.sampleRate, chunkIndex: start / AUDIO_CHUNK_BYTES, final: end === bytes.length, data: bytes.subarray(start, end).toString('base64') });
    }
    let sent = gen.sent.get(item.messageId);
    if (!sent) gen.sent.set(item.messageId, (sent = new Set()));
    sent.add(sentenceIndex);
  }

  private async replay(id?: string) {
    const replayable = (item: Narration) => item.sentences.some((sentence) => sentence.audio);
    const item = id ? this.history.get(id) : Array.from(this.history.values()).reverse().find(replayable);
    if (!item || !replayable(item)) return this.error('No narration is available to replay.');
    this.resetPlayback(true, item.messageId);
    const gen = this.current;
    gen.replayId = item.messageId;
    gen.replaying = true;
    const signal = gen.cancel.signal;
    this.peer.send({ t: 'message', generationId: gen.id, messageId: item.messageId, replay: true });
    try {
      for (const [i, sentence] of item.sentences.entries()) {
        if (!sentence.audio) continue;
        const bytes = await readFile(sentence.audio.file, { signal });
        signal.throwIfAborted();
        this.deliver(gen, item, i, bytes);
      }
    } catch {
      if (!signal.aborted) this.error('Could not replay this message.');
    } finally {
      gen.replaying = undefined;
      this.next();
    }
  }

  private sendHistory(item?: Narration) {
    const messages: VoiceHistoryMessage[] = (item ? [item] : [...this.history.values()]).flatMap(({ messageId, sentences }) => {
      const cached = sentences.flatMap((sentence, sentenceIndex) => (sentence.audio ? [{ sentenceIndex, text: sentence.text }] : []));
      return cached.length ? [{ messageId, sentences: cached }] : [];
    });
    this.peer.send({ t: 'history', messages, ...(item ? { append: true } : {}) });
  }

  private error(text: string) {
    this.peer.send({ t: 'error', text });
  }

  stop(why = 'Call ended.', failed = false) {
    if (this.ended) return;
    this.ended = true;
    this.current.cancel.abort();
    this.watcher?.close();
    this.queue = [];
    this.history.clear();
    void this.cacheDir?.then((dir) => rm(dir, { recursive: true, force: true })).catch(() => undefined);
    this.pendingNote = undefined;
    this.pendingPrompt = undefined;
    clearTimeout(this.promptRetry);
    this.peer.send({ t: 'ended', text: why, failed });
    this.peer.close();
    this.closed();
  }
}

export class VoiceCalls {
  private calls = new Map<VoiceSession, Caller>();

  constructor(private readonly office: VoiceOffice) {}

  accept(ws: WebSocket, caller: Caller) {
    const call = this.open(
      {
        send: (message) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (ws.bufferedAmount > MAX_SOCKET_BUFFER) return ws.terminate();
          ws.send(JSON.stringify(message));
        },
        close: () => ws.close(1000, 'Call ended'),
      },
      caller,
    );
    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }, PING_MS).unref();
    ws.on('pong', () => {
      alive = true;
    });
    ws.on('message', (data, binary) => {
      if (binary) return ws.close(1003, 'Voice calls use JSON messages');
      call.command((Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)).toString('utf8'));
    });
    ws.on('close', () => void (clearInterval(ping), call.stop()));
    ws.on('error', () => ws.terminate());
    return call;
  }

  open(peer: VoicePeer, caller: Caller = { dashboard: false }) {
    const call = new VoiceSession(this.office, peer, () => this.calls.delete(call), caller);
    this.calls.set(call, caller);
    return call;
  }

  wake() {
    for (const call of this.calls.keys()) call.wake();
  }

  missionChanged() {
    for (const call of this.calls.keys()) call.missionChanged();
  }

  closeWhere(matches: (caller: Caller) => boolean, why: string) {
    for (const [call, caller] of this.calls) if (matches(caller)) call.stop(why, true);
  }

  closeAll(why: string) {
    this.closeWhere(() => true, why);
  }
}
