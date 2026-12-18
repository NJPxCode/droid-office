import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_ORCHESTRATOR_SETTINGS, ORCHESTRATOR_COLOR, ORCHESTRATOR_ID, ORCHESTRATOR_NAME, type MissionAgent, type OrchestratorBlock, type OrchestratorSettings, type OrchestratorState } from '../shared/mission-control.js';
import { AGENT_EFFORTS, type AgentChoice, type WorkerInfo } from '../shared/protocol.js';
import { isAsleep } from '../shared/status.js';
import type { ScreenFrame } from './screen-frame.js';
import { missionTeam } from './building-agent.js';
import { BUILDING_TOOLS, ORCHESTRATOR_WHITEBOARD_TOOLS } from './office-mcp/index.js';
import { officePrompt, type PromptSource } from './prompts.js';
import { floorHint, VOICE_ASK_REFUSED, VOICE_CALL_CONTEXT, voiceSourceContext } from '../shared/prompts.js';
import { SubmissionLog } from './orchestrator-sources.js';
/** A message accepted this close to a turn's end may still be on its way into Droid's next submission. */
const REST_GRACE_MS = 15_000;
import { ASK_TOOLS } from './worker-runtime/hooks.js';
import type { Team } from './team.js';
import { WorkerManager, type HookEnv } from './workers.js';
const ORCHESTRATOR_FILE = 'orchestrator.json';
const ORCHESTRATOR_DIR = 'orchestrator';
// A call and a terminal can share a connection. Only the terminal owns that connection's stream.
const VOICE_VIEWER = 'orchestrator:voice';
const ORCHESTRATOR_ALLOWED_TOOLS = `^droid-office__(${[...BUILDING_TOOLS, ...ORCHESTRATOR_WHITEBOARD_TOOLS].join('|')})$`;
const ALLOWED = 'The Orchestrator works through the Office MCP: its own tools there need no approval.';
export type OrchestratorFloor = { id: string; def: { name: string }; workers: Pick<WorkerManager, 'list'>; team: Pick<Team, 'leadRested' | 'beforePrompt' | 'beforeStop'> };
export type OrchestratorOptions = {
  dataDir: string;
  agentCmd: string;
  agentArgs: string[];
  hook: HookEnv;
  prompts?: PromptSource;
  floors(): OrchestratorFloor[];
  unready(): OrchestratorBlock | undefined;
  modelGate?(model: string | undefined): string | undefined;
  changed(): void;
  data(workerId: string, data: string, connectionIds: string[]): void;
  resize?(workerId: string, cols: number, rows: number, connectionIds: string[]): void;
  screen(workerId: string, frame: ScreenFrame): unknown;
  toast(text: string, level: 'info' | 'warn' | 'error'): void;
};
function readSettings(file: string): OrchestratorSettings {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    return {
      on: raw.on !== false,
      ...(typeof raw.model === 'string' && raw.model ? { model: raw.model } : {}),
      ...(typeof raw.effort === 'string' && (AGENT_EFFORTS as readonly string[]).includes(raw.effort) ? { effort: raw.effort as OrchestratorSettings['effort'] } : {}),
    };
  } catch {
    return { ...DEFAULT_ORCHESTRATOR_SETTINGS };
  }
}
export class Orchestrator {
  readonly workers: WorkerManager;
  readonly cwd: string;
  private settings: OrchestratorSettings;
  private readonly file: string;
  private lastStatus?: WorkerInfo['status'];
  private restartAtRest = false;
  private hint?: string;
  private pendingHint?: string;
  private pendingVoiceNotes: string[] = [];
  /** What the owner sent that Droid hasn't submitted yet, so its hook can tell spoken requests from typed ones. */
  private readonly submissions = new SubmissionLog();
  /** Companions on a voice call with the Orchestrator: while any is, it asks its questions in its replies. */
  private calls = new Set<string>();
  constructor(private readonly opts: OrchestratorOptions) {
    void ((this.file = path.join(opts.dataDir, ORCHESTRATOR_FILE)), (this.settings = readSettings(this.file)), (this.cwd = path.join(opts.dataDir, ORCHESTRATOR_DIR)));
    const stateDir = path.join(this.cwd, '.droid-office');
    mkdirSync(stateDir, { recursive: true });
    this.workers = new WorkerManager(
      this.cwd,
      stateDir,
      opts.agentCmd,
      opts.agentArgs,
      opts.hook,
      {
        update: (w) => this.updated(w),
        remove: () => void ((this.lastStatus = undefined), opts.changed()),
        data: (id, data, ids) => opts.data(id, data, ids),
        resize: (id, cols, rows, ids) => opts.resize?.(id, cols, rows, ids),
        screen: (id, frame) => opts.screen(id, frame),
        toast: (text, level) => opts.toast(text, level),
      },
      undefined,
      undefined,
      opts.prompts,
      true,
      undefined,
      true,
    );
    void ((this.workers.systemPrompt = (info) => officePrompt(opts.prompts, 'orchestrator.system', { name: info.name, folder: this.cwd })), (this.workers.allowTools = { matcher: ORCHESTRATOR_ALLOWED_TOOLS, reason: ALLOWED }));
    void ((this.workers.asleep = () => !this.settings.on), (this.workers.modelGate = (model) => opts.modelGate?.(model)));
    this.workers.beforePrompt = (info, prompt) => {
      const hint = this.pendingHint;
      this.pendingHint = undefined;
      if (hint) this.hint = hint;
      const spoken = prompt === undefined ? undefined : this.submissions.match(prompt);
      const voiceNotes = this.pendingVoiceNotes.splice(0);
      const notes = [hint, this.calls.size ? VOICE_CALL_CONTEXT : undefined, spoken && voiceSourceContext(spoken.parts, spoken.spoken), ...voiceNotes];
      return [...notes, ...opts.floors().map((f) => f.team.beforePrompt(info))].filter(Boolean).join('\n\n') || undefined;
    };
    this.workers.queueCleared = (_id, cleared) => {
      if (cleared) cleared.forEach((m) => this.submissions.drop(m));
      else void ((this.pendingVoiceNotes = []), this.submissions.forget());
    };
    this.workers.beforeTool = (_info, tool) => (this.calls.size && ASK_TOOLS.has(tool) ? VOICE_ASK_REFUSED : undefined);
    this.workers.beforeStop = (info) => {
      const notes = opts.floors().flatMap((f) => f.team.beforeStop(info) ?? []);
      return notes.length ? notes.join('\n\n') : undefined;
    };
  }
  start(): Promise<void> {
    return this.workers.start();
  }
  shutdown(keep = false) {
    this.workers.shutdown(keep);
  }
  get info(): WorkerInfo | undefined {
    return this.workers.get(ORCHESTRATOR_ID);
  }
  rosterAgent(): MissionAgent | undefined {
    const worker = this.identity();
    return worker && { worker, team: missionTeam(this.opts.floors(), ORCHESTRATOR_ID) };
  }
  identity(): WorkerInfo | undefined {
    if (!this.settings.on) return undefined;
    return (
      this.info ?? {
        id: ORCHESTRATOR_ID,
        name: ORCHESTRATOR_NAME,
        kind: 'agent',
        deskId: '',
        color: ORCHESTRATOR_COLOR,
        status: 'idle',
        activity: this.blocked()?.why ?? 'Ready for its first prompt',
        acked: true,
        createdBy: 'owner',
        createdAt: 0,
        cols: 100,
        rows: 30,
        open: false,
        ...this.choice(),
      }
    );
  }
  authenticate(id: string, token: string): WorkerInfo | undefined {
    return this.settings.on && id === ORCHESTRATOR_ID ? this.workers.authenticate(id, token) : undefined;
  }
  private choice(): AgentChoice {
    if (this.settings.model) return { model: this.settings.model, effort: this.settings.effort };
    const office = this.workers.officeDefault;
    return { model: office?.model, effort: this.settings.effort ?? office?.effort };
  }
  blocked(): OrchestratorBlock | undefined {
    const unready = this.opts.unready();
    if (unready) return unready;
    const why = this.opts.modelGate?.(this.choice().model);
    return why ? { why } : undefined;
  }
  prompt(text: string, images?: readonly string[], queue = false, floor?: { name: string; dir: string }, voice = false, typed = false, voiceContext?: string): string | undefined {
    if (!this.settings.on) return 'The Orchestrator is off. Turn it on in ⚙️ Settings → Orchestrator.';
    const blocked = this.blocked();
    if (blocked) return blocked.why;
    // A spoken request would be typed into the open menu as its answer.
    if (voice && this.info?.status === 'needs_input') return 'The Orchestrator is waiting for an answer in the office. Nothing was sent.';
    const hint = floor ? floorHint(floor) : undefined;
    const give = hint !== undefined && hint !== (this.pendingHint ?? this.hint);
    const inline = give && ((queue && this.running() && this.info?.status === 'working') || this.workers.legacyHooks(ORCHESTRATOR_ID));
    const error = this.send(inline ? `${text}\n\n${hint}` : text, images, queue);
    if (error) return error;
    if (give)
      if (inline) void ((this.hint = hint), (this.pendingHint = undefined));
      else this.pendingHint = hint;
    if (voice && voiceContext?.trim()) this.pendingVoiceNotes = [...this.pendingVoiceNotes.slice(-4), voiceContext.trim()];
    // Text typed on a call is guarded like speech, yet it is the owner's exact words.
    this.submissions.accept(text, voice && !typed ? 'speech' : 'typed', { queued: queue, images: !!images?.length });
    return undefined;
  }
  private send(text: string, images: readonly string[] | undefined, queue: boolean): string | undefined {
    if (!this.info) return this.spawn(text, images);
    return !this.running() ? this.workers.resume(ORCHESTRATOR_ID, text, images) : this.workers.prompt(ORCHESTRATOR_ID, text, images, queue);
  }
  private spawn(text: string | undefined, images?: readonly string[]): string | undefined {
    const { model, effort } = this.choice();
    const started = this.workers.spawnDeskless(ORCHESTRATOR_ID, ORCHESTRATOR_NAME, ORCHESTRATOR_COLOR, 'owner', text, model, effort, images);
    if (typeof started === 'string') return started;
    if (this.calls.size) this.workers.open(ORCHESTRATOR_ID, VOICE_VIEWER);
  }
  private running(): boolean {
    return this.workers.running(ORCHESTRATOR_ID);
  }
  tell(text: string): string | undefined {
    return !this.settings.on ? 'The Orchestrator is off' : !this.running() ? 'The Orchestrator has no session running' : this.workers.tell(ORCHESTRATOR_ID, text);
  }
  /** A companion started or ended a voice call with the Orchestrator. */
  voiceCall(client: string, on: boolean) {
    if (on) {
      this.calls.add(client);
      this.workers.open(ORCHESTRATOR_ID, VOICE_VIEWER);
    } else if (this.calls.delete(client) && !this.calls.size) this.workers.detach(ORCHESTRATOR_ID, VOICE_VIEWER);
  }
  interrupt(): boolean {
    const stopped = this.workers.cancelTurn(ORCHESTRATOR_ID);
    // Escape drops the steers still waiting in the stopped turn; Ctrl+Enter queued turns still run.
    if (stopped) this.submissions.forget(true);
    return stopped;
  }
  /** Kills its session and, when it can run, starts a fresh one at once. True when a fresh session started. */
  reset(): boolean {
    void ((this.restartAtRest = false), (this.hint = undefined), (this.pendingHint = undefined), (this.pendingVoiceNotes = []), this.submissions.forget(), this.workers.forget(ORCHESTRATOR_ID));
    const fresh = this.settings.on && !this.blocked() && this.spawn(undefined) === undefined;
    return this.opts.changed(), fresh;
  }
  set(next: OrchestratorSettings): string | undefined {
    const before = this.settings;
    const saved: OrchestratorSettings = { on: next.on, ...(next.model ? { model: next.model } : {}), ...(next.effort ? { effort: next.effort } : {}) };
    this.settings = saved;
    const chosen = before.model !== saved.model || before.effort !== saved.effort;
    if (chosen && this.info) {
      const { model, effort } = this.choice();
      const error = this.workers.choose(ORCHESTRATOR_ID, model, effort);
      if (error) return (this.settings = before), error;
    }
    try {
      writeFileSync(this.file, `${JSON.stringify(saved)}\n`, { mode: 0o600 });
    } catch {
      // it still applies until the office restarts
    }
    if (!saved.on) void ((this.restartAtRest = false), this.submissions.forget(), this.workers.halt(ORCHESTRATOR_ID));
    else if (!before.on && this.info && !this.running()) this.workers.resume(ORCHESTRATOR_ID);
    else if (chosen && this.running()) void ((this.restartAtRest = true), this.restartIfRested());
    return this.opts.changed(), undefined;
  }
  state(): OrchestratorState {
    const info = this.info;
    const blocked = this.settings.on ? this.blocked() : undefined;
    const team = missionTeam(this.opts.floors(), ORCHESTRATOR_ID);
    const { model, effort } = info ?? this.choice();
    return {
      settings: { ...this.settings },
      ...(info ? { agent: { worker: info, team } } : {}),
      team,
      choice: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) },
      ...(blocked ? { blocked: blocked.why, ...(blocked.pane ? { blockedPane: blocked.pane } : {}) } : {}),
    };
  }
  private updated(w: WorkerInfo) {
    const was = this.lastStatus;
    this.lastStatus = w.status;
    if (isAsleep(w.status)) this.restartAtRest = false;
    const rested = (w.status === 'done' || w.status === 'idle') && was !== w.status && was !== 'done' && was !== 'idle';
    if (rested) {
      // A session that just started rests before its launch prompt arrives; only a turn's end has submitted everything.
      if (was === 'working' || was === 'needs_input') this.submissions.expire(Date.now() - REST_GRACE_MS);
      for (const f of this.opts.floors()) f.team.leadRested(ORCHESTRATOR_ID);
      this.restartIfRested();
    }
    this.opts.changed();
  }
  private restartIfRested() {
    const info = this.info;
    if (!this.restartAtRest || !info || (info.status !== 'done' && info.status !== 'idle')) return;
    void ((this.restartAtRest = false), this.workers.halt(ORCHESTRATOR_ID), this.workers.resume(ORCHESTRATOR_ID));
  }
}
