import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/server/config.js';
function load(t: { after(fn: () => void): void }, ...argv: string[]) {
  const home = mkdtempSync(path.join(tmpdir(), 'droid-office-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const exit = process.exit;
  const error = console.error;
  const previousArgs = process.env.DROID_OFFICE_AGENT_ARGS;
  const errors: string[] = [];
  void ((process.exit = ((code?: number) => {
    throw new Error(`exit ${code}: ${errors.join('\n')}`);
  }) as typeof process.exit),
  (console.error = (...args: unknown[]) => void errors.push(args.join(' '))));
  delete process.env.DROID_OFFICE_AGENT_ARGS;
  try {
    return loadConfig(['--home', home, ...argv]);
  } finally {
    void ((process.exit = exit), (console.error = error));
    if (previousArgs !== undefined) process.env.DROID_OFFICE_AGENT_ARGS = previousArgs;
  }
}
test('--agent-args takes flags as its value, as the help shows', (t) =>
  void (assert.deepEqual(load(t, '--agent-args', '--model opus').agentArgs, ['--model', 'opus']), assert.equal(load(t, '--agent-args', '--model opus', '--port', '4999').port, 4999)));
test('--agent-args with nothing after it still needs a value', (t) => void assert.throws(() => load(t, '--agent-args'), /exit 2: droid-office: --agent-args needs a value/));
test('other flags still treat a leading -- as a missing value', (t) => void assert.throws(() => load(t, '--agent', '--agent-args', 'x'), /exit 2: droid-office: --agent needs a value/));
test('the office binds loopback only, including legacy network host flags', (t) => {
  void (assert.equal(load(t).host, '127.0.0.1'), assert.equal(load(t, '--host', '127.0.0.1').host, '127.0.0.1'));
  for (const host of ['0.0.0.0', '::', '192.168.1.20', '100.96.217.59']) assert.equal(load(t, '--host', host).host, '127.0.0.1');
});
