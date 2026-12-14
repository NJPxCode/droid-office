import type { WorkerInfo } from '../../shared/protocol';
import type { MissionAgent, MissionTeamMember } from '../../shared/mission-control';
import { workerTeams } from '../../shared/team';
import { buildingAgent, missionLead } from '../mission';
import { store } from '../state';
import { h, STATUS_LABEL } from '../ui/dom';
import { icon } from '../ui/icons';
import type { PaneHost } from './types';
import { statusDot, workerDot } from './status';
export function createTeamNavigation(host: PaneHost, teamNav: HTMLElement, pinned: boolean, slot: () => number) {
  let teamKey = '';
  function paintMissionTeam(w: WorkerInfo, agent: MissionAgent) {
    const members = agent.team;
    const here = host.floor();
    const lead = agent.worker;
    const key = JSON.stringify(['mission', w.id, host.live(), here, [lead.id, lead.name, lead.color, lead.status], members.map((m) => [m.id, m.name, m.status, m.floor, m.floorName, store.workers.get(m.id)?.color])]);
    if (key === teamKey) return;
    void ((teamKey = key), (teamNav.hidden = !members.length));
    if (!members.length) return teamNav.replaceChildren();
    const leadChip = h(
      'button.dash-team-chip',
      {
        type: 'button',
        'data-member': lead.id,
        'data-status': lead.status,
        'aria-current': String(lead.id === w.id),
        disabled: !host.live(),
        title: `${lead.name} · Mission Control`,
        'aria-label': `Open ${lead.name}, Mission Control`,
        onclick: () => host.assign(slot(), lead.id),
      },
      h('span.dash-team-chip-role', {}, lead.remote ? 'Bot' : 'Lead'),
      workerDot(lead),
      h('span.dash-team-chip-name', {}, lead.name),
    );
    const chip = (m: MissionTeamMember) => {
      const where = m.floor === here ? 'this floor' : `the ${m.floorName} floor`;
      return h(
        'button.dash-team-chip',
        {
          type: 'button',
          'data-member': m.id,
          'data-status': m.status,
          'aria-current': String(m.id === w.id),
          disabled: !host.live(),
          title: `${m.name} · Subagent of ${lead.name} on ${where} · ${STATUS_LABEL[m.status] ?? m.status}`,
          'aria-label': `Open ${m.name}, subagent on ${where}, ${STATUS_LABEL[m.status] ?? m.status}`,
          onclick: () => host.openAcross(m.id, m.floor),
        },
        statusDot(m.status, store.workers.get(m.id)?.color ?? lead.color),
        h('span.dash-team-chip-name', {}, m.name),
        m.floor === here ? null : h('span.dash-team-chip-floor', {}, m.floorName),
      );
    };
    fillTeamNav(leadChip, members.map(chip));
  }
  function fillTeamNav(lead: HTMLElement, members: HTMLElement[]) {
    const focused = teamNav.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.member : undefined;
    const scroll = teamNav.querySelector('.dash-team-nav-members')?.scrollLeft ?? 0;
    teamNav.replaceChildren(lead, h('span.dash-team-nav-label', {}, icon('branch', 12), `${members.length}`), h('div.dash-team-nav-members', {}, ...members));
    const memberList = teamNav.querySelector('.dash-team-nav-members');
    if (memberList) memberList.scrollLeft = scroll;
    if (focused)
      Array.from(teamNav.querySelectorAll<HTMLButtonElement>('button'))
        .find((b) => b.dataset.member === focused)
        ?.focus({ preventScroll: true });
  }
  function paintTeam(w: WorkerInfo | undefined) {
    const mission = w && (buildingAgent(host.mission(), w.id) ?? missionLead(host.mission(), w.lead));
    if (pinned) {
      teamNav.hidden = true;
      return;
    }
    if (w && mission && !(w.remote && w.id === mission.worker.id)) return paintMissionTeam(w, mission);
    if (w?.remote) return (teamKey = ''), (teamNav.hidden = true), teamNav.replaceChildren();
    const team = w && workerTeams([...store.workers.values()]).find((t) => t.children.length && (t.lead.id === w.id || t.children.some((c) => c.id === w.id)));
    const members = team ? [team.lead, ...team.children] : [];
    const key = JSON.stringify([w?.id, host.live(), members.map((m) => [m.id, m.name, m.color, m.status, m.acked, m.lead])]);
    if (key === teamKey) return;
    void ((teamKey = key), (teamNav.hidden = !team));
    if (!team) {
      teamNav.replaceChildren();
      return;
    }
    const intended = host.floor();
    const chip = (m: WorkerInfo, lead: boolean) =>
      h(
        'button.dash-team-chip',
        {
          type: 'button',
          'data-member': m.id,
          'data-status': m.status,
          'aria-current': String(m.id === w?.id),
          disabled: !host.live(),
          title: `${m.name} · ${lead ? 'Main worker' : `Subworker of ${team.lead.name}`} · ${STATUS_LABEL[m.status] ?? m.status}`,
          'aria-label': `Open ${m.name}, ${lead ? 'main worker' : 'subworker'}, ${STATUS_LABEL[m.status] ?? m.status}`,
          onclick: () => {
            if (host.usable(m.id, intended)) host.assign(slot(), m.id);
          },
        },
        lead ? h('span.dash-team-chip-role', {}, 'Lead') : null,
        workerDot(m),
        h('span.dash-team-chip-name', {}, m.name),
      );
    fillTeamNav(
      chip(team.lead, true),
      team.children.map((m) => chip(m, false)),
    );
  }
  return paintTeam;
}
