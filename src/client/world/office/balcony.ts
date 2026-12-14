import * as THREE from 'three';
import { BALCONY, SLAB, STREET_Y } from '../../../shared/layout';
import { bulb, type NightParts } from '../outside';
import { mergeByMaterial, mesh, roundedBox, toon } from '../toon';
import { box, floorTexture, glassPane, PALETTE, seatable } from './materials';
import type { Collider, Interactable } from './types';
function stringLights(a: THREE.Vector3, b: THREE.Vector3, sag: number, bulbs: [string, THREE.Material][], night: NightParts): THREE.Group {
  const mid = a.clone().add(b).multiplyScalar(0.5);
  mid.y -= sag * 2;
  const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
  const g = new THREE.Group();
  g.add(mesh(new THREE.TubeGeometry(curve, 24, 0.012, 4), toon(PALETTE.ink), 0, 0, 0));
  const n = Math.max(2, Math.round(curve.getLength() / 0.5));
  for (let i = 1; i < n; i++) {
    const p = curve.getPoint(i / n);
    const [color, mat] = bulbs[i % bulbs.length];
    void (g.add(mesh(new THREE.SphereGeometry(0.055, 8, 6), mat, p.x, p.y - 0.06, p.z)), night.halos.push({ at: new THREE.Vector3(p.x, p.y - 0.06, p.z), size: 0.55, color }));
  }
  return mergeByMaterial(g);
}
export function buildBalcony(group: THREE.Group, colliders: Collider[], interactables: Interactable[], night: NightParts) {
  const { minX, maxX, minZ, maxZ } = BALCONY;
  const w = maxX - minX;
  const d = maxZ - minZ;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const parts = new THREE.Group();
  parts.add(mesh(box(w, SLAB - 0.01, d), toon(PALETTE.steel), cx, -SLAB / 2 - 0.005, cz));
  const deck = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshToonMaterial({ map: floorTexture(w, d), color: '#e6e6e6', gradientMap: (toon('#fff') as THREE.MeshToonMaterial).gradientMap }));
  void ((deck.rotation.x = -Math.PI / 2), deck.position.set(cx, 0.002, cz), group.add(deck), colliders.push({ minX, maxX, minZ, maxZ, bottom: -SLAB, top: 0 }));
  const railH = 1.05;
  const ink = toon(PALETTE.deskLeg);
  const wood = toon(PALETTE.wood);
  const capRail = toon(PALETTE.ink);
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
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      parts.add(mesh(box(0.06, railH, 0.06), ink, x0 + (x1 - x0) * t, railH / 2, z0 + (z1 - z0) * t));
    }
    const rail = mesh(alongX ? box(len + 0.1, 0.06, 0.1) : box(0.1, 0.06, len + 0.1), capRail, (x0 + x1) / 2, railH + 0.02, (z0 + z1) / 2);
    parts.add(rail);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const pane = glassPane(len / n - 0.1, railH - 0.2);
      void (pane.position.set(x0 + (x1 - x0) * t, (railH - 0.2) / 2 + 0.08, z0 + (z1 - z0) * t), (pane.rotation.y = alongX ? 0 : Math.PI / 2), parts.add(pane));
    }
    colliders.push({ minX: Math.min(x0, x1) - 0.05, maxX: Math.max(x0, x1) + 0.05, minZ: Math.min(z0, z1) - 0.05, maxZ: Math.max(z0, z1) + 0.05, bottom: -SLAB, top: 99 });
  }
  const poleH = 2.7;
  const sw = new THREE.Vector3(minX + inset, poleH, maxZ - inset);
  const se = new THREE.Vector3(maxX - inset, poleH, maxZ - inset);
  for (const p of [sw, se]) parts.add(mesh(new THREE.CylinderGeometry(0.035, 0.035, poleH - railH, 6), ink, p.x, (poleH + railH) / 2, p.z));
  const bulbs = ['#ffd9a0', '#ffd9a0', '#ffd9a0', '#ef6f2e'].map((c): [string, THREE.Material] => [c, bulb(night, c, 0.4)]);
  void (parts.add(stringLights(sw, se, 0.35, bulbs, night)), parts.add(stringLights(sw, new THREE.Vector3(-6.5, 3.5, minZ + 0.02), 0.3, bulbs, night)));
  parts.add(stringLights(new THREE.Vector3(-6.5, 3.5, minZ + 0.02), se, 0.35, bulbs, night));
  for (const x of [cx - 3.2, cx + 3.2]) night.lamps.push({ x, y: 2.4, z: cz, reach: 5.5, color: '#ffc9a6', power: 2.4 });
  const bench = new THREE.Group();
  void ((bench.name = 'balcony-bench'), bench.add(mesh(roundedBox(2, 0.08, 0.46, 0.05), wood, 0, 0.45, 0)), bench.add(mesh(box(2, 0.32, 0.06), wood, 0, 0.78, -0.2)));
  for (const sx of [-0.85, 0.85]) bench.add(mesh(box(0.06, 0.45, 0.4), ink, sx, 0.22, 0));
  void (bench.position.set(-9, 0, minZ + 0.3), group.add(bench), colliders.push({ minX: -10, maxX: -8, minZ, maxZ: minZ + 0.55, top: 0.49 }), seatable(bench, 'bench', 1.6, interactables));
  const tx = 0.2;
  const tz = cz + 0.2;
  const table = new THREE.Group();
  void ((table.name = 'balcony-table'), table.add(mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.04, 20), toon('#727272'), 0, 0.74, 0)), table.add(mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.7, 8), ink, 0, 0.37, 0)));
  void (table.add(mesh(new THREE.CylinderGeometry(0.25, 0.28, 0.04, 16), ink, 0, 0.02, 0)), table.position.set(tx, 0, tz), group.add(table));
  colliders.push({ minX: tx - 0.4, maxX: tx + 0.4, minZ: tz - 0.4, maxZ: tz + 0.4, top: 0.77 });
  for (const sx of [-1, 1]) {
    const x = tx + sx * 0.8;
    const stool = new THREE.Group();
    const seatColor = PALETTE.chairs[sx < 0 ? 0 : 3];
    void ((stool.name = sx < 0 ? 'balcony-stool-1' : 'balcony-stool-2'), (stool.userData.seatColor = seatColor), stool.add(mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.06, 16), toon(seatColor), 0, 0.46, 0)));
    void (stool.add(mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.44, 6), ink, 0, 0.22, 0)), stool.add(mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.03, 12), ink, 0, 0.015, 0)), stool.position.set(x, 0, tz));
    void (group.add(stool), colliders.push({ minX: x - 0.2, maxX: x + 0.2, minZ: tz - 0.2, maxZ: tz + 0.2, top: 0.49 }), seatable(stool, sx < 0 ? 'stool-1' : 'stool-2', 0.9, interactables));
  }
  group.add(mergeByMaterial(parts));
}
export function buildBalconyPosts(group: THREE.Group, colliders: Collider[]) {
  const { minX, maxX, maxZ } = BALCONY;
  const postH = -SLAB - STREET_Y;
  for (const x of [minX + 0.25, maxX - 0.25]) {
    group.add(mesh(new THREE.CylinderGeometry(0.12, 0.12, postH, 12), toon(PALETTE.steel), x, STREET_Y + postH / 2, maxZ - 0.25));
    colliders.push({ minX: x - 0.14, maxX: x + 0.14, minZ: maxZ - 0.39, maxZ: maxZ - 0.11, bottom: STREET_Y, top: -SLAB });
  }
}
