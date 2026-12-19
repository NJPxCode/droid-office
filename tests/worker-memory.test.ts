import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { emptyComposer, MemoryChecks, MemoryDecisions, ReplyTracker, watchReplies } from '../src/server/worker-runtime/memory.js';
import { localReminder, remoteReminder } from '../src/server/worker-runtime/memory-policy.js';
import { cleanSettings } from '../src/server/subagents.js';
import { ServerTerminal } from '../src/server/screen.js';
import { screenBuffer } from '../src/server/history.js';

const box = ['╭──────────────────────────────────────────────╮', '│ > Enter to steer · Ctrl+Enter to queue       │', '╰──────────────────────────────────────────────╯', '[context: 4%] ? for help'];
const busy = (phase: string) => [` ⠰ ${phase}...  (Press ESC to stop)`, '', ...box];
const obstacle = "I didn't run the production smoke test because I don't have a production login token.";
const localScores = { windows: 1, obstacle: 0.4531, knowledge: 0.4142, personal: 0.4322, identity: 0.5459, handoff: 0.5414, setup: 0.3955, environment: 0.4227 };
const remoteScores = { setup: 0.036, failed: 0.629, incomplete: 0.971, handoff: 0.949, knowledge: 0.729, environment: 0.748, personal: 0.963, access: 0.985, obstacle: 0.935, identity: 0.989 };
const response = () => Response.json({ answers: Object.fromEntries(Object.entries(remoteScores).map(([key, noul]) => [key, { type: 'noul', noul }])) });

test('a ledger account and a numeric identifier are not an access failure', () => {
  const report = "I can't confirm the total in QA. There is no account for that category. I can't tell you which entry to use. Is 02-403 the right one?";
  const local = { windows: 3, obstacle: 0.5102, knowledge: 0.472, personal: 0.6099, identity: 0.3661, handoff: 0.4896, setup: 0.5532, environment: 0.4821 };
  const remote = { incomplete: 0.617, personal: 0.977, access: 0.125, handoff: 0.027, setup: 0.022, environment: 0.128, obstacle: 0.186, identity: 0.033, knowledge: 0.869, failed: 0.072 };
  const answers = Object.fromEntries(Object.entries(remote).map(([key, noul]) => [key, { type: 'noul' as const, noul, confidence: Math.max(noul, 1 - noul) }]));
  for (const text of [report, `${report} I can't log in to my account: access denied with HTTP 403. Please sign in.`]) {
    assert.equal(localReminder(text, JSON.stringify(local)), text !== report);
    assert.equal(remoteReminder(text, answers), text !== report);
  }
});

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
  assert.equal(cleanSettings({ memoryProvider: 'remote' }).memoryProvider, 'laya');
  assert.equal(cleanSettings({}, cleanSettings({ memoryProvider: 'gemini' })).memoryProvider, 'gemini');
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

test('a long reply reaches the provider intact, not again on resize and replay', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const term = new ServerTerminal({ cols: 80, rows: 20, scrollback: 500 });
  const checks = new MemoryChecks('/unused', process.cwd());
  checks.mode = 'messages';
  const inputs: string[] = [];
  t.mock.method(checks.decisions, 'submit', (text: string) => inputs.push(text));
  const watcher = watchReplies(
    term,
    checks,
    () => true,
    () => true,
    () => {},
    () => 0,
  );
  t.after(() => void (watcher.dispose(), term.dispose()));
  const body = ['Start.', ...Array.from({ length: 200 }, (_, i) => `Line ${i}`), '', '', '   Indented.', 'End.'];
  const update = `⛬  ${body.join('\r\n   ')}\r\n\r\n   ╭ Read file`;
  const draw = (data: string, elapsed = 100) => {
    term.write(data);
    watcher.write(data);
    t.mock.timers.tick(elapsed);
  };
  draw(update);
  term.resize(70, 20);
  watcher.resize();
  draw('\x1b[2J\x1b[3J\x1b[H\r\n', 60);
  draw('Older text\r\n', 60);
  draw(update);
  assert.deepEqual(inputs, [body.join('\n')]);
  draw(`\r\n${update}`);
  assert.deepEqual(inputs, [body.join('\n'), body.join('\n')]);
});

test('the same decider handles both enabled modes and Off stops decisions', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'office-memory-'));
  const dir = path.join(home, '.factory', 'memcheck');
  const checks = new MemoryChecks(home, process.cwd());
  t.after(() => void (checks.setMode('off'), rmSync(home, { recursive: true, force: true })));
  mkdirSync(path.join(dir, '.venv', 'bin'), { recursive: true });
  writeFileSync(path.join(dir, 'decider.py'), '');
  writeFileSync(path.join(dir, '.venv', 'bin', 'python'), `#!/bin/sh\necho ready\nanswer=null\nwhile read -r line; do echo "$answer"; answer='${JSON.stringify(localScores)}'; done\n`, { mode: 0o700 });
  const nudges: string[] = [];
  for (const mode of ['messages', 'thoughts', 'off'] as const) {
    checks.setMode(mode);
    await checks.decisions.submit(
      obstacle,
      () => true,
      () => nudges.push(mode),
    );
  }
  assert.deepEqual(nudges, ['thoughts']);
});

