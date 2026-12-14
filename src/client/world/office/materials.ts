import * as THREE from 'three';
import { BOARDS, FLOOR, SEATING_BY_ID, WALL_T, type Opening, type Side } from '../../../shared/layout';
import { FLOOR_PALETTES, type FloorPalette } from '../../../shared/floors';
import { bulb, type NightParts } from '../outside';
import { ANISOTROPY, TILE_SCALE } from '../texture-quality';
import { beveledBox, mergeByMaterial, mesh, toon, toonUnique } from '../toon';
import { screenMaterial } from '../screen';
import type { Interactable } from './types';
export const PALETTE = {
  floor: FLOOR_PALETTES[0].floor,
  floorAlt: FLOOR_PALETTES[0].floorAlt,
  wall: FLOOR_PALETTES[0].wall,
  wallTrim: FLOOR_PALETTES[0].trim,
  desk: '#969696',
  deskLeg: '#a6a6a6',
  wood: '#808080',
  cork: '#595959',
  chairs: ['#808080', '#878787', '#787878', '#8a8a8a', '#7b7b7b', '#848484'],
  rugs: ['#565656', '#565656', '#565656', '#565656'],
  ink: '#484848',
  steel: '#a6a6a6',
  brushed: '#eaeaea',
  accent: '#ee6018',
  exterior: '#1c1c1c',
};
export const GLASS = new THREE.MeshBasicMaterial({ color: '#dde6ea', transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
const SHINE = new THREE.MeshBasicMaterial({ color: '#eeeeee', transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
export function glassPane(w: number, h: number): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(new THREE.PlaneGeometry(w, h), GLASS, 0, 0, 0));
  for (const [gx, gw] of [
    [-w * 0.2, 0.18],
    [-w * 0.2 + 0.32, 0.08],
  ]) {
    const glint = mesh(new THREE.PlaneGeometry(gw, h * 0.55), SHINE, gx, h * 0.07, 0.01);
    void ((glint.rotation.z = -0.5), g.add(glint));
  }
  return g;
}
export function onWall(side: Side, u: number): { x: number; z: number; rotY: number } {
  switch (side) {
    case 'north':
      return { x: u, z: FLOOR.minZ - WALL_T / 2, rotY: Math.PI };
    case 'south':
      return { x: u, z: FLOOR.maxZ + WALL_T / 2, rotY: 0 };
    case 'west':
      return { x: FLOOR.minX - WALL_T / 2, z: u, rotY: -Math.PI / 2 };
    case 'east':
      return { x: FLOOR.maxX + WALL_T / 2, z: u, rotY: Math.PI / 2 };
  }
}
export function mount(g: THREE.Group, o: Opening): THREE.Group {
  const at = onWall(o.wall, o.u);
  return g.position.set(at.x, 0, at.z), (g.rotation.y = at.rotY), g;
}
const SLAB_TILE = 4;
function paintSlab(c: HTMLCanvasElement, p: FloorPalette) {
  const g = c.getContext('2d')!;
  g.setTransform(c.width / 512, 0, 0, c.height / 512, 0, 0);
  const m = 512 / SLAB_TILE;
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) void ((g.fillStyle = (i + j) % 2 ? p.floorAlt : p.floor), g.fillRect(i * 256, j * 256, 256, 256));
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647), seed / 2147483647);
  for (let i = 0; i < 70; i++) {
    g.fillStyle = rand() < 0.5 ? 'rgba(255,255,255,0.012)' : 'rgba(0,0,0,0.05)';
    const x = rand() * 512;
    const y = rand() * 512;
    const r = 18 + rand() * 46;
    const turn = rand() * Math.PI;
    for (const dx of [0, -512]) for (const dy of [0, -512]) void (g.beginPath(), g.ellipse(x + dx, y + dy, r, r * 0.7, turn, 0, Math.PI * 2), g.fill());
  }
  g.fillStyle = p.seam;
  for (let k = 0; k < SLAB_TILE; k++) {
    const w = k % 2 ? 1.5 : 3;
    void (g.fillRect(k * m, 0, w, 512), g.fillRect(0, k * m, 512, w));
  }
  for (let i = 0; i < SLAB_TILE; i++)
    for (let j = 0; j < SLAB_TILE; j++) {
      const x = i * m + 0.75;
      const y = j * m + 0.75;
      void (g.fillRect(x - 9, y - 1.5, 18, 3), g.fillRect(x - 1.5, y - 9, 3, 18));
    }
}
const slabCanvasCache = new Map<string, HTMLCanvasElement>();
export function getSlabCanvas(p: FloorPalette): HTMLCanvasElement {
  const key = `${p.floor}|${p.floorAlt}|${p.seam}`;
  let c = slabCanvasCache.get(key);
  if (!c) void ((c = document.createElement('canvas')), (c.width = 512 * TILE_SCALE), (c.height = 512 * TILE_SCALE), paintSlab(c, p), slabCanvasCache.set(key, c));
  return c;
}
export function floorTexture(width = FLOOR.maxX - FLOOR.minX, depth = FLOOR.maxZ - FLOOR.minZ): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(getSlabCanvas(FLOOR_PALETTES[0]));
  return (t.wrapS = t.wrapT = THREE.RepeatWrapping), t.repeat.set(width / SLAB_TILE, depth / SLAB_TILE), (t.colorSpace = THREE.SRGBColorSpace), (t.anisotropy = ANISOTROPY), t;
}
export const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
export function ledBar(length: number, drop: number, lit: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const housing = new THREE.Group();
  if (length === 3.6) housing.name = 'led-bar-housing';
  void (housing.add(mesh(box(length, 0.07, 0.16), toon(PALETTE.ink), 0, 0.035, 0)), g.add(housing), g.add(mesh(box(length - 0.04, 0.02, 0.11), lit, 0, -0.005, 0)));
  for (const sx of [-1, 1]) g.add(mesh(new THREE.CylinderGeometry(0.006, 0.006, drop, 3), toon(PALETTE.steel), sx * (length / 2 - 0.3), 0.07 + drop / 2, 0));
  return g.add(mesh(box(0.03, 0.02, 0.02), toon(PALETTE.accent, { emissive: PALETTE.accent }), length / 2 - 0.08, 0.045, 0.085)), g;
}
export function overheadLit(night: NightParts): THREE.MeshToonMaterial {
  const mat = bulb(night, '#fff3e0', 1, true);
  return mat.emissive.set('#ffe3b8'), mat;
}
export function highBay(drop: number): THREE.Group {
  const g = new THREE.Group();
  const steel = toon(PALETTE.steel);
  g.add(mesh(new THREE.CylinderGeometry(0.02, 0.02, drop, 4), steel, 0, drop / 2 + 0.3, 0));
  const housing = new THREE.Group();
  void ((housing.name = 'high-bay-lamp'), housing.add(mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.14, 8), toon(PALETTE.ink), 0, 0.26, 0)));
  const shade = toonUnique('#727272');
  return (shade.side = THREE.DoubleSide), housing.add(mesh(new THREE.CylinderGeometry(0.16, 0.4, 0.22, 10, 1, true), shade, 0, 0.1, 0)), g.add(housing), g;
}
export function seatable(obj: THREE.Object3D, seatId: string, radius: number, interactables: Interactable[]) {
  const seat = SEATING_BY_ID.get(seatId)!;
  const it: Interactable = { kind: 'seat', seatId, x: seat.x, y: seat.y, z: seat.z, radius };
  void (interactables.push(it), (obj.userData.interact = it));
}
export function chair(color: string): THREE.Group {
  const g = new THREE.Group();
  const mat = toon(color);
  g.add(mesh(beveledBox(0.6, 0.1, 0.56, 0.025), mat, 0, 0.5, 0));
  const back = mesh(beveledBox(0.58, 0.09, 0.6, 0.025), mat, 0, 0.86, 0.27);
  void ((back.rotation.x = Math.PI / 2 - 0.12), back.add(mesh(box(0.44, 0.012, 0.018), toon(PALETTE.accent), 0, 0.048, -0.24)), g.add(back));
  const steel = toon(PALETTE.deskLeg, { finish: 'metal' });
  void (g.add(mesh(box(0.42, 0.03, 0.04), steel, 0, 0.6, 0.27)), g.add(mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.42, 6), steel, 0, 0.26, 0)));
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const leg = mesh(box(0.045, 0.035, 0.32), steel, Math.sin(a) * 0.15, 0.05, Math.cos(a) * 0.15);
    void ((leg.rotation.y = a), g.add(leg));
  }
  return mergeByMaterial(g);
}
export function wallBoard(width: number, height: number, frameColor: string): { group: THREE.Group; face: THREE.Mesh } {
  const group = new THREE.Group();
  const frame = mesh(beveledBox(width + 0.3, 0.12, height + 0.3, 0.025), toon(frameColor, { finish: 'paint' }), 0, 0, 0);
  frame.rotation.x = Math.PI / 2;
  const mountGroup = new THREE.Group();
  if (width === BOARDS.issues.width && height === BOARDS.issues.height) mountGroup.name = 'board-frame-mount';
  void (mountGroup.add(frame), group.add(mountGroup));
  const faceMat = screenMaterial();
  const face = new THREE.Mesh(new THREE.PlaneGeometry(width, height), faceMat);
  return (face.position.z = 0.07), group.add(face), { group, face };
}
