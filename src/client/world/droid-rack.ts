import type * as THREE from 'three';
import { DROID_RACK } from '../../shared/layout';
import { installProp, metalOrPaint } from './toon';
export const installDroidRack = (source: THREE.Object3D, office: THREE.Object3D) =>
  installProp(source, office, 'droid-rack-frame', 'DroidRack', (m) => metalOrPaint(m, 'RackRubber'), [(DROID_RACK.minX + DROID_RACK.maxX) / 2, 0, (DROID_RACK.minZ + DROID_RACK.maxZ) / 2]);
