import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { DropStore } from '../src/server/drops.js';
import { WorkerThreadReader } from '../src/server/worker-thread.js';
import { withImages } from '../src/shared/drops.js';
import { WorkerManager } from '../src/server/workers.js';
import { LABEL_TEXT_CHARS } from '../src/shared/worker-labels.js';
import { presentThread, threadOutputText, type ThreadModelAction } from '../src/shared/thread-presentation.js';
const message = (id: string, role: string, content: unknown, extra = {}) => ({ type: 'message', id, parentId: 'previous-message', timestamp: '2026-10-26T12:00:00.000Z', message: { role, content, ...extra }, seq: 3 });
const text = (id: string, value: string, role = 'assistant') => message(id, role, [{ type: 'text', text: value }]);
const lines = (...rows: unknown[]) => `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;
async function rig(t: TestContext, rows: unknown[] = [], limits?: { sessions: number; entries: number; bytes: number }) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'office-worker-thread-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = { sessionId: 'test-session', cwd: path.join(root, 'project') };
  const directory = path.join(root, source.cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
  await mkdir(directory);
  const file = path.join(directory, `${source.sessionId}.jsonl`);
  return await writeFile(file, lines({ type: 'session_start', id: source.sessionId, cwd: source.cwd, title: 'Sanitized session' }, ...rows)), { root, source, file, reader: new WorkerThreadReader(root, limits) };
}
test('label projection keeps visible text independently of a tool-heavy thread window', async (t) => {
  const { root, source } = await rig(t, [
    text('prompt', 'Fix the worker labels', 'user'),
    text('progress', 'Checking cancellation and final updates'),
    ...Array.from({ length: 1200 }, (_, i) => message(`tool-${i}`, 'assistant', [{ type: 'tool_use', id: `call-${i}`, name: 'Read', input: { file_path: 'PRIVATE_TOOL_ARGUMENT' } }])),
    message('result', 'user', [{ type: 'tool_result', tool_use_id: 'call-1199', content: 'PRIVATE_RESULT' }]),
    message('thinking', 'assistant', [
      { type: 'thinking', thinking: 'PRIVATE_THINKING' },
      { type: 'image', source: { type: 'base64', data: 'PRIVATE_IMAGE' } },
    ]),
    message('hidden', 'assistant', [{ type: 'text', text: 'PRIVATE_HIDDEN' }], { visibility: 'llm_only' }),
    message('hook', 'user', [{ type: 'text', text: 'PRIVATE_HOOK' }], { hookEventName: 'SessionStart' }),
    text('reminder', '<system-reminder>PRIVATE_INSTRUCTIONS</system-reminder>Checking the Settings UI'),
  ]);
  const reader = new WorkerThreadReader(root, { sessions: 8, entries: 0, bytes: 0 }, true);
  const value = await reader.readText(source);
  void (assert.match(value!, /user: Fix the worker labels/), assert.match(value!, /assistant: Checking cancellation and final updates/), assert.match(value!, /Checking the Settings UI/));
  assert.doesNotMatch(value!, /PRIVATE_|Read|tool_use|Image attachment/);
});
test('label snapshots are bounded to the newest 24,000 characters and reset on replacement', async (t) => {
  const original = 'recent visible paragraph '.repeat(2000);
  const { root, source, file } = await rig(t, [text('old', 'OLD_TEXT'), text('large', original)]);
  const reader = new WorkerThreadReader(root, { sessions: 8, entries: 0, bytes: 0 }, true);
  const first = await reader.readText(source);
  void (assert.equal(first?.length, LABEL_TEXT_CHARS), assert.equal(first, original.trim().slice(-LABEL_TEXT_CHARS)), await writeFile(file, lines(text('new', 'Replacement conversation'))));
  assert.equal(await reader.readText(source), '\n\nassistant: Replacement conversation');
});
test('tool-only appends do not change a label snapshot, while assistant final text does', async (t) => {
  const { root, source, file } = await rig(t, [text('progress', 'Checking the labels')]);
  const reader = new WorkerThreadReader(root, { sessions: 8, entries: 0, bytes: 0 }, true);
  const first = await reader.readText(source);
  void (await appendFile(file, lines(message('tool', 'assistant', [{ type: 'tool_use', id: 'call', name: 'Execute', input: { command: 'PRIVATE_COMMAND' } }]))), assert.equal(await reader.readText(source), first));
  void (await appendFile(file, lines(text('final', 'The labels and tests are complete'))), assert.match((await reader.readText(source))!, /The labels and tests are complete$/));
});
test('a persisted clear boundary excludes old visible text even within the same session', async (t) => {
  const { root, source, file } = await rig(t, [text('old', 'PRIVATE_OLD_CONVERSATION')]);
  const reader = new WorkerThreadReader(root, { sessions: 8, entries: 0, bytes: 0 }, true);
  const after = { ...source, since: Date.parse('2026-10-26T12:00:01Z') };
  void (assert.equal(await reader.readText(after), ''), await appendFile(file, lines({ ...text('new', 'Checking the next task'), timestamp: '2026-10-26T12:00:02Z' })));
  void (assert.equal(await reader.readText(after), '\n\nassistant: Checking the next task'), assert.doesNotMatch((await reader.readText(after))!, /PRIVATE_OLD/));
});
test('projects actual text, thinking, tool/error, attachment and nested todo record shapes', async (t) => {
  const { reader, source } = await rig(t, [
    message(
      'prompt',
      'user',
      [
        { type: 'text', text: 'Fix the bug' },
        { type: 'image', source: { type: 'base64', data: 'PRIVATE_IMAGE', media_type: 'image/png' } },
      ],
      { userMessageSource: 'cli_tui', interactionMode: 'spec' },
    ),
    message('answer', 'assistant', [
      { type: 'thinking', thinking: 'Check the failing test.', signature: 'PRIVATE_SIGNATURE', signatureProvider: 'provider', durationMs: 300 },
      { type: 'text', text: 'I will inspect it.' },
      { type: 'tool_use', id: 'call-1', name: 'Read', input: { file_path: '/project/a.ts', nested: { signature: 'PRIVATE_SIGNATURE', encrypted_content: 'PRIVATE_ENCRYPTED' } } },
    ]),
    message('result', 'user', [{ type: 'tool_result', tool_use_id: 'call-1', is_error: true, content: 'File not found' }]),
    {
      type: 'todo_state',
      id: 'todo-1',
      timestamp: '2026-10-26T12:00:00Z',
      todos: {
        todos: [
          { id: '1', status: 'completed', content: 'Inspect code', priority: 'high' },
          { id: '2', status: 'in_progress', content: 'Fix bug', priority: 'high' },
          { id: '3', status: 'pending', content: 'Run tests', priority: 'normal' },
        ],
      },
      messageIndex: 5,
    },
    { type: 'agent_turn_outcome', turnId: 'turn', reason: 'cancelled', resultKind: 'text' },
    { type: 'compaction_state', id: 'compact', summaryText: 'PRIVATE_SYSTEM', systemInfoText: 'PRIVATE_SYSTEM' },
  ]);
  const page = await reader.read(source);
  void (assert.equal(page.error, undefined), assert.equal(page.sessionId, source.sessionId), assert.equal(page.hasMore, false));
  assert.deepEqual(
    page.entries.map((entry) => entry.kind),
    ['text', 'notice', 'thinking', 'text', 'tool', 'todo', 'notice', 'notice'],
  );
  const tool = page.entries[4];
  void (assert.equal(tool.id, 'tool:call-1'), assert.equal(tool.name, 'Read'), assert.equal(tool.input, '{\n  "file_path": "/project/a.ts",\n  "nested": {}\n}'), assert.equal(tool.output, 'File not found'));
  void (assert.equal(tool.error, true), assert.equal(tool.resultSeq, 5, 'the result came before the todo snapshot took seq 5'));
  void (assert.equal(page.entries[5].text, '1. [completed] Inspect code\n2. [in progress] Fix bug\n3. [pending] Run tests'), assert.equal(page.entries[6].text, 'Turn cancelled'));
  assert.equal(page.entries[6].at, Date.parse('2026-10-26T12:00:00Z'), 'an outcome without a timestamp ends with the record before it');
  assert.deepEqual(page.entries[7], { id: 'compaction:compact', role: 'system', kind: 'notice', name: 'compaction', text: 'Compacted', seq: 7 });
  void (assert.deepEqual(
    page.entries.map((entry) => entry.seq),
    [0, 1, 2, 3, 4, 5, 6, 7],
  ),
  assert.doesNotMatch(JSON.stringify(page), /PRIVATE_|base64|signature|userMessageSource/));
});
test('pictures in tool results and messages are referenced by id and served from the session file', async (t) => {
  const png = await readFile(new URL('../src/client/public/icons/icon-192.png', import.meta.url));
  const jpeg = await readFile(new URL('../android/docs/unpaired.jpg', import.meta.url));
  const picture = (bytes: Buffer, type: string) => ({ type: 'image', source: { type: 'base64', data: bytes.toString('base64'), media_type: type } });
  const { reader, source, file } = await rig(t, [
    message('ask', 'user', [{ type: 'text', text: 'What is on this screen?' }, picture(jpeg, 'image/jpeg')], { userMessageSource: 'cli_tui' }),
    message('call', 'assistant', [
      { type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: '/project/icon.png' } },
      { type: 'tool_use', id: 'read-2', name: 'Read', input: { file_path: '/project/mislabelled.jpg' } },
    ]),
    message('result', 'user', [
      { type: 'tool_result', tool_use_id: 'read-1', content: [{ type: 'text', text: 'Read icon.png' }, picture(png, 'image/png')] },
      { type: 'tool_result', tool_use_id: 'read-2', content: [picture(png, 'image/jpeg')] },
    ]),
  ]);
  const page = await reader.read(source);
  const [sent, read, mislabelled] = [page.entries[1], page.entries[2], page.entries[3]];
  void (assert.equal(sent.kind, 'notice'), assert.equal(sent.text, '[Image attachment]'));
  assert.deepEqual(
    sent.images?.map(({ type, width, height }) => ({ type, width, height })),
    [{ type: 'image/jpeg', width: 540, height: 1200 }],
  );
  void (assert.deepEqual(
    read.images?.map(({ type, width, height }) => ({ type, width, height })),
    [{ type: 'image/png', width: 192, height: 192 }],
  ),
  assert.equal(read.output, 'Read icon.png\n[Image attachment]'));
  void (assert.equal(threadOutputText(read), 'Read icon.png'), assert.equal(mislabelled.images, undefined, 'bytes that are not the declared type are never offered'));
  assert.equal(mislabelled.output, '[Image attachment]');
  assert.doesNotMatch(JSON.stringify(page), /base64|iVBORw0KGgo|\/9j\//);
  const served = await reader.image(source, read.images![0].id);
  void (assert.equal(served?.type, 'image/png'), assert.deepEqual(served?.body, png), assert.deepEqual((await reader.image(source, sent.images![0].id))?.body, jpeg));
  void (assert.equal(await reader.image(source, 'not-an-id'), undefined), assert.equal(await reader.image(source, `${read.images![0].id.split('.').slice(0, 3).join('.')}.00000000`), undefined));
  assert.equal(await reader.image({ ...source, sessionId: 'other-session' }, read.images![0].id), undefined);
  const before = await readFile(file, 'utf8');
  void (await writeFile(file, before.replace(png.toString('base64'), Buffer.concat([png, Buffer.from([0])]).toString('base64'))), assert.equal(await reader.image(source, read.images![0].id), undefined));
});
test("a picture read inside a Script shows on that Read, from the Script's own result", async (t) => {
  const png = await readFile(new URL('../src/client/public/icons/icon-192.png', import.meta.url));
  const picture = { type: 'image', source: { type: 'base64', data: png.toString('base64'), media_type: 'image/png' } };
  const standIn = JSON.stringify({ type: 'image', source: { type: 'base64', mediaType: 'image/png', data: '[image data omitted; pass this image block to image() to show it]' } });
  const script = (id: string, calls: { id: string; name: string; input: unknown; output: string }[], content: unknown[]) => [
    message(`${id}-use`, 'assistant', [{ type: 'tool_use', id, name: 'Script', input: { script: 'image(await tools.Read(...))' } }]),
    ...calls.flatMap((call) => [
      message(`${call.id}-use`, 'assistant', [{ type: 'tool_use', id: call.id, name: call.name, input: call.input }]),
      message(`${call.id}-result`, 'user', [{ type: 'tool_result', tool_use_id: call.id, content: call.output }]),
    ]),
    message(`${id}-result`, 'user', [{ type: 'tool_result', tool_use_id: id, is_error: false, content }]),
  ];
  const done = { type: 'text', text: '[Script completed · 0.1 s elapsed · 1 call]' };
  const { reader, source } = await rig(t, [
    ...script('script-1', [{ id: 'nested-1', name: 'Read', input: { file_path: '/project/shot.png' }, output: standIn }], [picture, done]),
    ...script(
      'script-2',
      [
        { id: 'nested-2', name: 'Execute', input: { command: 'screencap' }, output: 'ok' },
        { id: 'nested-3', name: 'Read', input: { file_path: '/project/a.png' }, output: standIn },
        { id: 'nested-4', name: 'Read', input: { file_path: '/project/b.png' }, output: standIn },
      ],
      [{ type: 'text', text: 'exit 0' }, picture, picture, done],
    ),
    ...script('script-3', [{ id: 'nested-5', name: 'Read', input: { file_path: '/project/unshown.png' }, output: standIn }], [done]),
  ]);
  const page = await reader.read(source);
  const entry = (id: string) => page.entries.find((e) => e.id === `tool:${id}`)!;
  for (const id of ['nested-1', 'nested-3', 'nested-4']) {
    void (assert.equal(entry(id).output, '[Image attachment]', 'the stand-in is never shown as JSON'), assert.equal(entry(id).images?.length, 1), assert.equal(threadOutputText(entry(id)), ''));
    assert.deepEqual((await reader.image(source, entry(id).images![0].id))?.body, png);
  }
  void (assert.notEqual(entry('nested-3').images![0].id, entry('nested-4').images![0].id, 'each Read gets its own picture'), assert.equal(entry('script-1').images, undefined, 'the hidden Script no longer holds them'));
  void (assert.equal(entry('nested-2').images, undefined), assert.equal(entry('nested-5').output, '[Image attachment]'));
  assert.equal(entry('nested-5').images, undefined, 'a Script that never showed the picture has none to give');
  const actions = presentThread(page.entries, false).flatMap((row) => (row.kind === 'activity' ? row.blocks.flatMap((block) => (block.kind === 'tools' ? block.actions : [])) : []));
  const action = (id: string) => actions.find((a: ThreadModelAction) => a.id === `tool:${id}`)!;
  void (assert.equal(action('nested-1').arguments, undefined, 'a Read that returned a picture shows just the picture'), assert.equal(action('nested-5').arguments?.label, 'Arguments'));
  void (assert.equal(action('nested-2').arguments?.label, 'Command'), assert.equal(action('script-1'), undefined));
});
test("the owner's prompt shows the pictures the office sent with it, not where it kept them", async (t) => {
  const png = await readFile(new URL('../src/client/public/icons/icon-192.png', import.meta.url));
  const jpeg = await readFile(new URL('../android/docs/unpaired.jpg', import.meta.url));
  const data = await mkdtemp(path.join(os.tmpdir(), 'office-thread-drops-'));
  t.after(() => rm(data, { recursive: true, force: true }));
  const drops = new DropStore(path.join(data, '.droid-office'));
  const a = drops.save('w1', 'shot.png', 'image/png', png)!;
  const b = drops.save('w1', 'phone.jpg', 'image/jpeg', jpeg)!;
  const theirs = drops.save('w2', 'theirs.png', 'image/png', png)!;
  const gone = path.join(path.dirname(a), '0a1b2c3d-gone.png');
  const {
    reader,
    root,
    source: session,
  } = await rig(t, [
    message('both', 'user', [{ type: 'text', text: withImages('Compare image 1 and image 2', [a, b]) }]),
    message('alone', 'user', withImages('', [a])),
    message('missing', 'user', [{ type: 'text', text: withImages('One is gone', [a, gone]) }]),
    message('elsewhere', 'user', [{ type: 'text', text: withImages('Not a drop', ['/etc/hosts']) }]),
    message('reply', 'assistant', [{ type: 'text', text: withImages('An assistant quoting it', [a]) }]),
    message('theirs', 'user', [{ type: 'text', text: withImages("Another worker's", [theirs]) }]),
  ]);
  const source = { ...session, drops: drops.folder('w1') };
  const page = await reader.read(source);
  const [both, alone, missing, elsewhere, reply, other] = page.entries;
  assert.equal(both.text, 'Compare image 1 and image 2');
  assert.deepEqual(both.images, [
    { id: `drop.${path.basename(a)}`, type: 'image/png', width: 192, height: 192 },
    { id: `drop.${path.basename(b)}`, type: 'image/jpeg', width: 540, height: 1200 },
  ]);
  void (assert.equal(alone.kind, 'text'), assert.equal(alone.text, ''), assert.equal(alone.images?.length, 1));
  void (assert.equal(missing.text, withImages('One is gone', [a, gone]), 'with one gone the numbers would not match: the paths stay'), assert.equal(missing.images, undefined), assert.equal(elsewhere.images, undefined));
  void (assert.equal(reply.images, undefined), assert.equal(other.images, undefined, "the route serves only this worker's own drops, so another's would never load"));
  assert.equal(other.text, withImages("Another worker's", [theirs]));
  assert.doesNotMatch(JSON.stringify([both, alone]), /drops\//);
  const unknown = await new WorkerThreadReader(root).read(session);
  assert.equal(unknown.entries[0].images, undefined, "without the worker's drops folder no prompt picture is offered");
});
test('filters system, hooks, hidden/source bookkeeping and system-reminder blocks', async (t) => {
  const { reader, source } = await rig(t, [
    text('system', 'PRIVATE_SYSTEM_PROMPT', 'system'),
    message('hook', 'user', [{ type: 'text', text: 'PRIVATE_HOOK' }], { visibility: 'user_only', hookEventName: 'SessionStart', hookCommands: [] }),
    message('hook-status', 'user', [{ type: 'text', text: 'PRIVATE_HOOK_STATUS' }], { hookStatus: 'success' }),
    message('hidden', 'user', [{ type: 'text', text: 'PRIVATE_HIDDEN' }], { visibility: 'llm_only' }),
    message('unknown-visibility', 'user', [{ type: 'text', text: 'PRIVATE_HIDDEN' }], { visibility: 'hidden' }),
    message('bookkeeping', 'user', [{ type: 'text', text: 'PRIVATE_BOOKKEEPING' }], { userMessageSource: 'hidden-bookkeeping' }),
    text('mixed', 'Hello\n<system-reminder>PRIVATE_REMINDER\nsecret</system-reminder>\nWorld', 'user'),
    text('partial-reminder', 'Visible\n<system-reminder>PRIVATE_UNCLOSED', 'assistant'),
    text('encoded', `Attachment data:image/png;base64,${'x'.repeat(500)} end`),
    text('binary', 'a'.repeat(500)),
    message('encrypted', 'assistant', [{ type: 'redacted_thinking', data: 'PRIVATE_ENCRYPTED' }]),
  ]);
  const page = await reader.read(source);
  void (assert.equal(page.entries[0].text, 'Hello\n\nWorld'), assert.equal(page.entries[1].text, 'Visible'), assert.doesNotMatch(JSON.stringify(page), /PRIVATE_|system-reminder|base64|x{100}|a{100}/));
});
test('the Thread and the labels hide the floor line and a reminder Droid escaped', async (t) => {
  const floor = 'Droid Office notice: The owner sent this from the droid-office floor (/Users/nik/repos/droid-office).';
  const { reader, root, source } = await rig(t, [
    text('floor', `What's untracked?\n\n${floor}`, 'user'),
    text('escaped', "What's untracked?\n\n&lt;system-reminder&gt;\nThe owner sent this from the droid-office floor (/p).\n&lt;/system-reminder&gt;", 'user'),
    text('answer', 'Two files.'),
    text('lone', 'It arrived as escaped text: &lt;system-reminder&gt; and the rest of my sentence.'),
    text('code', 'The tag was `&lt;system-reminder&gt;` in the file, then `&lt;/system-reminder&gt;`.'),
    text('quoted-pair', 'Droid wrote &lt;system-reminder&gt;x&lt;/system-reminder&gt; there.'),
    text('lone-user', 'Why did you show &lt;system-reminder&gt; to me?', 'user'),
    text('with-pictures', `Look\n\n${floor}\n\nPictures:\n/tmp/a.png`, 'user'),
  ]);
  assert.deepEqual(
    (await reader.read(source)).entries.map((entry) => entry.text),
    [
      "What's untracked?",
      "What's untracked?",
      'Two files.',
      'It arrived as escaped text: &lt;system-reminder&gt; and the rest of my sentence.',
      'The tag was `&lt;system-reminder&gt;` in the file, then `&lt;/system-reminder&gt;`.',
      'Droid wrote &lt;system-reminder&gt;x&lt;/system-reminder&gt; there.',
      'Why did you show &lt;system-reminder&gt; to me?',
      'Look\n\nPictures:\n/tmp/a.png',
    ],
  );
  const labels = new WorkerThreadReader(root, { sessions: 8, entries: 0, bytes: 0 }, true);
  const seen = (await labels.readText(source))!;
  assert.doesNotMatch(seen, /Droid Office notice|owner sent/);
  assert.match(seen, /assistant: It arrived as escaped text: &lt;system-reminder&gt; and the rest/, 'an assistant quoting a lone tag keeps its sentence');
});
test('slash skills keep only the submitted prompt in threads and worker labels', async (t) => {
  const notification =
    '<system-notification>\nSkills provide specialized capabilities and domain knowledge.\n<skill filePath="/project/.agents/skills/office-thermals/SKILL.md">\n<name>office-thermals</name>\nPRIVATE_SKILL_INSTRUCTIONS\n</skill>\n</system-notification>';
  const { reader, root, source, file } = await rig(t, [
    message('slash', 'user', [{ type: 'text', text: `/office-thermals\n\n${notification}` }], { userMessageSource: 'cli_tui', interactionMode: 'auto' }),
    message('activated', 'user', [{ type: 'text', text: 'Skill "office-thermals" activated' }], { visibility: 'user_only' }),
  ]);
  const labels = new WorkerThreadReader(root, { sessions: 8, entries: 0, bytes: 0 }, true);
  void (assert.deepEqual(
    (await reader.read(source)).entries.map((entry) => entry.text),
    ['/office-thermals'],
  ),
  assert.equal(await labels.readText(source), '\n\nuser: /office-thermals'));
  await appendFile(file, lines(text('answer', 'I will compare the temperatures.')));
  assert.deepEqual(
    (await reader.read(source)).entries.map((entry) => entry.text),
    ['/office-thermals', 'I will compare the temperatures.'],
  );
  assert.doesNotMatch((await labels.readText(source))!, /PRIVATE_|system-notification|activated/);
});
test('notification filtering preserves surrounding text, string content and ordinary activation wording', async (t) => {
  const { reader, source } = await rig(t, [
    message('string', 'user', '/office-thermals compare both builds\n<system-notification>PRIVATE_SKILL</system-notification>'),
    text('mixed', 'Before<SYSTEM-NOTIFICATION kind="skill">PRIVATE_SKILL</SYSTEM-NOTIFICATION>After', 'user'),
    text('multiple', '<system-notification>PRIVATE_ONE</system-notification>Keep this<system-reminder>PRIVATE_TWO</system-reminder>', 'user'),
    text('partial', '/office-thermals\n<system-notification>PRIVATE_UNCLOSED', 'user'),
    message('status', 'user', 'Skill "office-thermals" activated', { visibility: 'user_only' }),
    message('real-prompt', 'user', 'Skill "office-thermals" activated', { userMessageSource: 'cli_tui' }),
    message('other-notice', 'user', 'Other CLI notice', { visibility: 'user_only' }),
    text('assistant', 'Skill "office-thermals" activated'),
  ]);
  assert.deepEqual(
    (await reader.read(source)).entries.map((entry) => entry.text),
    ['/office-thermals compare both builds', 'BeforeAfter', 'Keep this', '/office-thermals', 'Skill "office-thermals" activated', 'Other CLI notice', 'Skill "office-thermals" activated'],
  );
});
test('correlates appended results onto stable call IDs and supports text-only result parts', async (t) => {
  const { reader, source, file } = await rig(t, [message('call', 'assistant', [{ type: 'tool_use', id: 'tool-1', name: 'Execute', input: { command: 'npm test' } }])]);
  const first = await reader.read(source);
  assert.equal(first.entries[0].output, undefined);
  await appendFile(
    file,
    lines(
      message('result', 'user', [
        {
          type: 'tool_result',
          tool_use_id: 'tool-1',
          content: [
            { type: 'text', text: 'Tests passed' },
            { type: 'image', source: { data: 'PRIVATE_IMAGE' } },
          ],
        },
      ]),
    ),
  );
  const next = await reader.read(source);
  void (assert.equal(next.entries.length, 1), assert.equal(next.entries[0].id, first.entries[0].id), assert.equal(next.entries[0].seq, first.entries[0].seq));
  void (assert.equal(next.entries[0].output, 'Tests passed\n[Image attachment]'), assert.equal(next.entries[0].error, false), assert.equal(next.entries[0].resultSeq, 1));
  assert.equal(first.entries[0].output, undefined, 'returned pages cannot mutate with later polls');
  await appendFile(file, lines(message('hidden', 'user', [{ type: 'text', text: 'Hidden context' }], { visibility: 'llm_only' }), text('visible', 'Next visible entry')));
  const appended = await reader.read(source);
  assert.deepEqual(
    appended.entries.map((entry) => entry.seq),
    [0, 1],
    'hidden appends do not renumber displayed entries',
  );
});
test('ignores malformed records and waits for a complete final line, including split UTF-8', async (t) => {
  const { reader, source, file } = await rig(t, [text('first', 'First')]);
  await appendFile(file, 'not json\nnull\n{}\n');
  const encoded = Buffer.from(JSON.stringify(text('partial', 'Café')));
  const split = encoded.indexOf(Buffer.from('é')) + 1;
  void (await appendFile(file, encoded.subarray(0, split)),
  assert.deepEqual(
    (await reader.read(source)).entries.map((entry) => entry.text),
    ['First'],
  ),
  await appendFile(file, encoded.subarray(split)));
  void (assert.equal((await reader.read(source)).entries.length, 1, 'no newline is not a committed record'), await appendFile(file, '\n'));
  assert.deepEqual(
    (await reader.read(source)).entries.map((entry) => entry.text),
    ['First', 'Café'],
  );
});
test('paginates all history with exclusive stable sequences beyond the bounded recent cache', async (t) => {
  const { reader, source } = await rig(
    t,
    Array.from({ length: 1125 }, (_, i) => text(`m-${i}`, `Message ${i}`)),
    { sessions: 2, entries: 520, bytes: 200_000 },
  );
  let page = await reader.read(source);
  void (assert.equal(page.entries.length, 500), assert.equal(page.entries[0].seq, 625));
  const collected = [...page.entries];
  while (page.hasMore) {
    const before = page.entries[0].seq;
    void ((page = await reader.read(source, before)), assert.ok(page.entries.every((entry) => entry.seq < before)), collected.unshift(...page.entries));
  }
  void (assert.deepEqual(
    collected.map((entry) => entry.seq),
    Array.from({ length: 1125 }, (_, i) => i),
  ),
  assert.equal(new Set(collected.map((entry) => entry.id)).size, 1125));
  void (assert.deepEqual((await reader.read(source, 0)).entries, []), assert.equal((await reader.read(source, 0)).hasMore, false));
});
test('older pages still correlate tool results occurring after the page cursor', async (t) => {
  const { reader, source } = await rig(
    t,
    [
      message('call', 'assistant', [{ type: 'tool_use', id: 'long-call', name: 'Execute', input: {} }]),
      ...Array.from({ length: 150 }, (_, i) => text(`m-${i}`, `Message ${i}`)),
      message('result', 'user', [{ type: 'tool_result', tool_use_id: 'long-call', content: 'Finished' }]),
    ],
    { sessions: 2, entries: 100, bytes: 100_000 },
  );
  await reader.read(source);
  const page = await reader.read(source, 1);
  void (assert.equal(page.entries[0].id, 'tool:long-call'), assert.equal(page.entries[0].output, 'Finished'));
});
test('handles append, same-size rewrite, truncation, inode replacement and missing files', async (t) => {
  const { reader, source, file } = await rig(t, [text('a', 'First')]);
  void (assert.equal((await reader.read(source)).entries[0].text, 'First'), await appendFile(file, lines(text('b', 'Second'))), assert.equal((await reader.read(source)).entries.length, 2));
  void (await writeFile(file, lines(text('c', 'Third'), text('d', 'Fourth'))),
  assert.deepEqual(
    (await reader.read(source)).entries.map((entry) => entry.text),
    ['Third', 'Fourth'],
  ));
  void (await writeFile(file, lines(text('e', 'Short'))),
  assert.deepEqual(
    (await reader.read(source)).entries.map((entry) => entry.text),
    ['Short'],
  ),
  await writeFile(file, lines(text('z', 'Equal'))));
  assert.deepEqual(
    (await reader.read(source)).entries.map((entry) => entry.text),
    ['Equal'],
    'an in-place rewrite of exactly the same length invalidates the old entry',
  );
  void (await writeFile(`${file}.replacement`, lines(text('f', 'Replacement'))), await rename(`${file}.replacement`, file));
  void (assert.deepEqual(
    (await reader.read(source)).entries.map((entry) => entry.text),
    ['Replacement'],
  ),
  await rm(file));
  const missing = await reader.read(source);
  void (assert.ok(missing.error), assert.deepEqual(missing.entries, []), await writeFile(file, lines(text('g', 'Back'))), assert.equal((await reader.read(source)).entries[0].text, 'Back'));
});
test('a temporary missing directory cannot erase a cached conversation on recovery', async (t) => {
  const { reader, source, file } = await rig(t, [text('a', 'Original')]);
  const page = await reader.read(source);
  assert.equal(page.entries[0].text, 'Original');
  const dir = path.dirname(file);
  await rename(dir, `${dir}.away`);
  assert.ok((await reader.read(source)).error);
  await rename(`${dir}.away`, dir);
  assert.deepEqual(await reader.read(source), page);
});
test('a screen repaint still sees a same-size transcript edit before a long unchanged suffix', async (t) => {
  const { reader, source, file } = await rig(t);
  const suffix = text('b', 'unchanged '.repeat(100));
  await writeFile(file, lines(text('a', 'old'), suffix));
  assert.equal((await reader.read(source)).entries[0].text, 'old');
  await writeFile(file, lines(text('a', 'new'), suffix));
  assert.equal((await reader.read(source, undefined, false, () => assert.fail('changed transcripts must refresh immediately'))).entries[0].text, 'new');
});
test('detects a growing rewrite rather than appending new data onto stale entries', async (t) => {
  const { reader, source, file } = await rig(t, [text('a', 'Old')]);
  void (await reader.read(source), await writeFile(file, lines(text('b', 'New session contents'), text('c', 'More content'))));
  assert.deepEqual(
    (await reader.read(source)).entries.map((entry) => entry.text),
    ['New session contents', 'More content'],
  );
});
test('unchanged polls do not parse again, and concurrent polls deduplicate the refresh', async (t) => {
  const { reader, source, file } = await rig(t, [text('a', 'First')]);
  const original = Reflect.get(reader, 'record').bind(reader);
  let records = 0;
  void (Reflect.set(reader, 'record', (...args: unknown[]) => (records++, original(...args))), await Promise.all(Array.from({ length: 10 }, () => reader.read(source))));
  void (assert.equal(records, 2, 'one session header and one message, not ten complete reparses'), await Promise.all(Array.from({ length: 10 }, () => reader.read(source))), assert.equal(records, 2));
  void (await appendFile(file, lines(text('b', 'Second'))), await Promise.all(Array.from({ length: 10 }, () => reader.read(source))), assert.equal(records, 3, 'an append parses only its new complete record'));
});
test('keeps sessions/cwds isolated, validates identity and bounds the LRU', async (t) => {
  const { reader, source, file, root } = await rig(t, [text('a', 'Session one')], { sessions: 2, entries: 100, bytes: 100_000 });
  await reader.read(source);
  for (const sessionId of ['session-two', 'session-three']) {
    await writeFile(path.join(path.dirname(file), `${sessionId}.jsonl`), lines(text(sessionId, sessionId)));
    const page = await reader.read({ ...source, sessionId });
    assert.equal(page.entries[0].text, sessionId);
  }
  void (assert.equal(Reflect.get(reader, 'sessions').size, 2), assert.equal((await reader.read(source)).entries[0].text, 'Session one'), assert.ok((await reader.read({ ...source, sessionId: '../other' })).error));
  void (assert.ok((await reader.read({ ...source, cwd: 'relative' })).error), assert.ok((await reader.read({ ...source, cwd: path.join(root, 'different') })).error), assert.ok((await reader.read(source, -1)).error));
  void (assert.ok((await reader.read(source, 0.5)).error), assert.ok((await reader.read(source, NaN)).error));
});
test('deduplicates older-page scans and does not evict a session with an active read', async (t) => {
  const { reader, source } = await rig(
    t,
    Array.from({ length: 150 }, (_, i) => text(`m-${i}`, `Message ${i}`)),
    { sessions: 1, entries: 100, bytes: 100_000 },
  );
  await reader.read(source);
  const original = Reflect.get(reader, 'older').bind(reader);
  let scans = 0;
  Reflect.set(reader, 'older', (...args: unknown[]) => (scans++, original(...args)));
  const pages = await Promise.all(Array.from({ length: 10 }, () => reader.read(source, 10)));
  void (assert.equal(scans, 1), assert.ok(pages.every((page) => page.entries.length === 10 && !page.hasMore)));
  const refresh = Reflect.get(reader, 'refresh').bind(reader);
  let release = () => {};
  const gate = new Promise<void>((resolve) => void (release = resolve));
  Reflect.set(reader, 'refresh', async (...args: unknown[]) => (await gate, refresh(...args)));
  const active = reader.read(source);
  try {
    const busy = await reader.read({ ...source, sessionId: 'other-session' });
    void (assert.match(busy.error ?? '', /busy/), assert.equal(Reflect.get(reader, 'sessions').size, 1));
  } finally {
    release();
  }
  assert.equal((await active).error, undefined);
});
test('discovery fallback requires the actual session header working directory', async (t) => {
  const { reader, source, root, file } = await rig(t, [text('a', 'Found')]);
  const alternate = path.join(root, 'different-directory-spelling');
  void (await mkdir(alternate), await rename(file, path.join(alternate, path.basename(file))), assert.equal((await reader.read(source)).entries[0].text, 'Found'));
  void (assert.ok((await reader.read({ ...source, cwd: '/unrelated' })).error), assert.ok((await reader.read({ ...source, sessionId: 'missing-session' })).error));
});
test('discovers canonical and fallback session paths through a checkout symlink', async (t) => {
  const { source, root, file } = await rig(t, [text('a', 'Canonical checkout')]);
  await mkdir(source.cwd);
  const link = path.join(root, 'checkout-alias');
  await symlink(source.cwd, link, 'dir');
  const alias = { ...source, cwd: link };
  assert.equal((await new WorkerThreadReader(root).read(alias)).entries[0].text, 'Canonical checkout');
  const alternate = path.join(root, 'alternate-session-directory');
  void (await mkdir(alternate), await rename(file, path.join(alternate, path.basename(file))), assert.equal((await new WorkerThreadReader(root).read(alias)).entries[0].text, 'Canonical checkout'));
  assert.ok((await new WorkerThreadReader(root).read({ ...source, cwd: root })).error);
});
test('bounds field/response/cache sizes and skips oversized complete records without losing later records', async (t) => {
  const huge = 'A paragraph with spaces and unicode. '.repeat(1500);
  const { reader, source, file } = await rig(
    t,
    Array.from({ length: 200 }, (_, i) => text(`m-${i}`, huge)),
    { sessions: 2, entries: 1000, bytes: 200_000 },
  );
  const page = await reader.read(source);
  void (assert.ok(Buffer.byteLength(JSON.stringify(page)) < 1_000_000), assert.ok(page.hasMore), assert.ok(page.entries.every((entry) => entry.text?.endsWith('[… truncated]'))));
  const cache = [...Reflect.get(reader, 'sessions').values()][0];
  void (assert.ok(cache.projection.bytes <= 200_000), assert.ok(cache.projection.tools.size <= cache.projection.entries.length));
  await appendFile(file, `${' '.repeat(4 * 1024 * 1024 + 10)}\n${lines(text('last', 'After oversized'))}`);
  const next = await reader.read(source);
  void (assert.equal(next.entries.at(-1)?.text, 'After oversized'), assert.ok(next.entries.some((entry) => entry.kind === 'notice' && entry.text?.includes('too large'))));
  await appendFile(file, 'x'.repeat(4 * 1024 * 1024 + 10));
  const incomplete = await reader.read(source);
  void (assert.equal(incomplete.entries.at(-1)?.text, 'After oversized'), assert.ok(cache.pending.length <= 4 * 1024 * 1024), await appendFile(file, `\n${lines(text('resumed', 'After partial oversized'))}`));
  assert.equal((await reader.read(source)).entries.at(-1)?.text, 'After partial oversized');
});
test('response budget trims older entries without breaking the next cursor', async (t) => {
  const long = '\u0001 '.repeat(9000);
  const { reader, source } = await rig(
    t,
    Array.from({ length: 100 }, (_, i) => message(`m-${i}`, 'assistant', [{ type: 'tool_use', id: `tool-${i}`, name: 'Execute', input: { command: long } }])),
    { sessions: 1, entries: 1000, bytes: 8_000_000 },
  );
  const page = await reader.read(source);
  void (assert.ok(Buffer.byteLength(JSON.stringify(page)) < 1_000_000), assert.ok(page.entries.length < 100), assert.equal(page.hasMore, true));
  const older = await reader.read(source, page.entries[0].seq);
  void (assert.ok(older.entries.length > 0), assert.ok(older.entries.at(-1)!.seq < page.entries[0].seq));
});
test('WorkerManager exposes only a server-known local agent session and cwd', () => {
  const manager: WorkerManager = Object.create(WorkerManager.prototype);
  void (Reflect.set(manager, 'dir', '/project'), Reflect.set(manager, 'drops', new DropStore('/data')));
  Reflect.set(
    manager,
    'workers',
    new Map([
      ['agent', { info: { kind: 'agent', sessionId: 'owned', worktree: { path: '.droid-office/worktrees/agent' } } }],
      ['shell', { info: { kind: 'shell', sessionId: 'shell-session' } }],
      ['cloud', { info: { kind: 'cloud', sessionId: 'cloud-session' } }],
      ['starting', { info: { kind: 'agent' } }],
    ]),
  );
  assert.deepEqual(manager.threadSession('agent'), { sessionId: 'owned', cwd: '/project/.droid-office/worktrees/agent', drops: path.join('/data', 'drops', 'agent') });
  for (const id of ['shell', 'cloud', 'starting', 'missing']) assert.equal(manager.threadSession(id), undefined);
});
test('pages carry the presentation built over the whole window, so a group keeps its first entry', async (t) => {
  const { reader, source } = await rig(t, [
    text('prompt', 'Read the project', 'user'),
    ...Array.from({ length: 550 }, (_, i) => message(`tool-${i}`, 'assistant', [{ type: 'tool_use', id: `call-${i}`, name: 'Read', input: { file_path: `/project/file-${i}.ts` } }])),
  ]);
  const latest = await reader.read(source, undefined, true);
  void (assert.equal(latest.entries.length, 500), assert.equal(latest.presentation?.version, 1));
  const [row] = latest.presentation?.rows ?? [];
  void (assert.ok(row?.kind === 'activity'), assert.equal(row.id, 'activity:tool:call-0'), assert.equal(row.label, 'Read 550 files'), assert.equal(row.live, true), assert.equal(row.running, 'Reading file-549.ts'));
  assert.equal(latest.presentation?.rows.length, 1);
  const idle = await reader.read(source, undefined, false);
  assert.ok(idle.presentation?.rows[0].kind === 'activity' && idle.presentation.rows[0].state === 'incomplete');
  const earlier = await reader.read(source, latest.entries[0].seq, true);
  assert.deepEqual(
    earlier.presentation?.rows.map((r) => r.id),
    ['prompt:0', 'activity:tool:call-0'],
  );
});
const hookRecord = (id: string, hookEventName: string, stdout: string) =>
  message(id, 'user', [], {
    visibility: 'user_only',
    hookEventName,
    hookCommands: [{ type: 'command', command: 'office hook' }],
    hookStatus: 'completed',
    hookResults: [
      { exitCode: 0, stdout, stderr: '' },
      { exitCode: 0, stdout: '', stderr: '' },
    ],
  });
