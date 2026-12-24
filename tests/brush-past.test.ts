import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Object3D } from 'three';
import { BrushPast } from '../src/client/world/brush-past.js';
import { Spring } from '../src/client/world/spring.js';

const DT = 1 / 60;
function room(empty = true) {
  const seat = { empty };
  const chair = new Object3D();
  new Group().add(chair);
  let nudges = 0;
  const brush = new BrushPast([{ chair, free: () => seat.empty }], { x: 10, z: 0, nudge: () => nudges++ });
  const walk = (z: number, speed: number, y = 0) => {
    for (let x = -2; x < 2; x += speed * DT) brush.update(DT, { x, y, z });
    for (let i = 0; i < 300; i++) brush.update(DT, { x: 2, y, z });
  };
  return { chair, seat, brush, walk, nudges: () => nudges };
}

test('an empty chair swivels away from whichever side the owner passes, then stops', () => {
  const [near, far] = [room(), room()];
  near.walk(0.5, 3);
  far.walk(-0.5, 3);
  assert.ok(near.chair.rotation.y > 0.1 && near.chair.rotation.y < 2, `${near.chair.rotation.y}`);
  assert.ok(Math.abs(near.chair.rotation.y + far.chair.rotation.y) < 1e-6);
  const settled = near.chair.rotation.y;
  near.brush.update(DT, { x: 2, y: 0, z: 0.5 });
  assert.equal(near.chair.rotation.y, settled);
});

test('chairs ignore a wide berth, a teleport, another storey, and anyone sitting in them', () => {
  for (const [at, walk] of [
    [room(), [1.2, 3, 0]],
    [room(), [0.5, 60, 0]],
    [room(), [0.5, 3, 4]],
    [room(false), [0.5, 3, 0]],
  ] as const) {
    at.walk(...walk);
    assert.equal(at.chair.rotation.y, 0);
  }
});

test('a swivelled chair faces the desk again once someone sits back down', () => {
  const at = room();
  at.walk(0.5, 3);
  assert.notEqual(at.chair.rotation.y, 0);
  at.seat.empty = false;
  at.brush.update(DT, { x: 2, y: 0, z: 0.5 });
  assert.equal(at.chair.rotation.y, 0);
});

test('the gong stirs only when the owner moves by it', () => {
  const at = room();
  for (let i = 0; i < 60; i++) at.brush.update(DT, { x: 10, y: 0, z: 0.7 });
  assert.equal(at.nudges(), 0);
  for (let i = 0; i < 20; i++) at.brush.update(DT, { x: 9.6 + i * 3 * DT, y: 0, z: 0.7 });
  assert.ok(at.nudges() > 0);
});

test('a spring settles at the idle frame rate instead of blowing up', () => {
  const spring = new Spring(190, 20);
  spring.velocity = -1;
  for (let i = 0; i < 20; i++) assert.ok(Math.abs(spring.step(0.1, 0.2)) < 0.3);
  assert.ok(Math.abs(spring.value - 0.1) < 1e-3);
});
