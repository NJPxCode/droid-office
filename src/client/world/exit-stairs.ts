import type * as THREE from 'three';
import { EXIT_STAIRS } from '../../shared/layout';
import { installProp, metalOnly } from './toon';
export const installExitStairs = (source: THREE.Object3D, office: THREE.Object3D) => installProp(source, office, 'exit-stairs', 'ExitStairs', metalOnly, [(EXIT_STAIRS.minX + EXIT_STAIRS.maxX) / 2, 0, EXIT_STAIRS.landingZ0]);
