import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { before } from 'node:test';
import { Box3, type BufferGeometry, InstancedMesh, Matrix4, Mesh, type Object3D, Scene, Sprite, Vector3 } from 'three';
import { BlissCast } from '../src/client/world/bliss/cast.js';
import { Chorus } from '../src/client/world/bliss/chorus.js';
import { parseWorker } from '../src/client/world/character/worker-model.js';
import { DESKS, DESK_SIZE } from '../src/shared/layout.js';

before(async () => {
  const data = await readFile(new URL('../src/client/public/props/droid-worker.glb', import.meta.url));
  await parseWorker(Uint8Array.from(data).buffer);
});

function pose(root: Object3D) {
  const matrices: number[][] = [];
  root.updateMatrixWorld(true);
  root.traverse((node) => {
    assert.ok(!(node instanceof Sprite));
    if (node instanceof Mesh) matrices.push(node.matrixWorld.toArray());
  });
  return matrices;
}

test('BLISS dancers replay the same articulated pose on a seek and land on their own platforms', () => {
  const cast = new BlissCast(['#f85f39']);
  const scene = new Scene();
  scene.add(cast.group);
  const stages = cast.group.children;
  assert.equal(stages.length, 5);
  const ground = (platform: Object3D) => {
    const bounds = new Box3();
    platform.updateMatrixWorld(true);
    platform.traverse((node) => {
      if (node instanceof Mesh && !node.material.transparent) bounds.expandByObject(node, true);
    });
    return bounds.min.y - platform.position.y;
  };
  for (const [index, platform] of stages.entries()) platform.position.y = index * 0.28;
  cast.update(7.26, 1, 0, 'jump');
  const leap = pose(cast.group);
  for (const stage of stages) assert.ok(ground(stage) > 0.4);
  for (const move of ['type', 'wave', 'dance', 'reach'] as const) {
    cast.update(18.48, 1, 0, move);
    for (const stage of stages) assert.ok(Math.abs(ground(stage)) < 0.001);
  }
  cast.update(56.3, 0.5, 1, 'float');
  for (const stage of stages) assert.ok(ground(stage) > 0.7);
  cast.update(7.26, 1, 0, 'jump');
  assert.deepEqual(pose(cast.group), leap);
  cast.dispose();
  assert.equal(scene.children.length, 0);
});

test('BLISS fans borrow the lead pose, stay on desks during lead transforms and clear the stage front', () => {
  const cast = new BlissCast([]);
  const lead = cast.group.children[0];
  const chorus = new Chorus(lead);
  const parts = new Set<BufferGeometry>();
  lead.traverse((node) => {
    if (node instanceof Mesh) parts.add(node.geometry);
  });
  const fans = chorus.group.children.filter((node): node is InstancedMesh => node instanceof InstancedMesh && parts.has(node.geometry));
  assert.ok(fans.length);
  const center = (i: number) => {
    const bounds = new Box3();
    const matrix = new Matrix4();
    for (const mesh of fans) {
      mesh.getMatrixAt(i, matrix);
      mesh.geometry.computeBoundingBox();
      bounds.union(mesh.geometry.boundingBox!.clone().applyMatrix4(matrix));
    }
    return bounds.getCenter(new Vector3());
  };
  cast.update(177, 1, 0, 'dance');
  chorus.update(177, true, false);
  assert.equal(fans[0].count, DESKS.length);
  const positions = DESKS.map((_, i) => center(i));
  cast.group.position.x = -6;
  cast.group.scale.setScalar(0.704);
  lead.rotation.y = -0.54;
  lead.scale.setScalar(5.9);
  chorus.update(177, true, false);
  DESKS.forEach((desk, i) => {
    const p = center(i);
    assert.ok(p.distanceTo(positions[i]) < 1e-5);
    assert.ok(Math.abs(desk.x - p.x) < DESK_SIZE.width / 2 && Math.abs(desk.z - p.z) < DESK_SIZE.depth / 2 && p.y > DESK_SIZE.height);
  });
  chorus.update(352, false, true);
  assert.ok(fans[0].count > DESKS.length);
  for (let i = 0; i < fans[0].count; i++) assert.ok(center(i).z < -1.6);
  let reclaimed = false;
  for (const part of parts) part.addEventListener('dispose', () => (reclaimed = true));
  chorus.dispose();
  assert.equal(reclaimed, false);
  cast.dispose();
  assert.equal(reclaimed, true);
});
