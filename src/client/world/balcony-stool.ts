import type * as THREE from 'three';
import { restyle, toon } from './toon';
export function installBalconyStools(source: THREE.Object3D, office: THREE.Object3D): number {
  const part = source.getObjectByName('BalconyStool');
  if (!part) return 0;
  const shared = new Map<THREE.Material, THREE.Material>();
  let count = 0;
  for (const id of [1, 2]) {
    const stool = office.getObjectByName(`balcony-stool-${id}`);
    if (!stool) continue;
    const local = new Map<THREE.Material, THREE.Material>();
    const color = typeof stool.userData.seatColor === 'string' ? stool.userData.seatColor : null;
    const model = restyle(
      part.clone(true),
      (s) => {
        const isSeat = s.name === 'StoolSeat';
        const c = isSeat ? local : shared;
        let m = c.get(s);
        if (!m) c.set(s, (m = toon(isSeat && color ? color : s.color, s.metalness > 0.5 ? { finish: 'metal' } : s.name === 'StoolShell' ? { finish: 'paint' } : {})));
        return m;
      },
      new Map(),
    );
    void (stool.clear(), stool.add(model), count++);
  }
  return count;
}
