import { store, type HudPanel, type Settings, type Topic } from '../state';
import { waitingOnSomeone } from '../notify';
import { $, h, openModal, type Modal } from './dom';
import { PIN_SVG } from './svg/dom';
export type HudAction = {
  id: string;
  icon: string | (() => string | Node);
  label: string | (() => string);
  section: 'Open' | 'Together' | 'Office';
  key?: string;
  count?: () => number;
  on?: () => boolean;
  tone?: () => 'primary' | 'danger' | undefined;
  shown?: () => boolean;
  status?: () => boolean;
  chip?: () => string;
  blocked?: () => string | undefined;
  title?: () => string;
  run: () => void;
};
const PANELS: { id: HudPanel; icon: string; label: string; what: string }[] = [
  { id: 'workers', icon: '🤖', label: 'Workers', what: 'Every desk and what it’s up to' },
  { id: 'floor', icon: '🏢', label: 'Floor details', what: 'Branch, folder, agent' },
];
const PANEL_EL: Record<HudPanel, string> = { workers: 'workers-panel', floor: 'project-meta' };
export type Hud = { refresh(): void; toggleMenu(): void };
export const actionOffered = (a: HudAction): boolean => a.shown?.() ?? true;
export const actionLabel = (a: HudAction): string => (typeof a.label === 'string' ? a.label : a.label());
const actionIcon = (a: HudAction): string | Node => (typeof a.icon === 'function' ? a.icon() : a.icon);
export function mountHud(actions: HudAction[], settings: Settings, save: () => void): Hud {
  const dock = $('dock');
  const labelOf = actionLabel;
  const iconOf = actionIcon;
  const classOf = (a: HudAction, blocked?: string) => [a.on?.() && 'on', a.tone?.(), blocked && 'dim'].filter(Boolean).join(' ');
  const offered = actionOffered;
  const pinned = (a: HudAction) => settings.pins.includes(a.id);
  let menu: Modal | null = null;
  const menuBtn = h(
    'button.btn.dock-btn.dock-menu',
    { type: 'button', 'data-tel': 'menu.open', 'aria-label': 'Menu', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: 'Menu: everything else, and what shows on screen (Tab)' },
    h('span.burger', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
  );
  menuBtn.addEventListener('click', () => toggleMenu());
  function applyPanels() {
    for (const p of PANELS) $(PANEL_EL[p.id]).classList.toggle('hud-off', !settings.hud[p.id]);
  }
  function setPanel(id: HudPanel, on: boolean) {
    void ((settings.hud = { ...settings.hud, [id]: on }), save(), applyPanels(), render());
  }
  function togglePin(a: HudAction) {
    void ((settings.pins = pinned(a) ? settings.pins.filter((p) => p !== a.id) : [...settings.pins, a.id]), save(), render());
  }
  const badge = (n: number | undefined) => (n ? h('span.svc-count', {}, String(n)) : null);
  function dockButton(a: HudAction): HTMLElement {
    const chip = pinned(a) ? '' : a.chip?.();
    const blocked = a.blocked?.();
    return h(
      'button.btn.dock-btn',
      { type: 'button', 'data-tel': `${a.id}.open`, class: classOf(a, blocked), 'aria-label': labelOf(a), title: blocked ?? a.title?.() ?? `${labelOf(a)}${a.key ? ` (${a.key})` : ''}`, onclick: () => a.run() },
      iconOf(a),
      chip ? h('span.lbl', {}, chip) : null,
      badge(a.count?.()),
    );
  }
  function panelChip(id: HudPanel, icon: string, label: string, n: number, title: string): HTMLElement {
    const on = settings.hud[id];
    return h(
      'button.btn.dock-btn.dock-panel',
      { type: 'button', 'aria-pressed': String(on), title: `${title}${on ? ' · click to hide' : ' · click to show'}`, onclick: () => setPanel(id, !settings.hud[id]) },
      icon,
      h('span.lbl', {}, label),
      n ? h('span.n', {}, String(n)) : null,
    );
  }
  function render() {
    const items: HTMLElement[] = actions.filter((a) => offered(a) && (pinned(a) || a.status?.())).map(dockButton);
    const workers = [...store.workers.values()];
    const hired = workers.length;
    const waiting = workers.filter(waitingOnSomeone).length;
    const workersTitle = hired || waiting ? `${hired} worker${hired === 1 ? '' : 's'} on this floor${waiting ? `, ${waiting} waiting on someone` : ''}` : 'No workers on this floor yet';
    items.push(panelChip('workers', '🤖', 'Workers', hired, workersTitle));
    const next = h('div', {}, ...items);
    if (
      next.innerHTML !==
      [...dock.children]
        .filter((c) => c !== menuBtn)
        .map((c) => c.outerHTML)
        .join('')
    )
      dock.replaceChildren(...items, menuBtn);
    else if (!menuBtn.isConnected) dock.append(menuBtn);
  }
  function toggleMenu() {
    if (menu) menu.close();
    else openMenu();
  }
  function openMenu() {
    const row = (a: HudAction) => {
      const blocked = a.blocked?.();
      const item = h(
        'button.menu-item',
        { type: 'button', 'data-tel': `${a.id}.open`, role: 'menuitem', class: classOf(a, blocked), title: blocked ?? a.title?.(), onclick: () => void (menu?.close(), a.run()) },
        h('span.mi-icon', {}, iconOf(a)),
        h('span.mi-label', {}, labelOf(a)),
        badge(a.count?.()),
        a.key ? h('kbd.key.mi-key', {}, a.key) : null,
      );
      const pin = h('button.menu-pin', { type: 'button' });
      pin.innerHTML = PIN_SVG;
      const paintPin = () => void (pin.setAttribute('aria-pressed', String(pinned(a))), pin.setAttribute('aria-label', `Pin ${labelOf(a)} to the top bar`), (pin.title = pinned(a) ? 'Unpin from the top bar' : 'Pin to the top bar'));
      return paintPin(), pin.addEventListener('click', () => void (togglePin(a), paintPin())), h('div.menu-row', {}, item, pin);
    };
    const toggle = (p: (typeof PANELS)[number]) => {
      const item = h('button.menu-item.menu-toggle', { type: 'button', role: 'menuitemcheckbox' }, h('span.mi-icon', {}, p.icon), h('span.mi-label', {}, p.label, h('small', {}, p.what)), h('span.track', { 'aria-hidden': 'true' }));
      const paint = () => item.setAttribute('aria-checked', String(settings.hud[p.id]));
      return paint(), item.addEventListener('click', () => void (setPanel(p.id, !settings.hud[p.id]), paint())), item;
    };
    const section = (no: string, name: string, rows: HTMLElement[]) =>
      rows.length ? h('div.menu-group', { role: 'group', 'aria-label': name }, h('div.menu-sec.eyebrow', { 'aria-hidden': 'true' }, h('span.no', {}, no), name), ...rows) : null;
    const rows = (s: HudAction['section']) => actions.filter((a) => a.section === s && offered(a)).map(row);
    const el = h(
      'div.hud-menu',
      { role: 'menu', 'aria-label': 'Menu' },
      h('div.menu-col', {}, section('01', 'Open', rows('Open')), section('02', 'Together', rows('Together'))),
      h('div.menu-col', {}, section('03', 'Show on screen', PANELS.map(toggle)), section('04', 'Office', rows('Office'))),
      h('div.menu-foot', {}, h('span', {}, 'Pin what you use most to the top bar'), h('span.menu-foot-key', {}, h('span.key', {}, 'Tab'), 'opens and closes')),
    );
    const onKey = (e: KeyboardEvent) => menuKey(el, e);
    menu = openModal(el, { closeButton: false, onClose: () => void ((menu = null), menuBtn.setAttribute('aria-expanded', 'false'), window.removeEventListener('keydown', onKey, true)) });
    void (window.addEventListener('keydown', onKey, true), menu.backdrop.classList.add('menu-backdrop'), menuBtn.setAttribute('aria-expanded', 'true'));
    const r = menuBtn.getBoundingClientRect();
    void ((el.style.top = `${r.bottom + 8}px`), (el.style.right = `${Math.max(8, window.innerWidth - r.right)}px`), (el.style.maxHeight = `${window.innerHeight - r.bottom - 20}px`));
    el.querySelector<HTMLElement>('.menu-item')?.focus();
  }
  function menuKey(el: HTMLElement, e: KeyboardEvent) {
    const items = [...el.querySelectorAll<HTMLElement>('.menu-item')];
    const at = document.activeElement as HTMLElement | null;
    const onPin = !!at?.classList.contains('menu-pin');
    const i = items.indexOf((onPin ? at!.previousElementSibling : at) as HTMLElement);
    let next: Element | null | undefined;
    switch (e.key) {
      case 'ArrowDown':
        next = items[(i + 1) % items.length];
        break;
      case 'ArrowUp':
        next = items[(i < 0 ? items.length : i) - 1] ?? items[items.length - 1];
        break;
      case 'Home':
        next = items[0];
        break;
      case 'End':
        next = items[items.length - 1];
        break;
      case 'ArrowRight':
        next = onPin ? null : at?.nextElementSibling;
        break;
      case 'ArrowLeft':
        next = onPin ? at?.previousElementSibling : null;
        break;
      case 'Tab':
        e.preventDefault();
        e.stopPropagation();
        menu?.close();
        return;
      default:
        return;
    }
    void (e.preventDefault(), e.stopPropagation());
    if (next instanceof HTMLElement) next.focus();
  }
  $('hud').addEventListener(
    'click',
    (e) => {
      const x = (e.target as HTMLElement).closest<HTMLElement>('.panel-x');
      if (!x) return;
      void (e.stopPropagation(), setPanel(x.dataset.hud as HudPanel, false));
    },
    true,
  );
  for (const t of ['workers', 'issues', 'pulls', 'pipelines', 'upgrade', 'floors', 'factory', 'whiteboard', 'setup', 'missionControl'] as Topic[]) store.on(t, render);
  return applyPanels(), render(), { refresh: render, toggleMenu };
}
