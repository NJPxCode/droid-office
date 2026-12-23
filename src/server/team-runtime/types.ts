import type { BenchmarkModel } from '../../shared/benchmarks.js';
import type { FactoryState } from '../../shared/factory.js';
import type { WakeTraffic } from '../../shared/gemini-decisions.js';
import type { GuestNamed } from '../../shared/guest-policy.js';
import type { DeskDef } from '../../shared/layout.js';
import type { PipelinesState } from '../../shared/pipelines.js';
import type { AgentChoice, AgentEffort, GhPull, SubagentSettings, WorkerInfo, WorkerStatus, WorkerTask } from '../../shared/protocol.js';
import type { ModelAvailability, ModelUsage, SubscriptionProviderKey } from '../../shared/subscriptions.js';
import type { DroidModelCatalogue } from '../droid-models.js';
import type { FloorTreeContext } from '../floor-watch.js';
import type { PullHost, PullRef } from '../forge.js';
import type { StoredImageMeta } from '../office-images.js';
import type { PromptSource } from '../prompts.js';
import type { WakeGate, WakeLeadView, WakeTeammate } from '../wake-filter.js';
import type { BlockingToolState, WorkerQueueState } from '../worker-queue.js';
import type { FactoryModelUsage, ProviderQuotaSummary, WorkerInspection, WorkerModelCooldown, WorkerPlanStatus, WorkerPullStatus, WorkerRunStatus, WorkerRuntimeSnapshot, WorkerTaskLabel } from '../worker-status.js';
export type TeamWorkers = {
  list(): WorkerInfo[];
  get(id: string): WorkerInfo | undefined;
  buildingAgent?(id: string): boolean;
  deskOccupied(deskId: string): boolean;
  pickSeat?(choose: (taken: (id: string) => boolean) => DeskDef | undefined): DeskDef | undefined;
  readonly officeDefault: AgentChoice | undefined;
  hire(
    deskId: string,
    by: string,
    prompt: string,
    worktree: boolean,
    choice: Partial<AgentChoice>,
    lead: string,
    options: { from?: string; branch?: string; images?: string[]; task?: WorkerTask; check(): string | undefined },
  ): WorkerInfo | string | Promise<WorkerInfo | string>;
  prompt(id: string, text: string, queue?: boolean, images?: readonly string[]): string | undefined;
  urgentPrompt?(id: string, text: string, images?: readonly string[]): Promise<{ error?: string; interrupted?: boolean }>;
  cancelTurn?(id: string): boolean;
  notice?(id: string, text: string, images?: readonly string[]): boolean;
  hasImage?(id: string): boolean;
  queueState?(id: string, now?: number): WorkerQueueState | undefined;
  blockingTool?(id: string, now?: number): BlockingToolState | undefined;
  resume(id: string, prompt?: string, images?: readonly string[]): string | undefined;
  switchModel?(id: string, model: { id: string; name: string }, effort?: AgentEffort): Promise<{ applied: 'now' | 'next_launch' } | { error: string }>;
  kill(id: string): Promise<{ note?: string; error?: string }>;
  dismiss?(id: string, pruneWorktree: boolean, keepBranch: boolean): Promise<{ note?: string; error?: string }>;
  tail(id: string, lines: number): string | undefined;
  runtime?(id: string): WorkerRuntimeSnapshot | undefined;
  awaitingBackground?(id: string): boolean;
  fetchStart?(lead: string, from?: string): Promise<void> | undefined;
};
export type TeamOptions = {
  dataDir: string;
  dir: string;
  floorId?: string;
  floorName?: string;
  git: boolean;
  pulls?: Pick<PullHost, 'createPull'>;
  pullItems?: () => readonly GhPull[];
  pipelineState?: () => PipelinesState | undefined;
  labelsOn?: () => boolean;
  baseBranch?(): string | undefined;
  checkoutBranch?(): string | undefined;
  onPull?(worker: string, pr: PullRef): void;
  settings(): SubagentSettings;
  models?: () => Promise<DroidModelCatalogue>;
  availability?: (model: string) => ModelAvailability | undefined;
  usage?: (model: string, now: number) => ModelUsage | undefined;
  benchmarks?: (name: string) => BenchmarkModel | undefined;
  recheckModels?: () => Promise<void>;
  factory?: () => FactoryState;
  recheckFactoryLimits?: () => Promise<void>;
  prompts?: PromptSource;
  toast(text: string, level: 'info' | 'warn', workerId?: string, about?: readonly GuestNamed[]): void;
  nudgeDelayMs?: number;
  now?: () => number;
  wakeFilter?: WakeGate;
  leadView?(lead: string): Partial<WakeLeadView> | undefined;
  teammatesElsewhere?(lead: string, rich: boolean): WakeTeammate[];
  holdMaxMs?: number;
  /** Lead wake decisions, for local telemetry. */
  trace?(lead: string, d: Record<string, unknown>): void;
};
export const HOLD_MAX_MS = 10 * 60_000;
export type TeamEventKind = 'report' | 'question' | 'pr' | 'done' | 'needs_input' | 'stopped' | 'left' | 'sent_home';
export type ResultStatus = 'ok' | 'blocked' | 'failed' | 'partial';
export type WorkerResult = {
  status: ResultStatus;
  summary: string;
  artifacts?: { prUrl?: string; prNumber?: number; mergeCommit?: string; commits?: string[]; files?: string[] };
  remaining?: string[];
  conflicts?: Array<{ path: string; hunks?: Array<{ header?: string; ours?: string; theirs?: string }> }>;
};
export const RESULT_STATUSES: readonly ResultStatus[] = ['ok', 'blocked', 'failed', 'partial'];
export type TeamState = WorkerStatus | 'blocked_on_question';
export type TeamSignal =
  | { type: 'event'; event: TeamEvent }
  | { type: 'worker'; worker: WorkerInfo }
  /** The noise gate routed an event recorded earlier: woken (released) leads hear it now; held or silent ones wait. */
  | { type: 'gate'; event: TeamEvent; traffic: WakeTraffic };
