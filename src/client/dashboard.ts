import './term-engine/warm';
import './scrollbars';
import type { ClientMsg } from '../shared/protocol';
import { cardsNewestFirst, cardChanged, OWNER } from '../shared/whiteboard';
import { repoChoices } from '../shared/floors';
import { DESK_BY_ID } from '../shared/layout';
import { CLOUD_HIRE_CONFIRM_MS } from '../shared/factory-cloud';
import { draftKey } from './browser-session';
import { VisiblePaint } from './visible-paint';
import { store } from './state';
import { dashboardChat } from './dashboard-chat';
import { $, closeAllModals, h, onModalChange, toast } from './ui/dom';
import { icon } from './ui/icons';
import { FULL_RECT, focusedWorker, LAYOUT_DIVIDERS, openWorker, paneOf, rectsFor, reconcilePanes, SLOT_COUNT, boardPaneAllowed, visibleSlots, WHITEBOARD_PANE_ID } from './dashboard-workspace';
import { createPane, type PaneHost } from './dashboard-pane';
import { buildingRoster } from './dashboard-building';
import { createBuildingView } from './dashboard-building-view';
import { buildingWaitingCount, companionDocumentTitle } from './dashboard-title';
import { setBackdropCovered } from './ui/companion-theme';
import { guestBadge } from './dashboard-guest';
import { createDashboardAccess } from './dashboard/access';
import { createDashboardConnection } from './dashboard/connection';
import { createDashboardDialogs, warn } from './dashboard/dialogs';
import { createFloorNavigation } from './dashboard/floors';
import { bindDashboardKeys } from './dashboard/keys';
import { createLayoutMenu } from './dashboard/layouts';
import { bindDashboardMessages } from './dashboard/messages';
import { createDashboardPresenter } from './dashboard/present';
import { createDashboardSidebar } from './dashboard/sidebar';
import { createWorkspaceFrame, place } from './dashboard/splitter';
import { read, remember } from './dashboard/storage';
import { createWorkspace, ordered } from './dashboard/workspace';

store.decodeBitmaps = false;
const nativeCompanion = /Macintosh/.test(navigator.userAgent) && /Electron\//.test(navigator.userAgent);
const connection = createDashboardConnection(paint, () => workspace.scopeChanged(), followLink);
const { net, live, status, navigation, guestToken } = connection;
let showingWorkers = false;
let markPresentedLeft: ((card: string) => void) | undefined;
const workspace = createWorkspace(
  connection,
  paint,
  usable,
  () => {
    showingWorkers = false;
  },
  (card) => markPresentedLeft?.(card),
);
const { panes, workerOf, workerAbsent, floorClosed, openBesideHere, inMission } = workspace;
const busy = new Set<string>();
let clearTurnedAway: ((card: string) => void) | undefined;
const dialogs = createDashboardDialogs({ connection, nativeCompanion, action, canDismiss, goFloor, openBesideHere, onCardOpened: (card) => clearTurnedAway?.(card) });
const { loadWhiteboard, loadTerminal, toBoard, showChanges, sendHome, showSettings, openBoard } = dialogs;
const presenter = createDashboardPresenter({
  connection,
  workspace,
  showingWorkers: () => showingWorkers,
  openBoardWindow: (card) => void openBoard(card),
});
markPresentedLeft = presenter.markTurnedAway;
clearTurnedAway = presenter.clearTurnedAway;
const shellBtn = h('button.btn.dash-hire', { type: 'button', title: 'Open a plain shell at the next free desk', onclick: () => openShell() }, icon('terminal', 14), h('span', {}, 'Shell'));
const sidebar = createDashboardSidebar({ connection, workspace, busy, nativeCompanion, shellBtn, openHere, openAcross, hire: () => hire(), sendHome, showOrchestratorSettings: () => void showSettings('orchestrator'), action, paint });
const { roster, missionRoster, workerMenu, boardBtn, side } = sidebar;
const floorNav = createFloorNavigation({
  connection,
  nativeCompanion,
  goFloor,
  showFloorOrder: dialogs.showFloorOrder,
  addFloor: () => void dialogs.addFloor(),
  showLayouts: (open): void => layoutMenu.showLayouts(open),
  closeWorkerMenu: () => workerMenu.close(),
  toggleSide: sidebar.toggleSide,
  focusedWorker: workspace.focusedWorker,
  openAcross,
  openHere,
});
const { showQuiet, lowerDeck, gitPill, pulse } = floorNav;
const layoutMenu = createLayoutMenu({ workspace: () => workspace.ws, ordered, keepSlot: workspace.keepSlot, changed: workspace.changed, changeLayout: workspace.changeLayout, closeFloorSwitcher: () => showQuiet(false), nativeCompanion });
const { showLayouts } = layoutMenu;
const { colHandle, rowHandle, workspaceEl, mainEl } = createWorkspaceFrame(() => workspace.ws, workspace.changed, workspace.saveWorkspace, paintWorkspace);
const access = createDashboardAccess(connection, paint, floorClosed, workerAbsent, () => workspace.pinnedLast?.name);
const { banner, authPanel, paintBanner, paintGate } = access;

