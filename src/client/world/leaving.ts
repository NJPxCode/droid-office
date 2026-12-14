import * as THREE from 'three';
import { BALCONY, PARACHUTE } from '../../shared/layout';
import { walkOff, wayHome, wayToBalcony, type Pt } from '../../shared/nav';
import type { Worker } from './character';
import type { Laptop } from './laptop';
import type { DeskView } from './office';
import { mesh, toonUnique } from './toon';
const PACE = 2.3;
const PACK = 0.9;
const HOP = 0.55;
const FEET = 0.07;
const GONE = 0.6;
const LAPTOP_GONE = 0.3;
const FAREWELLS = ['😢 bye, everyone', '🥲 it was fun', '📦 welp', '😞 cleaning out my desk', '🥺 but my PR…', '😶 security is walking me out'];
const CLIMB = 0.6;
const TEETER = 0.8;
const FREEFALL = 0.7;
const LEAP = { out: 2.6, up: 2.4 };
const GRAVITY = 9.8;
const SINK = { min: 2.2, max: 9, per: 4 };
const TURN = 1.2;
const POP = 0.45;
const CRUMPLE = 1.3;
const JUMPS = ['🪂 geronimo!', '🪂 see ya!', '🪂 wheee!', '🪂 bye bye!', '🪂 I quit!'];
const CANOPIES = ['#ef476f', '#ffd166', '#06d6a0', '#118ab2', '#8338ec', '#ff8a5b'];
const fabric = new Map<string, THREE.MeshToonMaterial>();
function cloth(color: string): THREE.MeshToonMaterial {
  let m = fabric.get(color);
  if (!m) void ((m = toonUnique(color)), (m.side = THREE.DoubleSide), fabric.set(color, m));
  return m;
}
const CORD = new THREE.LineBasicMaterial({ color: '#2b2d42' });
function parachute(color: string): { group: THREE.Group; dome: THREE.Group } {
  const group = new THREE.Group();
  group.position.y = 0.88;
  const dome = new THREE.Group();
  const R = 1.35;
  const rim = 1.15;
  const gores = 10;
  for (let i = 0; i < gores; i++) {
    const geo = new THREE.SphereGeometry(R, 3, 5, (i / gores) * Math.PI * 2, (Math.PI * 2) / gores, 0, rim);
    dome.add(mesh(geo, cloth(i % 2 ? '#fffaf3' : color), 0, 0, 0));
  }
  void ((dome.scale.y = 0.62), (dome.position.y = 1.25), group.add(dome));
  const ends: number[] = [];
  const rimY = 1.25 + R * Math.cos(rim) * 0.62;
  for (let i = 0; i < gores; i++) {
    const a = (i / gores) * Math.PI * 2;
    const x = Math.sin(a) * R * Math.sin(rim);
    const z = Math.cos(a) * R * Math.sin(rim);
    ends.push(x, rimY, z, x < 0 ? -0.24 : 0.24, 0, 0.02);
  }
  const cords = new THREE.BufferGeometry();
  return cords.setAttribute('position', new THREE.Float32BufferAttribute(ends, 3)), group.add(new THREE.LineSegments(cords, CORD)), { group, dome };
}
type Chute = {
  phase: 'walk' | 'climb' | 'teeter' | 'fall' | 'glide' | 'down' | 'off';
  t: number;
  color: string;
  canopy: { group: THREE.Group; dome: THREE.Group } | null;
  from: THREE.Vector3;
  vel: THREE.Vector3;
  land: THREE.Vector3;
  angle: number;
  radius: number;
  height: number;
};
type Leaver = { model: Worker; deskId: string; way: Pt[]; next: number; t: number; seat: THREE.Vector3; heading: number; chair: THREE.Object3D | null; spin: number; scale: number; gone: number; chute: Chute | null };
type Closing = { laptop: Laptop; deskId: string; gone: number };
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)];
export class Departures {
  private leavers: Leaver[] = [];
  private laptops: Closing[] = [];
  constructor(
    private parent: THREE.Object3D,
    private ground: (x: number, z: number, y: number) => number,
    private onUp: (deskId: string) => void,
    private upstairs: () => boolean,
  ) {}
  add(model: Worker, laptop: Laptop, desk: DeskView) {
    model.stopDancing();
    const seat = model.root.getWorldPosition(new THREE.Vector3());
    const scale = model.root.getWorldScale(new THREE.Vector3()).x;
    void (this.parent.add(model.root), model.root.position.copy(seat), model.root.rotation.set(0, desk.def.rotY + Math.PI, 0), model.root.scale.setScalar(scale), model.leave(pick(FAREWELLS)));
    const chair = desk.def.beanbag ? null : desk.chair;
    const up = this.upstairs();
    const chute: Chute | null = up ? { phase: 'walk', t: 0, color: pick(CANOPIES), canopy: null, from: new THREE.Vector3(), vel: new THREE.Vector3(), land: new THREE.Vector3(), angle: 0, radius: 0, height: 1 } : null;
    const way = up ? wayToBalcony(desk.def) : wayHome(desk.def);
    void (this.leavers.push({ model, deskId: desk.def.id, way, next: 0, t: 0, seat, heading: model.root.rotation.y, chair, spin: 0, scale, gone: 0, chute }), this.laptops.push({ laptop, deskId: desk.def.id, gone: 0 }));
  }
  seated(deskId: string): boolean {
    return this.leavers.some((l) => l.deskId === deskId && l.next === 0);
  }
  vacate(deskId: string) {
    for (const c of this.laptops) if (c.deskId === deskId) this.dropLaptop(c);
    this.laptops = this.laptops.filter((c) => c.deskId !== deskId);
    for (const l of this.leavers) {
      if (l.deskId !== deskId) continue;
      void ((l.t = Math.max(l.t, PACK + HOP)), (l.chair = null));
    }
  }
  clear() {
    const [laptops, leavers] = [this.laptops, this.leavers];
    void ((this.laptops = []), (this.leavers = []));
    for (const c of laptops) this.dropLaptop(c);
    for (const l of leavers) this.drop(l);
  }
  get hasLeavers(): boolean {
    return this.leavers.length > 0;
  }
  positions(): THREE.Vector3[] {
    return this.leavers.map((l) => l.model.root.position);
  }
  fillPositions(out: { x: number; y: number; z: number }[]) {
    for (let i = 0; i < this.leavers.length; i++) out.push(this.leavers[i].model.root.position);
  }
  update(dt: number, t: number) {
    if (!this.laptops.length && !this.leavers.length) return;
    if (this.laptops.length)
      this.laptops = this.laptops.filter((c) => {
        if (!c.laptop.shut(dt)) return true;
        return void ((c.gone = Math.min(1, c.gone + dt / LAPTOP_GONE)), c.laptop.root.scale.setScalar(Math.max(0.001, 1 - c.gone * c.gone))), c.gone < 1 ? true : (this.dropLaptop(c), false);
      });
    if (!this.leavers.length) return;
    this.leavers = this.leavers.filter((l) => {
      const here = this.step(l, dt);
      l.model.update(dt, t);
      if (!here) this.drop(l);
      return here;
    });
  }
  private step(l: Leaver, dt: number): boolean {
    l.t += dt;
    const { root } = l.model;
    const pos = root.position;
    l.model.walking = false;
    if (l.chair && l.spin) {
      void ((l.chair.rotation.y += l.spin * dt), (l.spin *= Math.exp(-dt * 1.4)));
      if (Math.abs(l.spin) < 0.05) l.spin = 0;
    }
    if (l.t < PACK) return true;
    const [x0, z0] = l.way[0];
    if (l.next === 0) {
      const floor = this.ground(x0, z0, l.seat.y) - FEET;
      if (l.t < PACK + HOP) {
        const p = (l.t - PACK) / HOP;
        if (l.chair && !l.spin) l.spin = (Math.random() < 0.5 ? -1 : 1) * (5 + Math.random() * 3);
        pos.set(THREE.MathUtils.lerp(l.seat.x, x0, p), THREE.MathUtils.lerp(l.seat.y, floor, p) + Math.sin(p * Math.PI) * 0.35, THREE.MathUtils.lerp(l.seat.z, z0, p));
        const [x1, z1] = l.way[1];
        return (root.rotation.y += wrap(Math.atan2(x1 - x0, z1 - z0) - root.rotation.y) * Math.min(1, dt * 7)), true;
      }
      void (pos.set(x0, floor, z0), (l.next = 1), this.onUp(l.deskId));
    }
    const c = l.chute;
    if (c && c.phase !== 'walk' && c.phase !== 'off') return this.jump(l, c, dt);
    let move = PACE * dt;
    while (move > 0 && l.next < l.way.length) {
      const [x, z] = l.way[l.next];
      const dx = x - pos.x;
      const dz = z - pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 1e-4) l.heading = Math.atan2(dx, dz);
      if (d <= move) void ((pos.x = x), (pos.z = z), (move -= d), l.next++);
      else void ((pos.x += (dx / d) * move), (pos.z += (dz / d) * move), (move = 0));
    }
    const g = this.ground(pos.x, pos.z, pos.y + FEET) - FEET;
    void ((pos.y += (g - pos.y) * Math.min(1, dt * 14)), (root.rotation.y += wrap(l.heading - root.rotation.y) * Math.min(1, dt * 8)));
    if (l.next < l.way.length) return (l.model.walking = true), true;
    return c?.phase === 'walk' ? ((c.phase = 'climb'), (c.t = 0), c.from.copy(pos), true) : ((l.gone = Math.min(1, l.gone + dt / GONE)), root.scale.setScalar(Math.max(0.001, l.scale * (1 - l.gone * l.gone))), l.gone < 1);
  }
  private jump(l: Leaver, c: Chute, dt: number): boolean {
    c.t += dt;
    const { root } = l.model;
    const pos = root.position;
    const turn = (to: number, rate: number) => (root.rotation.y += wrap(to - root.rotation.y) * Math.min(1, dt * rate));
    if (c.phase === 'climb') {
      const p = Math.min(1, c.t / CLIMB);
      const e = p * p * (3 - 2 * p);
      void (pos.set(c.from.x, THREE.MathUtils.lerp(c.from.y, PARACHUTE.railTop - FEET, e) + Math.sin(p * Math.PI) * 0.35, THREE.MathUtils.lerp(c.from.z, BALCONY.maxZ - 0.06, e)), turn(0, 8));
      return p < 1 ? true : ((c.phase = 'teeter'), (c.t = 0), l.model.say(pick(JUMPS)), true);
    }
    if (c.phase === 'teeter') return void ((root.rotation.z = Math.sin(c.t * 11) * 0.1 * (1 - c.t / TEETER)), turn(0, 8)), c.t < TEETER ? true : ((root.rotation.z = 0), (c.phase = 'fall'), (c.t = 0), c.vel.set(0, LEAP.up, LEAP.out), true);
    if (c.phase === 'fall') {
      void ((c.vel.y -= GRAVITY * dt), pos.addScaledVector(c.vel, dt), (root.rotation.x = Math.min(0.6, c.t * 0.9)));
      if (c.t < FREEFALL) return true;
      const chute = parachute(c.color);
      void (chute.group.scale.setScalar(0.05), root.add(chute.group), (c.canopy = chute));
      const [e0, e1] = PARACHUTE.east;
      const x = pos.x + e0 + Math.random() * (e1 - e0);
      const z = pos.z + PARACHUTE.out;
      void (c.land.set(x, this.ground(x, z, pos.y) - FEET, z), (c.radius = Math.hypot(pos.x - x, pos.z - z)), (c.angle = Math.atan2(pos.x - x, pos.z - z)), (c.height = Math.max(0.1, pos.y - c.land.y)), (c.phase = 'glide'), (c.t = 0));
      return true;
    }
    const canopy = c.canopy!;
    if (c.phase === 'glide') {
      const p = Math.min(1, c.t / POP);
      const u = p - 1;
      void (canopy.group.scale.setScalar(Math.max(0.05, 1 + 2.7 * u * u * u + 1.7 * u * u)), (canopy.group.rotation.z = Math.sin(c.t * 1.9) * 0.08), (root.rotation.x *= Math.exp(-dt * 4)));
      const h = pos.y - c.land.y;
      const sink = THREE.MathUtils.clamp(h / SINK.per, SINK.min, SINK.max);
      void ((c.vel.y += (-sink - c.vel.y) * Math.min(1, dt * 4)), (pos.y += c.vel.y * dt), (c.angle += TURN * dt));
      const r = c.radius * THREE.MathUtils.clamp(h / c.height, 0, 1);
      const x = c.land.x + Math.sin(c.angle) * r;
      const z = c.land.z + Math.cos(c.angle) * r;
      const k = Math.min(1, dt * 3);
      const dx = (x - pos.x) * k;
      const dz = (z - pos.z) * k;
      void ((pos.x += dx), (pos.z += dz));
      if (Math.hypot(dx, dz) > 1e-4) l.heading = Math.atan2(dx, dz);
      return turn(l.heading, 3), pos.y > c.land.y ? true : ((pos.y = c.land.y), (root.rotation.x = 0), (c.phase = 'down'), (c.t = 0), true);
    }
    const p = Math.min(1, c.t / CRUMPLE);
    void (canopy.group.rotation.set(-1.35 * Math.min(1, p * 1.6), 0, 0), (canopy.dome.scale.y = 0.62 * (1 - 0.65 * p)), canopy.group.scale.setScalar(Math.max(0.001, 1 - Math.max(0, (p - 0.55) / 0.45) ** 2)));
    return p < 1 ? true : (this.dropChute(c), (c.phase = 'off'), (l.way = walkOff([pos.x, pos.z])), (l.next = 1), true);
  }
  private dropChute(c: Chute) {
    if (!c.canopy) return;
    void (c.canopy.group.removeFromParent(), c.canopy.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose()), (c.canopy = null));
  }
  private drop(l: Leaver) {
    if (l.next === 0) this.onUp(l.deskId);
    if (l.chute) this.dropChute(l.chute);
    void (l.model.root.removeFromParent(), l.model.dispose());
  }
  private dropLaptop(c: Closing) {
    void (c.laptop.root.removeFromParent(), c.laptop.dispose());
  }
}
