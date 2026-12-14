import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FACTORY_GROUPS, FACTORY_KEYS_URL, type FactoryAccount, type FactoryCapability, type FactoryConnection, type FactoryGroup } from '../../shared/factory.js';
import { redact } from '../jira.js';
import { FACTORY_API, FactoryApi, FactoryError, fingerprint } from './api.js';
type Saved = { key: string; by: string; at: number; account?: FactoryAccount; members?: number; membersMore?: boolean; capabilities: FactoryCapability[]; checkedAt?: number; rejected?: string };
type Found = { reason?: string; users?: unknown[]; usersMore?: boolean };
export type FactoryOfficeOptions = { fetchImpl?: typeof fetch; base?: string; onChange?: () => void; now?: () => number };
const PROBES: Record<FactoryGroup, (api: FactoryApi) => Promise<Found>> = {
  computers: async (api) => {
    const ps = ((await api.providers())?.providers ?? []).filter((p): p is string => typeof p === 'string');
    return { reason: ps.length ? `Can make ${ps.join(', ')} computers` : undefined };
  },
  environments: async (api) => {
    const r = await api.get<{ environments?: unknown[] }>('/environments');
    const n = Array.isArray(r?.environments) ? r.environments.length : 0;
    return { reason: n ? `${n} ${n === 1 ? 'Environment' : 'Environments'}` : 'No Environments yet' };
  },
  sessions: async (api) => (await api.sessions(1), {}),
  ci: async (api) => {
    const c = (await api.ciOwners())?.integration?.connected;
    return { reason: c === false ? 'GitHub isn’t connected to Factory yet' : c ? 'GitHub connected' : undefined };
  },
  wiki: async (api) => (await api.wikiRuns(), {}),
  organization: async (api) => {
    const r = await api.users();
    const users = Array.isArray(r?.users) ? r.users : [];
    return { reason: `${users.length}${r?.pagination?.hasMore ? '+' : ''} ${users.length === 1 ? 'member' : 'members'}`, users, usersMore: !!r?.pagination?.hasMore };
  },
  serviceAccounts: async (api) => (await api.serviceAccounts(), {}),
};
export function capabilityFromError(group: FactoryGroup, err: unknown, at: number): FactoryCapability {
  const e = err instanceof FactoryError ? err : new FactoryError((err as Error)?.message ?? 'Something went wrong', 0);
  const base = { group, httpStatus: e.status, checkedAt: at, ...(e.detail ? { detail: e.detail } : {}) };
  if (e.status === 402) return { ...base, status: 'denied', reason: /team/i.test(e.detail) ? 'Needs a Teams plan' : 'Needs another Factory plan' };
  if (e.status === 403) return { ...base, status: 'denied', reason: 'The key’s account isn’t allowed to' };
  if (e.status === 401) return { ...base, status: 'denied', reason: 'Key rejected' };
  return e.status === 404 ? { ...base, status: 'denied', reason: 'Not available to this account' } : { ...base, status: 'error', reason: e.message };
}
export function accountOf(users: unknown[], computers: unknown[]): FactoryAccount | undefined {
  const list = users.filter((u): u is Record<string, unknown> => !!u && typeof u === 'object' && typeof (u as { id?: unknown }).id === 'string');
  const acct = (u: Record<string, unknown>): FactoryAccount => ({
    id: String(u.id),
    name: [u.firstName, u.lastName].filter((s) => typeof s === 'string' && s.trim()).join(' ') || (typeof u.email === 'string' ? u.email : '') || 'Unknown',
    ...(typeof u.email === 'string' ? { email: u.email } : {}),
  });
  for (const c of computers) {
    if (!c || typeof c !== 'object') continue;
    const { ownerId, ownerPrincipalKind } = c as { ownerId?: unknown; ownerPrincipalKind?: unknown };
    if (ownerPrincipalKind !== undefined && ownerPrincipalKind !== 'human') continue;
    const u = list.find((x) => x.id === ownerId);
    if (u) return acct(u);
  }
  return list.length === 1 ? acct(list[0]) : undefined;
}
const checking = (group: FactoryGroup): FactoryCapability => ({ group, status: 'checking' });
const withCap = (caps: FactoryCapability[], cap: FactoryCapability) => [...caps.filter((c) => c.group !== cap.group), cap];
export class FactoryOffice {
  readonly file: string;
  private opts: FactoryOfficeOptions;
  private saved?: Saved;
  private api?: FactoryApi;
  private checkRun?: Promise<void>;
  private pending = new Set<FactoryGroup>();
  private generation = 0;
  private attempts = 0;
  private now: () => number;
  constructor(dataDir: string, opts: FactoryOfficeOptions = {}) {
    void ((this.opts = opts), (this.file = path.join(dataDir, 'factory.json')), (this.now = opts.now ?? Date.now), this.restore());
  }
  set onChange(fn: (() => void) | undefined) {
    this.opts.onChange = fn;
  }
  connection(): FactoryConnection {
    const s = this.saved;
    if (!s) return { connected: false, capabilities: [] };
    return {
      connected: true,
      fingerprint: fingerprint(s.key),
      by: s.by,
      at: s.at,
      capabilities: FACTORY_GROUPS.map((g) => (this.pending.has(g.id) ? undefined : s.capabilities.find((c) => c.group === g.id)) ?? checking(g.id)),
      ...(s.account ? { account: s.account } : {}),
      ...(s.members !== undefined ? { members: s.members } : {}),
      ...(s.membersMore ? { membersMore: true } : {}),
      ...(s.checkedAt ? { checkedAt: s.checkedAt } : {}),
      ...(this.pending.size ? { checking: true } : {}),
      ...(s.rejected ? { rejected: s.rejected } : {}),
    };
  }
  client = (): FactoryApi | undefined => (this.saved && !this.saved.rejected ? this.api : undefined);
  key = (): string | undefined => (this.saved && !this.saved.rejected ? this.saved.key : undefined);
  private makeApi = (key: string) => new FactoryApi(key, this.opts.fetchImpl ?? fetch, this.opts.base ?? FACTORY_API);
  async connect(raw: string, by: string): Promise<string | undefined> {
    const key = raw.trim();
    if (key.length < 8 || key.length > 500 || /\s/.test(key)) return `That doesn’t look like a Factory API key. Make one at ${FACTORY_KEYS_URL}`;
    const api = this.makeApi(key);
    const attempt = ++this.attempts;
    const { fast, sessions } = this.probe(api);
    const found = await fast;
    if (attempt !== this.attempts) return 'Another key was connected meanwhile.';
    const caps = found.capabilities;
    const answered = caps.filter((c) => (c.httpStatus ?? 200) !== 0);
    if (!answered.length) return redact(`Couldn’t reach Factory: ${caps[0]?.reason ?? 'no answer'}`, [key]);
    if (answered.every((c) => c.httpStatus === 401)) {
      const detail = answered.find((c) => c.detail)?.detail;
      return `Factory didn’t accept that key (401)${detail ? `: ${detail}` : ''}. Check that it’s whole and hasn’t been deleted, or make a new one at ${FACTORY_KEYS_URL}`;
    }
    const gen = ++this.generation;
    void ((this.saved = { key, by, at: this.now(), ...found.who, capabilities: caps, checkedAt: this.now() }), (this.pending = new Set(['sessions'])), (this.api = api), this.persist(), this.opts.onChange?.());
    return void this.landSessions(gen, sessions), undefined;
  }
  check(): Promise<void> {
    if (!this.saved || !this.api) return Promise.resolve();
    if (this.checkRun) return this.checkRun;
    const gen = ++this.generation;
    const api = this.api;
    this.pending = new Set(FACTORY_GROUPS.map((g) => g.id));
    const land = (cap: FactoryCapability) => {
      if (gen !== this.generation || !this.saved || cap.group === 'sessions') return;
      void ((this.saved = { ...this.saved, capabilities: withCap(this.saved.capabilities, cap) }), this.pending.delete(cap.group), this.opts.onChange?.());
    };
    const run = (async () => {
      const { fast, sessions } = this.probe(api, land);
      const found = await fast;
      if (gen !== this.generation || !this.saved) return;
      const caps = found.capabilities;
      const answered = caps.filter((c) => (c.httpStatus ?? 200) !== 0);
      const rejected = answered.length > 0 && answered.every((c) => c.httpStatus === 401);
      this.saved = { ...this.saved, ...found.who, capabilities: caps.reduce(withCap, this.saved.capabilities), checkedAt: this.now(), rejected: rejected ? (answered.find((c) => c.detail)?.detail ?? 'it answered 401') : undefined };
      for (const c of caps) this.pending.delete(c.group);
      void (this.persist(), this.opts.onChange?.(), await this.landSessions(gen, sessions));
    })().finally(() => {
      if (this.checkRun === run) this.checkRun = undefined;
    });
    return (this.checkRun = run), this.opts.onChange?.(), run;
  }
  rejected(err: FactoryError) {
    if (!this.saved || this.saved.rejected) return;
    this.saved = { ...this.saved, rejected: err.detail || err.title || 'it answered 401' };
    void (console.error('droid-office: Factory rejected the office’s API key; Factory features stop until it’s checked again or replaced in Settings'), this.persist(), this.opts.onChange?.());
  }
  disconnect() {
    void (this.generation++, this.attempts++, (this.saved = this.api = this.checkRun = undefined), this.pending.clear());
    try {
      rmSync(this.file, { force: true });
    } catch {}
    this.opts.onChange?.();
  }
  private probe(api: FactoryApi, answered?: (cap: FactoryCapability) => void) {
    const one = async (group: FactoryGroup): Promise<{ cap: FactoryCapability; found?: Found }> => {
      let out: { cap: FactoryCapability; found?: Found };
      try {
        const found = await PROBES[group](api);
        out = { cap: { group, status: 'ok', httpStatus: 200, checkedAt: this.now(), ...(found.reason ? { reason: found.reason } : {}) }, found };
      } catch (err) {
        out = { cap: capabilityFromError(group, err, this.now()) };
      }
      return answered?.(out.cap), out;
    };
    const quick = FACTORY_GROUPS.filter((g) => g.id !== 'sessions').map((g) => one(g.id));
    const fast = Promise.all([Promise.all(quick), api.computers().catch(() => undefined)]).then(([results, list]) => {
      const org = results.find((r) => r.cap.group === 'organization')?.found;
      const who: Partial<Saved> = {};
      if (org?.users) {
        const account = accountOf(org.users, Array.isArray(list?.computers) ? list.computers : []);
        if (account) who.account = account;
        void ((who.members = org.users.length), (who.membersMore = org.usersMore || undefined));
      }
      return { capabilities: results.map((r) => r.cap), who };
    });
    return { fast, sessions: one('sessions').then((r) => r.cap) };
  }
  private async landSessions(gen: number, sessions: Promise<FactoryCapability>) {
    const cap = await sessions;
    if (gen !== this.generation || !this.saved) return;
    void ((this.saved = { ...this.saved, capabilities: withCap(this.saved.capabilities, cap) }), this.pending.delete('sessions'), this.persist(), this.opts.onChange?.());
  }
  private persist() {
    if (!this.saved) return;
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      void (writeFileSync(tmp, JSON.stringify(this.saved, null, 2), { mode: 0o600 }), chmodSync(tmp, 0o600), renameSync(tmp, this.file));
    } catch (err) {
      console.error(`droid-office: couldn't save the Factory connection: ${(err as Error).message}`);
    }
  }
  private restore() {
    if (!existsSync(this.file)) return;
    try {
      const s = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Saved>;
      if (typeof s.key !== 'string' || !s.key.trim()) return;
      const groups = new Set<string>(FACTORY_GROUPS.map((g) => g.id));
      this.saved = {
        key: s.key.trim(),
        by: typeof s.by === 'string' ? s.by : '?',
        at: typeof s.at === 'number' ? s.at : this.now(),
        capabilities: Array.isArray(s.capabilities) ? s.capabilities.filter((c) => c && groups.has(c.group)) : [],
        ...(s.account && typeof s.account.name === 'string' ? { account: s.account } : {}),
        ...(typeof s.members === 'number' ? { members: s.members } : {}),
        ...(s.membersMore ? { membersMore: true } : {}),
        ...(typeof s.checkedAt === 'number' ? { checkedAt: s.checkedAt } : {}),
        ...(typeof s.rejected === 'string' ? { rejected: s.rejected } : {}),
      };
      this.api = this.makeApi(this.saved.key);
    } catch {}
  }
}
