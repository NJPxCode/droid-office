import { columnCards } from '../../shared/board-filter';
import { DESK_BY_ID } from '../../shared/layout';
import type { GhIssue, GhLabel, GhPull, WorkerInfo } from '../../shared/protocol';
import type { Net } from '../net';
import { store, words, workerForPull } from '../state';
import { h, openModal, timeAgo } from './dom';
import { avatar } from './pull/ui-helpers';
import { icon } from './icons';
import { runIcon } from './svg/forge';
import { emptyState } from './kit';
import { labelChip, openIssue, openLabels, openPull } from './pull';
import { renderJiraBoard } from './jira';
import { officePrompt } from './prompts';
import { issuePromptVars } from '../../shared/prompts';
export type BoardActions = { assign(prompt: string, title: string, issue?: number): void; ask(context: string, title: string): void; goToDesk(deskId: string): void; pickUp?(issue: GhIssue): void };
export const issuePrompt = (it: Pick<GhIssue, 'number' | 'title'> & { url?: string }): string => officePrompt('issue.work', issueVars(it));
export function issueVars(it: Pick<GhIssue, 'number' | 'title'> & { url?: string }) {
  return issuePromptVars(store.project?.forge, { ...it, url: it.url ?? store.issues.items.find((i) => i.number === it.number)?.url ?? '' });
}
type Column<T> = { key: string; title: string; items: T[]; max?: number };
const byUpdated = (a: { updatedAt: string }, b: { updatedAt: string }) => b.updatedAt.localeCompare(a.updatedAt);
function issueColumns(items: GhIssue[]): Column<GhIssue>[] {
  const open = items.filter((i) => i.state === 'OPEN');
  const inProgress = open.filter((i) => i.assignees.length > 0 || i.labels.some((l) => /progress|doing|wip|started/i.test(l.name)));
  const todo = open.filter((i) => !inProgress.includes(i));
  return [
    { key: 'open', title: 'Open', items: todo },
    { key: 'progress', title: 'In progress', items: inProgress },
    { key: 'closed', title: 'Closed', items: items.filter((i) => i.state !== 'OPEN').sort(byUpdated), max: 40 },
  ];
}
function pullColumns(items: GhPull[]): Column<GhPull>[] {
  const open = items.filter((p) => p.state === 'OPEN');
  return [
    { key: 'draft', title: 'Draft', items: open.filter((p) => p.isDraft) },
    { key: 'review', title: 'In review', items: open.filter((p) => !p.isDraft && p.reviewDecision !== 'APPROVED') },
    { key: 'approved', title: 'Approved', items: open.filter((p) => !p.isDraft && p.reviewDecision === 'APPROVED') },
    { key: 'merged', title: 'Merged', items: items.filter((p) => p.state === 'MERGED').sort(byUpdated), max: 30 },
    { key: 'closed', title: 'Closed', items: items.filter((p) => p.state === 'CLOSED').sort(byUpdated), max: 20 },
  ];
}
type LabelFilters = Record<string, string[]>;
const filtersKey = (kind: 'issues' | 'pulls'): string => `droid-office.board-labels.${store.floor ?? ''}.${kind}`;
function loadFilters(kind: 'issues' | 'pulls'): LabelFilters {
  const out: LabelFilters = {};
  try {
    const saved = JSON.parse(localStorage.getItem(filtersKey(kind)) ?? 'null');
    if (saved && typeof saved === 'object') for (const [k, v] of Object.entries(saved)) if (Array.isArray(v) && v.length) out[k] = v.filter((x): x is string => typeof x === 'string');
  } catch {
    // storage blocked or garbled
  }
  return out;
}
function saveFilters(kind: 'issues' | 'pulls', filters: LabelFilters) {
  try {
    localStorage.setItem(filtersKey(kind), JSON.stringify(filters));
  } catch {
    // storage blocked
  }
}
function boardLabels(items: { labels: GhLabel[] }[]): Map<string, string> {
  const all = new Map<string, string>();
  for (const it of items) for (const l of it.labels) if (!all.has(l.name)) all.set(l.name, l.color);
  return all;
}
const labelChips = (labels: GhLabel[]) => labels.slice(0, 4).map(labelChip);
const CHECK_WORD: Record<GhPull['checks'], string> = { pass: 'Checks passed', fail: 'Checks failing', pending: 'Checks running', none: '' };
export function workerChip(w: WorkerInfo, title: string) {
  const chip = h('span.desk-link', { title }, `${w.name} · ${DESK_BY_ID.get(w.deskId)?.label ?? 'a desk'}`);
  return chip.style.setProperty('--dot', w.color), chip;
}
export const deskChip = (w: WorkerInfo) => workerChip(w, `Opened from ${w.name}'s desk (${w.worktree?.branch ?? 'its branch'})`);
type Piece = Node | string;
const pieces = (xs: Piece[]): Node[] => xs.filter((m) => m !== '').map((m) => (typeof m === 'string' ? h('span', {}, m) : m));
export function card(ref: Piece, title: string, chips: Piece[], meta: Piece[], when: string, onclick: () => void, onLabels?: () => void) {
  const tags = pieces(chips);
  return h(
    'li.card',
    { tabindex: 0, onclick, onkeydown: ((e: KeyboardEvent) => e.key === 'Enter' && e.target === e.currentTarget && onclick()) as EventListener },
    h(
      'div.card-top',
      {},
      h('span.num', {}, ref),
      when ? h('span.card-when', {}, when) : h('span.grow'),
      onLabels
        ? h(
            'button.card-labels',
            { type: 'button', title: 'Change the labels', 'aria-label': `Change the labels on ${typeof ref === 'string' ? ref : ref.textContent}`, onclick: ((e: Event) => (e.stopPropagation(), onLabels())) as EventListener },
            icon('tag', 14),
          )
        : null,
    ),
    h('div.ttl', { title }, title),
    tags.length ? h('div.card-tags', {}, ...tags) : null,
    h('div.meta', {}, ...pieces(meta)),
  );
}
const lineCounts = (it: GhPull) => h('span.gh-pm', {}, h('span.add', {}, `+${it.additions}`), ' ', h('span.del', {}, `−${it.deletions}`));
function person(names: string[], author: string) {
  const text = names.length ? names.join(', ') : author;
  return h('span.card-person', { title: `${names.length ? 'Assigned to' : 'By'} ${text}` }, avatar(names[0] ?? author), h('span', {}, text));
}
function checkMark(state: GhPull['checks']): Piece {
  if (state === 'none') return '';
  return h('span.card-check', { title: CHECK_WORD[state], role: 'img', 'aria-label': CHECK_WORD[state] }, runIcon(state === 'pass' ? 'success' : state === 'fail' ? 'failure' : 'pending', 14));
}
export function openBoard(kind: 'issues' | 'pulls', net: Net, actions: BoardActions, startTab: 'issues' | 'jira' = 'issues') {
  const body = h('div.body.board-body');
  const status = h('p.sub.board-status');
  let tab: 'issues' | 'jira' = kind === 'issues' ? startTab : 'issues';
  const onJira = () => kind === 'issues' && tab === 'jira' && !!store.jiraBoard;
  const refresh = h('button.btn', { type: 'button', onclick: () => net.send(onJira() ? { t: 'jira.refresh' } : { t: 'gh.refresh' }) }, icon('refresh', 14), 'Refresh');
  const close = h('button.btn.icon.close', { type: 'button', 'aria-label': 'Close', title: 'Close (Esc)' }, icon('x', 14));
  const pulls = words().cli === 'glab' ? 'Merge requests' : 'Pull requests';
  const tabIssues = h('button.tab', { type: 'button', role: 'tab' }, 'Issues');
  const tabJira = h('button.tab', { type: 'button', role: 'tab' });
  const tabs = h('nav.tabs.board-tabs', { role: 'tablist' }, tabIssues, tabJira);
  const el = h(
    'div.modal.full.board',
    { role: 'dialog', 'aria-label': kind === 'issues' ? 'Issues board' : `${pulls} board` },
    h('header', {}, icon(kind === 'issues' ? 'board' : 'pr', 20), h('div.titles', {}, h('h2', {}, kind === 'issues' ? 'Issues' : pulls), status), h('div.actions', {}, refresh), close),
    tabs,
    body,
  );
  const setTab = (t: typeof tab) => {
    if (t === tab) return;
    void ((tab = t), body.replaceChildren(), render());
  };
  void (tabIssues.addEventListener('click', () => setTab('issues')), tabJira.addEventListener('click', () => setTab('jira')));
  const filters = loadFilters(kind);
  const queries: Record<string, string> = {};
  let picking: string | null = null;
  const setFilter = (key: string, labels: string[]) => {
    if (labels.length) filters[key] = labels;
    else delete filters[key];
    void (saveFilters(kind, filters), render());
  };
  const labelPicker = <T extends GhIssue | GhPull>(col: Column<T>, all: Map<string, string>, picked: string[]) => {
    const names = [...new Set([...all.keys(), ...picked])].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    const list = h('div.col-labels');
    for (const name of names) {
      const on = picked.includes(name);
      const n = col.items.filter((it) => it.labels.some((l) => l.name === name)).length;
      list.append(
        h(
          'button.label-pick',
          { type: 'button', 'aria-pressed': String(on), 'data-focus': `${col.key}:${name}`, title: `${n} in ${col.title}`, onclick: () => setFilter(col.key, on ? picked.filter((x) => x !== name) : [...picked, name]) },
          labelChip({ name, color: all.get(name) ?? '#888888' }),
          h('small', {}, String(n)),
        ),
      );
    }
    if (!names.length) list.append(h('small', {}, 'No labels on this board yet.'));
    const hint = picked.length ? 'Showing cards with any of these labels' : 'Pick labels to show only their cards';
    return h('div.col-filter', {}, list, h('div.col-filter-foot', {}, h('small', {}, hint), picked.length ? h('button.btn.sm.ghost', { type: 'button', onclick: () => setFilter(col.key, []) }, 'Clear') : null));
  };
  const column = <T extends GhIssue | GhPull>(col: Column<T>, all: Map<string, string>, cardOf: (it: T) => HTMLElement) => {
    const picked = filters[col.key] ?? [];
    const ul = h('ul');
    const count = h('span.col-n');
    const search = h('input.input', {
      type: 'text',
      value: queries[col.key] ?? '',
      placeholder: 'Filter by title…',
      'aria-label': `Filter ${col.title} by title`,
      'data-focus': `search:${col.key}`,
      spellcheck: 'false',
      autocomplete: 'off',
    }) as HTMLInputElement;
    const clear = h('button.col-search-clear', { type: 'button', 'aria-label': 'Clear the title filter', title: 'Clear' }, icon('x', 14));
    const section = h('section.column', { class: col.key });
    const fill = () => {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      const shown = columnCards(col.items, picked, search.value, col.max);
      ul.replaceChildren(...shown.map((it) => cardOf(it)));
      if (!shown.length)
        ul.append(
          h(
            'li.col-empty',
            {},
            words.length ? `No titles match “${search.value.trim()}”${picked.length ? ' with those labels' : ''}` : picked.length ? 'Nothing here with those labels' : `No ${kind === 'issues' ? 'issues' : pulls.toLowerCase()} here`,
          ),
        );
      void ((count.textContent = picked.length || words.length ? `${shown.length} / ${col.items.slice(0, col.max).length}` : String(shown.length)), clear.classList.toggle('hidden', !search.value));
      section.classList.toggle('filtered', picked.length > 0 || words.length > 0);
    };
    void (search.addEventListener('input', () => void ((queries[col.key] = search.value), (ul.scrollTop = 0), fill())), clear.addEventListener('click', () => void ((search.value = queries[col.key] = ''), fill(), search.focus())));
    const open = picking === col.key;
    const head = h(
      'button.col-head',
      {
        type: 'button',
        'aria-expanded': String(open),
        'data-focus': col.key,
        title: picked.length ? `Only cards labeled ${picked.join(' or ')}. Click to change.` : 'Filter by label',
        onclick: () => void ((picking = open ? null : col.key), render()),
      },
      h('span.col-title', {}, col.title),
      h('span.col-count', {}, count, h('span.col-caret', { 'aria-hidden': 'true' }, open ? '▴' : '▾')),
    );
    section.append(h('h4.col-h', {}, head), h('div.col-search', {}, icon('search', 14), search, clear));
    if (open) section.append(labelPicker(col, all, picked));
    else if (picked.length)
      section.append(
        h(
          'div.col-active',
          {},
          ...picked.map((name) => labelChip({ name, color: all.get(name) ?? '#888888' })),
          h('button.col-clear', { type: 'button', 'aria-label': 'Clear label filter', title: 'Show every card', onclick: () => setFilter(col.key, []) }, icon('x', 14)),
        ),
      );
    return section.append(ul), fill(), section;
  };
  const statusText = () => {
    const st = onJira() ? store.jiraBoard! : kind === 'issues' ? store.issues : store.pulls;
    status.textContent = st.loading ? 'Refreshing…' : st.fetchedAt ? `Updated ${timeAgo(st.fetchedAt)}` : '';
  };
  const render = () => {
    const jira = kind === 'issues' ? store.jiraBoard : null;
    if (!jira && tab === 'jira') tab = 'issues';
    void (tabs.classList.toggle('hidden', !jira), tabIssues.classList.toggle('on', tab === 'issues'), tabJira.classList.toggle('on', tab === 'jira'), tabIssues.setAttribute('aria-selected', String(tab === 'issues')));
    void (tabJira.setAttribute('aria-selected', String(tab === 'jira')), (tabIssues.textContent = `${words().site} issues`), (tabJira.textContent = jira ? `Jira · ${jira.epic}` : 'Jira'));
    void ((refresh.title = onJira() ? 'Refresh from Jira' : `Refresh from ${words().site}`), statusText());
    if (onJira()) {
      const { scrollLeft } = body;
      void (renderJiraBoard(body, actions), (body.scrollLeft = scrollLeft));
      return;
    }
    const st = kind === 'issues' ? store.issues : store.pulls;
    const scrolled = [...body.querySelectorAll('.column > ul')].map((ul) => ul.scrollTop);
    const { scrollLeft, scrollTop } = body;
    const active = document.activeElement;
    const focused = active && body.contains(active) ? active.getAttribute('data-focus') : null;
    const caret = active instanceof HTMLInputElement ? ([active.selectionStart, active.selectionEnd] as const) : null;
    body.replaceChildren();
    if (st.error && !st.items.length) {
      const w = words();
      const box = emptyState(icon('alert', 24), `Couldn't load from ${w.site}`, st.error);
      box.classList.add('board-error');
      void (box.append(h('p', {}, 'The server runs ', h('code', {}, w.cli), ' in the project directory. Make sure it is installed and signed in (', h('code', {}, `${w.cli} auth login`), ').')), body.append(box));
      return;
    }
    const all = boardLabels(st.items);
    if (kind === 'issues')
      for (const col of issueColumns(store.issues.items))
        body.append(
          column(col, all, (it) =>
            card(
              `#${it.number}`,
              it.title,
              labelChips(it.labels),
              [person(it.assignees, it.author), it.comments ? h('span.card-comments', { title: `${it.comments} comment${it.comments === 1 ? '' : 's'}` }, icon('message', 13), it.comments) : ''],
              timeAgo(it.updatedAt),
              () => openIssue(it, net, actions),
              () => openLabels('issue', it, net),
            ),
          ),
        );
    else
      for (const col of pullColumns(store.pulls.items))
        body.append(
          column(col, all, (it) => {
            const w = workerForPull(store.workers.values(), it);
            return card(
              words().ref(it.number),
              it.title,
              [w ? deskChip(w) : '', ...labelChips(it.labels), it.reviewDecision === 'CHANGES_REQUESTED' ? h('span.qchip.bad', {}, 'changes requested') : ''],
              [person([], it.author), checkMark(it.checks), lineCounts(it)],
              timeAgo(it.updatedAt),
              () => openPull(it, net, actions),
              () => openLabels('pull', it, net),
            );
          }),
        );
    void (body.querySelectorAll('.column > ul').forEach((ul, i) => (ul.scrollTop = scrolled[i] ?? 0)), (body.scrollLeft = scrollLeft), (body.scrollTop = scrollTop));
    const again = focused === null ? undefined : [...body.querySelectorAll<HTMLElement>('[data-focus]')].find((b) => b.dataset.focus === focused);
    again?.focus();
    if (caret && again instanceof HTMLInputElement) again.setSelectionRange(caret[0], caret[1]);
  };
  const unsubs = [store.on(kind, render)];
  if (kind === 'issues') unsubs.push(store.on('jiraBoard', render));
  if (kind === 'pulls') unsubs.push(store.on('workers', render));
  const timer = setInterval(statusText, 15000);
  const modal = openModal(el, { doing: kind === 'issues' ? 'at the issues board' : `at the ${words().pr} board`, onClose: () => void (unsubs.forEach((u) => u()), clearInterval(timer)) });
  void (close.addEventListener('click', () => modal.close()), render());
}
