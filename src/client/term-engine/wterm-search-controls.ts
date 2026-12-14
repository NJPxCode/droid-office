import type { SearchOptions, SearchState, WTerm } from '@wterm/dom';
import type { WTermAdapter } from './wterm';
export const searchStarting = 'office-terminal-search-starting';
const externalControls = new WeakSet<WTermAdapter>();
export const useNativeSearchControls = (adapter: WTermAdapter) => void externalControls.add(adapter);
export const hasNativeSearchControls = (adapter: WTermAdapter) => externalControls.has(adapter);
export function createWtermSearch(adapter: WTermAdapter, native: WTerm, signal: AbortSignal, callbacks: { onChange?(state: SearchState): void; onClose?(): void } = {}) {
  const el = native.element;
  let opened = false,
    awaitingMatch = false,
    revealed = false;
  let restore: (() => void) | undefined, lastSent: SearchState | undefined;
  const navigate = (dir: 1 | -1) => {
    if (!opened) return false;
    const moved = dir === 1 ? native.findNext() : native.findPrevious();
    return adapter.cancelReaderRestore(moved), moved;
  };
  const close = (restorePos: boolean) => {
    if (!opened) return;
    void ((opened = false), (lastSent = undefined), (awaitingMatch = false), native.clearSearch());
    if (restorePos && revealed && restore) void (adapter.cancelReaderRestore(), restore());
    void ((restore = undefined), callbacks.onClose?.());
  };
  const release = () => close(false);
  el.addEventListener(searchStarting, release, { signal });
  const reset = adapter.onReset(release);
  const ris = adapter.parser.registerEscHandler({ final: 'c' }, () => ((lastSent = undefined), (restore = undefined), false));
  native.onSearchChange = (s) => {
    if (awaitingMatch && s.count) void ((awaitingMatch = false), (revealed = true), adapter.cancelReaderRestore());
    if (!lastSent || s.query !== lastSent.query || s.caseSensitive !== lastSent.caseSensitive || s.count !== lastSent.count || s.activeIndex !== lastSent.activeIndex || s.searching !== lastSent.searching || s.limited !== lastSent.limited)
      void ((lastSent = s), callbacks.onChange?.(s));
  };
  signal.addEventListener('abort', () => void ((opened = false), (restore = undefined), reset.dispose(), ris.dispose(), (native.onSearchChange = null)), { once: true });
  return {
    open() {
      if (opened || signal.aborted) return;
      void (el.dispatchEvent(new Event(searchStarting)), (restore = adapter.isAtTail() ? () => adapter.scrollToBottom() : adapter.saveReader({ explicit: true })), (opened = true), (revealed = false));
    },
    setQuery(query: string, options?: SearchOptions) {
      if (!opened) return;
      void ((lastSent = undefined), adapter.cancelReaderRestore(false), (awaitingMatch = !!query), native.search(query, options));
    },
    next: () => navigate(1),
    previous: () => navigate(-1),
    close: () => close(true),
    getState: () => native.getSearchState(),
  };
}
