import { GUEST_QUERY_KEY } from '../shared/guest-links';
let deviceToken = '';
let bootstrapToken: string | undefined;
let guestToken = '';
export const setBrowserAuth = (device: string, bootstrap = '') => void void ((deviceToken = device), (bootstrapToken = bootstrap));
export const setGuestAuth = (token: string) => void void ((guestToken = token), (deviceToken = ''), (bootstrapToken = ''));
export const lanToken = (): string => (bootstrapToken !== undefined ? bootstrapToken : typeof location === 'undefined' ? '' : (new URLSearchParams(location.search).get('t') ?? ''));
export function ownerSocketUrl(path: string, client: string): string {
  const qs = new URLSearchParams({ client });
  const t = lanToken();
  if (deviceToken) qs.set('d', deviceToken);
  else if (t) qs.set('t', t);
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}?${qs}`;
}
export function withToken(path: string): string {
  if (!path.startsWith('/api/') || path.startsWith('//')) return path;
  if (guestToken) return `${path}${path.includes('?') ? '&' : '?'}${GUEST_QUERY_KEY}=${encodeURIComponent(guestToken)}`;
  if (deviceToken) return `${path}${path.includes('?') ? '&' : '?'}d=${encodeURIComponent(deviceToken)}`;
  const t = lanToken();
  return !t ? path : `${path}${path.includes('?') ? '&' : '?'}t=${encodeURIComponent(t)}`;
}
export function guestApiUrl(url: string, base: string): string | undefined {
  let u: URL;
  let origin: string;
  try {
    void ((u = new URL(url, base)), (origin = new URL(base).origin));
  } catch {
    return undefined;
  }
  return u.origin !== origin || !u.pathname.startsWith('/api/') ? undefined : (u.searchParams.delete(GUEST_QUERY_KEY), `${u.pathname}${u.search}`);
}
export const guestFetch =
  (base: () => string, real: typeof fetch, may: (pathname: string) => boolean = () => true): typeof fetch =>
  (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const page = base();
    const path = guestTokenOn() ? guestApiUrl(raw, page) : undefined;
    if (path === undefined) return real(input, init);
    const target = new URL(path, page);
    if (!may(target.pathname)) return Promise.resolve(new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'content-type': 'application/json' } }));
    const headers = new Headers(init?.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined));
    headers.set('Authorization', `Bearer ${guestToken}`);
    return typeof input === 'object' && !(input instanceof URL) ? real(new Request(target.href, input), { ...init, headers }) : real(target.href, { ...init, headers });
  };
export const guestTokenOn = () => !!guestToken;
