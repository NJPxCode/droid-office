import { randomUUID } from 'node:crypto';
import {
  CI_RUNS_MAX,
  ciEditBody,
  ciEditProblem,
  ciEditResultOf,
  ciJobOf,
  ciRepositoryOf,
  ciRunOf,
  emptyCi,
  runTime,
  workflowOf,
  type CiEditRequest,
  type CiEditResult,
  type CiRepository,
  type FactoryCiJob,
  type FactoryCiRun,
  type FactoryCiState,
  type FactoryCiWorkflow,
} from '../../shared/factory-ci.js';
import { FactoryError, type FactoryApi } from './api.js';
import { HttpError, SliceFeature, badRequest, str, type FactoryRoute, type FeatureHost } from './feature.js';
export const REPOSITORIES_TTL_MS = 10 * 60_000;
export const AFTER_EDIT_MS = 3 * 60_000;
const SCAN_TTL_MS = 30 * 60_000;
const EDIT_TIMEOUT_MS = 60_000;
type ScanAnswer = Awaited<ReturnType<FactoryApi['ciScan']>> & { cacheTtlMs?: number };
export class CiFeature extends SliceFeature<'ci'> {
  readonly interval = 5 * 60_000;
  readonly fastInterval = 60_000;
  private now: () => number;
  private scanDue = 0;
  private editedAt = 0;
  private repositories?: { at: number; items: CiRepository[]; owner: string };
  readonly routes: readonly FactoryRoute[] = [
    {
      method: 'GET',
      path: '/repositories',
      handle: async ({ api, query }) => {
        const owner = str(query.get('owner'), 100);
        const now = this.now();
        const c = this.repositories;
        if (query.get('fresh') !== '1' && c && c.owner === owner && now - c.at < REPOSITORIES_TTL_MS) return { repositories: c.items, fetchedAt: c.at };
        const r = await api.get<{ repositories?: unknown[] }>('/automations/ci/repositories', owner ? { owner } : undefined);
        const items = (Array.isArray(r?.repositories) ? r.repositories : [])
          .map(ciRepositoryOf)
          .filter((x): x is CiRepository => !!x)
          .sort((a, b) => a.fullName.localeCompare(b.fullName));
        return (this.repositories = { at: now, items, owner }), { repositories: items, fetchedAt: now };
      },
    },
    {
      method: 'POST',
      path: '/rescan',
      handle: async ({ api }) => (this.applyScan(await api.get<ScanAnswer>('/automations/ci/scan', { forceRefresh: true })), this.set({ fetchedAt: this.now() }), { workflows: this.slice.workflows.length, scannedAt: this.slice.scannedAt }),
    },
    {
      method: 'POST',
      path: '/edit',
      handle: async ({ api, json, by }) => {
        const req = editRequestOf(await json());
        const problem = ciEditProblem(req);
        if (problem) throw badRequest(problem);
        const body = ciEditBody(req, randomUUID());
        const path = (body.repos as { filePath: string }[])[0].filePath;
        const raw = await api.post<unknown>('/automations/ci/edit', body, { timeoutMs: EDIT_TIMEOUT_MS });
        let result: CiEditResult;
        try {
          result = ciEditResultOf(raw, req, path);
        } catch (err) {
          throw new HttpError(422, (err as Error).message);
        }
        void ((this.editedAt = this.now()), this.host.pollSoon());
        const verb = req.action === 'create' ? 'add' : req.action === 'edit' ? 'change' : 'remove';
        if (result.prUrl) this.host.toast(`🤖 ${by} opened a PR to ${verb} ${path.split('/').pop()} in ${req.repo}`);
        return result;
      },
    },
  ];
  constructor(host: FeatureHost, now: () => number = Date.now) {
    super('ci', host, emptyCi);
    this.now = now;
  }
  busy = (): boolean => this.editedAt > 0 && this.now() - this.editedAt < AFTER_EDIT_MS;
  reset() {
    void ((this.scanDue = this.editedAt = 0), (this.repositories = undefined));
    super.reset();
  }
  async poll(api: FactoryApi): Promise<void> {
    const now = this.now();
    const scanning = now >= this.scanDue;
    const [owners, scan, runs, jobs] = await Promise.allSettled([api.ciOwners(), scanning ? api.ciScan() : Promise.resolve(undefined), api.ciRuns(), api.get<{ jobs?: unknown[] }>('/automations/ci/jobs')] as const);
    const reads = scanning ? [owners, scan, runs, jobs] : [owners, runs, jobs];
    const failures = reads.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => r.reason as Error);
    const rejected = failures.find((e) => e instanceof FactoryError && e.status === 401);
    if (rejected) throw rejected;
    if (failures.length === reads.length) throw failures[0];
    const patch: Partial<FactoryCiState> = { fetchedAt: now, error: failures.length ? failures[0].message : undefined };
    const connected = [owners, scan, runs].map((r) => (r.status === 'fulfilled' ? r.value?.integration?.connected : undefined)).find((c) => typeof c === 'boolean');
    if (typeof connected === 'boolean') patch.github = connected;
    if (owners.status === 'fulfilled')
      patch.owners = (Array.isArray(owners.value?.owners) ? owners.value.owners : [])
        .filter((o): o is { login: string; type?: unknown } => !!o && typeof (o as { login?: unknown }).login === 'string')
        .map((o) => ({ login: o.login, type: typeof o.type === 'string' ? o.type : 'user' }));
    if (scan.status === 'fulfilled' && scan.value) this.applyScan(scan.value, patch);
    if (runs.status === 'fulfilled')
      patch.runs = (Array.isArray(runs.value?.runs) ? runs.value.runs : [])
        .map(ciRunOf)
        .filter((r): r is FactoryCiRun => !!r)
        .sort((a, b) => runTime(b) - runTime(a))
        .slice(0, CI_RUNS_MAX);
    if (jobs.status === 'fulfilled')
      patch.jobs = (Array.isArray(jobs.value?.jobs) ? jobs.value.jobs : [])
        .map(ciJobOf)
        .filter((j): j is FactoryCiJob => !!j)
        .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0));
    this.set(patch);
  }
  private applyScan(scan: ScanAnswer, patch?: Partial<FactoryCiState>) {
    const workflows = (Array.isArray(scan?.workflows) ? scan.workflows : []).map(workflowOf).filter((w): w is FactoryCiWorkflow => !!w);
    const ttl = typeof scan?.cacheTtlMs === 'number' && scan.cacheTtlMs > 0 ? scan.cacheTtlMs : SCAN_TTL_MS;
    this.scanDue = this.now() + Math.min(60 * 60_000, Math.max(this.interval, ttl));
    const into: Partial<FactoryCiState> = patch ?? {};
    into.workflows = workflows;
    if (typeof scan?.scannedAt === 'number') into.scannedAt = scan.scannedAt;
    if (!patch) this.set(into);
  }
}
export function editRequestOf(body: unknown): CiEditRequest {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const req: CiEditRequest = { action: str(b.action, 10) as CiEditRequest['action'], repo: str(b.repo, 200) };
  for (const [k, max] of [
    ['path', 200],
    ['template', 20],
    ['name', 80],
    ['cron', 100],
    ['model', 100],
    ['effort', 20],
    ['prompt', 4000],
    ['depth', 10],
  ] as const) {
    const v = str(b[k], max);
    if (v) (req as unknown as Record<string, unknown>)[k] = v;
  }
  if (Array.isArray(b.events)) req.events = [...new Set(b.events.filter((e): e is string => typeof e === 'string').slice(0, 10))] as CiEditRequest['events'];
  if (b.security === true) req.security = true;
  return req;
}