export type TeamEvent = {
  seq: number;
  lead: string;
  worker: string;
  name: string;
  kind: TeamEventKind;
  text?: string;
  options?: string[];
  at: number;
  seen?: boolean;
  answered?: boolean;
  pushedSha?: string;
  prUrl?: string;
  progress?: true;
  watched?: true;
  images?: StoredImageMeta[];
  result?: WorkerResult;
  gate?: 'held' | 'silent';
};
export type TeamMember = {
  id: string;
  name: string;
  status: WorkerStatus;
  state: TeamState;
  desk: string;
  watched?: true;
  model?: string;
  effort?: string;
  worktree?: { path: string; branch: string; from?: string };
  cwd?: string;
  branch?: string;
  sharedCheckout?: true;
  warnings?: string[];
  activity?: string;
  task?: string;
  taskLabel?: WorkerTaskLabel;
  plan?: WorkerPlanStatus;
  currentTool?: WorkerInspection['currentTool'];
  lastTool?: WorkerInspection['lastTool'];
  lastActivityAt?: string;
  silentForMs?: number;
  queued?: WorkerInspection['queued'];
  retryingModel?: WorkerInspection['retryingModel'];
  modelError?: string;
  modelStatus?: WorkerModelCooldown;
  areas?: string[];
  note?: { text: string; at: number };
  pr?: { number: number; url: string };
  prStatus?: WorkerPullStatus;
  ci?: WorkerRunStatus;
  releaseRun?: WorkerRunStatus;
  settled: boolean;
  report?: { text: string; question: boolean; at: number; seq: number; pushedSha?: string; prUrl?: string; progress?: true; images?: StoredImageMeta[]; result?: WorkerResult };
  openQuestion?: number;
  awaitingJob?: true;
  idleSince?: number;
  idleForMs?: number;
  queuedMessages?: WorkerQueueState;
  blockingTool?: BlockingToolState;
};
export type TeamReply = { status: number; body: Record<string, unknown> };
export type TeamDelivery = { id: string; name?: string; floor?: string; worker?: TeamMember; delivery?: string; blockingTool?: BlockingToolState; warning?: string; error?: string };
export type TeamNote = { areas: string[]; text: string; at: number };
export type SubagentRecord = {
  id: string;
  name: string;
  lead: string;
  deskId?: string;
  model?: string;
  effort?: string;
  task?: string;
  worktree?: { path: string; branch: string; base?: string; from?: string };
  pr?: { number: number; url: string };
};
export type TeamBoardMember = {
  id: string;
  name: string;
  status: WorkerStatus;
  state: TeamState;
  task?: string;
  activity?: string;
  branch?: string;
  areas: string[];
  note?: { text: string; at: number };
  report?: { summary: string; kind: 'report' | 'question' | 'progress'; at: number };
  result?: Pick<WorkerResult, 'status' | 'summary'>;
};
export type TeamModel = {
  id: string;
  name: string;
  provider?: string;
  multiplier?: number;
  custom?: true;
  legacy?: true;
  defaultEffort?: string;
  efforts?: string[];
  noImages?: true;
  promo?: string;
  note?: string;
  default?: true;
  unlisted?: true;
  cannotRun?: string;
  subscriptionProvider?: SubscriptionProviderKey;
  cooldown?: { until: string | null; window: string; remainingMs?: number; resetsIn?: string };
  usage?: ModelUsage;
  factoryUsage?: FactoryModelUsage;
  benchmarks?: BenchmarkModel;
  enabled?: boolean;
};
export type { ProviderQuotaSummary };
export const TASK_MAX = 20_000;
export const TITLE_MAX = 80;
export const FROM_MAX = 200;
export const READ_MAX = 400;
export const OPTIONS_MAX = 9;
export const OPTION_MAX = 200;
export const LOG_MAX = 400;
export const TYPING_MS = 5000;
export const WEIGHT: Record<TeamEventKind, number> = { question: 5, report: 4, pr: 3, needs_input: 3, stopped: 2, left: 2, sent_home: 2, done: 1 };
export const NEWS: Record<TeamEventKind, string> = {
  question: 'asked you a question',
  report: 'reported back',
  pr: 'updated its pull request',
  needs_input: 'needs someone to answer it in its own terminal',
  stopped: 'stopped',
  left: 'left the floor',
  sent_home: 'was sent home by the owner',
  done: 'finished its turn without reporting',
};
export const PROGRESS_NEWS = 'sent a progress report: it is not finished, and waits on its own background work to wake it';
export const TEAM_EVENT_KINDS = Object.keys(WEIGHT) as TeamEventKind[];
export type TeamViews = 'subscribe' | 'latest' | 'news' | 'markSeen' | 'questions' | 'reports' | 'roster' | 'isWatching';
export type KnownWorker = { name: string; lead?: string; status: WorkerStatus; prNumber?: number; prOpening?: true };
/** ready: seq of the hire's finished turn; wait: the turn awaits an answer or a final report; checked: the ready seq the lead was last told about. */
export type FinishCheck = { ready?: number; wait?: 'question' | 'report'; checked?: number };
export type TeamRuntimeContext = {
  readonly workers: TeamWorkers;
  readonly opts: TeamOptions;
  readonly now: () => number;
  log: TeamEvent[];
  readonly nudged: Map<string, number>;
  readonly finishChecks: Map<string, FinishCheck>;
  readonly timers: Map<string, NodeJS.Timeout>;
  readonly known: Map<string, KnownWorker>;
  readonly watched: Map<string, Set<string>>;
  readonly pullStates: Map<string, 'open' | 'merged' | 'closed'>;
  readonly reported: Set<string>;
  readonly spoke: Set<string>;
  readonly sending: Map<string, 'lead' | 'owner'>;
  readonly idleSince: Map<string, number>;
  readonly notes: Map<string, TeamNote>;
  readonly subagents: Map<string, SubagentRecord>;
  readonly holdTimers: Map<string, NodeJS.Timeout>;
  readonly pendingGates: Set<number>;
  persist(): void;
  emit(signal: TeamSignal): void;
  push(e: Omit<TeamEvent, 'seq' | 'at' | 'gate'>, gated?: boolean): TeamEvent;
  nextTurn(worker: string): void;
  scheduleNudge(lead: string): void;
  recheckHolds(lead: string): void;
  releaseHolds(lead: string): void;
  teamOf(leadId: string): WorkerInfo[];
  watchedOf(leadId: string): WorkerInfo[];
  followedOf(leadId: string): WorkerInfo[];
  watchersOf(workerId: string): string[];
  resolve(lead: WorkerInfo, ref: unknown): WorkerInfo | string;
  resolveWithFormer(lead: WorkerInfo, ref: unknown): { live?: WorkerInfo; record: SubagentRecord } | TeamReply;
  rememberSubagent(w: WorkerInfo): SubagentRecord | undefined;
  member(w: WorkerInfo, leadId?: string, warnings?: readonly string[]): TeamMember;
  formerMember(rec: SubagentRecord): TeamMember;
  board(lead: string): TeamBoardMember[];
  canControlWatched(lead: WorkerInfo): boolean;
  cannotHire(w: WorkerInfo): string | undefined;
  hiring: Map<string, number>;
  floorTreeContext(): FloorTreeContext & { workers: WorkerInfo[] };
  onPullState(w: WorkerInfo, pr: { number: number; url: string; title?: string; state: 'open' | 'merged' | 'closed'; createdAt?: number }, opts?: { excludeLead?: string; initialScan?: boolean }): void;
  inspectWorker(w: WorkerInfo, precomputed?: { last?: TeamEvent; open?: TeamEvent }): WorkerInspection;
  recheckIfRetrying(workers: readonly WorkerInfo[]): Promise<void>;
};
