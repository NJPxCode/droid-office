import test from 'node:test';
import assert from 'node:assert/strict';
import { readDroidScreen, screenStatus } from '../src/server/droid-screen.js';
const box = (text: string) => ['╭──────────────────────────────────────────────────────────────╮', `│ > ${text.padEnd(59)}│`, '╰──────────────────────────────────────────────────────────────╯'];
const footer = ['[⏱ 6s, context: 4%] ? for help                     MCP ✓ | IDE ◌', '/private/tmp/proj | master'];
const history = ['   Run the shell command: sleep 5 && echo done.', '', '   Execute sleep 5', '           && echo done', ''];
const BUSY = [...history, ' ⠋ Executing...  (Press ESC to stop)', '', ' Auto (Off) · all actions require approval        Sonnet 5.5 (High)', ...box('Enter to steer · Ctrl+Enter to queue'), ...footer];
const IDLE = [...history, '    ↳ done', '', '⛬  Done.', '', ' Auto (Off) · all actions require approval        Sonnet 5.5 (High)', ...box(''), ...footer];
const PERMISSION = [
  ...history,
  '  Command to approve · low risk',
  '  ↳ sleep 5 && echo done',
  '╭──────────────────────────────────────────────────────────────╮',
  '│  Yes, allow                                                  │',
  '│  Yes, and always allow low impact commands                   │',
  '│  No, cancel                                                  │',
  '╰──────────────────────────────────────────────────────────────╯',
  '  ↑↓ navigate   Enter select   Esc cancel   Alt/Option+E to inspect approval details',
];
const QUESTION = [...history, '   Ask User', '   Which do you pick: red or blue?', '', '   1. Red', '   2. Blue', '   Or type your own answer...', '', '   ↑/↓ Navigate • Space/Enter/1–9 Select • ESC stop agent'];
const QUESTION_125 = [...history, '   Ask User', '   Review your answers', '', '   Which view?', '   → Top-level statements', '', '   ❯ Submit answers', '', '   Enter submit   ⇧Tab edit   Esc stop Droid'];
test("Droid's screen says whether it's busy, asking or at rest", () => {
  void (assert.equal(readDroidScreen(BUSY), 'busy'), assert.equal(readDroidScreen(IDLE), 'idle'), assert.equal(readDroidScreen(PERMISSION), 'asking'), assert.equal(readDroidScreen(QUESTION), 'asking'));
  void (assert.equal(readDroidScreen(QUESTION_125), 'asking'), assert.equal(readDroidScreen([...BUSY, '', '', '', '', '', '', '', '', '', '']), 'busy'));
});
test('a multiline input box cannot push a running spinner out of the live area', () => {
  const multiline = [...BUSY];
  multiline.splice(multiline.length - footer.length - 1, 0, ...Array.from({ length: 6 }, () => '│   more queued input                                          │'));
  void (assert.equal(readDroidScreen(multiline), 'busy'), assert.equal(screenStatus('working', readDroidScreen(multiline)!, true), undefined));
  assert.equal(readDroidScreen([...IDLE.slice(0, -footer.length - 3), ...box('what does (Press ESC to stop) mean?'), ...footer]), 'idle', 'quoted input is not a spinner');
  const between = Array.from({ length: 5 }, (_, i) => `   ☐ step ${i}`);
  assert.equal(readDroidScreen([...history, ' ⠋ Executing...  (Press ESC to stop)', ...between, ' Auto (Off) · all actions require approval        Sonnet 5.5 (High)', ...box(''), ...footer]), 'busy');
  assert.equal(
    readDroidScreen([...history, ' ⠆ Planning 2 actions  (Please wait)', '', ' Auto (High) · DroidProxy: GPT 6.2 Astra (Extra High)', ...box('Enter to steer · Ctrl+Enter to queue'), ' (2) processes running (press ↓ to view)', ...footer]),
    'busy',
  );
  const specBox = ['╭── Spec ──────────────────────────────────────────────────────╮', `│ > ${''.padEnd(59)}│`, '╰──────────────────────────────────────────────────────────────╯'];
  assert.equal(readDroidScreen([...history, ' ⠋ Executing...  (Press ESC to stop)', '', ' Spec · Sonnet 5.5 (High)', ...specBox, ...footer]), 'busy');
  assert.equal(readDroidScreen([...history, 'Assistant: (Please wait) is a status hint.', '', ' Auto (Off) · Sonnet 5.5 (High)', ...box(''), ...footer]), 'idle', 'prose mentioning (Please wait) without a spinner is not busy');
});
test('only the bottom of the screen counts, not what scrolled by above it', () => {
  const quoted = ['  cat src/server/droid-screen.ts', '  /Press ESC to stop/  /inspect approval details/', ...Array.from({ length: 6 }, (_, i) => `  line ${i}`)];
  assert.equal(readDroidScreen([...quoted, ...IDLE]), 'idle');
  const reply = ['Assistant: Click "inspect approval details" to see what was requested.', '', ' Auto (Off) · all actions require approval        Sonnet 5.5 (High)'];
  void (assert.equal(readDroidScreen([...reply, ...box(''), ...footer]), 'idle'), assert.equal(screenStatus('done', readDroidScreen([...reply, ...box(''), ...footer])!, true), undefined));
  assert.equal(readDroidScreen(['   Press ESC stop agent to cancel it.', '', ...box(''), ...footer]), 'idle');
  assert.equal(readDroidScreen([...history, ...box('what does inspect approval details do?'), ...footer]), 'idle');
  assert.equal(readDroidScreen([...reply, ' ⠋ Executing...  (Press ESC to stop)', ...box(''), ...footer]), 'busy');
  void (assert.equal(readDroidScreen(['Sign in to Factory', 'Open https://app.factory.ai/device', '']), undefined), assert.equal(readDroidScreen([]), undefined));
});
test('a settled screen corrects only the status it contradicts', () => {
  void (assert.equal(screenStatus('done', 'busy', false), 'working'), assert.equal(screenStatus('idle', 'busy', false), 'working'), assert.equal(screenStatus('needs_input', 'busy', false), 'working'));
  void (assert.equal(screenStatus('working', 'busy', false), undefined), assert.equal(screenStatus('done', 'busy', true), undefined), assert.equal(screenStatus('working', 'idle', true), 'done'));
  void (assert.equal(screenStatus('needs_input', 'idle', true), 'done'), assert.equal(screenStatus('working', 'idle', false), undefined, 'still printing'), assert.equal(screenStatus('done', 'idle', true), undefined));
  assert.equal(screenStatus('idle', 'idle', true), undefined);
  for (const status of ['working', 'done', 'idle'] as const) assert.equal(screenStatus(status, 'asking', true), 'needs_input');
  assert.equal(screenStatus('needs_input', 'asking', true), undefined);
  for (const status of ['starting', 'exited', 'offline'] as const)
    for (const screen of ['busy', 'asking', 'idle'] as const) void (assert.equal(screenStatus(status, screen, true), undefined), assert.equal(screenStatus(status, screen, false), undefined));
});
