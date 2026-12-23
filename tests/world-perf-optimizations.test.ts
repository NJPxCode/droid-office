import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { buildDesk } from '../src/client/world/office/furniture.js';
import { DESKS } from '../src/shared/layout.js';
import { firstVisibleIntersection, preparePicking, visibleIntersections } from '../src/client/world/picking.js';
import { axisProbeTexture, toHalfProbeAtlas } from '../src/client/world/probe-axis.js';
import { cacheSlotUniforms, Slots } from '../src/client/world/sky/shaders.js';
import { installTaskChairs, syncTaskChairs } from '../src/client/world/task-chair.js';
import { mergeByMaterial } from '../src/client/world/toon.js';
import { installWorkbenches } from '../src/client/world/workbench.js';

test('desk copies keep their own seats, material colors, ray hits and replacement mounts', () => {
  const a = buildDesk(DESKS[0], 0);
  const b = buildDesk(DESKS[1], 1);
  a.chair.rotation.y = 1;
  a.group.getObjectByName('workbench')!.clear();
  assert.equal(b.chair.rotation.y, 0);
  assert.notEqual((a.chair.children[0] as THREE.Mesh).material, (b.chair.children[0] as THREE.Mesh).material);
  b.group.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(b.def.x, 3, b.def.z), new THREE.Vector3(0, -1, 0));
  assert.equal(firstVisibleIntersection(ray, [b.group])?.object.parent?.name, 'workbench');
});

test('merged solids above the 16-bit limit keep the last triangle pickable', () => {
  const grid = new THREE.PlaneGeometry(256, 256, 256, 256);
  const group = mergeByMaterial(new THREE.Mesh(grid, new THREE.MeshBasicMaterial()));
  const merged = (group.children[0] as THREE.Mesh).geometry;
  assert.ok(merged.index?.array instanceof Uint32Array);
  const expected = grid.toNonIndexed().getAttribute('position').array;
  const actual = merged.toNonIndexed().getAttribute('position').array;
  assert.equal(actual.length, expected.length);
  assert.equal(
    actual.findIndex((value, i) => value !== expected[i]),
    -1,
  );
  const ray = new THREE.Raycaster(new THREE.Vector3(127.9, -127.9, 1), new THREE.Vector3(0, 0, -1));
  assert.equal(firstVisibleIntersection(ray, [group])?.faceIndex, 256 * 256 * 2 - 1);
});

test('merged solids keep triangle order and distinct normals at shared corners', () => {
  const group = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial();
  const box = new THREE.BoxGeometry(2, 3, 4);
  const other = new THREE.Mesh(box, mat);
  other.position.x = 2;
  group.add(new THREE.Mesh(box, mat), other);
  const merged = (mergeByMaterial(group).children[0] as THREE.Mesh).geometry;
  const expanded = merged.toNonIndexed();
  const original = box.toNonIndexed();
  const moved = original.clone().translate(2, 0, 0);
  for (const name of ['position', 'normal']) {
    const expected = [...original.getAttribute(name).array, ...moved.getAttribute(name).array];
    assert.deepEqual([...expanded.getAttribute(name).array], expected);
  }
});

test('toHalfProbeAtlas and axisProbeTexture pack HalfFloat 3D textures accurately and clamp out-of-range values', () => {
  const width = 2;
  const height = 2;
  const depth = 28; // 7 * (2 + 2)
  const data = new Float32Array(width * height * depth * 4);
  data[0] = 1.5;
  data[1] = -0.25;
  data[2] = 99999;
  data[3] = Number.NaN;
  const atlas = toHalfProbeAtlas({ width, height, depth, data });
  assert.equal(atlas.type, THREE.HalfFloatType);
  assert.equal(atlas.format, THREE.RGBAFormat);
  const packed = atlas.image.data as Uint16Array;
  assert.equal(packed.length, data.length);
  assert.equal(THREE.DataUtils.fromHalfFloat(packed[0]), 1.5);
  assert.equal(THREE.DataUtils.fromHalfFloat(packed[1]), -0.25);
  assert.equal(THREE.DataUtils.fromHalfFloat(packed[2]), 65504);
  assert.equal(THREE.DataUtils.fromHalfFloat(packed[3]), 0);
  atlas.dispose();

  const axis = axisProbeTexture({ width, height, depth, data });
  assert.equal(axis.type, THREE.HalfFloatType);
  assert.equal(axis.image.depth, (depth / 7) * 6);
  axis.dispose();
});