const live$ = h('span.dash-sr', { role: 'status', 'aria-live': 'polite' });
const title = h('h1.dash-office', {}, status.officeName);
const linkDot = h('span.dash-link', { role: 'img', 'aria-label': 'Connecting' });
const brand = h('div.dash-brand', {}, h('img.dash-brand-mark', { src: '/factory-glyph.svg', alt: '', width: 15, height: 15 }), title, linkDot);
const dragSpacer = h('div.dash-drag-spacer', { 'aria-hidden': 'true' });
const topSep = h('span.dash-top-sep', { 'aria-hidden': 'true', hidden: true });
const boardCount = h('span.dash-count.hidden');
const allWorkersCount = h('span.dash-building-nav-count');
const allWorkersBtn = h(
  'button.btn.sm.ghost.dash-top-btn.dash-all-workers',
  { type: 'button', title: 'All building workers', 'aria-controls': 'all-workers', 'aria-pressed': 'false', onclick: () => showWorkers(!showingWorkers) },
  icon('bot', 14),
  h('span.dash-all-label', {}, 'All'),
  allWorkersCount,
);
const board = h('button.btn.sm.ghost.dash-top-btn.dash-board', { type: 'button', title: 'The floor’s Whiteboard (⌘ B)', onclick: () => void openBoard() }, icon('board', 14), boardCount);
const subscriptions = h(
  'button.btn.icon.sm.ghost.dash-top-btn',
  { type: 'button', 'aria-label': 'Usage and subscriptions', title: 'Usage and subscriptions', onclick: () => void import('./ui/subscriptions-status').then(({ openSubscriptionsStatus }) => openSubscriptionsStatus()) },
  icon('usage', 14),
);
const settingsBtn = h('button.btn.icon.sm.ghost.dash-top-btn', { type: 'button', 'aria-label': 'Settings', title: 'Settings (⌘ ,)', onclick: () => void showSettings() }, icon('settings', 14));
/** On a share link's page: that it's a shared view, whether it can change anything, and until when. */
const guestBadgeEl = h('span.dash-guest-badge', { hidden: true });
const upperDeck = h('div.dash-top-upper', {}, brand, guestBadgeEl, gitPill, dragSpacer, pulse, topSep, h('div.dash-top-end', {}, allWorkersBtn, layoutMenu.el, board, subscriptions, settingsBtn));
const top = h('header.dash-top', {}, upperDeck, lowerDeck);
const content = h('div.dash-body', { hidden: true }, side, mainEl);
const buildingView = createBuildingView({
  open: (row) => {
    if (!live()) return;
    if (row.kind === 'desk' || row.navigationFloor) openAcross(row.worker.id, row.navigationFloor ?? row.floorId);
    else openHere(row.worker.id, true);
  },
  workspace: () => showWorkers(false),
  dismiss: (row) => sendHome(row.worker, row.floorId),
  hire: () => hire(),
});

$('dashboard').replaceChildren(h('a.dash-skip', { href: '#worker-detail' }, 'Skip to the work'), top, banner, authPanel, content, buildingView.el, presenter.noticeEl, live$);

function showWorkers(show: boolean) {
  showingWorkers = show;
  showLayouts(false);
  showQuiet(false);
  workerMenu.close();
  paint();
  if (show) buildingView.focus();
  else allWorkersBtn.focus({ preventScroll: true });
}

const chat = dashboardChat(net, content, !!guestToken);
upperDeck.querySelector('.dash-top-end')!.prepend(chat.toggle);

onModalChange((open) => {
  if (open) {
    workerMenu.close();
    showLayouts(false);
    showQuiet(false);
  }
});
document.addEventListener('pointerdown', (e) => {
  const target = e.target as Node;
  layoutMenu.closeOutside(target);
  floorNav.closeOutside(target);
});

