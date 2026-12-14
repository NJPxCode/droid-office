import * as THREE from 'three';
import { FLOOR, SLAB, STREET_Y, WALL_T, roofDrop } from '../../shared/layout';
import { billboard, type BillboardCopy, type NightParts } from './outside';
import { mergeByMaterial, mesh, toon } from './toon';
import { ANISOTROPY, TILE_SCALE, fitScale } from './texture-quality';
import { buildTower } from './tower';
const B = { minX: FLOOR.minX - WALL_T, maxX: FLOOR.maxX + WALL_T, minZ: FLOOR.minZ - WALL_T, maxZ: FLOOR.maxZ + WALL_T } as const;
const PERIOD = 56;
const STREET_X = 28;
const STREET_Z = 27;
const ROAD = 8;
const WALK = 2;
const RADIUS = 330;
const STOREY = 3.3;
const BAY = 2.8;
const LAID_OUT = roofDrop(6);
export type City = { group: THREE.Group; setFloors(floors: number): void; update(t: number, dt: number, night: number): void };
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    return (t = Math.imul(t ^ (t >>> 15), t | 1)), (t ^= t + Math.imul(t ^ (t >>> 7), t | 61)), ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, scale = TILE_SCALE): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  const k = fitScale(w, h, scale);
  void ((c.width = Math.round(w * k)), (c.height = Math.round(h * k)));
  const g = c.getContext('2d')!;
  void (g.scale(c.width / w, c.height / h), draw(g));
  const t = new THREE.CanvasTexture(c);
  return (t.colorSpace = THREE.SRGBColorSpace), (t.wrapS = t.wrapT = THREE.RepeatWrapping), (t.anisotropy = ANISOTROPY), t;
}
type Paint = { wall: string; glass: string; wide: number; tall: number };
const PAINTS: Paint[] = [
  { wall: '#3c3c3c', glass: '#15181c', wide: 0.5, tall: 0.55 },
  { wall: '#333333', glass: '#121417', wide: 0.45, tall: 0.55 },
  { wall: '#474747', glass: '#181b1f', wide: 0.55, tall: 0.6 },
  { wall: '#545454', glass: '#1b1e22', wide: 0.6, tall: 0.55 },
  { wall: '#383838', glass: '#15181c', wide: 0.5, tall: 0.6 },
  { wall: '#626262', glass: '#1d2024', wide: 0.5, tall: 0.55 },
  { wall: '#303030', glass: '#101215', wide: 0.45, tall: 0.5 },
  { wall: '#2a2a2a', glass: '#1e2328', wide: 0.9, tall: 0.82 },
  { wall: '#323232', glass: '#262a30', wide: 0.9, tall: 0.82 },
];
const GLASS_TOWERS = [7, 8];
function bayTexture(p: Paint): THREE.CanvasTexture {
  const S = 64;
  return canvasTexture(S, S, (g) => {
    void ((g.fillStyle = p.wall), g.fillRect(0, 0, S, S));
    const w = S * p.wide;
    const h = S * p.tall;
    const x = (S - w) / 2;
    const y = S * 0.18;
    void ((g.fillStyle = p.glass), g.fillRect(x, y, w, h), (g.fillStyle = 'rgba(255,255,255,0.07)'), g.fillRect(x + w * 0.12, y, w * 0.1, h), (g.strokeStyle = '#080808'), (g.lineWidth = 1.5), g.strokeRect(x, y, w, h));
    void ((g.fillStyle = 'rgba(255,255,255,0.06)'), g.fillRect(x - 2, y + h, w + 4, 2));
  });
}
function litTexture(p: Paint, seed: number): THREE.CanvasTexture {
  const N = 16;
  const C = 16;
  const r = rng(seed);
  return canvasTexture(N * C, N * C, (g) => {
    void ((g.fillStyle = '#000000'), g.fillRect(0, 0, N * C, N * C));
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        if (r() < 0.5) continue;
        const k = r();
        g.fillStyle = k < 0.35 ? '#e6cfa6' : k < 0.7 ? '#f0e4cf' : '#d9c39c';
        const w = C * p.wide;
        const h = C * p.tall;
        g.fillRect(i * C + (C - w) / 2, j * C + C * 0.18, w, h);
      }
  });
}
class Walls {
  pos: number[] = [];
  norm: number[] = [];
  uv: number[] = [];
  index: number[] = [];
  quad(a: [number, number, number], u: [number, number, number], h: number, n: [number, number, number], uv: [number, number, number, number]) {
    const i = this.pos.length / 3;
    const [x, y, z] = a;
    const up: [number, number, number] = n[1] === 1 ? [0, 0, -h] : [0, h, 0];
    this.pos.push(x, y, z, x + u[0], y + u[1], z + u[2], x + u[0] + up[0], y + u[1] + up[1], z + u[2] + up[2], x + up[0], y + up[1], z + up[2]);
    for (let k = 0; k < 4; k++) this.norm.push(...n);
    const [u0, v0, u1, v1] = uv;
    void (this.uv.push(u0, v0, u1, v0, u1, v1, u0, v1), this.index.push(i, i + 1, i + 2, i, i + 2, i + 3));
  }
  box(cx: number, cz: number, w: number, d: number, y0: number, y1: number, ou: number, ov: number) {
    const hw = w / 2;
    const hd = d / 2;
    const floors = Math.max(1, Math.round((y1 - y0) / STOREY));
    const h = y1 - y0;
    const across = (span: number) => Math.max(1, Math.round(span / BAY));
    const cw = across(w);
    const cd = across(d);
    void (this.quad([cx - hw, y0, cz + hd], [w, 0, 0], h, [0, 0, 1], [ou, ov, ou + cw, ov + floors]), this.quad([cx + hw, y0, cz - hd], [-w, 0, 0], h, [0, 0, -1], [ou + 3, ov, ou + 3 + cw, ov + floors]));
    void (this.quad([cx + hw, y0, cz + hd], [0, 0, -d], h, [1, 0, 0], [ou + 7, ov, ou + 7 + cd, ov + floors]), this.quad([cx - hw, y0, cz - hd], [0, 0, d], h, [-1, 0, 0], [ou + 11, ov, ou + 11 + cd, ov + floors]));
  }
  top(cx: number, cz: number, w: number, d: number, y: number) {
    this.quad([cx - w / 2, y, cz + d / 2], [w, 0, 0], d, [0, 1, 0], [0, 0, 1, 1]);
  }
  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    void (g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3)), g.setAttribute('normal', new THREE.Float32BufferAttribute(this.norm, 3)));
    return g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2)), g.setIndex(this.index), g.computeBoundingSphere(), g;
  }
}
function groundTexture(): THREE.CanvasTexture {
  const S = 512;
  const px = S / PERIOD;
  return canvasTexture(S, S, (g) => {
    void ((g.fillStyle = '#2e2e2e'), g.fillRect(0, 0, S, S));
    const mid = S / 2;
    const road = ROAD * px;
    const walk = (ROAD + WALK * 2) * px;
    void ((g.fillStyle = '#4a4a4a'), g.fillRect(mid - walk / 2, 0, walk, S), g.fillRect(0, mid - walk / 2, S, walk), (g.fillStyle = '#1c1c1c'), g.fillRect(mid - road / 2, 0, road, S), g.fillRect(0, mid - road / 2, S, road));
    g.fillStyle = '#a8883a';
    for (let i = 0; i < S; i += 24) {
      if (Math.abs(i + 6 - mid) < walk * 0.9) continue;
      void (g.fillRect(mid - 1.5, i, 3, 12), g.fillRect(i, mid - 1.5, 12, 3));
    }
    g.fillStyle = '#9a9a9a';
    for (let k = -road / 2 + 3; k < road / 2 - 3; k += 7) for (const s of [-1, 1]) void (g.fillRect(mid + k, mid + s * (walk / 2 + 2) - (s < 0 ? 16 : 0), 4, 16), g.fillRect(mid + s * (walk / 2 + 2) - (s < 0 ? 16 : 0), mid + k, 16, 4));
  });
}
function tree(r: () => number): THREE.Group {
  const t = new THREE.Group();
  const s = 0.8 + r() * 0.7;
  t.add(mesh(new THREE.CylinderGeometry(0.25 * s, 0.32 * s, 2.4 * s, 6), toon('#3b3029'), 0, 1.2 * s, 0));
  return t.add(mesh(new THREE.SphereGeometry(1.9 * s, 8, 6), toon(r() < 0.5 ? '#3d6b45' : '#2f5a39'), 0, 3.4 * s, 0)), t;
}
const glowTexture = (): THREE.CanvasTexture =>
  canvasTexture(
    64,
    64,
    (g) => {
      const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      void (grad.addColorStop(0, 'rgba(255,255,255,1)'), grad.addColorStop(0.25, 'rgba(255,255,255,0.7)'), grad.addColorStop(1, 'rgba(255,255,255,0)'), (g.fillStyle = grad), g.fillRect(0, 0, 64, 64));
    },
    1,
  );
