export type EnvironmentStatus = 'building' | 'ready' | 'failed';
export type EnvironmentBuildStatus = 'queued' | 'building' | 'validating' | 'succeeded' | 'failed' | 'superseded';
export type FactoryEnvRepo = { url: string; script: string };
export type FactoryEnvSource = { id: string; name: string; providerId: string; providerName: string; supportsRepositories: boolean; supportsSetupScripts: boolean; unavailable?: boolean };
export type FactoryEnvBuildRepo = { url: string; name: string; branch: string; commit: string };
export type FactoryEnvBuild = {
  id: string;
  status: EnvironmentBuildStatus | string;
  trigger?: string;
  repos: FactoryEnvBuildRepo[];
  failureReason?: string;
  failureCategory?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  promotedAt?: number;
};
export type FactoryEnvironment = {
  id: string;
  name: string;
  scope: string;
  isDefault: boolean;
  status: EnvironmentStatus | string;
  repositories: FactoryEnvRepo[];
  setupScript: string;
  activeRepositories?: FactoryEnvRepo[];
  source?: FactoryEnvSource;
  latestBuild?: FactoryEnvBuild;
  lastSuccessfulBuildAt?: number;
  failureReason?: string;
  createdAt: number;
  updatedAt: number;
};
export type FactoryEnvLog = { buildId: string; status?: string; excerpt: string; truncated: boolean; withheld: boolean };
export type FactoryEnvironmentsState = { items: FactoryEnvironment[]; defaultId?: string; sources: FactoryEnvSource[]; fetchedAt: number; error?: string };
export const emptyEnvironments = (): FactoryEnvironmentsState => ({ items: [], sources: [], fetchedAt: 0 });
export const ENV_NAME = /^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;
export const ENV_NAME_MAX = 63;
export const ENV_SCRIPT_MAX = 10_000;
export const ENV_REPOS_MAX = 200;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const optNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const optStr = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined);
const reposOf = (v: unknown): FactoryEnvRepo[] =>
  (Array.isArray(v) ? v : [])
    .map(obj)
    .filter((r): r is Record<string, unknown> => !!r && typeof r.url === 'string' && !!r.url)
    .map((r) => ({ url: String(r.url), script: typeof r.script === 'string' ? r.script : '' }));
