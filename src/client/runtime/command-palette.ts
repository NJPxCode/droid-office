import { DESK_BY_ID, type DeskDef } from '../../shared/layout';
import { ORCHESTRATOR_NAME } from '../../shared/mission-control';
import { botLine, orchestratorBlocked, orchestratorLine, orchestratorWorker } from '../mission';
import { ORCHESTRATOR_SPOT, missionTeamLine, orchestratorPhase } from '../mission-office';
import { isPaletteKey } from '../../shared/palette';
import type { Net } from '../net';
import type { store, words } from '../state';
import { isTyping } from '../player';
import type { buildOffice, InteractKind, Interactable } from '../world/office';
import type { MissionRoom } from '../world/mission-control';
import { toast, STATUS_LABEL } from '../ui/dom';
import { orchestratorIcon } from '../ui/icons';
import { deskApproach } from '../approach';
import { openBoard } from '../ui/boards';
import { openIssue, openPull } from '../ui/pull';
import { paletteOpen, togglePalette, type PaletteEntry } from '../ui/palette';
import { pipelinePolicy } from '../../shared/pipelines';
import { cloudBadge, sshWhere } from '../../shared/factory-cloud';
import type { SettingsPane } from '../ui/settings';
import { openPhone } from '../ui/phone';
import { openCompanion } from '../ui/companion';
import type { createNavigation } from './navigation';
import type { createOfficeWindows } from './office-windows';
import type { createWorkerActions } from './worker-actions';
export type CommandPaletteHost = {
  store: typeof store;
  words: typeof words;
  net: Net;
  office: ReturnType<typeof buildOffice>;
  plainFloor(): boolean;
  navigation: Pick<ReturnType<typeof createNavigation>, 'walkThen' | 'missionPose'>;
  workers: Pick<ReturnType<typeof createWorkerActions>, 'openWorkerTerminal' | 'showOrchestrator' | 'showBot' | 'nearestFreeDesk' | 'hireAtDesk' | 'showSearch' | 'boardActions'>;
  windows: Pick<ReturnType<typeof createOfficeWindows>, 'showPipelines' | 'showComputers' | 'showBookshelf' | 'showCi'>;
  mission: MissionRoom;
  showSettings(pane?: SettingsPane): void;
  startHanging(): void;
};
export function mountCommandPalette(host: CommandPaletteHost) {
  const { store, words, net, office, plainFloor, mission, showSettings, startHanging } = host;
  const { walkThen, missionPose } = host.navigation;
  const { openWorkerTerminal, showOrchestrator, showBot, nearestFreeDesk, hireAtDesk, showSearch, boardActions } = host.workers;
  const { showPipelines, showComputers, showBookshelf, showCi } = host.windows;
  const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  function spotOf(kind: InteractKind): Interactable | undefined {
    return office.interactables.find((it) => it.kind === kind && !it.off);
  }
  function atSpot(kind: InteractKind, what: string, entry: Omit<PaletteEntry, 'walk'>): PaletteEntry {
    const it = spotOf(kind);
    return { ...entry, walk: it ? () => walkThen(it, what, entry.open) : undefined };
  }
  function paletteEntries(): PaletteEntry[] {
    const out: PaletteEntry[] = [];
    for (const w of store.workers.values()) {
      const desk = DESK_BY_ID.get(w.deskId);
      const pose = desk && deskApproach(desk);
      const open = () => openWorkerTerminal(w.id);
      out.push({
        icon: w.kind === 'shell' ? '🐚' : w.cloud || w.ssh ? '☁️' : '🧑‍💻',
        kind: 'Worker',
        title: w.name,
        detail: [w.task?.name, desk?.label, STATUS_LABEL[w.status] ?? w.status, w.cloud ? cloudBadge(w.cloud) : w.ssh ? `☁ SSH ${sshWhere(w.ssh)}` : undefined].filter(Boolean).join(' · '),
        keywords: [w.title, w.worktree?.branch],
        open,
        walk: desk && pose ? () => walkThen(pose.at, `${w.name} at ${desk.label}`, open, pose) : undefined,
      });
    }
    const mc = store.missionControl;
    if (mc) {
      const o = orchestratorWorker(mc);
      const pose = missionPose('orchestrator', ORCHESTRATOR_SPOT);
      const phase = orchestratorPhase(mc);
      out.push({
        icon: orchestratorIcon(16, { animated: phase !== 'off' && !orchestratorBlocked(mc) }),
        kind: 'Building agent',
        title: o?.name ?? ORCHESTRATOR_NAME,
        detail: orchestratorLine(mc),
        keywords: ['orchestrator', 'mission control', 'building agent', 'lead', 'every floor'],
        open: showOrchestrator,
        walk: () => walkThen(pose.at, 'the Orchestrator', showOrchestrator, pose),
      });
      for (const b of mc.bots) {
        const v = mission.views.get(b.worker.id);
        const botPose = v && missionPose('bot', v.it);
        const open = () => showBot(b.worker.id);
        out.push({
          icon: '🤖',
          kind: 'Building agent',
          title: b.worker.name,
          detail: [botLine(b), missionTeamLine(b.team)].filter(Boolean).join(' · '),
          keywords: ['mission control', 'tailscale', 'mcp', 'bot'],
          open,
          walk: botPose ? () => walkThen(botPose.at, b.worker.name, open, botPose) : undefined,
        });
      }
    }
    const free = nearestFreeDesk();
    const hirePose = free && deskApproach(free);
    const hireAt = (d: DeskDef) => () => hireAtDesk(d.id);
    out.push({
      icon: '✨',
      kind: 'Action',
      title: 'Hire a worker',
      detail: free ? `At ${free.label}, the free desk nearest you` : 'Every desk is taken',
      keywords: ['new worker', 'spawn an agent'],
      open: free ? hireAt(free) : () => toast('Every desk on this floor is taken', 'warn'),
      walk: free && hirePose ? () => walkThen(hirePose.at, free.label, hireAt(free), hirePose) : undefined,
    });
    out.push({ icon: '⚙️', kind: 'Action', title: 'Settings', keywords: ['preferences', 'options'], open: () => showSettings() });
    out.push({ icon: '📱', kind: 'Action', title: 'Pair a phone', detail: 'Droid Office for Android', keywords: ['android', 'mobile', 'qr code', 'tailscale'], open: () => openPhone() });
    out.push({
      icon: '🌐',
      kind: 'Action',
      title: 'Web companion',
      detail: 'The office in a desktop browser',
      keywords: ['dashboard', 'browser', 'web server', 'url', 'link', 'tailscale', 'localhost', 'remote'],
      open: () => openCompanion(),
    });
    out.push({ icon: '🖼️', kind: 'Action', title: 'Hang a picture', detail: 'On a wall of this floor', keywords: ['decorate', 'frame', 'art'], open: startHanging });
    out.push({ icon: '🔎', kind: 'Action', title: 'Search every terminal', keywords: ['find'], open: showSearch });
    const prWord = words().pr;
    const git = !plainFloor();
    if (git) out.push(atSpot('issues', 'the Issues board', { icon: '📌', kind: 'Board', title: 'Issues board', open: () => openBoard('issues', net, boardActions()) }));
    if (git) out.push(atSpot('pulls', `the ${prWord} board`, { icon: '🔀', kind: 'Board', title: `${prWord} board`, keywords: ['pull requests', 'merge requests'], open: () => openBoard('pulls', net, boardActions()) }));
    if (git)
      out.push(
        atSpot('actions', 'the Pipelines board', {
          icon: '🚀',
          kind: 'Board',
          title: 'Pipelines board',
          detail: pipelinePolicy(store.project?.forge).copy.paletteDetail,
          keywords: ['ci', 'actions', 'workflows', 'pipelines', 'builds', 'runs'],
          open: () => showPipelines(),
        }),
      );
    if (git)
      out.push(
        atSpot('actions', 'the Pipelines board', {
          icon: '▶',
          kind: 'Action',
          title: pipelinePolicy(store.project?.forge).copy.runAction,
          detail: 'Start CI by hand on a branch',
          keywords: ['kick off', 'dispatch', 'trigger', 'ci', 'deploy', 'release'],
          open: () => showPipelines({ run: true }),
        }),
      );
    if (git && store.factory.connection.connected) {
      out.push(
        atSpot('ci', 'the CI automations board', {
          icon: '🏭',
          kind: 'Board',
          title: 'CI automations',
          detail: 'Droid in GitHub Actions, from Factory',
          keywords: ['factory', 'github actions', 'workflows', 'code review'],
          open: () => showCi(),
        }),
      );
      out.push(
        atSpot('ci', 'the CI automations board', {
          icon: '🤖',
          kind: 'Action',
          title: 'Add Droid code review',
          detail: 'Factory opens a pull request in this floor’s repository',
          keywords: ['factory', 'ci', 'github actions', 'workflow'],
          open: () => showCi(true),
        }),
      );
    }
    out.push(
      atSpot('computers', 'the compute wall', {
        icon: '🖥️',
        kind: 'Board',
        title: 'Computers',
        detail: 'This machine and your Factory Droid Computers',
        keywords: ['droid computers', 'factory', 'cloud', 'machine', 'cpu'],
        open: () => showComputers(),
      }),
    );
    for (const c of store.factory.computers.items) out.push(atSpot('computers', 'the compute wall', { icon: '🖥️', kind: 'Droid Computer', title: c.name, detail: c.managed ? c.providerType : 'BYOM', open: () => showComputers(c.id) }));
    out.push(atSpot('bookshelf', 'the bookshelf', { icon: '📚', kind: 'Board', title: 'Bookshelf', detail: "The project's docs", keywords: ['docs', 'readme', 'markdown'], open: () => showBookshelf() }));
    out.push(
      atSpot('bookshelf', 'the bookshelf', { icon: '🏭', kind: 'Board', title: 'AutoWiki', detail: "Factory's wiki of this repository, on the bookshelf", keywords: ['wiki', 'factory', 'documentation'], open: () => showBookshelf('wiki') }),
    );
    for (const pr of store.pulls.items)
      out.push(
        atSpot('pulls', `the ${prWord} board`, {
          icon: '🔀',
          kind: prWord,
          title: `#${pr.number} ${pr.title}`,
          detail: [pr.isDraft ? 'Draft' : pr.state.toLowerCase(), pr.headRefName, pr.author].join(' · '),
          open: () => openPull(pr, net, boardActions()),
        }),
      );
    for (const issue of store.issues.items)
      out.push(
        atSpot('issues', 'the Issues board', {
          icon: '📌',
          kind: 'Issue',
          title: `#${issue.number} ${issue.title}`,
          detail: [issue.state.toLowerCase(), ...issue.labels.map((l) => l.name), issue.author].join(' · '),
          open: () => openIssue(issue, net, boardActions()),
        }),
      );
    return out;
  }
  window.addEventListener('keydown', (e) => {
    if (!isPaletteKey(e, IS_MAC)) return;
    const inPalette = paletteOpen() && !!(e.target as HTMLElement | null)?.closest?.('.modal.palette');
    if (!inPalette && isTyping(e)) return;
    e.preventDefault();
    if (!e.repeat) togglePalette(paletteEntries);
  });
}
