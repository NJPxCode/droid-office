import {
  USAGE_STALE_MS,
  availabilityWords,
  cannotRun,
  durationWords,
  isSubscriptionModel,
  isSubscriptionProvider,
  paceWords,
  providerName,
  type ModelAvailability,
  type ModelUsage,
  type SubscriptionProviderKey,
  type UsagePace,
} from '../../shared/subscriptions.js';
import type { TeamModel } from '../team.js';
import type { FactoryState } from '../../shared/factory.js';
import { factoryLimitsActive, factoryModelAvailability, factoryModelTier, factoryOverageWords, factoryWindows, type FactoryLimitsState } from '../../shared/factory-limits.js';
import { iso } from './text.js';
import type { WorkerModelCooldown, WorkerQuotaWindow, WorkerRetryStatus } from './types.js';
export type ProviderQuotaSummary = {
  provider: string;
  name: string;
  state: 'ok' | 'cooldown' | 'unavailable' | 'unknown';
  accounts?: number;
  windows: WorkerQuotaWindow[];
  cooldownUntil?: string | null;
  cooldownIn?: string;
  cooldownWindow?: string;
  reason?: string;
  unreadable?: string;
  staleAge?: string;
  runnableModels: number;
  totalModels: number;
  overagePreference?: FactoryLimitsState['overagePreference'];
  extraUsageBalanceCents?: number;
  extraUsageAllowed?: boolean;
  overageHint?: string;
  pace?: UsagePace;
};
export type FactoryModelUsage = { tier: 'standard' | 'core'; windows: WorkerQuotaWindow[]; overagePreference: FactoryLimitsState['overagePreference']; extraUsageBalanceCents: number; extraUsageAllowed: boolean; overageHint: string };
export function factoryModelUsage(factory: FactoryState | undefined, model: { id: string; custom?: boolean; displayName?: string }, now: number): FactoryModelUsage | undefined {
  const tier = factoryModelTier(model);
  if (!factory?.connection.connected || factory.connection.rejected || !tier || !factoryLimitsActive(factory.limits)) return undefined;
  return {
    tier,
    windows: factoryWindows(factory.limits, tier).map((w) => ({
      name: w.name,
      leftPercent: Math.max(0, Math.min(100, Math.round(100 - w.usedPercent))),
      resetsAt: w.resetsAt === null ? null : iso(w.resetsAt),
      ...(w.resetsAt !== null && w.resetsAt > now ? { resetsIn: durationWords(w.resetsAt - now) } : {}),
    })),
    overagePreference: factory.limits.overagePreference,
    extraUsageBalanceCents: factory.limits.extraUsageBalanceCents,
    extraUsageAllowed: factory.limits.extraUsageAllowed,
    overageHint: factoryOverageWords(factory.limits),
  };
}
const formatFactoryWindowReset = (w: WorkerQuotaWindow): string => (w.resetsIn && w.resetsAt ? ` (resets in ${w.resetsIn} at ${w.resetsAt})` : w.resetsAt ? ` (reset due since ${w.resetsAt})` : ' (window not started)');
export const factoryUsageWords = (usage: FactoryModelUsage): string =>
  `Factory ${usage.tier === 'core' ? 'Droid Core' : 'Standard'}: ${usage.windows.map((w) => `${w.name} ${w.leftPercent}% left${formatFactoryWindowReset(w)}`).join(', ')} · ${usage.overageHint}`;