test('the resident passes the entire rendered reply to Laya and requires model confirmation, not keywords', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'office-policy-'));
  const dir = path.join(home, '.factory', 'memcheck');
  const checks = new MemoryChecks(home, process.cwd());
  t.after(() => void (checks.setMode('off'), rmSync(home, { recursive: true, force: true })));
  mkdirSync(path.join(dir, '.venv', 'bin'), { recursive: true });
  mkdirSync(path.join(dir, 'mlx'));
  writeFileSync(path.join(dir, 'mlx', 'core.py'), 'def get_peak_memory(): return 0\n');
  writeFileSync(path.join(dir, '.venv', 'bin', 'python'), '#!/bin/sh\nexec python3 "$@"\n', { mode: 0o700 });
  writeFileSync(
    path.join(dir, 'decider.py'),
    `import json
from contextlib import nullcontext
from pathlib import Path
ROOT = Path(__file__).parent
exclusive = nullcontext
class load:
    def predict_long(self, text, questions, **opts):
        with (ROOT / "inputs").open("a") as f:
            print(json.dumps(text), file=f)
        assert opts == {"window": 192, "stride": 160, "batch_size": 1}
        scores = ${JSON.stringify(localScores)}
        answers = {q: {"noul": scores[q] if "smoke" in text else 0} for q in questions}
        return {"answers": answers, "usage": {"state_tokens_dropped": 0, "truncated": 0, "windows": 1}}
`,
  );
  checks.setMode('messages');
  const nudges: string[] = [];
  const long = `${'A'.repeat(18000)}\n\n\n${obstacle}\n${'B'.repeat(18000)}`;
  const messages = ['Not quite', 'I used the other login.', long, obstacle];
  for (const text of messages) {
    await checks.decisions.submit(
      text,
      () => true,
      () => nudges.push(text),
    );
  }
  assert.deepEqual(nudges, [long, obstacle]);
  const inputs = readFileSync(path.join(dir, 'inputs'), 'utf8').trimEnd().split('\n');
  assert.deepEqual(
    inputs.map((line) => JSON.parse(line)),
    ['Ready.', ...messages],
  );
});

test('Gemini receives complete replies only after explicit selection and connection, without a local runtime', async (t) => {
  let key: string | undefined;
  const checks = new MemoryChecks('/unused', process.cwd(), { apiKey: () => key, rejected: () => undefined });
  const received: string[] = [];
  const nudges: string[] = [];
  const text = `${'start '.repeat(3000)}\n\nBearer fictional-test-value\n${obstacle}\n${'end '.repeat(5000)}`;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    received.push(body.input);
    if (body.model !== 'gemini-decision-2') return Response.error();
    return response();
  });
  const send = () =>
    checks.decisions.submit(
      text,
      () => true,
      () => nudges.push(text),
    );
  checks.setMode('messages', 'gemini');
  await send();
  key = 'test-connection';
  checks.connectionChanged();
  await send();
  await send();
  checks.setMode('off', 'gemini');
  await send();
  checks.setMode('messages');
  const queued = send();
  checks.setMode('messages', 'gemini');
  await queued;
  assert.deepEqual(received, [text, text]);
  assert.deepEqual(nudges, [text, text]);
});

test('changing provider, switching off or disconnecting cancels queued and in-flight Gemini checks', async (t) => {
  let key: string | undefined;
  const checks = new MemoryChecks('/unused', process.cwd(), { apiKey: () => key, rejected: () => undefined });
  let calls = 0;
  let reminders = 0;
  let started = Promise.withResolvers<AbortSignal>();
  let finish = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', (_url: unknown, init: RequestInit) => {
    calls++;
    started.resolve(init.signal!);
    return finish.promise;
  });
  for (const action of ['disconnect', 'off', 'local']) {
    started = Promise.withResolvers<AbortSignal>();
    finish = Promise.withResolvers<Response>();
    key = 'test-connection';
    checks.setMode('messages', 'gemini');
    const work = [1, 2].map(() =>
      checks.decisions.submit(
        obstacle,
        () => true,
        () => reminders++,
      ),
    );
    const signal = await started.promise;
    if (action === 'disconnect') {
      key = undefined;
      checks.connectionChanged();
    } else checks.setMode(action === 'off' ? 'off' : 'messages');
    assert.equal(signal.aborted, true);
    finish.resolve(response());
    await Promise.all(work);
  }
  assert.equal(calls, 3);
  assert.equal(reminders, 0);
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
