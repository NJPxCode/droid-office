import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeGraphics } from '../src/client/graphics.js';
import { bakeKey, normalizeRemaster, resolveRemaster } from '../src/client/remaster-settings.js';

test('saved display preferences cannot disable the office lighting pipeline', () => {
  const sdr = resolveRemaster(normalizeRemaster(null));
  const saved = normalizeRemaster({ enabled: false, hdr: true });
  assert.deepEqual(saved, { hdr: true });
  const hdr = resolveRemaster(saved);
  for (const params of [sdr, hdr]) {
    assert.equal(params.msaa, 2);
    assert.equal(params.resolution, 1);
    assert.equal(params.gi, true);
    assert.ok(bakeKey(params, 1, 'room'));
  }
  assert.equal(sdr.hdr, false);
  assert.equal(hdr.hdr, true);
  assert.notEqual(bakeKey(sdr, 1, 'room'), bakeKey(hdr, 1, 'room'));
  assert.deepEqual(normalizeGraphics({ scale: 0.5, taa: true, sharpen: 1, fpsCap: 60, overhead: 0.5 }), normalizeGraphics({ fpsCap: 60, overhead: 0.5 }));
});
