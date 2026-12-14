import assert from 'node:assert/strict';
import { test } from 'node:test';
import { threadLivePhase, type ThreadLivePhaseInput } from '../src/shared/thread-live.js';
import { presentThread, type ThreadRow } from '../src/shared/thread-presentation.js';
import type { ThreadEntry } from '../src/shared/worker-thread.js';
const T0 = Date.parse('2026-12-07T20:42:19.729Z');
let seq = 0;
const at = (ms: number) => ({ at: T0 + ms });
const prompt = (record: string, ms = 0, text = 'Read a.txt and reply with its first letter only.'): ThreadEntry => ({ id: `${record}:0`, seq: seq++, role: 'user', kind: 'text', text, ...at(ms) });
const reply = (id: string, ms: number, text = 'a'): ThreadEntry => ({ id, seq: seq++, role: 'assistant', kind: 'text', text, ...at(ms) });
const tool = (id: string, name: string, input: Record<string, unknown>, extra: Partial<ThreadEntry> = {}): ThreadEntry => ({
  id: `tool:${id}`,
  seq: seq++,
  role: 'assistant',
  kind: 'tool',
  name,
  input: JSON.stringify(input),
  output: 'Done',
  ...extra,
});
const outcome = (record: string, reason: string, ms?: number): ThreadEntry => ({
  id: `turn:${record}:${reason}`,
  seq: seq++,
  role: 'system',
  kind: 'notice',
  text: reason === 'cancelled' ? 'Turn cancelled' : `Turn ended · ${reason}`,
  ...(ms !== undefined ? at(ms) : {}),
});
type Activity = Extract<ThreadRow, { kind: 'activity' }>;
const activities = (rows: ThreadRow[]) => rows.filter((row): row is Activity => row.kind === 'activity');
test('a settled turn folds under its wall time and pins failed actions', () => {
  const rows = presentThread(
    [
      prompt('8af3'),
      tool('r1', 'Read', { file_path: '/repo/a.txt' }, at(2_000)),
      tool('e1', 'Edit', { file_path: '/repo/src/a/index.ts', old_str: 'a', new_str: 'b' }, at(4_000)),
      tool('e2', 'Edit', { file_path: '/repo/src/b/index.ts', old_str: 'a', new_str: 'b' }, at(5_000)),
      tool('e3', 'Edit', { file_path: '/repo/src/a/index.ts', old_str: 'b', new_str: 'c' }, at(6_000)),
      tool('e4', 'Edit', { file_path: '/repo/src/c.ts', old_str: 'a', new_str: 'b' }, { error: true, output: 'old_str not found', ...at(7_000) }),
      reply('a407:1', 23_400),
      outcome('8af3', 'completed', 23_400),
    ],
    false,
  );
  const [work] = activities(rows);
  assert.deepEqual(work.turn, { id: '8af3:0', first: true, current: false, outcome: 'completed', durationMs: 23_400, label: 'Worked for 23s', pinned: ['tool:e4'] });
});
test('a turn shows its total once, on its first stretch, and commentary or a steer never pulls work across', () => {
  const rows = presentThread(
    [
      prompt('p1'),
      tool('r1', 'Read', { file_path: '/repo/a.ts' }, at(1_000)),
      reply('m1:0', 2_000, 'Found it. Fixing now.'),
      tool('e1', 'Edit', { file_path: '/repo/a.ts', old_str: 'a', new_str: 'b' }, at(3_000)),
      prompt('steer', 4_000, 'Also update the tests'),
      tool('e2', 'Edit', { file_path: '/repo/a.test.ts', old_str: 'a', new_str: 'b' }, at(5_000)),
      reply('m2:0', 64_000, 'Done.'),
      outcome('p1', 'completed', 64_000),
    ],
    false,
  );
  const stretches = activities(rows);
  assert.deepEqual(
    stretches.map((row) => [row.turn?.id, row.turn?.first, row.turn?.label]),
    [
      ['p1:0', true, 'Worked for 1m 4s'],
      ['p1:0', false, 'Work details'],
      ['p1:0', false, 'Work details'],
    ],
  );
  assert.ok(rows.findIndex((row) => row.kind === 'message' && row.role === 'user' && row.id === 'steer:0') > rows.indexOf(stretches[1]), 'the steer stays between the stretches it split');
});
test('stopped and failed turns say so, and a turn whose outcome names another prompt has no time', () => {
  const stopped = presentThread([prompt('s1'), tool('x1', 'Execute', { command: 'sleep 9' }, { output: 'Tool execution cancelled by user', error: true, ...at(1_000) }), outcome('s1', 'cancelled', 4_200)], false);
  assert.equal(activities(stopped)[0].turn?.label, 'Stopped after 4s');
  const failed = presentThread([prompt('f1'), tool('x1', 'Read', { file_path: '/repo/a' }, at(1_000)), outcome('f1', 'model_rate_limited', 1_500)], false);
  void (assert.equal(activities(failed)[0].turn?.label, 'Turn failed after 1s'), assert.equal(activities(failed)[0].turn?.outcome, 'failed'));
  const unmatched = presentThread([prompt('u1'), tool('x1', 'Read', { file_path: '/repo/a' }, at(1_000)), reply('m:0', 2_000), outcome('other', 'completed', 2_000)], false);
  void (assert.equal(activities(unmatched)[0].turn?.label, 'Work details'), assert.equal(activities(unmatched)[0].turn?.durationMs, undefined));
  const untimed = presentThread([prompt('n1'), tool('x1', 'Read', { file_path: '/repo/a' }), reply('m:0', 2_000), outcome('n1', 'completed')], false);
  assert.equal(activities(untimed)[0].turn?.label, 'Work details');
});
test('a window that starts mid-turn names no first stretch', () => {
  const rows = presentThread([tool('e1', 'Edit', { file_path: '/repo/a.ts', old_str: 'a', new_str: 'b' }, at(1_000)), reply('m:0', 2_000), outcome('p0', 'completed', 2_000)], false);
  const [work] = activities(rows);
  void (assert.equal(work.turn?.id, 'partial:tool:e1'), assert.equal(work.turn?.first, false));
});
test('a live turn is current, and parallel reads of files sharing a name stay distinguishable', () => {
  const rows = presentThread(
    [prompt('live'), tool('r1', 'Read', { file_path: '/repo/src/a/index.ts' }, { output: undefined, ...at(1_000) }), tool('r2', 'Read', { file_path: '/repo/src/b/index.ts' }, { output: undefined, ...at(1_100) })],
    true,
  );
  const [work] = activities(rows);
  void (assert.equal(work.turn?.current, true), assert.equal(work.turn?.first, true), assert.equal(work.running, 'Reading b/index.ts'), assert.equal(work.runningMore, 1));
  const settledOne = presentThread([prompt('live'), tool('r1', 'Read', { file_path: '/repo/src/a/index.ts' }, { output: undefined, ...at(1_000) }), tool('r2', 'Read', { file_path: '/repo/src/b/index.ts' }, at(1_100))], true);
  void (assert.equal(activities(settledOne)[0].running, 'Reading index.ts'), assert.equal(activities(settledOne)[0].runningMore, undefined));
});
test('the live line names the action in progress, and a command or a file write is never a reply', () => {
  const live = (patch: Partial<ThreadLivePhaseInput>): ThreadLivePhaseInput => ({ working: 'working', tools: [], ...patch });
  const running = (entries: ThreadEntry[]) => {
    const row = activities(presentThread([prompt('q'), ...entries], true)).at(-1);
    return row?.running ? { label: row.running, more: row.runningMore ?? 0 } : undefined;
  };
  assert.deepEqual(threadLivePhase(live({})), { kind: 'working', label: 'Working', more: 0, line: true });
  assert.deepEqual(threadLivePhase(live({ working: 'thinking', stream: { kind: 'thinking', text: 'Which file?' } })), { kind: 'thinking', label: 'Thinking', more: 0, line: false });
  assert.equal(threadLivePhase(live({ working: 'executing_tool' }), running([tool('r', 'Read', { file_path: '/repo/src/shared/thread-status.ts' }, { output: undefined })]))?.label, 'Reading thread-status.ts');
  assert.equal(threadLivePhase(live({ working: 'executing_tool' }), running([tool('c', 'Create', { file_path: '/repo/notes/hello.md', content: 'hello' }, { output: undefined })]))?.label, 'Creating hello.md');
  assert.equal(threadLivePhase(live({ working: 'executing_tool' }), running([tool('e', 'Execute', { command: 'npm test', summary: 'Run thread label tests' }, { output: undefined })]))?.label, 'Running thread label tests');
  assert.equal(threadLivePhase(live({ working: 'executing_tool' }), running([tool('e', 'Execute', { command: 'wc -l a', summary: 'Line counts of thread files' }, { output: undefined })]))?.label, 'Running line counts of thread files');
  assert.deepEqual(threadLivePhase(live({ working: 'streaming_assistant_message' })), { kind: 'working', label: 'Working', more: 0, line: true });
  assert.equal(threadLivePhase(live({ working: 'streaming_assistant_message', stream: { kind: 'text', text: 'The release' } }))?.line, false, 'the growing reply is the activity');
  assert.equal(threadLivePhase(live({ working: 'idle' })), undefined);
});
test('a blocking request, setup and retries own the live state over tools, text and thoughts', () => {
  const tools = [{ id: 'tool:x', name: 'Execute' }];
  const busy = { label: 'Running npm test', more: 0 };
  assert.deepEqual(threadLivePhase({ working: 'executing_tool', tools, waiting: { kind: 'permission' } }, busy), { kind: 'blocked', label: 'Needs approval', more: 0, line: false });
  assert.equal(threadLivePhase({ working: 'waiting_for_tool_confirmation', tools, waiting: { kind: 'question' } })?.label, 'Waiting for your answer');
  assert.equal(threadLivePhase({ working: 'thinking', tools, waiting: { kind: 'spec' }, stream: { kind: 'text', text: 'Plan' } })?.label, 'Awaiting review');
  assert.equal(threadLivePhase({ working: 'compacting_conversation', tools: [] }, busy)?.label, 'Compacting conversation');
  assert.equal(threadLivePhase({ working: 'thinking', label: 'Retrying in 4s…', tools: [] })?.label, 'Retrying in 4s…');
  assert.equal(threadLivePhase({ working: 'executing_tool', tools: [{ name: 'Read', session: 'child' }] })?.label, 'Working');
  assert.deepEqual(threadLivePhase({ working: 'executing_tool', tools: [{ name: 'Grep' }] }, { label: 'Reading a.ts', more: 1 }), { kind: 'tool', label: 'Reading a.ts', more: 2, line: true });
});
test('failures, handoffs and deliverables stay pinned outside a shut fold', () => {
  const rows = presentThread(
    [
      prompt('d1'),
      tool('w1', 'Create', { file_path: '/repo/notes/report.md', content: '# Report' }, at(1_000)),
      tool('w2', 'Create', { file_path: '/repo/src/util.ts', content: 'export {}' }, at(1_100)),
      tool('x1', 'Execute', { command: 'npm test', summary: 'Run the tests' }, { error: true, output: 'Command failed', ...at(1_200) }),
      reply('m:0', 3_000),
      outcome('d1', 'completed', 3_000),
    ],
    false,
  );
  assert.deepEqual(activities(rows)[0].turn?.pinned, ['tool:w1', 'tool:x1']);
});
test('a thought after the answer is not a stretch of work: it keeps its own Thought line, unfolded', () => {
  const rows = presentThread(
    [
      prompt('q1'),
      { id: 'q1t:0', seq: seq++, role: 'assistant', kind: 'thinking', text: 'Read it first.', ...at(500) },
      tool('r1', 'Read', { file_path: '/repo/a.txt' }, at(1_000)),
      reply('q1m:0', 2_000),
      { id: 'q1t2:0', seq: seq++, role: 'assistant', kind: 'thinking', text: 'That answers it.', ...at(2_500) },
      outcome('q1', 'completed', 3_000),
    ],
    false,
  );
  const [work, after] = activities(rows);
  void (assert.equal(work.turn?.label, 'Worked for 3s'), assert.ok(after, 'the trailing thought is still a row'), assert.equal(after.turn, undefined, 'no "Work details" fold around a lone thought'));
});
test('a stopped turn says so once, on its turn line, not again as a notice', () => {
  const rows = presentThread([prompt('s1'), tool('x1', 'Execute', { command: 'sleep 30' }, { error: true, output: 'Tool execution cancelled by user', ...at(10_000) }), outcome('s1', 'cancelled', 10_000)], false);
  void (assert.equal(activities(rows)[0].turn?.label, 'Stopped after 10s'), assert.equal(rows.filter((row) => row.kind === 'notice').length, 0));
  const early = presentThread([prompt('s2'), outcome('s2', 'cancelled', 1_000)], false);
  assert.deepEqual(
    early.filter((row) => row.kind === 'notice').map((row) => row.kind === 'notice' && row.text),
    ['Turn cancelled'],
  );
});
