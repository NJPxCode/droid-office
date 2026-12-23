import * as THREE from 'three';
import { BOARDS, BOOKSHELF, COMPUTE_WALL, DESK_LAPTOP, DESK_SIZE, JUKEBOX, SEATING_BY_ID, TV, WALL_HEIGHT, type DeskDef } from '../../../shared/layout';
import { wallFacing } from '../../../shared/decor';
import { buildLoungeBeanbag } from '../lounge-beanbag';
import { buildJukebox, type JukeboxView } from '../jukebox';
import { buildBookshelf } from '../bookshelf';
import { furnitureFinish } from '../workbench';
import { finishDisplay } from '../board-frame';
import { screenMaterial } from '../screen';
import { beveledBox, mergeByMaterial, mesh, roundedBox, textPlane, toon, toonUnique } from '../toon';
import { box, chair, copyFurniture, PALETTE, seatable, wallBoard } from './materials';
import type { Collider, DeskView, FixtureRecorder, GitOnlyParts, Interactable, Office } from './types';

const INK = '#293441';

let bench: THREE.Group | undefined;
function buildBench(): THREE.Group {
  const { width, depth, height } = DESK_SIZE;
  const body = new THREE.Group();
  const top = 0.05;
  body.add(mesh(beveledBox(width - 0.06, top, depth - 0.04), toon(PALETTE.desk, { finish: 'paint' }), 0, height - top / 2, 0));
  body.add(mesh(box(width - 0.06, 0.012, 0.012), toon('#c0c0c0', { finish: 'metal' }), 0, height - top / 2, depth / 2 - 0.022));
  const frame = toon('#6a6a6a', { finish: 'paint' });
  const legH = height - top;
  const lx = width / 2 - 0.1;
  const lz = depth / 2 - 0.08;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) body.add(mesh(box(0.05, legH, 0.05), frame, sx * lx, legH / 2, sz * lz));
    void (body.add(mesh(box(0.05, 0.05, 2 * lz), frame, sx * lx, legH - 0.04, 0)), body.add(mesh(box(0.05, 0.04, 2 * lz), frame, sx * lx, 0.1, 0)));
  }
  void (body.add(mesh(box(2 * lx, 0.05, 0.05), frame, 0, legH - 0.04, -lz)), body.add(mesh(box(width - 0.3, 0.32, 0.02), toon('#7b7b7b'), 0, height - 0.26, -depth / 2 + 0.07)));
  body.add(mesh(box(0.03, 0.03, 0.01), toon(PALETTE.accent, { emissive: PALETTE.accent }), width / 2 - 0.3, height - 0.17, -depth / 2 + 0.055));
  const workbench = mergeByMaterial(body);
  workbench.name = 'workbench';
  return workbench;
}
export function buildDesk(def: DeskDef, index: number): DeskView {
  const group = new THREE.Group();
  void (group.position.set(def.x, 0, def.z), (group.rotation.y = def.rotY));
  const { height } = DESK_SIZE;
  group.add(copyFurniture((bench ??= buildBench())));
  const laptopAnchor = new THREE.Object3D();
  void (laptopAnchor.position.set(0, height, DESK_LAPTOP.z), laptopAnchor.scale.setScalar(DESK_LAPTOP.scale), group.add(laptopAnchor));
  const seatAnchor = new THREE.Object3D();
  void (seatAnchor.position.set(0, 0.4, 0.93), (seatAnchor.rotation.y = Math.PI), seatAnchor.scale.setScalar(0.82), group.add(seatAnchor));
  const stage = new THREE.Object3D();
  void (stage.position.set(0.72, height - 0.07, 0.18), group.add(stage));
  const ch = chair(PALETTE.chairs[index % PALETTE.chairs.length]);
  void (ch.position.set(0, 0, 0.9), group.add(ch));
  return { def, group, laptopAnchor, propSpot: new THREE.Vector3(1.11, 1.65, -0.23), seatAnchor, stage, chair: ch };
}
const BEANBAG_COLORS = ['#648784', '#ca794e', '#657786', '#b39569'];
export const BEANBAG_BOX = { minX: -0.62, maxX: 0.62, minZ: -1.1, maxZ: 0.64, top: 0.62 } as const;
export function buildBeanbag(def: DeskDef, index: number): DeskView {
  const group = new THREE.Group();
  void (group.position.set(def.x, 0, def.z), (group.rotation.y = def.rotY));
  const bag = new THREE.Group();
  const cloth = furnitureFinish(BEANBAG_COLORS[index % BEANBAG_COLORS.length], 'fabric');
  const seat = mesh(new THREE.SphereGeometry(0.62, 28, 16), cloth, 0, 0.3, 0);
  void (seat.scale.set(1, 0.52, 1), bag.add(seat));
  const back = mesh(new THREE.SphereGeometry(0.5, 28, 16), cloth, 0, 0.6, 0.32);
  void (back.scale.set(1.05, 0.95, 0.7), bag.add(back), group.add(bag));
  const tray = new THREE.Group();
  tray.add(mesh(beveledBox(0.95, 0.04, 0.6, 0.02), furnitureFinish('#eab881', 'wood'), 0, 0.42, 0));
  for (const sx of [-1, 1]) tray.add(mesh(box(0.04, 0.4, 0.5), toon('#6a6a6a'), sx * 0.4, 0.2, 0));
  void (tray.add(mesh(box(0.03, 0.012, 0.01), toon(PALETTE.accent, { emissive: PALETTE.accent }), 0.38, 0.42, -0.305)), (tray.position.z = -0.8), group.add(tray));
  const laptopAnchor = new THREE.Object3D();
  void (laptopAnchor.position.set(0, 0.445, -0.8), laptopAnchor.scale.setScalar(1.615), group.add(laptopAnchor));
  const seatAnchor = new THREE.Object3D();
  void (seatAnchor.position.set(0, 0.32, 0.04), (seatAnchor.rotation.y = Math.PI), seatAnchor.scale.setScalar(0.82), group.add(seatAnchor));
  const stage = new THREE.Object3D();
  void (stage.position.set(0, BEANBAG_BOX.top - 0.1, -0.05), (stage.rotation.y = Math.PI), group.add(stage));
  return { def, group, laptopAnchor, propSpot: new THREE.Vector3(0.9, 1.15, -0.94), seatAnchor, stage, chair: bag };
}
export function buildWallBoards(group: THREE.Group, interactables: Interactable[], fixture: FixtureRecorder, gitOnly: GitOnlyParts): Office['boardMeshes'] {
  const boardMeshes = {} as Office['boardMeshes'];
  for (const key of Object.keys(BOARDS) as (keyof typeof BOARDS)[]) {
    const b = BOARDS[key];
    const nx = Math.sin(b.rotY);
    const nz = Math.cos(b.rotY);
    const { group: bg, face } = wallBoard(b.width, b.height, key === 'actions' ? PALETTE.steel : '#4f4f4f');
    if (key === 'ci' || key === 'whiteboard') finishDisplay(bg);
    void (bg.position.set(b.x + nx * 0.08, b.y, b.z + nz * 0.08), (bg.rotation.y = b.rotY), group.add(bg), (boardMeshes[key] = face));
    const git = key !== 'whiteboard';
    if (git) gitOnly.objects.push(bg);
    if (b.label) {
      const label = textPlane(b.label, { bg: '#0a0a0a', color: '#eeeeee', border: '#2f2f2f', size: 64 });
      void (label.scale.multiplyScalar(1.3), label.position.set(b.x + nx * 0.04, b.y + b.height / 2 + 0.5, b.z + nz * 0.04), (label.rotation.y = b.rotY), group.add(label));
      if (git) gitOnly.objects.push(label);
    }
    const it: Interactable = { kind: key, x: b.x + nx * 1.6, z: b.z + nz * 1.6, radius: 2.4 };
    void (interactables.push(it), (bg.userData.interact = it));
    if (git) gitOnly.spots.push(it);
    const wall = wallFacing(b.rotY);
    const bottom = b.y - (b.height + 0.3) / 2;
    fixture(wall, wall === 'north' || wall === 'south' ? b.x : b.z, (bottom + WALL_HEIGHT) / 2, b.width + 0.3, WALL_HEIGHT - bottom);
  }
  return boardMeshes;
}
export function buildLoungeAndCompute(
  group: THREE.Group,
  colliders: Collider[],
  interactables: Interactable[],
  fixture: FixtureRecorder,
): { tvScreen: THREE.Mesh; machineScreen: THREE.Mesh; fleetScreen: THREE.Mesh; proxyScreen: THREE.Mesh; jukebox: JukeboxView; shelf: ReturnType<typeof buildBookshelf> } {
  const tvGroup = new THREE.Group();
  tvGroup.add(mesh(beveledBox(TV.width + 0.3, TV.height + 0.3, 0.14, 0.03), furnitureFinish(INK, 'brushed')));
  const tvScreen = new THREE.Mesh(new THREE.PlaneGeometry(TV.width, TV.height), screenMaterial());
  void ((tvScreen.position.z = 0.08), tvGroup.add(tvScreen), tvGroup.position.set(TV.x - 0.1, TV.y, TV.z), (tvGroup.rotation.y = -Math.PI / 2), group.add(tvGroup));
  fixture('east', TV.z, TV.y, TV.width + 0.3, TV.height + 0.3);
  const CW = COMPUTE_WALL;
  const computeWall = new THREE.Group();
  const bezel = mesh(beveledBox(CW.width + 0.16, CW.height + 0.16, 0.1, 0.035), furnitureFinish(INK, 'brushed'));
  computeWall.add(bezel);
  const machineScreen = new THREE.Mesh(new THREE.PlaneGeometry(CW.machineWidth, CW.height), screenMaterial());
  machineScreen.position.set(-CW.width / 2 + CW.machineWidth / 2, 0, 0.06);
  const fleetScreen = new THREE.Mesh(new THREE.PlaneGeometry(CW.fleetWidth, CW.height), screenMaterial());
  fleetScreen.position.set(-CW.width / 2 + CW.machineWidth + CW.gap + CW.fleetWidth / 2, 0, 0.06);
  const proxyScreen = new THREE.Mesh(new THREE.PlaneGeometry(CW.proxyWidth, CW.height), screenMaterial());
  void (proxyScreen.position.set(CW.width / 2 - CW.proxyWidth / 2, 0, 0.06), computeWall.add(machineScreen, fleetScreen, proxyScreen));
  for (const offset of [CW.machineWidth + CW.gap / 2, CW.machineWidth + CW.fleetWidth + CW.gap * 1.5])
    computeWall.add(mesh(box(0.012, CW.height - 0.3, 0.004), toon(PALETTE.accent, { emissive: PALETTE.accent }), -CW.width / 2 + offset, 0, 0.056));
  void (computeWall.position.set(CW.x + 0.07, CW.y, CW.z), (computeWall.rotation.y = Math.PI / 2), group.add(computeWall));
  const computers: Interactable = { kind: 'computers', x: CW.x + 5.5, z: CW.z, radius: 5.7 };
  void (interactables.push(computers), (computeWall.userData.interact = computers), fixture('west', CW.z, CW.y, CW.width + 0.3, CW.height + 0.3));
  const sofa = new THREE.Group();
  const couchMat = toon('#878787');
  void (sofa.add(mesh(roundedBox(1, 0.34, 4.2, 0.04), couchMat, 0, 0.33, 0)), sofa.add(mesh(roundedBox(0.3, 0.86, 4.2, 0.04), couchMat, -0.45, 0.55, 0)));
  for (const sz of [-1, 1]) sofa.add(mesh(roundedBox(1, 0.62, 0.3, 0.04), couchMat, 0, 0.43, sz * 2.0));
  void (sofa.add(mesh(box(0.92, 0.12, 4.1), toon('#626262'), 0, 0.1, 0)), sofa.add(mesh(box(0.012, 0.012, 3.5), toon(PALETTE.accent), 0.505, 0.47, 0)));
  ['#e0e0e0', '#787878'].forEach((c, i) => sofa.add(mesh(roundedBox(0.18, 0.42, 0.5, 0.03), toon(c), -0.22, 0.72, i ? 0.9 : -0.9)));
  const couch = mergeByMaterial(sofa);
  void ((couch.name = 'lounge-sofa'), couch.position.set(10.5, 0, 0), group.add(couch), colliders.push({ minX: 10, maxX: 11, minZ: -2.2, maxZ: 2.2, top: 0.55 }), seatable(couch, 'couch', 2.6, interactables));
  const low = new THREE.Group();
  low.add(mesh(box(1.5, 0.06, 1.5), toon('#808080'), 0, 0.43, 0));
  const lowFrame = toon('#6a6a6a');
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) low.add(mesh(box(0.05, 0.4, 0.05), lowFrame, sx * 0.68, 0.2, sz * 0.68));
  for (const sx of [-1, 1]) low.add(mesh(box(0.05, 0.04, 1.36), lowFrame, sx * 0.68, 0.06, 0));
  const table = mergeByMaterial(low);
  void ((table.name = 'lounge-table'), table.position.set(13, 0, 0), group.add(table), colliders.push({ minX: 12.2, maxX: 13.8, minZ: -0.8, maxZ: 0.8, top: 0.46 }));
  const rug = new THREE.Group();
  const felt = furnitureFinish('#626e76', 'fabric');
  const rugLine = toonUnique('#b2b2b2', 'fabric');
  for (const m of [felt, rugLine]) m.userData.outlineParameters = { visible: false };
  const weave = box(7, 0.008, 7);
  const uv = weave.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 22, uv.getY(i) * 22);
  group.add(mesh(weave, felt, 13.4, 0.005, 0));
  for (const s of [-1, 1]) void (rug.add(mesh(box(6.8, 0.002, 0.018), rugLine, 13.4, 0.0095, s * 3.4)), rug.add(mesh(box(0.018, 0.002, 6.8), rugLine, 13.4 + s * 3.4, 0.0095, 0)));
  group.add(mergeByMaterial(rug));
  ['#be6941', '#49787d'].forEach((c, i) => {
    const seatId = `lounge-beanbag-${i + 1}`;
    const seat = SEATING_BY_ID.get(seatId)!;
    const bean = buildLoungeBeanbag(seatId, c);
    void (group.add(bean), colliders.push({ minX: seat.x - 0.5, maxX: seat.x + 0.5, minZ: seat.z - 0.5, maxZ: seat.z + 0.5, top: 0.6 }), seatable(bean, seatId, 1.4, interactables));
  });
  const jukebox = buildJukebox();
  void (group.add(jukebox.group), colliders.push(jukebox.collider), interactables.push(jukebox.interactable), fixture('east', JUKEBOX.z, JUKEBOX.height / 2, JUKEBOX.width + 0.1, JUKEBOX.height));
  const shelf = buildBookshelf();
  void (group.add(shelf.group), colliders.push(shelf.collider), interactables.push(shelf.interactable), fixture('south', BOOKSHELF.x, (BOOKSHELF.height + 0.55) / 2, BOOKSHELF.width + 0.2, BOOKSHELF.height + 0.55));
  return { tvScreen, machineScreen, fleetScreen, proxyScreen, jukebox, shelf };
}
