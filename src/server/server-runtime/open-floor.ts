import { existsSync } from 'node:fs';
import { guestFloorIds } from '../../shared/guest-links.js';
import type { FloorDef } from '../building.js';
import { Floor, type FloorContext } from '../floor.js';
import { isAsleep } from '../../shared/status.js';
import { ORCHESTRATOR_ID } from '../../shared/mission-control.js';

import type { Config } from '../config.js';
import type { Client } from './client.js';
import type { ClientTransport, OfficeFactory } from './runtime-types.js';
import type { DroidCatalogue } from '../droid-models.js';
import type { ThreadWatchHub } from '../thread-watch.js';
import type { WorkerLabelPreferences } from '../worker-label-settings.js';
import type { RenderEngine } from '../whiteboard-render.js';
import type { LocalDaemon } from '../local-daemon.js';
import type { Subscriptions } from '../subscriptions/index.js';
import type { RemoteWorkers } from '../remote-workers.js';
import type { RemoteOffice } from '../remote-office.js';
import type { Benchmarks } from '../benchmarks.js';
import type { Answers } from '../answers.js';
import type { JiraOffice } from '../jira.js';
import type { Machine } from '../machine.js';
import type { FloorNavigation } from './floor-navigation.js';
import type { createFloorState } from './floor-state.js';
import type { createMissionControl } from './mission-control.js';
import type { createOfficePreferences } from './office-preferences.js';

interface FloorOpenerDependencies {
  floorState: Pick<ReturnType<typeof createFloorState>, 'chatProfile' | 'toastFloor' | 'floorActivity' | 'floorsChanged'>;
  transport: Pick<ClientTransport, 'toFloor' | 'termData' | 'termGeometry' | 'sendTo' | 'clearOffFloorThrottle' | 'broadcast' | 'broadcastOffFloorScreen'>;
  preferences: Pick<ReturnType<typeof createOfficePreferences>, 'prompts' | 'leaveOnMerge' | 'freshMain' | 'shellIntegration' | 'subagents'>;
  mission: Pick<ReturnType<typeof createMissionControl>, 'buildingAgents' | 'missionChanged' | 'orchestrator' | 'wakeFilter'>;
  cfg: Config;
  syncDroidSettings: () => void;
  droidSettingsFile: string | undefined;
  hookPort: number;
  localDaemon: LocalDaemon | undefined;
  factory: OfficeFactory;
  modelGate: (model: string | undefined) => string | undefined;
  clients: Map<string, Client>;
  answers: Answers;
  floors: Map<string, Floor>;
  threadWatches: ThreadWatchHub;
  renderer: RenderEngine | undefined;
  labelPreferences: WorkerLabelPreferences;
  subscriptions: Subscriptions;
  benchmarks: Benchmarks;
  machine: Machine;
  jira: JiraOffice;
  goToFloor: FloorNavigation['goToFloor'];
  droidModels: DroidCatalogue;
  remoteWorkers: RemoteWorkers;
  remoteOffice: RemoteOffice;
  onWhiteboardCardRemoved?: (floorId: string, card: string) => void;
  onAppFirstBuild?: (floorId: string, card: string, ok: boolean) => boolean | undefined;
}