export function summarizeFactoryQuotas(factory: FactoryState | undefined, models: readonly TeamModel[], now: number): ProviderQuotaSummary[] {
  if (!factory?.connection.connected || factory.connection.rejected || !factoryLimitsActive(factory.limits)) return [];
  return (['standard', 'core'] as const).flatMap((tier) => {
    const descriptor = { id: tier === 'core' ? 'glm-5.3-flash' : 'auto' };
    const usage = factoryModelUsage(factory, descriptor, now);
    if (!usage) return [];
    const availability = factoryModelAvailability(factory, descriptor, now);
    const list = models.filter((m) => factoryModelTier(m) === tier);
    const until = availability?.until;
    let state: ProviderQuotaSummary['state'] = factory.limits.error ? 'unknown' : 'ok';
    if (availability?.state === 'exhausted') state = 'cooldown';
    else if (availability?.state === 'unavailable') state = 'unavailable';
    return [
      {
        provider: `factory-${tier}`,
        name: tier === 'core' ? 'Factory Droid Core' : 'Factory Standard',
        state,
        windows: usage.windows,
        ...(availability?.state === 'exhausted' ? { cooldownUntil: until == null ? null : iso(until), cooldownWindow: availability.window, ...(until != null && until > now ? { cooldownIn: durationWords(until - now) } : {}) } : {}),
        ...(availability?.reason ? { reason: availability.reason } : {}),
        ...(factory.limits.error ? { unreadable: factory.limits.error } : {}),
        runnableModels: list.filter((m) => !m.cannotRun && m.enabled !== false).length,
        totalModels: list.length,
        overagePreference: usage.overagePreference,
        extraUsageBalanceCents: usage.extraUsageBalanceCents,
        extraUsageAllowed: usage.extraUsageAllowed,
        overageHint: usage.overageHint,
      },
    ];
  });
}
export function inspectFactoryModelStatus(factory: FactoryState | undefined, model: string | undefined, now: number, retry?: WorkerRetryStatus): WorkerModelCooldown | undefined {
  if (!factory || !model) return undefined;
  const availability = factoryModelAvailability(factory, { id: model }, now);
  const usage = factoryModelUsage(factory, { id: model }, now);
  if (!availability && !usage) return undefined;
  const blocked = availability && availability.state !== 'ok' ? availability : undefined;
  if (!blocked && !retry) return undefined;
  const tier = usage?.tier ?? availability?.tier;
  const until = blocked ? blocked.until : null;
  const remainingMs = until !== null && until > now ? until - now : undefined;
  let state: WorkerModelCooldown['state'];
  if (availability?.state === 'exhausted') state = 'cooldown';
  else if (availability?.state === 'unavailable') state = 'unavailable';
  else state = retry?.retrying ? 'retrying' : 'rate_limited';
  return {
    state,
    model,
    provider: `factory-${tier}`,
    providerName: tier === 'core' ? 'Factory Droid Core' : 'Factory Standard',
    ...(blocked ? { window: blocked.window, resetsAt: until === null ? null : iso(until) } : {}),
    ...(remainingMs !== undefined ? { remainingMs, resetsIn: durationWords(remainingMs) } : {}),
    summary: blocked ? blocked.reason : `${retry?.detail} · ${usage ? factoryUsageWords(usage) : availability?.overageHint}`,
    ...(usage ? { windows: usage.windows, overageHint: usage.overageHint } : {}),
  };
}
function mapQuotaWindows(usage: ModelUsage | undefined, now: number): WorkerQuotaWindow[] | undefined {
  if (!usage?.windows.length) return undefined;
  return usage.windows.map((w) => ({ name: w.name, leftPercent: w.leftPercent, resetsAt: w.resetsAt !== null ? iso(w.resetsAt) : null, ...(w.resetsAt !== null && w.resetsAt > now ? { resetsIn: durationWords(w.resetsAt - now) } : {}) }));
}
export function inspectModelStatus(model: string | undefined, availability: ModelAvailability | undefined, usage: ModelUsage | undefined, now: number, retry?: WorkerRetryStatus): WorkerModelCooldown | undefined {
  if (!model) return undefined;
  const windows = mapQuotaWindows(usage, now);
  const provider = usage?.provider ?? (availability && ('provider' in availability ? availability.provider : undefined));
  const pName = provider ? providerName(provider) : undefined;
  if (availability?.state === 'exhausted') {
    const until = availability.until;
    const remainingMs = until !== null && until > now ? until - now : undefined;
    const resetsIn = remainingMs !== undefined ? durationWords(remainingMs) : undefined;
    const resetsAt = until !== null ? iso(until) : null;
    const summary = remainingMs !== undefined && resetsIn ? `Out of quota on ${availability.window}, resets in ${resetsIn} (${resetsAt})` : `Out of quota on ${availability.window}${resetsAt ? ` (reset due since ${resetsAt})` : ''}`;
    return {
      state: 'cooldown',
      model,
      ...(provider ? { provider, providerName: pName } : {}),
      window: availability.window,
      resetsAt,
      ...(remainingMs !== undefined ? { remainingMs, resetsIn } : {}),
      summary,
      ...(windows ? { windows } : {}),
    };
  }
  if (availability && cannotRun(availability))
    return { state: availability.state === 'ok' ? 'ok' : availability.state, model, ...(provider ? { provider, providerName: pName } : {}), summary: availabilityWords(availability, now), ...(windows ? { windows } : {}) };
  const depleted = usage?.windows.filter((w) => w.leftPercent <= 0) ?? [];
  if (depleted.length) {
    const backAt = depleted.reduce<number | null>((latest, w) => (w.resetsAt === null ? latest : latest === null || w.resetsAt > latest ? w.resetsAt : latest), null);
    const which = depleted.map((w) => w.name).join(', ');
    const remainingMs = backAt !== null && backAt > now ? backAt - now : undefined;
    const resetsIn = remainingMs !== undefined ? durationWords(remainingMs) : undefined;
    const resetsAt = backAt !== null ? iso(backAt) : null;
    const summary = remainingMs !== undefined && resetsIn ? `Out of quota on ${which}, resets in ${resetsIn} (${resetsAt})` : `Out of quota on ${which}${resetsAt ? ` (reset due since ${resetsAt})` : ''}`;
    return { state: 'cooldown', model, ...(provider ? { provider, providerName: pName } : {}), window: which, resetsAt, ...(remainingMs !== undefined ? { remainingMs, resetsIn } : {}), summary, ...(windows ? { windows } : {}) };
  }
  if (retry) {
    const windowSummary = windows?.length ? windows.map((w) => `${w.name} ${w.leftPercent}% left${w.resetsIn ? ` (resets in ${w.resetsIn} at ${w.resetsAt})` : ''}`).join(', ') : undefined;
    return {
      state: retry.retrying ? 'retrying' : 'rate_limited',
      model,
      ...(provider ? { provider, providerName: pName } : {}),
      summary: windowSummary ? `${retry.detail} · ${pName ?? model}: ${windowSummary}` : retry.detail,
      ...(windows ? { windows } : {}),
    };
  }
  return undefined;
}
function inferSubscriptionProvider(model: TeamModel): SubscriptionProviderKey | undefined {
  if (model.subscriptionProvider) return model.subscriptionProvider;
  if (model.usage?.provider) return model.usage.provider;
  if (model.provider && isSubscriptionProvider(model.provider)) return model.provider;
  if (!isSubscriptionModel(model.id)) return undefined;
  const slug = model.id.toLowerCase();
  if (slug.includes('gpt-') || slug.includes('codex')) return 'codex';
  if (slug.includes('grok')) return 'grok';
  if (slug.includes('gemini') || slug.includes('ag-')) return 'antigravity';
  if (slug.includes('kimi')) return 'kimi';
  return slug.includes('muse') ? 'meta' : slug.includes('opus') || slug.includes('sonnet') || slug.includes('haiku') || slug.includes('fable') || slug.includes('claude') ? 'claude' : undefined;
}
export function modelPlanName(model: TeamModel): string | undefined {
  if (model.factoryUsage) return model.factoryUsage.tier === 'core' ? 'Factory Droid Core' : 'Factory Standard';
  return !isSubscriptionModel(model.id) && !model.usage && !model.subscriptionProvider ? undefined : subscriptionPlanName(inferSubscriptionProvider(model) ?? model.provider ?? 'subscription');
}
function subscriptionPlanName(key: string): string {
  return isSubscriptionProvider(key) ? providerName(key) : key;
}
export const shortIso = (at: string): string => at.replace(/\.\d{3}Z$/, 'Z');
export function summarizeProviderQuotas(models: readonly TeamModel[], now = Date.now()): ProviderQuotaSummary[] {
  const grouped = new Map<string, { key: SubscriptionProviderKey | string; name: string; models: TeamModel[] }>();
  for (const model of models) {
    if (!isSubscriptionModel(model.id) && !model.usage && !model.subscriptionProvider) continue;
    const key = inferSubscriptionProvider(model) ?? model.provider ?? 'subscription';
    const name = subscriptionPlanName(key);
    let entry = grouped.get(key);
    if (!entry) void ((entry = { key, name, models: [] }), grouped.set(key, entry));
    entry.models.push(model);
  }
  const summaries: ProviderQuotaSummary[] = [];
  for (const { key, name, models: list } of grouped.values()) {
    const totalModels = list.length;
    const runnableModels = list.filter((m) => !m.cannotRun && m.enabled !== false).length;
    const windowMap = new Map<string, WorkerQuotaWindow>();
    let accounts: number | undefined;
    let unreadable: string | undefined;
    let staleAge: string | undefined;
    let pace: UsagePace | undefined;
    for (const m of list) {
      const u = m.usage;
      if (!u) continue;
      pace ??= u.providerPace;
      if (accounts === undefined || u.accounts > accounts) accounts = u.accounts;
      if (!u.windows.length && u.unreadable && !unreadable) unreadable = u.unreadable;
      if (u.updatedAt !== undefined && u.at - u.updatedAt > USAGE_STALE_MS && !staleAge) staleAge = durationWords(u.at - u.updatedAt);
      for (const w of u.windows) {
        const prev = windowMap.get(w.name);
        if (!prev || w.leftPercent < prev.leftPercent)
          windowMap.set(w.name, { name: w.name, leftPercent: w.leftPercent, resetsAt: w.resetsAt !== null ? iso(w.resetsAt) : null, ...(w.resetsAt !== null && w.resetsAt > now ? { resetsIn: durationWords(w.resetsAt - now) } : {}) });
      }
    }
    const activeCooldown = list.find((m) => m.cooldown)?.cooldown;
    const blockedReason = list.find((m) => m.cannotRun)?.cannotRun;
    let state: ProviderQuotaSummary['state'] = 'unknown';
    if (runnableModels === 0 && activeCooldown) state = 'cooldown';
    else if (runnableModels === 0 && blockedReason) state = 'unavailable';
    else if (activeCooldown) state = 'cooldown';
    else if (runnableModels > 0) state = 'ok';
    else if (list.some((m) => m.enabled === false)) state = 'unavailable';
    summaries.push({
      provider: key,
      name,
      state,
      ...(accounts !== undefined ? { accounts } : {}),
      windows: [...windowMap.values()],
      ...(activeCooldown ? { cooldownUntil: activeCooldown.until, ...(activeCooldown.resetsIn ? { cooldownIn: activeCooldown.resetsIn } : {}), cooldownWindow: activeCooldown.window } : {}),
      ...(blockedReason && runnableModels === 0 ? { reason: blockedReason } : {}),
      ...(unreadable && !windowMap.size ? { unreadable } : {}),
      ...(staleAge ? { staleAge } : {}),
      ...(pace ? { pace } : {}),
      runnableModels,
      totalModels,
    });
  }
  return summaries;
}
export function formatProviderQuotas(quotas: readonly ProviderQuotaSummary[]): string {
  if (!quotas.length) return '';
  const rows = quotas.map((q) => {
    const acct = q.accounts && q.accounts > 1 ? `best of ${q.accounts} accounts, ` : '';
    const badge = q.state === 'cooldown' ? 'COOLDOWN, ' : q.state === 'unavailable' ? 'UNAVAILABLE, ' : '';
    const counts = `${q.runnableModels}/${q.totalModels} runnable`;
    const parts: string[] = [];
    if (q.cooldownWindow && q.runnableModels === 0) {
      const reset = q.cooldownIn && q.cooldownUntil ? `resets in ${q.cooldownIn} (${shortIso(q.cooldownUntil)})` : q.cooldownUntil ? `reset due (${shortIso(q.cooldownUntil)})` : 'out of quota';
      parts.push(`out of quota on ${q.cooldownWindow}, ${reset}`);
    } else if (q.reason && q.runnableModels === 0) parts.push(q.reason);
    if (q.windows.length)
      parts.push(
        q.windows
          .map((w) => {
            const reset = w.resetsAt === null ? '' : w.resetsIn ? ` (resets in ${w.resetsIn} at ${shortIso(w.resetsAt)})` : ` (reset due since ${shortIso(w.resetsAt)})`;
            return `${w.name} ${w.leftPercent}% left${reset}`;
          })
          .join(', '),
      );
    else if (q.unreadable) parts.push(`usage couldn't be read (${q.unreadable})`);
    if (q.overageHint) parts.push(q.overageHint);
    if (q.pace && isSubscriptionProvider(q.provider)) parts.push(`pace: ${paceWords(q.pace, q.provider)}`);
    const stale = q.staleAge ? `; read ${q.staleAge} ago` : '';
    return `- ${q.name} (${badge}${acct}${counts}): ${parts.join(' · ') || 'quota not reported'}${stale}`;
  });
  return `Subscription quotas:\n${rows.join('\n')}`;
}
