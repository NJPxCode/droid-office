import type * as THREE from 'three';
import { installProp, toon } from './toon';
import { furnitureFinish } from './workbench';
export const installLoftCouch = (source: THREE.Object3D, office: THREE.Object3D) =>
  installProp(source, office, 'loft-couch', 'LoftCouch', (m) => {
    if (m.name === 'LoftSteel') return toon(m.color, { finish: 'metal' });
    if (m.name === 'LoftWelt' || m.name === 'LoftOrange') return toon(m.color, { finish: 'fabric' });
    return furnitureFinish(m.color, 'fabric');
  });
