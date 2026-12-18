import type { FactoryState } from '../../shared/factory';
import { type FactoryLimitsState, type FactoryOveragePreference, factoryLimitsActive, factoryWindows } from '../../shared/factory-limits';
import { durationWords, type UsageWindow } from '../../shared/subscriptions';
import { factoryFetch, refreshFactory, watchFactory } from '../factory';
import { store } from '../state';
import { h, openModal } from './dom';
import { errMsg, field, windowHeader } from './kit';
import { percentLeft, usageTone } from './welcome-steps';
export const FACTORY_TIERS = [
  { key: 'standard', label: 'Standard' },
  { key: 'core', label: 'Droid Core' },
] as const;
const OVERAGE_LABELS: Record<FactoryOveragePreference, string> = { droidCore: 'Droid Core fallback', extraUsage: 'Extra Usage' };
export const factoryBalance = (s: FactoryLimitsState): string => `$${(s.extraUsageBalanceCents / 100).toFixed(2)}`;
export const factoryReset = (w: UsageWindow, now: number): string =>
  w.resetsAt === null ? (w.usedPercent === 0 ? 'Window not started' : 'Reset time not reported') : w.resetsAt <= now ? 'Reset due · awaiting update' : `Resets in ${durationWords(w.resetsAt - now)}`;
