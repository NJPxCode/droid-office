import type { MissionControlState, MissionTeamMember } from '../../src/shared/mission-control.js';
import { ORCHESTRATOR_ID } from '../../src/shared/mission-control.js';
import type { WorkerAsk, WorkerInfo, WorkerStatus } from '../../src/shared/protocol.js';
import { VoiceRelay } from '../../src/shared/voice-relay.js';
import type { ThreadEntry } from '../../src/shared/worker-thread.js';
import type { LiveCall } from './live.js';
/** One scripted Orchestrator turn: what it writes when the turn ends, and how long the turn takes. */
export type OrchestratorTurn = { reply: string; delayMs?: number; activity?: string; waitingOn?: WorkerAsk };
export type OfficeFixture = {
  on?: boolean;
  status?: WorkerStatus;
  activity?: string;
  workingForMs?: number;
  ask?: WorkerAsk;
  team?: MissionTeamMember[];
  /** Fake threads per worker id or name for read_worker_thread eval cases. */
  workerThreads?: Record<string, readonly ThreadEntry[]>;
  /** The office refuses every prompt with this, as when the Orchestrator is off or blocked. */
  refuse?: string;
};
export const DEFAULT_TEAM: MissionTeamMember[] = [
  { id: 'w-kai', name: 'Kai', floor: 'web', floorName: 'web', status: 'working', title: 'Fix Login Redirect', activity: 'Running the auth tests' },
  { id: 'w-mira', name: 'Mira', floor: 'web', floorName: 'web', status: 'done', title: 'Dark Mode Toggle', activity: 'Opened PR #412 for dark mode' },
  { id: 'w-nyx', name: 'Nyx', floor: 'api', floorName: 'api', status: 'working', title: 'Rate Limit Middleware', activity: 'Writing tests for the token bucket' },
];
const FALLBACK: OrchestratorTurn = { reply: 'Got it. I’m on it and will report back when there’s news.' };
/**
 * A scripted Orchestrator behind the real VoiceRelay: prompts start working turns that end with the next scripted
 * reply, and Mission Control state changes reach the relay the way a companion feeds them.
 */
