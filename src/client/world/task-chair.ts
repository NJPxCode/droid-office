import * as THREE from 'three';
import { restyle, toon } from './toon';
import { furnitureFinish } from './workbench';

type ChairBatch = {
  host: THREE.Object3D;
  hostInv: THREE.Matrix4;
  parts: { mesh: THREE.InstancedMesh; localMatrix: THREE.Matrix4 }[];
  entries: { chair: THREE.Group; lastRotY: number; lastX: number; lastY: number; lastZ: number }[];
};

const activeBatches = new Set<ChairBatch>();
const _parentLocal = new THREE.Matrix4();
const _chairLocal = new THREE.Matrix4();
const _partMatrix = new THREE.Matrix4();

function commonAncestor(nodes: readonly THREE.Object3D[]): THREE.Object3D | null {
  if (!nodes.length) return null;
  const chain: THREE.Object3D[] = [];
  for (let p = nodes[0].parent; p; p = p.parent) chain.push(p);
  for (let i = 1; i < nodes.length; i++) {
    const ancestors = new Set<THREE.Object3D>();
    for (let p = nodes[i].parent; p; p = p.parent) ancestors.add(p);
    while (chain.length && !ancestors.has(chain[0])) chain.shift();
    if (!chain.length) return null;
  }
  return chain[0] ?? null;
}

function interactOf(node: THREE.Object3D): unknown {
  for (let cur: THREE.Object3D | null = node; cur; cur = cur.parent) {
    if (cur.userData.interact !== undefined) return cur.userData.interact;
  }
  return undefined;
}

function writeChairInstance(batch: ChairBatch, index: number, chair: THREE.Group): void {
  chair.updateMatrix();
  const parent = chair.parent;
  if (parent) {
    _parentLocal.multiplyMatrices(batch.hostInv, parent.matrixWorld);
    _chairLocal.multiplyMatrices(_parentLocal, chair.matrix);
  } else {
    _chairLocal.copy(chair.matrix);
  }
  for (let p = 0; p < batch.parts.length; p++) {
    const part = batch.parts[p];
    part.mesh.setMatrixAt(index, _partMatrix.multiplyMatrices(_chairLocal, part.localMatrix));
  }
}

export function syncTaskChairs(): void {
  for (const batch of activeBatches) {
    let dirty = false;
    for (let i = 0; i < batch.entries.length; i++) {
      const entry = batch.entries[i];
      const { chair } = entry;
      if (chair.rotation.y === entry.lastRotY && chair.position.x === entry.lastX && chair.position.y === entry.lastY && chair.position.z === entry.lastZ) continue;
      entry.lastRotY = chair.rotation.y;
      entry.lastX = chair.position.x;
      entry.lastY = chair.position.y;
      entry.lastZ = chair.position.z;
      writeChairInstance(batch, i, chair);
      dirty = true;
    }
    if (dirty) for (let p = 0; p < batch.parts.length; p++) batch.parts[p].mesh.instanceMatrix.needsUpdate = true;
  }
}

export function installTaskChairs(source: THREE.Object3D, chairs: Iterable<THREE.Group>): void {
  const model = restyle(source.clone(true), (m) => {
    if (m.name === 'ChairFabric') return furnitureFinish(m.color, 'fabric');
    if (m.name === 'ChairShell') return furnitureFinish(m.color, 'powder');
    if (m.name === 'ChairStitch') return toon(m.color, { finish: 'fabric' });
    return furnitureFinish(m.color, 'brushed');
  });
  model.name = 'task-chair';
  const list = [...chairs];
  if (!list.length) return;
  const host = commonAncestor(list);
  if (host) {
    host.getObjectByName('task-chair-instances')?.removeFromParent();
    for (const existing of activeBatches) if (existing.host === host) activeBatches.delete(existing);
    void (host.updateMatrixWorld(true), model.updateMatrixWorld(true));
    const hostInv = host.matrixWorld.clone().invert();
    const group = new THREE.Group();
    group.name = 'task-chair-instances';
    // Cluster chairs by spatial bay (keeping loft chairs separate) so frustum culling skips off-screen bays.
    const clusters: { seed: THREE.Vector3; items: THREE.Group[] }[] = [];
    for (const chair of list) {
      const pos = new THREE.Vector3().setFromMatrixPosition(chair.matrixWorld);
      const found = clusters.find((c) => Math.abs(c.seed.y - pos.y) <= 1.5 && Math.hypot(c.seed.x - pos.x, c.seed.z - pos.z) <= 5.5);
      if (found) found.items.push(chair);
      else clusters.push({ seed: pos, items: [chair] });
    }
    const meshNodes: THREE.Mesh[] = [];
    model.traverse((node) => {
      if (node instanceof THREE.Mesh) meshNodes.push(node);
    });
    for (const { items } of clusters) {
      const interacts = items.map((chair) => interactOf(chair));
      const parts: ChairBatch['parts'] = [];
      for (const node of meshNodes) {
        const inst = new THREE.InstancedMesh(node.geometry, node.material, items.length);
        inst.name = node.name || 'task-chair-part';
        inst.userData.instanceInteract = interacts;
        parts.push({ mesh: inst, localMatrix: node.matrixWorld.clone() });
        group.add(inst);
      }
      const entries: ChairBatch['entries'] = items.map((chair) => {
        chair.clear();
        return { chair, lastRotY: chair.rotation.y, lastX: chair.position.x, lastY: chair.position.y, lastZ: chair.position.z };
      });
      const batch: ChairBatch = { host, hostInv, parts, entries };
      for (let i = 0; i < items.length; i++) writeChairInstance(batch, i, items[i]);
      for (const { mesh } of parts) {
        void ((mesh.instanceMatrix.needsUpdate = true), mesh.computeBoundingBox(), mesh.computeBoundingSphere());
        // Pad the combined sphere slightly so in-place Y spins stay inside frustum bounds.
        if (mesh.boundingSphere) mesh.boundingSphere.radius += 0.15;
      }
      activeBatches.add(batch);
    }
    host.add(group);
    return;
  }
  for (const chair of list) void (chair.clear(), chair.add(model.clone(true)));
}
