import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { activityLiveLabel, latestThreadPlan, presentThread, type ThreadRow } from '../src/shared/thread-presentation.js';
import type { ThreadEntry } from '../src/shared/worker-thread.js';
const tool = (id: string, name: string, input: Record<string, unknown> = {}, extra: Partial<ThreadEntry> = {}): ThreadEntry => ({
  id,
  seq: Number(id.replace(/\D/g, '')) || 0,
  role: 'assistant',
  kind: 'tool',
  name,
  input: JSON.stringify(input),
  output: 'Done',
  ...extra,
});
const actionsOf = (row: ThreadRow | undefined) => (row?.kind === 'activity' ? row.blocks.flatMap((block) => (block.kind === 'tools' ? block.actions : [])) : []);
const cancelledOf = (row: ThreadRow | undefined) => Number((row?.kind === 'activity' && /(\d+) cancelled/.exec(row.status ?? '')?.[1]) || 0);
const text = (id: string, role: 'user' | 'assistant' = 'assistant'): ThreadEntry => ({ id, seq: 0, role, kind: 'text', text: 'The release is published.' });
test('current MCP names present as the server tool they are', () => {
  for (const name of ['droid-office__team_hire', 'droid-office___team_hire']) {
    const rows = presentThread([tool('t1', name, { task: 'Ship it' })], false);
    const action = actionsOf(rows[0])[0];
    void (assert.equal(action?.title, 'Ran a subagent', name), assert.equal(action?.category, 'delegate', name));
  }
  for (const name of ['memory__recall', 'memory___recall']) {
    const rows = presentThread([tool('t1', name, { query: 'hooks' })], false);
    assert.equal(actionsOf(rows[0])[0]?.category, 'memory', name);
  }
});
const capturedEntries = (name: string): ThreadEntry[] =>
  JSON.parse(readFileSync(new URL('../android/core/src/androidHostTest/resources/thread-presentation-golden.json', import.meta.url), 'utf8')).cases.find((example: { name: string }) => example.name === name).entries;
