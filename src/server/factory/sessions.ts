import path from 'node:path';
import {
  SESSIONS_KEPT,
  SESSIONS_LIMIT,
  SESSION_AUTONOMY,
  SESSION_EFFORTS,
  SESSION_IMAGE_TYPES,
  SESSION_MODES,
  emptySessions,
  messageOf,
  sessionOf,
  type FactoryMessage,
  type FactoryOfficeSession,
  type FactorySession,
} from '../../shared/factory-sessions.js';
import { FactoryError, type FactoryApi } from './api.js';
import { CreditLedger } from './credits.js';
import { HttpError, SliceFeature, badRequest, notFound, str, type FactoryRoute, type FeatureHost } from './feature.js';
import { NEW_SESSION_MS, alreadyGone, isMissing, whileNew, type NewSessionOptions } from './new-session.js';
export type OfficeSessionRef = { sessionId: string; workerId: string; name: string; floor?: string; color?: string; working?: boolean; createdAt?: number };
export type SessionsOptions = { dataDir?: string; officeSessions?: () => OfficeSessionRef[]; now?: () => number; retry?: Omit<NewSessionOptions, 'now'> };
const DETAIL_CONCURRENCY = 3;
const DETAIL_BUDGET = 24;
const RUNNING_STALE_MS = 15_000;
const WORKING_STALE_MS = 60_000;
const PAGE2_MS = 10 * 60_000;
const FAILED_MS = 2 * 60_000;
const MISSING_MS = 15 * 60_000;
const MESSAGE_BODY_MAX = 16 * 1024 * 1024;
const IMAGES_MAX = 6;
const TEXT_MAX = 100_000;
const NOT_YET = 'Factory can’t find that session yet: it was only just made. Try again in a few seconds.';
const enc = encodeURIComponent;
const listOf = (r: { sessions?: unknown[] } | undefined) => (Array.isArray(r?.sessions) ? r.sessions : []).map(sessionOf).filter((s): s is FactorySession => !!s);
const live = (s: { status: string }) => s.status === 'running' || s.status === 'pending';
function oneOf<T extends string>(v: unknown, allowed: readonly T[], what: string): T | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T;
  throw badRequest(`${what} is one of ${allowed.join(', ')}`);
}
function settingsOf(body: Record<string, unknown>): Record<string, string> {
  const model = str(body.model, 200);
  if (model && /[\s\p{Cc}]/u.test(model)) throw badRequest('That isn’t a model id');
  return Object.fromEntries(
    Object.entries({
      model: model || undefined,
      reasoningEffort: oneOf(body.reasoningEffort, SESSION_EFFORTS, 'reasoningEffort'),
      interactionMode: oneOf(body.interactionMode, SESSION_MODES, 'interactionMode'),
      autonomyLevel: oneOf(body.autonomyLevel, SESSION_AUTONOMY, 'autonomyLevel'),
    }).filter((e): e is [string, string] => !!e[1]),
  );
}
function messageBody(body: Record<string, unknown>, field = 'text'): { text: string; images?: { type: 'base64'; data: string; mediaType: string }[] } | undefined {
  const text = typeof body[field] === 'string' ? (body[field] as string).slice(0, TEXT_MAX) : '';
  const raw = Array.isArray(body.images) ? body.images : [];
  if (raw.length > IMAGES_MAX) throw badRequest(`At most ${IMAGES_MAX} pictures`);
  const images = raw.map((i) => {
    const o = (i && typeof i === 'object' ? i : {}) as { data?: unknown; mediaType?: unknown };
    const mediaType = oneOf(o.mediaType, SESSION_IMAGE_TYPES, 'mediaType');
    if (!mediaType || typeof o.data !== 'string' || !o.data || !/^[A-Za-z0-9+/=\s]+$/.test(o.data)) throw badRequest('A picture is {data: base64, mediaType}');
    return { type: 'base64' as const, data: o.data.replace(/\s+/g, ''), mediaType };
  });
  return !text.trim() && !images.length ? undefined : { text: text.trim() ? text : '(see the picture)', ...(images.length ? { images } : {}) };
}
export class SessionsFeature extends SliceFeature<'sessions'> {
  readonly interval = 90_000;
  readonly fastInterval = 20_000;
  private opts: SessionsOptions;
  private now: () => number;
  private details = new Map<string, { session: FactorySession; at: number }>();
  private failedUntil = new Map<string, number>();
  private page2?: { at: number; items: FactorySession[]; hasMore: boolean };
  private listed: FactorySession[] = [];
  private refresh = new Set<string>();
  private sent = new Map<string, symbol>();
  private generation = 0;
  private deleted = new Set<string>();
  private madeHere = new Map<string, number>();
  readonly ledger: CreditLedger;
  readonly routes: readonly FactoryRoute[] = [
    {
      method: 'GET',
      path: '',
      handle: async ({ api, query }) => {
        const gen = this.generation;
        const limit = Number(query.get('limit') ?? SESSIONS_LIMIT);
        const r = await api.sessions(Number.isFinite(limit) ? limit : SESSIONS_LIMIT, query.get('cursor') || undefined);
        return { sessions: this.listPage(r, gen), hasMore: !!r?.pagination?.hasMore, nextCursor: r?.pagination?.nextCursor ?? undefined };
      },
    },
    {
      method: 'POST',
      path: '',
      bodyMax: MESSAGE_BODY_MAX,
      handle: async ({ api, json, by }) => {
        const body = (await json<Record<string, unknown>>()) ?? {};
        const computerId = str(body.computerId, 200);
        if (!computerId) throw badRequest('Say which computer (computerId)');
        const cwd = str(body.cwd, 4096);
        const settings = settingsOf(body);
        const first = messageBody(body, 'prompt');
        const session = sessionOf(await api.post<unknown>('/sessions', { computerId, ...(cwd ? { cwd } : {}), ...(Object.keys(settings).length ? { sessionSettings: settings } : {}) }));
        if (!session) throw new FactoryError('Factory started a session but didn’t say which.', 502);
        void (this.made(session.id), this.remember(session), this.host.toast(`🛰️ ${by} started a Droid session on ${str(body.computerName, 80) || 'a Factory computer'}`));
        let sent: { messageId?: string; status?: string; error?: string } = {};
        if (first)
          try {
            const r = await this.whileNew(session.id, () => api.post<{ messageId?: string; status?: string }>(`/sessions/${enc(session.id)}/messages`, first));
            void (this.markLive(session.id), (sent = { messageId: r?.messageId, status: r?.status }));
          } catch (err) {
            sent = { error: (err as Error).message };
          }
        return this.host.pollSoon(), { session: this.merged(session), ...sent };
      },
    },
    {
      method: 'GET',
      path: '/:id',
      handle: async ({ api, params }) => {
        const session = await this.readDetail(api, params.id, true);
        if (!session) throw notFound('No such session');
        void (this.publish(), this.ledger.save());
        const merged = this.merged(session);
        return { session: merged, ...(merged.credits !== undefined ? { credits: merged.credits } : {}) };
      },
    },
    {
      method: 'PATCH',
      path: '/:id',
      handle: async ({ api, params, json }) => {
        const settings = settingsOf((await json<Record<string, unknown>>()) ?? {});
        if (!Object.keys(settings).length) throw badRequest('Nothing to change');
        const session = sessionOf(await this.whileNew(params.id, () => api.patch(`/sessions/${enc(params.id)}`, { sessionSettings: settings })));
        if (!session) throw notFound('No such session');
        return this.remember(session), { session: this.merged(session) };
      },
    },
    {
      method: 'DELETE',
      path: '/:id',
      handle: async ({ api, params, by }) => {
        const asked = this.now();
        try {
          await this.whileNew(params.id, () => api.delete(`/sessions/${enc(params.id)}`));
        } catch (err) {
          if (!alreadyGone(err, this.madeAt(params.id), asked)) throw isMissing(err) ? new HttpError(409, NOT_YET) : err;
        }
        const title = this.titleOf(params.id);
        return this.forget(params.id), this.host.toast(`🗑️ ${by} deleted the Droid session ${title ? `“${title.slice(0, 60)}”` : params.id.slice(0, 8)}`), { ok: true };
      },
    },
    {
      method: 'GET',
      path: '/:id/messages',
      handle: async ({ api, params, query }) => {
        const limit = Math.max(1, Math.min(100, Math.round(Number(query.get('limit') ?? 30)) || 30));
        const role = oneOf(query.get('role') ?? undefined, ['user', 'assistant', 'tool'] as const, 'role');
        const r = await api.get<{ messages?: unknown[]; pagination?: { hasMore?: boolean; nextCursor?: string | null } }>(`/sessions/${enc(params.id)}/messages`, { limit, cursor: query.get('cursor') || undefined, role });
        const messages = (Array.isArray(r?.messages) ? r.messages : [])
          .map(messageOf)
          .filter((m): m is FactoryMessage => !!m)
          .sort((a, b) => (a.seq !== undefined && b.seq !== undefined ? a.seq - b.seq : a.createdAt - b.createdAt));
        const more = !!r?.pagination?.hasMore && !!r.pagination.nextCursor;
        return { messages, hasMore: more, ...(more ? { nextCursor: r.pagination!.nextCursor } : {}) };
      },
    },
    {
      method: 'POST',
      path: '/:id/messages',
      bodyMax: MESSAGE_BODY_MAX,
      handle: async ({ api, params, json }) => {
        const msg = messageBody((await json<Record<string, unknown>>()) ?? {});
        if (!msg) throw badRequest('Say something (text) or attach a picture');
        const r = await this.whileNew(params.id, () => api.post<{ messageId?: string; status?: string; recipientDroidStatus?: string }>(`/sessions/${enc(params.id)}/messages`, msg));
        return this.markLive(params.id), this.host.pollSoon(), { messageId: r?.messageId, status: r?.status, ...(r?.recipientDroidStatus ? { queued: r.recipientDroidStatus === 'running' } : {}) };
      },
    },
    {
      method: 'POST',
      path: '/:id/interrupt',
      handle: async ({ api, params }) => {
        const r = await this.whileNew(params.id, () => api.post<{ status?: string }>(`/sessions/${enc(params.id)}/interrupt`, {}));
        const d = this.details.get(params.id);
        this.sent.delete(params.id);
        if (d && r?.status) d.session = { ...d.session, status: r.status };
        return this.publish(), this.host.pollSoon(), { status: r?.status ?? 'idle' };
      },
    },
    {
      method: 'GET',
      path: '/:id/children',
      handle: async ({ api, params }) => ({ sessions: this.listPage(await api.get<{ sessions?: unknown[] }>(`/sessions/${enc(params.id)}/children`, { includeArtifacts: true }), this.generation) }),
    },
  ];
  constructor(host: FeatureHost, opts: SessionsOptions = {}) {
    super('sessions', host, emptySessions);
    void ((this.opts = opts), (this.now = opts.now ?? Date.now));
    this.ledger = new CreditLedger(opts.dataDir ? path.join(opts.dataDir, 'factory-credits.json') : undefined, this.now, () => new Set(opts.officeSessions?.().map((o) => o.sessionId)));
    this.slice = { ...this.slice, credits: this.ledger.summary() };
  }
  busy = (): boolean => this.slice.items.some((s) => live(s) && !!s.computerId);
  async poll(api: FactoryApi): Promise<void> {
    if (!this.slice.fetchedAt) this.publish();
    const r1 = await api.sessions(SESSIONS_LIMIT);
    const now = this.now();
    const first = listOf(r1);
    let items = first;
    let freshPage2 = false;
    let hasMore = !!r1?.pagination?.hasMore;
    const cursor = r1?.pagination?.nextCursor;
    if (hasMore && cursor) {
      if (!this.page2 || now - this.page2.at > PAGE2_MS)
        try {
          const r2 = await api.sessions(SESSIONS_LIMIT, cursor);
          void ((this.page2 = { at: now, items: listOf(r2), hasMore: !!r2?.pagination?.hasMore }), (freshPage2 = true));
        } catch (err) {
          if (err instanceof FactoryError && err.status === 401) throw err;
        }
      if (this.page2) {
        const ids = new Set(items.map((s) => s.id));
        void ((items = [...items, ...this.page2.items.filter((s) => !ids.has(s.id))].slice(0, SESSIONS_KEPT)), (hasMore = this.page2.hasMore));
      }
    } else this.page2 = undefined;
    const observations = new Map<string, FactorySession>();
    for (const s of freshPage2 && this.page2 ? [...first, ...this.page2.items] : first) if (s.credits !== undefined && s.credits > (observations.get(s.id)?.credits ?? -1)) observations.set(s.id, s);
    const prev = new Map(this.listed.map((s) => [s.id, s.updatedAt]));
    const ids = new Set(items.map((s) => s.id));
    for (const id of this.refresh) if (!ids.has(id)) this.refresh.delete(id);
    for (const id of this.sent.keys()) if (!ids.has(id) && prev.has(id)) this.sent.delete(id);
    for (const s of items) if (s.updatedAt > (prev.get(s.id) ?? Infinity)) this.refresh.add(s.id);
    void ((this.listed = items), this.publish({ fetchedAt: now, error: undefined, hasMore }), await this.readDetails(api, observations));
    for (const s of observations.values()) if (!this.deleted.has(s.id)) this.observeCredits(s);
    void (this.publish(), this.ledger.save());
  }
  reset() {
    void (this.generation++, this.details.clear(), this.failedUntil.clear(), this.refresh.clear(), this.sent.clear(), this.deleted.clear(), this.madeHere.clear(), (this.page2 = undefined), (this.listed = []));
    this.ledger.reset();
    super.reset();
  }
  due(): string[] {
    const now = this.now();
    const office = new Map((this.opts.officeSessions?.() ?? []).map((o) => [o.sessionId, o]));
    const wanted: { id: string; rank: number; updatedAt: number }[] = [];
    const consider = (id: string, s?: FactorySession) => {
      if (this.deleted.has(id) || (this.failedUntil.get(id) ?? 0) > now) return;
      const d = this.details.get(id);
      const ours = office.get(id);
      const running = (s && live(s)) || (d && live(d.session));
      const requested = this.sent.has(id) || this.refresh.has(id);
      if (!requested && !ours && !running && s?.status === 'idle' && s.credits !== undefined) return;
      const listedAt = s?.updatedAt;
      const stale = !d || (listedAt !== undefined && listedAt > d.session.updatedAt) || (!!running && now - d.at >= RUNNING_STALE_MS) || (!!ours?.working && now - d.at >= WORKING_STALE_MS);
      if (stale || requested) wanted.push({ id, rank: running || this.sent.has(id) ? 0 : ours ? 1 : 2, updatedAt: listedAt ?? d?.session.updatedAt ?? 0 });
    };
    const listed = new Set<string>();
    for (const s of this.listed) void (listed.add(s.id), consider(s.id, s));
    for (const id of office.keys()) if (!listed.has(id)) consider(id);
    const offList = new Set(this.sent.keys());
    for (const [id, d] of this.details) if (live(d.session)) offList.add(id);
    for (const id of offList) if (!listed.has(id) && !office.has(id)) consider(id);
    return wanted
      .sort((a, b) => a.rank - b.rank || b.updatedAt - a.updatedAt)
      .slice(0, DETAIL_BUDGET)
      .map((w) => w.id);
  }
  private async readDetails(api: FactoryApi, observations: Map<string, FactorySession>) {
    const queue = this.due();
    let rejected: FactoryError | undefined;
    const worker = async () => {
      for (let id = queue.shift(); id && !rejected; id = queue.shift()) {
        try {
          await this.readDetail(api, id, false, observations.get(id));
        } catch (err) {
          if (err instanceof FactoryError && err.status === 401) rejected = err;
        }
        this.publish();
      }
    };
    await Promise.all(Array.from({ length: DETAIL_CONCURRENCY }, worker));
    if (rejected) throw rejected;
  }
  forget(id: string) {
    void (this.deleted.add(id), this.sent.delete(id), this.refresh.delete(id), this.details.delete(id), this.madeHere.delete(id), this.publish());
  }
  private made(id: string) {
    const now = this.now();
    for (const [k, at] of this.madeHere) if (now - at >= NEW_SESSION_MS) this.madeHere.delete(k);
    this.madeHere.set(id, now);
  }
  madeAt = (id: string): number | undefined =>
    (this.madeHere.get(id) ?? this.opts.officeSessions?.().find((o) => o.sessionId === id)?.createdAt ?? this.details.get(id)?.session.createdAt ?? this.listed.find((s) => s.id === id)?.createdAt) || undefined;
  private whileNew = <T>(id: string, call: () => Promise<T>): Promise<T> => whileNew(this.madeAt(id), call, { now: this.now, ...this.opts.retry });
  private async readDetail(api: FactoryApi, id: string, strict = false, listed?: FactorySession): Promise<FactorySession | undefined> {
    const sent = this.sent.get(id);
    try {
      const read = () => api.get(`/sessions/${enc(id)}`);
      const session = sessionOf(await (strict ? this.whileNew(id, read) : read()));
      if (!session) return void this.failedUntil.set(id, this.now() + MISSING_MS);
      this.remember(session, listed);
      if (sent === this.sent.get(id)) this.sent.delete(id);
      return this.refresh.delete(id), session;
    } catch (err) {
      const missing = err instanceof FactoryError && err.status === 404;
      this.failedUntil.set(id, this.now() + (missing ? MISSING_MS : FAILED_MS));
      if (strict && !missing) throw err;
      if (missing) {
        if (!strict && !this.listed.some((s) => s.id === id) && !this.opts.officeSessions?.().some((o) => o.sessionId === id) && alreadyGone(err, this.madeAt(id), this.now())) this.forget(id);
        return undefined;
      }
      throw err;
    }
  }
  private remember(session: FactorySession, listed?: FactorySession) {
    void (this.details.set(session.id, { session: { ...this.details.get(session.id)?.session, ...session }, at: this.now() }), this.failedUntil.delete(session.id), this.deleted.delete(session.id));
    this.observeCredits(listed && (listed.credits ?? -1) > (session.credits ?? -1) ? listed : session);
  }
  private listPage(raw: { sessions?: unknown[] } | undefined, generation: number): FactorySession[] {
    if (generation !== this.generation) throw new HttpError(409, 'The Factory connection changed. Refresh the session list.');
    const sessions = listOf(raw);
    for (const s of sessions) if (!this.deleted.has(s.id)) this.observeCredits(s);
    return this.publish(), this.ledger.save(), sessions.map((s) => this.merged(s));
  }
  private observeCredits = (s: FactorySession) => {
    if (s.credits !== undefined) this.ledger.observe(s.id, s.credits, s.updatedAt, s.title || undefined, !!s.parentId || !!this.details.get(s.id)?.session.parentId);
  };
  private markLive = (id: string) => (this.sent.set(id, Symbol()), this.failedUntil.delete(id), this.publish());
  private titleOf = (id: string) => (this.details.get(id)?.session.title || this.listed.find((s) => s.id === id)?.title) ?? undefined;
  merged(s: FactorySession): FactorySession {
    const d = this.details.get(s.id);
    const last = this.ledger.last(s.id);
    const credits = last === undefined ? s.credits : Math.max(last, s.credits ?? 0);
    if (!d) return { ...s, ...(this.sent.has(s.id) ? { status: 'running' } : {}), ...(credits !== undefined ? { credits } : {}) };
    const fresh = d.session.updatedAt >= s.updatedAt;
    return {
      ...d.session,
      ...s,
      status: this.sent.has(s.id) ? 'running' : fresh ? d.session.status : s.status,
      updatedAt: Math.max(s.updatedAt, d.session.updatedAt),
      messageCount: fresh ? d.session.messageCount : s.messageCount,
      model: s.model ?? d.session.model,
      effort: s.effort ?? d.session.effort,
      interactionMode: s.interactionMode ?? d.session.interactionMode,
      autonomyLevel: s.autonomyLevel ?? d.session.autonomyLevel,
      artifacts: s.artifacts.length ? s.artifacts : d.session.artifacts,
      ...(credits !== undefined ? { credits } : {}),
      fetchedAt: d.at,
    };
  }
  private publish(patch: Partial<ReturnType<SessionsFeature['state']>> = {}) {
    const items = this.listed.filter((s) => !this.deleted.has(s.id)).map((s) => this.merged(s));
    const listed = new Set(items.map((s) => s.id));
    for (const [id, d] of this.details) if (!listed.has(id) && !this.deleted.has(id) && d.session.createdAt > (items.at(-1)?.createdAt ?? 0) && d.session.computerId) items.unshift(this.merged(d.session));
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    const office: Record<string, FactoryOfficeSession> = {};
    for (const o of this.opts.officeSessions?.() ?? []) {
      const credits = this.ledger.last(o.sessionId);
      office[o.sessionId] = { workerId: o.workerId, name: o.name, ...(o.floor ? { floor: o.floor } : {}), ...(o.color ? { color: o.color } : {}), ...(credits !== undefined ? { credits } : {}) };
    }
    this.set({ ...patch, items, office, credits: this.ledger.summary((id) => this.titleOf(id)) });
  }
}
