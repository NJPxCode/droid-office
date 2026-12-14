import type * as THREE from 'three';
import { installProp, metalOrPaint } from './toon';
export const installBalconyTable = (source: THREE.Object3D, office: THREE.Object3D) => installProp(source, office, 'balcony-table', 'BalconyTable', (m) => metalOrPaint(m, 'BistroRubber'));