const capturedCrash = () => capturedEntries('unit_real_crash_wrapper_flushed_by_a_later_stop');
const capturedCancellation = () => {
  const [wrapper, child] = capturedCrash();
  return [{ ...wrapper, resultSeq: undefined }, child];
};
test('failed wrappers and bookkeeping cannot be silently hidden', () => {
  const rows = presentThread([tool('s1', 'Script', {}, { error: true }), tool('t2', 'TodoWrite', {}, { error: true }), tool('r3', 'Read')], false);
  assert.equal(rows[0].kind, 'activity');
  if (rows[0].kind !== 'activity') return;
  void (assert.equal(rows[0].state, 'failed'), assert.equal(rows[0].failed.length, 2), assert.equal(actionsOf(rows[0]).length, 3));
});
test('unknown results are not presented as successful and historical pending tools are not running', () => {
  for (const [busy, expected] of [
    [true, 'working'],
    [false, 'incomplete'],
  ] as const) {
    const rows = presentThread([tool('e1', 'Execute', {}, { output: undefined })], busy);
    assert.equal(rows[0].kind, 'activity');
    if (rows[0].kind === 'activity') assert.equal(rows[0].state, expected);
  }
  const rows = presentThread([tool('e1', 'Execute', {}, { output: undefined }), text('answer')], true);
  assert.equal(rows[0].kind, 'activity');
  if (rows[0].kind === 'activity') assert.equal(rows[0].state, 'incomplete');
});
test('a real cancellation stays quiet without concealing an earlier genuine failure', () => {
  const rows = presentThread(
    [
      tool('r1', 'Read', { file_path: '/missing' }, { error: true, output: 'File not found' }),
      tool('e2', 'Execute', {}, { error: true, output: 'Tool execution cancelled by user' }),
      { id: 'turn:t:cancelled', seq: 3, role: 'system', kind: 'notice', text: 'Turn cancelled' },
    ],
    false,
  );
  assert.equal(rows[0].kind, 'activity');
  if (rows[0].kind !== 'activity') return;
  void (assert.equal(cancelledOf(rows[0]), 1), assert.equal(rows[0].status, '1 cancelled'), assert.equal(rows[0].failed.length, 1), assert.equal(actionsOf(rows[0])[1].state, 'cancelled'));
  assert.equal(actionsOf(rows[0])[1].result, 'Cancelled');
  const explicit = presentThread([tool('e2', 'Execute', {}, { error: true, output: 'Tool execution cancelled by user' })], false)[0];
  assert.equal(explicit.kind, 'activity');
  if (explicit.kind === 'activity') void (assert.equal(explicit.state, 'cancelled'), assert.equal(actionsOf(explicit)[0].state, 'cancelled'), assert.equal(cancelledOf(explicit), 1));
});
test('unit capture variants: malformed, truncated or unknown wrapper outcomes never prove owner cancellation', () => {
  const [wrapper, child] = capturedCancellation();
  for (const output of [
    'Tool execution was interrupted',
    'Tool execution was cancelled',
    'Error: Tool execution cancelled by us',
    'Error: Tool execution cancelled by user.json',
    'Error: Tool execution cancelled by user\nSyntaxError: Unexpected token',
    '{"error":"Error: Tool execution cancelled by user"}',
  ]) {
    const row = presentThread([{ ...wrapper, output }, child], false)[0];
    assert.equal(row.kind, 'activity');
    if (row.kind === 'activity') void (assert.equal(row.failed.length, 2, output), assert.equal(cancelledOf(row), 0, output));
  }
  const row = presentThread([{ ...wrapper, error: false }, child], false)[0];
  if (row.kind === 'activity') void (assert.equal(row.failed.length, 1, 'a non-error wrapper is not cancellation evidence'), assert.equal(cancelledOf(row), 0));
});
test('unit capture variants: owner-cancelled wrappers never conceal independent child or wrapper errors', () => {
  const [wrapper, child] = capturedCancellation();
  const missing = tool('read-cancelled-file', 'Read', { file_path: '/tmp/cancelled.json' }, { error: true, output: "Error reading file: ENOENT: no such file or directory, access '/tmp/cancelled.json'" });
  for (const failedChild of [missing, { ...child, output: 'SyntaxError: Unexpected token' }, { ...child, output: 'Tool execution was interrupted by an external signal' }]) {
    const row = presentThread([wrapper, failedChild], false)[0];
    assert.equal(row.kind, 'activity');
    if (row.kind === 'activity') void (assert.equal(row.failed.length, 1), assert.equal(row.failed[0].id, failedChild.id), assert.equal(cancelledOf(row), 1), assert.equal(actionsOf(row)[0].causedBy, undefined));
  }
  const row = presentThread(
    [
      { ...wrapper, output: 'SyntaxError: Unexpected token' },
      { ...child, output: 'Tool execution cancelled by user' },
    ],
    false,
  )[0];
  if (row.kind === 'activity') void (assert.equal(row.failed[0].id, wrapper.id), assert.equal(cancelledOf(row), 1));
});
test('unit: crash/resume interruption stays Failed without explicit owner evidence, even next to a cancellation notice', () => {
  const child = capturedCrash()[1];
  for (const entries of [[child], [child, { id: 'turn:unknown:cancelled', seq: 2, role: 'system', kind: 'notice', text: 'Turn cancelled' } as ThreadEntry]]) {
    const row = presentThread(entries, false)[0];
    assert.equal(row.kind, 'activity');
    if (row.kind === 'activity') void (assert.equal(row.failed.length, 1), assert.equal(cancelledOf(row), 0), assert.equal(row.state, 'failed'));
  }
});
test('a filename mentioning cancelled cannot turn a genuine read failure into a cancellation', () => {
  const rows = presentThread(
    [
      tool(
        'r1',
        'Read',
        { file_path: '/tmp/office-clone-qeTy/floors/droid-office/cancelled.json' },
        { error: true, output: "Error reading file: ENOENT: no such file or directory, access '/tmp/office-clone-qeTy/floors/droid-office/cancelled.json'" },
      ),
      { id: 'turn:t:cancelled', seq: 2, role: 'system', kind: 'notice', text: 'Turn cancelled' },
    ],
    false,
  );
  assert.equal(rows[0].kind, 'activity');
  if (rows[0].kind === 'activity') void (assert.equal(rows[0].state, 'failed'), assert.equal(actionsOf(rows[0])[0].state, 'failed'), assert.equal(cancelledOf(rows[0]), 0));
});
test('todo updates feed latestThreadPlan without attaching inline plans to transcript tool blocks', () => {
  const entries: ThreadEntry[] = [
    tool('s1', 'Script', {}, { error: true, output: 'Script failed' }),
    { id: 'todo:1', seq: 2, role: 'assistant', kind: 'todo', text: '1. [in_progress] Map references\n2. [pending] Run checks' },
    tool('r1', 'Read', { file_path: '/repo/src/a.ts' }, { seq: 3 }),
  ];
  const rows = presentThread(entries, false);
  void (assert.equal(rows.length, 1), assert.equal(rows[0].kind, 'activity'));
  if (rows[0].kind === 'activity') for (const block of rows[0].blocks) assert.equal('plan' in block, false, 'inline plan snapshots stay out of transcript blocks');
  const active = latestThreadPlan(entries, false);
  assert.deepEqual(
    active?.steps.map((s) => ({ done: s.done, active: s.active, text: s.text })),
    [
      { done: false, active: true, text: 'Map references' },
      { done: false, active: false, text: 'Run checks' },
    ],
  );
});
test('a running stretch folds into one present-tense line that turns past tense once it finishes', () => {
  const entries = [tool('e1', 'Execute', { summary: 'Build' }), tool('e2', 'Execute', { summary: 'Test' }), tool('r3', 'Read', { file_path: '/repo/a.ts' }), tool('e4', 'Execute', { summary: 'Lint' }, { output: undefined })];
  const live = presentThread(entries, true)[0];
  void (assert.ok(live.kind === 'activity' && live.live), assert.equal(activityLiveLabel(live.blocks), 'Running 3 commands · Reading a file'));
  const done = presentThread([...entries.slice(0, 3), { ...entries[3], output: 'Done' }], false)[0];
  void (assert.ok(done.kind === 'activity' && !done.live), assert.equal(done.label, 'Ran 3 commands · Read a file'));
  const edits = presentThread([tool('d1', 'Edit', { file_path: '/repo/a.ts' }), tool('d2', 'Edit', { file_path: '/repo/a.ts' }), tool('d3', 'Create', { file_path: '/repo/b.ts' }, { output: undefined })], true)[0];
  void (assert.ok(edits.kind === 'activity'), assert.equal(activityLiveLabel(edits.blocks), edits.label.replace('Edited', 'Editing').replace('Created', 'Creating')), assert.equal(activityLiveLabel([]), 'Thinking'));
  const pauses = presentThread([tool('p1', 'Loop', { action: 'pause' }), tool('p2', 'Loop', { action: 'pause' }, { output: undefined })], true)[0];
  void (assert.ok(pauses.kind === 'activity'), assert.equal(activityLiveLabel(pauses.blocks), 'Pausing 2 loops'));
});
