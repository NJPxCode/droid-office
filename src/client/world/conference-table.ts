import type * as THREE from 'three';
import { installProp, metalOrPaint, toon } from './toon';
export const installConferenceTable = (source: THREE.Object3D, office: THREE.Object3D) =>
  installProp(source, office, 'conference-table', 'ConferenceTable', (m) => (m.name === 'TableSignal' ? toon(m.color, { emissive: m.color }) : metalOrPaint(m, 'TableTop', 'TableRubber')));
