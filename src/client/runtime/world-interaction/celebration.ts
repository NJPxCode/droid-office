import * as THREE from 'three';
import { DESK_BY_ID, FLOOR, LOFT, WALL_HEIGHT } from '../../../shared/layout';
import type { GongWhy } from '../../../shared/protocol';
import { isAsleep } from '../../../shared/status';
import { workerForPull } from '../../state';
import type { DeskView } from '../../world/office';
import type { Worker, Stage } from '../../world/character';
import type { Area } from '../../world/confetti';
import type { WorldInteractionHost } from './types';
export const CONFETTI_DENSITY = 3.5;
export const floorArea = (a: Area) => (a.maxX - a.minX) * (a.maxZ - a.minZ);
export function ceilingOver(x: number, z: number): number {
  const loft = x > LOFT.minX && x < LOFT.maxX && z > LOFT.minZ && z < LOFT.maxZ;
  return loft ? LOFT.y - 0.35 : WALL_HEIGHT - 0.1;
}
export function burstOver(confetti: WorldInteractionHost['confetti'], deskId: string, n: number) {
  const d = DESK_BY_ID.get(deskId);
  if (d) confetti.burst(d.x, 2.3, d.z, n);
}
function stageOf(desk: DeskView, model: Worker): Stage {
  const seat = model.root.parent!;
  void (seat.updateWorldMatrix(true, false), desk.stage.updateWorldMatrix(true, false));
  const m = seat.matrixWorld.clone().invert().multiply(desk.stage.matrixWorld);
  const pos = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  m.decompose(pos, turn, new THREE.Vector3());
  const ahead = new THREE.Vector3(0, 0, 1).applyQuaternion(turn);
  return { pos, yaw: Math.atan2(ahead.x, ahead.z) };
}
export function triggerDanceParty(host: Pick<WorldInteractionHost, 'office' | 'store' | 'workerScene'>) {
  for (const [id, v] of host.workerScene.workerViews) {
    const desk = host.office.desks.get(v.deskId);
    if (desk && !isAsleep(host.store.workers.get(id)?.status ?? 'offline')) v.model.dance(stageOf(desk, v.model));
  }
}
export function triggerGongRang(host: Pick<WorldInteractionHost, 'office' | 'sound' | 'confetti' | 'store' | 'workerScene'>, why: GongWhy, pr?: number) {
  void (host.office.gong.strike(why === 'hit' ? 0.7 : 1), host.sound.gong(why));
  const top = host.office.gong.top;
  if (why === 'merged') {
    void (host.confetti.rain(FLOOR, floorArea(FLOOR) * CONFETTI_DENSITY, 3, ceilingOver), host.confetti.rain(LOFT, floorArea(LOFT) * CONFETTI_DENSITY, 3, () => LOFT.y + LOFT.height - 0.1));
    const it = host.store.pulls.items.find((p) => p.number === pr);
    const w = pr === undefined ? undefined : workerForPull(host.store.workers.values(), it ?? { number: pr, headRefName: '' });
    if (w && host.workerScene.workerViews.has(w.id)) burstOver(host.confetti, w.deskId, 220);
    else host.confetti.burst(top.x, top.y, top.z, 220);
    triggerDanceParty(host);
  }
}
