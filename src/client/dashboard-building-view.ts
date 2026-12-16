import type { MissionControlState } from '../shared/mission-control';
import { STATUS_MARK_WORD, statusMark } from '../shared/status';
import { type BuildingWorkerRow, buildingCounts, repoBesideFloor } from './dashboard-building';
import { reconcileChildren, todoMeter } from './dashboard-roster';
import { statusIcon, workerDot } from './dashboard-pane';
import { orchestratorBlocked } from './mission';
import { h } from './ui/dom';
import { grokBotLogo, icon, orchestratorIcon } from './ui/icons';
import { modelBadgeNode } from './ui/models';
type BuildingViewState = { rows: BuildingWorkerRow[]; labelsOn: boolean; live: boolean; canHire: boolean; busy: ReadonlySet<string>; mission?: MissionControlState; work: boolean };
export function createBuildingView(host: { open(row: BuildingWorkerRow): void; dismiss(row: BuildingWorkerRow): void; workspace(): void; hire(): void }) {
  let state: BuildingViewState;
  const nodes = new Map<string, { button: HTMLButtonElement; dismiss: HTMLButtonElement; item: HTMLElement; key: string }>();
  const heading = h('h1', { id: 'all-workers-heading', tabindex: '-1' }, 'Crew deck');
  const back = h('button.btn.ghost.sm', { type: 'button', onclick: host.workspace }, icon('back', 14), 'Workspace');
  const hire = h('button.btn.primary', { type: 'button', 'data-tel': 'worker.hire.open', onclick: host.hire }, icon('plus', 14), 'Hire Droid');
  const result = h('p.dash-building-result', { role: 'status', 'aria-atomic': 'true' });
  const tally = h('span.dash-building-tally');
  const list = h('div.dash-building-list', { role: 'list', 'aria-label': 'All workers' });
  const empty = h('div.empty-state.dash-building-empty');
  const el = h(
    'main.dash-building',
    { id: 'all-workers', 'aria-labelledby': 'all-workers-heading', hidden: true },
    h('div.dash-building-inner', {}, h('div.dash-building-nav', {}, back, hire), h('header.dash-building-head', {}, h('div', {}, heading, result), tally), list, empty),
  );
  list.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (!(event.target instanceof HTMLButtonElement)) return;
    const cards = [...list.children];
    const at = cards.indexOf(event.target.parentElement!);
    if (at < 0) return;
    const columns = getComputedStyle(list).gridTemplateColumns.split(' ').length;
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, ArrowDown: at + columns, ArrowUp: at - columns, Home: 0, End: cards.length - 1 }[event.key];
    if (next === undefined) return;
    void (event.preventDefault(), cards[Math.max(0, Math.min(cards.length - 1, next))]?.querySelector<HTMLButtonElement>('.dash-building-worker')?.focus());
  });
  function update(next: BuildingViewState) {
    state = next;
    const focused = document.activeElement instanceof HTMLButtonElement && list.contains(document.activeElement) ? document.activeElement : undefined;
    const focusedIndex = focused ? [...list.children].indexOf(focused.parentElement!) : -1;
    const { all, needs_input: waiting } = buildingCounts(state.rows);
    const floors = new Set(state.rows.map((r) => r.floorId)).size;
    const message = `${all} worker${all === 1 ? '' : 's'}${all ? ` across ${floors} floor${floors === 1 ? '' : 's'}` : ''}${state.live ? '' : ' · Reconnecting, actions unavailable'}`;
    if (result.textContent !== message) result.textContent = message;
    void ((tally.hidden = !waiting), (tally.textContent = `${waiting} ${waiting === 1 ? 'worker needs' : 'workers need'} you`), (hire.hidden = !state.work), (hire.disabled = !state.live || !state.canHire));
    hire.title = state.canHire ? 'Hire a Droid on the current floor' : 'Choose a project floor above to hire a Droid';
    const content: HTMLElement[] = [];
    for (const row of state.rows) {
      const w = row.worker;
      let node = nodes.get(w.id);
      if (!node) {
        const button = h('button.dash-building-worker', {
          type: 'button',
          'data-tel': 'worker.open',
          'data-worker': w.id,
          onclick: () => {
            const current = state.rows.find((r) => r.worker.id === w.id);
            if (state.live && current) host.open(current);
          },
        });
        const dismiss = h(
          'button.btn.sm.ghost.dash-building-dismiss',
          {
            type: 'button',
            onclick: () => {
              const current = state.rows.find((r) => r.worker.id === w.id);
              if (state.live && state.work && current?.kind === 'desk' && !state.busy.has(w.id)) host.dismiss(current);
            },
          },
          icon('home', 14),
          'Dismiss',
        );
        void ((node = { button, dismiss, item: h('div.dash-building-card', { role: 'listitem' }, button, dismiss), key: '' }), nodes.set(w.id, node));
      }
      content.push(node.item);
      const { button, dismiss } = node;
      void ((button.disabled = !state.live), (dismiss.hidden = !state.work || row.kind !== 'desk'), (dismiss.disabled = !state.live || state.busy.has(w.id)));
      void (dismiss.setAttribute('aria-label', `Dismiss ${w.name} on ${row.floorName}`), (dismiss.title = w.worktree ? `Dismiss ${w.name} and choose what to do with the worktree` : `Dismiss ${w.name}`));
      const bot = row.kind === 'bot';
      const blocked = row.kind === 'orchestrator' ? orchestratorBlocked(state.mission) : undefined;
      const mark = statusMark(w.status, w.acked, !!blocked);
      const subject = w.task?.name?.trim() || w.title?.trim() || w.prompt?.trim() || (w.kind === 'shell' ? 'Shell session' : bot ? 'External bot' : 'Waiting for a task');
      const summary = state.labelsOn && w.task?.generated ? w.task.summary?.trim() : undefined;
      const blocker = blocked || (w.lost ? 'Worktree missing' : w.cloud?.error) || (w.status === 'needs_input' ? w.activity : undefined);
      const model = w.activeModel ?? w.model;
      const effort = w.activeEffort ?? w.effort;
      const context = [row.leadName ? `Subworker of ${row.leadName}` : undefined, repoBesideFloor(row), w.worktree?.branch, w.cloud?.computerName].filter(Boolean).join(' · ');
      const key = JSON.stringify([w.name, w.color, mark, subject, summary, blocker, model, effort, w.kind, w.todos, row.floorName, context, row.grokBot, row.kind]);
      if (node.key === key) continue;
      void ((node.key = key), button.classList.toggle('needs-you', !bot && mark === 'needs_you'));
      const status = STATUS_MARK_WORD[mark];
      const engine = w.kind === 'shell' ? 'Shell' : bot ? (row.grokBot ? 'Webhook push' : 'Runs externally') : modelBadgeNode(model, effort);
      const identity = row.kind === 'orchestrator' ? orchestratorIcon(14, { animated: !blocked }) : row.grokBot ? grokBotLogo(16) : workerDot(w, true);
      button.replaceChildren(
        h(
          'span.dash-building-main',
          {},
          h('span.dash-building-cardhead', {}, h('span.dash-building-status', { 'data-mark': mark }, h('span', { 'aria-hidden': 'true' }, statusIcon(mark, 15)), status), icon('arrow', 16)),
          h('strong.dash-building-subject', {}, subject),
          summary ? h('span.dash-building-update', {}, summary) : null,
          blocker && blocker !== summary && blocker !== subject ? h('span.dash-building-blocker', {}, blocker) : null,
          w.kind !== 'shell' && w.todos?.total ? todoMeter(w.todos) : null,
          h('span.dash-building-byline', {}, identity, h('span', {}, w.name), h('span', { 'aria-hidden': 'true' }, '/'), h('span', {}, row.floorName)),
          context ? h('span.dash-building-context', {}, context) : null,
        ),
        ...(engine ? [h('span.dash-building-model', {}, engine)] : []),
      );
    }
    const ids = new Set(state.rows.map((r) => r.worker.id));
    for (const id of nodes.keys()) if (!ids.has(id)) nodes.delete(id);
    reconcileChildren(list, content);
    if (focused) {
      const fallback = content[Math.min(focusedIndex, content.length - 1)]?.querySelector<HTMLButtonElement>('.dash-building-worker:enabled');
      const target = focused.isConnected && !focused.disabled && !focused.hidden ? focused : (fallback ?? heading);
      if (document.activeElement !== target) target.focus({ preventScroll: true });
    }
    void ((list.hidden = !all), (empty.hidden = !!all));
    if (!all) {
      const description = !state.live
        ? 'The roster will update when the office reconnects.'
        : state.work === false
          ? 'Workers from every shared floor appear here.'
          : state.canHire
            ? 'Hire a Droid on your current floor to get started.'
            : 'Choose a project floor above to hire a Droid.';
      empty.replaceChildren(h('img', { src: '/factory-glyph.svg', alt: '', width: 32, height: 32 }), h('b', {}, state.live ? 'No workers in the building yet' : 'Waiting for the office'), h('p', {}, description));
    }
  }
  return { el, update, focus: () => heading.focus({ preventScroll: true }) };
}
