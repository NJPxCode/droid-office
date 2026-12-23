import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detailedThreadRows, ThreadHistory } from '../src/client/thread-history.js';
import { pageRows, presentThread, type ThreadPresentation, type ThreadRow } from '../src/shared/thread-presentation.js';
import type { ThreadEntry } from '../src/shared/worker-thread.js';
const entry = (seq: number, extra: Partial<ThreadEntry> = {}): ThreadEntry => ({ id: `e-${seq}`, seq, role: 'assistant', kind: 'text', text: `Message ${seq}`, ...extra });
test('Detailed retains a tool-only run with no ordinary presentation row', () => {
  const entries = [entry(1), entry(2, { kind: 'tool', name: 'Skill', output: 'Loaded' }), entry(3)];
  const normal = presentThread(entries, false);
  assert.deepEqual(
    normal.map((row) => row.id),
    ['e-1', 'e-3'],
  );
  const detailed = detailedThreadRows(normal, entries, false);
  assert.deepEqual(
    detailed.map((row) => row.id),
    ['e-1', 'detail:e-2', 'e-3'],
  );
  const row = detailed[1];
  assert.equal(row.kind === 'activity' && row.blocks[0].kind === 'tools' && row.blocks[0].actions[0].id, 'e-2');
});
test('latest pages update tool results without losing loaded history', () => {
  const h = new ThreadHistory();
  void (h.apply({ sessionId: 'one', entries: [entry(3), entry(4, { kind: 'tool' })], hasMore: true }), h.apply({ sessionId: 'one', entries: [entry(1), entry(2)], hasMore: false, before: 3 }));
  void (h.apply({ sessionId: 'one', entries: [entry(4, { kind: 'tool', output: 'done' }), entry(5)], hasMore: true }),
  assert.deepEqual(
    h.entries.map((e) => e.seq),
    [1, 2, 3, 4, 5],
  ));
  void (assert.equal(h.entries[3].output, 'done'), assert.equal(h.hasMore, false));
});
test('session changes and conversation rewrites discard stale entries', () => {
  const h = new ThreadHistory();
  void (h.apply({ sessionId: 'one', entries: [entry(1), entry(5)], hasMore: false }),
  h.apply({ sessionId: 'two', entries: [entry(8)], hasMore: true }),
  assert.deepEqual(
    h.entries.map((e) => e.seq),
    [8],
  ));
  void (h.apply({ sessionId: 'two', entries: [entry(2)], hasMore: false }),
  assert.deepEqual(
    h.entries.map((e) => e.seq),
    [2],
  ));
  void (h.apply({ sessionId: 'two', entries: [entry(2, { id: 'replacement' })], hasMore: false }), assert.equal(h.entries[0].id, 'replacement'), h.apply({ sessionId: 'two', entries: [], hasMore: false }));
  assert.deepEqual(h.entries, []);
});
test('a conflicting ID at a shared sequence resets the old prefix in either order', () => {
  for (const ids of [
    ['e-2', 'replacement'],
    ['replacement', 'e-2'],
  ]) {
    const h = new ThreadHistory();
    h.apply({ sessionId: 'one', entries: [entry(1), entry(2)], hasMore: false });
    h.apply({ sessionId: 'one', entries: ids.map((id) => entry(2, { id })), hasMore: true });
    assert.deepEqual(
      h.entries.map((e) => e.id),
      ['e-2', 'replacement'],
    );
    assert.equal(h.hasMore, true);
  }
});
test('a missed page never silently leaves a hole in the conversation', () => {
  const h = new ThreadHistory();
  void (h.apply({ sessionId: 'one', entries: [entry(1), entry(2)], hasMore: false }), h.apply({ sessionId: 'one', entries: [entry(150), entry(151)], hasMore: true }));
  void (assert.deepEqual(
    h.entries.map((e) => e.seq),
    [150, 151],
  ),
  assert.equal(h.hasMore, true));
});
test('paging deduplicates IDs, sorts entries and bounds loaded history', () => {
  const h = new ThreadHistory();
  void (h.apply({ sessionId: 'one', entries: [entry(3), entry(2)], hasMore: true }), h.apply({ sessionId: 'one', entries: [entry(1), entry(2)], hasMore: false, before: 3 }));
  void (assert.deepEqual(
    h.entries.map((e) => e.seq),
    [1, 2, 3],
  ),
  h.apply({ sessionId: 'one', entries: Array.from({ length: 2100 }, (_, i) => entry(i + 1)), hasMore: false }),
  assert.equal(h.entries.length, 2000));
  void (assert.equal(h.entries[0].seq, 101), assert.equal(h.hasMore, true), h.apply({ sessionId: 'one', entries: Array.from({ length: 100 }, (_, i) => entry(i + 1)), hasMore: false, before: 101 }));
  void (assert.equal(h.entries[0].seq, 1), assert.equal(h.entries.at(-1)?.seq, 2000), assert.equal(h.historical, true), h.apply({ sessionId: 'one', entries: [entry(2200)], hasMore: true }));
  void (assert.equal(h.entries.at(-1)?.seq, 2000), h.clear(), assert.equal(h.entries.length, 0), assert.equal(h.sessionId, undefined), assert.equal(h.historical, false));
});
const tool = (seq: number): ThreadEntry => ({ id: `t-${seq}`, seq, role: 'assistant', kind: 'tool', name: 'Read', input: '{}', output: 'Done' });
const page = (all: ThreadEntry[], from: number, to: number, before?: number) => {
  const entries = all.slice(from, to);
  const presentation: ThreadPresentation = { version: 1, rows: pageRows(presentThread(all, false), entries, before) };
  return { sessionId: 'one', entries, hasMore: from > 0, presentation, ...(before !== undefined ? { before } : {}) };
};
test('rows the office built keep a group whole across a page start and join earlier pages once', () => {
  const all = [entry(0, { role: 'user' }), ...Array.from({ length: 6 }, (_, i) => tool(i + 1)), entry(7)];
  const h = new ThreadHistory();
  void (h.apply(page(all, 5, 8)),
  assert.deepEqual(
    h.rows.map((row) => [row.id, row.from, row.to]),
    [
      ['activity:t-1', 1, 6],
      ['e-7', 7, 7],
    ],
  ),
  h.apply(page(all, 2, 5, 5)),
  h.apply(page(all, 0, 2, 2)));
  void (assert.deepEqual(h.rows, presentThread(all, false)), assert.equal(h.unsupported, false));
});
test('a latest page replaces the rows from its first row on, and a session change drops them', () => {
  const all = [entry(0, { role: 'user' }), tool(1), tool(2)];
  const h = new ThreadHistory();
  h.apply(page(all, 0, 3));
  const grown = [...all, tool(3), entry(4)];
  void (h.apply(page(grown, 2, 5)),
  assert.deepEqual(h.rows, presentThread(grown, false)),
  h.apply({ ...page(grown, 2, 5), sessionId: 'two' }),
  assert.deepEqual(
    h.rows.map((row) => row.id),
    ['activity:t-1', 'e-4'],
  ));
  void (h.apply({ sessionId: 'two', entries: [], hasMore: false, presentation: { version: 1, rows: [] } }), assert.deepEqual(h.rows, []));
});
test('a presentation this client cannot read shows nothing rather than guessing', () => {
  const h = new ThreadHistory();
  void (h.apply({ ...page([entry(1)], 0, 1), presentation: { version: 2, rows: [] } as unknown as ThreadPresentation }), assert.equal(h.unsupported, true), assert.deepEqual(h.rows, []));
  void (h.apply({ sessionId: 'one', entries: [entry(1)], hasMore: false }), assert.equal(h.unsupported, true, 'an office from before the model sends none'));
});
test('bounding loaded history drops the rows outside it', () => {
  const all = Array.from({ length: 2100 }, (_, i) => entry(i, { role: i % 2 ? 'assistant' : 'user' }));
  const h = new ThreadHistory();
  void (h.apply(page(all, 0, 2100)), assert.equal(h.rows.length, 2000), assert.equal(h.rows[0].from, 100));
});
const windowPage = (entries: ThreadEntry[]) => ({ sessionId: 'one', entries, hasMore: true, presentation: { version: 1, rows: presentThread(entries, false) } });
const actionsOf = (row: ThreadRow) => (row.kind === 'activity' ? row.blocks.flatMap((block) => (block.kind === 'tools' ? block.actions : [])) : []);
test('an earlier disk page keeps its activity prefix before the first held row', () => {
  for (const failed of [undefined, 975, 1025]) {
    const all = Array.from({ length: 200 }, (_, i) => ({ ...tool(i + 950), ...(i + 950 === failed ? { error: true, output: 'ENOENT: no such file' } : {}) }));
    const h = new ThreadHistory();
    h.apply(page(all.slice(50), 50, 150));
    const held = h.rows[0];
    const earlier = page(all.slice(0, 100), 0, 100, 1050);
    void (h.apply(earlier),
    assert.deepEqual(
      h.rows.map((row) => [row.from, row.to]),
      [
        [950, 999],
        [1000, 1149],
      ],
    ),
    assert.equal(h.rows[1], held, 'the held row stays intact'));
    const prefix = h.rows[0];
    assert.ok(prefix.kind === 'activity');
    const ids = all.slice(0, 50).map((entry) => entry.id);
    void (assert.deepEqual(prefix.sourceIds, ids),
    assert.deepEqual(
      actionsOf(prefix).map((action) => action.id),
      ids,
    ),
    assert.deepEqual(
      prefix.failed.map((failure) => failure.id),
      failed === 975 ? ['t-975'] : [],
    ));
    void (assert.equal(prefix.state, failed === 975 ? 'failed' : 'complete'), assert.equal(prefix.label, 'Earlier activity'), assert.equal(prefix.live, false), assert.equal(prefix.status, undefined));
    assert.equal(prefix.running, undefined);
    const block = prefix.blocks[0];
    void (assert.ok(block.kind === 'tools'), assert.equal(block.label, 'Earlier tools'), assert.equal(block.state, failed === 975 ? 'failed' : 'complete'), assert.equal(block.live, false));
    void (assert.deepEqual(
      h.rows.flatMap((row) => actionsOf(row).map((action) => action.id)),
      all.map((entry) => entry.id),
    ),
    assert.deepEqual(h.entries, all),
    h.apply(earlier));
    assert.equal(h.rows.length, 2, 'loading the same earlier page never duplicates its prefix');
  }
});
test('a window that slid past an activity keeps the prefix this client still holds', () => {
  const all = [entry(0, { role: 'user' }), ...Array.from({ length: 9 }, (_, i) => tool(i + 1))];
  const h = new ThreadHistory();
  void (h.apply(windowPage(all)),
  assert.deepEqual(
    h.rows.map((row) => [row.id, row.from, row.to]),
    [
      ['e-0', 0, 0],
      ['activity:t-1', 1, 9],
    ],
  ),
  h.apply(windowPage(all.slice(5))));
  assert.deepEqual(
    h.rows.map((row) => [row.id, row.from, row.to]),
    [
      ['e-0', 0, 0],
      ['activity:t-1', 1, 4],
      ['activity:t-5', 5, 9],
    ],
  );
  const prefix = h.rows[1];
  void (assert.ok(prefix.kind === 'activity'),
  assert.deepEqual(prefix.sourceIds, ['t-1', 't-2', 't-3', 't-4']),
  assert.deepEqual(
    actionsOf(prefix).map((item) => item.id),
    ['t-1', 't-2', 't-3', 't-4'],
  ));
  void (assert.equal(prefix.live, false, 'the live part of the run is the newest row'), assert.equal(prefix.label, 'Earlier activity'), assert.equal(prefix.state, 'complete'), assert.equal(prefix.status, undefined));
  assert.equal(prefix.running, undefined);
});
test('a clipped tool block drops suffix work without changing earlier whole blocks', () => {
  const all = [tool(1), entry(2, { kind: 'thinking', text: 'Consider the files' }), ...Array.from({ length: 7 }, (_, i) => tool(i + 3))];
  all[8] = { ...all[8], output: undefined };
  const rows = presentThread(all, true);
  const original = rows[0];
  assert.ok(original.kind === 'activity');
  const run = original.blocks[2];
  assert.ok(run.kind === 'tools' && run.live && run.state === 'working');
  const h = new ThreadHistory();
  h.apply({ ...windowPage(all), presentation: { version: 1, rows } });
  const next = { ...windowPage(all.slice(4)), presentation: { version: 1, rows: presentThread(all.slice(4), true) } };
  h.apply(next);
  const prefix = h.rows[0];
  void (assert.ok(prefix.kind === 'activity'), assert.equal(prefix.blocks[0], original.blocks[0], 'a whole tool block keeps its metadata'));
  assert.equal(prefix.blocks[1], original.blocks[1], 'the thought stays in order');
  const clipped = prefix.blocks[2];
  void (assert.ok(clipped.kind === 'tools'), assert.deepEqual(clipped, { ...run, label: 'Earlier tools', state: 'complete', live: false, actions: run.actions.slice(0, 2) }));
  assert.equal(h.rows[1], next.presentation.rows[0], 'the live suffix stays unchanged');
});
test('a clipped prefix keeps the failures the office reported for it', () => {
  const all = [entry(0, { role: 'user' }), tool(1), { ...tool(2), error: true, output: 'ENOENT: no such file' }, ...Array.from({ length: 6 }, (_, i) => tool(i + 3))];
  const h = new ThreadHistory();
  h.apply(windowPage(all));
  const before = h.rows[1];
  void (assert.ok(before.kind === 'activity' && before.failed.length === 1), h.apply(windowPage(all.slice(5))));
  const prefix = h.rows[1];
  void (assert.ok(prefix.kind === 'activity'),
  assert.deepEqual(
    prefix.failed.map((failure) => failure.id),
    ['t-2'],
  ),
  assert.equal(prefix.state, 'failed'));
  void (assert.equal(prefix.blocks[0].kind === 'tools' && prefix.blocks[0].state, 'failed'), assert.equal(prefix.status, undefined, 'the status line would count the whole run again'));
  const rest = h.rows[2];
  void (assert.ok(rest.kind === 'activity'), assert.deepEqual(rest.failed, [], 'a failure the window still holds is never counted twice'));
});
test('a failure past the cut stays with the row that reports it', () => {
  const all = [entry(0, { role: 'user' }), ...Array.from({ length: 8 }, (_, i) => tool(i + 1)), { ...tool(9), error: true, output: 'ENOENT: no such file' }];
  const h = new ThreadHistory();
  void (h.apply(windowPage(all)), h.apply(windowPage(all.slice(5))));
  const prefix = h.rows[1];
  void (assert.ok(prefix.kind === 'activity'), assert.deepEqual(prefix.failed, [], 'the prefix holds no failure of its own'), assert.equal(prefix.state, 'complete', 'and never claims the run failed'));
  const block = prefix.blocks[0];
  void (assert.ok(block.kind === 'tools'), assert.equal(block.label, 'Earlier tools'), assert.equal(block.state, 'complete', 'the nested block never claims a removed suffix failed'), assert.equal(block.live, false));
  const rest = h.rows[2];
  void (assert.ok(rest.kind === 'activity'),
  assert.deepEqual(
    rest.failed.map((failure) => failure.id),
    ['t-9'],
  ),
  assert.equal(rest.state, 'failed'));
});
test('rowPrefix preserves V3 card kinds and structured action metadata across window slides and clipped blocks', () => {
  const editEntry: ThreadEntry = {
    id: 't-edit',
    seq: 1,
    role: 'assistant',
    kind: 'tool',
    name: 'Edit',
    input: JSON.stringify({ file_path: 'src/app.ts', old_str: 'const x = 1;\n', new_str: 'const x = 2;\n' }),
    output: 'Updated src/app.ts',
  };
  const cmdEntry: ThreadEntry = { id: 't-cmd', seq: 2, role: 'assistant', kind: 'tool', name: 'Execute', input: JSON.stringify({ command: 'npm test', summary: 'Run tests' }), output: 'PASS' };
  const laterReads = Array.from({ length: 5 }, (_, idx) => tool(idx + 3));
  const all = [entry(0, { role: 'user' }), editEntry, cmdEntry, ...laterReads];
  const h = new ThreadHistory();
  void (h.apply(windowPage(all)), h.apply(windowPage(all.slice(4))));
  const prefix = h.rows[1];
  void (assert.ok(prefix && prefix.kind === 'activity'), assert.equal(prefix.blocks.length, 3), assert.ok(prefix.blocks[0].kind === 'tools'), assert.equal(prefix.blocks[0].card, 'change'));
  void (assert.equal(prefix.blocks[0].actions[0].changes?.[0]?.path, 'src/app.ts'), assert.ok(prefix.blocks[1].kind === 'tools'), assert.equal(prefix.blocks[1].card, 'command'));
  void (assert.equal(prefix.blocks[1].actions[0].command?.command, 'npm test'), assert.ok(prefix.blocks[2].kind === 'tools'), assert.equal(prefix.blocks[2].card, undefined));
  assert.equal(prefix.blocks[2].label, 'Earlier tools');
  const syntheticCardRow: ThreadRow = {
    kind: 'activity',
    id: 'activity:c-1',
    from: 10,
    to: 11,
    sourceIds: ['c-1', 'c-2'],
    label: 'Ran 2 commands',
    state: 'complete',
    live: true,
    open: false,
    failed: [],
    blocks: [
      {
        kind: 'tools',
        id: 'tools:c-1',
        label: 'Ran 2 commands',
        state: 'complete',
        live: true,
        open: false,
        card: 'command',
        actions: [
          { id: 'c-1', title: 'Ran npm lint', category: 'command', state: 'complete', status: '', result: 'Result', open: false, card: 'command', command: { command: 'npm run lint' } },
          { id: 'c-2', title: 'Ran npm test', category: 'command', state: 'complete', status: '', result: 'Result', open: false, card: 'command', command: { command: 'npm test' } },
        ],
      },
    ],
  };
  const h2 = new ThreadHistory();
  h2.apply({
    sessionId: 'two',
    entries: [
      { id: 'c-1', seq: 10, role: 'assistant', kind: 'tool', name: 'Execute', input: '{"command":"npm run lint"}', output: 'ok' },
      { id: 'c-2', seq: 11, role: 'assistant', kind: 'tool', name: 'Execute', input: '{"command":"npm test"}', output: 'ok' },
    ],
    hasMore: true,
    presentation: { version: 1, rows: [syntheticCardRow] },
  });
  h2.apply({
    sessionId: 'two',
    entries: [{ id: 'c-2', seq: 11, role: 'assistant', kind: 'tool', name: 'Execute', input: '{"command":"npm test"}', output: 'ok' }],
    hasMore: true,
    presentation: { version: 1, rows: [{ ...syntheticCardRow, id: 'activity:c-2', from: 11, to: 11, sourceIds: ['c-2'] }] },
  });
  const clippedPrefix = h2.rows[0];
  void (assert.ok(clippedPrefix.kind === 'activity'), assert.ok(clippedPrefix.blocks[0].kind === 'tools'), assert.equal(clippedPrefix.blocks[0].card, 'command'), assert.equal(clippedPrefix.blocks[0].actions.length, 1));
  assert.equal(clippedPrefix.blocks[0].actions[0].id, 'c-1');
});
