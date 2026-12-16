import type { HireSession } from '../../shared/hire-session';
import { DESK_BY_ID } from '../../shared/layout';
import { SEARCH_MAX } from '../../shared/search';
import type { FloorInfo } from '../../shared/protocol';
import { store } from '../state';
import { withToken } from '../token';
import { clip, h, openModal, timeAgo, type Child } from './dom';
import { apiJson, btn, listRow, windowHeader } from './kit';
import { modelLogo } from './model-logo';
import { droidDisplayName, modelBadge } from './models';
import { icon } from './svg/dom';

type Folder = { cwd: string; count: number; onFloor?: boolean };
type Page = { sessions: HireSession[]; more: boolean; folders: Folder[]; allCount: number; aliases: Record<string, string> };
export type LibraryOptions = { floor: FloorInfo; initial?: HireSession; back(): void };
type Controls = {
  composer: HTMLElement;
  ta: HTMLTextAreaElement;
  submit: HTMLButtonElement;
  cancel: HTMLButtonElement;
  failed: HTMLElement;
  workspace: HTMLElement | null;
  fork(): void;
};

const stamp = (s: HireSession) => h('time', { title: new Date(s.updatedAt).toLocaleString() }, timeAgo(s.updatedAt));
const excerpt = (s: HireSession) => s.summary || s.reply || s.request;
const key = (text: string) => h('span.key', {}, text);
const label = (text: string) => h('div.lib-label', {}, text);
const basename = (dir: string) => dir.split('/').pop() || dir;
const folderName = (cwd: string) => store.floors.find((f) => f.dir === cwd)?.name || basename(cwd);

