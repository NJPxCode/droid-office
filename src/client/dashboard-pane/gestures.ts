import type { PaneHost, PaneMode } from './types';
export const WORKER_MIME = 'application/x-droid-worker';
const SLOT_MIME = 'application/x-droid-slot';
export function bindPaneGestures(host: PaneHost, el: HTMLElement, badge: HTMLElement, pinned: boolean, slot: () => number, currentMode: () => PaneMode | '', focusContent: () => void) {
  let focusComposerOnClick = false;
  el.addEventListener('pointerdown', (e) => void ((focusComposerOnClick = e.button === 0 && currentMode() === 'thread' && !el.classList.contains('focused')), host.focus(slot())), true);
  el.addEventListener('click', (e) => {
    const focusComposer = focusComposerOnClick;
    focusComposerOnClick = false;
    if (!el.classList.contains('focused') || !(e.target instanceof Element)) return;
    // Capture the opener after the browser's pointerdown focus change, only until the terminal handles its own clicks.
    const loadingTerminal = currentMode() === 'terminal' && e.target.closest('.dash-stage') && !el.querySelector('.office-wterm:not([inert])');
    if (!focusComposer && !loadingTerminal) return;
    if (e.target.closest('button, a, input, textarea, select, summary, [contenteditable], [role="button"], [draggable="true"]')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && el.contains(selection.anchorNode)) return;
    focusContent();
  });
  el.addEventListener('focusin', () => host.focus(slot()));
  badge.addEventListener('dragstart', (e) => {
    e.dataTransfer?.setData(SLOT_MIME, String(slot()));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });
  const accepts = (e: DragEvent) => !!e.dataTransfer && (e.dataTransfer.types.includes(WORKER_MIME) || e.dataTransfer.types.includes(SLOT_MIME));
  el.addEventListener('dragover', (e) => {
    if (pinned || !accepts(e) || !host.live()) return;
    void (e.preventDefault(), el.classList.add('drop-over'));
  });
  el.addEventListener('dragleave', (e) => {
    if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove('drop-over');
  });
  el.addEventListener('drop', (e) => {
    if (pinned || !accepts(e)) return;
    void (e.preventDefault(), el.classList.remove('drop-over'));
    const wid = e.dataTransfer?.getData(WORKER_MIME);
    const from = e.dataTransfer?.getData(SLOT_MIME);
    if (wid) host.assign(slot(), wid);
    else if (from) host.swap(Number(from), slot());
  });
}
