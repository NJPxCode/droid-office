import type { ThreadFileChange } from '../thread-diff.js';
import type { ThreadEntry } from '../worker-thread.js';
export type ActivityState = 'working' | 'complete' | 'incomplete' | 'failed' | 'cancelled';
export type ActionKind =
  | 'read'
  | 'list'
  | 'search'
  | 'command'
  | 'edit'
  | 'create'
  | 'web'
  | 'webSearch'
  | 'delegate'
  | 'skill'
  | 'ask'
  | 'memory'
  | 'script'
  | 'plan'
  | 'taskStop'
  | 'loopCreate'
  | 'loopList'
  | 'loopPause'
  | 'loopResume'
  | 'loopCancel'
  | 'other';
export type ThreadCardKind = 'change' | 'command' | 'delegate';
export type ThreadToolIcon = 'read' | 'search' | 'glob' | 'list' | 'web' | 'link' | 'terminal' | 'edit' | 'create' | 'delete' | 'patch' | 'ask' | 'plan' | 'bot' | 'skill' | 'spec' | 'image' | 'memory' | 'tool';
export type ThreadCommandMeta = { command: string; summary?: string };
export type ThreadDelegationMeta = { agent: string; role?: string; summary: string; workerId?: string; workerName?: string; branch?: string };
export type ThreadAction = { type: 'action'; entry: ThreadEntry; title: string; detail?: string; category: ActionKind; state: ActivityState; paths: string[]; causedBy?: string };
export type PlanStep = { done: boolean; active: boolean; text: string };
export type ActivePlan = { steps: PlanStep[]; done: number; total: number; current?: string; allDone: boolean; stale: boolean };
export const THREAD_MODEL_VERSION = 1;
export type ThreadPresentation = { version: typeof THREAD_MODEL_VERSION; rows: ThreadRow[] };
export type ThreadArgumentsRef = { label: string; field?: string };
export type ThreadModelAction = {
  id: string;
  title: string;
  detail?: string;
  category: ActionKind;
  state: ActivityState;
  status: string;
  causedBy?: string;
  arguments?: ThreadArgumentsRef;
  result: 'Result' | 'Error' | 'Cancelled';
  open: boolean;
  card?: ThreadCardKind;
  changes?: ThreadFileChange[];
  command?: ThreadCommandMeta;
  delegation?: ThreadDelegationMeta;
  icon?: ThreadToolIcon;
  verb?: string;
  subject?: string;
  failedLabel?: string;
};
export type ThreadTurnFold = { id: string; first: boolean; current: boolean; outcome?: 'completed' | 'cancelled' | 'failed'; durationMs?: number; label: string; pinned: string[] };
export type ThreadSegment =
  | { kind: 'explore'; id: string; blockIds: string[]; actionIds: string[]; action: string; details: string; providers?: string[]; live: boolean; open: boolean }
  | { kind: 'thought'; blockId: string }
  | { kind: 'tool'; blockId: string; actionId: string }
  | { kind: 'repeat'; id: string; actionIds: string[]; summaries: string[]; times: number; live: boolean; open: boolean }
  | { kind: 'tasks'; id: string; actionIds: string[]; label: string; settled: number; failed: number; live: boolean; open: boolean }
  | { kind: 'step'; id: string; actionIds: string[]; label: string; count: number; failed: number; live: boolean; open: boolean };
export type ThreadFailure = { id: string; title: string; preview: string };
export type ThreadToolGroup = { id: string; blockIds: string[]; label: string; state: ActivityState; live: boolean; open: boolean; files: number; additions: number; deletions: number };
export type ThreadBlock =
  | { kind: 'thought'; id: string; preview: string; live: boolean; open: boolean }
  | { kind: 'tools'; id: string; label: string; state: ActivityState; live: boolean; open: boolean; card?: ThreadCardKind; actions: ThreadModelAction[] };
export type ThreadRow =
  | { kind: 'message'; id: string; from: number; to: number; role: 'user' | 'assistant'; startsTurn: boolean }
  | { kind: 'notice'; id: string; from: number; to: number; role: ThreadEntry['role']; text: string; tone: 'quiet' | 'danger' | 'attachment' }
  | {
      kind: 'activity';
      id: string;
      from: number;
      to: number;
      sourceIds: string[];
      label: string;
      state: ActivityState;
      live: boolean;
      open: boolean;
      status?: string;
      running?: string;
      runningMore?: number;
      turn?: ThreadTurnFold;
      failed: ThreadFailure[];
      blocks: ThreadBlock[];
      groups?: ThreadToolGroup[];
      segments?: ThreadSegment[];
      stepSegments?: ThreadSegment[];
    };
