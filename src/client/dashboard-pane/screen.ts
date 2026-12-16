import { store } from '../state';
import { h } from '../ui/dom';
import { previewRows } from '../screen-preview';
import type { ScreenState } from '../world/laptop';
export function lines(id: string) {
  const s = store.screens.get(id);
  return s && Array.from({ length: s.rows }, (_, i) => (s.lines[i] ?? []).map((r) => r[0]).join(''));
}
const previews = new WeakMap<HTMLElement, { screen: ScreenState; version: number; max: number }>();
export function renderPreview(into: HTMLElement, id: string, max: number) {
  const s = store.screens.get(id);
  if (!s) {
    previews.delete(into);
    into.replaceChildren(h('span.dash-preview-none', {}, 'No screen yet'));
    return;
  }
  // Reconnecting can replace the screen with a new one at the same version.
  const prev = previews.get(into);
  if (prev?.screen === s && prev.version === s.version && prev.max === max) return;
  previews.set(into, { screen: s, version: s.version, max });
  into.style.setProperty('--cols', String(Math.max(20, s.cols)));
  into.replaceChildren(
    ...previewRows(s.lines, s.rows, max).map((row) =>
      h(
        'span.dash-preview-row',
        {},
        ...row.map((r) => {
          if (!r.color && !r.background && !r.bold && !r.dim && !r.italic && !r.decoration && r.cols === undefined) return r.text;
          const span = h(
            'span',
            { class: [r.bold && 'b', r.dim && 'd', r.italic && 'i', (r.cols !== undefined || r.decoration || r.background) && 'dash-preview-cell', r.cols !== undefined && 'fixed-width', r.decoration].filter(Boolean).join(' ') },
            r.text,
          );
          if (r.color) span.style.color = r.color;
          if (r.background) span.style.background = r.background;
          if (r.cols !== undefined) span.style.width = `${r.cols}ch`;
          return span;
        }),
      ),
    ),
  );
}
