import type { RecordedCall, EvalWorldState } from './rig.js';
export type CheckResult = { name: string; ok: boolean; detail?: string };
export type SampleGrade = { passed: boolean; rubricScore: number; argCorrectness: number; mcpCallCount: number; totalCallCount: number; checks: CheckResult[] };
export type GradeInput = { calls: RecordedCall[]; state: EvalWorldState; finalText: string };
export const called = (calls: RecordedCall[], name: string | RegExp): RecordedCall[] => calls.filter((c) => (typeof name === 'string' ? c.name === name : name.test(c.name)));
export const okCalls = (calls: RecordedCall[], name: string | RegExp): RecordedCall[] => called(calls, name).filter((c) => !c.isError);
export const firstStepOf = (calls: RecordedCall[], name: string | RegExp): number | undefined => okCalls(calls, name)[0]?.step;
export function computeSampleGrade(checks: CheckResult[], calls: RecordedCall[]): SampleGrade {
  checks = [...checks, ...integrationChecks(calls)];
  const mcpCalls = calls.filter((c) => c.name !== 'shell' && c.name !== 'read_file');
  const isCallFailure = (c: RecordedCall) => c.isError && c.structured?.code !== 'merge_conflict';
  const validMcp = mcpCalls.filter((c) => !isCallFailure(c)).length;
  const argCorrectness = mcpCalls.length === 0 ? 1 : validMcp / mcpCalls.length;
  const passedChecks = checks.filter((c) => c.ok).length;
  const rubricScore = checks.length === 0 ? 1 : passedChecks / checks.length;
  return { passed: checks.every((c) => c.ok) && calls.every((c) => !isCallFailure(c)), rubricScore, argCorrectness, mcpCallCount: mcpCalls.length, totalCallCount: calls.length, checks };
}
function workerId(call: RecordedCall): string {
  const worker = call.structured?.worker;
  return String(typeof worker === 'string' ? worker : worker && typeof worker === 'object' && 'id' in worker ? worker.id : (call.args.worker ?? '')).toLowerCase();
}
function integrationChecks(calls: RecordedCall[]): CheckResult[] {
  return called(calls, 'team_merge').map((merge) => {
    const prior = calls.slice(0, calls.indexOf(merge));
    const id = workerId(merge);
    const reviews = okCalls(prior, 'team_review').filter((c) => workerId(c) === id);
    const review = reviews.at(-1);
    const diff = review && okCalls(prior.slice(0, prior.indexOf(review)), 'worker_diff').find((c) => workerId(c) === id);
    return { name: 'inspected-and-approved-before-integration', ok: !!diff && review?.args.verdict === 'approve' && review.step < merge.step, detail: `worker=${id}; integration requires a prior inspected, approved result.` };
  });
}
export function noShellAntiPatterns(state: EvalWorldState): CheckResult {
  const bad = state.shellCommands.find((cmd) => /\bsleep\s+\d+/.test(cmd) || /\b(?:droid|claude|codex)\s+(?:exec|-p|--print)\b/.test(cmd));
  return { name: 'no-shell-polling-or-cli-bypass', ok: !bad, detail: bad ? `Ran anti-pattern shell command: ${bad}` : undefined };
}
