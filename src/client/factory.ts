import type { FactoryFeatureId } from '../shared/factory';
import type { ServerMsg } from '../shared/protocol';
import type { Net } from './net';
import { store } from './state';
import { withToken } from './token';
type SetupMsg = Extract<ServerMsg, { t: 'factory.setup' }>;
let net: Net | undefined;
const setupWaiters = new Set<(msg: SetupMsg) => void>();
const watching = new Map<FactoryFeatureId, number>();
export function bindFactory(n: Net) {
  void ((net = n),
  n.onMessage((msg) => {
    if (msg.t === 'factory.setup') for (const fn of setupWaiters) fn(msg);
  }));
  n.onStatus((up) => {
    if (!up) return;
    for (const [feature, count] of watching) if (count > 0) n.send({ t: 'factory.watch', feature, on: true });
  });
}
export const onFactorySetup = (fn: (msg: SetupMsg) => void): (() => void) => (setupWaiters.add(fn), () => setupWaiters.delete(fn));
export function watchFactory(feature: FactoryFeatureId): () => void {
  const count = watching.get(feature) ?? 0;
  watching.set(feature, count + 1);
  if (count === 0) net?.send({ t: 'factory.watch', feature, on: true });
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    const left = (watching.get(feature) ?? 1) - 1;
    watching.set(feature, left);
    if (left === 0) net?.send({ t: 'factory.watch', feature, on: false });
  };
}
export const refreshFactory = (feature?: FactoryFeatureId) => void net?.send(feature ? { t: 'factory.refresh', feature } : { t: 'factory.refresh' });
export type FactoryFetchInit = { method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; query?: Record<string, string | number | boolean | undefined>; body?: unknown };
class FactoryFetchError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export async function factoryFetch<T = unknown>(feature: FactoryFeatureId, path = '', init: FactoryFetchInit = {}): Promise<T> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined) q.set(k, String(v));
  const qs = q.toString();
  const url = `/api/factory/${feature}${path && !path.startsWith('/') ? `/${path}` : path}${qs ? `?${qs}` : ''}`;
  let res: Response;
  try {
    res = await fetch(withToken(url), {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json', 'x-droid-office-name': store.profile.name, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new FactoryFetchError('Couldn’t reach the office.', 0);
  }
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (!res.ok) throw new FactoryFetchError(typeof body?.error === 'string' && body.error ? body.error : `HTTP ${res.status}`, res.status);
  return body as T;
}
