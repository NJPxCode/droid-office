import * as THREE from 'three';
import { ELEVATOR, EXIT_DOOR, EXIT_STAIRS, FLOOR, STREET_Y, WALL_HEIGHT, WALL_T, type Opening, type Side } from '../../../shared/layout';
import { bulb, type NightParts } from '../outside';
import { beveledBox, mergeByMaterial, mesh, textPlane, toon, toonUnique } from '../toon';
import { box, GLASS, highBay, ledBar, mount, onWall, PALETTE } from './materials';
import type { Collider, Door, Looks } from './types';
import { carpet, oak, projectPanels, satin } from './finishes';
import { CELLS, STRIP } from './cells';
export function windowIn(o: Opening): THREE.Group {
  const g = new THREE.Group();
  const frame = toon('#193742', { finish: 'satin' });
  const sill = toon('#acb9bf', { finish: 'metal' });
  const w = o.width;
  const h = o.y1 - o.y0;
  const F = 0.09;
  const D = WALL_T + 0.04;
  const midY = (o.y0 + o.y1) / 2;
  void (g.add(mesh(beveledBox(w, F, D), frame, 0, o.y1 - F / 2, 0)), g.add(mesh(beveledBox(w, F, D), frame, 0, o.y0 + F / 2, 0)));
  for (const sx of [-1, 1]) g.add(mesh(beveledBox(F, h, D), frame, sx * (w / 2 - F / 2), midY, 0));
  void (g.add(mesh(beveledBox(w + 0.2, 0.05, 0.2), sill, 0, o.y0 - 0.025, -(WALL_T / 2 + 0.08))), g.add(mesh(beveledBox(w + 0.2, 0.05, 0.16), sill, 0, o.y0 - 0.025, WALL_T / 2 + 0.06)));
  const at = onWall(o.wall, o.u);
  return g.position.set(at.x, 0, at.z), (g.rotation.y = at.rotY), g;
}
export function doorFrame(o: Opening): THREE.Group {
  const g = new THREE.Group();
  const frame = toon('#26323d', { finish: 'metal' });
  const F = 0.08;
  const D = WALL_T + 0.04;
  g.add(mesh(box(o.width, F, D), frame, 0, o.y1 - F / 2, 0));
  for (const sx of [-1, 1]) g.add(mesh(box(F, o.y1, D), frame, sx * (o.width / 2 - F / 2), o.y1 / 2, 0));
  return g.add(mesh(box(o.width, 0.03, D), toon(PALETTE.steel), 0, 0.015, 0)), g;
}
export function exitDoor(night: NightParts): { group: THREE.Group; door: Door } {
  const o = EXIT_DOOR;
  const g = doorFrame(o);
  const F = 0.08;
  const leafW = o.width - 2 * F - 0.02;
  const leafH = o.y1 - F - 0.02;
  const shape = new THREE.Shape();
  void (shape.moveTo(0, 0), shape.lineTo(leafW, 0), shape.lineTo(leafW, leafH), shape.lineTo(0, leafH), shape.closePath());
  const port = { x: leafW / 2, y: leafH - 0.55, r: 0.2 };
  const hole = new THREE.Path();
  void (hole.absarc(port.x, port.y, port.r, 0, Math.PI * 2, true), shape.holes.push(hole));
  const leafGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.06, bevelEnabled: false, curveSegments: 16 });
  leafGeo.translate(0, 0, -0.03);
  const leaf = new THREE.Group();
  const hardware = new THREE.Group();
  void ((hardware.name = 'exit-door-hardware'), leaf.add(hardware), hardware.add(mesh(leafGeo, toon('#3a3a3a'), 0, 0.01, 0)), leaf.add(mesh(new THREE.CircleGeometry(port.r, 20), GLASS, port.x, port.y + 0.01, 0)));
  hardware.add(mesh(new THREE.TorusGeometry(port.r, 0.035, 6, 20), toon(PALETTE.brushed), port.x, port.y + 0.01, 0));
  void (hardware.add(mesh(box(leafW * 0.7, 0.05, 0.05), toon(PALETTE.brushed), leafW * 0.5, 1.0, -0.07)), leaf.add(mesh(box(leafW * 0.7 - 0.06, 0.012, 0.01), toon(PALETTE.accent), leafW * 0.5, 1.0, -0.1)));
  hardware.add(mesh(box(0.05, 0.3, 0.05), toon(PALETTE.brushed), leafW - 0.15, 1.0, 0.07));
  const hinge = new THREE.Group();
  void (hinge.position.set(-o.width / 2 + F + 0.01, 0, WALL_T / 2 - 0.05), hinge.add(leaf), g.add(hinge));
  const exit = textPlane('EXIT', { bg: '#1f8f5c', color: '#eeeeee', size: 64, border: '#3ccf91' });
  void (exit.scale.multiplyScalar(0.7), exit.position.set(0, o.y1 + 0.35, -(WALL_T / 2 + 0.03)), (exit.rotation.y = Math.PI), g.add(exit));
  void (g.add(mesh(box(0.32, 0.1, 0.18), toon(PALETTE.ink), 0, o.y1 + 0.42, WALL_T / 2 + 0.09)), g.add(mesh(box(0.26, 0.03, 0.12), toon('#fff3e0', { emissive: '#ffe3b8' }), 0, o.y1 + 0.36, WALL_T / 2 + 0.1)));
  const at = onWall(o.wall, o.u);
  const lampAt = new THREE.Vector3(at.x - WALL_T / 2 - 0.14, o.y1 + 0.33, at.z);
  void (night.halos.push({ at: lampAt, size: 0.9, color: '#fff1dc', ground: true }), night.lamps.push({ x: lampAt.x - 0.6, y: lampAt.y, z: lampAt.z, reach: 5, color: '#fff1dc', power: 2.2, ground: true }));
  const door: Door = { x: at.x, y: 0, z: at.z, open: 0, show: (k) => (hinge.rotation.y = -1.8 * k * k * (3 - 2 * k)) };
  return { group: mount(g, o), door };
}
export function buildExitStairs(colliders: Collider[]): THREE.Group {
  const group = new THREE.Group();
  const { minX, maxX, landingZ0, landingZ1, steps, run } = EXIT_STAIRS;
  const width = maxX - minX;
  const rise = -STREET_Y / steps;
  const treads = steps - 1;
  const L = landingZ1 - landingZ0;
  const profile = new THREE.Shape();
  void (profile.moveTo(0, STREET_Y), profile.lineTo(0, 0), profile.lineTo(L, 0));
  for (let i = 1; i <= treads; i++) void (profile.lineTo(L + (i - 1) * run, -i * rise), profile.lineTo(L + i * run, -i * rise));
  void (profile.lineTo(L + treads * run, STREET_Y), profile.closePath());
  const block = mesh(new THREE.ExtrudeGeometry(profile, { depth: width, bevelEnabled: false }), toon('#a9a9a9'), maxX, 0, landingZ0);
  void ((block.rotation.y = -Math.PI / 2), group.add(block));
  const tread = toon('#b2b2b2');
  const cx = (minX + maxX) / 2;
  void (group.add(mesh(box(width, 0.04, L), tread, cx, -0.015, landingZ0 + L / 2)), colliders.push({ minX, maxX, minZ: landingZ0, maxZ: landingZ1, bottom: STREET_Y, top: 0 }));
  for (let i = 1; i <= treads; i++) {
    const z0 = landingZ1 + (i - 1) * run;
    void (group.add(mesh(box(width, 0.04, run + 0.02), tread, cx, -i * rise - 0.015, z0 + run / 2)), colliders.push({ minX, maxX, minZ: z0, maxZ: z0 + run, bottom: STREET_Y, top: -i * rise }));
  }
  const ink = toon(PALETTE.deskLeg);
  const railX = minX + 0.06;
  const railH = 1.0;
  const post = (x: number, y: number, z: number) => group.add(mesh(new THREE.CylinderGeometry(0.03, 0.03, railH, 6), ink, x, y + railH / 2, z));
  const rail = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
    const len = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
    const r = mesh(new THREE.CylinderGeometry(0.035, 0.035, len, 6), ink, (x0 + x1) / 2, (y0 + y1) / 2 + railH, (z0 + z1) / 2);
    void (r.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(x1 - x0, y1 - y0, z1 - z0).normalize()), group.add(r));
  };
  const nz = landingZ0 + 0.06;
  void (post(maxX - 0.05, 0, nz), post(railX, 0, nz), post(railX, 0, landingZ1), rail(maxX - 0.05, 0, nz, railX, 0, nz), rail(railX, 0, nz, railX, 0, landingZ1));
  const bottomZ = landingZ1 + (treads - 0.5) * run;
  for (let i = 2; i <= treads; i += 3) post(railX, -i * rise, landingZ1 + (i - 0.5) * run);
  void (post(railX, -treads * rise, bottomZ), rail(railX, 0, landingZ1, railX, -treads * rise, bottomZ));
  colliders.push({ minX: minX - 0.05, maxX: minX + 0.1, minZ: landingZ0, maxZ: bottomZ, bottom: STREET_Y, top: 99 });
  colliders.push({ minX, maxX, minZ: landingZ0 - 0.05, maxZ: landingZ0 + 0.1, bottom: STREET_Y, top: 99 });
  const stairs = mergeByMaterial(group);
  return (stairs.name = 'exit-stairs'), stairs;
}
type WallMaterials = Pick<Looks, 'wall' | 'trim'>;
const skirting = () => toon('#18404a', { finish: 'satin' });
export function buildWalls(parent: THREE.Group, colliders: Collider[], openings: Opening[], looks: WallMaterials) {
  const group = new THREE.Group();
  const inside = looks.wall;
  const veneer = oak();
  const teal = inside.clone();
  teal.defines = inside.defines;
  teal.color.set('#47868b');
  const outside = toon(PALETTE.exterior);
  const trimMat = looks.trim;
  const kick = skirting();
  const T = WALL_T;
  const walls: { side: Side; at: number; spans: [number, number, number][] }[] = [
    { side: 'north', at: FLOOR.minZ - T / 2, spans: [[FLOOR.minX - T, FLOOR.maxX + T, WALL_HEIGHT]] },
    { side: 'south', at: FLOOR.maxZ + T / 2, spans: [[FLOOR.minX - T, FLOOR.maxX + T, WALL_HEIGHT]] },
    { side: 'west', at: FLOOR.minX - T / 2, spans: [[FLOOR.minZ, FLOOR.maxZ, WALL_HEIGHT]] },
    { side: 'east', at: FLOOR.maxX + T / 2, spans: [[FLOOR.minZ, FLOOR.maxZ, WALL_HEIGHT]] },
  ];
  for (const w of walls) {
    const alongX = w.side === 'north' || w.side === 'south';
    const field = w.side === 'north' ? veneer : w.side === 'east' ? teal : inside;
    const out = { east: 0, west: 1, south: 4, north: 5 }[w.side];
    const at = (u: number, y: number) => (alongX ? new THREE.Vector3(u, y, w.at) : new THREE.Vector3(w.at, y, u));
    const piece = (u0: number, u1: number, y0: number, y1: number) => {
      if (u1 - u0 < 0.001 || y1 - y0 < 0.001) return;
      const ends = alongX ? [u0 <= FLOOR.minX - T + 0.001 ? 1 : -1, u1 >= FLOOR.maxX + T - 0.001 ? 0 : -1] : [];
      const mats = Array.from({ length: 6 }, (_, i) => (i === out || ends.includes(i) ? outside : field));
      const m = new THREE.Mesh(alongX ? box(u1 - u0, y1 - y0, T) : box(T, y1 - y0, u1 - u0), mats);
      void (m.position.copy(at((u0 + u1) / 2, (y0 + y1) / 2)), group.add(m));
    };
    const run = (u0: number, u1: number) => {
      if (u1 - u0 < 0.001) return;
      const p = at((u0 + u1) / 2, 0.11);
      group.add(mesh(alongX ? box(u1 - u0, 0.22, T + 0.04) : box(T + 0.04, 0.22, u1 - u0), kick, p.x, p.y, p.z));
      const s = at((u0 + u1) / 2, 0.235);
      void (group.add(mesh(alongX ? box(u1 - u0, 0.03, T + 0.03) : box(T + 0.03, 0.03, u1 - u0), trimMat, s.x, s.y, s.z)), block(u0, u1));
    };
    const block = (u0: number, u1: number, bottom?: number) =>
      colliders.push(alongX ? { minX: u0, maxX: u1, minZ: w.at - T / 2, maxZ: w.at + T / 2, top: 99, bottom } : { minX: w.at - T / 2, maxX: w.at + T / 2, minZ: u0, maxZ: u1, top: 99, bottom });
    const holes = openings.filter((o) => o.wall === w.side).sort((a, b) => a.u - b.u);
    for (const [a, b, top] of w.spans) {
      let u = a;
      let floorU = a;
      for (const o of holes) {
        const h0 = o.u - o.width / 2;
        const h1 = o.u + o.width / 2;
        if (h0 < a || h1 > b) continue;
        void (piece(u, h0, 0, top), piece(h0, h1, 0, o.y0), piece(h0, h1, o.y1, top), (u = h1));
        if (o.y0 > 0) continue;
        void (run(floorU, h0), block(h0, h1, o.y1), (floorU = h1));
      }
      void (piece(u, b, 0, top), run(floorU, b));
    }
  }
  const wallsBatched = projectPanels(mergeByMaterial(group), inside, 4);
  projectPanels(wallsBatched, teal, 4);
  parent.add(projectPanels(wallsBatched, veneer, 2.24));
}
export function exitPlug(looks: WallMaterials): { group: THREE.Group; collider: Collider } {
  const o = EXIT_DOOR;
  const at = onWall(o.wall, o.u);
  const group = new THREE.Group();
  const mats = Array.from({ length: 6 }, (_, i) => (i === 1 ? toon(PALETTE.exterior) : looks.wall));
  const wall = new THREE.Mesh(box(WALL_T, o.y1 - o.y0, o.width), mats);
  void (wall.position.set(at.x, (o.y0 + o.y1) / 2, at.z), group.add(wall), group.add(mesh(box(WALL_T + 0.04, 0.22, o.width), skirting(), at.x, 0.11, at.z)));
  group.add(mesh(box(WALL_T + 0.03, 0.03, o.width), looks.trim, at.x, 0.235, at.z));
  const plug = projectPanels(mergeByMaterial(group), looks.wall, 4);
  plug.visible = false;
  return { group: plug, collider: { minX: FLOOR.minX - WALL_T, maxX: FLOOR.minX, minZ: o.u - o.width / 2, maxZ: o.u + o.width / 2, top: 99 } };
}
export function workCells(night: NightParts): THREE.Group {
  const flat = (color: string) => {
    const m = toonUnique(color);
    return (m.userData.outlineParameters = { visible: false }), m;
  };
  const pad = carpet();
  const hairline = flat('#99a7a8');
  const bracket = bulb(night, PALETTE.accent, 0.35);
  bracket.userData.outlineParameters = { visible: false };
  const W = 6.2;
  const D = 4.6;
  const g = new THREE.Group();
  for (const { x, z } of CELLS) {
    g.add(mesh(box(W, 0.008, D), pad, x, 0.005, z));
    const inset = 0.08;
    const t = 0.018;
    for (const s of [-1, 1]) void (g.add(mesh(box(W - 2 * inset, 0.002, t), hairline, x, 0.0095, z + s * (D / 2 - inset))), g.add(mesh(box(t, 0.002, D - 2 * inset), hairline, x + s * (W / 2 - inset), 0.0095, z)));
    const arm = 0.42;
    const bw = 0.05;
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) {
        const cx = x + sx * (W / 2 - inset);
        const cz = z + sz * (D / 2 - inset);
        void (g.add(mesh(box(arm, 0.003, bw), bracket, cx - (sx * (arm - bw)) / 2, 0.0105, cz)), g.add(mesh(box(bw, 0.003, arm), bracket, cx, 0.0105, cz - (sz * (arm - bw)) / 2)));
      }
  }
  return projectPanels(mergeByMaterial(g), pad, 1.2, 1.2);
}
const BEAM_XS = [-15, -9, -3, 3, 9, 15] as const;
const PURLIN_ZS = [-8.67, -4.33, 0, 4.33, 8.67] as const;
const BEAM_DEPTH = 0.46;
const PURLIN_DEPTH = 0.18;
export function buildCeiling(night: NightParts): THREE.Group {
  const H = WALL_HEIGHT;
  const g = new THREE.Group();
  const linearHousings: THREE.Object3D[] = [];
  const cableTrays: THREE.Group[] = [];
  const fixtures = new THREE.Group();
  const steel = satin('#829098');
  const dark = toon('#293947', { finish: 'paint' });
  const lit = bulb(night, '#fff3e0', 0.7, true);
  const ft = 0.03;
  const fw = 0.22;
  for (const x of BEAM_XS) {
    const overShaft = Math.abs(x - ELEVATOR.x) < ELEVATOR.width / 2;
    const z0 = overShaft ? FLOOR.minZ + ELEVATOR.depth : FLOOR.minZ;
    const len = FLOOR.maxZ - z0;
    const cz = (z0 + FLOOR.maxZ) / 2;
    void (g.add(mesh(box(fw, ft, len), steel, x, H - ft / 2, cz)), g.add(mesh(box(0.02, BEAM_DEPTH - 2 * ft, len), steel, x, H - BEAM_DEPTH / 2, cz)), g.add(mesh(box(fw, ft, len), steel, x, H - BEAM_DEPTH + ft / 2, cz)));
    if (overShaft) g.add(mesh(box(0.34, BEAM_DEPTH + 0.1, 0.02), dark, x, H - BEAM_DEPTH / 2 - 0.05, z0 + 0.01));
  }
  const purlinY = H - PURLIN_DEPTH / 2;
  for (const z of PURLIN_ZS) {
    const x0 = z === 0 ? BEAM_XS[0] : FLOOR.minX;
    const len = FLOOR.maxX - x0;
    g.add(mesh(box(len, PURLIN_DEPTH, 0.1), dark, (x0 + FLOOR.maxX) / 2, purlinY, z));
  }
  const trayY = 5.9;
  const tray = { x0: -14.5, x1: 2.5 };
  const trayLen = tray.x1 - tray.x0;
  const trayX = (tray.x0 + tray.x1) / 2;
  const cable = toon('#535353');
  const signal = toon(PALETTE.accent);
  for (const z of [-4.33, 4.33]) {
    const mountGroup = new THREE.Group();
    void ((mountGroup.name = 'cable-tray-mount'), mountGroup.position.set(trayX, trayY, z), mountGroup.add(mesh(box(trayLen, 0.012, 0.3), steel)));
    for (const s of [-1, 1]) mountGroup.add(mesh(box(trayLen, 0.07, 0.012), steel, 0, 0.035, s * 0.15));
    void (mountGroup.add(mesh(box(trayLen, 0.035, 0.08), cable, 0, 0.024, -0.06)), mountGroup.add(mesh(box(trayLen, 0.022, 0.022), signal, 0, 0.017, 0.05)), cableTrays.push(mountGroup));
    const rodLen = H - PURLIN_DEPTH - trayY;
    for (let x = tray.x0 + 0.5; x <= tray.x1; x += 3) for (const s of [-1, 1]) g.add(mesh(box(0.012, rodLen, 0.012), steel, x, trayY + rodLen / 2, z + s * 0.14));
  }
  for (const { x: cx, z: cz } of CELLS)
    for (const dz of [-STRIP.offset, STRIP.offset]) {
      const bar = ledBar(STRIP.length, H - STRIP.y - 0.07, lit);
      bar.position.set(cx, STRIP.y, cz + dz);
      const housing = bar.getObjectByName('led-bar-housing')!;
      void (housing.removeFromParent(), housing.position.copy(bar.position), linearHousings.push(housing), g.add(bar));
    }
  const bayY = 4.3;
  for (const [x, z, top] of [
    [13, PURLIN_ZS[1], H - PURLIN_DEPTH],
    [13, PURLIN_ZS[3], H - PURLIN_DEPTH],
    [-14.5, 10.4, H],
  ]) {
    const lamp = highBay(top - bayY - 0.3);
    lamp.position.set(x, bayY, z);
    const housing = lamp.getObjectByName('high-bay-lamp')!;
    void (housing.removeFromParent(), housing.position.copy(lamp.position), fixtures.add(housing), g.add(lamp));
  }
  const ceiling = projectPanels(mergeByMaterial(g), steel, 1.5, 1.5);
  for (const mount of [...linearHousings, ...cableTrays, ...fixtures.children]) mount.userData.instanceFixture = true;
  return ceiling.add(...linearHousings), ceiling.add(...cableTrays), ceiling.add(fixtures), ceiling;
}
