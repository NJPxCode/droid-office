export type SubscriptionProviderKey = 'claude' | 'codex' | 'antigravity' | 'kimi' | 'junie' | 'grok' | 'copilot' | 'meta';
export const SUBSCRIPTION_PROVIDERS: readonly SubscriptionProviderKey[] = ['claude', 'codex', 'antigravity', 'kimi', 'junie', 'grok', 'copilot', 'meta'];
export const isSubscriptionProvider = (v: unknown): v is SubscriptionProviderKey => typeof v === 'string' && (SUBSCRIPTION_PROVIDERS as readonly string[]).includes(v);
export const SUBSCRIPTION_MODEL_PREFIX = 'custom:droidproxy:';
export const isSubscriptionModel = (id: string | undefined): boolean => !!id && id.startsWith(SUBSCRIPTION_MODEL_PREFIX);
export type UsageWindow = { name: string; usedPercent: number; resetsAt: number | null };
export type SubscriptionAccount = { id: string; label: string; expired: boolean; disabled: boolean; windows: UsageWindow[]; usageUpdatedAt?: number; usageError?: string };
export type SubscriptionConnectKind = 'browser' | 'device' | 'app';
export type SubscriptionProvider = {
  key: SubscriptionProviderKey;
  name: string;
  enabled: boolean;
  connect: SubscriptionConnectKind;
  accounts: SubscriptionAccount[];
  connecting?: { since: number; code?: string; url?: string; error?: string };
};
export type ProxyPhase = 'unsupported' | 'missing' | 'installing' | 'stopped' | 'starting' | 'outdated' | 'running';
export type ProxyState = { phase: ProxyPhase; version: string | null; latest: string | null; path: string | null; progress?: number; error: string | null };
export type ModelAvailability =
  | { state: 'ok' }
  | { state: 'exhausted'; until: number | null; window: string; account?: string }
  | { state: 'signed-out'; provider: SubscriptionProviderKey }
  | { state: 'disabled'; provider: SubscriptionProviderKey }
  | { state: 'proxy-down'; installed: boolean };
