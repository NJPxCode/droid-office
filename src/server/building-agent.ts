import { GLASS_ROOM } from '../shared/layout.js';
import { ORCHESTRATOR_ID, type MissionTeamMember } from '../shared/mission-control.js';
import type { WorkerInfo } from '../shared/protocol.js';
import { workerActivity } from '../shared/status.js';
export const isBuildingAgent = (w: Pick<WorkerInfo, 'id' | 'remote'> | undefined): boolean => !!w && (!!w.remote || w.id === ORCHESTRATOR_ID);
export const MISSION_CONTROL_DOOR = { x: (GLASS_ROOM.door.x0 + GLASS_ROOM.door.x1) / 2, z: GLASS_ROOM.minZ } as const;
export type BuildingAgents = { identity(id: string): WorkerInfo | undefined; known(id: string): boolean; tell(id: string, text: string, floor: string): string | undefined; awaitingBackground?(id: string): boolean };
export const missionTeam = (floors: readonly { id: string; def: { name: string }; workers: { list(): WorkerInfo[] } }[], lead: string): MissionTeamMember[] =>
  floors
    .flatMap((f) =>
      f.workers
        .list()
        .filter((w) => w.lead === lead)
        .map((w) => {
          const activity = workerActivity(w);
          return { at: w.createdAt, member: { id: w.id, name: w.name, floor: f.id, floorName: f.def.name, status: w.status, ...(w.task?.name ? { title: w.task.name } : {}), ...(activity ? { activity } : {}) } };
        }),
    )
    .sort((a, b) => a.at - b.at)
    .map((x) => x.member);
