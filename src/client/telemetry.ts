import type { TelemetryClientEvent } from '../shared/protocol';
import { extraRefreshes, percentile, type FrameReport } from './frame-stats';
import { store } from './state';

export type TelemetrySources = {
  client?: 'dashboard' | 'quick-call';
  pane?: () => string;
  pacing?: (since: number) => Pick<FrameReport, 'frameTime' | 'missed'>;
};

const CONTROL = '[data-tel],button,input,textarea,select,summary,a,label,[role=button],[role=tab],[role=menuitem],[role=option],[contenteditable]';
const ACTION_MS = 2000;

// Keep script locations in stacks but never URL parameters.
function scrub(value: string, credential: string) {
  return (credential ? value.replaceAll(credential, '[redacted]') : value)
    .replace(/(?:https?|wss?):\/\/[^\s)"'<>]+/gi, (url) => {
      const file = url.split(/[?#]/, 1)[0].match(/\/[\w.-]+\.(?:[cm]?js|ts)(?::\d+){0,2}$/)?.[0];
      return file ?? '[url]';
    })
    .replace(/\/whiteboard\/c\/\S+|[?#][^\s#?]*=[^\s)"'<>]*/gi, '[redacted]')
    .replace(/\b(?:authorization|cookie)['"]?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\r\n,}]+)/gi, '[redacted]')
    .replace(/\b(?:Bearer|Basic)\s+\S+/gi, '[redacted]')
    .replace(/\b(?:[\w-]*(?:token|api[-_]?key|password|secret)|[tdg])['"]?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;}]+)/gi, '[redacted]')
    .replace(/\b(?:[fsr]k-|gh[pousr]_|github_pat_|glpat-|AIza|lin_api_|eyJ)[\w.-]+|(?<![\w-])(?:[\w-]{32}|[\w-]{43}|[a-fA-F\d]{64})(?![\w-])/g, '[redacted]');
}

// The office has an existing paced-frame ring. Only the companion needs its own rAF
// sampler. Estimate its refresh period from the fast end of this minute's frame gaps.
function sampleFrames(pacing: TelemetrySources['pacing'], report: (sample: Pick<FrameReport, 'frameTime' | 'missed'>) => void, signal: AbortSignal) {
  let since = performance.now();
  let frame = 0;
  let last = 0;
  const gaps: number[] = [];
  if (!pacing) {
    const tick = (at: number) => {
      if (last && at > last) gaps.push(at - last);
      last = at;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    document.addEventListener('visibilitychange', () => void (last = 0), { signal });
  }
  const timer = window.setInterval(() => {
    if (pacing) report(pacing(since));
    else {
      gaps.sort((a, b) => a - b);
      const refresh = percentile(gaps, 10);
      const missed = gaps.reduce((n, gap) => n + Number(extraRefreshes(gap, refresh, refresh) > 0), 0);
      report({ frameTime: { p50: percentile(gaps, 50), p95: percentile(gaps, 95), p99: percentile(gaps, 99), max: gaps.at(-1) ?? 0 }, missed });
      gaps.length = 0;
    }
    since = performance.now();
  }, 60_000);
  signal.addEventListener('abort', () => {
    clearInterval(timer);
    if (!pacing) cancelAnimationFrame(frame);
  });
}

export function startTelemetry(sources: TelemetrySources, credential: string, send: (events: TelemetryClientEvent[]) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const capture = { capture: true, signal };
  const route = sources.client === 'quick-call' ? '/quick-call.html' : sources.client ? '/dashboard' : '/';
  const short = (s: string | undefined | null) =>
    scrub(s ?? '', credential)
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 120);
  let pending: TelemetryClientEvent[] = [];
  let timer: number | undefined;
  let action: { aid: string; at: number; form?: WeakRef<Element>; enter: boolean } | undefined;
  const aid = () => (action && performance.now() - action.at < ACTION_MS ? action.aid : undefined);
  function begin(el: Element, enter = false) {
    const form = el.closest('form');
    action = { aid: crypto.getRandomValues(new Uint32Array(3)).join('-'), at: performance.now(), form: form ? new WeakRef(form) : undefined, enter };
  }
  function flush() {
    if (!pending.length) return;
    clearTimeout(timer);
    timer = undefined;
    const batch = pending;
    pending = [];
    send(batch);
  }
  function record(type: TelemetryClientEvent['type'], d: TelemetryClientEvent['d'], worker?: string) {
    pending.push(type === 'perf.sample' ? { type, d } : { type, aid: aid(), worker, d });
    if (pending.length >= 16 || type === 'perf.sample') flush();
    else timer ??= window.setTimeout(flush, 200);
  }

  let view = '';
  let entered = performance.now();
  let modal = '';
  let modalPane = '';
  let pane = '';
  function updateView() {
    pane = modal ? modalPane : (sources.pane?.() ?? '');
    const next = [sources.client ?? 'office', store.floor, modal, pane].filter(Boolean).join('/');
    if (next === view) return;
    const now = performance.now();
    record('ui.view', { route, from: view || null, view: next, dwellMs: view ? Math.round(now - entered) : 0, modal, pane });
    view = next;
    entered = now;
  }
  // Observe only the stack itself and the active tab switch, not mutations in a live
  // thread, terminal, or settings body. Dashboard paints read existing pane state.
  const root = document.getElementById('modal-root');
  const observer = new MutationObserver(readModal);
  function readModal() {
    observer.disconnect();
    if (root) observer.observe(root, { childList: true });
    const top = root?.lastElementChild?.firstElementChild;
    modal = '';
    modalPane = '';
    if (top) {
      modal = short(top.getAttribute('data-tel') || [...top.classList].find((c) => !/^(modal|sm|lg|xl|full)$/.test(c)) || 'dialog');
      if (modal === 'settings') {
        const nav = top.querySelector('.settings-nav');
        if (nav) observer.observe(nav, { subtree: true, attributeFilter: ['aria-selected'] });
        modalPane = nav?.querySelector('[aria-selected=true]')?.id.replace(/^settings-tab-/, '') || 'search';
      } else if (modal === 'term') {
        observer.observe(top, { attributeFilter: ['class'] });
        modalPane = top.classList.contains('thread-open') ? 'thread' : 'terminal';
      }
    }
    updateView();
  }
  const offFloor = store.on('floor', () => queueMicrotask(() => !signal.aborted && updateView()));
  readModal();

  function control(target: EventTarget | null) {
    const node = target instanceof Element ? target : document.body;
    return node.closest(CONTROL) ?? node;
  }
  function id(el: Element) {
    return short(el.getAttribute('data-tel') || el.id || [el.localName, ...[...el.classList].filter((c) => !/^(on|active|hidden|disabled)$/.test(c)).slice(0, 3)].join('.'));
  }
  function click(el: Element, input: 'mouse' | 'touch' | 'key') {
    if (!(input === 'key' && action?.enter && aid() && action.form?.deref() === el.closest('form'))) begin(el);
    // Roster labels, queue titles and disclosure text can contain the conversation.
    const worker = el.closest<HTMLElement>('[data-worker]')?.dataset.worker;
    record('ui.click', { el: id(el), tag: el.localName, role: short(el.getAttribute('role')), route, view, pane, modal, theme: document.body.dataset.theme ?? 'office', input }, worker);
  }
  window.addEventListener(
    'click',
    (event) => {
      const el = control(event.target);
      // A label forwards a second click to its control; file pickers are triggered by an attach button.
      if ((el instanceof HTMLLabelElement && el.control) || el.matches('input[type=file]')) return;
      const pointer = 'pointerType' in event && event.pointerType;
      click(el, pointer === 'touch' ? 'touch' : pointer || event.detail ? 'mouse' : 'key');
    },
    capture,
  );
  window.addEventListener(
    'submit',
    (event) => {
      // Native click → submit and Enter → requestSubmit are each a single action.
      if (aid() && action?.form?.deref() === event.target) return;
      click(control(event.submitter ?? event.target), 'key');
    },
    capture,
  );
  function key(event: KeyboardEvent) {
    if (event.repeat || event.isComposing || event.getModifierState('AltGraph') || /^(Control|Shift|Alt|Meta|Dead|Process|Unidentified)$/.test(event.key)) return;
    const command = event.ctrlKey || event.metaKey || event.altKey;
    const officeKey = !sources.client && !modal && /^(Key[EPRXBCOHFNMQG]|Slash)$/.test(event.code) && (event.target === document.body || event.target instanceof HTMLCanvasElement);
    if (!command && !officeKey && !/^(Enter|Escape|Tab|F\d{1,2})$/.test(event.key)) return;
    const name = /^(Key[A-Z]|Digit\d)$/.test(event.code) ? event.code.replace(/^(Key|Digit)/, '') : event.key.length === 1 ? event.key.toUpperCase() : event.key;
    const combo = [event.ctrlKey && 'Ctrl', event.metaKey && 'Meta', event.altKey && 'Alt', event.shiftKey && 'Shift', name].filter(Boolean).join('+');
    const el = control(event.target);
    begin(el, event.key === 'Enter');
    record('ui.key', { combo, el: id(el), view });
  }
  window.addEventListener('keydown', key, capture);
  function error(value: unknown, fallback: string) {
    const e = value as Partial<Error> | null;
    const name = typeof e?.name === 'string' ? e.name : 'Error';
    const message = typeof e?.message === 'string' ? e.message : typeof value === 'string' ? value : fallback;
    const stack = typeof e?.stack === 'string' ? e.stack : '';
    record('ui.error', { name: scrub(name, credential), message: scrub(message, credential), stack: scrub(stack, credential), view });
  }
  window.addEventListener('error', (e) => error(e.error, e.message), { signal });
  window.addEventListener('unhandledrejection', (e) => error(e.reason, 'Unhandled rejection'), { signal });
  sampleFrames(sources.pacing, ({ frameTime: { p50, p95, p99 }, missed }) => record('perf.sample', { p50, p95, p99, missed }), signal);
  return {
    key,
    updateView,
    beforeSend() {
      const id = aid();
      if (id) flush();
      return id;
    },
    stop() {
      controller.abort();
      observer.disconnect();
      offFloor();
      clearTimeout(timer);
      pending = [];
    },
  };
}
