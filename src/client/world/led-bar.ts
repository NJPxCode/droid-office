import type * as THREE from 'three';
import { installPropMounts, metalOrPaint } from './toon';
export const installLedBarHousings = (source: THREE.Object3D, office: THREE.Object3D) => installPropMounts(source, office, 'led-bar-housing', 'LedBarHousing', (m) => metalOrPaint(m, 'BarRubber'));
