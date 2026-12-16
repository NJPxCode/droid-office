import { h } from '../dom';
import { icon } from '../icons';

const SIZE_KEY = 'droid-office.desk-thread-size';

export function wireThreadWindow(el: HTMLElement, maximize: HTMLButtonElement) {
  maximize.addEventListener('click', () => {
    const full = el.classList.toggle('thread-maximized');
    maximize.title = full ? 'Restore thread size' : 'Maximize thread';
    maximize.setAttribute('aria-label', maximize.title);
    maximize.replaceChildren(icon(full ? 'minimize' : 'maximize'));
  });

  try {
    const saved = JSON.parse(localStorage.getItem(SIZE_KEY) ?? '{}');
    if (Number.isFinite(saved.width)) el.style.setProperty('--thread-width', `${saved.width}px`);
    if (Number.isFinite(saved.height)) el.style.setProperty('--thread-height', `${saved.height}px`);
  } catch {}

  for (const side of ['n', 's', 'e', 'w', 'ne', 'nw', 'sw', 'se']) {
    const grip = h('div.thread-resize', { class: side, title: 'Drag to resize thread · Double-click to reset' });
    const x = side.includes('e') ? 1 : side.includes('w') ? -1 : 0;
    const y = side.includes('s') ? 1 : side.includes('n') ? -1 : 0;
    grip.addEventListener('pointerdown', (start) => {
      if (start.button !== 0 || !start.isPrimary) return;
      start.preventDefault();
      grip.setPointerCapture(start.pointerId);
      const { width, height } = el.getBoundingClientRect();
      // The modal stays centered, so the opposite edge moves by the same distance.
      grip.onpointermove = (e) => {
        if (x) el.style.setProperty('--thread-width', `${width + 2 * x * (e.clientX - start.clientX)}px`);
        if (y) el.style.setProperty('--thread-height', `${height + 2 * y * (e.clientY - start.clientY)}px`);
      };
      grip.onlostpointercapture = () => {
        grip.onpointermove = grip.onlostpointercapture = null;
        try {
          localStorage.setItem(SIZE_KEY, JSON.stringify({ width: el.offsetWidth, height: el.offsetHeight }));
        } catch {}
      };
    });
    grip.addEventListener('dblclick', () => {
      el.style.removeProperty('--thread-width');
      el.style.removeProperty('--thread-height');
      try {
        localStorage.removeItem(SIZE_KEY);
      } catch {}
    });
    el.append(grip);
  }
}
