import type { WorkerInfo } from '../../shared/protocol';
import { isAsleep } from '../../shared/status';
import { workersByTeam } from '../../shared/team';
import type { Pane, PaneHost } from '../dashboard-pane';
import {
  assign,
  closeSlot,
  boardPaneAllowed,
  emptyWorkspace,
  fillPanes,
  focusedWorker,
  openInSplit,
  paneOf,
  restoreWorkspace,
  serializeWorkspace,
  setLayout,
  SLOT_COUNT,
  swap,
  syncWorkspace,
  toggleMax,
  WHITEBOARD_PANE_ID,
  workerView,
  type LayoutMode,
  type Workspace,
} from '../dashboard-workspace';
import { missionWorker } from '../mission';
import { store } from '../state';
import { toast } from '../ui/dom';
import type { DashboardConnection } from './connection';
import { read, remember } from './storage';

/** Workers in the order the sidebar lists them, for the arrow keys. */
export const ordered = () => workersByTeam(store.workers.values());

export function createWorkspace(connection: DashboardConnection, paint: () => void, usable: (id: string, floor: string) => boolean, showWorkspace: () => void, onLeavePresented?: (card: string) => void) {
  const { live, status } = connection;
  const WS_KEY = 'droid-office.companion-workspace';
  let ws: Workspace = emptyWorkspace();
  /** The floor `ws` belongs to. Until the floor's first snapshot arrives it is still the last floor's. */
  let wsFloor = '';
  const panes: (Pane | undefined)[] = [];
  /** Whether a terminal that opens now takes the keyboard (not while the arrow keys walk the list). */
  let takeFocus = true;
  /** Names of the workers seen, to say who left after they're gone from the store. */
  const names = new Map<string, string>();
  /** Membership and layout priorities at the last paint; ordinary activity updates never rearrange panes. */
  const onFloor = new Map<string, number>();
  /** Sidebar order, used when loading or explicitly changing the layout. */
  const staff = () => ordered().map((w) => w.id);

  function loadWorkspace(f: string) {
    disposePanes();
    wsFloor = f;
    ws = restoreWorkspace(read(`${WS_KEY}:${f}`), ordered(), onFloor, keepSlot);
    saveWorkspace();
  }
  function saveWorkspace() {
    if (wsFloor) remember(`${WS_KEY}:${wsFloor}`, serializeWorkspace(ws));
  }
  function changed() {
    saveWorkspace();
    paint();
  }
  function disposePanes() {
    for (const p of panes) p?.dispose();
    panes.length = 0;
  }
  function viewOf(id: string) {
    // A sleeping Droid has no live terminal to open on: its Thread is what there is to read. It isn't kept as a choice, so waking it opens Raw TTY.
    const w = store.workers.get(id);
    if (!(id in ws.views) && w?.kind === 'agent' && isAsleep(w.status)) return 'thread';
    return workerView(ws, id);
  }
  function checkPresentedHidden(fn: () => void) {
    const before = paneOf(ws, WHITEBOARD_PANE_ID);
    const pane = before >= 0 ? panes[before] : undefined;
    const card = pane?.boardPresented() ? pane.boardCard() : null;
    fn();
    if (card && paneOf(ws, WHITEBOARD_PANE_ID) < 0) onLeavePresented?.(card);
  }
  function changeLayout(mode: LayoutMode) {
    checkPresentedHidden(() => {
      setLayout(ws, mode);
      fillPanes(ws, staff());
    });
    changed();
  }
  function toggleMaxPane(i: number) {
    toggleMax(ws, i);
    changed();
  }
  /** A worker on this floor, or a building agent, which every floor's workspace can open. */
  function workerOf(id: string): WorkerInfo | undefined {
    return store.workers.get(id) ?? missionWorker(store.missionControl, id) ?? (id === connection.abilities.worker ? pinnedLast : undefined);
  }
  /** The last a single-worker link saw of its worker, kept on screen after the worker leaves. */
  let pinnedLast: WorkerInfo | undefined;
  /** A single-worker link whose worker isn't in the office's latest snapshot: it was sent home or ended. */
  function workerAbsent() {
    return !!connection.abilities.worker && status.authorized && status.fresh && !floorClosed() && !store.workers.has(connection.abilities.worker);
  }
  /** A floor or single-worker link whose shared floors aren't open: the office holds it in the lobby and brings it back when one opens. */
  function floorClosed() {
    return !!connection.abilities.floors?.length && status.authorized && status.fresh && (!status.floor || !connection.abilities.floors.includes(status.floor));
  }
  /** A single-worker link's workspace: that worker, alone in one pane. */
  function pinWorkspace(id: string) {
    const w = store.workers.get(id);
    if (w) pinnedLast = w;
    ws.layout = 'single';
    ws.auto = false;
    ws.slots[0] = id;
    ws.focused = 0;
    ws.maximized = null;
  }
  /** Building agents open in this floor's panes: the workspace keeps them while Mission Control has them. */
  const inMission = (id: string) => !store.workers.has(id) && !!missionWorker(store.missionControl, id);
  /** Non-floor-worker panes kept across syncs and reloads: building agents and the floor's inline Whiteboard. */
  const keepSlot = (id: string) => inMission(id) || (id === WHITEBOARD_PANE_ID && boardPaneAllowed(connection.abilities));
  function openBesideHere(id: string) {
    if (!workerOf(id)) return;
    openInSplit(ws, id);
    fillPanes(ws, staff());
    changed();
    panes[ws.focused]?.focusContent();
  }
  function openBoardPane() {
    if (!live() || !store.currentFloor() || !boardPaneAllowed(connection.abilities)) return;
    showWorkspace();
    // The chromeless Board pane's way back: on a card, Board returns it to the grid (and then brings it forward as before).
    panes[paneOf(ws, WHITEBOARD_PANE_ID)]?.showBoardGrid();
    openInSplit(ws, WHITEBOARD_PANE_ID);
    fillPanes(ws, staff());
    changed();
    panes[ws.focused]?.focusContent();
  }
  let previewFrame = 0;
  let previewAt = 0;
  function schedulePreviews() {
    if (document.hidden || previewFrame || !panes.some((p) => p?.mode() === 'info')) return;
    // Screens stream a few times a second per worker; a quarter second is plenty for a glance.
    const wait = Math.max(0, 250 - (performance.now() - previewAt));
    previewFrame = window.setTimeout(() => {
      previewFrame = 0;
      previewAt = performance.now();
      for (const p of panes) p?.paintPreview();
    }, wait);
  }
  function sync() {
    const { abilities } = connection;
    const { floor, fresh } = status;
    if (abilities.worker) pinWorkspace(abilities.worker);
    else if (fresh && wsFloor === floor) {
      const { gone, filled } = syncWorkspace(ws, ordered(), onFloor, keepSlot);
      // A building agent leaves no floor: it was turned off or removed, which the office already says.
      for (const id of gone) if (names.has(id)) toast(`${names.get(id)} has left the floor.`, 'info');
      if (gone.length || filled) saveWorkspace();
    }
    for (const w of store.workers.values()) names.set(w.id, w.name);
  }
  function cancelPreviews() {
    if (previewFrame) {
      clearTimeout(previewFrame);
      previewFrame = 0;
    }
  }
  const paneControls: Pick<PaneHost, 'setView' | 'focus' | 'close' | 'toggleMax' | 'assign' | 'swap'> = {
    setView(id, view) {
      ws.views[id] = view;
      changed();
    },
    focus(i) {
      if (ws.focused === i) return;
      ws.focused = i;
      changed();
    },
    close(i) {
      if (connection.abilities.worker) return;
      const pane = panes[i];
      if (pane?.workerId() === WHITEBOARD_PANE_ID && pane.boardPresented()) {
        const card = pane.boardCard();
        if (card) onLeavePresented?.(card);
      }
      closeSlot(ws, i);
      changed();
      panes[ws.focused]?.focusContent();
    },
    toggleMax: (i) => toggleMaxPane(i),
    assign(i, id) {
      if (!usable(id, status.floor)) return;
      const pane = panes[i];
      if (pane?.workerId() === WHITEBOARD_PANE_ID && id !== WHITEBOARD_PANE_ID && pane.boardPresented()) {
        const card = pane.boardCard();
        if (card) onLeavePresented?.(card);
      }
      assign(ws, i, id);
      changed();
      if (ws.maximized === null || ws.maximized === i) panes[i]?.focusContent();
    },
    swap(from, to) {
      if (!Number.isInteger(from) || from < 0 || from >= SLOT_COUNT[ws.layout]) return;
      swap(ws, from, to);
      changed();
    },
  };
  return {
    get ws() {
      return ws;
    },
    get floor() {
      return wsFloor;
    },
    get pinnedLast() {
      return pinnedLast;
    },
    get takeFocus() {
      return takeFocus;
    },
    set takeFocus(value: boolean) {
      takeFocus = value;
    },
    panes,
    loadWorkspace,
    saveWorkspace,
    changed,
    disposePanes,
    viewOf,
    changeLayout,
    toggleMaxPane,
    workerOf,
    workerAbsent,
    floorClosed,
    inMission,
    keepSlot,
    applyPresentLayout(next: Workspace) {
      ws.layout = next.layout;
      ws.slots = next.slots;
      ws.col = next.col;
      ws.row = next.row;
      takeFocus = false;
      changed();
      takeFocus = true;
    },
    openBesideHere,
    openBoardPane,
    schedulePreviews,
    cancelPreviews,
    sync,
    paneControls,
    focusedWorker: () => focusedWorker(ws) ?? undefined,
    scopeChanged() {
      if (panes.length) disposePanes();
      wsFloor = '';
    },
  };
}

export type DashboardWorkspace = ReturnType<typeof createWorkspace>;
