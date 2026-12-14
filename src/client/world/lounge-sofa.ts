import type * as THREE from 'three';
import { installProp, metalOnly } from './toon';
export const installLoungeSofa = (source: THREE.Object3D, office: THREE.Object3D) => installProp(source, office, 'lounge-sofa', 'LoungeSofa', metalOnly);
