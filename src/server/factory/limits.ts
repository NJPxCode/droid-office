import { emptyLimits, type FactoryLimitsState, type FactoryLimitWindows } from '../../shared/factory-limits.js';
import type { FactoryApi } from './api.js';
import { HttpError, SliceFeature, badRequest, type FactoryRoute, type FeatureHost } from './feature.js';
export const LIMITS_RECHECK_MS = 10_000;
export type LimitsOptions = { hostedWorkers?: () => boolean; now?: () => number; onLimits?: (limits: FactoryLimitsState) => void };
const obj = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Factory returned unreadable billing limits.');
  return v as Record<string, unknown>;
};
const winOf = (raw: Record<string, unknown>, key: string) => {
  const { usedPercent, windowEnd, secondsRemaining } = obj(raw[key]);
  if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent) || usedPercent < 0) throw new Error('Factory returned unreadable billing windows.');
  if (windowEnd !== null && (typeof windowEnd !== 'string' || !Number.isFinite(Date.parse(windowEnd)))) throw new Error('Factory returned unreadable billing windows.');
  if (secondsRemaining !== null && (typeof secondsRemaining !== 'number' || !Number.isFinite(secondsRemaining) || secondsRemaining < 0)) throw new Error('Factory returned unreadable billing windows.');
  return { usedPercent, windowEnd, secondsRemaining };
};
const windowsOf = (v: unknown): FactoryLimitWindows | undefined => {
  if (v === undefined || v === null) return undefined;
  const raw = obj(v);
  return { fiveHour: winOf(raw, 'fiveHour'), weekly: winOf(raw, 'weekly'), monthly: winOf(raw, 'monthly') };
};
export function limitsOf(v: unknown, now: number): FactoryLimitsState {
  const raw = obj(v);
  if (typeof raw.usesTokenRateLimitsBilling !== 'boolean' || typeof raw.hasActiveSubscription !== 'boolean') throw new Error('Factory returned unreadable billing limits.');
  const limits = obj(raw.limits ?? {});
  const standard = windowsOf(limits.standard);
  const core = windowsOf(limits.core);
  const pref = raw.overagePreference;
  const bal = raw.extraUsageBalanceCents;
  if (pref !== undefined && pref !== null && pref !== 'droidCore' && pref !== 'extraUsage') throw new Error('Factory returned an unknown overage preference.');
  if (bal !== undefined && bal !== null && (typeof bal !== 'number' || !Number.isFinite(bal) || bal < 0)) throw new Error('Factory returned unreadable billing limits.');
  return {
    usesTokenRateLimitsBilling: raw.usesTokenRateLimitsBilling,
    hasActiveSubscription: raw.hasActiveSubscription,
    limits: { ...(standard ? { standard } : {}), ...(core ? { core } : {}) },
    overagePreference: pref ?? null,
    canManageOverage: raw.canManageOverage === true,
    extraUsageBalanceCents: bal ?? 0,
    extraUsageAllowed: raw.extraUsageAllowed === true,
    fetchedAt: now,
    error: null,
  };
}
export class LimitsFeature extends SliceFeature<'limits'> {
  readonly interval = 60_000;
  readonly fastInterval = 20_000;
  private generation = 0;
  private opts: LimitsOptions;
  readonly routes: readonly FactoryRoute[] = [
    {
      method: 'POST',
      path: '/overage',
      handle: async ({ api, json }) => {
        if (this.slice.error || this.slice.fetchedAt === null || !this.slice.canManageOverage) throw new HttpError(403, 'Only a Factory organization owner or manager can change overage preferences.');
        const pref = (await json<{ overagePreference?: unknown } | null>())?.overagePreference;
        if (pref !== 'droidCore' && pref !== 'extraUsage') throw badRequest('overagePreference must be droidCore or extraUsage');
        return await api.setOveragePreference(pref), this.host.pollSoon(), { ok: true };
      },
    },
  ];
  constructor(host: FeatureHost, opts: LimitsOptions = {}) {
    super('limits', host, emptyLimits);
    this.opts = opts;
  }
  busy = (): boolean => this.opts.hostedWorkers?.() ?? false;
  async poll(api: FactoryApi): Promise<void> {
    const gen = this.generation;
    const raw = await api.limits();
    if (gen === this.generation) {
      const next = limitsOf(raw, (this.opts.now ?? Date.now)());
      void (this.set(next), this.opts.onLimits?.(next));
    }
  }
  override reset() {
    this.generation++;
    super.reset();
  }
}
