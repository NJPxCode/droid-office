import assert from 'node:assert/strict';
import test from 'node:test';
import { type Act, type Stance, stanceOf, STANCE_KEYS } from '../src/client/world/character/stances.js';
import { WORKER_FIDGETS, WorkerLife, type WorkerFidgetId, type WorkerLifeInput } from '../src/client/world/character/worker-life.js';
import { seeded } from './helpers/seeded.js';

const DT = 1 / 60;
const resting: WorkerLifeInput = { act: 'rest', seated: true, asleep: false, still: false, fidgets: true, onlooker: null };
const stance = (act: Act, t: number) => stanceOf(act, t, true, Object.fromEntries(STANCE_KEYS.map((k) => [k, 0])) as Stance);

function run(life: WorkerLife, seconds: number, input: Partial<WorkerLifeInput>, each?: (moved: Stance, plain: Stance, t: number) => void) {
  for (let t = 0; t < seconds; t += DT) {
    const act = input.act ?? 'rest';
    const s = stance(act, t);
    life.apply(s, DT, { ...resting, ...input });
    each?.(s, stance(act, t), t);
  }
}

test('workers only play fidgets that suit what they are doing', () => {
  for (const act of ['rest', 'type', 'read', 'waiting'] as const)
    for (const seated of [true, false]) {
      const seen = new Set<WorkerFidgetId>();
      const life = new WorkerLife(seeded(21));
      run(life, 400, { act, seated }, () => {
        if (life.fidgeting) seen.add(life.fidgeting);
      });
      assert.ok(seen.size > 1, `${act} played ${[...seen]}`);
      for (const id of seen) {
        const spec: { acts: readonly Act[]; seated?: boolean } = WORKER_FIDGETS[id];
        assert.ok(spec.acts.includes(act) && (seated || !spec.seated), `${id} during ${act}`);
      }
    }
});

test('a worker that is asleep, or under reduced motion, keeps its plain stance', () => {
  for (const off of [{ asleep: true }, { still: true }]) {
    const life = new WorkerLife(seeded(23));
    life.fidget('stretch');
    run(life, 60, { ...off, onlooker: { yaw: 0.6, pitch: 0 } }, (moved, plain) => assert.deepEqual(moved, plain));
  }
});

test('every fidget moves smoothly and hands the stance back', () => {
  for (const id of Object.keys(WORKER_FIDGETS) as WorkerFidgetId[]) {
    const { acts, seconds } = WORKER_FIDGETS[id];
    const life = new WorkerLife(seeded(25));
    life.fidget(id);
    let last = 0;
    let most = 0;
    run(life, seconds + 0.2, { act: acts[0], fidgets: false }, (moved, plain) => {
      const off = moved.armRx - plain.armRx;
      assert.ok(Math.abs(off - last) < 0.25, `${id} arm jumped`);
      last = off;
      most = Math.max(most, ...STANCE_KEYS.map((k) => Math.abs(moved[k] - plain[k])));
      if (!life.fidgeting) assert.deepEqual(moved, plain);
    });
    assert.equal(life.fidgeting, null);
    assert.ok(most > 0.01, `${id} moved nothing`);
  }
});

test('starting to work cuts a resting fidget short', () => {
  const life = new WorkerLife(seeded(27));
  life.fidget('stretch');
  run(life, 1, {});
  run(life, 0.3, { act: 'type', fidgets: false });
  assert.equal(life.fidgeting, null);
});

test('a resting worker keeps watching the owner, eyes first', () => {
  const life = new WorkerLife(seeded(29));
  const onlooker = { yaw: 0.6, pitch: -0.1 };
  let first: Stance | null = null;
  let last: Stance | null = null;
  run(life, 5, { fidgets: false, onlooker }, (moved, _, t) => {
    if (!first && t > 0.08) first = moved;
    last = moved;
  });
  const [a, b] = [first!, last!];
  assert.ok(Math.abs(a.headY) < 0.2 && a.lookX > 0.006, 'the eyes lead');
  assert.ok(Math.abs(b.headY - 0.6) < 0.05, `the head follows, ${b.headY}`);
  run(life, 5, { fidgets: false, onlooker: { yaw: -0.6, pitch: 0 } }, (moved) => (last = moved));
  assert.ok(last!.headY < -0.5);
  run(life, 5, { fidgets: false, onlooker: { yaw: 3, pitch: 0 } }, (moved, plain, t) => t > 4 && assert.deepEqual(moved, plain));
});

test('a busy worker only glances', () => {
  const life = new WorkerLife(seeded(31));
  let turned = 0;
  run(life, 8, { act: 'type', fidgets: false, onlooker: { yaw: 0.8, pitch: 0 } }, (moved, plain, t) => {
    const off = Math.abs(moved.headY - plain.headY);
    if (t < 1.5) turned = Math.max(turned, off);
    else if (t > 5) assert.ok(off < 0.01, `still turned ${off} at ${t}`);
  });
  assert.ok(turned > 0.5, `${turned}`);
});
