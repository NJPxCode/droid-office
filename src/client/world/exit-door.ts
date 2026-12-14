import type * as THREE from 'three';
import { installProp, metalOrPaint } from './toon';
export const installExitDoor = (source: THREE.Object3D, office: THREE.Object3D) => installProp(source, office, 'exit-door-hardware', 'ExitDoorLeaf', (m) => metalOrPaint(m, 'DoorRubber'));