export class FakeOffice {
  readonly relay: VoiceRelay;
  readonly prompts: string[] = [];
  readonly workerMessages: { name: string; text: string; id?: string }[] = [];
  readonly workerStops: { name: string; id?: string }[] = [];
  private entries: ThreadEntry[] = [];
  private team: MissionTeamMember[];
  private seq = 0;
  private status: WorkerStatus;
  private activity?: string;
  private workingSince?: number;
  /** Total working time, which the office grows when a working turn ends. */
  private workedMs = 0;
  private ask?: WorkerAsk;
  private timer?: ReturnType<typeof setTimeout>;
  private turnEndsAt = 0;
  private nextReply?: OrchestratorTurn;
  private script: OrchestratorTurn[];
  constructor(
    private readonly call: LiveCall,
    script: readonly OrchestratorTurn[],
    private readonly fixture: OfficeFixture = {},
  ) {
    this.script = [...script];
    this.team = (fixture.team ?? DEFAULT_TEAM).map((m) => ({ ...m }));
    this.status = fixture.status ?? 'idle';
    this.activity = fixture.activity;
    this.ask = fixture.ask;
    if (this.status === 'working') this.workingSince = Date.now() - (fixture.workingForMs ?? 60_000);
    this.relay = new VoiceRelay({
      prompt: async (text) => {
        if (fixture.refuse) return fixture.refuse;
        this.received(text);
        return undefined;
      },
      interrupt: async () => {
        if (this.status !== 'working') {
          const busy = (this.fixture.team ?? DEFAULT_TEAM).filter((m) => m.status === 'working').map((m) => `${m.name} (${m.title ?? m.activity ?? 'working'})`);
          return `Nothing was stopped: the Orchestrator isn’t in the middle of a turn.${busy.length ? ` Its workers are still working: ${busy.join(', ')}.` : ''}`;
        }
        clearTimeout(this.timer);
        this.entry('system', 'Turn interrupted', 'notice');
        this.call.log({ kind: 'orchestrator', text: 'Interrupted: the turn stopped without a reply.' });
        this.nextReply = undefined;
        this.setStatus('idle');
        return undefined;
      },
      readThread: async () => this.entries,
      readWorkerThread: async (name, id) => {
        const w = this.findWorker(name, id);
        if (!w) return `No worker named ${name} is on my team.`;
        return this.fixture.workerThreads?.[w.id] ?? this.fixture.workerThreads?.[w.name] ?? [];
      },
      messageWorker: async (name, text, id) => {
        const w = this.findWorker(name, id);
        if (!w) return `No worker named ${name} is on my team.`;
        if (w.status === 'starting') return `${w.name} is still starting up: try again in a few seconds.`;
        if (w.status === 'needs_input') return `${w.name} is waiting on an answer in its own terminal: someone has to answer it there.`;
        this.workerMessages.push({ name: w.name, text, id: w.id });
        this.call.log({ kind: 'orchestrator', text: `Messaged ${w.name}: ${text}` });
        return undefined;
      },
      stopWorker: async (name, id) => {
        const w = this.findWorker(name, id);
        if (!w) return `No worker named ${name} is on my team.`;
        if (w.status !== 'working') return `${w.name} is not working. Nothing was stopped.`;
        w.status = 'idle';
        this.workerStops.push({ name: w.name, id: w.id });
        this.call.log({ kind: 'orchestrator', text: `Stopped ${w.name}` });
        this.relay.missionChanged();
        return undefined;
      },
      mission: () => this.mission(),
      respond: (responses) => call.respond(responses),
      update: (text) => call.sendText(text),
      ownerInputAt: () => call.ownerAt,
      handedAt: () => call.untrustedAt,
    });
    call.onToolCall = (calls) => this.relay.toolCall(calls);
    call.onToolCancelled = (ids) => this.relay.cancelled(ids);
  }
  /** Busy with a turn or still holding a request whose reply hasn't been handed back. */
  get idle(): boolean {
    return this.status !== 'working' && this.relay.waiting === 0 && !this.call.holding;
  }
  private entry(role: ThreadEntry['role'], text: string, kind: ThreadEntry['kind'] = 'text') {
    this.entries.push({ id: `e${++this.seq}`, seq: this.seq, role, kind, text, at: Date.now() });
  }
  private received(text: string) {
    this.prompts.push(text);
    this.call.log({ kind: 'orchestrator', text: `Received prompt: ${text}` });
    this.entry('user', text);
    const turn = this.script.shift() ?? FALLBACK;
    this.startTurn(turn);
  }
  /** A prompt during a working turn joins it (Droid takes it mid-turn): the turn ends with the newer reply. */
  private startTurn(turn: OrchestratorTurn) {
    const delay = turn.delayMs ?? 4000;
    this.nextReply = turn;
    if (turn.activity) this.activity = turn.activity;
    const endsAt = Math.max(Date.now() + delay, this.status === 'working' ? this.turnEndsAt : 0);
    this.turnEndsAt = endsAt;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.endTurn(), endsAt - Date.now());
    if (this.status !== 'working') void ((this.workingSince = Date.now()), (this.ask = undefined), this.setStatus('working'));
  }
  private endTurn() {
    const turn = this.nextReply;
    this.nextReply = undefined;
    if (!turn) return;
    // A Droid Thread ends each turn with a system notice; wake notes never appear in it.
    void (this.entry('assistant', turn.reply), this.entry('system', 'Turn ended', 'notice'));
    this.call.log({ kind: 'orchestrator', text: `Turn ended with reply: ${turn.reply}` });
    this.ask = turn.waitingOn;
    this.activity = undefined;
    this.setStatus(turn.waitingOn ? 'needs_input' : 'idle');
  }
  /** The owner typed in the dock: the companion prompts the Orchestrator itself, so Gemini gets no tool call. */
  typed(text: string) {
    this.call.log({ kind: 'owner-typed', text });
    this.call.ownerAt = Date.now();
    void this.relay.typed(text);
  }
  /** A turn nobody on the call asked for, such as after a team report wakes the Orchestrator. */
  wake(note: string, reply: string, delayMs = 3000) {
    this.call.log({ kind: 'orchestrator', text: `Woke for: ${note}` });
    this.startTurn({ reply, delayMs });
  }
  private findWorker(name: string, id?: string): MissionTeamMember | undefined {
    if (id) {
      const byId = this.team.find((m) => m.id === id);
      if (byId) return byId;
    }
    const wanted = name.trim().toLowerCase();
    return this.team.find((m) => m.name.trim().toLowerCase() === wanted);
  }
  private setStatus(status: WorkerStatus) {
    if (this.status === 'working' && status !== 'working' && this.workingSince) this.workedMs += Date.now() - this.workingSince;
    this.status = status;
    this.relay.missionChanged();
  }
  mission(): MissionControlState {
    const worker: WorkerInfo = {
      id: ORCHESTRATOR_ID,
      kind: 'agent',
      deskId: '',
      name: 'Orchestrator',
      color: '#ff6b00',
      status: this.status,
      acked: true,
      createdBy: 'owner',
      createdAt: 0,
      cols: 100,
      rows: 30,
      open: false,
      ...(this.activity ? { activity: this.activity } : {}),
      ...(this.status === 'working' && this.workingSince ? { workingSince: this.workingSince } : {}),
      ...(this.ask ? { ask: this.ask } : {}),
      workedMs: this.workedMs,
    } as WorkerInfo;
    const team = this.team;
    return { orchestrator: { settings: { on: this.fixture.on ?? true }, agent: { worker, team }, team, choice: {} }, bots: [] };
  }
  close() {
    void (clearTimeout(this.timer), this.relay.close());
  }
}
