export type DroidBusy = 'checking' | 'installing' | 'signing-in';
export type DroidCliState = {
  path: string | null;
  version: string | null;
  latest: string | null;
  signedIn: boolean | null;
  account: string | null;
  busy: DroidBusy | null;
  progress?: number;
  signIn?: { code: string | null; url: string | null; since: number };
  error: string | null;
  canInstall: boolean;
};
export type SetupState = { droid: DroidCliState; onboarded: boolean };
export const emptySetupState = (): SetupState => ({ droid: { path: null, version: null, latest: null, signedIn: null, account: null, busy: 'checking', error: null, canInstall: false }, onboarded: true });
export const droidReady = (s: SetupState): boolean => !!s.droid.path && s.droid.signedIn === true;
export const needsWelcome = (s: SetupState): boolean => !s.onboarded && s.droid.busy !== 'checking' && (!s.droid.path || s.droid.signedIn !== null);
export const droidUpdateAvailable = (d: DroidCliState): boolean => !!d.version && !!d.latest && compareVersions(d.latest, d.version) > 0;
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split(/[-+]/)[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