function sourceOf(raw: unknown, provider?: { id?: unknown; name?: unknown }): FactoryEnvSource | undefined {
  const r = obj(raw);
  if (!r || typeof r.id !== 'string' || !r.id) return undefined;
  const p = obj(r.provider) ?? provider ?? {};
  return {
    id: r.id,
    name: typeof r.name === 'string' ? r.name : r.id,
    providerId: typeof p.id === 'string' ? p.id : '',
    providerName: typeof p.name === 'string' ? p.name : '',
    supportsRepositories: r.supportsRepositories !== false,
    supportsSetupScripts: r.supportsSetupScripts !== false,
    ...(r.unavailable === true ? { unavailable: true } : {}),
  };
}
function buildOf(raw: unknown): FactoryEnvBuild | undefined {
  const r = obj(raw);
  if (!r || typeof r.id !== 'string' || !r.id) return undefined;
  const repos = (Array.isArray(r.repositories) ? r.repositories : [])
    .map(obj)
    .filter((x): x is Record<string, unknown> => !!x && typeof x.url === 'string')
    .map((x) => ({ url: String(x.url), name: typeof x.name === 'string' ? x.name : '', branch: typeof x.defaultBranch === 'string' ? x.defaultBranch : '', commit: typeof x.commitSha === 'string' ? x.commitSha : '' }));
  return {
    id: r.id,
    status: typeof r.status === 'string' ? r.status : 'queued',
    ...(optStr(r.trigger) ? { trigger: optStr(r.trigger) } : {}),
    repos,
    ...(optStr(r.failureReason) ? { failureReason: optStr(r.failureReason) } : {}),
    ...(optStr(r.failureCategory) ? { failureCategory: optStr(r.failureCategory) } : {}),
    createdAt: num(r.createdAt),
    ...(optNum(r.startedAt) !== undefined ? { startedAt: optNum(r.startedAt) } : {}),
    ...(optNum(r.finishedAt) !== undefined ? { finishedAt: optNum(r.finishedAt) } : {}),
    ...(optNum(r.promotedAt) !== undefined ? { promotedAt: optNum(r.promotedAt) } : {}),
  };
}
export function environmentOf(raw: unknown): FactoryEnvironment | undefined {
  const r = obj(raw);
  if (!r || typeof r.id !== 'string' || !r.id) return undefined;
  const source = sourceOf(r.source);
  const latestBuild = buildOf(r.latestBuild);
  const active = Array.isArray(r.activeRepositories) ? reposOf(r.activeRepositories) : undefined;
  return {
    id: r.id,
    name: typeof r.name === 'string' ? r.name : r.id,
    scope: typeof r.scope === 'string' ? r.scope : 'user',
    isDefault: r.isDefault === true,
    status: typeof r.status === 'string' ? r.status : 'building',
    repositories: reposOf(r.repositories),
    setupScript: typeof r.setupScript === 'string' ? r.setupScript : '',
    ...(active ? { activeRepositories: active } : {}),
    ...(source ? { source } : {}),
    ...(latestBuild ? { latestBuild } : {}),
    ...(optNum(r.lastSuccessfulBuildAt) !== undefined ? { lastSuccessfulBuildAt: optNum(r.lastSuccessfulBuildAt) } : {}),
    ...(optStr(r.failureReason) ? { failureReason: optStr(r.failureReason) } : {}),
    createdAt: num(r.createdAt),
    updatedAt: num(r.updatedAt),
  };
}
export function sourcesOf(raw: unknown): FactoryEnvSource[] {
  const providers = Array.isArray(obj(raw)?.providers) ? (obj(raw)?.providers as unknown[]) : [];
  return providers.flatMap((p) => {
    const pr = obj(p);
    return !pr ? [] : (Array.isArray(pr.sources) ? pr.sources : []).map((s) => sourceOf(s, pr)).filter((s): s is FactoryEnvSource => !!s);
  });
}
export function logOf(raw: unknown): FactoryEnvLog | undefined {
  const r = obj(raw);
  if (!r || typeof r.buildId !== 'string') return undefined;
  return { buildId: r.buildId, ...(optStr(r.status) ? { status: optStr(r.status) } : {}), excerpt: typeof r.excerpt === 'string' ? r.excerpt : '', truncated: r.truncated === true, withheld: r.withheld === true };
}
export type EnvironmentPhase = 'queued' | 'building' | 'ready' | 'updating' | 'update-failed' | 'failed' | 'unavailable';
export const ENV_PHASE_WORD: Record<EnvironmentPhase, string> = { queued: 'Queued', building: 'Building', ready: 'Ready', updating: 'Updating', 'update-failed': 'Update failed', failed: 'Failed', unavailable: 'Unavailable' };
const IN_FLIGHT = new Set(['queued', 'building', 'validating']);
export const buildRunning = (b: Pick<FactoryEnvBuild, 'status'> | undefined) => !!b && IN_FLIGHT.has(b.status);
export function environmentPhase(e: Pick<FactoryEnvironment, 'status' | 'source' | 'latestBuild' | 'lastSuccessfulBuildAt'>): EnvironmentPhase {
  if (e.source?.unavailable) return 'unavailable';
  const b = e.latestBuild;
  const built = e.lastSuccessfulBuildAt !== undefined;
  if (buildRunning(b)) return built ? 'updating' : b?.status === 'queued' ? 'queued' : 'building';
  return !built ? (e.status === 'building' ? 'building' : 'failed') : b?.status === 'failed' ? 'update-failed' : e.status === 'failed' ? 'failed' : 'ready';
}
export const canStartFrom = (e: Pick<FactoryEnvironment, 'status' | 'source' | 'latestBuild' | 'lastSuccessfulBuildAt'>) => {
  const p = environmentPhase(e);
  return p === 'ready' || p === 'updating' || p === 'update-failed';
};
export function unbuiltChanges(e: Pick<FactoryEnvironment, 'repositories' | 'activeRepositories'>): boolean {
  if (!e.activeRepositories) return false;
  const key = (rs: FactoryEnvRepo[]) => JSON.stringify(rs.map((r) => [r.url, r.script]).sort());
  return key(e.repositories) !== key(e.activeRepositories);
}
export function instanceName(envName: string, hex: string): string {
  const base = envName.slice(0, ENV_NAME_MAX - 9).replace(/-+$/, '') || 'env';
  return `${base}-${hex.slice(0, 8)}`;
}
export const repoName = (repo: string | undefined): string | undefined =>
  repo
    ?.replace(/\.git\/*$|\/+$/, '')
    .split('/')
    .filter(Boolean)
    .pop()
    ?.toLowerCase();
export function repoFolder(dirs: readonly string[] | undefined, repo: string | undefined): string | undefined {
  if (!dirs?.length) return undefined;
  const name = repoName(repo);
  const hit = name ? dirs.find((d) => repoName(d) === name) : undefined;
  return hit ?? (dirs.length === 1 ? dirs[0] : undefined);
}
