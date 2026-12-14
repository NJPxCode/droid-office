import * as THREE from 'three';
import { FLOOR, LADDER, WALL_HEIGHT } from '../../shared/layout';
import { mergeByMaterial, restyle, toon } from './toon';
export function installFloorLadder(source: THREE.Object3D, office: THREE.Object3D): boolean {
  const sections = [
    { name: 'main', y0: 0, y1: WALL_HEIGHT },
    { name: 'below', y0: -2.2, y1: 0 },
    { name: 'above', y0: WALL_HEIGHT, y1: WALL_HEIGHT + 2.2 },
  ].map((s) => ({ ...s, mount: office.getObjectByName(`floor-ladder-${s.name}`) }));
  const parts = ['Rail', 'Rung', 'Mount'].map((n) => source.getObjectByName(`Ladder${n}`));
  if (sections.some((s) => !s.mount) || parts.some((p) => !p)) return false;
  const cache = new Map<THREE.Material, THREE.Material>();
  const [rail, rung, bracket] = parts.map((p) => restyle(p!.clone(true), (m) => toon(m.color, { finish: 'metal' }), cache));
  const railX = FLOOR.minX + 0.16;
  for (const s of sections) {
    const model = new THREE.Group();
    for (const side of [-1, 1]) {
      const post = rail.clone(true);
      void (post.position.set(railX, s.y0, LADDER.z + (side * LADDER.width) / 2), (post.scale.y = s.y1 - s.y0), model.add(post));
    }
    for (let y = Math.ceil((s.y0 + 0.15) / 0.3) * 0.3; y < s.y1 - 0.05; y += 0.3) {
      const step = rung.clone(true);
      void (step.position.set(railX, y, LADDER.z), (step.scale.z = LADDER.width), model.add(step));
    }
    if (s.name === 'main')
      for (let y = 0.9; y < WALL_HEIGHT - 0.4; y += 1.5)
        for (const side of [-1, 1]) {
          const a = bracket.clone(true);
          void (a.position.set(railX, y, LADDER.z + (side * LADDER.width) / 2), model.add(a));
        }
    void (s.mount!.clear(), s.mount!.add(mergeByMaterial(model)));
  }
  return true;
}
