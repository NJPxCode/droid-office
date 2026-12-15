import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { knitUV } from './character/hand-material';
import { glyphFlat } from './glyph3d';
import { SPIN_AT } from './gun';
export type Bend = readonly [knuckle: number, middle: number];
export type HandShape = { fingers: readonly [Bend, Bend, Bend, Bend]; spread: number; thumbIn: number; thumbBend: number; roll: number; thumbRoot?: readonly [number, number, number] };
const shape = (fingers: HandShape['fingers'], spread: number, thumbIn: number, thumbBend: number, roll = 0, thumbRoot?: HandShape['thumbRoot']): HandShape =>
  Object.freeze(thumbRoot ? { fingers, spread, thumbIn, thumbBend, roll, thumbRoot } : { fingers, spread, thumbIn, thumbBend, roll });
const all = (b: Bend): HandShape['fingers'] => [b, b, b, b];
export const SHAPES = {
  relaxed: shape(
    [
      [0.16, 0.38],
      [0.28, 0.48],
      [0.4, 0.56],
      [0.5, 0.64],
    ],
    0.28,
    0.28,
    0.4,
  ),
  open: shape(all([0.04, 0.05]), 0.75, -0.1, 0.15),
  flat: shape(all([0.02, 0.04]), 0.1, 0.55, 0.05),
  cylinder: shape(all([0.02, 0.04]), 0.1, -0.3, 0.1),
  press: shape(
    [
      [0.08, 0.1],
      [0.45, 0.6],
      [0.6, 0.75],
      [0.7, 0.85],
    ],
    0.2,
    0.3,
    0.3,
  ),
  fist: shape(all([1.5, 1.75]), 0, 0.9, 0.9),
  point: shape(
    [
      [0.05, 0.05],
      [1.5, 1.75],
      [1.5, 1.75],
      [1.5, 1.75],
    ],
    0.1,
    0.8,
    0.75,
  ),
  thumbsUp: shape(all([1.5, 1.75]), 0, -1, 0, 1),
  grip: shape(
    [
      [0, 1.3],
      [1.19, 1.07],
      [1.185, 0.97],
      [1.2, 0.6],
    ],
    0,
    1,
    0.853,
    1,
    [1.745, -1.026, 0.412],
  ),
  spin: shape(
    [
      [1.571, 0],
      [0.075, 0.291],
      [0.079, 0.315],
      [0.113, 0.321],
    ],
    0,
    0.3,
    0.133,
    1,
    [0.816, 0.641, 0.481],
  ),
  wand: shape(
    [
      [0.65, 1.475],
      [1.225, 1.5],
      [1.6, 1.275],
      [1.675, 0.85],
    ],
    0,
    0.5,
    0.8,
    1,
    [0, 0, -0.2],
  ),
  pinch: shape(
    [
      [0.55, 0.55],
      [0.6, 0.6],
      [0.68, 0.7],
      [0.76, 0.8],
    ],
    0.15,
    0.7,
    0.3,
  ),
  rung: shape(all([1.25, 1.45]), 0, 0.85, 0.7),
} as const satisfies Record<string, HandShape>;
function thumbRoot(t: HandShape): [number, number, number] {
  if (t.thumbRoot) return [...t.thumbRoot];
  const ti = t.thumbIn;
  return [0.95 - 0.7 * ti, -(0.2 + 0.6 * Math.max(0, ti)) + 0.25 * Math.min(0, ti), 0.55 + 0.7 * Math.max(0, ti)];
}
const LET_GO: readonly { hand: HandShape; trigger: readonly [number, number, number] }[] = [
  { hand: SHAPES.grip, trigger: [-0.0239, -0.0047, 0.0572] },
  {
    hand: shape(
      [
        [0.368, 0.687],
        [0.856, 0.155],
        [0.868, 0.811],
        [0.934, 0.476],
      ],
      0,
      1,
      0.618,
      1,
      [1.76, -0.494, 0.458],
    ),
    trigger: [-0.0213, -0.0087, 0.0527],
  },
  {
    hand: shape(
      [
        [0.851, 0.316],
        [0.343, -0.265],
        [0.578, 0.655],
        [0.667, 0.383],
      ],
      0,
      1,
      0.415,
      1,
      [1.63, -0.026, 0.489],
    ),
    trigger: [-0.017, -0.008, 0.0525],
  },
  {
    hand: shape(
      [
        [1.239, 0.12],
        [0.137, -0.141],
        [0.32, 0.489],
        [0.389, 0.331],
      ],
      0,
      1,
      0.262,
      1,
      [1.277, 0.337, 0.499],
    ),
    trigger: [-0.0093, -0.0069, 0.0527],
  },
  { hand: SHAPES.spin, trigger: [SPIN_AT.x, SPIN_AT.y, SPIN_AT.z] },
];
function letGo(onFinger: number): [number, number] {
  const at = THREE.MathUtils.clamp(onFinger, 0, 1) * (LET_GO.length - 1);
  const i = Math.min(LET_GO.length - 2, Math.floor(at));
  return [i, at - i];
}
export type WritableShape = HandShape & { fingers: [number, number][]; thumbRoot: [number, number, number] };
const newShape = (): WritableShape => ({
  fingers: [
    [0, 0],
    [0, 0],
    [0, 0],
    [0, 0],
  ],
  spread: 0,
  thumbIn: 0,
  thumbBend: 0,
  roll: 0,
  thumbRoot: [0, 0, 0],
});
function blend(a: HandShape, b: HandShape, k: number, out: WritableShape = newShape()): HandShape {
  const mix = (from: number, to: number) => from + (to - from) * k;
  for (let f = 0; f < 4; f++) void ((out.fingers[f][0] = mix(a.fingers[f][0], b.fingers[f][0])), (out.fingers[f][1] = mix(a.fingers[f][1], b.fingers[f][1])));
  const ra = thumbRoot(a);
  const rb = thumbRoot(b);
  for (let j = 0; j < 3; j++) out.thumbRoot[j] = mix(ra[j], rb[j]);
  return (out.thumbIn = mix(a.thumbIn, b.thumbIn)), (out.thumbBend = mix(a.thumbBend, b.thumbBend)), (out.spread = mix(a.spread, b.spread)), (out.roll = mix(a.roll, b.roll)), out;
}
const held = newShape();
export function gunHand(onFinger: number): HandShape {
  const [i, k] = letGo(onFinger);
  return blend(LET_GO[i].hand, LET_GO[i + 1].hand, k, held);
}
const PALM = { w: 0.044, h: 0.02, knuckles: 0.058, wrist: 0.085 };
const KNUCKLE_Y = -0.003;
const FINGERS = [
  { x: 0.031, z: -0.046, r: 0.0098, bones: [0.04, 0.024, 0.019], fan: 0.06 },
  { x: 0.0105, z: -0.05, r: 0.0102, bones: [0.044, 0.027, 0.02], fan: 0.015 },
  { x: -0.0105, z: -0.047, r: 0.0097, bones: [0.041, 0.026, 0.019], fan: -0.03 },
  { x: -0.03, z: -0.04, r: 0.0088, bones: [0.033, 0.02, 0.017], fan: -0.075 },
] as const;
const THUMB = { x: 0.03, y: -0.008, z: 0.02, r: 0.0118, bones: [0.03, 0.024, 0.02] } as const;
const LAST = 0.65;
const GRIP_AT = new THREE.Vector3(-0.037, -0.0385, -0.032);
export const WAND_GRIP_AT = new THREE.Vector3(0, -0.031, -0.03);
export const WAND_GRIP_AXIS = new THREE.Vector3(-Math.cos((32 * Math.PI) / 180), 0, -Math.sin((32 * Math.PI) / 180));
const spun = new THREE.Vector3();
const onGun = new THREE.Vector3();
const between = new THREE.Vector3();
const P = 3.2;
const Q = 2.6;
const palmWidth = (w: number) => PALM.w * (1 - 0.4 * Math.max(0, w) ** 2);
const palmHeight = (w: number) => PALM.h * (1 + 0.12 * Math.max(0, w) - 0.38 * Math.min(0, w) ** 2);
function palmGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 48, 24);
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const f = (Math.abs(v.x) ** P + Math.abs(v.z) ** P) ** (Q / P) + Math.abs(v.y) ** Q;
    colors.fill(0.55 + Math.max(0, v.y) * 0.6, i * 3, i * 3 + 3);
    v.multiplyScalar(f ** (-1 / Q));
    pos.setXYZ(i, v.x * palmWidth(v.z), v.y * palmHeight(v.z), v.z * (v.z < 0 ? PALM.knuckles : PALM.wrist));
  }
  geo.computeVertexNormals();
  // Project across the palm so the weave doesn't pinch under the badge at the sphere pole.
  const uv = geo.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / 0.023, -pos.getZ(i) / 0.023);
  return geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}
