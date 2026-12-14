export type FactoryCiWorkflow = {
  repo: string;
  path: string;
  name: string;
  triggers: string[];
  cron?: string;
  templateId?: string;
  model?: string;
  inputs: Record<string, string | number | boolean>;
  url?: string;
  sha?: string;
  author?: string;
  authorName?: string;
  permission?: string;
};
export type FactoryCiRun = {
  id: string;
  repo?: string;
  workflow?: string;
  path?: string;
  status?: string;
  conclusion?: string;
  url?: string;
  event?: string;
  branch?: string;
  sha?: string;
  title?: string;
  pr?: { number: number; url?: string };
  createdAt?: number;
  startedAt?: number;
  updatedAt?: number;
  durationMs?: number;
  raw: Record<string, unknown>;
};
export type FactoryCiJob = { id: string; action: string; repo: string; path: string; prUrl?: string; status?: string; error?: string; createdAt?: number; updatedAt?: number };
export type FactoryCiState = { github: boolean | null; owners: { login: string; type: string }[]; workflows: FactoryCiWorkflow[]; scannedAt?: number; runs: FactoryCiRun[]; jobs: FactoryCiJob[]; fetchedAt: number; error?: string };
export const emptyCi = (): FactoryCiState => ({ github: null, owners: [], workflows: [], runs: [], jobs: [], fetchedAt: 0 });
export const CI_RUNS_MAX = 50;
const optStr = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const timeOf = (v: unknown) => {
  const t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) && t > 0 ? t : undefined;
};
const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
export function workflowOf(raw: unknown): FactoryCiWorkflow | undefined {
  const r = obj(raw);
  if (!r) return undefined;
  const repo = optStr(r.repoFullName);
  const path = optStr(r.filePath);
  if (!repo || !path) return undefined;
  const given = obj(r.droidActionInputs) ?? {};
  const inputs: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(given)) if (k !== 'model' && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') && v !== '') inputs[k] = typeof v === 'string' ? v.slice(0, 200) : v;
  const author = obj(r.authoredBy);
  return defined({
    repo,
    path,
    name: optStr(r.workflowName) ?? path.split('/').pop() ?? path,
    triggers: Array.isArray(r.triggerEvents) ? r.triggerEvents.filter((t): t is string => typeof t === 'string') : [],
    cron: optStr(r.scheduleCron),
    templateId: optStr(r.templateId),
    model: optStr(given.model),
    inputs,
    url: optStr(r.githubUrl),
    sha: optStr(r.fileSha),
    author: optStr(author?.login),
    authorName: optStr(author?.name),
    permission: optStr(r.userPermission),
  });
}
export function ciRunOf(raw: unknown): FactoryCiRun | undefined {
  const r = obj(raw);
  if (!r) return undefined;
  const id = r.id ?? r.runId;
  if ((typeof id !== 'string' && typeof id !== 'number') || id === '') return undefined;
  const repoObj = obj(r.repository);
  const createdAt = timeOf(r.createdAt ?? r.created_at);
  const startedAt = timeOf(r.startedAt ?? r.run_started_at);
  const updatedAt = timeOf(r.updatedAt ?? r.updated_at ?? r.completedAt ?? r.completed_at);
  const given = typeof r.durationMs === 'number' && r.durationMs >= 0 ? r.durationMs : undefined;
  const status = optStr(r.status);
  const done = status === 'completed';
  const from = startedAt ?? createdAt;
  const durationMs = given ?? (done && from !== undefined && updatedAt !== undefined && updatedAt >= from ? updatedAt - from : undefined);
  const prs = Array.isArray(r.pull_requests) ? r.pull_requests : Array.isArray(r.pullRequests) ? r.pullRequests : [];
  const firstPr = obj(prs[0]) ?? obj(r.pullRequest);
  const prNumber = typeof firstPr?.number === 'number' ? firstPr.number : typeof r.prNumber === 'number' ? r.prNumber : undefined;
  const prUrl = optStr(firstPr?.html_url ?? firstPr?.htmlUrl ?? firstPr?.url ?? r.prUrl);
  const commit = obj(r.head_commit ?? r.headCommit);
  return defined({
    id: String(id),
    repo: optStr(r.repoFullName ?? repoObj?.full_name ?? repoObj?.fullName),
    workflow: optStr(r.workflowName ?? r.name),
    path: optStr(r.filePath ?? r.workflowPath ?? r.path),
    status,
    conclusion: optStr(r.conclusion),
    url: optStr(r.htmlUrl ?? r.html_url ?? r.url),
    event: optStr(r.event),
    branch: optStr(r.headBranch ?? r.head_branch),
    sha: optStr(r.headSha ?? r.head_sha),
    title: optStr(r.displayTitle ?? r.display_title ?? commit?.message)
      ?.split('\n')[0]
      .slice(0, 200),
    pr: prNumber !== undefined ? defined({ number: prNumber, url: prUrl }) : undefined,
    createdAt,
    startedAt,
    updatedAt,
    durationMs,
    raw: r,
  });
}
export function ciJobOf(raw: unknown): FactoryCiJob | undefined {
  const r = obj(raw);
  if (!r) return undefined;
  const repo = optStr(r.repoFullName);
  const path = optStr(r.filePath);
  if (!repo || !path) return undefined;
  return defined({
    id: optStr(r.id) ?? `${repo}::${path}`,
    action: optStr(r.action) ?? 'create',
    repo,
    path,
    prUrl: optStr(r.prUrl),
    status: optStr(r.status),
    error: optStr(r.error)?.slice(0, 300),
    createdAt: timeOf(r.createdAt),
    updatedAt: timeOf(r.updatedAt),
  });
}
export type CiKind = 'review' | 'security' | 'tag' | 'wiki' | 'qa' | 'scheduled' | 'custom';
export function ciKindOf(w: Pick<FactoryCiWorkflow, 'path' | 'templateId' | 'triggers' | 'inputs' | 'cron'>): CiKind {
  const file = w.path.split('/').pop()?.toLowerCase() ?? '';
  if (w.templateId === 'wiki' || file.startsWith('droid-wiki')) return 'wiki';
  if (w.templateId === 'qa' || file.startsWith('qa.')) return 'qa';
  if (w.templateId === 'security-audit' || file.includes('security')) return 'security';
  if (w.inputs.automaticSecurityReview === true && w.inputs.automaticReview !== true) return 'security';
  if (w.inputs.automaticReview === true || file.includes('review')) return 'review';
  return w.triggers.some((t) => t === 'issue_comment' || t === 'pull_request_review_comment') ? 'tag' : w.cron || w.triggers.includes('schedule') ? 'scheduled' : 'custom';
}
export const CI_KIND_LABEL: Record<CiKind, string> = { review: 'Code review', security: 'Security review', tag: '@droid', wiki: 'Wiki refresh', qa: 'QA', scheduled: 'Scheduled', custom: 'Droid job' };
export function triggerLabel(t: string): string {
  const words: Record<string, string> = {
    pull_request: 'PRs',
    pull_request_target: 'PRs',
    pull_request_review: 'reviews',
    pull_request_review_comment: 'review comments',
    issue_comment: 'comments',
    issues: 'issues',
    push: 'pushes',
    schedule: 'schedule',
    workflow_dispatch: 'manual',
    check_run: 'checks',
  };
  return words[t] ?? t.replace(/_/g, ' ');
}
export type CiOutcome = 'pass' | 'fail' | 'running' | 'skipped' | 'unknown';
export function ciOutcome(r: Pick<FactoryCiRun, 'status' | 'conclusion'>): CiOutcome {
  const c = r.conclusion?.toLowerCase();
  if (c === 'success') return 'pass';
  if (c === 'failure' || c === 'timed_out' || c === 'startup_failure' || c === 'action_required') return 'fail';
  if (c === 'cancelled' || c === 'skipped' || c === 'neutral' || c === 'stale') return 'skipped';
  const s = r.status?.toLowerCase();
  return s && s !== 'completed' ? 'running' : 'unknown';
}
const repoKey = (repo: string) => repo.toLowerCase();
export const runOfWorkflow = (r: FactoryCiRun, w: Pick<FactoryCiWorkflow, 'repo' | 'path' | 'name'>): boolean =>
  !r.repo || repoKey(r.repo) !== repoKey(w.repo) ? false : r.path ? r.path === w.path || r.path.endsWith(`/${w.path}`) : !!r.workflow && r.workflow === w.name;
