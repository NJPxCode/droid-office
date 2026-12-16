import { creditsNote } from '../../../shared/factory-sessions';
import { ORCHESTRATOR_ID } from '../../../shared/mission-control';
import type { WorkerInfo } from '../../../shared/protocol';
import { teamSummary, workerTeams } from '../../../shared/team';
import { forkRefusal } from '../../../shared/worker-fork';
import { buildingAgent, missionLead, orchestratorBlocked } from '../../mission';
import { missionTeamLine } from '../../mission-office';
import type { Net } from '../../net';
import { store } from '../../state';
import { h, STATUS_LABEL } from '../dom';
import { openForkWorker } from '../fork-worker';
import { icon, orchestratorIcon } from '../icons';
import { restartOrchestrator } from '../orchestrator';
import { colorDot } from '../kit';
import { TERM_FONT_MAX, TERM_FONT_MIN } from '../term-font';
import { THREAD_TEXT_SIZES, type ThreadViewPrefs } from '../thread-view-prefs';
import { openTeammate } from './state';
function teamAround(w: WorkerInfo): { lead?: WorkerInfo; mates: WorkerInfo[]; summary?: string } {
  const agent = buildingAgent(store.missionControl, w.id);
  if (agent) return { mates: agent.team.flatMap((m) => store.workers.get(m.id) ?? []), summary: missionTeamLine(agent.team) };
  const building = missionLead(store.missionControl, w.lead);
  if (building) return { lead: building.worker, mates: [...store.workers.values()].filter((x) => x.lead === w.lead && x.id !== w.id) };
  const group = workerTeams(store.workers.values()).find((t) => t.lead.id === w.id || t.children.some((s) => s.id === w.id));
  const mates = group?.children.filter((s) => s.id !== w.id) ?? [];
  return { lead: group && group.lead.id !== w.id ? group.lead : undefined, mates, summary: teamSummary(mates) };
}
export type WorkerTerminalHeader = { element: HTMLElement; maximize: HTMLButtonElement | null; refresh(w: WorkerInfo): void; zoom(size: number | ThreadViewPrefs['textSize']): void };
export function createWorkerHeader(opts: { net: Net; workerId: string; info: WorkerInfo; viewSwitch: HTMLElement | null; onChanges?: () => void; onClose: () => void; onZoomBy: (dir: 1 | -1) => void }): WorkerTerminalHeader {
  const { net, workerId, info, viewSwitch, onChanges, onClose, onZoomBy } = opts;
  const title = h('h2');
  const sub = h('p.sub.reserved-subtitle');
  const pill = h('span.pill');
  const smaller = h('button.btn.icon', { type: 'button', onclick: () => onZoomBy(-1) }, 'A−');
  const bigger = h('button.btn.icon', { type: 'button', onclick: () => onZoomBy(1) }, 'A+');
  const zoom = h('span.seg.term-zoom', { role: 'group' }, smaller, bigger);
  const maximize = viewSwitch ? h('button.btn.icon.term-maximize', { type: 'button', title: 'Maximize thread', 'aria-label': 'Maximize thread' }, icon('maximize')) : null;
  const changes = onChanges && !info.ssh ? h('button.btn', { type: 'button', title: 'What this worker changed: files, diff and commit (C at the desk)', onclick: () => void (onChanges(), onClose()) }, '🌿 Changes') : null;
  const fork = info.kind === 'agent' && info.deskId ? h('button.btn', { type: 'button', onclick: () => openForkWorker(net, workerId) }, 'Fork') : null;
  const restart = workerId === ORCHESTRATOR_ID ? h('button.btn', { type: 'button', title: 'End its session and start a fresh one. Its team stays its team.', onclick: () => restartOrchestrator(net) }, 'Restart') : null;
  const close = h('button.btn.icon.close', { title: 'Leave terminal (Shift+Esc or Ctrl+]) · Esc goes to the terminal', 'aria-label': 'Close', onclick: () => onClose() }, '✕');
  const orchestratorMark = info.id === ORCHESTRATOR_ID ? orchestratorIcon(11) : undefined;
  const mark = orchestratorMark ? h('span.dash-mission-mark.sm', { 'aria-hidden': 'true' }, orchestratorMark) : colorDot(info.color);
  const element = h('header', {}, mark, h('div.titles', {}, h('div.term-title', {}, title, pill), sub), h('div.actions', {}, viewSwitch, zoom, changes, fork, restart, maximize), close);
  return {
    element,
    maximize,
    refresh(w: WorkerInfo) {
      if (orchestratorMark) {
        const blocked = !!orchestratorBlocked(store.missionControl);
        void ((mark.dataset.status = blocked ? 'blocked' : w.status), orchestratorMark.classList.toggle('static', blocked));
      }
      const engine = w.kind !== 'agent' ? null : 'Droid';
      void ((title.textContent = [engine, w.name].filter(Boolean).join(' · ')), (title.title = title.textContent));
      sub.textContent = [
        w.task?.name ?? w.title,
        w.forkedFrom && `Fork of ${w.forkedFrom.name}`,
        w.worktree && `🌿 ${w.worktree.branch}`,
        w.ssh && `☁ ${w.ssh.computerName}${w.ssh.cwd ? ` · ${w.ssh.cwd}` : ''}`,
        creditsNote(store.factory.sessions, w.sessionId),
        w.repos?.length && `🗂️ ${[w.worktree?.path.split(/[\\/]/).pop(), ...w.repos.map((r) => r.name)].join(' + ')}`,
      ]
        .filter(Boolean)
        .join(' · ');
      void ((sub.title = sub.textContent), (pill.className = `pill ${w.status}`), (pill.textContent = STATUS_LABEL[w.status] ?? w.status));
      if (restart) restart.disabled = !net.up;
      if (fork) {
        const why = forkRefusal(w);
        void ((fork.disabled = !net.up || !!why), (fork.title = why ?? 'Fork this conversation and its files into an independent worker'));
      }
    },
    zoom(size: number | ThreadViewPrefs['textSize']) {
      const thread = typeof size !== 'number';
      const view = thread ? 'thread' : 'terminal';
      zoom.setAttribute('aria-label', thread ? 'Thread text size' : 'Terminal text size');
      zoom.title = thread ? `Thread text size: ${size.toUpperCase()}` : `Text size ${size} px`;
      smaller.setAttribute('aria-label', (smaller.title = `Smaller ${view} text`));
      bigger.setAttribute('aria-label', (bigger.title = `Bigger ${view} text`));
      smaller.disabled = thread ? size === THREAD_TEXT_SIZES[0] : size <= TERM_FONT_MIN;
      bigger.disabled = thread ? size === THREAD_TEXT_SIZES.at(-1) : size >= TERM_FONT_MAX;
    },
  };
}
export function createTeamStrip(hideTeam?: boolean) {
  const element = h('div.term-team.chips.hidden', { role: 'group', 'aria-label': 'Team' });
  let teamKey = '';
  const paint = (w: WorkerInfo) => {
    if (hideTeam) return;
    const { lead, mates, summary } = teamAround(w);
    const chipKey = (x: WorkerInfo | undefined) => (x ? `${x.id}:${x.name}:${x.status}:${x.acked}:${x.title ?? ''}` : '');
    const key = [summary ?? '', chipKey(lead), ...mates.map(chipKey)].join('|');
    if (key === teamKey) return;
    teamKey = key;
    const chip = (x: WorkerInfo) =>
      h(
        'button.chip.team-chip',
        { type: 'button', title: `Open ${x.name}'s terminal${x.title ? `: ${x.title}` : ''}`, onclick: () => openTeammate(x.id) },
        colorDot(x.color),
        h('span.team-chip-name', {}, x.name),
        h('span.pill', { class: x.status }, STATUS_LABEL[x.status] ?? x.status),
      );
    element.classList.toggle('hidden', !lead && !mates.length);
    if (lead) element.replaceChildren(h('span.term-team-label', {}, 'Subagent of'), chip(lead), ...(mates.length ? [h('span.term-team-label', {}, 'with'), ...mates.map(chip)] : []));
    else element.replaceChildren(h('span.term-team-label', {}, summary ?? ''), ...mates.map(chip));
  };
  return { element, paint };
}
export function createShellHeader(opts: { where: string; onClose: () => void; onZoomBy: (dir: 1 | -1) => void }) {
  const title = h('h2', {}, 'Shell');
  const sub = h('p.sub', {}, opts.where);
  const pill = h('span.pill', {}, 'shell');
  const smaller = h('button.btn.icon', { type: 'button', title: 'Smaller text', 'aria-label': 'Smaller terminal text', onclick: () => opts.onZoomBy(-1) }, 'A−');
  const bigger = h('button.btn.icon', { type: 'button', title: 'Bigger text', 'aria-label': 'Bigger terminal text', onclick: () => opts.onZoomBy(1) }, 'A+');
  const zoom = h('span.seg.term-zoom', { role: 'group', 'aria-label': 'Terminal text size' }, smaller, bigger);
  const closeBtn = h('button.btn.icon.close', { title: 'Leave terminal (Shift+Esc or Ctrl+]) · Esc goes to the terminal', 'aria-label': 'Close', onclick: () => opts.onClose() }, '✕');
  const element = h('header', {}, colorDot('#8d99ae'), h('div.titles', {}, h('div.term-title', {}, title, pill), sub), h('div.actions', {}, zoom), closeBtn);
  const paintZoom = (px: number) => void (smaller.toggleAttribute('disabled', px <= TERM_FONT_MIN), bigger.toggleAttribute('disabled', px >= TERM_FONT_MAX), (zoom.title = `Text size ${px} px`));
  return { element, paintZoom };
}
