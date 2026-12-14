import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { glyphFlat } from './glyph3d';
import { toonUnique } from './toon';
export type Sidearm = 'wand' | 'magnum';
export const WAND_TIP = new THREE.Vector3(0, 0, 0.284);
const CORE_AT = new THREE.Vector3(0, 0, 0.2782);
const ROTOR_AT = new THREE.Vector3(0, 0, 0.2745);
export const WAND_BACK = -0.064;
export const GRIP_R = 0.0093;
export const GRIP_Z: readonly [number, number] = [-0.0486, 0.037];
export const WAND_SEGMENTS = 10;
const ORANGE = '#ee6018';
const ORANGE_HOT = '#ff8a4a';
const ORANGE_DEEP = '#d15010';
const WHITE = '#eeeeee';
const SEGMENT_OFF = '#3d1605';
const ROTOR_IDLE = 2.2;
const ROTOR_FULL = 46;
const PARTS: Record<string, string> = { WandGraphite: 'wand-shaft', WandGrip: 'wand-grip', WandSteel: 'wand-steel', WandLight: 'wand-inlay', WandOrange: 'wand-rings' };
type Model = { body: THREE.Mesh[]; rotor: THREE.Mesh[]; core: THREE.Mesh[]; segments: THREE.Mesh[] };
let model: Model | null = null;
const shared = new WeakSet<object>();
const waiting = new Set<Wand>();
export function setWandModel(scene: THREE.Object3D) {
  const toons = new Map<string, THREE.MeshToonMaterial>();
  const part = (source: THREE.Mesh, name?: string): THREE.Mesh => {
    const from = source.material as THREE.MeshStandardMaterial;
    let material = toons.get(from.name);
    if (!material) {
      void ((material = toonUnique(from.color)), (material.name = from.name));
      if (from.name === 'WandOrange') material.emissive.set(ORANGE_DEEP).multiplyScalar(0.55);
      void (toons.set(from.name, material), shared.add(material));
    }
    const mesh = new THREE.Mesh(source.geometry, material);
    return (mesh.name = name ?? PARTS[from.name] ?? from.name), shared.add(source.geometry), mesh;
  };
  const next: Model = { body: [], rotor: [], core: [], segments: [] };
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const node = o.name.startsWith('wand-') ? o.name : (o.parent?.name ?? '');
    if (node === 'wand-rotor') next.rotor.push(part(o, 'wand-rotor'));
    else if (node === 'wand-core') next.core.push(part(o, 'wand-core'));
    else if (node.startsWith('wand-segment-')) next.segments[Number(node.slice('wand-segment-'.length))] = part(o, node);
    else next.body.push(part(o));
  });
  model = next;
  for (const w of waiting) w.fill();
  waiting.clear();
}
export const parseWand = (glb: ArrayBuffer): Promise<void> => new Promise((resolve, reject) => void new GLTFLoader().parse(glb, '', (gltf) => void (setWandModel(gltf.scene), resolve()), reject));
export const wandReady = (): boolean => model !== null;
let glowTex: THREE.DataTexture | null = null;
function glowTexture(): THREE.DataTexture {
  if (glowTex) return glowTex;
  const n = 64;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const d = Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) / (n / 2);
      const a = Math.max(0, 1 - d) ** 2.2;
      const i = (y * n + x) * 4;
      void ((data[i] = data[i + 1] = data[i + 2] = 255), (data[i + 3] = Math.round(a * 255)));
    }
  return (glowTex = new THREE.DataTexture(data, n, n)), (glowTex.needsUpdate = true), glowTex;
}
function glowSprite(color: THREE.ColorRepresentation, size: number, opacity = 1): THREE.Sprite {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false }));
  return s.scale.setScalar(size), s;
}
export type WandDrive = { spin: number; glow: number; charge: number; lumos: number };
export class Wand {
  readonly group = new THREE.Group();
  readonly rotor = new THREE.Group();
  readonly tip = new THREE.Object3D();
  private core = new THREE.Group();
  private segments: THREE.MeshToonMaterial[] = [];
  private coreMat: THREE.MeshToonMaterial | null = null;
  private halo: THREE.Sprite;
  private spark: THREE.Sprite;
  private light: THREE.PointLight;
  private t = Math.random() * 10;
  constructor() {
    void ((this.group.name = 'wand'), (this.rotor.name = 'wand-rotor-hub'), this.rotor.position.copy(ROTOR_AT), this.core.position.copy(CORE_AT), this.tip.position.copy(WAND_TIP));
    void (this.group.add(this.rotor, this.core, this.tip), (this.halo = glowSprite(ORANGE, 0.05, 0)), (this.spark = glowSprite('#fff4ea', 0.018, 0)), this.halo.position.copy(CORE_AT), this.spark.position.copy(CORE_AT));
    void (this.group.add(this.halo, this.spark), (this.light = new THREE.PointLight('#ffb27a', 0, 0.8, 2)), this.light.position.copy(WAND_TIP), this.group.add(this.light));
    if (model) this.fill();
    else waiting.add(this);
  }
  get whole(): boolean {
    return this.segments.length > 0;
  }
  fill() {
    const m = model;
    if (!m || this.whole) return;
    const copy = (s: THREE.Mesh, material: THREE.Material = s.material as THREE.Material) => Object.assign(new THREE.Mesh(s.geometry, material), { name: s.name });
    void (this.group.add(...m.body.map((s) => copy(s))), this.rotor.add(...m.rotor.map((s) => copy(s))), (this.coreMat = toonUnique(ORANGE)), this.core.add(...m.core.map((s) => copy(s, this.coreMat!))));
    for (const s of m.segments) {
      const mat = toonUnique(SEGMENT_OFF);
      void (this.segments.push(mat), this.group.add(copy(s, mat)));
    }
  }
  static litSegments(charge: number): number {
    return Math.round(THREE.MathUtils.clamp(charge, 0, 1) * WAND_SEGMENTS);
  }
  update(dt: number, d: WandDrive) {
    void ((this.t += dt), (this.rotor.rotation.z -= dt * (ROTOR_IDLE + (ROTOR_FULL - ROTOR_IDLE) * d.spin * d.spin + 9 * d.lumos)));
    const idle = 0.18 + 0.06 * Math.sin(this.t * 2.6);
    const lit = Math.min(1, Math.max(idle, d.glow, d.lumos * 0.85));
    if (this.coreMat) this.coreMat.emissive.set(ORANGE_HOT).multiplyScalar(0.25 + 1.4 * lit);
    void ((this.halo.material.opacity = Math.min(1, 0.15 + lit * 0.9)), this.halo.scale.setScalar(0.03 + 0.05 * d.glow + 0.07 * d.lumos), (this.spark.material.opacity = Math.min(1, lit * 1.2)));
    void (this.spark.scale.setScalar(0.012 + 0.02 * Math.max(d.glow, d.lumos)), (this.light.intensity = 0.02 + 0.5 * d.glow + 0.35 * d.lumos), (this.light.distance = 0.6 + 0.6 * d.lumos));
    const on = Wand.litSegments(d.charge);
    const sweep = d.charge > 0.02 ? -1 : Math.floor(this.t * 6) % (WAND_SEGMENTS + 6);
    this.segments.forEach((mat, i) => {
      const live = i < on || i === sweep;
      void (mat.color.set(live ? ORANGE : SEGMENT_OFF), mat.emissive.set(live ? ORANGE_HOT : '#000000').multiplyScalar(live ? (i === sweep && i >= on ? 0.5 : 1.1) : 0));
    });
  }
  tipIn(out: THREE.Vector3): THREE.Vector3 {
    return this.tip.getWorldPosition(out);
  }
  dispose() {
    void (this.group.removeFromParent(), waiting.delete(this));
    const freed = new Set<{ dispose(): void }>();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry && !shared.has(m.geometry)) freed.add(m.geometry);
      for (const material of [m.material ?? []].flat()) if (!shared.has(material)) freed.add(material);
    });
    for (const r of freed) r.dispose();
  }
}
export const SPELL_HIT = ['#ffffff', ORANGE, ORANGE_HOT, '#ffd8c2', WHITE];
const SPELL_MISS = [ORANGE, '#8c8c8c', '#ffffff'];
export const SPELL_TIP = ['#ffffff', ORANGE_HOT, ORANGE];
export const SPELL_SUPER = ['#ffffff', '#fff0bd', '#ffc16b', ORANGE_HOT];
export const SPELL_CONFETTI = [ORANGE, ORANGE_HOT, ORANGE_DEEP, WHITE, '#ffffff', '#8c8c8c'];
let sparkleGeo: THREE.OctahedronGeometry | null = null;
export class Sparkles {
  readonly group = new THREE.Group();
  private t = 0;
  private bits: { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>; vel: THREE.Vector3; size: number; phase: number; spin: number }[] = [];
  private shape = (sparkleGeo ??= new THREE.OctahedronGeometry(1, 0));
  constructor(
    at: THREE.Vector3,
    out: THREE.Vector3 | null,
    private o: { colors?: readonly string[]; count?: number; speed?: number; size?: number; seconds?: number; lift?: number } = {},
  ) {
    this.group.position.copy(at);
    const colors = o.colors ?? SPELL_HIT;
    const count = o.count ?? 14;
    const speed = o.speed ?? 1.4;
    const size = o.size ?? 0.022;
    const away = out?.clone().normalize() ?? null;
    for (let i = 0; i < count; i++) {
      const vel = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize().multiplyScalar(speed * (0.4 + Math.random() * 0.8));
      if (away) vel.addScaledVector(away, speed * 0.7);
      const mesh = new THREE.Mesh(this.shape, new THREE.MeshBasicMaterial({ color: colors[i % colors.length], transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false }));
      const s = size * (0.6 + Math.random() * 0.8);
      void (mesh.scale.set(s * 0.6, s, s * 0.6), this.group.add(mesh), this.bits.push({ mesh, vel, size: s, phase: Math.random() * Math.PI * 2, spin: (Math.random() - 0.5) * 12 }));
    }
  }
  update(dt: number): boolean {
    this.t += dt;
    const p = Math.min(1, this.t / (this.o.seconds ?? 0.9));
    for (const b of this.bits) {
      void (b.mesh.position.addScaledVector(b.vel, dt), b.vel.multiplyScalar(Math.exp(-dt * 3.2)), (b.vel.y += dt * (this.o.lift ?? 0.6)), (b.mesh.rotation.y += b.spin * dt));
      const twinkle = 0.65 + 0.35 * Math.sin(this.t * 22 + b.phase);
      const s = b.size * twinkle * (1 - p * p);
      void (b.mesh.scale.set(Math.max(1e-4, s * 0.6), Math.max(1e-4, s), Math.max(1e-4, s * 0.6)), (b.mesh.material.opacity = 1 - p));
    }
    return p < 1;
  }
  dispose() {
    for (const b of this.bits) b.mesh.material.dispose();
  }
}
export const BOLT_SPEED = 30;
const BOLT_MAX = 0.6;
const BOLT_TAIL = 0.22;
const TAIL = 14;
export class SpellBolt {
  readonly group = new THREE.Group();
  private t = 0;
  private landedAt = -1;
  private from: THREE.Vector3;
  private to: THREE.Vector3;
  private seconds: number;
  private head: THREE.Sprite;
  private bloom: THREE.Sprite;
  private tail: THREE.Sprite[] = [];
  private streak: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private dir: THREE.Vector3;
  private at = new THREE.Vector3();
  private across = new THREE.Vector3();
  private up = new THREE.Vector3();
  constructor(
    from: THREE.Vector3,
    to: THREE.Vector3,
    private onLand?: () => void,
    private superShot = false,
  ) {
    void ((this.from = from.clone()), (this.to = to.clone()));
    const length = from.distanceTo(to);
    void ((this.seconds = Math.min(BOLT_MAX, Math.max(0.03, length / BOLT_SPEED))), (this.dir = to.clone().sub(from).normalize()));
    void (this.across.crossVectors(this.dir, Math.abs(this.dir.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize(), this.up.crossVectors(this.across, this.dir).normalize());
    void ((this.bloom = glowSprite(superShot ? '#ffc16b' : ORANGE, superShot ? 0.32 : 0.16, 0.95)), (this.head = glowSprite('#ffffff', superShot ? 0.095 : 0.055, 1)));
    for (let i = 0; i < TAIL * (superShot ? 2 : 1); i++) {
      const p = (i % TAIL) / TAIL;
      this.tail.push(glowSprite(superShot ? SPELL_SUPER[i % SPELL_SUPER.length] : i % 3 ? ORANGE : ORANGE_HOT, (superShot ? 0.12 : 0.09) * (1 - p) + 0.012, 0.8 * (1 - p)));
    }
    this.streak = new THREE.Mesh(
      new THREE.CylinderGeometry(superShot ? 0.008 : 0.0035, superShot ? 0.008 : 0.0035, 1, 5).rotateX(Math.PI / 2).translate(0, 0, -0.5),
      new THREE.MeshBasicMaterial({ color: superShot ? '#fff0bd' : ORANGE_HOT, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    void (this.group.add(this.streak, ...this.tail, this.bloom, this.head), this.place(0));
  }
  get flight(): number {
    return this.seconds;
  }
  get landed(): boolean {
    return this.landedAt >= 0;
  }
  update(dt: number): boolean {
    this.t += dt;
    if (this.landedAt < 0 && this.t >= this.seconds) void ((this.landedAt = this.t), this.onLand?.());
    this.place(Math.min(1, this.t / this.seconds));
    if (this.landedAt < 0) return true;
    const k = Math.max(0, 1 - (this.t - this.landedAt) / BOLT_TAIL);
    void ((this.head.material.opacity = 0), (this.bloom.material.opacity = 0.95 * k * k), (this.streak.material.opacity = 0.85 * k));
    for (const [i, s] of this.tail.entries()) s.material.opacity = 0.8 * (1 - (i % TAIL) / TAIL) * k;
    return k > 0;
  }
  private place(p: number) {
    const length = this.from.distanceTo(this.to);
    const travelled = length * p;
    void (this.at.copy(this.from).addScaledVector(this.dir, travelled), this.head.position.copy(this.at), this.bloom.position.copy(this.at), (this.bloom.material.rotation = this.t * 9));
    const tailLen = Math.min(travelled, 0.9);
    for (const [i, s] of this.tail.entries()) {
      const p = (i % TAIL) / TAIL;
      s.position.copy(this.at).addScaledVector(this.dir, -tailLen * p);
      if (this.superShot) {
        const angle = this.t * 28 - p * Math.PI * 3 + Math.floor(i / TAIL) * Math.PI;
        const radius = Math.sin(p * Math.PI) * 0.065;
        s.position.addScaledVector(this.across, Math.cos(angle) * radius).addScaledVector(this.up, Math.sin(angle) * radius);
      }
    }
    void (this.streak.position.copy(this.at), this.streak.lookAt(this.at.clone().add(this.dir)), this.streak.scale.set(1, 1, Math.max(0.001, Math.min(travelled, 2.2))));
  }
  dispose() {
    void (this.streak.geometry.dispose(), this.streak.material.dispose());
    for (const s of [this.head, this.bloom, ...this.tail]) s.material.dispose();
  }
}
let sigilGeo: THREE.BufferGeometry | null = null;
let ringGeo: THREE.RingGeometry | null = null;
const IMPACT_TIME = 0.6;
export class SpellImpact {
  readonly group = new THREE.Group();
  private t = 0;
  private sigil: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private ring: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private flash: THREE.Sprite;
  private sparks: Sparkles;
  private size: number;
  private crown: THREE.Group | null = null;
  constructor(
    at: THREE.Vector3,
    normal: THREE.Vector3 | null,
    hit: boolean,
    private superShot = false,
  ) {
    this.size = (hit ? 0.5 : 0.32) * (superShot ? 1.65 : 1);
    const face = (normal ?? new THREE.Vector3(0, 1, 0)).clone().normalize();
    const additive = (color: string, opacity: number) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    void ((this.sigil = new THREE.Mesh((sigilGeo ??= glyphFlat(1, 6)), additive(superShot ? '#fff0bd' : ORANGE_HOT, 1))), (this.ring = new THREE.Mesh((ringGeo ??= new THREE.RingGeometry(0.96, 1, 48)), additive(WHITE, 0.9))));
    const mark = new THREE.Group();
    mark.add(this.sigil, this.ring);
    if (superShot) {
      void ((this.crown = new THREE.Group()), (this.crown.name = 'super-spell-crown'));
      const halo = new THREE.Mesh((ringGeo ??= new THREE.RingGeometry(0.96, 1, 48)), additive('#ffc16b', 0.8));
      this.crown.add(halo);
      for (let i = 0; i < 8; i++) {
        const tick = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.025), additive('#fff0bd', 0.9));
        const angle = (i * Math.PI) / 4;
        void (tick.position.set(Math.cos(angle), Math.sin(angle), 0), (tick.rotation.z = angle), this.crown.add(tick));
      }
      mark.add(this.crown);
    }
    void (mark.position.copy(at).addScaledVector(face, 0.006), mark.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), face), (this.flash = glowSprite('#ffffff', (hit ? 0.5 : 0.3) * (superShot ? 1.5 : 1), 1)));
    this.flash.position.copy(at).addScaledVector(face, 0.03);
    this.sparks = new Sparkles(at, face, {
      colors: superShot ? SPELL_SUPER : hit ? SPELL_HIT : SPELL_MISS,
      count: superShot ? 38 : hit ? 22 : 11,
      speed: superShot ? 2.5 : hit ? 1.8 : 1.1,
      size: hit ? 0.022 : 0.016,
      seconds: superShot ? 1.1 : hit ? 0.95 : 0.6,
    });
    void (this.group.add(mark, this.flash, this.sparks.group), this.sparks.group.position.copy(at), this.place(0));
  }
  update(dt: number): boolean {
    this.t += dt;
    const sparks = this.sparks.update(dt);
    const p = Math.min(1, this.t / (this.superShot ? 0.85 : IMPACT_TIME));
    return this.place(p), p < 1 || sparks;
  }
  private place(p: number) {
    const grow = 1 - (1 - p) ** 3;
    void (this.sigil.scale.setScalar(this.size * (0.35 + 0.65 * grow)), (this.sigil.rotation.z = -p * 2.4), (this.sigil.material.opacity = (1 - p) ** 1.5), this.ring.scale.setScalar(this.size * (0.3 + 1.1 * grow)));
    void ((this.ring.material.opacity = 0.9 * (1 - p) ** 2), (this.flash.material.opacity = Math.max(0, 1 - p * 4)));
    if (this.crown) {
      void (this.crown.scale.setScalar(this.size * (0.55 + grow)), (this.crown.rotation.z = p * 1.4));
      for (const mesh of this.crown.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[]) mesh.material.opacity = (1 - p) ** 1.5 * 0.85;
    }
  }
  dispose() {
    void (this.sigil.material.dispose(), this.ring.material.dispose(), this.flash.material.dispose(), this.sparks.dispose());
    this.crown?.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      if (object.geometry !== ringGeo) object.geometry.dispose();
      object.material.dispose();
    });
  }
}
const TRAIL_SIZE = 220;
const TRAIL_LIFE = 0.5;
export class TipTrail {
  readonly points: THREE.Points;
  private pos: Float32Array;
  private col: Float32Array;
  private age: Float32Array;
  private vel: Float32Array;
  private next = 0;
  private last: THREE.Vector3 | null = null;
  private live = 0;
  private hasActive = false;
  private hot = new THREE.Color(ORANGE_HOT);
  private white = new THREE.Color('#ffffff');
  constructor() {
    void ((this.pos = new Float32Array(TRAIL_SIZE * 3)), (this.col = new Float32Array(TRAIL_SIZE * 3)), (this.vel = new Float32Array(TRAIL_SIZE * 3)), (this.age = new Float32Array(TRAIL_SIZE).fill(TRAIL_LIFE)));
    const geo = new THREE.BufferGeometry();
    void (geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)), geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3)));
    this.points = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.03, map: glowTexture(), vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true }));
    void ((this.points.frustumCulled = false), (this.points.name = 'wand-trail'));
  }
  emit(at: THREE.Vector3, amount: number) {
    if (amount <= 0.02) {
      this.last = null;
      return;
    }
    const from = this.last ?? at;
    const n = Math.min(12, Math.max(1, Math.ceil(from.distanceTo(at) / 0.012))) * (amount > 0.5 ? 2 : 1);
    for (let i = 0; i < n; i++) {
      const k = (i + Math.random()) / n;
      const j = this.next;
      void ((this.next = (this.next + 1) % TRAIL_SIZE), (this.pos[j * 3] = from.x + (at.x - from.x) * k + (Math.random() - 0.5) * 0.006), (this.pos[j * 3 + 1] = from.y + (at.y - from.y) * k + (Math.random() - 0.5) * 0.006));
      void ((this.pos[j * 3 + 2] = from.z + (at.z - from.z) * k + (Math.random() - 0.5) * 0.006), (this.vel[j * 3] = (Math.random() - 0.5) * 0.05), (this.vel[j * 3 + 1] = 0.03 + Math.random() * 0.05));
      void ((this.vel[j * 3 + 2] = (Math.random() - 0.5) * 0.05), (this.age[j] = TRAIL_LIFE * (1 - amount) * 0.5));
    }
    void ((this.hasActive = true), (this.last = (this.last ?? new THREE.Vector3()).copy(at)));
  }
  update(dt: number) {
    if (!this.hasActive && !this.points.visible) return;
    let live = 0;
    for (let j = 0; j < TRAIL_SIZE; j++) {
      if (this.age[j] >= TRAIL_LIFE) {
        this.col[j * 3] = this.col[j * 3 + 1] = this.col[j * 3 + 2] = 0;
        continue;
      }
      void (live++, (this.age[j] += dt));
      const q = Math.min(1, this.age[j] / TRAIL_LIFE);
      for (let c = 0; c < 3; c++) this.pos[j * 3 + c] += this.vel[j * 3 + c] * dt;
      const fade = (1 - q) ** 1.6;
      const r = this.white.r + (this.hot.r - this.white.r) * Math.min(1, q * 3);
      const g = this.white.g + (this.hot.g - this.white.g) * Math.min(1, q * 3);
      const b = this.white.b + (this.hot.b - this.white.b) * Math.min(1, q * 3);
      void ((this.col[j * 3] = r * fade), (this.col[j * 3 + 1] = g * fade), (this.col[j * 3 + 2] = b * fade));
    }
    this.live = live;
    if (live || this.points.visible) void ((this.points.geometry.attributes.position.needsUpdate = true), (this.points.geometry.attributes.color.needsUpdate = true));
    void ((this.points.visible = live > 0), (this.hasActive = live > 0));
  }
  get glowing(): number {
    return this.live;
  }
}
