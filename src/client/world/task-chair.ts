import type * as THREE from 'three';
import { restyle, toon } from './toon';
import { furnitureFinish } from './workbench';
export function installTaskChairs(source: THREE.Object3D, chairs: Iterable<THREE.Group>): void {
  const model = restyle(source.clone(true), (m) => {
    if (m.name === 'ChairFabric') return furnitureFinish(m.color, 'fabric');
    if (m.name === 'ChairShell') return furnitureFinish(m.color, 'powder');
    if (m.name === 'ChairStitch') return toon(m.color, { finish: 'fabric' });
    return furnitureFinish(m.color, 'brushed');
  });
  model.name = 'task-chair';
  for (const chair of chairs) void (chair.clear(), chair.add(model.clone(true)));
}
