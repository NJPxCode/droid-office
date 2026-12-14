import type * as THREE from 'three';
import { ANISOTROPY } from './texture-quality';
import { installPropMounts, toonUnique } from './toon';
export const installBoardFrames = (source: THREE.Object3D, office: THREE.Object3D) =>
  installPropMounts(source, office, 'board-frame-mount', 'board-frame', (s) => {
    const m = toonUnique(s.color, s.name === 'BoardRubber' || s.name === 'BoardSignal' ? undefined : s.metalness > 0.5 ? 'metal' : 'paint');
    void ((m.map = s.map), (m.normalMap = s.normalMap), m.normalScale.copy(s.normalScale));
    for (const t of [m.map, m.normalMap]) if (t) t.anisotropy = ANISOTROPY;
    return m;
  });
