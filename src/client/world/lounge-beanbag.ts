import * as THREE from 'three';
import { SEATING_BY_ID } from '../../shared/layout';
import { metalOnly, restyle, toon } from './toon';
export function buildLoungeBeanbag(id: string, color: THREE.ColorRepresentation): THREE.Group {
  const seat = SEATING_BY_ID.get(id)!;
  const bag = new THREE.Group();
  void ((bag.name = id), bag.position.set(seat.x, seat.y, seat.z), (bag.rotation.y = seat.rotY), (bag.userData.fabricColor = color));
  const fallback = new THREE.Mesh(new THREE.SphereGeometry(0.6, 14, 10), toon(color));
  return (fallback.position.y = 0.35), (fallback.scale.y = 0.6), bag.add(fallback), bag;
}
export function installLoungeBeanbags(source: THREE.Object3D, office: THREE.Object3D): number {
  const part = source.getObjectByName('LoungeBeanbag');
  if (!part) return 0;
  const shared = new Map<THREE.Material, THREE.Material>();
  let installed = 0;
  for (const id of ['lounge-beanbag-1', 'lounge-beanbag-2']) {
    const bag = office.getObjectByName(id);
    if (!bag) continue;
    const fabric = new Map<THREE.Material, THREE.Material>();
    const model = restyle(
      part.clone(true),
      (s) => {
        const c = s.name === 'BeanFabric' ? fabric : shared;
        let m = c.get(s);
        if (!m) c.set(s, (m = s.name === 'BeanFabric' ? toon(bag.userData.fabricColor ?? s.color, { finish: 'fabric' }) : metalOnly(s)));
        return m;
      },
      new Map(),
    );
    void (bag.clear(), bag.add(model), installed++);
  }
  return installed;
}
