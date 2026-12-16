import * as THREE from 'three';
import { ELEVATOR, ELEVATOR_CAR, ELEVATOR_FRONT, FLOOR, WALL_HEIGHT } from '../../shared/layout';
import { beveledBox, mergeByMaterial, mesh, plainLabel, roundedBox, textPlane, toon } from './toon';
import { projectPanels, satin } from './office/finishes';
import type { Collider, Interactable } from './office';
const STEEL = '#384753';
const STEEL_DARK = '#141d25';
const TRIM = '#bfa385';
const DOOR = '#97abb2';
const KEY = '#1c1c1c';
const KEY_HERE = '#ee6018';
const INDICATOR = '#020202';
export type Elevator = { group: THREE.Group; colliders: Collider[]; interactable: Interactable; setOpen(open: boolean): void; readonly open: boolean; readonly settled: boolean; setSign(text: string): void; update(dt: number): void };
export function buildElevator(): Elevator {
  const { x, width, depth, wall, doorWidth, doorHeight } = ELEVATOR;
  const shell = new THREE.Group();
  const colliders: Collider[] = [];
  const minX = x - width / 2;
  const maxX = x + width / 2;
  const back = FLOOR.minZ;
  const front = ELEVATOR_FRONT;
  const midZ = (back + front) / 2;
  const steel = satin(STEEL);
  const steelDark = toon(STEEL_DARK, { finish: 'rubber' });
  const trim = toon(TRIM, { finish: 'brass' });
  for (const sx of [minX + wall / 2, maxX - wall / 2])
    void (shell.add(mesh(new THREE.BoxGeometry(wall, WALL_HEIGHT, depth), steel, sx, WALL_HEIGHT / 2, midZ)), colliders.push({ minX: sx - wall / 2, maxX: sx + wall / 2, minZ: back, maxZ: front, top: 99 }));
  const pillar = (width - doorWidth) / 2;
  for (const [x0, x1] of [
    [minX, x - doorWidth / 2],
    [x + doorWidth / 2, maxX],
  ])
    void (shell.add(mesh(new THREE.BoxGeometry(pillar, WALL_HEIGHT, wall), steel, (x0 + x1) / 2, WALL_HEIGHT / 2, front - wall / 2)), colliders.push({ minX: x0, maxX: x1, minZ: front - wall, maxZ: front, top: 99 }));
  const header = WALL_HEIGHT - doorHeight;
  shell.add(mesh(new THREE.BoxGeometry(doorWidth, header, wall), steel, x, doorHeight + header / 2, front - wall / 2));
  const frameT = 0.08;
  shell.add(mesh(beveledBox(doorWidth + frameT * 2, frameT, 0.05), trim, x, doorHeight + frameT / 2, front + 0.02));
  for (const sx of [-1, 1]) shell.add(mesh(beveledBox(frameT, doorHeight, 0.05), trim, x + sx * (doorWidth / 2 + frameT / 2), doorHeight / 2, front + 0.02));
  shell.add(mesh(new THREE.BoxGeometry(width + 0.02, 0.25, wall + 0.04), steelDark, x, 0.125, front - wall / 2));
  const inW = ELEVATOR_CAR.maxX - ELEVATOR_CAR.minX;
  const inD = ELEVATOR_CAR.maxZ - ELEVATOR_CAR.minZ;
  const carFloor = mesh(new THREE.BoxGeometry(inW, 0.02, inD), toon('#101010'), x, 0.012, (ELEVATOR_CAR.minZ + ELEVATOR_CAR.maxZ) / 2);
  shell.add(carFloor);
  for (let i = 1; i < 4; i++) shell.add(mesh(new THREE.BoxGeometry(inW, 0.024, 0.03), toon('#2a2a2a'), x, 0.013, ELEVATOR_CAR.minZ + (i * inD) / 4));
  const mirror = mesh(new THREE.PlaneGeometry(inW - 0.3, 1.5), new THREE.MeshBasicMaterial({ color: '#5d6266' }), x, 1.55, back + 0.02);
  shell.add(mirror);
  for (const [gx, gw] of [
    [-0.4, 0.14],
    [-0.15, 0.06],
  ]) {
    const glint = mesh(new THREE.PlaneGeometry(gw, 1.1), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.18 }), x + gx, 1.6, back + 0.03);
    void ((glint.rotation.z = -0.45), shell.add(glint));
  }
  const rail = (len: number, px: number, pz: number, alongX: boolean) => {
    const r = mesh(new THREE.CylinderGeometry(0.025, 0.025, len, 24), toon(DOOR, { finish: 'metal' }), px, 0.95, pz);
    void ((r.rotation.z = alongX ? Math.PI / 2 : 0), (r.rotation.x = alongX ? 0 : Math.PI / 2), shell.add(r));
  };
  void (rail(inW - 0.2, x, back + 0.08, true), rail(inD - 0.5, ELEVATOR_CAR.minX + 0.06, midZ - 0.1, false), rail(inD - 0.5, ELEVATOR_CAR.maxX - 0.06, midZ - 0.1, false));
  shell.add(mesh(new THREE.BoxGeometry(inW - 0.2, 0.06, 0.16), toon('#eeeeee', { emissive: '#d8d4cc' }), x, doorHeight + 0.35, front - wall - 0.1));
  const panelIn = new THREE.Group();
  panelIn.add(mesh(roundedBox(0.04, 0.7, 0.32, 0.02), steelDark, 0, 0, 0));
  for (let row = 0; row < 4; row++)
    for (const col of [-1, 1]) {
      const b = mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.02, 24), toon(KEY, { emissive: row === 0 && col === 1 ? KEY_HERE : '#2a2a2a' }), -0.03, 0.22 - row * 0.15, col * 0.07);
      void ((b.rotation.z = Math.PI / 2), panelIn.add(b));
    }
  void (panelIn.position.set(ELEVATOR_CAR.minX + 0.03, 1.25, front - wall - 0.35), (panelIn.rotation.y = Math.PI), shell.add(panelIn));
  const call = new THREE.Group();
  call.add(mesh(roundedBox(0.2, 0.36, 0.04, 0.01), trim, 0, 0, 0));
  const arrow = (up: boolean) => {
    const a = mesh(new THREE.ConeGeometry(0.045, 0.06, 3), toon(up ? KEY_HERE : '#3a3a3a', { emissive: up ? KEY_HERE : '#1c1c1c' }), 0, up ? 0.07 : -0.07, 0.03);
    if (!up) a.rotation.z = Math.PI;
    call.add(a);
  };
  void (arrow(true), arrow(false), call.position.set(x + doorWidth / 2 + pillar / 2, 1.2, front + 0.02), shell.add(call));
  const group = projectPanels(mergeByMaterial(shell), steel, 1.5, 1.5);
  const half = doorWidth / 2 + 0.02;
  const doorZ = front - wall - 0.03;
  const doorMat = toon(DOOR, { finish: 'metal' });
  const doors = [-1, 1].map((side) => {
    const d = new THREE.Group();
    void ((d.name = side < 0 ? 'elevator-panel-left' : 'elevator-panel-right'), d.add(mesh(new THREE.BoxGeometry(half, doorHeight - 0.02, 0.05), doorMat, 0, 0, 0)));
    void (d.add(mesh(new THREE.BoxGeometry(0.02, doorHeight - 0.1, 0.055), steelDark, (-side * half) / 2 + side * 0.01, 0, 0)), d.add(mesh(new THREE.BoxGeometry(half - 0.2, 0.05, 0.055), steelDark, 0, 0.35, 0)));
    return d.position.set(x + (side * half) / 2, doorHeight / 2, doorZ), group.add(d), { group: d, side };
  });
  const doorCollider: Collider = { minX: x - doorWidth / 2, maxX: x + doorWidth / 2, minZ: front - wall - 0.06, maxZ: front, top: 99 };
  colliders.push(doorCollider);
  let sign: ReturnType<typeof textPlane> | null = null;
  const setSign = (text: string) => {
    if (sign) void (group.remove(sign), sign.material.map?.dispose(), sign.material.dispose(), sign.geometry.dispose());
    const name = plainLabel(text);
    const kicker = /floor|lobby|roof/i.test(name) ? undefined : 'FLOOR';
    sign = textPlane(name, { bg: INDICATOR, color: '#eeeeee', size: 64, border: '#2e2e2e', index: '\u25B2', kicker });
    const { width: sw } = sign.geometry.parameters;
    void (sign.scale.multiplyScalar(Math.min(1.6, (width + 0.6) / sw)), sign.position.set(x, doorHeight + 0.75, front + 0.03), sign.updateMatrix(), (sign.matrixAutoUpdate = false), group.add(sign));
  };
  let open = false;
  let openness = 0;
  const setOpen = (v: boolean) => {
    open = v;
    if (!v) doorCollider.top = 99;
  };
  const update = (dt: number) => {
    const target = open ? 1 : 0;
    if (openness !== target) {
      openness = target > openness ? Math.min(1, openness + dt / 0.7) : Math.max(0, openness - dt / 0.6);
      const e = openness * openness * (3 - 2 * openness);
      for (const d of doors) d.group.position.x = x + (d.side * half) / 2 + d.side * e * (pillar - 0.03);
    }
    if (open && openness > 0.85) doorCollider.top = -1;
  };
  const interactable: Interactable = { kind: 'elevator', x, z: front - 0.4, radius: 1.9 };
  return (
    (group.userData.interact = interactable),
    {
      group,
      colliders,
      interactable,
      setOpen,
      get open() {
        return open;
      },
      get settled() {
        return openness === (open ? 1 : 0);
      },
      setSign,
      update,
    }
  );
}
