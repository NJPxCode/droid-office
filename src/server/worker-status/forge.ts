import type { PipelinesState, PipelineRun } from '../../shared/pipelines.js';
import type { GhPull, WorkerInfo } from '../../shared/protocol.js';
import type { WorkerForgeStatus, WorkerPullStatus, WorkerRunStatus } from './types.js';
function normalizePullState(p: GhPull): WorkerPullStatus['state'] {
  const s = p.state.toUpperCase();
  return s === 'MERGED' ? 'merged' : p.isDraft || s === 'DRAFT' ? 'draft' : s === 'OPEN' ? 'open' : 'closed';
}
const toRunStatus = (run: PipelineRun): WorkerRunStatus => ({
  id: run.id,
  number: run.number,
  workflow: run.workflow,
  state: run.state,
  status: run.status,
  event: run.event,
  branch: run.branch,
  sha: run.sha.slice(0, 12),
  url: run.url,
  ...(run.jobs ? { jobs: { ...run.jobs } } : {}),
});
const sortedRuns = (runs: readonly PipelineRun[]): PipelineRun[] => [...runs].sort((a, b) => (Date.parse(b.updatedAt || b.createdAt) || 0) - (Date.parse(a.updatedAt || a.createdAt) || 0) || b.id - a.id);
function prNumberFromUrl(url: string | undefined): number | undefined {
  if (!url) return undefined;
  const m = /\/(?:pull|merge_requests)\/(\d+)(?:$|[/?#])/.exec(url);
  return m ? Number(m[1]) : undefined;
}
function releaseTitleMatchesPr(title: string, prNumber: number): boolean {
  const escaped = String(prNumber);
  return new RegExp(`\\(#${escaped}\\)|Merge pull request #${escaped}\\b|See merge request [^!]*!${escaped}\\b`, 'i').test(title);
}
export function inspectWorkerForge(
  worker: WorkerInfo,
  pulls: readonly GhPull[] | undefined,
  pipelines: PipelinesState | undefined,
  opts?: { reportedPrNumber?: number; reportedPrUrl?: string; mergeCommit?: string },
): WorkerForgeStatus | undefined {
  const branch = worker.worktree?.branch;
  const explicitUrl = opts?.reportedPrUrl ?? worker.pr?.url;
  const explicitNumber = opts?.reportedPrNumber ?? prNumberFromUrl(explicitUrl) ?? worker.pr?.number;
  const allPulls = pulls ?? [];
  let matchedPull: GhPull | undefined;
  if (explicitNumber !== undefined) matchedPull = allPulls.find((p) => p.number === explicitNumber);
  if (!matchedPull && branch) {
    const branchPulls = allPulls.filter((p) => p.headRefName === branch);
    matchedPull =
      branchPulls.find((p) => p.state.toUpperCase() === 'OPEN' || p.state.toUpperCase() === 'DRAFT') ??
      branchPulls.filter((p) => p.state.toUpperCase() === 'MERGED').sort((a, b) => b.number - a.number)[0] ??
      branchPulls.sort((a, b) => b.number - a.number)[0];
  }
  const pr: WorkerPullStatus | undefined = matchedPull
    ? {
        number: matchedPull.number,
        url: matchedPull.url,
        state: normalizePullState(matchedPull),
        checks: matchedPull.checks,
        ...(matchedPull.title ? { title: matchedPull.title } : {}),
        ...(matchedPull.headRefOid ? { headSha: matchedPull.headRefOid } : {}),
        ...(matchedPull.baseRefName ? { baseBranch: matchedPull.baseRefName } : {}),
      }
    : explicitNumber !== undefined && explicitUrl
      ? { number: explicitNumber, url: explicitUrl, state: 'unknown', checks: 'none' }
      : undefined;
  const runs = pipelines?.runs?.length ? sortedRuns(pipelines.runs) : [];
  const branchRun = runs.find((r) => (branch && r.branch === branch) || (pr?.headSha && r.sha === pr.headSha));
  const ci = branchRun ? toRunStatus(branchRun) : undefined;
  let releaseRun: WorkerRunStatus | undefined;
  const mergeSha = opts?.mergeCommit?.trim().toLowerCase();
  if (runs.length && (pr?.state === 'merged' || mergeSha)) {
    const targetBranch = pr?.baseBranch || pipelines?.defaultBranch || worker.worktree?.from?.replace(/^origin\//, '') || 'main';
    const candidate = runs.find((r) => {
      if (r.branch !== targetBranch) return false;
      const rSha = r.sha.toLowerCase();
      return mergeSha && mergeSha.length >= 7 && (rSha.startsWith(mergeSha) || mergeSha.startsWith(rSha)) ? true : pr?.number !== undefined && releaseTitleMatchesPr(r.title, pr.number) ? true : false;
    });
    if (candidate) releaseRun = toRunStatus(candidate);
  }
  return !pr && !ci && !releaseRun ? undefined : { ...(pr ? { pr } : {}), ...(ci ? { ci } : {}), ...(releaseRun ? { releaseRun } : {}) };
}
