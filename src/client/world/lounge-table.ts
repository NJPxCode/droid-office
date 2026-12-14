import type * as THREE from 'three';
import { installProp, metalOrPaint } from './toon';
export const installLoungeTable = (source: THREE.Object3D, office: THREE.Object3D) => installProp(source, office, 'lounge-table', 'LoungeTable', (m) => metalOrPaint(m, 'TableRubber', 'TableSignal'));
