import os from 'node:os';
import {
  BULK_MAX,
  computerOf,
  DEFAULT_REMOTE_USER,
  emptyComputers,
  hereOf,
  mergeMetrics,
  METRICS_LOOKBACK_HOURS,
  NAME_MAX,
  NAME_PREFIX,
  SECRET_NAME,
  samplesOf,
  type FactoryComputer,
  type FactoryComputerMetrics,
  type FactoryComputersState,
  type FactoryRepoChoice,
} from '../../shared/factory-computers.js';
import { redact } from '../jira.js';
import { FactoryError, type FactoryApi } from './api.js';
import { SliceFeature, badRequest, notFound, str, type FactoryRequest, type FactoryRoute, type FeatureHost } from './feature.js';
const METRICS_EVERY_MS = 3 * 60_000;
const WAKING_METRICS_MS = 60_000;
const WAKE_MAX_MS = 12 * 60_000;
const PROVIDERS_EVERY_MS = 30 * 60_000;
const SECRETS_EVERY_MS = 5 * 60_000;
const REPOS_EVERY_MS = 10 * 60_000;
const MAX_HOURS = 96;
const MAX_REPOS = 200;
const SECRET_VALUE_MAX = 10_000;
const enc = encodeURIComponent;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const namesOf = (raw: unknown): string[] =>
  (Array.isArray(raw) ? raw : [])
    .map((s) => (s && typeof s === 'object' ? (s as { key?: unknown }).key : undefined))
    .filter((k): k is string => typeof k === 'string' && !!k)
    .sort();
