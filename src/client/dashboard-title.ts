import { orchestratorNeedsOwner, ORCHESTRATOR_ID, type MissionControlState } from '../shared/mission-control';
import { needsOwnerAttention } from '../shared/status';
import type { BuildingWorkerRow } from './dashboard-building';
export function buildingWaitingCount({ buildingRows, mission }: { buildingRows: readonly BuildingWorkerRow[]; mission?: MissionControlState }): number {
  const waiting = new Set<string>();
  for (const { worker, kind } of buildingRows) if (kind !== 'bot' && !worker.remote && worker.kind !== 'shell' && needsOwnerAttention(worker)) waiting.add(worker.id);
  if (orchestratorNeedsOwner(mission)) waiting.add(ORCHESTRATOR_ID);
  return waiting.size;
}
export const companionDocumentTitle = (officeName: string, waiting: number, nativeCompanion: boolean): string => `${waiting > 0 ? `(${waiting}) ` : ''}${officeName} · ${nativeCompanion ? 'Companion' : 'Web companion'}`;
