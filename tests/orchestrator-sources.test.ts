import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCEPTED_TTL_MS, SubmissionLog, promptLines } from '../src/server/orchestrator-sources.js';

test('interruption notes follow the longest matching accepted message in a joined submission, once', () => {
  const log = new SubmissionLog();
  log.accept('Check PR 12', { interruption: 'First note' });
  log.accept('Check PR 12\nthen tell Kai', { interruption: 'Longer note', images: true });
  log.accept('Check PR 12');
  const typed = '  Check PR 12\r\nthen   tell Kai ';
  assert.equal(promptLines(typed), 'Check PR 12\nthen tell Kai');
  assert.deepEqual(log.match(`${typed}\r\nImage 1: /tmp/a.png\n\nCheck PR 12\nCheck PR 12`), ['Longer note', 'First note']);
  assert.deepEqual(log.match(typed), []);
});

test('deleted, expired, reset and cancelled notes do not leak to a later matching prompt', () => {
  let now = 1000;
  const log = new SubmissionLog(() => now);
  log.accept('Old', { interruption: 'expired', queued: true });
  now += ACCEPTED_TTL_MS;
  log.accept('Discard me', { interruption: 'deleted', queued: true });
  log.drop({ text: 'Discard me', preview: false, moreLines: 0 });
  log.accept('Stop me', { interruption: 'cancelled' });
  log.accept('Next one', { interruption: 'keep queued', queued: true });
  log.forget(true);
  assert.deepEqual(log.match('Old\nDiscard me\nStop me\nNext one'), ['keep queued']);
  log.accept('After reset', { interruption: 'not really' });
  log.forget();
  assert.deepEqual(log.match('After reset'), []);
});
