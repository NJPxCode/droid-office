import type { DocSearchHit, DocSearchResults } from '../../../shared/docs';
import { h } from '../dom';
import { fileIcon, iconSvg } from '../file-icons';
import { getJson, markSubstring, nameOf, type ShelfScope } from './helpers';
export type SearchPaneHost = {
  q: (params: Record<string, string>) => string;
  getScope: () => ShelfScope;
  getCurrent: () => string | null;
  isConnected: () => boolean;
  getQuery: () => string;
  setCountText: (text: string) => void;
  onRenderSidebar: () => void;
  onOpenDoc: (path: string, hash?: string) => void;
};
export type SearchPane = { el: HTMLElement; render: () => void; trigger: () => void; moveSelection: (by: number) => void; activateSelection: () => void; dispose: () => void };
export function createSearchPane(host: SearchPaneHost): SearchPane {
  const grepList = h('div.bs-grep', { role: 'listbox', 'aria-label': 'Search results', hidden: true });
  let grepSel = 0;
  let grepTimer: ReturnType<typeof setTimeout> | null = null;
  let grepSeq = 0;
  let grepResults: DocSearchResults | null = null;
  let grepLoading = false;
  let grepDrawn: DocSearchResults | null = null;
  const grepRows = () => [...grepList.querySelectorAll<HTMLElement>('.bs-grep-row')];
  const setGrepSel = (i: number) => {
    const all = grepRows();
    if (!all.length) return;
    grepSel = Math.max(0, Math.min(all.length - 1, i));
    for (const [k, r] of all.entries()) r.setAttribute('aria-selected', String(k === grepSel));
    all[grepSel].scrollIntoView({ block: 'nearest' });
  };
  const render = () => {
    const scope = host.getScope();
    const current = host.getCurrent();
    const queryText = host.getQuery().trim();
    if (!queryText) {
      void ((grepDrawn = null), host.setCountText(`Search inside ${scope === 'docs' ? 'the docs' : 'every project file'}`), grepList.replaceChildren(h('div.ft-empty', {}, 'Type a word or phrase to find the lines it is on.')));
      return;
    }
    if (grepLoading) {
      host.setCountText('Searching…');
      return;
    }
    const hits: DocSearchHit[] = grepResults?.hits ?? [];
    const totalMatches = hits.reduce((sum, x) => sum + x.matches.length, 0);
    host.setCountText(hits.length ? `${totalMatches} match${totalMatches === 1 ? '' : 'es'} in ${hits.length}${grepResults?.more ? '+' : ''} file${hits.length === 1 ? '' : 's'}` : 'No matches');
    if (!hits.length) {
      void ((grepDrawn = null), grepList.replaceChildren(h('div.ft-empty', {}, `Nothing ${scope === 'docs' ? 'in the docs' : 'in the project'} says “${queryText}”.`)));
      return;
    }
    if (grepDrawn === grepResults) {
      for (const row of grepList.querySelectorAll<HTMLElement>('.bs-grep-file')) row.classList.toggle('is-open', row.title === current);
      return;
    }
    grepDrawn = grepResults;
    const items: HTMLElement[] = [];
    for (const hit of hits) {
      const name = nameOf(hit.path);
      const dir = hit.path.slice(0, hit.path.length - name.length - 1);
      const fileRow = h(
        'div.bs-grep-row.bs-grep-file',
        { role: 'option', 'aria-selected': 'false', class: hit.path === current ? 'is-open' : '', title: hit.path },
        iconSvg(fileIcon(hit.path)),
        h('span.ft-name', {}, name),
        dir ? h('span.ft-dir', {}, dir) : '',
        h('span.bs-grep-count', {}, String(hit.matches.length)),
      );
      void (fileRow.addEventListener('click', () => host.onOpenDoc(hit.path)), items.push(fileRow));
      for (const m of hit.matches) {
        const lineRow = h(
          'div.bs-grep-row.bs-grep-line',
          { role: 'option', 'aria-selected': 'false', title: `${hit.path}:${m.line}` },
          h('span.bs-grep-ln', {}, String(m.line)),
          h('span.bs-grep-text', {}, ...markSubstring(m.text, queryText)),
        );
        void (lineRow.addEventListener('click', () => host.onOpenDoc(hit.path, `L${m.line}`)), items.push(lineRow));
      }
    }
    void (grepList.replaceChildren(...items), (grepSel = -1));
  };
  const trigger = () => {
    if (grepTimer) clearTimeout(grepTimer);
    const queryText = host.getQuery().trim();
    if (!queryText) {
      void ((grepLoading = false), (grepResults = null), host.onRenderSidebar());
      return;
    }
    void ((grepLoading = true), host.onRenderSidebar());
    const mySeq = ++grepSeq;
    grepTimer = setTimeout(() => {
      void getJson<DocSearchResults>(`/api/docs/search?${host.q({ q: queryText, all: host.getScope() === 'all' ? '1' : '0' })}`)
        .then((res) => {
          if (mySeq !== grepSeq || !host.isConnected()) return;
          void ((grepLoading = false), (grepResults = res), host.onRenderSidebar());
        })
        .catch(() => {
          if (mySeq !== grepSeq || !host.isConnected()) return;
          void ((grepLoading = false), (grepResults = { query: queryText, hits: [], more: false }), host.onRenderSidebar());
        });
    }, 150);
  };
  return {
    el: grepList,
    render,
    trigger,
    moveSelection: (by) => setGrepSel(grepSel + by),
    activateSelection: () => grepRows()[Math.max(0, grepSel)]?.click(),
    dispose: () => {
      if (grepTimer) clearTimeout(grepTimer);
    },
  };
}
