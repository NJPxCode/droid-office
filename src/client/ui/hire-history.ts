import type { HireSession } from '../../shared/hire-session';
import type { FloorInfo } from '../../shared/protocol';
import { withToken } from '../token';
import { h, openModal, timeAgo } from './dom';
import { apiJson, btn, listRow, windowHeader } from './kit';
import { icon } from './svg/dom';

type Page = { sessions: HireSession[]; more: boolean };

function history(floor: string, all: boolean, q: string, offset: number, limit: number, signal: AbortSignal, cwd?: string): Promise<Page> {
  const params = new URLSearchParams({ floor, scope: all ? 'all' : 'floor', q, offset: String(offset), limit: String(limit) });
  if (all && cwd) params.set('cwd', cwd);
  return apiJson<Page>(withToken(`/api/hire/sessions?${params}`), { cache: 'no-store', signal });
}

const stamp = (s: HireSession) => h('time', { title: new Date(s.updatedAt).toLocaleString() }, timeAgo(s.updatedAt));
const excerpt = (s: HireSession) => s.reply || s.request;

function browse(floor: FloorInfo, selected: HireSession | undefined, choose: (s: HireSession) => void) {
  let all = !!selected && !selected.onFloor && selected.cwd !== floor.dir;
  let active: HireSession | undefined;
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let offset = 0;
  const input = h('input.input', { type: 'search', placeholder: 'Search titles, messages or folders…', 'aria-label': 'Find a session' });
  const local = btn('This floor', () => scope(false), '', { title: floor.dir });
  const global = btn('All sessions', () => scope(true), '', { title: 'Across this machine' });
  const scopeButtons = h('div.seg', { role: 'group', 'aria-label': 'Session scope' }, local, global);
  const folders = h('select.select.hire-folders', { 'aria-label': 'Started in', onchange: () => refresh(0) }, h('option', { value: '' }, 'All folders'));
  const known = new Set<string>();
  function includeFolder(cwd: string) {
    if (known.has(cwd)) return;
    known.add(cwd);
    folders.append(h('option', { value: cwd, title: cwd }, cwd.split('/').pop() || cwd));
  }
  if (selected) includeFolder(selected.cwd);
  const list = h('div.list.hire-matches', { 'aria-label': 'Sessions' });
  const note = h('div.hire-note', { role: 'status' });
  const more = btn('Load more', () => void load(), 'sm hidden');
  const preview = h('div.hire-preview');
  const use = btn(
    'Use session',
    () => {
      if (!active) return;
      modal.close();
      choose(active);
    },
    'primary',
    { disabled: true },
  );
  const dialog = h(
    'div.modal.hire-browser',
    { role: 'dialog', 'aria-label': 'Resume a session' },
    windowHeader('Resume a session', 'Choose a conversation to continue on this floor.'),
    h('div.body.flush', {}, h('div.hire-filters', {}, input, scopeButtons, folders), h('div.hire-columns', {}, h('div.hire-scroll', {}, list, note, more), preview)),
    h(
      'footer',
      {},
      h('span.grow.hire-destination', { title: floor.dir }, `Continue in ${floor.name}`),
      btn('Cancel', () => modal.close(), 'ghost'),
      use,
    ),
  );
  const modal = openModal(dialog, {
    size: 'xl',
    onClose: () => {
      controller?.abort();
      clearTimeout(timer);
    },
  });
  function select(s: HireSession, row: HTMLElement) {
    list.querySelector('.on')?.classList.remove('on');
    row.classList.add('on');
    active = s;
    use.disabled = false;
    preview.replaceChildren(
      h('div.hire-path', { title: s.cwd }, icon('folder'), h('span', {}, s.cwd)),
      h('h3', {}, s.title),
      s.request ? h('div.eyebrow', {}, 'You') : '',
      h('p', {}, s.request),
      s.reply ? h('div.eyebrow', {}, 'Last reply') : '',
      h('p', {}, s.reply),
    );
    preview.scrollTop = 0;
  }
  function add(s: HireSession) {
    includeFolder(s.cwd);
    const row = listRow({
      tag: 'button',
      title: s.title,
      titleAttrs: { title: s.title },
      meta: excerpt(s),
      metaAttrs: { title: excerpt(s) },
      attrs: { type: 'button', onclick: () => select(s, row) },
    });
    row.querySelector('.list-main')?.append(h('span.hire-meta', { title: s.cwd }, all ? h('span', {}, s.cwd) : null, stamp(s)));
    list.append(row);
    if (!active || (offset === 0 && s.id === selected?.id)) select(s, row);
  }
  async function load() {
    const request = new AbortController();
    controller = request;
    more.classList.add('hidden');
    note.textContent = 'Loading sessions…';
    try {
      const page = await history(floor.id, all, input.value.trim(), offset, 30, request.signal, folders.value);
      if (request.signal.aborted) return;
      for (const s of page.sessions) add(s);
      offset += page.sessions.length;
      note.textContent = offset ? '' : input.value.trim() ? 'No matching sessions.' : all ? 'No saved sessions on this machine.' : 'No sessions here yet. Try All sessions.';
      if (page.more) {
        more.textContent = 'Load more';
        more.classList.remove('hidden');
      }
    } catch {
      if (request.signal.aborted) return;
      note.textContent = 'Could not load session history.';
      more.textContent = 'Retry';
      more.classList.remove('hidden');
    }
  }
  function refresh(delay: number) {
    controller?.abort();
    clearTimeout(timer);
    active = undefined;
    use.disabled = true;
    offset = 0;
    list.replaceChildren();
    preview.replaceChildren();
    note.textContent = 'Loading sessions…';
    more.classList.add('hidden');
    timer = setTimeout(() => void load(), delay);
  }
  function scope(value: boolean) {
    all = value;
    folders.classList.toggle('hidden', !all);
    folders.value = '';
    for (const button of [local, global]) {
      const on = (button === global) === all;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', String(on));
    }
    refresh(0);
  }
  input.addEventListener('input', () => refresh(180));
  dialog.addEventListener('keydown', (event) => {
    if (event.isComposing || !active || event.target === folders) return;
    if (event.key === 'Enter' && event.target === input) {
      event.preventDefault();
      use.click();
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const row = list.querySelector('.on');
    const next = event.key === 'ArrowDown' ? row?.nextElementSibling : row?.previousElementSibling;
    if (next instanceof HTMLButtonElement) {
      next.click();
      next.scrollIntoView({ block: 'nearest' });
    }
  });
  scope(all);
  input.focus();
}

export function hireHistory(floor: FloorInfo, onSelect: (selected?: HireSession) => void) {
  let selected: HireSession | undefined;
  const controller = new AbortController();
  const open = () => browse(floor, selected, pick);
  const fresh = h('button.btn.on', { type: 'button', 'aria-pressed': 'true', onclick: () => pick() }, icon('plus'), 'New session');
  const resume = h('button.btn.hire-resume', { type: 'button', 'aria-pressed': 'false', onclick: open }, icon('clock'), 'Resume');
  const modes = h('div.seg', { role: 'group', 'aria-label': 'Session' }, fresh, resume);
  const summary = h('div.hire-summary.hidden');
  const items = h('div.list', {}, h('div.hire-note', {}, 'Loading sessions…'));
  const recent = h('div.hire-recent', {}, h('div.row.between', {}, h('div.eyebrow', {}, icon('clock', 14), 'Recent on this floor'), btn('Browse all →', open, 'ghost sm')), items);
  function pick(s?: HireSession) {
    selected = s;
    fresh.classList.toggle('on', !s);
    resume.classList.toggle('on', !!s);
    fresh.setAttribute('aria-pressed', String(!s));
    resume.setAttribute('aria-pressed', String(!!s));
    recent.classList.toggle('hidden', !!s);
    summary.classList.toggle('hidden', !s);
    if (s) {
      summary.replaceChildren(
        h('div.row.between', {}, h('span.eyebrow', {}, icon('clock', 14), 'Resuming', stamp(s)), btn('Change', open, 'ghost sm')),
        h('b.hire-title', { title: s.title }, s.title),
        h('div.list-meta', { title: excerpt(s) }, excerpt(s)),
        h('div.hire-path', { title: s.cwd }, icon('folder', 14), h('span', {}, s.cwd), !s.onFloor && s.cwd !== floor.dir ? h('strong', { title: floor.dir }, `→ ${floor.name}`) : null),
      );
    }
    onSelect(s);
  }
  void history(floor.id, false, '', 0, 2, controller.signal)
    .then(({ sessions }) => {
      if (!sessions.length) {
        items.replaceChildren(h('div.hire-note', {}, 'No sessions here yet. Browse all to look in other projects.'));
        return;
      }
      items.replaceChildren(
        ...sessions.map((s) => listRow({ tag: 'button', title: s.title, titleAttrs: { title: s.title }, meta: excerpt(s), metaAttrs: { title: excerpt(s) }, end: [stamp(s)], attrs: { type: 'button', onclick: () => pick(s) } })),
      );
    })
    .catch(() => {
      if (!controller.signal.aborted) items.replaceChildren(h('div.hire-note', {}, 'Recent sessions unavailable. Browse all to retry.'));
    });
  return { modes, summary, recent, session: () => selected, dispose: () => controller.abort() };
}
