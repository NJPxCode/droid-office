import type { WorkerInfo } from '../shared/protocol';
import { ORCHESTRATOR_ID, missionAgent } from '../shared/mission-control';
import { isAsleep, needsOwnerInput } from '../shared/status';
import { changedCount } from './ui/whiteboard-view';
import { WHITEBOARD_PANE_ID } from './dashboard-workspace';
import { botLine, orchestratorBlocked, orchestratorLine } from './mission';
import { orchestratorAwake } from './mission-office';
import { store } from './state';
import { h } from './ui/dom';
import { onThreadViewPrefs, threadViewPrefs } from './ui/thread-view-prefs';
import { grokBotLogo, icon, orchestratorIcon } from './ui/icons';
import { modelBadgeNode } from './ui/models';
import { doingLine, workerKind as kind } from './worker-words';
import { createPaneActions } from './dashboard-pane/actions';
import { createPaneContent } from './dashboard-pane/content';
import { bindPaneGestures } from './dashboard-pane/gestures';
import { createPaneQuestion } from './dashboard-pane/question';
import { workerDot, workerStatusIcon } from './dashboard-pane/status';
import { createTeamNavigation } from './dashboard-pane/team';
import type { Pane, PaneHost, PaneMode, PaneState } from './dashboard-pane/types';
import type { WorkerThread } from './ui/worker-thread';
export { WORKER_MIME } from './dashboard-pane/gestures';
export { statusDot, statusIcon, workerDot, workerStatusIcon } from './dashboard-pane/status';
export type { Pane, PaneHost, PaneMode, PaneState } from './dashboard-pane/types';
export function createPane(host: PaneHost, index: number): Pane {
  const works = host.work?.() !== false;
  const owns = host.owner?.() !== false;
  const pinned = host.pinned?.() === true;
  const tty = host.tty?.() !== false;
  const badge = h('span.dash-pane-no', { title: 'Drag to swap panes' }, String(index + 1));
  const who = h('span.dash-pane-who');
  const name = h('span.dash-pane-name');
  const task = h('span.dash-pane-task');
  const model = h('span.dash-pane-model');
  const state = h('span.dash-pane-state');
  const context = h('span.dash-pane-context', { role: 'meter', 'aria-label': 'Context used', 'aria-valuemin': 0, 'aria-valuemax': 100, hidden: true });
  const views = h('div.seg.dash-pane-views', { role: 'group' });
  const flip = h('button.btn.icon.sm.ghost.dash-pane-flip', { type: 'button' });
  const actions = h('div.dash-pane-actions', { role: 'group', 'aria-label': 'Worker actions' });
  const findShortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘F' : 'Ctrl+Shift+F';
  const findLabel = `Find in terminal (${findShortcut})`;
  const findBtn = h('button.btn.icon.sm.ghost.dash-pane-find', { type: 'button', title: findLabel, 'aria-label': findLabel, 'aria-pressed': 'false', onclick: () => content.toggleFind() }, icon('search', 14));
  const setFindOpen = (open: boolean) => void (findBtn.classList.toggle('on', open), findBtn.setAttribute('aria-pressed', String(open)));
  const maxBtn = h('button.btn.icon.sm.ghost', { type: 'button', 'data-tel': 'pane.maximize', onclick: () => host.toggleMax(index) });
  const closeBtn = h('button.btn.icon.sm.ghost.dash-pane-close', { type: 'button', 'data-tel': 'pane.close', 'aria-label': 'Close pane', title: 'Close pane', onclick: () => host.close(index) }, icon('x', 14));
  const teamNav = h('nav.dash-team-nav', { 'aria-label': 'Worker team', hidden: true });
  const head = h('header.dash-pane-head', {}, badge, who, h('span.dash-pane-titles', {}, name, task, model), context, state, views, flip, actions, maxBtn, closeBtn);
  const question = h('section.dash-question', { 'aria-label': 'Question requiring input', hidden: true });
  const stage = h('div.dash-stage');
  const body = h('div.dash-pane-body', {}, question, stage);
  const drop = h('div.dash-pane-drop', { 'aria-hidden': 'true' }, h('span', {}, 'Drop to open here'));
  const el = h('section.dash-pane', {}, head, teamNav, body, drop);
  let id = '';
  let disposed = false;
  let headKey = '';
  const slot = () => index;
  const workerId = () => id;
  const questions = createPaneQuestion(
    host,
    question,
    stage,
    works,
    tty,
    workerId,
    (): PaneMode | '' => content.mode(),
    (): WorkerThread | undefined => content.thread(),
  );
  const content = createPaneContent({ host, works, owns, pinned, tty, slot, workerId, disposed: () => disposed, question, paintQuestion: questions.paint, closeQuestion: questions.close, setFindOpen, head, el, body, stage });
  const paintTeam = createTeamNavigation(host, teamNav, pinned, slot);
  const paneActions = createPaneActions(host, actions, findBtn, works, owns);
  bindPaneGestures(host, el, badge, pinned, slot, content.mode, () => pane.focusContent());
  function reset(next: string) {
    void (content.reset(), (id = next), (headKey = ''), paneActions.reset(), questions.reset(next));
  }
  function headLine(w: WorkerInfo) {
    if (w.id === ORCHESTRATOR_ID) return orchestratorBlocked(host.mission()) ? 'Can’t start yet' : orchestratorLine(host.mission());
    const bot = w.remote ? missionAgent(host.mission(), w.id) : undefined;
    return bot ? botLine(bot) : (w.task?.name ?? w.title ?? doingLine(w));
  }
  let shownPercent: number | undefined;
  function paintContext(w?: WorkerInfo) {
    const percent = w && !isAsleep(w.status) && host.live() && threadViewPrefs().showContext ? w.contextPercent : undefined;
    if (shownPercent === percent) return;
    shownPercent = percent;
    context.hidden = percent === undefined;
    if (percent === undefined) return;
    context.setAttribute('aria-valuenow', String(percent));
    context.title = `Context used · ${percent}%`;
    context.textContent = `${percent}%`;
    context.style.setProperty('--used', context.textContent);
    context.classList.toggle('high', percent >= 90);
  }
  const offContext = onThreadViewPrefs(() => paintContext(host.worker(id)));
  function paintHead(s: PaneState) {
    const w = s.worker;
    const mode = content.mode();
    const isBoard = !!s.whiteboard;
    const b = isBoard && host.floor() ? store.whiteboard.board(host.floor()) : null;
    const boardCards = b?.cards.length ?? -1;
    const boardUnread = works ? changedCount(b) : 0;
    const local = !!w && !w.cloud && !w.ssh && !w.remote;
    const threaded = mode === 'thread';
    const bot = w?.remote ? missionAgent(host.mission(), w.id) : undefined;
    const blocked = w?.id === ORCHESTRATOR_ID && !!orchestratorBlocked(host.mission());
    const toggles = tty && local && w.kind === 'agent' && (w.id !== ORCHESTRATOR_ID || !!orchestratorAwake(host.mission()));
    const key = JSON.stringify([
      w && [w.id, w.name, w.color, w.status, w.acked, w.lead, bot?.grokBot, blocked, headLine(w), w.activeModel ?? w.model, w.activeEffort ?? w.effort],
      isBoard ? [boardCards, boardUnread] : null,
      toggles,
      mode,
      s.maximized,
      s.canMaximize,
      host.live(),
    ]);
    paintContext(w);
    if (key === headKey) return;
    void ((headKey = key), el.setAttribute('aria-label', isBoard ? `Pane ${index + 1}: Whiteboard` : w ? `Pane ${index + 1}: ${w.name}` : `Pane ${index + 1}: empty`), (badge.draggable = (isBoard || !!w) && !pinned));
    void ((badge.title = pinned ? '' : 'Drag to swap panes'), (closeBtn.hidden = (!isBoard && !w) || pinned), (maxBtn.hidden = !s.canMaximize), maxBtn.replaceChildren(icon(s.maximized ? 'minimize' : 'maximize', 13)));
    void (maxBtn.setAttribute('aria-label', s.maximized ? 'Restore layout' : 'Maximize pane'), (maxBtn.title = `${s.maximized ? 'Restore layout' : 'Maximize pane'} (⌘ ↵)`));
    if (isBoard) {
      void (who.replaceChildren(icon('board', 14)), (name.textContent = 'Whiteboard'), (name.title = 'The floor’s Whiteboard'));
      const summary = boardCards >= 0 ? `${boardCards} card${boardCards === 1 ? '' : 's'}${boardUnread ? ` · ${boardUnread} unread` : ''}` : '';
      void ((task.textContent = summary), (task.title = summary), model.replaceChildren(), state.replaceChildren(), (views.hidden = flip.hidden = true));
      return;
    }
    if (!w) {
      void (who.replaceChildren(), (name.textContent = 'Empty pane'), (task.textContent = ''), model.replaceChildren(), state.replaceChildren(), (views.hidden = flip.hidden = true));
      return;
    }
    who.replaceChildren(
      w.id === ORCHESTRATOR_ID
        ? h('span.dash-mission-mark.sm', { 'data-status': blocked ? 'blocked' : w.status, 'aria-hidden': 'true' }, orchestratorIcon(11, { animated: !blocked }), workerDot(w, true))
        : bot?.grokBot
          ? h('span.dash-mission-mark.sm', { 'data-status': w.status, 'aria-hidden': 'true' }, grokBotLogo(16), workerDot(w, true))
          : workerDot(w, true),
    );
    void ((name.textContent = w.name), (name.title = `${w.name} · ${kind(w)}`));
    const doing = headLine(w);
    void ((task.textContent = doing), (task.title = doing));
    const engine = w.kind === 'agent' ? modelBadgeNode(w.activeModel ?? w.model, w.activeEffort ?? w.effort) : kind(w);
    void (model.replaceChildren(...(engine ? [engine] : [])), state.replaceChildren(workerStatusIcon(w, 16, blocked)), (views.hidden = flip.hidden = !toggles), views.setAttribute('aria-label', `${w.name} view`));
    views.replaceChildren(
      ...(['thread', 'terminal'] as const).map((value) =>
        h(
          'button',
          {
            type: 'button',
            'data-tel': `worker.${value}`,
            class: `btn sm ${(threaded ? 'thread' : 'terminal') === value ? 'on' : ''}`,
            'aria-pressed': String((threaded ? 'thread' : 'terminal') === value),
            onclick: () => host.setView(w.id, value),
          },
          value === 'thread' ? 'Thread' : 'TTY',
        ),
      ),
    );
    void (flip.replaceChildren(icon(threaded ? 'terminal' : 'message', 14)), flip.setAttribute('aria-label', threaded ? 'Show raw terminal' : 'Show thread'), (flip.title = flip.getAttribute('aria-label') ?? ''));
    flip.dataset.tel = threaded ? 'worker.terminal' : 'worker.thread';
    flip.onclick = () => host.setView(w.id, threaded ? 'terminal' : 'thread');
  }
  const pane: Pane = {
    get index() {
      return index;
    },
    move(next) {
      if (next === index) return;
      void ((index = next), (badge.textContent = String(index + 1)), (headKey = ''), content.invalidatePosition());
    },
    el,
    workerId: () => id,
    mode: () => content.mode() || 'empty',
    update(s) {
      if (disposed) return;
      const w = s.worker;
      void (el.classList.toggle('focused', s.focused), el.classList.toggle('maximized', s.maximized), el.classList.toggle('covered', s.covered), el.classList.toggle('attn', !!w && needsOwnerInput(w)));
      void (el.toggleAttribute('inert', s.covered), (badge.title = `Pane ${index + 1}`));
      const nextId = s.whiteboard ? WHITEBOARD_PANE_ID : (w?.id ?? '');
      const boardFloor = content.boardFloor();
      if (nextId !== id || (boardFloor !== undefined && boardFloor !== host.floor())) reset(nextId);
      void (content.update(s), paintHead(s), paintTeam(w), paneActions.paint(w, content.mode()), content.paint(s));
    },
    paintQuestion: questions.paint,
    answerQuestion: questions.answer,
    paintPreview: content.paintPreview,
    focusContent: content.focusContent,
    showBoardGrid: content.showBoardGrid,
    boardCard: content.boardCard,
    boardPresented: content.boardPresented,
    presentBoardCard: content.presentBoardCard,
    restoreBoardCard: content.restoreBoardCard,
    dispose() {
      if (disposed) return;
      void (offContext(), content.teardown(), (disposed = true), el.remove());
    },
  };
  return pane;
}
