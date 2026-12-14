import { h } from './dom';
import { type ThreadToolGlyph as ToolGlyph, toolGlyph } from './svg/dom';
const OPEN_MS = 280;
const CLOSE_MS = 200;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const AUTO_CLOSE_EASE = 'cubic-bezier(0.45, 0, 0.55, 1)';
const SEEN_LIMIT = 2000;
const seen = new Map<string, boolean>();
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
function remember(key: string, open: boolean): void {
  void (seen.delete(key), seen.set(key, open));
  if (seen.size > SEEN_LIMIT) seen.delete(seen.keys().next().value as string);
}
export function revealContent(content: HTMLElement, open: boolean, auto = false, onDone?: () => void): void {
  const running = (content as HTMLElement & { _reveal?: Animation })._reveal;
  void (running?.cancel(), (content.style.overflow = ''), content.classList.remove('is-revealing', 'is-concealing'));
  if (reducedMotion() || typeof content.animate !== 'function') {
    void ((content.hidden = !open), onDone?.());
    return;
  }
  content.hidden = false;
  const height = content.scrollHeight;
  const frames = open ? [{ height: '0px' }, { height: `${height}px` }] : [{ height: `${content.offsetHeight}px` }, { height: '0px' }];
  content.style.overflow = 'hidden';
  const animation = content.animate(frames, { duration: open ? OPEN_MS : CLOSE_MS, easing: auto && !open ? AUTO_CLOSE_EASE : EASE, fill: 'both' });
  void (((content as HTMLElement & { _reveal?: Animation })._reveal = animation), content.classList.toggle('is-revealing', open), content.classList.toggle('is-concealing', !open));
  animation.onfinish = () => {
    void (animation.cancel(), (content.style.overflow = ''), content.classList.remove('is-revealing', 'is-concealing'));
    if (!open) content.hidden = true;
    onDone?.();
  };
}
export type DisclosureState = { id: string; open: boolean; toggles: Map<string, boolean>; scope: string; onLayoutChange?: () => void };
function wireDisclosure(root: HTMLElement, trigger: HTMLButtonElement, content: HTMLElement, state: DisclosureState, label: () => string): boolean {
  const key = `${state.scope}:${state.id}`;
  const chosen = state.toggles.get(state.id);
  const open = chosen ?? state.open;
  const wasOpen = seen.get(key);
  const set = (next: boolean) => void (root.classList.toggle('is-open', next), trigger.setAttribute('aria-expanded', String(next)), trigger.setAttribute('aria-label', `${next ? 'Collapse' : 'Expand'} ${label()}`), remember(key, next));
  void (set(open), (content.hidden = !open));
  if (!open && wasOpen && chosen === undefined) {
    void ((content.hidden = false), root.classList.add('is-open'));
    requestAnimationFrame(() => {
      if (!root.isConnected) return void (content.hidden = true);
      void (root.classList.remove('is-open'), revealContent(content, false, true, state.onLayoutChange));
    });
  }
  trigger.addEventListener('click', (event) => {
    if ((event.target as Element | null)?.closest('[data-row-action]')) return;
    const next = !root.classList.contains('is-open');
    void (state.toggles.set(state.id, next), set(next), root.classList.toggle('is-staggered', next), revealContent(content, next, false, state.onLayoutChange));
  });
  return open;
}
export type SummaryGroupOptions = DisclosureState & { action: string; details: string; live: boolean; lead?: Node | null; headerEnd?: Node | null; rows: Node[]; capped?: boolean; testId?: string };
export function summaryGroup(opts: SummaryGroupOptions): HTMLElement {
  const label = `${opts.action}${opts.details ? ` ${opts.details}` : ''}`;
  const trigger = h(
    'button.wt-sg-trigger',
    { type: 'button', 'data-transcript-row': 'true' },
    opts.lead ? h('span.wt-sg-lead', {}, opts.lead) : null,
    h('span.wt-sg-label', { title: label }, h('span.wt-sg-action', {}, opts.action), opts.details ? ' ' : null, opts.details ? h('span.wt-sg-details', {}, opts.details) : null),
    h('span.wt-caret', { 'aria-hidden': 'true' }, toolGlyph('chevronDown', 12)),
    opts.headerEnd ? h('span.wt-sg-end', {}, opts.headerEnd) : null,
  );
  const rows = h('div.wt-sg-rows', {}, ...opts.rows.map((row, index) => h(`div.wt-sg-row.is-i${Math.min(index, 4)}` as `div.${string}`, {}, row)));
  const content = h('div.wt-sg-content', {}, h('div.wt-sg-scroll', {}, rows));
  const cls = [opts.live ? 'is-live' : '', opts.capped === false ? 'is-uncapped' : ''].filter(Boolean).join(' ');
  const root = h('div.wt-sg', { 'data-disclosure': opts.id, class: cls, ...(opts.testId ? { 'data-testid': opts.testId } : {}) }, trigger, content);
  const open = wireDisclosure(root, trigger, content, opts, () => label);
  void (root.classList.toggle('is-staggered', opts.live && open), trigger.addEventListener('click', () => root.classList.remove('is-staggered')));
  const scroll = content.firstElementChild as HTMLElement;
  if (opts.live)
    requestAnimationFrame(() => {
      if (scroll.isConnected && scroll.dataset.touched !== 'true') scroll.scrollTop = scroll.scrollHeight;
    });
  const touched = () => (scroll.dataset.touched = 'true');
  for (const event of ['wheel', 'pointerdown', 'touchstart', 'keydown']) scroll.addEventListener(event, touched, { passive: true });
  const fade = () => {
    const over = scroll.scrollHeight > scroll.clientHeight + 1;
    scroll.parentElement?.toggleAttribute('data-top-fade', over && scroll.scrollTop > 0);
    scroll.parentElement?.toggleAttribute('data-bottom-fade', over && scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1);
  };
  scroll.addEventListener('scroll', fade, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(fade).observe(rows);
  return root;
}
export type ToolRowState = 'complete' | 'working' | 'failed' | 'interrupted' | 'pending';
export type ToolRowOptions = DisclosureState & {
  icon?: ToolGlyph;
  verb: string;
  subject?: string;
  chip?: boolean;
  chipEnd?: Node | null;
  subjectTitle?: string;
  state: ToolRowState;
  failedLabel?: string;
  hideFailedWhenOpen?: boolean;
  headerEnd?: Node | null;
  headerAlways?: Node | null;
  status?: string;
  inlineSubtitle?: Node | null;
  dense?: boolean;
  body?: () => Node;
  onActivate?: () => void;
  testId?: string;
};
export function toolRow(opts: ToolRowOptions): HTMLElement {
  const label = [opts.verb, opts.subject].filter(Boolean).join(' ');
  const subjectEl = opts.subject ? h('span.wt-tr-subject', { title: opts.subjectTitle ?? opts.subject }, opts.subject) : null;
  const titleEl = opts.chip && subjectEl ? h('span.wt-tr-chip', {}, subjectEl, opts.chipEnd ?? null) : subjectEl;
  const interactive = !!opts.body && opts.state !== 'pending';
  const trigger = h(
    'button.wt-tr-trigger',
    { type: 'button', disabled: !interactive && !opts.onActivate, ...(interactive || opts.onActivate ? {} : { tabindex: -1 }) },
    opts.icon ? h('span.wt-tr-icon', {}, toolGlyph(opts.icon, 14)) : null,
    opts.verb ? h('span.wt-tr-verb', {}, opts.verb) : null,
    titleEl,
    opts.inlineSubtitle ?? null,
    interactive ? h('span.wt-caret', { 'aria-hidden': 'true' }, toolGlyph('chevronDown', 12)) : null,
  );
  const stateLabel = opts.status ?? (opts.state === 'failed' ? (opts.failedLabel ?? 'Error') : opts.state === 'interrupted' ? 'interrupted' : opts.state === 'pending' ? 'Pending review' : '');
  const head = h(
    'div.wt-tr-head',
    { class: interactive ? 'is-interactive' : '' },
    trigger,
    opts.headerEnd ? h('span.wt-tr-end.is-open-only', {}, opts.headerEnd) : null,
    opts.headerAlways ? h('span.wt-tr-end', {}, opts.headerAlways) : null,
    stateLabel ? h('span.wt-tr-state', { class: `is-${opts.state}${opts.hideFailedWhenOpen ? ' hides-open' : ''}` }, stateLabel) : null,
  );
  const root = h('div.wt-tr', { class: `is-${opts.state}${opts.dense ? ' is-dense' : ''}`, 'data-disclosure': opts.id, ...(opts.testId ? { 'data-testid': opts.testId } : {}) }, head);
  if (!interactive) {
    if (opts.onActivate) trigger.addEventListener('click', () => opts.onActivate?.());
    return trigger.setAttribute('aria-label', label), root;
  }
  const box = h('div.wt-tr-box');
  const content = h('div.wt-tr-content', {}, box);
  root.append(content);
  let built = false;
  const build = () => {
    if (built) return;
    void ((built = true), box.append(opts.body?.() ?? ''));
  };
  const open = wireDisclosure(root, trigger, content, opts, () => label);
  if (open || !content.hidden) build();
  return trigger.addEventListener('click', build, { capture: true }), root;
}
