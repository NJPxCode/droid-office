import { pipelinePolicy } from '../../shared/pipelines';
import { store, words } from '../state';
import { closeAllModals, h, modalOpen, onModalChange, toast } from '../ui/dom';
import { icon } from '../ui/icons';
import { forgeLogo, jiraLogo } from '../ui/svg/forge';
import type { OfficeBoard } from './boards';
import type { DashboardConnection } from './connection';

export function boardShortcuts(connection: DashboardConnection, show: (kind: OfficeBoard) => Promise<void>) {
  let opener: HTMLButtonElement | undefined;
  let loading = false;
  const shortcut = (kind: OfficeBoard, mark?: Node) => {
    const button = h('button.btn.icon.sm.ghost.dash-top-btn', { type: 'button', 'aria-haspopup': 'dialog' }, mark);
    button.addEventListener('click', async () => {
      if (loading || modalOpen() || !connection.abilities.owner || !connection.live()) return;
      loading = true;
      opener = button;
      try {
        await show(kind);
      } catch {
        toast('Could not open the board. Try again.', 'warn');
      } finally {
        loading = false;
        if (!modalOpen()) opener = undefined;
      }
    });
    return button;
  };
  const ci = shortcut('ci', h('span.dash-factory-mark', { 'aria-hidden': 'true' }));
  const issues = shortcut('issues');
  const pulls = shortcut('pulls', icon('pr', 15));
  const pipelines = shortcut('pipelines', icon('bolt', 15));
  const jira = shortcut('jira', jiraLogo());
  const buttons = [ci, issues, pulls, pipelines, jira];
  const el = h('div.dash-boards', { role: 'group', 'aria-label': 'Office boards', hidden: true }, ...buttons);
  const returnFocus = new WeakMap<HTMLElement, HTMLElement>();
  onModalChange((open) => {
    if (!opener) return;
    document.getElementById('dashboard')!.inert = open;
    if (!open) {
      opener.focus({ preventScroll: true });
      opener = undefined;
      return;
    }
    const active = document.activeElement;
    for (const layer of document.querySelectorAll<HTMLElement>('#modal-root > .backdrop')) {
      if (layer.nextElementSibling && active instanceof HTMLElement && layer.contains(active)) returnFocus.set(layer, active);
      layer.inert = !!layer.nextElementSibling;
      if (layer.inert) continue;
      const dialog = layer.querySelector<HTMLElement>(':scope > .modal');
      if (!dialog || dialog.contains(active)) continue;
      dialog.tabIndex = -1;
      const previous = returnFocus.get(layer);
      previous?.focus({ preventScroll: true });
      if (!dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });
    }
  });
  connection.net.onStatus((up) => {
    if (!up && opener) closeAllModals();
  });
  function update() {
    const floor = store.currentFloor();
    el.hidden = !connection.status.authorized || !connection.abilities.owner || !floor || !!floor.plain;
    if (el.hidden) return;
    const { site, pull } = words();
    if (issues.dataset.site !== site) {
      issues.dataset.site = site;
      issues.replaceChildren(forgeLogo(site === 'GitLab'));
    }
    jira.hidden = !store.jiraBoard;
    const disabled = !connection.live();
    for (const button of buttons) button.disabled = disabled;
    label(ci, 'Factory CI automations');
    label(issues, `${site} issues`);
    label(pulls, `${site} ${pull}s`);
    label(pipelines, pipelinePolicy(store.project?.forge).copy.windowTitle);
    if (store.jiraBoard) label(jira, `Jira · ${store.jiraBoard.epic}`);
  }
  return { el, update };
}
function label(button: HTMLButtonElement, name: string) {
  if (button.title === name) return;
  button.title = name;
  button.setAttribute('aria-label', name);
}
