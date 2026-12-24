import type { WTermAdapter } from '../term-engine/wterm';
import { h, toast } from './dom';
const SYNC_OUTPUT_WAIT_MS = 1000;
export function followTerminalFit(term: WTermAdapter, changed: () => void, fit: (claim: boolean, dimensions: () => WTermAdapter['observedDimensions']) => void, workspace?: Element | null) {
  let frame = 0;
  let task = 0;
  let settling = false;
  let pending = false;
  let claim = false;
  let dragging = false;
  let fontSize: number | undefined;
  let fontBox: { width: number; layout: string } | undefined;
  let fontProbe: HTMLElement | undefined;
  let cellWidth = 0;
  let fittedFont: WTermAdapter['observedDimensions'];
  let syncDeadline: number | undefined;
  const layout = (el: HTMLElement) => {
    const css = getComputedStyle(el);
    return `${el.clientWidth}/${el.clientHeight}/${css.width}/${css.height}/${css.borderWidth}/${css.padding}`;
  };
  const fontObserver = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries)
      if (target === fontProbe) cellWidth = contentRect.width;
      else fontBox = contentRect.width && contentRect.height ? { width: contentRect.width, layout: layout(target as HTMLElement) } : undefined;
    if (fontBox && cellWidth) settle();
  });
  const cancel = () => void (cancelAnimationFrame(frame), clearTimeout(task), (frame = task = 0));
  const clearFont = () => void (fontObserver.disconnect(), fontProbe?.remove(), (fontProbe = fontBox = fontSize = undefined), (cellWidth = 0), (syncDeadline = undefined));
  const movingBox = () => {
    for (let el = term.native?.element as Element | null | undefined; el; el = el.parentElement)
      for (const animation of el.getAnimations()) {
        const effect = animation.effect;
        if (animation.playState !== 'running' || !(effect instanceof KeyframeEffect) || effect.getComputedTiming().iterations === Infinity) continue;
        if (effect.getKeyframes().some((k) => Object.keys(k).some((p) => /^(?:width|height|(?:min|max)(?:Width|Height)|(?:block|inline)Size|grid|flex|margin|padding|font|--)/.test(p)))) return true;
      }
    return false;
  };
  const waitForSyncGap = () => {
    if (!term.core?.synchronizedOutput()) return false;
    const now = performance.now();
    syncDeadline ??= now + SYNC_OUTPUT_WAIT_MS;
    if (now >= syncDeadline) return false;
    void ((settling = false), term.setFitPending(false), (task = window.setTimeout(commit, Math.ceil(syncDeadline - now))), (frame = requestAnimationFrame(() => void (clearTimeout(task), (task = window.setTimeout(commit, 0))))));
    return true;
  };
  const commit = () => {
    cancel();
    if (dragging || document.hidden) return;
    if ((settling || fontSize !== undefined) && movingBox()) return settle();
    if (fontSize !== undefined && fontSize !== term.options.fontSize) {
      if (waitForSyncGap()) return;
      const root = term.native!.element;
      const box = fontBox;
      if (!box || !cellWidth || !term.observedDimensions || layout(root) !== box.layout) {
        void ((fontBox = undefined), fontObserver.unobserve(root), fontObserver.observe(root));
        return;
      }
      const px = fontSize;
      const { cols, rows } = term;
      const oldFont = root.style.getPropertyValue('--term-font-size');
      const oldHeight = root.style.getPropertyValue('--term-row-height');
      const oldWidth = root.style.getPropertyValue('--term-cell-width');
      fit(true, () => (term.setFontForFit(px), (fittedFont = term.proposeDimensions(box.width, cellWidth)), fittedFont));
      if (cols !== term.cols || rows !== term.rows)
        for (const row of root.querySelectorAll<HTMLElement>('.term-grid > .term-row')) {
          row.style.fontSize ||= oldFont;
          if (!row.style.getPropertyValue('--term-row-height')) row.style.setProperty('--term-row-height', oldHeight);
          if (!row.style.getPropertyValue('--term-cell-width')) row.style.setProperty('--term-cell-width', oldWidth);
        }
      if (term.options.fontSize === px) clearFont();
    } else if (pending) fit(claim, () => fittedFont ?? term.observedDimensions);
    void ((settling = false), (pending = claim = false), term.setFitPending(false));
  };
  const settle = () => {
    cancel();
    if (dragging || document.hidden) return;
    let remaining = 3;
    const tick = () => {
      if (--remaining) frame = requestAnimationFrame(tick);
      else task = window.setTimeout(commit, 0);
    };
    frame = requestAnimationFrame(tick);
  };
  const request = (typing = false) => {
    void ((pending = true), (claim ||= typing));
    if (settling || dragging) {
      if (!document.hidden) term.setFitPending(true);
    } else if (fontSize === undefined) return commit();
    if (fontSize !== undefined && fontBox && !frame && !task) settle();
  };
  term.onFit((resized) => {
    const applied = fittedFont;
    fittedFont = undefined;
    if (applied && applied.cols === term.observedDimensions?.cols && applied.rows === term.observedDimensions.rows && !settling) return;
    if (resized) changed();
    if (!document.hidden && (resized || movingBox())) void ((settling = true), settle());
    request();
  });
  term.onOpen((native, signal) => {
    void (window.addEventListener('resize', () => void (term.pinTailForFit(), (settling = true), settle()), { signal }), (dragging = !!workspace?.classList.contains('resizing')));
    const observer = new MutationObserver(() => {
      const next = !!workspace?.classList.contains('resizing');
      if (next === dragging || document.hidden) return;
      dragging = next;
      if (!dragging) void ((settling = true), settle());
    });
    if (workspace) observer.observe(workspace, { attributes: true, attributeFilter: ['class'] });
    const geometry = new MutationObserver(() => {
      if (document.hidden || !movingBox()) return;
      void ((settling = true), term.pinTailForFit(), settle());
    });
    for (let el = native.element.parentElement; el; el = el.parentElement) geometry.observe(el, { attributes: true, attributeFilter: ['class', 'style'] });
    for (const type of ['wheel', 'pointerdown', 'touchstart']) native.element.addEventListener(type, () => native.element.classList.remove('pinning-tail'), { capture: true, passive: true, signal });
    const release = () => void (cancel(), (settling = dragging = false), term.setFitPending(false));
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) return release();
        void ((dragging = !!workspace?.classList.contains('resizing')), (settling = true));
        if (pending) term.setFitPending(true);
        settle();
      },
      { signal },
    );
    signal.addEventListener('abort', () => void (clearFont(), observer.disconnect(), geometry.disconnect(), release()), { once: true });
  });
  const requestedFontSize = () => fontSize ?? term.options.fontSize;
  const setFontSize = (px: number) => {
    if (px === requestedFontSize()) return;
    if (px === term.options.fontSize) {
      clearFont();
      if (settling || dragging) settle();
      else commit();
      return;
    }
    const root = term.native?.element;
    const probe = root?.querySelector<HTMLElement>('.term-size-probe');
    if (!root || !probe) {
      term.options.fontSize = px;
      return;
    }
    void ((fontSize = px), (syncDeadline = undefined), (fontProbe ??= probe.cloneNode(true) as HTMLElement), (fontProbe.style.fontSize = `${px}px`));
    if (!fontProbe.isConnected) root.append(fontProbe);
    void (cancel(), (cellWidth = 0), fontObserver.unobserve(fontProbe), fontObserver.observe(fontProbe), fontObserver.observe(root));
  };
  const requestSettledFit = () => void ((settling = true), settle(), request());
  return { requestFit: request, requestSettledFit, setFontSize, requestedFontSize };
}
export async function openTerminalRenderer(term: WTermAdapter, host: HTMLElement, alive: () => boolean, interactive = false) {
  if (interactive)
    term.onOpen(
      (native, signal) =>
        void host.addEventListener(
          'pointerdown',
          (e) => {
            if (e.button !== 0 || e.target !== host || !native.element.classList.contains('replaying')) return;
            void (e.preventDefault(), term.focus());
          },
          { signal },
        ),
    );
  let notified = false;
  while (alive())
    try {
      await term.open(host);
      const root = term.native?.element;
      const opening = [host.closest('.modal'), host.closest('.dash-pane')].flatMap((el) => el?.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity) ?? []);
      if (root && opening.length) {
        root.classList.add('measuring-cells');
        void Promise.allSettled(opening.map((a) => a.finished)).then(() => {
          try {
            if (alive() && term.native?.element === root) term.refreshMetrics();
          } catch (error) {
            console.warn('Could not refresh terminal cell metrics', error);
          } finally {
            root.classList.remove('measuring-cells');
          }
        });
      }
      return;
    } catch {
      if (!alive()) return;
      const message = 'The terminal could not load.';
      if (!notified) toast(message, 'warn');
      notified = true;
      const retry = h('button.btn', { type: 'button' }, 'Retry');
      const notice = h('div.empty-state', { role: 'alert' }, h('p', {}, message), retry);
      void (host.append(notice), await new Promise<void>((resolve) => retry.addEventListener('click', () => resolve(), { once: true })), notice.remove());
    }
}
