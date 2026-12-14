import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyThreadDelta, diffThreadPage, sameSnapshotState, threadPageRev, type ThreadSnapshotState } from '../src/shared/thread-delta.js';
import { presentThread } from '../src/shared/thread-presentation.js';
import type { ThreadEntry } from '../src/shared/worker-thread.js';
function makePage(entries: ThreadEntry[], opts: { sessionId?: string; hasMore?: boolean; busy?: boolean; error?: string } = {}): ThreadSnapshotState & { rev: string } {
  const state: ThreadSnapshotState = {
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    entries,
    hasMore: opts.hasMore ?? false,
    ...(opts.error ? { error: opts.error } : {}),
    presentation: { version: 1, rows: presentThread(entries, { busy: opts.busy ?? false }) },
  };
  return { ...state, rev: threadPageRev(state) };
}
describe('thread-delta', () => {
  it('computes stable revision hashes and round-trips entry additions and updates', () => {
    const e1: ThreadEntry = { id: 'e1', seq: 1, role: 'user', kind: 'text', text: 'Hello' };
    const e2: ThreadEntry = { id: 'e2', seq: 2, role: 'assistant', kind: 'text', text: 'Work' };
    const prev = makePage([e1, e2], { sessionId: 's1', busy: true });
    const e2Next: ThreadEntry = { id: 'e2', seq: 2, role: 'assistant', kind: 'text', text: 'Working on it' };
    const e3: ThreadEntry = { id: 'e3', seq: 3, role: 'assistant', kind: 'tool', name: 'Read', input: 'a.ts', output: 'ok' };
    const next = makePage([e1, e2Next, e3], { sessionId: 's1', busy: true });
    const delta = diffThreadPage(prev, next);
    void (assert.ok(delta),
    assert.equal(delta.baseRev, prev.rev),
    assert.equal(delta.rev, next.rev),
    assert.deepEqual(
      delta.addedEntries?.map((e) => e.id),
      ['e2', 'e3'],
    ));
    const applied = applyThreadDelta(prev, delta);
    void (assert.ok(applied), assert.equal(applied.rev, next.rev), assert.equal(sameSnapshotState(applied, next), true));
  });
  it('handles sliding window dropBeforeSeq and removedIds losslessly', () => {
    const entries: ThreadEntry[] = Array.from({ length: 10 }, (_, i) => ({ id: `e${i + 1}`, seq: i + 1, role: i % 2 === 0 ? 'user' : 'assistant', kind: 'text', text: `msg ${i + 1}` }));
    const prev = makePage(entries, { sessionId: 's1', hasMore: false });
    const nextEntries: ThreadEntry[] = [...entries.slice(2).filter((e) => e.id !== 'e5'), { id: 'e11', seq: 11, role: 'user', kind: 'text', text: 'msg 11' }];
    const next = makePage(nextEntries, { sessionId: 's1', hasMore: true });
    const delta = diffThreadPage(prev, next);
    void (assert.ok(delta), assert.equal(delta.dropBeforeSeq, 3), assert.deepEqual(delta.removedIds, ['e5']));
    const applied = applyThreadDelta(prev, delta);
    void (assert.ok(applied), assert.equal(sameSnapshotState(applied, next), true));
  });
  it('returns null on session change, error, or baseRev mismatch', () => {
    const e1: ThreadEntry = { id: 'e1', seq: 1, role: 'user', kind: 'text', text: 'Hi' };
    const prev = makePage([e1], { sessionId: 's1' });
    const otherSession = makePage([e1], { sessionId: 's2' });
    assert.equal(diffThreadPage(prev, otherSession), null);
    const withError = makePage([e1], { sessionId: 's1', error: 'boom' });
    assert.equal(diffThreadPage(prev, withError), null);
    const next = makePage([e1, { id: 'e2', seq: 2, role: 'assistant', kind: 'text', text: 'Yo' }], { sessionId: 's1' });
    const delta = diffThreadPage(prev, next)!;
    assert.equal(applyThreadDelta({ ...prev, rev: 'wrong-rev' }, delta), null);
  });
});