test('spatial BVH picking matches Three.js Mesh.raycast on high-poly meshes, UVs, and InstancedMesh', () => {
  const scene = new THREE.Scene();
  // SphereGeometry(1, 24, 16) has > 600 triangles, exercising the spatial BVH path.
  const geo = new THREE.SphereGeometry(1, 24, 16);
  const mat = new THREE.MeshBasicMaterial();
  const sphere = new THREE.Mesh(geo, mat);
  sphere.position.set(0, 0, -5);
  sphere.updateMatrixWorld(true);
  scene.add(sphere);

  const instGeo = new THREE.SphereGeometry(0.5, 16, 12);
  const inst = new THREE.InstancedMesh(instGeo, mat, 2);
  const m0 = new THREE.Matrix4().makeTranslation(4, 0, -5);
  const m1 = new THREE.Matrix4().makeTranslation(-4, 0, -5);
  inst.setMatrixAt(0, m0);
  inst.setMatrixAt(1, m1);
  inst.instanceMatrix.needsUpdate = true;
  inst.computeBoundingSphere();
  inst.updateMatrixWorld(true);
  scene.add(inst);

  preparePicking(scene);

  const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1), 0, 20);
  const bvhHit = firstVisibleIntersection(ray, [scene]);
  const refHits: THREE.Intersection[] = [];
  sphere.raycast(ray, refHits);
  assert.ok(bvhHit && refHits.length > 0);
  assert.equal(bvhHit.object, sphere);
  assert.ok(Math.abs(bvhHit.distance - refHits[0].distance) < 1e-5);
  assert.ok(bvhHit.uv && refHits[0].uv);
  assert.ok(bvhHit.uv.distanceTo(refHits[0].uv) < 1e-4);

  // Move sphere and verify cached world transform invalidates cleanly.
  sphere.position.set(0, 0, -8);
  sphere.updateMatrixWorld(true);
  const movedHit = firstVisibleIntersection(ray, [scene]);
  assert.ok(movedHit);
  assert.ok(Math.abs(movedHit.distance - 7) < 1e-3);

  // Hit instance 1 specifically on InstancedMesh.
  const instRay = new THREE.Raycaster(new THREE.Vector3(-4, 0, 0), new THREE.Vector3(0, 0, -1), 0, 20);
  const instHits = visibleIntersections(instRay, [scene]);
  assert.ok(instHits.length >= 1);
  assert.equal(instHits[0].object, inst);
  assert.equal(instHits[0].instanceId, 1);

  geo.dispose();
  instGeo.dispose();
  mat.dispose();
});

test('Slots tracks float32 mutations and cacheSlotUniforms skips redundant uploads per location', () => {
  const slots = new Slots(2, 4);
  assert.equal(slots.version, 1);
  slots.set(0, 1, 2, 3, 4);
  assert.equal(slots.version, 2);
  // Setting identical values does not bump version.
  slots.set(0, 1, 2, 3, 4);
  assert.equal(slots.version, 2);

  let calls3 = 0;
  let calls4 = 0;
  const fakeGl = {
    uniform3fv: () => void calls3++,
    uniform4fv: () => void calls4++,
  } as unknown as WebGL2RenderingContext;
  cacheSlotUniforms(fakeGl);

  const locA = {} as WebGLUniformLocation;
  const locB = {} as WebGLUniformLocation;
  fakeGl.uniform4fv(locA, slots.data);
  fakeGl.uniform4fv(locA, slots.data);
  fakeGl.uniform4fv(locB, slots.data);
  assert.equal(calls4, 2);

  // After a real change, both locations upload once more.
  slots.set(1, 5, 6, 7, 8);
  fakeGl.uniform4fv(locA, slots.data);
  fakeGl.uniform4fv(locA, slots.data);
  assert.equal(calls4, 3);

  // Untracked Float32Arrays and sub-range calls always pass through.
  const other = new Float32Array(3);
  fakeGl.uniform3fv(locA, other);
  fakeGl.uniform3fv(locA, other);
  assert.equal(calls3, 2);
});

test('installWorkbenches and installTaskChairs cluster distant groups separately and sync chair rotations', () => {
  const host = new THREE.Group();
  const desks: THREE.Group[] = [];
  const chairs: THREE.Group[] = [];
  const positions: [number, number, number][] = [
    [-6, 0, -4],
    [-4, 0, -4],
    [10, 0, 8],
    [12, 3.6, 10],
  ];
  for (let i = 0; i < positions.length; i++) {
    const [x, y, z] = positions[i];
    const desk = new THREE.Group();
    desk.position.set(x, y, z);
    desk.userData.interact = { kind: 'desk', deskId: `d-${i}` };
    const mount = new THREE.Group();
    mount.name = 'workbench';
    desk.add(mount);
    const chair = new THREE.Group();
    chair.position.set(0, 0, 1);
    desk.add(chair);
    host.add(desk);
    desks.push(desk);
    chairs.push(chair);
  }

  const benchSrc = new THREE.Group();
  const benchMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ name: 'BenchSteel' }));
  benchSrc.add(benchMesh);
  installWorkbenches(benchSrc, desks);
  const wbGroup = host.getObjectByName('workbench-instances');
  assert.ok(wbGroup);
  // Two desks at (-6/-4, 0, -4) share one cluster; (10, 0, 8) and (12, 3.6, 10) each get their own cluster -> 3 batches.
  assert.equal(wbGroup.children.length, 3);
  for (const child of wbGroup.children) {
    assert.ok(child instanceof THREE.InstancedMesh);
    assert.equal(child.userData.staticCaster, true);
    assert.ok(Array.isArray(child.userData.instanceInteract));
  }

  const chairSrc = new THREE.Group();
  const chairMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1, 0.5), new THREE.MeshStandardMaterial({ name: 'ChairShell' }));
  chairSrc.add(chairMesh);
  installTaskChairs(chairSrc, chairs);
  const tcGroup = host.getObjectByName('task-chair-instances');
  assert.ok(tcGroup);
  assert.equal(tcGroup.children.length, 3);
  const firstBatch = tcGroup.children[0] as THREE.InstancedMesh;
  const before = new THREE.Matrix4();
  firstBatch.getMatrixAt(0, before);
  chairs[0].rotation.y = Math.PI / 2;
  syncTaskChairs();
  const after = new THREE.Matrix4();
  firstBatch.getMatrixAt(0, after);
  assert.notDeepEqual([...before.elements], [...after.elements]);
});
