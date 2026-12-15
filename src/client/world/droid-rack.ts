import type * as THREE from 'three';
import { DROID_RACK } from '../../shared/layout';
import { installProp, toon } from './toon';
import { furnitureFinish } from './workbench';

function rackFinish(m: THREE.MeshStandardMaterial) {
  if (m.name === 'RackRubber') return toon(m.color, { finish: 'rubber' });
  if (m.name === 'RackHardware') return toon(m.color, { finish: 'metal' });
  return furnitureFinish(m.color, m.name === 'RackDeck' ? 'brushed' : 'powder');
}
export const installDroidRack = (source: THREE.Object3D, office: THREE.Object3D) =>
  installProp(source, office, 'droid-rack-frame', 'DroidRack', rackFinish, [(DROID_RACK.minX + DROID_RACK.maxX) / 2, 0, (DROID_RACK.minZ + DROID_RACK.maxZ) / 2]);