export function createFloorOpener({
  floorState: { chatProfile, toastFloor, floorActivity, floorsChanged },
  transport: { toFloor, termData, termGeometry, sendTo, clearOffFloorThrottle, broadcast, broadcastOffFloorScreen },
  preferences: { prompts, leaveOnMerge, freshMain, shellIntegration, subagents },
  mission: { buildingAgents, missionChanged, orchestrator, wakeFilter },
  cfg,
  syncDroidSettings,
  droidSettingsFile,
  hookPort,
  localDaemon,
  factory,
  modelGate,
  clients,
  answers,
  floors,
  threadWatches,
  renderer,
  labelPreferences,
  subscriptions,
  benchmarks,
  machine,
  jira,
  goToFloor,
  droidModels,
  remoteWorkers,
  remoteOffice,
  onWhiteboardCardRemoved,
  onAppFirstBuild,
}: FloorOpenerDependencies) {
  const floorContext: FloorContext = {
    chatProfile: () => chatProfile.get(),
    building: buildingAgents,
    agentCmd: cfg.agentCmd,
    agentArgs: cfg.agentArgs,
    beforeLaunch: syncDroidSettings,
    sshApiKey: () => factory.office.key(),
    droidSettingsFile,
    sessionProvisioner: localDaemon,
    hook: { url: `http://127.0.0.1:${hookPort}`, token: '' },
    capacity: machine,
    jira,
    prompts,
    emit: toFloor,
    toast: toastFloor,
    termData,
    termGeometry,
    changes: (state, ids) => {
      for (const id of ids) {
        const c = clients.get(id);
        if (c) sendTo(c, { t: 'changes', state });
      }
    },
    workerChanged: (floor, w, about) => {
      answers.changed(typeof w === 'string' ? w : w.id, typeof w === 'string' ? undefined : w.status);
      if (typeof w === 'string') {
        threadWatches?.unwatchWorker(w);
        for (const c of clients.values()) if (c.guest?.workerId === w) floor.chat.leave(c);
      } else threadWatches?.notifyWorker(w.id);
      if (typeof w === 'string' || w.status !== 'needs_input') clearOffFloorThrottle(typeof w === 'string' ? w : w.id);
      if (floors.get(floor.id) === floor) {
        if (typeof w === 'string') broadcast({ t: 'building.remove', floor: floor.id, workerId: w }, undefined, false, about);
        else {
          broadcast({ t: 'building.worker', floor: floor.id, worker: w });
          if (w.status === 'needs_input') broadcastOffFloorScreen(floor, w.id);
        }
      }
      // A building lead's held batch may span floors: a teammate settling here can complete it there.
      if (typeof w !== 'string' && w.lead) for (const f of floors.values()) if (f !== floor) f.team.recheckHolds(w.lead);
      // Counted now rather than when the floor list next goes out, so a worker hired and gone within it still counts.
      if (floors.get(floor.id) === floor)
        floorActivity.observe(
          floor.id,
          floor.everyone().map((x) => x.id),
        );
      machine.workersChanged();
      floorsChanged();
      missionChanged();
    },
    offFloorScreen: broadcastOffFloorScreen,
    screenChanged: (workerId) => threadWatches?.screenChanged(workerId),
    connections: (floor) => {
      let n = 0;
      // The owner looking keeps a floor's boards fresh; a share link's guest does not.
      for (const c of clients.values()) if (c.floor === floor.id && !c.guest) n++;
      return n;
    },
    watches: (clientId) => !clients.get(clientId)?.guest,
    leaveOnMerge: () => leaveOnMerge.on,
    freshMain: () => freshMain.on,
    shellIntegration: () => shellIntegration.on,
    onWhiteboardCardRemoved,
    onAppFirstBuild,
    subagents: () => subagents.settings,
    droidModels: droidModels.get,
    modelGate,
    modelAvailability: (model) => subscriptions.availability(model),
    modelUsage: (model, now) => subscriptions.usage(model, now),
    modelBenchmarks: (name) => benchmarks.forModel(name),
    recheckModels: () => subscriptions.recheck(),
    factory: () => factory.state(),
    recheckFactoryLimits: () => factory.recheckLimits(),
    workerLabelsOn: () => labelPreferences.get().on,
    floor: (id) => floors.get(id),
    liveDeskElsewhere: (floor, deskId) => {
      for (const other of floors.values()) {
        if (other === floor) continue;
        const holder = other.everyone().find((w) => w.deskId === deskId && !w.remote && !isAsleep(w.status));
        if (holder) return { worker: holder, floorName: other.def.name };
      }
      return undefined;
    },
    liveNamesElsewhere: (floor) => {
      const names: string[] = [];
      for (const other of floors.values()) {
        if (other === floor) continue;
        for (const w of other.everyone()) if (!isAsleep(w.status)) names.push(w.name);
      }
      const orch = orchestrator.rosterAgent()?.worker;
      if (orch) names.push(orch.name);
      for (const bot of remoteWorkers.list()) names.push(bot.name);
      return names;
    },
    allNamesElsewhere: (floor) => {
      const names: string[] = [];
      for (const other of floors.values()) {
        if (other === floor) continue;
        for (const w of other.everyone()) names.push(w.name);
      }
      const orch = orchestrator.rosterAgent()?.worker;
      if (orch) names.push(orch.name);
      for (const bot of remoteWorkers.list()) names.push(bot.name);
      return names;
    },
    pullsChanged: (floor) => {
      if (floors.get(floor.id) === floor) broadcast({ t: 'building.pulls', floor: floor.id, pulls: floor.board.pulls.items });
      for (const f of floors.values()) if (f !== floor && worksIn(f, floor)) f.sendLandedHome();
    },
    lent: (floor) => [...floors.values()].some((f) => f !== floor && worksIn(f, floor)),
    renderer,
    sharedImages: remoteOffice.images,
    wakeFilter,
    leadView: (lead) => {
      if (lead === ORCHESTRATOR_ID) {
        const w = orchestrator.workers.get(lead);
        const steps = orchestrator.workers.runtime(lead)?.todoSteps;
        return {
          name: w?.name ?? 'Orchestrator',
          building: true,
          ...(w?.status ? { status: w.status } : {}),
          ...(w?.task ? { task: `${w.task.name}: ${w.task.summary}` } : {}),
          ...(steps?.length ? { steps: steps.map((s) => ({ content: s.content, status: s.status })) } : {}),
          ...(w ? { tail: orchestrator.workers.tail(lead, 30) } : {}),
        };
      }
      const bot = remoteWorkers.identity(lead);
      return bot ? { name: bot.name, building: true, status: remoteWorkers.isGrokBot(lead) ? 'remote Grok Bot (woken by webhook push)' : 'remote bot (reads its office_inbox)' } : undefined;
    },
    teammatesElsewhere: (floor, lead, rich) => [...floors.values()].filter((f) => f !== floor).flatMap((f) => f.team.localTeammates(lead, rich).map((t) => ({ ...t, floor: f.def.name }))),
  };
  /** Whether a worker on `from` works in `on`'s project too (see WorkerInfo.repos). */
  const worksIn = (from: Floor, on: Floor) => from.workers.list().some((w) => w.repos?.some((r) => r.floor === on.id));
  const openFloor = (def: FloorDef): Floor | undefined => {
    if (!existsSync(def.dir)) {
      console.error(`droid-office: the ${def.name} floor's checkout is gone (${def.dir}) — it stays closed until it's back`);
      return undefined;
    }
    try {
      const floor = new Floor(def, floorContext);
      floors.set(def.id, floor);
      syncDroidSettings();
      remoteOffice.syncWatches();
      for (const worker of floor.everyone()) {
        broadcast({ t: 'building.worker', floor: floor.id, worker });
        if (worker.status === 'needs_input') broadcastOffFloorScreen(floor, worker.id);
      }
      if (floor.board.pulls.items.length) broadcast({ t: 'building.pulls', floor: floor.id, pulls: floor.board.pulls.items });
      // A floor or single-worker link waiting in the lobby for one of its floors is back on it.
      for (const c of clients.values()) if (c.guest && c.guest.session.scope !== 'office' && c.floor === null && guestFloorIds(c.guest).includes(floor.id)) goToFloor(c, floor);
      return floor;
    } catch (err) {
      console.error(`droid-office: couldn't open the ${def.name} floor: ${(err as Error).message}`);
      return undefined;
    }
  };

  return openFloor;
}
