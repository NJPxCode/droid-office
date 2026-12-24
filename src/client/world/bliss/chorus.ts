import * as THREE from 'three';
import { DESKS, DESK_SIZE } from '../../../shared/layout';
import { getWorkerMats } from '../character/worker-model';
import { seed } from './landscape';

const { sin, cos, PI } = Math;
const desks = DESKS.map((desk) => {
  // Leave the middle of each desk clear for its live laptop.
  const x = desk.x + 0.7 * Math.sign(-6 - desk.x);
  const z = desk.z + 0.09 * cos(desk.rotY);
  return { x, y: DESK_SIZE.height, z, yaw: Math.atan2(-6 - x, 6 - z) };
});
const stands = [19, 22].flatMap((count, tier) =>
  Array.from({ length: count }, (_, i) => {
    const angle = PI * ((i + 0.5) / count - 0.5);
    const radius = 6.42 + tier * 1.08;
    return { x: radius * sin(angle), y: 0.29 + tier * 0.56, z: -1.7 - radius * cos(angle), yaw: -angle * 0.78 };
  }),
);

export class Chorus {
  readonly group = new THREE.Group();
  private readonly parts: { source: THREE.Mesh; batch: THREE.InstancedMesh }[] = [];
  private readonly base = new THREE.CylinderGeometry(0.52, 0.52, 1, 16);
  private readonly risers = new THREE.Group();
  private readonly transform = new THREE.Object3D();
  private readonly local = new THREE.Matrix4();
  private readonly inverse = new THREE.Matrix4();
  private readonly slots = stands.map((_, i) => ({ matrix: new THREE.Matrix4(), size: 0.66 + seed(i) * 0.12, delay: seed(i + 50) * 0.42 + i * 0.12 }));

  constructor(private readonly leadPlatform: THREE.Object3D) {
    const mats = getWorkerMats();
    const shared = new Set(Object.values(mats));
    const colors = stands.map((_, i) => new THREE.Color().setHSL(seed(i + 100), 0.91, 0.56).multiplyScalar(0.95 + seed(i + 200)));
    const bases = new THREE.InstancedMesh(this.base, mats.DroidBlack, stands.length);
    const rims = new THREE.InstancedMesh(this.base, mats.DroidLight, stands.length);
    this.risers.add(bases, rims);
    this.group.add(this.risers);
    const t = this.transform;
    stands.forEach(({ x, y, z }, i) => {
      t.position.set(x, (y - 0.4) / 2, z);
      t.scale.set(1, y + 0.4, 1);
      t.updateMatrix();
      bases.setMatrixAt(i, t.matrix);
      t.position.y = y - 0.04;
      t.scale.set(1.01, 0.045, 1.01);
      t.updateMatrix();
      rims.setMatrixAt(i, t.matrix);
      rims.setColorAt(i, colors[i]);
    });
    leadPlatform.traverse((source) => {
      if (!(source instanceof THREE.Mesh) || source.material.transparent) return;
      // Tint the private ceramic shell with the rig's neutral paint. Leave
      // shared optics, joints and LEDs intact, including the lead's beat pulse.
      const shell = !shared.has(source.material) && source.material.userData.remasterFinish === 'ceramic';
      const batch = new THREE.InstancedMesh(source.geometry, shell ? mats.DroidLight : source.material, stands.length);
      if (shell) colors.forEach((color, i) => batch.setColorAt(i, color));
      batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      batch.frustumCulled = false;
      this.parts.push({ source, batch });
      this.group.add(batch);
    });
  }

  update(beat: number, office: boolean, soft: boolean) {
    if (!this.group.visible) return;
    const seats = office ? desks : stands;
    this.risers.visible = !office;
    const t = this.transform;
    for (let i = 0; i < seats.length; i++) {
      const { x, y, z, yaw } = seats[i];
      const { delay, size, matrix } = this.slots[i];
      const a = PI * (beat * (soft ? 0.25 : 1) - delay);
      const sway = sin(a / 2) * (soft ? 0.03 : 0.13);
      const hop = soft ? 0 : Math.max(0, sin(a)) * (size - 0.58);
      t.position.set(x, y + hop, z);
      t.rotation.set(0, yaw + sway, sway * 0.72, 'YXZ');
      t.scale.setScalar(size + (office ? 0.09 : 0));
      matrix.compose(t.position, t.quaternion, t.scale);
    }
    // Strip every stage transform (including the lead's scale and drag)
    // before reusing each joint in the independently placed fan formation.
    this.leadPlatform.updateWorldMatrix(true, true);
    this.inverse.copy(this.leadPlatform.matrixWorld).invert();
    for (const { source, batch } of this.parts) {
      this.local.multiplyMatrices(this.inverse, source.matrixWorld);
      batch.count = seats.length;
      for (let i = 0; i < seats.length; i++) batch.setMatrixAt(i, t.matrix.multiplyMatrices(this.slots[i].matrix, this.local));
      batch.instanceMatrix.needsUpdate = true;
    }
  }

  dispose() {
    this.group.removeFromParent();
    this.group.traverse((node) => {
      if (node instanceof THREE.InstancedMesh) node.dispose();
    });
    this.base.dispose();
    this.group.clear();
  }
}
