import { OWNER, cardChanged, cardFormat, cardsNewestFirst, findCard, type Board, type Card, type CardFormat } from '../../../shared/whiteboard';
import { store } from '../../state';
import { withToken } from '../../token';
import { h, timeAgo } from '../dom';
import { colorDot, emptyState } from '../kit';
import { confirmDelete } from '../whiteboard-dialogs';
import { GRID_FILTERS, type GridFilter, authorColor, authorName, buildLabel, cardFormatBadge, cardNeighbors, deleteOps, filterCards, filterCounts, selectedOnBoard } from '../whiteboard-view';
import type { ApplyBoardOps } from './types';

interface GridOptions {
  floor: string;
  inline: boolean;
  viewOnly: boolean;
  el: HTMLElement;
  main: HTMLElement;
  board(): Board | null;
  go(id: string): void;
  setGridDoing(): void;
  keepFocus(fn: () => void): void;
  paintHeader(): void;
  addCard(): void;
  newCanvas(): void;
  wireGridDrop(wrap: HTMLElement): HTMLElement;
  apply: ApplyBoardOps;
}

export function createBoardGrid({ floor, inline, viewOnly, el, main, board, go, setGridDoing, keepFocus, paintHeader, addCard, newCanvas, wireGridDrop, apply }: GridOptions) {
  const sync = store.whiteboard;
  let selecting = false;
  const selected = new Set<string>();
  let gridQuery = '';
  let gridFilter: GridFilter = 'all';
  const searchInput = h('input.input.sm.wb-search', {
    type: 'search',
    placeholder: 'Search title, author, or comments (/ to focus)…',
    'aria-label': 'Search cards',
  });
  const filterChips = h('div.chips.wb-filters', { role: 'group', 'aria-label': 'Filter cards' });
  const clearFilterBtn = h('button.btn.sm.ghost.wb-filter-clear.hidden', { type: 'button' }, 'Reset');
  const gridBar = h('div.wb-grid-bar', {}, searchInput, filterChips, clearFilterBtn);
  const gridListWrap = h('div.wb-grid-list');

  searchInput.addEventListener('input', () => {
    gridQuery = searchInput.value;
    paintGridResults();
  });
  searchInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
  });
  clearFilterBtn.addEventListener('click', () => {
    gridQuery = '';
    gridFilter = 'all';
    searchInput.value = '';
    paintGridResults();
  });
  function formatIcon(fmt: CardFormat): string {
    switch (fmt) {
      case 'canvas':
        return '🧑‍🎨';
      case 'video':
        return '🎬';
      case 'markdown':
        return '📝';
      case 'image':
        return '🖼';
      case 'html':
        return '📄';
      case 'app':
        return '🧩';
    }
  }

  function paintGridResults() {
    const b = board();
    if (!b) return;
    const counts = filterCounts(b);
    filterChips.replaceChildren(
      ...GRID_FILTERS.filter((f) => f.always || counts[f.id] > 0 || gridFilter === f.id).map((f) => {
        const active = gridFilter === f.id;
        const count = f.id === 'all' ? counts.all : counts[f.id];
        return h(
          'button.chip',
          {
            type: 'button',
            class: active ? 'on' : '',
            'aria-pressed': String(active),
            onclick: () => {
              gridFilter = active && f.id !== 'all' ? 'all' : f.id;
              paintGridResults();
            },
          },
          f.label,
          count > 0 ? h('span.wb-chip-count', {}, String(count)) : null,
        );
      }),
    );
    const hasFilter = gridFilter !== 'all' || gridQuery.trim().length > 0;
    clearFilterBtn.classList.toggle('hidden', !hasFilter);
    gridBar.classList.toggle('hidden', selecting);

    const visible = selecting ? cardsNewestFirst(b) : filterCards(b, { query: gridQuery, filter: gridFilter });
    if (!visible.length) {
      gridListWrap.replaceChildren(
        emptyState(
          '🔎',
          'No matching cards',
          'Try another search term or reset the active filter.',
          h(
            'button.btn.sm',
            {
              type: 'button',
              onclick: () => {
                gridQuery = '';
                gridFilter = 'all';
                searchInput.value = '';
                paintGridResults();
              },
            },
            'Show all cards',
          ),
        ),
      );
      return;
    }
    const grid = h('div.wb-grid', { role: 'list', class: selecting ? 'selecting' : '', 'aria-multiselectable': selecting ? 'true' : undefined }, ...visible.map((c) => tile(b, c)));
    gridListWrap.replaceChildren(grid);
  }

  function paintGrid() {
    const b = board();
    setGridDoing();
    el.classList.remove('wb-on-card');
    if (!b) {
      main.replaceChildren(h('div.wb-grid-wrap', {}, h('div.wb-loading', {}, h('div.spinner'), 'Loading the board…')));
      return;
    }
    const cards = cardsNewestFirst(b);
    for (const id of selected) if (!findCard(b, id)) selected.delete(id);
    if (!cards.length) {
      selecting = false;
      main.replaceChildren(
        wireGridDrop(
          h(
            'div.wb-grid-wrap',
            {},
            emptyState(
              '🧑‍🎨',
              'Nothing on the board yet',
              viewOnly ? 'Cards workers or the owner put here show up as they arrive.' : 'Ask a worker to put something on it ("put your plan on the Whiteboard"), drop or paste a Markdown/video/image/HTML file here, or create a card.',
              viewOnly ? undefined : h('div.row', {}, h('button.btn.accent', { type: 'button', onclick: addCard }, 'Add card'), h('button.btn', { type: 'button', onclick: newCanvas }, 'New canvas')),
            ),
          ),
        ),
      );
      return;
    }
    const existing = main.querySelector<HTMLElement>('.wb-grid-wrap');
    const top = existing?.scrollTop ?? 0;
    // A pane's grid is the tiles alone; each tile says when its preview is missing.
    if (inline) {
      paintGridResults();
      if (existing?.contains(gridListWrap)) return;
      const wrap = h('div.wb-grid-wrap', {}, gridListWrap);
      main.replaceChildren(wrap);
      wrap.scrollTop = top;
      return;
    }
    const note = rendererNote();
    paintGridResults();
    if (existing?.contains(gridBar) && existing.contains(gridListWrap)) {
      const oldNote = existing.querySelector('.wb-grid-note');
      if (note) {
        const nextNote = h('p.note.info.wb-grid-note', {}, note);
        if (oldNote) oldNote.replaceWith(nextNote);
        else existing.prepend(nextNote);
      } else oldNote?.remove();
      existing.scrollTop = top;
      return;
    }
    const wrap = wireGridDrop(h('div.wb-grid-wrap', {}, ...(note ? [h('p.note.info.wb-grid-note', {}, note)] : []), gridBar, gridListWrap));
    main.replaceChildren(wrap);
    wrap.scrollTop = top;
  }
  function tile(b: Board, c: Card): HTMLElement {
    const changed = cardChanged(b, OWNER, c.id);
    const fmt = cardFormat(c);
    const url = sync.renderUrl(floor, c.id, { size: 'thumb' });
    const badge = h('span.wb-format-badge', { class: fmt === 'video' || fmt === 'markdown' || fmt === 'app' ? 'accent' : '' }, cardFormatBadge(fmt));
    const status = h('span', { class: c.link?.app?.build?.state === 'failed' ? 'wb-link-why' : '' }, buildLabel(c) || `updated ${timeAgo(c.updatedAt)}`);
    const thumb = h('div.wb-thumb', { class: c.kind });
    const placeholder = () => thumb.replaceChildren(h('div.wb-thumb-empty', {}, h('span.wb-thumb-icon', { 'aria-hidden': 'true' }, formatIcon(fmt)), h('span', {}, previewNote(c))), badge);
    if (url) {
      const img = h('img', { src: withToken(url), alt: '', loading: 'lazy' });
      img.addEventListener('error', placeholder);
      thumb.append(img, badge);
    } else placeholder();
    const marks = [c.threads.length && `💬 ${c.threads.filter((t) => !t.resolved).length}`, c.stickies.length && `🗒 ${c.stickies.length}`, c.pictures.length && `🖼 ${c.pictures.length}`].filter(Boolean).join('  ');
    const on = selecting && selected.has(c.id);
    const classes = [changed && 'changed', on && 'selected'].filter(Boolean).join(' ');
    return h(
      'button.wb-tile',
      {
        type: 'button',
        role: 'listitem',
        'data-card': c.id,
        class: classes,
        title: selecting ? `${on ? 'Unselect' : 'Select'} “${c.title}”` : viewOnly ? `Open “${c.title}”` : `Open “${c.title}” (${navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'}-click to select)`,
        'aria-pressed': selecting ? String(on) : undefined,
        onclick: (e: Event) => {
          const m = e as MouseEvent;
          if (!viewOnly && (selecting || m.metaKey || m.ctrlKey || m.shiftKey)) toggleSelected(c.id);
          else go(c.id);
        },
      },
      selecting ? h('span.wb-tile-check', { 'aria-hidden': 'true' }, on ? '✓' : '') : null,
      thumb,
      h(
        'span.wb-tile-body',
        {},
        h('span.wb-tile-title', {}, changed ? h('span.wb-changed-dot', { title: 'Changed since you last looked', 'aria-label': 'Changed' }) : null, h('span.wb-tile-name', { title: c.title }, c.title)),
        h('span.wb-tile-meta', {}, colorDot(authorColor(c.author)), h('span.wb-tile-who', {}, authorName(c.author)), status, marks ? h('span.wb-tile-marks', {}, marks) : null),
      ),
    );
  }

  /** What a card without an image yet says: why previews are missing, or that one is coming. */
  function previewNote(c: Card): string {
    if (c.kind === 'canvas') return c.stickies.length + c.pictures.length + c.threads.length ? 'Canvas' : 'Blank canvas';
    const f = sync.floor(floor);
    const info = f.renders[c.id];
    if (info?.error) return `Preview failed: ${info.error}`;
    if (!f.renderer.available) return f.renderer.installing ? 'Setting up previews…' : 'No preview';
    return 'Preview coming…';
  }

  /** Why the grid has no images, said once above it rather than in every tile. */
  function rendererNote(): string | undefined {
    const r = sync.floor(floor).renderer;
    if (r.available) return undefined;
    if (r.installing) return `Setting up card previews…${r.installing.percent !== undefined ? ` ${Math.round(r.installing.percent)}%` : ''}`;
    return `No previews: ${r.reason ?? 'the renderer is unavailable'}`;
  }
  function currentNeighbors(b: Board, id: string) {
    const filtered = filterCards(b, { query: gridQuery, filter: gridFilter });
    const list = filtered.some((x) => x.id === id) ? filtered : cardsNewestFirst(b);
    return cardNeighbors(list, id);
  }
  function paintSelection() {
    keepFocus(() => {
      paintGrid();
      paintHeader();
    });
  }

  function startSelecting(first?: string) {
    selecting = true;
    selected.clear();
    if (first) selected.add(first);
    paintSelection();
    if (inline && (!document.activeElement || document.activeElement === document.body)) el.focus({ preventScroll: true });
  }

  function stopSelecting(paint = true) {
    if (!selecting) return;
    selecting = false;
    selected.clear();
    if (paint) paintSelection();
  }

  function toggleSelected(id: string) {
    if (!selecting) return startSelecting(id);
    if (!selected.delete(id)) selected.add(id);
    paintSelection();
  }

  function deleteSelected() {
    const b = board();
    if (!b) return;
    const ids = selectedOnBoard(b, selected);
    if (!ids.length) return;
    confirmDelete(
      ids.map((id) => findCard(b, id)!.title),
      () => {
        // Checked again: a worker may have deleted some while the confirm was up.
        const now = board();
        const still = now ? ids.filter((id) => findCard(now, id)) : [];
        stopSelecting();
        void apply(deleteOps(still), still.length === 1 ? 'Deleting the card' : 'Deleting the cards');
      },
    );
  }
  return {
    paint: paintGrid,
    currentNeighbors,
    get selecting() {
      return selecting;
    },
    selected,
    paintSelection,
    startSelecting,
    stopSelecting,
    deleteSelected,
    focusSearch() {
      searchInput.focus();
      searchInput.select();
    },
    clearSearch() {
      if (!searchInput.value) return false;
      searchInput.value = '';
      gridQuery = '';
      paintGridResults();
      return true;
    },
    resetFilters() {
      searchInput.value = '';
      gridQuery = '';
      gridFilter = 'all';
    },
  };
}
