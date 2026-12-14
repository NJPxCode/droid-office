import { h } from './dom';
import { icon } from './icons';
export type ThreadSearch = { element: HTMLElement; open(): void; close(): void; readonly isOpen: boolean; refresh(): void; dispose(): void };
const ALL = 'wt-search';
const CURRENT = 'wt-search-current';
const live = new Map<object, { ranges: Range[]; current?: Range }>();
function publish() {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined') return;
  const all: Range[] = [];
  const current: Range[] = [];
  for (const { ranges, current: c } of live.values()) {
    for (const range of ranges) if (range !== c) all.push(range);
    if (c) current.push(c);
  }
  if (all.length) CSS.highlights.set(ALL, new Highlight(...all));
  else CSS.highlights.delete(ALL);
  if (current.length) CSS.highlights.set(CURRENT, new Highlight(...current));
  else CSS.highlights.delete(CURRENT);
}
function findRanges(root: Element, query: string): Range[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const ranges: Range[] = [];
  const visible = new Map<Element, boolean>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue?.toLowerCase() ?? '';
    if (text.length < needle.length) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    let shown = visible.get(parent);
    if (shown === undefined) void ((shown = !parent.closest('[data-search-skip]') && (parent.checkVisibility() || (parent.closest('details[data-search-fold]:not([open])')?.checkVisibility() ?? false))), visible.set(parent, shown));
    if (!shown) continue;
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
      const range = document.createRange();
      void (range.setStart(node, at), range.setEnd(node, at + needle.length), ranges.push(range));
    }
  }
  return ranges;
}
export function mountThreadSearch(root: () => Element[], reveal: (range: Range) => void): ThreadSearch {
  const key = {};
  let ranges: Range[] = [];
  let index = 0;
  let open = false;
  let timer = 0;
  const input = h('input.wt-search-input', { type: 'search', placeholder: 'Search session', 'aria-label': 'Search chat transcript', spellcheck: 'false', tabindex: -1 });
  const count = h('span.wt-search-count', { 'aria-live': 'polite' }, '0 / 0 results');
  const button = (label: string, glyph: Parameters<typeof icon>[0], size: number, onclick: () => void) => h('button.wt-search-btn', { type: 'button', 'aria-label': label, title: label, tabindex: -1, onclick }, icon(glyph, size));
  const prev = button('Previous chat search match', 'chevron', 14, () => step(-1));
  prev.classList.add('wt-search-prev');
  const next = button('Next chat search match', 'chevron', 14, () => step(1));
  next.classList.add('wt-search-next');
  const close = button('Close chat search', 'x', 12, () => api.close());
  const element = h('div.wt-search', { role: 'search', 'data-search-skip': '', 'aria-hidden': 'true' }, h('span.wt-search-icon', { 'aria-hidden': 'true' }, icon('search', 13)), input, prev, next, count, close);
  const paint = () => {
    const query = input.value.trim();
    void ((count.textContent = query ? `${ranges.length ? index + 1 : 0} / ${ranges.length} results` : '0 / 0 results'), (prev.disabled = next.disabled = !ranges.length));
    if (open && ranges.length) live.set(key, { ranges, current: ranges[index] });
    else live.delete(key);
    publish();
  };
  const find = (keep: boolean) => {
    const previous = keep ? ranges[index] : undefined;
    void ((ranges = open ? root().flatMap((el) => findRanges(el, input.value)) : []), (index = 0));
    if (previous) {
      const at = ranges.findIndex((range) => {
        try {
          return range.compareBoundaryPoints(Range.START_TO_START, previous) >= 0;
        } catch {
          return false;
        }
      });
      index = at >= 0 ? at : Math.max(0, ranges.length - 1);
    }
    paint();
  };
  const step = (by: number) => {
    if (!ranges.length) return;
    void ((index = (index + by + ranges.length) % ranges.length), paint(), reveal(ranges[index]));
  };
  input.addEventListener(
    'input',
    () =>
      void (clearTimeout(timer),
      (timer = window.setTimeout(() => {
        find(false);
        if (ranges.length) reveal(ranges[index]);
      }, 80))),
  );
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') void (event.preventDefault(), step(event.shiftKey ? -1 : 1));
    else if (event.key === 'Escape') void (event.preventDefault(), event.stopPropagation(), api.close());
  });
  const api: ThreadSearch = {
    element,
    get isOpen() {
      return open;
    },
    open() {
      void ((open = true), element.classList.add('open'), element.setAttribute('aria-hidden', 'false'));
      for (const el of [input, prev, next, close]) el.tabIndex = 0;
      void (input.focus(), input.select(), find(false));
    },
    close() {
      if (!open) return;
      void ((open = false), element.classList.remove('open'), element.setAttribute('aria-hidden', 'true'));
      for (const el of [input, prev, next, close]) el.tabIndex = -1;
      void ((ranges = []), paint());
    },
    refresh() {
      if (open && input.value.trim()) find(true);
    },
    dispose() {
      void (clearTimeout(timer), live.delete(key), publish());
    },
  };
  return api;
}
