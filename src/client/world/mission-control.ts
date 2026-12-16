import * as THREE from 'three';
import { MISSION_HEAD } from '../../shared/layout';
import { ORCHESTRATOR_COLOR, ORCHESTRATOR_ID, ORCHESTRATOR_NAME, type MissionControlState } from '../../shared/mission-control';
import type { WorkerInfo } from '../../shared/protocol';
import { ORCHESTRATOR_SPOT, botChairs, chairSpot, missionBadge, orchestratorPhase, type MissionSpot, type MissionView, type OrchestratorPhase } from '../mission-office';
import { Worker } from './character';
import { finishDisplay } from './board-frame';
import { MissionScreens, phaseColor } from './mission-screens';
import type { Interactable, MissionMounts } from './office';
import { mesh, toonUnique } from './toon';
export type MissionAgentView = { id: string; model: Worker; it: Interactable; status: string; acked: boolean; color: string; name: string; chair?: number };
const ORCHESTRATOR_SCALE = 0.95;
const SEATED = { y: 0.4, scale: 0.82 };
export class MissionRoom {
  readonly group = new THREE.Group();
  readonly screens = new MissionScreens();
  readonly orchestratorSpot: Interactable = { kind: 'orchestrator', x: ORCHESTRATOR_SPOT.x, z: ORCHESTRATOR_SPOT.z, radius: 1.8, agentId: ORCHESTRATOR_ID };
  readonly views = new Map<string, MissionAgentView>();
  private ringMat = toonUnique(ORCHESTRATOR_COLOR);
  private phase: OrchestratorPhase = 'off';
  private pulseT = 0;
  constructor(
    mounts: MissionMounts,
    private interactables: Interactable[],
  ) {
    void ((this.group.name = 'mission-control'), (mounts.board.material.map = this.screens.board), (mounts.roster.material.map = this.screens.roster), (mounts.sign.material.map = this.screens.sign));
    for (const m of [mounts.board, mounts.roster, mounts.sign]) m.material.needsUpdate = true;
    for (const face of [mounts.board, mounts.roster]) if (face.parent) finishDisplay(face.parent);
    void ((mounts.board.userData.interact = this.orchestratorSpot), interactables.push(this.orchestratorSpot));
    const ring = mesh(new THREE.TorusGeometry(MISSION_HEAD.radius - 0.015, 0.016, 6, 40).rotateX(Math.PI / 2), this.ringMat, MISSION_HEAD.x, MISSION_HEAD.height, MISSION_HEAD.z);
    void ((ring.name = 'mission-ring'), ring.updateMatrix(), (ring.matrixAutoUpdate = false), this.group.add(ring), this.paintRing());
  }
  get orchestrator(): MissionAgentView | undefined {
    return this.views.get(ORCHESTRATOR_ID);
  }
  get animating(): boolean {
    if (this.phase === 'needs_input') return true;
    for (const v of this.views.values()) if (v.model.animating) return true;
    return false;
  }
  sync(state: MissionControlState | undefined, floorWorkers: readonly WorkerInfo[], view: MissionView, dress: (v: MissionAgentView, w: WorkerInfo) => void): boolean {
    void ((this.phase = orchestratorPhase(state)), this.paintRing(), this.screens.render(view));
    const want = new Map<string, { w: WorkerInfo | undefined; color: string; spot: MissionSpot; chair?: number }>();
    const o = state?.orchestrator;
    if (o?.settings.on) want.set(ORCHESTRATOR_ID, { w: o.agent?.worker, color: ORCHESTRATOR_COLOR, spot: ORCHESTRATOR_SPOT });
    const chairs = botChairs(state);
    for (const b of state?.bots ?? []) {
      const chair = chairs.get(b.worker.id);
      const spot = chair === undefined ? undefined : chairSpot(chair);
      if (spot) want.set(b.worker.id, { w: b.worker, color: b.worker.color, spot, chair });
    }
    for (const [id, v] of this.views) {
      const next = want.get(id);
      if (next && v.color === next.color) continue;
      this.remove(id);
    }
    let added = false;
    for (const [id, { w, color, spot, chair }] of want) {
      let v = this.views.get(id);
      if (!v) void ((v = this.add(id, w?.name ?? ORCHESTRATOR_NAME, color, chair)), (added = true));
      if (v.chair !== chair || !v.model.root.parent) this.place(v, spot, chair);
      if (w) dress(v, w);
      else void (v.model.setStatus(this.phase === 'blocked' ? 'offline' : 'idle', false), v.model.setTask(undefined), v.model.setTodos(undefined), v.model.setAction(undefined), (v.status = ''));
      const name = w?.name ?? ORCHESTRATOR_NAME;
      if (v.name !== name) void ((v.name = name), v.model.setName(name));
      v.model.setTeam(missionBadge(w ?? { id, name: ORCHESTRATOR_NAME, color: ORCHESTRATOR_COLOR }, floorWorkers));
    }
    return added;
  }
  update(dt: number) {
    if (this.phase !== 'needs_input') return;
    this.pulseT += dt;
    const k = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(this.pulseT * 5));
    this.ringMat.emissive.set(phaseColor(this.phase)).multiplyScalar(k);
  }
  private paintRing() {
    const c = phaseColor(this.phase);
    void (this.ringMat.color.set(c), this.ringMat.emissive.set(c).multiplyScalar(this.phase === 'off' ? 0 : 0.7));
  }
  private add(id: string, name: string, color: string, chair: number | undefined): MissionAgentView {
    const model = new Worker(name, color, 0.5);
    const orchestrator = id === ORCHESTRATOR_ID;
    const it: Interactable = orchestrator ? this.orchestratorSpot : { kind: 'bot', x: 0, z: 0, radius: 0.9, agentId: id };
    if (!orchestrator) this.interactables.push(it);
    void ((model.root.userData.interact = it), model.setPropSpot(new THREE.Vector3(orchestrator ? -0.62 : -0.7, 1.1, orchestrator ? 0.2 : 0.5)));
    const v: MissionAgentView = { id, model, it, status: '', acked: true, color, name, chair };
    return this.views.set(id, v), v;
  }
  private place(v: MissionAgentView, spot: MissionSpot, chair: number | undefined) {
    const orchestrator = v.id === ORCHESTRATOR_ID;
    const root = v.model.root;
    void (v.model.setSeat(orchestrator ? 'plinth' : 'chair'), root.position.set(spot.x, orchestrator ? MISSION_HEAD.height : SEATED.y, spot.z), (root.rotation.y = spot.rotY));
    void (root.scale.setScalar(orchestrator ? ORCHESTRATOR_SCALE : SEATED.scale), (v.chair = chair), (v.it.x = spot.x), (v.it.z = spot.z), this.group.add(root));
  }
  private remove(id: string) {
    const v = this.views.get(id);
    if (!v) return;
    void (v.model.root.removeFromParent(), v.model.dispose());
    if (v.it !== this.orchestratorSpot) {
      const i = this.interactables.indexOf(v.it);
      if (i >= 0) this.interactables.splice(i, 1);
    }
    this.views.delete(id);
  }
}
