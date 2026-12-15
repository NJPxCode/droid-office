import type * as THREE from 'three';
import { installProp } from './toon';
import { casework } from './workbench';
export const installConferenceTable = (source: THREE.Object3D, office: THREE.Object3D) => installProp(source, office, 'conference-table', 'ConferenceTable', casework);
