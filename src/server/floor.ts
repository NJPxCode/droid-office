import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { ChangesState, FloorInfo, GhPull, ProjectInfo, ServerMsg, WorkerInfo } from '../shared/protocol.js';
import { isBusy } from '../shared/status.js';
import { configOrigin, isCheckout, type FloorDef } from './building.js';
import { floorIdentity } from './floor-cleanup.js';
import { excludeFromGit } from './config.js';
import { isProtectedBaseBranch, readHeadBranch } from './floor-watch.js';
import { OFFICE_SHELL_ID } from '../shared/office-shell.js';
import { OfficeShell } from './office-shell.js';
import { COLORS, NAMES, WorkerManager, enforcedAgentArgs, type HookEnv } from './workers.js';
import { CloudWorkers } from './cloud-workers.js';
import type { SharedDropImages } from './drops.js';
import { GitHub, MergeWatch } from './github.js';
import { GitLab } from './gitlab.js';
import { NoBoard, type Board } from './forge.js';
import { forgeOf, forgeWords, type Forge, type ForgeWords } from '../shared/floors.js';
import { floorPipelines, type Pipelines } from './pipelines.js';
import { stateWord } from '../shared/pipelines.js';
import { Changes } from './changes.js';
import { debounce, type ToolRefresh } from './hook-refresh.js';
import { Decor } from './decor.js';
import { Docs } from './docs.js';
import { FloorJira, type JiraOffice } from './jira.js';
import { FloorChat } from './floor-chat.js';
import type { ChatOwnerProfile } from '../shared/floor-chat.js';
import { landedWorkers } from './leave-on-merge.js';
import type { Capacity } from './machine.js';
import type { PromptSource } from './prompts.js';
import { Team } from './team.js';
import type { WakeGate, WakeLeadView, WakeTeammate } from './wake-filter.js';
import { Visits } from './visits.js';
import type { DroidModelCatalogue } from './droid-models.js';
import type { SubagentSettings } from '../shared/protocol.js';
import type { GuestNamed } from '../shared/guest-policy.js';
import type { ModelAvailability, ModelUsage } from '../shared/subscriptions.js';
import type { BenchmarkModel } from '../shared/benchmarks.js';
import type { FactoryState } from '../shared/factory.js';
import { FloorSetup } from './floor-setup.js';
import { WhiteboardStore, renderInfo } from './whiteboard.js';
import type { WhiteboardRenderers } from './whiteboard-render.js';
import { boardReaders } from './whiteboard-agent.js';
import { waitingStatus } from './office-status.js';
import type { BuildingAgents } from './building-agent.js';
import type { SessionProvisioner } from './local-daemon.js';
type ToastLevel = 'info' | 'warn' | 'error';
export function workerLeft(id: string, building: Pick<BuildingAgents, 'identity'> | undefined, floor: { team?: Pick<Team, 'onWorkerGone'>; visits?: Pick<Visits, 'onWorkerGone'>; whiteboard?: Pick<WhiteboardStore, 'forgetReader'> }) {
  if (building?.identity(id)) return;
  void (floor.team?.onWorkerGone(id), floor.visits?.onWorkerGone(id), floor.whiteboard?.forgetReader(id));
}
export type FloorContext = {
  chatProfile?(): ChatOwnerProfile;
  building?: BuildingAgents;
  agentCmd: string;
  agentArgs: string[];
  beforeLaunch?(): void;
  sshApiKey?(): string | undefined;
  droidSettingsFile?: string;
  sessionProvisioner?: SessionProvisioner;
  hook: HookEnv;
  capacity: Capacity;
  pendingHires: Set<Promise<unknown>>;
  jira: JiraOffice;
  prompts: PromptSource;
  emit(floor: Floor, msg: ServerMsg, droppable?: boolean, about?: readonly GuestNamed[]): unknown;
  toast(floor: Floor, text: string, level?: ToastLevel, workerId?: string, about?: readonly GuestNamed[]): void;
  termData(workerId: string, data: string, connectionIds: string[]): void;
  termGeometry?(workerId: string, cols: number, rows: number, connectionIds: string[]): void;
  changes(state: ChangesState, clients: string[]): void;
  workerChanged(floor: Floor, w: WorkerInfo | string, about?: readonly GuestNamed[]): void;
  offFloorScreen?(floor: Floor, workerId: string): void;
  screenChanged?(workerId: string): void;
  connections(floor: Floor): number;
  watches?(clientId: string): boolean;
  leaveOnMerge(): boolean;
  freshMain(): boolean;
  shellIntegration(): boolean;
  subagents(): SubagentSettings;
  memoryChecks?: import('./worker-runtime/memory.js').MemoryChecks;
  droidModels?(): Promise<DroidModelCatalogue>;
  modelGate?(model: string | undefined): string | undefined;
  modelAvailability?(model: string): ModelAvailability | undefined;
  modelUsage?(model: string, now: number): ModelUsage | undefined;
  modelBenchmarks?(name: string): BenchmarkModel | undefined;
  recheckModels?(): Promise<void>;
  factory?(): FactoryState;
  recheckFactoryLimits?(): Promise<void>;
  workerLabelsOn?(): boolean;
  floor(id: string): Floor | undefined;
  liveDeskElsewhere?(floor: Floor, deskId: string): boolean;
  liveNamesElsewhere?(floor: Floor): Iterable<string>;
  allNamesElsewhere?(floor: Floor): Iterable<string>;
  pullsChanged(floor: Floor): void;
  lent(floor: Floor): boolean;
  onWhiteboardCardRemoved?(floorId: string, card: string): void;
  onAppFirstBuild?(floorId: string, card: string, ok: boolean): boolean | undefined;
  appCacheDir?: string;
  renderer?: WhiteboardRenderers;
  sharedImages?: SharedDropImages;
  wakeFilter?: WakeGate;
  leadView?(lead: string): Partial<WakeLeadView> | undefined;
  teammatesElsewhere?(floor: Floor, lead: string, rich: boolean): WakeTeammate[];
  /** Office decisions about a worker that change no status, for local telemetry. */
  trace?(floor: Floor, worker: WorkerInfo | string, d: Record<string, unknown>): void;
};
function openPull(floor: Floor, branch: string): { number: number; url: string } | undefined {
  const pr = floor.board.pulls.items.find((p) => p.state === 'OPEN' && p.headRefName === branch);
  return pr ? { number: pr.number, url: pr.url } : undefined;
}
const LANDED_DELAY_MS = 1500;
const IDLE_REFRESH_MS = 10 * 60_000;
const REFRESH_MS = 90_000;
const PIPELINES_STALE_MS = 20_000;
const BOARD_AFTER_TOOL_MS = 1500;
const PIPELINES_AFTER_PUSH_MS = 6000;
export function projectInfo(dir: string, name: string, agentCmd: string, agentArgs: string[], forge: Forge = 'github', plain = false): ProjectInfo {
  const git = (args: string[]) => {
    if (plain) return undefined;
    try {
      return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return undefined;
    }
  };
  let branch: string | undefined;
  let remote: string | undefined;
  if (!plain) {
    const head = readHeadBranch(dir);
    void ((branch = head.found ? (head.branch ?? 'HEAD') : git(['rev-parse', '--abbrev-ref', 'HEAD'])), (remote = configOrigin(dir) ?? git(['remote', 'get-url', 'origin'])));
  }
  return { name, dir, branch, remote, forge, agentCmd: [agentCmd, '--auto', 'high', ...enforcedAgentArgs(agentArgs)].join(' ') };
}
export class Floor {
  readonly openedIdentity: string;
  readonly id: string;
  readonly dir: string;
  readonly plain: boolean;
  readonly project: ProjectInfo;
  private branchInfo: Pick<FloorInfo, 'baseBranch' | 'selectedBranch'> = {};
  readonly workers: WorkerManager;
  readonly worktreeSetup: FloorSetup;
  readonly shell: OfficeShell;
  readonly board: Board;
  readonly jira: FloorJira;
  readonly pipelines: Pipelines;
  readonly changes: Changes;
  readonly decor: Decor;
  readonly docs: Docs;
  readonly team: Team;
  readonly visits: Visits;
  readonly cloud: CloudWorkers;
  readonly whiteboard: WhiteboardStore;
  readonly chat: FloorChat;
  readonly ready: Promise<void>;
  private timer: NodeJS.Timeout;
  private merges = new MergeWatch();
  private pullsPrimed = false;
  private landedTimer?: NodeJS.Timeout;
  private landing = new Set<string>();
  private words: ForgeWords;
  private boardSoon = debounce(() => void this.board.refresh(), BOARD_AFTER_TOOL_MS);
  private pipelinesSoon = debounce(() => void this.pipelines.refresh(), PIPELINES_AFTER_PUSH_MS);
  constructor(
    readonly def: FloorDef,
    private ctx: FloorContext,
  ) {
    void ((this.id = def.id), (this.chat = new FloorChat(def.id, ctx.chatProfile)), (this.dir = def.dir), (this.plain = !isCheckout(def.dir)));
    const dataDir = path.join(def.dir, '.droid-office');
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    try {
      rmSync(path.join(dataDir, 'guests.json'), { force: true });
    } catch {
      // ignore
    }
    if (!this.plain) excludeFromGit(def.dir);
    const forge = forgeOf(def.repo) ?? 'github';
    const words = forgeWords(forge);
    void ((this.words = words), (this.project = projectInfo(def.dir, def.name, ctx.agentCmd, ctx.agentArgs, forge, this.plain)), (this.docs = new Docs(def.dir)));
    const onIssues = (state: Board['issues']) => ctx.emit(this, { t: 'gh.issues', state });
    const onPulls = (state: Board['pulls']) => {
      ctx.emit(this, { t: 'gh.pulls', state });
      if (state.loading || state.error) return;
      const initialScan = !this.pullsPrimed;
      void ((this.pullsPrimed = true), this.syncWorkerPulls(state.items, initialScan), void this.workers.syncBranches().then(() => this.syncWorkerPulls(state.items, initialScan)));
      void this.workers.settleCheckout().catch(() => undefined);
      for (const p of this.merges.look(state.items)) void (ctx.toast(this, `🎉 ${words.pr} ${words.ref(p.number)} merged: ${p.title}`), this.merged(p.number));
      void (this.sendLandedHome(), ctx.pullsChanged(this));
    };
    this.jira = new FloorJira(dataDir, ctx.jira, { state: (state) => ctx.emit(this, { t: 'jira', state }), board: (state) => ctx.emit(this, { t: 'jira.board', state }) });
    this.board = this.plain ? new NoBoard() : forge === 'gitlab' && def.repo ? new GitLab(def.dir, def.repo, onIssues, onPulls) : new GitHub(def.dir, onIssues, onPulls);
    this.workers = new WorkerManager(
      def.dir,
      dataDir,
      ctx.agentCmd,
      ctx.agentArgs,
      ctx.hook,
      {
        update: (worker) => void (ctx.emit(this, { t: 'worker.update', worker }), this.team?.onWorker(worker), this.visits?.onWorker(worker), ctx.workerChanged(this, worker), this.sendLandedHome()),
        remove: (workerId, shot, repos, kind) => {
          this.changes?.forget(workerId);
          const left = [{ id: workerId, ...(repos ? { repos } : {}), ...(kind ? { kind } : {}) }];
          void (ctx.emit(this, { t: 'worker.remove', workerId, ...(shot ? { shot } : {}) }, false, left), workerLeft(workerId, ctx.building, this), ctx.workerChanged(this, workerId, left));
        },
        data: (workerId, data, connectionIds) => ctx.termData(workerId, data, connectionIds),
        resize: (workerId, cols, rows, connectionIds) => ctx.termGeometry?.(workerId, cols, rows, connectionIds),
        screen: (workerId, frame) => {
          ctx.screenChanged?.(workerId);
          const dropped = ctx.emit(this, { t: 'screen', workerId, ...frame }, true);
          if (this.workers.get(workerId)?.status === 'needs_input') ctx.offFloorScreen?.(this, workerId);
          return dropped;
        },
        toast: (text, level, workerId, about) => ctx.toast(this, text, level, workerId, about),
        checkout: (branch) => {
          const changed = this.project.branch !== branch || this.branchInfo.selectedBranch !== this.workers.selectedBranch;
          void ((this.project.branch = branch), (this.branchInfo = { baseBranch: this.workers.baseBranch, selectedBranch: this.workers.selectedBranch }));
          if (changed) this.refreshSetup();
        },
        tool: (workerId, refresh) => {
          if (refresh.changes) this.changes.touched(workerId);
          this.afterTool(refresh);
          for (const r of this.workers.get(workerId)?.repos ?? []) this.ctx.floor(r.floor)?.afterTool(refresh);
        },
      },
      ctx.capacity,
      this.board,
      ctx.prompts,
      this.plain,
      ctx.building ? { agents: ctx.building, floor: this.id } : undefined,
    );
    this.branchInfo = { baseBranch: this.workers.baseBranch, selectedBranch: this.workers.selectedBranch };
    this.workers.onTrace = (info, d) => ctx.trace?.(this, info, d);
    this.workers.onBackgroundHold = (info) => this.team.leadRested(info.id);
    this.worktreeSetup = new FloorSetup(this.id, this.project, ctx.prompts, () => this.workers.worktreeStart());
    const own = this.workers;
    const ownNames = () =>
      own
        .list()
        .map((w) => w.name.replace(/ 🐚$/, ''))
        .concat([...own.reservedDesks.values()]);
    this.cloud = new CloudWorkers(
      dataDir,
      { deskTaken: (id) => own.ownDesk(id), names: ownNames, liveNamesElsewhere: () => ctx.liveNamesElsewhere?.(this) ?? [], allNamesElsewhere: () => ctx.allNamesElsewhere?.(this) ?? [], pool: { names: NAMES, colors: COLORS } },
      {
        update: (worker) => void (ctx.emit(this, { t: 'worker.update', worker }), ctx.workerChanged(this, worker)),
        remove: (workerId) => void (ctx.emit(this, { t: 'worker.remove', workerId }), ctx.workerChanged(this, workerId)),
        screen: (workerId, frame) => ctx.emit(this, { t: 'screen', workerId, ...frame, full: true }),
        watches: (clientId) => ctx.watches?.(clientId) ?? true,
      },
    );
    this.workers.holds = {
      desk: (id) => this.cloud.deskTaken(id),
      names: () => this.cloud.names(),
      liveDeskElsewhere: (id) => ctx.liveDeskElsewhere?.(this, id) ?? false,
      liveNamesElsewhere: () => ctx.liveNamesElsewhere?.(this) ?? [],
      allNamesElsewhere: () => ctx.allNamesElsewhere?.(this) ?? [],
    };
    if (ctx.sharedImages) void (this.workers.setSharedImages(ctx.sharedImages), this.cloud.drops.setShared(ctx.sharedImages));
    this.workers.memoryChecks = ctx.memoryChecks;
    void ((this.workers.freshMain = () => ctx.freshMain()), (this.workers.shellIntegration = ctx.shellIntegration), (this.workers.visitsOn = () => ctx.subagents().visits), (this.workers.pullList = () => this.board.pulls.items));
    void ((this.workers.modelGate = (model) => ctx.modelGate?.(model)),
    (this.workers.denyTask = () => {
      const s = ctx.subagents();
      return s.denyTask && s.on && s.officeMcp;
    }));
    void ((this.workers.officeMcpOn = () => ctx.subagents().officeMcp), (this.workers.sshApiKey = () => ctx.sshApiKey?.()), (this.workers.droidSettingsFile = ctx.droidSettingsFile));
    void ((this.workers.sessionProvisioner = ctx.sessionProvisioner), (this.workers.beforeLaunch = () => ctx.beforeLaunch?.()), (this.workers.beforeStop = (info) => this.team.beforeStop(info)));
    this.workers.beforePrompt = (info) => this.team.beforePrompt(info);
    this.workers.nextTurn = (info) => this.team.nextTurn(info.id);
    this.pipelines = floorPipelines(
      def.dir,
      forge,
      def.repo,
      {
        state: (state) => ctx.emit(this, { t: 'pipelines', state }),
        finished: (run, ours) => {
          if (run.state !== 'failure' && !(ours && run.state === 'success')) return;
          const icon = run.state === 'failure' ? '❌' : '✅';
          ctx.toast(this, `${icon} ${run.workflow} #${run.number} ${stateWord(run)} on ${run.branch}: ${run.title}`, run.state === 'failure' ? 'warn' : 'info');
        },
      },
      this.plain,
    );
    if (!this.plain) this.pipelines.start(() => this.ctx.connections(this) > 0);
    const workers = this.workers;
    this.team = new Team(
      {
        list: () => workers.list(),
        get: (id) => workers.get(id) ?? workers.buildingIdentity(id),
        buildingAgent: (id) => workers.buildingAgent(id),
        deskOccupied: (id) => workers.deskOccupied(id),
        pickSeat: (choose) => workers.pickSeat(choose),
        get officeDefault() {
          return workers.officeDefault;
        },
        hire: (deskId, by, prompt, worktree, c, lead, from, branch, images) => {
          if (!worktree) return workers.spawn(deskId, by, prompt, false, 'agent', c.model, c.effort, [], lead, images);
          const check = () => {
            const boss = workers.get(lead) ?? workers.buildingIdentity(lead);
            return boss ? (this.team.cannotHire(boss) ?? this.team.hireLimit(boss)) : 'Its lead has left';
          };
          const pending = workers.spawnIsolated(deskId, by, prompt, 'agent', c.model, c.effort, images ?? [], check, undefined, undefined, [], { lead, from, branch }).finally(() => ctx.pendingHires.delete(pending));
          ctx.pendingHires.add(pending);
          return pending;
        },
        prompt: (id, text, queue, images) => (queue === undefined && !images?.length ? workers.tell(id, text) : workers.prompt(id, text, images ?? [], queue ?? false)),
        urgentPrompt: (id, text, images) => workers.urgentPrompt(id, text, images),
        notice: (id, text, images) => workers.notice(id, text, images),
        hasImage: (id) => workers.hasImage(id),
        queueState: (id, now) => workers.queueState(id, now),
        blockingTool: (id, now) => workers.blockingTool(id, now),
        resume: (id, text, images) => workers.resume(id, text, images),
        switchModel: (id, model, effort) => workers.switchModel(id, model, effort),
        kill: (id) => workers.kill(id),
        dismiss: (id, pruneWorktree, keepBranch) => workers.dismissTeam(id, pruneWorktree, keepBranch),
        tail: (id, lines) => workers.tail(id, lines),
        runtime: (id) => workers.runtime(id),
        awaitingBackground: (id) => workers.awaitingBackground(id) || Boolean(ctx.building?.awaitingBackground?.(id)),
        setTask: (id, task) => workers.setTask(id, task),
        fetchStart: (lead, from) => workers.fetchStart(lead, from),
      },
      {
        dataDir,
        dir: def.dir,
        floorId: this.id,
        floorName: def.name,
        git: !this.plain && !!this.project.branch,
        pulls: this.board,
        pullItems: () => this.board.pulls.items,
        pipelineState: () => this.pipelines.state,
        labelsOn: () => ctx.workerLabelsOn?.() ?? true,
        baseBranch: () => workers.selectedBranch ?? workers.baseBranch ?? this.project.branch,
        checkoutBranch: () => {
          const live = !this.plain ? readHeadBranch(def.dir) : { found: false as const };
          return live.found ? live.branch : this.project.branch;
        },
        onPull: (id, pr) => void (workers.recordPull(id, pr), void this.board.refresh()),
        settings: () => ctx.subagents(),
        ...(ctx.droidModels ? { models: ctx.droidModels.bind(ctx) } : {}),
        availability: (model) => ctx.modelAvailability?.(model),
        usage: (model, now) => ctx.modelUsage?.(model, now),
        benchmarks: (name) => ctx.modelBenchmarks?.(name),
        ...(ctx.recheckModels ? { recheckModels: ctx.recheckModels.bind(ctx) } : {}),
        ...(ctx.factory ? { factory: ctx.factory.bind(ctx) } : {}),
        ...(ctx.recheckFactoryLimits ? { recheckFactoryLimits: ctx.recheckFactoryLimits.bind(ctx) } : {}),
        prompts: ctx.prompts,
        toast: (text, level, workerId, about) => ctx.toast(this, text, level, workerId, about),
        ...(ctx.wakeFilter ? { wakeFilter: ctx.wakeFilter } : {}),
        leadView: (lead) => ctx.leadView?.(lead),
        teammatesElsewhere: (lead, rich) => ctx.teammatesElsewhere?.(this, lead, rich) ?? [],
        trace: (lead, d) => ctx.trace?.(this, workers.get(lead) ?? lead, d),
      },
    );
    workers.subagentContext = (w) => (w.lead ? this.team.siblingSnapshot(w.lead, w.id) : undefined);
    this.visits = new Visits(
      {
        list: () => workers.list(),
        get: (id) => workers.get(id),
        tail: (id, lines) => workers.tail(id, lines),
        prompt: (id, text) => workers.prompt(id, text),
        tell: (id, text) => workers.tell(id, text),
        resume: (id, text) => workers.resume(id, text),
        cancelTurn: (id) => workers.cancelTurn(id),
        turnScreen: (id) => workers.turnScreen(id),
      },
      { on: () => ctx.subagents().visits, emit: (msg) => ctx.emit(this, msg), prompts: ctx.prompts, toast: (text, level, workerId, about) => ctx.toast(this, text, level, workerId, about) },
    );
    this.visits.start();
    this.changes = new Changes(
      this.project.branch,
      (workerId, repo) => {
        const w = this.workers.get(workerId);
        if (!w || w.ssh || this.plain) return undefined;
        if (!repo)
          return {
            name: w.name,
            cwd: w.worktree ? path.join(def.dir, w.worktree.path) : def.dir,
            rel: w.worktree?.path ?? '',
            worktreeBase: w.worktree?.base,
            baseBranch: w.worktree?.from ?? this.workers.selectedBranch ?? this.project.branch ?? null,
            prBaseFallback: this.workers.selectedBranch ?? this.project.branch ?? null,
            hooked: w.kind === 'agent',
          };
        const r = w.repos?.find((x) => x.floor === repo);
        if (!r) return undefined;
        const other = ctx.floor(r.floor);
        return {
          name: w.name,
          cwd: path.join(def.dir, r.path),
          rel: r.path,
          worktreeBase: r.base,
          baseBranch: r.from ?? null,
          prBaseFallback: other?.workers.selectedBranch ?? other?.project.branch ?? null,
          openPull: (branch) => (other ? openPull(other, branch) : undefined),
          refreshGitHub: () => void other?.board.refresh(),
          hooked: w.kind === 'agent',
        };
      },
      (branch) => openPull(this, branch),
      { state: (state, ids) => ctx.changes(state, ids), toast: (text, level, workerId) => ctx.toast(this, text, level, workerId), refreshGitHub: () => void this.board.refresh() },
      this.board,
    );
    this.decor = new Decor(dataDir);
    this.whiteboard = new WhiteboardStore(def.dir, {
      readers: () => boardReaders(this.workers.list()),
      renderer: ctx.renderer?.floor(this.id, {
        cacheDir: path.join(def.dir, '.droid-office', 'whiteboard', 'renders'),
        onRendered: (card) => {
          const store = this.whiteboard;
          const info =
            store &&
            renderInfo(
              store.renderer,
              store.board.cards.find((c) => c.id === card),
              card,
            );
          if (info) ctx.emit(this, { t: 'whiteboard.rendered', floor: this.id, card, info });
        },
        resolveMarks: (card, key, marks) => this.whiteboard?.resolveMarks(card, key, marks),
      }),
      onPatch: (patch, { origin, caps }) => {
        ctx.emit(this, { t: 'whiteboard', floor: this.id, update: { kind: 'patch', patch }, ...(origin ? { origin } : {}), ...(Object.keys(caps).length ? { caps } : {}) });
        for (const op of patch.ops) if (op.op === 'card.rm') ctx.onWhiteboardCardRemoved?.(this.id, op.card);
      },
      apps: {
        enabled: () => ctx.subagents().appCardBuilds,
        cacheDir: ctx.appCacheDir,
        notice: (author, text) => {
          if (author.kind === 'worker' && this.workers.get(author.id)) this.workers.tell(author.id, text);
        },
        onFirstBuild: (card, ok) => ctx.onAppFirstBuild?.(this.id, card, ok),
      },
    });
    this.shell = new OfficeShell(
      def.dir,
      dataDir,
      this.workers.terminals,
      {
        screen: (frame) => ctx.emit(this, { t: 'screen', workerId: OFFICE_SHELL_ID, ...frame }, true),
        data: (data, ids) => ctx.termData(OFFICE_SHELL_ID, data, ids),
        resize: (cols, rows, ids) => ctx.termGeometry?.(OFFICE_SHELL_ID, cols, rows, ids),
      },
      ctx.shellIntegration,
    );
    void ((this.workers.officeShell = this.shell), (this.openedIdentity = floorIdentity(def.dir)), (this.ready = this.workers.start()));
    const startBoard = () => this.whiteboard.start();
    void (void this.ready.then(startBoard, startBoard), void this.board.refresh(), void this.jira.refresh());
    this.timer = setInterval(() => {
      const active = this.active();
      if (active) this.refreshSetup();
      if (active || Date.now() - this.board.issues.fetchedAt > IDLE_REFRESH_MS) void this.board.refresh();
      if (active || Date.now() - this.jira.fetchedAt > IDLE_REFRESH_MS) void this.jira.refresh();
    }, REFRESH_MS);
  }
  afterTool(refresh: ToolRefresh) {
    if (this.plain) return;
    if (refresh.board) this.boardSoon();
    if (refresh.pipelines) this.pipelinesSoon();
  }
  private syncWorkerPulls(pulls: GhPull[], initialScan: boolean) {
    if (this.plain || !this.workers || !this.team) return;
    const list = this.workers.list();
    const live = readHeadBranch(this.dir);
    const checkoutBranch = live.found ? live.branch : this.project.branch;
    const baseBranch = this.workers.selectedBranch ?? this.workers.baseBranch ?? this.project.branch;
    const checkoutAgents = list.filter((w) => !w.worktree && !w.cloud && !w.remote && w.kind === 'agent');
    for (const w of list) {
      if (w.remote || w.cloud) continue;
      if (w.pr) {
        const known = pulls.find((p) => p.number === w.pr!.number);
        if (known) {
          const createdAt = Date.parse(known.createdAt);
          this.team.onPullState(
            w,
            { number: known.number, url: known.url, title: known.title, state: known.state === 'MERGED' ? 'merged' : known.state === 'CLOSED' ? 'closed' : 'open', ...(Number.isFinite(createdAt) ? { createdAt } : {}) },
            { initialScan },
          );
        }
      }
      const wtDir = w.worktree ? path.resolve(this.dir, w.worktree.path) : undefined;
      const wtLive = wtDir ? readHeadBranch(wtDir) : { found: false as const };
      let head: string | undefined;
      if (w.worktree) head = wtLive.found ? (wtLive.branch ?? w.worktree.branch) : w.worktree.branch;
      else if (checkoutAgents.length === 1 && checkoutAgents[0].id === w.id && checkoutBranch && !isProtectedBaseBranch(checkoutBranch, baseBranch)) head = checkoutBranch;
      if (!head) continue;
      for (const p of pulls) {
        if (p.headRefName !== head || p.number === w.pr?.number) continue;
        if (p.state === 'OPEN' && !w.pr) this.workers.recordPull(w.id, { number: p.number, url: p.url });
        const createdAt = Date.parse(p.createdAt);
        this.team.onPullState(
          this.workers.get(w.id) ?? w,
          { number: p.number, url: p.url, title: p.title, state: p.state === 'MERGED' ? 'merged' : p.state === 'CLOSED' ? 'closed' : 'open', ...(Number.isFinite(createdAt) ? { createdAt } : {}) },
          { initialScan },
        );
      }
    }
  }
  merged(n: number, by?: string) {
    if (this.merges.ring(n)) this.ctx.emit(this, { t: 'gong', why: 'merged', pr: n, by });
  }
  sendLandedHome() {
    if (this.landedTimer || !this.ctx.leaveOnMerge()) return;
    this.landedTimer = setTimeout(() => {
      this.landedTimer = undefined;
      if (!this.ctx.leaveOnMerge()) return;
      const pullsOf = (id: string) => this.ctx.floor(id)?.board.pulls.items;
      for (const landed of landedWorkers(this.workers.list(), this.board.pulls.items, pullsOf)) {
        const { worker, head, heads } = landed;
        if (!worker.repos?.length) {
          this.goHome(worker, `${this.words.pr} ${this.words.ref(landed.pr)} merged`, head);
          continue;
        }
        if (this.landing.has(worker.id)) continue;
        this.landing.add(worker.id);
        void this.workers
          .holdsWork(worker.id, head, heads)
          .catch(() => true)
          .then((held) => {
            this.landing.delete(worker.id);
            if (!held && this.workers.get(worker.id) === worker) this.goHome(worker, `its pull requests merged (${landed.prs?.join(', ')})`, head, heads);
          });
      }
    }, LANDED_DELAY_MS);
  }
  private goHome(worker: WorkerInfo, why: string, head?: string, heads?: Record<string, string | undefined>) {
    const done = this.workers.kill(worker.id, undefined, head, heads);
    this.ctx.toast(this, `🏠 ${worker.name} went home: ${why}`, 'info', undefined, [worker]);
    void done.then(({ note, error }) => {
      if (note) this.ctx.toast(this, note, 'info', undefined, [worker]);
      if (error) this.ctx.toast(this, error, 'warn', undefined, [worker]);
    });
  }
  everyone(): WorkerInfo[] {
    return [...this.workers.list(), ...this.cloud.list()];
  }
  arrived(owner = true) {
    if (owner) this.refreshSetup();
    if (Date.now() - Math.max(this.board.issues.fetchedAt, this.board.pulls.fetchedAt) > REFRESH_MS) void this.board.refresh();
    if (owner && Date.now() - this.jira.fetchedAt > REFRESH_MS) void this.jira.refresh();
    if (Date.now() - this.pipelines.state.fetchedAt > PIPELINES_STALE_MS) void this.pipelines.refresh();
  }
  private active(): boolean {
    return this.ctx.connections(this) > 0 || this.ctx.lent(this) || this.workers.list().some((w) => isBusy(w.status));
  }
  refreshSetup(state?: ReturnType<FloorSetup['read']>) {
    if (!this.plain && this.ctx.connections(this)) this.ctx.emit(this, { t: 'worktreeSetup', state: state ?? this.worktreeSetup.read() });
  }
  info(): FloorInfo {
    const ws = this.everyone();
    return {
      id: this.id,
      name: this.def.name,
      repo: this.def.repo,
      dir: this.dir,
      branch: this.project.branch,
      ...this.branchInfo,
      palette: this.def.palette,
      ...(this.plain ? { plain: true } : {}),
      addedBy: this.def.addedBy,
      addedAt: this.def.addedAt,
      workers: ws.length,
      busy: ws.filter((w) => w.status === 'working').length,
      waiting: ws.filter((w) => waitingStatus(w)).length,
    };
  }
  shutdown(keep = false) {
    void (clearInterval(this.timer), clearTimeout(this.landedTimer), this.boardSoon.cancel(), this.pipelinesSoon.cancel(), this.board.stop(), this.pipelines.stop(), this.team.stop(), this.visits.stop());
    void (this.changes.stop(), this.whiteboard.stop(), this.cloud.stop(), this.workers.shutdown(keep));
  }
}