type Lot = {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  paint: number;
  ou: number;
  ov: number;
  ring: 0 | 1 | 2;
  step?: { w: number; d: number; up: number };
  top?: { kind: 'mast' } | { kind: 'tank'; x: number; z: number } | { kind: 'plant'; x: number; z: number; w: number; d: number };
};
function rise(ring: number, drop: number): number {
  const k = Math.min(1, drop / LAID_OUT);
  return ring === 0 ? k : ring === 1 ? Math.sqrt(k) : 1;
}
type Car = { alongX: boolean; lane: number; dir: number; at: number; speed: number };
export function buildCity(night: NightParts): City {
  const group = new THREE.Group();
  const street = new THREE.Group();
  group.add(street);
  const r = rng(20260927);
  const size = PERIOD * 24;
  const groundGeo = new THREE.PlaneGeometry(size, size);
  groundGeo.rotateX(-Math.PI / 2);
  const uv = groundGeo.getAttribute('uv') as THREE.BufferAttribute;
  const gp = groundGeo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (gp.getX(i) - STREET_X) / PERIOD + 0.5, (gp.getZ(i) - STREET_Z) / PERIOD + 0.5);
  const ground = new THREE.Mesh(groundGeo, new THREE.MeshToonMaterial({ map: groundTexture(), gradientMap: (toon('#fff') as THREE.MeshToonMaterial).gradientMap }));
  street.add(ground);
  const lots: Lot[] = [];
  const parks = new THREE.Group();
  const blockAt = (i: number, j: number) => ({ x: STREET_X - PERIOD / 2 + i * PERIOD, z: STREET_Z - PERIOD / 2 + j * PERIOD });
  const inner = PERIOD - ROAD - WALK * 2;
  const n = Math.ceil(RADIUS / PERIOD) + 1;
  for (let i = -n; i <= n; i++)
    for (let j = -n; j <= n; j++) {
      const { x: bx, z: bz } = blockAt(i, j);
      const dist = Math.hypot(bx, bz);
      if (dist > RADIUS) continue;
      if (i === 0 && j === 0) continue;
      if (r() < 0.1 && dist > 60) {
        const park = mesh(new THREE.PlaneGeometry(inner, inner).rotateX(-Math.PI / 2), toon('#3f5b3a'), bx, 0.03, bz);
        parks.add(park);
        for (let k = 0; k < 7; k++) {
          const t = tree(r);
          void (t.position.set(bx + (r() - 0.5) * (inner - 6), 0, bz + (r() - 0.5) * (inner - 6)), parks.add(t));
        }
        continue;
      }
      const split = r();
      const plots: [number, number, number, number][] = [];
      const gap = 2;
      if (split < 0.25) plots.push([bx, bz, inner, inner]);
      else if (split < 0.6) {
        const w = (inner - gap) / 2;
        const alongX = r() < 0.5;
        for (const s of [-1, 1]) plots.push(alongX ? [bx + (s * (w + gap)) / 2, bz, w, inner] : [bx, bz + (s * (w + gap)) / 2, inner, w]);
      } else {
        const w = (inner - gap) / 2;
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) plots.push([bx + (sx * (w + gap)) / 2, bz + (sz * (w + gap)) / 2, w, w]);
      }
      const downtown = Math.max(0, 1 - Math.hypot(bx - 210, bz + 220) / 150);
      for (const [lx, lz, lw, ld] of plots) {
        const back = 1 + r() * 3;
        const w = lw - back * 2;
        const d = ld - back * 2;
        if (w < 6 || d < 6) continue;
        let h: number;
        if (dist < 100) h = 9 + r() * 24 + (r() < 0.1 ? 8 : 0);
        else if (dist < 190) h = r() < 0.1 ? 50 + r() * 40 : 12 + r() * 28;
        else h = r() < 0.2 ? 65 + r() * 95 : 20 + r() * 30;
        h *= 1 + downtown * 1.3;
        const glassy = h > 70 && r() < 0.6;
        const paint = glassy ? GLASS_TOWERS[Math.floor(r() * GLASS_TOWERS.length)] : Math.floor(r() * 7);
        const lot: Lot = { x: lx, z: lz, w, d, h, paint, ou: Math.floor(r() * 16), ov: Math.floor(r() * 16), ring: dist < 100 ? 0 : dist < 190 ? 1 : 2 };
        let tall = h;
        let tw = w;
        let td = d;
        if (h > 55 && r() < 0.6) void ((tw = w * (0.55 + r() * 0.25)), (td = d * (0.55 + r() * 0.25)), (lot.step = { w: tw, d: td, up: 12 + r() * h * 0.5 }), (tall += lot.step.up));
        const what = r();
        if (tall > 90) lot.top = { kind: 'mast' };
        else if (what < 0.3) lot.top = { kind: 'tank', x: lx + (r() - 0.5) * tw * 0.4, z: lz + (r() - 0.5) * td * 0.4 };
        else if (what < 0.65) {
          const pw = 3 + r() * 3;
          const pd = 2 + r() * 2;
          lot.top = { kind: 'plant', w: pw, d: pd, x: lx + (r() - 0.5) * tw * 0.4, z: lz + (r() - 0.5) * td * 0.4 };
        }
        lots.push(lot);
      }
    }
  const copies: [number, number, BillboardCopy][] = [
    [10, 90, { index: '03', eyebrow: 'Factory.ai', lines: ['BUILD YOUR AUTONOMOUS', 'SOFTWARE FACTORY'] }],
    [85, -30, { index: '04', eyebrow: 'Droid Computers', lines: ['YOUR SOFTWARE FACTORY', 'CAN RUN 24/7'] }],
  ];
  const boards: { board: THREE.Group; lot: Lot }[] = [];
  for (const [x, z, copy] of copies) {
    const free = lots.filter((l) => l.ring === 0 && !l.step && Math.min(l.w, l.d) >= 12 && !boards.some((b) => b.lot === l));
    const lot = free.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0];
    if (!lot) continue;
    lot.top = undefined;
    const bw = Math.min(Math.min(lot.w, lot.d) * 0.85, 18);
    const board = billboard(copy, bw, bw * 0.3);
    void (board.position.set(lot.x, 0, lot.z), (board.rotation.y = Math.atan2(-lot.x, -lot.z)), street.add(board), boards.push({ board, lot }));
  }
  const building = buildTower([], night);
  group.add(building.group);
  const garage = new THREE.Group();
  const garageH = -STREET_Y - SLAB;
  const concrete = toon('#3a3a3a');
  garage.add(mesh(new THREE.BoxGeometry(B.maxX - B.minX, garageH, WALL_T), concrete, (B.minX + B.maxX) / 2, garageH / 2, B.minZ + WALL_T / 2));
  garage.add(mesh(new THREE.BoxGeometry(WALL_T, garageH, B.maxZ - B.minZ), concrete, B.minX + WALL_T / 2, garageH / 2, (B.minZ + B.maxZ) / 2));
  const column = new THREE.BoxGeometry(0.5, garageH, 0.5);
  for (const x of [B.maxX - 0.25, -9.6, 0, 9.6]) garage.add(mesh(column, toon('#2a2a2a'), x, garageH / 2, B.maxZ - 0.25));
  for (const z of [-6.5, 6.5, B.minZ + 0.25]) garage.add(mesh(column, toon('#2a2a2a'), B.maxX - 0.25, garageH / 2, z));
  void (garage.add(mesh(new THREE.PlaneGeometry(B.maxX - B.minX, B.maxZ - B.minZ).rotateX(-Math.PI / 2), toon('#2c2c2c'), (B.minX + B.maxX) / 2, 0.03, (B.minZ + B.maxZ) / 2)), street.add(mergeByMaterial(garage)));
  parks.add(mesh(new THREE.PlaneGeometry(inner, inner).rotateX(-Math.PI / 2), toon('#353535'), blockAt(0, 0).x, 0.02, blockAt(0, 0).z));
  for (const [x, z] of [
    [-16, 18],
    [-6, 18],
    [6, 18],
    [16, 18],
    [-20, -18],
    [20, -18],
  ]) {
    const t = tree(r);
    void (t.position.set(x, 0, z), parks.add(t));
  }
  street.add(mergeByMaterial(parks));
  const gradient = (toon('#fff') as THREE.MeshToonMaterial).gradientMap;
  const paintMats = new Map<number, THREE.MeshToonMaterial>();
  const paintOf = (i: number) => {
    let m = paintMats.get(i);
    if (!m) {
      const p = PAINTS[i];
      const lit = litTexture(p, i + 1);
      void (lit.repeat.set(1 / 16, 1 / 16), (m = new THREE.MeshToonMaterial({ map: bayTexture(p), emissive: '#ffffff', emissiveMap: lit, emissiveIntensity: 0, gradientMap: gradient })));
      void ((m.userData.facade = { style: i, columns: 1, rows: 1, lightsAcross: 16, lightsDown: 16 }), night.windows.push(m), paintMats.set(i, m));
    }
    return m;
  };
  const roofs = toon('#262626');
  const mastGeo = new THREE.CylinderGeometry(0.2, 0.35, 12, 6);
  const legGeo = new THREE.CylinderGeometry(0.12, 0.12, 2.4, 5);
  const tankGeo = new THREE.CylinderGeometry(1.6, 1.6, 3.2, 12);
  const capGeo = new THREE.ConeGeometry(1.8, 1.3, 12);
  const unitGeo = new THREE.BoxGeometry(1, 1.6, 1);
  const glow = glowTexture();
  const beaconMat = new THREE.PointsMaterial({ size: 5, map: glow, color: '#ee6018', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  const beaconPoints = new THREE.Points(new THREE.BufferGeometry(), beaconMat);
  street.add(beaconPoints);
  let raised: THREE.Object3D[] = [];
  const raise = (drop: number) => {
    for (const o of raised)
      void (o.removeFromParent(),
      o.traverse((m) => {
        if ((m as THREE.Mesh).isMesh) (m as THREE.Mesh).geometry.dispose();
      }));
    raised = [];
    const walls = new Map<number, Walls>();
    const tops = new Walls();
    const extras = new THREE.Group();
    const beacons: number[] = [];
    for (const lot of lots) {
      const k = rise(lot.ring, drop);
      let bucket = walls.get(lot.paint);
      if (!bucket) walls.set(lot.paint, (bucket = new Walls()));
      let topY = lot.h * k;
      bucket.box(lot.x, lot.z, lot.w, lot.d, 0, topY, lot.ou, lot.ov);
      let tw = lot.w;
      let td = lot.d;
      if (lot.step) void (tops.top(lot.x, lot.z, lot.w, lot.d, topY), (tw = lot.step.w), (td = lot.step.d), bucket.box(lot.x, lot.z, tw, td, topY, topY + lot.step.up * k, lot.ou + 5, lot.ov + 3), (topY += lot.step.up * k));
      tops.top(lot.x, lot.z, tw, td, topY);
      const top = lot.top;
      if (top?.kind === 'mast') void (extras.add(mesh(mastGeo, toon('#3a3a3a'), lot.x, topY + 6, lot.z)), beacons.push(lot.x, topY + 12.3, lot.z));
      else if (top?.kind === 'tank') {
        const wt = new THREE.Group();
        for (const [sx, sz] of [
          [-1, -1],
          [1, -1],
          [-1, 1],
          [1, 1],
        ])
          wt.add(mesh(legGeo, toon('#1c1c1c'), sx * 1.1, 1.2, sz * 1.1));
        void (wt.add(mesh(tankGeo, toon('#2e2e2e'), 0, 4, 0)), wt.add(mesh(capGeo, toon('#1a1a1a'), 0, 6.25, 0)), wt.position.set(top.x, topY, top.z), extras.add(wt));
      } else if (top?.kind === 'plant') {
        const unit = mesh(unitGeo, toon('#4a4a4a'), top.x, topY + 0.8, top.z);
        void (unit.scale.set(top.w, 1, top.d), extras.add(unit));
      }
    }
    for (const { board, lot } of boards) board.position.y = lot.h * rise(lot.ring, drop);
    for (const [paint, w] of walls) raised.push(new THREE.Mesh(w.geometry(), paintOf(paint)));
    void (raised.push(new THREE.Mesh(tops.geometry(), roofs), mergeByMaterial(extras)), street.add(...raised), beaconPoints.geometry.dispose(), (beaconPoints.geometry = new THREE.BufferGeometry()));
    beaconPoints.geometry.setAttribute('position', new THREE.Float32BufferAttribute(beacons, 3));
  };
  const lampPos: number[] = [];
  for (let k = -n; k <= n; k++)
    for (let a = -RADIUS; a <= RADIUS; a += 28)
      for (const s of [-1, 1]) {
        const off = s * (ROAD / 2 + 0.6);
        const sx = STREET_X + k * PERIOD;
        const sz = STREET_Z + k * PERIOD;
        if (Math.hypot(sx, a) < RADIUS) lampPos.push(sx + off, 5, a);
        if (Math.hypot(a, sz) < RADIUS) lampPos.push(a, 5, sz + off);
      }
  const lampGeo = new THREE.BufferGeometry();
  lampGeo.setAttribute('position', new THREE.Float32BufferAttribute(lampPos, 3));
  const lamps = new THREE.Points(lampGeo, new THREE.PointsMaterial({ size: 4, map: glow, color: '#ffcf8a', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  void ((lamps.visible = false), street.add(lamps));
  const cars: Car[] = [];
  const lanes: [boolean, number][] = [
    [true, STREET_Z],
    [true, STREET_Z - PERIOD],
    [false, STREET_X],
    [false, STREET_X - PERIOD],
    [true, STREET_Z + PERIOD],
    [false, STREET_X + PERIOD],
  ];
  for (const [alongX, line] of lanes)
    for (let k = 0; k < 7; k++) {
      const dir = k % 2 ? 1 : -1;
      cars.push({ alongX, lane: line + dir * (ROAD / 4) * (alongX ? 1 : -1), dir, at: -RADIUS + r() * RADIUS * 2, speed: 9 + r() * 6 });
    }
  const body = new THREE.BoxGeometry(4.2, 1.05, 1.9).translate(0, 0.9, 0);
  const cabin = new THREE.BoxGeometry(2.2, 0.7, 1.7).translate(-0.3, 1.75, 0);
  const carGeo = mergeGeometries([body, cabin]);
  const carMesh = new THREE.InstancedMesh(carGeo, toon('#ffffff'), cars.length);
  const paints = ['#0c0c0c', '#1c1c1c', '#3a3a3a', '#8c8c8c', '#d8d8d8', '#eeeeee', '#2a2a2a', '#5a5a5a'];
  cars.forEach((_, i) => carMesh.setColorAt(i, new THREE.Color(paints[Math.floor(r() * paints.length)])));
  const headMat = new THREE.MeshBasicMaterial({ color: '#fff6d0' });
  const tailMat = new THREE.MeshBasicMaterial({ color: '#ff2d2d' });
  const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.3, 1.6).translate(2.12, 0.95, 0), headMat, cars.length);
  const tails = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.25, 1.6).translate(-2.12, 0.95, 0), tailMat, cars.length);
  for (const m of [carMesh, heads, tails]) void ((m.frustumCulled = false), street.add(m));
  const place = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const at = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  const moveCars = (dt: number) => {
    cars.forEach((c, i) => {
      c.at += c.dir * c.speed * dt;
      if (c.at > RADIUS) c.at -= RADIUS * 2;
      if (c.at < -RADIUS) c.at += RADIUS * 2;
      if (c.alongX) at.set(c.at, 0, c.lane);
      else at.set(c.lane, 0, c.at);
      const yaw = c.alongX ? (c.dir > 0 ? 0 : Math.PI) : c.dir > 0 ? -Math.PI / 2 : Math.PI / 2;
      void (q.setFromAxisAngle(up, yaw), place.compose(at, q, one), carMesh.setMatrixAt(i, place), heads.setMatrixAt(i, place), tails.setMatrixAt(i, place));
    });
    for (const m of [carMesh, heads, tails]) m.instanceMatrix.needsUpdate = true;
  };
  moveCars(0);
  const cloud = night.clouds;
  const sky = new THREE.Group();
  for (let k = 0; k < 9; k++) {
    const a = (k / 9) * Math.PI * 2 + r();
    const dist = 220 + r() * 120;
    const c = new THREE.Group();
    for (const [dx, dy, rad] of [
      [0, 0, 9],
      [10, -2, 7],
      [-10, -2, 6.5],
      [4, 4, 6],
    ]) {
      const puff = mesh(new THREE.SphereGeometry(rad, 12, 9), cloud, dx, dy, 0);
      void ((puff.scale.y = 0.7), c.add(puff));
    }
    void (c.position.set(Math.cos(a) * dist, 40 + r() * 50, Math.sin(a) * dist), c.lookAt(0, c.position.y, 0), sky.add(c));
  }
  group.add(mergeByMaterial(sky));
  let floorsNow = 0;
  let riseNow = -1;
  return {
    group,
    setFloors(floors) {
      floors = Math.max(1, floors);
      if (floors === floorsNow) return;
      floorsNow = floors;
      const drop = roofDrop(floors);
      void ((street.position.y = -drop), building.set(floors, floors));
      const k = Math.min(1, drop / LAID_OUT);
      if (k !== riseNow) void ((riseNow = k), raise(drop));
    },
    update(t, dt, dark) {
      void (moveCars(dt), (lamps.visible = dark > 0.02), (lamps.material.opacity = dark), headMat.color.setScalar(0.75 + 0.25 * dark), (beaconMat.opacity = (Math.sin(t * Math.PI) > 0 ? 1 : 0.08) * (0.35 + 0.65 * dark)));
    },
  };
}
function mergeGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  for (const g of geos) {
    const flat = g.index ? g.toNonIndexed() : g;
    void (pos.push(...(flat.getAttribute('position').array as Float32Array)), norm.push(...(flat.getAttribute('normal').array as Float32Array)));
  }
  const out = new THREE.BufferGeometry();
  return out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)), out.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3)), out;
}
