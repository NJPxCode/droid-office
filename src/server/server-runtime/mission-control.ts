import { createOfficeMcp } from '../office-mcp/index.js';
import type { OwnerOffice } from '../office-mcp/owner.js';
import { ORCHESTRATOR_ID, type MissionControlState } from '../../shared/mission-control.js';
import { RemoteMcp } from '../remote-mcp-http.js';
import { Orchestrator } from '../orchestrator.js';
import { missionTeam, type BuildingAgents } from '../building-agent.js';
import { GeminiDecisionsStore } from '../gemini-decisions.js';
import { GeminiConnection } from '../gemini-connection.js';
import { WakeFilter } from '../wake-filter.js';
import type { ThreadWatchHub } from '../thread-watch.js';

import type { Config } from '../config.js';
import type { Floor } from '../floor.js';
import type { ClientTransport, ToastAll, WorkerFloor } from './runtime-types.js';
import type { OfficeMcpServer } from '../office-mcp/index.js';
import type { RemoteWorkers } from '../remote-workers.js';
import type { RemoteOffice } from '../remote-office.js';
import type { Subagents } from '../subagents.js';
import type { OfficePrompts } from '../prompts.js';
import type { Answers } from '../answers.js';
import type { WhiteboardPresenter } from './whiteboard-present.js';

interface MissionControlDependencies {
  threadWatches: () => ThreadWatchHub | undefined;
  transport: Pick<ClientTransport, 'termData' | 'termGeometry' | 'broadcast'>;
  cfg: Config;
  hookUrl: string;
  prompts: OfficePrompts;
  floors: Map<string, Floor>;
  droidReadyNow: () => boolean;
  subagents: Subagents;
  modelGate: (model: string | undefined) => string | undefined;
  answers: Answers;
  toastAll: ToastAll;
  syncDroidSettings: () => void;
  workerFloor: WorkerFloor;
  remoteWorkers: RemoteWorkers;
  remoteOffice: RemoteOffice;
  ownerOffice: () => OwnerOffice;
  setOfficeMcp: (server: OfficeMcpServer) => void;
  deepLinkBase: () => string | undefined;
  whiteboardPresent: Pick<WhiteboardPresenter, 'present' | 'queuePending'>;
}

