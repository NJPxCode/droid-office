import { FACTORY_GROUPS, FACTORY_KEYS_URL, type FactoryCapability } from '../../shared/factory';
import { onFactorySetup, refreshFactory } from '../factory';
import type { Net } from '../net';
import { store } from '../state';
import { h, timeAgo } from './dom';
import { factoryLimitsPanel } from './factory-limits';
import { disclosure } from './kit';
const MARK: Record<FactoryCapability['status'], string> = { ok: '✓', denied: '✗', checking: '…', error: '!' };
const STATUS: Record<FactoryCapability['status'], string> = { ok: 'Yes', denied: 'No', checking: 'Checking', error: 'Unknown' };
function capabilityRow(c: FactoryCapability, label: string) {
  const why = c.status === 'checking' ? 'Checking…' : c.status === 'denied' ? (c.reason ?? 'No access') : c.status === 'error' ? `Couldn’t check: ${c.reason ?? 'no answer'}` : c.reason;
  return h(
    'li.group-row',
    { class: c.status, title: c.detail ?? '' },
    h('div.group-label', {}, h('b', {}, label), why ? h('small', {}, why) : null),
    h('span.factory-mark', { 'aria-label': c.status === 'ok' ? 'Yes' : c.status === 'denied' ? 'No' : c.status }, h('span', { 'aria-hidden': 'true' }, MARK[c.status]), STATUS[c.status]),
  );
}
export function factoryKeySettings(net: Net): { key: { desc: Node; below: Node[] }; dispose: () => void } {
  const keyInput = h('input.input', { type: 'password', placeholder: 'fk-…', 'aria-label': 'Factory API key', spellcheck: 'false', autocomplete: 'new-password' }) as HTMLInputElement;
  const connect = h('button.btn.primary', { type: 'button' }, 'Connect') as HTMLButtonElement;
  const cancel = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const form = h('div.row.wrap', {}, h('div.input-group.grow', {}, keyInput, connect), cancel);
  const intro = h(
    'small.factory-intro',
    {},
    'Brings your Factory computers, sessions, credits, CI and AutoWiki into the office. Make a key at ',
    h('a', { href: FACTORY_KEYS_URL, target: '_blank', rel: 'noopener noreferrer' }, 'app.factory.ai/settings/api-keys'),
    '; it stays on this machine.',
  );
  const [who, facts, rejected, error] = [h('span.factory-who'), h('span.setting-meta'), h('p.note.bad'), h('p.note.bad', { role: 'alert' })];
  const summary = h('small.stack.tight', {}, who, facts);
  const check = h('button.btn.sm', { type: 'button', onclick: () => refreshFactory() }, 'Check again') as HTMLButtonElement;
  const replace = h('button.btn.sm', { type: 'button', onclick: () => void ((replacing = true), (failure = ''), paint(), keyInput.focus()) }, 'Replace key');
  const remove = h(
    'button.btn.sm.danger',
    {
      type: 'button',
      onclick: () => {
        if (confirm('Disconnect the office from Factory? It forgets the key, and the Factory boards and windows go blank until someone connects it again.')) net.send({ t: 'factory.disconnect' });
      },
    },
    'Disconnect',
  );
  const actions = h('div.row', {}, check, replace, remove);
  const caps = h('ul.group.factory-caps', { 'aria-label': 'What the key can reach' });
  const reach = disclosure('What the key reaches', caps);
  const limits = factoryLimitsPanel();
  let [busy, replacing, failure] = [false, false, ''];
  const paint = () => {
    const c = store.factory.connection;
    const editing = !c.connected || replacing;
    for (const el of [summary, rejected, actions, reach]) el.classList.toggle('hidden', editing);
    void (form.classList.toggle('hidden', !editing), intro.classList.toggle('hidden', !editing), cancel.classList.toggle('hidden', !c.connected), (connect.disabled = busy));
    void ((connect.textContent = busy ? 'Checking…' : c.connected ? 'Use this key' : 'Connect'), (keyInput.disabled = busy), error.classList.toggle('hidden', !failure), (error.textContent = failure));
    if (!c.connected) return;
    const a = c.account;
    who.textContent = a ? `${a.name}${a.email && a.email !== a.name ? ` · ${a.email}` : ''}` : 'Connected to Factory';
    const members = c.members !== undefined ? `${c.members}${c.membersMore ? '+' : ''} ${c.members === 1 && !c.membersMore ? 'member' : 'members'} in the organization` : '';
    facts.textContent = [`Key ${c.fingerprint ?? ''}`, c.at ? `connected ${timeAgo(c.at)}` : '', members, c.checking ? 'checking now…' : c.checkedAt ? `checked ${timeAgo(c.checkedAt)}` : ''].filter(Boolean).join(' · ');
    rejected.classList.toggle('hidden', !c.rejected);
    rejected.textContent = c.rejected ? `Key rejected: Factory turned it down (${c.rejected}). The office has stopped reading Factory. Check again, or replace the key.` : '';
    const found = FACTORY_GROUPS.map((g) => c.capabilities.find((x) => x.group === g.id) ?? ({ group: g.id, status: 'checking' } as FactoryCapability));
    caps.replaceChildren(...found.map((cap, i) => capabilityRow(cap, FACTORY_GROUPS[i].label)));
    void ((reach.meta.textContent = found.some((cap) => cap.status === 'checking') ? 'Checking…' : `${found.filter((cap) => cap.status === 'ok').length} of ${found.length}`), (check.disabled = !!c.checking));
    check.textContent = c.checking ? 'Checking…' : 'Check again';
  };
  const send = () => {
    const key = keyInput.value.trim();
    if (!key) return keyInput.focus();
    void ((busy = true), (failure = ''), net.send({ t: 'factory.connect', key }), paint());
  };
  void (connect.addEventListener('click', send),
  keyInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') send();
  }));
  cancel.addEventListener('click', () => void ((replacing = false), (failure = ''), (keyInput.value = ''), paint()));
  const offSetup = onFactorySetup((msg) => {
    void ((busy = false), (failure = msg.error ?? ''));
    if (msg.ok) void ((replacing = false), (keyInput.value = ''));
    paint();
  });
  const [offState, timer] = [store.on('factory', paint), setInterval(paint, 30_000)];
  paint();
  return { key: { desc: h('span.stack.tight', {}, intro, summary), below: [form, error, rejected, actions, reach, limits.element] }, dispose: () => void (offSetup(), offState(), clearInterval(timer), limits.dispose()) };
}
