import type * as THREE from 'three';
import { metalOrPaint, restyle } from './toon';
export function installWorkbenches(source: THREE.Object3D, desks: Iterable<THREE.Group>): void {
  const model = restyle(source.clone(true), (m) => metalOrPaint(m, 'BenchRubber'));
  model.name = 'workbench-model';
  for (const desk of desks) {
    const w = desk.getObjectByName('workbench');
    if (w) void (w.clear(), w.add(model.clone(true)));
  }
}
