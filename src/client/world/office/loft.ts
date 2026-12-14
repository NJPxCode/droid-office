import * as THREE from 'three';
import { DESK_LAPTOP, LOFT, SEATING_BY_ID, STAIRS, WALL_T } from '../../../shared/layout';
import type { NightParts } from '../outside';
import { mergeByMaterial, mesh, roundedBox, textPlane, toon, toonUnique } from '../toon';
import { box, chair, floorTexture, glassPane, ledBar, overheadLit, PALETTE, seatable } from './materials';
import type { Collider, Interactable, Looks, Office } from './types';
export function buildLoftStairs(colliders: Collider[]): THREE.Group {
  const stairBody = new THREE.Group();
  const { fromX, toX, steps } = STAIRS;
  const sw = STAIRS.maxZ - STAIRS.minZ;
  const run = (toX - fromX) / steps;
  const rise = LOFT.y / steps;
  const steelMat = toon(PALETTE.steel);
  const profile = new THREE.Shape();
  profile.moveTo(0, 0);
  for (let i = 0; i < steps; i++) void (profile.lineTo(i * run, (i + 1) * rise - 0.04), profile.lineTo((i + 1) * run, (i + 1) * rise - 0.04));
  void (profile.lineTo(toX - fromX, 0), profile.closePath(), stairBody.add(mesh(new THREE.ExtrudeGeometry(profile, { depth: sw, bevelEnabled: false }), toon('#7b7b7b'), fromX, 0, STAIRS.minZ)));
  const nosing = toon(PALETTE.accent);
  for (let i = 1; i <= steps; i++) {
    stairBody.add(mesh(box(run + 0.04, 0.05, sw), steelMat, fromX + (i - 0.5) * run - 0.02, i * rise - 0.025, STAIRS.minZ + sw / 2));
    stairBody.add(mesh(box(0.035, 0.012, sw - 0.1), nosing, fromX + (i - 1) * run, i * rise + 0.001, STAIRS.minZ + sw / 2));
    colliders.push({ minX: fromX + (i - 1) * run, maxX: fromX + i * run, minZ: STAIRS.minZ, maxZ: STAIRS.maxZ, top: i * rise });
  }
  const railZ = STAIRS.minZ + 0.06;
  const railH = 0.9;
  const inkMat = toon(PALETTE.deskLeg);
  for (let i = 1; i <= steps; i += 2) stairBody.add(mesh(box(0.04, railH, 0.04), inkMat, fromX + (i - 0.5) * run, i * rise + railH / 2, railZ));
  const x0 = fromX + 0.5 * run;
  const x1 = fromX + (steps - 0.5) * run;
  const handrail = mesh(box(Math.hypot(x1 - x0, (x1 - x0) * (rise / run)) + 0.1, 0.05, 0.06), toon(PALETTE.ink), (x0 + x1) / 2, (rise + LOFT.y) / 2 + railH, railZ);
  void ((handrail.rotation.z = Math.atan2(rise, run)), stairBody.add(handrail));
  const stairs = mergeByMaterial(stairBody);
  return (stairs.name = 'loft-stairs'), colliders.push({ minX: fromX, maxX: toX, minZ: STAIRS.minZ - 0.1, maxZ: STAIRS.minZ, top: 99 }), stairs;
}
export function buildLoft(group: THREE.Group, colliders: Collider[], interactables: Interactable[], looks: Looks, night: NightParts): Pick<Office, 'bossChair' | 'bossLaptopAnchor'> {
  const { minX, maxX, minZ, maxZ, y: floorY, height } = LOFT;
  const w = maxX - minX;
  const d = maxZ - minZ;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const roofY = floorY + height;
  const SLAB = 0.25;
  const T = 0.12;
  const wallMat = looks.wall;
  const frameMat = toon('#727272');
  const steelMat = toon(PALETTE.steel);
  const edge = toon(PALETTE.accent, { emissive: PALETTE.accent });
  const frame = new THREE.Group();
  void (frame.add(mesh(box(w, SLAB, d), toon('#7b7b7b'), cx, floorY - SLAB / 2, cz)), frame.add(mesh(box(w, 0.016, 0.01), edge, cx, floorY - SLAB + 0.03, minZ - 0.006)));
  frame.add(mesh(box(0.01, 0.016, STAIRS.minZ - minZ - 0.1), edge, minX - 0.006, floorY - SLAB + 0.03, (minZ + STAIRS.minZ - 0.1) / 2));
  const slabTex = floorTexture(w, d);
  looks.slabs.push(slabTex);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshToonMaterial({ map: slabTex, gradientMap: (toon('#fff') as THREE.MeshToonMaterial).gradientMap }));
  void ((floor.rotation.x = -Math.PI / 2), floor.position.set(cx, floorY + 0.005, cz), group.add(floor), colliders.push({ minX, maxX, minZ, maxZ, bottom: floorY - SLAB, top: floorY }));
  for (const x of [minX + 0.15, cx]) {
    void (frame.add(mesh(box(0.22, floorY - SLAB, 0.22), steelMat, x, (floorY - SLAB) / 2, minZ + 0.15)), frame.add(mesh(box(0.34, 0.03, 0.34), frameMat, x, floorY - SLAB - 0.015, minZ + 0.15)));
    void (frame.add(mesh(box(0.3, 0.02, 0.3), frameMat, x, 0.01, minZ + 0.15)), colliders.push({ minX: x - 0.14, maxX: x + 0.14, minZ: minZ + 0.01, maxZ: minZ + 0.29, top: floorY - SLAB }));
  }
  const into = WALL_T - 0.03;
  const roof = mesh(box(w + into, 0.2, d + into), wallMat, cx + into / 2, roofY + 0.1, cz + into / 2);
  void (group.add(roof), frame.add(mesh(box(w + 0.02 + into, 0.24, 0.04), frameMat, cx + (into - 0.02) / 2, roofY + 0.1, minZ - 0.02)));
  void (frame.add(mesh(box(0.04, 0.24, d + 0.02 + into), frameMat, minX - 0.02, roofY + 0.1, cz + (into - 0.02) / 2)), colliders.push({ minX, maxX, minZ, maxZ, bottom: roofY, top: roofY + 0.2 }));
  void (frame.add(mesh(box(w, 0.22, 0.04), toon(PALETTE.ink), cx, floorY + 0.11, maxZ - 0.02)), frame.add(mesh(box(0.04, 0.22, d), toon(PALETTE.ink), maxX - 0.02, floorY + 0.11, cz)));
  const doorZ = STAIRS.minZ;
  const pane = (len: number, px: number, pz: number, rotY: number) => {
    const g = glassPane(len, height);
    void (g.position.set(px, floorY + height / 2, pz), (g.rotation.y = rotY), frame.add(g));
  };
  const bar = (bw: number, bh: number, bd: number, x: number, y: number, z: number) => frame.add(mesh(box(bw, bh, bd), frameMat, x, y, z));
  const northZ = minZ + T / 2;
  const westX = minX + T / 2;
  for (let i = 0; i < 6; i++) pane(w / 6, minX + (i + 0.5) * (w / 6), northZ, 0);
  for (let i = 0; i <= 6; i++) bar(0.1, height, T + 0.04, minX + i * (w / 6), floorY + height / 2, northZ);
  void (bar(w, 0.12, T + 0.06, cx, floorY + 0.06, northZ), bar(w, 0.12, T + 0.06, cx, roofY - 0.06, northZ));
  const westLen = doorZ - minZ;
  for (let i = 0; i < 2; i++) pane(westLen / 2, westX, minZ + (i + 0.5) * (westLen / 2), Math.PI / 2);
  for (let i = 0; i <= 2; i++) bar(T + 0.04, height, 0.1, westX, floorY + height / 2, minZ + i * (westLen / 2));
  void (bar(T + 0.06, 0.12, westLen, westX, floorY + 0.06, minZ + westLen / 2), bar(T + 0.06, 0.12, westLen, westX, roofY - 0.06, minZ + westLen / 2));
  void (colliders.push({ minX, maxX, minZ, maxZ: minZ + T, bottom: floorY, top: 99 }), colliders.push({ minX, maxX: minX + T, minZ, maxZ: doorZ, bottom: floorY, top: 99 }));
  const doorTop = floorY + 2.3;
  void (group.add(mesh(box(T + 0.04, roofY - doorTop, maxZ - doorZ), wallMat, westX, (roofY + doorTop) / 2, (doorZ + maxZ) / 2)), colliders.push({ minX, maxX: minX + T, minZ: doorZ, maxZ, bottom: doorTop, top: roofY }));
  void (group.add(buildLoftStairs(colliders)), group.add(mergeByMaterial(frame)));
  const inkMat = toon(PALETTE.deskLeg);
  const { group: desk, bossChair, bossLaptopAnchor } = buildBossDesk(colliders, interactables);
  group.add(desk);
  const sofa = new THREE.Group();
  const couchMat = toon('#878787');
  void (sofa.add(mesh(roundedBox(1, 0.34, 2.4, 0.04), couchMat, 0, 0.33, 0)), sofa.add(mesh(roundedBox(0.3, 0.86, 2.4, 0.04), couchMat, 0.45, 0.55, 0)));
  for (const sz of [-1, 1]) sofa.add(mesh(roundedBox(1, 0.62, 0.3, 0.04), couchMat, 0, 0.43, sz * 1.1));
  void (sofa.add(mesh(box(0.92, 0.12, 2.3), toon('#626262'), 0, 0.1, 0)), sofa.add(mesh(roundedBox(0.18, 0.42, 0.5, 0.03), toon('#eaeaea'), 0.22, 0.72, 0.4)));
  const couch = mergeByMaterial(sofa);
  void ((couch.name = 'loft-couch'), couch.position.set(maxX - 0.65, floorY, cz), group.add(couch), colliders.push({ minX: maxX - 1.15, maxX, minZ: cz - 1.2, maxZ: cz + 1.2, bottom: floorY, top: floorY + 0.55 }));
  seatable(couch, 'loft-couch', 1.8, interactables);
  const felt = toonUnique('#757575');
  felt.userData.outlineParameters = { visible: false };
  const rug = mesh(box(4.6, 0.008, 3.2), felt, desk.position.x - 0.3, floorY + 0.01, cz + 0.1);
  group.add(rug);
  const scope = new THREE.Group();
  const tripod = new THREE.Group();
  tripod.name = 'telescope-stand';
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const leg = mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.1, 6), inkMat, Math.sin(a) * 0.2, 0.52, Math.cos(a) * 0.2);
    void (leg.rotation.set(Math.cos(a) * -0.35, 0, Math.sin(a) * 0.35), tripod.add(leg));
  }
  scope.add(tripod);
  const tube = new THREE.Group();
  tube.name = 'telescope-tube';
  const tubeGeo = new THREE.CylinderGeometry(0.1, 0.06, 0.9, 14);
  void (tubeGeo.rotateX(Math.PI / 2), tube.add(mesh(tubeGeo, toon(PALETTE.brushed), 0, 0, 0.1)), tube.add(mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.08, 14).rotateX(Math.PI / 2), toon(PALETTE.ink), 0, 0, 0.55)));
  void ((tube.position.y = 1.08), scope.add(tube), scope.position.set(minX + 0.9, floorY, minZ + 0.9), group.add(scope), tube.lookAt(-6, 0.8, 0));
  colliders.push({ minX: minX + 0.65, maxX: minX + 1.15, minZ: minZ + 0.65, maxZ: minZ + 1.15, bottom: floorY, top: floorY + 1.3 });
  const lamp = mergeByMaterial(ledBar(2.2, 0.32, overheadLit(night)));
  void (lamp.position.set(desk.position.x, roofY - 0.4, cz), group.add(lamp));
  const inside = textPlane('BOSS OFFICE', { bg: '#0a0a0a', color: '#eeeeee', border: '#2f2f2f', size: 64 });
  void (inside.scale.multiplyScalar(0.8), inside.position.set(maxX - 3, floorY + 1.9, maxZ - 0.04), (inside.rotation.y = Math.PI), group.add(inside));
  const outside = textPlane('BOSS OFFICE', { bg: '#0a0a0a', color: '#eeeeee', border: '#2f2f2f', size: 64 });
  return outside.scale.multiplyScalar(1.4), outside.position.set(cx, roofY + 0.2, minZ - 0.02), (outside.rotation.y = Math.PI), group.add(outside), { bossChair, bossLaptopAnchor };
}
export function buildBossDesk(colliders: Collider[], interactables: Interactable[]): Pick<Office, 'group' | 'bossChair' | 'bossLaptopAnchor'> {
  const seat = SEATING_BY_ID.get('boss-chair')!;
  const deskX = seat.x;
  const deskZ = seat.z - 1;
  const group = new THREE.Group();
  const body = new THREE.Group();
  void (body.add(mesh(roundedBox(2.6, 0.08, 1.2, 0.02), toon(PALETTE.wood), 0, 0.79, 0)), body.add(mesh(box(2.4, 0.012, 0.01), toon(PALETTE.accent, { emissive: PALETTE.accent }), 0, 0.76, -0.605)));
  body.add(mesh(box(2.4, 0.66, 0.06), toon('#6a6a6a'), 0, 0.4, -0.5));
  for (const sx of [-1, 1]) body.add(mesh(box(0.08, 0.75, 1), toon('#6a6a6a'), sx * 1.15, 0.375, 0));
  const executive = mergeByMaterial(body);
  void ((executive.name = 'executive-desk'), group.add(executive));
  const bossLaptopAnchor = new THREE.Object3D();
  void (bossLaptopAnchor.position.set(0, 0.83, DESK_LAPTOP.z), bossLaptopAnchor.scale.setScalar(DESK_LAPTOP.scale), group.add(bossLaptopAnchor));
  const plate = textPlane('BOSS', { bg: '#0a0a0a', color: '#ee6018', border: '#2f2f2f', size: 48 });
  void (plate.scale.multiplyScalar(0.55), plate.position.set(0, 0.5, -0.55), (plate.rotation.y = Math.PI), group.add(plate));
  const bossChair = chair(PALETTE.chairs[0]);
  void (bossChair.position.set(0, 0, 1), group.add(bossChair), seatable(bossChair, 'boss-chair', 1.2, interactables), (bossLaptopAnchor.userData.interact = bossChair.userData.interact));
  void (group.position.set(deskX, seat.y, deskZ), colliders.push({ minX: deskX - 1.3, maxX: deskX + 1.3, minZ: deskZ - 0.6, maxZ: deskZ + 0.6, bottom: seat.y, top: seat.y + 0.8 }));
  return { group, bossChair, bossLaptopAnchor };
}
