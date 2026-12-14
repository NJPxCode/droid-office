import type { SubscriptionProvider } from '../../shared/subscriptions';
export function subscriptionsOrder(providers: readonly SubscriptionProvider[]): SubscriptionProvider[] {
  const rank = (p: SubscriptionProvider) => {
    if (!p.enabled) return 3;
    const active = p.accounts.filter((a) => !a.disabled && !a.expired);
    return active.some((a) => a.windows.length > 0) ? 0 : active.length ? 1 : 2;
  };
  return [...providers].sort((a, b) => rank(a) - rank(b));
}
