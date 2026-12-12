import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import { colorDot } from '../ui/kit';

export const PRESENT_NOTICE_MS = 12_000;

export interface PresentNoticeAction {
  by: { name: string; color: string };
  title: string;
  verb: 'shared' | 'opened';
  onOpen(): void;
  onBack?(): void;
  onDismiss?(): void;
}

/**
 * Single-slot dashboard action notice for presented Whiteboard cards.
 * Counts only visible page time (12 s) and never takes keyboard focus.
 */
export function createPresentNotice() {
  const el = h('div.dash-present-notice', { role: 'status', 'aria-live': 'polite', hidden: true });
  let remainingMs = 0;
  let startedAt = 0;
  let timer = 0;
  let active = false;

  function stopTimer() {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
  }

  function armTimer() {
    stopTimer();
    if (!active || document.hidden || remainingMs <= 0) return;
    startedAt = performance.now();
    timer = window.setTimeout(() => {
      timer = 0;
      clear();
    }, remainingMs);
  }

  function clear() {
    stopTimer();
    active = false;
    remainingMs = 0;
    el.hidden = true;
    el.replaceChildren();
  }

  function show(opts: PresentNoticeAction) {
    stopTimer();
    active = true;
    remainingMs = PRESENT_NOTICE_MS;
    const text = h('span.dash-present-notice-text', { title: `${opts.by.name} ${opts.verb} “${opts.title}”` }, h('b', {}, opts.by.name), ` ${opts.verb} “`, h('span.dash-present-notice-card', {}, opts.title), '”');
    const actions = h('div.dash-present-notice-actions');
    if (opts.onBack) {
      const back = opts.onBack;
      actions.append(
        h(
          'button.btn.sm.ghost',
          {
            type: 'button',
            onmousedown: (e: Event) => e.preventDefault(),
            onclick: (e: Event) => {
              e.stopPropagation();
              clear();
              back();
            },
          },
          'Back',
        ),
      );
    }
    actions.append(
      h(
        'button.btn.sm',
        {
          type: 'button',
          onclick: (e: Event) => {
            e.stopPropagation();
            clear();
            opts.onOpen();
          },
        },
        'Open',
      ),
      h(
        'button.btn.icon.sm.ghost.dash-present-notice-close',
        {
          type: 'button',
          'aria-label': 'Dismiss notice',
          title: 'Dismiss',
          onmousedown: (e: Event) => e.preventDefault(),
          onclick: (e: Event) => {
            e.stopPropagation();
            clear();
            opts.onDismiss?.();
          },
        },
        icon('x', 12),
      ),
    );
    el.replaceChildren(colorDot(opts.by.color), text, actions);
    el.hidden = false;
    armTimer();
  }

  function visibilityChanged() {
    if (!active) return;
    if (document.hidden) {
      if (timer) {
        remainingMs = Math.max(0, remainingMs - (performance.now() - startedAt));
        stopTimer();
      }
    } else if (remainingMs <= 0) {
      clear();
    } else {
      armTimer();
    }
  }

  return { el, show, clear, visibilityChanged };
}
