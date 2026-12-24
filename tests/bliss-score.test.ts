import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PerspectiveCamera } from 'three';
import { BLISS_DURATION, downbeat, score } from '../src/client/world/bliss/score.js';
import { cueAt } from '../src/client/world/bliss/terminal.js';
import { cameraMove } from '../src/client/world/bliss/show.js';
import { dragOffset } from '../src/client/world/bliss/desktop.js';

test('the bundled BLISS recording matches the cut used to time the show', async () => {
  const track = await readFile(new URL('../src/client/audio/bliss.mp3', import.meta.url));
  assert.equal(createHash('sha256').update(track).digest('hex'), '2d0e9c810432777c0da97e964eb67b9fc4656f36cc81b19459e8cd3091777436');
});

test('BLISS uses the pickup, all six kick entrances and the actual breaks', () => {
  assert.equal(score(0).b, -1);
  for (const [inBeat, outBeat] of [
    [32, 64],
    [80, 144],
    [152, 192],
    [208, 240],
    [272, 304],
    [312, 368],
  ]) {
    assert.equal(score(downbeat(inBeat) - 0.001).kick, 0);
    assert.equal(score(downbeat(inBeat)).kick, 1);
    assert.equal(score(downbeat(outBeat - 1)).kick, 1);
    assert.equal(score(downbeat(outBeat)).kick, 0);
  }
  assert.equal(score(126).kick, 1);
  assert.equal(score(126, true).kick, 0.14);
  assert.equal(score(117.8).driving, false);
  assert.equal(score(121).geyser, 1);
  assert.equal(score(42.6).daylight, 1);
  assert.equal(score(101.66).sunset, 1);
});
test('The Cursor payload, undo, night shift and shutdown follow the recording on backward seeks', () => {
  assert.equal(cueAt(173), 'shutdown');
  assert.equal(cueAt(78.7), 'Night shift');
  assert.equal(cueAt(72.9), 'PINBALL');
  assert.equal(cueAt(26.56), 'Ctrl + Z');
  assert.equal(dragOffset(27), 0);
  assert.ok(dragOffset(25.6) > 0.8);
  assert.equal(cueAt(22.7), 'pointer.sys');
  assert.equal(cueAt(20.9), 'ACQUIRED');
  assert.equal(cueAt(19.2), 'LAUNCH');
  assert.equal(cueAt(16.5), 'pair.ts');
  assert.equal(cueAt(0), 'Welcome back');
});
test('Camera coverage spans the entire song, including scene cuts and reduced motion', () => {
  const c = new PerspectiveCamera();
  for (const soft of [true, false]) {
    for (let frame = 0; frame <= BLISS_DURATION * 30; frame++) {
      cameraMove(c, score(frame / 30, soft), 1.6);
      c.updateMatrixWorld();
      assert.ok(c.matrixWorld.elements.every(Number.isFinite));
    }
  }
  const take = (time: number) => {
    cameraMove(c, score(time, true), 1.4);
    c.updateMatrixWorld();
    return c.matrixWorld.toArray();
  };
  assert.deepEqual(take(20), take(124));
});
