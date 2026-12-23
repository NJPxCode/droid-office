import { isDeepStrictEqual } from 'node:util';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { menuKeys } from '../shared/asks.js';
import type { AgentChoice, AgentEffort, GhPull, TerminalHit, WorkerInfo, WorkerKind, WorkerTask } from '../shared/protocol.js';
import type { TerminalSnapshot } from '../shared/terminal-snapshot.js';
import type { SshWorker } from '../shared/factory-cloud.js';
import { dropOnSshWorker } from './worker-runtime/remote-ssh.js';
import { OFFICE_SHELL_ID } from '../shared/office-shell.js';
import { detectBlockingTool, type BlockingToolState, type QueuedMessageItem, type WorkerQueueState } from './worker-queue.js';
import type { ThreadLiveInputs } from './thread-live.js';
import type { RewindDriveResult, RewindDriveTarget, RewindRestore } from './worker-rewind.js';
import type { DroidSetting } from './worker-settings.js';
import { Worktrees, workspaceOf, type WorktreeCleanup, type WorktreeState } from './worktrees.js';
import type { DeskDef } from '../shared/layout.js';
import type { PromptSource } from './prompts.js';
import { isBusy } from '../shared/status.js';
import { floorBranchNotice } from '../shared/prompts.js';
import type { WorkerRuntimeSnapshot } from './worker-status.js';
import { githubPulls } from './github.js';
import type { PullHost, PullRef } from './forge.js';
import type { Forge } from '../shared/floors.js';
import { PtyHost } from './ptys.js';
import { DroidSessionReader } from './droid-session.js';
import { validateWorkerEffort, validateWorkerModel } from './agents.js';
import { ScrollbackStore, plainTail } from './history.js';
import { DropStore, type SharedDropImages } from './drops.js';
import type { ScreenFrame } from './screen-frame.js';
import type { DroidScreen } from './droid-screen.js';
import type { Capacity } from './machine.js';
import { writeSetupScript } from './worktree-setup.js';
import type { BuildingAgents } from './building-agent.js';
import { pickUniqueSeat } from './floor-watch.js';
import { screenRows, type Worker } from './worker-runtime/state.js';
import { WorkerDelivery } from './worker-runtime/delivery.js';
import { WorkerHooks, STOP_GRACE_MS } from './worker-runtime/hooks.js';
import { WorkerHookSpool, HOOK_VERSION, SPOOL_MAX_BYTES, safeEq } from './worker-runtime/hook-transport.js';
import { WorkerLaunchSettings, enforcedAgentArgs, syncDroidProfile, trustedRoots } from './worker-runtime/launch-settings.js';
import { childEnv, runAsNode, defaultShell, setupLine, setupFailedNote, resolveAgent } from './worker-runtime/process.js';
import type { SessionProvisioner } from './local-daemon.js';
import { WorkerStateStore } from './worker-runtime/persistence.js';
import { createPullRequests } from './worker-runtime/pr-workflow.js';
import { createWorkspace } from './worker-runtime/workspace.js';
import { createFloorCheckout } from './worker-runtime/floor-checkout.js';
import { createSeating } from './worker-runtime/worker-seating.js';
import { createWorkerFork } from './worker-runtime/fork-worker.js';
import { createLifecycle, startWorkerTimers, stopWorkerTerminals } from './worker-runtime/lifecycle.js';
import { createTerminal } from './worker-runtime/terminal.js';
import { createSessionLaunch } from './worker-runtime/session-launch.js';
import { createWorkerTurns } from './worker-runtime/worker-turns.js';
import { createSessionSettings, rewindSession } from './worker-runtime/session-settings.js';
import { DEFAULT_COLS, DEFAULT_ROWS, COLORS, type HookEnv, type RepoSource, type OpenedPr, type WorkerEvents, type WorkerHolds } from './worker-runtime/contracts.js';
import type { LimitManagedWorker, LimitWorkerManager } from './limit-auto-continue.js';
export { DEFAULT_COLS, DEFAULT_ROWS, NAMES, COLORS, MAX_REPOS, CARRY_ON_PROMPT, type HookEnv, type RepoSource, type OpenedPr, type WorkerEvents } from './worker-runtime/contracts.js';
export { workspaceNames } from './worker-runtime/workspace.js';
export { relatedBlock, withRelated } from './worker-runtime/pr-workflow.js';
export { clockWork } from './worker-runtime/clock-and-banners.js';
export { STOP_GRACE_MS, HOOK_VERSION, SPOOL_MAX_BYTES, childEnv, runAsNode, defaultShell, setupLine, setupFailedNote, resolveAgent, enforcedAgentArgs, syncDroidProfile, trustedRoots };
export class WorkerManager {
  private workers = new Map<string, Worker>();
  private subscribers = new Map<string, Set<string>>();
  private viewers = new Map<string, Set<string>>();
  private state: WorkerStateStore;
  private trees: Worktrees;
  private agentPath: string | null = null;
  holds?: WorkerHolds;
  freshMain?: () => boolean;
  shellIntegration: () => boolean = () => true;
  visitsOn?: () => boolean;
  pullList?: () => GhPull[];
  modelGate?: (model: string | undefined) => string | undefined;
  denyTask?: () => boolean;
  memoryChecks?: import('./worker-runtime/memory.js').MemoryChecks;
  sessionProvisioner?: SessionProvisioner;
  officeMcpOn?: () => boolean;
  sshApiKey?: () => string | undefined;
  droidSettingsFile?: string;
  beforePrompt?: (info: WorkerInfo, prompt: string | undefined) => string | undefined;
  beforeStop?: (info: WorkerInfo) => string | undefined;
  beforeTool?: (info: WorkerInfo, tool: string) => string | undefined;
  onTurnStart?: (info: WorkerInfo) => void;
  onStop?: (info: WorkerInfo) => void;
  onTurnProgress?: (info: WorkerInfo) => void;
  onManualInput?: (info: WorkerInfo) => void;
  onManualModelSwitch?: (info: WorkerInfo, modelId: string, effort: AgentEffort | undefined) => void;
  onObserve?: () => void;
  onWorkerHalted?: (id: string) => void;
  onWorkerRemoved?: (id: string) => void;
  /** The owner deleted these pending messages (`undefined`: cleared all of them). */
  queueCleared?: (id: string, cleared: readonly QueuedMessageItem[] | undefined) => void;
  subagentContext?: (info: WorkerInfo) => string | undefined;
  nextTurn?: (info: WorkerInfo) => void;
  systemPrompt?: (info: WorkerInfo) => string | undefined;
  allowTools?: { matcher: string; reason: string };
  asleep?: (info: WorkerInfo) => boolean;
  beforeLaunch?: () => void;
  onSetup?: (info: WorkerInfo, phase: 'start' | 'done', failures: number, key?: string) => void;
  onTrace?: (info: WorkerInfo, d: Record<string, unknown>) => void;
  onBackgroundHold?: (info: WorkerInfo) => void;
  private get forge(): Forge {
    return this.pulls.forge ?? 'github';
  }
  private setupScript: string | undefined;
  private closing = false;
  private stopping = false;
  private host: PtyHost;
  officeShell?: { start(): Promise<void>; shutdown(keep: boolean): void };
  get terminals(): PtyHost {
    return this.host;
  }
  private scrollback: ScrollbackStore;
  private drops: DropStore;
  private stopTimers: () => void;
  private delivery: WorkerDelivery;
  private hooks: WorkerHooks;
  private spool: WorkerHookSpool;
  private pullRequests: ReturnType<typeof createPullRequests>;
  private workspace: ReturnType<typeof createWorkspace>;
  private checkout: ReturnType<typeof createFloorCheckout>;
  private seating: ReturnType<typeof createSeating>;
  private forking: ReturnType<typeof createWorkerFork>;
  private lifecycle: ReturnType<typeof createLifecycle>;
  private terminal: ReturnType<typeof createTerminal>;
  private sessionLaunch: ReturnType<typeof createSessionLaunch>;
  private turns: ReturnType<typeof createWorkerTurns>;
  private sessionSettings: ReturnType<typeof createSessionSettings>;
  constructor(
    private dir: string,
    dataDir: string,
    private agentCmd: string,
    agentArgs: string[],
    hook: HookEnv,
    private events: WorkerEvents,
    private capacity?: Capacity,
    private pulls: PullHost & { forge?: Forge } = githubPulls,
    private prompts?: PromptSource,
    private plain = false,
    private building?: { agents: BuildingAgents; floor: string },
    deskless = false,
  ) {
    const droidSessions = new DroidSessionReader();
    this.trees = new Worktrees(dir, plain);
    if (!plain) this.trees.ensureBranchFile();
    const configuredBase = this.trees.currentBranch();
    this.state = new WorkerStateStore(dataDir, { deskless, cols: DEFAULT_COLS, rows: DEFAULT_ROWS, color: COLORS[0], buildingKnown: (id) => !!this.building?.agents.known(id), heldDesk: (id) => !!this.holds?.desk(id) });
    const settings = new WorkerLaunchSettings(dataDir, {
      allowTools: () => this.allowTools,
      denyTask: () => this.denyTask?.() ?? true,
      officeTools: () => this.officeMcpOn?.() ?? false,
      systemPrompt: () => this.systemPrompt,
      visitsOn: () => this.visitsOn?.() ?? false,
      userSettingsFile: () => this.droidSettingsFile,
      prompts,
    });
    void (rmSync(path.join(dataDir, 'bin', 'office-queue'), { force: true }), rmSync(path.join(dataDir, 'bin', 'office-queue.cmd'), { force: true }));
    rmSync(path.join(dataDir, 'bin', 'team'), { recursive: true, force: true });
    try {
      this.setupScript = writeSetupScript(dataDir);
    } catch (err) {
      console.warn(`droid-office: could not write the worktree setup script: ${(err as Error).message}`);
    }
    void ((this.agentPath = resolveAgent(agentCmd)), (this.host = new PtyHost(dataDir, () => this.events.toast("The workers' terminal host stopped — resuming them", 'warn'))), (this.scrollback = new ScrollbackStore(dataDir)));
    this.drops = new DropStore(dataDir);
    this.delivery = new WorkerDelivery({
      get: (id) => this.workers.get(id),
      closing: () => this.closing,
      changing: (id) => this.sessionSettings.changing(id),
      persist: () => this.persist(),
      update: (w) => this.emitUpdate(w),
      notePrompt: (w, text) => this.turns.notePrompt(w, text),
      onManualPrompt: (info) => this.onManualInput?.(info),
      resume: (id, text) => this.resume(id, text),
      drops: this.drops,
    });
    this.hooks = new WorkerHooks({
      get: (id) => this.workers.get(id),
      closing: () => this.closing,
      persist: () => this.persist(),
      update: (w) => this.emitUpdate(w),
      setStatus: (w, status) => this.turns.setStatus(w, status),
      setup: (w, report) => {
        if (!this.turns.setupHook(w, report)) return false;
        this.onSetup?.(w.info, report.phase === 'start' ? 'start' : 'done', Array.isArray(report.failed) ? report.failed.length : 0, typeof report.key === 'string' ? report.key : undefined);
        return true;
      },
      refreshModel: (w) => this.turns.refreshDroidModel(w),
      syncBranch: (w) => this.workspace.syncBranch(w),
      tool: (id, refresh) => this.events.tool?.(id, refresh),
      notePrompt: (w, text) => this.turns.notePrompt(w, text),
      beforePrompt: (info, prompt) => this.beforePrompt?.(info, prompt),
      onTurnStart: (info) => this.onTurnStart?.(info),
      onStop: (info) => this.onStop?.(info),
      onTurnProgress: (info) => this.onTurnProgress?.(info),
      sessionStart: (info) => (plain || info.ssh || this.systemPrompt ? undefined : floorBranchNotice(!!info.worktree, this.trees.selectedBranch())),
      beforeStop: (info) => this.beforeStop?.(info),
      beforeTool: (info, tool) => this.beforeTool?.(info, tool),
      nextTurn: (info) => this.nextTurn?.(info),
      delivery: this.delivery,
      trace: (w, d) => this.onTrace?.(w.info, d),
      backgroundHeld: (w) => this.onBackgroundHold?.(w.info),
    });
    this.spool = new WorkerHookSpool(dataDir, { get: (id) => this.workers.get(id), workers: () => this.workers.values(), accept: (w, event, payload, from) => this.hooks.accept(w, event, payload, from) });
    const workerState = { workers: this.workers, emitUpdate: this.emitUpdate.bind(this), persist: this.persist.bind(this) };
    this.pullRequests = createPullRequests({
      ...workerState,
      closing: () => this.closing,
      configuredBase,
      dir: this.dir,
      forge: this.forge,
      pulls: this.pulls,
      syncBranch: (...args) => this.workspace.syncBranch(...args),
      trees: this.trees,
    });
    this.workspace = createWorkspace({
      ...workerState,
      cwd: (...args) => this.cwd(...args),
      dataDir,
      dir: this.dir,
      events: this.events,
      plain: this.plain,
      prompts: this.prompts,
      resume: (...args) => this.resume(...args),
      setupScript: this.setupScript,
      trees: this.trees,
    });
    this.checkout = createFloorCheckout({
      ...workerState,
      buildingIdentity: (...args) => this.buildingIdentity(...args),
      dir: this.dir,
      events: this.events,
      freshMain: () => this.freshMain?.(),
      get: (...args) => this.get(...args),
      pullList: () => this.pullList?.(),
      trees: this.trees,
    });
    this.seating = createSeating({
      ...workerState,
      buildingIdentity: (...args) => this.buildingIdentity(...args),
      capacity: this.capacity,
      closing: () => this.closing,
      dir: this.dir,
      drops: this.drops,
      events: this.events,
      forge: this.forge,
      freshBase: (...args) => this.checkout.freshBase(...args),
      freshenCheckout: (...args) => this.checkout.freshenCheckout(...args),
      get: (...args) => this.get(...args),
      holds: () => this.holds,
      launch: (...args) => this.sessionLaunch.launch(...args),
      leadStart: (...args) => this.checkout.leadStart(...args),
      list: (...args) => this.list(...args),
      localDeskOccupied: (...args) => this.localDeskOccupied(...args),
      makeWorkspace: (...args) => this.workspace.makeWorkspace(...args),
      addWorkspace: (...args) => this.workspace.addWorkspace(...args),
      modelGate: (model) => this.modelGate?.(model),
      notePrompt: (...args) => this.turns.notePrompt(...args),
      officeDefault: () => this.officeDefault,
      plain: this.plain,
      planSetup: (...args) => this.workspace.planSetup(...args),
      prompts: this.prompts,
      selectingBranch: () => this.checkout.selectingBranch,
      subagentContext: (info) => this.subagentContext?.(info),
      trees: this.trees,
      treesOf: (...args) => this.workspace.treesOf(...args),
    });
    this.forking = createWorkerFork({
      ...workerState,
      capacity: this.capacity,
      closing: () => this.closing,
      dataDir,
      dir: this.dir,
      holds: () => this.holds,
      launch: (...args) => this.sessionLaunch.launch(...args),
      modelGate: (model) => this.modelGate?.(model),
      pickSeat: (...args) => this.pickSeat(...args),
      plain: this.plain,
      localDeskOccupied: (id) => this.localDeskOccupied(id),
      reservations: this.seating.reservations,
      saveSetup: this.workspace.saveSetup,
      selectingBranch: () => this.checkout.selectingBranch,
      trees: this.trees,
      treesOf: (...args) => this.workspace.treesOf(...args),
      writeBrief: (...args) => this.workspace.writeBrief(...args),
    });
    this.lifecycle = createLifecycle({
      ...workerState,
      adopt: (...args) => this.terminal.adopt(...args),
      asleep: (info) => this.asleep?.(info),
      briefed: (...args) => this.seating.briefed(...args),
      buildingIdentity: (...args) => this.buildingIdentity(...args),
      checkLost: (...args) => this.workspace.checkLost(...args),
      clearRepos: (...args) => this.workspace.clearRepos(...args),
      closing: () => this.closing,
      current: (...args) => this.workspace.current(...args),
      cwd: (...args) => this.cwd(...args),
      dataDir,
      delivery: this.delivery,
      dir: this.dir,
      dismissWorktrees: (...args) => this.workspace.dismissWorktrees(...args),
      drops: this.drops,
      events: this.events,
      host: this.host,
      launch: (...args) => this.sessionLaunch.launch(...args),
      modelGate: (model) => this.modelGate?.(model),
      notePrompt: (...args) => this.turns.notePrompt(...args),
      startOfficeShell: () => this.officeShell?.start(),
      prompt: (...args) => this.prompt(...args),
      replaySpools: (...args) => this.replaySpools(...args),
      scrollback: this.scrollback,
      spool: this.spool,
      subscribers: this.subscribers,
      syncBranches: (...args) => this.syncBranches(...args),
      trees: this.trees,
      treesOf: (...args) => this.workspace.treesOf(...args),
      viewers: this.viewers,
    });
    this.terminal = createTerminal({
      ...workerState,
      memoryChecks: () => this.memoryChecks,
      steer: (id, text) => this.delivery.prompt(id, text, undefined, false, { internal: true, avoidMenu: true }),
      closing: () => this.closing,
      command: (...args) => this.sessionLaunch.command(...args),
      events: this.events,
      resume: (...args) => this.resume(...args),
      scrollback: this.scrollback,
      setStatus: (...args) => this.turns.setStatus(...args),
      subscribers: this.subscribers,
      syncBranch: (...args) => this.workspace.syncBranch(...args),
      viewers: this.viewers,
    });
    this.sessionLaunch = createSessionLaunch({
      ...workerState,
      agentArgs,
      agentCmd,
      agentPath: () => this.agentPath,
      beforeLaunch: () => this.beforeLaunch?.(),
      checkLost: (...args) => this.workspace.checkLost(...args),
      closing: () => this.closing,
      cwd: (...args) => this.cwd(...args),
      denyTask: () => this.denyTask?.(),
      follow: (...args) => this.terminal.follow(...args),
      hook,
      host: this.host,
      newTerm: (...args) => this.terminal.newTerm(...args),
      officeMcpOn: () => this.officeMcpOn?.(),
      scrollback: this.scrollback,
      sessionProvisioner: () => this.sessionProvisioner,
      settings,
      setupScript: this.setupScript,
      shellIntegration: () => this.shellIntegration(),
      sshApiKey: () => this.sshApiKey?.(),
      startFailed: (...args) => this.terminal.startFailed(...args),
      trees: this.trees,
    });
    this.turns = createWorkerTurns({
      ...workerState,
      cwd: (...args) => this.cwd(...args),
      delivery: this.delivery,
      droidSessions,
      events: this.events,
      hooks: this.hooks,
      onManualInput: (info) => this.onManualInput?.(info),
      onObserve: () => this.onObserve?.(),
      syncBranch: (...args) => this.workspace.syncBranch(...args),
    });
    this.sessionSettings = createSessionSettings({ ...workerState, driveSetting: (id, want) => this.setting(id, want), choose: (...args) => this.choose(...args), modelGate: (model) => this.modelGate?.(model) });
    void (this.state.restore(this.workers), this.scrollback.prune(new Set(this.workers.keys())), this.spool.prune(), this.drops.prune(new Set([...this.workers.keys(), OFFICE_SHELL_ID])));
    for (const w of this.workers.values()) this.turns.refreshDroidModel(w);
    this.stopTimers = startWorkerTimers(this.workers, this.terminal, this.workspace.watchFolder, () => this.reconcile());
  }
  start() {
    return this.lifecycle.start();
  }
  fetchBase(checkout = false): Promise<void> | undefined {
    return this.checkout.fetchBase(checkout);
  }
  worktreeStart() {
    return this.trees.startOf(this.checkout.freshBase() ? 'main' : 'checkout');
  }
  branchState() {
    return this.checkout.branchState();
  }
  get baseBranch(): string | undefined {
    return this.trees.baseBranch();
  }
  get selectedBranch(): string | undefined {
    return this.trees.selectedBranch();
  }
  private workspaceHires = 0;
  holdWorkspaceBranch(): (() => void) | undefined {
    if (this.checkout.selectingBranch) return undefined;
    this.workspaceHires++;
    return () => void this.workspaceHires--;
  }
  selectBranch(branch: string | null): Promise<string | undefined> {
    if (this.reservedDesks.size || this.workspaceHires) return Promise.resolve('Wait for the worktree checkout to finish before changing the floor branch');
    return this.checkout.selectBranch(branch);
  }
  fetchStart(lead: string, from?: string): Promise<void> | undefined {
    return this.checkout.fetchStart(lead, from);
  }
  get resolvedAgent(): string | null {
    return this.agentPath;
  }
  setAgentPath(file: string) {
    this.agentPath = file;
  }
  get officeDefault(): AgentChoice | undefined {
    return this.prompts?.agent();
  }
  list(): WorkerInfo[] {
    return [...this.workers.values()].map((w) => w.info);
  }
  get(id: string): WorkerInfo | undefined {
    return this.workers.get(id)?.info;
  }
  targetSize(id: string): { cols: number; rows: number } | undefined {
    const w = this.workers.get(id);
    return !w ? undefined : (w.requestedSize ?? { cols: w.info.cols, rows: w.info.rows });
  }
  buildingIdentity(id: string): WorkerInfo | undefined {
    return this.workers.has(id) ? undefined : this.building?.agents.identity(id);
  }
  buildingAgent(id: string): boolean {
    return !this.workers.has(id) && !!this.building?.agents.known(id);
  }
  releaseLead(id: string) {
    let changed = false;
    for (const w of this.workers.values()) {
      if (w.info.lead !== id) continue;
      void (delete w.info.lead, (changed = true), this.emitUpdate(w));
    }
    if (changed) this.persist();
  }
  agentFolder(id: string): string | undefined {
    const info = this.workers.get(id)?.info;
    return info?.kind === 'agent' && !info.cloud && !info.ssh && !info.remote ? this.cwd(info) : undefined;
  }
  terminalContext(id: string): { cwd: string; pid?: number } | undefined {
    const worker = this.workers.get(id);
    return !worker || worker.info.cloud || worker.info.ssh || worker.info.remote ? undefined : { cwd: this.cwd(worker.info), pid: worker.pty?.pid };
  }
  threadSession(id: string): { sessionId: string; cwd: string; drops?: string; transcript?: string } | undefined {
    const w = this.workers.get(id);
    const info = w?.info;
    if (!w || info?.kind !== 'agent' || info.cloud || info.ssh || !info.sessionId) return undefined;
    return { sessionId: info.sessionId, cwd: this.cwd(info), drops: this.drops.folder(id), ...(w.transcript ? { transcript: w.transcript } : {}) };
  }
  threadLive(id: string): ThreadLiveInputs | undefined {
    const w = this.workers.get(id);
    const info = w?.info;
    if (!w || info?.kind !== 'agent' || info.cloud || info.ssh || info.remote) return undefined;
    return {
      ...(info.sessionId ? { sessionId: info.sessionId } : {}),
      status: info.status,
      ...(info.workingSince ? { workingSince: info.workingSince } : {}),
      ...(info.activity ? { activity: info.activity } : {}),
      ...(info.ask ? { ask: info.ask } : {}),
      ...(w.asking ? { asking: w.asking } : {}),
      ...(w.backgroundAt !== undefined ? { background: true } : {}),
      activeTool: w.activeTool,
      ...(w.term ? { screen: screenRows(w).slice() } : {}),
      ...(w.rewind ? { rewind: w.rewind } : {}),
    };
  }
  threadBusy(id: string): boolean {
    const status = this.workers.get(id)?.info.status;
    return !!status && isBusy(status);
  }
  labelSession(id: string): { sessionId: string; cwd: string; transcript?: string; epoch: number; since?: number } | undefined {
    if (this.closing) return;
    const w = this.workers.get(id);
    const session = this.threadSession(id);
    if (w && session) return { ...session, epoch: w.taskEpoch, since: w.info.taskSince };
  }
  localDeskOccupied(deskId: string): boolean {
    return this.ownDesk(deskId) || !!this.holds?.desk(deskId);
  }
  deskOccupied(deskId: string): boolean {
    return this.localDeskOccupied(deskId) || !!this.holds?.liveDeskElsewhere?.(deskId);
  }
  pickSeat(choose: (taken: (id: string) => boolean) => DeskDef | undefined): DeskDef | undefined {
    return pickUniqueSeat(choose, (id) => this.localDeskOccupied(id), this.holds?.liveDeskElsewhere ? (id) => !!this.holds?.liveDeskElsewhere?.(id) : undefined);
  }
  ownDesk(deskId: string): boolean {
    if (this.seating.reservations.has(deskId)) return true;
    for (const w of this.workers.values()) if (w.info.deskId === deskId) return true;
    return false;
  }
  get reservedDesks(): ReadonlyMap<string, string> {
    return this.seating.reservations;
  }
  spawnTeam(...args: Parameters<typeof this.seating.spawnTeam>) {
    return this.seating.spawnTeam(...args);
  }
  spawnIsolated(...args: Parameters<typeof this.seating.spawnIsolated>) {
    return this.seating.spawnIsolated(...args);
  }
  spawn(
    deskId: string,
    by: string,
    prompt?: string,
    worktree = false,
    kind: Exclude<WorkerKind, 'cloud'> = 'agent',
    model?: string,
    effort?: AgentEffort,
    repos: RepoSource[] = [],
    lead?: string,
    images?: readonly string[],
    from?: string,
    branch?: string,
    ssh?: SshWorker,
    resumeSessionId?: string,
    forkSessionId?: string,
  ): WorkerInfo | string {
    return this.seating.spawn(deskId, by, prompt, worktree, kind, model, effort, { repos, lead, images, from, branch, ssh, resumeSessionId, forkSessionId });
  }
  fork(...args: Parameters<typeof this.forking.fork>): Promise<WorkerInfo | string> {
    return this.forking.fork(...args);
  }
  settleCheckout(): Promise<void> {
    return this.checkout.settleCheckout();
  }
  full(): string | undefined {
    return this.capacity?.full();
  }
  tail(id: string, lines: number): string | undefined {
    const info = this.workers.get(id)?.info;
    if (info?.remote) return `${info.name} is an external worker. No local terminal is available.\nStatus: ${info.status}\n${info.activity ?? ''}`;
    const term = this.workers.get(id)?.term;
    return term ? plainTail(term, lines) : undefined;
  }
  recordPull(id: string, pr: PullRef) {
    return this.pullRequests.recordPull(id, pr);
  }
  setTask(id: string, task: WorkerTask) {
    const w = this.workers.get(id);
    if (!w || this.closing) return;
    w.info.task = {
      name: task.name.trim().slice(0, 60),
      summary: task.summary.trim().slice(0, 140),
      ...(task.generated
        ? {
            generated: true,
            ...(typeof task.textHash === 'string' && /^[a-f0-9]{64}$/.test(task.textHash) ? { textHash: task.textHash } : {}),
            ...(typeof task.updatedAt === 'number' && Number.isFinite(task.updatedAt) && task.updatedAt > 0 ? { updatedAt: task.updatedAt } : {}),
          }
        : {}),
    };
    void (this.emitUpdate(w), this.persist());
  }
  resume(id: string, prompt?: string, images?: readonly string[]): string | undefined {
    return this.lifecycle.resume(id, prompt, images);
  }
  spawnDeskless(id: string, name: string, color: string, by: string, prompt: string | undefined, model?: string, effort?: AgentEffort, images?: readonly string[]): WorkerInfo | string {
    return this.seating.spawnDeskless(id, name, color, by, prompt, model, effort, images);
  }
  halt(id: string): boolean {
    const ok = this.lifecycle.halt(id);
    if (ok) this.onWorkerHalted?.(id);
    return ok;
  }
  forget(id: string): boolean {
    const ok = this.lifecycle.forget(id);
    if (ok) this.onWorkerRemoved?.(id);
    return ok;
  }
  choose(id: string, model: string | undefined, effort: AgentEffort | undefined): string | undefined {
    const w = this.workers.get(id);
    if (!w) return 'No such worker';
    const error = validateWorkerModel('agent', model) ?? validateWorkerEffort('agent', effort);
    return error ? error : ((w.info.model = model), (w.info.effort = effort), (w.info.activeModel = undefined), (w.info.activeEffort = undefined), this.emitUpdate(w), this.persist(), undefined);
  }
  stageImage(name: string, body: Buffer): string | undefined {
    return this.drops.stage(name, body);
  }
  unstage(ids: readonly string[]) {
    this.drops.unstage(ids);
  }
  setSharedImages(shared: SharedDropImages | undefined) {
    this.drops.setShared(shared);
  }
  hasImage(id: string): boolean {
    return this.drops.hasImage(id);
  }
  stagedPicture(id: string): { body: Buffer; ext: string } | undefined {
    return this.drops.stagedPicture(id);
  }
  running(id: string): boolean {
    return !!this.workers.get(id)?.pty;
  }
  authenticate(id: string, token: string): WorkerInfo | undefined {
    const w = this.workers.get(id);
    return (w?.pty || w?.provisioning) && token && safeEq(token, w.hookToken) ? w.info : undefined;
  }
  wakeAll() {
    return this.lifecycle.wakeAll();
  }
  async drop(id: string, name: string, type: string, body: Buffer): Promise<string | undefined> {
    const worker = this.workers.get(id);
    if (!worker) return undefined;
    const target = worker.info.ssh;
    return target ? dropOnSshWorker({ target, workerId: id, agentCmd: this.agentCmd, agentPath: this.agentPath }, name, type, body) : this.drops.save(id, name, type, body);
  }
  dropPicture(id: string, name: string): { body: Buffer; type: string } | undefined {
    return this.workers.has(id) ? this.drops.picture(id, name) : undefined;
  }
  shoot(id: string, superShot = false): string | undefined {
    return this.lifecycle.shoot(id, superShot);
  }
  dismissTeam(id: string, pruneWorktree: boolean, keepBranch: boolean): Promise<{ note?: string; error?: string }> {
    return this.lifecycle.dismissTeam(id, pruneWorktree, keepBranch);
  }
  async kill(id: string, cleanup?: WorktreeCleanup, landed?: string, landedRepos?: Record<string, string | undefined>, shot = false): Promise<{ note?: string; error?: string }> {
    const result = await this.lifecycle.kill(id, cleanup, landed, landedRepos, shot);
    return this.onWorkerRemoved?.(id), result;
  }
  holdsWork(id: string, landed?: string, landedRepos?: Record<string, string | undefined>): Promise<boolean> {
    return this.workspace.holdsWork(id, landed, landedRepos);
  }
  inspectWorktree(id: string): Promise<WorktreeState | undefined> {
    return this.workspace.inspectWorktree(id);
  }
  syncBranches(): Promise<void> {
    return this.workspace.syncBranches();
  }
  rebuild(id: string): Promise<{ rebuilt?: boolean; note?: string; error?: string }> {
    return this.workspace.rebuild(id);
  }
  open(id: string, clientId: string, watch = true): boolean {
    return this.terminal.open(id, clientId, watch);
  }
  attach(id: string, clientId: string, watch = true): TerminalSnapshot | undefined {
    return this.terminal.attach(id, clientId, watch);
  }
  search(needle: string, perWorker: number): { hits: TerminalHit[]; more: boolean } {
    return this.terminal.search(needle, perWorker);
  }
  detach(id: string, clientId: string) {
    return this.terminal.detach(id, clientId);
  }
  detachAll(clientId: string) {
    return this.terminal.detachAll(clientId);
  }
  cancelTurn(id: string): boolean {
    return this.delivery.cancelTurn(id);
  }
  turnScreen(id: string): DroidScreen | undefined {
    return this.delivery.turnScreen(id);
  }
  write(id: string, data: string) {
    return this.turns.write(id, data);
  }
  prompt(id: string, text: string, images?: readonly string[], queue = false, options?: { avoidMenu?: boolean; internal?: boolean }): string | undefined {
    if (this.workers.get(id)?.info.ssh && images?.length) return 'Pictures are not available to SSH workers yet';
    if (this.building && this.buildingIdentity(id)) return images?.length ? 'Building agents take text, not pictures, from a floor' : this.building.agents.tell(id, text, this.building.floor);
    return this.delivery.prompt(id, text, images, queue, options);
  }
  blockingTool(id: string, now = Date.now()): BlockingToolState | undefined {
    const w = this.workers.get(id);
    return w ? detectBlockingTool(w.info.status, w.activeTool, now) : undefined;
  }
  queueState(id: string, now = Date.now()): WorkerQueueState | undefined {
    return this.delivery.queueState(id, now);
  }
  async urgentPrompt(id: string, text: string, images?: readonly string[]): Promise<{ error?: string; interrupted?: boolean }> {
    if (this.workers.get(id)?.info.ssh && images?.length) return { error: 'Pictures are not available to SSH workers yet' };
    return this.building && this.buildingIdentity(id) ? { error: this.prompt(id, text, images, false) } : this.delivery.urgentPrompt(id, text, images);
  }
  rewind(id: string, entryId: string, sessionId: string, target: RewindDriveTarget, restore: RewindRestore): Promise<RewindDriveResult> {
    return rewindSession(
      this.workers.get(id),
      entryId,
      sessionId,
      target,
      restore,
      () => this.sessionSettings.changing(id),
      (info) => this.events.update(info),
    );
  }
  setting(id: string, want: DroidSetting, modelId?: string): Promise<string | undefined> {
    return this.sessionSettings.setting(id, want, modelId);
  }
  async switchModel(id: string, model: { id: string; name: string }, effort?: AgentEffort, internal = false): Promise<{ applied: 'now' | 'next_launch' } | { error: string }> {
    const res = await this.sessionSettings.switchModel(id, model, effort, internal);
    if (!internal && !('error' in res)) {
      const w = this.workers.get(id);
      if (w) this.onManualModelSwitch?.(w.info, model.id, effort);
    }
    return res;
  }
  closeSideChat(id: string): string | undefined {
    return this.sessionSettings.closeSideChat(id);
  }
  async clearQueue(id: string, index?: number) {
    const r = await this.delivery.clearQueue(id, index);
    if (!r.error) this.queueCleared?.(id, index === undefined ? undefined : r.cleared);
    return r;
  }
  promoteQueue(id: string, opts: { index?: number; all?: boolean; urgent?: boolean } = {}) {
    return this.delivery.promoteQueue(id, opts);
  }
  openPr(id: string, by: string): Promise<{ prs: OpenedPr[]; failed: string[] } | string> {
    return this.pullRequests.openPr(id, by);
  }
  resize(id: string, cols: number, rows: number) {
    return this.terminal.resize(id, cols, rows);
  }
  hookReply(workerId: string, token: string, event: string, payload: unknown, version = 0): string | undefined {
    const w = this.workers.get(workerId);
    return !w?.pty || !safeEq(token, w.hookToken) ? undefined : this.hooks.accept(w, event, payload, { version });
  }
  replaySpools() {
    this.spool.replayAll();
  }
  notice(id: string, text: string, images?: readonly string[]): boolean {
    return this.delivery.notice(id, text, images);
  }
  legacyHooks(id: string): boolean {
    const w = this.workers.get(id);
    return !!w?.pty && w.hookAt > 0 && w.hookVersion < HOOK_VERSION;
  }
  /** The worker ended its turn and waits only for a background Execute's result. */
  awaitingBackground(id: string): boolean {
    const w = this.workers.get(id);
    return w?.info.status === 'working' && w.backgroundAt !== undefined;
  }
  tell(id: string, text: string): string | undefined {
    return this.notice(id, text) ? undefined : this.prompt(id, text);
  }
  hold(id: string, text: string): string | undefined {
    return this.delivery.hold(id, text);
  }
  reconcile(now = Date.now()) {
    return this.turns.reconcile(now);
  }
  shutdown(keep = false) {
    if (this.closing) return;
    void ((this.closing = true), (this.stopping = !keep), this.officeShell?.shutdown(keep), this.stopTimers(), this.lifecycle.stopRecoveryTimer());
    void (stopWorkerTerminals(this.workers.values(), keep, this.terminal.saveScrollback), this.persist(true));
    if (keep) this.host.detach();
    else this.host.stop();
  }
  private cwd(info: WorkerInfo): string {
    const rel = workspaceOf(info);
    return rel ? path.join(this.dir, rel) : this.dir;
  }
  private emitUpdate(w: Worker) {
    this.events.update({ ...w.info });
  }
  runtime(id: string): WorkerRuntimeSnapshot | undefined {
    return this.terminal.runtime(id);
  }
  screenLines(id: string): string[] | undefined {
    return this.terminal.screenLines(id);
  }
  screenMenu(id: string) {
    return this.terminal.screenMenu(id);
  }
  fullScreen(id: string): ScreenFrame | undefined {
    return this.terminal.fullScreen(id);
  }
  limitManager(): LimitWorkerManager {
    return {
      listSnapshots: (): LimitManagedWorker[] =>
        [...this.workers.values()].map((w) => ({
          info: w.info,
          hasActiveTool: w.activeTool.size > 0 || !!w.currentTool,
          ...(w.term ? { screenRows: screenRows(w).slice() } : {}),
          ...(w.info.status === 'needs_input' ? { menu: this.screenMenu(w.info.id) } : {}),
          ...(w.limitPauseHitAt !== undefined ? { limitPauseHitAt: w.limitPauseHitAt } : {}),
          ...(w.limitPauseRestoreEffort !== undefined ? { limitPauseRestoreEffort: w.limitPauseRestoreEffort } : {}),
        })),
      canResume: (id) => {
        const w = this.workers.get(id);
        return Boolean(w && !this.asleep?.(w.info));
      },
      cancelTurn: (id) => this.cancelTurn(id),
      prompt: (id, text, images, queue) => this.prompt(id, text, images, queue, { internal: true }),
      resume: (id, prompt) => this.resume(id, prompt),
      switchModel: (id, model, effort) => this.switchModel(id, model, effort, true),
      write: (id, data) => this.write(id, data),
      answerMenu: async (id, menu, choice) => {
        const w = this.workers.get(id);
        const picked = menu.choices.find((c) => c.number === choice);
        if (!w?.pty || !picked) return 'Menu option is unavailable.';
        w.pty.write(menuKeys(menu, picked));
        return undefined;
      },
      setLimitPause: (id, pause, activity, meta) => {
        const w = this.workers.get(id);
        if (!w) return;
        const nextPause = pause ? { ...pause } : undefined;
        const nextActivity = activity ?? w.info.activity;
        const nextHitAt = nextPause ? (meta?.hitAt ?? w.limitPauseHitAt) : undefined;
        const nextRestoreEffort = nextPause ? (meta?.restoreEffort ?? w.limitPauseRestoreEffort) : undefined;
        const pauseChanged = !isDeepStrictEqual(w.info.limitPause, nextPause) || w.limitPauseHitAt !== nextHitAt || w.limitPauseRestoreEffort !== nextRestoreEffort;
        if (!pauseChanged && w.info.activity === nextActivity) return;
        if (nextPause) {
          w.info.limitPause = nextPause;
          w.limitPauseHitAt = nextHitAt;
          w.limitPauseRestoreEffort = nextRestoreEffort;
        } else {
          delete w.info.limitPause;
          delete w.limitPauseHitAt;
          delete w.limitPauseRestoreEffort;
        }
        if (activity !== undefined) w.info.activity = activity;
        this.emitUpdate(w);
        if (pauseChanged) this.persist();
      },
    };
  }
  fullScreens() {
    return this.terminal.fullScreens();
  }
  private makeWorkspace(...args: Parameters<typeof this.workspace.makeWorkspace>) {
    return this.workspace.makeWorkspace(...args);
  }
  private persist(onShutdown = false) {
    this.state.save(this.workers.values(), { closing: this.closing, stopping: this.stopping, onShutdown });
  }
}