export function createMissionControl({
  transport: { termData, termGeometry, broadcast },
  cfg,
  hookUrl,
  prompts,
  floors,
  droidReadyNow,
  subagents,
  modelGate,
  answers,
  toastAll,
  syncDroidSettings,
  workerFloor,
  remoteWorkers,
  remoteOffice,
  ownerOffice,
  setOfficeMcp,
  deepLinkBase,
  threadWatches,
  whiteboardPresent,
}: MissionControlDependencies) {
  // --- Mission Control: the building's agents, with no desk on any floor (docs/mission-control.md) ---
  const orchestrator = new Orchestrator({
    dataDir: cfg.dataDir,
    agentCmd: cfg.agentCmd,
    agentArgs: cfg.agentArgs,
    hook: { url: hookUrl, token: '' },
    prompts,
    floors: () => [...floors.values()],
    unready: () => {
      if (!droidReadyNow()) return { why: 'Droid isn’t ready on this computer. Install it and sign in from ⚙️ Settings → Connections → Droid.', pane: 'connections' };
      if (subagents.settings.officeMcp === false) return { why: 'Office tools (the Office MCP) are off. Turn them on in ⚙️ Settings → Subagents & visits → Office MCP.', pane: 'subagents' };
      return undefined;
    },
    modelGate,
    changed: () => {
      answers.changed(ORCHESTRATOR_ID, orchestrator.info?.status);
      if (orchestrator.info) threadWatches()?.notifyWorker(ORCHESTRATOR_ID);
      else threadWatches()?.unwatchWorker(ORCHESTRATOR_ID);
      missionChanged();
    },
    data: termData,
    resize: termGeometry,
    screen: (workerId, frame) => {
      threadWatches()?.screenChanged(workerId);
      broadcast({ t: 'screen', workerId, ...frame }, undefined, true);
    },
    toast: (text, level) => toastAll(text, level),
  });
  orchestrator.workers.beforeLaunch = syncDroidSettings;
  /** A worker's own manager: its floor's, or the Orchestrator's. */
  const workersOf = (workerId: string) => (workerId === ORCHESTRATOR_ID ? orchestrator.workers : workerFloor(workerId)?.workers);
  const buildingAgents: BuildingAgents = {
    identity: (id) => (id === ORCHESTRATOR_ID ? orchestrator.identity() : remoteWorkers.identity(id)),
    known: (id) => id === ORCHESTRATOR_ID || !!remoteWorkers.identity(id),
    tell: (id, text, floor) => (id === ORCHESTRATOR_ID ? orchestrator.tell(text) : remoteOffice.tell(id, text, floor)),
  };
  const missionState = (): MissionControlState => {
    const open = [...floors.values()];
    return {
      orchestrator: orchestrator.state(),
      bots: remoteWorkers.workers().map((worker) => {
        const lastUsedAt = remoteWorkers.lastUsedAt(worker.id);
        const grokBot = remoteWorkers.isGrokBot(worker.id);
        return { worker, team: missionTeam(open, worker.id), ...(lastUsedAt ? { lastUsedAt } : {}), ...(grokBot ? { grokBot: true } : {}) };
      }),
    };
  };
  // Every hook and team change reaches it: tell everyone at most a few times a second, and only what changed.
  let missionSent = '';
  let missionTimer: NodeJS.Timeout | undefined;
  const missionChanged = () => {
    missionTimer ??= setTimeout(() => {
      missionTimer = undefined;
      const state = missionState();
      const json = JSON.stringify(state);
      if (json === missionSent) return;
      missionSent = json;
      broadcast({ t: 'missionControl', state });
    }, 150);
  };
  const officeMcpFloor = (id: string) => {
    const floor = workerFloor(id);
    return floor ? { id: floor.id, name: floor.def.name, dir: floor.dir, workers: floor.workers, team: floor.team, visits: floor.visits, whiteboard: floor.whiteboard } : undefined;
  };
  // ownerOffice is declared with the message handler below; nothing calls it before the office is serving.
  const ownerBridge: OwnerOffice = {
    floors: () => ownerOffice().floors(),
    mission: () => ownerOffice().mission(),
    tail: (...a) => ownerOffice().tail(...a),
    inspect: (...a) => ownerOffice().inspect?.(...a),
    labelsOn: () => ownerOffice().labelsOn?.() ?? true,
    workerMeta: (id) => ownerOffice().workerMeta?.(id),
    threadImages: (...a) => ownerOffice().threadImages?.(...a) ?? Promise.resolve([]),
    act: (...a) => ownerOffice().act(...a),
  };
  orchestrator.workers.setSharedImages(remoteOffice.images);
  const geminiStore = new GeminiDecisionsStore(cfg.dataDir);
  let wakeTelemetryTimer: NodeJS.Timeout | undefined;
  // With the gate off, nothing would ever route a held batch again.
  const flushWakeHolds = () => {
    for (const f of floors.values()) f.team.flushHolds();
  };
  // The inter-agent noise gate (docs/office-mcp.md#inter-agent-noise-gate): routes team traffic, failing open.
  const wakeFilter = new WakeFilter({
    store: geminiStore,
    onChange: () => {
      wakeTelemetryTimer ??= setTimeout(() => {
        wakeTelemetryTimer = undefined;
        broadcast({ t: 'gemini', state: gemini!.state() });
      }, 400);
      wakeTelemetryTimer.unref?.();
    },
  });
  setOfficeMcp(
    createOfficeMcp({
      wakeFilter,
      hookUrl,
      deepLinkBase,
      answers,
      settings: () => subagents.settings,
      floor: officeMcpFloor,
      remote: remoteOffice,
      images: remoteOffice.images,
      owner: ownerBridge,
      orchestrator: { authenticate: (id, token) => orchestrator.authenticate(id, token), cwd: orchestrator.cwd },
      present: whiteboardPresent.present,
      queuePresent: whiteboardPresent.queuePending,
    }),
  );
  let gemini: GeminiConnection | undefined;
  const connectGemini = () => {
    return (gemini = new GeminiConnection({
      store: geminiStore,
      broadcastGemini: (state) => broadcast({ t: 'gemini', state }),
      wakeTelemetry: () => wakeFilter.telemetry(),
    }));
  };

  let remoteMcp: RemoteMcp | undefined;
  const startRemoteMcp = () => {
    if (cfg.remoteMcp) {
      remoteMcp = new RemoteMcp({
        dataDir: cfg.dataDir,
        office: remoteOffice,
        mcp: {
          deepLinkBase,
          answers,
          images: remoteOffice.images,
          owner: ownerBridge,
          settings: () => subagents.settings,
          floor: officeMcpFloor,
        },
      });
      // Tailscale may be slow or missing: the office opens without waiting, and Settings shows how it went.
      void remoteMcp.start();
    }
  };

  return {
    orchestrator,
    workersOf,
    buildingAgents,
    missionState,
    missionChanged,
    wakeFilter,
    geminiStore,
    connectGemini,
    flushWakeHolds,
    startRemoteMcp,
    remoteMcp: () => remoteMcp,
    clearTimers: () => {
      clearTimeout(missionTimer);
      clearTimeout(wakeTelemetryTimer);
    },
  };
}
