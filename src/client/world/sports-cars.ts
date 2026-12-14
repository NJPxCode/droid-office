import * as THREE from 'three';
import type { CarKind } from './cars';
import { withFinish } from './surface';
import { toon } from './toon';
const REQUIRED = ['CarPaint', 'CarRubber', 'CarMetal', 'CarCarbon', 'CarGlass', 'CarHeadlight', 'CarTaillight', 'CarCaliper'];
export function installSportsCars(source: THREE.Object3D, root: THREE.Object3D): boolean {
  const parked = root.getObjectByName('parked-cars');
  const fallback = parked?.getObjectByName('parked-car-fallback');
  if (!parked || !fallback) return false;
  const models = new Map<CarKind, THREE.Mesh[]>();
  for (const [kind, name] of [
    ['lambo', 'SportsWedge'],
    ['ferrari', 'SportsCoupe'],
  ] as const) {
    const meshes: THREE.Mesh[] = [];
    source.getObjectByName(name)?.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes.push(o);
    });
    if (!meshes.length || meshes.some((m) => !(m.material instanceof THREE.MeshStandardMaterial) || !m.geometry.getAttribute('position')?.count || (['CarCarbon', 'CarGlass'].includes(m.material.name) && !m.material.map))) return false;
    const names = new Set(meshes.map((m) => (m.material as THREE.Material).name));
    if (REQUIRED.some((n) => !names.has(n)) || !parked.children.some((o) => o.userData.parkedCar?.kind === kind)) return false;
    models.set(kind, meshes);
  }
  source.updateMatrixWorld(true);
  const inv = source.matrixWorld.clone().invert();
  const materials = new Map<THREE.Material, THREE.Material>();
  const materialOf = (s: THREE.MeshStandardMaterial) => {
    let m = materials.get(s);
    if (!m) {
      m = ['CarGlass', 'CarHeadlight', 'CarTaillight'].includes(s.name)
        ? new THREE.MeshBasicMaterial({ color: s.color, map: s.map, side: s.side })
        : withFinish(new THREE.MeshToonMaterial({ color: s.color, map: s.map, gradientMap: toon('#ffffff').gradientMap, side: s.side }), s.name === 'CarMetal' ? 'metal' : 'paint');
      m.name = s.name;
      m.userData.outlineParameters = { visible: false };
      materials.set(s, m);
    }
    return m;
  };
  const batches = new THREE.Group();
  batches.name = 'sports-car-models';
  for (const [kind, meshes] of models) {
    const anchors = parked.children.filter((o) => o.userData.parkedCar?.kind === kind);
    for (const part of meshes) {
      const src = part.material as THREE.MeshStandardMaterial;
      const inst = new THREE.InstancedMesh(part.geometry, materialOf(src), anchors.length);
      inst.name = `${kind}-${src.name}`;
      const local = new THREE.Matrix4().multiplyMatrices(inv, part.matrixWorld);
      for (const [i, a] of anchors.entries()) {
        a.updateMatrix();
        inst.setMatrixAt(i, new THREE.Matrix4().multiplyMatrices(a.matrix, local));
        if (src.name === 'CarPaint') inst.setColorAt(i, new THREE.Color(a.userData.parkedCar.color));
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.computeBoundingBox();
      inst.computeBoundingSphere();
      batches.add(inst);
    }
  }
  parked.add(batches);
  fallback.removeFromParent();
  fallback.traverse((o) => {
    if (o instanceof THREE.Mesh) o.geometry.dispose();
  });
  return true;
}
