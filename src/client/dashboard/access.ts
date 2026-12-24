import { originKind, type OriginKind } from '../../shared/devices';
import { guestUnavailableView } from '../dashboard-guest';
import { isBrowserCredential, type BrowserCredential } from '../browser-session';
import { withToken } from '../token';
import { h, openModal, toast } from '../ui/dom';
import { icon, type IconName } from '../ui/icons';
import { windowHeader } from '../ui/kit';
import type { DashboardConnection, Gate } from './connection';
export function createDashboardAccess(connection: DashboardConnection, paint: () => void, floorClosed: () => boolean, workerAbsent: () => boolean, pinnedWorkerName: () => string | undefined) {
  const { net, status, guestToken, arrivedWithLink, forgetAccess } = connection;
  let pairing = false;
  const where: OriginKind = originKind(location.hostname);
  const WHERE: Record<OriginKind, { icon: IconName; label: string; line: string }> = {
    local: { icon: 'monitor', label: 'This computer', line: 'You are on the computer that runs the office. It always opens here: there is nothing to pair.' },
    lan: { icon: 'wifi', label: 'Network', line: 'LAN-only access is no longer supported. Open the Tailscale HTTPS pairing link from the office instead.' },
    tailscale: { icon: 'globe', label: 'Tailscale', line: 'You reached the office over Tailscale. This works from anywhere, while this computer is signed in to the same tailnet.' },
  };
  function defaultBrowserName() {
    const ua = navigator.userAgent;
    const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    const os = /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
    const name = os ? `${browser} on ${os}` : browser;
    return where === 'local' ? name : `${name} · ${WHERE[where].label}`;
  }
  const bannerIcon = h('span.dash-banner-icon');
  const bannerText = h('p.dash-banner-text');
  const bannerActions = h('div.dash-banner-actions');
  const banner = h('div.dash-banner', { hidden: true }, bannerIcon, bannerText, bannerActions);
  const authPanel = h('section.dash-gate', { hidden: true });
  let bannerKey = '';
  function paintBanner() {
    let tone = '';
    let text = '';
    let glyph: IconName = 'alert';
    let actionKind = '';
    const pinnedLast = pinnedWorkerName();
    if (status.authorized && !net.up) {
      tone = 'warn';
      if (!navigator.onLine) text = 'This computer is offline. Worker actions and terminal input are off; nothing will be replayed.';
      else if (guestToken) text = 'The office is offline or restarting. What you see may be out of date. Reconnecting…';
      else text = 'Disconnected from the office. What you see may be out of date, and nothing you type is queued. Reconnecting…';
      actionKind = 'reconnect';
    } else if (workerAbsent() && pinnedLast) void ((tone = 'info'), (glyph = 'home'), (text = `${pinnedLast} has left. This is the last of its work this link showed.`));
    else if (status.notice) void ((tone = 'info'), (text = status.notice), (actionKind = 'dismiss'));
    else if (status.authorized && !connection.credential && !guestToken && where !== 'local')
      void ((tone = 'accent'), (glyph = 'key'), (text = 'This browser is using the office’s link for this start. Pair it to keep access after the office restarts.'), (actionKind = 'pair'));
    const key = `${tone}\0${glyph}\0${text}\0${actionKind}`;
    if (key === bannerKey) return;
    bannerKey = key;
    const actions: HTMLElement[] = [];
    if (actionKind === 'reconnect') actions.push(h('button.btn.sm', { type: 'button', onclick: () => void net.connect() }, icon('refresh', 14), 'Reconnect'));
    else if (actionKind === 'dismiss') actions.push(h('button.btn.ghost.sm', { type: 'button', 'aria-label': 'Dismiss', onclick: () => void ((status.notice = ''), paint()) }, '✕'));
    else if (actionKind === 'pair') actions.push(h('button.btn.accent.sm', { type: 'button', onclick: () => accessDialog() }, 'Pair this browser'));
    void ((banner.hidden = !text), (banner.dataset.tone = tone), bannerIcon.replaceChildren(icon(glyph, 16)), (bannerText.textContent = text), bannerActions.replaceChildren(...actions));
  }
  function paintGuestGate() {
    const { gate, guestReason, abilities } = connection;
    const retry = h('button.btn.primary', { type: 'button', onclick: () => connection.retry(true) }, icon('refresh', 14), 'Try again');
    let view: { gate: string; children: (HTMLElement | null)[] };
    if (floorClosed()) {
      const multi = (abilities.floors?.length ?? 0) > 1;
      view = {
        gate: 'closed',
        children: [
          h('div.dash-gate-icon', {}, icon('power', 28)),
          h('h2', {}, multi ? 'None of these floors are open right now' : 'This floor isn’t open right now'),
          h('p', {}, multi ? 'The shared view comes back by itself when one of the shared floors opens again.' : 'The shared view comes back by itself when the floor opens again.'),
        ],
      };
    } else if (workerAbsent())
      view = { gate: 'left', children: [h('div.dash-gate-icon', {}, icon('home', 28)), h('h2', {}, 'This worker has left'), h('p', {}, 'The worker this link shows was sent home or finished its work. There is nothing more to see here.')] };
    else if (gate === 'ended') {
      const { title, text } = guestUnavailableView(guestReason);
      view = {
        gate: 'ended',
        children: [h('div.dash-gate-icon.warn', {}, icon(guestReason === 'disabled' ? 'power' : 'lock', 28)), h('h2', {}, title), h('p', {}, text), guestReason === 'disabled' ? h('div.row.dash-gate-actions', {}, retry) : null],
      };
    } else if (gate === 'unreachable')
      view = {
        gate: 'unreachable',
        children: [
          h('div.dash-gate-icon.warn', {}, icon('alert', 28)),
          h('h2', {}, 'The office is offline or restarting'),
          h('p', {}, 'This page reconnects by itself as soon as the office is back.'),
          h('div.row.dash-gate-actions', {}, retry),
        ],
      };
    else view = { gate: 'connecting', children: [h('div.spinner'), h('h2', {}, 'Opening the shared view…')] };
    void ((authPanel.dataset.gate = view.gate), authPanel.replaceChildren(h('div.dash-gate-card', {}, ...view.children)));
  }
  function paintGate() {
    const { gate, guestOrigin } = connection;
    if (guestToken || guestOrigin) return paintGuestGate();
    const steps = (
      where === 'local'
        ? []
        : [
            h('span', {}, 'On the office’s computer, open ', h('b', {}, '⚙️ Settings → Devices & sharing → Phone & web → Web companion'), '.'),
            h('span', {}, 'Click ', h('b', {}, 'Copy pairing link'), ' beside Tailscale HTTPS, then paste the complete link into this browser.'),
            h('span', {}, 'Choose ', h('b', {}, 'Pair this browser'), ' before refreshing, then bookmark the page.'),
          ]
    ).map((s, i) => h('li', {}, h('span.dash-step-no', {}, String(i + 1)), s));
    const whereChip = h('p.dash-where-chip', {}, icon(WHERE[where].icon, 14), h('span', {}, `${WHERE[where].label} · ${location.host}`));
    const forget = h('button.btn', { type: 'button', onclick: () => forgetAccess('Saved access forgotten. Open a fresh link from the office to pair again.') }, 'Forget saved access');
    const retry = h('button.btn.primary', { type: 'button', onclick: () => connection.retry() }, icon('refresh', 14), 'Try again');
    const views: Record<Gate, () => HTMLElement[]> = {
      connecting: () => [h('div.spinner'), h('h2', {}, 'Connecting to the office…')],
      unreachable: () => [
        h('div.dash-gate-icon.warn', {}, icon('alert', 28)),
        h('h2', {}, 'Can’t reach the office'),
        h('p', {}, 'Retrying by itself. Check that:'),
        h(
          'ul.dash-checks',
          {},
          h('li', {}, icon('check', 14), 'The office’s computer is awake, with Droid Office running.'),
          where === 'tailscale'
            ? h('li', {}, icon('check', 14), 'Tailscale is connected on both computers, on the same tailnet.')
            : where === 'lan'
              ? h('li', {}, icon('check', 14), 'Use the Tailscale HTTPS pairing link, with Tailscale connected on both computers.')
              : null,
        ),
        retry,
      ],
      access: () => [
        h('div.dash-gate-icon', {}, icon('lock', 28)),
        h('h2', {}, where === 'local' ? 'The office didn’t let this page in' : 'Open a pairing link to connect'),
        h(
          'p',
          {},
          arrivedWithLink
            ? 'That link is from an earlier start of the office, so it no longer opens it. Links change every time the office starts; a paired browser doesn’t need one.'
            : where === 'local'
              ? 'Try connecting again.'
              : 'You reached the office, but this browser has no access key. Typing the address alone won’t connect it or send an approval request to the office’s computer.',
        ),
        steps.length ? h('ol.dash-steps', {}, ...steps) : retry,
      ],
      revoked: () => [
        h('div.dash-gate-icon.warn', {}, icon('key', 28)),
        h('h2', {}, 'This browser isn’t paired any more'),
        h('p', {}, 'It was unpaired on the office, or its pairing expired. Forget the saved access here, then pair again with a fresh link.'),
        h('div.row.dash-gate-actions', {}, forget),
        h('ol.dash-steps', {}, ...steps),
      ],
      off: () => [
        h('div.dash-gate-icon', {}, icon('power', 28)),
        h('h2', {}, 'The web companion is off'),
        h('p', {}, 'It’s turned off on the office’s computer, in ', h('b', {}, '⚙️ Settings → Devices & sharing → Phone & web → Web companion'), '. Paired browsers stay paired, and this page opens by itself once it’s back on.'),
        h('div.row.dash-gate-actions', {}, retry),
      ],
      ended: () => [h('div.spinner')],
    };
    void ((authPanel.dataset.gate = gate), authPanel.replaceChildren(h('div.dash-gate-card', {}, ...views[gate](), gate === 'connecting' ? null : whereChip)));
  }
  function accessDialog() {
    if (guestToken) return;
    const info = WHERE[where];
    const note = h('p.note', { role: 'status', hidden: true });
    const fail = (text: string) => void ((note.hidden = false), (note.className = 'note bad'), (note.textContent = text));
    const whereCard = h('div.dash-where', { 'data-where': where }, h('span.dash-where-icon', {}, icon(info.icon, 20)), h('div.dash-where-text', {}, h('b', {}, info.label), h('code', {}, location.host), h('p', {}, info.line)));
    const footer = h('footer');
    const body = h('div.body.stack', {}, whereCard);
    const el = h('div.modal', { role: 'dialog', 'aria-label': 'Browser access' }, windowHeader('Browser access', status.officeName), body, footer);
    const modal = openModal(el);
    const deviceName = h('input.input', { value: defaultBrowserName(), maxlength: 64, 'aria-label': 'Name this browser' });
    const pair = h('button.btn.accent', { type: 'button', disabled: pairing }, icon('key', 14), 'Pair this browser');
    body.append(
      h(
        'p',
        {},
        'Pairing keeps this browser’s own access at ',
        h('code', {}, location.origin),
        ', so a bookmark opens the office after it restarts. It’s you, not a new account, and you can unpair it any time from the office’s Phone & web window.',
      ),
      h('div.field', {}, h('label', {}, 'Name'), deviceName, h('p.field-hint', {}, 'How the office lists it under Paired devices.')),
      h(
        'p.field-hint',
        {},
        `Each address pairs on its own: pairing ${location.host} doesn’t pair the office’s other addresses.${where === 'lan' ? ' Tailscale’s name works at home and away, so it’s the best one to bookmark on a laptop.' : ''}`,
      ),
      note,
    );
    footer.append(h('span.grow'), h('button.btn.ghost', { type: 'button', onclick: () => modal.close() }, 'Not now'), pair);
    const submit = () => {
      if (pairing || connection.credential) return;
      void ((pairing = true), (pair.disabled = true));
      void (async () => {
        try {
          const res = await fetch(withToken('/api/mobile/pair'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ device: deviceName.value, kind: 'browser' }), signal: AbortSignal.timeout(8000) });
          let body: BrowserCredential & { error?: string };
          try {
            body = (await res.json()) as BrowserCredential & { error?: string };
          } catch {
            throw new Error('The browser could not be paired.');
          }
          if (!res.ok) throw new Error(body.error ?? 'The browser could not be paired.');
          if (!isBrowserCredential(body)) throw new Error('The browser could not be paired.');
          const persisted = connection.keepAccess(body);
          modal.close();
          toast(
            persisted ? 'Paired. Bookmark this page: it opens the office from now on.' : 'Paired for this page only: this browser blocks storage. Unpair it from the office’s Phone & web window so no unused pairing is left.',
            persisted ? 'info' : 'warn',
          );
          void (void net.connect(), paint());
        } catch (error) {
          fail((error as Error).message);
        } finally {
          void ((pairing = false), (pair.disabled = !!connection.credential));
        }
      })();
    };
    void (pair.addEventListener('click', submit),
    deviceName.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    }),
    deviceName.select());
  }
  return { banner, authPanel, paintBanner, paintGate };
}
