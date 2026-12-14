import assert from 'node:assert/strict';
import test from 'node:test';
import { driveDroidSetting } from '../src/server/worker-settings.js';
import { effortName, modelOnScreen, readLiveScreen, readSideChat } from '../src/shared/thread-live.js';
import { rewindFilesSince } from '../src/shared/thread-rewind.js';
import { threadCopyText, threadPrompts, threadTurns } from '../src/shared/thread-turns.js';
import type { ThreadEntry } from '../src/shared/worker-thread.js';
const SIDE = [
  '           && echo done',
  ' ⠰ Executing...',
  '── Side chat ────────────────────────────────────────────────────────────────────────────────────────────── Esc close ──',
  '  what is 2+2',
  '  4',
  '',
  '› Ask a question…',
  '  Enter send   ⇧Enter newline   /clear start over',
];
const MENU = [
  ' ╭──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╮',
  ' │ Select a user message to rewind before                                                                               │',
  ' │                                                                                                                      │',
  ' │ #     Message Preview                                                                                                │',
  ' │ > 4    Edit a.txt and create c.txt                                                                                   │',
  ' ╰──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯',
  '   ↑↓ to navigate   Enter to select   Esc/Q to close   Showing 1-1 of 1',
];
const tool = (id: string, seq: number, name: string, input: object, error = false): ThreadEntry => ({ id, seq, role: 'assistant', kind: 'tool', name, input: JSON.stringify(input), error });
const user = (id: string, seq: number, text: string): ThreadEntry => ({ id, seq, role: 'user', kind: 'text', text });
const reply = (id: string, seq: number, text: string): ThreadEntry => ({ id, seq, role: 'assistant', kind: 'text', text });
test('the files a rewind offers are those changed after the message, a created one deleted however often it was edited', () => {
  const entries = [
    tool('t0', 0, 'Edit', { file_path: '/p/early.ts', old_str: 'a', new_str: 'b' }),
    user('u1', 1, 'Change things'),
    tool('t1', 2, 'Create', { file_path: '/p/new.ts', content: 'x' }),
    tool('t2', 3, 'Edit', { file_path: '/p/a.ts', old_str: 'a', new_str: 'b' }),
    tool('t3', 4, 'Edit', { file_path: '/p/failed.ts', old_str: 'a', new_str: 'b' }, true),
    user('u2', 5, 'More'),
    tool('t4', 6, 'Edit', { file_path: '/p/new.ts', old_str: 'x', new_str: 'y' }),
  ];
  assert.deepEqual(
    rewindFilesSince(entries, 'u1').map(({ path, action }) => ({ path, action })),
    [
      { path: '/p/new.ts', action: 'delete' },
      { path: '/p/a.ts', action: 'restore' },
    ],
  );
  void (assert.deepEqual(
    rewindFilesSince(entries, 'u2').map(({ path, action }) => ({ path, action })),
    [{ path: '/p/new.ts', action: 'restore' }],
  ),
  assert.deepEqual(rewindFilesSince(entries, 'missing'), []));
});
test('the side chat reads its question and answer, apart from the conversation under it', () => {
  void (assert.deepEqual(readSideChat(SIDE), { text: 'what is 2+2\n4' }), assert.equal(readSideChat(SIDE.slice(0, 2)), undefined));
  void (assert.equal(readSideChat([...SIDE.slice(0, 5), '╭──────╮', '│ >    │', '╰──────╯']), undefined), assert.deepEqual(readSideChat(SIDE.map((line) => ` ${line}`)), { text: 'what is 2+2\n4' }));
  assert.deepEqual(readLiveScreen(SIDE).side, { text: 'what is 2+2\n4' });
});
test('mode-line models split into their name and effort', () => {
  void (assert.deepEqual(modelOnScreen('Sonnet 5.5 (High)'), { name: 'Sonnet 5.5', effort: 'High' }), assert.deepEqual(modelOnScreen(' Haiku 5.5 '), { name: 'Haiku 5.5' }));
  void (assert.equal(effortName('xhigh'), 'Extra high'), assert.equal(effortName('none'), 'Off'), assert.equal(effortName('turbo'), 'turbo'));
});
function tabDroid(efforts: (string | undefined)[], start = 0) {
  let at = start;
  const writes: string[] = [];
  return {
    writes,
    write(data: string) {
      writes.push(data);
      if (data === '\t') at = (at + 1) % efforts.length;
    },
    rows: () => [
      '⛬  Done.',
      '',
      ` Auto (High) · allow all commands                                                     Sonnet 5.5${efforts[at] ? ` (${efforts[at]})` : ''}`,
      '╭────────────────────────────────────╮',
      '│ >                                  │',
      '╰────────────────────────────────────╯',
    ],
  };
}
test('an effort already shown sends nothing, and a missing one stops after a full cycle', async () => {
  const held = tabDroid(['High', 'Low']);
  void (assert.equal(await driveDroidSetting(held, { setting: 'effort', value: 'high' }), undefined), assert.deepEqual(held.writes, []));
  const missing = tabDroid(['High', 'Low']);
  void (assert.equal(await driveDroidSetting(missing, { setting: 'effort', value: 'max' }), 'This model has no Max reasoning effort.'), assert.equal(missing.writes.filter((data) => data === '\t').length, 9));
});
test('a dialog over the input box refuses before writing', async () => {
  const writes: string[] = [];
  const error = await driveDroidSetting({ write: (data) => writes.push(data), rows: () => MENU }, { setting: 'model', name: 'Haiku 5.5' });
  void (assert.equal(error, 'Droid has a dialog open. Close it in Raw TTY first.'), assert.deepEqual(writes, []));
});
test('turns, prompt history and /copy read the conversation as Droid does', () => {
  const entries = [reply('a0', 0, 'Hello'), user('u1', 1, 'Fix the build'), reply('a1', 2, 'Looking'), reply('a2', 3, 'Fixed'), user('u2', 4, '  Thanks  '), user('u3', 5, 'Fix the build')];
  assert.deepEqual(threadTurns(entries), [
    { prompt: '', replies: ['Hello'] },
    { prompt: 'Fix the build', replies: ['Looking', 'Fixed'] },
    { prompt: 'Thanks', replies: [] },
    { prompt: 'Fix the build', replies: [] },
  ]);
  void (assert.deepEqual(threadPrompts(entries), ['Fix the build', 'Thanks']), assert.deepEqual(threadPrompts(entries, 1), ['Fix the build']), assert.equal(threadCopyText(entries, 'reply'), 'Looking\n\nFixed'));
  void (assert.equal(threadCopyText(entries, 'prompt'), 'Fix the build'), assert.equal(threadCopyText(entries, 'session', { sessionId: 's1' }), 's1'), assert.equal(threadCopyText(entries, 'session'), undefined));
  assert.equal(threadCopyText(entries, 'turns', { turns: 2 }), 'User: Thanks\n\nUser: Fix the build');
  assert.equal(threadCopyText(entries, 'transcript'), 'Droid: Hello\n\nUser: Fix the build\n\nDroid: Looking\n\nDroid: Fixed\n\nUser: Thanks\n\nUser: Fix the build');
  assert.equal(threadCopyText([], 'transcript'), undefined);
});
const REWOUND_LINE = '●  Rewound conversation to before: "Use the Edit tool to change rewind-probe/a.txt from alpha to beta, then use the Create to…"';
const inputBox = (model: string) => [
  REWOUND_LINE,
  ` Auto (Med) · allow reversible commands                                                Haiku 5.5 (High)`.replace('Haiku 5.5 (High)', model),
  '╭────────────────────────────────────╮',
  '│ >                                  │',
  '╰────────────────────────────────────╯',
];
const LEGACY = (keep: boolean) => [
  REWOUND_LINE,
  '',
  '╭──────────────────────────────────────────────────╮',
  '│                                                  │',
  '│ This model is no longer the latest version       │',
  '│                                                  │',
  '╰──────────────────────────────────────────────────╯',
  `${keep ? ' ' : '>'} Switch to latest (Sonnet 5.5)`,
  `${keep ? '>' : ' '} Keep using legacy`,
  'Enter to confirm · Esc to cancel',
];
test('a transcript line or a dialog box above the input is never read as the mode line', () => {
  void (assert.equal(readLiveScreen(inputBox('Haiku 5.5 (High)')).model, 'Haiku 5.5 (High)'), assert.equal(readLiveScreen(inputBox('Haiku 5.5 (High)')).spec, false));
  assert.equal(readLiveScreen(inputBox('DroidProxy: GPT 6.1 Sol (High)')).model, 'DroidProxy: GPT 6.1 Sol (High)', 'a BYOK model names its gateway before a colon');
  const dialog = readLiveScreen(LEGACY(false));
  void (assert.equal(dialog.model, undefined), assert.equal(dialog.spec, undefined));
});
