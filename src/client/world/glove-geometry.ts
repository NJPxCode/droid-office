import * as THREE from 'three';
import { glyphFlat } from './glyph3d';

export const FINGERS = [
  { x: 0.031, z: -0.046, r: 0.0098, bones: [0.04, 0.024, 0.019], fan: 0.06 },
  { x: 0.0105, z: -0.05, r: 0.0102, bones: [0.044, 0.027, 0.02], fan: 0.015 },
  { x: -0.0105, z: -0.047, r: 0.0097, bones: [0.041, 0.026, 0.019], fan: -0.03 },
  { x: -0.03, z: -0.04, r: 0.0088, bones: [0.033, 0.02, 0.017], fan: -0.075 },
] as const;
export const THUMB = { x: 0.03, y: -0.008, z: 0.02, r: 0.0118, bones: [0.03, 0.024, 0.02] } as const;
export type Digit = (typeof FINGERS)[number] | typeof THUMB;

// A circular cross-section would pinch where the thumb turns across the palm.
// This loop runs clockwise from the wrist; weights ease both edges of the web.
const THUMB_PAD: [xMm: number, yMm: number, zMm: number, padWeight: number, palmWeight: number][] = [
  [-40, -7, 17.3, 0.74, 0.17],
  [-39.2, -5.9, 9.8, 0.715, 0.17],
  [-38, -6.6, 0.5, 0.605, 0.185],
  [-35.5, -7.9, -7.2, 0.875, 0.285],
  [-33.9, -9.8, -10.5, 0.79, 0.23],
  [-34.1, -11.8, -10.8, 0.755, 0.17],
  [-34.1, -16.7, -10.5, 0.74, 0.17],
  [-33, -23, -10.3, 0.785, 0.17],
  [-29.5, -27, -12, 0.705, 0.165],
  [-30.2, -29.5, -3.6, 0.74, 0.255],
  [-34.4, -29.1, 4.6, 0.74, 0.235],
  [-36.9, -28, 12, 0.74, 0.18],
  [-39.1, -25, 17.7, 0.74, 0.17],
  [-40.8, -20.7, 21, 0.74, 0.17],
  [-41.5, -15.6, 22.2, 0.74, 0.17],
  [-41, -10.5, 21.2, 0.74, 0.17],
];

const backY = (x: number) => 0.016 - 5 * x * x;

export function badgeGeometry() {
  const geo = glyphFlat(0.037, 4)
    .rotateX(-Math.PI / 2)
    .translate(0, 0, 0.005);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) pos.setY(i, backY(pos.getX(i)) + 0.0006);
  geo.computeVertexNormals();
  return geo;
}

