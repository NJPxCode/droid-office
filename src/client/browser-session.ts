export const BROWSER_KEY = 'droid-office.browser';
export const DASHBOARD_FLOOR_KEY = 'droid-office.dashboard-floor';
export type BrowserCredential = { token: string; device: { id: string; name: string } };
type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export function isBrowserCredential(saved: unknown): saved is BrowserCredential {
  if (!saved || typeof saved !== 'object') return false;
  const value = saved as Partial<BrowserCredential>;
  return typeof value.token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value.token) && typeof value.device?.id === 'string' && typeof value.device?.name === 'string';
}
export function browserCredential(storage: StorageLike): BrowserCredential | undefined {
  try {
    const saved = JSON.parse(storage.getItem(BROWSER_KEY) ?? 'null') as unknown;
    if (isBrowserCredential(saved)) return saved;
  } catch {
    // Blocked or corrupt storage is not authentication.
  }
  return undefined;
}
export function saveBrowserCredential(storage: StorageLike, value: BrowserCredential): boolean {
  try {
    return storage.setItem(BROWSER_KEY, JSON.stringify(value)), browserCredential(storage)?.token === value.token;
  } catch {
    return false;
  }
}
export function forgetBrowserCredential(storage: StorageLike): boolean {
  try {
    return storage.removeItem(BROWSER_KEY), !storage.getItem(BROWSER_KEY);
  } catch {
    return false;
  }
}
export const draftKey = (floor: string, worker: string): string => `droid-office.dashboard-draft.${JSON.stringify([floor, worker])}`;
