import type { WorkerInfo } from '../../shared/protocol';
import { ROOF } from '../../shared/rooftop';
import { createMissionRoster } from '../dashboard-mission';
import { createWorkerRoster } from '../dashboard-roster';
import { sideStep, workspaceKeyHints } from '../dashboard-shortcuts';
import { createWorkerMenu } from '../dashboard-worker-menu';
import { boardPaneAllowed, paneOf } from '../dashboard-workspace';
import { store } from '../state';
import { copy } from '../ui/clipboard';
import { h, modalOpen, toast } from '../ui/dom';
import { icon } from '../ui/icons';
import { mountCompanionSideCard } from '../ui/companion-theme';
import type { DashboardConnection } from './connection';
import type { DashboardWorkspace } from './workspace';
import { warn, type WorkerAction } from './dialogs';
import { read, remember } from './storage';
type SidebarOptions = {
  connection: DashboardConnection;
  workspace: DashboardWorkspace;
  busy: ReadonlySet<string>;
  nativeCompanion: boolean;
  shellBtn: HTMLButtonElement;
  openHere(id: string, focus?: boolean): void;
  openAcross(id: string, floor: string): void;
  hire(): void;
  sendHome(worker: WorkerInfo): void;
  showOrchestratorSettings(): void;
  call(): void;
  calling(): boolean;
  action: WorkerAction;
  paint(): void;
};
export function createDashboardSidebar({ connection, workspace, busy, nativeCompanion, shellBtn, openHere, openAcross, hire, sendHome, showOrchestratorSettings, call, calling, action, paint }: SidebarOptions) {
  const { status, net, live } = connection;
  const { openBesideHere, openBoardPane } = workspace;
  const sideTitle = h('h2.dash-side-title');
  const sideSub = h('p.dash-side-sub');
  const agentBtn = h('button.btn.accent.dash-hire.dash-hire-primary', { type: 'button', 'data-tel': 'worker.hire.open', title: 'Hire a Droid on this floor (⌘ N)', onclick: () => hire() }, icon('plus', 14), h('span', {}, 'Hire Droid'));
  const boardBtn = h('button.btn.dash-hire.dash-hire-board', { type: 'button', 'data-tel': 'whiteboard.pane', title: 'Open the floor’s Whiteboard in a pane', onclick: () => openBoardPane() }, icon('board', 14), h('span', {}, 'Board'));
  const workerList = h('nav.dash-workers', { 'aria-label': 'Workers' });
  const missionList = h('nav.dash-mission', { 'aria-label': 'Mission Control', hidden: true });
  const missionRoster = createMissionRoster(missionList, { open: (id) => openHere(id, true), split: (id) => openBesideHere(id), member: (m) => openAcross(m.id, m.floor), settings: showOrchestratorSettings, call });
  const workerMenu = createWorkerMenu({
    state(id) {
      const worker = store.workers.get(id);
      return worker ? { worker, floor: status.floor, pane: paneOf(workspace.ws, id), live: live(), busy: busy.has(id), native: nativeCompanion, work: connection.abilities.work } : undefined;
    },
    run(command, { worker: w, floor: intended, pane }) {
      switch (command) {
        case 'open':
          openHere(w.id, true);
          break;
        case 'split':
          openBesideHere(w.id);
          break;
        case 'close':
          workspace.paneControls.close(pane);
          break;
        case 'resume':
          void action({ t: 'worker.resume', workerId: w.id }, w.id, intended).then(warn);
          break;
        case 'interrupt':
          void action({ t: 'worker.interrupt', workerId: w.id }, w.id, intended).then(warn);
          break;
        case 'fork':
          void import('../ui/fork-worker').then(({ openForkWorker }) => openForkWorker(net, w.id));
          break;
        case 'pr':
          if (w.pr) {
            const url = URL.canParse(w.pr.url) ? new URL(w.pr.url) : undefined;
            if (url && (url.protocol === 'https:' || url.protocol === 'http:')) window.open(url.href, '_blank', 'noopener,noreferrer');
            else toast('This pull request link is invalid.', 'warn');
          }
          break;
        case 'copy-name':
        case 'copy-branch':
          void copy(command === 'copy-name' ? w.name : (w.worktree?.branch ?? '')).then((ok) => toast(ok ? 'Copied.' : 'Could not copy.', ok ? 'info' : 'warn'));
          break;
        case 'home':
          sendHome(w);
          break;
      }
    },
  });
  const roster = createWorkerRoster(
    workerList,
    (id) => openHere(id, true),
    openBesideHere,
    (id, event, anchor) => {
      if (!modalOpen()) workerMenu.open(id, event, anchor);
    },
  );
  const sideHead = h('div.dash-side-head', {}, sideTitle, sideSub);
  mountCompanionSideCard(sideHead);
  const sideHire = h('div.dash-side-hire', {}, agentBtn, shellBtn, boardBtn);
  const side = h('aside.dash-side', { 'aria-label': 'Floor' }, missionList, sideHead, workerList, h('footer.dash-side-foot', {}, sideHire, keyLegend()));
  function keyLegend() {
    const KEYS_KEY = 'droid-office.companion-keys';
    const fold = h(
      'details.dash-keys-fold',
      { open: read(KEYS_KEY) === 'open' },
      h('summary', {}, 'Keyboard shortcuts', h('span.wt-chevron', { 'aria-hidden': 'true' }, icon('chevron', 12))),
      h('div.dash-keys', { 'aria-hidden': 'true' }, ...keyHints(workspaceKeyHints(nativeCompanion))),
    ) as HTMLDetailsElement;
    return fold.addEventListener('toggle', () => remember(KEYS_KEY, fold.open ? 'open' : '')), fold;
  }
  function keyHints(pairs: [string, string][]) {
    return pairs.map(([k, label]) => h('span', {}, h('span.key', {}, k), label));
  }
  const SIDE_KEY = 'droid-office.companion-sidebar';
  let sideOpen = read(SIDE_KEY) ? read(SIDE_KEY) === 'open' : window.innerWidth >= 1024;
  function toggleSide() {
    void ((sideOpen = !sideOpen), remember(SIDE_KEY, sideOpen ? 'open' : 'closed'), paint());
  }
  let sideSubKey = '';
  function paintSide() {
    const { floor, switching } = status;
    const { ws } = workspace;
    const { abilities } = connection;
    const here = store.currentFloor();
    void ((sideTitle.textContent = store.floor === ROOF ? 'Rooftop' : (here?.name ?? 'No floor')), (sideTitle.title = sideTitle.textContent));
    const where = here ? [here.repo ?? 'Not a git repository', here.branch].filter(Boolean).join(' · ') : store.floors.length ? 'Choose a floor above.' : 'No floors yet. Add a floor above.';
    const subText = here?.repo && here.branch ? here.branch : where;
    const nextSubKey = `${where}\0${subText}`;
    if (nextSubKey !== sideSubKey) void ((sideSubKey = nextSubKey), sideSub.replaceChildren(icon('branch', 12), h('span', { title: where }, subText)));
    roster.update({ floor, workers: [...store.workers.values()], focused: workspace.focusedWorker() ?? '', live: live(), switching, pane: (id) => paneOf(ws, id), mission: store.missionControl });
    missionRoster.update({
      mission: abilities.missionControl ? store.missionControl : undefined,
      floor,
      focused: workspace.focusedWorker() ?? '',
      live: live(),
      pane: (id) => paneOf(ws, id),
      here: (id) => store.workers.get(id),
      shortcut: '⌘ O',
      owner: abilities.owner,
      calling: calling(),
    });
  }
  function sideKeys(e: KeyboardEvent) {
    if (!status.authorized || modalOpen() || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest('input, textarea, select, [contenteditable], .office-wterm, [role=separator], [role=radiogroup]')) return;
    const rows = [...missionRoster.visible(), ...roster.visible().map((w) => ({ id: w.id, button: roster.button(w.id), opens: true }))];
    const go = (direction: -1 | 1) => {
      const row = sideStep(rows, t, workspace.focusedWorker() ?? '', direction);
      if (!row) return;
      if (row.opens) openHere(row.id);
      row.button?.focus({ preventScroll: true });
    };
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'ArrowDown' || k === 'j') go(1);
    else if (k === 'ArrowUp' || k === 'k') go(-1);
    else return;
    e.preventDefault();
  }
  void (workerList.addEventListener('keydown', sideKeys), missionList.addEventListener('keydown', sideKeys));
  function updateControls(up: boolean) {
    const { abilities } = connection;
    const here = store.currentFloor();
    void ((agentBtn.hidden = !abilities.work), (shellBtn.hidden = abilities.guest), (boardBtn.hidden = !boardPaneAllowed(abilities)), (sideHire.hidden = agentBtn.hidden && shellBtn.hidden && boardBtn.hidden));
    void ((agentBtn.disabled = shellBtn.disabled = !up || !here || busy.has('hire')), agentBtn.classList.toggle('accent', !here || store.workers.size > 0), (boardBtn.disabled = !up || !here));
  }
  return {
    side,
    agentBtn,
    boardBtn,
    missionRoster,
    roster,
    workerMenu,
    toggleSide,
    get sideOpen() {
      return sideOpen;
    },
    paintSide,
    updateControls,
  };
}