export const runTime = (r: FactoryCiRun) => r.startedAt ?? r.createdAt ?? r.updatedAt ?? 0;
export type CiRepoGroup = { repo: string; here: boolean; workflows: { workflow: FactoryCiWorkflow; kind: CiKind; latest?: FactoryCiRun }[]; runs: FactoryCiRun[]; jobs: FactoryCiJob[] };
export function ciForFloor<T extends Pick<FactoryCiState, 'workflows' | 'runs' | 'jobs'>>(state: T, floorRepo?: string): T {
  if (!floorRepo) return { ...state, workflows: [], runs: [], jobs: [] };
  const here = repoKey(floorRepo);
  const same = (repo: string | undefined) => !!repo && repoKey(repo) === here;
  return { ...state, workflows: state.workflows.filter((w) => same(w.repo)), runs: state.runs.filter((r) => same(r.repo)), jobs: state.jobs.filter((j) => same(j.repo)) };
}
export function groupCi(state: Pick<FactoryCiState, 'workflows' | 'runs' | 'jobs'>, floorRepo?: string): CiRepoGroup[] {
  const groups = new Map<string, CiRepoGroup>();
  const here = floorRepo ? repoKey(floorRepo) : undefined;
  const group = (repo: string) => {
    const k = repoKey(repo);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { repo, here: k === here, workflows: [], runs: [], jobs: [] }));
    return g;
  };
  if (floorRepo) group(floorRepo);
  const runs = [...state.runs].sort((a, b) => runTime(b) - runTime(a));
  for (const w of state.workflows) {
    const latest = runs.find((r) => runOfWorkflow(r, w));
    group(w.repo).workflows.push({ workflow: w, kind: ciKindOf(w), ...(latest ? { latest } : {}) });
  }
  for (const r of runs) if (r.repo) group(r.repo).runs.push(r);
  for (const j of state.jobs) group(j.repo).jobs.push(j);
  for (const g of groups.values()) g.workflows.sort((a, b) => a.workflow.path.localeCompare(b.workflow.path));
  return [...groups.values()].sort((a, b) => Number(b.here) - Number(a.here) || a.repo.localeCompare(b.repo));
}
export type CiTotals = { workflows: number; repos: number; week: number; passed: number; failed: number; running: number };
export const WEEK_MS = 7 * 24 * 3600_000;
export function ciTotals(state: Pick<FactoryCiState, 'workflows' | 'runs'>, now: number): CiTotals {
  const week = state.runs.filter((r) => now - runTime(r) <= WEEK_MS);
  const count = (o: CiOutcome) => week.filter((r) => ciOutcome(r) === o).length;
  return { workflows: state.workflows.length, repos: new Set(state.workflows.map((w) => repoKey(w.repo))).size, week: week.length, passed: count('pass'), failed: count('fail'), running: count('running') };
}
export type CiAction = 'create' | 'edit' | 'delete';
export const CI_EVENTS = [
  { id: 'pull-request', label: 'PR opened or updated', on: 'pull_request: opened, synchronize, ready_for_review' },
  { id: 'pr-opened', label: 'PR opened', on: 'pull_request: opened' },
  { id: 'comment-added', label: 'Comment', on: 'issue_comment: created (members only)' },
  { id: 'push', label: 'Push', on: 'push: every branch' },
  { id: 'label-change', label: 'Label change', on: 'pull_request: labeled, unlabeled' },
  { id: 'checks-completed', label: 'Checks completed', on: 'check_run: completed' },
] as const;
export type CiEvent = (typeof CI_EVENTS)[number]['id'];
export type CiTemplate = 'code-review' | 'custom';
export type CiEditRequest = {
  action: CiAction;
  repo: string;
  path?: string;
  template?: CiTemplate;
  name?: string;
  events?: CiEvent[];
  cron?: string;
  model?: string;
  effort?: string;
  prompt?: string;
  depth?: 'deep' | 'shallow';
  security?: boolean;
};
export type CiEditResult = { repo: string; path: string; prUrl?: string; message?: string };
export const CI_REVIEW_PATH = '.github/workflows/droid-review.yml';
const GH_REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const WORKFLOW_PATH = /^\.github\/workflows\/[A-Za-z0-9._-]{1,100}\.ya?ml$/;
const CRON_FIELD = /^[\d*/,\-A-Za-z]+$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
export const isGithubRepo = (v: unknown): v is string => typeof v === 'string' && GH_REPO.test(v) && !v.endsWith('/.') && !v.endsWith('/..');
const isWorkflowPath = (v: unknown): v is string => typeof v === 'string' && WORKFLOW_PATH.test(v);
export const isCron = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.trim().split(/\s+/).length === 5 &&
  v
    .trim()
    .split(/\s+/)
    .every((f) => CRON_FIELD.test(f));
