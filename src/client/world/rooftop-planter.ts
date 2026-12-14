import * as THREE from 'three';
import { FLOOR } from '../../shared/layout';
import type { Collider } from './office';
import { ANISOTROPY } from './texture-quality';
import { box, mesh, restyle, toon, toonUnique } from './toon';
const ROOF_PLANTER = { width: 2.4, depth: 0.8, basinHeight: 0.64 } as const;
const ROOF_PLANTERS = [...[-12, -4, 4, 12].map((x) => ({ x, z: FLOOR.maxZ - 1.7, rotY: 0 })), { x: FLOOR.minX + 1.6, z: 3, rotY: Math.PI / 2 }, { x: FLOOR.maxX - 1.6, z: 3, rotY: Math.PI / 2 }];
export function buildRoofPlanters(colliders: Collider[]): THREE.Group {
  const group = new THREE.Group();
  group.name = 'rooftop-planters';
  const { width, depth, basinHeight } = ROOF_PLANTER;
  for (const [index, p] of ROOF_PLANTERS.entries()) {
    const mount = new THREE.Group();
    void ((mount.name = `rooftop-planter-${index}`), mount.position.set(p.x, 0, p.z), (mount.rotation.y = p.rotY));
    mount.add(box(width, basinHeight, depth, toon('#8c9087'), 0, basinHeight / 2, 0), box(width - 0.16, 0.025, depth - 0.16, toon('#28261d'), 0, basinHeight, 0));
    for (const x of [-0.8, -0.4, 0, 0.4, 0.8]) mount.add(mesh(new THREE.ConeGeometry(0.18, 0.65, 5), toon('#738659'), x, basinHeight + 0.32, 0));
    group.add(mount);
    const hw = (Math.abs(Math.cos(p.rotY)) * width + Math.abs(Math.sin(p.rotY)) * depth) / 2;
    const hd = (Math.abs(Math.sin(p.rotY)) * width + Math.abs(Math.cos(p.rotY)) * depth) / 2;
    colliders.push({ minX: p.x - hw, maxX: p.x + hw, minZ: p.z - hd, maxZ: p.z + hd, bottom: 0, top: basinHeight });
  }
  return group;
}
export function installRoofPlanters(source: THREE.Object3D, root: THREE.Object3D): boolean {
  const mounts = root.getObjectByName('rooftop-planters')?.children;
  if (!mounts || mounts.length !== ROOF_PLANTERS.length) return false;
  const originals = new Set<THREE.MeshStandardMaterial>();
  let unsupported = false;
  source.traverse((o) => {
    if (o instanceof THREE.Mesh)
      for (const s of Array.isArray(o.material) ? o.material : [o.material])
        if (s instanceof THREE.MeshStandardMaterial) originals.add(s);
        else unsupported = true;
  });
  const required = ['PlanterConcrete', 'PlanterSteel', 'PlanterSoil', 'PlanterSage', 'PlanterEvergreen', 'PlanterSeedheads'];
  if (unsupported || required.some((n) => ![...originals].some((m) => m.name === n && (n !== 'PlanterConcrete' || m.map)))) return false;
  const cache = new Map<THREE.Material, THREE.Material>();
  for (const s of originals) {
    const m = toonUnique(s.color, s.name === 'PlanterSteel' ? 'metal' : undefined);
    if ((m.map = s.map)) m.map.anisotropy = ANISOTROPY;
    m.name = s.name;
    if (['PlanterSage', 'PlanterEvergreen', 'PlanterSeedheads'].includes(s.name)) m.userData.outlineParameters = { visible: false };
    cache.set(s, m);
  }
  for (const mount of mounts) void (mount.clear(), mount.add(restyle(source.clone(true), (s) => cache.get(s)!, cache)));
  return true;
}
