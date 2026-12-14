import type * as THREE from 'three';
import { STAIRS } from '../../shared/layout';
import { installProp, metalOrPaint } from './toon';
export const installLoftStairs = (source: THREE.Object3D, office: THREE.Object3D) => installProp(source, office, 'loft-stairs', 'LoftStairs', (m) => metalOrPaint(m, 'StairSignal'), [STAIRS.fromX, 0, STAIRS.minZ]);