test('nothing the office handed over through hooks or a blocked Stop shows in the Thread', async (t) => {
  const floor = 'Droid Office notice: The owner sent this from the droid-office floor (/Users/nik/repos/droid-office).';
  const { reader, source } = await rig(t, [
    text('prompt', 'Fix the login', 'user'),
    hookRecord('ups-floor', 'UserPromptSubmit', JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: floor } })),
    hookRecord('ups-both', 'UserPromptSubmit', JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `${floor}\n\nHold off on auth refactor.` } })),
    hookRecord('ups-notice', 'UserPromptSubmit', JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'Droid Office notice:\nWhiteboard button pressed.' } })),
    hookRecord('ups-other', 'UserPromptSubmit', JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'Someone else said PRIVATE_UPS' } })),
    message('call', 'assistant', [{ type: 'tool_use', id: 'call-1', name: 'Execute', input: { command: 'echo hi' } }]),
    message('result', 'user', [{ type: 'tool_result', tool_use_id: 'call-1', content: 'hi' }]),
    hookRecord('post', 'PostToolUse', JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Droid Office notice: team update\nPixel reported back.' } })),
    hookRecord('post-wb', 'PostToolUse', JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Droid Office notice: the owner pinged you from the Whiteboard.' } })),
    hookRecord('other', 'PostToolUse', JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Someone else said PRIVATE_OTHER' } })),
    hookRecord('broken', 'PostToolUse', '{ not json'),
    hookRecord('stop', 'Stop', JSON.stringify({ decision: 'block', reason: 'Droid Office notice: report to your lead\nCall team_report.' })),
    message('reason', 'user', [{ type: 'text', text: 'Droid Office notice: report to your lead\nCall team_report.' }], { interactionMode: 'auto' }),
    text('done', 'Reported.'),
  ]);
  const page = await reader.read(source);
  const shown = page.entries.filter((e) => (e.kind === 'notice' && e.text) || e.kind === 'text').map((e) => [e.role, e.kind, e.text]);
  assert.deepEqual(shown, [
    ['user', 'text', 'Fix the login'],
    ['assistant', 'text', 'Reported.'],
  ]);
  assert.deepEqual(
    page.entries.filter((e) => e.id.startsWith('office:')).map((e) => e.id),
    ['office:reason:0'],
    'the held Stop leaves a blank mark',
  );
  assert.doesNotMatch(JSON.stringify(page), /PRIVATE_OTHER|PRIVATE_UPS|owner sent this|team update|Office notice|auth refactor|Whiteboard|team_report/);
});
test('notices and deliveries the office typed in are screened out without dropping owner prose', async (t) => {
  const delivery = 'Droid Office delivery: question from Pixel (Desk 1), a worker, not the owner\n## Worker message\n```text\nIs it safe to switch the checkout?\n```';
  const ping = 'Droid Office notice: team update\nBolt reported back.\n\nThis is a status notice, not a message from a worker.';
  const batched = `Droid Office notice: the owner pinged you from the Whiteboard.\n\n${ping}`;
  const ownerQuote = "Please remove the phrase 'This is a status notice, not a message from a worker.' from the UI";
  const ownerPrefix = 'Office notice: team update parser needs a regression test.';
  const { reader, source } = await rig(t, [
    text('u1', 'Coordinate the team', 'user'),
    text('ping-user', ping, 'user'),
    text('u2', ownerQuote, 'user'),
    text('u3', ownerPrefix, 'user'),
    hookRecord('stop-ping', 'Stop', JSON.stringify({ decision: 'block', reason: ping })),
    message('ping-stop', 'user', [{ type: 'text', text: ping }], { interactionMode: 'auto' }),
    hookRecord('stop-batch', 'Stop', JSON.stringify({ decision: 'block', reason: batched })),
    message('batch-stop', 'user', [{ type: 'text', text: batched }], { interactionMode: 'auto' }),
    text('typed-delivery', delivery, 'user'),
    text('typed-notice', 'Droid Office notice: restart recovery\nContinue your existing task.', 'user'),
    text('a1', ping, 'assistant'),
  ]);
  const page = await reader.read(source);
  const shown = page.entries.filter((e) => (e.kind === 'notice' && e.text) || e.kind === 'text').map((e) => [e.role, e.kind, e.text]);
  assert.deepEqual(shown, [
    ['user', 'text', 'Coordinate the team'],
    ['user', 'text', ownerQuote],
    ['user', 'text', ownerPrefix],
    ['assistant', 'text', ping],
  ]);
  // Each one leaves only a blank mark where it steered the turn.
  assert.deepEqual(
    page.entries.filter((e) => e.id.startsWith('office:')).map((e) => [e.id, e.kind, e.text]),
    ['ping-user', 'ping-stop', 'batch-stop', 'typed-delivery', 'typed-notice'].map((id) => [`office:${id}:0`, 'notice', '']),
  );
  assert.equal(presentThread(page.entries, false).filter((row) => row.kind === 'notice').length, 0, 'the marks never show');
});
test("the conversation file the worker's hooks named is read first, and only from the sessions folder", async (t) => {
  const { root, reader, source } = await rig(t, [text('found', 'Found by its folder')]);
  const elsewhere = path.join(root, '-somewhere-else');
  void (await mkdir(elsewhere), await writeFile(path.join(elsewhere, `${source.sessionId}.jsonl`), lines({ type: 'session_start', id: source.sessionId, cwd: '/somewhere/else' }, text('named', 'Named by the hooks'))));
  const named = await reader.read({ ...source, transcript: path.join(elsewhere, `${source.sessionId}.jsonl`) });
  assert.deepEqual(
    named.entries.map((e) => e.text),
    ['Named by the hooks'],
  );
  const outside = await mkdtemp(path.join(os.tmpdir(), 'office-thread-outside-'));
  void (t.after(() => rm(outside, { recursive: true, force: true })), await writeFile(path.join(outside, `${source.sessionId}.jsonl`), lines(text('outside', 'PRIVATE_OUTSIDE'))));
  const fresh = new WorkerThreadReader(root);
  const page = await fresh.read({ ...source, transcript: path.join(outside, `${source.sessionId}.jsonl`) });
  assert.deepEqual(
    page.entries.map((e) => e.text),
    ['Found by its folder'],
  );
});
test('an Edit deep in a workspace file is numbered from the file as it is now', async (t) => {
  const edit = { file_path: '', old_str: 'value = 1;', new_str: 'value = 2;' };
  const { root, source, file } = await rig(t);
  await mkdir(source.cwd, { recursive: true });
  const target = path.join(source.cwd, 'deep.ts');
  void ((edit.file_path = target), await writeFile(target, [...Array.from({ length: 499 }, (_, i) => `// line ${i + 1}`), 'value = 2;', 'end'].join('\n')));
  await appendFile(file, lines(message('edit', 'assistant', [{ type: 'tool_use', id: 'e1', name: 'Edit', input: edit }]), message('edit-result', 'user', [{ type: 'tool_result', tool_use_id: 'e1', content: 'ok' }])));
  const reader = new WorkerThreadReader(root);
  const lineOf = async () => {
    const page = await reader.read(source);
    const row = page.presentation?.rows.find((r) => r.kind === 'activity');
    const action = row?.kind === 'activity' ? row.blocks.flatMap((b) => (b.kind === 'tools' ? b.actions : [])).find((a) => a.id === 'tool:e1') : undefined;
    return action?.changes?.[0].lines.find((l) => l.kind === 'add')?.newLine;
  };
  void (assert.equal(await lineOf(), 500), await writeFile(target, ['header', 'value = 2;'].join('\n')), assert.equal(await lineOf(), 2), await writeFile(target, 'value = 2;\nvalue = 2;\n'));
  assert.equal(await lineOf(), undefined);
});
test('an older page numbers an Edit from the file too, and a text-only reader never reads workspace files', async (t) => {
  const { root, source, file } = await rig(t);
  await mkdir(source.cwd, { recursive: true });
  const target = path.join(source.cwd, 'deep.ts');
  await writeFile(target, [...Array.from({ length: 499 }, (_, i) => `// line ${i + 1}`), 'value = 2;'].join('\n'));
  const edit = { file_path: target, old_str: 'value = 1;', new_str: 'value = 2;' };
  await appendFile(
    file,
    lines(
      message('edit', 'assistant', [{ type: 'tool_use', id: 'e1', name: 'Edit', input: edit }]),
      message('edit-result', 'user', [{ type: 'tool_result', tool_use_id: 'e1', content: 'ok' }]),
      ...Array.from({ length: 6 }, (_, i) => text(`later-${i}`, `Later ${i}`)),
    ),
  );
  const lineIn = (page: Awaited<ReturnType<WorkerThreadReader['read']>>) => {
    const row = page.presentation?.rows.find((r) => r.kind === 'activity');
    const action = row?.kind === 'activity' ? row.blocks.flatMap((b) => (b.kind === 'tools' ? b.actions : [])).find((a) => a.id === 'tool:e1') : undefined;
    return action ? (action.changes?.[0].lines.find((l) => l.kind === 'add')?.newLine ?? null) : 'missing';
  };
  const limits = { sessions: 8, entries: 3, bytes: 8_000_000 };
  const olderPage = async (reader: WorkerThreadReader) => (assert.equal((await reader.read(source)).entries[0].seq, 4), reader.read(source, 1));
  assert.equal(lineIn(await olderPage(new WorkerThreadReader(root, limits))), 500);
  const labels = new WorkerThreadReader(root, limits, true);
  const reads: string[][] = [];
  void (Reflect.set(Reflect.get(labels, 'files'), 'read', async (_cwd: string, paths: string[]) => (reads.push(paths), { key: '', text: () => undefined })), await labels.read(source));
  void (await labels.read(source, 1), assert.match((await labels.readText(source)) ?? '', /Later 5$/), assert.deepEqual(reads, []));
});
test('entries carry when they were written, a tool when it finished, and a thought how long it took', async (t) => {
  const at = (s: number) => `2026-11-15T03:58:${String(s).padStart(2, '0')}.000Z`;
  const { reader, source } = await rig(t, [
    { ...text('prompt', 'List five facts', 'user'), timestamp: at(10) },
    { ...message('hook', 'user', [], { visibility: 'user_only', hookEventName: 'UserPromptSubmit' }), timestamp: at(11) },
    {
      ...message('answer', 'assistant', [
        { type: 'thinking', thinking: 'Five facts.', durationMs: 20 },
        { type: 'tool_use', id: 'call-1', name: 'Execute', input: { command: 'ls' } },
      ]),
      timestamp: at(14),
    },
    { ...message('result', 'user', [{ type: 'tool_result', tool_use_id: 'call-1', content: 'README.md' }]), timestamp: at(17) },
    { type: 'compaction_state', id: 'switch', timestamp: at(18), summaryKind: 'provider_switch_serialization', summaryTokens: 900, removedCount: 0 },
    { type: 'compaction_state', id: 'summary', timestamp: at(19), summaryKind: 'llm_summary', summaryText: 'PRIVATE_SUMMARY', summaryTokens: 4000, removedCount: 12 },
  ]);
  const page = await reader.read(source);
  const [prompt, thought, tool, compacted] = page.entries;
  void (assert.equal(prompt.at, Date.parse(at(10))), assert.equal(thought.kind, 'thinking'), assert.equal(thought.tookMs, 3000, 'from the hook record before it, not durationMs'));
  void (assert.equal(tool.at, Date.parse(at(14))), assert.equal(tool.doneAt, Date.parse(at(17))), assert.equal(page.entries.length, 4, 'a provider switch is not a compaction'));
  void (assert.equal(compacted.name, 'compaction'), assert.equal(compacted.text, 'Compacted'), assert.doesNotMatch(JSON.stringify(page), /PRIVATE_/));
});
test("a Task call names its subagent's session, which reads like the worker's own", async (t) => {
  const { reader, source, file, root } = await rig(t, [message('task', 'assistant', [{ type: 'tool_use', id: 'call-task', name: 'Task', input: { prompt: 'Look around' } }])]);
  const child = '0b3a5f1e-7c1d-4d55-9a9e-2f8c7a6b5c4d';
  const stranger = '1c4b6a2f-8d2e-4e66-8b0f-3a9d8b7c6d5e';
  const childFile = path.join(path.dirname(file), `${child}.jsonl`);
  const header = JSON.stringify({ type: 'session_start', id: child, title: 'x'.repeat(5000), callingSessionId: source.sessionId, callingToolUseId: 'call-task' });
  await writeFile(childFile, header);
  t.mock.timers.enable({ apis: ['Date'] });
  assert.equal((await reader.read(source)).entries[0].child, undefined);
  await writeFile(path.join(path.dirname(file), `${stranger}.jsonl`), lines({ type: 'session_start', id: stranger, callingSessionId: 'someone-else', callingToolUseId: 'call-task' }, text('x', 'PRIVATE_OTHER')));
  await appendFile(childFile, `\n${lines(text('found', 'Found three files'))}`);
  t.mock.timers.tick(1000);
  for (const page of await Promise.all([reader.read(source), reader.read(source)])) assert.equal(page.entries[0].child, child);
  const fresh = new WorkerThreadReader(root);
  void (assert.equal((await fresh.read(source)).entries[0].child, child), assert.equal(await fresh.childSession(source, stranger), undefined));
  assert.equal(await fresh.childSession(source, '../test-session'), undefined);
  const session = await fresh.childSession(source, child);
  assert.equal(session?.sessionId, child);
  const page = await fresh.read(session!);
  assert.deepEqual(
    page.entries.map((e) => e.text),
    ['Found three files'],
  );
});
test('nested Script calls record scriptId, stepId and stepText from Droid 1.25 script_execution and scriptCalls', async (t) => {
  const { reader, source } = await rig(t, [
    text('prompt', 'Inspect and update the helper', 'user'),
    message('outer', 'assistant', [{ type: 'tool_use', id: 'script-1', name: 'Script', input: { script: '// Read and edit helper\nawait tools.Read(...);\nawait tools.Edit(...);' } }]),
    message(
      'repl-1',
      'assistant',
      [
        { type: 'tool_use', id: 'nested-1', name: 'Read', input: { file_path: '/repo/helper.ts' }, script_execution: { run_id: 'script-1', outer_tool_use_id: 'script-1', seen: 0 } },
        { type: 'tool_use', id: 'nested-2', name: 'Edit', input: { file_path: '/repo/helper.ts', old_str: 'a = 1', new_str: 'a = 2' }, script_execution: { run_id: 'script-1', outer_tool_use_id: 'script-1', seen: 1 } },
      ],
      { visibility: 'user_only', scriptCalls: { 'nested-1': { site: 1, step: { offset: 0, text: 'Read and edit helper' } }, 'nested-2': { site: 2, step: { offset: 0, text: 'Read and edit helper' } } } },
    ),
    message(
      'repl-1-res',
      'user',
      [
        { type: 'tool_result', tool_use_id: 'nested-1', content: 'const a = 1;' },
        { type: 'tool_result', tool_use_id: 'nested-2', content: 'Updated /repo/helper.ts' },
      ],
      { visibility: 'user_only' },
    ),
    message('outer-res', 'user', [{ type: 'tool_result', tool_use_id: 'script-1', content: '[Script completed]' }]),
  ]);
  const page = await reader.read(source, undefined, false);
  const readEntry = page.entries.find((e) => e.id === 'tool:nested-1');
  const editEntry = page.entries.find((e) => e.id === 'tool:nested-2');
  void (assert.equal(readEntry?.scriptId, 'tool:script-1'), assert.equal(readEntry?.stepId, 'script-1:0'), assert.equal(readEntry?.stepText, 'Read and edit helper'), assert.equal(editEntry?.scriptId, 'tool:script-1'));
  void (assert.equal(editEntry?.stepId, 'script-1:0'), assert.equal(editEntry?.stepText, 'Read and edit helper'));
  const activity = page.presentation?.rows.find((row) => row.kind === 'activity');
  assert.ok(activity?.kind === 'activity');
  assert.deepEqual(activity.stepSegments, [{ kind: 'step', id: 'step:script-1:0', actionIds: ['tool:nested-1', 'tool:nested-2'], label: 'Read and edit helper', count: 2, failed: 0, live: false, open: false }]);
});
test('parallel Scripts whose calls interleave keep one step each, in the order they started', async (t) => {
  const call = (id: string, run: string, name: string, input: Record<string, unknown>, seen: number) => ({ type: 'tool_use', id, name, input, script_execution: { run_id: run, outer_tool_use_id: run, seen } });
  const { reader, source } = await rig(t, [
    text('prompt', 'Track the task and write the haiku', 'user'),
    message('outer', 'assistant', [
      { type: 'tool_use', id: 'script-1', name: 'Script', input: { script: '// Track the task and read package.json' } },
      { type: 'tool_use', id: 'script-2', name: 'Script', input: { script: '// Create the haiku file and list the folder' } },
    ]),
    message(
      'repl',
      'assistant',
      [
        call('n1', 'script-2', 'Create', { file_path: '/repo/notes/haiku.md', content: '# Quiet Office\n' }, 0),
        call('n2', 'script-1', 'TodoWrite', { todos: '1. [in_progress] Read package.json' }, 0),
        call('n3', 'script-1', 'Read', { file_path: '/repo/package.json' }, 1),
        call('n4', 'script-2', 'Execute', { command: 'ls notes' }, 1),
      ],
      {
        visibility: 'user_only',
        scriptCalls: {
          n1: { site: 1, step: { offset: 0, text: 'Create the haiku file and list the folder' } },
          n2: { site: 1, step: { offset: 0, text: 'Track the task and read package.json' } },
          n3: { site: 2, step: { offset: 0, text: 'Track the task and read package.json' } },
          n4: { site: 2, step: { offset: 0, text: 'Create the haiku file and list the folder' } },
        },
      },
    ),
    message(
      'repl-res',
      'user',
      ['n1', 'n2', 'n3', 'n4'].map((id) => ({ type: 'tool_result', tool_use_id: id, content: 'ok' })),
      { visibility: 'user_only' },
    ),
    message('outer-res', 'user', [
      { type: 'tool_result', tool_use_id: 'script-1', content: '[Script completed]' },
      { type: 'tool_result', tool_use_id: 'script-2', content: '[Script completed]' },
    ]),
  ]);
  const page = await reader.read(source, undefined, false);
  const activity = page.presentation?.rows.find((row) => row.kind === 'activity');
  assert.ok(activity?.kind === 'activity');
  assert.deepEqual(
    activity.stepSegments?.map((segment) => (segment.kind === 'step' ? [segment.label, segment.actionIds] : [segment.kind])),
    [
      ['Create the haiku file and list the folder', ['tool:n1', 'tool:n4']],
      ['Track the task and read package.json', ['tool:n3']],
    ],
  );
});