export const factoryLimitsSummary = (s: FactoryLimitsState): string => `Extra Usage ${factoryBalance(s)} · Overage: ${s.overagePreference ? OVERAGE_LABELS[s.overagePreference] : 'Not selected'}`;
export function autoContinueSummary(): string {
  const s = store.limitAutoContinue;
  const fallback = s.droidCoreFallback === 'block' ? 'Block Droid Core fallback' : 'Allow Droid Core fallback';
  if (!s.on) return `Auto-continue: Off · ${fallback}`;
  const resume = s.droidCoreFallback === 'block' ? 'resume on Standard' : s.resumeOn === 'standard' ? 'resume on Standard' : s.resumeOn === 'core' ? 'resume on Droid Core' : 'resume on either reset';
  return `Auto-continue: On (${resume}) · ${fallback}`;
}
export function factoryLimitsNote(factory: FactoryState): string | null {
  const s = factory.limits;
  if (!factory.connection.connected) return 'Connect a Factory API key in Settings → Connections to read limits.';
  if (factory.connection.rejected) return 'Factory rejected the office’s key. Check or replace it in Settings → Connections.';
  if (s.error) return `Couldn’t read Factory limits: ${s.error}`;
  if (s.hasActiveSubscription === false) return 'No active Factory subscription. Factory-hosted models are unavailable.';
  if (s.usesTokenRateLimitsBilling === false || (s.fetchedAt !== null && s.usesTokenRateLimitsBilling !== true)) return 'Token rate-limit windows do not apply to this Factory organization.';
  return s.fetchedAt !== null && !s.limits.standard ? 'Factory did not report Standard token rate-limit windows.' : factoryLimitsActive(s) ? null : 'Reading Factory limits…';
}
export function factoryLimitsView(factory: FactoryState, now: number): HTMLElement[] {
  const s = factory.limits;
  const note = factoryLimitsNote(factory);
  if (!factory.connection.connected || factory.connection.rejected) return [h('p.note.info', {}, note)];
  const nodes: HTMLElement[] = note ? [h('p.note', { class: s.error || s.hasActiveSubscription === false ? 'warn' : 'info' }, note)] : [];
  if (!factoryLimitsActive(s)) return nodes;
  nodes.push(
    h(
      'div.factory-limit-tiers',
      {},
      ...FACTORY_TIERS.map(({ key, label }) => {
        const windows = factoryWindows(s, key);
        return h(
          'section.stack.tight.factory-limit-tier',
          {},
          h('b', {}, `Factory ${label}`),
          windows.length
            ? h(
                'ul.factory-limit-windows',
                {},
                ...windows.map((w) => {
                  const left = percentLeft(w);
                  const reset = factoryReset(w, now);
                  const bar = h('span.subs-usage-bar', { class: usageTone(w), role: 'meter', 'aria-label': `${label} ${w.name} quota remaining`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': left }, h('span'));
                  bar.style.setProperty('--left', `${left}%`);
                  return h('li.stack.tight', {}, h('div.row.between', {}, h('span', {}, w.name), h('span', {}, `${left}% left`)), bar, h('small', { title: w.resetsAt === null ? reset : new Date(w.resetsAt).toLocaleString() }, reset));
                }),
              )
            : h('small', {}, `No ${label} windows reported`),
        );
      }),
    ),
    h('p.factory-limit-summary', {}, factoryLimitsSummary(s)),
    h('small', {}, autoContinueSummary()),
  );
  if (!s.extraUsageAllowed) nodes.push(h('small', {}, 'Extra Usage is not enabled for this organization.'));
  return nodes;
}
export function factoryLimitsPanel(): { element: HTMLElement; dispose(): void } {
  const body = h('div.stack');
  const preference = h('select.select', { 'aria-label': 'Overage preference' }, h('option', { value: '', disabled: true }, 'Not set'), h('option', { value: 'droidCore' }, 'Droid Core'), h('option', { value: 'extraUsage' }, 'Extra Usage'));
  const error = h('p.note.bad', { role: 'alert' });
  const control = field('Overage preference', preference, 'Used when Standard runs out. Extra Usage spends your prepaid balance; Droid Core uses its separate quota.');
  const refresh = h('button.btn.sm', { type: 'button', onclick: () => refreshFactory('limits') }, 'Refresh limits');
  const element = h('section.stack.factory-limits', { 'aria-label': 'Factory limits and overage' }, body, control, error, h('div.row', {}, refresh));
  let [busy, failure, drawn] = [false, '', ''];
  const paint = () => {
    const { connection, limits: s } = store.factory;
    const now = Date.now();
    const next = JSON.stringify([connection, s, store.limitAutoContinue, Math.floor(now / 30_000)]);
    if (next !== drawn) void ((drawn = next), body.replaceChildren(...factoryLimitsView(store.factory, now)));
    const online = connection.connected && !connection.rejected;
    const writable = online && factoryLimitsActive(s) && s.canManageOverage;
    void (control.classList.toggle('hidden', !writable), (preference.disabled = busy || !writable), (preference.value = s.overagePreference ?? ''), (refresh.disabled = busy || !online), (error.textContent = failure));
    error.classList.toggle('hidden', !failure);
  };
  preference.addEventListener('change', () => {
    const value = preference.value;
    if (preference.disabled || (value !== 'droidCore' && value !== 'extraUsage')) return paint();
    if (value === store.factory.limits.overagePreference) return;
    if (
      !confirm(
        value === 'extraUsage'
          ? 'Use Extra Usage when Factory Standard runs out? This can spend your prepaid Extra Usage balance.'
          : 'Use Droid Core when Factory Standard runs out? Standard models will stop at their limit instead of spending Extra Usage.',
      )
    )
      return paint();
    void ((busy = true), (failure = ''), paint());
    void (async () => {
      try {
        void (await factoryFetch('limits', '/overage', { method: 'POST', body: { overagePreference: value } }), await refreshFactory('limits'));
      } catch (err) {
        failure = errMsg(err, 'Couldn’t change the overage preference.');
      } finally {
        void ((busy = false), paint());
      }
    })();
  });
  const [off, offAuto, unwatch, timer] = [store.on('factory', paint), store.on('limitAutoContinue', paint), watchFactory('limits'), setInterval(paint, 30_000)];
  return paint(), { element, dispose: () => void (off(), offAuto(), unwatch(), clearInterval(timer)) };
}
export function openFactoryLimits() {
  const panel = factoryLimitsPanel();
  return openModal(h('div.modal.factory-limits-modal', {}, windowHeader('Factory Limits & Overage', 'Standard and Droid Core · 5-hour, weekly and monthly quotas'), h('div.body', {}, panel.element)), { size: 'lg', onClose: panel.dispose });
}
