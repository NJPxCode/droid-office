import test from 'node:test';
import assert from 'node:assert/strict';
import { DashboardLink, parseDashboardLink } from '../src/client/dashboard-link.js';
import { WhiteboardSync } from '../src/client/whiteboard-sync.js';
import type { ServerMsg } from '../src/shared/protocol.js';
import { applyOps, emptyBoard, OWNER_AUTHOR } from '../src/shared/whiteboard.js';
test('dashboard accepts card and worker fragments, never silently dropping a malformed card floor', () => {
  void (assert.deepEqual(parseDashboardLink('#card=c%3A1&floor=alpha'), { card: 'c:1', floor: 'alpha' }), assert.deepEqual(parseDashboardLink('#card=c1'), { card: 'c1' }));
  assert.deepEqual(parseDashboardLink('#worker=lead&floor=alpha&view=thread'), { worker: 'lead', floor: 'alpha', view: 'thread' });
  for (const bad of ['#card=', '#card=c1&floor=', '#card=c1&floor=a&floor=b', '#card=c1&card=c2', '#card=c1&worker=lead', '#card=bad%2Fid', '#card=c1&floor=a%26b', '#floor=a']) assert.equal(parseDashboardLink(bad), undefined, bad);
});
function setup() {
  const whiteboard = new WhiteboardSync(() => true);
  const navigation = new DashboardLink();
  const sent: string[] = [];
  const here = { floor: 'alpha', hasFloor: (id: string) => ['alpha', 'beta'].includes(id), hasWorker: (id: string) => id === 'lead', whiteboard };
  const enter = (floor: string) => void ((here.floor = floor), whiteboard.handle({ t: 'floor.enter', floor } as ServerMsg), navigation.arrive());
  const snapshot = (floor: string, card?: string) => {
    const result = applyOps(emptyBoard(), card ? [{ op: 'card.create', card, kind: 'canvas', title: card }] : [], OWNER_AUTHOR, 1, 1000);
    void (assert.ok(result.ok), whiteboard.handle({ t: 'whiteboard', floor, update: { kind: 'snapshot', board: result.board, epoch: 'e1' } }));
  };
  void (whiteboard.status(true), enter('alpha'));
  function follow(up = true) {
    return navigation.follow(here, (floor) => (sent.push(floor), up));
  }
  return { navigation, whiteboard, sent, enter, snapshot, follow };
}
test('a card link goes to its exact floor once and waits for a fresh board, even with a cached match', () => {
  const { navigation, enter, snapshot, sent, follow } = setup();
  void (snapshot('alpha', 'c1'), enter('beta'), snapshot('beta', 'c1'));
  const link = { floor: 'alpha', card: 'c1' };
  void (navigation.set(link), assert.equal(follow().step, 'go'), assert.equal(follow().step, 'wait'), assert.deepEqual(sent, ['alpha']), enter('alpha'), assert.equal(follow().step, 'wait'), snapshot('beta', 'c1'));
  void (assert.equal(follow().step, 'wait'), snapshot('alpha', 'c1'), assert.deepEqual(follow(), { step: 'open', link }), assert.equal(follow().step, 'wait'), navigation.set(link), assert.equal(follow().step, 'open'));
});
test('unknown floors, missing cards and refused travel never reopen on later updates', () => {
  const { navigation, sent, snapshot, follow } = setup();
  void (navigation.set({ card: 'c1', floor: 'lost' }), assert.equal(follow().step, 'gone'), navigation.set({ card: 'c1' }), assert.equal(follow().step, 'wait'), snapshot('alpha', 'other'));
  void (assert.equal(follow().step, 'gone'), snapshot('alpha', 'c1'), assert.equal(follow().step, 'wait'), assert.deepEqual(sent, []), navigation.set({ card: 'c1', floor: 'beta' }));
  void (assert.equal(follow(false).step, 'failed'), assert.equal(follow().step, 'wait'));
});
test('a newer same-tab worker link supersedes a card waiting on reconnect', () => {
  const { navigation, whiteboard, follow, snapshot } = setup();
  void (snapshot('alpha', 'c1'), whiteboard.status(false), navigation.set({ card: 'c1' }), whiteboard.status(true), assert.equal(follow().step, 'wait'));
  const link = { worker: 'lead', view: 'thread' as const };
  void (navigation.set(link), assert.deepEqual(follow(), { step: 'open', link }), snapshot('alpha', 'c1'), assert.equal(follow().step, 'wait'));
});
test('Quick Send opens a fixed companion destination once, without changing floors', () => {
  const { navigation, sent, follow } = setup();
  for (const quick of ['gemini', 'answer']) {
    const link = parseDashboardLink(`#quick=${quick}`);
    assert.deepEqual(link, { quick });
    navigation.set(link!);
    assert.deepEqual(follow(), { step: 'open', link });
    assert.equal(follow().step, 'wait');
  }
  assert.deepEqual(sent, []);
  assert.equal(parseDashboardLink('#quick=other'), undefined);
  assert.equal(parseDashboardLink('#quick=answer&quick=gemini'), undefined);
});
test('shared views recognize only exact Quick Send links for the owner-only warning', () => {
  assert.deepEqual(parseDashboardLink('#quick=gemini', true), { quick: 'gemini' });
  assert.deepEqual(parseDashboardLink('#quick=answer', true), { quick: 'answer' });
  for (const hash of ['#worker=lead&floor=alpha', '#card=c1', '#quick=answer&worker=lead', '#quick=other', '#quick=answer&quick=gemini']) assert.equal(parseDashboardLink(hash, true), undefined, hash);
});
