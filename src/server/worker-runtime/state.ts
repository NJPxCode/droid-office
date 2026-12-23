import { randomBytes } from 'node:crypto';
import type { AgentEffort, WorkerAsk, WorkerInfo, WorkerStatus } from '../../shared/protocol.js';
import type { WorkerLimitPause } from '../../shared/limit-auto-continue.js';
import { stripKittyPlaceholders } from '../../shared/kitty.js';
import type { TerminalCheckpoint } from '../../shared/terminal-snapshot.js';
import type { ActiveToolCall, SentPendingMessage } from '../worker-queue.js';
import type { WorktreeOwnership } from '../worktrees.js';
import type { WorkerToolSpan } from '../worker-status.js';
import type { Pty } from '../ptys.js';
import type { ServerTerminal } from '../screen.js';
import type { DroidScreen } from '../droid-screen.js';
import type { TodoItem } from '../../shared/todos.js';
export type Worker = {
  inputEpoch?: number;
  turnEpoch: number;
  info: WorkerInfo;
  pty?: Pty;
  term?: ServerTerminal;
  snapshot?: () => TerminalCheckpoint;
  screenDirty: boolean;
  lastLines: string[];
  leftNeedsInputAt: number;
  keyframeAt: number;
  needsKeyframe: boolean;
  termSeq: number;
  screenText?: { term: ServerTerminal; seq: number; rows: string[] };
  screenParse?: { rows: string[]; state: DroidScreen | undefined; model?: string };
  screenModel?: string;
  hookToken: string;
  bootBlocked?: boolean;
  launchPrompt?: { text: string; at: number };
  subSessions: Set<string>;
  lastTool: Map<string, { tool: string; input: unknown }>;
  todoSteps?: TodoItem[];
  currentTool?: WorkerToolSpan;
  completedTool?: WorkerToolSpan;
  activeTool: Map<string, ActiveToolCall>;
  asking?: { session: string; tool?: string };
  hookAt: number;
  outputAt: number;
  stopAt?: number;
  backgroundAt?: number;
  hookVersion: number;
  transcript?: string;
  outbox: string[];
  cancelAt?: number;
  outboxTimer?: NodeJS.Timeout;
  queued: number;
  sentQueue: SentPendingMessage[];
  sentQueueSeq: number;
  inFlight: Set<{ timer: NodeJS.Timeout; text: string; submit: string; queued: boolean }>;
  screenSeen?: { state: DroidScreen; since: number };
  failStreak: number;
  taskEpoch: number;
  saved?: {
    ptyId: string;
    status: WorkerStatus;
    acked: boolean;
    waitingSince?: number;
    ask?: WorkerAsk;
    launchPrompt?: { text: string; at: number };
    outbox?: string[];
    limitPause?: WorkerLimitPause;
    limitPauseHitAt?: number;
    limitPauseRestoreEffort?: AgentEffort;
  };
  limitPauseHitAt?: number;
  limitPauseRestoreEffort?: AgentEffort;
  interrupted?: boolean;
  unsaved?: boolean | 'saving';
  rebuilding?: boolean;
  rebuiltDirs?: Set<string>;
  worktreeOwnership?: Record<string, WorktreeOwnership>;
  setupPlan?: string;
  settingUp?: boolean;
  setupDoneAt?: number;
  sshPreparing?: boolean;
  provisioning?: boolean;
  provisionAttempt?: number;
  hiredSession?: boolean;
  pendingFork?: { sessionId: string; prompt?: string };
  rewind?: { entryId: string; since: number };
  rewindFork?: { from: string; until: number };
  requestedSize?: { cols: number; rows: number };
};
export const midTurn = ({ info, bootBlocked, stopAt }: Pick<Worker, 'info' | 'bootBlocked' | 'stopAt'>): boolean =>
  info.kind === 'agent' && stopAt === undefined && (info.status === 'working' || (info.status === 'needs_input' && !bootBlocked));
export function screenRows(w: Worker): string[] {
  const term = w.term;
  if (!term) return [];
  if (w.screenText?.term === term && w.screenText.seq === w.termSeq) return w.screenText.rows;
  const core = term.core;
  const cols = core.getCols();
  const rows: string[] = [];
  for (let y = 0; y < core.getRows(); y++) {
    let text = '';
    for (let x = 0; x < cols; x++) {
      const cell = core.getCell(y, x);
      if (cell.width === 0 || cell.spacerHead) continue;
      text += cell.chars ?? (cell.char ? String.fromCodePoint(cell.char) : ' ');
    }
    rows.push(stripKittyPlaceholders(text).trimEnd());
  }
  w.screenText = { term, seq: w.termSeq, rows };
  return rows;
}
export const newWorker = (info: WorkerInfo, hookToken = randomBytes(16).toString('hex')): Worker => ({
  info,
  screenDirty: true,
  lastLines: [],
  leftNeedsInputAt: 0,
  keyframeAt: 0,
  needsKeyframe: false,
  termSeq: 0,
  hookToken,
  failStreak: 0,
  taskEpoch: 0,
  turnEpoch: 0,
  subSessions: new Set(),
  lastTool: new Map(),
  activeTool: new Map(),
  hookAt: 0,
  outputAt: 0,
  hookVersion: 0,
  outbox: [],
  queued: 0,
  sentQueue: [],
  sentQueueSeq: 0,
  inFlight: new Set(),
});
