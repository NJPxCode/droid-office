import { Readable } from 'node:stream';
import {
  WIKI_DEFAULT_MODEL,
  WIKI_HISTORY_MAX,
  WIKI_PRIVACY,
  WIKI_SEARCH_LIMIT,
  emptyWiki,
  isModelId,
  sameRepo,
  wikiHitOf,
  wikiPageOf,
  wikiRepoOf,
  wikiRunDetailOf,
  wikiRunOf,
  type FactoryWikiFloor,
  type FactoryWikiPage,
  type FactoryWikiRun,
  type FactoryWikiRunDetail,
  type FactoryWikiState,
} from '../../shared/factory-wiki.js';
import { redact } from '../jira.js';
import { FACTORY_API, FactoryError, type FactoryApi } from './api.js';
import { FactoryDownload, HttpError, SliceFeature, badRequest, notFound, str, type FactoryRoute, type FeatureHost } from './feature.js';
import { WikiRunner, type WikiFloorDef, type WikiRunnerOptions } from './wiki-run.js';
const PAGE_CACHE = 400;
const HISTORY_FLOORS = 12;
const LINES_MS = 1000;
const AFTER_UPLOAD_MS = 20_000;
const enc = encodeURIComponent;
export type WikiOptions = { floors?: () => WikiFloorDef[]; key?: () => string | undefined; runner?: Omit<WikiRunnerOptions, 'onChange' | 'onEnd'>; fetchImpl?: typeof fetch; base?: string; now?: () => number };
class Lru<V> {
  private map = new Map<string, V>();
  constructor(private max: number) {}
  get(k: string): V | undefined {
    const v = this.map.get(k);
    if (v !== undefined) void (this.map.delete(k), this.map.set(k, v));
    return v;
  }
  set(k: string, v: V) {
    void (this.map.delete(k), this.map.set(k, v));
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
  dropWhere = (fn: (k: string) => boolean) => {
    for (const k of [...this.map.keys()]) if (fn(k)) this.map.delete(k);
  };
  clear = () => this.map.clear();
}
const runsOf = (raw: unknown): FactoryWikiRun[] => {
  const list = raw && typeof raw === 'object' ? (raw as { wikiRuns?: unknown }).wikiRuns : undefined;
  return (Array.isArray(list) ? list : [])
    .map(wikiRunOf)
    .filter((w): w is FactoryWikiRun => !!w)
    .sort((a, b) => b.createdAt - a.createdAt);
};
export class WikiFeature extends SliceFeature<'wiki'> {
  readonly interval = 5 * 60_000;
  readonly fastInterval = 60_000;
  readonly runner?: WikiRunner;
  private opts: WikiOptions;
  private now: () => number;
  private pages = new Lru<FactoryWikiPage>(PAGE_CACHE);
  private trees = new Lru<FactoryWikiRunDetail>(64);
  private histories = new Map<string, { repoUrl: string; runs: FactoryWikiRun[]; fetchedAt: number; noAccess?: string }>();
  private linesTimer?: ReturnType<typeof setTimeout>;
  private afterUpload?: ReturnType<typeof setTimeout>;
  readonly routes: readonly FactoryRoute[] = [
    {
      method: 'GET',
      path: '/upload-access',
      handle: async ({ api, query }) => {
        const repoUrl = query.get('repoUrl')?.trim();
        if (!repoUrl) throw badRequest('Say which repository: ?repoUrl=https://github.com/owner/repo');
        return { allowed: (await api.get<{ allowed?: unknown }>('/wiki/upload-access', { repoUrl }))?.allowed === true };
      },
    },
    {
      method: 'GET',
      path: '/floor',
      handle: async ({ api, query }) => {
        const floor = this.floor(query.get('floor') ?? '');
        return await this.readHistory(api, floor, true), this.host.changed(), this.floorState(floor);
      },
    },
    { method: 'GET', path: '/runs/:id', handle: ({ api, params }) => this.run(api, params.id) },
    {
      method: 'GET',
      path: '/runs/:id/pages/:page',
      handle: async ({ api, params }) => {
        const key = `${params.id}/${params.page}`;
        const cached = this.pages.get(key);
        if (cached) return cached;
        const page = wikiPageOf(await api.get(`/wiki/${enc(params.id)}/pages/${enc(params.page)}`));
        if (!page) throw notFound('Factory sent no page');
        return this.pages.set(key, page), page;
      },
    },
    {
      method: 'GET',
      path: '/runs/:id/search',
      handle: async ({ api, params, query }) => {
        const q = (query.get('q') ?? '').trim().slice(0, 200);
        if (!q) throw badRequest('Say what to look for: ?q=');
        const r = await api.get<{ results?: unknown[] }>(`/wiki/${enc(params.id)}/search`, { q, limit: Math.max(1, Math.min(WIKI_SEARCH_LIMIT, Number(query.get('limit')) || WIKI_SEARCH_LIMIT)) });
        return { results: (Array.isArray(r?.results) ? r.results : []).map(wikiHitOf).filter(Boolean) };
      },
    },
    { method: 'GET', path: '/runs/:id/export', handle: ({ params }) => this.export(params.id) },
    {
      method: 'POST',
      path: '/runs/:id/privacy',
      handle: async ({ api, params, json, by }) => {
        const body = await json<{ privacyLevel?: unknown }>();
        const level = WIKI_PRIVACY.find((p) => p === body.privacyLevel);
        if (!level) throw badRequest(`privacyLevel is one of ${WIKI_PRIVACY.join(', ')}`);
        void (await api.post(`/wiki/${enc(params.id)}/privacy`, { privacyLevel: level }), this.trees.dropWhere((k) => k === params.id), this.patchRun(params.id, { privacyLevel: level }));
        return this.host.toast(`📚 ${by} made the AutoWiki ${level === 'private' ? 'private' : 'visible to the organization'}`), this.host.pollSoon(), { privacyLevel: level };
      },
    },
    {
      method: 'DELETE',
      path: '/runs/:id',
      handle: async ({ api, params, by }) => (await api.delete(`/wiki/${enc(params.id)}`), this.forgetRun(params.id), this.host.toast(`📚 ${by} deleted an AutoWiki run`), this.host.pollSoon(), { deleted: true }),
    },
    {
      method: 'POST',
      path: '/generate',
      handle: async ({ json, by }) => {
        const body = await json<{ floor?: unknown; model?: unknown }>();
        const floor = this.floor(str(body.floor, 64));
        const where = wikiRepoOf(floor.repo);
        if ('why' in where) throw new HttpError(409, where.why);
        if (!this.runner) throw new HttpError(409, 'This office can’t run /wiki.');
        const key = this.opts.key?.();
        if (!key) throw new HttpError(409, 'The office’s Factory key isn’t usable now. Check it in ⚙️ Settings → Connections.');
        const id = body.model === undefined || body.model === '' ? WIKI_DEFAULT_MODEL : body.model;
        if (!isModelId(id)) throw badRequest('model is a Droid model id, like glm-5.3-flash');
        const models = await this.runner.models();
        const model = models.length ? models.find((m) => m.id === id) : { id, name: id };
        if (!model) throw badRequest(`The office’s Droid has no model ${id}`);
        const job = this.runner.start(floor, by, key, model);
        return this.host.toast(`📚 ${by} started writing ${floor.name}’s AutoWiki with ${model.name}`), { job };
      },
    },
    {
      method: 'GET',
      path: '/models',
      handle: async () => {
        const models = (await this.runner?.models()) ?? [];
        return { models, default: models.length && !models.some((m) => m.id === WIKI_DEFAULT_MODEL) ? models[0].id : WIKI_DEFAULT_MODEL };
      },
    },
    {
      method: 'POST',
      path: '/cancel',
      handle: async ({ json, by }) => {
        const floor = this.floor(str((await json<{ floor?: unknown }>()).floor, 64));
        if (!this.runner?.cancel(floor.id, by)) throw new HttpError(409, 'No /wiki run to stop on this floor.');
        return { cancelled: true };
      },
    },
  ];
  constructor(host: FeatureHost, opts: WikiOptions = {}) {
    super('wiki', host, emptyWiki);
    void ((this.opts = opts), (this.now = opts.now ?? Date.now));
    if (opts.runner)
      this.runner = new WikiRunner({
        ...opts.runner,
        onChange: (_f, what) => this.jobChanged(what),
        onEnd: (_f, job) => {
          if (job.state !== 'done') return;
          this.host.pollSoon();
          if (this.afterUpload) clearTimeout(this.afterUpload);
          (this.afterUpload = setTimeout(() => this.host.pollSoon(), AFTER_UPLOAD_MS)).unref?.();
        },
      });
  }
  private floors(): WikiFloorDef[] {
    const list = this.opts.floors?.() ?? [];
    for (const f of list) this.runner?.adopt(f);
    return list;
  }
  private floor(id: string): WikiFloorDef {
    const f = id ? this.floors().find((x) => x.id === id) : undefined;
    if (!f) throw notFound('No such floor');
    return f;
  }
  busy = (): boolean => !!this.runner?.busy();
  state = (): FactoryWikiState => {
    const floors: Record<string, FactoryWikiFloor> = {};
    for (const f of this.floors()) floors[f.id] = this.floorState(f);
    return { ...this.slice, floors };
  };
  private floorState(f: WikiFloorDef): FactoryWikiFloor {
    const where = wikiRepoOf(f.repo);
    const job = this.runner?.job(f.id);
    const out: FactoryWikiFloor = { history: [], fetchedAt: 0, ...(job ? { job } : {}) };
    if ('why' in where) return { ...out, why: where.why };
    const latest = this.slice.runs.find((r) => sameRepo(r.repoUrl, where.repoUrl));
    const h = this.histories.get(f.id);
    const history = h && sameRepo(h.repoUrl, where.repoUrl) ? h : undefined;
    const newest = [latest, history?.runs[0]].filter((r): r is FactoryWikiRun => !!r).sort((a, b) => b.createdAt - a.createdAt)[0];
    const withModel = (r: FactoryWikiRun): FactoryWikiRun => {
      const m = r.model ? undefined : this.runner?.modelOf(f, r.id);
      return m ? { ...r, model: m.model } : r;
    };
    return {
      ...out,
      repoUrl: latest?.repoUrl ?? where.repoUrl,
      ...(newest ? { latest: withModel(newest) } : {}),
      history: (history?.runs ?? []).map(withModel),
      fetchedAt: history?.fetchedAt ?? 0,
      ...(history?.noAccess ? { noAccess: history.noAccess } : {}),
    };
  }
  private async readHistory(api: FactoryApi, f: WikiFloorDef, force: boolean) {
    const where = wikiRepoOf(f.repo);
    if ('why' in where) return;
    const latest = this.slice.runs.find((r) => sameRepo(r.repoUrl, where.repoUrl));
    const known = this.histories.get(f.id);
    if (!force && !latest && !known?.runs.length) return;
    const repoUrl = latest?.repoUrl ?? where.repoUrl;
    try {
      this.histories.set(f.id, { repoUrl, runs: runsOf(await api.get(`/wiki/history/${enc(repoUrl)}`)).slice(0, WIKI_HISTORY_MAX), fetchedAt: this.now() });
    } catch (err) {
      if (!(err instanceof FactoryError) || err.status !== 403) throw err;
      this.histories.set(f.id, { repoUrl, runs: [], fetchedAt: this.now(), noAccess: err.detail || err.message });
    }
  }
  async poll(api: FactoryApi): Promise<void> {
    const runs = runsOf(await api.wikiRuns());
    this.slice = { ...this.slice, runs };
    const failed: string[] = [];
    await Promise.all(
      this.floors()
        .slice(0, HISTORY_FLOORS)
        .map((f) =>
          this.readHistory(api, f, false).catch((err: Error) => {
            if (err instanceof FactoryError && err.status === 401) throw err;
            failed.push(`${f.name}: ${err.message}`);
          }),
        ),
    );
    this.set({ runs, fetchedAt: this.now(), error: failed.length ? `Couldn’t read the history of ${failed.join('; ')}` : undefined });
  }
  reset() {
    void (this.histories.clear(), this.pages.clear(), this.trees.clear());
    super.reset();
  }
  private async run(api: FactoryApi, id: string): Promise<FactoryWikiRunDetail> {
    const cached = this.trees.get(id);
    if (cached) return cached;
    const run = wikiRunDetailOf(await api.get(`/wiki/${enc(id)}`));
    if (!run) throw notFound('Factory sent no run');
    return this.trees.set(id, run), run;
  }
  private async export(id: string): Promise<FactoryDownload> {
    const key = this.opts.key?.();
    if (!key) throw new HttpError(409, 'The office’s Factory key isn’t usable now.');
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const url = new URL(`/api/v0/wiki/${enc(id)}/export`, this.opts.base ?? FACTORY_API);
    const scrub = (s: string) => redact(s, [key]);
    const get = async (u: URL | string, auth: boolean) => {
      try {
        return await fetchImpl(u, { headers: auth ? { authorization: `Bearer ${key}`, accept: 'application/zip, application/json' } : {}, redirect: auth ? 'manual' : 'follow', signal: AbortSignal.timeout(120_000) });
      } catch (err) {
        throw new FactoryError(scrub(`Couldn’t reach Factory for the export (${(err as Error).message}).`), 0);
      }
    };
    let res = await get(url, true);
    const to = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && to) res = await get(new URL(to, url), false);
    if (!res.ok) {
      const b = (await res.json().catch(() => null)) as { detail?: unknown; title?: unknown } | null;
      const said = typeof b?.detail === 'string' ? b.detail : typeof b?.title === 'string' ? b.title : '';
      throw new FactoryError(scrub(said ? `${said} (${res.status})` : `Factory answered ${res.status} for the export.`), res.status);
    }
    if (/json/i.test(res.headers.get('content-type') ?? '')) {
      const b = (await res.json().catch(() => null)) as { url?: unknown } | null;
      if (typeof b?.url !== 'string' || !/^https:\/\//.test(b.url)) throw new HttpError(502, 'Factory sent no export to download.');
      res = await get(b.url, false);
      if (!res.ok) throw new HttpError(502, `The export’s download answered ${res.status}.`);
    }
    if (!res.body) throw new HttpError(502, 'Factory sent an empty export.');
    const size = Number(res.headers.get('content-length'));
    const run = this.slice.runs.find((r) => r.id === id) ?? [...this.histories.values()].flatMap((h) => h.runs).find((r) => r.id === id);
    return new FactoryDownload(
      `${(run?.repo ?? 'autowiki').replace(/\//g, '-')}-wiki${run?.commitHash ? `-${run.commitHash.slice(0, 7)}` : ''}.zip`,
      'application/zip',
      Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>),
      Number.isFinite(size) && size > 0 ? size : undefined,
    );
  }
  private patchRun(id: string, patch: Partial<FactoryWikiRun>) {
    const fix = (list: FactoryWikiRun[]) => list.map((r) => (r.id === id ? { ...r, ...patch } : r));
    for (const [k, h] of this.histories) this.histories.set(k, { ...h, runs: fix(h.runs) });
    this.set({ runs: fix(this.slice.runs) });
  }
  private forgetRun(id: string) {
    for (const [k, h] of this.histories) this.histories.set(k, { ...h, runs: h.runs.filter((r) => r.id !== id) });
    void (this.pages.dropWhere((k) => k.startsWith(`${id}/`)), this.trees.dropWhere((k) => k === id), this.set({ runs: this.slice.runs.filter((r) => r.id !== id) }));
  }
  private jobChanged(what: 'state' | 'lines') {
    if (what === 'state') {
      if (this.linesTimer) void (clearTimeout(this.linesTimer), (this.linesTimer = undefined));
      return void this.host.changed();
    }
    if (!this.linesTimer) (this.linesTimer = setTimeout(() => ((this.linesTimer = undefined), this.host.changed()), LINES_MS)).unref?.();
  }
  stop() {
    this.runner?.stopAll();
    if (this.linesTimer) clearTimeout(this.linesTimer);
    if (this.afterUpload) clearTimeout(this.afterUpload);
  }
}
