import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { emptyComposer, MemoryChecks, MemoryDecisions, ReplyTracker } from '../src/server/worker-runtime/memory.js';
import { cleanSettings } from '../src/server/subagents.js';
import { ServerTerminal } from '../src/server/screen.js';
import { screenBuffer } from '../src/server/history.js';

const box = ['╭──────────────────────────────────────────────╮', '│ > Enter to steer · Ctrl+Enter to queue       │', '╰──────────────────────────────────────────────╯', '[context: 4%] ? for help'];
const busy = (phase: string) => [` ⠰ ${phase}...  (Press ESC to stop)`, '', ...box];

test('checks progress once before the tool finishes, not on each output or spinner repaint', () => {
  const tracker = new ReplyTracker();
  const partial = ['⛬  I could not'];
  const full = ['⛬  I could not reach QA.', '   I need a token.'];
  assert.equal(tracker.read(['⛬', ...busy('Streaming')], 0, 'messages', 0).streaming, true);
  assert.deepEqual(tracker.read([...partial, ...busy('Streaming')], 0, 'messages', 0).ready, []);
  assert.deepEqual(tracker.read([...full, ...busy('Streaming')], 0, 'messages', 500).ready, []);
  const tool = [...full, '', '   Execute check', '    ↳ running'];
  assert.deepEqual(tracker.read([...tool, ...busy('Executing')], 0, 'messages', 700).ready, [{ text: 'I could not reach QA.\nI need a token.', thought: false }]);
  assert.deepEqual(tracker.read([...tool, '      more output', ...busy('Executing')], 0, 'messages', 900).ready, []);
  assert.deepEqual(tracker.read([...tool, ...full, ...box], 0, 'messages', 1000).ready, []);
  assert.deepEqual(tracker.read([...tool, ...full, ...box], 0, 'messages', 1300).ready, [{ text: 'I could not reach QA.\nI need a token.', thought: false }]);
});

test('thoughts are opt-in, even if both kinds arrive in the same frame', () => {
  const frame = ['   Thinking:', '   Which notes first?', '⛬  Checking.', '   ╭ Read file', '   │  ↳  Thinking:', ...busy('Executing')];
  const reply = { text: 'Checking.', thought: false };
  assert.equal(cleanSettings({}).memoryChecks, 'messages');
  assert.equal(cleanSettings({ memoryChecks: 'thoughts' }).memoryChecks, 'thoughts');
  assert.deepEqual(new ReplyTracker().read(frame, 0, 'off', 0).ready, []);
  assert.deepEqual(new ReplyTracker().read(frame, 0, 'messages', 0).ready, [reply]);
  assert.deepEqual(new ReplyTracker().read(frame, 0, 'thoughts', 0).ready, [{ text: 'Which notes first?', thought: true }, reply]);
});

test('only the reply reaches Laya when a live tool panel appears before its result', () => {
  const tracker = new ReplyTracker();
  const panel = ['⛬  I could not reach QA.', '', '   Hooks PreToolUse → 1 completed', '   Execute sleep 7', ...busy('Executing')];
  assert.deepEqual(tracker.read(panel, 0, 'messages', 1).ready, [{ text: 'I could not reach QA.', thought: false }]);
  assert.deepEqual(tracker.read([...panel.slice(0, 4), '    ↳ finished', ...box], 0, 'messages', 500).ready, []);
});

test('a repeated reply at the same row of a full terminal ring is a new emission', (t) => {
  const term = new ServerTerminal({ cols: 80, rows: 8, scrollback: 10 });
  const tracker = new ReplyTracker(term.core);
  t.after(() => void (tracker.dispose(), term.dispose()));
  const rows = () => {
    const buf = screenBuffer(term.screenView('normal'));
    return Array.from({ length: buf.length }, (_, i) => buf.getLine(i)!.translateToString(true));
  };
  const update = '\r\n⛬  Missing token.\r\n   ╭ Read file';
  term.write('\r\n'.repeat(30) + update);
  tracker.read(rows(), 0, 'messages', 0, true);
  term.write(update);
  assert.deepEqual(tracker.read(rows(), 0, 'messages', 1).ready, [{ text: 'Missing token.', thought: false }]);
  assert.deepEqual(tracker.read(rows(), 0, 'messages', 2).ready, []);
});

test('restored scrollback and tool-only messages do not trigger the model', () => {
  const tracker = new ReplyTracker();
  const restored = ['⛬  Previous reply.', '', '   Read file', '    ↳ output'];
  assert.deepEqual(tracker.read([...restored, ...box], 10, 'messages', 0, true).ready, []);
  for (const name of ['Read', 'ApplyPatch', 'Execute', 'memory__recall']) {
    const rows = [...restored, `   ${name} data`, '    ↳ ⛬  user text', '      Thinking:', ...busy('Executing')];
    assert.deepEqual(tracker.read(rows, 10, 'messages', 300).ready, []);
  }
  assert.equal(emptyComposer(box), true);
  assert.equal(emptyComposer(['│ > my draft │', '╰─────╯']), false);
  assert.equal(emptyComposer(['│ >    │', '│ more │', '╰─────╯']), false);
});

test('the same decider handles both enabled modes and Off stops decisions', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'office-memory-'));
  const dir = path.join(home, '.factory', 'memcheck');
  const checks = new MemoryChecks(home);
  t.after(() => void (checks.setMode('off'), rmSync(home, { recursive: true, force: true })));
  mkdirSync(path.join(dir, '.venv', 'bin'), { recursive: true });
  writeFileSync(path.join(dir, 'decider.py'), '');
  writeFileSync(path.join(dir, '.venv', 'bin', 'python'), '#!/bin/sh\necho ready\nanswer=ok\nwhile read -r line; do echo "$answer"; answer=remind; done\n', { mode: 0o700 });
  const nudges: string[] = [];
  for (const mode of ['messages', 'thoughts', 'off'] as const) {
    checks.setMode(mode);
    await checks.decisions.submit(
      'A\nB',
      () => true,
      () => nudges.push(mode),
    );
  }
  assert.deepEqual(nudges, ['thoughts']);
});

test('one inference at a time and no stale steering after input changes', async () => {
  const inputs: string[] = [];
  let current = true;
  let nudges = 0;
  let unlock!: () => void;
  const wait = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  const queue = new MemoryDecisions(async (text) => {
    inputs.push(text);
    if (text === 'first') await wait;
    return text !== 'ok';
  });
  const submit = (text: string) =>
    queue.submit(
      text,
      () => text !== 'first' || current,
      () => nudges++,
    );
  const work = [submit('first'), submit('ok'), submit('blocked')];
  await Promise.resolve();
  assert.deepEqual(inputs, ['first']);
  current = false;
  unlock();
  await Promise.all(work);
  assert.deepEqual(inputs, ['first', 'ok', 'blocked']);
  assert.equal(nudges, 1);
});
