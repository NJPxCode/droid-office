import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FrameStats, pacingSample } from '../src/client/frame-stats.js';

test('pacing counts only adjacent paced frames inside the window, including across ring wrap', () => {
  const stats = new FrameStats();
  const record = (at: number, paced = true) => stats.record({ at, paced, cpu: { update: 0, scene: 0, hands: 0, finish: 0 } });
  const sample = (since: number) => pacingSample(stats.pacing({ since, fpsCap: 100, refreshMs: 10 }));
  assert.deepEqual(sample(0), { n: 0 });
  for (let i = 0; i <= 7200; i++) record(i * 10);
  assert.deepEqual(sample(0), { n: 7199, p50: 10, p95: 10, p99: 10, missed: 0 });
  record(72010, false);
  record(72020);
  assert.deepEqual(sample(72000), { n: 0 });
  record(72050);
  assert.deepEqual(sample(71990), { n: 2, p50: 10, p95: 30, p99: 30, missed: 1 });
  assert.deepEqual(sample(72021), { n: 0 });
});

test('a long companion sample saturates the gap count without changing its measurements', () => {
  assert.deepEqual(pacingSample({ frames: 66000, frameTime: { p50: 8, p95: 12, p99: 25, max: 50 }, missed: 1200 }), { n: 65535, p50: 8, p95: 12, p99: 25, missed: 1200 });
});
