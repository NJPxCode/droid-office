import { qrCode } from './svg/dom';
import type { PairedDevice, PairingAddress, PairingState } from '../../shared/devices';
import { withToken } from '../token';
import { h, openModal, timeAgo } from './dom';
import { emptyState, windowHeader } from './kit';
import { icon } from './icons';
import { openCompanion } from './companion';
const KIND: Record<PairingAddress['kind'], string> = { wifi: 'Wi-Fi', tailscale: 'Tailscale' };
export function openPhone(onChange?: (devices: PairedDevice[]) => void) {
  const tile = h('div.phone-qr', { 'aria-busy': 'true' }, h('div.spinner'));
  const caption = h('p.phone-qr-caption', {}, 'Scan with ', h('b', {}, 'Droid Office for Android'));
  const addresses = h('ul.list.boxed.phone-addrs', { 'aria-label': 'Addresses in the code' });
  const addressNote = h('p.field-hint.phone-addr-note');
  const devicesList = h('ul.list.boxed.phone-devices', { 'aria-label': 'Paired phones' });
  const devicesCount = h('span.phone-count');
  const status = h('p.note.phone-status', { role: 'status', 'aria-live': 'polite' });
  const steps = h(
    'ol.phone-steps',
    {},
    h('li', {}, h('span', {}, h('b', {}, 'Sign both devices in to Tailscale'), ', then open Droid Office for Android on your phone.')),
    h('li', {}, h('span', {}, 'Start pairing in the app and point the camera at this code.')),
    h('li', {}, h('span', {}, 'Your phone shows up under ', h('b', {}, 'Paired phones'), '. Hire workers, watch their terminals and prompt them from it.')),
  );
  const pairCard = h('section.phone-pair', {}, h('div.phone-qr-col', {}, tile, caption), h('div.phone-side', {}, steps, h('div.section.phone-addr-section', {}, h('div.eyebrow', {}, 'In this code'), addresses, addressNote)));
  const paired = h('section.section.phone-paired', {}, h('div.eyebrow', {}, 'Paired phones', devicesCount), devicesList);
  const companion = h(
    'button.phone-web',
    { type: 'button', onclick: () => openCompanion() },
    h('span.phone-web-icon', {}, icon('monitor', 18)),
    h('span.phone-web-text', {}, h('b', {}, 'Web companion & remote access'), h('small', {}, 'Open the companion here, or manage Tailscale HTTPS for remote browsers and Android.')),
    h('span.btn.sm', {}, 'Web companion', icon('external', 12)),
  );
  const footer = h('footer', {}, h('span.grow', {}, 'The code changes every time the office starts. A paired phone stays paired until you forget it.'));
  const el = h('div.modal.lg.phone', { role: 'dialog', 'aria-label': 'Phone' }, windowHeader('📱 Phone', 'Droid Office for Android'), h('div.body', {}, h('div.stack.loose', {}, pairCard, status, paired, companion)), footer);
  let link = '';
  let known: Set<string> | undefined;
  const fresh = new Set<string>();
  let armed = '';
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let stopped = false;
  let last: PairingState | undefined;
  const paintQr = (state: PairingState) => {
    tile.removeAttribute('aria-busy');
    if (state.link && state.link === link) return;
    void ((link = state.link ?? ''), tile.classList.toggle('off', !state.link));
    if (state.link) tile.replaceChildren(qrCode(state.link), ...['tl', 'tr', 'bl', 'br'].map((c) => h('i.phone-corner', { class: c, 'aria-hidden': 'true' })));
    else tile.replaceChildren(h('div.phone-qr-off', {}, h('span', { 'aria-hidden': 'true' }, '🔌'), h('p', {}, state.reason ?? 'Nothing off this machine can reach the office.')));
    caption.classList.toggle('hidden', !state.link);
  };
  const paintAddresses = (state: PairingState) => {
    addresses.replaceChildren(
      ...state.addresses.map((a) =>
        h(
          'li.list-row',
          { class: a.kind },
          h('span.phone-kind', { class: a.kind }, KIND[a.kind]),
          h('code.list-main', { title: a.url }, a.url.replace(/^https?:\/\//, '')),
          a.kind === 'tailscale' && h('span.list-end.phone-hint', {}, a.dns ? 'MagicDNS' : 'tailnet IP'),
        ),
      ),
    );
    addresses.classList.toggle('hidden', !state.addresses.length);
    addressNote.textContent = !state.addresses.length ? '' : 'Tailscale HTTPS works from anywhere on your tailnet. Both devices need Tailscale, even on the same Wi-Fi. Pair again if you previously used an HTTP address.';
  };
  const forgetButton = (d: PairedDevice) => {
    const b = h('button.btn.sm', { type: 'button', title: `Unpair ${d.name}: its token stops working right away` }, armed === d.id ? 'Sure? Forget' : 'Forget') as HTMLButtonElement;
    if (armed === d.id) b.classList.add('danger');
    b.addEventListener('click', () => {
      if (armed !== d.id) {
        void ((armed = d.id),
        clearTimeout(armTimer),
        (armTimer = setTimeout(() => {
          armed = '';
          if (last) paintDevices(last);
        }, 4000)));
        if (last) paintDevices(last);
        return;
      }
      void ((armed = ''), (b.disabled = true), void request('DELETE', `/api/mobile/devices/${encodeURIComponent(d.id)}`));
    });
    return b;
  };
  const paintDevices = (state: PairingState) => {
    const list = state.devices.filter((d) => d.kind !== 'browser');
    devicesCount.textContent = list.length ? String(list.length) : '';
    if (!list.length) {
      devicesList.replaceChildren(h('li.phone-empty', {}, emptyState('📵', 'No phones paired yet', 'Scan the code with Droid Office for Android.')));
      return;
    }
    devicesList.replaceChildren(
      ...list.map((d) =>
        h(
          'li.list-row',
          { class: fresh.has(d.id) ? 'fresh' : '' },
          h('span.list-icon.phone-icon', { 'aria-hidden': 'true' }, '📱'),
          h(
            'div.list-main',
            {},
            h('div.list-title.phone-name', { title: d.name }, h('span.phone-name-text', {}, d.name), fresh.has(d.id) && h('span.pill.phone-new', {}, 'Just paired')),
            h('div.list-meta', { title: `Paired ${new Date(d.pairedAt).toLocaleString()} · last seen ${new Date(d.lastSeenAt).toLocaleString()}` }, `Paired ${timeAgo(d.pairedAt)} · seen ${timeAgo(d.lastSeenAt)}`),
          ),
          h('div.list-end', {}, forgetButton(d)),
        ),
      ),
    );
  };
  const paint = (state: PairingState) => {
    last = state;
    if (known) for (const d of state.devices) if (!known.has(d.id)) fresh.add(d.id);
    void ((known = new Set(state.devices.map((d) => d.id))), paintQr(state), paintAddresses(state), paintDevices(state));
    const newest = state.devices.find((d) => fresh.has(d.id));
    void ((status.textContent = newest ? `${newest.name} is paired. You can close this window.` : ''), status.classList.toggle('good', !!newest), onChange?.(state.devices));
  };
  const fail = (text: string, final = false) => {
    void ((stopped ||= final), (status.textContent = text), status.classList.remove('good'), status.classList.add('bad'));
    if (final) for (const part of [pairCard, paired, footer]) part.classList.add('hidden');
  };
  const request = async (method: 'GET' | 'DELETE', path: string) => {
    clearTimeout(timer);
    try {
      const res = await fetch(withToken(path), { method, credentials: 'same-origin', cache: 'no-store' });
      if (disposed) return;
      if (res.status === 403) return fail('Pair phones from the office on its own machine (this page is another device). Open the office there, or in the Mac app, and come back here.', true);
      if (res.status === 401) return fail('The office restarted: reopen it from the join link in its terminal.', true);
      const body = (await res.json()) as PairingState | { error?: string };
      if (!res.ok) throw new Error(('error' in body && body.error) || `Request failed (${res.status})`);
      void (status.classList.remove('bad'), paint(body as PairingState));
    } catch (err) {
      if (!disposed) fail(err instanceof Error ? err.message : 'Could not reach the office. Retrying…');
    } finally {
      if (!disposed && !stopped) timer = setTimeout(() => void request('GET', '/api/mobile/pairing'), 3000);
    }
  };
  void (openModal(el, { doing: '📱 pairing a phone', onClose: () => void ((disposed = true), clearTimeout(timer), clearTimeout(armTimer)) }), void request('GET', '/api/mobile/pairing'));
}
export async function pairedPhones(): Promise<PairedDevice[] | string> {
  try {
    const res = await fetch(withToken('/api/mobile/pairing'), { credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 403) return 'Phones pair from the office on its own machine.';
    return !res.ok ? 'Could not read the paired phones.' : ((await res.json()) as PairingState).devices.filter((d) => d.kind !== 'browser');
  } catch {
    return 'Could not reach the office.';
  }
}
