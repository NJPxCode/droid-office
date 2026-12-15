import type * as THREE from 'three';
import { installProp } from './toon';
import { casework } from './workbench';
export const installExecutiveDesk = (source: THREE.Object3D, office: THREE.Object3D) => installProp(source, office, 'executive-desk', 'ExecutiveDesk', casework);
