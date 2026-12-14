import type { FloorInfo, ServerMsg } from '../../shared/protocol';
import { floorPalette } from '../../shared/floors';
import { ROOF, ROOF_NAME } from '../../shared/rooftop';
import type { Net } from '../net';
import { store } from '../state';
import { createAddFloorSection, routeAddFloorMessage } from './add-floor';
import { h, openModal, type Modal } from './dom';
import { floorNo, floorStats } from './floormenu';
import { floorDragHandle, floorRemoveButton, floorReorder } from './floor-reorder';
import { emptyState, windowHeader } from './kit';
export type ElevatorOptions = { net: Net; ride(floorId: string): void };
export const routeElevatorMessage = (msg: ServerMsg) => void routeAddFloorMessage(msg);
let current: Modal | null = null;
export const elevatorPanelOpen = (): boolean => !!current;
export function openElevator(opts: ElevatorOptions): void {
  if (current) return;
  const setup = !store.floor;
  const { net } = opts;
  let showAdd = setup || !store.floors.length;
  let built = false;
  const floorsEl = h('div.list.boxed.floors', { role: 'list', 'aria-label': 'Floors' });
  const addEl = h('section.section.add');
  const addBtn = h('button.btn.primary', { type: 'button' }, 'Add floor');
  const addSection = createAddFloorSection({ net, submitBtn: addBtn, onOpenFloor: (floorId) => void (modal.close(), opts.ride(floorId)) });
  const floorButton = (f: FloorInfo, i: number) => {
    const here = f.id === store.floor;
    const p = floorPalette(f.palette);
    const btn = h(
      'button.floor-btn',
      { type: 'button', class: here ? 'here' : '', disabled: here, title: here ? "You're on this floor" : `Ride to ${f.name}` },
      floorNo(String(i + 1), p.trim),
      h('span.list-main', {}, h('span.list-title', { title: f.name }, f.name), h('span.list-meta', { title: f.repo ?? f.dir }, f.repo ?? f.dir)),
      h('span.list-end', {}, here ? h('span.pill.floor-here', {}, 'You are here') : null, floorStats(f)),
    );
    return (
      btn.addEventListener('click', () => {
        if (here) return;
        void (modal.close(), opts.ride(f.id));
      }),
      btn
    );
  };
  const floorRow = (f: FloorInfo, i: number) => h('div.list-row.floor-row', { role: 'listitem', 'data-floor-id': f.id, class: f.id === store.floor ? 'here on' : '' }, floorDragHandle(f.name), floorButton(f, i), floorRemoveButton(f, net));
  const roofButton = () => {
    const here = store.floor === ROOF;
    const btn = h(
      'button.floor-btn',
      { type: 'button', class: here ? 'here' : '', disabled: here, title: here ? "You're up on the roof" : `Ride up to the ${ROOF_NAME.toLowerCase()}` },
      h('span.list-icon.floor-no.roof', { 'aria-hidden': 'true' }, '🏙️'),
      h('span.list-main', {}, h('span.list-title', {}, ROOF_NAME), h('span.list-meta', {}, 'The city all around')),
      h('span.list-end', {}, here ? h('span.pill.floor-here', {}, 'You are here') : null),
    );
    btn.addEventListener('click', () => {
      if (here) return;
      void (modal.close(), opts.ride(ROOF));
    });
    return h('div.list-row.floor-row', { role: 'listitem', class: here ? 'here on' : '' }, h('span.floor-off-slot'), btn, h('span.floor-off-slot'));
  };
  const renderFloors = () => {
    const floors = store.floors;
    floorsEl.classList.toggle('boxed', floors.length > 0);
    floorsEl.replaceChildren(...(floors.length ? [roofButton()] : []), ...(floors.length ? floors.map(floorRow).reverse() : [emptyState('🛗', 'No floors yet', 'Add a project below to make the first one.')]));
  };
  const renderAdd = (focusInput = false) => {
    if (!showAdd) {
      const open = h('button.btn.add-open', { type: 'button' }, '＋ Add a project');
      void (open.addEventListener('click', () => void ((showAdd = true), renderAdd(true))), addEl.replaceChildren(open), addBtn.classList.add('hidden'));
      return;
    }
    addBtn.classList.remove('hidden');
    if (!built) void ((built = true), addEl.replaceChildren(h('div.eyebrow', {}, h('span.no', {}, '02'), setup && !store.floors.length ? 'Pick your first project' : 'Add a project'), addSection.el), addSection.start(focusInput));
    else {
      addSection.render();
      if (focusInput) setTimeout(() => addSection.input.focus(), 0);
    }
  };
  const sub = setup
    ? store.floors.length
      ? 'Every project is a floor of this building. Pick a floor to ride to, or add another project.'
      : "Every project is a floor of this building, and it doesn't have any yet. Pick one of your git projects, or browse to any folder: it becomes the first floor, and the office works in it right where it is."
    : 'Every project is a floor. Pick one to ride to.';
  const floorsSection = h('section.section', {}, h('div.eyebrow', {}, h('span.no', {}, '01'), 'Floors'), h('p.field-hint', {}, 'Drag the handles to change floor numbers and shortcuts.'), floorsEl);
  const el = h(
    'div.modal.elevator',
    { role: 'dialog', 'aria-label': 'Elevator' },
    windowHeader(setup ? 'Welcome to Droid Office' : 'Elevator', sub),
    h('div.body', {}, h('div.stack.loose', {}, floorsSection, addEl)),
    h('footer', {}, h('span.grow', {}, h('span.key', {}, 'Esc'), setup ? 'look around first' : 'stay here'), addBtn),
  );
  const unsubs = [store.on('floors', () => (renderFloors(), renderAdd())), store.on('floor', renderFloors)];
  const modal = openModal(el, {
    doing: '🛗 at the elevator',
    backdropCloses: !setup,
    onClose: () => {
      void ((current = null), disposeReorder(), addSection.dispose());
      for (const off of unsubs) off();
    },
  });
  const disposeReorder = floorReorder(floorsEl, net, true);
  void ((current = modal), renderFloors(), renderAdd(showAdd));
}
