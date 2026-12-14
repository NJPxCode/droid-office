import type * as THREE from 'three';
import { installProp, metalOrPaint, toon } from './toon';
export const installExecutiveDesk = (source: THREE.Object3D, office: THREE.Object3D) =>
  installProp(source, office, 'executive-desk', 'ExecutiveDesk', (m) => (m.name === 'BossSignal' ? toon(m.color, { emissive: m.color }) : metalOrPaint(m, 'BossTop', 'BossRubber')));
