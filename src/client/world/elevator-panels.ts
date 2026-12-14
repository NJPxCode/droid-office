import type * as THREE from 'three';
import { restyle, toon } from './toon';
export function installElevatorPanels(source: THREE.Object3D, elevator: THREE.Object3D): boolean {
  const pairs = ['Left', 'Right'].map((s) => ({ mount: elevator.getObjectByName(`elevator-panel-${s.toLowerCase()}`), part: source.getObjectByName(`ElevatorPanel${s}`) }));
  if (pairs.some((p) => !p.mount || !p.part)) return false;
  const cache = new Map<THREE.Material, THREE.Material>();
  for (const { mount, part } of pairs) void (mount!.clear(), mount!.add(restyle(part!.clone(true), (m) => toon(m.color, m.name === 'LiftSeal' ? {} : { finish: 'metal' }), cache)));
  return true;
}
