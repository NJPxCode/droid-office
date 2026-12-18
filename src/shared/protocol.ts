import type { Menu } from './asks.js';
import type { Look } from './avatar.js';
import type { BenchmarksState } from './benchmarks.js';
import type { Decoration, DecorPlacement } from './decor.js';
import type { FactoryFeatureId, FactoryState } from './factory.js';
import type { CloudHire, CloudWorker, SshWorker } from './factory-cloud.js';
import type { ChatMessage, ChatOwnerProfile, ChatPerson } from './floor-chat.js';
import type { Forge } from './floors.js';
import type { GeminiConnectionState } from './gemini-decisions.js';
import type { GuestSession } from './guest-links.js';
import type { JiraBoardState, JiraFloorState } from './jira.js';
import type { JukeboxState } from './jukebox.js';
import type { LimitAutoContinueSettings, LimitAutoContinueState, WorkerLimitPause } from './limit-auto-continue.js';
import type { MissionControlState, OrchestratorSettings } from './mission-control.js';
import type { PipelineDetail, PipelinesState } from './pipelines.js';
import type { PromptId } from './prompts.js';
import type { SetupState } from './setup.js';
import type { SubscriptionProviderKey, SubscriptionsState } from './subscriptions.js';
import type { TerminalSnapshot } from './terminal-snapshot.js';
import type { ThreadDeltaPayload } from './thread-delta.js';
import type { ThreadLive } from './thread-live.js';
import type { ThreadPresentation } from './thread-presentation.js';
import type { Visit } from './visits.js';
import type { VoiceTokens } from './voice-cost.js';
import type { VoiceSettingsState, VoiceThinkingLevel, VoiceToolName } from './voice-settings.js';
import type { OpEnvelope, WhiteboardUpdate } from './whiteboard.js';
import type { PingHow } from './whiteboard-ping.js';
import type { WorkerLabelSettings, WorkerLabelState } from './worker-labels.js';
import type { ThreadEntry } from './worker-thread.js';
import type { SetupChange, WorktreeSetupState } from './worktree-setup.js';
export type WorkerStatus = 'starting' | 'idle' | 'working' | 'needs_input' | 'done' | 'exited' | 'offline';
export type WorkerKind = 'agent' | 'shell' | 'cloud';
export type WorkerAction = 'read' | 'edit' | 'test' | 'web' | 'failing';
export type AgentEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const AGENT_EFFORTS: readonly AgentEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const isAgentEffort = (value: unknown): value is AgentEffort => value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max';
export type AgentChoice = { model?: string; effort?: AgentEffort };
export type PromptsState = { custom: Partial<Record<PromptId, { text: string; by: string; at: number }>>; agent?: AgentChoice & { by: string; at: number } };
export type WorkerTask = { name: string; summary: string; generated?: boolean; textHash?: string; updatedAt?: number };
export type TodoProgress = { done: number; total: number; current?: string };
export type AskedQuestion = { question: string; topic?: string; options: string[]; multiSelect: boolean };
export type WorkerAsk = { kind: 'question'; questions: AskedQuestion[]; sub?: true } | { kind: 'permission'; tool: string; command?: string; file?: string; risk?: string; summary?: string; sub?: true };
export type TeamEmblem = 'chevron' | 'star' | 'diamond' | 'bolt' | 'ring' | 'cross' | 'hex' | 'triangle';
export type TeamBadge = { id: string; role: 'lead' | 'member'; accent: string; emblem: TeamEmblem; leadName: string };
export type LostBranch = 'here' | 'origin' | 'gone';
export type WorkerRepo = { floor: string; name: string; repo?: string; dir: string; path: string; branch: string; base: string; from?: string; pr?: { number: number; url: string } };
export type WorktreeCleanup = 'keep' | 'worktree' | 'all';
export type WorktreeState = { exists: boolean; dirty: number; ahead: number; unpushed: number; error?: string; repos?: { name: string; state: WorktreeState }[] };
export type CarriedIssue = { issue: number; title: string };
export type WorkerInfo = {
  id: string;
  kind: WorkerKind;
  remote?: boolean;
  model?: string;
  effort?: AgentEffort;
  activeModel?: string;
  activeEffort?: AgentEffort;
  deskId: string;
  name: string;
  color: string;
  status: WorkerStatus;
  acked: boolean;
  waitingSince?: number;
  createdBy: string;
  createdAt: number;
  prompt?: string;
  worktree?: { path: string; branch: string; base: string; from?: string; made?: string };
  lost?: { branch: LostBranch };
  repos?: WorkerRepo[];
  pr?: { number: number; url: string };
  prOpening?: boolean;
  title?: string;
  sessionId?: string;
  forkedFrom?: { workerId: string; name: string; sessionId: string };
  exitCode?: number;
  cols: number;
  rows: number;
  open: boolean;
  activity?: string;
  ask?: WorkerAsk;
  action?: WorkerAction;
  todos?: TodoProgress;
  task?: WorkerTask;
  taskSince?: number;
  lastInputAt?: number;
  lead?: string;
  team?: TeamBadge;
  workedMs?: number;
  workingSince?: number;
  limitPause?: WorkerLimitPause;
  cloud?: CloudWorker;
  ssh?: SshWorker;
};
export type Run = [text: string, fg: number, bg: number, flags: number, columns?: number, stride?: number];
export const RGB_FLAG = 0x1000000;
export const FLAG_BOLD = 1;
export const FLAG_INVERSE = 2;
export const FLAG_DIM = 4;
export const FLAG_ITALIC = 8;
export const FLAG_STRIKE = 16;
export const FLAG_UNDERLINE = 32;
export const FLAG_INVISIBLE = 64;
export const FLAG_OVERLINE = 128;
export const DECORATIONS = FLAG_UNDERLINE | FLAG_STRIKE | FLAG_OVERLINE;
export const paintsBlankCell = (bg: number, flags: number) => !!(flags & (FLAG_INVERSE | DECORATIONS) || (flags & FLAG_INVISIBLE && bg !== -1));
export type ScreenImage = { format: 24 | 32 | 100; compression?: 'z'; width: number; height: number; cols?: number; rows?: number; data: string };
export type ScreenPlacement = { id: number; x: number; y: number; cols: number; rows: number; srcCol: number; srcRow: number; totalCols: number; totalRows: number };
export const screenHistoryRows = (cols: number, rows: number): number => Math.max(0, Math.min(rows, Math.ceil(cols / 3) - rows));
export type GhLabel = { name: string; color: string; description?: string };
export type GhIssue = { number: number; title: string; state: string; url: string; author: string; labels: GhLabel[]; assignees: string[]; createdAt: string; updatedAt: string; body: string; comments: number };
export type GhPull = {
  number: number;
  title: string;
  state: string;
  isDraft: boolean;
  url: string;
  author: string;
  labels: GhLabel[];
  reviewDecision: string;
  headRefName: string;
  headRefOid?: string;
  baseRefName: string;
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  checks: 'pass' | 'fail' | 'pending' | 'none';
  body: string;
  closes: number[];
};
export type MachineState = {
  cpu: number;
  cores: number;
  memUsed: number;
  memTotal: number;
  history: [number, number][];
  pressure?: string;
  workers: number;
  limit?: number;
  ceiling?: number;
  set?: { limit: number; by: string; at: number };
};
export type GhState<T> = { items: T[]; error?: string; fetchedAt: number; loading: boolean };
export type GhMergeMethod = 'squash' | 'merge' | 'rebase';
export type GhCloseReason = 'completed' | 'not planned';
export type GhRepoInfo = { nameWithOwner: string; methods: GhMergeMethod[] };
export type GhComment = { id: string; author: string; body: string; createdAt: string; url?: string; state?: string };
export type GhReviewComment = { id: number; replyTo?: number; author: string; body: string; createdAt: string; url: string; path: string; line: number | null; side: 'LEFT' | 'RIGHT' };
export type GhCheck = { name: string; workflow?: string; state: 'pass' | 'fail' | 'pending' | 'skip'; result?: string; durationMs?: number; url?: string };
export type GhPullDetail = {
  number: number;
  body: string;
  state: string;
  isDraft: boolean;
  reviewDecision: string;
  headRefName: string;
  baseRefName: string;
  mergeable: string;
  mergeStateStatus: string;
  blocked?: string;
  commits: number;
  comments: GhComment[];
  reviews: GhComment[];
  reviewComments: GhReviewComment[];
  checks: GhCheck[];
  repo: GhRepoInfo;
  viewer: string;
};
export type GhIssueDetail = { number: number; state: string; body: string; comments: GhComment[]; viewer: string };
export const AUTO_DESK = 'auto';
export const GH_COMMENT_MAX = 65536;
export const GH_LABEL_MAX = 255;
export type ProjectInfo = { name: string; dir: string; branch?: string; remote?: string; forge: Forge; agentCmd: string };
export type FloorInfo = {
  id: string;
  name: string;
  repo?: string;
  dir: string;
  branch?: string;
  baseBranch?: string;
  selectedBranch?: string;
  palette: number;
  local?: boolean;
  home?: boolean;
  plain?: boolean;
  addedBy: string;
  addedAt: number;
  workers: number;
  busy: number;
  waiting: number;
  lastVisitedAt?: number;
  lastWorkerAt?: number;
  hires?: number;
};
export type ProjectsDirState = { dir: string; custom: boolean; by?: string; at?: number };
export type RepoChoice = { name: string; dir: string; repo?: string; forge?: Forge; activeAt?: string };
export type FolderChoice = { name: string; dir: string; git: boolean };
export type FloorView = {
  floor: string | null;
  project: ProjectInfo | null;
  workers: WorkerInfo[];
  issues: GhState<GhIssue>;
  pulls: GhState<GhPull>;
  pipelines: PipelinesState;
  decor: Decoration[];
  jira: JiraFloorState;
  jiraBoard: JiraBoardState | null;
};
export type FloorRoster = { floor: string; workers: WorkerInfo[]; pulls: GhPull[] };
export type ChangeStatus = 'M' | 'A' | 'D' | 'R' | 'T' | '?';
export type ChangedFile = { path: string; from?: string; status: ChangeStatus; additions: number; deletions: number; binary: boolean; uncommitted: boolean; sig: string };
const CHANGED_IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml' };
export function changedImageType(filePath: string): string | undefined {
  const name = filePath.slice(filePath.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return undefined;
  const ext = name.slice(dot + 1).toLowerCase();
  return Object.hasOwn(CHANGED_IMAGE_TYPES, ext) ? CHANGED_IMAGE_TYPES[ext] : undefined;
}
export type ChangesState = {
  workerId: string;
  repo?: string;
  dir: string;
  branch?: string;
  base: string;
  ahead: number;
  subject?: string;
  files: ChangedFile[];
  more: number;
  prBase?: string;
  pr?: { number: number; url: string };
  busy?: string;
  error?: string;
  at: number;
};
export type VersionInfo = { sha: string; subject: string; date: string };
export type UpgradeState = {
  available: boolean;
  current?: VersionInfo;
  latest?: VersionInfo;
  changes?: { sha: string; subject: string }[];
  behind?: number;
  checking?: boolean;
  checkedAt?: number;
  phase: 'idle' | 'building' | 'restarting' | 'failed';
  by?: string;
  error?: string;
};
export type Weather = 'clear' | 'cloudy' | 'rain' | 'storm' | 'snow' | 'fog';
export const WEATHERS: readonly Weather[] = ['clear', 'cloudy', 'rain', 'storm', 'snow', 'fog'];
export type SkyState = { lat: number; lon: number; utcOffset: number; weather: Weather; intensity: number; city?: string; temp?: number };
type ToggleState = { on: boolean; by?: string; at?: number };
export type LeaveOnMergeState = ToggleState;
export type FreshMainState = ToggleState;
export type ShellIntegrationState = ToggleState;
export type SubagentModel = { id: string; note?: string };
export type SubagentSettings = {
  officeMcp: boolean;
  on: boolean;
  agent?: AgentChoice;
  models?: SubagentModel[];
  worktree: boolean;
  maxPerLead: number;
  wakeLead: boolean;
  visits: boolean;
  denyTask: boolean;
  appCardBuilds: boolean;
  presentCards: boolean;
};
export const SUBAGENT_DEFAULTS: SubagentSettings = { officeMcp: true, on: true, worktree: true, maxPerLead: 4, wakeLead: true, visits: true, denyTask: true, appCardBuilds: true, presentCards: true };
export const SUBAGENT_MAX_PER_LEAD = 8;
export const MAX_REPOS = 8;
export const SUBAGENT_MODELS_MAX = 100;
export const SUBAGENT_MODEL_NOTE_MAX = 200;
export type SubagentsState = SubagentSettings & { by?: string; at?: number };
export type BundledSkillStatus = 'installed' | 'disabled' | 'overridden' | 'error';
export type BundledSkillEntry = { name: string; description: string; userInvocable: boolean; enabled: boolean; status: BundledSkillStatus; overriddenBy?: string; error?: string };
export type BundledSkillsState = { on: boolean; disabled: string[]; reviewModel?: string; skills: BundledSkillEntry[]; by?: string; at?: number };
export type WhiteboardRendererStatus = { available: boolean; reason?: string; installing?: { percent?: number; message: string } };
export type WhiteboardRenderInfo = { rev?: number; at?: number; current: boolean; error?: string };
export type TerminalHit = { workerId: string; text: string; row: number; rows: number };
export type SearchResults = { q: string; terminals: TerminalHit[]; more: boolean };
export type GongWhy = 'hit' | 'merged';
export const PRESENT_PLACEMENTS = ['opened', 'already_visible', 'notice', 'deferred', 'unknown'] as const;
export type PresentPlacement = (typeof PRESENT_PLACEMENTS)[number];
export type TelemetryState = { on: boolean; path: string; bytes: number; oldest?: string; locked?: boolean; error?: string };
export type TelemetryClientEvent = { type: 'ui.click' | 'ui.key' | 'ui.view' | 'ui.error' | 'perf.sample'; aid?: string; worker?: string; d: Record<string, unknown> };
export type ClientMsg = ClientMessage & { requestId?: string; requestFloor?: string; aid?: string };
type ClientMessage =
  | { t: 'telemetry.batch'; events: TelemetryClientEvent[] }
  | { t: 'telemetry.set'; on: boolean }
  | { t: 'telemetry.open' }
  | { t: 'telemetry.delete' }
  | { t: 'profile'; name: string; color: string; look: Look }
  | { t: 'chat.send'; floor: string; text: string; attachment?: string }
  | { t: 'chat.typing'; floor: string; typing: boolean }
  | {
      t: 'worker.spawn';
      deskId: string;
      setupRevision?: string;
      prompt?: string;
      worktree?: boolean;
      kind?: WorkerKind;
      model?: string;
      effort?: AgentEffort;
      issue?: number;
      repos?: string[];
      images?: string[];
      cloud?: CloudHire;
      ssh?: CloudHire;
      resumeSessionId?: string;
      forkSessionId?: string;
    }
  | { t: 'worker.resume'; workerId: string }
  | { t: 'worker.interrupt'; workerId: string }
  | { t: 'worker.fork'; workerId: string; prompt?: string }
  | { t: 'worker.kill'; workerId: string; cleanup?: WorktreeCleanup; deleteSession?: boolean }
  | { t: 'worker.shoot'; workerId: string; superShot?: boolean }
  | { t: 'worker.worktree'; workerId: string }
  | { t: 'worker.rebuild'; workerId: string; all?: boolean }
  | { t: 'worker.attach'; workerId: string; stream?: boolean }
  | { t: 'worker.detach'; workerId: string }
  | { t: 'worker.prompt'; workerId: string; prompt: string; issue?: number; images?: string[]; queue?: boolean; urgent?: boolean }
  | { t: 'worker.answer'; workerId: string; menu: Menu; choice?: number; choices?: number[]; text?: string }
  | { t: 'worker.pr'; workerId: string }
  | { t: 'term.input'; workerId: string; data: string }
  | { t: 'thread.read'; workerId: string; request: string; before?: number; child?: string; have?: string }
  | { t: 'thread.watch'; workerId: string; on: boolean; child?: string; have?: string }
  | { t: 'worker.queue'; workerId: string; action: 'promote' | 'delete' | 'clear'; index?: number; group?: 'steering' | 'queued'; text?: string }
  | { t: 'worker.rewind'; workerId: string; entryId: string; restore?: 'files' | 'conversation' | 'choose'; files?: string[] }
  | { t: 'worker.setting'; workerId: string; setting: 'effort' | 'model'; value: string; effort?: string }
  | { t: 'worker.side'; workerId: string; close: true }
  | { t: 'term.resize'; workerId: string; cols: number; rows: number }
  | { t: 'shell.attach' }
  | { t: 'shell.detach' }
  | { t: 'shell.input'; data: string }
  | { t: 'shell.resize'; cols: number; rows: number }
  | { t: 'gh.refresh' }
  | { t: 'gh.merge'; number: number; method: GhMergeMethod; deleteBranch: boolean; auto?: boolean }
  | { t: 'gh.comment'; kind: 'issue' | 'pull'; number: number; body: string }
  | { t: 'gong' }
  | { t: 'gh.close'; kind: 'issue' | 'pull'; number: number; comment?: string; reason?: GhCloseReason; deleteBranch?: boolean }
  | { t: 'gh.labels'; kind: 'issue' | 'pull'; number: number; add: string[]; remove: string[] }
  | { t: 'pipelines.refresh' }
  | { t: 'pipelines.detail'; id: number }
  | { t: 'pipelines.rerun'; id: number; failed: boolean }
  | { t: 'pipelines.cancel'; id: number }
  | { t: 'pipelines.run'; workflow: string; ref: string; inputs?: Record<string, string> }
  | { t: 'machine.limit'; limit: number | null }
  | { t: 'jira.connect'; site: string; email: string; token: string }
  | { t: 'jira.disconnect' }
  | { t: 'jira.epic'; key: string }
  | { t: 'jira.refresh' }
  | { t: 'factory.connect'; key: string }
  | { t: 'factory.disconnect' }
  | { t: 'factory.refresh'; feature?: FactoryFeatureId }
  | { t: 'factory.watch'; feature: FactoryFeatureId; on: boolean }
  | { t: 'gemini.connect'; key: string }
  | { t: 'gemini.disconnect' }
  | { t: 'gemini.check' }
  | { t: 'gemini.wakeFilter'; on: boolean }
  | { t: 'benchmarks.connect'; key: string }
  | { t: 'benchmarks.disconnect' }
  | { t: 'benchmarks.refresh' }
  | { t: 'setup.check' }
  | { t: 'setup.droid.install' }
  | { t: 'setup.droid.signIn' }
  | { t: 'setup.droid.signInCancel' }
  | { t: 'setup.onboarded'; done: boolean }
  | { t: 'subscriptions.proxy'; action: 'install' | 'start' | 'open' }
  | { t: 'subscriptions.connect'; provider: SubscriptionProviderKey }
  | { t: 'subscriptions.connectCancel'; provider: SubscriptionProviderKey }
  | { t: 'subscriptions.disconnect'; provider: SubscriptionProviderKey; account: string }
  | { t: 'subscriptions.provider'; provider: SubscriptionProviderKey; enabled: boolean }
  | { t: 'subscriptions.models' }
  | { t: 'subscriptions.refresh' }
  | { t: 'changes.watch'; workerId: string; repo?: string }
  | { t: 'changes.unwatch'; workerId: string; repo?: string }
  | { t: 'changes.diff'; workerId: string; path: string; repo?: string }
  | { t: 'changes.commit'; workerId: string; message: string; repo?: string }
  | { t: 'changes.discard'; workerId: string; path?: string; repo?: string }
  | { t: 'changes.pr'; workerId: string; title: string; body: string; repo?: string }
  | { t: 'upgrade.check' }
  | { t: 'upgrade.start' }
  | { t: 'decor.add'; decor: DecorPlacement }
  | { t: 'decor.update'; id: string; decor: Partial<DecorPlacement> }
  | { t: 'decor.remove'; id: string }
  | { t: 'jukebox.play'; track?: string; url?: string }
  | { t: 'jukebox.skip' }
  | { t: 'jukebox.stop' }
  | { t: 'floor.go'; floor: string; at?: { x: number; y: number; z: number; rotY: number } }
  | { t: 'floor.reorder'; floor: string; before: string | null }
  | { t: 'floor.branches'; floor: string; request: string }
  | { t: 'floor.branch'; floor: string; request: string; branch: string | null }
  | { t: 'floor.repos'; refresh?: boolean }
  | { t: 'floor.folders'; dir?: string; request?: string }
  | { t: 'floor.add'; dir: string }
  | { t: 'floor.remove'; floor: string; addedAt: number }
  | { t: 'leaveOnMerge.set'; on: boolean }
  | { t: 'freshMain.set'; on: boolean }
  | { t: 'limitAutoContinue.set'; settings: LimitAutoContinueSettings }
  | { t: 'shellIntegration.set'; on: boolean }
  | { t: 'subagents.set'; settings: SubagentSettings }
  | { t: 'bundledSkills.set'; on?: boolean; disabled?: string[]; reviewModel?: string | null }
  | { t: 'models.hide'; id: string | null; hidden: boolean }
  | { t: 'models.hideNative'; hidden: boolean }
  | { t: 'workerLabels.set'; settings: WorkerLabelSettings }
  | { t: 'workerLabels.test'; settings: WorkerLabelSettings }
  | { t: 'floor.projectsDir'; dir: string }
  | { t: 'prompts.set'; id: PromptId; text: string | null }
  | { t: 'prompts.agent'; choice: AgentChoice | null }
  | { t: 'worktreeSetup.get' }
  | { t: 'worktreeSetup.set'; setup: SetupChange; revision: string }
  | { t: 'whiteboard.apply'; floor: string; envelope: OpEnvelope }
  | { t: 'whiteboard.sync'; floor: string }
  | { t: 'whiteboard.ping'; worker: string; card?: { floor: string; id: string } }
  | { t: 'whiteboard.receipt'; receipt: string; placement: PresentPlacement }
  | { t: 'automation.result'; id: string; ok: boolean; value?: unknown; error?: string }
  | { t: 'orchestrator.prompt'; prompt: string; images?: string[]; queue?: boolean; voice?: boolean; typed?: boolean; voiceContext?: string }
  | { t: 'orchestrator.interrupt' }
  /** A voice call messaging or stopping a team worker: the office refuses a worker with an open menu instead of pasting into it, and resumes one that is asleep. */
  | { t: 'voice.prompt'; workerId: string; prompt: string }
  | { t: 'voice.stop'; workerId: string }
  | { t: 'orchestrator.voice'; on: boolean }
  /** `elapsed`: ms since the call started, as of sending. `duration`: a hung-up call's length in ms. */
  | { t: 'voice.usage'; call: string; elapsed: number; turns: number; tokens: VoiceTokens; duration?: number /** The Live model the call's session runs on. */; model?: string }
  | { t: 'voice.settings'; model?: string; tools?: Partial<Record<VoiceToolName, boolean>>; thinkingLevel?: VoiceThinkingLevel }
  | { t: 'orchestrator.reset' }
  | { t: 'orchestrator.set'; settings: OrchestratorSettings }
  | { t: 'ping'; at: number };
export type Arrival = { floor: string | null; at?: { x: number; y: number; z: number; rotY: number }; via: 'saved' | 'requested' | 'elevator' | 'roof' | 'lobby'; removed?: boolean };
export type ServerMsg =
  | { t: 'telemetry'; state: TelemetryState }
  | { t: 'chat.snapshot'; floor: string; you: ChatPerson; messages: ChatMessage[] }
  | { t: 'chat.owner'; floor: string; profile: ChatOwnerProfile }
  | { t: 'chat.message'; floor: string; message: ChatMessage }
  | { t: 'chat.presence'; floor: string; members: (ChatPerson & { typing: boolean })[] }
  | {
      t: 'thread.snapshot';
      workerId: string;
      request: string;
      before?: number;
      push?: boolean;
      sessionId?: string;
      child?: string;
      entries: ThreadEntry[];
      hasMore: boolean;
      presentation?: ThreadPresentation;
      error?: string;
      rev?: string;
      unchanged?: boolean;
    }
  | ({ t: 'thread.delta'; workerId: string; request: string; before?: number; push?: boolean; child?: string } & ThreadDeltaPayload)
  | { t: 'thread.live'; workerId: string; sessionId?: string; live: ThreadLive }
  | { t: 'worker.rewound'; workerId: string; entryId: string; ok: boolean; sessionId?: string; text?: string; error?: string; note?: string }
  | { t: 'action.result'; requestId: string; ok: boolean; error?: string; workerId?: string; note?: string }
  | ({
      t: 'welcome';
      connection: string;
      localOwner: boolean;
      arrival: Arrival;
      floors: FloorInfo[];
      projectsDir: ProjectsDirState;
      version: string;
      upgrade: UpgradeState;
      machine: MachineState;
      sky: SkyState;
      jukebox: JukeboxState;
      leaveOnMerge: LeaveOnMergeState;
      freshMain: FreshMainState;
      limitAutoContinue?: LimitAutoContinueState;
      shellIntegration: ShellIntegrationState;
      subagents: SubagentsState;
      bundledSkills?: BundledSkillsState;
      hiddenModels?: string[];
      hideNativeModels?: boolean;
      workerLabels?: WorkerLabelState;
      workerAnswerMultiSelect?: boolean;
      threadActions?: boolean;
      prompts: PromptsState;
      factory: FactoryState;
      gemini?: GeminiConnectionState;
      voice?: VoiceSettingsState;
      benchmarks?: BenchmarksState;
      setup: SetupState;
      subscriptions: SubscriptionsState;
      missionControl?: MissionControlState;
      building?: FloorRoster[];
      guest?: GuestSession;
    } & FloorView)
  | ({ t: 'floor.enter'; arrival: Arrival } & FloorView)
  | { t: 'floors'; floors: FloorInfo[] }
  | { t: 'missionControl'; state: MissionControlState }
  | { t: 'guestLinks.changed'; audit?: boolean }
  | { t: 'building.worker'; floor: string; worker: WorkerInfo }
  | { t: 'building.remove'; floor: string; workerId: string }
  | { t: 'building.pulls'; floor: string; pulls: GhPull[] }
  | { t: 'floor.branches'; floor: string; request: string; branches: string[]; defaultBranch?: string; selectedBranch?: string; error?: string }
  | { t: 'floor.repos'; repos: RepoChoice[]; error?: string }
  | { t: 'floor.folders'; request?: string; dir: string; shown: string; git: boolean; blocked?: string; parent?: string; folders: FolderChoice[]; more?: boolean; error?: string }
  | { t: 'floor.added'; dir: string; floor?: string; error?: string }
  | { t: 'projectsDir'; state: ProjectsDirState }
  | { t: 'worker.update'; worker: WorkerInfo }
  | { t: 'worker.remove'; workerId: string; shot?: boolean }
  | { t: 'worker.open'; workerId: string }
  | { t: 'worker.worktree'; workerId: string; state: WorktreeState }
  | { t: 'screen'; workerId: string; cols: number; rows: number; lines: Record<number, Run[]>; full: boolean; cursor: [number, number]; above?: Run[][]; placements?: ScreenPlacement[]; images?: Record<number, ScreenImage> }
  | ({ t: 'term.snapshot'; workerId: string } & TerminalSnapshot)
  | { t: 'term.data'; workerId: string; data: string }
  | { t: 'term.geometry'; workerId: string; cols: number; rows: number }
  | { t: 'gh.issues'; state: GhState<GhIssue> }
  | { t: 'gh.pulls'; state: GhState<GhPull> }
  | { t: 'gh.merged'; number: number; error?: string }
  | { t: 'gh.commented'; kind: 'issue' | 'pull'; number: number; comment?: GhComment; error?: string }
  | { t: 'gong'; why: GongWhy; by?: string; pr?: number }
  | { t: 'gh.closed'; kind: 'issue' | 'pull'; number: number; error?: string }
  | { t: 'gh.labeled'; kind: 'issue' | 'pull'; number: number; labels?: GhLabel[]; error?: string }
  | { t: 'toast'; text: string; level: 'info' | 'warn' | 'error'; workerId?: string }
  | { t: 'upgrade'; state: UpgradeState }
  | { t: 'decor'; items: Decoration[] }
  | { t: 'jukebox'; state: JukeboxState }
  | { t: 'pipelines'; state: PipelinesState }
  | { t: 'pipelines.detail'; id: number; detail?: PipelineDetail; error?: string }
  | { t: 'pipelines.done'; action: 'run' | 'rerun' | 'cancel'; id?: number; error?: string }
  | { t: 'jira'; state: JiraFloorState }
  | { t: 'jira.board'; state: JiraBoardState | null }
  | { t: 'jira.setup'; step: 'connect' | 'epic'; ok?: boolean; error?: string }
  | { t: 'factory'; state: FactoryState }
  | { t: 'factory.setup'; ok: boolean; error?: string }
  | { t: 'gemini'; state: GeminiConnectionState }
  | { t: 'gemini.setup'; ok: boolean; error?: string; latencyMs?: number }
  | { t: 'voice.settings'; state: VoiceSettingsState }
  | { t: 'benchmarks'; state: BenchmarksState }
  | { t: 'benchmarks.setup'; ok: boolean; error?: string }
  | { t: 'setup'; state: SetupState }
  | { t: 'subscriptions'; state: SubscriptionsState }
  | { t: 'machine'; state: MachineState }
  | { t: 'sky'; state: SkyState }
  | { t: 'leaveOnMerge'; state: LeaveOnMergeState }
  | { t: 'freshMain'; state: FreshMainState }
  | { t: 'limitAutoContinue'; state: LimitAutoContinueState }
  | { t: 'shellIntegration'; state: ShellIntegrationState }
  | { t: 'subagents'; state: SubagentsState }
  | { t: 'bundledSkills'; state: BundledSkillsState }
  | { t: 'models.hidden'; ids: string[]; hideNative?: boolean }
  | { t: 'workerLabels'; state: WorkerLabelState }
  | { t: 'visits'; visits: Visit[] }
  | { t: 'visit_say'; visit: string; worker: string; text: string }
  | { t: 'whiteboard'; floor: string; update: WhiteboardUpdate; origin?: { epoch: string; seq: number }; caps?: Record<string, string>; renderer?: WhiteboardRendererStatus }
  | { t: 'whiteboard.rendered'; floor: string; card: string; info: WhiteboardRenderInfo }
  | { t: 'whiteboard.renderer'; status: WhiteboardRendererStatus }
  | { t: 'whiteboard.pinged'; worker: string; ok: boolean; how?: PingHow; error?: string }
  | { t: 'whiteboard.present'; floor: string; card: string; by: { id: string; name: string; color: string }; receipt?: string }
  | { t: 'prompts'; state: PromptsState }
  | { t: 'worktreeSetup'; state: WorktreeSetupState }
  | { t: 'changes'; state: ChangesState }
  | { t: 'changes.diff'; workerId: string; repo?: string; path: string; diff: string; truncated: boolean; error?: string }
  | { t: 'automation.run'; id: string; cmd: string; args: unknown[] }
  | { t: 'pong'; at: number; now: number };