export function customWorkflowPath(name: string): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'droid';
  return `.github/workflows/factory-${slug}.yml`;
}
export function reviewParams(r: Pick<CiEditRequest, 'depth' | 'security' | 'model' | 'effort'>): string {
  const lines = ['automatic_review: true', `review_depth: ${r.depth === 'shallow' ? 'shallow' : 'deep'}`];
  if (r.security) lines.push('automatic_security_review: true');
  if (r.model) lines.push(`review_model: ${r.model}`);
  if (r.effort) lines.push(`reasoning_effort: ${r.effort}`);
  return `${lines.join('\n')}\n`;
}
export function ciEditProblem(req: CiEditRequest): string | undefined {
  if (!['create', 'edit', 'delete'].includes(req.action)) return 'Say whether to add, change or remove a workflow';
  if (!isGithubRepo(req.repo)) return 'Pick a GitHub repository (owner/repo)';
  if (req.action !== 'create' && !isWorkflowPath(req.path)) return 'Say which workflow file (.github/workflows/…)';
  if (req.path !== undefined && !isWorkflowPath(req.path)) return 'A workflow file is .github/workflows/<name>.yml';
  if (req.action === 'delete') return undefined;
  if (req.template && !['code-review', 'custom'].includes(req.template)) return 'Unknown template';
  if (req.events?.some((e) => !CI_EVENTS.some((c) => c.id === e))) return 'Unknown trigger';
  if (req.cron && !isCron(req.cron)) return 'A schedule is five cron fields, like "0 9 * * 1"';
  if (req.depth && req.depth !== 'deep' && req.depth !== 'shallow') return 'Review depth is deep or shallow';
  if (req.model && !MODEL_ID.test(req.model)) return 'A model is an id like openai-latest-premium';
  if (req.effort && !MODEL_ID.test(req.effort)) return 'A reasoning effort is a word like high';
  if (req.name && /[\r\n]/.test(req.name)) return 'A name is one line';
  if ((req.template ?? 'code-review') === 'custom' && req.action === 'create' && !req.prompt?.trim()) return 'Say what the Droid job does each time it runs';
  return !req.events?.length && !req.cron && (req.template ?? 'code-review') === 'custom' ? 'Pick a trigger or a schedule' : undefined;
}
export function ciEditBody(req: CiEditRequest, id: string): Record<string, unknown> {
  const review = (req.template ?? 'code-review') === 'code-review';
  const path = req.path ?? (review ? CI_REVIEW_PATH : customWorkflowPath(req.name ?? 'Droid job'));
  const name = req.name?.trim() || (review ? 'Droid Code Review' : 'Droid job');
  const repos = [{ repoFullName: req.repo, filePath: path }];
  if (req.action === 'delete') return { action: 'delete', repos };
  const changes: Record<string, unknown> = {
    name,
    yamlParams: review ? reviewParams(req) : '',
    customPrompt: review ? '' : (req.prompt ?? '').trim(),
    schedule: req.cron?.trim() ?? '',
    ...(req.events?.length ? { githubEvents: req.events } : {}),
    ...(!review && req.model ? { customCIModel: req.model } : {}),
    ...(!review && req.effort ? { customCIReasoningEffort: req.effort } : {}),
  };
  return { action: req.action, automationName: name, factoryAutomationId: id, ...(review ? { modeId: 'code-review' } : {}), repos, changes };
}
export function ciEditResultOf(raw: unknown, req: CiEditRequest, path: string): CiEditResult {
  const sessions = Array.isArray(obj(raw)?.sessions) ? (obj(raw)!.sessions as unknown[]) : [];
  const s = sessions.map(obj).find((x) => x && repoKey(optStr(x.repoFullName) ?? '') === repoKey(req.repo)) ?? obj(sessions[0]);
  if (!s) throw new Error('Factory didn’t say what it did');
  const error = optStr(s.error);
  if (error && !optStr(s.prUrl)) throw new Error(error.slice(0, 300));
  return defined({ repo: req.repo, path, prUrl: optStr(s.prUrl), message: optStr(s.message) });
}
export type CiRepository = { fullName: string; private: boolean; defaultBranch?: string; permission?: string; writable: boolean };
export function ciRepositoryOf(raw: unknown): CiRepository | undefined {
  const r = obj(raw);
  const fullName = optStr(r?.fullName);
  return !r || !fullName ? undefined : defined({ fullName, private: r.isPrivate === true, defaultBranch: optStr(r.defaultBranch), permission: optStr(r.userPermission), writable: r.factoryAppWritable !== false });
}
