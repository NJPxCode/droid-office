import assert from 'node:assert/strict';
import test from 'node:test';
import { HAND_FIDGETS, type HandContext, type HandCue, HandLife, type HandLifeInput, handFidget } from '../src/client/world/hand-life.js';
import { SHAPES } from '../src/client/world/glove.js';
import { seeded } from './helpers/seeded.js';

const calm: HandLifeInput = { context: 'free', disturbed: false, still: false, fidgets: true, resting: false, walking: false, running: false, airborne: false, stride: 0, swayX: 0, swayY: 0 };
const DT = 1 / 60;

function run(life: HandLife, seconds: number, input: Partial<HandLifeInput> = {}, each?: (t: number, cues: HandCue[]) => void, from = 0) {
  for (let t = from; t < from + seconds; t += DT) {
    const cues = life.update(DT, t, { ...calm, ...input });
    each?.(t, cues);
  }
}
const settle = (life: HandLife, context: HandContext) => void life.update(DT, 0, { ...calm, context });

test('calm hands fidget on their own, saving the big ones for a long rest', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const life = new HandLife(seeded(seed));
    const started = new Map<string, number>();
    run(life, 240, {}, (t) => {
      const id = life.fidgeting;
      if (id && !started.has(id)) started.set(id, t);
    });
    const free = HAND_FIDGETS.filter((id) => handFidget(id).context === 'free');
    assert.ok(started.size >= free.length - 1, `seed ${seed} only played ${[...started.keys()]}`);
    for (const [id, at] of started) assert.ok(at >= handFidget(id as (typeof free)[number]).after - DT, `${id} came after ${at} s`);
  }
});

test('hands that never rest never crack their knuckles', () => {
  const life = new HandLife(seeded(3));
  for (let lap = 0; lap < 40; lap++) {
    run(life, 10, {}, () => assert.notEqual(life.fidgeting, 'knuckles'), lap * 11);
    run(life, 1, { disturbed: true, walking: true }, undefined, lap * 11 + 10);
  }
});

test('a fidget plays its sounds once and leaves the hands where they were', () => {
  for (const id of HAND_FIDGETS) {
    const { context, seconds, cues = [] } = handFidget(id);
    const life = new HandLife(seeded(5));
    const twin = new HandLife(seeded(5));
    const heard: HandCue[] = [];
    settle(life, context);
    settle(twin, context);
    assert.ok(life.fidget(id));
    run(life, seconds + 0.1, { context, fidgets: false }, (_, cue) => heard.push(...cue));
    run(twin, seconds + 0.1, { context, fidgets: false });
    assert.equal(life.fidgeting, null, id);
    assert.deepEqual(
      heard,
      cues.map(([, cue]) => cue),
      id,
    );
    for (const channel of ['x', 'y', 'z', 'elbow'] as const) assert.ok(Math.abs(life.right.offset[channel] - twin.right.offset[channel]) < 1e-9, `${id} ${channel}`);
  }
});

test('moving takes the hands back from a fidget within a fraction of a second', () => {
  const life = new HandLife(seeded(7));
  settle(life, 'free');
  life.fidget('knuckles');
  run(life, 1, {});
  const raised = Math.abs(life.right.offset.x);
  assert.ok(raised > 0.05, `${raised}`);
  let last = raised;
  run(life, 0.3, { disturbed: true, walking: true }, (_, cues) => {
    const now = Math.abs(life.right.offset.x);
    assert.ok(Math.abs(now - last) < 0.05, 'the hands jumped');
    assert.deepEqual(cues, []);
    last = now;
  });
  assert.equal(life.fidgeting, null);
  assert.ok(last < 0.01, `${last}`);
});

test('what the hands hold decides which fidgets they can play', () => {
  const life = new HandLife(seeded(9));
  settle(life, 'wand');
  assert.equal(life.fidget('knuckles'), false);
  run(life, 120, { context: 'wand' }, () => {
    if (life.fidgeting) assert.equal(handFidget(life.fidgeting).context, 'wand');
  });
  settle(life, 'none');
  run(life, 1, { context: 'none' });
  run(life, 60, { context: 'none' }, () => assert.equal(life.fidgeting, null));
});

test('fingers around a grip only ever ease off it', () => {
  for (const context of ['wand', 'gun', 'carry'] as const) {
    const life = new HandLife(seeded(11));
    run(life, 60, { context, fidgets: false }, () => {
      for (const { offset } of [life.right, life.left]) for (const c of ['c0', 'c1', 'c2', 'c3'] as const) assert.ok(offset[c] <= 0);
    });
  }
});

test('reduced motion and an open window both keep fidgets away, and reduced motion holds the hands still', () => {
  const life = new HandLife(seeded(13));
  settle(life, 'free');
  life.fidget('stretch');
  run(life, 60, { still: true, walking: true, airborne: true, swayX: 0.05 }, () => {
    assert.equal(life.fidgeting, null);
    for (const { offset } of [life.right, life.left]) assert.ok(Object.values(offset).every((v) => v === 0));
  });
  run(life, 60, { fidgets: false }, () => assert.equal(life.fidgeting, null));
});

test('walking, running, jumping and landing each move the fingers their own way', () => {
  const curl = (life: HandLife) => life.right.offset.c2;
  const after = (input: Partial<HandLifeInput>) => {
    const life = new HandLife(seeded(15));
    run(life, 2, { fidgets: false, disturbed: true, ...input });
    return life;
  };
  const still = curl(after({}));
  const walking = curl(after({ walking: true }));
  const running = curl(after({ walking: true, running: true }));
  assert.ok(still < walking && walking < running, `${still} ${walking} ${running}`);
  const jumped = after({ airborne: true });
  assert.ok(jumped.right.offset.spread > 0.3);
  let lowest = 0;
  run(jumped, 1.5, { fidgets: false, disturbed: true }, () => (lowest = Math.min(lowest, jumped.right.offset.y)), 2);
  assert.ok(lowest < -0.01, `landing dropped the hands ${lowest}`);
  assert.ok(Math.abs(jumped.right.offset.y) < 0.006);
});

test('the idle frame rate keeps every offset bounded', () => {
  const life = new HandLife(seeded(17));
  for (let i = 0; i < 600; i++) {
    life.update(0.2, i * 0.2, { ...calm, resting: true, swayX: i % 2 ? 0.05 : -0.05, airborne: i % 7 < 3 });
    for (const v of Object.values(life.right.offset)) assert.ok(Number.isFinite(v) && Math.abs(v) < 7);
  }
});

test('a fidget eases its finger pose in and out of the one underneath', () => {
  const life = new HandLife(seeded(19));
  settle(life, 'free');
  assert.equal(life.shape(1, SHAPES.relaxed), SHAPES.relaxed);
  life.fidget('knuckles');
  let last = SHAPES.relaxed.fingers[0][0];
  let most = last;
  run(life, handFidget('knuckles').seconds + 0.1, { fidgets: false }, () => {
    const now = life.shape(1, SHAPES.relaxed).fingers[0][0];
    assert.ok(Math.abs(now - last) < 0.2, `finger jumped from ${last} to ${now}`);
    most = Math.max(most, now);
    last = now;
  });
  assert.ok(most > 1.2, `fist only closed to ${most}`);
  assert.ok(Math.abs(last - SHAPES.relaxed.fingers[0][0]) < 0.01);
});
