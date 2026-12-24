import type { ClientMsg, ServerMsg, WorkerInfo } from '../../shared/protocol';
import { sshSendHomeCopy } from '../../shared/factory-cloud';
import type { SettingsCardTitle, SettingsPane } from '../../shared/settings-nav';
import type { Pane } from '../dashboard-pane';
import { loadFonts } from '../fonts';
import { store } from '../state';
import { compileWasm } from '../term-engine/wasm';
import { $, modalOpen, onModalChange, toast, topModal } from '../ui/dom';
import { bindSettingsNavigation } from '../ui/settings/navigation';
import type { DashboardConnection } from './connection';
import type { OfficeBoard } from './boards';
export type WorkerAction = (msg: ClientMsg, id?: string, intendedFloor?: string, done?: string, targetPane?: number) => Promise<string | undefined>;
type DialogOptions = {
  connection: DashboardConnection;
  action: WorkerAction;
  canDismiss(id: string, floor: string): boolean;
  goFloor(id: string): void;
  openBesideHere(id: string): void;
  onCardOpened?(card: string): void;
};
export function warn(error: string | undefined) {
  if (error) toast(error, 'warn');
}
export function bindDialogFocus(dashboard: HTMLElement) {
  const restore = new WeakMap<HTMLElement, () => void>();
  let current = dashboard;
  dashboard.addEventListener('mousedown', (e) => {
    // Clicking a toolbar dialog would otherwise replace the terminal as the opener before click fires.
    if (e.button === 0 && e.target instanceof Element && e.target.closest('.dash-tools > button') && document.activeElement?.closest('.dash-pane.focused .office-wterm')) e.preventDefault();
  });
  onModalChange(() => {
    const top = topModal();
    const next = top?.backdrop ?? dashboard;
    if (next === current) return;
    const active = document.activeElement;
    const entering = current.isConnected;
    if (entering) {
      if (active instanceof HTMLElement && (current === dashboard || current.contains(active)))
        restore.set(current, () => {
          if (active.isConnected && !active.closest('.dash-pane:not(.focused)')) active.focus({ preventScroll: true });
        });
      current.inert = true;
    }
    current = next;
    next.inert = false;
    const previous = restore.get(next);
    restore.delete(next);
    if (!entering && active !== document.body) return;
    previous?.();
    if (top && !next.contains(document.activeElement)) {
      if (!top.el.hasAttribute('tabindex')) top.el.tabIndex = -1;
      top.el.focus({ preventScroll: true });
    }
  });
  // A cloud Thread mounts synchronously, while its hire prompt still keeps the dashboard inert.
  return (pane: Pane | undefined, worker: string) => {
    if (pane?.workerId() !== worker) return;
    restore.set(dashboard, () => {
      if (pane.el.isConnected && pane.el.classList.contains('focused') && pane.workerId() === worker) pane.focusContent();
    });
  };
}
export function createDashboardDialogs({ connection, action, canDismiss, goFloor, openBesideHere, onCardOpened }: DialogOptions) {
  const focusOnReturn = bindDialogFocus($('dashboard'));
  const { net, live, status } = connection;
  let terminal: typeof import('../ui/terminal') | undefined;
  let whiteboard: typeof import('../ui/whiteboard') | undefined;
  let settingsUi: typeof import('../ui/settings') | undefined;
  let changesUi: typeof import('../ui/changes') | undefined;
  let boardsUi: typeof import('./boards') | undefined;
  let promptUi: typeof import('../ui/prompt') | undefined;
  let addFloorUi: typeof import('../ui/add-floor') | undefined;
  let folderUi: typeof import('../ui/folder-browser') | undefined;
  async function loadWhiteboard() {
    if (!whiteboard)
      void ((whiteboard = await import('../ui/whiteboard')),
      whiteboard.onCardOpenedByOwner((floor, card) => {
        if (floor === status.floor) onCardOpened?.(card);
      }));
    return whiteboard;
  }
  async function loadTerminal() {
    if (!terminal) {
      void loadFonts();
      void compileWasm().catch(() => {});
      terminal = await import('../ui/terminal');
      terminal.onOpenTeammate((mate) => openBesideHere(mate));
    }
    return terminal;
  }
  async function toBoard(workerId: string, path: string, intended: string) {
    if (!connection.abilities.work || !connection.abilities.whiteboard) return;
    const { sendWorkspaceFile } = await import('../ui/thread-deliverable');
    const ui = await loadWhiteboard();
    if (!live() || intended !== status.floor) return toast('Reconnect to the office to send it to the Whiteboard', 'warn');
    const card = await sendWorkspaceFile(status.floor, workerId, path);
    if (card && live() && intended === status.floor && store.currentFloor()) ui.openWhiteboard(net, { card, queueOffline: false });
  }
  async function showChanges(id: string) {
    if (!connection.abilities.work) return;
    const w = store.workers.get(id);
    if (!w || w.cloud || w.ssh) return;
    if (w.lost) return toast(`${w.name}'s worktree is missing, so there are no changes to show`, 'warn');
    void ((changesUi ??= await import('../ui/changes')), changesUi.openChanges(net, id, undefined, undefined, { log: connection.abilities.tty }));
  }
  async function showFloorOrder() {
    if (!connection.abilities.floorAdmin) return;
    const { openFloorOrder } = await import('../ui/floor-reorder');
    openFloorOrder(net);
  }
  async function addFloor() {
    if (!live() || !connection.abilities.floorAdmin) return;
    [addFloorUi, folderUi] = await Promise.all([addFloorUi ?? import('../ui/add-floor'), folderUi ?? import('../ui/folder-browser')]);
    if (!live()) return;
    addFloorUi.openAddFloor(net, (id) => goFloor(id));
  }
  function sendHome(w: WorkerInfo, intended = status.floor) {
    if (!canDismiss(w.id, intended)) return;
    const confirm = (cleanup: 'keep' | 'worktree' | 'all' = 'keep') => void action({ t: 'worker.kill', workerId: w.id, requestFloor: intended, cleanup, deleteSession: false }, w.id, intended, `${w.name} went home.`).then(warn);
    void (promptUi ? Promise.resolve(promptUi) : import('../ui/prompt')).then((loadedPrompt) => {
      promptUi = loadedPrompt;
      if (!canDismiss(w.id, intended)) return;
      const floor = store.floors.find((f) => f.id === intended)?.name ?? intended;
      if (w.worktree && !w.cloud && !w.ssh)
        promptUi.sendHomeDialog({
          workerId: w.id,
          name: w.name,
          where: floor,
          worktree: w.worktree,
          repos: w.repos?.length ? [floor, ...w.repos.map((r) => r.name)] : undefined,
          ask: (inspectionId) => net.send({ t: 'worker.worktree', workerId: w.id, inspectionId }),
          onConfirm: confirm,
        });
      else
        promptUi.confirmDialog(
          `Send ${w.name} home?`,
          w.cloud
            ? 'This frees its desk. Its Factory session stays archived; a computer this worker made is deleted, as in the office.'
            : w.ssh
              ? sshSendHomeCopy(w.name, w.ssh)
              : 'This stops its terminal for every window and frees its desk. Work in the checkout is kept.',
          'Send home',
          () => confirm(),
        );
    });
  }
  async function showSettings(pane?: SettingsPane, focusCard?: SettingsCardTitle) {
    if (!connection.abilities.owner) {
      if (pane || !status.authorized || !connection.session) return;
      const { openSharedSettings } = await import('../ui/shared-settings');
      if (status.authorized && connection.session && !connection.abilities.owner) openSharedSettings();
      return;
    }
    [settingsUi, folderUi] = await Promise.all([settingsUi ?? import('../ui/settings'), folderUi ?? import('../ui/folder-browser')]);
    if (!live()) return;
    settingsUi.openSettings(net, { first: pane, focusCard, hireForSetup: hireForWorktreeSetup });
  }
  bindSettingsNavigation(net, showSettings);
  function hireForWorktreeSetup() {
    if (!live() || !store.currentFloor() || !connection.abilities.owner) return;
    const intended = status.floor;
    void (promptUi ? Promise.resolve(promptUi) : import('../ui/prompt')).then((loadedPrompt) => {
      promptUi = loadedPrompt;
      if (!live() || status.floor !== intended || !store.currentFloor()) return;
      promptUi.openSetupPrompt({ title: 'Set up worktrees' }, (floor, prompt, choices) => action({ t: 'worker.spawn', deskId: 'auto', kind: 'agent', requestFloor: floor, prompt, ...choices, worktree: true }, '', floor, 'Droid hired.'));
    });
  }
  async function openBoard(card?: string) {
    if (!connection.abilities.whiteboard) return;
    const intended = status.floor;
    const ui = await loadWhiteboard();
    if (live() && intended === status.floor && store.currentFloor()) ui.openWhiteboard(net, { ...(card ? { card } : {}), queueOffline: false, readOnly: !connection.abilities.work });
  }
  async function showBoard(kind: OfficeBoard, openWorker: (id: string) => void) {
    const intended = status.floor;
    boardsUi ??= await import('./boards');
    const floor = store.currentFloor();
    if (!live() || modalOpen() || !connection.abilities.owner || intended !== status.floor || !floor || floor.plain) return;
    boardsUi.openOfficeBoard(kind, connection, action, openWorker);
  }
  function route(msg: ServerMsg) {
    boardsUi?.routeBoardMessage(msg);
    void (terminal?.routeTerminalMessage(msg), whiteboard?.routeWhiteboardMessage(msg), promptUi?.routeWorktreeMessage(msg), addFloorUi?.routeAddFloorMessage(msg), folderUi?.routeFolderMessage(msg));
    changesUi?.routeChangesMessage(msg);
    if (msg.t === 'welcome') {
      const watching = changesUi?.openChangesFor();
      if (watching && store.workers.has(watching.workerId)) net.send({ t: 'changes.watch', ...watching });
    }
  }
  return {
    focusOnReturn,
    loadWhiteboard,
    loadTerminal,
    toBoard,
    showChanges,
    showBoard,
    showFloorOrder,
    addFloor,
    sendHome,
    showSettings,
    hireForWorktreeSetup,
    openBoard,
    route,
    get promptUi() {
      return promptUi;
    },
    set promptUi(ui: typeof promptUi) {
      promptUi = ui;
    },
  };
}
