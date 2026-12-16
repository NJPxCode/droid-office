import * as THREE from 'three';
import {
  BALCONY_DOOR,
  BEANBAGS,
  DESKS,
  DESK_SIZE,
  ELEVATOR,
  EXIT_DOOR,
  GONG,
  LADDER,
  LOFT,
  GLASS_ROOM_BOARD,
  GLASS_ROOM,
  GLASS_ROOM_CHAIRS,
  GLASS_ROOM_TABLE,
  MISSION_HEAD,
  MISSION_ROSTER,
  STAIRS,
  STOREY,
  STREET_Y,
  WALL_HEIGHT,
  WINDOWS,
  deskSeat,
  streetBelow,
} from '../../shared/layout';
import type { WallId, WallRect } from '../../shared/decor';
import { deskPoint } from '../../shared/nav';
import { FLOOR_PALETTES, type FloorPalette } from '../../shared/floors';
import { buildGarage, buildStreet, type NightParts } from './outside';
import { mergeByMaterial, mesh, roundedBox, textPlane, toon, toonUnique } from './toon';
import { buildElevator } from './elevator';
import { buildGong } from './gong';
import { buildStack } from './stack';
import { buildTower } from './tower';
import { dressFactoryFloor } from './factory-floor';
import { placeFactoryProps } from './factory-props';
import { screenMaterial } from './screen';
import { type ContactFootprint, setContactFootprints } from './surface';
import { syncTaskChairs } from './task-chair';
import type { Collider, DeskView, Door, GitOnlyParts, Interactable, Looks, MissionMounts, Office } from './office/types';
import { box, chair, floorTexture, getSlabCanvas, glassPane, mount, overheadLit, PALETTE, wallBoard } from './office/materials';
import { buildCeiling, buildExitStairs, buildWalls, doorFrame, exitDoor, exitPlug, windowIn, workCells } from './office/shell';
import { buildBalcony, buildBalconyPosts } from './office/balcony';
import { BEANBAG_BOX, buildBeanbag, buildDesk, buildLoungeAndCompute, buildWallBoards } from './office/furniture';
import { buildBossDesk, buildLoft, buildLoftStairs } from './office/loft';
import { cladding, terrazzo } from './office/finishes';
export type { Collider, DeskView, InteractKind, Interactable, MissionMounts, Office } from './office/types';
export { buildBossDesk, buildExitStairs, buildLoftStairs };
export function buildOffice(): Office {
  const group = new THREE.Group();
  const colliders: Collider[] = [];
  const interactables: Interactable[] = [];
  const fixtures: WallRect[] = [];
  const fixture = (wall: WallId, u: number, y: number, w: number, h: number) => fixtures.push({ wall, u0: u - w / 2, u1: u + w / 2, y0: y - h / 2, y1: y + h / 2 });
  const looks = createLooks();
  const floorTex = floorTexture();
  looks.slabs.push(floorTex);
  const floorMaterial = terrazzo(floorTex);
  floorMaterial.userData.floorContact = true;
  const stack = buildStack(colliders, floorMaterial);
  void (stack.set({ index: 0, count: 1 }), group.add(stack.group), interactables.push(...stack.interactables), fixture('west', LADDER.z + 0.6, WALL_HEIGHT / 2, LADDER.width + 2.4, WALL_HEIGHT));
  const night: NightParts = { bulbs: [], halos: [], lamps: [], windows: [], street: STREET_Y, clouds: toonUnique('#ffffff') };
  group.add(workCells(night));
  const openings = [...WINDOWS, EXIT_DOOR, BALCONY_DOOR];
  const walls = { wall: cladding(looks.wall), trim: looks.trim };
  buildWalls(group, colliders, openings, walls);
  const frames = new THREE.Group();
  for (const o of WINDOWS) void (frames.add(windowIn(o)), fixture(o.wall, o.u, (o.y0 + o.y1) / 2 - 0.03, o.width + 0.2, o.y1 - o.y0 + 0.12));
  group.add(mergeByMaterial(frames));
  const doors: Door[] = [];
  void (group.add(mount(doorFrame(BALCONY_DOOR), BALCONY_DOOR)), fixture(BALCONY_DOOR.wall, BALCONY_DOOR.u, (BALCONY_DOOR.y1 + 0.1) / 2, BALCONY_DOOR.width + 0.2, BALCONY_DOOR.y1 + 0.1));
  buildBalcony(group, colliders, interactables, night);
  const ground = new THREE.Group();
  const groundColliders: Collider[] = [];
  const exit = exitDoor(night);
  void (ground.add(exit.group), doors.push(exit.door), ground.add(buildExitStairs(groundColliders)));
  const balconyPosts = new THREE.Group();
  void (buildBalconyPosts(balconyPosts, groundColliders), ground.add(mergeByMaterial(balconyPosts)), fixture(EXIT_DOOR.wall, EXIT_DOOR.u, (EXIT_DOOR.y1 + 0.7) / 2, EXIT_DOOR.width + 0.3, EXIT_DOOR.y1 + 0.7));
  void (buildGarage(ground, groundColliders), buildStreet(ground, groundColliders, night, group), group.add(ground), colliders.push(...groundColliders));
  const groundBase = groundColliders.map((c) => ({ c, top: c.top, bottom: c.bottom ?? 0 }));
  const plug = exitPlug(walls);
  group.add(plug.group);
  const tower = buildTower(colliders, night);
  group.add(tower.group);
  const desks = new Map<string, DeskView>();
  DESKS.forEach((def, i) => {
    const view = buildDesk(def, i);
    void (group.add(view.group), desks.set(def.id, view));
    const hw = DESK_SIZE.width / 2 - 0.05;
    const hd = DESK_SIZE.depth / 2 - 0.02;
    colliders.push({ minX: def.x - hw, maxX: def.x + hw, minZ: def.z - hd, maxZ: def.z + hd, top: DESK_SIZE.height });
    const seat = deskSeat(def, 1.25);
    const it: Interactable = { kind: 'desk', deskId: def.id, x: seat.x, z: seat.z, radius: 1.3 };
    void (interactables.push(it), (view.group.userData.interact = it));
  });
  const beanbags = new Map<string, { view: DeskView; it: Interactable; collider: Collider }>();
  BEANBAGS.forEach((def, i) => {
    const view = buildBeanbag(def, i);
    void ((view.group.visible = false), group.add(view.group), desks.set(def.id, view));
    const it: Interactable = { kind: 'desk', deskId: def.id, x: def.x, z: def.z, radius: 1.8, off: true };
    void (interactables.push(it), (view.group.userData.interact = it));
    const c = Math.round(Math.cos(def.rotY));
    const s = Math.round(Math.sin(def.rotY));
    const xs = [BEANBAG_BOX.minX, BEANBAG_BOX.maxX].flatMap((lx) => [BEANBAG_BOX.minZ, BEANBAG_BOX.maxZ].map((lz) => def.x + lx * c + lz * s));
    const zs = [BEANBAG_BOX.minX, BEANBAG_BOX.maxX].flatMap((lx) => [BEANBAG_BOX.minZ, BEANBAG_BOX.maxZ].map((lz) => def.z - lx * s + lz * c));
    const collider = { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs), top: BEANBAG_BOX.top };
    beanbags.set(def.id, { view, it, collider });
  });
  const gitOnly: GitOnlyParts = { objects: [], colliders: [], spots: [] };
  const setBeanbags = (out: Set<string>) => {
    const appeared: Collider[] = [];
    for (const [id, b] of beanbags) {
      const show = out.has(id);
      if (show === b.view.group.visible) continue;
      void ((b.view.group.visible = show), (b.it.off = !show));
      if (show) void (colliders.push(b.collider), appeared.push(b.collider));
      else {
        const i = colliders.indexOf(b.collider);
        if (i >= 0) colliders.splice(i, 1);
      }
    }
    return appeared;
  };
  const boardMeshes = buildWallBoards(group, interactables, fixture, gitOnly);
  const { tvScreen, machineScreen, fleetScreen, proxyScreen, jukebox, shelf } = buildLoungeAndCompute(group, colliders, interactables, fixture);
  group.add(buildCeiling(night));
  const { bossChair, bossLaptopAnchor } = buildLoft(group, colliders, interactables, looks, night);
  const mission = buildGlassRoom(group, colliders, doors, night);
  fixture('south', GLASS_ROOM_BOARD.x, GLASS_ROOM_BOARD.y, GLASS_ROOM_BOARD.width + 0.4, GLASS_ROOM_BOARD.height + 0.4);
  fixture('east', MISSION_ROSTER.z, MISSION_ROSTER.y, MISSION_ROSTER.width + 0.4, MISSION_ROSTER.height + 0.4);
  const elevator = buildElevator();
  void (group.add(elevator.group), colliders.push(...elevator.colliders), interactables.push(elevator.interactable), fixture('north', ELEVATOR.x, WALL_HEIGHT / 2, ELEVATOR.width + 0.1, WALL_HEIGHT));
  const gong = buildGong();
  void (group.add(gong.group), colliders.push(...gong.colliders), interactables.push(gong.interactable), fixture('north', GONG.x, (GONG.height + 0.3) / 2, GONG.width + 1.2, GONG.height + 0.3));
  const run = (STAIRS.toX - STAIRS.fromX) / STAIRS.steps;
  const rise = LOFT.y / STAIRS.steps;
  for (let i = 1; i <= STAIRS.steps; i++) fixture('south', STAIRS.fromX + (i - 0.5) * run, (i * rise) / 2, run, i * rise);
  const loftZ = (LOFT.minZ + LOFT.maxZ) / 2;
  void (fixture('east', loftZ, LOFT.y + 0.5, 2.4, 1), fixture('south', LOFT.maxX - 3, LOFT.y + 1.9, 2.6, 0.6));
  const kit = { group, colliders, interactables, fixture, night };
  const dressing = [dressFactoryFloor(kit), placeFactoryProps(kit)];
  const contacts: ContactFootprint[] = colliders.filter((c) => !c.fence && (c.bottom ?? 0) <= 0.02 && c.top > 0.05 && c.top < WALL_HEIGHT).map((c) => ({ ...c, strength: 0.24, feather: 0.35 }));
  for (const def of DESKS) {
    const [x, z] = deskPoint(def, 0, 0.9);
    contacts.push({ minX: x - 0.25, maxX: x + 0.25, minZ: z - 0.25, maxZ: z + 0.25, strength: 0.32, feather: 0.28 });
  }
  setContactFootprints(contacts);
  const setProjectName = (name: string) => elevator.setSign(name);
  let currentLookKey = `${FLOOR_PALETTES[0].wall}|${FLOOR_PALETTES[0].trim}|${FLOOR_PALETTES[0].floor}|${FLOOR_PALETTES[0].floorAlt}|${FLOOR_PALETTES[0].seam}`;
  const setLook = (p: FloorPalette) => {
    const key = `${p.wall}|${p.trim}|${p.floor}|${p.floorAlt}|${p.seam}`;
    if (key === currentLookKey) return;
    void ((currentLookKey = key), looks.wall.color.set(p.wall).multiplyScalar(2.35), looks.trim.color.set(p.trim));
    const canvas = getSlabCanvas(p);
    for (const t of looks.slabs) void ((t.image = canvas), (t.needsUpdate = true));
  };
  let plainNow = false;
  const setPlain = (plain: boolean) => {
    const appeared: Collider[] = [];
    if (plain === plainNow) return appeared;
    plainNow = plain;
    for (const o of gitOnly.objects) o.visible = !plain;
    for (const it of gitOnly.spots) it.off = plain;
    for (const c of gitOnly.colliders) {
      const i = colliders.indexOf(c);
      if (plain && i >= 0) colliders.splice(i, 1);
      else if (!plain && i < 0) void (colliders.push(c), appeared.push(c));
    }
    return appeared;
  };
  const setLevel = (index: number, count: number) => {
    const drop = index * STOREY;
    ground.position.y = -drop;
    for (const g of groundBase) {
      if (g.top <= 50) g.c.top = g.top - drop;
      g.c.bottom = g.bottom - drop;
    }
    void ((night.street = streetBelow(index)), (exit.door.y = -drop), (exit.door.locked = index > 0), (plug.group.visible = index > 0));
    const i = colliders.indexOf(plug.collider);
    if (index > 0 && i < 0) colliders.push(plug.collider);
    else if (index === 0 && i >= 0) colliders.splice(i, 1);
    tower.set(index, count);
  };
  setLevel(0, 1);
  const update = (t: number, dt: number, people: Iterable<{ x: number; y: number; z: number }>) => {
    for (let i = 0; i < doors.length; i++) {
      const d = doors[i];
      let isNear = false;
      if (!d.locked)
        for (const p of people)
          if (Math.abs(p.y - d.y) < 1.6 && Math.hypot(p.x - d.x, p.z - d.z) < 2.4) {
            isNear = true;
            break;
          }
      const want = isNear ? 1 : 0;
      if (d.open === want) continue;
      void ((d.open = want > d.open ? Math.min(1, d.open + dt * 2.5) : Math.max(0, d.open - dt * 1.6)), d.show(d.open));
    }
    void (syncTaskChairs(), elevator.update(dt), gong.update(dt));
    for (const d of dressing) d.update(t, dt);
  };
  const occupants = [...desks].flatMap(([id, d]): THREE.Object3D[] => (beanbags.has(id) ? [d.group] : [d.laptopAnchor, d.seatAnchor, d.stage]));
  const freezeStatics = (extraDynamicSubtrees: readonly THREE.Object3D[] = []) => {
    group.updateMatrixWorld(true);
    const dynamicSubtrees = new Set<THREE.Object3D>([
      ...extraDynamicSubtrees,
      stack.group,
      tower.group,
      elevator.group,
      gong.group,
      jukebox.group,
      shelf.group,
      exit.group,
      bossChair,
      bossLaptopAnchor,
      ...occupants,
      ...[...desks.values()].map((d) => d.chair),
    ]);
    const dynamicSelfOnly = new Set<THREE.Object3D>([group, ground]);
    const visit = (node: THREE.Object3D) => {
      if (dynamicSubtrees.has(node) || node.userData.dynamicSubtree || node.name === 'factory-floor') return;
      if (!dynamicSelfOnly.has(node)) void (node.updateMatrix(), (node.matrixAutoUpdate = false));
      const children = node.children;
      for (let i = 0; i < children.length; i++) visit(children[i]);
    };
    visit(group);
  };
  // Called after shader warmup so bakeRoomLight and captureReflections keep their exact caster set.
  const freezePostWarmup = () => {
    group.updateMatrixWorld(true);
    const freezeTree = (root: THREE.Object3D, keepSelf = new Set<THREE.Object3D>(), skipNode?: (n: THREE.Object3D) => boolean) => {
      const visit = (node: THREE.Object3D) => {
        if (node.userData.dynamicSubtree || skipNode?.(node)) return;
        if (!keepSelf.has(node)) void (node.updateMatrix(), (node.matrixAutoUpdate = false));
        const children = node.children;
        for (let i = 0; i < children.length; i++) visit(children[i]);
      };
      visit(root);
    };
    freezeTree(shelf.group);
    freezeTree(jukebox.group, undefined, (n) => n instanceof THREE.Sprite);
    freezeTree(gong.group);
    const doorPanels = new Set<THREE.Object3D>();
    for (const name of ['elevator-panel-left', 'elevator-panel-right']) {
      const panel = elevator.group.getObjectByName(name);
      if (panel) doorPanels.add(panel);
    }
    freezeTree(elevator.group, doorPanels);
    const rackFrame = group.getObjectByName('droid-rack-frame');
    if (rackFrame) freezeTree(rackFrame);
    for (const chair of [bossChair, ...[...desks.values()].map((d) => d.chair)]) {
      if (chair.children.length === 0) void (chair.updateMatrix(), (chair.matrixAutoUpdate = false));
    }
    for (const anchor of [bossLaptopAnchor, ...[...desks.values()].flatMap((d) => [d.laptopAnchor, d.seatAnchor, d.stage])]) {
      void (anchor.updateMatrix(), (anchor.matrixAutoUpdate = false));
    }
  };
  return {
    group,
    colliders,
    interactables,
    desks,
    setBeanbags,
    occupants,
    boardMeshes,
    tvScreen,
    bossChair,
    bossLaptopAnchor,
    machineScreen,
    fleetScreen,
    proxyScreen,
    fixtures: () => fixtures,
    mission,
    elevator,
    gong,
    jukebox,
    setShelfWiki: shelf.setWiki,
    setShelfModel: shelf.setModel,
    stack,
    setProjectName,
    setLook,
    setPlain,
    setLevel,
    night,
    freezeStatics,
    freezePostWarmup,
    update,
  };
}
function buildGlassRoom(group: THREE.Group, colliders: Collider[], doors: Door[], night: NightParts): MissionMounts {
  const R = GLASS_ROOM;
  const H = R.height;
  const T = 0.1;
  const frameMat = toon('#21434b', { finish: 'satin' });
  const walls = new THREE.Group();
  const bar = (w: number, h: number, d: number, x: number, y: number, z: number) => walls.add(mesh(box(w, h, d), frameMat, x, y, z));
  const run = (axis: 'x' | 'z', a: number, b: number, at: number, pane = 2.2) => {
    const len = b - a;
    const n = Math.max(1, Math.round(len / pane));
    for (let i = 0; i < n; i++) {
      const g = glassPane(len / n, H);
      const u = a + (i + 0.5) * (len / n);
      if (axis === 'x') g.position.set(u, H / 2, at);
      else void (g.position.set(at, H / 2, u), (g.rotation.y = Math.PI / 2));
      walls.add(g);
    }
    for (let i = 0; i <= n; i++) {
      const u = a + i * (len / n);
      if (axis === 'x') bar(0.08, H, T + 0.04, u, H / 2, at);
      else bar(T + 0.04, H, 0.08, at, H / 2, u);
    }
    for (const y of [0.05, H - 0.05])
      if (axis === 'x') bar(len, 0.1, T + 0.06, (a + b) / 2, y, at);
      else bar(T + 0.06, 0.1, len, at, y, (a + b) / 2);
    colliders.push(axis === 'x' ? { minX: a, maxX: b, minZ: at - T / 2, maxZ: at + T / 2, top: H } : { minX: at - T / 2, maxX: at + T / 2, minZ: a, maxZ: b, top: H });
  };
  void (run('x', R.minX, R.door.x0, R.minZ), run('x', R.door.x1, R.maxX, R.minZ), run('z', R.minZ, R.maxZ, R.minX), bar(R.door.x1 - R.door.x0, 0.1, T + 0.06, (R.door.x0 + R.door.x1) / 2, 2.3, R.minZ));
  group.add(mergeByMaterial(walls));
  const dx = (R.door.x0 + R.door.x1) / 2;
  const half = (R.door.x1 - R.door.x0) / 2;
  const alu = toon('#e9b671', { finish: 'brass' });
  const leaves: [THREE.Group, number][] = [];
  for (const side of [-1, 1]) {
    const parts = new THREE.Group();
    const h = 2.25;
    for (const y of [0.04, h - 0.04]) parts.add(mesh(box(half, 0.07, 0.04), alu, 0, y, 0));
    for (const x of [-half / 2 + 0.03, half / 2 - 0.03]) parts.add(mesh(box(0.06, h, 0.04), alu, x, h / 2, 0));
    const pane = glassPane(half - 0.12, h - 0.14);
    void ((pane.position.y = h / 2), parts.add(pane), parts.add(mesh(box(0.03, 0.4, 0.07), toon(PALETTE.brushed), -side * (half / 2 - 0.1), 1.05, 0)));
    const leaf = mergeByMaterial(parts);
    const x0 = dx + (side * half) / 2;
    void (leaf.position.set(x0, 0, R.minZ - T / 2 - 0.04), (leaf.userData.dynamicSubtree = true), group.add(leaf), leaves.push([leaf, x0]));
  }
  doors.push({
    x: dx,
    y: 0,
    z: R.minZ,
    open: 0,
    show: (k) => {
      const e = k * k * (3 - 2 * k);
      for (const [leaf, x0] of leaves) leaf.position.x = x0 + Math.sign(x0 - dx) * e * (half - 0.06);
    },
  });
  const label = textPlane('MISSION CONTROL', { bg: '#0a0a0a', color: '#eeeeee', border: '#2f2f2f', size: 56 });
  void (label.scale.multiplyScalar(0.62), label.position.set(dx, 2.52, R.minZ - 0.07), (label.rotation.y = Math.PI), group.add(label));
  const slab = new THREE.Group();
  const top = GLASS_ROOM_TABLE;
  slab.add(mesh(roundedBox(top.width, 0.06, top.depth, 0.02), toon('#808080'), 0, top.height - 0.03, 0));
  slab.add(mesh(box(top.width - 0.5, 0.004, 0.014), toon(PALETTE.accent, { emissive: PALETTE.accent }), 0, top.height + 0.001, 0));
  for (const sx of [-1, 1]) {
    slab.add(mesh(box(0.16, top.height - 0.08, 0.5), toon('#6a6a6a'), sx * (top.width / 2 - 0.7), (top.height - 0.08) / 2 + 0.02, 0));
    slab.add(mesh(box(0.9, 0.04, 0.6), toon(PALETTE.deskLeg), sx * (top.width / 2 - 0.7), 0.02, 0));
  }
  const table = mergeByMaterial(slab);
  void ((table.name = 'conference-table'), table.position.set(top.x, 0, top.z), group.add(table));
  colliders.push({ minX: top.x - top.width / 2, maxX: top.x + top.width / 2, minZ: top.z - top.depth / 2, maxZ: top.z + top.depth / 2, top: top.height });
  GLASS_ROOM_CHAIRS.forEach((def, i) => {
    const ch = chair(PALETTE.chairs[i % PALETTE.chairs.length]);
    const at = deskSeat(def);
    void (ch.position.set(at.x, 0, at.z), (ch.rotation.y = def.rotY), group.add(ch));
  });
  const head = MISSION_HEAD;
  const plinth = new THREE.Group();
  plinth.add(mesh(new THREE.CylinderGeometry(head.radius, head.radius + 0.03, head.height, 32), toon('#3a3a3a'), 0, head.height / 2, 0));
  plinth.add(mesh(new THREE.CylinderGeometry(head.radius - 0.04, head.radius - 0.04, 0.012, 32), toon('#5a5a5a'), 0, head.height + 0.006, 0));
  const pedestal = mergeByMaterial(plinth);
  void ((pedestal.name = 'mission-plinth'), pedestal.position.set(head.x, 0, head.z), group.add(pedestal));
  const pr = head.radius * 0.8;
  colliders.push({ minX: head.x - pr, maxX: head.x + pr, minZ: head.z - pr, maxZ: head.z + pr, top: head.height });
  colliders.push({ minX: head.x - pr, maxX: head.x + pr, minZ: head.z - pr, maxZ: head.z + pr, top: 1.4, fence: true });
  const screen = (width: number, height: number, x: number, y: number, z: number, rotY: number) => {
    const { group: frame, face } = wallBoard(width, height, PALETTE.steel);
    return (face.material as THREE.MeshBasicMaterial).color.setScalar(0.62), frame.position.set(x, y, z), (frame.rotation.y = rotY), group.add(frame), face as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  };
  const b = GLASS_ROOM_BOARD;
  const board = screen(b.width, b.height, b.x, b.y, b.z, Math.PI);
  const r = MISSION_ROSTER;
  const roster = screen(r.width, r.height, r.x, r.y, r.z, -Math.PI / 2);
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.96), screenMaterial({ color: new THREE.Color().setScalar(0.62) }));
  void (sign.position.set((R.minX + R.door.x0) / 2 + 0.01, 1.45, R.minZ - T / 2 - 0.03), (sign.rotation.y = Math.PI), group.add(sign));
  const plate = mesh(roundedBox(0.66, 1.03, 0.03, 0.01), toon(PALETTE.ink), sign.position.x, sign.position.y, R.minZ - T / 2 - 0.012);
  group.add(plate);
  const recessed = new THREE.Group();
  const lit = overheadLit(night);
  for (const dx of [-0.95, 0.95]) void (recessed.add(mesh(box(1.5, 0.03, 0.24), toon('#727272'), top.x + dx, H - 0.012, top.z)), recessed.add(mesh(box(1.4, 0.02, 0.14), lit, top.x + dx, H - 0.03, top.z)));
  return group.add(mergeByMaterial(recessed)), { board, roster, sign };
}
function createLooks(): Looks {
  const looks: Looks = { wall: toonUnique(PALETTE.wall), trim: toonUnique(PALETTE.wallTrim), slabs: [] };
  looks.wall.color.multiplyScalar(2.35);
  return (looks.wall.userData.wallContact = true), looks;
}
