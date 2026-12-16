import * as THREE from 'three';
import { SLAB, seatPlace, type SeatDef, type SeatPlace } from '../../../shared/layout';
import type { GhIssue, WorkerInfo } from '../../../shared/protocol';
import { isAsleep } from '../../../shared/status';
import { orchestratorStarted } from '../../mission';
import type { Sidearm } from '../../world/wand';
import type { InteractKind, Interactable } from '../../world/office';
import type { BoardSpot } from '../../world/board-layout';
import { firstVisibleIntersection } from '../../world/picking';
import type { AimedHit, WorldInteractionHost } from './types';
export const CROSSHAIR = new THREE.Vector2(0, 0);
export function rAction(target: Pick<Interactable, 'kind' | 'deskId'> | null, store: Pick<WorldInteractionHost['store'], 'workerAtDesk' | 'missionControl'>, drawn: Sidearm | null) {
  if (target?.kind === 'desk' && target.deskId) {
    const worker = store.workerAtDesk(target.deskId);
    if (worker && isAsleep(worker.status)) return { kind: 'resume', worker, label: worker.kind === 'shell' ? 'Restart' : 'Resume' } as const;
  }
  if (target?.kind === 'orchestrator' && orchestratorStarted(store.missionControl)) return { kind: 'restart', label: 'Restart' } as const;
  return drawn === 'magnum' ? ({ kind: 'reload', label: 'Reload' } as const) : null;
}
export const REACH: Record<InteractKind, number> = {
  desk: 4.5,
  issues: 9,
  pulls: 9,
  actions: 9,
  ci: 9,
  whiteboard: 9,
  computers: 9,
  decor: 9,
  elevator: 4.5,
  gong: 3.5,
  jukebox: 4,
  seat: 3,
  ladder: 3,
  bookshelf: 4,
  orchestrator: 7,
  bot: 4,
};
const MAX_REACH = Math.max(...Object.values(REACH));
export function freePlace(seat: SeatDef, playerPos: { x: number; z: number }): SeatPlace | null {
  let best: SeatPlace | null = null;
  let bestD = Infinity;
  for (let i = 0; i < seat.places.length; i++) {
    const place = seatPlace(seat, i);
    const d = Math.hypot(place.x - playerPos.x, place.z - playerPos.z);
    if (d < bestD) void ((best = place), (bestD = d));
  }
  return best;
}
export function pickProximityTarget(playerPos: { x: number; y: number; z: number }, usable: () => Interactable[][]): Interactable | null {
  if (playerPos.y < -SLAB - 1) return null;
  let best: Interactable | null = null;
  let bestD = Infinity;
  for (const list of usable())
    for (const it of list) {
      if (it.off) continue;
      if (Math.abs((it.y ?? 0) - playerPos.y) > 1.5) continue;
      const d = Math.hypot(it.x - playerPos.x, it.z - playerPos.z);
      if (d < it.radius && d < bestD) void ((best = it), (bestD = d));
    }
  return best;
}
export function aimedAt(raycaster: THREE.Raycaster, host: Pick<WorldInteractionHost, 'camera' | 'navigation' | 'office'>, ndc: THREE.Vector2, slack = 0): AimedHit | null {
  const { roof, upTop } = host.navigation;
  raycaster.setFromCamera(ndc, host.camera);
  const prevFar = raycaster.far;
  raycaster.far = Math.min(prevFar, MAX_REACH + slack + 0.01);
  let hit: THREE.Intersection | null;
  try {
    hit = firstVisibleIntersection(raycaster, upTop && roof ? roof.pickables : [host.office.group]);
  } finally {
    raycaster.far = prevFar;
  }
  if (!hit) return null;
  let it: Interactable | undefined = hit.instanceId !== undefined ? (hit.object.userData.instanceInteract as (Interactable | undefined)[] | undefined)?.[hit.instanceId] : undefined;
  let shown = true;
  for (let o: THREE.Object3D | null = hit.object; o; o = o.parent) {
    if (!o.visible) shown = false;
    it ??= o.userData.interact as Interactable | undefined;
  }
  return !shown || !it ? null : { it, near: hit.point.distanceTo(host.camera.position) <= REACH[it.kind] + slack, hit };
}
export function noteUnder(aim: { it: Interactable; hit: THREE.Intersection } | null, host: Pick<WorldInteractionHost, 'office' | 'wallBoards' | 'store'>): GhIssue | null {
  if (aim?.it.kind !== 'issues' || aim.hit.object !== host.office.boardMeshes.issues || !aim.hit.uv) return null;
  const n = host.wallBoards.issuesTex.noteAt(aim.hit.uv);
  return n === undefined ? null : (host.store.issues.items.find((i) => i.number === n) ?? null);
}
export const spotUnder = (aim: { it: Interactable; hit: THREE.Intersection } | null, host: Pick<WorldInteractionHost, 'office' | 'wallBoards'>): BoardSpot | null =>
  aim?.it.kind !== 'issues' || aim.hit.object !== host.office.boardMeshes.issues || !aim.hit.uv ? null : (host.wallBoards.issuesTex.spotAt(aim.hit.uv) ?? null);
export const runUnder = (aim: { it: Interactable; hit: THREE.Intersection } | null, host: Pick<WorldInteractionHost, 'office' | 'wallBoards'>): number | undefined =>
  aim?.it.kind !== 'actions' || aim.hit.object !== host.office.boardMeshes.actions || !aim.hit.uv ? undefined : host.wallBoards.pipelinesTex.runAt(aim.hit.uv);
export function cantTakeCard(w: WorkerInfo): string {
  if (w.kind === 'shell') return `${w.name} is a shell, not an agent`;
  if (w.lost) return `${w.name}'s worktree was deleted — press E at its desk to fix it`;
  return isAsleep(w.status) ? `${w.name} is asleep — press R to resume first` : w.status === 'needs_input' ? `${w.name} is waiting on an answer — open the terminal first` : '';
}
