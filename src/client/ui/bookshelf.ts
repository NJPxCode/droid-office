import { isDocPath, type DocFile, type DocList } from '../../shared/docs';
import { claimEscape, h, openModal, setDoing, toast } from './dom';
import { mountWikiTab, type WikiTab } from './factory-wiki';
import { glyph, type ToolGlyph } from './file-icons';
import { createFileTree, shelfOrder } from './file-tree';
import { windowHeader } from './kit';
import { createFileEditor } from './bookshelf/file-editor';
import { TREE_KEY, anchorHeadings, getJson, jumpTo, lastRead, lastScope, rememberScope, wireSidebarResizer, type DocViewMode, type ShelfDeps, type ShelfScope, type ShelfTab, type SidebarLayout } from './bookshelf/helpers';
import { createSearchPane } from './bookshelf/search-pane';
export { anchorHeadings, jumpTo, type DocViewMode, type ShelfDeps, type ShelfTab };
export function openBookshelf(deps: ShelfDeps) {
  const { floor, blob } = deps;
  const blobUrl = (path: string, hash = '') => `${blob?.url}/${path.split('/').map(encodeURIComponent).join('/')}${hash ? `#${hash}` : ''}`;
  const q = (params: Record<string, string>) => new URLSearchParams({ floor, ...params }).toString();
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const modKey = isMac ? '⌘' : 'Ctrl+';
  let scope: ShelfScope = 'docs';
  let layout: SidebarLayout = 'files';
  const scopeDocsBtn = h('button.btn.sm.on', { type: 'button', role: 'radio', 'aria-checked': 'true', 'data-scope': 'docs', title: 'Only Markdown docs' }, 'Docs') as HTMLButtonElement;
  const scopeAllBtn = h('button.btn.sm', { type: 'button', role: 'radio', 'aria-checked': 'false', 'data-scope': 'all', title: 'Every text file in the project' }, 'All files') as HTMLButtonElement;
  const scopeGroup = h('div.seg.bs-scope', { role: 'radiogroup', 'aria-label': 'File scope' }, scopeDocsBtn, scopeAllBtn);
  const layoutTab = (l: SidebarLayout, icon: ToolGlyph, label: string, title: string) =>
    h('button.tab.bs-side-tab', { type: 'button', role: 'tab', 'aria-selected': String(l === layout), 'data-layout': l, title }, glyph(icon), label) as HTMLButtonElement;
  const layoutFilesBtn = layoutTab('files', 'files', 'Files', 'The project tree; type to go to a file');
  const layoutGrepBtn = layoutTab('grep', 'search', 'Search', 'Search inside files');
  const toolBtn = (icon: ToolGlyph, title: string) => h('button.bs-tool', { type: 'button', title, 'aria-label': title }, glyph(icon)) as HTMLButtonElement;
  const locateBtn = toolBtn('locate', 'Select the open file in the tree');
  const expandBtn = toolBtn('expand', 'Expand all folders');
  const collapseBtn = toolBtn('collapse', 'Collapse all folders');
  const refreshBtn = toolBtn('refresh', 'Reload the file list from disk');
  const treeTools = h('div.bs-tools', {}, locateBtn, expandBtn, collapseBtn, refreshBtn);
  const layoutBar = h('div.bs-side-tabs', { role: 'tablist', 'aria-label': 'Sidebar view' }, layoutFilesBtn, layoutGrepBtn, h('span.grow'), treeTools);
  const filter = h('input.bs-filter', { type: 'text', placeholder: 'Go to file…', 'aria-label': 'Go to file', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const findBox = h('label.bs-go', {}, glyph('search', 'bs-go-icon'), filter);
  const count = h('div.bs-count', {}, 'Looking along the shelves…');
  const tree = createFileTree({
    storageKey: TREE_KEY,
    onOpen: (path) => fileEditor.requestOpenDoc(path),
    onReveal: (path) => revealInSidebar(path),
    ...(blob ? { forge: { site: blob.site, url: (p: string) => blobUrl(p) } } : {}),
    empty: (query) => (query ? `No ${scope === 'docs' ? 'doc' : 'file'} matches “${query}”.` : scope === 'docs' ? 'No Markdown files in this project yet.' : 'No editable files in this project yet.'),
  });
  const resizer = h('div.bs-resize', { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize the sidebar', title: 'Drag to resize; double-click to reset' });
  let allFiles: DocFile[] = [];
  let files: DocFile[] = [];
  let moreFiles = false;
  let wiki: WikiTab | undefined;
  let shownTab: ShelfTab = 'docs';
  let docsDoing = '📚 at the bookshelf';
  const fileEditor = createFileEditor({
    floor,
    blob,
    blobUrl,
    q,
    modKey,
    onTurn: deps.onTurn,
    getAllFiles: () => allFiles,
    isConnected: () => el.isConnected,
    onRevealInSidebar: (path) => revealInSidebar(path),
    onScopeToAll: () => {
      if (scope === 'docs') applyScope('all');
    },
    onTreeCurrent: (path, dirty) => tree.setCurrent(path, dirty),
    onDoingChange: (text) => {
      docsDoing = text;
      if (shownTab === 'docs') setDoing(modal, docsDoing);
    },
    onReloadFiles: () => void loadFiles(),
    onRenderSidebar: () => renderSidebar(),
  });
  const searchPane = createSearchPane({
    q,
    getScope: () => scope,
    getCurrent: () => fileEditor.getCurrent(),
    isConnected: () => el.isConnected,
    getQuery: () => filter.value,
    setCountText: (text) => (count.textContent = text),
    onRenderSidebar: () => renderSidebar(),
    onOpenDoc: (path, hash) => fileEditor.requestOpenDoc(path, hash),
  });
  const tabButton = (tab: ShelfTab, label: string) => h('button.tab', { type: 'button', role: 'tab', 'data-tab': tab, 'aria-selected': 'false' }, label) as HTMLButtonElement;
  const tabs = { docs: tabButton('docs', 'Docs'), wiki: tabButton('wiki', 'AutoWiki') };
  const closeBtn = h('button.btn.close', { type: 'button', 'aria-label': 'Close', title: 'Close (Esc)' }, '✕') as HTMLButtonElement;
  const header = windowHeader(
    'Bookshelf',
    deps.project ? `The docs & files in ${deps.project}, and its AutoWiki` : 'The project’s docs & files, and its AutoWiki',
    h('div.tabs.bs-tabs', { role: 'tablist', 'aria-label': 'What to read' }, tabs.docs, tabs.wiki),
  );
  header.append(closeBtn);
  const docsBody = h('div.body.flush.split.bs-split', { role: 'tabpanel' }, h('aside.bs-side', {}, h('div.bs-side-bar', {}, scopeGroup), layoutBar, findBox, count, tree.el, searchPane.el, resizer), fileEditor.el);
  const wikiBody = h('div.body.flush.bs-wiki', { role: 'tabpanel', hidden: true });
  const el = h('div.modal.full.bookshelf', { role: 'dialog', 'aria-label': 'Bookshelf' }, header, docsBody, wikiBody);
  const tryCloseModal = () => {
    if (shownTab === 'docs' && fileEditor.isDirty() && fileEditor.getCurrent()) {
      fileEditor.confirmUnsaved('close', () => modal.close());
      return;
    }
    modal.close();
  };
  closeBtn.addEventListener('click', tryCloseModal);
  const modal = openModal(el, {
    doing: docsDoing,
    reading: true,
    backdropCloses: false,
    escCloses: () => (tryCloseModal(), false),
    onClose: () => void void (releaseEscape(), releaseFilterEscape(), searchPane.dispose(), tree.dispose(), fileEditor.dispose(), wiki?.dispose()),
  });
  const releaseEscape = claimEscape(el, () => fileEditor.closeSearch());
  modal.backdrop.addEventListener('mousedown', (e) => {
    if (e.target === modal.backdrop) tryCloseModal();
  });
  const showTab = (tab: ShelfTab) => {
    void ((shownTab = tab), (docsBody.hidden = tab !== 'docs'), (wikiBody.hidden = tab !== 'wiki'));
    for (const [k, b] of Object.entries(tabs)) b.setAttribute('aria-selected', String(k === tab));
    if (tab === 'wiki')
      void ((wiki ??= mountWikiTab(wikiBody, {
        floor,
        onTurn: deps.onTurn,
        openSettings: deps.openFactorySettings,
        setDoing: (text) => {
          if (shownTab === 'wiki') setDoing(modal, text);
        },
      })),
      wiki.shown());
    else setDoing(modal, docsDoing);
  };
  void (tabs.docs.addEventListener('click', () => void (showTab('docs'), filter.focus())), tabs.wiki.addEventListener('click', () => showTab('wiki')));
  const updateCount = () => {
    const noun = scope === 'docs' ? 'doc' : 'file';
    const { shown, total, changed } = tree.counts();
    const plural = (n: number) => `${n} ${noun}${n === 1 ? '' : 's'}`;
    if (!total) count.textContent = '';
    else if (filter.value.trim()) count.textContent = `${shown} of ${plural(total)}`;
    else count.textContent = `${plural(total)}${moreFiles ? ` (the first ${total})` : ''}${changed ? ` · ${changed} changed` : ''}`;
  };
  const renderSidebar = () => {
    const grep = layout === 'grep';
    void ((tree.el.hidden = grep), (searchPane.el.hidden = !grep), (treeTools.hidden = grep));
    if (grep) searchPane.render();
    else updateCount();
  };
  const refilter = () => {
    if (layout === 'grep') {
      searchPane.trigger();
      return;
    }
    void (tree.setQuery(filter.value), renderSidebar());
  };
  const syncScopeAndLayoutUI = () => {
    for (const [s, btn] of [
      ['docs', scopeDocsBtn],
      ['all', scopeAllBtn],
    ] as const) {
      const on = scope === s;
      void (btn.classList.toggle('on', on), btn.setAttribute('aria-checked', String(on)));
    }
    for (const [l, btn] of [
      ['files', layoutFilesBtn],
      ['grep', layoutGrepBtn],
    ] as const)
      btn.setAttribute('aria-selected', String(layout === l));
    filter.placeholder = layout === 'grep' ? (scope === 'docs' ? 'Search inside docs…' : 'Search inside files…') : scope === 'docs' ? 'Go to doc…' : 'Go to file…';
    filter.setAttribute('aria-label', filter.placeholder);
  };
  const feedTree = () => void ((files = scope === 'all' ? allFiles : allFiles.filter((f) => isDocPath(f.path))), tree.setFiles(files, `${floor}:${scope}`));
  let scopePicked = false;
  const applyScope = (nextScope: ShelfScope) => {
    if (scope === nextScope) return;
    void ((scope = nextScope), feedTree(), syncScopeAndLayoutUI(), refilter());
  };
  const applyLayout = (nextLayout: SidebarLayout) => {
    if (layout === nextLayout) return;
    layout = nextLayout;
    if (layout === 'files') tree.setQuery('');
    void ((filter.value = ''), syncScopeAndLayoutUI(), refilter(), filter.focus());
  };
  const revealInSidebar = (path: string) => {
    if (layout !== 'files') applyLayout('files');
    if (filter.value) void ((filter.value = ''), refilter());
    void (tree.reveal(path), tree.focus());
  };
  const loadFiles = async (): Promise<boolean> => {
    try {
      const r = await getJson<DocList>(`/api/docs?${q({ all: '1' })}`);
      return !el.isConnected ? false : ((allFiles = r.files), (moreFiles = r.more), feedTree(), renderSidebar(), fileEditor.updateCrumbs(), true);
    } catch (err) {
      if (el.isConnected) toast(`Couldn't list the project's files: ${(err as Error).message}`, 'warn');
      return false;
    }
  };
  const pickScope = (next: ShelfScope) => void ((scopePicked = true), rememberScope(floor, next), applyScope(next));
  void (scopeDocsBtn.addEventListener('click', () => pickScope('docs')), scopeAllBtn.addEventListener('click', () => pickScope('all')), layoutFilesBtn.addEventListener('click', () => applyLayout('files')));
  void (layoutGrepBtn.addEventListener('click', () => applyLayout('grep')),
  locateBtn.addEventListener('click', () => {
    const cur = fileEditor.getCurrent();
    if (cur) revealInSidebar(cur);
  }));
  void (expandBtn.addEventListener('click', () => tree.expandAll()), collapseBtn.addEventListener('click', () => tree.collapseAll()));
  refreshBtn.addEventListener(
    'click',
    () =>
      void (refreshBtn.classList.add('spin'),
      void loadFiles().then((ok) => {
        refreshBtn.classList.remove('spin');
        if (ok) toast('File list reloaded', 'info');
      })),
  );
  filter.addEventListener('input', refilter);
  filter.addEventListener('keydown', (e) => {
    const grep = layout === 'grep';
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const by = e.key === 'ArrowDown' ? 1 : -1;
      if (grep) searchPane.moveSelection(by);
      else tree.moveCursor(by);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (grep) searchPane.activateSelection();
      else tree.activateCursor();
    } else if (e.key === 'Tab' && !e.shiftKey && !grep) void (e.preventDefault(), tree.focus());
    else if (e.key === 'PageDown' || e.key === 'PageUp') void (e.preventDefault(), fileEditor.page.scrollBy({ top: (e.key === 'PageDown' ? 1 : -1) * fileEditor.page.clientHeight * 0.85, behavior: 'smooth' }));
  });
  void (tree.el.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1 || e.key === ' ' || e.key === '*') return;
    filter.focus();
  }),
  wireSidebarResizer(el, docsBody, resizer));
  const releaseFilterEscape = claimEscape(findBox, () => {
    const at = document.activeElement;
    return !filter.value || !(at === filter || tree.el.contains(at)) ? false : ((filter.value = ''), refilter(), true);
  });
  el.addEventListener('keydown', (e) => {
    if (shownTab !== 'docs' || e.defaultPrevented) return;
    const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
    const key = e.key.toLowerCase();
    if (mod && !e.shiftKey && key === 'p') {
      void (e.preventDefault(), applyLayout('files'), filter.focus(), filter.select());
      return;
    }
    if (mod && e.shiftKey && key === 'f') {
      void (e.preventDefault(), applyLayout('grep'), filter.focus(), filter.select());
      return;
    }
    const cur = fileEditor.getCurrent();
    if (!cur) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') void (e.preventDefault(), void fileEditor.saveCurrentFile(false));
    else if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'e') if (isDocPath(cur)) void (e.preventDefault(), void fileEditor.setViewMode(fileEditor.getViewMode() === 'preview' ? 'edit' : 'preview'));
  });
  if (deps.tab === 'wiki') showTab('wiki');
  else void (showTab('docs'), setTimeout(() => filter.focus(), 30));
  getJson<DocList>(`/api/docs?${q({ all: '1' })}`)
    .then((r) => {
      if (!el.isConnected) return;
      void ((allFiles = r.files), (moreFiles = r.more));
      const hasDocs = allFiles.some((f) => isDocPath(f.path));
      const saved = lastScope(floor);
      if (!scopePicked) scope = !hasDocs && allFiles.length ? 'all' : (saved ?? 'docs');
      void (feedTree(), syncScopeAndLayoutUI(), refilter());
      const last = lastRead(floor);
      const start = [last, ...shelfOrder(files).map((f) => f.path)].find((p) => p && allFiles.some((f) => f.path === p));
      if (start) void fileEditor.openDoc(start);
      else fileEditor.showEmpty('📚', 'Nothing to read here', 'This project has no editable files yet.');
    })
    .catch((err: Error) => {
      if (!el.isConnected) return;
      void ((count.textContent = ''), fileEditor.showEmpty('📕', 'Couldn’t look along the shelves', err.message));
    });
}
