import { randomBytes } from 'node:crypto';
import type { LiveConnectConfig, LiveConnectParameters, LiveSendRealtimeInputParameters, LiveSendToolResponseParameters, LiveServerMessage, Session } from '@google/genai';
import { WebSocket, type RawData } from 'ws';
import { LiveCall, type LiveTransport } from '../shared/live-call.js';
import type { MissionControlState } from '../shared/mission-control.js';
import { isAsleep } from '../shared/status.js';
import { formatCost, LiveUsageMeter, voiceCost, type VoiceVia } from '../shared/voice-cost.js';
import { activityWords, declaredVoiceTools, VoiceRelay, type VoiceMessageResult, type VoiceRelayEvent } from '../shared/voice-relay.js';
import { parseVoiceCallUp, stillWorkingLabel, VOICE_MIC_RATE, VOICE_SPEAKER_RATE, type VoiceCallDown, type VoiceCallPhase, type VoiceCallWork, type VoiceNoteTone } from '../shared/voice-wire.js';
import type { ThreadEntry } from '../shared/worker-thread.js';
import type { VoiceUsageReport } from './voice-calls.js';
import type { ThreadPage, ThreadSession } from './worker-thread.js';
/** A phase shows at least this long, so the header doesn't flicker between turns. */
const PHASE_HOLD_MS = 800;
const PAINT_MS = 200;
/** Mic level that counts as the owner talking, how long it must last, and how long hearing lingers after. */
const VOICE_LEVEL = 0.04;
const VOICE_ONSET_MS = 150;
const VOICE_TAIL_MS = 500;
/** How long after the mic last heard the owner they still count as talking: replies wait. */
const TALKING_MS = 1_200;
/** Gemini closes a call that hears nothing for a while: a companion without a microphone gets silence this often. */
const KEEPALIVE_MS = 30_000;
const SILENCE = Buffer.alloc((VOICE_MIC_RATE / 10) * 2).toString('base64');
/** The longest mic frame a companion may send (one second). */
const MAX_FRAME = VOICE_MIC_RATE * 2;
const PING_MS = 15_000;
/** What a call needs from the office's voice settings: the key and setup it connects with, or why it can't. */
export type HostedVoiceConfig = { key: string; model: string; setup(handle?: string): unknown } | { error: string };
/** What the office does for a call it hosts. */
export type VoiceOffice = {
  config(): HostedVoiceConfig;
  mission(): MissionControlState | undefined;
  /** Sends a voice prompt to the Orchestrator; the refusal, if any. `device` is the paired device on the call, whose office connection says which floor the owner is on. */
  prompt(text: string, typed: boolean, device?: string, context?: string): string | undefined;
  interrupt(): string | undefined;
  /** One page of the Orchestrator's Thread, newest last, before `before`. */
  readThread(before?: number): Promise<{ sessionId?: string; entries: readonly ThreadEntry[]; hasMore: boolean; error?: string }>;
  /** The Orchestrator's team as hosted workers, for her worker tools. Omitted on a call with no team access. */
  teamWorkers?(): VoiceTeamWorker[];
  /** A call went live or ended: the Orchestrator asks its questions in its replies while one is live. */
  voiceCall(id: string, on: boolean): void;
  usage(id: string, via: VoiceVia, report: VoiceUsageReport): void;
  /** Opens the connection to Gemini; tests stand in for Gemini here. */
  gemini?: LiveTransport['open'];
  now?(): number;
};
/** One team worker a hosted call may look at, message or stop. The office resolves its floor, manager and session. */
export type VoiceTeamWorker = {
  id: string;
  name: string;
  status: import('../shared/protocol.js').WorkerStatus;
  kind?: string;
  lead?: string;
  activity?: string;
  title?: string;
  floorName?: string;
  session(): ThreadSession | undefined;
  busy(): boolean;
  read(source: ThreadSession, before: number | undefined, busy: boolean): Promise<ThreadPage>;
  prompt(text: string): Promise<VoiceMessageResult> | VoiceMessageResult;
  resume(text: string): Promise<string | undefined> | string | undefined;
  interrupt(): boolean | Promise<boolean>;
};
const voiceStatusWord = (status: VoiceTeamWorker['status']) => ({ starting: 'starting', idle: 'idle', working: 'working', needs_input: 'waiting for the owner', done: 'turn ended', exited: 'stopped', offline: 'offline' })[status] ?? status;
/** Her check on one worker: what it is doing, or an honest not-found naming her team. */
export function voiceWorkerStatus(team: readonly VoiceTeamWorker[], name: string): Record<string, unknown> {
  const wanted = name.trim().toLowerCase();
  const matches = team.filter((w) => w.name.trim().toLowerCase() === wanted);
  if (matches.length > 1)
    return {
      error: `More than one worker named ${name.trim()} is on my team (${matches
        .map((w) => w.floorName)
        .filter(Boolean)
        .join(', ')}). Which one do you mean?`,
    };
  const found = matches[0];
  if (!found) return { error: `No worker named ${name.trim() || 'that'} is on my team. My team is: ${team.map((w) => w.name).join(', ') || 'nobody right now'}.` };
  const doing = found.status === 'working' || found.status === 'starting' ? activityWords(found.activity) : undefined;
  return { name: found.name, status: voiceStatusWord(found.status), ...(found.title ? { task: found.title } : {}), ...(doing ? { doing } : {}) };
}
/** The latest page of a team worker's Thread; a page read across its restart is refused, as the Orchestrator's is. */
export async function workerThreadPage(worker: VoiceTeamWorker): Promise<readonly ThreadEntry[] | string> {
  const source = worker.session();
  if (!source) return `${worker.name} has no conversation yet.`;
  try {
    const page = await worker.read(source, undefined, worker.busy());
    if (worker.session()?.sessionId !== source.sessionId) return `${worker.name}’s conversation changed. Read the thread again.`;
    if (page.error) return `${worker.name}: ${page.error}`;
    return page.entries;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
/** Messages a team worker as her lead message: resumed when asleep, refused while it cannot take one. */
export function voiceWorkerPrompt(worker: Pick<VoiceTeamWorker, 'name' | 'kind' | 'status' | 'activity' | 'prompt' | 'resume'>, text: string): Promise<VoiceMessageResult> | VoiceMessageResult {
  if (worker.kind === 'shell') return `${worker.name} is a shell: shells have no Droid session to message.`;
  if (worker.status === 'starting') return `${worker.name} is still starting up: try again in a few seconds.`;
  if (worker.status === 'needs_input') return `${worker.name} is waiting on an answer in its own terminal${worker.activity ? ` (${worker.activity})` : ''}: someone has to answer it there.`;
  return isAsleep(worker.status) ? worker.resume(text) : worker.prompt(text);
}
/** Stops a team worker's turn; refused when it is not working. */
export async function voiceWorkerStop(worker: Pick<VoiceTeamWorker, 'name' | 'kind' | 'status' | 'activity' | 'interrupt'>): Promise<string | undefined> {
  if (worker.kind === 'shell') return `${worker.name} is a shell: there is no turn to stop.`;
  if (worker.status === 'needs_input') return `${worker.name} is waiting on an answer in its own terminal${worker.activity ? ` (${worker.activity})` : ''}. Nothing was stopped.`;
  if (worker.status !== 'working') return `${worker.name} is not working. Nothing was stopped.`;
  return (await worker.interrupt()) ? undefined : `${worker.name} is not running. Nothing was stopped.`;
}
/** The hosted worker the relay resolved: by id first, so a duplicate name on another floor picks the same worker the relay meant. */
function resolveTeamWorker(team: readonly VoiceTeamWorker[], name: string, id?: string): VoiceTeamWorker | undefined {
  if (id) {
    const byId = team.find((w) => w.id === id);
    if (byId) return byId;
  }
  return team.find((w) => w.name.trim().toLowerCase() === name.trim().toLowerCase());
}
/** What the call says to its companion. */
export type VoicePeer = { send(msg: VoiceCallDown): void; audio(pcm: Buffer): void; close(): void };
type Caller = { device?: string; dashboard: boolean };
/** Team members the work strip lists before "and N more". */
const TEAM_SHOWN = 4;
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
/** RMS of little-endian PCM16, scaled as the companions' meters are. */
export function pcmLevel(pcm: Buffer): number {
  let sum = 0;
  const n = pcm.length >> 1;
  for (let i = 0; i < n; i++) {
    const v = pcm.readInt16LE(i * 2) / 32768;
    sum += v * v;
  }
  return n ? Math.min(1, Math.sqrt(sum / n) * 4) : 0;
}
/**
 * Reads a page of the Orchestrator's current Thread for a hosted call. A page read across a restart belongs to the
 * session that ended, so it is refused rather than numbered as the new one's.
 */
export function orchestratorThread(session: () => ThreadSession | undefined, read: (source: ThreadSession, before: number | undefined, busy: boolean) => Promise<ThreadPage>, busy: () => boolean): VoiceOffice['readThread'] {
  return async (before) => {
    const source = session();
    if (!source) return { entries: [], hasMore: false, error: 'The Orchestrator has no conversation yet.' };
    const page = await read(source, before, busy());
    if (session()?.sessionId !== source.sessionId) return { entries: [], hasMore: false, error: 'The Orchestrator’s conversation changed. Read the thread again.' };
    return { ...page, sessionId: source.sessionId };
  };
}
/** Every Thread entry newer than `after`, paging back as far as it takes; without `after`, the latest page. */
export async function readThreadSince(read: VoiceOffice['readThread'], after?: number): Promise<readonly ThreadEntry[]> {
  let page = await read();
  if (page.error) throw new Error(page.error);
  if (after === undefined) return page.entries;
  const pages = [page.entries];
  const session = page.sessionId;
  while (page.hasMore && page.entries.length && page.entries[0].seq > after + 1) {
    const before = page.entries[0].seq;
    page = await read(before);
    if (page.error) throw new Error(page.error);
    if (page.sessionId !== session || (page.entries.at(-1)?.seq ?? Infinity) >= before) throw new Error('The Orchestrator’s conversation changed.');
    pages.push(page.entries);
  }
  return pages.reverse().flat();
}
const text = (data: RawData) => (Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)).toString('utf8');
/** The SDK's form of a BidiGenerateContent setup: its generation settings sit at the top of `config`. */
export function liveConnectParams(setup: unknown): Pick<LiveConnectParameters, 'model' | 'config'> {
  const { model, generationConfig, ...rest } = setup as { model: string; generationConfig?: Record<string, unknown> } & Record<string, unknown>;
  return { model, config: { ...generationConfig, ...rest } as LiveConnectConfig };
}
/**
 * The office's own connection to Gemini through the official SDK, with the office's key. The SDK sends the
 * setup itself, so the call never sees `opened`; it hears Gemini's messages as they arrive, `setupComplete`
 * included, and its realtime input and tool responses go out through the SDK's session.
 */
export function geminiSdk(key: string, httpOptions?: { baseUrl: string }): LiveTransport['open'] {
  return (target, on) => {
    let live = true;
    let gone = false;
    let session: Session | undefined;
    let pending: { socket?: WebSocket } | undefined;
    // The SDK hands over messages that arrived during setup before `connect` resolves: hold them until the
    // session can send, so a reply flushed on `setupComplete` isn't dropped.
    const held: string[] = [];
    const deliver = (m: LiveServerMessage) => {
      if (!live) return;
      const raw = JSON.stringify(m);
      if (session) on.text(raw);
      else held.push(raw);
    };
    void (async () => {
      try {
        const { GoogleGenAI, Live } = await import('@google/genai');
        // connect() has no working abortSignal and exposes no Session before setupComplete. Retain the socket from
        // the exported Live constructor's factory so hanging up can also terminate a pending connection.
        class CancellableGemini extends GoogleGenAI {
          socket?: WebSocket;
          override readonly live = new Live(this.apiClient, this.apiClient.clientOptions.auth, {
            supportsHeaders: true,
            create: (url, headers, callbacks) => {
              const socket = new WebSocket(url, { headers });
              this.socket = socket;
              return {
                connect: () => Object.assign(socket, callbacks),
                send: (message) => socket.send(message),
                close: () => socket.terminate(),
              };
            },
          });
        }
        // The SDK defaults to v1, where the Live endpoint answers 404; the setup is the v1beta one the browser uses too.
        const ai = new CancellableGemini({ apiKey: key, httpOptions: { apiVersion: 'v1beta', ...httpOptions } });
        pending = ai;
        if (!live) return;
        const s = await ai.live.connect({
          ...liveConnectParams(target.setup),
          callbacks: {
            onmessage: deliver,
            onerror: () => live && on.failed(),
            onclose: (e) => void ((gone = true), live && on.closed(e.code, e.reason)),
          },
        });
        if (!live) return s.close();
        session = s;
        for (const raw of held.splice(0)) if (live) on.text(raw);
      } catch {
        if (live && !gone) on.failed();
      }
    })();
    return {
      get open() {
        return live && !gone && !!session;
      },
      send: (data) => {
        if (!session) return;
        const m = JSON.parse(data) as { realtimeInput?: LiveSendRealtimeInputParameters; toolResponse?: LiveSendToolResponseParameters };
        if (m.realtimeInput) session.sendRealtimeInput(m.realtimeInput);
        else if (m.toolResponse) session.sendToolResponse(m.toolResponse);
      },
      close: () => {
        if (!live) return;
        live = false;
        if (session && !gone) session.close();
        else if (!session) pending?.socket?.terminate();
      },
    };
  };
}
/**
 * One voice call the office hosts for a companion: it holds the Gemini Live session, runs the shared
 * {@link VoiceRelay} against the Orchestrator, meters usage into the office's ledger, and tells the companion only
 * what to play and show.
 */
export class VoiceSession {
  readonly id = `call-${Date.now().toString(36)}-${randomBytes(5).toString('hex')}`;
  private live?: LiveCall;
  private mission?: MissionControlState;
  private relay?: VoiceRelay;
  private meter = new LiveUsageMeter();
  private model?: string;
  private link: 'connecting' | 'live' | 'reconnecting' = 'connecting';
  private startedAt = 0;
  private done = false;
  private heardAt = 0;
  private voiceAt = 0;
  private loudFrom = 0;
  private micAt = 0;
  /** When the speech already sent to the companion finishes playing, by its length. */
  private speakingUntil = 0;
  /** Gemini is reading out a reply or question the dock already shows: its words don't repeat it in the transcript. */
  private relaying?: 'reply' | 'question';
  /** A reply or question is on its way to Gemini (since when): its reading starts once the transport hands it over. */
  private relayDue?: { what: 'reply' | 'question'; at: number };
  private shown: { phase: VoiceCallPhase; at: number } = { phase: 'connecting', at: 0 };
  private painted = '';
  private timers: ReturnType<typeof setInterval>[] = [];
  constructor(
    private readonly office: VoiceOffice,
    private readonly peer: VoicePeer,
    readonly via: VoiceVia,
    private readonly closed: () => void = () => undefined,
    private readonly caller: Caller = { dashboard: false },
  ) {}
  private now() {
    return (this.office.now ?? Date.now)();
  }
  async start() {
    this.mission = this.office.mission();
    const o = this.mission?.orchestrator;
    if (o && !o.settings.on) return this.stop('The Orchestrator is off. Turn it on in Settings → Orchestrator to call it.', true);
    this.paint();
    const office = this.office;
    const c = office.config();
    if ('error' in c) return this.stop(c.error, true);
    this.model = c.model;
    let tools: string[] | undefined;
    const transport: LiveTransport = {
      // The SDK picks Gemini's endpoint; the key stays with the opener.
      connect: async (handle) => {
        const setup = c.setup(handle);
        tools = declaredVoiceTools(setup);
        return { url: '', setup };
      },
      open: office.gemini ?? geminiSdk(c.key),
    };
    const live = (this.live = new LiveCall(
      {
        ready: (resumed) => {
          void ((this.link = 'live'), this.relay?.reconnected(), this.peer.send({ t: 'ready', resumed }));
          if (resumed) return void (this.note('Reconnected. The conversation carries on.'), this.paint());
          void ((this.startedAt = this.now()), office.voiceCall(this.id, true), this.relay?.started(), this.paint());
        },
        audio: (data) => {
          const pcm = Buffer.from(data, 'base64');
          const now = this.now();
          this.speakingUntil = Math.max(now, this.speakingUntil) + (pcm.length / 2 / VOICE_SPEAKER_RATE) * 1000;
          this.peer.audio(pcm);
        },
        heard: (words) => void ((this.heardAt = this.now()), this.peer.send({ t: 'heard', text: words })),
        // While Gemini reads out a reply or question the dock shows, its words would only repeat it: the whole turn
        // that starts once the transport hands it over.
        said: (words) => {
          if (this.relayDue && live.handedAt >= this.relayDue.at) void ((this.relaying = this.relayDue.what), (this.relayDue = undefined));
          if (!this.relaying) this.peer.send({ t: 'said', text: words });
        },
        turnEnded: () => void (this.meter.turnEnded(), this.report(), (this.relaying = undefined), this.peer.send({ t: 'turn' }), this.paint()),
        interrupted: () => {
          this.speakingUntil = 0;
          this.peer.send({ t: 'interrupted' });
          // A barge-in before Gemini read a word sends the reply again: only that re-send is its reading.
          if (this.relayDue && !this.relaying) this.relayDue.at = this.now() + 1;
        },
        toolCall: (calls) => this.relay?.toolCall(calls),
        toolCancelled: (ids) => this.relay?.cancelled(ids),
        usage: (usage) => void (this.meter.usage(usage), this.paint()),
        reconnecting: () => void ((this.link = 'reconnecting'), this.paint()),
        ended: (error) => this.stop(error ?? 'The call ended.', true),
        // The mic's own voice detection: Gemini's transcript of the owner arrives only once they finish.
        talking: () => this.now() - this.voiceAt < TALKING_MS,
      },
      transport,
    ));
    this.relay = new VoiceRelay({
      prompt: async (words, typed, context) => office.prompt(words, !!typed, this.caller.device, context),
      interrupt: async () => office.interrupt(),
      readThread: (after) => readThreadSince(office.readThread, after),
      readWorkerThread: async (name, id) => {
        const found = resolveTeamWorker(office.teamWorkers?.() ?? [], name, id);
        return found ? workerThreadPage(found) : `No worker named ${name} is on my team.`;
      },
      messageWorker: async (name, text, id) => {
        const found = resolveTeamWorker(office.teamWorkers?.() ?? [], name, id);
        return found ? voiceWorkerPrompt(found, text) : `No worker named ${name} is on my team.`;
      },
      stopWorker: async (name, id) => {
        const found = resolveTeamWorker(office.teamWorkers?.() ?? [], name, id);
        return found ? voiceWorkerStop(found) : `No worker named ${name} is on my team.`;
      },
      mission: () => office.mission(),
      respond: (responses) => live.respond(responses),
      update: (words) => live.sendText(words),
      tools: () => tools,
      event: (e) => this.relayEvent(e),
      now: () => this.now(),
    });
    this.timers.push(
      setInterval(() => this.paint(), PAINT_MS),
      setInterval(() => void (this.now() - this.micAt >= KEEPALIVE_MS - 5_000 && live.sendAudioData(SILENCE)), KEEPALIVE_MS),
    );
    for (const t of this.timers) t.unref?.();
    try {
      await live.start();
    } catch (err) {
      if (this.done) return;
      this.stop(err instanceof Error ? err.message : 'The call couldn’t start.', true);
    }
  }
  private note(words: string, tone: VoiceNoteTone = 'info') {
    this.peer.send({ t: 'note', text: words, tone });
  }
  /**
   * Gemini's next words are its reading of what the dock shows only when it answers at once. Thinking in the
   * background, it may speak a filler or an earlier answer first, and those words belong in the transcript.
   */
  private readingDue(what: 'reply' | 'question') {
    return this.live?.delivery === 'scheduled' ? { what, at: this.now() } : undefined;
  }
  private relayEvent(e: VoiceRelayEvent) {
    if (e.kind === 'sent') {
      if (!e.typed) this.note(e.text, 'sent');
    } else if (e.kind === 'refused') this.note(e.text, 'warn');
    else if (e.kind === 'replied') void (this.peer.send({ t: 'reply', text: e.text, update: e.update }), (this.relayDue = this.readingDue('reply')));
    else if (e.kind === 'asking') this.relayDue = this.readingDue('question');
    else if (e.kind === 'stopped') this.note('Stopped the Orchestrator’s turn.', 'warn');
    else if (e.kind === 'working') this.peer.send({ t: 'working' });
    this.paint();
  }
  /** One frame of the owner's microphone: 16 kHz mono PCM16. */
  mic(pcm: Buffer) {
    if (this.done || !pcm.length || pcm.length > MAX_FRAME || pcm.length % 2) return;
    const now = this.now();
    this.micAt = now;
    if (pcmLevel(pcm) > VOICE_LEVEL) {
      this.loudFrom ||= now;
      if (now - this.loudFrom >= VOICE_ONSET_MS) this.voiceAt = now;
    } else this.loudFrom = 0;
    this.live?.sendAudioData(pcm.toString('base64'));
  }
  /** A JSON message from the companion. */
  command(raw: string) {
    if (this.done) return;
    const m = parseVoiceCallUp(raw);
    if (m?.t === 'hangup') return this.stop();
    if (m?.t !== 'type') return;
    const words = m.text.trim().slice(0, 4000);
    if (!words || !this.relay || !this.startedAt) return;
    void this.relay.typed(words);
  }
  missionChanged(state: MissionControlState | undefined) {
    if (this.done) return;
    this.mission = state;
    this.relay?.missionChanged();
    this.paint();
  }
  private waitingOnOwner() {
    return this.mission?.orchestrator.agent?.worker?.status === 'needs_input';
  }
  private livePhase(): VoiceCallPhase {
    if (this.link !== 'live') return this.link;
    const now = this.now();
    if (now < this.speakingUntil) return 'speaking';
    if (now - this.voiceAt < VOICE_TAIL_MS || now - this.heardAt < VOICE_TAIL_MS) return 'hearing';
    if (this.waitingOnOwner()) return 'waiting';
    if (this.relay?.working || (this.relay?.waiting ?? 0) > 0) return 'working';
    return 'listening';
  }
  /** The phase the dock shows: it holds each one a moment so short gaps between turns don't flash. */
  private phase(): VoiceCallPhase {
    const next = this.livePhase();
    const now = this.now();
    const urgent = next === 'connecting' || next === 'reconnecting' || this.shown.phase === 'connecting' || this.shown.phase === 'reconnecting';
    if (next !== this.shown.phase && (urgent || now - this.shown.at >= PHASE_HOLD_MS)) this.shown = { phase: next, at: now };
    return this.shown.phase;
  }
  /** What the Orchestrator is on for this call, and who on its team is still at work. */
  private work(): VoiceCallWork | undefined {
    const team = (this.mission?.orchestrator.team ?? []).filter((m) => m.status === 'working' || m.status === 'starting');
    const asked = (this.relay?.waiting ?? 0) > 0;
    const busy = !!this.relay?.working || asked;
    if (!busy && !team.length) return undefined;
    const paused = this.waitingOnOwner();
    const label = paused ? 'Paused until you answer' : busy ? (asked ? 'Working on your request' : 'Working on an update') : stillWorkingLabel(team.map((m) => m.name));
    return {
      label,
      paused,
      timed: busy && !paused,
      team: team.slice(0, TEAM_SHOWN).map((m) => {
        const doing = activityWords(m.activity) ?? (m.status === 'starting' ? 'Starting' : undefined);
        return { name: m.name, floor: m.floorName, ...(doing ? { doing } : {}) };
      }),
      more: Math.max(0, team.length - TEAM_SHOWN),
    };
  }
  private cost() {
    const usd = this.model ? voiceCost(this.model, this.meter.tokens) : undefined;
    return usd === undefined ? undefined : formatCost(usd);
  }
  private paint() {
    if (this.done) return;
    const phase = this.phase();
    const cost = this.startedAt ? this.cost() : undefined;
    const work = this.work();
    const state: VoiceCallDown = { t: 'state', phase, ...(phase === 'speaking' && this.relaying ? { reading: this.relaying } : {}), ...(cost ? { cost } : {}), ...(work ? { work } : {}) };
    const json = JSON.stringify(state);
    if (json !== this.painted) void ((this.painted = json), this.peer.send(state));
  }
  /** Reports totals, not deltas, so the ledger always holds the call so far. */
  private report(final = false) {
    if (!this.startedAt) return;
    const elapsed = this.now() - this.startedAt;
    this.office.usage(this.id, this.via, { call: this.id, model: this.model, elapsed, turns: this.meter.turns, tokens: this.meter.tokens, ...(final ? { duration: elapsed } : {}) });
  }
  /** Ends the call; `why` when it didn't end by hanging up. The Orchestrator keeps working on anything it was asked. */
  stop(why?: string, failed = false) {
    if (this.done) return;
    const wasLive = !!this.startedAt;
    const duration = clock(wasLive ? this.now() - this.startedAt : 0);
    if (wasLive) {
      // The latest report also stands for a turn cut short by hanging up.
      void (this.meter.turnEnded(), this.report(true), this.office.voiceCall(this.id, false));
    }
    const cost = wasLive ? this.cost() : undefined;
    void ((this.done = true), this.timers.forEach(clearInterval), this.relay?.close(), this.live?.close());
    const told = wasLive ? ` · ${duration}${cost ? ` · ${cost}` : ''}` : '';
    const words = why ? `${why}${told}` : wasLive ? `Call ended${told}. The Orchestrator keeps working on anything you asked.` : 'Call ended.';
    void (this.peer.send({ t: 'ended', text: words, failed }), this.peer.close(), this.closed());
  }
}
/** Every call the office hosts on `/ws/voice`. */
export class VoiceCalls {
  private calls = new Map<VoiceSession, Caller>();
  constructor(private readonly office: VoiceOffice) {}
  /** Starts a call for a companion's socket: binary frames are its microphone, text frames its commands. */
  accept(ws: WebSocket, via: VoiceVia, caller: Caller = { dashboard: false }): VoiceSession {
    const send = (data: string | Buffer) => void (ws.readyState === WebSocket.OPEN && ws.send(data));
    const call = this.open({ send: (m) => send(JSON.stringify(m)), audio: send, close: () => ws.close(1000, 'Call ended') }, via, caller);
    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return void ws.terminate();
      void ((alive = false), ws.ping());
    }, PING_MS);
    ping.unref?.();
    ws.on('pong', () => (alive = true));
    ws.on('message', (data, binary) => (binary ? call.mic(Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)) : call.command(text(data))));
    ws.on('close', () => void (clearInterval(ping), call.stop()));
    ws.on('error', () => ws.terminate());
    return call;
  }
  open(peer: VoicePeer, via: VoiceVia, caller: Caller = { dashboard: false }): VoiceSession {
    const call = new VoiceSession(this.office, peer, via, () => this.calls.delete(call), caller);
    this.calls.set(call, caller);
    void call.start();
    return call;
  }
  get size() {
    return this.calls.size;
  }
  missionChanged(state = this.office.mission()) {
    for (const c of this.calls.keys()) c.missionChanged(state);
  }
  closeWhere(matches: (caller: Caller) => boolean, why: string) {
    for (const [call, caller] of this.calls) if (matches(caller)) call.stop(why, true);
  }
  closeAll(why: string) {
    this.closeWhere(() => true, why);
  }
}
