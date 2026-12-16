import * as THREE from 'three';
import { DESK_BY_ID } from '../../shared/layout';
import { ORCHESTRATOR_ID } from '../../shared/mission-control';
import { missionWaiting, orchestratorLine } from '../mission';
import { PHASE_WORD, orchestratorPhase, orchestratorWaiting } from '../mission-office';
import type { WorkerInfo } from '../../shared/protocol';
import { ciForFloor } from '../../shared/factory-ci';
import type { Net } from '../net';
import { type store, saveSettings } from '../state';
import { officeTitle } from '../tab-title';
import type { PlayerController } from '../player';
import type { buildOffice } from '../world/office';
import { ROOF, ROOF_NAME } from '../../shared/rooftop';
import type { MissionRoom } from '../world/mission-control';
import type { Hanger } from '../hanging';
import { waitingOnSomeone } from '../notify';
import { NextUp, waitingInOrder, waitingLabel } from '../nextup';
import { $, h, closeAllModals, modalOpen, toast } from '../ui/dom';
import { orchestratorIcon } from '../ui/icons';
import { openBoard } from '../ui/boards';
import { isLive, pipelinePolicy } from '../../shared/pipelines';
import { openUpgrade } from '../ui/upgrade';
import { openHelp } from '../ui/hud';
import { Compass, type Bearing } from '../ui/compass';
import type { SettingsPane } from '../ui/settings';
import { openFactoryLimits } from '../ui/factory-limits';
import { openSubscriptionsStatus } from '../ui/subscriptions-status';
import { openWelcome } from '../ui/welcome';
import { openPhone } from '../ui/phone';
import { openCompanion } from '../ui/companion';
import { toggleFloorMenu } from '../ui/floormenu';
import { worktreeWarning } from '../ui/worktree-setup';
import { openComputers } from '../ui/factory-computers';
import { actionLabel, actionOffered, mountHud, type HudAction } from '../ui/menu';
import { openWhiteboard, whiteboardChanged } from '../ui/whiteboard';
import type { mountWallBoards } from './wall-boards';
import type { Settings } from '../state';
import type { WorkerView } from './worker-scene';
import type { createNavigation } from './navigation';
import type { createOfficeWindows } from './office-windows';
import type { createWorkerActions } from './worker-actions';
export type HudDockHost = {
  store: typeof store;
  settings: Settings;
  net: Net;
  office: ReturnType<typeof buildOffice>;
  player: PlayerController;
  camera: THREE.PerspectiveCamera;
  mission: MissionRoom;
  workerViews: Map<string, WorkerView>;
  hanger: Hanger;
  navigation: Pick<ReturnType<typeof createNavigation>, 'upTop' | 'builtFloors' | 'standAt' | 'standAtOrchestrator'>;
  windows: ReturnType<typeof createOfficeWindows>;
  workers: Pick<ReturnType<typeof createWorkerActions>, 'boardActions' | 'showSearch' | 'orchestratorKey' | 'hireForWorktreeSetup'>;
  readonly trip: boolean;
  plainFloor(): boolean;
  floorGithubRepo: ReturnType<typeof mountWallBoards>['floorGithubRepo'];
  showSettings(pane?: SettingsPane): void;
  switchFloor(floor: string): void;
  ride(floor: string): void;
};
export function createHudDock(host: HudDockHost) {
  const { store, settings, net, office, player, camera, mission, workerViews, hanger, navigation, plainFloor, floorGithubRepo, showSettings, switchFloor, ride } = host;
  const { builtFloors, standAt, standAtOrchestrator } = navigation;
  const { boardActions, showSearch, orchestratorKey } = host.workers;
  const { showPipelines, showCi, showComputers, showBookshelf, showElevator } = host.windows;
  const workerPos = new THREE.Vector3();
  const setup = worktreeWarning(net, host.workers.hireForWorktreeSetup, () => net.up);
  $('project').after(setup.button);
  function renderUpgrade() {
    const u = store.upgrade;
    const banner = $('upgrade-banner');
    void (banner.classList.toggle('hidden', u.phase !== 'building'), (banner.textContent = `🛠️ ${u.by ?? 'Someone'} is upgrading the office. It restarts on the new version in a minute or two.`));
  }
  store.on('upgrade', renderUpgrade);
  function renderProject() {
    const p = store.project;
    const floor = store.floors.find((f) => f.id === store.floor);
    const branch = store.floor === ROOF || !p ? undefined : (floor?.selectedBranch ?? (store.freshMain.on ? floor?.baseBranch : undefined) ?? (floor ?? p).branch);
    const branchLabel = branch === 'HEAD' ? 'Detached HEAD' : branch;
    const indicator = $('project-branch');
    void (indicator.classList.toggle('hidden', !branchLabel), (indicator.textContent = branchLabel ? `⎇ ${branchLabel}` : ''));
    void ((indicator.title = branchLabel ? `Floor branch: ${branchLabel}${floor?.branch && floor.branch !== branch ? ` · Checkout: ${floor.branch}` : ''}` : ''), indicator.setAttribute('aria-label', indicator.title));
    renderTitle();
    if (store.floor === ROOF) {
      const n = builtFloors().length;
      void ($('project-meta').classList.remove('lobby'), ($('project-name').textContent = `🏙️ ${ROOF_NAME}`), ($('project-meta').textContent = `🛗 on top of ${n} floor${n === 1 ? '' : 's'} · the city all around`));
      return;
    }
    if (!p) {
      void (($('project-name').textContent = '🏢 Droid Office'), ($('project-meta').textContent = store.floors.length ? '🛗 Take the elevator to a floor' : '🛗 No floors yet — add a project in the elevator'));
      void ($('project-meta').classList.add('lobby'), office.setProjectName(store.floors.length ? 'Pick a floor' : 'Lobby'));
      return;
    }
    const n = store.floors.findIndex((f) => f.id === store.floor);
    void ($('project-meta').classList.remove('lobby'), ($('project-name').textContent = `🏢 ${p.name}`));
    $('project-meta').textContent = [n >= 0 && `🛗 floor ${n + 1} of ${store.floors.length}`, p.branch && `⎇ ${p.branch}`, p.dir, `agent: ${p.agentCmd.split(' ')[0].split(/[\\/]/).pop() ?? 'droid'}`].filter(Boolean).join(' · ');
    office.setProjectName(p.name);
  }
  void (store.on('floors', renderProject), store.on('project', renderProject), store.on('freshMain', renderProject));
  function renderTitle() {
    const name = store.project?.name;
    const elsewhere = store.floors.reduce((n, f) => n + (f.id === store.floor ? 0 : f.waiting), 0);
    const waiting = [...store.workers.values()].filter(waitingOnSomeone).length + elsewhere + missionWaiting(store.missionControl);
    document.title = officeTitle(name, waiting, document.hidden || !document.hasFocus());
  }
  void (window.addEventListener('visibilitychange', renderTitle), window.addEventListener('focus', renderTitle), window.addEventListener('blur', renderTitle));
  const nextUp = new NextUp();
  const compass = new Compass($('compass'));
  let nextToast: HTMLElement | null = null;
  function waitingHere(): WorkerInfo[] {
    const o = orchestratorWaiting(store.missionControl);
    return o ? [...store.workers.values(), o] : [...store.workers.values()];
  }
  function goToNextWaiting() {
    if (host.trip) return;
    const w = nextUp.next(waitingHere(), waitingBeside());
    const desk = w && DESK_BY_ID.get(w.deskId);
    const orchestrator = w?.id === ORCHESTRATOR_ID;
    nextToast?.remove();
    if (!w || (!desk && !orchestrator)) {
      const other = store.floors.find((f) => f.id !== store.floor && f.waiting > 0);
      nextToast = toast(other ? `🛗 Nobody's waiting on this floor. ${other.waiting} on the ${other.name} floor: take the elevator` : '👍 Nobody is waiting on you');
      return;
    }
    closeAllModals();
    if (desk) standAt(desk);
    else standAtOrchestrator();
    const waiting = waitingInOrder(waitingHere());
    const of = waiting.length > 1 ? ` (${waiting.findIndex((x) => x.id === w.id) + 1} of ${waiting.length})` : '';
    nextToast = toast(`${w.status === 'needs_input' ? `🙋 ${w.name} needs input` : `✅ ${w.name} is done`}${of}. ${orchestrator ? 'O' : 'E'} opens its terminal`);
  }
  function waitingBeside(): string | undefined {
    let best: string | undefined;
    let bestD = 2.5;
    for (const w of store.workers.values()) {
      const v = workerViews.get(w.id);
      if (!v || !waitingOnSomeone(w)) continue;
      const d = v.model.root.getWorldPosition(workerPos).distanceTo(player.pos);
      if (d < bestD) void ((bestD = d), (best = w.id));
    }
    const o = mission.orchestrator;
    if (o && orchestratorWaiting(store.missionControl) && o.model.root.getWorldPosition(workerPos).distanceTo(player.pos) < bestD) best = ORCHESTRATOR_ID;
    return best;
  }
  function renderWaiting() {
    const waiting = waitingInOrder(waitingHere());
    const el = $('waiting');
    void (el.classList.toggle('hidden', !waiting.length),
    el.classList.toggle(
      'all-done',
      waiting.every((w) => w.status === 'done'),
    ));
    if (waiting.length) el.replaceChildren(h('span', {}, waitingLabel(waiting)), h('span.key', {}, 'N'));
  }
  $('waiting').addEventListener('click', () => goToNextWaiting());
  const bearings: Bearing[] = [];
  const heads: THREE.Vector3[] = [];
  function pointToWaiting(now: number) {
    bearings.length = 0;
    if (!host.trip && !modalOpen()) {
      for (const w of store.workers.values()) {
        const v = workerViews.get(w.id);
        if (!v || !waitingOnSomeone(w)) continue;
        const at = v.model.root.getWorldPosition((heads[bearings.length] ??= new THREE.Vector3()));
        void ((at.y += 1.2), bearings.push({ id: w.id, name: w.name, status: w.status, at }));
      }
      const o = orchestratorWaiting(store.missionControl);
      const v = o && mission.orchestrator;
      if (o && v) {
        const at = v.model.root.getWorldPosition((heads[bearings.length] ??= new THREE.Vector3()));
        void ((at.y += 1.4), bearings.push({ id: o.id, name: o.name, status: o.status, at }));
      }
    }
    compass.update(camera, bearings, now);
  }
  $('hud').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('button');
    if (btn) setTimeout(() => btn.blur(), 0);
  });
  $('project').addEventListener('click', () => {
    if (!store.floor) return showElevator();
    toggleFloorMenu($('project'), { net, go: switchFloor, elevator: showElevator, roof: () => ride(ROOF) });
  });
  const waitingNow = () => waitingInOrder(waitingHere());
  const hudActions: HudAction[] = [
    { id: 'issues', icon: '📌', label: 'Issues', section: 'Open', shown: () => !plainFloor(), count: () => store.issues.items.filter((i) => i.state === 'OPEN').length, run: () => openBoard('issues', net, boardActions()) },
    { id: 'pulls', icon: '🔀', label: 'Pull requests', section: 'Open', shown: () => !plainFloor(), count: () => store.pulls.items.filter((p) => p.state === 'OPEN').length, run: () => openBoard('pulls', net, boardActions()) },
    {
      id: 'pipelines',
      icon: '🚀',
      label: 'Pipelines',
      section: 'Open',
      shown: () => !plainFloor(),
      count: () => store.pipelines.runs.filter((r) => isLive(r.state)).length,
      title: () => pipelinePolicy(store.project?.forge).copy.menuTitle,
      run: () => showPipelines(),
    },
    {
      id: 'ci',
      icon: '🏭',
      label: 'CI automations',
      section: 'Open',
      shown: () => store.factory.connection.connected && !plainFloor(),
      count: () => ciForFloor(store.factory.ci, floorGithubRepo()).workflows.length,
      title: () => 'Droid in GitHub Actions for this floor’s repository',
      run: () => showCi(),
    },
    {
      id: 'whiteboard',
      icon: '🧑‍🎨',
      label: 'Whiteboard',
      section: 'Open',
      shown: () => !navigation.upTop && !!store.floor,
      count: whiteboardChanged,
      title: () => "The floor's Whiteboard: artifacts from workers, your marks on them",
      run: () => openWhiteboard(net),
    },
    { id: 'computers', icon: '🖥️', label: 'Computers', section: 'Open', count: () => store.factory.computers.items.length, title: () => 'This machine and your Factory Droid Computers', run: () => showComputers() },
    { id: 'subscriptions', icon: '◉', label: 'Subscriptions', section: 'Open', title: () => 'Factory and DroidProxy quota windows', run: () => openSubscriptionsStatus() },
    {
      id: 'factory-limits',
      icon: '◉',
      label: 'Factory Limits & Overage',
      section: 'Open',
      shown: () => store.factory.connection.connected && !store.factory.connection.rejected,
      title: () => 'Standard and Droid Core quotas, Extra Usage and overage preference',
      run: () => openFactoryLimits(),
    },
    {
      id: 'environments',
      icon: '⧉',
      label: 'Environments',
      section: 'Open',
      shown: () => store.factory.connection.connected,
      count: () => store.factory.environments.items.length,
      title: () => 'Your Factory Environments: what computers start from',
      run: () => openComputers({ settings: () => showSettings('connections'), tab: 'environments' }),
    },
    { id: 'search', icon: '🔎', label: 'Search', section: 'Open', key: '/', title: () => 'Search every terminal', run: showSearch },
    { id: 'autowiki', icon: '🏭', label: 'AutoWiki', section: 'Open', title: () => "Factory's wiki of this repository, on the bookshelf", run: () => showBookshelf('wiki') },
    { id: 'elevator', icon: '🛗', label: 'Elevator', section: 'Open', count: () => store.floors.reduce((n, f) => n + (f.id === store.floor ? 0 : f.waiting), 0), title: () => 'Ride to another project', run: showElevator },
    { id: 'roof', icon: '🏙️', label: 'Rooftop', section: 'Open', shown: () => !navigation.upTop && builtFloors().length > 0, title: () => 'Ride the elevator up to the roof', run: () => ride(ROOF) },
    {
      id: 'decor',
      icon: '🖼️',
      label: () => (hanger.active ? 'Stop hanging the picture' : 'Hang a picture'),
      section: 'Together',
      key: 'F',
      on: () => hanger.active,
      status: () => hanger.active,
      run: () => (hanger.active ? hanger.cancel() : startHanging()),
    },
    { id: 'settings', icon: '⚙️', label: 'Settings', section: 'Office', run: showSettings },
    {
      id: 'welcome',
      icon: '👋',
      label: 'Welcome',
      section: 'Office',
      status: droidMissing,
      chip: () => 'Set up Droid',
      tone: () => (droidMissing() ? 'primary' : undefined),
      title: () => 'Droid, your Factory account and Subscriptions',
      run: () => openWelcome(net),
    },
    { id: 'phone', icon: '📱', label: 'Pair a phone', section: 'Office', title: () => 'Pair Droid Office for Android with the QR code', run: () => openPhone() },
    { id: 'companion', icon: '🌐', label: 'Web companion', section: 'Office', title: () => 'Open the office here or over Tailscale HTTPS, and manage remote access', run: () => openCompanion() },
    { id: 'help', icon: '❓', label: 'Controls', section: 'Office', key: 'H', run: () => openHelp(settings.sidearm) },
    {
      id: 'upgrade',
      icon: '⬆️',
      label: () => (store.upgrade.phase === 'building' ? 'Upgrading…' : store.upgrade.latest ? 'Update the office' : 'Upgrade the office'),
      section: 'Office',
      shown: () => store.upgrade.available,
      status: () => !!store.upgrade.latest || store.upgrade.phase === 'building',
      chip: () => (store.upgrade.phase === 'building' ? 'Upgrading…' : 'Update'),
      tone: () => (store.upgrade.latest && store.upgrade.phase !== 'building' ? 'primary' : undefined),
      title: () => (store.upgrade.latest ? `New version: ${store.upgrade.latest.subject}` : 'Upgrade the office'),
      run: () => openUpgrade(net),
    },
    {
      id: 'orchestrator',
      icon: () => {
        const phase = orchestratorPhase(store.missionControl);
        return orchestratorIcon(15, { animated: phase !== 'off' && phase !== 'blocked' });
      },
      label: 'Orchestrator',
      section: 'Open',
      key: 'M',
      shown: () => !!store.missionControl,
      status: () => orchestratorPhase(store.missionControl) === 'working' || !!orchestratorWaiting(store.missionControl),
      chip: () => `Orchestrator · ${orchestratorWaiting(store.missionControl)?.status === 'done' ? 'done' : PHASE_WORD[orchestratorPhase(store.missionControl)]}`,
      on: () => orchestratorPhase(store.missionControl) === 'working',
      tone: () => (orchestratorPhase(store.missionControl) === 'needs_input' ? 'danger' : undefined),
      title: () => `Mission Control's Orchestrator: ${orchestratorLine(store.missionControl)} (M)`,
      run: orchestratorKey,
    },
    {
      id: 'waiting',
      icon: () => (waitingNow().some((w) => w.status === 'needs_input') ? '🙋' : '✅'),
      label: 'Next worker that needs you',
      section: 'Open',
      key: 'N',
      shown: () => waitingNow().length > 0,
      status: () => waitingNow().length > 0,
      chip: () => waitingLabel(waitingNow()).replace(/^(🙋|✅) /, ''),
      on: () => waitingNow().every((w) => w.status === 'done'),
      tone: () => (waitingNow().some((w) => w.status === 'needs_input') ? 'danger' : undefined),
      title: () => 'Go to the worker that has waited longest on someone (N)',
      run: goToNextWaiting,
    },
  ];
  const hud = mountHud(hudActions, settings, () => saveSettings(settings));
  function droidMissing(): boolean {
    const d = store.setup.droid;
    return d.busy !== 'checking' && (!d.path || d.signedIn === false);
  }
  function startHanging() {
    if (navigation.upTop) return toast('No walls to hang pictures on up here — take the elevator down to a floor', 'warn');
    hanger.start();
  }
  return {
    ...hud,
    renderProject,
    renderTitle,
    renderWaiting,
    goToNextWaiting,
    pointToWaiting,
    startHanging,
    commands: () => hudActions.map((a) => ({ id: a.id, label: actionLabel(a), shown: actionOffered(a), blocked: a.blocked?.() })),
    run: (id: string) => hudActions.find((a) => a.id === id)?.run(),
  };
}
