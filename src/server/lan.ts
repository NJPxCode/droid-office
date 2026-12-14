import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
export const mintLanToken = (): string => randomBytes(24).toString('base64url');
export const isLoopback = (ip: string | undefined): boolean => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const proxied = new WeakSet<IncomingMessage>();
export const markProxied = (req: IncomingMessage): void => void proxied.add(req);
const guests = new WeakSet<IncomingMessage>();
export const markGuest = (req: IncomingMessage): void => void void (proxied.add(req), guests.add(req));
export const isGuestRequest = (req: IncomingMessage): boolean => guests.has(req);
export const isLocalRequest = (req: IncomingMessage): boolean => !proxied.has(req) && isLoopback(req.socket.remoteAddress);
export function hostHeader(req: IncomingMessage): string | undefined {
  const host = req.headers.host;
  return typeof host === 'string' ? host : undefined;
}
export const reboundLoopback = (req: IncomingMessage): boolean => isLocalRequest(req) && !loopbackHost(hostHeader(req));
export function loopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const m = /^(\[[^\]]+\]|[^:]+)(?::\d{1,5})?$/.exec(host.trim().toLowerCase());
  const name = m?.[1];
  return name === 'localhost' || name === '[::1]' || (!!name && /^127(?:\.\d{1,3}){3}$/.test(name));
}
export function lanTokenOk(candidate: string | null | undefined, token: string): boolean {
  if (!candidate) return false;
  const a = createHash('sha256').update(candidate).digest();
  const b = createHash('sha256').update(token).digest();
  return timingSafeEqual(a, b);
}
export const lanAllowed = (req: IncomingMessage, url: URL, token: string): boolean => (guests.has(req) ? false : isLocalRequest(req) && loopbackHost(hostHeader(req)) ? true : lanTokenOk(url.searchParams.get('t'), token));
export function bearerToken(req: IncomingMessage): string | undefined {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '');
  return m?.[1];
}
export function isTailscaleIPv4(ip: string): boolean {
  const m = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip);
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}
function externalIPv4s(): { name: string; address: string }[] {
  const out: { name: string; address: string }[] = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) for (const ni of list ?? []) if (ni.family === 'IPv4' && !ni.internal) out.push({ name, address: ni.address });
  return out;
}
export const lanIPv4s = (): string[] =>
  externalIPv4s()
    .filter((i) => !isTailscaleIPv4(i.address))
    .sort((a, b) => Number(b.name === 'en0') - Number(a.name === 'en0'))
    .map((i) => i.address);
export const tailscaleIPv4s = (): string[] =>
  externalIPv4s()
    .filter((i) => isTailscaleIPv4(i.address))
    .map((i) => i.address);
