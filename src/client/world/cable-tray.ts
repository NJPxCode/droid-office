import type * as THREE from 'three';
import { ANISOTROPY } from './texture-quality';
import { installPropMounts, toonUnique } from './toon';
export const installCableTrays = (source: THREE.Object3D, office: THREE.Object3D) =>
  installPropMounts(source, office, 'cable-tray-mount', 'cable-tray', (s) => {
    const m = toonUnique(s.color, s.name === 'TrayCable' || s.name === 'TraySignal' ? undefined : s.metalness > 0.5 ? 'metal' : 'paint');
    if ((m.map = s.map)) m.map.anisotropy = ANISOTROPY;
    return m;
  });
