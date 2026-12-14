import { nearestStopIndex, pointerStepFraction, stopFraction, type EffortPickerOption } from '../../shared/effort-picker';
import type { AgentEffort } from '../../shared/protocol';
import { h } from './dom';
export type { EffortPickerOption };
export type EffortPicker = { element: HTMLElement; value(): AgentEffort | undefined; set(options: EffortPickerOption[], value: AgentEffort | undefined, disabled?: boolean, animate?: boolean): void; disabled(): boolean; focus(): void };
export type EffortPickerConfig = { id: string; label?: string };
const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const GLIDE_MS = 340;
const DRAG_THRESHOLD_PX = 4;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const prefersReducedMotion = (): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export function effortPicker(config: EffortPickerConfig): EffortPicker {
  const labelId = `${config.id}-label`;
  const labelEl = h(
    'label.effort-label',
    {
      id: labelId,
      onclick: () => {
        if (!isDisabled) track.focus();
      },
    },
    config.label ?? 'Effort',
  );
  const head = h('div.ep-head', {}, labelEl);
  const fill = h('div.ep-fill', { 'aria-hidden': 'true' });
  const stopsLayer = h('div.ep-stops', { 'aria-hidden': 'true' });
  const thumbHalo = h('span.ep-thumb-halo');
  const thumbCore = h('span.ep-thumb-core');
  const thumb = h('div.ep-thumb', { 'aria-hidden': 'true' }, thumbHalo, thumbCore);
  const valueText = h('span.ep-value-text', {}, 'Not set');
  const valueBox = h('div.ep-value', { 'aria-hidden': 'true' }, valueText);
  const track = h('div.ep-track', { id: config.id, role: 'slider', tabindex: '0', 'aria-labelledby': labelId, 'aria-valuemin': '0', 'aria-valuemax': '0', 'aria-valuenow': '0', 'aria-valuetext': 'Not set' }, fill, stopsLayer, thumb);
  const card = h('div.effort-card', { 'data-effort': 'default' }, head, h('div.ep-row', {}, track, valueBox));
  let options: EffortPickerOption[] = [];
  let stopEls: HTMLButtonElement[] = [];
  let activeIndex = 0;
  let isDisabled = false;
  let hasMounted = false;
  let thumbAnim: Animation | undefined;
  let haloAnim: Animation | undefined;
  let valueAnim: Animation | undefined;
  const fractionOf = (index: number, count = options.length) => stopFraction(index, count);
  const animateMotion = (direction: number) => {
    if (prefersReducedMotion()) return;
    if (typeof thumbCore.animate === 'function') {
      thumbAnim?.cancel();
      thumbAnim = thumbCore.animate([{ transform: 'scale(1, 1)' }, { transform: 'scale(1.22, 0.88)', offset: 0.38 }, { transform: 'scale(0.95, 1.04)', offset: 0.78 }, { transform: 'scale(1, 1)' }], { duration: GLIDE_MS, easing: EASE_OUT });
    }
    if (typeof thumbHalo.animate === 'function') {
      haloAnim?.cancel();
      haloAnim = thumbHalo.animate(
        [
          { opacity: 0.72, transform: 'scale(0.85)' },
          { opacity: 0.95, transform: 'scale(1.28)', offset: 0.45 },
          { opacity: 0.35, transform: 'scale(1)' },
        ],
        { duration: GLIDE_MS + 40, easing: EASE_OUT },
      );
    }
    if (direction !== 0 && typeof valueText.animate === 'function') {
      valueAnim?.cancel();
      const shift = direction > 0 ? 7 : -7;
      valueAnim = valueText.animate(
        [
          { opacity: 0.25, transform: `translateY(${shift}px)` },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        { duration: 220, easing: EASE_OUT },
      );
    }
  };
  const syncVisuals = (index: number, fraction: number, { animate = false, direction = 0 }: { animate?: boolean; direction?: number } = {}) => {
    const safeIndex = clamp(index, 0, Math.max(0, options.length - 1));
    const current = index < 0 ? undefined : options[safeIndex];
    if (animate && !track.classList.contains('ep-ready')) track.classList.add('ep-ready');
    void (track.style.setProperty('--ep-p', String(Math.round(fraction * 10_000) / 10_000)), (card.dataset.effort = current?.value ?? 'default'), (card.dataset.unset = String(!current)), (card.dataset.step = String(safeIndex)));
    void ((card.dataset.count = String(options.length)), track.setAttribute('aria-valuemax', String(Math.max(0, options.length - 1))), track.setAttribute('aria-valuenow', String(safeIndex)));
    track.setAttribute('aria-valuetext', current?.label ?? 'Not set');
    if (valueText.textContent !== (current?.label ?? 'Not set')) valueText.textContent = current?.label ?? 'Not set';
    for (let i = 0; i < stopEls.length; i++) {
      const stop = stopEls[i];
      void (stop.classList.toggle('passed', index >= 0 && i < safeIndex), stop.classList.toggle('active', i === index), (stop.disabled = isDisabled));
    }
    if (animate) animateMotion(direction);
  };
  const rebuildStops = () => {
    const count = options.length;
    stopEls = options.map((opt, idx) => {
      const p = fractionOf(idx, count);
      const stop = h('button.ep-stop', { type: 'button', tabindex: -1, 'data-effort': opt.value || 'default', 'data-index': String(idx), title: opt.label, 'aria-hidden': 'true' }, h('span.ep-dot')) as HTMLButtonElement;
      return stop.style.setProperty('--stop-p', String(p)), stop;
    });
    stopsLayer.replaceChildren(...stopEls);
  };
  const commitIndex = (nextIndex: number, { animate = true, forceEmit = false }: { animate?: boolean; forceEmit?: boolean } = {}) => {
    const clamped = clamp(nextIndex, 0, Math.max(0, options.length - 1));
    const prevIndex = activeIndex;
    const prevValue = options[prevIndex]?.value ?? '';
    activeIndex = clamped;
    const nextValue = options[clamped]?.value ?? '';
    const direction = clamped - prevIndex;
    syncVisuals(clamped, fractionOf(clamped), { animate: animate && direction !== 0, direction });
    if (forceEmit || nextValue !== prevValue) card.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const pointerFraction = (clientX: number): number => {
    const rect = track.getBoundingClientRect();
    return pointerStepFraction(clientX, rect.left, rect.width, rect.height);
  };
  const indexFromFraction = (f: number) => nearestStopIndex(f, options.length);
  let activePointerId: number | null = null;
  let startX = 0;
  let dragging = false;
  let dragStartValue: AgentEffort | '' = '';
  let pressedStopIndex: number | undefined;
  let handledPointerStop = false;
  const stopIndexFromTarget = (target: EventTarget | null): number | undefined => {
    if (!(target instanceof Element)) return undefined;
    const stop = target.closest<HTMLElement>('.ep-stop');
    if (!stop || !stopsLayer.contains(stop)) return undefined;
    const idx = Number(stop.dataset.index);
    return Number.isInteger(idx) ? idx : undefined;
  };
  track.addEventListener('pointerdown', (e: PointerEvent) => {
    if (isDisabled || options.length === 0 || e.button !== 0) return;
    void ((activePointerId = e.pointerId), (startX = e.clientX), (dragging = false), (dragStartValue = options[activeIndex]?.value ?? ''), (pressedStopIndex = stopIndexFromTarget(e.target)));
    if (typeof track.setPointerCapture === 'function') {
      try {
        track.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer events in tests may not have an active pointer id
      }
    }
    track.focus({ preventScroll: true });
  });
  track.addEventListener('pointermove', (e: PointerEvent) => {
    if (activePointerId !== e.pointerId || isDisabled || options.length <= 1) return;
    if (!dragging && Math.abs(e.clientX - startX) >= DRAG_THRESHOLD_PX) void ((dragging = true), (track.dataset.dragging = 'true'));
    if (!dragging) return;
    const f = pointerFraction(e.clientX);
    const hovered = indexFromFraction(f);
    const prev = activeIndex;
    void ((activeIndex = hovered), syncVisuals(hovered, f, { animate: false }));
    if (hovered !== prev) void (animateMotion(hovered - prev), card.dispatchEvent(new Event('input', { bubbles: true })));
  });
  const finishPointer = (e: PointerEvent, cancel = false) => {
    if (activePointerId !== e.pointerId) return;
    activePointerId = null;
    const downStop = pressedStopIndex;
    pressedStopIndex = undefined;
    if (typeof track.hasPointerCapture === 'function' && track.hasPointerCapture(e.pointerId)) track.releasePointerCapture(e.pointerId);
    if (cancel) {
      void (delete track.dataset.dragging, syncVisuals(activeIndex, fractionOf(activeIndex), { animate: false }));
      return;
    }
    const targetIdx = dragging ? indexFromFraction(pointerFraction(e.clientX)) : (downStop ?? indexFromFraction(pointerFraction(e.clientX)));
    if (dragging) {
      void ((dragging = false), delete track.dataset.dragging, void track.offsetWidth, track.classList.add('ep-ready'));
      const prevValue = dragStartValue;
      activeIndex = targetIdx;
      const nextValue = options[targetIdx]?.value ?? '';
      syncVisuals(targetIdx, fractionOf(targetIdx), { animate: true, direction: 0 });
      if (nextValue !== prevValue) card.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    void ((handledPointerStop = true), queueMicrotask(() => void (handledPointerStop = false)), commitIndex(targetIdx, { animate: true, forceEmit: true }));
  };
  void (track.addEventListener('pointerup', (e: PointerEvent) => finishPointer(e, false)), track.addEventListener('pointercancel', (e: PointerEvent) => finishPointer(e, true)));
  stopsLayer.addEventListener('click', (e: MouseEvent) => {
    if (handledPointerStop || isDisabled || options.length === 0) return;
    const idx = stopIndexFromTarget(e.target);
    if (idx !== undefined) commitIndex(idx, { animate: true, forceEmit: true });
  });
  track.addEventListener('keydown', (e: KeyboardEvent) => {
    if (isDisabled || options.length === 0) return;
    let next: number | undefined;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = activeIndex + 1;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = activeIndex - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = options.length - 1;
    if (next === undefined) return;
    void (e.preventDefault(), commitIndex(next, { animate: true }));
  });
  return {
    element: card,
    value: () => options[activeIndex]?.value,
    disabled: () => isDisabled,
    focus: () => {
      if (!isDisabled) track.focus();
    },
    set: (nextOptions, value, disabled = false, animate = hasMounted) => {
      const prevIndex = activeIndex;
      const prevCount = options.length;
      const prevFraction = fractionOf(prevIndex, prevCount);
      void ((options = [...nextOptions]), (isDisabled = disabled || (options.length === 1 && value !== undefined)), card.classList.toggle('disabled', isDisabled));
      void (track.setAttribute('aria-disabled', isDisabled ? 'true' : 'false'), (track.tabIndex = isDisabled ? -1 : 0));
      const sameStops = stopEls.length === options.length && stopEls.every((el, i) => el.dataset.effort === (options[i].value || 'default'));
      if (!sameStops) rebuildStops();
      const nextIndex = options.findIndex((o) => o.value === value);
      activeIndex = nextIndex;
      const nextFraction = fractionOf(nextIndex);
      const shouldAnimate = animate && hasMounted && !isDisabled && Math.abs(nextFraction - prevFraction) > 1e-4;
      syncVisuals(nextIndex, nextFraction, { animate: shouldAnimate, direction: nextIndex - prevIndex });
      if (!hasMounted) {
        hasMounted = true;
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => track.classList.add('ep-ready'));
        else track.classList.add('ep-ready');
      }
    },
  };
}