function backY(x: number, z: number): number {
  const w = z / (z < 0 ? PALM.knuckles : PALM.wrist);
  const u = Math.abs(x / palmWidth(w));
  const f = Math.min(1, (u ** P + Math.abs(w) ** P) ** (Q / P));
  return (1 - f) ** (1 / Q) * palmHeight(w);
}
function badgeGeometry(size: number, z: number): THREE.BufferGeometry {
  const geo = glyphFlat(size, 4)
    .rotateX(-Math.PI / 2)
    .translate(0, 0, z);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) pos.setY(i, backY(pos.getX(i), pos.getZ(i)) + 0.0009);
  return geo.computeVertexNormals(), geo;
}
type DigitLengths = readonly [number, number, number];
function digitGeometry([first, middle, last]: DigitLengths, r: number, base: number, thumb: boolean): THREE.BufferGeometry {
  const second = first + middle;
  const end = second + last;
  // Fractional bone indices blend across a knuckle. The deeper first bend needs a
  // wider blend to keep the fabric on the inside of a closed fist from folding over.
  const rings: [distance: number, radius: number, bone: number][] = [
    [-1.3 * r, 0, 0],
    [-0.8 * r, 0.95, 0],
    [0, thumb ? 1.32 : 1.12, 0],
    [first - 1.3 * r, thumb ? 1.15 : 0.96, 0],
    [first - 0.65 * r, thumb ? 1.07 : 1, 0.25],
    [first, 1.02, 0.5],
    [first + 0.65 * r, 0.98, 0.75],
    [first + 1.3 * r, 0.92, 1],
    [second - 0.7 * r, 0.9, 1],
    [second - 0.35 * r, 0.92, 1.25],
    [second, 0.93, 1.5],
    [second + 0.35 * r, 0.92, 1.75],
    [second + 0.7 * r, 0.88, 2],
    [end, 0.82, 2],
  ];
  for (let i = 1; i <= 5; i++) {
    const angle = (i * Math.PI) / 10;
    rings.push([end + 0.82 * r * Math.sin(angle), 0.82 * Math.cos(angle), 2]);
  }
  const profile = rings.map(([d, radius]) => new THREE.Vector2(radius * r, d));
  const geo = new THREE.LatheGeometry(profile, 16).rotateX(-Math.PI / 2);
  const n = geo.getAttribute('normal');
  const uv = geo.getAttribute('uv');
  const colors = new Float32Array(n.count * 3);
  const indices = new THREE.BufferAttribute(new Uint16Array(n.count * 4), 4);
  const weights = new THREE.BufferAttribute(new Float32Array(n.count * 4), 4);
  for (let i = 0; i < n.count; i++) {
    const [d, , bone] = rings[i % rings.length];
    const mix = bone - Math.floor(bone);
    indices.setXY(i, base + Math.floor(bone), base + Math.ceil(bone));
    weights.setXY(i, 1 - mix, mix);
    uv.setY(i, d / end);
    const level = 0.65 + Math.max(0, n.getY(i)) * 0.6;
    colors.fill(level, i * 3, i * 3 + 3);
  }
  knitUV(geo, 2 * Math.PI * r, end);
  geo.setAttribute('skinIndex', indices);
  geo.setAttribute('skinWeight', weights);
  return geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}
