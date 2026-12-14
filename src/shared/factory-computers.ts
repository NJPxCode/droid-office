export type FactoryComputerStatus = 'provisioning' | 'active' | 'error';
export type FactoryProvisioningStep = { id: string; name: string; status: string; error?: string; startedAt?: number; completedAt?: number };
export type FactoryComputer = {
  id: string;
  name: string;
  providerType: string;
  managed: boolean;
  status: FactoryComputerStatus | string;
  createdAt: number;
  remoteUser?: string;
  ownerId?: string;
  ownerPrincipalKind?: string;
  provisioningSteps?: FactoryProvisioningStep[];
  repos?: string[];
  environmentId?: string;
  unlisted?: boolean;
};
export type FactoryMetricSample = { at: number; cpuPct: number; cpuCount: number; memUsed: number; memTotal: number; diskUsed: number; diskTotal: number };
export type FactoryMetricPoint = [at: number, cpu: number, mem: number, disk: number];
export type FactoryComputerMetrics = { latest?: FactoryMetricSample; history: FactoryMetricPoint[]; fetchedAt: number; error?: string };
export const METRICS_HOURS = 6;
export const METRICS_LOOKBACK_HOURS = 24;
export const ASLEEP_AFTER_MS = 20 * 60_000;
export type FactoryComputersState = {
  items: FactoryComputer[];
  instances: FactoryComputer[];
  metrics: Record<string, FactoryComputerMetrics>;
  providers: string[];
  here?: string;
  waking: Record<string, number>;
  secrets: string[];
  secretsError?: string;
  fetchedAt: number;
  error?: string;
};
export const emptyComputers = (): FactoryComputersState => ({ items: [], instances: [], metrics: {}, providers: [], waking: {}, secrets: [], fetchedAt: 0 });
export const anyComputer = (s: Pick<FactoryComputersState, 'items' | 'instances'>, id: string | undefined): FactoryComputer | undefined => (id ? (s.items.find((c) => c.id === id) ?? s.instances.find((c) => c.id === id)) : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const optStr = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const optNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
export function computerOf(raw: unknown): FactoryComputer | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return undefined;
  const providerType = typeof r.providerType === 'string' ? r.providerType : '';
  const steps = Array.isArray(r.provisioningSteps)
    ? r.provisioningSteps
        .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object' && typeof (s as { id?: unknown }).id === 'string')
        .map((s) => ({
          id: String(s.id),
          name: typeof s.name === 'string' ? s.name : String(s.id),
          status: typeof s.status === 'string' ? s.status : '',
          ...(optStr(s.error) ? { error: optStr(s.error) } : {}),
          ...(optNum(s.startedAt) !== undefined ? { startedAt: optNum(s.startedAt) } : {}),
          ...(optNum(s.completedAt) !== undefined ? { completedAt: optNum(s.completedAt) } : {}),
        }))
    : undefined;
  const repos = Array.isArray(r.clonedRepoDirectories) ? r.clonedRepoDirectories.filter((d): d is string => typeof d === 'string' && !!d).slice(0, 50) : undefined;
  const src = r.computerSource && typeof r.computerSource === 'object' ? (r.computerSource as Record<string, unknown>) : undefined;
  const environmentId = optStr(src?.environmentId) ?? (src?.kind === 'template' || src?.kind === 'environment' ? optStr(src?.templateId) : undefined);
  return {
    id: r.id,
    name: typeof r.name === 'string' ? r.name : r.id,
    providerType,
    managed: providerType !== 'byom',
    status: typeof r.status === 'string' ? r.status : 'active',
    createdAt: num(r.createdAt),
    ...(optStr(r.remoteUser) ? { remoteUser: optStr(r.remoteUser) } : {}),
    ...(optStr(r.ownerId) ? { ownerId: optStr(r.ownerId) } : {}),
    ...(optStr(r.ownerPrincipalKind) ? { ownerPrincipalKind: optStr(r.ownerPrincipalKind) } : {}),
    ...(steps ? { provisioningSteps: steps } : {}),
    ...(repos?.length ? { repos } : {}),
    ...(environmentId ? { environmentId } : {}),
    ...(r.isListed === false ? { unlisted: true } : {}),
  };
}
export function metricOf(raw: unknown): FactoryMetricSample | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const at = typeof r.timestamp === 'string' ? Date.parse(r.timestamp) : NaN;
  return !Number.isFinite(at) ? undefined : { at, cpuPct: num(r.cpuUsedPct), cpuCount: num(r.cpuCount), memUsed: num(r.memUsed), memTotal: num(r.memTotal), diskUsed: num(r.diskUsed), diskTotal: num(r.diskTotal) };
}
export const samplesOf = (raw: unknown): FactoryMetricSample[] =>
  (Array.isArray(raw) ? raw : [])
    .map(metricOf)
    .filter((s): s is FactoryMetricSample => !!s)
    .sort((a, b) => a.at - b.at);
