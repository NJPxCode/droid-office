import { normalizeRepo } from '../../shared/floors';
import { nextFreeSeat } from '../../shared/layout';
import type { ServerMsg } from '../../shared/protocol';
import { store } from '../state';
import { askFromBoard } from '../ui/ask';
import { openBoard } from '../ui/boards';
import { closeAllModals, toast } from '../ui/dom';
import { openCiWindow } from '../ui/factory-ci';
import { routeJiraMessage } from '../ui/jira';
import { openPipelines, routePipelinesMessage } from '../ui/pipelines';
import { routePullMessage } from '../ui/pull';
import type { DashboardConnection } from './connection';
import { warn, type WorkerAction } from './dialogs';

export type OfficeBoard = 'ci' | 'issues' | 'pulls' | 'pipelines' | 'jira';

export function routeBoardMessage(msg: ServerMsg) {
  void (routePullMessage(msg), routePipelinesMessage(msg), routeJiraMessage(msg));
}

export function openOfficeBoard(kind: OfficeBoard, connection: DashboardConnection, action: WorkerAction, openWorker: (id: string) => void) {
  const { net, status } = connection;
  const floor = status.floor;
  if (kind === 'ci') {
    const repo = normalizeRepo(store.project?.remote);
    openCiWindow({ floorRepo: repo?.split('/').length === 2 ? repo : undefined });
    return;
  }
  if (kind === 'pipelines') return openPipelines(net);
  function send(title: string, text: { initial?: string; context?: string }, issue?: number) {
    const desk = nextFreeSeat((id) => !!store.workerAtDesk(id))?.id ?? null;
    askFromBoard(title, text, desk, async (prompt, to, worktree, model, effort, repos, images) => {
      // The workspace must no longer be inert when a successful hire opens its pane.
      closeAllModals();
      const error = to
        ? await action({ t: 'worker.prompt', workerId: to, prompt, issue, images }, to, floor)
        : await action({ t: 'worker.spawn', kind: 'agent', deskId: desk ?? 'auto', prompt, worktree, model, effort, issue, repos, images }, '', floor);
      if (error) return warn(error);
      if (to && floor === status.floor) openWorker(to);
    });
  }
  openBoard(
    kind === 'pulls' ? 'pulls' : 'issues',
    net,
    {
      assign: (prompt, title, issue) => send(title, { initial: prompt }, issue),
      ask: (context, title) => send(title, { context }),
      goToDesk: (desk) => {
        const worker = store.workerAtDesk(desk);
        if (!worker) return toast('That desk is now empty.', 'warn');
        void (closeAllModals(), openWorker(worker.id));
      },
    },
    kind === 'jira' ? 'jira' : 'issues',
  );
}