function paintGuestBadge() {
  const { session } = connection;
  const { authorized } = status;
  guestBadgeEl.hidden = !session || !authorized;
  if (!session) return;
  const b = guestBadge(session);
  const key = JSON.stringify(b);
  if (guestBadgeEl.dataset.key === key) return;
  guestBadgeEl.dataset.key = key;
  guestBadgeEl.dataset.mode = session.write ? 'edit' : 'view';
  guestBadgeEl.title = b.title;
  guestBadgeEl.replaceChildren(icon('link', 12), h('b', {}, b.label), h('span.dash-guest-mode', {}, b.mode), b.expires ? h('span.dash-guest-expiry', {}, b.expires) : '');
}
function openHere(id: string, focusIt = false, targetPane?: number) {
  const { ws } = workspace;
  if (!workerOf(id)) return;
  showingWorkers = false;
  roster.reveal(id);
  const boardBefore = paneOf(ws, WHITEBOARD_PANE_ID);
  const presentedCard = boardBefore >= 0 && panes[boardBefore]?.boardPresented() ? panes[boardBefore]?.boardCard() : null;
  openWorker(ws, id, targetPane);
  if (presentedCard && paneOf(ws, WHITEBOARD_PANE_ID) < 0) presenter.markTurnedAway(presentedCard);
  workspace.takeFocus = focusIt;
  workspace.changed();
  workspace.takeFocus = true;
  if (focusIt) panes[ws.focused]?.focusContent();
  if (inMission(id)) missionRoster.scrollTo(id);
  else roster.scrollTo(id);
}
/** Opens a building agent's subagent: here when it's on this floor, else on its own floor once the page has gone there. */
function openAcross(id: string, to: string) {
  if (!live()) return;
  if (to === status.floor) return openHere(id, true);
  navigation.set({ worker: id, floor: to });
  void followLink();
}
const paneHost: PaneHost = {
  get net() {
    return net;
  },
  live: () => live(),
  floor: () => status.floor,
  busy: (id) => busy.has(id),
  action: (msg, id, intendedFloor, done) => action(msg, id, intendedFloor, done),
  usable: (id, intendedFloor) => usable(id, intendedFloor),
  read,
  remember,
  terminal: loadTerminal,
  whiteboard: loadWhiteboard,
  openWhiteboardWindow: (card) => {
    if (card) presenter.clearTurnedAway(card);
    void openBoard(card);
  },
  onBoardLeavePresented: (card) => presenter.markTurnedAway(card),
  ...workspace.paneControls,
  openBeside: (id) => openBesideHere(id),
  sendHome: (w) => sendHome(w),
  hire: (index) => hire('auto', index),
  worker: (id) => workerOf(id),
  mission: () => store.missionControl,
  openAcross: (id, to) => openAcross(id, to),
  resetOrchestrator: () => void import('./ui/orchestrator').then(({ newOrchestratorConversation }) => newOrchestratorConversation(net)),
  settings: (pane) => void showSettings(pane),
  changes: (id) => void showChanges(id),
  toWhiteboard: (id, path, intended) => void toBoard(id, path, intended),
  work: () => connection.abilities.work,
  owner: () => connection.abilities.owner,
  pinned: () => !!connection.abilities.worker,
  tty: () => connection.abilities.tty,
};
function goFloor(id: string) {
  if (!live() || !connection.abilities.floorSwitch) return;
  showQuiet(false);
  showLayouts(false);
  if (showingWorkers) showWorkers(false);
  if (id === store.floor) return;
  navigation.clear();
  closeAllModals();
  status.switching = true;
  if (!net.send({ t: 'floor.go', floor: id })) {
    status.switching = false;
    toast('Disconnected. Nothing was sent.', 'warn');
  }
  paint();
}
async function followLink() {
  const target = navigation.pending;
  if (!live() || !target) return;
  if ('card' in target) {
    if (!connection.abilities.owner || !connection.abilities.whiteboard) return navigation.clear();
    // Resolve against the live board after the lazy import: another link or a deletion can race it.
    if (store.floor && (!target.floor || target.floor === store.floor) && store.whiteboard.state(store.floor) === 'live') {
      await loadWhiteboard();
      if (!live() || target !== navigation.pending) return;
    }
  }
  const result = navigation.follow({ floor: store.floor, whiteboard: store.whiteboard, hasWorker: (id) => !!workerOf(id), hasFloor: (id) => store.floors.some((f) => f.id === id) }, (floor) => net.send({ t: 'floor.go', floor }));
  if (result.step === 'go') {
    status.switching = true;
    paint();
    return;
  }
  if (result.step === 'wait') return;
  if (result.step === 'failed') {
    status.switching = false;
    status.notice = `Disconnected. The ${'card' in result.link ? 'card' : 'worker'} link was not opened. Open it again after reconnecting.`;
    toast(status.notice, 'warn');
    paint();
    return;
  }
  if (result.step === 'gone') return toast('card' in result.link ? 'That Whiteboard card or floor is no longer available.' : 'That worker or floor is no longer available.', 'warn');
  closeAllModals();
  showQuiet(false);
  showLayouts(false);
  workerMenu.close();
  if ('card' in result.link) return openBoard(result.link.card);
  if (result.link.view === 'thread') workspace.ws.views[result.link.worker] = 'thread';
  openHere(result.link.worker, true);
}
function usable(id: string, intendedFloor: string) {
  return live() && status.floor === intendedFloor && !!workerOf(id);
}
function canDismiss(id: string, floor: string) {
  if (!live() || !connection.abilities.work || !store.floors.some((f) => f.id === floor)) return false;
  const worker = floor === status.floor ? store.workers.get(id) : store.building.get(floor)?.workers.find((w) => w.id === id);
  return !!worker && !worker.remote;
}
async function action(msg: ClientMsg, id = '', intendedFloor = status.floor, done?: string, targetPane?: number): Promise<string | undefined> {
  const valid = msg.t === 'worker.kill' ? canDismiss(id, intendedFloor) : live() && status.floor === intendedFloor && (!id || !!workerOf(id));
  if (!valid) return 'The connection, floor or worker changed. Nothing was sent.';
  const key = id || 'hire';
  if (busy.has(key)) return 'An action for this worker is still waiting for confirmation.';
  busy.add(key);
  paint();
  let hired = '';
  try {
    const result = await net.request(msg, msg.t === 'worker.spawn' && msg.cloud ? CLOUD_HIRE_CONFIRM_MS : undefined);
    if (!result.ok) return result.error ?? 'The office refused this action.';
    if (done) say(done);
    const { floor } = status;
    if (msg.t === 'worker.spawn' && result.workerId && floor === intendedFloor) hired = result.workerId;
  } finally {
    busy.delete(key);
    paint();
  }
  if (hired) openHere(hired, true, targetPane);
}
function say(text: string) {
  live$.textContent = text;
}

