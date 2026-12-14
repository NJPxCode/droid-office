import { h } from '../dom';
import { fsIcon } from '../svg/dom';
import type { Surface } from '../whiteboard-surface';
import { zoomLabel } from '../whiteboard-view';
export function createCardToolbar(main: HTMLElement, readOnly: boolean, getSurface: () => Surface | null) {
  let marksVisible = false;
  let tb: { use: HTMLElement; markup: HTMLElement; pan: HTMLElement; marks: HTMLElement; fit: HTMLElement; actual: HTMLElement; fs: HTMLElement; label: HTMLElement; hint: HTMLElement } | null = null;
  function buildToolbar(s: Surface): HTMLElement {
    const modeBtn = (m: 'use' | 'markup', label: string) => h('button.btn.sm', { type: 'button', role: 'radio', onclick: () => s.setMode(m) }, label);
    const pick = h('input.hidden', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', multiple: true });
    pick.addEventListener('change', () => void (void s.addPictures([...(pick.files ?? [])]), (pick.value = '')));
    tb = {
      use: modeBtn('use', 'Use'),
      markup: modeBtn('markup', 'Mark up'),
      pan: h('button.btn.sm', { type: 'button', role: 'radio', title: 'Pan without interacting with the page (H). Hold Space for temporary pan.', onclick: () => s.setPan(true) }, 'Pan'),
      marks: h('button.btn.sm', { type: 'button', title: 'Show or hide comments and marks', onclick: () => setMarksVisible(!marksVisible) }, 'Marks'),
      fit: h('button.btn.sm', { type: 'button', title: 'Fit to the window (0)', onclick: () => s.fit() }, 'Fit'),
      actual: h('button.btn.sm', { type: 'button', title: 'Actual size (1)', onclick: () => s.actual() }, '100%'),
      fs: h('button.btn.sm.icon.wb-fs', { type: 'button', title: 'Full screen (F)', 'aria-label': 'Full screen', 'aria-pressed': 'false', 'aria-keyshortcuts': 'F', onclick: () => void s.toggleFullscreen() }, fsIcon()),
      label: h('span.wb-zoom-label', { title: 'Zoom' }),
      hint: h('span.wb-hint-text'),
    };
    return h(
      'div.wb-toolbar',
      {},
      h('div.seg', { role: 'radiogroup', 'aria-label': 'Mode' }, tb.use, readOnly ? null : tb.markup, tb.pan),
      readOnly ? h('span.wb-key-hint', {}, tb.hint) : h('span.wb-key-hint', {}, h('span.key', { title: 'Switches between Use and Mark up' }, 'M'), tb.hint),
      h('span.grow'),
      readOnly ? null : h('button.btn.sm', { type: 'button', title: 'Add a PNG, JPEG, WebP or GIF (or paste or drop one)', onclick: () => pick.click() }, '🖼 Picture'),
      readOnly ? null : pick,
      tb.marks,
      h(
        'div.seg.wb-zoom',
        { role: 'group', 'aria-label': 'Zoom' },
        h('button.btn.sm.icon', { type: 'button', title: 'Zoom out (-)', 'aria-label': 'Zoom out', onclick: () => s.zoomBy(-1) }, '−'),
        tb.fit,
        tb.actual,
        h('button.btn.sm.icon', { type: 'button', title: 'Zoom in (+)', 'aria-label': 'Zoom in', onclick: () => s.zoomBy(1) }, '+'),
      ),
      tb.label,
      tb.fs,
    );
  }
  function setMarksVisible(on: boolean) {
    void ((marksVisible = on), main.querySelector('.wb-art')?.classList.toggle('marks-hidden', !on), paintToolbar());
  }
  function paintToolbar() {
    const s = getSurface();
    if (!s || !tb) return;
    const canvas = s.card.kind === 'canvas';
    for (const [btn, m] of [
      [tb.use, 'use'],
      [tb.markup, 'markup'],
    ] as const)
      void (btn.classList.toggle('on', !s.pan && s.mode === m), btn.setAttribute('aria-checked', String(!s.pan && s.mode === m)));
    void (tb.pan.classList.toggle('on', s.pan), tb.pan.setAttribute('aria-checked', String(s.pan)), tb.marks.classList.toggle('on', marksVisible), tb.marks.setAttribute('aria-pressed', String(marksVisible)));
    void (tb.fit.classList.toggle('on', s.zoomMode.fit), tb.actual.classList.toggle('on', !s.zoomMode.fit && Math.abs(s.zoom - 1) < 0.001), tb.fs.classList.toggle('on', s.fullscreen));
    void (tb.fs.setAttribute('aria-pressed', String(s.fullscreen)), (tb.fs.title = s.fullscreen ? 'Exit full screen (F or Esc)' : 'Full screen (F)'));
    void (tb.fs.setAttribute('aria-label', s.fullscreen ? 'Exit full screen' : 'Full screen'), (tb.label.textContent = zoomLabel(s.zoom)));
    tb.hint.textContent = s.pan
      ? 'Drag anywhere to pan. Use returns to the page.'
      : readOnly
        ? 'View only: nothing you do here changes the card.'
        : s.mode === 'use'
          ? canvas
            ? 'Drag to pan. Mark up adds comments and stickies.'
            : 'Click, type and press its buttons.'
          : 'Click to pin a comment. Drag to place a sticky.';
  }
  return {
    buildToolbar,
    paintToolbar,
    setMarksVisible,
    get marksVisible() {
      return marksVisible;
    },
    clear() {
      tb = null;
    },
  };
}
