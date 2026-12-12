import { autoLayout, LAYOUT_LABEL, LAYOUT_ORDER, SLOT_COUNT, visibleSlots, type LayoutMode, type Workspace } from '../dashboard-workspace';
import { onTermFontSize, setTermFontSize, stepTermFont, termFontSize, TERM_FONT_MAX, TERM_FONT_MIN } from '../ui/term-font';
import { layoutGlyph } from '../ui/svg/layout-glyph';
import { autoLayoutKey } from '../dashboard-shortcuts';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import type { WorkerInfo } from '../../shared/protocol';

interface LayoutMenuOptions {
  workspace(): Workspace;
  ordered(): WorkerInfo[];
  keepSlot(id: string): boolean;
  changed(): void;
  changeLayout(mode: LayoutMode): void;
  closeFloorSwitcher(): void;
  nativeCompanion: boolean;
}

export function createLayoutMenu({ workspace, ordered, keepSlot, changed, changeLayout, closeFloorSwitcher, nativeCompanion }: LayoutMenuOptions) {
  const autoButton = h(
    'button.dash-layout.dash-layout-auto',
    {
      type: 'button',
      role: 'radio',
      'aria-label': 'Automatic layout',
      onclick: () => {
        autoLayout(workspace(), ordered(), keepSlot);
        changed();
      },
    },
    'Auto',
  );
  const layoutButtons = LAYOUT_ORDER.map((mode, i) =>
    h(
      'button.dash-layout',
      { type: 'button', role: 'radio', 'aria-label': LAYOUT_LABEL[mode], title: `${LAYOUT_LABEL[mode]} (⌘ ${i + 1})`, onclick: () => changeLayout(mode) },
      layoutGlyph(mode),
      h('span.dash-layout-label', { 'aria-hidden': 'true' }, LAYOUT_LABEL[mode]),
    ),
  );
  const layouts = h('div.dash-layouts', { role: 'radiogroup', 'aria-label': 'Pane layout' }, autoButton, ...layoutButtons);
  const smaller = h('button.btn.sm', { type: 'button', 'aria-label': 'Smaller terminal text', title: 'Smaller terminal text', onclick: () => zoom(-1) }, 'A−');
  const bigger = h('button.btn.sm', { type: 'button', 'aria-label': 'Bigger terminal text', title: 'Bigger terminal text', onclick: () => zoom(1) }, 'A+');
  const zoomSize = h('span.dash-zoom-size');
  const zoomSeg = h('div.seg.dash-zoom', { role: 'group', 'aria-label': 'Terminal text size' }, smaller, zoomSize, bigger);
  // The layouts and the terminal text size are set now and then, so they wait behind one button that names the layout.
  const layoutNow = h('span.dash-layout-now');
  const layoutName = h('span.dash-layout-name');
  const layoutTrigger = h(
    'button.btn.sm.ghost.dash-layout-trigger.dash-top-btn',
    { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'dash-layout-pop', title: 'Pane layout (⌘ 1–9)', onclick: () => showLayouts(!!layoutPop.hidden) },
    layoutNow,
    layoutName,
    h('span.dash-layout-caret', { 'aria-hidden': 'true' }, icon('chevron', 11)),
  );
  const layoutTitle = h('p.dash-layout-pop-title', {}, 'Layout');
  const layoutPop = h('div.dash-layout-pop', { id: 'dash-layout-pop', role: 'dialog', 'aria-label': 'Workspace layout', hidden: true }, layoutTitle, layouts, h('div.dash-layout-pop-row', {}, h('span', {}, 'Terminal text'), zoomSeg));
  const layoutMenu = h('div.dash-layout-menu', {}, layoutTrigger, layoutPop);
  function showLayouts(open: boolean, refocus = false) {
    if (open) closeFloorSwitcher();
    layoutPop.hidden = !open;
    layoutTrigger.setAttribute('aria-expanded', String(open));
    layoutTrigger.classList.toggle('on', open);
    if (open) (layouts.querySelector<HTMLElement>('[aria-checked=true]') ?? autoButton).focus({ preventScroll: true });
    else if (refocus) layoutTrigger.focus({ preventScroll: true });
  }
  layoutMenu.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || layoutPop.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    showLayouts(false, true);
  });
  layoutMenu.addEventListener('focusout', (e) => {
    if (e.relatedTarget instanceof Node && !layoutMenu.contains(e.relatedTarget)) showLayouts(false);
  });
  layouts.addEventListener('click', (e) => {
    if ((e.target as Element).closest('.dash-layout')) showLayouts(false, true);
  });
  function paintZoom() {
    const px = termFontSize();
    smaller.disabled = px <= TERM_FONT_MIN;
    bigger.disabled = px >= TERM_FONT_MAX;
    zoomSeg.title = `Terminal text ${px} px`;
    zoomSize.textContent = `${px} px`;
  }
  function zoom(dir: 1 | -1) {
    setTermFontSize(stepTermFont(termFontSize(), dir));
  }
  onTermFontSize(paintZoom);
  paintZoom();
  function update(ws: Workspace, focusName: string | undefined) {
    const count = SLOT_COUNT[ws.layout];
    const shown = visibleSlots(ws);
    const open = shown.filter(Boolean).length;
    layoutTrigger.title = `Pane layout (⌘ 1–9) · ${open} of ${count} open${focusName && count > 1 ? ` · focused on ${focusName}` : ''}`;
    layoutButtons.forEach((b, i) => {
      b.setAttribute('aria-checked', String(!ws.auto && LAYOUT_ORDER[i] === ws.layout));
    });
    autoButton.setAttribute('aria-checked', String(ws.auto));
    const shownLayout = `${ws.auto ? 'Auto · ' : ''}${LAYOUT_LABEL[ws.layout]}`;
    if (layoutName.textContent !== shownLayout || layoutNow.dataset.mode !== ws.layout) {
      layoutName.textContent = shownLayout;
      layoutTrigger.setAttribute('aria-label', `Layout: ${shownLayout}`);
      layoutNow.dataset.mode = ws.layout;
      layoutNow.replaceChildren(layoutGlyph(ws.layout));
    }
    autoButton.title = `Auto (${autoLayoutKey(nativeCompanion)}): ${LAYOUT_LABEL[ws.layout].toLowerCase()}. Subagents expand the layout only below five main workers.`;
  }
  return {
    el: layoutMenu,
    showLayouts,
    get open() {
      return !layoutPop.hidden;
    },
    closeOutside(target: Node) {
      if (!layoutPop.hidden && !layoutMenu.contains(target)) showLayouts(false);
    },
    hideChoices(hide: boolean) {
      layouts.hidden = layoutTitle.hidden = hide;
    },
    update,
  };
}
