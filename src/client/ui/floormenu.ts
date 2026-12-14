import { floorPalette } from '../../shared/floors';
import { ROOF, ROOF_NAME } from '../../shared/rooftop';
import type { FloorInfo, ServerMsg } from '../../shared/protocol';
import type { Net } from '../net';
import { store } from '../state';
import { h } from './dom';
import { floorDragHandle, floorReorder } from './floor-reorder';
export type FloorMenuOptions = { net: Net; go(floorId: string): void; elevator(): void; roof(): void };
let current: { el: HTMLElement; close(): void } | null = null;
const branchWaiters = new Set<(msg: Extract<ServerMsg, { t: 'floor.branches' }>) => void>();
let branchRequest = 0;
export function routeFloorMenuMessage(msg: ServerMsg) {
  if (msg.t === 'floor.branches') for (const fn of branchWaiters) fn(msg);
}
export function floorNo(text: string, color: string): HTMLElement {
  const el = h('span.list-icon.floor-no', { 'aria-hidden': 'true' }, text);
  return el.style.setProperty('--floor-trim', color), el;
}
export function floorStats(f: FloorInfo): HTMLElement {
  const stat = (cls: string, title: string, icon: string, n: number, label: string) =>
    h('span.floor-stat', { class: cls, title: `${title}: ${n}` }, h('span.floor-stat-icon', { 'aria-hidden': 'true' }, icon), h('b', {}, String(n)), h('span.floor-stat-label', {}, label));
  return h(
    'span.floor-stats',
    {},
    f.waiting ? stat('waiting', 'Workers waiting on someone', '🙋', f.waiting, 'waiting') : null,
    f.busy ? stat('', 'Working', '👷', f.busy, 'working') : null,
    stat('', 'Workers at desks', '💻', f.workers, 'at desks'),
  );
}
export function toggleFloorMenu(anchor: HTMLElement, opts: FloorMenuOptions): void {
  if (current) {
    current.close();
    return;
  }
  const el = h('div.floor-menu.panel', { role: 'menu', 'aria-label': 'Floors' });
  const floor = store.currentFloor();
  const branchSection = h('section.floor-branch-section.stack.tight');
  const directory = h('div.stack.tight');
  el.append(branchSection, directory);
  const branchSelect = h('select.select', { 'aria-label': 'Floor branch', disabled: true }) as HTMLSelectElement;
  const branchError = h('p.field-error', { role: 'alert' });
  const branchNote = h('p.field-hint', {}, 'New workers start here. Existing worktrees stay on their branches.');
  let pending = true;
  let selected: string | null = null;
  let request = String(++branchRequest);
  branchSelect.addEventListener('change', () => {
    const branch = branchSelect.value || null;
    if (!floor || branch === selected) return;
    if (pending) {
      branchSelect.value = selected ?? '';
      return;
    }
    void ((pending = true), (branchSelect.disabled = true), (branchError.textContent = ''), (request = String(++branchRequest)));
    if (!opts.net.send({ t: 'floor.branch', floor: floor.id, request, branch }))
      void ((pending = false), (branchSelect.value = selected ?? ''), (branchSelect.disabled = false), (branchError.textContent = 'Disconnected. Reconnect and try again.'));
  });
  const onBranches = (msg: Extract<ServerMsg, { t: 'floor.branches' }>) => {
    if (msg.floor !== floor?.id || msg.request !== request) return;
    void ((pending = false), (selected = msg.selectedBranch ?? null));
    branchSelect.replaceChildren(
      h('option', { value: '' }, `Repository default${msg.defaultBranch ? ` (${msg.defaultBranch})` : ''}`),
      ...msg.branches.map((branch) => h('option', { value: branch }, branch)),
      ...(selected && !msg.branches.includes(selected) ? [h('option', { value: selected }, `${selected} (unavailable)`)] : []),
    );
    void ((branchSelect.value = selected ?? ''), (branchSelect.title = selected ?? msg.defaultBranch ?? ''), (branchSelect.disabled = !msg.branches.length && !selected), (branchError.textContent = msg.error ?? ''));
  };
  if (floor?.branch) {
    void (branchSection.append(h('label.eyebrow', {}, 'Floor branch'), branchSelect, branchNote, branchError), branchWaiters.add(onBranches));
    if (!opts.net.send({ t: 'floor.branches', floor: floor.id, request })) branchError.textContent = 'Disconnected. Reopen this menu after reconnecting.';
  }
  const item = (f: FloorInfo, i: number, here: number) => {
    const isHere = f.id === store.floor;
    const p = floorPalette(f.palette);
    const n = Math.abs(i - here);
    const where = isHere || here < 0 ? '' : `${i > here ? '⬆' : '⬇'} ${n} floor${n === 1 ? '' : 's'} ${i > here ? 'up' : 'down'}`;
    const btn = h(
      'button.list-row.floor-item',
      { type: 'button', role: 'menuitem', class: isHere ? 'here on' : '', disabled: isHere, title: isHere ? "You're on this floor" : `Go to ${f.name}, right where you're standing` },
      floorNo(String(i + 1), p.trim),
      h('span.list-main', {}, h('span.list-title', { title: f.name }, f.name), h('span.list-meta', { title: f.repo ?? f.dir }, where || (f.repo ?? f.dir))),
      h('span.list-end', {}, i < 10 ? h('span.key', {}, `⌘${(i + 1) % 10}`) : null, isHere ? h('span.pill.floor-here', {}, 'Here') : floorStats(f)),
    );
    return (
      btn.addEventListener('click', () => {
        if (isHere) return;
        void (close(), opts.go(f.id));
      }),
      h('div.floor-menu-row', { 'data-floor-id': f.id }, floorDragHandle(f.name), btn)
    );
  };
  const render = () => {
    const floors = store.floors;
    const here = floors.findIndex((f) => f.id === store.floor);
    const add = h(
      'button.list-row.floor-item.add',
      { type: 'button', role: 'menuitem', title: 'The elevator: add another project as a floor' },
      h('span.list-icon.floor-no', { 'aria-hidden': 'true' }, '＋'),
      h('span.list-main', {}, h('span.list-title', {}, 'Add a project'), h('span.list-meta', {}, 'Opens the elevator')),
    );
    add.addEventListener('click', () => void (close(), opts.elevator()));
    const items = floors.map((f, i) => item(f, i, here)).reverse();
    const onRoof = store.floor === ROOF;
    const roof = h(
      'button.list-row.floor-item',
      { type: 'button', role: 'menuitem', class: onRoof ? 'here on' : '', disabled: onRoof, title: onRoof ? "You're up on the roof" : 'Take the elevator up to the roof' },
      h('span.list-icon.floor-no.roof', { 'aria-hidden': 'true' }, '🏙️'),
      h('span.list-main', {}, h('span.list-title', {}, ROOF_NAME), h('span.list-meta', {}, 'The city all around')),
      h('span.list-end', {}, onRoof ? h('span.pill.floor-here', {}, 'Here') : null),
    );
    roof.addEventListener('click', () => {
      if (onRoof) return;
      void (close(), opts.roof());
    });
    directory.replaceChildren(
      h('div.floor-menu-head.eyebrow', {}, h('span.no', {}, String(floors.length)), `floor${floors.length === 1 ? '' : 's'}`),
      h('p.field-hint.floor-order-hint', {}, 'Drag the handles to change floor numbers and shortcuts.'),
      h('div.list.floor-menu-list', {}, ...(floors.length ? [roof] : []), ...items),
      h('div.floor-menu-foot', {}, add),
    );
  };
  const place = () => {
    const r = anchor.getBoundingClientRect();
    void ((el.style.left = `${r.left}px`), (el.style.top = `${r.bottom + 8}px`));
  };
  const onDown = (e: PointerEvent) => {
    const t = e.target as Node;
    if (!el.contains(t) && !anchor.contains(t)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  const offs = [
    store.on('floors', () => {
      render();
      if (floor && !pending && selected !== (store.currentFloor()?.selectedBranch ?? null)) void ((request = String(++branchRequest)), (pending = opts.net.send({ t: 'floor.branches', floor: floor.id, request })));
    }),
    store.on('floor', () => close()),
  ];
  const close = () => {
    if (current?.el !== el) return;
    void ((current = null), disposeReorder(), el.remove(), anchor.classList.remove('open'), window.removeEventListener('pointerdown', onDown, true), window.removeEventListener('keydown', onKey, true));
    window.removeEventListener('resize', place);
    for (const off of offs) off();
    branchWaiters.delete(onBranches);
  };
  void (render(), document.body.append(el));
  const disposeReorder = floorReorder(directory, opts.net, true);
  void (place(), anchor.classList.add('open'), window.addEventListener('pointerdown', onDown, true), window.addEventListener('keydown', onKey, true), window.addEventListener('resize', place), (current = { el, close }));
}