function profile({ bones: [first, middle, last], r }: Digit, thumb: boolean) {
  const second = first + middle;
  const end = second + last;
  // Fractional bone indices blend across a knuckle. The deeper first bend needs a
  // wider blend to keep the fabric on the inside of a closed fist from folding over.
  const rings: [distance: number, radius: number, bone: number][] = [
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
  if (!thumb) rings.unshift([0.015, 1.02, 0], [first - 1.3 * r, 0.96, 0], [first - 0.65 * r, 1, 0.25]);
  for (let i = 1; i < 5; i++) {
    const angle = (i * Math.PI) / 10;
    rings.push([end + 0.82 * r * Math.sin(angle), 0.82 * Math.cos(angle), 2]);
  }
  return rings;
}

// A palm cross-section has four edges per finger on each face and four on either
// side. Each finger continues a 16-edge loop, sharing its web with its neighbour.
export function gloveGeometry(side: number, bones: THREE.Bone[]) {
  const positions: number[] = [];
  const triangles: number[] = [];
  const indices: number[] = [];
  const weights: number[] = [];
  const vertex = (x: number, y: number, z: number, bone = 0, next = 0, mix = 0, adjacent = 0, share = 0) => {
    indices.push(bone, next, adjacent, 0);
    weights.push(1 - mix, mix * (1 - share), mix * share, 0);
    return positions.push(side * x, y, z) / 3 - 1;
  };
  const bridge = (a: number[], b: number[], count = a.length) => {
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % a.length;
      triangles.push(a[i], a[j], b[i], b[i], a[j], b[j]);
    }
  };
  const cap = (ring: number[], center: number) => {
    ring.forEach((v, i) => triangles.push(v, ring[(i + 1) % ring.length], center));
  };
  const fingerBone = (f: number) => 1 + f * 3;
  const thumbBone = fingerBone(FINGERS.length);
  const web = [0.043, 0.046, 0.048, 0.044, 0.038];
  const rows: number[][] = [];
  const palm = [
    [0.07, 0.026],
    [0.055, 0.027],
    [0.04, 0.029],
    [0.025, 0.032],
    [0.009, 0.035],
    [-0.008, 0.037],
    [-0.026, 0.038],
    [-0.032, 0.039],
    [-0.04, 0.04],
  ];
  const thumbStart = 2;
  const thumbEnd = thumbStart + 4;
  for (const [at, [z, width]] of palm.entries()) {
    const knuckles = at === palm.length - 1;
    const row: number[] = [];
    const thumbOpening = at > thumbStart && at < thumbEnd;
    const section = (i: number, j: number) => {
      const u = (i - 8) / 8;
      const x = width * u;
      const t = j / 4;
      const bulge = Math.sin(Math.PI * t);
      const f = Math.min(FINGERS.length - 1, Math.floor(i / 4));
      const k = i / 4 - f;
      const ridge = Math.sin(Math.PI * k);
      const top = backY(x) - 0.003 * u ** 6 + (knuckles ? 0.003 * ridge - 0.004 : at === palm.length - 2 ? 0.002 * ridge - 0.001 : 0);
      const bottom = -0.019 + 0.008 * u * u + (knuckles ? 0.005 - 0.001 * ridge : 0);
      const y = THREE.MathUtils.lerp(top, bottom, t);
      const pad = thumbOpening ? 0.008 * t * Math.sin(((at - thumbStart) * Math.PI) / 4) * Math.max(0, -u) ** 3 : 0;
      const edge = x + u * bulge * 0.004 + pad;
      if (!knuckles) return vertex(edge, y - pad, z);
      const depth = -THREE.MathUtils.lerp(web[f], web[f + 1], k) + 0.003 * t;
      const neighbour = THREE.MathUtils.clamp(k < 0.5 ? f - 1 : f + 1, 0, FINGERS.length - 1);
      return vertex(edge, y, depth, 0, fingerBone(f), 0.36, fingerBone(neighbour), Math.abs(k - 0.5));
    };
    for (let i = 0; i <= 16; i++) row.push(section(i, 0));
    for (let j = 1; j < 4; j++) row.push(section(16, j));
    for (let i = 16; i >= 0; i--) row.push(section(i, 4));
    if (!thumbOpening) for (let j = 3; j > 0; j--) row.push(section(0, j));
    if (at) bridge(rows[at - 1], row, at > thumbStart && at <= thumbEnd ? 36 : 40);
    rows.push(row);
  }
  cap([...rows[0]].reverse(), vertex(0, 0, 0.07));

  const extend = (base: number[], digit: Digit, root: number) => {
    const thumb = digit === THUMB;
    const point = new THREE.Vector3();
    const place = (x: number, y: number, d: number, bend: number) => {
      point.set(side * x, y, -d).applyMatrix4(bones[root].matrixWorld);
      const b = Math.floor(bend);
      return vertex(side * point.x, point.y, point.z, root + b, root + Math.ceil(bend), bend - b);
    };
    let prev = base;
    for (const [distance, radius, bend] of profile(digit, thumb)) {
      const ring = base.map((_, i) => {
        const theta = ((i - (thumb ? 0 : 2)) * Math.PI) / 8;
        const r = radius * digit.r;
        return place(r * Math.sin(theta), r * Math.cos(theta), distance, bend);
      });
      bridge(prev, ring);
      prev = ring;
    }
    const [a, b, c] = digit.bones;
    cap(prev, place(0, 0, a + b + c + 0.82 * digit.r, 2));
  };
  const front = rows[rows.length - 1];
  const dividers = web.map((depth, i) => {
    if (i === 0) return front.slice(37, 40).reverse();
    if (i === 4) return front.slice(17, 20);
    return [1, 2, 3].map((j) => vertex((i - 2) * 0.02, 0.009 - j * 0.0055, -depth + 0.00075 * j, 0, fingerBone(i - 1), 0.36, fingerBone(i), 0.5));
  });
  FINGERS.forEach((digit, i) => {
    const loop = [...front.slice(4 * i, 4 * i + 5), ...dividers[i + 1], ...front.slice(32 - 4 * i, 37 - 4 * i), ...dividers[i].slice().reverse()];
    extend(loop, digit, fingerBone(i));
  });
  // The thumb grows out of the side of the palm, with its nail turned toward the wrist.
  const opening = rows.slice(thumbStart, thumbEnd + 1);
  const socket = [...opening.map((row) => row[0]), ...rows[thumbEnd].slice(37).reverse(), ...opening.reverse().map((row) => row[36]), ...rows[thumbStart].slice(37)];
  const pad = THUMB_PAD.map(([x, y, z, padWeight, palmWeight], i) => {
    const offset = 4 * socket[i];
    indices[offset + 1] = thumbBone;
    weights[offset] = 1 - palmWeight;
    weights[offset + 1] = palmWeight;
    return vertex(x / 1000, y / 1000, z / 1000, 0, thumbBone, padWeight);
  });
  bridge(socket, pad);
  extend(pad, THUMB, thumbBone);
  if (side < 0) triangles.reverse();
  const geo = new THREE.BufferGeometry();
  geo.setIndex(triangles);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  geo.computeVertexNormals();
  const n = geo.getAttribute('normal');
  // Opposing finger walls almost cancel here; area-weighted normals tilt toward the longer finger.
  for (const webbing of dividers.slice(1, -1)) for (const i of webbing) n.setXYZ(i, 0, 0, -1);
  const colors = new Float32Array(n.count * 3);
  const uv = new THREE.BufferAttribute(new Float32Array(n.count * 2), 2);
  for (let i = 0; i < n.count; i++) {
    colors.fill(0.62 + 0.55 * Math.max(0, n.getY(i)), 3 * i, 3 * i + 3);
    uv.setXY(i, positions[3 * i] / 0.023, -positions[3 * i + 2] / 0.023);
  }
  geo.setAttribute('uv', uv);
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}