export type SubscriptionsState = {
  proxy: ProxyState;
  providers: SubscriptionProvider[];
  models: { installed: number; available: number; stale: boolean } | null;
  availability: Record<string, ModelAvailability>;
  modelProviders?: Record<string, SubscriptionProviderKey>;
  checkedAt: number | null;
};
export const emptySubscriptionsState = (): SubscriptionsState => ({ proxy: { phase: 'unsupported', version: null, latest: null, path: null, error: null }, providers: [], models: null, availability: {}, checkedAt: null });
export const modelAvailability = (s: SubscriptionsState, model: string | undefined): ModelAvailability | undefined => (!model || !isSubscriptionModel(model) ? undefined : s.availability[model]);
export const cannotRun = (a: ModelAvailability | undefined): boolean => (!a ? false : a.state === 'exhausted' || a.state === 'signed-out' || a.state === 'disabled' || (a.state === 'proxy-down' && !a.installed));
const PROVIDER_NAMES: Record<SubscriptionProviderKey, string> = { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Antigravity', kimi: 'Kimi', junie: 'Junie', grok: 'Grok', copilot: 'GitHub Copilot', meta: 'Meta' };
export const providerName = (key: SubscriptionProviderKey): string => PROVIDER_NAMES[key];
export function durationWords(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}
export const USAGE_STALE_MS = 10 * 60_000;
export type ModelUsageWindow = { name: string; leftPercent: number; resetsAt: number | null };
export type ModelUsage = { provider: SubscriptionProviderKey; accounts: number; windows: ModelUsageWindow[]; updatedAt?: number; unreadable?: string; at: number; pace?: UsagePace; providerPace?: UsagePace };
export type UsagePaceWindow = { name: string; perHour: number; leftPercent: number; hoursLeft: number | null };
export type UsagePace = { state: 'measured'; basis: 'model' | 'provider'; workerHours: number; accounts: number; windows: UsagePaceWindow[] } | { state: 'learning'; workerHours: number; needHours: number };
const leftPercent = (w: UsageWindow): number => (Number.isFinite(w.usedPercent) ? Math.max(0, Math.min(100, Math.round(100 - w.usedPercent))) : 0);
export function windowCovers(window: UsageWindow, model: string): boolean {
  const family = /\((opus|sonnet)\)\s*$/i.exec(window.name)?.[1];
  return !family || model.toLowerCase().includes(family.toLowerCase());
}
export function modelUsage(s: SubscriptionsState, model: string | undefined, now: number): ModelUsage | undefined {
  if (!model || !isSubscriptionModel(model)) return undefined;
  const key = s.modelProviders?.[model];
  const provider = key ? s.providers.find((p) => p.key === key) : undefined;
  if (!key || !provider?.enabled) return undefined;
  const live = provider.accounts.filter((a) => !a.expired && !a.disabled);
  if (!live.length) return undefined;
  const windowsOf = (a: SubscriptionAccount) => a.windows.filter((w) => Number.isFinite(w.usedPercent) && windowCovers(w, model));
  const readable = live.filter((a) => windowsOf(a).length);
  if (!readable.length) return { provider: key, accounts: live.length, windows: [], unreadable: live.find((a) => a.usageError)?.usageError ?? 'the plan reports no usage', at: now };
  const headroom = (a: SubscriptionAccount) => Math.min(...windowsOf(a).map(leftPercent));
  const best = readable.reduce((b, a) => (headroom(a) > headroom(b) ? a : b));
  return {
    provider: key,
    accounts: live.length,
    windows: windowsOf(best).map((w) => ({ name: w.name, leftPercent: leftPercent(w), resetsAt: w.resetsAt })),
    ...(best.usageUpdatedAt !== undefined ? { updatedAt: best.usageUpdatedAt } : {}),
    at: now,
  };
}
export function modelUsageWords(u: ModelUsage): string {
  const name = providerName(u.provider);
  if (!u.windows.length) return `${name}: usage couldn't be read (${u.unreadable ?? 'no usage reported'})`;
  const parts = u.windows.map((w) => {
    const reset = w.resetsAt === null ? '' : w.resetsAt > u.at ? ` (resets in ${durationWords(w.resetsAt - u.at)})` : ' (reset due, not yet re-read)';
    return `${w.name} ${w.leftPercent}% left${reset}`;
  });
  const stale = u.updatedAt !== undefined && u.at - u.updatedAt > USAGE_STALE_MS ? `; read ${durationWords(u.at - u.updatedAt)} ago, may be out of date` : '';
  return `${name}${u.accounts > 1 ? `, best of ${u.accounts} accounts` : ''}: ${parts.join(', ')}${stale}`;
}
const tenths = (n: number) => (n < 10 ? String(Math.round(n * 10) / 10) : String(Math.round(n)));
export function paceWords(p: UsagePace, provider: SubscriptionProviderKey): string {
  if (p.state === 'learning') return `still learning: ${tenths(p.workerHours)} of ${tenths(p.needHours)} worker-hours measured on ${providerName(provider)} in the last 7 days`;
  const parts = p.windows.map((w) => {
    const left = w.hoursLeft === null ? 'too little measured use to project' : `about ${tenths(w.hoursLeft)} worker-hours left`;
    return `${w.name} ~${tenths(w.perHour)}% per worker-hour (${left})`;
  });
  const basis = p.basis === 'model' ? 'this model' : `all ${providerName(provider)} models`;
  return `${parts.join(', ')}; measured over ${tenths(p.workerHours)} worker-hours on ${basis} in the last 7 days${p.accounts > 1 ? `, across ${p.accounts} accounts` : ''}`;
}
export function availabilityWords(a: ModelAvailability | undefined, now: number): string {
  if (!a) return '';
  switch (a.state) {
    case 'ok':
      return '';
    case 'exhausted': {
      return a.until !== null && a.until > now ? `Out of quota, back in ${durationWords(a.until - now)} (${a.window})` : `Out of quota (${a.window})`;
    }
    case 'signed-out':
      return `No ${providerName(a.provider)} account is connected`;
    case 'disabled':
      return `${providerName(a.provider)} is switched off in Subscriptions`;
    case 'proxy-down':
      return a.installed ? "DroidProxy isn't running: the office starts it" : "DroidProxy isn't installed";
  }
}
