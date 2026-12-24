import { store } from '../state';
import { claimEscape, h, openModal } from './dom';
import { windowHeader } from './kit';
import { proxyLine, RingTips, subscriptionsView } from './subscriptions-rings';
import { openFactoryLimits } from './factory-limits';
import { factoryLimitsActive } from '../../shared/factory-limits';
import { watchFactory } from '../factory';
export function openSubscriptionsStatus() {
  const proxy = h('span.subs-proxy');
  const body = h('div.body.stack');
  const hint = h('span.grow', {}, 'Manage accounts in Settings → Connections → Subscriptions');
  const limits = h('button.btn.sm', { type: 'button', onclick: () => openFactoryLimits() }, 'Factory Limits & Overage');
  const footer = h('footer', {}, hint, limits);
  const content = h('div.modal.subs-status', {}, windowHeader('Subscriptions', proxy), body, footer);
  const tips = new RingTips();
  let shown = '';
  const paint = () => {
    const s = store.subscriptions;
    const now = Date.now();
    const factory = store.factory;
    const online = factory.connection.connected && !factory.connection.rejected;
    const active = online && factoryLimitsActive(factory.limits);
    const quotas = active ? factory.limits : undefined;
    const base = proxyLine(s);
    void ((proxy.textContent = active ? `Factory quotas · ${base}` : base), (proxy.dataset.phase = s.proxy.phase));
    const showHint = s.proxy.phase !== 'unsupported';
    void (hint.classList.toggle('hidden', !showHint), limits.classList.toggle('hidden', !online), footer.classList.toggle('hidden', !showHint && !online));
    const next = JSON.stringify([s.proxy, s.models, s.providers, quotas ?? null, online, Math.floor(now / 60_000)]);
    if (next === shown) return;
    shown = next;
    const keep = tips.current;
    const focused = body.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.account : undefined;
    const view = subscriptionsView(s, now, undefined, quotas);
    void (body.replaceChildren(...view.nodes), tips.attach(view.rings, keep, focused));
  };
  paint();
  const off = store.on('subscriptions', paint);
  const offFactory = store.on('factory', paint);
  const unwatch = watchFactory('limits');
  const timer = setInterval(paint, 30_000);
  const unclaim = claimEscape(content, () => tips.dismiss());
  content.addEventListener('pointerdown', (e) => {
    if (!(e.target as Element | null)?.closest?.('.subs-tile')) tips.dismiss();
  });
  const modal = openModal(content, { onClose: () => void (off(), offFactory(), unwatch(), clearInterval(timer), unclaim()) });
  return modal;
}
