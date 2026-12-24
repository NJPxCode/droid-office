import { capabilityOf } from '../../shared/factory';
import * as fw from '../../shared/factory-wiki';
import { factoryFetch, refreshFactory, watchFactory } from '../factory';
import { store } from '../state';
import { withToken } from '../token';
import { anchorHeadings, jumpTo } from './bookshelf';
import { drawDiagram } from './diagram';
import { clip, h, timeAgo, toast } from './dom';
import { emptyState, errMsg } from './kit';
import { markdownFile } from './markdown';
import { modelLogo } from './model-logo';
import { modelPicker } from './model-picker';
import { type Catalogue, droidCatalogue, pickerModel } from './models';
const LAST_KEY = 'droid-office.autowiki';
const CONFIRM_TEXT =
  'Runs /wiki headless with this office’s Factory key, on the model you pick for /wiki and every subagent it starts. A small model like GLM-5.3-Flash costs much less. With a frontier model, a large repository takes about an hour and can spend 5 to 20 million credits on the connected account.';
const CI_HINT = 'To refresh it on every push instead, run /install-wiki in a Droid session in this repository: it adds a CI action that runs /wiki.';
export type WikiTabDeps = { floor: string; onTurn(): void; openSettings?: () => void; setDoing(text: string): void };
export type WikiTab = { shown(): void; dispose(): void };
const active = (job?: fw.FactoryWikiJob) => job?.state === 'starting' || job?.state === 'running';
const elapsed = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
};
const runLabel = (r: fw.FactoryWikiRun) =>
  [r.createdAt ? new Date(r.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'undated', r.commitHash?.slice(0, 7), `${r.pageCount} page${r.pageCount === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
const lastPage = (floor: string): string | undefined => {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}')[floor];
  } catch {
    return undefined;
  }
};
const rememberPage = (floor: string, path: string) => {
  try {
    const all = JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}');
    void ((all[floor] = path), localStorage.setItem(LAST_KEY, JSON.stringify(all)));
  } catch {}
};
function highlight(text: string, q: string): (string | HTMLElement)[] {
  const words = q
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return words.length ? text.split(new RegExp(`(${words.join('|')})`, 'gi')).map((part, i) => (i % 2 ? h('mark', {}, part) : part)) : [text];
}
export function mountWikiTab(root: HTMLElement, deps: WikiTabDeps): WikiTab {
  const { floor } = deps;
  const search = h('input.input', { type: 'text', role: 'searchbox', placeholder: 'Search the wiki…', 'aria-label': 'Search the wiki', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const [status, jobCard, count, list, crumbs, meta, page, panel] = [
    h('div.wk-status'),
    h('div.wk-job', { hidden: true, role: 'status' }),
    h('div.bs-count'),
    h('ul.list.bs-list', { role: 'listbox', 'aria-label': 'Wiki pages' }),
    h('div.bs-crumbs'),
    h('div.bs-meta'),
    h('div.bs-page', { tabindex: -1 }),
    h('div.empty-state.wk-panel'),
  ];
  const toc = h('select.select.sm.bs-toc', { 'aria-label': 'Jump to a heading', title: 'Jump to a heading', onchange: () => (jumpTo(page, toc.value), (toc.value = '')) }) as HTMLSelectElement;
  toc.hidden = true;
  const side = h('aside.bs-side', {}, status, jobCard, h('div.bs-find', {}, search), count, list);
  const reader = h('article.bs-reader.flush', {}, h('div.bs-bar', {}, crumbs, meta, toc), page);
  let watching: (() => void) | undefined;
  let runId: string | undefined;
  let detail: fw.FactoryWikiRunDetail | undefined;
  let current: fw.FactoryWikiPage | undefined;
  let hits: fw.FactoryWikiHit[] | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let confirming: 'generate' | 'delete' | null = null;
  let models: fw.DroidModel[] | undefined;
  let catalogue: Catalogue | null = null;
  let [disposed, pinned, loadingRun, opening, searching, model, busy, turnedAt, drawn] = [false, false, 0, 0, 0, fw.WIKI_DEFAULT_MODEL, false, 0, ''];
  const pages = new Map<string, fw.FactoryWikiPage>();
  const floorState = (): fw.FactoryWikiFloor => store.factory.wiki.floors[floor] ?? { history: [], fetchedAt: 0 };
  type Mode = 'off' | 'denied' | 'why' | 'empty' | 'writing' | 'wiki';
  const modeOf = (f: fw.FactoryWikiFloor): Mode => {
    const conn = store.factory.connection;
    return !conn.connected || conn.rejected ? 'off' : capabilityOf(conn, 'wiki')?.status === 'denied' ? 'denied' : f.why ? 'why' : f.latest ? 'wiki' : active(f.job) ? 'writing' : 'empty';
  };
  const call = async <T>(path: string, init: Parameters<typeof factoryFetch>[2] = {}): Promise<T | undefined> => {
    try {
      return await factoryFetch<T>('wiki', path, init);
    } catch (err) {
      return toast(`AutoWiki: ${errMsg(err)}`, 'warn'), undefined;
    }
  };
  const generate = async () => void void ((confirming = null), (busy = true), paint(true), await call('/generate', { method: 'POST', body: { floor, model } }), (busy = false), paint(true));
  const loadModels = async () => {
    if (models) return;
    models = [];
    const [r, known] = await Promise.all([call<{ models: fw.DroidModel[]; default: string }>('/models'), droidCatalogue().catch(() => null)]);
    void ((catalogue = known), (models = r?.models ?? []));
    if (r?.default && !models.some((m) => m.id === model)) model = r.default;
    paint(true);
  };
  const modelName = (id?: string) => (id ? (models?.find((m) => m.id === id)?.name ?? id) : '');
  const modelField = () => {
    const listed = (models?.length ? models : [{ id: model, name: model }]).map((m: fw.DroidModel) => {
      const known = catalogue?.models.find((x) => x.id === m.id);
      return { ...pickerModel({ ...(known ?? { id: m.id, ...(m.custom ? { custom: true } : {}) }), id: m.id, displayName: m.name }), unlisted: !known };
    });
    const picker = modelPicker({ id: 'wk-model', label: 'Model', small: true, models: listed, value: model });
    return picker.element.addEventListener('change', () => (model = picker.value())), h('div.wk-model-row', {}, h('label', { for: 'wk-model' }, 'Model'), picker.element);
  };
  const stop = async () => {
    if (confirm('Stop writing the wiki? What /wiki has done so far is thrown away.')) await call('/cancel', { method: 'POST', body: { floor } });
  };
  const confirmBox = (yes: string, onYes: () => void, text = CONFIRM_TEXT, danger = false) =>
    h(
      'div.note.wk-confirm',
      { role: 'alertdialog', class: danger ? 'bad' : 'info' },
      h('p', {}, text),
      danger ? '' : modelField(),
      h('div.row.wrap.wk-actions', {}, h(`button.btn.sm.${danger ? 'danger' : 'primary'}`, { type: 'button', onclick: onYes }, yes), h('button.btn.sm.ghost', { type: 'button', onclick: () => ((confirming = null), paint(true)) }, 'Cancel')),
    );
  const generateButton = (label: string, small = false) =>
    h(small ? 'button.btn.sm.primary' : 'button.btn.primary', { type: 'button', disabled: busy, onclick: () => ((confirming = 'generate'), paint(true), void loadModels()) }, busy ? 'Starting…' : label);
  const paintJob = (job: fw.FactoryWikiJob | undefined, into: HTMLElement, big = false) => {
    if (!job || job.state === 'done') return (into.hidden = true), into.replaceChildren();
    into.hidden = false;
    const running = active(job);
    const took = (job.endedAt ?? Date.now()) - job.startedAt;
    const head = running
      ? h('div.wk-job-head', {}, h('span.spinner'), h('b', {}, job.state === 'starting' ? 'Getting the default branch…' : 'Writing the wiki…'), h('span.wk-elapsed', {}, elapsed(took)))
      : h('div.wk-job-head', {}, h('b', {}, job.state === 'cancelled' ? `Stopped after ${elapsed(took)}` : job.state === 'lost' ? 'The last run was cut off' : `/wiki failed after ${elapsed(took)}`));
    const who = h(
      'div.wk-job-who',
      {},
      [`started by ${job.by}`, job.startedAt ? timeAgo(job.startedAt) : '', job.commit ? `at ${job.commit}` : ''].filter(Boolean).join(' · '),
      job.model ? h('span.model-badge', {}, ' · on ', modelLogo({ id: job.model, name: job.modelName ?? modelName(job.model) }), h('span', {}, job.modelName ?? modelName(job.model))) : null,
    );
    const lines = running || !job.error ? h('pre.wk-lines', {}, job.lines.join('\n')) : h('pre.wk-lines.bad', {}, job.error);
    const actions = h('div.row.wrap.wk-actions', {}, running ? h('button.btn.sm.danger', { type: 'button', onclick: () => void stop() }, 'Stop') : null);
    void ((into.className = `wk-job ${job.state}${big ? ' big' : ''}`), into.replaceChildren(head, who, lines, actions));
    if (running && big) into.append(h('p.field-hint', {}, 'The pages appear here on their own once /wiki uploads them. A first run takes a while: it reads the whole repository.'));
  };
  const paintStatus = (f: fw.FactoryWikiFloor) => {
    const run = (runId && f.history.find((r) => r.id === runId)) || (runId === f.latest?.id ? f.latest : undefined) || detail;
    if (!run) return status.replaceChildren();
    const versions = f.history.length ? f.history : f.latest ? [f.latest] : [];
    const picker = h(
      'select.select.sm.wk-version',
      { 'aria-label': 'Which version', title: 'Older versions of the wiki', onchange: () => ((pinned = picker.value !== f.latest?.id), void loadRun(picker.value)) },
      ...versions.map((r) => h('option', { value: r.id, selected: r.id === run.id }, `${r.id === f.latest?.id ? '● ' : ''}${runLabel(r)}`)),
    ) as HTMLSelectElement;
    if (!versions.some((r) => r.id === run.id)) picker.append(h('option', { value: run.id, selected: true }, runLabel(run)));
    const privacy = h(
      'select.select.sm.wk-privacy',
      { 'aria-label': 'Who can see it', title: run.canUpdatePrivacy === false ? 'This key can’t change who sees it' : 'Who can see it on Factory', disabled: run.canUpdatePrivacy === false || busy },
      h('option', { value: 'private', selected: run.privacyLevel !== 'organization' }, '🔒 Only you'),
      h('option', { value: 'organization', selected: run.privacyLevel === 'organization' }, '👥 Organization'),
    ) as HTMLSelectElement;
    privacy.addEventListener('change', async () => {
      busy = true;
      const ok = await call(`/runs/${encodeURIComponent(run.id)}/privacy`, { method: 'POST', body: { privacyLevel: privacy.value as fw.FactoryWikiPrivacy } });
      busy = false;
      if (!ok) privacy.value = run.privacyLevel ?? 'private';
      paint(true);
    });
    const exportLink = h('a.btn.sm', { href: withToken(`/api/factory/wiki/runs/${encodeURIComponent(run.id)}/export`), download: '', title: 'Download its pages as a .zip' }, '⬇ .zip');
    const factoryLink = h('a.btn.sm', { href: `https://app.factory.ai/wiki/${encodeURIComponent(run.id)}`, target: '_blank', rel: 'noopener noreferrer', title: 'Open it on Factory' }, 'Factory ↗');
    const del = h('button.btn.sm.danger', { type: 'button', title: 'Delete this version from Factory', onclick: () => ((confirming = 'delete'), paint(true)) }, 'Delete');
    const age = h(
      'div.wk-age',
      {},
      [
        `${run.pageCount} pages`,
        run.createdAt ? `written ${timeAgo(run.createdAt)}` : '',
        run.branch && run.branch !== 'HEAD' ? run.branch : '',
        run.commitHash ? run.commitHash.slice(0, 7) : '',
        run.hasLocalChanges ? 'with local changes' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      run.model ? h('span.model-badge', {}, ' · by ', modelLogo({ id: run.model, name: modelName(run.model) }), h('span', {}, modelName(run.model))) : null,
    );
    const rows: (HTMLElement | string)[] = [h('div.wk-row', {}, picker), age, h('div.row.wrap.wk-actions', {}, active(f.job) ? '' : generateButton('Regenerate', true), exportLink, factoryLink, del), h('div.wk-row', {}, privacy)];
    if (confirming === 'generate') rows.push(confirmBox('Regenerate', () => void generate()));
    if (confirming === 'delete')
      rows.push(
        confirmBox(
          'Delete it',
          async () => {
            void ((confirming = null), (busy = true), paint(true));
            const gone = await call(`/runs/${encodeURIComponent(run.id)}`, { method: 'DELETE' });
            busy = false;
            if (gone) void ((pinned = false), (runId = detail = undefined));
            paint(true);
          },
          `Delete the wiki written ${run.createdAt ? timeAgo(run.createdAt) : ''} (${run.pageCount} pages) from Factory? This can’t be undone.`,
          true,
        ),
      );
    status.replaceChildren(...rows);
  };
  const panelOf = (mode: Mode, f: fw.FactoryWikiFloor): (HTMLElement | string)[] => {
    const conn = store.factory.connection;
    const repo = f.repoUrl?.replace(/^https:\/\//, '') ?? 'this repository';
    if (mode === 'off')
      return [
        h('div.empty-icon', { 'aria-hidden': 'true' }, '🏭'),
        h('b', {}, conn.rejected ? 'Factory turned the office’s key down' : 'AutoWiki needs Factory'),
        h(
          'p',
          {},
          conn.rejected
            ? `Factory rejected the office’s API key (${conn.rejected}). Check it again or replace it in Settings → Connections.`
            : 'Connect the office to Factory with an API key in Settings → Connections, and the wiki Factory keeps for this repository shows up here, next to its docs.',
        ),
        deps.openSettings ? h('div.row', {}, h('button.btn.primary', { type: 'button', onclick: deps.openSettings }, 'Open Settings → Connections')) : '',
      ];
    if (mode === 'denied') return [h('div.empty-icon', { 'aria-hidden': 'true' }, '🔒'), h('b', {}, 'The key can’t reach AutoWiki'), h('p', {}, capabilityOf(conn, 'wiki')?.reason ?? 'Factory said no to the office’s key for AutoWiki.')];
    if (mode === 'why') return [h('div.empty-icon', { 'aria-hidden': 'true' }, '📭'), h('b', {}, 'No AutoWiki for this floor'), h('p', {}, f.why ?? '')];
    const card = h('div.wk-job');
    paintJob(f.job, card, mode === 'writing');
    if (mode === 'writing') return [card];
    return [
      h('div.empty-icon', { 'aria-hidden': 'true' }, '📖'),
      h('b', {}, `No AutoWiki for ${repo} yet`),
      h('p', {}, 'AutoWiki reads the repository and writes a wiki of it: its architecture, modules, APIs and conventions, page by page. Generate it here and it’s kept on Factory, where the whole team can read it.'),
      f.job && !active(f.job) ? card : '',
      f.noAccess ? h('p.note.warn', {}, `Factory says: ${f.noAccess.replace(/\.$/, '')}. Its GitHub or GitLab integration may not cover this repository, so its upload may be refused.`) : '',
      confirming === 'generate' ? confirmBox('Generate', () => void generate()) : h('div.row', {}, generateButton(f.job && !active(f.job) ? 'Try again' : 'Generate wiki')),
      h('p.field-hint.wk-note', {}, CI_HINT),
    ];
  };
  const renderList = () => {
    if (hits) {
      count.textContent = `${hits.length}${hits.length >= fw.WIKI_SEARCH_LIMIT ? '+' : ''} result${hits.length === 1 ? '' : 's'}`;
      list.replaceChildren(
        ...hits.map((hit) =>
          h(
            'li.list-row.bs-item.wk-hit',
            { role: 'option', class: current?.pageId === hit.pageId ? 'on' : '', title: hit.path, onclick: () => void openPage(hit.pageId) },
            h(
              'div.list-main',
              {},
              h('div.list-title', {}, ...highlight(hit.title, search.value)),
              h('div.list-meta.bs-path', {}, hit.path, hit.matchCount > 1 ? ` · ${hit.matchCount} matches` : ''),
              hit.snippet ? h('div.wk-snippet', {}, ...highlight(clip(hit.snippet, 220), search.value)) : '',
            ),
          ),
        ),
      );
      if (!hits.length) list.append(h('li.bs-none', {}, 'Nothing in the wiki matches that.'));
      return;
    }
    const all = detail ? fw.flattenWiki(detail.pageTree) : [];
    count.textContent = detail ? `${all.length} page${all.length === 1 ? '' : 's'}` : '';
    list.replaceChildren(
      ...all.map(({ node, depth }) => {
        const li = h(
          'li.list-row.bs-item.wk-node',
          { role: 'option', class: `${current?.pageId === node.pageId ? 'on' : ''} ${node.children.length ? 'section' : ''}`, title: node.path, onclick: () => void openPage(node.pageId) },
          h('div.list-main', {}, h('div.list-title', {}, node.title)),
        );
        return li.style.setProperty('--depth', String(depth)), li;
      }),
    );
    if (detail && !all.length) list.append(h('li.bs-none', {}, 'This version has no pages.'));
  };
  const wire = (body: HTMLElement, from: fw.FactoryWikiPage) => {
    anchorHeadings(body, toc);
    const [tree, repoUrl, commit] = [detail?.pageTree ?? [], floorState().repoUrl, detail?.commitHash];
    for (const a of body.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const href = a.getAttribute('href') ?? '';
      const to = fw.resolveWikiLink(tree, from.path, href);
      if (to) void (a.removeAttribute('target'), (a.dataset.page = to.pageId), (a.dataset.hash = to.hash));
      else if (!/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('//') && !href.startsWith('#')) {
        const path = href.replace(/^(\.\.?\/)+/, '').replace(/^\//, '');
        if (repoUrl && path) a.href = `${repoUrl}${repoUrl.includes('github.com') ? '' : '/-'}/blob/${commit ?? 'HEAD'}/${path}`;
        else a.removeAttribute('href');
      }
    }
    for (const img of body.querySelectorAll<HTMLImageElement>('img[src]')) if (!/^https:\/\//i.test(img.getAttribute('src') ?? '')) img.replaceWith(h('span.wk-missing', {}, `🖼 ${img.alt || 'picture'}`));
    for (const code of body.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')) {
      const [lang, pre] = [/language-([\w-]+)/.exec(code.className)?.[1], code.parentElement];
      if (!lang || !pre) continue;
      if (lang === 'mermaid') void drawDiagram(pre, code.textContent ?? '');
      else if (['plantuml', 'dot', 'graphviz', 'd2'].includes(lang)) pre.before(h('div.wk-diagram', {}, `${lang} diagram, shown as its source`));
    }
  };
  const openPage = async (pageId: string, hash = '') => {
    if (current?.pageId === pageId && current && detail) return jumpTo(page, hash);
    const run = runId;
    if (!run) return;
    const mine = ++opening;
    const key = `${run}/${pageId}`;
    let p = pages.get(key);
    if (!p) {
      if (!current) page.replaceChildren(h('div.bs-loading', {}, h('span.spinner')));
      p = await call<fw.FactoryWikiPage>(`/runs/${encodeURIComponent(run)}/pages/${encodeURIComponent(pageId)}`);
      if (!p) return;
      pages.set(key, p);
    }
    if (mine !== opening || disposed || run !== runId) return;
    void ((current = p), rememberPage(floor, p.path));
    const text = p.content.replace(/\r\n?/g, '\n').replace(/^\uFEFF?---\n[\s\S]*?\n---[ \t]*(?:\n|$)/, '');
    const body = text.trim() ? markdownFile(text) : h('div.md', {}, h('p.none', {}, 'This page is empty.'));
    void (wire(body, p), page.replaceChildren(body));
    const dir = p.path.includes('/') ? p.path.slice(0, p.path.lastIndexOf('/') + 1) : '';
    void (crumbs.replaceChildren(dir ? h('span.dir', {}, dir) : '', detail ? (fw.flattenWiki(detail.pageTree).find((x) => x.node.pageId === pageId)?.node.title ?? p.title) : p.title), (crumbs.title = p.path));
    void (meta.replaceChildren(`${Math.max(1, Math.round(p.content.split(/\s+/).filter(Boolean).length / 220))} min read`), (turnedAt = 0), jumpTo(page, hash), renderList());
    void (deps.setDoing(`🏭 reading the AutoWiki: ${clip(p.title, 40)}`), deps.onTurn());
  };
  const loadRun = async (id: string) => {
    const mine = ++loadingRun;
    void ((runId = id), (current = undefined), (hits = null), (search.value = ''));
    const d = await call<fw.FactoryWikiRunDetail>(`/runs/${encodeURIComponent(id)}`);
    if (mine !== loadingRun || disposed) return;
    if (!d) return page.replaceChildren(emptyState('📕', 'Couldn’t read this version of the wiki'));
    void ((detail = d), renderList(), paint(true));
    const all = fw.flattenWiki(d.pageTree).map((x) => x.node);
    const start: fw.FactoryWikiNode | undefined = all.find((n) => n.path === (current ? undefined : lastPage(floor))) ?? all[0];
    if (start) void openPage(start.pageId);
    else page.replaceChildren(emptyState('📭', 'This version has no pages'));
  };
  const runSearch = async () => {
    const [q, run] = [search.value.trim(), runId];
    if (!q || !run) return (hits = null), renderList();
    const mine = ++searching;
    count.textContent = 'Searching…';
    const r = await call<{ results: fw.FactoryWikiHit[] }>(`/runs/${encodeURIComponent(run)}/search`, { query: { q, limit: fw.WIKI_SEARCH_LIMIT } });
    if (mine !== searching || disposed || search.value.trim() !== q) return;
    void ((hits = r?.results ?? []), renderList(), (list.scrollTop = 0));
  };
  search.addEventListener('input', () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void runSearch(), 250);
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && search.value) void (e.stopPropagation(), (search.value = ''), (hits = null), renderList());
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (hits?.[0]) void openPage(hits[0].pageId);
      else void runSearch();
    }
  });
  page.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[data-page]') : null;
    if (a) void (e.preventDefault(), void openPage(a.dataset.page!, a.dataset.hash ?? ''));
  });
  page.addEventListener('scroll', () => {
    if (Math.abs(page.scrollTop - turnedAt) >= page.clientHeight * 0.8) void ((turnedAt = page.scrollTop), deps.onTurn());
  });
  const paint = (force = false) => {
    if (disposed) return;
    const f = floorState();
    const mode = modeOf(f);
    const key = JSON.stringify([mode, f.latest?.id, f.latest?.privacyLevel, f.history.map((r) => r.id), f.job?.state, f.job?.lines, f.job?.error, confirming, busy, runId, f.why, store.factory.connection.rejected]);
    if (!force && key === drawn) return;
    drawn = key;
    if (mode !== 'wiki') {
      void (root.classList.add('wk-empty'), root.classList.remove('split'), panel.replaceChildren(...panelOf(mode, f)));
      if (panel.parentElement !== root) root.replaceChildren(panel);
      return;
    }
    void (root.classList.remove('wk-empty'), root.classList.add('split'));
    if (side.parentElement !== root) root.replaceChildren(side, reader);
    if (f.latest && (!runId || (!pinned && runId !== f.latest.id))) {
      if (!runId) page.replaceChildren(h('div.bs-loading', {}, h('span.spinner')));
      void loadRun(f.latest.id);
    }
    void (paintStatus(f), paintJob(f.job, jobCard));
  };
  const [off, clock, ages] = [
    store.on('factory', () => paint()),
    setInterval(() => {
      const j = floorState().job;
      const el = root.querySelector('.wk-elapsed');
      if (active(j) && el && j) el.textContent = elapsed(Date.now() - j.startedAt);
    }, 1000),
    setInterval(() => paint(true), 60_000),
  ];
  return {
    shown() {
      if (disposed) return;
      if (!watching) {
        watching = watchFactory('wiki');
        if (store.factory.connection.connected) void (void factoryFetch('wiki', '/floor', { query: { floor } }).catch(() => refreshFactory('wiki')), void loadModels());
      }
      void (paint(true), deps.setDoing(current ? `🏭 reading the AutoWiki: ${clip(current.title, 40)}` : '🏭 at the AutoWiki'));
      if (modeOf(floorState()) === 'wiki') setTimeout(() => search.focus(), 30);
    },
    dispose() {
      void ((disposed = true), watching?.(), off(), clearInterval(clock), clearInterval(ages));
      if (searchTimer) clearTimeout(searchTimer);
    },
  };
}