const paints = new VisiblePaint(
  () => !document.hidden,
  paintNow,
  (callback) => requestAnimationFrame(callback),
  (frame) => cancelAnimationFrame(frame),
);
function paint() {
  paints.now();
}
function paintNow() {
  workerMenu.refresh();
  const { officeName, authorized } = status;
  const { abilities } = connection;
  title.textContent = officeName;
  const up = live();
  const here = store.currentFloor();
  floorNav.controls(up, showingWorkers);
  sidebar.updateControls(up);
  layoutMenu.hideChoices(!!abilities.worker);
  paintGuestBadge();
  board.disabled = !up || !here;
  subscriptions.disabled = settingsBtn.disabled = !up;
  layoutMenu.el.hidden = !authorized || showingWorkers;
  if (!abilities.building) showingWorkers = false;
  const link = up ? 'Connected' : authorized && !net.up ? 'Disconnected' : 'Connecting';
  linkDot.dataset.state = up ? 'up' : authorized && !net.up ? 'down' : 'wait';
  linkDot.setAttribute('aria-label', link);
  linkDot.title = link;
  content.classList.toggle('dash-stale', !up);
  side.inert = !sidebar.sideOpen || !abilities.roster;
  content.classList.toggle('side-closed', side.inert);
  // A single-worker link whose worker had already left before anything arrived: only that is shown.
  const nobody = floorClosed() || (workerAbsent() && !workspace.pinnedLast);
  content.hidden = !authorized || showingWorkers || nobody;
  chat.available(!content.hidden && !workerAbsent());
  buildingView.el.hidden = !authorized || !showingWorkers;
  allWorkersBtn.hidden = !authorized || !abilities.building;
  allWorkersBtn.disabled = !authorized;
  allWorkersBtn.setAttribute('aria-pressed', String(showingWorkers));
  $('dashboard')
    .querySelector('.dash-skip')
    ?.setAttribute('href', showingWorkers ? '#all-workers-heading' : '#worker-detail');
  authPanel.hidden = authorized && !nobody;
  lowerDeck.hidden = !authorized || !abilities.roster;
  topSep.hidden = !authorized;
  board.hidden = !authorized || !abilities.whiteboard;
  subscriptions.hidden = !authorized || !abilities.owner;
  settingsBtn.hidden = !authorized;
  paintBanner();
  if (nobody) {
    setBackdropCovered(false);
    gitPill.hidden = pulse.hidden = true;
    workspace.disposePanes();
    return paintGate();
  }
  if (!authorized) {
    setBackdropCovered(false);
    document.title = companionDocumentTitle(officeName, 0, nativeCompanion);
    gitPill.hidden = true;
    pulse.hidden = true;
    showQuiet(false);
    showLayouts(false);
    workspace.disposePanes();
    return paintGate();
  }
  const mission = abilities.missionControl ? store.missionControl : undefined;
  const buildingRows = buildingRoster({ floors: store.floors, building: store.building, currentFloor: store.floor, workers: store.workers.values(), mission });
  document.title = companionDocumentTitle(officeName, buildingWaitingCount({ buildingRows, mission }), nativeCompanion);
  floorNav.paintConsole(up, buildingRows);
  if (!abilities.building) pulse.hidden = true;
  if (!abilities.roster) gitPill.hidden = true;
  allWorkersCount.textContent = String(buildingRows.length);
  allWorkersBtn.setAttribute('aria-label', `All workers, ${buildingRows.length}`);
  // Shared links do not receive the owner's Worker labels setting.
  if (showingWorkers) buildingView.update({ rows: buildingRows, labelsOn: abilities.owner && store.workerLabels.settings.on, live: up, canHire: !!here, mission, work: abilities.work, busy });
  const b = store.floor && store.whiteboard.board(store.floor);
  const unread = b ? cardsNewestFirst(b).filter((c) => cardChanged(b, OWNER, c.id)).length : 0;
  boardCount.textContent = String(unread);
  boardCount.classList.toggle('hidden', !unread);
  board.setAttribute('aria-label', unread ? `Whiteboard, ${unread} unread` : 'Whiteboard');
  workspace.sync();
  sidebar.paintSide();
  paintWorkspace();
  const { ws } = workspace;
  setBackdropCovered(showingWorkers || ws.layout !== 'single' || Boolean(ws.slots[0] && (ws.slots[0] === WHITEBOARD_PANE_ID || workerOf(ws.slots[0]))));
}
function paintWorkspace() {
  if (workspace.floor !== status.floor) return;
  const { ws, takeFocus } = workspace;
  const { abilities } = connection;
  const count = SLOT_COUNT[ws.layout];
  const rects = rectsFor(ws.layout, ws.col, ws.row);
  const shown = visibleSlots(ws);
  const candidates = ordered().filter((w) => !shown.includes(w.id));
  // Move live panes with their workers, retaining thread drafts, images and terminal attachments.
  reconcilePanes(panes, shown);
  for (let i = 0; i < count; i++) {
    const p = panes[i] ?? createPane(paneHost, i);
    panes[i] = p;
    if (p.el.parentElement !== workspaceEl) workspaceEl.insertBefore(p.el, colHandle);
    const max = ws.maximized === i;
    place(p.el, max ? FULL_RECT : (rects[i] ?? FULL_RECT));
    const id = ws.slots[i];
    const isBoard = id === WHITEBOARD_PANE_ID && boardPaneAllowed(abilities);
    const w = id && !isBoard ? workerOf(id) : undefined;
    p.update({
      worker: w,
      whiteboard: isBoard,
      view: w ? workspace.viewOf(w.id) : 'terminal',
      focused: ws.focused === i,
      maximized: max,
      canMaximize: count > 1,
      covered: ws.maximized !== null && !max,
      candidates,
      anyone: store.workers.size > 0,
      takeFocus: !showingWorkers && takeFocus && ws.focused === i,
    });
  }
  workspaceEl.dataset.layout = ws.layout;
  const handles = ws.maximized === null;
  const dividers = LAYOUT_DIVIDERS[ws.layout];
  colHandle.hidden = !handles || !dividers.col;
  rowHandle.hidden = !handles || !dividers.row;
  colHandle.style.setProperty('--at', String(ws.col));
  rowHandle.style.setProperty('--at', String(ws.row));
  rowHandle.style.setProperty('--from', ws.layout === 'triple' ? String(ws.col) : '0');
  rowHandle.style.setProperty('--from-gap', ws.layout === 'triple' ? '4px' : '0px');
  colHandle.setAttribute('aria-valuenow', String(Math.round(ws.col * 100)));
  rowHandle.setAttribute('aria-valuenow', String(Math.round(ws.row * 100)));
  const fid = focusedWorker(ws);
  const focusName = fid === WHITEBOARD_PANE_ID ? 'Whiteboard' : workerOf(fid ?? '')?.name;
  layoutMenu.update(ws, focusName);
  boardBtn.classList.toggle('on', paneOf(ws, WHITEBOARD_PANE_ID) >= 0);
  const { sideToggle } = floorNav;
  const { sideOpen } = sidebar;
  sideToggle.setAttribute('aria-label', sideOpen ? 'Hide floor' : 'Show floor');
  sideToggle.setAttribute('aria-pressed', String(!sideOpen));
  sideToggle.title = `${sideOpen ? 'Hide floor' : 'Show floor'} (⌘ \\)`;
}
/** A shell opens at once, as B at an empty desk does in the office: no prompt and no worktree. */
function openShell() {
  if (!live() || !store.currentFloor() || connection.abilities.guest) return;
  void action({ t: 'worker.spawn', deskId: 'auto', kind: 'shell' }, '', status.floor, 'Shell opened.').then(warn);
}
function hire(deskId = 'auto', targetPane?: number) {
  if (!live() || !store.currentFloor() || !connection.abilities.work) return;
  const intended = status.floor;
  const key = draftKey(intended, 'hire:agent');
  const desk = deskId === 'auto' ? undefined : DESK_BY_ID.get(deskId)?.label;
  void Promise.all([dialogs.promptUi ?? import('./ui/prompt'), import('./ui/factory-cloud')]).then(([loadedPrompt, { cloudSpawn, runsOnPicker }]) => {
    dialogs.promptUi = loadedPrompt;
    if (!live() || status.floor !== intended || !store.currentFloor()) return;
    loadedPrompt.openPrompt({
      title: 'Hire Droid',
      subtitle: [store.currentFloor()?.name, desk].filter(Boolean).join(' · '),
      submitLabel: 'Hire Droid',
      allowEmpty: true,
      initial: read(key),
      onDraft: (v) => remember(key, v),
      modelOption: true,
      deskId: deskId === 'auto' ? undefined : deskId,
      floor: intended,
      imagesOption: true,
      recall: true,
      worktreeOption: !store.currentFloor()?.home && !store.currentFloor()?.plain && !!store.currentFloor()?.branch,
      repoOptions: repoChoices(store.floors, intended),
      runsOn: runsOnPicker(),
      onCloud: async (text, o) => {
        const error = await action(cloudSpawn(deskId, text, o), '', intended, `Droid hired on ${o.cloud.computerName}.`, targetPane);
        if (!error) remember(key, '');
        return error;
      },
      onSubmit: async (text, opts) => {
        const error = await action({ t: 'worker.spawn', deskId, kind: 'agent', prompt: text, ...opts }, '', intended, 'Droid hired.', targetPane);
        if (!error) remember(key, '');
        return error;
      },
    });
  });
}
bindDashboardMessages({ connection, workspace, chat, presenter, routeDialogs: dialogs.route, paint, schedulePaint: () => paints.schedule(), followLink });
bindDashboardKeys({ nativeCompanion, connection, workspace, floorNav, layoutMenu, sidebar, dialogs, busy, showingWorkers: () => showingWorkers, showWorkers, goFloor, openHere, hire });
document.addEventListener('visibilitychange', () => {
  document.body.classList.toggle('companion-background', document.hidden);
  if (document.hidden) {
    workspace.cancelPreviews();
    presenter.onHidden();
  }
  // State keeps arriving while hidden. Restore directly from the latest store, not queued paints.
  if (!document.hidden) {
    floorNav.rerank();
    paint();
    presenter.onVisible();
  }
  paints.visibilityChanged();
  if (!document.hidden && (status.authorized || connection.gate === 'off')) void net.connect();
});
document.body.classList.toggle('companion-background', document.hidden);
paint();
void net.connect();
