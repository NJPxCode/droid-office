import { h } from '../dom';
import { floorPickerSummary, type FloorPickerOption } from '../guest-links-model';
export type FloorMultiSelect = {
  el: HTMLElement;
  trigger: HTMLButtonElement;
  setOptions(options: FloorPickerOption[], nextSelected?: readonly string[]): void;
  selected(): string[];
  setDisabled(disabled: boolean): void;
  close(): void;
  dispose(): void;
};
export function createFloorMultiSelect(opts: { ariaLabel: string; onChange: (ids: string[]) => void }): FloorMultiSelect {
  const triggerText = h('span.share-floor-trigger-text');
  const trigger = h('button.select.share-floor-trigger', { type: 'button', 'aria-label': opts.ariaLabel, 'aria-haspopup': 'true', 'aria-expanded': 'false' }, triggerText) as HTMLButtonElement;
  const menuCount = h('span.share-floor-menu-count');
  const selectAllBtn = h('button.btn.ghost.sm.share-floor-all', { type: 'button' }, 'Select all') as HTMLButtonElement;
  const menuHead = h('div.share-floor-menu-head', {}, menuCount, selectAllBtn);
  const menuList = h('div.share-floor-menu-list');
  const menu = h('div.share-floor-menu.hidden', { role: 'group', 'aria-label': opts.ariaLabel }, menuHead, menuList);
  const el = h('div.share-floor-picker', {}, trigger, menu);
  let options: FloorPickerOption[] = [];
  let chosen = new Set<string>();
  let open = false;
  let disabled = false;
  const orderedSelected = () => options.filter((o) => chosen.has(o.id)).map((o) => o.id);
  const paintTrigger = () => {
    const ids = orderedSelected();
    const summary = floorPickerSummary(ids, options);
    void ((triggerText.textContent = summary.text), (trigger.title = summary.title), trigger.classList.toggle('empty', summary.empty), (trigger.disabled = disabled || !options.length));
    if (trigger.disabled && open) close();
    const openOpts = options.filter((o) => !o.closed);
    const allOpenPicked = openOpts.length > 0 && openOpts.every((o) => chosen.has(o.id));
    void ((menuCount.textContent = `${ids.length} of ${options.length} selected`), (selectAllBtn.textContent = allOpenPicked ? 'Clear' : 'Select all'), menuHead.classList.toggle('hidden', options.length < 2));
  };
  const paintOptions = () => {
    menuList.replaceChildren(
      ...options.map((o) => {
        const input = h('input', { type: 'checkbox', value: o.id }) as HTMLInputElement;
        void ((input.checked = chosen.has(o.id)),
        input.addEventListener('change', () => {
          if (input.checked) chosen.add(o.id);
          else chosen.delete(o.id);
          void (paintTrigger(), opts.onChange(orderedSelected()));
        }));
        return h(
          'label.share-floor-opt',
          { class: o.closed ? 'closed' : '', title: o.closed ? `${o.name} (closed)` : o.name },
          input,
          h('span.share-floor-opt-name', {}, o.name),
          o.closed ? h('span.share-floor-opt-badge', {}, 'closed') : null,
        );
      }),
    );
    paintTrigger();
  };
  selectAllBtn.addEventListener('click', () => {
    const openOpts = options.filter((o) => !o.closed);
    const allOpenPicked = openOpts.length > 0 && openOpts.every((o) => chosen.has(o.id));
    if (allOpenPicked) chosen.clear();
    else for (const o of openOpts) chosen.add(o.id);
    void (paintOptions(), opts.onChange(orderedSelected()));
  });
  const onOutside = (e: Event) => {
    if (!open) return;
    if (!el.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (!open || e.key !== 'Escape') return;
    void (e.preventDefault(), e.stopPropagation(), close(), trigger.focus());
  };
  const setOpen = (next: boolean) => {
    if (open === next) return;
    void ((open = next), menu.classList.toggle('hidden', !open), trigger.setAttribute('aria-expanded', String(open)), el.classList.toggle('open', open));
    if (open) void (document.addEventListener('pointerdown', onOutside, true), document.addEventListener('keydown', onKey, true), menu.scrollIntoView({ block: 'nearest' }));
    else void (document.removeEventListener('pointerdown', onOutside, true), document.removeEventListener('keydown', onKey, true));
  };
  const close = () => setOpen(false);
  trigger.addEventListener('click', () => {
    if (!trigger.disabled) setOpen(!open);
  });
  return {
    el,
    trigger,
    setOptions(nextOptions, nextSelected) {
      options = nextOptions;
      if (nextSelected !== undefined) chosen = new Set(nextSelected);
      else {
        const valid = new Set(options.map((o) => o.id));
        chosen = new Set([...chosen].filter((id) => valid.has(id)));
      }
      paintOptions();
    },
    selected: orderedSelected,
    setDisabled(next) {
      void ((disabled = next), paintTrigger());
    },
    close,
    dispose() {
      close();
    },
  };
}
