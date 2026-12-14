import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { type DroidQueued, readDroidQueue, showsAs } from '../src/shared/droid-queue.js';
import { ThreadQueue } from '../src/shared/thread-queue.js';
const fixture = JSON.parse(readFileSync(new URL('../android/core/src/androidHostTest/resources/droid-queue-golden.json', import.meta.url), 'utf8')) as {
  cases: { name: string; rows: string[]; expected: DroidQueued[] | null }[];
  matches: { row: DroidQueued; text: string; shows: boolean }[];
};
for (const example of fixture.cases) test(`reads Droid's queue as the Android app does: ${example.name}`, () => void assert.deepEqual(readDroidQueue(example.rows), example.expected ?? undefined));
test('matches whole messages to the rows Droid shows for them, as the Android app does', () => {
  for (const match of fixture.matches) assert.equal(showsAs(match.row, match.text), match.shows, JSON.stringify(match));
});
test("the queue shows Droid's rows with the whole text sent from here", () => {
  const queue = new ThreadQueue();
  void (queue.sent('Line one of a multi-line queued message\nline two of it', false, 1, 1_000), queue.sent('not drawn yet', false, 1, 2_000));
  const droid = [
    { text: 'From the desktop', cut: false, more: 0 },
    { text: 'Line one of a multi-line queued message', cut: false, more: 1 },
  ];
  const shown = queue.shown(droid, 2_500);
  assert.deepEqual(
    shown.map((item) => item.text),
    ['From the desktop', 'Line one of a multi-line queued message\nline two of it', 'not drawn yet'],
  );
  void (assert.deepEqual(
    shown.map((item) => item.preview),
    [false, false, false],
  ),
  assert.equal(queue.shown([], 5_000).length, 2));
  void (assert.deepEqual(
    queue.shown([], 6_100).map((item) => item.text),
    ['Line one of a multi-line queued message\nline two of it'],
  ),
  assert.deepEqual(queue.shown([], 6_600), []));
  assert.deepEqual(queue.pending, []);
});
test('without the screen, everything sent shows', () => {
  const queue = new ThreadQueue();
  void (queue.sent('a', false, 1, 0),
  assert.deepEqual(
    queue.shown(undefined, 60_000).map((item) => item.text),
    ['a'],
  ),
  assert.equal(queue.pending.length, 1));
});
test('a cut row says it is a preview, and when it was seen does not survive a reload', () => {
  const shown = new ThreadQueue().shown(
    [
      { text: 'Long', cut: true, more: 0 },
      { text: 'Two', cut: false, more: 2 },
    ],
    0,
  );
  assert.deepEqual(
    shown.map((item) => [item.preview, item.more]),
    [
      [true, 0],
      [true, 2],
    ],
  );
  const queue = new ThreadQueue();
  void (queue.sync('session', []), queue.sent('kept', false, 0, 10), queue.shown([{ text: 'kept', cut: false, more: 0 }], 20));
  const saved = JSON.parse(JSON.stringify(queue));
  void (assert.deepEqual(saved.items, [{ id: 1, text: 'kept', hasImage: false, after: 0, at: 10 }]), assert.equal(new ThreadQueue(saved).pending[0].at, 10));
});
test('panel separates steering and queued, avoids cross-group theft, overflow double-counting, and unrelated key mutations', () => {
  const queue = new ThreadQueue();
  void (queue.sync('session', []), queue.sent('Steer on line one\nwith details on line two', false, 0, 1_000, 'steering'), queue.sent('Queue for after turn\nmore context', false, 0, 1_100, 'queued'));
  queue.sent('Second queued item', false, 0, 1_200, 'queued');
  const restored = new ThreadQueue(JSON.parse(JSON.stringify(queue)));
  const snap = {
    items: [
      { group: 'steering' as const, text: 'Steer on line one', cut: false, more: 1 },
      { group: 'steering' as const, text: 'Queue for after turn', cut: true, more: 0 },
      { group: 'queued' as const, text: 'Queue for after turn', cut: false, more: 1 },
      { group: 'queued' as const, text: 'From terminal only', cut: true, more: 0 },
    ],
    moreSteering: 0,
    moreQueued: 1,
    reviewActive: false,
  };
  const panel = restored.panel(snap, 2_000);
  void (assert.equal(panel.moreSteering, 0), assert.equal(panel.moreQueued, 1));
  assert.deepEqual(
    panel.steering.map((it) => [it.index, it.text, it.preview]),
    [
      [1, 'Steer on line one\nwith details on line two', false],
      [2, 'Queue for after turn', true],
    ],
  );
  assert.deepEqual(
    panel.queued.map((it) => [it.index, it.text, it.preview]),
    [
      [1, 'Queue for after turn\nmore context', false],
      [2, 'From terminal only', true],
    ],
  );
  void (restored.removeKey('queued:3:From terminal only'), restored.promoteKey('queued:3:From terminal only', 2_050), assert.equal(restored.pending.length, 3));
  const queuedKey = panel.queued[0].key;
  restored.promoteKey(queuedKey, 2_100);
  const afterPromote = restored.panel(undefined, 2_100);
  assert.deepEqual(
    afterPromote.steering.map((it) => it.text),
    ['Steer on line one\nwith details on line two', 'Queue for after turn\nmore context'],
  );
  void (assert.deepEqual(
    afterPromote.queued.map((it) => it.text),
    ['Second queued item'],
  ),
  restored.removeKey(panel.steering[0].key));
  const afterRemove = restored.panel(undefined, 2_200);
  void (assert.deepEqual(
    afterRemove.steering.map((it) => it.text),
    ['Queue for after turn\nmore context'],
  ),
  assert.deepEqual(
    afterRemove.queued.map((it) => it.text),
    ['Second queued item'],
  ));
});
test('ThreadQueue matches image-only receipts with spaces in drop paths without matching prose', () => {
  const q = new ThreadQueue();
  q.sent('', true, -1, 100, 'queued');
  const withSpaces = { items: [{ text: 'Image 1: /tmp/My Project/.droid-office/drops/w1/a.png', cut: false, group: 'queued' as const }], moreSteering: 0, moreQueued: 0 };
  const p1 = q.panel(withSpaces, 150);
  void (assert.equal(p1.queued.length, 1), assert.equal(p1.queued[0].hasImage, true), assert.equal(p1.queued[0].text, ''));
  const q2 = new ThreadQueue();
  q2.sent('', true, -1, 100, 'queued');
  const prose = { items: [{ text: 'Image 1: Compare the two screenshots', cut: false, group: 'queued' as const }], moreSteering: 0, moreQueued: 0 };
  const p2 = q2.panel(prose, 150);
  void (assert.equal(p2.queued.length, 2), assert.equal(p2.queued[0].text, 'Image 1: Compare the two screenshots'));
});