function repoUrl(v: unknown): string {
  const s = str(v, 2048);
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) return `https://github.com/${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw badRequest(`“${s.slice(0, 80)}” isn’t a repository URL`);
  }
  if (u.protocol !== 'https:') throw badRequest('Repository URLs start with https://');
  return u.toString().replace(/\/$/, '');
}
function reposOf(v: unknown): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw badRequest('repos is a list of repository URLs');
  if (v.length > MAX_REPOS) throw badRequest(`At most ${MAX_REPOS} repositories`);
  return [...new Set(v.map(repoUrl))];
}
function nameOf(v: unknown): string {
  const name = str(v, 200);
  if (!name) throw badRequest('Give the computer a name');
  if (name.length > NAME_MAX) throw badRequest(`A computer’s name is at most ${NAME_MAX} characters`);
  return name;
}
export class ComputersFeature extends SliceFeature<'computers'> {
  readonly interval = 60_000;
  readonly fastInterval = 15_000;
  private now: () => number;
  private hostNames: string[];
  private providersAt = 0;
  private secretsAt = 0;
  private repos?: { at: number; list: FactoryRepoChoice[] };
  readonly routes: readonly FactoryRoute[] = [
    { method: 'POST', path: '', handle: (req) => this.create(req) },
    { method: 'POST', path: '/bulk', handle: (req) => this.bulk(req) },
    {
      method: 'GET',
      path: '/repositories',
      handle: async ({ api }) => {
        if (this.repos && this.now() - this.repos.at < REPOS_EVERY_MS) return { repositories: this.repos.list };
        const r = await api.get<{ repositories?: unknown[] }>('/automations/ci/repositories');
        const list = (Array.isArray(r?.repositories) ? r.repositories : [])
          .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as { fullName?: unknown }).fullName === 'string')
          .map((x) => ({ fullName: String(x.fullName), url: typeof x.url === 'string' ? x.url : `https://github.com/${x.fullName}`, ...(typeof x.isPrivate === 'boolean' ? { isPrivate: x.isPrivate } : {}) }))
          .sort((a, b) => a.fullName.localeCompare(b.fullName));
        return (this.repos = { at: this.now(), list }), { repositories: list };
      },
    },
    { method: 'GET', path: '/secrets', handle: async ({ api }) => ({ secrets: await this.readSecrets(api) }) },
    { method: 'PATCH', path: '/secrets', handle: (req) => this.patchSecrets(req) },
    {
      method: 'GET',
      path: '/:id',
      handle: async ({ api, params }) => {
        const c = computerOf(await api.get(`/computers/${enc(params.id)}`, { includeProvisioningSteps: true }));
        if (!c) throw notFound('No such computer');
        return this.replace(c), { computer: c };
      },
    },
    {
      method: 'GET',
      path: '/:id/metrics',
      handle: async ({ api, params, query }) => {
        const hours = Number(query.get('hours') ?? 24);
        if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS) throw badRequest(`hours is 1 to ${MAX_HOURS}`);
        return { samples: samplesOf(await api.metrics(params.id, new Date(this.now() - hours * 3600_000))) };
      },
    },
    { method: 'PATCH', path: '/:id', handle: (req) => this.update(req) },
    { method: 'DELETE', path: '/:id', handle: (req) => this.remove(req) },
    {
      method: 'POST',
      path: '/:id/restart',
      handle: async ({ api, params, json, by }) => {
        const mode = (await json<{ mode?: unknown }>()).mode === 'reboot' ? 'reboot' : 'resume';
        const restarted = (await api.post<{ wasRestarted?: boolean }>(`/computers/${enc(params.id)}/restart`, { mode }))?.wasRestarted === true;
        if (restarted) void (this.set({ waking: { ...this.slice.waking, [params.id]: this.now() } }), this.host.toast(`🖥️ ${by} ${mode === 'reboot' ? 'rebooted' : 'woke'} the Droid Computer ${this.known(params.id)?.name ?? params.id}`));
        return this.host.pollSoon(), { wasRestarted: restarted };
      },
    },
    {
      method: 'POST',
      path: '/:id/refresh',
      handle: async ({ api, params }) => {
        const r = await api.post<{ configured?: number; secretsConfigured?: number }>(`/computers/${enc(params.id)}/refresh`);
        return { configured: Number(r?.configured ?? 0), secretsConfigured: Number(r?.secretsConfigured ?? 0) };
      },
    },
    {
      method: 'POST',
      path: '/:id/install-deps',
      handle: async ({ api, params }) => {
        const c = computerOf(await api.post(`/computers/${enc(params.id)}/install-deps`));
        if (c) this.replace(c);
        return this.host.pollSoon(), { computer: c ?? null };
      },
    },
    { method: 'POST', path: '/:id/activity', handle: async ({ api, params }) => ({ lastActiveAt: Number((await api.post<{ lastActiveAt?: number }>(`/computers/${enc(params.id)}/activity`))?.lastActiveAt ?? this.now()) }) },
  ];
  constructor(host: FeatureHost, now: () => number = Date.now, hostNames: string[] = [os.hostname()]) {
    super('computers', host, emptyComputers);
    void ((this.now = now), (this.hostNames = hostNames));
  }
  busy = (): boolean => [...this.slice.items, ...this.slice.instances].some((c) => c.status === 'provisioning') || Object.keys(this.slice.waking).length > 0;
  reset() {
    void ((this.providersAt = this.secretsAt = 0), (this.repos = undefined));
    super.reset();
  }
  async poll(api: FactoryApi): Promise<void> {
    const now = this.now();
    const [list, providers, secrets] = await Promise.all([
      api.get<{ computers?: unknown[] }>('/computers', { includeProvisioningSteps: true, includeUnlisted: true }),
      now - this.providersAt >= PROVIDERS_EVERY_MS ? api.providers().catch(() => undefined) : undefined,
      now - this.secretsAt >= SECRETS_EVERY_MS
        ? this.secretNames(api).then(
            (names) => ({ names }),
            (error: Error) => ({ error }),
          )
        : undefined,
    ]);
    const all = (Array.isArray(list?.computers) ? list.computers : []).map(computerOf).filter((c): c is FactoryComputer => !!c);
    const items = all.filter((c) => !c.unlisted);
    const metrics = await this.readMetrics(api, items);
    const patch: Partial<FactoryComputersState> = { items, instances: all.filter((c) => c.unlisted), metrics, here: hereOf(items, this.hostNames), waking: this.stillWaking(items, metrics), fetchedAt: now, error: undefined };
    if (providers) void ((this.providersAt = now), (patch.providers = (providers.providers ?? []).filter((p): p is string => typeof p === 'string')));
    if (secrets) {
      this.secretsAt = now;
      if ('names' in secrets) Object.assign(patch, { secrets: secrets.names, secretsError: undefined });
      else if (secrets.error instanceof FactoryError && secrets.error.status === 401) throw secrets.error;
      else patch.secretsError = secrets.error.message;
    }
    this.set(patch);
  }
  private async readMetrics(api: FactoryApi, items: FactoryComputer[]): Promise<Record<string, FactoryComputerMetrics>> {
    const out: Record<string, FactoryComputerMetrics> = {};
    const now = this.now();
    await Promise.all(
      items
        .filter((c) => c.managed)
        .map(async (c) => {
          const last = this.slice.metrics[c.id];
          if (c.status !== 'active' || (last && now - last.fetchedAt < (this.slice.waking[c.id] !== undefined ? WAKING_METRICS_MS : METRICS_EVERY_MS))) return void (last && (out[c.id] = last));
          try {
            out[c.id] = mergeMetrics(last, samplesOf(await api.metrics(c.id, new Date(last?.latest ? last.latest.at + 1 : now - METRICS_LOOKBACK_HOURS * 3600_000))), now);
          } catch (err) {
            if (err instanceof FactoryError && err.status === 401) throw err;
            out[c.id] = { ...(last ?? { history: [] }), fetchedAt: now, error: (err as Error).message };
          }
        }),
    );
    return out;
  }
  private stillWaking(items: FactoryComputer[], metrics: Record<string, FactoryComputerMetrics>): Record<string, number> {
    const now = this.now();
    const out: Record<string, number> = {};
    for (const [id, at] of Object.entries(this.slice.waking)) {
      const c = items.find((x) => x.id === id);
      const latest = metrics[id]?.latest;
      if (c && c.status !== 'error' && now - at <= WAKE_MAX_MS && c.managed && !(latest && latest.at >= at - 5 * 60_000)) out[id] = at;
    }
    return out;
  }
  private secretNames = async (api: FactoryApi): Promise<string[]> => namesOf((await api.get<{ secrets?: unknown[] }>('/organization/computer-secrets'))?.secrets);
  private async readSecrets(api: FactoryApi): Promise<string[]> {
    const names = await this.secretNames(api);
    return (this.secretsAt = this.now()), this.set({ secrets: names, secretsError: undefined }), names;
  }
  private async patchSecrets({ api, json, by }: FactoryRequest) {
    const body = await json<{ upsert?: unknown; delete?: unknown }>();
    const upsert = Array.isArray(body.upsert) ? body.upsert : [];
    const remove = Array.isArray(body.delete) ? body.delete : [];
    if (!upsert.length && !remove.length) throw badRequest('Nothing to change');
    if (upsert.length > 100 || remove.length > 100) throw badRequest('At most 100 secrets at a time');
    const values: string[] = [];
    const sets = upsert.map((s) => {
      const e = (s ?? {}) as { key?: unknown; value?: unknown };
      const key = str(e.key, 200);
      if (!SECRET_NAME.test(key) || key.length > 128) throw badRequest(`“${key.slice(0, 40)}” isn’t a secret name: capital letters, digits and _, not starting with a digit`);
      if (typeof e.value !== 'string' || !e.value || e.value.length > SECRET_VALUE_MAX) throw badRequest(`${key} needs a value of 1 to ${SECRET_VALUE_MAX} characters`);
      return values.push(e.value), { key, value: e.value };
    });
    const deletes = remove.map((k) => {
      const key = str(k, 200);
      if (!SECRET_NAME.test(key)) throw badRequest(`“${key.slice(0, 40)}” isn’t a secret name`);
      return key;
    });
    let r: { secrets?: unknown[] };
    try {
      r = await api.patch('/organization/computer-secrets', { upsert: sets, delete: deletes });
    } catch (err) {
      if (err instanceof FactoryError) throw new FactoryError(redact(err.message, values), err.status, redact(err.title, values), redact(err.detail, values), err.retryAfter, err.timedOut);
      throw err;
    }
    const names = namesOf(r?.secrets);
    void ((this.secretsAt = this.now()), this.set({ secrets: names, secretsError: undefined }));
    console.log(`  ${by} ${[sets.length ? `set ${plural(sets.length, 'computer secret')}` : '', deletes.length ? `removed ${plural(deletes.length, 'computer secret')}` : ''].filter(Boolean).join(' and ')} in Factory`);
    return { secrets: names };
  }
  private async create({ api, json, by }: FactoryRequest) {
    const body = await json<Record<string, unknown>>();
    const name = nameOf(body.name);
    const environmentId = str(body.environmentId, 128);
    const provider = str(body.provider, 40);
    const repos = environmentId ? undefined : reposOf(body.repos);
    const payload = environmentId
      ? { name, source: { kind: 'environment', environmentId, isListed: true } }
      : {
          name,
          ...(provider ? { provider } : {}),
          remoteUser: str(body.remoteUser, NAME_MAX) || DEFAULT_REMOTE_USER,
          ...(repos?.length ? { repos } : {}),
          ...(typeof body.autoInstallDeps === 'boolean' ? { autoInstallDeps: body.autoInstallDeps } : {}),
        };
    const c = computerOf(await api.post('/computers', payload));
    if (c) this.replace(c);
    return this.host.toast(`🖥️ ${by} made the Droid Computer ${name}`), console.log(`  ${by} made the Droid Computer ${name}${environmentId ? ' from an Environment' : ''}`), this.host.pollSoon(), { computer: c ?? null };
  }
  private async bulk({ api, json, by }: FactoryRequest) {
    const body = await json<Record<string, unknown>>();
    const quantity = Number(body.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > BULK_MAX) throw badRequest(`Make 1 to ${BULK_MAX} computers at a time`);
    const namePrefix = str(body.namePrefix, 100);
    if (!NAME_PREFIX.test(namePrefix) || namePrefix.length > 58) throw badRequest('The name prefix is lower-case letters, digits and hyphens, starting with a letter (at most 58)');
    const repos = reposOf(body.repos);
    const provider = str(body.provider, 40);
    const r = await api.post<{ computers?: unknown[]; error?: { message?: unknown } }>('/computers/bulk', {
      quantity,
      namePrefix,
      ...(provider ? { provider } : {}),
      ...(repos?.length ? { repos } : {}),
      ...(typeof body.autoInstallDeps === 'boolean' ? { autoInstallDeps: body.autoInstallDeps } : {}),
    });
    const made = (Array.isArray(r?.computers) ? r.computers : []).map(computerOf).filter((c): c is FactoryComputer => !!c);
    for (const c of made) this.replace(c);
    const error = typeof r?.error?.message === 'string' ? r.error.message.slice(0, 400) : undefined;
    if (made.length) void (this.host.toast(`🖥️ ${by} made ${plural(made.length, 'Droid Computer')} (${namePrefix}-…)`), console.log(`  ${by} made ${plural(made.length, 'Droid Computer')} named ${namePrefix}-…`));
    return this.host.pollSoon(), { computers: made, requested: quantity, ...(error ? { error } : {}) };
  }
  private async update({ api, params, json }: FactoryRequest) {
    const body = await json<Record<string, unknown>>();
    const patch: { name?: string; remoteUser?: string } = {};
    if (body.name !== undefined) patch.name = nameOf(body.name);
    if (body.remoteUser !== undefined) {
      const u = str(body.remoteUser, 200);
      if (!u || u.length > NAME_MAX) throw badRequest(`The remote user is 1 to ${NAME_MAX} characters`);
      patch.remoteUser = u;
    }
    if (!Object.keys(patch).length) throw badRequest('Nothing to change');
    const c = computerOf(await api.patch(`/computers/${enc(params.id)}`, patch));
    if (c) this.replace(c);
    return this.host.pollSoon(), { computer: c ?? null };
  }
  private async remove({ api, params, json, query, by }: FactoryRequest) {
    const confirm = str((await json<{ confirm?: unknown }>()).confirm ?? query.get('confirm'), 200);
    const c = this.known(params.id) ?? computerOf(await api.get(`/computers/${enc(params.id)}`));
    if (!c) throw notFound('No such computer');
    if (confirm !== c.name) throw badRequest(`Type the computer’s name, ${c.name}, to delete it`);
    void (await api.delete(`/computers/${enc(params.id)}`), this.forget(c.id), this.host.toast(`🗑️ ${by} deleted the Droid Computer ${c.name}`), console.log(`  ${by} deleted the Droid Computer ${c.name}`));
    return this.host.pollSoon(), { deleted: c.id };
  }
  private known = (id: string) => this.slice.items.find((c) => c.id === id) ?? this.slice.instances.find((c) => c.id === id);
  track = (c: FactoryComputer) => this.replace(c);
  forget(id: string) {
    const { [id]: _g, ...metrics } = this.slice.metrics;
    const { [id]: _w, ...waking } = this.slice.waking;
    this.set({ items: this.slice.items.filter((x) => x.id !== id), instances: this.slice.instances.filter((x) => x.id !== id), metrics, waking, here: this.slice.here === id ? undefined : this.slice.here });
  }
  private replace(c: FactoryComputer) {
    const key = c.unlisted ? 'instances' : 'items';
    const list = this.slice[key];
    const next = list.some((x) => x.id === c.id) ? list.map((x) => (x.id === c.id ? { ...x, ...c } : x)) : [...list, c];
    const items = key === 'items' ? next : this.slice.items.filter((x) => x.id !== c.id);
    const instances = key === 'instances' ? next : this.slice.instances.filter((x) => x.id !== c.id);
    this.set({ items, instances, here: hereOf(items, this.hostNames) });
  }
}
