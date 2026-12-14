import type { Board } from '../../../shared/whiteboard';
import { claimEscape, escapeClaimed, modalOpen, type Modal } from '../dom';
import type { createBoardCard } from './card';
import type { createBoardGrid } from './grid';
import type { createBoardUploads } from './upload';
type KeyOptions = {
  el: HTMLElement;
  inline: boolean;
  readOnly: boolean;
  viewOnly: boolean;
  getModal(): Modal;
  board(): Board | null;
  cardId(): string | null;
  go(id: string | null): void;
  keepFocus(fn: () => void): void;
  grid: ReturnType<typeof createBoardGrid>;
  detail: ReturnType<typeof createBoardCard>;
  uploads: ReturnType<typeof createBoardUploads>;
};
export function bindBoardKeys({ el, inline, readOnly, viewOnly, getModal, board, cardId, go, keepFocus, grid, detail, uploads }: KeyOptions) {
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (inline ? !el.isConnected || modalOpen() : getModal().backdrop.nextElementSibling) return;
    const t = e.target as HTMLElement | null;
    if (inline && e.key === 'Escape' && t && el.contains(t)) {
      let claimed = false;
      keepFocus(() => void (claimed = escapeClaimed(el)));
      if (claimed) void (e.preventDefault(), e.stopPropagation());
      return;
    }
    if (inline) return;
    if (t?.closest('input, textarea, select, [contenteditable]')) return;
    if (t && t !== document.body && !el.contains(t)) return;
    const k = e.key;
    const surface = detail.surface;
    if (!surface) {
      if (k === '/' && !grid.selecting && board()?.cards.length) void (e.preventDefault(), e.stopPropagation(), grid.focusSearch());
      return;
    }
    const s = surface;
    if (k === 'm' || k === 'M') {
      if (!readOnly) s.setMode(s.mode === 'use' ? 'markup' : 'use');
    } else if (k === 'h' || k === 'H') s.setPan(!s.pan);
    else if ((k === 'f' || k === 'F') && !e.repeat) void s.toggleFullscreen();
    else if (k === '+' || k === '=') s.zoomBy(1);
    else if (k === '-' || k === '_') s.zoomBy(-1);
    else if (k === '0') s.fit();
    else if (k === '1') s.actual();
    else if (k === '[' || k === ']') {
      const b = board();
      const card = cardId();
      const nav = b && card ? grid.currentNeighbors(b, card) : undefined;
      const target = k === '[' ? nav?.prev : nav?.next;
      if (target) go(target);
    } else return;
    void (e.preventDefault(), e.stopPropagation());
  };
  window.addEventListener('keydown', onKey, true);
  const onPaste = (e: ClipboardEvent) => {
    if (viewOnly) return;
    if (!el.isConnected || getModal().backdrop.nextElementSibling) return;
    uploads.paste(e, detail.surface, grid.selecting);
  };
  window.addEventListener('paste', onPaste);
  const unclaimEsc = claimEscape(el, () => {
    const card = cardId();
    if (card && inline) return go(null), true;
    return card ? (detail.panel?.cancelEditing() ?? false) : grid.selecting ? (grid.stopSelecting(), true) : grid.clearSearch();
  });
  return () => void (window.removeEventListener('keydown', onKey, true), window.removeEventListener('paste', onPaste), unclaimEsc());
}
