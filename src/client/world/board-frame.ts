import * as THREE from 'three';
import { ANISOTROPY } from './texture-quality';
import { installPropMounts, toon, toonUnique } from './toon';
import { furnitureFinish } from './workbench';

export function finishDisplay(frame: THREE.Object3D) {
  const housing = furnitureFinish('#415463', 'brushed');
  frame.traverse((child) => {
    if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshToonMaterial) child.material = housing;
  });
}

export const installBoardFrames = (source: THREE.Object3D, office: THREE.Object3D) =>
  installPropMounts(source, office, 'board-frame-mount', 'board-frame', (s) => {
    if (s.name === 'BoardSignal') return toon(s.color, { emissive: '#ff6616' });
    if (s.name === 'BoardRubber') return toon(s.color, { finish: 'rubber' });
    const steel = s.name === 'BoardSteel';
    const m = toonUnique(steel ? '#ffce88' : '#7a98b3', steel ? 'metal' : 'paint');
    void ((m.map = s.map), (m.normalMap = s.normalMap), m.normalScale.copy(s.normalScale));
    for (const t of [m.map, m.normalMap]) if (t) t.anisotropy = ANISOTROPY;
    return m;
  });