type Joints = [THREE.Bone, THREE.Bone, THREE.Bone];
type Finger = { joints: Joints; fan: number };
export type GloveMaterials = { glove: THREE.Material; steel: THREE.Material; pinwheel: THREE.Material };
export class Glove {
  readonly group = new THREE.Group();
  readonly trigger = new THREE.Object3D();
  private fingers: Finger[];
  private thumb: Joints;
  private target: HandShape = SHAPES.relaxed;
  private now: { fingers: [number, number][]; spread: number; thumb: [number, number, number]; thumbBend: number; roll: number };
  constructor(
    readonly side: 1 | -1,
    m: GloveMaterials,
  ) {
    const s = side;
    const palm = new THREE.Mesh(palmGeometry(), m.glove);
    this.group.add(palm);
    const badge = new THREE.Mesh(badgeGeometry(0.042, 0.008), m.pinwheel);
    void ((badge.name = 'glove-pinwheel'), this.group.add(badge));
    const skeleton: THREE.Bone[] = [];
    const digits: THREE.BufferGeometry[] = [];
    const digit = (name: string, root: THREE.Vector3, lengths: DigitLengths, r: number, thumb = false) => {
      const joints: Joints = [new THREE.Bone(), new THREE.Bone(), new THREE.Bone()];
      joints[0].position.copy(root);
      joints[0].rotation.order = 'YXZ';
      digits.push(digitGeometry(lengths, r, skeleton.length, thumb).translate(root.x, root.y, root.z));
      joints.forEach((joint, i) => {
        joint.name = `${name}-${i}`;
        if (i > 0) joint.position.z = -lengths[i - 1];
        (i ? joints[i - 1] : this.group).add(joint);
        skeleton.push(joint);
      });
      return joints;
    };
    this.fingers = FINGERS.map((f, i) => ({ joints: digit(`glove-finger-${i}`, new THREE.Vector3(-s * f.x, KNUCKLE_Y, f.z), f.bones, f.r), fan: f.fan }));
    this.fingers[0].joints[1].add(this.trigger);
    this.trigger.position.z = -FINGERS[0].bones[1] / 2;
    this.thumb = digit('glove-thumb', new THREE.Vector3(-s * THUMB.x, THUMB.y, THUMB.z), THUMB.bones, THUMB.r, true);
    const mesh = new THREE.SkinnedMesh(mergeGeometries(digits), m.glove);
    this.group.add(mesh);
    this.group.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(skeleton));
    // The bounds of the first rendered pose don't cover the full reach of the fingers.
    mesh.frustumCulled = false;
    const t = this.target;
    void ((this.now = { fingers: t.fingers.map((b) => [b[0], b[1]]), spread: t.spread, thumb: thumbRoot(t), thumbBend: t.thumbBend, roll: t.roll }), this.apply());
  }
  shape(to: HandShape, snap = false) {
    this.target = to;
    if (snap) this.update(Infinity);
  }
  update(dt: number) {
    const k = 1 - Math.exp(-dt * 26);
    const n = this.now;
    const t = this.target;
    for (let i = 0; i < 4; i++) void ((n.fingers[i][0] += (t.fingers[i][0] - n.fingers[i][0]) * k), (n.fingers[i][1] += (t.fingers[i][1] - n.fingers[i][1]) * k));
    n.spread += (t.spread - n.spread) * k;
    const root = thumbRoot(t);
    for (let i = 0; i < 3; i++) n.thumb[i] += (root[i] - n.thumb[i]) * k;
    void ((n.thumbBend += (t.thumbBend - n.thumbBend) * k), (n.roll += (t.roll - n.roll) * k), this.apply());
  }
  gunMount(onFinger: number, out: THREE.Vector3): THREE.Vector3 {
    const arm = this.group.parent!;
    void (this.group.updateMatrixWorld(true), out.copy(GRIP_AT).applyMatrix4(this.group.matrix));
    if (onFinger <= 0) return out;
    arm.worldToLocal(this.trigger.getWorldPosition(spun));
    const [i, k] = letGo(onFinger);
    void (onGun.fromArray(LET_GO[i].trigger).lerp(between.fromArray(LET_GO[i + 1].trigger), k), (spun.x += onGun.x), (spun.y -= onGun.y), (spun.z += onGun.z));
    return out.lerp(spun, THREE.MathUtils.smoothstep(onFinger, 0, 1 / (LET_GO.length - 1)));
  }
  private apply() {
    const s = this.side;
    const n = this.now;
    this.group.rotation.z = -s * n.roll * (Math.PI / 2);
    this.fingers.forEach((f, i) => {
      const [knuckle, middle] = n.fingers[i];
      const [a, b, c] = f.joints;
      void ((a.rotation.x = -knuckle), (a.rotation.y = s * f.fan * (0.5 + 2.2 * n.spread)), (b.rotation.x = -middle), (c.rotation.x = -middle * LAST));
    });
    const [root, mid, tip] = this.thumb;
    void (root.rotation.set(n.thumb[1], s * n.thumb[0], s * n.thumb[2]), (mid.rotation.x = -n.thumbBend * 0.85), (tip.rotation.x = -n.thumbBend * 1.05));
  }
  dispose() {
    this.group.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh) o.skeleton.dispose();
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
  }
}
