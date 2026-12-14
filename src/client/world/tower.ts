import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BALCONY, BALCONY_DOOR, ELEVATOR, ELEVATOR_FRONT, EXIT_DOOR, FLOOR, SLAB, STOREY, WALL_HEIGHT, WALL_T, WINDOWS, type Opening, type Side } from '../../shared/layout';
import { glyphGeometry } from './glyph3d';
import type { Collider } from './office';
import { bulb, type NightParts } from './outside';
import { Steam } from './smoke';
import { ANISOTROPY, TILE_SCALE, fitScale } from './texture-quality';
import { mergeByMaterial, mesh, toon, toonUnique } from './toon';
const B = { minX: FLOOR.minX - WALL_T, maxX: FLOOR.maxX + WALL_T, minZ: FLOOR.minZ - WALL_T, maxZ: FLOOR.maxZ + WALL_T } as const;
const OFF = 0.01;
const OWN_OFF = 0.025;
const SEAM = 0.5;
export const STACK = { x: -14, z: -10.4, r: 0.72, height: 11, plinth: 2.6 } as const;
export type Tower = { group: THREE.Group; set(index: number, count: number): void };
const FACES: Record<Side, { u0: number; u1: number; at: (u: number, y: number, off?: number) => THREE.Vector3; rotY: number; dir: number }> = {
  north: { u0: B.minX - OFF, u1: B.maxX + OFF, at: (u, y, off = OFF) => new THREE.Vector3(u, y, B.minZ - off), rotY: Math.PI, dir: -1 },
  south: { u0: B.minX - OFF, u1: B.maxX + OFF, at: (u, y, off = OFF) => new THREE.Vector3(u, y, B.maxZ + off), rotY: 0, dir: 1 },
  west: { u0: B.minZ - OFF, u1: B.maxZ + OFF, at: (u, y, off = OFF) => new THREE.Vector3(B.minX - off, y, u), rotY: -Math.PI / 2, dir: 1 },
  east: { u0: B.minZ - OFF, u1: B.maxZ + OFF, at: (u, y, off = OFF) => new THREE.Vector3(B.maxX + off, y, u), rotY: Math.PI / 2, dir: -1 },
};
function onFace(g: THREE.Object3D, side: Side, u: number): THREE.Object3D {
  const f = FACES[side];
  return g.position.copy(f.at(u, 0)), (g.rotation.y = f.rotY), g;
}
let cladding: THREE.MeshToonMaterial | null = null;
function claddingMaterial(): THREE.MeshToonMaterial {
  if (cladding) return cladding;
  const W = 32;
  const H = 8;
  const c = document.createElement('canvas');
  const k = fitScale(W, H, TILE_SCALE);
  void ((c.width = Math.round(W * k)), (c.height = Math.round(H * k)));
  const g = c.getContext('2d')!;
  void (g.scale(c.width / W, c.height / H), (g.fillStyle = '#242424'), g.fillRect(0, 0, W, H), (g.fillStyle = '#1d1d1d'), g.fillRect(0, 0, 5, H), g.fillRect(W - 7, 0, 7, H), (g.fillStyle = '#4c4c4c'));
  void (g.fillRect(W / 2 - 1.5, 0, 1.5, H), (g.fillStyle = '#363636'), g.fillRect(W / 2, 0, 1.5, H), (g.fillStyle = '#0c0c0c'), g.fillRect(W / 2 + 1.5, 0, 2, H));
  const t = new THREE.CanvasTexture(c);
  void ((t.colorSpace = THREE.SRGBColorSpace), (t.wrapS = t.wrapT = THREE.RepeatWrapping), (t.anisotropy = ANISOTROPY));
  return (cladding = new THREE.MeshToonMaterial({ color: '#ffffff', map: t, gradientMap: (toon('#fff') as THREE.MeshToonMaterial).gradientMap })), (cladding.userData.outlineParameters = { visible: false }), cladding;
}
const PIXELS: Record<string, string> = {
  A: '.###.|#...#|#...#|#####|#...#|#...#|#...#',
  B: '####.|#...#|#...#|####.|#...#|#...#|####.',
  C: '.####|#....|#....|#....|#....|#....|.####',
  D: '####.|#...#|#...#|#...#|#...#|#...#|####.',
  F: '#####|#....|#....|####.|#....|#....|#....',
  G: '.####|#....|#....|#.###|#...#|#...#|.###.',
  I: '#####|..#..|..#..|..#..|..#..|..#..|#####',
  L: '#....|#....|#....|#....|#....|#....|#####',
  N: '#...#|##..#|#.#.#|#..##|#...#|#...#|#...#',
  O: '.###.|#...#|#...#|#...#|#...#|#...#|.###.',
  R: '####.|#...#|#...#|####.|#.#..|#..#.|#...#',
  T: '#####|..#..|..#..|..#..|..#..|..#..|..#..',
  U: '#...#|#...#|#...#|#...#|#...#|#...#|.###.',
  Y: '#...#|#...#|.#.#.|..#..|..#..|..#..|..#..',
  '0': '.###.|#...#|#..##|#.#.#|##..#|#...#|.###.',
  '1': '..#..|.##..|..#..|..#..|..#..|..#..|.###.',
  ' ': '.....|.....|.....|.....|.....|.....|.....',
};
const pixelWidth = (text: string, p: number): number => (text.length * 6 - 1) * p;
function pixelText(text: string, p: number, depth: number): THREE.BufferGeometry {
  const cubes: THREE.BufferGeometry[] = [];
  const s = p * 0.86;
  [...text.toUpperCase()].forEach((ch, n) => {
    const rows = (PIXELS[ch] ?? PIXELS[' ']).split('|');
    rows.forEach((row, r) => {
      for (let c = 0; c < 5; c++) {
        if (row[c] !== '#') continue;
        cubes.push(new THREE.BoxGeometry(s, s, depth).translate((n * 6 + c + 0.5) * p, (6 - r + 0.5) * p, 0));
      }
    });
  });
  const geo = cubes.length ? mergeGeometries(cubes)! : new THREE.BufferGeometry();
  for (const c of cubes) c.dispose();
  return geo;
}
export function buildStack(night: NightParts, ringMat?: THREE.MeshToonMaterial): { parts: THREE.Group; mouth: THREE.Vector3 } {
  const parts = new THREE.Group();
  const steel = toon('#2a2a2a');
  const black = toon('#121212');
  const light = toon('#8c8c8c');
  const { x, z, r, height: H, plinth: P } = STACK;
  void (parts.add(mesh(new THREE.BoxGeometry(P, 0.9, P), steel, x, 0.45, z)), parts.add(mesh(new THREE.BoxGeometry(P + 0.12, 0.08, P + 0.12), light, x, 0.94, z)));
  parts.add(mesh(new THREE.CylinderGeometry(r * 0.82, r, H - 0.9, 20), black, x, 0.9 + (H - 0.9) / 2, z));
  for (const y of [3.2, 6.4, 9.2]) parts.add(mesh(new THREE.CylinderGeometry(r * (1 - (y / H) * 0.18) + 0.05, r * (1 - (y / H) * 0.18) + 0.05, 0.16, 20), steel, x, y, z));
  const lipR = r * 0.82 + 0.08;
  parts.add(mesh(new THREE.CylinderGeometry(lipR, lipR, 0.4, 20), steel, x, H - 0.1, z));
  const ring = ringMat ?? bulb(night, '#ee6018', 0.6);
  void ((ring.userData.outlineParameters = { visible: false }), parts.add(mesh(new THREE.CylinderGeometry(lipR + 0.01, lipR + 0.01, 0.06, 20), ring, x, H - 0.36, z)));
  const lz = z + r + 0.12;
  for (const sx of [-0.22, 0.22]) parts.add(mesh(new THREE.BoxGeometry(0.04, H - 1.6, 0.04), light, x + sx, 1 + (H - 1.6) / 2, lz));
  for (let y = 1.3; y < H - 0.6; y += 0.4) parts.add(mesh(new THREE.BoxGeometry(0.44, 0.03, 0.03), light, x, y, lz));
  return { parts, mouth: new THREE.Vector3(x, H + 0.15, z) };
}
export function stackBeacon(mouth: THREE.Vector3): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({ color: '#ee6018' });
  void ((mat.toneMapped = false), (mat.userData.outlineParameters = { visible: false }), (mat.userData.ownedMaterial = true));
  const on = new THREE.Color('#ef6f2e');
  const off = new THREE.Color('#3a1a08');
  const m = mesh(new THREE.BoxGeometry(0.36, 0.26, 0.36), mat, mouth.x + STACK.r * 0.82 + 0.05, mouth.y + 0.12, mouth.z);
  return (
    (m.onBeforeRender = () => {
      const t = (performance.now() / 1000) % 1.5;
      mat.color.copy(t < 0.28 ? on : off);
    }),
    m
  );
}
export function buildTower(colliders: Collider[], night: NightParts): Tower {
  const group = new THREE.Group();
  const panel = claddingMaterial();
  const band = toon('#222222');
  const frame = toon('#0c0c0c');
  const sill = toon('#2a2a2a');
  const ink = toon('#0c0c0c');
  const railTop = toon('#3a3a3a');
  const deck = toon('#1c1c1c');
  const parapet = toon('#0e0e0e');
  const behind = toon('#050505');
  const strip = bulb(night, '#efe8dc', 0.25);
  strip.userData.outlineParameters = { visible: false };
  const crownStrip = bulb(night, '#ee6018', 0.4);
  crownStrip.userData.outlineParameters = { visible: false };
  const dark = toon('#1b1e23');
  const lit = ['#f3dcb2', '#efe5d3', '#e9d2a8'].map((glow) => {
    const m = toonUnique('#2a2a2a');
    return m.emissive.set(glow), (m.emissiveIntensity = 0), night.windows.push(m), m;
  });
  const glint = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.1, depthWrite: false });
  const railGlass = new THREE.MeshBasicMaterial({ color: '#c9d2da', transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
  const letters = bulb(night, '#eeeeee', 0.75);
  letters.userData.outlineParameters = { visible: false };
  const orange = bulb(night, '#ee6018', 0.75);
  orange.userData.outlineParameters = { visible: false };
  const raceway = toon('#0a0a0a');
  const glyph = glyphGeometry(1, 1, 5);
  let built: THREE.Object3D[] = [];
  let steam: Steam[] = [];
  let mine: Collider[] = [];
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647), seed / 2147483647);
  let clad: THREE.BufferGeometry[] = [];
  const facade = (parts: THREE.Group, side: Side, y0: number, holes: Opening[], off: number) => {
    const f = FACES[side];
    const quad = (u0: number, u1: number, y1: number, y2: number, mat: THREE.Material | null) => {
      if (u1 - u0 < 0.001 || y2 - y1 < 0.001) return;
      const geo = new THREE.PlaneGeometry(u1 - u0, y2 - y1);
      const mid = (u0 + u1) / 2;
      if (!mat) {
        const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
        const p = geo.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, (mid + f.dir * p.getX(i)) / SEAM, (p.getY(i) + (y1 + y2) / 2) / SEAM);
      }
      const m = new THREE.Mesh(geo, mat ?? panel);
      void (m.position.copy(f.at(mid, (y1 + y2) / 2, off)), (m.rotation.y = f.rotY));
      if (mat) parts.add(m);
      else void (m.updateMatrix(), geo.applyMatrix4(m.matrix), clad.push(geo));
    };
    quad(f.u0, f.u1, y0 - SLAB, y0, band);
    let u = f.u0;
    for (const o of [...holes].sort((a, b) => a.u - b.u)) {
      const h0 = o.u - o.width / 2;
      const h1 = o.u + o.width / 2;
      void (quad(u, h0, y0, y0 + WALL_HEIGHT, null), quad(h0, h1, y0, y0 + o.y0, null), quad(h0, h1, y0 + o.y1, y0 + WALL_HEIGHT, null), (u = h1));
    }
    quad(u, f.u1, y0, y0 + WALL_HEIGHT, null);
  };
  const slabLine = (parts: THREE.Group, y: number, mat: THREE.Material, h = 0.035) => {
    const t = 0.03;
    parts.add(mesh(new THREE.BoxGeometry(B.maxX - B.minX + 2 * t, h, t), mat, 0, y, B.maxZ + OWN_OFF + t / 2));
    parts.add(mesh(new THREE.BoxGeometry(B.maxX - B.minX + 2 * t, h, t), mat, 0, y, B.minZ - OWN_OFF - t / 2));
    parts.add(mesh(new THREE.BoxGeometry(t, h, B.maxZ - B.minZ), mat, B.maxX + OWN_OFF + t / 2, y, (B.minZ + B.maxZ) / 2));
    parts.add(mesh(new THREE.BoxGeometry(t, h, B.maxZ - B.minZ), mat, B.minX - OWN_OFF - t / 2, y, (B.minZ + B.maxZ) / 2));
  };
  const glazing = (parts: THREE.Group, o: Opening, y0: number, door: boolean) => {
    const g = new THREE.Group();
    const w = o.width;
    const h = o.y1 - o.y0;
    const F = 0.06;
    const glass = random() < 0.62 ? lit[Math.floor(random() * lit.length)] : dark;
    const mid = y0 + (o.y0 + o.y1) / 2;
    g.add(mesh(new THREE.PlaneGeometry(w - 2 * F, h - 2 * F), glass, 0, mid, -0.06));
    const s = mesh(new THREE.PlaneGeometry(0.12, h * 0.5), glint, -w * 0.2, mid + h * 0.05, -0.05);
    void ((s.rotation.z = -0.5), g.add(s), g.add(mesh(new THREE.BoxGeometry(w, F, 0.12), frame, 0, y0 + o.y1 - F / 2, -0.04)), g.add(mesh(new THREE.BoxGeometry(w, F, 0.12), frame, 0, y0 + o.y0 + F / 2, -0.04)));
    for (const sx of [-1, 1]) g.add(mesh(new THREE.BoxGeometry(F, h, 0.12), frame, sx * (w / 2 - F / 2), mid, -0.04));
    g.add(mesh(new THREE.BoxGeometry(F * 0.6, h - 2 * F, 0.06), frame, 0, mid, -0.05));
    if (!door) {
      void (g.add(mesh(new THREE.BoxGeometry(F * 0.6, 0.04, 0.06), frame, 0, mid, -0.05)), g.add(mesh(new THREE.BoxGeometry(w - 2 * F, 0.035, 0.06), frame, 0, y0 + o.y0 + h * 0.72, -0.05)));
      g.add(mesh(new THREE.BoxGeometry(w + 0.12, 0.05, 0.14), sill, 0, y0 + o.y0 - 0.025, 0.05));
    }
    parts.add(onFace(g, o.wall, o.u));
  };
  const balcony = (parts: THREE.Group, y0: number) => {
    const { minX, maxX, minZ, maxZ } = BALCONY;
    const w = maxX - minX;
    const d = maxZ - minZ;
    parts.add(mesh(new THREE.BoxGeometry(w, SLAB - 0.01, d), deck, (minX + maxX) / 2, y0 - SLAB / 2 - 0.005, (minZ + maxZ) / 2));
    parts.add(mesh(new THREE.BoxGeometry(w + 0.02, 0.03, 0.03), strip, (minX + maxX) / 2, y0 - SLAB / 2, maxZ + 0.01));
    const railH = 1.05;
    const inset = 0.06;
    const sides: [number, number, number, number][] = [
      [minX + inset, maxZ - inset, maxX - inset, maxZ - inset],
      [minX + inset, minZ, minX + inset, maxZ - inset],
      [maxX - inset, minZ, maxX - inset, maxZ - inset],
    ];
    for (const [x0, z0, x1, z1] of sides) {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const alongX = z0 === z1;
      const n = Math.ceil(len / 1.6);
      for (let i = 0; i <= n; i++) parts.add(mesh(new THREE.BoxGeometry(0.05, railH, 0.05), ink, x0 + ((x1 - x0) * i) / n, y0 + railH / 2, z0 + ((z1 - z0) * i) / n));
      parts.add(mesh(alongX ? new THREE.BoxGeometry(len + 0.1, 0.05, 0.08) : new THREE.BoxGeometry(0.08, 0.05, len + 0.1), railTop, (x0 + x1) / 2, y0 + railH + 0.02, (z0 + z1) / 2));
      const pane = mesh(new THREE.PlaneGeometry(len - 0.1, railH - 0.2), railGlass, (x0 + x1) / 2, y0 + (railH - 0.2) / 2 + 0.08, (z0 + z1) / 2);
      void ((pane.rotation.y = alongX ? 0 : Math.PI / 2), parts.add(pane));
    }
  };
  const crown = (parts: THREE.Group, top: number) => {
    const H = 0.5;
    const out = 0.12;
    for (const side of Object.keys(FACES) as Side[]) {
      const f = FACES[side];
      const g = new THREE.Group();
      const len = f.u1 - f.u0 + 2 * out;
      void (g.add(mesh(new THREE.BoxGeometry(len, H, WALL_T + out), parapet, 0, top + H / 2, out / 2 - WALL_T / 2 - OFF)), parts.add(onFace(g, side, (f.u0 + f.u1) / 2)));
    }
    slabLine(parts, top + 0.02, crownStrip, 0.03);
  };
  const sign = (parts: THREE.Group, y0: number) => {
    const p = 0.3;
    const word = 'FACTORY';
    const tall = 7 * p;
    const mark = tall * 1.18;
    const gap = p * 3;
    const width = mark + gap + pixelWidth(word, p);
    const x0 = -6.6 - width / 2;
    const yb = y0 + 3.95;
    const z = B.maxZ + OWN_OFF;
    parts.add(mesh(new THREE.BoxGeometry(width + 0.8, 0.14, 0.12), raceway, x0 + width / 2, yb - 0.25, z + 0.06));
    const g = pixelText(word, p, 0.1);
    void (g.translate(x0 + mark + gap, yb, z + 0.17), parts.add(new THREE.Mesh(g, letters)));
    const pin = glyph.clone();
    void (pin.scale(mark, mark, 0.14), pin.translate(x0 + mark / 2, yb + tall / 2, z + 0.16), parts.add(new THREE.Mesh(pin, orange)));
  };
  const canopy = (parts: THREE.Group, y0: number) => {
    const g = new THREE.Group();
    const D = 1.9;
    const W = 3.4;
    const y = y0 + EXIT_DOOR.y1 + 0.65;
    const T = 0.3;
    void (g.add(mesh(new THREE.BoxGeometry(W, T, D), raceway, 0, y + T / 2, OWN_OFF + D / 2)), g.add(mesh(new THREE.BoxGeometry(W - 0.3, 0.02, 0.05), letters, 0, y - 0.005, OWN_OFF + D - 0.15)));
    for (const sx of [-1, 1]) {
      const rod = mesh(new THREE.BoxGeometry(0.03, 0.03, Math.hypot(D - 0.1, 1.1)), sill, sx * (W / 2 - 0.15), y + T + 0.55, OWN_OFF + (D - 0.1) / 2);
      void ((rod.rotation.x = Math.atan2(1.1, D - 0.1)), g.add(rod));
    }
    const p = 0.03;
    const text = 'BUILDING 01';
    const tw = pixelWidth(text, p) + 0.34;
    const left = -tw / 2;
    const pin = glyph.clone();
    void (pin.scale(0.24, 0.24, 0.03), pin.translate(left + 0.12, y + T / 2, OWN_OFF + D + 0.02), g.add(new THREE.Mesh(pin, orange)));
    const word = pixelText('BUILDING', p, 0.02);
    void (word.translate(left + 0.34, y + T / 2 - 3.5 * p, OWN_OFF + D + 0.012), g.add(new THREE.Mesh(word, letters)));
    const num = pixelText('01', p, 0.02);
    void (num.translate(left + 0.34 + pixelWidth('BUILDING ', p) + p, y + T / 2 - 3.5 * p, OWN_OFF + D + 0.012), g.add(new THREE.Mesh(num, orange)), parts.add(onFace(g, 'west', EXIT_DOOR.u)));
  };
  const curb = toon('#161616');
  const steel = toon('#3a3a3a');
  const steelDark = toon('#2a2a2a');
  const beacon = bulb(night, '#ee6018', 0.6);
  const black = toon('#0a0a0a');
  const roofTop = (parts: THREE.Group, y: number) => {
    const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y0: number, z: number) => parts.add(mesh(new THREE.BoxGeometry(w, h, d), mat, x, y0 + h / 2, z));
    const edges: [number, number, number, number][] = [
      [B.minX, B.maxX, B.minZ, FLOOR.minZ],
      [B.minX, B.maxX, FLOOR.maxZ, B.maxZ],
      [B.minX, FLOOR.minX, B.minZ, B.maxZ],
      [FLOOR.maxX, B.maxX, B.minZ, B.maxZ],
    ];
    for (const [x0, x1, z0, z1] of edges) {
      const ex = (x0 + x1) / 2;
      const ez = (z0 + z1) / 2;
      const alongX = x1 - x0 > z1 - z0;
      const len = alongX ? x1 - x0 : z1 - z0;
      box(x1 - x0, 0.45, z1 - z0, curb, ex, y, ez);
      const pane = mesh(new THREE.PlaneGeometry(len, 0.72), railGlass, ex, y + 0.81, ez);
      if (!alongX) pane.rotation.y = Math.PI / 2;
      void (parts.add(pane), box(alongX ? len : 0.07, 0.07, alongX ? 0.07 : len, steel, ex, y + 1.155, ez));
      for (let a = 0; a <= len + 0.01; a += 2.4) box(0.06, 0.75, 0.06, steel, alongX ? x0 + a : ex, y + 0.425, alongX ? ez : z0 + a);
    }
    const hz = (B.minZ + ELEVATOR_FRONT) / 2;
    void (box(ELEVATOR.width, WALL_HEIGHT, ELEVATOR_FRONT - B.minZ, steelDark, ELEVATOR.x, y, hz), box(ELEVATOR.width + 0.3, 0.3, ELEVATOR_FRONT - B.minZ + 0.2, black, ELEVATOR.x, y + WALL_HEIGHT, hz + 0.05));
    parts.add(mesh(new THREE.BoxGeometry(0.2, 0.16, 0.2), beacon, ELEVATOR.x, y + WALL_HEIGHT + 0.38, hz));
    const stack = buildStack(night, beacon);
    void ((stack.parts.position.y = y), parts.add(stack.parts));
    const mouth = stack.mouth.clone();
    return (mouth.y += y), mouth;
  };
  let lastIndex = -1;
  let lastCount = -1;
  const set = (index: number, count: number) => {
    if (index === lastIndex && count === lastCount) return;
    void ((lastIndex = index), (lastCount = count));
    for (const o of built) {
      o.removeFromParent();
      o.traverse((m) => {
        const meshObj = m as THREE.Mesh;
        if (!meshObj.isMesh) return;
        meshObj.geometry.dispose();
        const mat = meshObj.material;
        if (!Array.isArray(mat) && mat?.userData?.ownedMaterial) mat.dispose();
      });
    }
    for (const s of steam) s.dispose();
    void ((built = []), (steam = []), (clad = []));
    for (const c of mine) {
      const i = colliders.indexOf(c);
      if (i >= 0) colliders.splice(i, 1);
    }
    void ((mine = []), (seed = 20260927));
    const parts = new THREE.Group();
    for (let k = 0; k < count; k++) {
      const r = k - index;
      const y0 = r * STOREY;
      const own = r === 0;
      for (const side of Object.keys(FACES) as Side[]) {
        const holes: Opening[] = WINDOWS.filter((o) => o.wall === side);
        if (side === 'south') holes.push(BALCONY_DOOR);
        if (side === 'west' && k === 0) holes.push(EXIT_DOOR);
        facade(parts, side, y0, holes, own ? OWN_OFF : OFF);
      }
      slabLine(parts, y0 - SLAB / 2, strip);
      if (k === count - 1) sign(parts, y0);
      if (k === 0) canopy(parts, y0);
      if (own) continue;
      for (const o of WINDOWS) glazing(parts, o, y0, false);
      void (glazing(parts, BALCONY_DOOR, y0, true), balcony(parts, y0));
      if (k === 0) {
        const back = mesh(new THREE.PlaneGeometry(EXIT_DOOR.width, EXIT_DOOR.y1), behind, FLOOR.minX - 0.02, y0 + EXIT_DOOR.y1 / 2, EXIT_DOOR.u);
        void ((back.rotation.y = -Math.PI / 2), parts.add(back));
      }
    }
    const moving = new THREE.Group();
    if (index < count) {
      const top = (count - 1 - index) * STOREY + WALL_HEIGHT;
      crown(parts, top);
      const mouth = roofTop(parts, top + SLAB);
      const s = new Steam(mouth);
      void (steam.push(s), moving.add(s.group, stackBeacon(mouth)));
    }
    const merged = mergeByMaterial(parts);
    if (clad.length) {
      merged.add(new THREE.Mesh(mergeGeometries(clad)!, panel));
      for (const c of clad) c.dispose();
      clad = [];
    }
    void (group.add(merged, moving), built.push(merged, moving));
    if (index > 0 && index < count) {
      const bottom = -index * STOREY - SLAB;
      const T = WALL_T;
      mine.push(
        { minX: B.minX, maxX: B.maxX, minZ: B.minZ, maxZ: B.minZ + T, bottom, top: -SLAB },
        { minX: B.minX, maxX: B.maxX, minZ: B.maxZ - T, maxZ: B.maxZ, bottom, top: -SLAB },
        { minX: B.minX, maxX: B.minX + T, minZ: B.minZ, maxZ: B.maxZ, bottom, top: -SLAB },
        { minX: B.maxX - T, maxX: B.maxX, minZ: B.minZ, maxZ: B.maxZ, bottom, top: -SLAB },
        { ...B, bottom, top: bottom + SLAB },
      );
      colliders.push(...mine);
    }
  };
  return { group, set };
}
