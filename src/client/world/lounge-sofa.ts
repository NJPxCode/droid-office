import type * as THREE from 'three';
import { installProp, metalOnly } from './toon';
import { furnitureFinish } from './workbench';
export const installLoungeSofa = (source: THREE.Object3D, office: THREE.Object3D) => installProp(source, office, 'lounge-sofa', 'LoungeSofa', (m) => (/Fabric|Pillow/.test(m.name) ? furnitureFinish(m.color, 'fabric') : metalOnly(m)));
