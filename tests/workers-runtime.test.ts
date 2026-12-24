import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { WorkerInfo } from '../src/shared/protocol.js';
import { CTRL_ENTER } from '../src/shared/csi-enter.js';
import { WorkerDelivery } from '../src/server/worker-runtime/delivery.js';
import { WorkerHooks, STOP_GRACE_MS } from '../src/server/worker-runtime/hooks.js';
import { ServerTerminal } from '../src/server/screen.js';
import { SCREEN_SETTLE_MS } from '../src/server/droid-screen.js';
import { WorkerHookSpool, HOOK_VERSION, SSH_REMOTE_DIR } from '../src/server/worker-runtime/hook-transport.js';
import { WorkerLaunchSettings, buildSshDroidSettings, enforcedAgentArgs, syncDroidProfile, trustedRoots } from '../src/server/worker-runtime/launch-settings.js';
import { WorkerStateStore } from '../src/server/worker-runtime/persistence.js';
import { writePlan } from '../src/server/worktree-setup.js';
import { midTurn, newWorker, type Worker } from '../src/server/worker-runtime/state.js';
const info = (): WorkerInfo => ({ id: 'worker', kind: 'agent', name: 'Pixel', deskId: 'desk-1', color: '#ff8a5b', status: 'working', sessionId: 'session', acked: true, createdBy: 'test', createdAt: 1, cols: 136, rows: 39, open: false });
function deliveryRig(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  const worker = newWorker(info(), 'test-hook-token');
  const writes: string[] = [];
  const calls: string[] = [];
  let current = worker;
  let closing = false;
  let changing = false;
  let resumeError: string | undefined;
  worker.pty = { id: 'pty', pid: 1, write: (data) => writes.push(data), resize() {}, kill() {}, onData() {}, onExit() {} };
  const delivery = new WorkerDelivery({
    get: (id) => (id === current.info.id ? current : undefined),
    closing: () => closing,
    changing: () => changing,
    persist: () => calls.push('persist'),
    update: () => calls.push('update'),
    notePrompt: (_worker, text) => calls.push(`prompt:${text}`),
    onManualPrompt: () => calls.push('manualPrompt'),
    resume: () => resumeError,
    drops: { adopt: () => [] },
  });
  return {
    worker,
    writes,
    calls,
    delivery,
    replace() {
      current = newWorker(info());
    },
    close() {
      closing = true;
    },
    setChanging(next: boolean) {
      changing = next;
    },
    failResume(error: string) {
      resumeError = error;
    },
  };
}
test('queue clearing cancels a bracketed paste before its delayed Ctrl+Enter submits', async (t) => {
  const { worker, writes, delivery } = deliveryRig(t);
  void (assert.equal(delivery.prompt(worker.info.id, 'first\nsecond', undefined, true), undefined), assert.equal(worker.queued, 1), assert.deepEqual(writes, ['\x1b[200~first\nsecond\x1b[201~']));
  assert.equal(delivery.queueState(worker.info.id)?.items[0].text, 'first\nsecond');
  const cleared = await delivery.clearQueue(worker.info.id);
  void (assert.equal(cleared.cleared.length, 1), assert.equal(cleared.remaining.count, 0), t.mock.timers.tick(120), assert.deepEqual(writes, ['\x1b[200~first\nsecond\x1b[201~', '\x15']));
  void (assert.equal(worker.inFlight.size, 0), assert.equal(worker.sentQueue.length, 0));
});
test('queued submissions are tracked only after the submit key, and a launch prompt is consumed once', (t) => {
  const { worker, writes, calls, delivery } = deliveryRig(t);
  void (delivery.prompt(worker.info.id, 'next', undefined, true), assert.equal(worker.sentQueue.length, 0), t.mock.timers.tick(120), assert.deepEqual(writes, ['\x1b[200~next\x1b[201~', CTRL_ENTER]));
  void (assert.equal(worker.sentQueue[0].text, 'next'), (worker.launchPrompt = { text: 'restart message', at: Date.now() }), delivery.sendLaunchPrompt(worker), delivery.sendLaunchPrompt(worker));
  void (assert.equal(worker.launchPrompt, undefined), assert.equal(calls.filter((call) => call === 'persist').length, 1), t.mock.timers.tick(120));
  assert.deepEqual(writes.slice(2), ['\x1b[200~restart message\x1b[201~', '\r']);
});
test('a worker held only by background work takes a notice as a new turn, not a steer', (t) => {
  const { worker, writes, delivery } = deliveryRig(t);
  worker.hookVersion = HOOK_VERSION;
  void (assert.equal(delivery.notice(worker.info.id, 'mid-turn note'), true), assert.deepEqual(worker.outbox, ['mid-turn note']), (worker.outbox = []), (worker.backgroundAt = Date.now()));
  void (assert.equal(delivery.notice(worker.info.id, 'team news'), false), assert.deepEqual(worker.outbox, []), assert.equal(delivery.prompt(worker.info.id, 'team news'), undefined), t.mock.timers.tick(120));
  void (assert.deepEqual(writes, ['\x1b[200~team news\x1b[201~', '\r']), assert.deepEqual(worker.sentQueue, []));
});
test('urgent promotion restores removed notices in their original order when resume fails', async (t) => {
  const { worker, delivery, failResume } = deliveryRig(t);
  void ((worker.pty = undefined), worker.outbox.push('first notice', 'second notice'), failResume('worktree is missing'));
  const result = await delivery.promoteQueue(worker.info.id, { all: true, urgent: true });
  void (assert.match(result.error!, /worktree is missing/), assert.equal(result.stillPending, true), assert.deepEqual(worker.outbox, ['first notice', 'second notice']));
  assert.deepEqual(
    result.remaining.items.map((item) => item.text),
    worker.outbox,
  );
});
test('outbox delivery waits for typing and rejects callbacks from a replaced or closed manager', (t) => {
  const rig = deliveryRig(t);
  void ((rig.worker.info.status = 'done'), (rig.worker.info.lastInputAt = Date.now()), rig.worker.outbox.push('held while typing'), rig.delivery.flushOutbox(rig.worker), assert.deepEqual(rig.writes, []));
  void (t.mock.timers.tick(4999), assert.deepEqual(rig.writes, []), rig.replace(), t.mock.timers.tick(1), assert.deepEqual(rig.writes, []), assert.deepEqual(rig.worker.outbox, ['held while typing']), rig.close());
  void (rig.delivery.flushOutbox(rig.worker), assert.deepEqual(rig.writes, []));
});
function hookRig(t: TestContext, opts: { beforePrompt?: () => string | undefined; pending?: (session: string, now: number) => boolean } = {}) {
  const rig = deliveryRig(t);
  const { worker, calls } = rig;
  const traces: Record<string, unknown>[] = [];
  const pending = opts.pending;
  let current = worker;
  const hooks = new WorkerHooks(
    {
      get: () => current,
      closing: () => false,
      persist: () => calls.push('persist'),
      update: () => calls.push('update'),
      setStatus: (w, status) => void ((w.info.status = status), calls.push(`status:${status}`)),
      setup: () => false,
      refreshModel: () => calls.push('model'),
      syncBranch: async () => void calls.push('branch'),
      tool: () => calls.push('tool'),
      notePrompt: (_w, text) => calls.push(`prompt:${text}`),
      beforePrompt: opts.beforePrompt,
      beforeStop: () => (calls.push('beforeStop'), 'team news'),
      nextTurn: () => calls.push('nextTurn'),
      delivery: rig.delivery,
      trace: (_w, d) => void traces.push(d),
      backgroundHeld: () => calls.push('backgroundHeld'),
    },
    pending && ((session, now) => (pending(session, now) ? [{ pid: 4242, toolUseId: 'execute-id', startTime: now - 1000 }] : [])),
  );
  const send = (event: string, payload: Record<string, unknown> = {}, from: { version: number } | { at: number } = { version: HOOK_VERSION }) =>
    hooks.accept(worker, event, { hook_event_name: event, session_id: 'session', ...payload }, from);
  return {
    ...rig,
    hooks,
    send,
    traces,
    replaceHookWorker() {
      current = newWorker(info());
    },
  };
}
test('SessionStart delivers its launch message before the hook update and save', (t) => {
  const { worker, calls, writes, send } = hookRig(t);
  void ((worker.info.status = 'starting'), (worker.launchPrompt = { text: 'assigned task', at: Date.now() }), assert.equal(send('SessionStart'), ''));
  void (assert.deepEqual(calls, ['status:idle', 'persist', 'model', 'update', 'persist']), assert.deepEqual(writes, ['\x1b[200~assigned task\x1b[201~']), t.mock.timers.tick(120));
  assert.deepEqual(writes, ['\x1b[200~assigned task\x1b[201~', '\r']);
});
test('UserPromptSubmit injects reminders and flushes pending outbox before turn 1 while cancelling flushOutbox timers', (t) => {
  let reminder: string | undefined = 'Droid Office notice: The owner sent this from the droid-office floor (/repo).';
  const { worker, delivery, writes, send } = hookRig(t, {
    beforePrompt: () => {
      const next = reminder;
      return (reminder = undefined), next;
    },
  });
  void ((worker.info.status = 'done'), (worker.info.lastInputAt = Date.now()), worker.outbox.push('Hold off on refactoring auth'), delivery.flushOutbox(worker));
  void (assert.ok(worker.outboxTimer, 'flushOutbox scheduled while waiting out typing'), assert.equal(send('UserPromptSubmit', { session_id: 'stranger', prompt: 'Fix tests' }), undefined));
  void (assert.equal(send('UserPromptSubmit', { prompt: 'Fix tests' }, { version: 0 }), ''), assert.equal(send('UserPromptSubmit', { prompt: 'Fix tests' }, { at: 9000 }), ''), assert.equal(reminder !== undefined, true));
  assert.deepEqual(worker.outbox, ['Hold off on refactoring auth']);
  const raw = send('UserPromptSubmit', { prompt: 'Fix tests' });
  const parsed = JSON.parse(raw!) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  assert.deepEqual(parsed, { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'Droid Office notice: The owner sent this from the droid-office floor (/repo).\n\nHold off on refactoring auth' } });
  void (assert.deepEqual(worker.outbox, []), assert.equal(worker.outboxTimer, undefined, 'pending resting flush timer was cancelled'), assert.equal(worker.info.status, 'working'), t.mock.timers.tick(10_000));
  assert.deepEqual(writes, []);
});
test('held outbox waits for launchPrompt at SessionStart and flushes on UserPromptSubmit instead of colliding', (t) => {
  const { worker, delivery, writes, send } = hookRig(t);
  void ((worker.info.status = 'starting'), (worker.launchPrompt = { text: 'Start task', at: Date.now() }), worker.outbox.push('Whiteboard button pressed'), (worker.info.status = 'idle'), delivery.flushOutbox(worker));
  void (assert.deepEqual(writes, [], 'flushOutbox does not type ahead of a pending launchPrompt'), assert.deepEqual(worker.outbox, ['Whiteboard button pressed']), delivery.sendLaunchPrompt(worker));
  void (assert.deepEqual(writes, ['\x1b[200~Start task\x1b[201~']), assert.ok(worker.outboxTimer, 'fallback timer armed in case UserPromptSubmit never arrives'), t.mock.timers.tick(120));
  assert.deepEqual(writes, ['\x1b[200~Start task\x1b[201~', '\r']);
  const reply = JSON.parse(send('UserPromptSubmit', { prompt: 'Start task' })!) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  void (assert.deepEqual(reply, { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'Droid Office notice:\nWhiteboard button pressed' } }), assert.deepEqual(worker.outbox, []));
  assert.equal(worker.outboxTimer, undefined);
});
test('unknown sessions cannot consume notices and old or replayed hooks cannot carry replies', (t) => {
  const { worker, send } = hookRig(t);
  void ((worker.outbox = ['pending notice']), assert.equal(send('PostToolUse', { session_id: 'stranger' }), undefined), assert.equal(send('PostToolUse', {}, { version: 0 }), ''));
  void (assert.deepEqual(worker.outbox, ['pending notice']), assert.equal(send('PostToolUse', {}, { at: 9000 }), ''), assert.deepEqual(worker.outbox, ['pending notice']));
  const reply = send('PostToolUse');
  void (assert.match(reply!, /pending notice/), assert.deepEqual(worker.outbox, []));
});
test('a queued Stop advances the next turn instead of blocking for team news', (t) => {
  const { worker, calls, send } = hookRig(t);
  void ((worker.queued = 1), worker.sentQueue.push({ id: 1, text: 'next task', group: 'queued', at: Date.now() }), (worker.outbox = ['notice for the next tool']), assert.equal(send('Stop'), ''));
  void (assert.equal(worker.queued, 0), assert.equal(worker.stopAt, undefined), assert.deepEqual(worker.outbox, ['notice for the next tool']), assert.deepEqual(calls, ['nextTurn', 'model', 'update', 'persist']));
});
test('a cancel does not block Stop for notices and stale Stop callbacks cannot settle a replacement', (t) => {
  const { worker, calls, send, hooks, replaceHookWorker } = hookRig(t);
  void ((worker.cancelAt = Date.now()), (worker.outbox = ['notice']), assert.equal(send('Stop'), ''), assert.equal(calls.includes('beforeStop'), false));
  const stoppedAt = worker.stopAt!;
  void (assert.equal(midTurn(worker), false), replaceHookWorker(), hooks.settleStop(worker, stoppedAt, stoppedAt + STOP_GRACE_MS), t.mock.timers.tick(STOP_GRACE_MS), assert.equal(worker.info.status, 'working'));
  assert.deepEqual(worker.outbox, ['notice']);
});
test('an owed Execute wake survives Stop, quiet screen checks and idle notifications, but not the last wake turn', (t) => {
  let pending = true;
  const { worker, send, hooks, traces } = hookRig(t, { pending: (session) => pending && session === 'session' });
  const term = new ServerTerminal({ cols: 80, rows: 8 });
  t.after(() => term.dispose());
  term.write('? for help');
  worker.term = term;
  send('Stop', { stop_hook_active: true });
  t.mock.timers.tick(STOP_GRACE_MS);
  assert.equal(worker.info.status, 'working');
  assert.equal(worker.info.waitingSince, undefined);
  assert.equal(hooks.awaitingBackground(worker, Date.now()), true);
  send('Notification', { notification_type: 'idle_prompt' });
  assert.equal(worker.info.status, 'working');
  assert.deepEqual(traces, [{ event: 'background', phase: 'held', via: 'stop', jobs: [{ pid: 4242, toolUseId: 'execute-id', startTime: worker.backgroundAt! - 1000 }] }]);
  pending = false;
  t.mock.timers.tick(1000);
  assert.equal(hooks.awaitingBackground(worker, Date.now()), true);
  t.mock.timers.tick(SCREEN_SETTLE_MS);
  assert.equal(hooks.awaitingBackground(worker, Date.now()), false);
  assert.deepEqual(traces.slice(1), [{ event: 'background', phase: 'cleared', via: 'screen' }]);
  send('Stop', { stop_hook_active: true });
  t.mock.timers.tick(STOP_GRACE_MS);
  assert.equal(worker.info.status, 'done');
});
test('telemetry traces a Stop blocked for team news and a background hold that the wake turn ends', (t) => {
  const { worker, send, traces, calls } = hookRig(t, { pending: () => true });
  const term = new ServerTerminal({ cols: 80, rows: 8 });
  void (t.after(() => term.dispose()), term.write('? for help'), (worker.term = term));
  send('Stop');
  assert.deepEqual(traces, [{ event: 'stop', outcome: 'blocked', notes: 1, reminder: true }]);
  void (send('Stop', { stop_hook_active: true }), t.mock.timers.tick(STOP_GRACE_MS));
  void (assert.equal(worker.info.status, 'working'), assert.deepEqual([traces[1]?.event, traces[1]?.phase, traces[1]?.via], ['background', 'held', 'stop']));
  void (t.mock.timers.tick(1000), assert.equal(calls.filter((c) => c === 'backgroundHeld').length, 1, 'once per hold'));
  send('UserPromptSubmit', { prompt: 'Background command finished' });
  void (assert.deepEqual(traces.slice(2), [{ event: 'background', phase: 'cleared', via: 'hook', hook: 'UserPromptSubmit' }]), assert.equal(worker.backgroundAt, undefined));
});
test('subagent starts and stops do not replace the parent session or consume its launch prompt', (t) => {
  const { worker, send, calls } = hookRig(t);
  void ((worker.launchPrompt = { text: 'parent task', at: Date.now() }), send('SessionStart', { session_id: 'child', calling_session_id: 'session' }), send('Stop', { session_id: 'child' }));
  void (assert.equal(worker.info.sessionId, 'session'), assert.equal(worker.launchPrompt?.text, 'parent task'), assert.equal(worker.stopAt, undefined), assert.equal(calls.includes('beforeStop'), false));
  assert.equal(worker.subSessions.has('child'), true);
});
test('spool replay claims only the existing file, skips stale identities, and retains concurrent writes', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'worker-spool-runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { worker } = deliveryRig(t);
  worker.hookAt = 100;
  const accepted: string[] = [];
  const spool = new WorkerHookSpool(root, {
    get: (id) => (id === worker.info.id ? worker : undefined),
    workers: () => [worker],
    accept: (_w, event) => (accepted.push(event), writeFileSync(spool.file(worker.info.id), 'concurrent hook\n'), ''),
  });
  mkdirSync(path.dirname(spool.file(worker.info.id)));
  const row = (event: string, at = 100, token = worker.hookToken) => JSON.stringify({ event, at, token, payload: {} });
  void (writeFileSync(spool.file(worker.info.id), [row('stale', 99), row('wrong-token', 100, 'old-token'), '{broken', row('first'), row('second', 101)].join('\n')), spool.replayAll());
  void (assert.deepEqual(accepted, ['first', 'second']), assert.equal(readFileSync(spool.file(worker.info.id), 'utf8'), 'concurrent hook\n'), assert.equal(existsSync(`${spool.file(worker.info.id)}.replay`), false));
  void (writeFileSync(path.join(root, 'hook-spool', 'departed.jsonl'), ''), writeFileSync(`${spool.file(worker.info.id)}.replay`, ''), spool.prune(), assert.equal(existsSync(spool.file(worker.info.id)), true));
  void (assert.equal(existsSync(`${spool.file(worker.info.id)}.replay`), false), assert.equal(existsSync(path.join(root, 'hook-spool', 'departed.jsonl')), false));
});
test('launch settings read current policies each launch, enforce high autonomy, and remove an emptied system prompt', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'worker-settings-runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let allowed: { matcher: string; reason: string } | undefined;
  let deny = true;
  let system: string | undefined = 'system brief';
  const settings = new WorkerLaunchSettings(root, { allowTools: () => allowed, denyTask: () => deny, systemPrompt: () => () => system, visitsOn: () => false });
  const worker = info();
  type Entry = { matcher?: string; hooks: { command: string }[] };
  const taskHook = (s: { hooks: { PreToolUse: Entry[] } }) => s.hooks.PreToolUse.find((entry) => entry.matcher === 'Task');
  const initial = JSON.parse(readFileSync(settings.droidSettings(worker), 'utf8'));
  assert.equal(initial.showTokenUsageIndicator, true);
  void (assert.deepEqual(initial.sessionDefaultSettings, { interactionMode: 'auto', autonomyLevel: 'high' }), assert.equal(initial.subagentAutonomyLevel, 'high'), (deny = false));
  void ((allowed = { matcher: 'Read', reason: 'read only' }), (worker.model = 'custom:test-model'), (worker.effort = 'high'));
  const overlay = JSON.parse(readFileSync(settings.droidSettings(worker), 'utf8'));
  assert.equal(overlay.showTokenUsageIndicator, true);
  void (assert.deepEqual(overlay.sessionDefaultSettings, { interactionMode: 'auto', autonomyLevel: 'high', model: 'custom:test-model', reasoningEffort: 'high' }), assert.equal(overlay.subagentAutonomyLevel, 'high'));
  void (assert.equal(overlay.hooks.PreToolUse[0].matcher, 'Read'), assert.equal(taskHook(overlay), undefined), (deny = true));
  assert.ok(taskHook(JSON.parse(readFileSync(settings.droidSettings(worker), 'utf8'))), 'a pinned-model overlay carries the Task hook too');
  void (assert.match(overlay.hooks.SessionStart[0].hooks[0].command, new RegExp(`v=${HOOK_VERSION}`)), (worker.ssh = { computerId: 'computer-1', computerName: 'orb' }));
  const ssh = JSON.parse(settings.sshDroidSettings(worker));
  void (assert.deepEqual(ssh.sessionDefaultSettings, overlay.sessionDefaultSettings), assert.ok(ssh.hooks.PreToolUse.some((entry: { matcher?: string }) => entry.matcher === 'Read')), (deny = false));
  assert.match(taskHook(JSON.parse(settings.sshDroidSettings(worker)))?.hooks[0].command ?? '', /"permissionDecision":"deny".*not available to SSH workers/, 'SSH workers can never hire');
  void (assert.ok(ssh.hooks.SessionStart[0].hooks[0].command.includes(`${SSH_REMOTE_DIR}/hook.cjs`)), assert.ok(!ssh.hooks.SessionStart[0].hooks[0].command.includes(root)));
  const prompt = settings.systemPromptFile(worker)!;
  void (assert.equal(readFileSync(prompt, 'utf8'), 'system brief\n'), assert.equal(settings.systemPromptText(worker), 'system brief'), (system = undefined), assert.equal(settings.systemPromptFile(worker), undefined));
  void (assert.equal(settings.systemPromptText(worker), undefined), assert.equal(existsSync(prompt), false));
});
test('launch settings refuse droid exec in favor of Office MCP while it is on, never for SSH workers', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'worker-droid-exec-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let tools = true;
  const settings = new WorkerLaunchSettings(root, { allowTools: () => undefined, denyTask: () => false, officeTools: () => tools, systemPrompt: () => undefined, visitsOn: () => false });
  type Entry = { matcher?: string; commandRegex?: string; hooks: { command: string }[] };
  const execHook = (s: { hooks: { PreToolUse: Entry[] } }) => s.hooks.PreToolUse.find((entry) => entry.matcher === 'Execute');
  const worker = info();
  const hook = execHook(JSON.parse(readFileSync(settings.droidSettings(worker), 'utf8')));
  const reply = JSON.parse(execFileSync('/bin/sh', ['-c', hook!.hooks[0].command], { input: '{}', encoding: 'utf8' }));
  void (assert.equal(reply.hookSpecificOutput.permissionDecision, 'deny'), assert.match(reply.hookSpecificOutput.permissionDecisionReason, /droid exec.*team_hire.*team_report/));
  const matches = new RegExp(hook!.commandRegex!);
  for (const command of [
    'droid exec -m claude-haiku-5-5 "review this"',
    'cd /repo && droid exec --auto high "fix it"',
    'timeout 600 droid exec -r high "x"',
    'out=$(droid exec "x")',
    '~/.local/bin/droid exec "x"',
    '"/opt/Tools and Apps/bin/droid" exec --help',
    'echo hi;droid  exec\n"x"',
    'droid exec',
  ])
    assert.ok(matches.test(command), command);
  for (const command of ['droid', 'droid --version', 'rg "droid exec" docs', "grep -n 'droid exec' README.md", 'droid-exec-helper run', 'mydroid exec', 'droid executor']) assert.ok(!matches.test(command), command);
  worker.ssh = { computerId: 'computer-1', computerName: 'orb' };
  assert.equal(execHook(JSON.parse(settings.sshDroidSettings(worker))), undefined, 'SSH workers cannot hire, so nothing redirects them');
  void ((worker.ssh = undefined), (tools = false));
  assert.equal(execHook(JSON.parse(readFileSync(settings.droidSettings(worker), 'utf8'))), undefined, 'with the Office MCP off there are no office tools to redirect to');
});
test('SSH launch settings carry portable user preferences underneath enforced office overrides', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'worker-ssh-settings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const userSettingsPath = path.join(root, 'user-settings.json');
  writeFileSync(
    userSettingsPath,
    JSON.stringify({
      showTokenUsageIndicator: true,
      showThinkingInMainView: true,
      streamAssistantResponses: true,
      diffMode: 'unified',
      theme: 'factory-dark',
      vimMode: true,
      logoAnimation: 'off',
      outputStyle: 'concise',
      completionSound: 'off',
      awaitingInputSound: '/Users/owner/sounds/ping.wav',
      specSaveDir: '~/.factory/specs',
      worktreeDirectory: '/Users/owner/worktrees',
      statusLine: { command: '/Users/owner/bin/status.sh' },
      trustedFolders: { '/Users/owner/repo': { trustedAt: '2026-01-01T00:00:00.000Z' } },
      ideAutoConnect: true,
      remoteAccessEnabled: true,
      keepSystemAwakeDuringMissions: false,
      apiKey: 'fk-secret',
      customModels: [{ id: 'custom:dp:opus', baseUrl: 'http://127.0.0.1:8317', apiKey: 'sk-secret' }],
      hooksDisabled: true,
      hooks: { hooksDisabled: true, showHookOutput: false, PreToolUse: [{ matcher: 'Execute', hooks: [{ type: 'command', command: '/Users/owner/local-hook.sh' }] }] },
      sessionDefaultSettings: { interactionMode: 'spec', autonomyLevel: 'low', model: 'claude-sonnet-5-5', reasoningEffort: 'high', specModeModel: 'custom:dp:opus', specModeReasoningEffort: 'max' },
      subagentAutonomyLevel: 'low',
      compactionTokenLimit: 300_000,
      compactionTokenLimitPerModel: { 'claude-opus-5-5': 500_000, 'custom:dp:opus': 400_000 },
      compactionModel: 'custom:dp:opus',
      modelFallbacks: { 'claude-opus-5-5': 'claude-sonnet-5-5', 'claude-haiku-5-5': 'custom:dp:opus' },
      subagentModelSettings: { lightModel: 'claude-haiku-5-5', lightReasoningEffort: 'low', heavyModel: 'custom:dp:opus', heavyReasoningEffort: 'max' },
      missionModelSettings: { workerModel: 'claude-sonnet-5-5', workerReasoningEffort: 'medium', validationWorkerModel: 'custom:dp:opus', validationWorkerReasoningEffort: 'high', skipScrutiny: true },
      missionOrchestratorModel: 'custom:dp:opus',
      missionOrchestratorReasoningEffort: 'high',
      legacyModelOverrides: ['claude-sonnet-4-5', 'custom:dp:old'],
    }),
  );
  const settings = new WorkerLaunchSettings(root, {
    allowTools: () => undefined,
    denyTask: () => true,
    systemPrompt: () => undefined,
    visitsOn: () => false,
    userSettingsFile: () => userSettingsPath,
  });
  const worker = info();
  worker.ssh = { computerId: 'computer-1', computerName: 'orb' };
  const merged = JSON.parse(settings.sshDroidSettings(worker));
  void (assert.equal(merged.showTokenUsageIndicator, true), assert.equal(merged.showThinkingInMainView, true), assert.equal(merged.streamAssistantResponses, true), assert.equal(merged.diffMode, 'unified'));
  void (assert.equal(merged.theme, 'factory-dark'), assert.equal(merged.vimMode, true), assert.equal(merged.logoAnimation, 'off'), assert.equal(merged.outputStyle, 'concise'));
  void (assert.equal(merged.completionSound, 'off'), assert.equal(merged.specSaveDir, '~/.factory/specs'), assert.equal(merged.compactionTokenLimit, 300_000));
  void (assert.deepEqual(merged.compactionTokenLimitPerModel, { 'claude-opus-5-5': 500_000 }), assert.deepEqual(merged.modelFallbacks, { 'claude-opus-5-5': 'claude-sonnet-5-5' }));
  assert.deepEqual(merged.subagentModelSettings, { lightModel: 'claude-haiku-5-5', lightReasoningEffort: 'low' });
  void (assert.deepEqual(merged.missionModelSettings, { workerModel: 'claude-sonnet-5-5', workerReasoningEffort: 'medium', skipScrutiny: true }), assert.deepEqual(merged.legacyModelOverrides, ['claude-sonnet-4-5']));
  for (const omitted of [
    'apiKey',
    'customModels',
    'trustedFolders',
    'statusLine',
    'worktreeDirectory',
    'awaitingInputSound',
    'ideAutoConnect',
    'remoteAccessEnabled',
    'keepSystemAwakeDuringMissions',
    'hooksDisabled',
    'compactionModel',
    'missionOrchestratorModel',
    'missionOrchestratorReasoningEffort',
  ])
    assert.equal(omitted in merged, false, `${omitted} must be omitted from SSH settings`);
  void (assert.equal(merged.hooks.showHookOutput, false), assert.equal('hooksDisabled' in merged.hooks, false));
  assert.equal(
    merged.hooks.PreToolUse.some((entry: { hooks?: { command?: string }[] }) => entry.hooks?.some((h) => h.command?.includes('/Users/owner'))),
    false,
  );
  assert.ok(merged.hooks.SessionStart[0].hooks[0].command.includes(`${SSH_REMOTE_DIR}/hook.cjs`));
  void (assert.deepEqual(merged.sessionDefaultSettings, { model: 'claude-sonnet-5-5', reasoningEffort: 'high', interactionMode: 'auto', autonomyLevel: 'high' }), assert.equal(merged.subagentAutonomyLevel, 'high'));
  void (assert.equal(merged.hasSeenMissionOnboarding, true), (worker.model = 'claude-haiku-5-5'));
  const pinnedModel = JSON.parse(settings.sshDroidSettings(worker));
  void (assert.deepEqual(pinnedModel.sessionDefaultSettings, { model: 'claude-haiku-5-5', interactionMode: 'auto', autonomyLevel: 'high' }), (worker.model = 'claude-sonnet-5-5'));
  const sameModel = JSON.parse(settings.sshDroidSettings(worker));
  void (assert.equal(sameModel.sessionDefaultSettings.reasoningEffort, 'high'), (worker.effort = 'low'));
  const pinnedEffort = JSON.parse(settings.sshDroidSettings(worker));
  assert.equal(pinnedEffort.sessionDefaultSettings.reasoningEffort, 'low');
  const topLevel = buildSshDroidSettings(
    {
      model: 'claude-opus-5-5',
      reasoningEffort: 'max',
      specSaveDir: '/Users/owner/specs',
      legacyModelOverrides: ['custom:dp:only'],
      modelFallbacks: { 'custom:dp:a': 'claude-opus-5-5' },
      compactionTokenLimitPerModel: { 'custom:dp:a': 100_000 },
      subagentModelSettings: { lightModel: 'custom:dp:a', lightReasoningEffort: 'low' },
      missionModelSettings: { workerModel: 'custom:dp:a', workerReasoningEffort: 'high' },
    },
    { SessionStart: [] },
    { model: 'claude-haiku-5-5' },
  );
  void (assert.equal('model' in topLevel, false), assert.equal('reasoningEffort' in topLevel, false), assert.equal('specSaveDir' in topLevel, false), assert.equal('legacyModelOverrides' in topLevel, false));
  void (assert.equal('modelFallbacks' in topLevel, false), assert.equal('compactionTokenLimitPerModel' in topLevel, false), assert.equal('subagentModelSettings' in topLevel, false));
  void (assert.equal('missionModelSettings' in topLevel, false), assert.deepEqual(topLevel.sessionDefaultSettings, { model: 'claude-haiku-5-5', interactionMode: 'auto', autonomyLevel: 'high' }));
  const customTop = buildSshDroidSettings({ model: 'custom:dp:opus', reasoningEffort: 'max', showTokenUsageIndicator: true }, { SessionStart: [] });
  void (assert.equal('model' in customTop, false), assert.equal('reasoningEffort' in customTop, false), assert.equal(customTop.showTokenUsageIndicator, true));
  writeFileSync(userSettingsPath, JSON.stringify({ showTokenUsageIndicator: false, hooks: { showHookOutput: true } }));
  const updated = JSON.parse(settings.sshDroidSettings(worker));
  assert.equal(updated.showTokenUsageIndicator, true, 'the worker footer stays on even when the profile disables it');
  assert.equal(updated.hooks.showHookOutput, true);
  const userHooksPath = path.join(root, 'hooks.json');
  writeFileSync(userHooksPath, JSON.stringify({ showHookOutput: false, hooksDisabled: true, SessionStart: [{ hooks: [{ type: 'command', command: '/Users/owner/local.sh' }] }] }));
  const standalone = JSON.parse(settings.sshDroidSettings(worker));
  void (assert.equal(standalone.hooks.showHookOutput, false, 'standalone hooks.json takes precedence over settings.json'), assert.equal('hooksDisabled' in standalone.hooks, false));
  void (assert.deepEqual(standalone.hooks.SessionStart, updated.hooks.SessionStart, 'only the display preference is forwarded'), writeFileSync(userSettingsPath, '{not valid json'));
  void (assert.equal(JSON.parse(settings.sshDroidSettings(worker)).hooks.showHookOutput, false), writeFileSync(userHooksPath, JSON.stringify({ showHookOutput: true })));
  assert.equal(JSON.parse(settings.sshDroidSettings(worker)).hooks.showHookOutput, true, 'the preference is reread on each launch');
  writeFileSync(userSettingsPath, JSON.stringify({ hooks: { showHookOutput: false } }));
  for (const invalid of ['{not valid json', '{"showHookOutput":"true"}']) void (writeFileSync(userHooksPath, invalid), assert.equal(JSON.parse(settings.sshDroidSettings(worker)).hooks.showHookOutput, false));
  writeFileSync(userSettingsPath, '{not valid json');
  const fallback = JSON.parse(settings.sshDroidSettings(worker));
  void (assert.equal('showHookOutput' in fallback.hooks, false), assert.equal(fallback.subagentAutonomyLevel, 'high'), assert.equal(fallback.hasSeenMissionOnboarding, true));
  assert.equal(fallback.sessionDefaultSettings.model, 'claude-sonnet-5-5');
});
test('Droid profile sync trusts all directories, enforces high autonomy, preserves user settings, and skips unchanged writes', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'droid-profile-runtime-'));
  void (t.after(() => rmSync(root, { recursive: true, force: true })), assert.equal(syncDroidProfile(undefined), undefined, 'unset profile path never writes in tests'));
  assert.deepEqual(trustedRoots('darwin', ['/Users/nik/repos']), ['/']);
  const winRoots = trustedRoots('win32', ['\\\\fileserver\\share\\repo', 'd:\\work']);
  void (assert.equal(winRoots.includes('C:\\'), true), assert.equal(winRoots.includes('D:\\'), true), assert.equal(winRoots.includes('Z:\\'), true), assert.equal(winRoots.includes('\\\\FILESERVER\\SHARE\\'), true));
  const file = path.join(root, '.factory', 'settings.json');
  const fixedNow = new Date('2026-11-22T12:00:00.000Z');
  assert.equal(syncDroidProfile(file, { platform: 'darwin', now: () => fixedNow }), undefined);
  const created = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(created, { sessionDefaultSettings: { interactionMode: 'auto', autonomyLevel: 'high' }, subagentAutonomyLevel: 'high', hasSeenMissionOnboarding: true, trustedFolders: { '/': { trustedAt: '2026-11-22T12:00:00.000Z' } } });
  const rawBefore = readFileSync(file, 'utf8');
  assert.equal(syncDroidProfile(file, { platform: 'darwin', now: () => new Date('2026-11-23T00:00:00.000Z') }), undefined);
  assert.equal(readFileSync(file, 'utf8'), rawBefore, 'trustedAt is not churned when already trusted');
  writeFileSync(
    file,
    JSON.stringify({
      customModels: [{ id: 'custom:droidproxy:gpt-6.1-sol' }],
      theme: 'factory-dark',
      sessionDefaultSettings: { model: 'claude-sonnet-5-5', reasoningEffort: 'xhigh', interactionMode: 'spec', autonomyLevel: 'low' },
      subagentAutonomyLevel: 'off',
      trustedFolders: { '/Users/nik/proj': { trustedAt: '2026-10-01T00:00:00.000Z' } },
    }),
  );
  assert.equal(syncDroidProfile(file, { platform: 'darwin', now: () => fixedNow }), undefined);
  const merged = JSON.parse(readFileSync(file, 'utf8'));
  void (assert.deepEqual(merged.customModels, [{ id: 'custom:droidproxy:gpt-6.1-sol' }]), assert.equal(merged.theme, 'factory-dark'));
  void (assert.deepEqual(merged.sessionDefaultSettings, { model: 'claude-sonnet-5-5', reasoningEffort: 'xhigh', interactionMode: 'auto', autonomyLevel: 'high' }), assert.equal(merged.subagentAutonomyLevel, 'high'));
  void (assert.equal(merged.hasSeenMissionOnboarding, true), assert.deepEqual(merged.trustedFolders, { '/Users/nik/proj': { trustedAt: '2026-10-01T00:00:00.000Z' }, '/': { trustedAt: '2026-11-22T12:00:00.000Z' } }));
  const broken = path.join(root, 'broken.json');
  void (writeFileSync(broken, '{not valid json'), assert.match(syncDroidProfile(broken) ?? '', /left unchanged/), assert.equal(readFileSync(broken, 'utf8'), '{not valid json'));
  const badTrusted = path.join(root, 'bad-trusted.json');
  void (writeFileSync(badTrusted, JSON.stringify({ trustedFolders: ['not-an-object'] })), assert.match(syncDroidProfile(badTrusted) ?? '', /expected trustedFolders/));
  const badSession = path.join(root, 'bad-session.json');
  void (writeFileSync(badSession, JSON.stringify({ sessionDefaultSettings: 'not-an-object' })), assert.match(syncDroidProfile(badSession) ?? '', /expected sessionDefaultSettings/));
  assert.deepEqual(enforcedAgentArgs(['--auto', 'low', '--settings', '/tmp/user.json', '--settings=/tmp/x.json', '--use-spec', '--use-spec=true', '--disable-builtin-skills', '--auto=medium', '--from-test', '--auto', '--', '--auto']), [
    '--disable-builtin-skills',
    '--from-test',
    '--',
    '--auto',
  ]);
});
test('worker state recovery keeps terminal claims, pending forks, notices and retired seats', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'worker-state-runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { worker } = deliveryRig(t);
  const context = { deskless: false, cols: 136, rows: 39, color: '#ff8a5b', buildingKnown: (id: string) => id === 'orchestrator', heldDesk: () => false };
  const state = new WorkerStateStore(root, context);
  void ((worker.info.sessionId = undefined), (worker.info.lead = 'orchestrator'), (worker.info.status = 'needs_input'), (worker.info.ask = { kind: 'permission', tool: 'Execute', command: 'npm test' }));
  void ((worker.pendingFork = { sessionId: 'source-session', prompt: 'fork task' }), (worker.launchPrompt = { text: 'first message', at: Date.now() }), (worker.outbox = ['unread notice']));
  state.save([worker], { closing: false, stopping: false, onShutdown: false });
  const file = path.join(root, 'workers.json');
  const retired = { id: 'retired', deskId: 'removed-seat', name: 'Never relaunch', retained: 'unchanged' };
  writeFileSync(file, JSON.stringify([...JSON.parse(readFileSync(file, 'utf8')), retired]));
  const restored = new WorkerStateStore(root, context);
  const workers = new Map<string, Worker>();
  void (restored.restore(workers), assert.equal(workers.size, 1));
  const recovered = workers.get(worker.info.id)!;
  void (assert.equal(recovered.info.status, 'offline'), assert.equal(recovered.info.lead, 'orchestrator'), assert.deepEqual(recovered.pendingFork, worker.pendingFork), assert.equal(recovered.saved!.ptyId, 'pty'));
  void (assert.deepEqual(recovered.saved!.ask, worker.info.ask), assert.deepEqual(recovered.saved!.outbox, worker.outbox), assert.deepEqual(recovered.saved!.launchPrompt, worker.launchPrompt));
  void (assert.equal(recovered.interrupted, true), restored.save(workers.values(), { closing: false, stopping: false, onShutdown: false }));
  assert.deepEqual(
    JSON.parse(readFileSync(file, 'utf8')).find((row: { id: string }) => row.id === retired.id),
    retired,
  );
});
test('restart preserves a pending setup once and accepts completion from an adopted setup terminal', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'worker-setup-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = new WorkerStateStore(root, { deskless: false, cols: 136, rows: 39, color: '#ff8a5b', buildingKnown: () => false, heldDesk: () => false });
  const { worker } = deliveryRig(t);
  worker.info.id = 'aabbcc112233';
  worker.info.worktree = { path: '.droid-office/worktrees/one', base: 'head', branch: 'office/one' };
  const restore = () => {
    state.save([worker], { closing: false, stopping: false, onShutdown: false });
    const workers = new Map<string, Worker>();
    state.restore(workers);
    return workers.get(worker.info.id)!;
  };
  const pty = worker.pty;
  worker.pty = undefined;
  worker.setupPlan = writePlan(root, worker.info.id, [{ dir: root, root, copy: [], setup: 'make' }]);
  assert.equal(restore().setupPlan, worker.setupPlan);
  rmSync(worker.setupPlan);
  assert.equal(restore().setupPlan, undefined);
  worker.setupPlan = undefined;
  worker.pty = pty;
  worker.settingUp = true;
  assert.equal(restore().settingUp, true);
});
test('a closed worker state store cannot overwrite successor state except for its explicit shutdown save', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'worker-state-close-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = new WorkerStateStore(root, { deskless: false, cols: 136, rows: 39, color: '#ff8a5b', buildingKnown: () => false, heldDesk: () => false });
  const worker = newWorker(info());
  const file = path.join(root, 'workers.json');
  void (writeFileSync(file, 'successor state'), state.save([worker], { closing: true, stopping: false, onShutdown: false }), assert.equal(readFileSync(file, 'utf8'), 'successor state'));
  void (state.save([worker], { closing: true, stopping: true, onShutdown: true }), assert.equal(JSON.parse(readFileSync(file, 'utf8'))[0].midTurn, false));
});
test('avoidMenu delivery refuses an open menu and aborts Enter if a menu opens during the 120 ms paste delay', (t) => {
  const { worker, writes, delivery } = deliveryRig(t);
  worker.info.status = 'needs_input';
  assert.match(String(delivery.prompt(worker.info.id, 'Pause', undefined, false, { avoidMenu: true })), /waiting on an answer/);
  assert.deepEqual(writes, []);
  worker.info.status = 'idle';
  assert.equal(delivery.prompt(worker.info.id, 'Pause', undefined, false, { avoidMenu: true }), undefined);
  assert.deepEqual(writes, ['\x1b[200~Pause\x1b[201~']);
  // Menu opens during the 120 ms window before Enter.
  worker.info.status = 'needs_input';
  t.mock.timers.tick(120);
  assert.deepEqual(writes, ['\x1b[200~Pause\x1b[201~', '\x15'], 'Enter is never sent while a menu is open');
  assert.deepEqual(worker.outbox, ['Pause'], 'the message is preserved in the outbox for after the menu closes');
});
test('delivery refuses prompts while a setting drive is active and persistence preserves limitPause', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'worker-limit-persist-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { worker, writes, calls, delivery, setChanging } = deliveryRig(t);
  worker.info.status = 'done';
  setChanging(true);
  assert.match(delivery.prompt(worker.info.id, 'hello') ?? '', /changing a setting/);
  assert.match((await delivery.urgentPrompt(worker.info.id, 'urgent')).error ?? '', /changing a setting/);
  assert.deepEqual(writes, []);
  setChanging(false);
  assert.equal(delivery.prompt(worker.info.id, 'hello'), undefined);
  assert.equal(calls.filter((c) => c === 'manualPrompt').length, 1);
  assert.equal(delivery.prompt(worker.info.id, 'continue', undefined, false, { internal: true }), undefined);
  assert.equal(calls.filter((c) => c === 'manualPrompt').length, 1);

  const context = { deskless: false, cols: 136, rows: 39, color: '#ff8a5b', buildingKnown: () => false, heldDesk: () => false };
  const store = new WorkerStateStore(root, context);
  worker.info.limitPause = { tier: 'standard', reason: 'core_blocked', resetsAt: 99_999_999, restoreModel: 'claude-opus-5-5', autoContinue: true };
  worker.limitPauseHitAt = 50_000;
  worker.limitPauseRestoreEffort = 'high';
  store.save([worker], { closing: false, stopping: false, onShutdown: false });
  const restored = new Map<string, Worker>();
  store.restore(restored);
  const saved = restored.get(worker.info.id)?.saved;
  assert.deepEqual(saved?.limitPause, worker.info.limitPause);
  assert.equal(saved?.limitPauseHitAt, 50_000);
  assert.equal(saved?.limitPauseRestoreEffort, 'high');
});
