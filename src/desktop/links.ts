export type LinkAction = 'app' | 'browser' | 'ignore';
const EXTERNAL = new Set(['http:', 'https:', 'mailto:']);
export const windowOpenAction = (url: string, officeOrigin: string): 'browser' | 'ignore' => (linkAction(url, officeOrigin) === 'ignore' ? 'ignore' : 'browser');
export function companionWindowOpenAction(raw: string, _officeUrl: string): 'browser' | 'ignore' {
  try {
    const u = new URL(raw);
    return !u.username && !u.password && EXTERNAL.has(u.protocol) ? 'browser' : 'ignore';
  } catch {
    return 'ignore';
  }
}
export function companionNavigation(raw: string, officeUrl: string): 'allow' | 'external' | 'deny' {
  try {
    const u = new URL(raw);
    return u.username || u.password ? 'deny' : u.origin === new URL(officeUrl).origin ? (u.pathname === '/dashboard' && !u.search ? 'allow' : 'deny') : EXTERNAL.has(u.protocol) ? 'external' : 'deny';
  } catch {
    return 'deny';
  }
}
export function linkAction(url: string, officeOrigin: string): LinkAction {
  try {
    const u = new URL(url);
    return u.origin === officeOrigin ? 'app' : EXTERNAL.has(u.protocol) ? 'browser' : 'ignore';
  } catch {
    return 'ignore';
  }
}
