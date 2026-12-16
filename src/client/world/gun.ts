import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Interactable } from './office';
import { ChargeDial, gunMaterial } from './gun-finish';
export const GUN_LEN = 0.2846;
const DRUM_AT = new THREE.Vector3(0, 0.047, 0.03);
const CRANE_AT = new THREE.Vector2(0.008, 0.012);
export function gunHit(
  ray: THREE.Raycaster,
  office: THREE.Object3D,
  workers: ReadonlyMap<THREE.Object3D, string>,
  screens: ReadonlyMap<THREE.Object3D, string> = new Map(),
): { hit: THREE.Intersection; workerId: string | null; laptopWorkerId: string | null; interactable: Interactable | null } | null {
  const solids = new Set<THREE.Mesh>();
  for (const root of [office, ...workers.keys(), ...screens.keys()])
    root.traverseVisible((object) => {
      if (object instanceof THREE.Mesh) solids.add(object);
    });
  for (const hit of ray.intersectObjects([...solids], false)) {
    if (!(hit.object instanceof THREE.Mesh)) continue;
    const material = Array.isArray(hit.object.material) ? hit.object.material[hit.face?.materialIndex ?? 0] : hit.object.material;
    if (!material?.visible || material.opacity <= 0) continue;
    let shown = true;
    let workerId: string | null = null;
    let interactable: Interactable | null = hit.instanceId !== undefined ? ((hit.object.userData.instanceInteract as (Interactable | undefined)[] | undefined)?.[hit.instanceId] ?? null) : null;
    for (let object: THREE.Object3D | null = hit.object; object; object = object.parent) {
      if (!object.visible) shown = false;
      void ((workerId ??= workers.get(object) ?? null), (interactable ??= (object.userData.interact as Interactable | undefined) ?? null));
    }
    if (shown) return { hit, workerId, laptopWorkerId: screens.get(hit.object) ?? null, interactable: interactable?.off ? null : interactable };
  }
  return null;
}
export const MUZZLE_AT = new THREE.Vector3(0, 0.062, 0.235);
export const SPIN_AT = new THREE.Vector3(0, -0.007, 0.05);
const CRANE_SWING = -1.75;
const PARTS: Record<string, string> = { GunFrame: 'gun-frame', GunSteel: 'gun-steel', GunWalnut: 'gun-grip', GunDark: 'gun-details', GunOrange: 'gun-sight' };
const DRUM_PARTS: Record<string, string> = { GunSteel: 'gun-cylinder', GunDark: 'gun-chambers', GunBrass: 'gun-brass' };
type Model = { body: THREE.Mesh[]; arm: THREE.Mesh[]; drum: THREE.Mesh[] };
let model: Model | null = null;
const shared = new WeakSet<object>();
const waiting = new Set<THREE.Group>();
type GunCylinder = { crane: THREE.Object3D; drum: THREE.Object3D; dial: ChargeDial };
export function setMagnumModel(scene: THREE.Object3D) {
  const part = (source: THREE.Mesh, names: Record<string, string>): THREE.Mesh => {
    const from = source.material as THREE.MeshStandardMaterial;
    const material = gunMaterial(from.name, names === DRUM_PARTS);
    shared.add(material);
    const mesh = new THREE.Mesh(source.geometry, material);
    return (mesh.name = names[from.name] ?? from.name), shared.add(source.geometry), mesh;
  };
  const next: Model = { body: [], arm: [], drum: [] };
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    if (o.name === 'gun-crane-arm') next.arm.push(part(o, { GunSteel: 'gun-crane-arm' }));
    else if (o.parent?.name === 'gun-drum') next.drum.push(part(o, DRUM_PARTS));
    else next.body.push(part(o, PARTS));
  });
  model = next;
  for (const gun of waiting) fill(gun);
  waiting.clear();
}
export const parseMagnum = (glb: ArrayBuffer): Promise<void> => new Promise((resolve, reject) => void new GLTFLoader().parse(glb, '', (gltf) => void (setMagnumModel(gltf.scene), resolve()), reject));
export const magnumReady = (): boolean => model !== null;
function fill(gun: THREE.Group) {
  const m = model!;
  const c = gun.userData.cylinder as GunCylinder;
  const copy = (meshes: THREE.Mesh[]) => meshes.map((s) => Object.assign(new THREE.Mesh(s.geometry, s.material), { name: s.name }));
  void (gun.add(...copy(m.body)), c.crane.add(...copy(m.arm)), c.drum.add(...copy(m.drum)));
}
export function magnum(): THREE.Group {
  const gun = new THREE.Group();
  gun.name = 'magnum';
  const crane = new THREE.Group();
  void ((crane.name = 'gun-crane'), crane.position.set(CRANE_AT.x, CRANE_AT.y, 0));
  const drum = new THREE.Group();
  const dial = new ChargeDial();
  drum.add(dial.ring);
  void ((drum.name = 'gun-drum'), drum.position.set(DRUM_AT.x - CRANE_AT.x, DRUM_AT.y - CRANE_AT.y, DRUM_AT.z), crane.add(drum), gun.add(crane), (gun.userData.cylinder = { crane, drum, dial } satisfies GunCylinder));
  if (model) fill(gun);
  else waiting.add(gun);
  return gun;
}
export function setCylinder(gun: THREE.Object3D, open: number, turn: number, dial = 0) {
  const c = gun.userData.cylinder as GunCylinder | undefined;
  if (!c) return;
  void ((c.crane.rotation.z = CRANE_SWING * open), (c.drum.rotation.z = turn));
  c.dial.update(dial);
}
export function disposeGun(prop: THREE.Group) {
  void (prop.removeFromParent(), waiting.delete(prop));
  const freed = new Set<{ dispose(): void }>();
  prop.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry && !shared.has(m.geometry)) freed.add(m.geometry);
    for (const material of [m.material ?? []].flat()) if (!shared.has(material)) freed.add(material);
  });
  for (const r of freed) r.dispose();
}
export type FlashLight = { color: string; intensity: number; distance: number; decay: number; ahead: number };
const ROOM_FLASH: FlashLight = { color: '#ffb347', intensity: 14, distance: 7, decay: 2, ahead: 0.1 };
const FLASH_TIME = 0.09;
let flare: THREE.DataTexture | null = null;
function flashTexture() {
  if (flare) return flare;
  const size = 64;
  const pixels = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const x = ((i % size) + 0.5) / size - 0.5;
    const y = (Math.floor(i / size) + 0.5) / size - 0.5;
    const a = Math.max(0, 1 - 2 * Math.hypot(x, y));
    pixels.set([255, 255, 255, 255 * a * a], i * 4);
  }
  flare = new THREE.DataTexture(pixels, size, size);
  flare.minFilter = flare.magFilter = THREE.LinearFilter;
  flare.needsUpdate = true;
  return flare;
}
export class Muzzle {
  readonly group = new THREE.Group();
  private t = Infinity;
  private fresh = false;
  private heavy = false;
  private core: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private star: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[];
  private light: THREE.PointLight;
  private rings: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>[] = [];
  constructor(
    private flash: FlashLight = ROOM_FLASH,
    at: THREE.Vector3 = MUZZLE_AT,
    private colors: { core: string; star: string } = { core: '#fff6d8', star: '#ffb347' },
  ) {
    this.group.position.copy(at);
    const additive = (color: string, opacity: number) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.core = new THREE.Mesh(new THREE.PlaneGeometry(0.19, 0.19), additive(colors.core, 0));
    this.core.material.map = flashTexture();
    this.core.position.z = 0.018;
    this.group.add(this.core);
    this.star = [];
    for (const [w, l] of [
      [0.086, 0.36],
      [0.13, 0.28],
      [0.026, 0.24],
    ]) {
      const blade = new THREE.Mesh(new THREE.PlaneGeometry(w, l), additive(colors.star, 0));
      blade.material.map = flashTexture();
      if (this.star.length < 2) blade.rotation.set(Math.PI / 2, 0, (this.star.length * Math.PI) / 2, 'ZXY');
      blade.position.z = this.star.length === 2 ? 0.026 : 0.1;
      this.group.add(blade);
      this.star.push(blade);
    }
    for (let i = 0; i < 2; i++) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.91, 1, 48), additive(i ? '#ffae64' : '#fff0cb', 0));
      void ((ring.name = 'super-shot-pressure-ring'), this.rings.push(ring), this.group.add(ring));
    }
    void ((this.light = new THREE.PointLight(flash.color, 0, flash.distance, flash.decay)), (this.light.position.z = flash.ahead), this.group.add(this.light));
  }
  fire(superShot = false) {
    void ((this.heavy = superShot), (this.t = 0), (this.fresh = true), (this.group.rotation.z = Math.random() * Math.PI), this.core.material.color.set(superShot ? '#ffffff' : this.colors.core));
    for (const blade of this.star) blade.material.color.set(superShot ? '#ffd497' : this.colors.star);
    this.show(1);
  }
  get lit(): boolean {
    return this.t < (this.heavy ? 0.22 : FLASH_TIME);
  }
  update(dt: number) {
    if (!this.lit) return;
    if (this.fresh) {
      this.fresh = false;
      return;
    }
    void ((this.t += dt), this.show(Math.max(0, 1 - this.t / (this.heavy ? 0.22 : FLASH_TIME))));
  }
  private show(k: number) {
    void ((this.core.material.opacity = k), this.core.scale.setScalar(0.6 + 0.4 * k));
    for (const b of this.star) {
      b.material.opacity = k * 0.95;
      b.scale.set(0.25 + 0.75 * k, 1.3 - 0.3 * k, 1);
    }
    void (this.group.scale.setScalar((this.heavy ? 1.8 : 1) * (1 + (1 - k) * 0.6)), (this.light.intensity = this.flash.intensity * (this.heavy ? 1.6 : 1) * k * k));
    for (const [i, ring] of this.rings.entries()) {
      const p = Math.max(0, Math.min(1, (this.t - i * 0.025) / 0.18));
      void ((ring.position.z = 0.04 + p * 0.32), ring.scale.setScalar(0.025 + p * 0.13), (ring.material.opacity = this.heavy && this.t >= i * 0.025 ? (1 - p) ** 2 * 0.75 : 0));
    }
  }
  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | undefined;
      if (mat && 'dispose' in mat) mat.dispose();
    });
  }
}
const PUFF_TIME = 0.5;
export class Puff {
  readonly group = new THREE.Group();
  private t = 0;
  private bits: { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>; vel: THREE.Vector3 }[] = [];
  constructor(at: THREE.Vector3, normal: THREE.Vector3 | null) {
    this.group.position.copy(at);
    const away = (normal ?? new THREE.Vector3(0, 1, 0)).clone();
    const mat = (color: string) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false });
    for (let i = 0; i < 5; i++) {
      const dust = new THREE.Mesh(new THREE.SphereGeometry(0.035 + Math.random() * 0.03, 8, 6), mat('#b9b3a8'));
      const v = away.clone().multiplyScalar(1.2 + Math.random());
      void ((v.x += (Math.random() - 0.5) * 2.2), (v.y += Math.random() * 1.4), (v.z += (Math.random() - 0.5) * 2.2), this.bits.push({ mesh: dust, vel: v }), this.group.add(dust));
    }
    const spark = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 6), mat('#ffcf5c'));
    void (this.bits.push({
      mesh: spark,
      vel: away
        .clone()
        .multiplyScalar(4)
        .add(new THREE.Vector3((Math.random() - 0.5) * 3, 2, (Math.random() - 0.5) * 3)),
    }),
    this.group.add(spark));
  }
  update(dt: number): boolean {
    this.t += dt;
    const p = Math.min(1, this.t / PUFF_TIME);
    for (const b of this.bits) void (b.mesh.position.addScaledVector(b.vel, dt), b.vel.multiplyScalar(Math.exp(-dt * 3)), (b.vel.y -= dt * 1.5), b.mesh.scale.setScalar(1 + p * 2.2), (b.mesh.material.opacity = 0.9 * (1 - p)));
    return p < 1;
  }
  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      void (m.geometry?.dispose(), (m.material as THREE.Material | undefined)?.dispose());
    });
  }
}
const SPRAY_TIME = 0.45;
let sprayBall: THREE.SphereGeometry | null = null;
export class BloodSpray {
  readonly group = new THREE.Group();
  private t = 0;
  private bits: { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>; vel: THREE.Vector3; size: number; grow: number; fall: number }[] = [];
  private ball = (sprayBall ??= new THREE.SphereGeometry(1, 8, 6));
  constructor(at: THREE.Vector3, out: THREE.Vector3, travel: THREE.Vector3) {
    this.group.position.copy(at);
    const away = out.clone().normalize();
    const on = travel.clone().normalize();
    const add = (color: string, opacity: number, size: number, vel: THREE.Vector3, grow: number, fall: number) => {
      const mesh = new THREE.Mesh(this.ball, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
      void (mesh.scale.setScalar(size), this.group.add(mesh), this.bits.push({ mesh, vel, size, grow, fall }));
    };
    for (let i = 0; i < 3; i++)
      add(
        '#9e1420',
        0.85,
        0.035 + Math.random() * 0.02,
        away
          .clone()
          .multiplyScalar(0.5 + Math.random() * 0.4)
          .add(jitter(0.5)),
        3.2,
        0.4,
      );
    for (let i = 0; i < 8; i++) {
      const dir = (i < 6 ? away : on)
        .clone()
        .multiplyScalar(1.6 + Math.random() * 1.6)
        .add(jitter(1.4));
      void ((dir.y += 0.6 + Math.random() * 0.8), add(i % 3 ? '#b3121f' : '#d8202e', 0.95, 0.009 + Math.random() * 0.009, dir, 0.3, 9.8));
    }
  }
  update(dt: number): boolean {
    this.t += dt;
    const p = Math.min(1, this.t / SPRAY_TIME);
    for (const b of this.bits) {
      void (b.mesh.position.addScaledVector(b.vel, dt), b.vel.multiplyScalar(Math.exp(-dt * 2.5)), (b.vel.y -= dt * b.fall), b.mesh.scale.setScalar(b.size * (1 + p * b.grow)));
      b.mesh.material.opacity = (b.grow > 1 ? 0.85 : 0.95) * (1 - p * p);
    }
    return p < 1;
  }
  dispose() {
    for (const b of this.bits) b.mesh.material.dispose();
  }
}
function jitter(size: number): THREE.Vector3 {
  return new THREE.Vector3((Math.random() - 0.5) * size, (Math.random() - 0.5) * size, (Math.random() - 0.5) * size);
}
