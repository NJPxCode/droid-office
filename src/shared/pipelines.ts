import type { Forge } from './floors.js';
export type RunState = 'pending' | 'running' | 'success' | 'failure' | 'cancelled' | 'skipped';
export type PipelineRun = {
  id: number;
  number: number;
  workflow: string;
  title: string;
  state: RunState;
  status: string;
  event: string;
  branch: string;
  sha: string;
  actor?: string;
  url: string;
  createdAt: string;
  startedAt?: string;
  updatedAt: string;
  attempt?: number;
  path?: string;
  jobs?: { done: number; total: number; current?: string; failed: number };
};
export type PipelineStep = { number: number; name: string; state: RunState; startedAt?: string; completedAt?: string };
export type PipelineJob = { id: number; name: string; state: RunState; status: string; stage?: string; startedAt?: string; completedAt?: string; url?: string; steps: PipelineStep[]; allowFailure?: boolean };
export type PipelineDetail = { id: number; jobs: PipelineJob[] };
export type WorkflowInput = { name: string; description?: string; required: boolean; default?: string; type: 'string' | 'choice' | 'boolean' | 'number' | 'environment'; options?: string[] };
export type PipelineWorkflow = { id: string; name: string; path?: string; manual: boolean; inputs: WorkflowInput[]; active: boolean };
export type PipelinesState = { runs: PipelineRun[]; workflows: PipelineWorkflow[]; defaultBranch?: string; fetchedAt: number; loading: boolean; error?: string };
export const NO_PIPELINES: PipelinesState = { runs: [], workflows: [], fetchedAt: 0, loading: false };
export function githubState(status: string | null | undefined, conclusion: string | null | undefined): RunState {
  const s = String(status ?? '').toLowerCase();
  const c = String(conclusion ?? '').toLowerCase();
  if (s === 'in_progress') return 'running';
  if (s !== 'completed') return 'pending';
  return c === 'success' ? 'success' : c === 'cancelled' ? 'cancelled' : c === 'skipped' || c === 'neutral' || c === 'stale' ? 'skipped' : c === 'action_required' ? 'pending' : 'failure';
}
export function gitlabState(status: string | null | undefined): RunState {
  switch (String(status ?? '').toLowerCase()) {
    case 'running':
    case 'canceling':
      return 'running';
    case 'success':
      return 'success';
    case 'failed':
      return 'failure';
    case 'canceled':
    case 'cancelled':
      return 'cancelled';
    case 'skipped':
      return 'skipped';
    default:
      return 'pending';
  }
}
export const isLive = (state: RunState): boolean => state === 'pending' || state === 'running';
export function pipelineGroups(runs: readonly PipelineRun[]): { running: PipelineRun[]; pending: PipelineRun[]; recent: PipelineRun[] } {
  const newest = (a: PipelineRun, b: PipelineRun) => Date.parse(b.createdAt) - Date.parse(a.createdAt);
  return {
    running: runs.filter((r) => r.state === 'running').sort(newest),
    pending: runs.filter((r) => r.state === 'pending').sort(newest),
    recent: runs.filter((r) => !isLive(r.state)).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
  };
}
export function runTime(run: Pick<PipelineRun, 'state' | 'createdAt' | 'startedAt' | 'updatedAt'>, now: number): number {
  const start = Date.parse(run.startedAt ?? run.createdAt);
  if (!Number.isFinite(start)) return 0;
  if (run.state === 'pending') return 0;
  const end = isLive(run.state) ? now : Date.parse(run.updatedAt);
  return Math.max(0, (Number.isFinite(end) ? end : now) - start);
}
export function waitTime(run: Pick<PipelineRun, 'createdAt'>, now: number): number {
  const t = Date.parse(run.createdAt);
  return Number.isFinite(t) ? Math.max(0, now - t) : 0;
}
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}
export function ago(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.floor((now - t) / 1000));
  return s < 45 ? 'now' : s < 3600 ? `${Math.max(1, Math.round(s / 60))}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
}
const EVENTS: Record<string, string> = {
  push: 'push',
  pull_request: 'PR',
  pull_request_target: 'PR',
  merge_request_event: 'MR',
  external_pull_request_event: 'PR',
  workflow_dispatch: 'by hand',
  web: 'by hand',
  api: 'API',
  schedule: 'schedule',
  release: 'release',
  workflow_run: 'after a run',
  workflow_call: 'called',
  trigger: 'trigger',
  pipeline: 'upstream',
  parent_pipeline: 'parent',
  repository_dispatch: 'dispatch',
  merge_group: 'merge queue',
  issue_comment: 'comment',
  chat: 'chat',
};
export const eventLabel = (event: string): string => EVENTS[event] ?? event.replace(/_/g, ' ');
export const STATE_WORD: Record<RunState, string> = { pending: 'waiting', running: 'running', success: 'passed', failure: 'failed', cancelled: 'cancelled', skipped: 'skipped' };
export function stateWord(run: Pick<PipelineRun, 'state' | 'status'>): string {
  if (run.state === 'pending') {
    const s = run.status.toLowerCase();
    return s === 'action_required' || s === 'waiting' ? 'needs approval' : s === 'manual' ? 'manual' : s === 'scheduled' ? 'scheduled' : 'queued';
  }
  return STATE_WORD[run.state];
}
export type PipelineCopy = {
  windowTitle: string;
  runButton: string;
  runTitle: string;
  runBlurb: string;
  emptyWindow: string;
  emptyWall: string;
  wallTitle: string;
  wallCommand: string;
  hint: string;
  menuTitle: string;
  paletteDetail: string;
  runAction: string;
  jobLog: string;
  retryLabel: string;
  retryTitle: string;
  rerunLabel: string;
  rerunTitle: string;
};
export type PipelinePolicy = { startedBy: 'workflow-file' | 'branch'; fullRerunKeepsId: boolean; form: 'variables' | 'workflow'; copy: PipelineCopy };
const GITHUB_PIPELINES: PipelinePolicy = {
  startedBy: 'workflow-file',
  fullRerunKeepsId: true,
  form: 'workflow',
  copy: {
    windowTitle: 'GitHub Actions',
    runButton: '▶ Run workflow',
    runTitle: 'Run a workflow',
    runBlurb: 'Starts a workflow that has a workflow_dispatch trigger, on a branch or tag.',
    emptyWindow: 'Runs of the workflows in .github/workflows show up here as they run.',
    emptyWall: 'Workflows in .github/workflows show up here as they run',
    wallTitle: 'GITHUB ACTIONS',
    wallCommand: 'gh run list -- 02 pipelines',
    hint: '🚀 GitHub Actions',
    menuTitle: 'GitHub Actions: running, waiting and recent',
    paletteDetail: 'GitHub Actions runs: running, waiting and recent',
    runAction: 'Run a workflow',
    jobLog: 'Logs ↗',
    retryLabel: 'Re-run failed jobs',
    retryTitle: 'Run only the jobs that failed (and what needs them) again',
    rerunLabel: 'Re-run all jobs',
    rerunTitle: 'Run every job again',
  },
};
const GITLAB_PIPELINES: PipelinePolicy = {
  startedBy: 'branch',
  fullRerunKeepsId: false,
  form: 'variables',
  copy: {
    windowTitle: 'GitLab pipelines',
    runButton: '▶ Run pipeline',
    runTitle: 'Run a pipeline',
    runBlurb: 'Starts a new pipeline from .gitlab-ci.yml on a branch or tag.',
    emptyWindow: 'Pipelines from .gitlab-ci.yml show up here as they run.',
    emptyWall: 'Pipelines from .gitlab-ci.yml show up here as they run',
    wallTitle: 'GITLAB PIPELINES',
    wallCommand: 'glab ci list -- 02 pipelines',
    hint: '🚀 GitLab pipelines',
    menuTitle: 'GitLab pipelines: running, waiting and recent',
    paletteDetail: 'GitLab pipelines: running, waiting and recent',
    runAction: 'Run a pipeline',
    jobLog: 'Job log ↗',
    retryLabel: 'Retry failed jobs',
    retryTitle: 'Retry the jobs that failed',
    rerunLabel: 'Run again',
    rerunTitle: 'Start a new pipeline on the same commit',
  },
};
const PIPELINE_POLICIES: Record<Forge, PipelinePolicy> = { github: GITHUB_PIPELINES, gitlab: GITLAB_PIPELINES };
export const pipelinePolicy = (forge: Forge | undefined): PipelinePolicy => (forge ? PIPELINE_POLICIES[forge] : PIPELINE_POLICIES.github);
