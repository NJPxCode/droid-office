import { OFFICE_SHELL_ID } from '../../shared/office-shell';
import type { ServerMsg } from '../../shared/protocol';
import type { Net } from '../net';
import { removedFloorNotice, standSpot } from '../arrival';
import { type store, connectWhiteboard, lastFloor, lastSpot } from '../state';
import type { PlayerController } from '../player';
import type { OfficeSound } from '../sound';
import { $, toast } from '../ui/dom';
import { runCommand } from '../automation';
import { openTerminalFor, openTerminalStreams, routeTerminalMessage } from '../ui/terminal';
import { changesLogFor, openChangesFor, routeChangesMessage } from '../ui/changes';
import { routeWorktreeMessage } from '../ui/prompt';
import { routeJiraMessage } from '../ui/jira';
import { routePullMessage } from '../ui/pull';
import { routePipelinesMessage } from '../ui/pipelines';
import { restarting, showRestarting, showUpgraded } from '../ui/upgrade';
import { routeElevatorMessage } from '../ui/elevator';
import { routeFolderMessage } from '../ui/folder-browser';
import { routeFloorMenuMessage } from '../ui/floormenu';
import { routeWhiteboardMessage } from '../ui/whiteboard';
import type { createWorkerScene } from './worker-scene';
import type { createFloorTravel } from './floor-travel';
import type { OfficeAutomation } from '../automation';
import type { createNavigation } from './navigation';
import type { createWorkerActions } from './worker-actions';
import type { createWorldInteraction } from './world-interaction';
import type { createHudDock } from './hud-dock';
export type OfficeConnectionHost = {
  net: Net;
  store: typeof store;
  sound: OfficeSound;
  player: PlayerController;
  floorTravel: ReturnType<typeof createFloorTravel>;
  navigation: Pick<ReturnType<typeof createNavigation>, 'upTop' | 'builtFloors' | 'syncStack' | 'placeAt' | 'placeInCar'>;
  workers: Pick<ReturnType<typeof createWorkerActions>, 'followWorkerLink' | 'openWorkerTerminal'>;
  workerScene: Pick<ReturnType<typeof createWorkerScene>, 'anyWorker' | 'workerViews' | 'departures' | 'casualties' | 'visitors' | 'shotWorkers' | 'sentHome'>;
  world: Pick<ReturnType<typeof createWorldInteraction>, 'carrying' | 'setCarrying' | 'gongRang'>;
  hud: Pick<ReturnType<typeof createHudDock>, 'renderProject' | 'refresh'>;
  automation(): OfficeAutomation;
  renderWake(): void;
};
export function mountOfficeConnection(host: OfficeConnectionHost) {
  const { net, store, sound, player, floorTravel, navigation, world, renderWake } = host;
  const { takenAway, setPlace, arrive, noticeWaiting } = floorTravel;
  const { builtFloors, syncStack, placeAt, placeInCar } = navigation;
  const { followWorkerLink, openWorkerTerminal } = host.workers;
  const { anyWorker, workerViews, departures, casualties, visitors, shotWorkers, sentHome } = host.workerScene;
  const { setCarrying, gongRang } = world;
  let firstWelcome = true;
  let bootVersion = '';
  let upgradePhase = '';
  void (connectWhiteboard((msg) => net.send(msg)), net.onStatus((up) => void ($('conn').classList.toggle('hidden', up), store.whiteboard.status(up))));
  const NO_SCENE_WAKE = new Set<ServerMsg['t']>([
    'term.data',
    'term.snapshot',
    'thread.snapshot',
    'thread.delta',
    'thread.live',
    'action.result',
    'pong',
    'building.worker',
    'building.remove',
    'building.pulls',
    'floor.branches',
    'floor.repos',
    'floor.folders',
    'floor.added',
    'projectsDir',
    'worker.worktree',
    'worktreeSetup',
    'changes',
    'changes.diff',
    'gh.merged',
    'gh.commented',
    'gh.closed',
    'gh.labeled',
    'pipelines.detail',
    'pipelines.done',
    'jira.setup',
    'factory.setup',
    'gemini',
    'gemini.setup',
    'whiteboard.pinged',
    'whiteboard.renderer',
    'toast',
    'upgrade',
    'leaveOnMerge',
    'subagents',
    'models.hidden',
    'workerLabels',
    'prompts',
    'setup',
  ]);
  store.on('screens', (workerId) => {
    if (!navigation.upTop && workerId && (workerId === OFFICE_SHELL_ID || workerViews.has(workerId))) renderWake();
  });
  net.onMessage((msg) => {
    const wasOn = msg.t === 'welcome' ? (store.floor ?? lastFloor()) : null;
    if (msg.t === 'welcome' || msg.t === 'floor.enter') void (departures.clear(), casualties.clear(), visitors.clear());
    if (msg.t === 'worker.remove') (msg.shot ? shotWorkers : sentHome).add(msg.workerId);
    void (store.apply(msg), sentHome.clear(), shotWorkers.clear(), routeTerminalMessage(msg), routeChangesMessage(msg), routePullMessage(msg), routePipelinesMessage(msg), routeJiraMessage(msg), routeElevatorMessage(msg));
    void (routeFolderMessage(msg), routeFloorMenuMessage(msg), routeWhiteboardMessage(msg));
    switch (msg.t) {
      case 'worker.open':
        openWorkerTerminal(msg.workerId);
        break;
      case 'welcome': {
        for (let i = 0; i < 5; i++) setTimeout(() => net.send({ t: 'ping', at: performance.now() }), 200 + i * 500);
        if (firstWelcome) {
          void ((firstWelcome = false), setPlace(), syncStack());
          const spot = standSpot(
            msg.arrival,
            (x, y, z) => player.blockedAt(x, z, y),
            builtFloors().findIndex((f) => f.id === msg.arrival.floor),
          );
          if (spot) void (placeAt(spot), arrive('back'));
          else void (placeInCar(msg.arrival.at), arrive());
          const notice = removedFloorNotice(msg.arrival, wasOn, lastSpot(), store.floor);
          if (notice) toast(notice, 'warn');
        } else if (store.floor && store.floor !== wasOn) {
          takenAway();
          if (world.carrying) setCarrying(null);
          arrive();
          const notice = removedFloorNotice(msg.arrival, wasOn, lastSpot(), store.floor);
          if (notice) toast(notice, 'warn');
        } else if (!store.floor) arrive();
        const openId = openTerminalFor();
        const following = changesLogFor();
        if (openId === OFFICE_SHELL_ID) net.send({ t: 'shell.attach' });
        else if (openId && store.worker(openId)) {
          const stream = openTerminalStreams() || following === openId;
          net.send({ t: 'worker.attach', workerId: openId, ...(stream ? {} : { stream: false }) });
        }
        const watching = openChangesFor();
        if (watching && store.workers.has(watching.workerId)) net.send({ t: 'changes.watch', ...watching });
        if (following && following !== openId && store.workers.has(following)) net.send({ t: 'worker.attach', workerId: following });
        void (host.hud.renderProject(), host.hud.refresh());
        if (!bootVersion) bootVersion = msg.version;
        else if (msg.version !== bootVersion || restarting()) showUpgraded(msg.upgrade);
        void ((upgradePhase = msg.upgrade.phase), followWorkerLink());
        break;
      }
      case 'floor.enter':
        if (floorTravel.trip && openTerminalFor() === OFFICE_SHELL_ID) net.send({ t: 'shell.attach' });
        if (!floorTravel.trip) takenAway();
        if (floorTravel.trip?.how === 'switch' && msg.arrival.at) {
          const at = msg.arrival.at;
          void (player.pos.set(at.x, at.y, at.z), (player.vy = 0));
        }
        if (world.carrying) void (toast(`📌 #${world.carrying.issue} stayed behind on the other floor's board`), setCarrying(null));
        arrive();
        followWorkerLink();
        break;
      case 'floors':
        noticeWaiting();
        break;
      case 'worker.worktree':
        routeWorktreeMessage(msg);
        break;
      case 'toast': {
        if (msg.level === 'error') sound.ding('error');
        const el = toast(msg.text, msg.level);
        const id = msg.workerId;
        if (id && anyWorker(id)) void (el.classList.add('link'), (el.title = 'Open its terminal'), el.addEventListener('click', () => openWorkerTerminal(id)));
        break;
      }
      case 'upgrade':
        if (msg.state.phase === 'restarting') showRestarting(msg.state, net);
        if (msg.state.phase === 'failed' && upgradePhase === 'building') void (toast(`The upgrade failed, so the office stays on ${msg.state.current?.sha ?? 'this version'}`, 'error'), sound.ding('error'));
        upgradePhase = msg.state.phase;
        break;
      case 'gong':
        gongRang(msg.why, msg.pr);
        break;
      case 'automation.run': {
        const { id } = msg;
        runCommand(host.automation(), msg.cmd, msg.args).then(
          (value) => net.send({ t: 'automation.result', id, ok: true, value }),
          (err: unknown) => net.send({ t: 'automation.result', id, ok: false, error: err instanceof Error ? err.message : String(err) }),
        );
        break;
      }
    }
    if (msg.t !== 'screen' && !NO_SCENE_WAKE.has(msg.t)) renderWake();
  });
  return {
    get firstWelcome() {
      return firstWelcome;
    },
    get hasWelcome() {
      return !!bootVersion;
    },
  };
}
