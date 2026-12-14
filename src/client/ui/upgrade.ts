import type { UpgradeState, VersionInfo } from '../../shared/protocol';
import type { Net } from '../net';
import { isAsleep } from '../../shared/status';
import { store } from '../state';
import { closeAllModals, h, openModal, timeAgo, type Modal } from './dom';
import { reloadPage } from '../leave';
const version = (v: VersionInfo) =>
  h('div.list.boxed', {}, h('div.list-row', {}, h('code.upgrade-sha', {}, v.sha), h('span.list-main', {}, h('span.list-title', { title: v.subject }, v.subject)), h('span.list-end.setting-meta', {}, timeAgo(v.date))));
export function openUpgrade(net: Net) {
  const body = h('div.body.stack.upgrade');
  const close = h('button.btn.close', { 'aria-label': 'Close' }, '✕');
  const recheck = h('button.btn', { type: 'button', onclick: () => net.send({ t: 'upgrade.check' }) }, 'Check again');
  const go = h('button.btn.primary', { type: 'button', onclick: () => net.send({ t: 'upgrade.start' }) }, 'Upgrade now');
  const el = h(
    'div.modal',
    { role: 'dialog', 'aria-label': 'Upgrade the office' },
    h('header', {}, h('div.titles', {}, h('h2', {}, 'Upgrade the office'), h('p.sub', {}, 'What’s running, and what’s new upstream.')), close),
    body,
    h('footer', {}, h('span.grow', {}), recheck, go),
  );
  const render = () => {
    const u = store.upgrade;
    body.replaceChildren();
    if (u.current) body.append(h('section.section', {}, h('div.eyebrow', {}, 'Running now'), version(u.current)));
    const busy = u.phase === 'building' || u.phase === 'restarting';
    void ((recheck.disabled = !!u.checking || busy), (go.disabled = !u.latest || !!u.checking || busy));
    if (u.phase === 'building')
      body.append(h('p.note.info.upgrade-status', {}, h('span.spinner'), `Building ${u.latest?.sha ?? 'the new version'}${u.by ? ` (started by ${u.by})` : ''}. The office keeps working until it restarts, usually in a minute or two.`));
    else if (u.phase === 'failed' && u.error) body.append(h('pre.setting-error', {}, u.error));
    if (u.checking) body.append(h('p.note.info.upgrade-status', {}, h('span.spinner'), 'Checking GitHub for changes…'));
    else if (u.error && u.phase !== 'failed') body.append(h('p.note.bad', {}, u.error));
    else if (!u.latest && u.checkedAt) body.append(h('p.note.good', {}, `Up to date (checked ${timeAgo(u.checkedAt)})`));
    if (u.latest) {
      const n = u.behind ?? u.changes?.length ?? 0;
      const shown = u.changes?.length ?? 0;
      body.append(
        h(
          'section.section',
          {},
          h('div.eyebrow', {}, `New: ${n >= 50 ? '50+' : n} change${n === 1 ? '' : 's'}`),
          h('ul.list.boxed.upgrade-changes', {}, ...(u.changes ?? []).map((c) => h('li.list-row', {}, h('code.upgrade-sha', {}, c.sha), h('span.list-main', {}, h('span.list-title', { title: c.subject }, c.subject))))),
        ),
      );
      if (n > shown) body.append(h('p.setting-meta', {}, `…and ${n >= 50 ? 'more' : `${n - shown} more`}`));
      if (!busy) {
        const awake = [...store.workers.values()].some((w) => !isAsleep(w.status));
        body.append(
          h(
            'p.field-hint',
            {},
            'Upgrading builds the new version while the office keeps running, then restarts it. Everyone reconnects on the new version automatically. ',
            awake ? 'Workers keep working through the restart, and whatever they were in the middle of carries on.' : '',
          ),
        );
      }
    }
  };
  const unsub = store.on('upgrade', render);
  const unsubWorkers = store.on('workers', render);
  const modal = openModal(el, { onClose: () => void (unsub(), unsubWorkers()) });
  void (close.addEventListener('click', () => modal.close()), render(), net.send({ t: 'upgrade.check' }));
}
let restartModal: Modal | null = null;
let restartPending = false;
export const restarting = () => restartPending;
let restartBody: HTMLElement | null = null;
let slowTimer: ReturnType<typeof setTimeout> | undefined;
function restartDialog(title: string, ...content: (Node | string)[]) {
  if (!restartModal) {
    void (closeAllModals(), (restartBody = h('div.body.stack.restart-body')));
    const el = h('div.modal.sm.restart', { role: 'alertdialog', 'aria-label': 'The office is upgrading' }, h('header', {}, h('h2', {})), restartBody);
    restartModal = openModal(el, { backdropCloses: false, onClose: () => void ((restartModal = null), (restartBody = null)) });
  }
  void ((restartModal.el.querySelector('h2')!.textContent = title), restartBody!.replaceChildren(...content));
}
export function showRestarting(u: UpgradeState, net: Net) {
  void (net.expectRestart(), (restartPending = true));
  restartDialog(
    'Upgrading the office',
    h('div.restart-art', {}, '🏗️'),
    h('p', {}, `${u.by ? `${u.by} is upgrading` : 'Upgrading'} the office${u.latest ? ` to ${u.latest.sha}: “${u.latest.subject}”` : ''}.`),
    h('p.note.info.upgrade-status', {}, h('span.spinner'), 'Restarting… you’ll be back in a few seconds. No need to do anything.'),
  );
  clearTimeout(slowTimer);
  slowTimer = setTimeout(() => restartBody?.append(h('p.field-hint', {}, 'This is taking longer than usual. ', h('button.btn.sm', { type: 'button', onclick: () => reloadPage() }, 'Try reloading'))), 3 * 60_000);
}
export function showUpgraded(u: UpgradeState) {
  clearTimeout(slowTimer);
  const v = u.current;
  restartDialog(
    'The office has been upgraded',
    h('div.restart-art', {}, '🎉'),
    v ? h('p', {}, 'Now running ', h('code', {}, v.sha), `: “${v.subject}”`) : h('p', {}, 'A new version is running.'),
    h('p.note.good.upgrade-status', {}, h('span.spinner'), 'Loading the new version…'),
  );
  setTimeout(() => reloadPage(), 2500);
}
