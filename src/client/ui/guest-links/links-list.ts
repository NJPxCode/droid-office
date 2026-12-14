import { GUEST_PRESET_INFO, guestFloorIds, type GuestLinkItem } from '../../../shared/guest-links';
import { h, toast } from '../dom';
import { canEditLinkFloors, checkFloorUpdate, expiryView, guestCountText, limitedPage, linkEnded, scopeText, tickDelay, type FloorPickerOption, type ShareState } from '../guest-links-model';
import { disclosure, emptyState } from '../kit';
import { call, type Fail } from './api';
import { createFloorMultiSelect, type FloorMultiSelect } from './floor-picker';
export type ShareLinksListDeps = {
  floorId?: string;
  getState: () => ShareState | undefined;
  isBusy: () => boolean;
  setBusy: (next: boolean) => void;
  isDisposed: () => boolean;
  isStopped: () => boolean;
  finalFail: (r: Fail) => boolean;
  onState: (state: ShareState) => void;
  onReload: () => void;
};
export function createShareLinksList(deps: ShareLinksListDeps) {
  const linksCount = h('span.share-count');
  const linksList = h('ul.list.boxed.share-links', { 'aria-label': 'Share links' });
  const manageLinks = deps.floorId ? disclosure('Manage office links', linksList) : null;
  let editingLinkId: string | undefined;
  let editingSelected: string[] | undefined;
  let editingError = '';
  let editPicker: FloorMultiSelect | undefined;
  let tick: ReturnType<typeof setTimeout> | undefined;
  const expiryCells = new Map<string, { cell: HTMLElement; link: GuestLinkItem }>();
  const revoke = async (link: GuestLinkItem, b: HTMLButtonElement) => {
    b.disabled = true;
    const r = await call<ShareState>('DELETE', `/api/guest-links/${encodeURIComponent(link.id)}`);
    if (deps.isDisposed()) return;
    if (!r.ok) {
      b.disabled = false;
      if (!deps.finalFail(r)) toast(r.status === 404 ? 'That link is already gone.' : `Could not revoke: ${r.error}`, 'error');
      if (r.status === 404) deps.onReload();
      return;
    }
    void (toast(`🔗 Revoked “${link.label}”${link.guests ? '. Its guests were disconnected.' : ''}`, 'info'), deps.onState(r.data));
  };
  const saveFloors = async (link: GuestLinkItem, ids: string[], saveBtn: HTMLButtonElement) => {
    const last = deps.getState();
    if (!last || deps.isBusy()) return;
    const check = checkFloorUpdate(ids, link, last.targets);
    if (!check.ok) {
      void ((editingError = check.error), paint(last));
      return;
    }
    void (deps.setBusy(true), (saveBtn.disabled = true));
    const r = await call<ShareState>('PATCH', `/api/guest-links/${encodeURIComponent(link.id)}`, check.body);
    deps.setBusy(false);
    if (deps.isDisposed()) return;
    if (!r.ok) {
      if (!deps.finalFail(r)) {
        editingError = r.error;
        if (r.status === 404) void ((editingLinkId = undefined), (editingSelected = undefined), (editingError = ''), toast('That link is no longer active.', 'error'), deps.onReload());
        else {
          const current = deps.getState();
          if (current) paint(current);
        }
      }
      return;
    }
    void ((editingLinkId = undefined), (editingSelected = undefined), (editingError = ''), toast(`🔗 Updated floors for “${link.label}”`, 'info'), deps.onState(r.data));
  };
  const paint = (state: ShareState) => {
    const now = Date.now();
    const active = state.links.filter((l) => !linkEnded(l, now)).length;
    linksCount.textContent = state.links.length ? `${active} active · ${guestCountText(state.guests).toLowerCase()}` : '';
    if (manageLinks) void ((manageLinks.meta.textContent = `${active} active`), manageLinks.classList.toggle('hidden', !state.links.length));
    void (expiryCells.clear(), editPicker?.dispose(), (editPicker = undefined));
    if (editingLinkId && !state.links.some((l) => l.id === editingLinkId && canEditLinkFloors(state, l, now))) void ((editingLinkId = undefined), (editingSelected = undefined), (editingError = ''));
    if (!state.links.length) {
      linksList.replaceChildren(
        h(
          'li.share-empty',
          {},
          emptyState('🔗', 'No share links yet', limitedPage(state) ? 'Links created on the office’s own computer show up here.' : 'Create one above. Each link opens the web companion with only the access you choose.'),
        ),
      );
      return;
    }
    const sorted = [...state.links].sort((a, b) => Number(linkEnded(a, now)) - Number(linkEnded(b, now)) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
    linksList.replaceChildren(
      ...sorted.map((l) => {
        const exp = expiryView(l, now);
        const cell = h('span.share-expiry', { class: exp.tone }, exp.text);
        expiryCells.set(l.id, { cell, link: l });
        const scope = scopeText(l);
        const guests = h('span.share-guests', { class: l.guests ? 'live' : '' }, guestCountText(exp.ended ? 0 : l.guests));
        const editable = canEditLinkFloors(state, l, now);
        const editing = editable && editingLinkId === l.id;
        const editBtn = editable
          ? (h(
              'button.btn.sm',
              { type: 'button', 'aria-expanded': String(editing), 'aria-label': `Edit floors for ${l.label}`, title: 'Change which floors this link can access. Connected guests update live.' },
              editing ? 'Close' : 'Floors',
            ) as HTMLButtonElement)
          : null;
        editBtn?.addEventListener('click', () => {
          if (editing) void ((editingLinkId = undefined), (editingSelected = undefined), (editingError = ''));
          else void ((editingLinkId = l.id), (editingSelected = [...guestFloorIds(l)]), (editingError = ''));
          const current = deps.getState();
          if (current) paint(current);
        });
        const b = exp.ended ? null : (h('button.btn.sm.danger', { type: 'button', 'aria-label': `Revoke ${l.label}`, title: 'Turn this link off for good. Its guests disconnect at once.' }, 'Revoke') as HTMLButtonElement);
        b?.addEventListener('click', () => void revoke(l, b));
        let editor: HTMLElement | null = null;
        if (editing) {
          const openIds = new Set(state.targets.map((t) => t.id));
          const closedOpts: FloorPickerOption[] = guestFloorIds(l)
            .filter((id) => !openIds.has(id))
            .map((id) => ({ id, name: l.floors?.find((f) => f.id === id)?.name ?? id, closed: true }));
          const opts: FloorPickerOption[] = [...state.targets.map((t) => ({ id: t.id, name: t.name })), ...closedOpts];
          const errEl = h('p.field-error', { class: editingError ? '' : 'hidden', role: 'alert' }, editingError);
          const saveBtn = h('button.btn.sm.primary', { type: 'button' }, 'Save') as HTMLButtonElement;
          const cancelBtn = h('button.btn.sm.ghost', { type: 'button' }, 'Cancel') as HTMLButtonElement;
          const picker = createFloorMultiSelect({
            ariaLabel: `Floors for ${l.label}`,
            onChange: (ids) => void ((editingSelected = ids), (editingError = ''), (errEl.textContent = ''), errEl.classList.add('hidden'), (saveBtn.disabled = deps.isBusy() || !ids.length)),
          });
          void (picker.setOptions(opts, editingSelected ?? guestFloorIds(l)), (editPicker = picker), (saveBtn.disabled = deps.isBusy() || !picker.selected().length));
          saveBtn.addEventListener('click', () => void saveFloors(l, picker.selected(), saveBtn));
          cancelBtn.addEventListener('click', () => {
            void ((editingLinkId = undefined), (editingSelected = undefined), (editingError = ''));
            const current = deps.getState();
            if (current) paint(current);
          });
          editor = h('div.share-link-edit', {}, picker.el, h('div.row.share-link-edit-actions', {}, cancelBtn, saveBtn), errEl);
        }
        return h(
          'li.list-row.share-link',
          { class: `${exp.ended ? 'ended' : ''}${editing ? ' editing' : ''}`.trim() },
          h('span.list-icon.share-link-icon', { 'aria-hidden': 'true' }, GUEST_PRESET_INFO[l.preset].write ? '✏️' : '👁'),
          h(
            'div.list-main',
            {},
            h('div.list-title', { title: l.label }, l.label),
            h('div.list-meta.share-scope', { title: scope }, scope),
            h(
              'div.list-meta.share-state',
              { title: `Created ${new Date(l.createdAt).toLocaleString()}${l.expiresAt ? ` · expires ${new Date(l.expiresAt).toLocaleString()}` : ''}` },
              cell,
              h('span', { 'aria-hidden': 'true' }, ' · '),
              guests,
            ),
          ),
          h('div.list-end', {}, editBtn, b),
          editor,
        );
      }),
    );
  };
  const clearTick = () => clearTimeout(tick);
  const scheduleTick = () => {
    clearTimeout(tick);
    const last = deps.getState();
    if (deps.isDisposed() || deps.isStopped() || !last) return;
    const delay = tickDelay(last.links);
    if (delay === undefined) return;
    tick = setTimeout(() => {
      const now = Date.now();
      let ended = false;
      for (const { cell, link } of expiryCells.values()) {
        const exp = expiryView(link, now);
        void ((cell.textContent = exp.text), (cell.className = `share-expiry ${exp.tone}`), (ended ||= exp.ended && link.status === 'active'));
      }
      const current = deps.getState();
      if (ended && current) deps.onState(current);
      else scheduleTick();
    }, delay);
  };
  return {
    linksCount,
    linksList,
    manageLinks,
    paint,
    scheduleTick,
    clearTick,
    dispose() {
      void (clearTimeout(tick), editPicker?.dispose());
    },
  };
}
