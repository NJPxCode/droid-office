import type * as THREE from 'three';
import { installProp, metalOnly } from './toon';
export const installLoftCouch = (source: THREE.Object3D, office: THREE.Object3D) => installProp(source, office, 'loft-couch', 'LoftCouch', metalOnly);
