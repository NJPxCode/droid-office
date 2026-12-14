import { h, type Modal, openModal } from './dom';
import { mdIcon } from './thread-md-icons';
export type LightboxImage = { src: string; alt?: string; description?: string; filename?: string };
export type DiagramView = { scale: number; x: number; y: number };
type Size = { width: number; height: number };
export const IMAGE_ZOOM_STEPS = [1, 1.5, 2, 3, 4] as const;
export const nextImageZoom = (scale: number, dir: 1 | -1): number =>
  dir === 1 ? (IMAGE_ZOOM_STEPS.find((s) => s > scale) ?? IMAGE_ZOOM_STEPS[IMAGE_ZOOM_STEPS.length - 1]) : ([...IMAGE_ZOOM_STEPS].reverse().find((s) => s < scale) ?? IMAGE_ZOOM_STEPS[0]);
const iconBtn = (name: Parameters<typeof mdIcon>[0], label: string, onclick: () => void, size = 16) =>
  h('button.wt-lightbox-btn', { type: 'button', 'aria-label': label, title: label, onclick: (e: Event) => (e.stopPropagation(), onclick()) }, mdIcon(name, size)) as HTMLButtonElement;
const sep = () => h('span.wt-lightbox-sep', { 'aria-hidden': 'true' });
function downloadName(src: string, fallback: string): string {
  try {
    const url = new URL(src, location.href);
    const base = (url.searchParams.get('path') ?? url.pathname).split('/').pop() ?? '';
    return base && /\.[a-z0-9]{2,5}$/i.test(base) ? base : fallback;
  } catch {
    return fallback;
  }
}
export function openImageLightbox(images: readonly LightboxImage[], index = 0): Modal {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  let at = Math.min(Math.max(index, 0), Math.max(images.length - 1, 0));
  let scale = 1;
  let fitWidth = 0;
  const img = h('img.wt-lightbox-img', { alt: images[at]?.alt ?? '', draggable: 'false', referrerpolicy: 'no-referrer' }) as HTMLImageElement;
  const stage = h('div.wt-lightbox-stage', {}, img);
  const pct = h('button.wt-lightbox-btn.wt-lightbox-pct', { type: 'button', 'aria-label': 'Reset zoom', title: 'Reset zoom', onclick: (e: Event) => (e.stopPropagation(), zoomTo(1)) }, '100%');
  const counter = h('span.wt-lightbox-count', { role: 'status' });
  const prev = iconBtn('chevronLeft', 'Previous image', () => go(-1));
  const next = iconBtn('chevronRight', 'Next image', () => go(1));
  const zoomOut = iconBtn('minus', 'Zoom out', () => zoomTo(nextImageZoom(scale, -1)));
  const zoomIn = iconBtn('plus', 'Zoom in', () => zoomTo(nextImageZoom(scale, 1)));
  const many = images.length > 1;
  const bar = h(
    'div.wt-lightbox-bar',
    { role: 'toolbar', 'aria-label': 'Image actions' },
    many ? h('div.wt-lightbox-group', {}, prev, counter, next) : null,
    many ? sep() : null,
    h('div.wt-lightbox-group', {}, zoomOut, pct, zoomIn),
    sep(),
    iconBtn('download', 'Download image', () => {
      const src = images[at]?.src;
      if (!src) return;
      const a = h('a', { href: src, download: images[at].filename ?? downloadName(src, 'image.png'), rel: 'noopener' });
      void (document.body.append(a), a.click(), a.remove());
    }),
    sep(),
    iconBtn('x', 'Close preview', () => modal.close()),
  );
  const content = h(
    'div.wt-lightbox.wt-image-lightbox',
    { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Image preview', 'aria-describedby': 'wt-lightbox-hint', tabindex: -1 },
    h('p.wt-lightbox-hint', { id: 'wt-lightbox-hint' }, 'Press Escape or click outside the image to close.'),
    stage,
    bar,
  );
  const paint = () => {
    const zoomed = scale > 1;
    void (stage.classList.toggle('zoomed', zoomed), img.classList.toggle('zoomed', zoomed));
    if (zoomed && fitWidth > 0) img.style.width = `${fitWidth * scale}px`;
    else img.style.removeProperty('width');
    void ((pct.textContent = `${Math.round(scale * 100)}%`), (zoomIn.disabled = scale >= IMAGE_ZOOM_STEPS[IMAGE_ZOOM_STEPS.length - 1]), (zoomOut.disabled = scale <= IMAGE_ZOOM_STEPS[0]));
    void ((counter.textContent = `${at + 1} / ${images.length}`), counter.setAttribute('aria-label', `Image ${at + 1} of ${images.length}`), (prev.disabled = at <= 0), (next.disabled = at >= images.length - 1));
  };
  const zoomTo = (target: number, anchor?: { x: number; y: number }) => {
    if (target === scale) return;
    if (scale === 1) fitWidth = img.getBoundingClientRect().width;
    if (fitWidth <= 0) return;
    const fx = anchor?.x ?? (stage.scrollLeft + stage.clientWidth / 2 - img.offsetLeft) / Math.max(img.offsetWidth, 1);
    const fy = anchor?.y ?? (stage.scrollTop + stage.clientHeight / 2 - img.offsetTop) / Math.max(img.offsetHeight, 1);
    void ((scale = target), paint());
    requestAnimationFrame(() => Object.assign(stage, { scrollLeft: img.offsetLeft + fx * img.offsetWidth - stage.clientWidth / 2, scrollTop: img.offsetTop + fy * img.offsetHeight - stage.clientHeight / 2 }));
  };
  const show = (i: number) => {
    void ((at = i), (scale = 1), (fitWidth = 0), Object.assign(img, { src: images[at]?.src ?? '', alt: images[at]?.alt ?? '', title: images[at]?.description ?? '' }));
    void (content.setAttribute('aria-label', images[at]?.alt || 'Image preview'), content.setAttribute('aria-description', images[at]?.description ?? ''), paint(), Object.assign(stage, { scrollLeft: 0, scrollTop: 0 }));
  };
  const go = (d: number) => {
    const i = at + d;
    if (i >= 0 && i < images.length && i !== at) show(i);
  };
  img.onclick = (e) => {
    e.stopPropagation();
    const r = img.getBoundingClientRect();
    zoomTo(scale > 1 ? 1 : 2, r.width > 0 && r.height > 0 ? { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height } : undefined);
  };
  content.onclick = (e) => {
    if (!(e.target instanceof Node && (img.contains(e.target) || bar.contains(e.target)))) modal.close();
  };
  content.onkeydown = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const fn: Record<string, () => void> = {
      '+': () => zoomTo(nextImageZoom(scale, 1)),
      '=': () => zoomTo(nextImageZoom(scale, 1)),
      '-': () => zoomTo(nextImageZoom(scale, -1)),
      '0': () => zoomTo(1),
      ArrowLeft: () => go(-1),
      ArrowRight: () => go(1),
    };
    if (!fn[e.key] || (!many && e.key.startsWith('Arrow'))) return;
    void (e.preventDefault(), e.stopPropagation(), fn[e.key]());
  };
  const modal = openModal(content, { closeButton: false, backdropCloses: true, doing: 'looking at a picture', onClose: () => opener?.focus() });
  return modal.backdrop.classList.add('wt-lightbox-backdrop'), show(at), content.focus(), modal;
}
export function fitDiagramView(content: Size, viewport: Size): DiagramView {
  const scale = Math.min((viewport.width * 0.84) / content.width, (viewport.height * 0.84) / content.height, 1.5);
  return { scale, x: (viewport.width - content.width * scale) / 2, y: (viewport.height - content.height * scale) / 2 };
}
export function clampDiagramView(view: DiagramView, content: Size, viewport: Size): DiagramView {
  const w = content.width * view.scale;
  const hgt = content.height * view.scale;
  const kx = Math.min(64, w);
  const ky = Math.min(64, hgt);
  return { scale: view.scale, x: Math.min(Math.max(view.x, kx - w), viewport.width - kx), y: Math.min(Math.max(view.y, ky - hgt), viewport.height - ky) };
}
export const zoomDiagramAt = (view: DiagramView, scale: number, at: { x: number; y: number }): DiagramView => ({ scale, x: at.x - ((at.x - view.x) / view.scale) * scale, y: at.y - ((at.y - view.y) / view.scale) * scale });
export function openDiagramLightbox(svg: SVGSVGElement): Modal {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const vb =
    copy
      .getAttribute('viewBox')
      ?.split(/[\s,]+/)
      .map(Number) ?? [];
  const size: Size = { width: vb[2] > 0 ? vb[2] : Number(copy.getAttribute('width')) || 800, height: vb[3] > 0 ? vb[3] : Number(copy.getAttribute('height')) || 600 };
  void (copy.setAttribute('width', String(size.width)), copy.setAttribute('height', String(size.height)), copy.style.removeProperty('max-width'));
  const canvas = h('div.wt-diagram-canvas', { role: 'img', 'aria-label': 'Rendered Mermaid diagram' }, copy);
  Object.assign(canvas.style, { width: `${size.width}px`, height: `${size.height}px` });
  const viewport = h('div.wt-diagram-viewport', {}, canvas);
  const level = h('span.wt-diagram-level', { 'aria-live': 'polite' }, '100%');
  const controls = h(
    'div.wt-diagram-controls',
    {},
    iconBtn('minus', 'Zoom out', () => zoomBy(-0.1)),
    level,
    iconBtn('plus', 'Zoom in', () => zoomBy(0.1)),
    sep(),
    iconBtn('reset', 'Reset diagram view', () => reset()),
  );
  const panel = h(
    'div.wt-diagram-panel',
    {},
    h(
      'div.wt-diagram-close',
      {},
      iconBtn('x', 'Close diagram', () => modal.close()),
    ),
    viewport,
    controls,
  );
  const content = h('div.wt-lightbox.wt-diagram-lightbox', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Mermaid diagram viewer', tabindex: -1 }, panel);
  const vp = (): Size => {
    const r = viewport.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? { width: r.width, height: r.height } : { width: innerWidth, height: innerHeight };
  };
  let view: DiagramView = { scale: 1, x: 0, y: 0 };
  const apply = (next: DiagramView) => void ((view = clampDiagramView(next, size, vp())), (canvas.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`), (level.textContent = `${Math.round(view.scale * 100)}%`));
  const clampScale = (s: number) => Math.min(Math.max(s, Math.min(0.25, fitDiagramView(size, vp()).scale, view.scale)), 4);
  const zoomBy = (d: number) => {
    const v = vp();
    apply(zoomDiagramAt(view, clampScale(view.scale + d), { x: v.width / 2, y: v.height / 2 }));
  };
  const reset = () => apply(fitDiagramView(size, vp()));
  const local = (e: { clientX: number; clientY: number }) => {
    const r = viewport.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const pointers = new Map<number, { x: number; y: number }>();
  let drag: { px: number; py: number; view: DiagramView } | undefined;
  let pinch: { dist: number; view: DiagramView; at: { x: number; y: number } } | undefined;
  const pinchState = () => {
    const [a, b] = [...pointers.values()];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 }) };
  };
  viewport.onpointerdown = (e) => {
    if (e.button !== 0) return;
    void (viewport.setPointerCapture(e.pointerId), pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }));
    if (pointers.size === 2) {
      const p = pinchState();
      void ((pinch = { dist: p.dist, view, at: p.mid }), (drag = undefined), viewport.classList.remove('dragging'));
    } else void ((drag = { px: e.clientX, py: e.clientY, view }), viewport.classList.add('dragging'));
  };
  viewport.onpointermove = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      const p = pinchState();
      apply(zoomDiagramAt(pinch.view, clampScale(pinch.view.scale * (p.dist / Math.max(pinch.dist, 1))), pinch.at));
    } else if (drag) apply({ scale: view.scale, x: drag.view.x + (e.clientX - drag.px), y: drag.view.y + (e.clientY - drag.py) });
  };
  const release = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = undefined;
    if (!pointers.size) void ((drag = undefined), viewport.classList.remove('dragging'));
  };
  void ((viewport.onpointerup = release), (viewport.onpointercancel = release));
  viewport.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const mult = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? vp().height : 1;
      apply(e.ctrlKey ? zoomDiagramAt(view, clampScale(view.scale * 2 ** (-e.deltaY * mult * 0.005)), local(e)) : { scale: view.scale, x: view.x - e.deltaX * mult, y: view.y - e.deltaY * mult });
    },
    { passive: false },
  );
  content.onkeydown = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const pan = (dx: number, dy: number) => apply({ scale: view.scale, x: view.x + dx, y: view.y + dy });
    const fn: Record<string, () => void> = {
      '+': () => zoomBy(0.1),
      '=': () => zoomBy(0.1),
      '-': () => zoomBy(-0.1),
      '0': reset,
      ArrowLeft: () => pan(48, 0),
      ArrowRight: () => pan(-48, 0),
      ArrowUp: () => pan(0, 48),
      ArrowDown: () => pan(0, -48),
    };
    if (!fn[e.key]) return;
    void (e.preventDefault(), e.stopPropagation(), fn[e.key]());
  };
  content.onmousedown = (e) => {
    if (!panel.contains(e.target as Node)) modal.close();
  };
  const modal = openModal(content, { closeButton: false, doing: 'reading a diagram', reading: true });
  return modal.backdrop.classList.add('wt-lightbox-backdrop', 'wt-diagram-backdrop'), reset(), content.focus(), modal;
}
