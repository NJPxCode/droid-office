import type { ListSessionsResponse } from '@factory/droid-sdk/api';
import { redact } from '../jira.js';
export const FACTORY_API = 'https://api.factory.ai';
const TIMEOUT_MS = 20_000;
const SLOW_TIMEOUT_MS = 60_000;
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
export type Query = Record<string, string | number | boolean | undefined>;
export type RequestOptions = { query?: Query; body?: unknown; timeoutMs?: number; retry?: boolean };
export class FactoryError extends Error {
  readonly status: number;
  readonly title: string;
  readonly detail: string;
  readonly retryAfter?: number;
  readonly timedOut: boolean;
  constructor(message: string, status: number, title = '', detail = '', retryAfter?: number, timedOut = false) {
    super(message);
    void ((this.status = status), (this.title = title), (this.detail = detail), (this.retryAfter = retryAfter), (this.timedOut = timedOut));
  }
}
export const fingerprint = (key: string): string => {
  const k = key.trim();
  return `${/^fk-/i.test(k) ? k.slice(0, 3) : ''}…${k.slice(-4)}`;
};
function factorySays(body: unknown): { title: string; detail: string } {
  if (!body || typeof body !== 'object') return { title: '', detail: '' };
  const b = body as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 400) : '');
  const first = Array.isArray(b.errors) ? text((b.errors[0] as { message?: unknown })?.message) : '';
  return { title: text(b.title), detail: text(b.detail) || first || text(b.message) || text(b.error) };
}
const slow = (p: string) => p === '/sessions' || p.startsWith('/sessions/') || p.startsWith('/sessions?');
const safeJson = (s: string): unknown => {
  try {
    return s ? JSON.parse(s) : undefined;
  } catch {
    return undefined;
  }
};
const safeDecode = (s: string): string | null => {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
};
export class FactoryApi {
  private key: string;
  private fetchImpl: typeof fetch;
  private base: string;
  constructor(key: string, fetchImpl: typeof fetch = fetch, base = FACTORY_API) {
    void ((this.key = key), (this.fetchImpl = fetchImpl), (this.base = base));
  }
  private redact = (t: string) => redact(t, [this.key]);
  request = <T>(method: Method, path: string, opts: RequestOptions = {}): Promise<T> => this.requestApi<T>(method, `/api/v0${path}`, opts);
  async requestApi<T>(method: Method, path: string, opts: RequestOptions = {}): Promise<T> {
    const bad = () => new Error('Use a Factory /api/ path');
    if (!path.startsWith('/api/') || /[\\?#]/.test(path)) throw bad();
    for (const seg of path.split('/')) {
      const d = safeDecode(seg);
      if (d === null || d === '..' || d === '.' || d.includes('\\')) throw bad();
    }
    const baseUrl = new URL(this.base);
    const resolved = new URL(path, baseUrl);
    if (resolved.origin !== baseUrl.origin || !resolved.pathname.startsWith('/api/')) throw bad();
    const retry = method === 'GET' && opts.retry !== false;
    try {
      return await this.once<T>(method, path, opts);
    } catch (err) {
      if (retry && err instanceof FactoryError && err.status === 0) return this.once<T>(method, path, opts);
      throw err;
    }
  }
  private async once<T>(method: Method, path: string, opts: RequestOptions): Promise<T> {
    const url = new URL(path, this.base);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const timeoutMs = opts.timeoutMs ?? (slow(path.replace(/^\/api\/v0/, '')) ? SLOW_TIMEOUT_MS : TIMEOUT_MS);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    let res: Response;
    let bodyText: string;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: { authorization: `Bearer ${this.key}`, accept: 'application/json', ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        redirect: 'error',
        signal: abort.signal,
      });
      bodyText = await res.text();
    } catch (err) {
      const e = err as Error & { cause?: { code?: string } };
      const timedOut = abort.signal.aborted;
      throw new FactoryError(this.redact(`Couldn't reach Factory (${timedOut ? `it did not answer within ${Math.round(timeoutMs / 1000)}s` : (e.cause?.code ?? e.message)}).`), 0, '', '', undefined, timedOut);
    } finally {
      clearTimeout(timer);
    }
    const parsed = safeJson(bodyText);
    if (res.ok) return parsed as T;
    const { title, detail } = factorySays(parsed);
    const t = this.redact(title);
    const d = this.redact(detail);
    const said = d || t;
    const s = res.status;
    if (s === 401) throw new FactoryError(`Factory didn't accept the API key (401)${said ? `: ${said}` : ''}.`, 401, t, d);
    if (s === 402) throw new FactoryError(`That needs another Factory plan (402)${said ? `: ${said}` : ''}.`, 402, t, d);
    if (s === 403) throw new FactoryError(`The key's account isn't allowed to do that (403)${said ? `: ${said}` : ''}.`, 403, t, d);
    if (s === 429) {
      const after = Number(res.headers.get('retry-after'));
      throw new FactoryError('Factory is rate limiting the office (429). It tries again in a while.', 429, t, d, Number.isFinite(after) && after > 0 ? after : undefined);
    }
    throw new FactoryError(said ? `${said} (${s})` : `Factory answered ${s}.`, s, t, d);
  }
  get = <T>(path: string, query?: Query, opts: Omit<RequestOptions, 'query' | 'body'> = {}): Promise<T> => this.request<T>('GET', path, { ...opts, query });
  post = <T>(path: string, body?: unknown, opts: Omit<RequestOptions, 'body'> = {}): Promise<T> => this.request<T>('POST', path, { ...opts, body });
  patch = <T>(path: string, body?: unknown, opts: Omit<RequestOptions, 'body'> = {}): Promise<T> => this.request<T>('PATCH', path, { ...opts, body });
  delete = <T>(path: string, opts: Omit<RequestOptions, 'body'> = {}): Promise<T> => this.request<T>('DELETE', path, opts);
  limits = (): Promise<unknown> => this.requestApi('GET', '/api/billing/limits');
  setOveragePreference = (overagePreference: 'droidCore' | 'extraUsage'): Promise<unknown> => this.requestApi('POST', '/api/organization/subscription/set-overage-preference', { body: { overagePreference } });
  providers = (): Promise<{ providers?: unknown[] }> => this.get('/computers/providers');
  computers = (): Promise<{ computers?: unknown[] }> => this.get('/computers');
  metrics = (computerId: string, start?: Date): Promise<unknown[]> => this.get(`/computers/${encodeURIComponent(computerId)}/metrics`, { start: start?.toISOString() });
  sessions = (limit: number, cursor?: string): Promise<ListSessionsResponse> => this.get('/sessions', { limit: Math.max(1, Math.min(100, Math.round(limit))), cursor });
  ciOwners = (): Promise<{ owners?: unknown[]; integration?: { connected?: boolean } }> => this.get('/automations/ci/repository-owners');
  ciScan = (): Promise<{ workflows?: unknown[]; scannedAt?: number; integration?: { connected?: boolean } }> => this.get('/automations/ci/scan');
  ciRuns = (): Promise<{ runs?: unknown[]; integration?: { connected?: boolean } }> => this.get('/automations/ci/runs');
  wikiRuns = (): Promise<{ wikiRuns?: unknown[] }> => this.get('/wiki');
  users = (): Promise<{ users?: unknown[]; pagination?: { hasMore?: boolean } }> => this.get('/organization/users', { limit: 100 });
  serviceAccounts = (): Promise<unknown> => this.get('/service-accounts');
}
