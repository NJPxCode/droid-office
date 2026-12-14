import type * as THREE from 'three';
import { installPropMounts, metalOrPaint } from './toon';
export const installHighBayLamps = (source: THREE.Object3D, office: THREE.Object3D) => installPropMounts(source, office, 'high-bay-lamp', 'HighBayLamp', (m) => metalOrPaint(m, 'BayRubber'));
