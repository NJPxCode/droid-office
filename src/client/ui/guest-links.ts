import type { ServerMsg } from '../../shared/protocol';
import { h, openModal, toast } from './dom';
import { guestCountText, LIMITED_TEXT, limitedPage, linkEnded, switchEnabled, transportView, type ShareState } from './guest-links-model';
import { call, shareState, shareSummary, type Fail } from './guest-links/api';
import { createShareAuditList } from './guest-links/audit-list';
import { createShareForm } from './guest-links/create-form';
import { createShareLinksList } from './guest-links/links-list';
import { icon } from './icons';
import { toggle, windowHeader } from './kit';
export { shareState, shareSummary };
export type ShareFeed = { onMessage(fn: (msg: ServerMsg) => void): () => void };
export function openShare(feed: ShareFeed, onChange?: (state: ShareState | string) => void) {
  const controls = shareControls(feed, undefined, onChange);
  const footer = h('footer', {}, h('span.grow', {}, 'Guests never reach Settings, pairing or sharing. Revoking a link or turning sharing off disconnects its guests at once.'));
  const el = h('div.modal.lg.share', { role: 'dialog', 'aria-label': 'Share' }, windowHeader('🔗 Share', 'Secret links that open the web companion for people outside your tailnet'), h('div.body', {}, controls.el), footer);
  openModal(el, { doing: '🔗 managing share links', onClose: controls.dispose });
}
export function shareControls(feed: ShareFeed, floorId?: string, onChange?: (state: ShareState | string) => void) {
  let last: ShareState | undefined;
  let disposed = false;
  let stopped = false;
  let busy = false;
  let poll: ReturnType<typeof setTimeout> | undefined;
  const sw = toggle({
    label: 'External sharing',
    bare: true,
    disabled: true,
    onChange: async (on) => {
      if (on) return void setOn(true);
      sw.input.checked = true;
      const { confirmDialog } = await import('./prompt');
      if (disposed) return;
      const guests = last?.guests ?? 0;
      confirmDialog(
        'Turn off external sharing?',
        `${guests ? `${guestCountText(guests)} now. Every one` : 'Every connected guest'} is disconnected at once, and no share link opens until you turn sharing back on. Links that haven’t expired or been revoked work again then.`,
        'Turn off',
        () => void setOn(false),
      );
    },
  });
  const pill = h('span.pill');
  const heroText = h('small');
  const heroExtra = h('div.share-origin');
  const enable = h('button.btn.accent', { type: 'button', onclick: () => void setOn(true) }, icon('link', 14), 'Turn on sharing');
  const hero = h('section.share-hero', {}, h('span.share-hero-icon', {}, icon('globe', 24)), h('div.share-hero-text', {}, h('div.share-hero-title', {}, h('b', {}, 'External sharing'), pill), heroText, heroExtra), sw, floorId && enable);
  const status = h('p.note', { role: 'status', 'aria-live': 'polite' }, 'Checking sharing…');
  const fail = (text: string, final = false) => {
    void ((stopped ||= final), (status.textContent = text), (status.className = 'note bad'));
    if (final) void (sections.classList.add('hidden'), hero.classList.add('hidden'), linksUI.clearTick(), clearTimeout(poll));
  };
  const finalFail = (r: Fail): boolean => (r.status === 401 ? (fail('The office restarted: reopen it from the join link in its terminal.', true), true) : false);
  const sharedDeps = {
    floorId,
    getState: () => last,
    isBusy: () => busy,
    setBusy: (next: boolean) => void (busy = next),
    isDisposed: () => disposed,
    isStopped: () => stopped,
    finalFail,
    onState: (state: ShareState) => paint(state),
    onReload: () => void load(),
  };
  const createForm = createShareForm(sharedDeps);
  const linksUI = createShareLinksList(sharedDeps);
  const auditUI = createShareAuditList(sharedDeps);
  const sections = h(
    'div.stack.loose.share-sections.hidden',
    {},
    floorId && linksUI.manageLinks,
    createForm.section,
    !floorId && h('section.section', {}, h('div.eyebrow', {}, h('span.no', {}, '02'), 'Share links', linksUI.linksCount), linksUI.linksList),
    !floorId && h('section.section', {}, h('div.eyebrow', {}, h('span.no', {}, '03'), 'Guest activity'), auditUI.auditNote, auditUI.auditList, h('div.row.share-more', {}, auditUI.auditMore)),
  );
  const el = h('div.stack.loose', {}, hero, status, sections);
  hero.classList.add('hidden');
  const paintHero = (state: ShareState) => {
    const view = transportView(state.on, state.transport);
    void ((sw.input.checked = state.on), (sw.input.disabled = busy || !switchEnabled(state)));
    const canEnable = !!floorId && !state.on && switchEnabled(state);
    void (sw.classList.toggle('hidden', canEnable), enable.classList.toggle('hidden', !canEnable), (enable.disabled = busy));
    void ((sw.title = switchEnabled(state) ? '' : (state.transport.locked ?? (limitedPage(state) ? LIMITED_TEXT : ''))), (pill.className = `pill share-pill ${view.tone}`), (pill.textContent = view.pill));
    heroText.textContent = view.text;
    if (canEnable && !state.transport.reason)
      heroText.textContent = state.links.some((l) => !linkEnded(l)) ? 'Turning sharing on will also reopen existing links that haven’t expired or been revoked.' : 'Turn on sharing to invite someone to this floor with a private link.';
    else if (floorId && view.origin) heroText.textContent = 'Anyone with a link can join with the access you choose.';
    const extra: Node[] = [];
    if (view.origin && !floorId) extra.push(h('code', { title: view.origin }, view.origin));
    if (view.fixUrl) extra.push(h('a', { href: view.fixUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Fix this in Tailscale', icon('external', 12)));
    void (heroExtra.replaceChildren(...extra), heroExtra.classList.toggle('hidden', !extra.length), hero.classList.toggle('off', !state.on));
  };
  const paint = (state: ShareState) => {
    void ((last = state), sections.classList.remove('hidden'), hero.classList.remove('hidden'), paintHero(state), createForm.paint(state), linksUI.paint(state), linksUI.scheduleTick(), clearTimeout(poll));
    if (state.on && state.transport.status === 'starting') poll = setTimeout(() => void load(), 2000);
    onChange?.(state);
  };
  const load = async () => {
    if (disposed || stopped) return;
    const r = await call<ShareState>('GET', '/api/guest-links');
    if (disposed) return;
    if (!r.ok) {
      if (!finalFail(r)) void (fail(r.error), clearTimeout(poll), (poll = setTimeout(() => void load(), 3000)));
      return;
    }
    void ((status.className = 'note hidden'), (status.textContent = ''));
    const focusName = !floorId && !last && document.activeElement === document.body;
    paint(r.data);
    if (focusName) createForm.focusName();
  };
  const setOn = async (on: boolean) => {
    if (disposed || busy) return;
    void ((busy = true), (sw.input.disabled = enable.disabled = true));
    const r = await call<ShareState>('PUT', '/api/guest-links', { on });
    busy = false;
    if (disposed) return;
    if (!r.ok) {
      if (!finalFail(r)) fail(r.error);
      if (last) paint(last);
      void load();
      return;
    }
    void (toast(on ? '🔗 External sharing on' : '🔗 External sharing off: every guest was disconnected', 'info'), paint(r.data));
  };
  const off = feed.onMessage((msg) => {
    if (msg.t === 'guestLinks.changed') {
      void load();
      if (msg.audit) void auditUI.load('refresh');
    } else if (msg.t === 'welcome') void (void load(), void auditUI.load('refresh'));
  });
  if (!floorId) auditUI.paint();
  return (
    void load(),
    void auditUI.load('refresh'),
    {
      el,
      dispose() {
        void ((disposed = true), off(), clearTimeout(poll), createForm.dispose(), linksUI.dispose());
      },
    }
  );
}