function dayLabel(time: number) {
  const date = new Date(time);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return 'Today';
  today.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

function highlighter(query: string) {
  const tokens = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = tokens.length ? new RegExp(`(${tokens.join('|')})`, 'gi') : null;
  return (text: string) => (pattern ? text.split(pattern).map((part, i) => (i % 2 ? h('mark', {}, part) : part)) : [text]);
}

function logo(s: HireSession) {
  return modelLogo({ id: s.model ?? '', name: s.model && droidDisplayName(s.model) });
}

function preview(s: HireSession, floor: FloorInfo, hi: ReturnType<typeof highlighter>) {
  const away = !s.onFloor && s.cwd !== floor.dir;
  const length = [];
  if (s.messages) length.push(`${s.messages} message${s.messages === 1 ? '' : 's'}`);
  if (s.startedAt && s.updatedAt >= s.startedAt) {
    const minutes = Math.floor((s.updatedAt - s.startedAt) / 60000);
    length.push(minutes < 1 ? '<1 min' : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`);
  }
  const fact = (name: string, title: string, ...children: Child[]) => h('div', {}, h('dt.lib-label', {}, name), h('dd', { title }, ...children));
  const model = modelBadge(s.model, s.effort) ?? 'Session defaults';
  const lede = s.summary || (s.title !== s.request && !s.tail?.some((turn) => turn.text === s.request) ? s.request : '');
  const owner = [...store.building.values()].flatMap((r) => r.workers).find((w) => w.sessionId === s.id);
  const outcome = owner ? `Assigned to ${owner.name} · ${DESK_BY_ID.get(owner.deskId)?.label ?? owner.deskId}` : s.outcome || 'Saved';
  const tail = s.tail ?? [];
  return [
    h('div.row.between', {}, h('span.lib-outcome', { 'data-outcome': owner ? 'assigned' : s.outcome, title: outcome }, h('i'), h('span', {}, outcome)), h('small', { title: s.cwd }, away ? folderName(s.cwd) : floor.name)),
    h('h3', { title: s.title }, ...hi(s.title)),
    lede && h('p.lib-lede', {}, ...hi(clip(lede, 240))),
    h(
      'dl.lib-facts',
      {},
      fact('Model', model, logo(s), h('span', {}, model)),
      fact('Ran in', s.cwd, h('span.lib-dir', {}, ...hi(s.cwd.split('/').slice(-2).join('/')))),
      fact('Length', length.join(' over '), length.join(' over ') || 'Unknown'),
      fact('Last active', new Date(s.updatedAt).toLocaleString(), stamp(s)),
    ),
    away || s.cwdExists === false ? h('p.lib-lede', { title: floor.dir }, s.cwdExists === false ? 'Original folder unavailable. ' : '', `Continues on ${floor.name}.`) : '',
    label('Where it stopped'),
    tail.length
      ? h('ol.lib-turns', {}, ...tail.map(({ role, text }) => h('li', { class: role }, h('span.lib-label', {}, role === 'user' ? 'You' : 'Droid'), h('p', {}, ...hi(clip(text, role === 'user' ? 220 : 320))))))
      : h('p.lib-lede', {}, ...hi(s.reply || s.lastRequest || 'No recent messages available.')),
  ];
}

export function sessionLibrary(opts: LibraryOptions, controls: Controls) {
  const { floor } = opts;
  const { composer, ta, submit, cancel, failed, workspace } = controls;
  let place = 'floor';
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const rows: { session: HireSession; row: HTMLElement }[] = [];
  let index = -1;
  const selected = () => rows[index]?.session;
  const search = h('input', { 'aria-label': 'Search sessions', autocomplete: 'off', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'lib-results', maxlength: SEARCH_MAX });
  const crew = h('input', { type: 'checkbox' });
  const counts = h('p');
  const scopes = h('div.lib-scopes');
  const side = h('nav.lib-side', { 'aria-label': 'Where' }, scopes, h('div.lib-bottom', {}, h('label', {}, crew, 'Subagents & reviews'), counts));
  const list = h('div.lib-rows', { role: 'listbox', id: 'lib-results', 'aria-label': 'Saved sessions' });
  const status = h('div.lib-status', { role: 'status' });
  const scroll = h('div.lib-scroll', {}, list, status);
  const middle = h('div.lib-list', {}, h('label.lib-search', {}, icon('search', 16), search), scroll);
  const detail = h('section.lib-detail', { 'aria-label': 'Session preview' });
  const body = h('div.body.flush.lib', {}, side, middle, detail);
  const fork = btn('Fork', controls.fork, '', { title: 'Start a copy without changing the original' });
  const settings =
    workspace &&
    btn(
      icon('branch', 16),
      () => {
        const done = btn('Done', () => modal.close(), 'primary');
        const modal = openModal(h('div.modal', { role: 'dialog', 'aria-label': 'Resume workspace' }, windowHeader('Resume workspace'), h('div.body', {}, workspace), h('footer', {}, done)), { size: 'sm', onClose: () => search.focus() });
        done.focus();
      },
      'ghost icon',
      { 'aria-label': 'Resume workspace', title: `Branch and repositories on ${floor.name}` },
    );
  cancel.textContent = 'New task instead';
  ta.rows = 2;
  ta.setAttribute('aria-label', 'Follow-up');
  const footer = h('footer', {}, h('span.grow', {}, key('↑↓'), ' browse  ', key('↵'), ' resume  ', key('⌥↵'), ' fork'), settings, cancel, fork, submit);
  function actionLabels() {
    submit.textContent = ta.value.trim() ? 'Resume & send' : 'Resume here';
    fork.textContent = ta.value.trim() ? 'Fork & send' : 'Fork';
  }
  function pick(next: number) {
    rows[index]?.row.setAttribute('aria-selected', 'false');
    index = next;
    const item = rows[index];
    submit.disabled = fork.disabled = !item;
    failed.classList.add('hidden');
    actionLabels();
    if (!item) {
      search.removeAttribute('aria-activedescendant');
      detail.replaceChildren(h('div.lib-status', {}, 'Pick a session to read it.'));
      return;
    }
    item.row.setAttribute('aria-selected', 'true');
    search.setAttribute('aria-activedescendant', item.row.id);
    item.row.scrollIntoView({ block: 'nearest' });
    ta.placeholder = `Add a follow-up for “${clip(item.session.title, 60)}” (optional)`;
    detail.replaceChildren(...preview(item.session, floor, highlighter(search.value)), composer, failed);
    detail.scrollTop = 0;
  }
  function navigation({ folders, allCount, aliases }: Page) {
    function scope(id: string, name: string, count: number | undefined, title: string) {
      return h(
        'button',
        {
          type: 'button',
          'aria-pressed': String(id === place),
          title,
          disabled: count === 0 && id !== 'floor' && id !== 'all',
          onclick: () => {
            place = id;
            reset();
            search.focus();
          },
        },
        h('span.grow', {}, name),
        h('span', {}, count === undefined ? '…' : count.toLocaleString()),
      );
    }
    const local = (f: Folder) => f.onFloor || f.cwd === floor.dir;
    const here = folders.filter(local).reduce((sum, f) => sum + f.count, 0);
    const other = new Map<string, number>();
    for (const folder of folders) {
      if (local(folder)) continue;
      const dir = aliases[folder.cwd] ?? folder.cwd;
      other.set(dir, (other.get(dir) ?? 0) + folder.count);
    }
    const choices = [];
    for (const f of store.floors) {
      if (f.id === floor.id || folders.some((item) => item.cwd === f.dir && local(item))) continue;
      choices.push(scope(f.dir, f.name, other.get(f.dir) ?? 0, f.dir));
      other.delete(f.dir);
    }
    const names = new Set(store.floors.map((f) => f.name));
    for (const [cwd, count] of other) {
      const name = basename(cwd);
      choices.push(scope(cwd, names.has(name) ? cwd : name, count, cwd));
      names.add(name);
    }
    scopes.replaceChildren(label('Scope'), scope('floor', 'This floor', here, floor.dir), scope('all', 'Everywhere', allCount, 'All local sessions'), label('Floors & folders'), ...choices);
    counts.textContent = `${allCount.toLocaleString()} local session${allCount === 1 ? '' : 's'} across all folders. Counts cover all time.`;
  }
  function reset(debounce = false, keep?: string) {
    controller?.abort();
    clearTimeout(timer);
    rows.length = 0;
    list.replaceChildren();
    scroll.scrollTop = 0;
    search.placeholder = place === 'all' ? 'Search everything' : `Search ${place === 'floor' ? floor.name : folderName(place)}`;
    status.textContent = 'Searching…';
    pick(-1);
    timer = setTimeout(() => load(keep), debounce ? 180 : 0);
  }
  async function load(keep?: string) {
    controller?.abort();
    const { signal } = (controller = new AbortController());
    status.textContent = 'Searching…';
    const q = search.value.trim();
    const params = new URLSearchParams({ floor: floor.id, scope: place === 'floor' ? 'floor' : 'all', library: '1', q, offset: String(rows.length), limit: '40' });
    if (place !== 'all' && place !== 'floor') params.set('cwd', place);
    if (crew.checked) params.set('crew', '1');
    try {
      const page = await apiJson<Page>(withToken(`/api/hire/sessions?${params}`), { cache: 'no-store', signal });
      if (signal.aborted) return;
      navigation(page);
      const hi = highlighter(q);
      for (const s of page.sessions) {
        const previous = rows.at(-1)?.session;
        if (!previous || new Date(s.updatedAt).toDateString() !== new Date(previous.updatedAt).toDateString()) list.append(label(dayLabel(s.updatedAt)));
        const n = rows.length;
        const row = h(
          'div.lib-row',
          {
            role: 'option',
            id: `lib-${n}`,
            'aria-selected': 'false',
            onclick: () => {
              pick(n);
              search.focus();
            },
            ondblclick: () => submit.click(),
          },
          logo(s),
          h('span.grow', {}, h('b', { title: s.title }, ...hi(s.title)), h('small', { title: excerpt(s) }, place === 'all' ? `${folderName(s.cwd)} · ` : '', ...hi(excerpt(s)))),
          stamp(s),
        );
        rows.push({ session: s, row });
        list.append(row);
      }
      status.replaceChildren();
      if (page.more) status.append(btn('Load more', () => load(), 'ghost sm'));
      if (!rows.length) status.textContent = q ? `Nothing here for “${q}”.` : 'Nothing here. Try Everywhere.';
      if (!selected() && rows.length)
        pick(
          Math.max(
            0,
            rows.findIndex((r) => r.session.id === keep),
          ),
        );
    } catch {
      if (!signal.aborted)
        status.replaceChildren(
          'Sessions unavailable. ',
          btn('Retry', () => load(keep), 'ghost sm'),
        );
    }
  }
  ta.addEventListener('input', actionLabels);
  crew.addEventListener('change', () => reset(false, selected()?.id));
  search.addEventListener('input', () => reset(true));
  search.addEventListener('keydown', (e) => {
    if (e.isComposing || e.shiftKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (rows.length) pick(Math.max(0, Math.min(rows.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter') {
      if (e.altKey) fork.click();
      else submit.click();
    } else return;
    e.preventDefault();
  });
  reset(false, opts.initial?.id);
  return {
    body,
    footer,
    search,
    selected,
    dispose() {
      clearTimeout(timer);
      controller?.abort();
      opts.back();
    },
  };
}

export function hireHistory(floor: FloorInfo, show: (initial?: HireSession) => void) {
  const controller = new AbortController();
  const open = () => show();
  const modes = h('button.btn.hire-resume', { type: 'button', onclick: open }, icon('clock'), 'Resume a worker');
  const items = h('div.list', {}, h('div.hire-note', {}, 'Loading sessions…'));
  const recent = h('div.hire-recent', {}, h('div.row.between', {}, h('div.eyebrow', {}, icon('clock', 14), 'Recent on this floor'), btn('Browse all →', open, 'ghost sm')), items);
  const params = new URLSearchParams({ floor: floor.id, scope: 'floor', limit: '2' });
  void apiJson<{ sessions: HireSession[] }>(withToken(`/api/hire/sessions?${params}`), { cache: 'no-store', signal: controller.signal })
    .then(({ sessions }) => {
      if (!sessions.length) {
        items.replaceChildren(h('div.hire-note', {}, 'No sessions here yet. Browse all to look in other projects.'));
        return;
      }
      items.replaceChildren(
        ...sessions.map((s) => listRow({ tag: 'button', title: s.title, titleAttrs: { title: s.title }, meta: excerpt(s), metaAttrs: { title: excerpt(s) }, end: [stamp(s)], attrs: { type: 'button', onclick: () => show(s) } })),
      );
    })
    .catch(() => {
      if (!controller.signal.aborted) items.replaceChildren(h('div.hire-note', {}, 'Recent sessions unavailable. Browse all to retry.'));
    });
  return { modes, recent, dispose: () => controller.abort() };
}
