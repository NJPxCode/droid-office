import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readSessionSettings, ThreadLiveTracker, type ThreadLiveInputs } from '../src/server/thread-live.js';
import type { ThreadEntry } from '../src/shared/worker-thread.js';
const entry = (id: string, extra: Partial<ThreadEntry> = {}): ThreadEntry => ({ id, role: 'assistant', kind: 'text', text: 'Earlier', seq: 0, ...extra });
const base = (): ThreadLiveInputs => ({ sessionId: 'session', status: 'idle', activeTool: new Map() });
test('session settings keep model, effort, interaction mode and autonomy without non-TUI context meters', () => {
  assert.deepEqual(
    readSessionSettings({
      model: 'claude-haiku-5-5',
      reasoningEffort: 'low',
      interactionMode: 'auto',
      autonomyLevel: 'high',
      autonomyMode: 'auto-high',
      tokenUsage: { inputTokens: 10, outputTokens: 20, cacheCreationTokens: 30, cacheReadTokens: 40, thinkingTokens: 5, factoryCredits: 0.25 },
      inclusiveTokenUsage: { inputTokens: 100, outputTokens: 200, cacheCreationTokens: 0, cacheReadTokens: 0, thinkingTokens: 0 },
      lastCallTokenUsage: { inputTokens: 1000, outputTokens: 50, cacheCreationTokens: 100, cacheReadTokens: 2000, thinkingTokens: 20 },
      assistantActiveTimeMs: 12345,
    }),
    { model: 'claude-haiku-5-5', reasoningEffort: 'low', interactionMode: 'auto', autonomyLevel: 'high', autonomyMode: 'auto-high' },
  );
  assert.deepEqual(readSessionSettings({ tokenUsage: { unknown: 99 }, inclusiveTokenUsage: {}, lastCallTokenUsage: { futureField: 1 }, assistantActiveTimeMs: Infinity }), {});
});
test('terminal repaints never append the previous reply or prompt echo as a new reply', async () => {
  const tracker = new ThreadLiveTracker(() => 5000);
  const previous = entry('old', { text: 'Done — #587 now covers all three: guide-to-skill, `whiteboard_apply` description diet, and the `whiteboard_state` get overlap' });
  const prompt = entry('new', { role: 'user', text: 'Just give me a rough estimate right now.' });
  const entries = [previous, prompt];
  const terminal = ['⛬  Done — #587 now covers all three: guide-to-skill, whiteboard_apply description diet, and the whiteboard_state get overlap', '', `   ${prompt.text}`];
  for (const [label, expected] of [
    ['Thinking...', 'pondering'],
    ['Streaming...', 'responding'],
  ] as const) {
    const screen = [...terminal, '', ` ⠰ ${label}  (Press ESC to stop)`, '', '╭────╮', '│ > │', '╰────╯'];
    const { live } = await tracker.compute('w', { ...base(), status: 'working', screen }, entries);
    void (assert.equal(live.after, prompt.id), assert.equal(live.status, expected), assert.equal(live.stream, undefined));
  }
  const headed = { ...prompt, text: 'Thinking:\nJust give me a rough estimate right now.' };
  const screen = ['   Thinking:', '   Just give me a rough estimate right now.', ' ⠰ Thinking...  (Press ESC to stop)', '', '╭────╮', '│ > │', '╰────╯'];
  const { live } = await tracker.compute('w', { ...base(), status: 'working', screen }, [previous, headed]);
  assert.equal(live.stream, undefined);
});
test('an earlier thought saying the same words cannot suppress the current live thought', async () => {
  const tracker = new ThreadLiveTracker(() => 5000);
  const inputs = { ...base(), status: 'working' as const, screen: ['   Thinking:', '   OK', '', ' ⠰ Thinking...  (Press ESC to stop)', '', '╭────╮', '│ > │', '╰────╯'] };
  const oldReply = entry('old', { kind: 'thinking', text: 'OK' });
  const prompt = entry('new', { role: 'user', text: 'Reply with OK' });
  const current = await tracker.compute('w', inputs, [oldReply, prompt]);
  assert.equal(current.live.stream?.text, 'OK');
  const canonical = await tracker.compute('w', inputs, [oldReply, prompt, entry('landed', { kind: 'thinking', text: 'OK' })]);
  assert.equal(canonical.live.stream, undefined);
});
test('a busy terminal with no telling spinner is plain work, and only a thought on screen is thinking', async () => {
  const tracker = new ThreadLiveTracker(() => 5000);
  const prompt = entry('p', { role: 'user', text: 'Tidy the notes' });
  const quiet = await tracker.compute('w', { ...base(), status: 'working', screen: ['   Tidy the notes', '', '╭────╮', '│ > │', '╰────╯'] }, [prompt]);
  void (assert.equal(quiet.live.working, 'working'), assert.equal(quiet.live.status, 'pondering'));
  const planning = await tracker.compute('w', { ...base(), status: 'working', screen: ['   Tidy the notes', '', ' ⠰ Planning 2 actions  (Press ESC to stop)', '', '╭────╮', '│ > │', '╰────╯'] }, [prompt]);
  assert.equal(planning.live.working, 'working');
  const thinking = await tracker.compute('w', { ...base(), status: 'working', screen: ['   Thinking:', '   Which notes first', '', '╭────╮', '│ > │', '╰────╯'] }, [prompt]);
  void (assert.equal(thinking.live.working, 'thinking'), assert.equal(thinking.live.stream?.text, 'Which notes first'));
});
test('idle live state still carries settings, and an unchanged computation keeps its rev', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'office-live-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'session.jsonl');
  await writeFile(path.join(root, 'session.settings.json'), JSON.stringify({ model: 'claude-haiku-5-5', lastCallTokenUsage: { inputTokens: 400, cacheReadTokens: 600, cacheCreationTokens: 0, outputTokens: 0 } }));
  let now = 1000;
  const tracker = new ThreadLiveTracker(() => now);
  const inputs = { ...base(), screen: [' Auto (High) · allow all commands                       Haiku 5.5 (Low)', '╭────╮', '│ > │', '╰────╯', '[⏱ 11s, context: 5%] ? for help'] };
  const first = await tracker.compute('w', inputs, [entry('last')], file);
  void (assert.equal(first.changed, true), assert.equal(first.live.status, 'idle'), assert.equal(first.live.settings?.model, 'claude-haiku-5-5'), assert.equal(first.live.settings?.modelName, 'Haiku 5.5'));
  void (assert.equal(first.live.settings?.reasoningEffort, 'low'), assert.equal('context' in (first.live.settings ?? {}), false), assert.equal(first.live.after, 'last'), (now += 1000));
  const second = await tracker.compute('w', inputs, [entry('last')], file);
  void (assert.equal(second.changed, false), assert.equal(second.live.rev, first.live.rev));
});
test('the mode line wins over a settings file Droid has not rewritten yet after /model or Tab', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'office-live-stale-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'session.jsonl');
  await writeFile(path.join(root, 'session.settings.json'), JSON.stringify({ model: 'claude-sonnet-4-5', reasoningEffort: 'high', interactionMode: 'auto' }));
  const names: Record<string, string> = { 'claude-sonnet-4-5': 'Sonnet 4.5', 'claude-haiku-5-5': 'Haiku 5.5' };
  const tracker = new ThreadLiveTracker(() => 1000);
  const inputs: ThreadLiveInputs = {
    ...base(),
    screen: [' Auto (High) · allow all commands                       Haiku 5.5 (Extra high)', '╭────╮', '│ > │', '╰────╯'],
    modelName: (id) => names[id],
    modelId: (name) => Object.keys(names).find((id) => names[id] === name),
  };
  const { live } = await tracker.compute('w', inputs, [entry('last')], file);
  assert.deepEqual(live.settings, { model: 'claude-haiku-5-5', modelName: 'Haiku 5.5', reasoningEffort: 'xhigh', interactionMode: 'auto' });
  const unknown = await new ThreadLiveTracker(() => 1000).compute('w', { ...inputs, screen: [' Auto (High)                       Custom Thing (Low)', '╭────╮', '│ > │', '╰────╯'] }, [entry('last')], file);
  void (assert.equal(unknown.live.settings?.model, 'claude-sonnet-4-5'), assert.equal(unknown.live.settings?.reasoningEffort, 'low'));
});
test('a running Execute gets its canonical id, hook start and live output', async () => {
  const tracker = new ThreadLiveTracker(() => 5000);
  const tool = entry('tool:call', { kind: 'tool', name: 'Execute', input: '{"command":"printf ticks"}', at: 4000 });
  const inputs: ThreadLiveInputs = {
    ...base(),
    status: 'working',
    workingSince: 3000,
    activeTool: new Map([['session', { tool: 'Execute', input: { command: 'printf ticks' }, startedAt: 4100 }]]),
    screen: ['   Execute printf ticks', '    ↳ tick 1', '      tick 2', '', ' ⠙ Executing...  (Press ESC to stop)', '', '╭────╮', '│ > │', '╰────╯'],
  };
  const { live } = await tracker.compute('w', inputs, [tool]);
  void (assert.equal(live.status, 'pondering'), assert.equal(live.working, 'executing_tool'));
  void (assert.deepEqual(live.tools, [{ id: 'tool:call', name: 'Execute', startedAt: 4100, phase: 'running', output: 'tick 1\ntick 2' }]), assert.equal(live.turnStartedAt, 3000));
});
test('an ExitSpecMode wait attaches to its tool row, and rewind is explicit', async () => {
  const tracker = new ThreadLiveTracker(() => 5000);
  const waiting = entry('tool:spec', { kind: 'tool', name: 'ExitSpecMode' });
  const inputs: ThreadLiveInputs = { ...base(), status: 'needs_input', ask: { kind: 'permission', tool: 'ExitSpecMode' }, activeTool: new Map() };
  const { live } = await tracker.compute('w', inputs, [waiting]);
  void (assert.equal(live.status, 'waiting'), assert.deepEqual(live.waiting, { kind: 'spec', toolId: 'tool:spec' }), assert.equal(live.tools[0].phase, 'waiting_permission'));
  const rewinding = await tracker.compute('w', { ...inputs, rewind: { entryId: 'abc:text', since: 4000 } }, [waiting]);
  void (assert.equal(rewinding.live.status, 'idle'), assert.equal(rewinding.live.label, 'Rewinding conversation...'), assert.deepEqual(rewinding.live.rewind, { entryId: 'abc:text', since: 4000 }));
  void (assert.equal(rewinding.changed, true), assert.equal(rewinding.live.working, 'idle'), assert.deepEqual(rewinding.live.tools, []), assert.equal(rewinding.live.waiting, undefined));
});
