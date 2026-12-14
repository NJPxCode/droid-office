import { ago, clock, eventLabel, pipelineGroups, runTime, STATE_WORD, stateWord, waitTime, type PipelineRun, type PipelinesState, type RunState } from '../../shared/pipelines';
export type RunRow = { id: number; state: RunState; workflow: string; number: string; title: string; sub: string; side: string; sideSub: string; progress?: number };
export function runRows(state: PipelinesState, now: number): RunRow[] {
  const { running, pending, recent } = pipelineGroups(state.runs);
  const row = (r: PipelineRun): RunRow => {
    const sub = [r.branch, eventLabel(r.event), r.actor && `@${r.actor}`].filter(Boolean).join('  \u00B7  ');
    const base = { id: r.id, state: r.state, workflow: r.workflow, number: `#${r.number}`, title: r.title || r.workflow, sub };
    if (r.state === 'running') {
      const j = r.jobs;
      const jobs = j?.total ? `${j.done}/${j.total} JOBS  \u00B7  ` : '';
      return { ...base, side: `${jobs}${clock(runTime(r, now))}`, sideSub: j?.failed ? `${j.failed} failed` : (j?.current ?? 'running'), progress: j?.total ? j.done / j.total : undefined };
    }
    if (r.state === 'pending') return { ...base, side: stateWord(r).toUpperCase(), sideSub: `for ${clock(waitTime(r, now))}` };
    const took = runTime(r, now);
    return { ...base, side: r.state === 'success' || r.state === 'failure' ? (took ? clock(took) : STATE_WORD[r.state]) : STATE_WORD[r.state], sideSub: `${ago(r.updatedAt, now)} ago`.replace('now ago', 'just now') };
  };
  return [...running.map(row), ...pending.map(row), ...recent.map(row)];
}
