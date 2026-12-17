import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeGraphics } from '../src/client/graphics.js';
import { bakeKey, normalizeRemaster, resolveRemaster } from '../src/client/remaster-settings.js';
import { pointSizeFactor } from '../src/client/world/metal-layers.js';
import { parseHostMessage } from '../src/desktop/input-bridge.js';
import { pageSize } from '../src/desktop/presenter-model.js';

test('display settings and the desktop boundary agree on the four render scales', () => {
  for (const percent of [67, 75, 85, 100]) {
    assert.equal(normalizeGraphics({ renderScale: percent }).renderScale, percent);
    assert.deepEqual(parseHostMessage(JSON.stringify({ t: 'scale', percent })), { t: 'scale', percent });
  }
  for (const percent of [0, 0.85, 66, 70, 99, 101, '75', null, undefined]) {
    assert.equal(normalizeGraphics({ renderScale: percent }).renderScale, 100);
    assert.equal(parseHostMessage(JSON.stringify({ t: 'scale', percent })), null);
  }
});

test('the scene fits below the native foreground even with fractional rows, and point sprites keep their displayed diameter', () => {
  for (const height of [701, 900, 1084])
    for (const ratio of [1, 2])
      for (const scale of [67, 75, 85, 100]) {
        const page = pageSize({ width: 1728, height }, scale);
        assert.equal(page.width, 1728);
        if (scale === 100) {
          assert.equal(page.height, height);
          continue;
        }
        const output = height * ratio;
        const render = Math.round((output * scale) / 100);
        const packed = page.height * ratio;
        assert.ok(packed >= output + render);
        assert.ok(packed - output - (output * scale) / 100 < ratio);
        assert.equal(Math.floor((page.height * 100) / (100 + scale)), height);
        for (const attenuated of [true, false]) {
          const projected = 0.55 * ratio * (attenuated ? page.height / 2 : 1);
          const diameter = (projected * pointSizeFactor(attenuated, render, packed, output) * output) / render;
          assert.ok(Math.abs(diameter - 0.55 * ratio * (attenuated ? height / 2 : 1)) < 1e-8);
        }
      }
});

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
