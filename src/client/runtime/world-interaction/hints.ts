import { DESK_BY_ID, SEATING_BY_ID } from '../../../shared/layout';
import { botLine, orchestratorWorker } from '../../mission';
import { PHASE_WORD, missionTeamLine, orchestratorAwake, orchestratorPhase } from '../../mission-office';
import type { CarriedIssue, GhIssue, WorkerInfo } from '../../../shared/protocol';
import { ciForFloor } from '../../../shared/factory-ci';
import { wikiShelfLine } from '../../../shared/factory-wiki';
import { isAsleep, isBusy, workerActivity } from '../../../shared/status';
import type { Interactable } from '../../world/office';
import type { BoardSpot } from '../../world/board-layout';
import { TEAM_MARK, teamStanding, teamSummary } from '../../../shared/team';
import { GUN_TRICKS } from '../../world/gun-motion';
import { WAND_SPELLS } from '../../world/wand-motion';
import { h, clip, STATUS_LABEL, type Child } from '../../ui/dom';
import { orchestratorIcon } from '../../ui/icons';
import { workerRepos } from '../../ui/repos';
import { creditsNote } from '../../../shared/factory-sessions';
import { isLive, pipelinePolicy, stateWord } from '../../../shared/pipelines';
import { cloudLine } from '../../ui/factory-cloud';
import { sshWhere } from '../../../shared/factory-cloud';
import { officeFull } from '../../world/machine';
import { gridSummary } from '../../world/whiteboard-wall';
import { wallSummary } from '../../world/factory-computers';
import { trackTitle } from '../../../shared/jukebox';
import { cantTakeCard, freePlace } from './targeting';
import type { Hint, WorldInteractionHost } from './types';
export type HintContext = { host: WorldInteractionHost; aimedNote: GhIssue | null; aimedSpot: BoardSpot | null; aimedRun: number | undefined };
const key = (k: string, label: string) => h('span', {}, h('span.key', {}, k), label);
const aside = (text: string) => h('span', { style: 'opacity:.75;font-weight:600' }, text);
export const wandSpells = (lumos: boolean) => WAND_SPELLS.map((x) => (x.id === 'lumos' && lumos ? { ...x, emoji: '🌑', label: 'Nox' } : x));
export const armMoves = (drawnArm: WorldInteractionHost['sidearm']['drawnArm'], lumos: boolean): readonly { id: string; emoji: string; label: string }[] => (drawnArm === 'wand' ? wandSpells(lumos) : GUN_TRICKS);
export function hintFor(it: Interactable, ctx: HintContext): Hint {
  const { host, aimedNote, aimedSpot, aimedRun } = ctx;
  const { store, words, player, navigation, wallBoards } = host;
  const { issuesTex, computeWall, floorGithubRepo, floorWhiteboard, wallCard } = wallBoards;
  const title = (text: string) => h('span.title', {}, text);
  const board = (name: string): Hint => ({ k: '', parts: () => [title(name), key('E', 'Open')] });
  switch (it.kind) {
    case 'desk':
      return it.deskId ? deskHint(it.deskId, host) : { k: '', parts: () => [] };
    case 'issues':
      if (aimedSpot?.kind === 'tab') {
        const label = aimedSpot.tab === 'jira' ? `🎫 Jira · ${store.jiraBoard?.epic ?? 'epic'}` : `📌 ${words().site} issues`;
        return { k: `tab:${aimedSpot.tab}:${issuesTex.tab}`, parts: () => (issuesTex.tab === aimedSpot.tab ? [title(label), aside('showing')] : [title(label), key('E', 'Show it')]) };
      }
      if (aimedSpot?.kind === 'ticket') {
        const ticketKey = aimedSpot.key;
        const t = store.jiraBoard?.items.find((x) => x.key === ticketKey);
        return { k: `ticket:${ticketKey}`, parts: () => [title(clip(`🎫 ${ticketKey} ${t?.summary ?? ''}`, 60)), key('E', 'Read it')] };
      }
      if (issuesTex.tab === 'jira') return board(`🎫 Jira · ${store.jiraBoard?.epic ?? 'epic'}`);
      if (aimedNote) return { k: String(aimedNote.number), parts: () => [title(clip(`📌 #${aimedNote.number} ${aimedNote.title}`, 60)), key('E', 'Take it'), key('O', 'Read it')] };
      return issuesTex.hasNotes ? { k: 'notes', parts: () => [title('📌 Issues board'), key('E', 'Open'), aside('or point at a note to take it')] } : board('📌 Issues board');
    case 'pulls':
      return board('🔀 Pull request board');
    case 'ci': {
      const ci = store.factory.ci;
      const n = ciForFloor(ci, floorGithubRepo()).workflows.length;
      const about = !store.factory.connection.connected ? 'connect Factory first' : n ? `${n} Droid workflow${n === 1 ? '' : 's'}` : ci.fetchedAt ? 'no Droid workflows yet' : '';
      return { k: about, parts: () => [title('🏭 CI automations'), about ? aside(about) : '', key('E', 'Open')] };
    }
    case 'whiteboard': {
      const wb = floorWhiteboard();
      const card = wallCard();
      const sum = wb && gridSummary(wb);
      const about = card ? clip(card.title || 'Untitled', 40) : sum ? (sum.changed ? `${sum.cards} · ${sum.changed} changed` : wb.cards.length ? sum.cards : 'nothing on it yet') : '';
      return { k: about, parts: () => [title('🗒️ Whiteboard'), about ? aside(about) : '', key('E', 'Open')] };
    }
    case 'computers': {
      const about = computeWall.view ? wallSummary(computeWall.view) : '';
      return { k: about, parts: () => [title('🖥️ Compute wall'), aside(about), key('E', 'Open the Computers')] };
    }
    case 'actions': {
      const p = store.pipelines;
      const run = aimedRun !== undefined ? p.runs.find((r) => r.id === aimedRun) : undefined;
      if (run) return { k: `run:${run.id}:${run.state}`, parts: () => [title(clip(`🚀 ${run.workflow} #${run.number} · ${run.title}`, 60)), aside(stateWord(run)), key('E', 'Open the run')] };
      const live = p.runs.filter((r) => isLive(r.state)).length;
      const about = p.error ? "can't read the runs" : live ? `${live} running or waiting` : p.runs.length ? 'all quiet' : '';
      return { k: about, parts: () => [title(pipelinePolicy(store.project?.forge).copy.hint), about ? aside(about) : '', key('E', 'Open')] };
    }
    case 'gong':
      return { k: '', parts: () => [title('🎉 Merge gong'), aside('rings when a PR merges'), key('E', 'Bang it')] };
    case 'jukebox': {
      const j = store.jukebox;
      const what = j.on ? trackTitle(j) : '';
      return { k: `${j.on}|${what}`, parts: () => [title('🎵 Jukebox'), aside(j.on ? `♪ ${clip(what, 40)}` : 'off'), key('E', j.on ? 'Change the song' : 'Put on a song')] };
    }
    case 'bookshelf': {
      const wiki = store.factory.connection.connected && store.floor ? wikiShelfLine(store.factory.wiki.floors[store.floor]) : '';
      return { k: wiki, parts: () => [title('📚 Bookshelf'), aside(wiki ? `the project's docs · ${wiki}` : "the project's docs"), key('E', 'Read the docs')] };
    }
    case 'elevator': {
      const f = store.currentFloor();
      const n = store.floors.length;
      return { k: `${f?.name}|${n}`, parts: () => [title('🛗 Elevator'), f ? aside(`${f.name} · ${n} floor${n === 1 ? '' : 's'}`) : '', key('E', n > 1 ? 'Choose a floor' : 'Floors & projects')] };
    }
    case 'decor': {
      const d = store.decor.find((x) => x.id === it.decorId);
      return { k: `${d?.title}|${d?.by}`, parts: () => [title(`🖼️ ${d?.title || 'A picture'}`), d ? aside(`hung by ${d.by}`) : '', key('E', 'Look closer')] };
    }
    case 'seat': {
      const seat = SEATING_BY_ID.get(it.seatId ?? '');
      if (!seat) return { k: '', parts: () => [] };
      if (player.seat?.seatId === seat.id) {
        if (seat.shell) return { k: `${seat.id}|sitting|shell`, parts: () => [title(seat.label), aside('sitting'), key('E', 'Open the shell'), key('W A S D', 'Get up')] };
        return { k: `${seat.id}|sitting`, parts: () => [title(seat.label), aside('sitting'), key('E', 'Get up')] };
      }
      const full = !freePlace(seat, player.pos);
      return { k: `${seat.id}|${full}`, parts: () => [title(seat.label), seat.shell ? aside('shell on the laptop') : '', full ? aside('no room') : key('E', 'Sit down')] };
    }
    case 'orchestrator':
      return orchestratorHint(host);
    case 'bot':
      return botHint(it.agentId ?? '', host);
    case 'ladder': {
      const up = navigation.floorThere(1)?.name;
      const down = navigation.floorThere(-1)?.name;
      const where = [up && `⬆ ${up}`, down && `⬇ ${down}`].filter(Boolean).join(' · ');
      return { k: where, parts: () => [title('🪜 Ladder'), aside(where || 'no other floors yet'), key('E', 'Climb on')] };
    }
  }
}
function orchestratorHint(host: WorldInteractionHost): Hint {
  const mc = host.store.missionControl;
  const title = (...parts: Child[]) => h('span.title', {}, ...parts);
  if (!mc) return { k: 'none', parts: () => [title(orchestratorIcon(13, { animated: false }), 'Orchestrator'), aside('restart the office to get one')] };
  const phase = orchestratorPhase(mc);
  if (phase === 'off') return { k: 'off', parts: () => [title(orchestratorIcon(13, { animated: false }), 'Orchestrator · off'), aside('directs workers on every floor'), key('E', 'Turn it on')] };
  if (phase === 'blocked')
    return { k: `blocked|${mc.orchestrator.blocked}`, parts: () => [title(orchestratorIcon(13, { animated: false }), "Orchestrator · can't start"), aside(clip(mc.orchestrator.blocked ?? '', 56)), key('E', 'See why')] };
  const w = orchestratorWorker(mc)!;
  const started = !!orchestratorAwake(mc);
  const busy = isBusy(w.status);
  const doing = phase === 'fresh' ? 'ready for a task anywhere in the building' : clip(workerActivity(w) ?? w.task?.name ?? '', 48);
  const team = missionTeamLine(mc.orchestrator.team) ?? '';
  return {
    k: ['orch', w.name, phase, doing, team, busy].join('|'),
    parts: () => [
      title(orchestratorIcon(13, { animated: phase === 'working' }), `${w.name} · ${PHASE_WORD[phase]}`),
      doing ? aside(doing) : '',
      team ? aside(team) : '',
      key('E', busy ? 'Steer or queue' : 'Prompt'),
      started ? key('O', 'Terminal') : '',
      busy ? key('X', 'Stop') : '',
      mc.orchestrator.agent ? key('R', 'Restart') : '',
    ],
  };
}
function botHint(id: string, host: WorldInteractionHost): Hint {
  const b = host.store.missionControl?.bots.find((x) => x.worker.id === id);
  if (!b) return { k: '', parts: () => [] };
  const team = missionTeamLine(b.team) ?? '';
  const doing = clip(botLine(b), 48);
  return { k: ['bot', id, b.worker.name, b.worker.status, doing, team].join('|'), parts: () => [h('span.title', {}, `🤖 ${b.worker.name} · external`), aside(doing), team ? aside(team) : '', key('E', 'Details')] };
}
export function carryHint(card: CarriedIssue, it: Interactable | null, ctx: HintContext): Hint {
  const parts = (...mid: (HTMLElement | string)[]) => [h('span.title', {}, `🗂️ #${card.issue} in hand`), ...mid, key('Q', 'Put it back')];
  if (it?.kind === 'issues') return ctx.aimedNote ? { k: String(ctx.aimedNote.number), parts: () => parts(key('E', `Swap it for #${ctx.aimedNote!.number}`)) } : { k: '', parts: () => parts(key('E', 'Pin it back up')) };
  if (it?.kind === 'desk' && it.deskId) {
    const w = ctx.host.store.workerAtDesk(it.deskId);
    if (!w) return { k: '', parts: () => parts(key('E', 'Hire a worker for it')) };
    const why = cantTakeCard(w);
    return { k: w.id + w.status + why, parts: () => parts(why ? aside(why) : key('E', `Hand it to ${w.name}`)) };
  }
  if (it) {
    const rest = hintFor(it, ctx);
    return { k: rest.k, parts: () => parts(...rest.parts()) };
  }
  return { k: '', parts: () => parts(aside('take it to an empty desk or a worker')) };
}
function deskHint(deskId: string, host: WorldInteractionHost): Hint {
  const { store } = host;
  const w = store.workerAtDesk(deskId);
  if (!w) {
    const m = store.machine;
    const full = officeFull(m);
    return {
      k: `${full}|${m.workers}|${m.limit}|${!!m.pressure}`,
      parts: () => [
        h('span.title', {}, `${DESK_BY_ID.get(deskId)!.label} · empty`),
        ...(full
          ? [h('span.cost', {}, `🚫 Office full · ${m.workers} of ${m.limit} workers`)]
          : [m.pressure ? h('span.cost', { title: `This machine is under pressure: ${m.pressure}` }, '⚠️ Machine under pressure') : '', key('E', 'Hire a worker'), key('P', 'Hire with a task'), key('B', 'Shell')]),
      ],
    };
  }
  if (w.lost && w.worktree) return { k: `lost|${w.id}|${w.lost.branch}`, parts: () => [h('span.title', {}, `${w.name} · 🌿 worktree deleted`), aside('deleted outside droid-office'), key('E', 'Fix it'), key('X', 'Send home')] };
  if (w.cloud) {
    const doing = w.cloud.error ? `⚠️ ${clip(w.cloud.error, 48)}` : w.activity ? clip(w.activity, 48) : '';
    const credits = creditsNote(store.factory.sessions, w.sessionId);
    return {
      k: `cloud|${w.id}|${w.status}|${doing}|${cloudLine(w)}|${credits}`,
      parts: () => [
        h('span.title', {}, `${w.name} · ${STATUS_LABEL[w.status]}`),
        credits ? h('span.cost', { title: 'Factory credits its Droid session (and its subagents) used' }, credits) : '',
        aside(cloudLine(w)),
        doing ? aside(doing) : '',
        key('E', 'Open'),
        key('P', 'Prompt'),
        key('X', 'Send home'),
      ],
    };
  }
  const doing = w.activity ? clip(w.activity, 48) : '';
  const team = teamNote(w, host);
  const credits = creditsNote(store.factory.sessions, w.sessionId);
  if (w.ssh) {
    const remote = `☁ SSH ${sshWhere(w.ssh)}`;
    return {
      k: `ssh|${w.id}|${w.status}|${remote}|${doing}|${team}|${credits}`,
      parts: () => [
        h('span.title', {}, `${w.name} · ${STATUS_LABEL[w.status]}`),
        credits ? h('span.cost', { title: 'Factory credits its Droid session (and its subagents) used' }, credits) : '',
        aside(remote),
        team ? aside(team) : '',
        doing ? aside(doing) : '',
        key('E', 'Open terminal'),
        isAsleep(w.status) ? key('R', 'Resume') : key('P', 'Prompt'),
        key('X', 'Send home'),
      ],
    };
  }
  const shell = w.kind === 'shell';
  const repos = w.repos?.length ? workerRepos(w) : [];
  const prs = repos.filter((r) => r.pr).length;
  return {
    k: `${w.status}${w.id}${w.pr?.number ?? ''}${repos.length}:${prs}${w.prOpening ? '!' : ''}${doing}${team}${credits}`,
    parts: () => {
      const prHint = repos.length && prs ? key('O', `${prs} of ${repos.length} PRs`) : w.pr ? key('O', `PR #${w.pr.number}`) : w.prOpening ? aside(`⏳ Opening ${repos.length ? 'PRs' : 'PR'}…`) : '';
      return [
        h('span.title', {}, `${w.name} · ${STATUS_LABEL[w.status]}`),
        credits ? h('span.cost', { title: 'Factory credits its Droid session (and its subagents) used' }, credits) : '',
        team ? aside(team) : '',
        doing ? aside(doing) : '',
        key('E', 'Open terminal'),
        key('C', 'Changes'),
        isAsleep(w.status) ? key('R', shell ? 'Restart' : 'Resume') : key('P', shell ? 'Run command' : 'Prompt'),
        prHint,
        key('X', 'Send home'),
      ];
    },
  };
}
function teamNote(w: WorkerInfo, host: WorldInteractionHost): string {
  const standing = teamStanding(w, host.workerScene.anyWorker);
  const summary = teamSummary(host.store.teamOf(w.id));
  if (standing) return [`${TEAM_MARK[standing.badge.emblem]} ${standing.label}`, summary].filter(Boolean).join(' · ');
  const lead = w.lead ? host.workerScene.anyWorker(w.lead) : undefined;
  return lead ? `🧭 ${lead.name}'s subagent` : (summary ?? '');
}
export function gunHint(sidearm: WorldInteractionHost['sidearm'], rLabel?: string): Hint {
  const wand = sidearm.drawnArm === 'wand';
  const now = wand ? sidearm.wandMotion.doing : sidearm.gunMotion.doing;
  const doing = now === 'cast' ? { emoji: '✨', label: 'Casting' } : now === 'reload' ? { emoji: '🔄', label: 'Reloading' } : armMoves(sidearm.drawnArm, sidearm.lumos).find((x) => x.id === now);
  const k = `gun|${now ?? ''}|${sidearm.drawnArm}|${sidearm.lumos}|${rLabel ?? ''}`;
  return {
    k,
    parts: () => {
      const a = sidearm.arms();
      const title = doing ? `${doing.emoji} ${doing.label}` : wand && sidearm.lumos ? '🪄 Wand · 💡 Lumos' : a.name;
      return [h('span.title.sidearm-title', {}, title), key('Click', a.fire), key('Hold', 'Charge'), rLabel ? key('R', rLabel) : '', key(wand ? '1–5' : '1–6', wand ? 'Spells' : 'Tricks'), key('7', a.away)];
    },
  };
}
export function climbHint(navigation: WorldInteractionHost['navigation']): Hint | null {
  const title = (text: string) => h('span.title', {}, text);
  const l = navigation.climber.ladder;
  if (!l) return null;
  const up = navigation.floorThere(1)?.name;
  const down = navigation.floorThere(-1)?.name;
  const atFloor = l.y < 0.4 && l.y > -0.05;
  const busy = l.waiting || l.auto;
  const k = `ladder|${up}|${down}|${atFloor}|${busy}`;
  return {
    k,
    parts: () =>
      busy ? [title('🪜 Climbing…')] : [title('🪜 On the ladder'), up ? key('W', `Up to ${up}`) : aside('top floor'), key('S', down ? `Down to ${down}` : atFloor ? 'Step off' : 'Down'), key('E', atFloor ? 'Step off' : 'Let go')],
  };
}
export function hangHint(hanger: WorldInteractionHost['hanger']): Hint {
  const title = (text: string) => h('span.title', {}, text);
  const spot = hanger.spot;
  const k = `hang|${hanger.moving}|${spot ? spot.ok : '-'}`;
  const label = !spot ? '🖼️ Aim at a wall' : !spot.ok ? "🚫 Something's in the way" : hanger.moving ? '🖼️ Moving a picture' : '🖼️ Hanging a picture';
  return { k, parts: () => [title(label), key('Click', 'Hang'), key('Scroll', 'Size'), key('Esc', 'Cancel')] };
}
