import './helpers/neutral-shell.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { CARRY_ON_PROMPT, NAMES, STOP_GRACE_MS } from '../src/server/workers.js';
import { Orchestrator } from '../src/server/orchestrator.js';
import { BUILDING_TOOLS, ORCHESTRATOR_WHITEBOARD_TOOLS } from '../src/server/office-mcp/index.js';
import { Worktrees } from '../src/server/worktrees.js';
import type { PromptSource } from '../src/server/prompts.js';
import { PROMPTS } from '../src/shared/prompts.js';
import { HOOK_VERSION } from '../src/server/worker-runtime/hook-transport.js';
import type { AgentChoice, AgentEffort, WorkerInfo } from '../src/shared/protocol.js';
import { nextFreeSeat } from '../src/shared/layout.js';
import { splitImages } from '../src/shared/drops.js';
import {
  carryOnFixture,
  events,
  fixture,
  forkRepository,
  hireInState,
  type Invocation,
  isolateAgentEnvironment,
  launchesOf,
  liveWorker,
  managed,
  manager,
  pastedInto,
  settleIdle,
  setupLaunchTimeout,
  show,
  showIdle,
  startedWith,
  waitFor,
} from './helpers/workers-fixture.js';
test('workers enforce model availability on hire, resume and fork and launch with the selected custom model', async (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const previous = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    f.close();
    if (previous === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previous;
  }));
  const id = 'custom:droidproxy:gpt-6-sol';
  const workers = manager(f, []);
  void ((workers.modelGate = (model) => (model === id ? undefined : 'Quota exhausted')), assert.match(workers.spawn('desk-1', 'owner') as string, /Quota exhausted/));
  void (assert.match(workers.spawn('desk-1', 'owner', undefined, false, 'agent', 'auto') as string, /Quota exhausted/), assert.equal(workers.list().length, 0));
  const result = workers.spawn('desk-1', 'owner', undefined, false, 'agent', id);
  assert.notEqual(typeof result, 'string');
  const invocation = (await waitFor(f.read, (records) => records.some((r) => r.kind === 'droid' && r.args.includes('--settings')))).find((r) => r.kind === 'droid' && r.args.includes('--settings'))!;
  const settingsPath = invocation.args[invocation.args.indexOf('--settings') + 1];
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).sessionDefaultSettings.model, id, 'the real worker entry point receives the custom-model overlay');
  if (typeof result === 'string') return;
  void (workers.halt(result.id), (result.model = 'auto'), assert.match(workers.resume(result.id)!, /Quota exhausted/), assert.match((await workers.fork(result.id, 'owner')) as string, /Quota exhausted/));
});
test('a plain shell gets its hook identity for worktree setup reporting; Office MCP refuses non-agents itself', async (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const previous = { SHELL: process.env.SHELL, FAKE_AGENT_LOG: process.env.FAKE_AGENT_LOG };
  void ((process.env.SHELL = f.droid), (process.env.FAKE_AGENT_LOG = f.log));
  t.after(() => {
    f.close();
    for (const [key, value] of Object.entries(previous))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  const workers = manager(f, []);
  const shell = workers.spawn('desk-1', 'test', undefined, false, 'shell');
  assert.notEqual(typeof shell, 'string');
  const launch = (await waitFor(f.read, (records) => records.length > 0))[0];
  void (assert.deepEqual(launch.args, ['-l']), assert.equal(launch.env.workerId, (shell as WorkerInfo).id), assert.match(launch.env.hookToken ?? '', /^[0-9a-f]{32}$/));
  assert.equal(launch.env.hookUrl, 'http://127.0.0.1:1');
});
test('Droid workers launch with their own hook overlay and resume the correct session', async (t) => {
  const f = fixture();
  const updates: WorkerInfo[] = [];
  isolateAgentEnvironment(f, t);
  const previousExit = process.env.FAKE_AGENT_EXIT_MS;
  const previousLog = process.env.FAKE_AGENT_LOG;
  void (delete process.env.FAKE_AGENT_EXIT_MS, (process.env.FAKE_AGENT_LOG = f.log));
  t.after(() => {
    if (previousExit === undefined) delete process.env.FAKE_AGENT_EXIT_MS;
    else process.env.FAKE_AGENT_EXIT_MS = previousExit;
    if (previousLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previousLog;
    f.close();
  });
  const workers = manager(f, updates);
  t.after(() => workers.shutdown());
  const worker = workers.spawn('desk-2', 'test', '- inspect this code');
  assert.equal(typeof worker, 'object');
  if (typeof worker === 'string') return;
  void (assert.equal(worker.task?.summary, '- inspect this code', 'local workers have a prompt card without a model or API key'), assert.equal(worker.task?.generated, undefined));
  const first = (
    await waitFor(
      () => f.read(),
      (records) => records.some((r) => r.kind === 'droid' && r.args.includes('--settings')),
    )
  ).find((r) => r.kind === 'droid' && r.args.includes('--settings'))!;
  const systemFile = path.join(f.data, `system-${worker.id}.md`);
  assert.deepEqual(first.args.slice(0, 5), ['--settings', path.join(f.data, 'droid-hooks.json'), '--auto', 'high', '--from-test']);
  assert.equal(existsSync(systemFile), false, 'an independent worker has no system prompt: the floor rule arrives at SessionStart');
  void (assert.equal(first.args.at(-1), '--from-test'), assert.equal(first.env.workerId, worker.id), assert.ok(first.env.hookToken));
  const settings = JSON.parse(readFileSync(path.join(f.data, 'droid-hooks.json'), 'utf8'));
  void (assert.match(settings.hooks.SessionStart[0].hooks[0].command, /\/hooks\/droid/), assert.ok(!settings.hooks.PermissionRequest, 'Droid only receives supported hook events'));
  const hook = (event: string, data: Record<string, unknown> = {}, token = first.env.hookToken!) => workers.hookReply(worker.id, token, event, { session_id: 'droid-1', hook_event_name: event, ...data }) !== undefined;
  void (assert.equal(hook('SessionStart', { source: 'startup' }, 'wrong-token'), false), await new Promise((resolve) => setTimeout(resolve, 200)));
  void (assert.deepEqual(pastedInto(f, first), [], 'nothing is typed before droid can take it'), assert.equal(hook('SessionStart', { source: 'startup' }), true), assert.equal(workers.get(worker.id)?.status, 'idle'));
  void (await waitFor(
    () => pastedInto(f, first),
    (typed) => typed.length > 0,
  ),
  assert.equal(hook('SessionStart', { source: 'startup' }), true),
  await new Promise((resolve) => setTimeout(resolve, 200)));
  void (assert.deepEqual(pastedInto(f, first), ['- inspect this code']), assert.equal(hook('UserPromptSubmit', { prompt: 'inspect this code' }), true), assert.equal(workers.get(worker.id)?.status, 'working'));
  void (assert.equal(hook('PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'src/main.ts' } }), true), assert.equal(workers.get(worker.id)?.action, 'read'));
  void (assert.equal(hook('PreToolUse', { tool_name: 'Execute', tool_input: { command: 'git push' } }), true), assert.equal(hook('Notification', { notification_type: 'permission_prompt' }), true));
  void (assert.equal(workers.get(worker.id)?.status, 'needs_input'), assert.equal(hook('PostToolUse', { tool_name: 'Read' }), true));
  void (assert.equal(workers.get(worker.id)?.status, 'needs_input', 'unrelated tools cannot dismiss a permission prompt'), assert.equal(hook('PostToolUse', { tool_name: 'Execute' }), true));
  void (assert.equal(workers.get(worker.id)?.status, 'working', 'the tool it asked about ran: the prompt was answered'), assert.equal(hook('UserPromptSubmit', { prompt: 'continue' }), true));
  void (assert.equal(hook('Stop', {}), true), await new Promise((resolve) => setTimeout(resolve, 1600)), await settleIdle(workers, worker.id), assert.equal(workers.get(worker.id)?.status, 'done'));
  assert.equal(workers.hookReply(worker.id, first.env.hookToken!, 'Stop', { session_id: 'droid-1' }) !== undefined, false);
  void (assert.equal(workers.hookReply(worker.id, first.env.hookToken!, 'Stop', { session_id: 'other', hook_event_name: 'Stop' }) !== undefined, false), process.kill(first.pid, 'SIGTERM'));
  void (await waitFor(
    () => workers.get(worker.id)?.status,
    (status) => status === 'exited',
  ),
  assert.equal(workers.resume(worker.id), undefined));
  const second = (
    await waitFor(
      () => launchesOf(f),
      (launches) => launches.length >= 2,
    )
  )[1];
  void (assert.deepEqual(second.args.slice(-2), ['--resume', 'droid-1']), assert.equal(second.args.includes('--append-system-prompt-file'), false));
  void (assert.notEqual(second.env.hookToken, first.env.hookToken), assert.equal(hook('Stop', {}), false, 'hooks from the old process must not control a resumed worker'));
  assert.equal(hook('SessionStart', { source: 'resume' }, second.env.hookToken!), true);
  assert.equal(workers.get(worker.id)?.task?.summary, '- inspect this code', 'tools and follow-up prompts do not replace the initial preview');
  workers.setTask(worker.id, { name: 'Worker Hooks', summary: 'Verified resume handling', generated: true, textHash: 'a'.repeat(64) });
  hook('UserPromptSubmit', { prompt: 'continue with another check' }, second.env.hookToken!);
  assert.equal(workers.get(worker.id)?.task?.summary, 'Verified resume handling', 'a prompt preview cannot overwrite generated labels');
  const pull = { number: 42, url: 'https://github.com/example/project/pull/42' };
  void (workers.recordPull(worker.id, pull), assert.deepEqual(updates.at(-1)?.pr, pull, 'an MCP-created PR updates the live worker card'), workers.shutdown());
  const restored = manager(f, []);
  void (t.after(() => restored.shutdown()), await restored.start(), assert.equal(restored.get(worker.id)?.sessionId, 'droid-1'), assert.equal(restored.get(worker.id)?.task?.generated, true));
  void (assert.equal(restored.get(worker.id)?.task?.textHash, 'a'.repeat(64)), assert.deepEqual(restored.get(worker.id)?.pr, pull, 'an MCP-created PR survives a restart'));
  const third = (
    await waitFor(
      () => launchesOf(f),
      (launches) => launches.length >= 3,
    )
  )[2];
  assert.deepEqual(third.args.slice(-2), ['--resume', 'droid-1']);
});
test('an in-flight checkout reserves its desk and rolls back a cancelled hire without starting a worker', async (t) => {
  const f = carryOnFixture(t);
  const git = forkRepository(f);
  const workers = manager(f, []);
  const before = git('worktree', 'list', '--porcelain');
  const pending = workers.spawnIsolated('desk-1', 'owner', undefined, 'shell', undefined, undefined, [], () => 'Floor changed');
  assert.equal(workers.ownDesk('desk-1'), true);
  assert.match(workers.spawn('desk-1', 'owner', undefined, false, 'shell') as string, /taken/);
  assert.match((await workers.selectBranch(null)) ?? '', /checkout/);
  assert.equal(await pending, 'Floor changed');
  assert.equal(workers.ownDesk('desk-1'), false);
  assert.equal(workers.list().length, 0);
  assert.equal(git('worktree', 'list', '--porcelain'), before);
  assert.equal(git('branch', '--list', 'office/*'), '');
});
test('a saved-session hire runs fresh worktree setup once and sends its follow-up only to that conversation', async (t) => {
  const f = carryOnFixture(t);
  forkRepository(f);
  writeFileSync(path.join(f.root, '.env'), 'LOCAL=floor');
  const workers = manager(f, []);
  workers.sessionProvisioner = { provisionSession: async () => assert.fail('resuming must not provision a fresh session') };
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY5QAAAAASUVORK5CYII=', 'base64');
  const picture = workers.stageImage('screen.png', bytes);
  assert.ok(picture);
  const session = '8a36e758-b79a-41ed-91c2-5611017d3bfb';
  const worker = await workers.spawnIsolated('desk-1', 'owner', 'Check this', 'agent', 'claude-haiku-5-5', 'high', [picture], () => undefined, session);
  assert.ok(typeof worker !== 'string', String(worker));
  assert.equal(worker.sessionId, session);
  const cwd = path.join(f.root, worker.worktree!.path);
  const first = (await waitFor(() => launchesOf(f)[0], Boolean, setupLaunchTimeout))!;
  assert.deepEqual(first.args.slice(-4), ['--cwd', cwd, '--resume', session]);
  assert.equal(first.cwd, realpathSync(cwd));
  assert.equal(first.env.workerId, worker.id);
  assert.equal(readFileSync(path.join(cwd, '.env'), 'utf8'), 'LOCAL=floor');
  const { sessionDefaultSettings } = JSON.parse(readFileSync(first.args[first.args.indexOf('--settings') + 1], 'utf8'));
  assert.equal(sessionDefaultSettings.model, worker.model);
  assert.equal(sessionDefaultSettings.reasoningEffort, worker.effort);
  const start = (id: string) => workers.hookReply(worker.id, first.env.hookToken!, 'SessionStart', { session_id: id, hook_event_name: 'SessionStart', source: 'resume' }, HOOK_VERSION);
  assert.equal(start('unrelated'), undefined);
  assert.equal(worker.sessionId, session);
  await showIdle(workers, worker.id);
  workers.reconcile(Date.now() + 60_000);
  assert.deepEqual(pastedInto(f, first), []);
  assert.ok(start(session)?.includes(worker.name));
  start(session);
  const [followUp] = await waitFor(
    () => pastedInto(f, first),
    (typed) => typed.length === 1,
  );
  const parsed = splitImages(followUp);
  assert.ok(parsed, followUp);
  assert.equal(parsed.text, 'Check this');
  assert.deepEqual(readFileSync(parsed.paths[0]), bytes);
  writeFileSync(path.join(cwd, '.env'), 'LOCAL=edited');
  workers.shutdown(true);
  const restored = manager(f, []);
  assert.equal(restored.resume(worker.id), undefined);
  const second = (await waitFor(() => launchesOf(f)[1], Boolean))!;
  assert.deepEqual(second.args.slice(-4), ['--cwd', cwd, '--resume', session]);
  assert.equal(readFileSync(path.join(cwd, '.env'), 'utf8'), 'LOCAL=edited');
  assert.notEqual(second.env.hookToken, first.env.hookToken);
  assert.equal(await startedWith(f, restored, second, session), undefined);
});
test('a saved-session fork waits for a distinct session in its new worktree, even across a restart', async (t) => {
  const f = carryOnFixture(t);
  forkRepository(f);
  const workers = manager(f, []);
  workers.sessionProvisioner = { provisionSession: async () => assert.fail('forking must not provision a fresh session') };
  const source = '8a36e758-b79a-41ed-91c2-5611017d3bfb';
  const worker = workers.spawn('desk-1', 'owner', 'Try another approach', true, 'agent', 'claude-haiku-5-5', 'medium', [], undefined, [], undefined, undefined, undefined, undefined, source);
  assert.ok(typeof worker !== 'string', String(worker));
  assert.equal(worker.sessionId, undefined);
  const cwd = path.join(f.root, worker.worktree!.path);
  const first = (await waitFor(() => launchesOf(f)[0], Boolean, setupLaunchTimeout))!;
  assert.deepEqual(first.args.slice(-4), ['--cwd', cwd, '--fork', source]);
  assert.equal(first.cwd, realpathSync(cwd));
  assert.ok(!first.args.includes('--resume'));
  workers.shutdown(true);
  const restored = manager(f, []);
  assert.equal(restored.resume(worker.id), undefined);
  const retry = (await waitFor(() => launchesOf(f)[1], Boolean))!;
  assert.deepEqual(retry.args.slice(-4), ['--cwd', cwd, '--fork', source]);
  const start = (id: string, caller?: string) => restored.hookReply(worker.id, retry.env.hookToken!, 'SessionStart', { session_id: id, calling_session_id: caller, hook_event_name: 'SessionStart', source: 'resume' }, HOOK_VERSION);
  assert.equal(start(source), undefined);
  assert.equal(start('child', source), undefined);
  assert.equal(restored.get(worker.id)?.sessionId, undefined);
  await showIdle(restored, worker.id);
  const lastInput = restored.get(worker.id)?.lastInputAt;
  restored.reconcile(Date.now() + 60_000);
  assert.equal(restored.get(worker.id)?.lastInputAt, lastInput);
  assert.deepEqual(pastedInto(f, retry), []);
  assert.ok(start('copy')?.includes(worker.name));
  start('copy');
  const sent = await waitFor(
    () => pastedInto(f, retry),
    (typed) => typed.length > 0,
  );
  assert.deepEqual(sent, ['Try another approach']);
  assert.equal(restored.get(worker.id)?.sessionId, 'copy');
  restored.shutdown(true);
  const after = manager(f, []);
  assert.equal(after.resume(worker.id), undefined);
  const resumed = (await waitFor(() => launchesOf(f)[2], Boolean))!;
  assert.deepEqual(resumed.args.slice(-4), ['--cwd', cwd, '--resume', 'copy']);
  assert.equal(await startedWith(f, after, resumed, 'copy'), undefined);
});
test('the office’s hires treat a desk and name held as taken', (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const workers = manager(f, []);
  void (t.after(() => workers.shutdown()), assert.equal(workers.deskOccupied('desk-2'), false));
  const heldName = NAMES[0];
  void ((workers.holds = { desk: (id) => id === 'desk-2', names: () => [heldName] }), assert.equal(workers.deskOccupied('desk-2'), true), assert.equal(workers.ownDesk('desk-2'), false));
  assert.match(String(workers.spawn('desk-2', 'test')), /taken/);
  const spawned = workers.spawn('desk-1', 'test');
  assert.equal(typeof spawned, 'object');
  if (typeof spawned === 'object') void (assert.notEqual(spawned.name, heldName), assert.equal(spawned.name, NAMES[1]));
});
test('a named desk ignores other floors while automatic seats avoid them', (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  workers.holds = { desk: () => false, names: () => [], liveDeskElsewhere: (id) => id === 'desk-1', liveNamesElsewhere: () => ['Pixel'] };
  void (assert.equal(workers.deskOccupied('desk-1'), true, 'automatic picks treat it as taken'), assert.equal(workers.pickSeat(nextFreeSeat)?.id, 'desk-2'));
  const picked = workers.spawn('desk-1', 'owner');
  assert.equal(typeof picked, 'object', String(picked));
  if (typeof picked === 'object') void (assert.equal(picked.deskId, 'desk-1'), assert.notEqual(picked.name, 'Pixel'));
  assert.equal(workers.spawn('desk-1', 'owner'), 'That desk is taken');
});
test('Droid workers pin their model and effort in a per-worker settings overlay, kept across a restart', async (t) => {
  const f = fixture();
  const updates: WorkerInfo[] = [];
  isolateAgentEnvironment(f, t);
  const previousLog = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    if (previousLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previousLog;
    f.close();
  }));
  const workers = manager(f, updates);
  assert.match(workers.spawn('desk-4', 'test', 'bad', false, 'agent', 'has a space') as string, /Droid model/i);
  const worker = workers.spawn('desk-3', 'test', 'do the thing', false, 'agent', 'custom:droidproxy:gpt-6-sol', 'high');
  assert.equal(typeof worker, 'object');
  if (typeof worker === 'string') return;
  void (assert.equal(worker.model, 'custom:droidproxy:gpt-6-sol'), assert.equal(worker.effort, 'high'));
  const launch = (
    await waitFor(
      () => f.read(),
      (records) => records.some((r) => r.kind === 'droid' && r.args.includes('--settings')),
    )
  ).find((r) => r.kind === 'droid' && r.args.includes('--settings'))!;
  const overlayPath = path.join(f.data, `droid-${worker.id}.json`);
  void (assert.deepEqual(launch.args.slice(0, 2), ['--settings', overlayPath]), assert.ok(launch.args.includes('--from-test'), 'the office’s own --agent-args still go through'));
  const overlay = JSON.parse(readFileSync(overlayPath, 'utf8'));
  void (assert.equal(overlay.sessionDefaultSettings.model, 'custom:droidproxy:gpt-6-sol'), assert.equal(overlay.sessionDefaultSettings.reasoningEffort, 'high'));
  assert.match(overlay.hooks.SessionStart[0].hooks[0].command, /\/hooks\/droid/);
  const shared = JSON.parse(readFileSync(path.join(f.data, 'droid-hooks.json'), 'utf8'));
  void (assert.deepEqual(shared.sessionDefaultSettings, { interactionMode: 'auto', autonomyLevel: 'high' }), assert.equal(shared.subagentAutonomyLevel, 'high'), workers.shutdown());
  const restored = manager(f, []);
  void (t.after(() => restored.shutdown()), await restored.start(), assert.equal(restored.get(worker.id)?.model, 'custom:droidproxy:gpt-6-sol'), assert.equal(restored.get(worker.id)?.effort, 'high'));
  void (await workers.kill(worker.id), assert.equal(existsSync(overlayPath), false, 'a worker going home takes its overlay with it'));
});
test('the Orchestrator approves only Office MCP tools; its shell, edits and other MCP servers keep their prompts', (t) => {
  const f = fixture();
  const orchestrator = new Orchestrator({
    dataDir: f.data,
    agentCmd: f.droid,
    agentArgs: ['--from-test'],
    hook: { url: 'http://127.0.0.1:1', token: '' },
    floors: () => [],
    unready: () => undefined,
    changed() {},
    data() {},
    screen() {},
    toast() {},
  });
  t.after(() => void (orchestrator.shutdown(), f.close()));
  const dormant = orchestrator.rosterAgent();
  void (assert.equal(dormant?.worker.id, 'orchestrator'), assert.equal(dormant?.worker.color, '#ee6018'), assert.equal(dormant?.worker.activity, 'Ready for its first prompt'));
  void (assert.equal(orchestrator.info, undefined, 'discovery does not create a worker or launch a PTY'), assert.equal(orchestrator.authenticate('orchestrator', 'another-worker-token'), undefined));
  assert.equal(orchestrator.prompt('Hire a worker'), undefined);
  const hooks = JSON.parse(readFileSync(path.join(orchestrator.cwd, '.droid-office', 'droid-hooks.json'), 'utf8')) as { hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] } };
  const entries = hooks.hooks.PreToolUse;
  const allows = entries.filter((entry) => entry.hooks[0]?.command.includes('"permissionDecision":"allow"'));
  assert.equal(allows.length, 1, 'one hook approves anything');
  const [allow] = allows;
  const said = JSON.parse(execFileSync('sh', ['-c', allow.hooks[0].command], { encoding: 'utf8' })) as { hookSpecificOutput: Record<string, string> };
  void (assert.deepEqual(Object.keys(said.hookSpecificOutput), ['hookEventName', 'permissionDecision', 'permissionDecisionReason']), assert.equal(said.hookSpecificOutput.hookEventName, 'PreToolUse'));
  const approved = new RegExp(allow.matcher);
  for (const tool of [...BUILDING_TOOLS, ...ORCHESTRATOR_WHITEBOARD_TOOLS]) assert.match(`droid-office__${tool}`, approved, 'the name Droid prints and tests matchers against');
  for (const gated of [
    'Execute',
    'Edit',
    'MultiEdit',
    'Create',
    'ApplyPatch',
    'Task',
    'mcp__github__create_issue',
    'droidproxy__run',
    'droid-office__visit_message',
    'droid-office__team_hire_anything',
    'droid-office__other__team_hire',
    'mcp__droid-office__other__team_hire',
    'x-droid-office__team_hire',
    'droid-office___team_hire',
  ])
    assert.doesNotMatch(gated, approved, `${gated} keeps its own permission prompt`);
  const denies = entries.filter((entry) => entry.hooks[0]?.command.includes('"permissionDecision":"deny"'));
  assert.deepEqual(
    denies.map((entry) => entry.matcher),
    ['Task'],
    'Task is denied by a hook, which a session made by /clear keeps (it drops disabledToolIds)',
  );
  const floor = manager(f, []);
  const floorHooks = JSON.parse(readFileSync(path.join(f.data, 'droid-hooks.json'), 'utf8')) as { hooks: { PreToolUse: { matcher?: string }[] } };
  void (assert.equal(
    floorHooks.hooks.PreToolUse.some((entry) => entry.matcher?.includes('droid-office')),
    false,
    'a floor worker keeps its permission prompts',
  ),
  floor.shutdown());
});
test('opening a git floor creates the branch setting in its checkout before any workers launch', (t) => {
  const f = fixture();
  void (t.after(() => f.close()), execFileSync('git', ['init', '-q', '-b', 'main', f.root]));
  const file = path.join(f.root, '.droid-office', 'floor-branch.json');
  assert.equal(existsSync(file), false);
  const workers = manager(f, []);
  void (t.after(() => workers.shutdown()), assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { branch: null }));
  void (assert.equal(existsSync(path.join(f.data, 'floor-branch.json')), false, 'use the project checkout, not a separate worker data directory'), assert.deepEqual(f.read(), [], 'no agent has launched'));
});
test('the worker system prompt is the office’s as rewritten, filled in for each worker, and none when it is empty', async (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const previousLog = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    if (previousLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previousLog;
    f.close();
  }));
  let system = 'You are {{name}}, at a desk.';
  const prompts: PromptSource = { text: (id) => (id === 'worker.system' ? system : PROMPTS[id].text), agent: () => undefined };
  const workers = managed(f, f.root, f.data, f.droid, [], { url: 'http://127.0.0.1:1', token: '' }, events([]), undefined, undefined, prompts);
  t.after(() => workers.shutdown());
  const launchOf = async (id: string) =>
    (
      await waitFor(
        () => f.read(),
        (records) => records.some((r) => r.kind === 'droid' && r.env.workerId === id && r.args.includes('--settings')),
      )
    ).find((r) => r.kind === 'droid' && r.env.workerId === id && r.args.includes('--settings'))!;
  const a = workers.spawn('desk-2', 'test', 'look around');
  if (typeof a === 'string') return assert.fail(a);
  const file = path.join(f.data, `system-${a.id}.md`);
  const first = await launchOf(a.id);
  void (assert.equal(first.args[first.args.indexOf('--append-system-prompt-file') + 1], file), assert.equal(readFileSync(file, 'utf8'), `You are ${a.name}, at a desk.\n`), await workers.kill(a.id));
  void (assert.equal(existsSync(file), false, 'a worker going home takes its system prompt with it'), new Worktrees(f.root).saveBranch('release/next'));
  const overridden = workers.spawn('desk-2', 'test', 'work on the floor branch', true);
  assert.equal(typeof overridden, 'string');
  const custom = workers.spawn('desk-2', 'test', 'read only');
  if (typeof custom === 'string') return assert.fail(custom);
  await launchOf(custom.id);
  const customSystem = readFileSync(path.join(f.data, `system-${custom.id}.md`), 'utf8');
  assert.equal(customSystem, `You are ${custom.name}, at a desk.\n`);
  void (await workers.kill(custom.id), (system = ''));
  const b = workers.spawn('desk-3', 'test', 'look around');
  if (typeof b === 'string') return assert.fail(b);
  const second = await launchOf(b.id);
  void (assert.ok(!second.args.includes('--append-system-prompt-file'), 'an empty prompt adds nothing'), assert.equal(existsSync(path.join(f.data, `system-${b.id}.md`)), false));
});
test('a Git worker learns the floor branch from SessionStart context, read fresh at every session start', async (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const previousLog = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    if (previousLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previousLog;
    f.close();
  }));
  const workers = managed(f, f.root, f.data, f.droid, [], { url: 'http://127.0.0.1:1', token: '' }, events([]));
  t.after(() => workers.shutdown());
  new Worktrees(f.root).saveBranch('release/next');
  const w = workers.spawn('desk-2', 'test', 'look around');
  if (typeof w === 'string') return assert.fail(w);
  const launch = (
    await waitFor(
      () => f.read(),
      (records) => records.some((r) => r.kind === 'droid' && r.env.workerId === w.id && r.args.includes('--settings')),
    )
  ).find((r) => r.kind === 'droid' && r.env.workerId === w.id && r.args.includes('--settings'))!;
  assert.equal(existsSync(path.join(f.data, `system-${w.id}.md`)), false, 'the floor branch is not in the system prompt');
  const start = (source: string, version = HOOK_VERSION) => workers.hookReply(w.id, launch.env.hookToken!, 'SessionStart', { session_id: 'droid-1', hook_event_name: 'SessionStart', source }, version);
  const context = (reply: string | undefined) => (JSON.parse(reply!) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } }).hookSpecificOutput;
  assert.deepEqual(context(start('startup')), {
    hookEventName: 'SessionStart',
    additionalContext: 'Droid Office notice:\nBase new work on the floor branch "release/next" unless directed otherwise. Only if you switched the shared checkout, return it there when finished. Leave dirty or occupied checkouts alone.',
  });
  new Worktrees(f.root).saveBranch(null);
  assert.match(context(start('compact')).additionalContext, /Base new work on the repository default branch/, 'a later session start reads the floor branch the owner picked since');
  assert.equal(start('resume', 0), '', 'a hook command that cannot carry replies gets none');
});
test("a plain folder's workers get no branch policy, no worktrees, and git that stops at the folder", async (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const previousLog = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    if (previousLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previousLog;
    f.close();
  }));
  execFileSync('git', ['init', '-q', '-b', 'main', f.root]);
  const folder = path.join(f.root, 'notes');
  const data = path.join(folder, '.droid-office');
  mkdirSync(data, { recursive: true });
  const workers = managed(f, folder, data, f.droid, [], { url: 'http://127.0.0.1:1', token: '' }, events([]), undefined, undefined, undefined, true);
  void (t.after(() => workers.shutdown()), assert.equal(existsSync(path.join(data, 'floor-branch.json')), false, 'plain floors have no branch setting'));
  void (assert.match(String(workers.spawn('desk-2', 'test', 'branch out', true)), /plain folder.*can't have worktrees/), assert.equal(workers.spawn('station-issues', 'test', 'triage'), 'Unknown desk'));
  assert.equal(workers.spawn('station-actions', 'test', 'heal'), 'Unknown desk');
  const w = workers.spawn('desk-2', 'test', 'tidy the notes');
  if (typeof w === 'string') return assert.fail(w);
  const launch = (
    await waitFor(
      () => f.read(),
      (records) => records.some((r) => r.kind === 'droid' && r.env.workerId === w.id && r.args.includes('--settings')),
    )
  ).find((r) => r.kind === 'droid' && r.env.workerId === w.id && r.args.includes('--settings'))!;
  assert.equal(launch.env.ceiling?.split(path.delimiter)[0], realpathSync(f.root), "git run in the folder doesn't climb into the checkout around it");
  assert.match(String(await workers.fork(w.id, 'test')), /session to start/);
  assert.equal(launch.args.includes('--append-system-prompt-file'), false);
  assert.equal(workers.hookReply(w.id, launch.env.hookToken!, 'SessionStart', { session_id: 'droid-1', hook_event_name: 'SessionStart', source: 'startup' }, HOOK_VERSION), '', 'no floor branch notice either');
});
test('a worker nobody picked for starts on the office default worker', async (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const previousLog = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    if (previousLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previousLog;
    f.close();
  }));
  let agent: AgentChoice | undefined = { model: 'custom:droidproxy:opus-5-5', effort: 'high' };
  const prompts: PromptSource = { text: (id) => PROMPTS[id].text, agent: () => agent };
  const workers = managed(f, f.root, f.data, f.droid, [], { url: 'http://127.0.0.1:1', token: '' }, events([]), undefined, undefined, prompts);
  void (t.after(() => workers.shutdown()), assert.deepEqual(workers.officeDefault, agent));
  const info = workers.spawn('desk-4', 'Ada', 'Sum up the open PRs');
  if (typeof info === 'string') return assert.fail(info);
  const r = { info };
  if (typeof r === 'string') return assert.fail(r);
  assert.deepEqual([r.info.model, r.info.effort], ['custom:droidproxy:opus-5-5', 'high']);
  const launch = (
    await waitFor(
      () => f.read(),
      (records) => records.some((x) => x.kind === 'droid' && x.args.includes('--settings')),
    )
  ).find((x) => x.kind === 'droid' && x.args.includes('--settings'))!;
  assert.equal(await startedWith(f, workers, launch, 'pulls-session'), 'Sum up the open PRs');
  const overlay = JSON.parse(readFileSync(path.join(f.data, `droid-${r.info.id}.json`), 'utf8'));
  void (assert.equal(overlay.sessionDefaultSettings.model, 'custom:droidproxy:opus-5-5'), assert.equal(overlay.sessionDefaultSettings.reasoningEffort, 'high'), (agent = { model: 'gemini-4-neon', effort: 'low' }));
  const overrideEffort = workers.spawn('desk-5', 'Ada', 'think hard', false, 'agent', undefined, 'high');
  if (typeof overrideEffort === 'string') return assert.fail(overrideEffort);
  assert.deepEqual([overrideEffort.model, overrideEffort.effort], ['gemini-4-neon', 'high']);
  const overrideOverlay = JSON.parse(readFileSync(path.join(f.data, `droid-${overrideEffort.id}.json`), 'utf8'));
  void (assert.equal(overrideOverlay.sessionDefaultSettings.model, 'gemini-4-neon'), assert.equal(overrideOverlay.sessionDefaultSettings.reasoningEffort, 'high'), (agent = { model: 'gemini-4-neon' }));
  const modelOnlyDefault = workers.spawn('desk-6', 'Ada', 'think hard too', false, 'agent', undefined, 'high');
  if (typeof modelOnlyDefault === 'string') return assert.fail(modelOnlyDefault);
  void (assert.deepEqual([modelOnlyDefault.model, modelOnlyDefault.effort], ['gemini-4-neon', 'high']), (agent = { model: 'gemini-4-neon', effort: 'low' }));
  void (assert.match(workers.spawn('desk-7', 'Ada', 'bad effort', false, 'agent', undefined, 'overdrive' as AgentEffort) as string, /effort/i), (agent = { model: 'custom:droidproxy:opus-5-5', effort: 'high' }));
  const picked = workers.spawn('desk-1', 'Ada', 'fix it', false, 'agent', 'glm-5.3-flash');
  if (typeof picked === 'string') return assert.fail(picked);
  assert.deepEqual([picked.model, picked.effort], ['glm-5.3-flash', undefined]);
  const shell = workers.spawn('desk-2', 'Ada', undefined, false, 'shell');
  if (typeof shell === 'string') return assert.fail(shell);
  void (assert.deepEqual([shell.model, shell.effort], [undefined, undefined], 'a shell is never given one'), (agent = undefined));
  const plain = workers.spawn('desk-3', 'Ada', 'fix that');
  if (typeof plain === 'string') return assert.fail(plain);
  assert.deepEqual([plain.model, plain.effort], [undefined, undefined]);
});
test('workers reject malformed model ids, unknown efforts, and models or efforts on shells', (t) => {
  const f = fixture();
  t.after(() => f.close());
  const workers = manager(f, []);
  void (t.after(() => workers.shutdown()), assert.match(workers.spawn('desk-1', 'test', 'bad', false, 'agent', 'has a space') as string, /Droid model/i));
  assert.match(workers.spawn('desk-2', 'test', 'bad', false, 'agent', undefined, 'overdrive' as AgentEffort) as string, /effort/i);
  assert.match(workers.spawn('desk-3', 'test', 'bad', false, 'shell', 'glm-5.3-flash') as string, /shell/i);
  assert.match(workers.spawn('desk-4', 'test', 'bad', false, 'shell', undefined, 'high' as AgentEffort) as string, /shell/i);
});
test('a saved worker comes back with a valid model, without an invalid one', (t) => {
  const f = fixture();
  t.after(() => f.close());
  writeFileSync(
    path.join(f.data, 'workers.json'),
    JSON.stringify([
      { id: 'kept', kind: 'agent', deskId: 'desk-1', name: 'Kept', model: 'glm-5.3-flash', sessionId: 'd-1', hookToken: 'kept-token' },
      { id: 'kept-bad', kind: 'agent', deskId: 'desk-2', name: 'Bad', model: 'has a space' },
      { id: 'shell-kept', kind: 'shell', deskId: 'desk-4', name: 'Shell' },
    ]),
  );
  const workers = manager(f, []);
  void (t.after(() => workers.shutdown()),
  assert.deepEqual(
    workers
      .list()
      .map((w) => w.id)
      .sort(),
    ['kept', 'kept-bad', 'shell-kept'],
  ),
  assert.equal(workers.get('kept')?.model, 'glm-5.3-flash'));
  assert.equal(workers.get('kept-bad')?.model, undefined);
});
test('workers at removed seats are not resumed and their saved work is preserved', async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const retired = { id: 'retired', kind: 'agent', deskId: 'meeting-1', name: 'Retired', sessionId: 'saved-session', worktree: { path: '.droid-office/worktrees/old-room', branch: 'office/old-room', base: 'main' } };
  const state = path.join(f.data, 'workers.json');
  writeFileSync(state, JSON.stringify([retired]));
  const workers = manager(f, []);
  void (t.after(() => workers.shutdown()), await workers.start(), assert.deepEqual(workers.list(), []), assert.equal(workers.spawn('meeting-1', 'test'), 'Unknown desk'));
  void (assert.deepEqual(f.read(), [], 'no agent starts at a removed seat'), workers.shutdown(), assert.deepEqual(JSON.parse(readFileSync(state, 'utf8')), [retired]));
});
test('an office-queue command an older office left behind is cleared away, and ordinary workers get no legacy command', async (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const previousLog = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    if (previousLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previousLog;
    f.close();
  }));
  const bin = path.join(f.data, 'bin');
  void (mkdirSync(bin, { recursive: true }), writeFileSync(path.join(bin, 'office-queue'), '#!/bin/sh\n'), writeFileSync(path.join(bin, 'office-queue.cmd'), '@echo off\r\n'));
  const workers = manager(f, []);
  void (t.after(() => workers.shutdown()), assert.equal(existsSync(path.join(bin, 'office-queue')), false), assert.equal(existsSync(path.join(bin, 'office-queue.cmd')), false));
  assert.equal(existsSync(path.join(bin, 'team')), false);
  const info = workers.spawn('desk-1', 'Ada', 'Kick off the release workflow');
  if (typeof info === 'string') return assert.fail(info);
  const hired = { info };
  assert.equal(typeof hired, 'object');
  if (typeof hired === 'string') return;
  assert.ok(NAMES.includes(hired.info.name));
  const [first] = await waitFor(
    () => f.read().filter((r) => r.kind === 'droid' && r.args.includes('--settings') && r.stdin === undefined && r.env.workerId === hired.info.id),
    (l) => l.length === 1,
  );
  assert.equal((first.env.path ?? '').split(path.delimiter).includes(bin), false);
});
test('a Droid worker acts out its latest tool call, and puts its head in its hands when its tests keep failing', async (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const previousExit = process.env.FAKE_AGENT_EXIT_MS;
  const previousLog = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_EXIT_MS = '5000'), (process.env.FAKE_AGENT_LOG = f.log));
  t.after(() => {
    if (previousExit === undefined) delete process.env.FAKE_AGENT_EXIT_MS;
    else process.env.FAKE_AGENT_EXIT_MS = previousExit;
    if (previousLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = previousLog;
    f.close();
  });
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  const worker = workers.spawn('desk-1', 'test', 'make the tests pass');
  if (typeof worker === 'string') return assert.fail(worker);
  const [launch] = await waitFor(
    () => f.read().filter((r) => r.kind === 'droid' && r.args.includes('--settings')),
    (l) => l.length === 1,
  );
  const settings = JSON.parse(readFileSync(launch.args[launch.args.indexOf('--settings') + 1], 'utf8'));
  assert.ok(settings.hooks.PostToolUse, 'tool calls are reported');
  const token = launch.env.hookToken!;
  const hook = (event: string, payload: object) => assert.equal(workers.hookReply(worker.id, token, event, { session_id: 'acting', hook_event_name: event, ...payload }) !== undefined, true);
  const action = () => workers.get(worker.id)?.action;
  const npmTest = { tool_name: 'Bash', tool_input: { command: 'npm test 2>&1 | tail -5' } };
  void (hook('SessionStart', { source: 'startup' }), hook('UserPromptSubmit', { prompt: 'make the tests pass' }), assert.equal(action(), undefined));
  void (hook('PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'src/a.ts' } }), assert.equal(action(), 'read'), hook('PreToolUse', npmTest), assert.equal(action(), 'test'));
  void (hook('PostToolUse', { ...npmTest, tool_response: { stdout: '# tests 5\n# pass 3\n# fail 2', stderr: '' } }), assert.equal(action(), 'test'));
  void (hook('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: 'src/a.ts' } }), assert.equal(action(), 'edit'), hook('PreToolUse', npmTest));
  void (hook('PostToolUse', { ...npmTest, error: 'Exit code 1\n# fail 2', is_interrupt: false }), assert.equal(action(), 'failing'), hook('PreToolUse', npmTest), assert.equal(action(), 'test'));
  void (hook('PostToolUse', { ...npmTest, tool_response: { stdout: '# tests 5\n# pass 5\n# fail 0', stderr: '' } }), hook('PreToolUse', npmTest), hook('PostToolUse', { ...npmTest, error: 'Exit code 1' }));
  void (assert.equal(action(), 'test'), hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'git push' }, error: 'Exit code 1' }), assert.equal(action(), 'test'), hook('Stop', {}));
  void (await settleIdle(workers, worker.id), assert.equal(workers.get(worker.id)?.status, 'done'), assert.equal(action(), undefined));
});
test('a worker is stamped with when it started waiting on someone, afresh each time', async (t) => {
  const f = fixture();
  isolateAgentEnvironment(f, t);
  const oldLog = process.env.FAKE_AGENT_LOG;
  void ((process.env.FAKE_AGENT_LOG = f.log),
  t.after(() => {
    if (oldLog === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = oldLog;
    f.close();
  }));
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  const worker = workers.spawn('desk-1', 'test', 'fix the login');
  assert.notEqual(typeof worker, 'string');
  if (typeof worker === 'string') return;
  const calls = await waitFor(f.read, (x) => x.some((r) => r.kind === 'droid' && r.args.includes('--settings')));
  const token = calls.find((r) => r.kind === 'droid' && r.args.includes('--settings'))!.env.hookToken!;
  const hook = (event: string, extra = {}) => workers.hookReply(worker.id, token, event, { session_id: 'waiting', hook_event_name: event, ...extra }) !== undefined;
  void (hook('SessionStart', { source: 'startup' }), hook('UserPromptSubmit', { prompt: 'fix the login' }), assert.equal(workers.get(worker.id)?.status, 'working'));
  assert.equal(workers.get(worker.id)?.waitingSince, undefined);
  const before = Date.now();
  void (hook('Notification', { notification_type: 'permission_prompt', message: 'Allow git push?' }), assert.equal(workers.get(worker.id)?.status, 'needs_input'));
  const asked = worker.waitingSince!;
  void (assert.ok(asked >= before && asked <= Date.now()), await new Promise((resolve) => setTimeout(resolve, 5)), hook('Stop', {}), await settleIdle(workers, worker.id));
  void (assert.equal(workers.get(worker.id)?.status, 'done'), assert.ok(worker.waitingSince! > asked, 'finishing is a new wait'));
});
test("a prompt answered in the terminal puts the worker back to work, and a cancelled one puts it at rest (droid's own hook order)", async (t) => {
  const { workers, worker, hook, status } = await liveWorker(t, 'answered');
  const execute = { tool_name: 'Execute', tool_input: { command: 'sleep 5 && echo done' } };
  void (hook('SessionStart', { source: 'startup' }), hook('UserPromptSubmit', { prompt: 'run it' }), hook('PreToolUse', execute));
  void (hook('Notification', { notification_type: 'permission_prompt', message: 'Factory CLI needs permission to execute 1 tool(s)' }), assert.equal(status(), 'needs_input'));
  void (hook('PostToolUse', { ...execute, tool_response: 'done' }), assert.equal(status(), 'working'), hook('Stop', {}), await settleIdle(workers, worker.id), assert.equal(status(), 'done'));
  void (hook('UserPromptSubmit', { prompt: 'ask me' }), hook('PreToolUse', { tool_name: 'AskUser', tool_input: { questionnaire: '1. [question] red or blue?' } }), assert.equal(status(), 'needs_input'));
  void (hook('Notification', { notification_type: 'elicitation_dialog', message: 'Factory CLI is asking the user 1 question(s)' }), assert.equal(status(), 'needs_input'));
  void (hook('PostToolUse', { tool_name: 'AskUser', tool_response: '[answer] Red' }), assert.equal(status(), 'working'));
  void (hook('Notification', { notification_type: 'idle_prompt', message: 'Agent stopped by user and is waiting for input' }), assert.equal(status(), 'done'), hook('UserPromptSubmit', { prompt: 'run it again' }));
  void (hook('PreToolUse', execute), hook('Notification', { notification_type: 'permission_prompt' }), hook('Notification', { notification_type: 'idle_prompt' }), assert.equal(status(), 'done'));
  void (hook('SessionStart', { source: 'startup' }), hook('Notification', { notification_type: 'idle_prompt' }), assert.equal(status(), 'idle'));
});
test("a subagent's hooks don't take over its worker's session (droid's own hook order)", async (t) => {
  const { workers, worker, hook, status } = await liveWorker(t, 'lead-session');
  const sub = (event: string, extra: Record<string, unknown> = {}) => hook(event, extra, 'sub-session');
  const task = { tool_name: 'Task', tool_input: { subagent_type: 'worker', description: 'Run echo command' } };
  const execute = { tool_name: 'Execute', tool_input: { command: 'echo from-sub' } };
  void (assert.equal(hook('SessionStart', { source: 'startup' }), true), hook('UserPromptSubmit', { prompt: 'fix the login with a subagent' }), hook('PreToolUse', task), assert.equal(sub('PreToolUse', execute), false));
  void (assert.equal(sub('SessionStart', { source: 'startup', calling_session_id: 'someone-else' }), false), assert.equal(sub('SessionStart', { source: 'startup', calling_session_id: 'lead-session' }), true));
  void (assert.equal(sub('SessionStart', { source: 'resume', calling_session_id: 'lead-session' }), true), assert.equal(sub('UserPromptSubmit', { prompt: '# Task Tool Invocation\n\nSubagent type: worker' }), true));
  void (assert.equal(workers.get(worker.id)?.sessionId, 'lead-session', 'the worker resumes its own session, not the subagent'), assert.equal(status(), 'working'));
  void (assert.doesNotMatch(workers.get(worker.id)?.activity ?? '', /Task Tool Invocation/), assert.equal(sub('PreToolUse', execute), true));
  void (assert.equal(sub('Notification', { notification_type: 'permission_prompt', message: 'Factory CLI needs permission to execute 1 tool(s)' }), true), assert.equal(status(), 'needs_input'));
  void (hook('PostToolUse', { tool_name: 'Read' }), assert.equal(status(), 'needs_input'), sub('PostToolUse', { ...execute, tool_response: 'from-sub' }), assert.equal(status(), 'working'));
  void (assert.equal(sub('Stop', {}), true), assert.equal(sub('Notification', { notification_type: 'idle_prompt' }), true), assert.equal(status(), 'working'));
  void (assert.equal(hook('PostToolUse', { ...task, tool_response: 'session_id: sub-session' }), true), assert.equal(status(), 'working'), assert.equal(hook('Stop', {}), true), await settleIdle(workers, worker.id));
  void (assert.equal(status(), 'done'), hook('UserPromptSubmit', { prompt: 'again' }), sub('SessionStart', { source: 'startup', calling_session_id: 'lead-session' }), sub('PreToolUse', execute));
  void (sub('Notification', { notification_type: 'permission_prompt' }), assert.equal(status(), 'needs_input'), hook('PostToolUse', task), assert.equal(status(), 'working'));
  assert.equal(workers.get(worker.id)?.contextPercent, 4, 'the footer reading survives tool calls and subagent starts');
  void (hook('SessionStart', { source: 'clear' }, 'new-session'), assert.equal(workers.get(worker.id)?.task, undefined, 'clear removes both generated labels and prompt previews'));
  assert.equal(workers.get(worker.id)?.contextPercent, undefined);
  void (assert.ok(workers.get(worker.id)?.taskSince, 'clear excludes old text even if Droid reuses the session file'), hook('UserPromptSubmit', { prompt: CARRY_ON_PROMPT }, 'new-session'));
  void (assert.equal(workers.get(worker.id)?.task, undefined, 'restart recovery notices are not owner task previews'), hook('UserPromptSubmit', { prompt: '/clear' }, 'new-session'));
  void (assert.equal(workers.get(worker.id)?.task, undefined, 'slash commands are not task previews'), hook('UserPromptSubmit', { prompt: 'Check the new task' }, 'new-session'));
  void (assert.equal(workers.get(worker.id)?.task?.summary, 'Check the new task', 'the first prompt after clear restores a local preview'), assert.equal(sub('PreToolUse', execute), false));
  void (hook('SessionStart', { source: 'resume' }, 'earlier-session'), assert.equal(workers.get(worker.id)?.taskSince, undefined, 'switching sessions includes that session’s existing visible conversation'));
  assert.equal(workers.get(worker.id)?.task, undefined, 'a different session cannot keep the previous session’s preview');
});
test('a late rewind SessionStart preserves the task but clear and later switches still reset it', async (t) => {
  const { workers, worker, hook } = await liveWorker(t, 'original-session');
  void (hook('SessionStart', { source: 'startup' }), hook('UserPromptSubmit', { prompt: 'Keep this task over rewind' }));
  const task = workers.get(worker.id)?.task;
  assert.ok(task);
  const internal = Reflect.get(workers, 'workers').get(worker.id);
  void ((internal.rewindFork = { from: 'original-session', until: Date.now() + 30_000 }), hook('SessionStart', { source: 'resume' }, 'rewound-session'), assert.deepEqual(workers.get(worker.id)?.task, task));
  void (assert.equal(internal.rewindFork, undefined), hook('SessionStart', { source: 'clear' }, 'cleared-session'), assert.equal(workers.get(worker.id)?.task, undefined));
  void (hook('UserPromptSubmit', { prompt: 'Another task' }, 'cleared-session'), (internal.rewindFork = { from: 'cleared-session', until: Date.now() - 1 }), hook('SessionStart', { source: 'resume' }, 'another-session'));
  assert.equal(workers.get(worker.id)?.task, undefined);
});
test('session switches cannot resurrect the original hire preview after restart', async (t) => {
  const { workers, worker, hook, f } = await liveWorker(t, 'original-session');
  void (hook('SessionStart', { source: 'startup' }), assert.ok(workers.get(worker.id)?.task), hook('SessionStart', { source: 'resume' }, 'selected-session'), assert.equal(workers.get(worker.id)?.task, undefined));
  const restored = manager(f, []);
  void (t.after(() => restored.shutdown()), assert.equal(restored.get(worker.id)?.prompt, 'fix the login', 'the historic hire prompt is still retained'));
  assert.equal(restored.get(worker.id)?.task, undefined, 'restoring never synthesizes a preview for another session');
});
test('a Stop while asking finishes the turn; one while the dialog is still up waits for it', async (t) => {
  const { workers, worker, hook, status } = await liveWorker(t, 'stop-asking');
  void (hook('SessionStart', { source: 'startup' }), hook('UserPromptSubmit', { prompt: 'deploy it' }), await show(workers, worker.id, ' ⠋ Executing...  (Press ESC to stop)'));
  hook('PreToolUse', { tool_name: 'Execute', tool_input: { command: 'git push', riskLevel: 'high', summary: 'Push the fix' } });
  void (hook('Notification', { notification_type: 'permission_prompt', message: 'Factory CLI needs permission to execute 1 tool(s)' }), assert.equal(status(), 'needs_input'));
  assert.deepEqual(workers.get(worker.id)?.ask, { kind: 'permission', tool: 'Execute', command: 'git push', risk: 'high', summary: 'Push the fix' });
  assert.equal(workers.get(worker.id)?.activity, 'Approve high-risk command: git push');
  const start = Date.now();
  void (t.mock.timers.enable({ apis: ['Date'], now: start }), await show(workers, worker.id, '  ↑↓ navigate   Enter select   Esc cancel   Alt/Option+E to inspect approval details'), hook('Stop', {}));
  void (workers.reconcile(start + STOP_GRACE_MS), assert.equal(status(), 'needs_input', 'the dialog is still up'), await showIdle(workers, worker.id), workers.reconcile(start + 2 * STOP_GRACE_MS));
  void (assert.equal(status(), 'done'), assert.equal(workers.get(worker.id)?.ask, undefined, 'the ask goes with the need for input'));
});
for (const nested of [false, true])
  test(`a fork on ${nested ? 'a plain folder inside a checkout' : 'Home'} shares the folder without git or worktree setup and resumes its own session`, async (t) => {
    const f = carryOnFixture(t);
    if (nested) execFileSync('git', ['init', '-q', '-b', 'main', f.root]);
    const folder = path.join(f.root, nested ? 'notes' : 'home');
    const data = path.join(folder, '.droid-office');
    void (mkdirSync(data, { recursive: true }), writeFileSync(path.join(folder, 'notes.txt'), 'shared notes'));
    const createManager = () => managed(f, folder, data, f.droid, [], { url: 'http://127.0.0.1:1', token: '' }, events([]), undefined, undefined, undefined, true);
    const workers = createManager();
    const source = await hireInState(f, workers, 'desk-1', 'source-home', 'done');
    const fork = t.mock.method(Worktrees.prototype, 'fork', () => assert.fail('plain forks must not call git'));
    const ownership = t.mock.method(Worktrees.prototype, 'ownership', () => assert.fail('plain forks have no branch ownership'));
    const twin = await workers.fork(source.id, 'test', 'Try another approach');
    assert.ok(typeof twin !== 'string', String(twin));
    if (typeof twin === 'string') return;
    void (assert.equal(twin.worktree, undefined), assert.equal(twin.repos, undefined), assert.equal(twin.lead, undefined), assert.equal(twin.sessionId, undefined), assert.equal(twin.forkedFrom?.workerId, source.id));
    assert.equal(twin.deskId, 'desk-3');
    const launch = (await waitFor(() => launchesOf(f).find((r) => r.env.workerId === twin.id), Boolean))!;
    void (assert.deepEqual(launch.args.slice(-2), ['--fork', 'source-home']), assert.ok(!launch.args.includes('--resume')), assert.equal(launch.args[launch.args.indexOf('--cwd') + 1], folder));
    void (assert.equal(launch.env.ceiling?.split(path.delimiter)[0], realpathSync(f.root)), assert.equal(existsSync(path.join(data, 'worktrees')), false));
    const saved = JSON.parse(readFileSync(path.join(data, 'workers.json'), 'utf8')).find((w: WorkerInfo) => w.id === twin.id);
    void (assert.equal(saved.setupPlan, undefined), assert.equal(saved.worktreeOwnership, undefined), assert.equal(saved.pendingFork.sessionId, 'source-home'));
    const system = readFileSync(path.join(data, `system-${twin.id}.md`), 'utf8');
    void (assert.match(system, /share this floor’s folder/), assert.doesNotMatch(system, /private snapshot|floor-branch\.json/), assert.equal(await startedWith(f, workers, launch, 'twin-home'), 'Try another approach'));
    void (assert.equal(source.sessionId, 'source-home'), assert.equal(twin.sessionId, 'twin-home'), assert.equal(readFileSync(path.join(folder, 'notes.txt'), 'utf8'), 'shared notes'), workers.shutdown(true));
    const after = createManager();
    assert.equal(after.resume(twin.id), undefined);
    const resumed = (
      await waitFor(
        () => launchesOf(f).filter((r) => r.env.workerId === twin.id),
        (r) => r.length === 2,
      )
    )[1];
    void (assert.deepEqual(resumed.args.slice(-2), ['--resume', 'twin-home']), assert.equal(resumed.cwd, realpathSync(folder)), assert.equal(fork.mock.callCount(), 0), assert.equal(ownership.mock.callCount(), 0));
  });
test('a fork gets its own session, worktree, source-local setup and seat, then resumes only its own id', async (t) => {
  const f = carryOnFixture(t);
  const git = forkRepository(f);
  const workers = manager(f, []);
  void (t.after(() => workers.shutdown()), (workers.holds = { desk: (id) => id === 'desk-3', names: () => [] }));
  const source = await hireInState(f, workers, 'desk-1', 'source-session', 'done');
  void (writeFileSync(path.join(f.root, 'file.txt'), 'staged'), git('add', 'file.txt'), writeFileSync(path.join(f.root, 'file.txt'), 'unstaged'), writeFileSync(path.join(f.root, '.env'), 'LOCAL=source'));
  const twin = await workers.fork(source.id, 'test', 'Try the alternative');
  assert.ok(typeof twin !== 'string', String(twin));
  if (typeof twin === 'string') return;
  void (assert.equal(twin.deskId, 'desk-2', 'the nearest desk is held'), assert.equal(twin.name, `${source.name} ⑂`), assert.equal(twin.color, source.color));
  void (assert.equal(twin.sessionId, undefined, 'never temporarily claims the source session'), assert.equal(twin.lead, undefined, 'a peer, not a subagent'), assert.equal(twin.worktree?.base, git('rev-parse', 'HEAD')));
  assert.equal(twin.forkedFrom?.workerId, source.id);
  const launch = (await waitFor(() => launchesOf(f).find((r) => r.env.workerId === twin.id), Boolean, setupLaunchTimeout))!;
  void (assert.deepEqual(launch.args.slice(-2), ['--fork', 'source-session']), assert.ok(!launch.args.includes('--resume')));
  const cwd = path.join(f.root, twin.worktree!.path);
  void (assert.equal(launch.args[launch.args.indexOf('--cwd') + 1], cwd, 'Droid must not restore the source session’s working directory'), assert.equal(readFileSync(path.join(cwd, 'file.txt'), 'utf8'), 'unstaged'));
  void (assert.equal(readFileSync(path.join(cwd, '.env'), 'utf8'), 'LOCAL=source'), assert.match(readFileSync(path.join(f.data, `system-${twin.id}.md`), 'utf8'), /independent fork/));
  void (assert.equal(await startedWith(f, workers, launch, 'twin-session'), 'Try the alternative'), assert.equal(source.sessionId, 'source-session'), assert.equal(twin.sessionId, 'twin-session'));
  const saved = JSON.parse(readFileSync(path.join(f.data, 'workers.json'), 'utf8')).find((w: WorkerInfo) => w.id === twin.id);
  void (assert.equal(saved.pendingFork, undefined), workers.shutdown(true), await new Promise((resolve) => setTimeout(resolve, 200)));
  const after = manager(f, []);
  void (t.after(() => after.shutdown()), assert.deepEqual(after.get(twin.id)?.forkedFrom, twin.forkedFrom), assert.equal(after.resume(twin.id), undefined));
  const resumed = (
    await waitFor(
      () => launchesOf(f).filter((r) => r.env.workerId === twin.id),
      (r) => r.length === 2,
    )
  )[1];
  assert.deepEqual(resumed.args.slice(-2), ['--resume', 'twin-session']);
});
test('a fork interrupted before SessionStart retries the fork, never resumes the source', async (t) => {
  const f = carryOnFixture(t);
  forkRepository(f);
  const before = manager(f, []);
  const source = await hireInState(f, before, 'desk-1', 'source-pending', 'done');
  const twin = await before.fork(source.id, 'test', 'alternative after restart');
  assert.ok(typeof twin !== 'string', String(twin));
  if (typeof twin === 'string') return;
  void (await waitFor(() => launchesOf(f).find((r) => r.env.workerId === twin.id), Boolean), before.shutdown(true), await new Promise((resolve) => setTimeout(resolve, 200)));
  const after = manager(f, []);
  void (t.after(() => after.shutdown()), assert.equal(after.resume(twin.id), undefined));
  const launch = (
    await waitFor(
      () => launchesOf(f).filter((r) => r.env.workerId === twin.id),
      (r) => r.length === 2,
    )
  )[1];
  void (assert.deepEqual(launch.args.slice(-2), ['--fork', 'source-pending']), assert.equal(await startedWith(f, after, launch, 'separate-session'), 'alternative after restart'));
});
test('a fork copies every repository in a workspace and leaves team relationships behind', async (t) => {
  const f = carryOnFixture(t);
  forkRepository(f);
  const other = path.join(f.root, 'other');
  forkRepository(f, other);
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  const source = workers.spawn('desk-1', 'test', undefined, true, 'agent', undefined, undefined, [{ floor: 'other', name: 'other', dir: other }]);
  assert.ok(typeof source !== 'string', String(source));
  if (typeof source === 'string') return;
  const launch = (await waitFor(() => launchesOf(f).find((r) => r.env.workerId === source.id), Boolean))!;
  void (await startedWith(f, workers, launch, 'workspace-source'), writeFileSync(path.join(f.root, source.worktree!.path, 'file.txt'), 'primary edits'));
  void (writeFileSync(path.join(f.root, source.repos![0].path, 'file.txt'), 'other edits'), writeFileSync(path.join(f.root, '.env'), 'LOCAL=floor'));
  void (writeFileSync(path.join(f.root, source.worktree!.path, '.env'), 'LOCAL=source'), writeFileSync(path.join(f.root, source.repos![0].path, '.env'), 'LOCAL=other-source'), (source.activeModel = 'custom:current'));
  void ((source.effort = 'high'), (source.activeEffort = undefined));
  const twin = await workers.fork(source.id, 'test');
  assert.ok(typeof twin !== 'string', String(twin));
  if (typeof twin === 'string') return;
  void (assert.equal(readFileSync(path.join(f.root, twin.worktree!.path, 'file.txt'), 'utf8'), 'primary edits'), assert.equal(readFileSync(path.join(f.root, twin.repos![0].path, 'file.txt'), 'utf8'), 'other edits'));
  void (assert.equal(twin.repos![0].floor, 'other'), assert.notEqual(twin.repos![0].path, source.repos![0].path), assert.equal(twin.lead, undefined), assert.equal(twin.team, undefined));
  void (assert.equal(twin.model, 'custom:current'), assert.equal(twin.effort, undefined, 'a /model change without effort must not inherit an old pinned effort'));
  const twinLaunch = (await waitFor(() => launchesOf(f).find((r) => r.env.workerId === twin.id), Boolean, setupLaunchTimeout))!;
  assert.equal(await startedWith(f, workers, twinLaunch, 'workspace-twin'), undefined, 'a blank fork never starts a turn');
  void (assert.equal(readFileSync(path.join(f.root, twin.worktree!.path, '.env'), 'utf8'), 'LOCAL=source'), assert.equal(readFileSync(path.join(f.root, twin.repos![0].path, '.env'), 'utf8'), 'LOCAL=other-source'));
  const another = await workers.fork(source.id, 'test');
  assert.ok(typeof another !== 'string', String(another));
  if (typeof another === 'string') return;
  void (assert.equal(another.name, `${source.name} ⑂ 2`), rmSync(path.join(f.root, source.repos![0].path), { recursive: true, force: true }));
  const beforeBranches = execFileSync('git', ['branch', '--format=%(refname)'], { cwd: f.root, encoding: 'utf8' });
  assert.match(String(await workers.fork(source.id, 'test')), /not a worktree/);
  assert.equal(execFileSync('git', ['branch', '--format=%(refname)'], { cwd: f.root, encoding: 'utf8' }), beforeBranches, 'a failure in the second repository removes the first new branch');
  assert.equal(workers.list().length, 3, 'a failed fork seats nobody');
});
test('a pending fork holds its seat and rolls back if the source switches sessions', async (t) => {
  const f = carryOnFixture(t);
  forkRepository(f);
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  const source = await hireInState(f, workers, 'desk-1', 'original', 'done');
  const pending = workers.fork(source.id, 'test');
  const [desk] = workers.reservedDesks.keys();
  assert.ok(desk && workers.deskOccupied(desk));
  source.sessionId = 'different';
  assert.match(String(await pending), /source worker changed/);
  assert.equal(workers.deskOccupied(desk), false);
  assert.equal(workers.list().length, 1);
  assert.equal(execFileSync('git', ['branch', '--list', 'office/fork-*'], { cwd: f.root, encoding: 'utf8' }), '');
});
test('a complete new turn during a fork invalidates the copy even in the same session', async (t) => {
  const f = carryOnFixture(t);
  forkRepository(f);
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  const source = await hireInState(f, workers, 'desk-1', 'original', 'done');
  const token = launchesOf(f)[0].env.hookToken!;
  const add = Worktrees.prototype.addForHire;
  t.mock.method(Worktrees.prototype, 'addForHire', async function (this: Worktrees, ...args: Parameters<typeof add>) {
    const made = await add.apply(this, args);
    for (const event of ['UserPromptSubmit', 'Stop']) workers.hookReply(source.id, token, event, { hook_event_name: event, session_id: 'original', prompt: 'another task' });
    await settleIdle(workers, source.id);
    assert.equal(source.status, 'done');
    return made;
  });
  assert.match(String(await workers.fork(source.id, 'test')), /source worker changed/);
  assert.equal(workers.list().length, 1);
});
test('a workspace fork rechecks earlier source commits and preserves a colliding workspace brief', async (t) => {
  const f = carryOnFixture(t);
  forkRepository(f);
  const other = path.join(f.root, 'other');
  forkRepository(f, other);
  const workers = manager(f, []);
  t.after(() => workers.shutdown());
  const source = workers.spawn('desk-1', 'test', undefined, true, 'agent', undefined, undefined, [{ floor: 'other', name: 'other', dir: other }]);
  if (typeof source === 'string') throw new Error(source);
  const launch = (await waitFor(() => launchesOf(f).find((r) => r.env.workerId === source.id), Boolean, setupLaunchTimeout))!;
  await startedWith(f, workers, launch, 'workspace-source');
  const add = Worktrees.prototype.addForHire;
  let brief = '';
  t.mock.method(Worktrees.prototype, 'addForHire', async function (this: Worktrees, ...args: Parameters<typeof add>) {
    const result = await add.apply(this, args);
    if (args[2] === 'other' && typeof result !== 'string') {
      if (!brief) execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'intervening commit'], { cwd: path.join(f.root, source.worktree!.path) });
      brief = path.join(f.root, path.dirname(result.path), 'AGENTS.md');
      writeFileSync(brief, 'written by hook');
    }
    return result;
  });
  assert.match(String(await workers.fork(source.id, 'test')), /source commit changed/);
  assert.equal(readFileSync(brief, 'utf8'), 'written by hook');
  assert.match(String(await workers.fork(source.id, 'test')), /EEXIST/);
  assert.equal(readFileSync(brief, 'utf8'), 'written by hook');
  assert.equal(workers.list().length, 1);
});
test('forks refuse busy workers, missing sessions, missing sources, full offices and occupied floors before making worktrees', async (t) => {
  const f = carryOnFixture(t);
  forkRepository(f);
  let limited = false;
  const workers = managed(f, f.root, f.data, f.droid, [], { url: 'http://127.0.0.1:1', token: '' }, events([]), { full: () => (limited ? 'The office is at its limit' : undefined), room: () => (limited ? 0 : 1) });
  t.after(() => workers.shutdown());
  const source = await hireInState(f, workers, 'desk-1', 'guarded-source', 'working');
  void (assert.match(String(await workers.fork(source.id, 'test')), /turn ends/), (source.status = 'needs_input'), assert.match(String(await workers.fork(source.id, 'test')), /turn ends/), (source.status = 'done'));
  void ((source.sessionId = undefined), assert.match(String(await workers.fork(source.id, 'test')), /session to start/), (source.sessionId = 'guarded-source'), (limited = true));
  void (assert.match(String(await workers.fork(source.id, 'test')), /at its limit/), (limited = false), assert.match(String(await workers.fork('missing', 'test')), /No such worker/), (source.deskId = 'retired-desk'));
  void (assert.match(String(await workers.fork(source.id, 'test')), /source desk is no longer/), (source.deskId = 'desk-1'), (workers.holds = { desk: () => true, names: () => [] }));
  void (assert.match(String(await workers.fork(source.id, 'test')), /Every desk/), assert.equal(workers.list().length, 1), assert.equal(existsSync(path.join(f.root, '.droid-office', 'worktrees')), false));
});
test('a restart that takes a mid-turn worker down resumes it with continue; a finished one just wakes up', async (t) => {
  const f = carryOnFixture(t);
  const before = manager(f, []);
  void (await hireInState(f, before, 'desk-1', 'mid-turn', 'working'), await hireInState(f, before, 'desk-2', 'asking', 'needs_input'), await hireInState(f, before, 'desk-3', 'finished', 'done'), before.shutdown(true));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const after = manager(f, []);
  void (t.after(() => after.shutdown()), await after.start());
  const resumed = (
    await waitFor(
      () => launchesOf(f),
      (x) => x.length >= 6,
    )
  ).slice(3);
  const of = (session: string) => resumed.find((r) => r.args.includes(session));
  for (const session of ['mid-turn', 'asking']) void (assert.ok(of(session)?.args.includes('--resume')), assert.equal(await startedWith(f, after, of(session) as Invocation, session), CARRY_ON_PROMPT));
  void (assert.ok(of('finished')?.args.includes('--resume')), assert.equal(await startedWith(f, after, of('finished') as Invocation, 'finished'), undefined));
});
test('an upgrade stops the four kiosk sessions and preserves ordinary workers, subworkers and their worktrees', async (t) => {
  const f = carryOnFixture(t);
  const before = manager(f, []);
  await before.start();
  const removed = [];
  const stations = ['station-issues', 'station-pulls', 'station-actions', 'station-lead'];
  for (const [i, deskId] of stations.entries()) {
    const w = await hireInState(f, before, `desk-${i + 1}`, `legacy-${i}`, 'working');
    void ((w.deskId = deskId), removed.push(w));
  }
  const root = await hireInState(f, before, 'desk-5', 'ordinary-root', 'working');
  const bag = await hireInState(f, before, 'beanbag-1', 'ordinary-bag', 'working');
  const sub = await hireInState(f, before, 'desk-6', 'ordinary-sub', 'working');
  sub.lead = root.id;
  const orphan = await hireInState(f, before, 'desk-7', 'retired-lead-sub', 'working');
  orphan.lead = removed[3].id;
  const history = path.join(f.data, 'worktrees', 'legacy-history');
  mkdirSync(history, { recursive: true });
  const note = path.join(history, 'uncommitted-notes.txt');
  void (writeFileSync(note, 'Keep user work'), (sub.worktree = { path: path.relative(f.root, history), branch: 'office/legacy-history', base: 'main' }), before.shutdown(true));
  const processes = new Map(launchesOf(f).map((r) => [r.env.workerId, r.pid]));
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0), true;
    } catch {
      return false;
    }
  };
  const after = manager(f, []);
  void (t.after(() => after.shutdown()), await after.start(), assert.deepEqual(new Set(after.list().map((w) => w.id)), new Set([root.id, bag.id, sub.id, orphan.id])), assert.equal(after.get(sub.id)?.lead, root.id));
  void (assert.equal(after.get(orphan.id)?.lead, undefined, 'a retired kiosk lead does not remove its ordinary subworker'), await waitFor(() => removed.every((w) => !alive(processes.get(w.id)!)), Boolean));
  for (const w of [root, bag, sub, orphan]) assert.ok(alive(processes.get(w.id)!), w.id);
  void (assert.equal(launchesOf(f).length, 8, 'ordinary PTYs are adopted, not relaunched'), assert.equal(readFileSync(note, 'utf8'), 'Keep user work'));
});
