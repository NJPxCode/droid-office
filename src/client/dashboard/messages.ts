import { DASHBOARD_FLOOR_KEY } from '../browser-session';
import type { dashboardChat } from '../dashboard-chat';
import { connectWhiteboard, store } from '../state';
import { closeAllModals, toast } from '../ui/dom';
import type { DashboardConnection } from './connection';
import type { createDashboardDialogs } from './dialogs';
import type { createDashboardPresenter } from './present';
import { remember } from './storage';
import type { DashboardWorkspace } from './workspace';

interface MessageOptions {
  connection: DashboardConnection;
  workspace: DashboardWorkspace;
  chat: ReturnType<typeof dashboardChat>;
  presenter: ReturnType<typeof createDashboardPresenter>;
  routeDialogs: ReturnType<typeof createDashboardDialogs>['route'];
  paint(): void;
  schedulePaint(): void;
  followLink(): void;
}

export function bindDashboardMessages({ connection, workspace, chat, presenter, routeDialogs, paint, schedulePaint, followLink }: MessageOptions) {
  const { net, status, navigation } = connection;
  connectWhiteboard((msg) => net.send(msg));
  net.onStatus((up) => {
    store.whiteboard.status(up);
    if (!up) {
      chat.reset();
      status.fresh = false;
      status.switching = false;
      navigation.arrive();
    }
    paint();
  });
  net.onMessage((msg) => {
    if (msg.t === 'welcome') connection.adoptWelcome(msg.guest);
    const entering = msg.t === 'welcome' || msg.t === 'floor.enter';
    if (entering) {
      chat.reset();
      status.fresh = true;
      status.switching = false;
      navigation.arrive();
      if (status.floor && status.floor !== msg.floor) {
        closeAllModals();
        presenter.onFloorChange(msg.floor ?? '');
      }
      status.floor = msg.floor ?? '';
      remember(DASHBOARD_FLOOR_KEY, status.floor);
      if (msg.arrival?.removed) status.notice = 'The floor you were on was removed. This is the office’s current floor.';
    }
    store.apply(msg);
    if (msg.t === 'chat.snapshot' || msg.t === 'chat.owner' || msg.t === 'chat.message' || msg.t === 'chat.presence') {
      chat.receive(msg, store.floors.find((f) => f.id === status.floor)?.name ?? 'Floor');
      return;
    }
    if (msg.t === 'worker.remove' && msg.workerId === connection.abilities.worker) chat.reset();
    if (msg.t === 'whiteboard.present') presenter.receive(msg);
    routeDialogs(msg);
    if (entering) {
      if (workspace.floor !== status.floor) workspace.loadWorkspace(status.floor);
      else for (const p of workspace.panes) p?.reattach();
      paint();
    }
    if (msg.t === 'toast') {
      toast(msg.text, msg.level);
      if (status.switching && msg.level !== 'info') {
        navigation.clear();
        status.switching = false;
        status.notice = msg.text;
        paint();
      }
    }
    if (entering || msg.t === 'floors' || msg.t === 'worker.update' || (msg.t === 'whiteboard' && msg.update.kind === 'snapshot')) followLink();
  });
  for (const topic of ['floors', 'workers', 'building', 'pulls', 'whiteboard', 'project', 'missionControl', 'workerLabels'] as const) store.on(topic, schedulePaint);
  store.on('whiteboard', () => presenter.onBoardUpdate());
  store.on('subagents', () => presenter.onSubagentsChange());
  store.on('screens', (changedId) => {
    if (document.hidden) return;
    for (const p of workspace.panes) if (!changedId || p?.workerId() === changedId) p?.paintQuestion();
    workspace.schedulePreviews();
  });
}
