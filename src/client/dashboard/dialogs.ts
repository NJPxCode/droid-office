import type { ClientMsg, ServerMsg, WorkerInfo } from '../../shared/protocol';
import { sshSendHomeCopy } from '../../shared/factory-cloud';
import { resolveSettingsPane, type SettingsPane } from '../../shared/settings-nav';
import { forgeVars } from '../../shared/prompts';
import { INCLUDE_FILE, SETUP_FILE, describeSetup } from '../../shared/worktree-setup';
import { store } from '../state';
import { modalOpen, toast } from '../ui/dom';
import { OPEN_SETTINGS_EVENT } from '../ui/model-picker';
import { officePrompt } from '../ui/prompts';
import type { DashboardConnection } from './connection';
import type { OfficeBoard } from './boards';
export type WorkerAction = (msg: ClientMsg, id?: string, intendedFloor?: string, done?: string, targetPane?: number) => Promise<string | undefined>;
type DialogOptions = {
  connection: DashboardConnection;
  nativeCompanion: boolean;
  action: WorkerAction;
  canDismiss(id: string, floor: string): boolean;
  goFloor(id: string): void;
  openBesideHere(id: string): void;
  onCardOpened?(card: string): void;
};
export function warn(error: string | undefined) {
  if (error) toast(error, 'warn');
}
export function createDashboardDialogs({ connection, nativeCompanion, action, canDismiss, goFloor, openBesideHere, onCardOpened }: DialogOptions) {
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
    if (!terminal) void ((terminal = await import('../ui/terminal')), terminal.onOpenTeammate((mate) => openBesideHere(mate)));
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
          ask: () => net.send({ t: 'worker.worktree', workerId: w.id }),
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
  async function showSettings(pane?: SettingsPane) {
    if (!connection.abilities.owner) {
      if (pane || !status.authorized || !connection.session) return;
      const { openSharedSettings } = await import('../ui/shared-settings');
      if (status.authorized && connection.session && !connection.abilities.owner) openSharedSettings();
      return;
    }
    [settingsUi, folderUi] = await Promise.all([settingsUi ?? import('../ui/settings'), folderUi ?? import('../ui/folder-browser')]);
    if (!live()) return;
    settingsUi.openSettings(net, { surface: nativeCompanion ? 'mac-companion' : 'companion', first: pane, hireForSetup: hireForWorktreeSetup });
  }
  window.addEventListener(OPEN_SETTINGS_EVENT, (e) => {
    const pane = resolveSettingsPane((e as CustomEvent<{ pane?: string }>).detail?.pane);
    const tab = pane && document.getElementById(`settings-tab-${pane}`);
    if (tab) tab.click();
    else void showSettings(pane);
  });
  function hireForWorktreeSetup() {
    if (!live() || !store.currentFloor() || !connection.abilities.owner) return;
    const intended = status.floor;
    const now = store.worktreeSetup ? describeSetup(store.worktreeSetup.resolved) : 'runs what the office detects from its lockfiles';
    void (promptUi ? Promise.resolve(promptUi) : import('../ui/prompt')).then((loadedPrompt) => {
      promptUi = loadedPrompt;
      if (!live() || status.floor !== intended || !store.currentFloor()) return;
      promptUi.openPrompt({
        title: 'Set up worktrees',
        subtitle: 'A worker writes this repository’s worktree setup, tests it, and opens a pull request with it. Pick its model, edit the task if you like, then hire.',
        initial: officePrompt('worktree.setup', { file: SETUP_FILE, include: INCLUDE_FILE, now, ...forgeVars(store.project?.forge) }),
        submitLabel: 'Hire & start',
        modelOption: true,
        worktreeOption: true,
        worktreeChecked: true,
        floor: intended,
        imagesOption: true,
        onSubmit: (text, opts) => action({ t: 'worker.spawn', deskId: 'auto', kind: 'agent', prompt: text, ...opts }, '', intended, 'Droid hired.'),
      });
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
    loadWhiteboard,
    loadTerminal,
    toBoard,
    showChanges,
    showBoard,
    showFloorOrder,
    addFloor,
    sendHome,
    showSettings,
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
