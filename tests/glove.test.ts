import assert from 'node:assert/strict';
import test from 'node:test';
import { Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { Glove, SHAPES } from '../src/client/world/glove.js';

test('both gloves have one closed surface from cuff to fingertips', (t) => {
  const fabric = new MeshBasicMaterial();
  const trim = new MeshBasicMaterial();
  const hands = ([1, -1] as const).map((side) => new Glove(side, { glove: fabric, steel: trim, pinwheel: trim }));
  t.after(() => {
    for (const hand of hands) hand.dispose();
    fabric.dispose();
    trim.dispose();
  });
  const meshes = hands.map((hand) => {
    const parts: Mesh[] = [];
    hand.group.traverse((part) => {
      if (part instanceof Mesh && part.material === fabric) parts.push(part);
    });
    assert.equal(parts.length, 1);
    const { geometry } = parts[0];
    const faces = geometry.getIndex();
    assert.ok(faces);
    const neighbors = Array.from({ length: geometry.getAttribute('position').count }, () => new Set<number>());
    for (let i = 0; i < faces.count; i += 3) {
      for (let j = 0; j < 3; j++) {
        const a = faces.getX(i + j);
        const b = faces.getX(i + ((j + 1) % 3));
        assert.ok(!neighbors[a].has(b), `duplicate edge ${a} to ${b}`);
        neighbors[a].add(b);
      }
    }
    const connected = new Set([0]);
    for (const a of connected) {
      for (const b of neighbors[a]) {
        assert.ok(neighbors[b].has(a), `open edge ${a} to ${b}`);
        connected.add(b);
      }
    }
    assert.equal(connected.size, neighbors.length);
    return parts[0];
  });
  const right = new Vector3();
  const left = new Vector3();
  for (const [name, shape] of Object.entries(SHAPES)) {
    for (const dt of [1 / 60, Infinity]) {
      for (const hand of hands) {
        hand.shape(shape);
        hand.update(dt);
        hand.group.updateMatrixWorld(true);
      }
      for (let i = 0; i < meshes[0].geometry.getAttribute('position').count; i++) {
        meshes[0].getVertexPosition(i, right).applyMatrix4(meshes[0].matrixWorld);
        meshes[1].getVertexPosition(i, left).applyMatrix4(meshes[1].matrixWorld);
        assert.ok(right.setX(-right.x).distanceTo(left) < 1e-6, `${name} at vertex ${i}`);
      }
    }
  }
});
