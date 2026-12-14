export type PairedDevice = { id: string; name: string; pairedAt: string; lastSeenAt: string; kind?: 'phone' | 'browser' };
export type PairingAddressKind = 'wifi' | 'tailscale';
export type PairingAddress = { url: string; kind: PairingAddressKind; dns?: boolean };
export type TailnetHttpsState = { on: boolean; status: 'off' | 'starting' | 'serving' | 'unavailable'; origin?: string; reason?: string; fixUrl?: string; locked?: string };
export type PairingState = {
  office: { name: string; version: string };
  companion: boolean;
  https?: TailnetHttpsState;
  local: string;
  reachable: boolean;
  tailscale: boolean;
  link?: string;
  addresses: PairingAddress[];
  reason?: string;
  devices: PairedDevice[];
};
export const DEVICE_NAME_MAX = 64;
export const DEVICES_MAX = 32;
export const COMPANION_PATH = '/dashboard';
export const COMPANION_OFF = 'The web companion is turned off. Turn it on in ⚙️ Settings → Phone & web → Web companion on the office’s own machine.';
export type OriginKind = 'local' | 'tailscale' | 'lan';
export function originKind(hostname: string): OriginKind {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return 'local';
  if (host.endsWith('.ts.net') || host.startsWith('fd7a:115c:a1e0:')) return 'tailscale';
  const m = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  return m && Number(m[1]) >= 64 && Number(m[1]) <= 127 ? 'tailscale' : 'lan';
}
export function companionLink(base: string, token?: string): string {
  const root = `${base.replace(/\/+$/, '')}${COMPANION_PATH}`;
  return token ? `${root}?t=${encodeURIComponent(token)}` : root;
}
const PAIRING_SCHEME = 'droidoffice://pair';
const PAIRING_VERSION = 1;
export function pairingLink(name: string, token: string, urls: readonly string[]): string {
  const enc = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const q = [`v=${PAIRING_VERSION}`, `name=${enc(name)}`, `t=${enc(token)}`, ...urls.map((u) => `u=${enc(u)}`)];
  return `${PAIRING_SCHEME}?${q.join('&')}`;
}
