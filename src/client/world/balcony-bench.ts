import type * as THREE from 'three';
import { installProp, metalOnly } from './toon';
export const installBalconyBench = (source: THREE.Object3D, office: THREE.Object3D) => installProp(source, office, 'balcony-bench', 'BalconyBench', metalOnly);
