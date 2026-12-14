import type * as THREE from 'three';
import { metalOnly, restyle } from './toon';
export function installTaskChairs(source: THREE.Object3D, chairs: Iterable<THREE.Group>): void {
  const model = restyle(source.clone(true), metalOnly);
  model.name = 'task-chair';
  for (const chair of chairs) void (chair.clear(), chair.add(model.clone(true)));
}
