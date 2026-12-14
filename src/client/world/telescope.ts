import * as THREE from 'three';
import { metalOrPaint, restyle } from './toon';
export function installTelescope(source: THREE.Object3D, office: THREE.Object3D): boolean {
  const [stand, tube, standSrc, opticsSrc] = [office.getObjectByName('telescope-stand'), office.getObjectByName('telescope-tube'), source.getObjectByName('TelescopeStand'), source.getObjectByName('TelescopeOptics')];
  if (!stand || !tube || !standSrc || !opticsSrc) return false;
  const cache = new Map<THREE.Material, THREE.Material>();
  const map = (s: THREE.MeshStandardMaterial): THREE.Material => (s.name === 'ScopeLens' ? new THREE.MeshBasicMaterial({ color: s.color, transparent: true, opacity: 0.8 }) : metalOrPaint(s, 'ScopeRubber', 'ScopeSignal'));
  const optics = restyle(opticsSrc.clone(true), map, cache);
  return (optics.position.y -= 1.08), stand.clear(), stand.add(restyle(standSrc.clone(true), map, cache)), tube.clear(), tube.add(optics), true;
}
