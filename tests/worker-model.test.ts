import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Vector3 } from 'three';
import { getWorkerModel, parseWorker } from '../src/client/world/character/worker-model.js';

test('the droid chest glyph and hub spin in place inside the housing', async () => {
  const glb = await readFile(new URL('../src/client/public/props/droid-worker.glb', import.meta.url));
  await parseWorker(Uint8Array.from(glb).buffer);
  const model = getWorkerModel();
  assert.ok(model?.rotor.length);

  // The inner rim is a regular 12-gon with a 46 mm circumradius. Distance
  // from the local spin axis is invariant across every angle of rotation.
  const clearance = 0.046 * Math.cos(Math.PI / 12);
  for (const { geo } of model.rotor) {
    geo.computeBoundingBox();
    const center = geo.boundingBox!.getCenter(new Vector3());
    assert.ok(Math.hypot(center.x, center.y) < 0.0001, 'rotor part is off its spin axis');
    const vertices = geo.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) {
      assert.ok(Math.hypot(vertices.getX(i), vertices.getY(i)) < clearance, 'rotor sweeps through the rim');
    }
  }
});