const pct = (used: number, total: number) => (total > 0 ? Math.round(Math.max(0, Math.min(100, (used / total) * 100))) : 0);
export const memPct = (s: FactoryMetricSample) => pct(s.memUsed, s.memTotal);
export const diskPct = (s: FactoryMetricSample) => pct(s.diskUsed, s.diskTotal);
const pointOf = (s: FactoryMetricSample): FactoryMetricPoint => [s.at, Math.round(Math.max(0, Math.min(100, s.cpuPct))), memPct(s), diskPct(s)];
export function mergeMetrics(last: FactoryComputerMetrics | undefined, fresh: FactoryMetricSample[], now: number, hours = METRICS_HOURS): FactoryComputerMetrics {
  const since = now - hours * 3600_000;
  const byAt = new Map<number, FactoryMetricPoint>();
  for (const p of last?.history ?? []) if (p[0] >= since) byAt.set(p[0], p);
  for (const s of fresh) if (s.at >= since) byAt.set(s.at, pointOf(s));
  const history = [...byAt.values()].sort((a, b) => a[0] - b[0]);
  const newest = fresh.length ? fresh[fresh.length - 1] : undefined;
  const latest = newest && (!last?.latest || newest.at >= last.latest.at) ? newest : last?.latest;
  return { ...(latest ? { latest } : {}), history, fetchedAt: now };
}
export type ComputerPhase = 'provisioning' | 'active' | 'asleep' | 'waking' | 'error';
export function computerPhase(c: FactoryComputer, state: Pick<FactoryComputersState, 'metrics' | 'waking'>, now: number): ComputerPhase {
  if (c.status === 'provisioning') return 'provisioning';
  if (c.status === 'error') return 'error';
  if (state.waking[c.id] !== undefined) return 'waking';
  if (!c.managed) return 'active';
  const m = state.metrics[c.id];
  return !m ? 'active' : m.latest && now - m.latest.at <= ASLEEP_AFTER_MS ? 'active' : 'asleep';
}
export function currentStep(c: FactoryComputer): FactoryProvisioningStep | undefined {
  const steps = c.provisioningSteps ?? [];
  return steps.find((s) => s.status === 'failed' || s.status === 'error' || !!s.error) ?? steps.find((s) => s.status === 'in_progress' || s.status === 'running') ?? steps.find((s) => s.status !== 'completed');
}
export const hostKey = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/\.(local|lan|home|localdomain)$/, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
export function hereOf(items: FactoryComputer[], names: string[]): string | undefined {
  const keys = new Set(names.map(hostKey).filter(Boolean));
  return items.find((c) => !c.managed && keys.has(hostKey(c.name)))?.id;
}
export const NAME_MAX = 63;
export const DEFAULT_REMOTE_USER = 'factory-user';
export const NAME_PREFIX = /^[a-z]([a-z0-9-]*[a-z0-9])?$/;
export const BULK_MAX = 20;
export const SECRET_NAME = /^[A-Z_][A-Z0-9_]*$/;
export type FactoryRepoChoice = { fullName: string; url: string; isPrivate?: boolean };
