import * as THREE from 'three';
import { visitRoute, visitSpot, type Visit, type VisitPhase } from '../../shared/visits';
import type { VisitPose, Worker } from './character';
import type { DeskView } from './office';
import { pointAlong, routeLength, SEATED, stepProgress, visitProgress, type RoutePoint } from './visit-path';
const FEET = 0.07;
const HOP_ARC = 0.35;
export type Seated = { model: Worker; desk: DeskView };
export type VisitStep = 'seated' | 'getting up' | 'walking' | 'at spot' | 'walking back' | 'sitting down';
export type VisitorInfo = { visit: string | null; host: string | null; phase: VisitPhase | null; step: VisitStep; pose: VisitPose | null; x: number; z: number; facing: number; lean: number };
type Walker = {
  id: string;
  model: Worker;
  desk: DeskView;
  visit: Visit | null;
  next: Visit | null;
  key: string;
  route: [number, number][];
  length: number;
  offHeading: number;
  spotHeading: number;
  u: number;
  backFrom: number | null;
  out: boolean;
  seat: THREE.Vector3;
  seatHeading: number;
  scale: number;
  heading: number;
  step: VisitStep;
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const scratch = new THREE.Vector3();
const at: RoutePoint = { x: 0, z: 0, heading: 0 };
export class Visitors {
  private walkers = new Map<string, Walker>();
  private stirring = false;
  constructor(
    private parent: THREE.Object3D,
    private ground: (x: number, z: number, y: number) => number,
    private seatOf: (workerId: string) => Seated | undefined,
    private now: () => number,
  ) {}
  get moving(): boolean {
    return this.stirring;
  }
  sync(visits: readonly Visit[]) {
    const on = new Set<string>();
    for (const v of visits) {
      const me = this.seatOf(v.visitor);
      if (!me || !this.seatOf(v.host)) continue;
      on.add(v.visitor);
      let w = this.walkers.get(v.visitor);
      if (w && w.model !== me.model) void (this.walkers.delete(v.visitor), (w = undefined));
      if (!w) {
        void ((w = this.walker(v.visitor, me)), this.walkers.set(v.visitor, w), this.plan(w, v), (w.backFrom = w.length), (w.u = this.target(w)));
        if (w.u > SEATED) {
          this.getUp(w);
          const along = w.u < w.length - 1e-3 ? (v.phase === 'returning' ? 1e-3 : -1e-3) : 0;
          this.pose(w, w.u + along, w.u, 0, true);
        }
        continue;
      }
      if (w.key === this.keyOf(v)) void ((w.visit = v), (w.next = null));
      else if (!w.out) this.plan(w, v);
      else void ((w.visit = null), (w.next = v));
    }
    for (const w of this.walkers.values()) {
      if (on.has(w.id)) continue;
      void ((w.visit = null), (w.next = null));
    }
  }
  update(dt: number) {
    const now = this.now();
    this.stirring = false;
    for (const w of this.walkers.values()) {
      const target = this.target(w, now);
      const before = w.u;
      w.u = stepProgress(w.u, target, dt, w.length);
      if (w.u <= SEATED && target <= SEATED) {
        if (w.out) this.sitDown(w);
        w.step = 'seated';
        if (w.next) {
          const v = w.next;
          w.next = null;
          if (this.seatOf(v.visitor) && this.seatOf(v.host)) this.plan(w, v);
        } else if (!w.visit) this.walkers.delete(w.id);
        continue;
      }
      if (!w.out) this.getUp(w);
      this.pose(w, before, target, dt, false);
    }
  }
  release(workerId: string) {
    const w = this.walkers.get(workerId);
    if (!w) return;
    if (w.out) this.sitDown(w);
    this.walkers.delete(workerId);
  }
  clear() {
    for (const id of [...this.walkers.keys()]) this.release(id);
  }
  info(workerId: string): VisitorInfo | null {
    const w = this.walkers.get(workerId);
    if (!w) return null;
    const p = w.model.root.getWorldPosition(scratch);
    return { visit: w.visit?.id ?? null, host: w.visit?.host ?? null, phase: w.visit?.phase ?? null, step: w.step, pose: w.model.visitPose, x: p.x, z: p.z, facing: wrap((w.out ? w.heading : w.seatHeading) - Math.PI), lean: w.model.lean };
  }
  private keyOf(v: Visit): string {
    return `${this.seatOf(v.visitor)?.desk.def.id}|${this.seatOf(v.host)?.desk.def.id}|${v.slot}`;
  }
  private walker(id: string, me: Seated): Walker {
    const heading = me.desk.def.rotY + Math.PI;
    return {
      id,
      model: me.model,
      desk: me.desk,
      visit: null,
      next: null,
      key: '',
      route: [],
      length: 0,
      offHeading: heading,
      spotHeading: heading,
      u: SEATED,
      backFrom: null,
      out: false,
      seat: new THREE.Vector3(),
      seatHeading: heading,
      scale: 1,
      heading,
      step: 'seated',
    };
  }
  private plan(w: Walker, v: Visit) {
    const hostDesk = this.seatOf(v.host)!.desk.def.id;
    const route = visitRoute(w.desk.def.id, hostDesk, v.slot);
    const spot = visitSpot(hostDesk, v.slot);
    void ((w.visit = v), (w.backFrom = null), (w.key = this.keyOf(v)), (w.route = route), (w.length = routeLength(route)), (w.spotHeading = spot.rotY + Math.PI));
    w.offHeading = route.length > 1 ? Math.atan2(route[1][0] - route[0][0], route[1][1] - route[0][1]) : w.spotHeading;
  }
  private target(w: Walker, now = this.now()): number {
    const v = w.visit;
    if (!v) return SEATED;
    if (v.phase !== 'returning') return (w.backFrom = null), visitProgress(v.phase, now - v.since, w.length);
    return v.returnMs !== undefined ? visitProgress('walking', v.returnMs - Math.max(0, now - v.since), w.length) : ((w.backFrom ??= Math.min(w.u, w.length)), visitProgress('returning', now - v.since, w.backFrom));
  }
  private getUp(w: Walker) {
    const m = w.model;
    void (m.stopDancing(), w.desk.seatAnchor.updateWorldMatrix(true, false), w.desk.seatAnchor.getWorldPosition(w.seat), (w.scale = w.desk.seatAnchor.getWorldScale(scratch).x), (w.seatHeading = w.desk.def.rotY + Math.PI));
    void (this.parent.add(m.root), m.root.position.copy(w.seat), m.root.rotation.set(0, w.seatHeading, 0), m.root.scale.setScalar(w.scale), (w.heading = w.seatHeading), (w.out = true));
  }
  private sitDown(w: Walker) {
    const m = w.model;
    void (w.desk.seatAnchor.add(m.root), m.root.position.set(0, 0, 0), m.root.rotation.set(0, 0, 0), m.root.scale.setScalar(1), (m.walking = false), (m.visitPose = null), (w.out = false));
  }
  private pose(w: Walker, before: number, target: number, dt: number, snap: boolean) {
    const m = w.model;
    const pos = m.root.position;
    const moved = w.u - before;
    let want = w.heading;
    let walking = false;
    let there = false;
    if (w.u < 0) {
      const p = w.u - SEATED;
      const [x0, z0] = w.route[0];
      const floor = this.ground(x0, z0, w.seat.y) - FEET;
      pos.set(w.seat.x + (x0 - w.seat.x) * p, w.seat.y + (floor - w.seat.y) * p + Math.sin(p * Math.PI) * HOP_ARC, w.seat.z + (z0 - w.seat.z) * p);
      const up = target > w.u || (moved > 0 && target >= w.u);
      void ((want = up ? w.offHeading : w.seatHeading), (w.step = up ? 'getting up' : 'sitting down'), (this.stirring = true));
    } else {
      void (pointAlong(w.route, w.u, at), pos.set(at.x, this.ground(at.x, at.z, w.seat.y) - FEET, at.z), (walking = Math.abs(moved) > 1e-6), (there = !walking && w.u >= w.length - 1e-3));
      if (walking) void ((want = moved > 0 ? at.heading : at.heading + Math.PI), (w.step = moved > 0 ? 'walking' : 'walking back'), (this.stirring = true));
      else if (there) void ((want = w.spotHeading), (w.step = 'at spot'));
    }
    void ((w.heading = snap ? want : w.heading + wrap(want - w.heading) * Math.min(1, dt * 8)), m.root.rotation.set(0, w.heading, 0), (m.walking = walking));
    const phase = w.visit?.phase;
    m.visitPose = there && phase === 'talking' ? 'talk' : 'stand';
  }
}
