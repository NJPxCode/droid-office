import { adjacentFloor, workspaceShortcut } from '../dashboard-shortcuts';
import { autoLayout, focusedWorker, SLOT_COUNT } from '../dashboard-workspace';
import { ORCHESTRATOR_ID } from '../../shared/mission-control';
import { store } from '../state';
import { closeTopModal, modalOpen } from '../ui/dom';
import type { DashboardConnection } from './connection';
import type { createDashboardDialogs } from './dialogs';
import type { createFloorNavigation } from './floors';
import type { createLayoutMenu } from './layouts';
import type { createDashboardSidebar } from './sidebar';
import { ordered, type DashboardWorkspace } from './workspace';
type KeyOptions = {
  nativeCompanion: boolean;
  connection: DashboardConnection;
  workspace: DashboardWorkspace;
  floorNav: ReturnType<typeof createFloorNavigation>;
  layoutMenu: ReturnType<typeof createLayoutMenu>;
  sidebar: ReturnType<typeof createDashboardSidebar>;
  dialogs: ReturnType<typeof createDashboardDialogs>;
  busy: ReadonlySet<string>;
  showingWorkers(): boolean;
  showWorkers(show: boolean): void;
  goFloor(id: string): void;
  openHere(id: string, focus?: boolean): void;
  hire(deskId?: string, targetPane?: number): void;
  call(): void;
};
export function bindDashboardKeys({ nativeCompanion, connection, workspace, floorNav, layoutMenu, sidebar, dialogs, busy, showingWorkers, showWorkers, goFloor, openHere, hire, call }: KeyOptions) {
  const { live } = connection;
  const { panes, inMission, workerOf, changeLayout, toggleMaxPane, changed } = workspace;
  const { roster, missionRoster, agentBtn, toggleSide, workerMenu } = sidebar;
  const { sendHome, openBoard, showSettings } = dialogs;
  const { showQuiet } = floorNav;
  const { showLayouts } = layoutMenu;
  function selectAuto() {
    const { ws } = workspace;
    void (autoLayout(ws, ordered(), workspace.keepSlot), changed(), panes[ws.focused]?.focusContent());
  }
  if (nativeCompanion) {
    window.addEventListener('droid-office:auto-layout', () => {
      if (!live() || connection.abilities.worker || showingWorkers() || floorNav.quietOpen || modalOpen() || workerMenu.isOpen()) return;
      selectAuto();
    });
    window.addEventListener('droid-office:close-pane', () => {
      const { ws } = workspace;
      if (floorNav.quietOpen) return showQuiet(false, true);
      if (layoutMenu.open) return showLayouts(false, true);
      if (workerMenu.close(true) || closeTopModal()) return;
      if (showingWorkers()) return showWorkers(false);
      if (live() && (focusedWorker(ws) || SLOT_COUNT[ws.layout] > 1)) workspace.paneControls.close(ws.focused);
    });
    window.addEventListener('droid-office:send-home', () => {
      const { ws } = workspace;
      if (!live() || showingWorkers() || floorNav.quietOpen || modalOpen() || workerMenu.isOpen()) return;
      const w = store.workers.get(focusedWorker(ws) ?? '');
      if (w && !busy.has(w.id)) sendHome(w);
    });
  }
  window.addEventListener(
    'keydown',
    (e) => {
      const { ws } = workspace;
      if (!live() || modalOpen() || workerMenu.isOpen()) return;
      if (e.key === 'Enter' && !e.altKey && !e.shiftKey && (e.metaKey || e.ctrlKey) && e.target instanceof Element && e.target.closest('.modal.wb.inline textarea')) return;
      workspaceShortcut(
        e,
        (command) => {
          // workspaceShortcut stops immediate propagation before the capture listener.
          connection.net.capture?.key(e);
          if (connection.abilities.worker && (command.action === 'layout' || command.action === 'auto' || command.action === 'pane' || command.action === 'worker')) return;
          switch (command.action) {
            case 'floors':
              showQuiet(!floorNav.quietOpen, floorNav.quietOpen);
              break;
            case 'floorIndex': {
              const target = store.floors[command.index];
              if (target) void (showQuiet(false), goFloor(target.id));
              break;
            }
            case 'floor': {
              const next = adjacentFloor(store.floors, store.floor, command.direction);
              if (next) goFloor(next);
              break;
            }
            case 'layout':
              changeLayout(command.mode);
              panes[ws.focused]?.focusContent();
              break;
            case 'auto':
              selectAuto();
              break;
            case 'maximize':
              toggleMaxPane(ws.focused);
              panes[ws.focused]?.focusContent();
              break;
            case 'pane':
              ws.focused = (ws.focused + command.direction + SLOT_COUNT[ws.layout]) % SLOT_COUNT[ws.layout];
              if (ws.maximized !== null) ws.maximized = ws.focused;
              changed();
              panes[ws.focused]?.focusContent();
              break;
            case 'worker': {
              const list = ordered();
              const at = list.findIndex((w) => w.id === focusedWorker(ws));
              const next = at < 0 ? (command.direction > 0 ? 0 : list.length - 1) : (at + command.direction + list.length) % list.length;
              const w = list[next];
              if (w) openHere(w.id, true);
              break;
            }
            case 'hire':
              showQuiet(false);
              hire('auto', ws.focused);
              break;
            case 'board':
              showQuiet(false);
              void openBoard();
              break;
            case 'settings':
              showQuiet(false);
              void showSettings();
              break;
            case 'orchestrator':
              showQuiet(false);
              if (workerOf(ORCHESTRATOR_ID)) openHere(ORCHESTRATOR_ID, true);
              else void showSettings('orchestrator');
              break;
            case 'call':
              showQuiet(false);
              call();
              break;
            case 'sidebar':
              toggleSide();
              if (sidebar.sideOpen) {
                roster.reveal(focusedWorker(ws) ?? '');
                const id = focusedWorker(ws) ?? '';
                ((inMission(id) ? missionRoster.button(id) : roster.button(id)) ?? agentBtn).focus({ preventScroll: true });
              } else panes[ws.focused]?.focusContent();
              break;
          }
        },
        nativeCompanion,
        showingWorkers() || floorNav.quietOpen ? 'directory' : 'workspace',
      );
    },
    true,
  );
}
