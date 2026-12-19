import { writeFakeNode } from './helpers/fake-node.js';
import './helpers/neutral-shell.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Orchestrator, type OrchestratorFloor } from '../src/server/orchestrator.js';
import type { PromptSource } from '../src/server/prompts.js';
import { Team } from '../src/server/team.js';
import { HOOK_VERSION, WorkerManager } from '../src/server/workers.js';
import { ORCHESTRATOR_ID, type OrchestratorBlock } from '../src/shared/mission-control.js';
import { SUBAGENT_DEFAULTS, type WorkerInfo } from '../src/shared/protocol.js';
type Launch = { args: string[]; token: string; stdin?: string };
const fakeDroid = `#!/usr/bin/env node
const fs = require('node:fs');
const record = (extra = {}) => fs.appendFileSync(process.env.FAKE_AGENT_LOG, JSON.stringify({ args: process.argv.slice(2), token: process.env.DROID_OFFICE_HOOK_TOKEN, ...extra }) + '\\n');
record();
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => record({ stdin: chunk }));
process.stdin.resume();
`;
async function until<T>(read: () => T | undefined | false, what: string): Promise<T> {
  const end = Date.now() + 8000;
  for (;;) {
    const value = read();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
function rig(t: { after(fn: () => void): void }, dir = mkdtempSync(path.join(tmpdir(), 'orchestrator-')), floors: () => OrchestratorFloor[] = () => [], prompts?: PromptSource) {
  const droid = path.join(dir, 'droid');
  const log = path.join(dir, 'launches.jsonl');
  if (!existsSync(droid)) void (writeFakeNode(droid, fakeDroid, 0o700), writeFileSync(log, ''));
  const before = process.env.FAKE_AGENT_LOG;
  process.env.FAKE_AGENT_LOG = log;
  let blocked: OrchestratorBlock | undefined;
  const orchestrator = new Orchestrator({ dataDir: dir, agentCmd: droid, agentArgs: [], hook: { url: 'http://127.0.0.1:1', token: '' }, floors, prompts, unready: () => blocked, changed() {}, data() {}, screen() {}, toast() {} });
  t.after(() => {
    orchestrator.shutdown();
    if (before === undefined) delete process.env.FAKE_AGENT_LOG;
    else process.env.FAKE_AGENT_LOG = before;
    rmSync(dir, { recursive: true, force: true });
  });
  const records = (): Launch[] =>
    readFileSync(log, 'utf8')
      .split('\n')
      // A poll can land mid-append; a finished record ends with a newline.
      .slice(0, -1)
      .map((line) => JSON.parse(line) as Launch);
  const launches = () => records().filter((r) => r.stdin === undefined);
  const launched = (count: number) => until(() => launches().length >= count && launches()[count - 1], `launch ${count}`);
  const typed = (launch: Launch) =>
    [
      ...records()
        .filter((r) => r.stdin !== undefined && r.token === launch.token)
        .map((r) => r.stdin)
        .join('')
        .matchAll(/\x1b\[200~([\s\S]*?)\x1b\[201~/g),
    ].map((m) => m[1]);
  const hook = (launch: Launch, event: string, extra: Record<string, unknown> = {}) => {
    const reply = orchestrator.workers.hookReply(ORCHESTRATOR_ID, launch.token, event, { session_id: 'session-1', hook_event_name: event, ...extra }, HOOK_VERSION);
    return assert.notEqual(reply, undefined, event), reply;
  };
  return { dir, orchestrator, launches, launched, typed, hook, block: (why: string | undefined, pane?: OrchestratorBlock['pane']) => void (blocked = why === undefined ? undefined : { why, ...(pane ? { pane } : {}) }) };
}
test('the Orchestrator starts on its first prompt, takes the next one in the same session, and stops no turn that isn’t running', async (t) => {
  const r = rig(t);
  void (r.block('Sign in first', 'connections'), assert.equal(r.orchestrator.prompt('Plan the release'), 'Sign in first'), assert.equal(r.orchestrator.identity()?.activity, 'Sign in first'));
  void (assert.deepEqual([r.orchestrator.state().blocked, r.orchestrator.state().blockedPane], ['Sign in first', 'connections'], 'it says why, and where to fix it'), r.block(undefined));
  void (assert.deepEqual([r.orchestrator.state().blocked, r.orchestrator.state().blockedPane], [undefined, undefined]), assert.equal(r.orchestrator.identity()?.activity, 'Ready for its first prompt'));
  void (assert.equal(r.orchestrator.state().agent, undefined), assert.equal(r.orchestrator.interrupt(), false, 'no session, so no turn to stop'));
  void (assert.deepEqual(r.launches(), [], 'being asked who it is starts nothing'), assert.equal(r.orchestrator.prompt('Plan the release'), undefined));
  assert.equal(r.orchestrator.prompt('And list the risks'), undefined, 'a prompt sent before Droid is ready');
  const first = await r.launched(1);
  void (assert.deepEqual(r.orchestrator.authenticate(ORCHESTRATOR_ID, first.token)?.id, ORCHESTRATOR_ID), assert.equal(r.orchestrator.authenticate(ORCHESTRATOR_ID, 'another-worker-token'), undefined));
  void (r.hook(first, 'SessionStart', { source: 'startup' }), await until(() => r.typed(first).length === 2, 'both prompts'), assert.deepEqual([...r.typed(first)].sort(), ['And list the risks', 'Plan the release']));
  void (assert.equal(r.launches().length, 1, 'one session, however fast the prompts came'), assert.equal(r.orchestrator.interrupt(), false, 'at rest, so nothing to stop'));
});
test('the state names the model and effort its next session starts on: its own pick, else the office default worker’s', async (t) => {
  const bare = rig(t);
  void (assert.deepEqual(bare.orchestrator.state().choice, {}, 'no pick and no office default names nothing: Droid’s own default'), bare.orchestrator.set({ on: true, model: 'glm-5.3', effort: 'high' }));
  assert.deepEqual(bare.orchestrator.state().choice, { model: 'glm-5.3', effort: 'high' }, 'its own pick');
  const prompts: PromptSource = { text: () => '', agent: () => ({ model: 'gpt-6-luna', effort: 'low' }) };
  const office = rig(t, undefined, undefined, prompts);
  void (assert.deepEqual(office.orchestrator.state().choice, { model: 'gpt-6-luna', effort: 'low' }, 'it takes the office default worker’s'), office.orchestrator.set({ on: true, effort: 'high' }));
  assert.deepEqual(office.orchestrator.state().choice, { model: 'gpt-6-luna', effort: 'high' }, 'its own effort wins; its model stays the office default’s');
});
test('the state names what an existing session resumes on, not the office default a later change made', async (t) => {
  let office = { model: 'gpt-6-luna', effort: 'low' as const };
  const prompts: PromptSource = { text: () => '', agent: () => office };
  const r = rig(t, undefined, undefined, prompts);
  r.orchestrator.prompt('Plan the release');
  const first = await r.launched(1);
  void (r.hook(first, 'SessionStart', { source: 'startup' }), assert.deepEqual(r.orchestrator.state().choice, { model: 'gpt-6-luna', effort: 'low' }), (office = { model: 'glm-5.3', effort: 'low' }));
  void (assert.deepEqual(r.orchestrator.state().choice, { model: 'gpt-6-luna', effort: 'low' }, 'the session keeps the model it started on'), r.orchestrator.set({ on: true, model: 'glm-5.3' }));
  void (assert.equal(r.orchestrator.state().choice?.model, 'glm-5.3', 'a pick is what it launches on next'), r.orchestrator.reset());
  assert.deepEqual(r.orchestrator.state().choice, { model: 'glm-5.3' }, 'a new conversation starts on the pick');
});
test('a prompt for an Orchestrator whose session ended carries its conversation on, pictures included', async (t) => {
  const r = rig(t);
  r.orchestrator.prompt('Plan the release');
  const first = await r.launched(1);
  void (r.hook(first, 'SessionStart', { source: 'startup' }), assert.equal(r.orchestrator.workers.halt(ORCHESTRATOR_ID), true));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const picture = r.orchestrator.workers.stageImage('mock.png', png);
  void (assert.ok(picture), assert.equal(r.orchestrator.prompt('What is on this mock-up?', [picture]), undefined));
  assert.equal(r.orchestrator.info?.activity, 'What is on this mock-up?', 'its card shows the prompt, not the file list');
  const second = await r.launched(2);
  void (assert.deepEqual(second.args.slice(-2), ['--resume', 'session-1']), r.hook(second, 'SessionStart', { source: 'resume' }));
  const message = await until(() => r.typed(second)[0], 'the prompt with its picture');
  void (assert.match(message, /^What is on this mock-up\?\n\nImage 1: .+mock\.png$/), assert.equal(existsSync(/Image 1: (.+)$/.exec(message)![1]), true, 'the picture is the Orchestrator’s own file now'));
});
test('pictures sent alone to an Orchestrator cut off mid-turn reach its session instead of a carry-on note', async (t) => {
  const r = rig(t);
  r.orchestrator.prompt('Plan the release');
  const first = await r.launched(1);
  void (r.hook(first, 'SessionStart', { source: 'startup' }), r.orchestrator.shutdown(true));
  const file = path.join(r.dir, 'orchestrator', '.droid-office', 'workers.json');
  const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>[];
  writeFileSync(file, JSON.stringify(saved.map((s) => ({ ...s, midTurn: true }))));
  const reopened = rig(t, r.dir);
  const asleep = reopened.orchestrator.workers.asleep;
  void ((reopened.orchestrator.workers.asleep = () => true), await reopened.orchestrator.start(), (reopened.orchestrator.workers.asleep = asleep), assert.equal(reopened.launches().length, 1));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const picture = reopened.orchestrator.workers.stageImage('mock.png', png);
  void (assert.ok(picture), assert.equal(reopened.orchestrator.prompt('', [picture]), undefined));
  const second = await reopened.launched(2);
  reopened.hook(second, 'SessionStart', { source: 'resume' });
  const message = await until(() => reopened.typed(second)[0], 'the pictures');
  assert.match(message, /^Image 1: .+mock\.png$/);
});
test('off stops only the Orchestrator’s session; on carries its conversation on, as an office restart does', async (t) => {
  const r = rig(t);
  r.orchestrator.prompt('Plan the release');
  const first = await r.launched(1);
  void (r.hook(first, 'SessionStart', { source: 'startup' }), assert.equal(r.orchestrator.set({ on: false }), undefined), assert.equal(r.orchestrator.identity(), undefined, 'it leads nobody while it is off'));
  void (assert.equal(r.orchestrator.authenticate(ORCHESTRATOR_ID, first.token), undefined), assert.match(r.orchestrator.prompt('Are you there?') ?? '', /is off/));
  void (assert.equal(r.orchestrator.tell('Team news'), 'The Orchestrator is off'), assert.equal(r.orchestrator.state().agent?.worker.sessionId, 'session-1', 'its conversation is kept'));
  void (assert.deepEqual(JSON.parse(readFileSync(path.join(r.dir, 'orchestrator.json'), 'utf8')), { on: false }), r.orchestrator.shutdown(true));
  const reopened = rig(t, r.dir);
  void (await reopened.orchestrator.start(), assert.equal(reopened.orchestrator.state().settings.on, false), assert.equal(reopened.launches().length, 1, 'an office that opens with it off leaves it asleep'));
  assert.equal(reopened.orchestrator.set({ on: true }), undefined);
  const second = await reopened.launched(2);
  void (assert.deepEqual(second.args.slice(-2), ['--resume', 'session-1']), assert.equal(reopened.orchestrator.identity()?.id, ORCHESTRATOR_ID));
});
test('a restart kills the Orchestrator’s session and spawns a fresh one at once, which takes the next prompt', async (t) => {
  const r = rig(t);
  r.orchestrator.prompt('Plan the release');
  const first = await r.launched(1);
  void (r.hook(first, 'SessionStart', { source: 'startup' }), assert.equal(r.orchestrator.reset(), true));
  const second = await r.launched(2);
  void (assert.equal(second.args.includes('--resume'), false, 'a fresh session, not the old conversation'),
  assert.notEqual(second.token, first.token),
  assert.equal(r.orchestrator.authenticate(ORCHESTRATOR_ID, first.token), undefined, 'the old session’s token is dead'));
  void (assert.equal(r.orchestrator.info?.sessionId, undefined), assert.equal(r.orchestrator.info?.prompt, undefined, 'it starts with no prompt'), assert.equal(r.orchestrator.state().agent?.worker.id, ORCHESTRATOR_ID));
  void (r.hook(second, 'SessionStart', { source: 'startup' }), assert.deepEqual(r.typed(second), [], 'nothing is typed into it, /clear included'));
  assert.equal(r.orchestrator.prompt('Start over'), undefined);
  void (assert.equal(await until(() => r.typed(second)[0], 'the next prompt'), 'Start over'), assert.equal(r.launches().length, 2, 'the prompt went to the fresh session'));
});
test('a restart while the Orchestrator can’t start ends its session and leaves the fresh one to its next prompt', async (t) => {
  const r = rig(t);
  r.orchestrator.prompt('Plan the release');
  const first = await r.launched(1);
  void (r.hook(first, 'SessionStart', { source: 'startup' }), r.block('Sign in first'), assert.equal(r.orchestrator.reset(), false), assert.equal(r.orchestrator.state().agent, undefined));
  void (assert.equal(r.orchestrator.identity()?.id, ORCHESTRATOR_ID, 'it is still who its team reports to'), assert.equal(r.orchestrator.tell('Team news'), 'The Orchestrator has no session running'));
  void (r.block(undefined), assert.equal(r.orchestrator.prompt('Start over'), undefined));
  const second = await r.launched(2);
  void (assert.equal(second.args.includes('--resume'), false), assert.equal(r.launches().length, 2));
});
test('a prompt injects the owner’s floor once via UserPromptSubmit additionalContext, keeping typed prompts clean, with inline fallback only for queued prompts', async (t) => {
  const r = rig(t);
  const alpha = { name: 'droid-office', dir: '/Users/nik/repos/droid-office' };
  const beta = { name: 'website', dir: '/Users/nik/repos/website' };
  const hintFor = (f: { name: string; dir: string }) => `Droid Office notice: The owner sent this from the ${f.name} floor (${f.dir}).`;
  const contextOf = (reply: string | undefined) => {
    if (!reply) return undefined;
    const parsed = JSON.parse(reply) as { hookSpecificOutput?: { hookEventName?: string; additionalContext?: string } };
    return assert.equal(parsed.hookSpecificOutput?.hookEventName, 'UserPromptSubmit'), parsed.hookSpecificOutput?.additionalContext;
  };
  void (r.block('Sign in first'), assert.equal(r.orchestrator.prompt('Get all open PRs merged', [], false, alpha), 'Sign in first'), r.block(undefined));
  assert.equal(r.orchestrator.prompt('Get all open PRs merged', [], false, alpha), undefined, 'a prompt that was refused did not use up the hint');
  const first = await r.launched(1);
  r.hook(first, 'SessionStart', { source: 'startup' });
  const message = await until(() => r.typed(first)[0], 'the first prompt');
  void (assert.equal(message, 'Get all open PRs merged', 'only the owner’s words are typed into Droid'), assert.equal(r.orchestrator.info?.prompt, 'Get all open PRs merged', 'its card shows what the owner typed'));
  const firstReply = r.hook(first, 'UserPromptSubmit', { prompt: message });
  void (assert.equal(contextOf(firstReply), hintFor(alpha), 'UserPromptSubmit delivers the floor reminder as additionalContext'), assert.equal(r.orchestrator.info?.activity, 'Get all open PRs merged'));
  void (assert.deepEqual([r.orchestrator.info?.task?.name, r.orchestrator.info?.task?.summary], ['Get all open PRs', 'Get all open PRs merged']), r.hook(first, 'Stop'));
  const next = async (text: string, floor?: { name: string; dir: string }) => {
    const count = r.typed(first).length;
    assert.equal(r.orchestrator.prompt(text, [], false, floor), undefined);
    const sent = await until(() => r.typed(first).length > count && r.typed(first)[count], text);
    const reply = r.hook(first, 'UserPromptSubmit', { prompt: sent });
    return r.hook(first, 'Stop'), { sent, context: contextOf(reply) };
  };
  assert.deepEqual(await next('And the issues', alpha), { sent: 'And the issues', context: undefined }, 'the same floor again adds nothing');
  assert.deepEqual(await next('Now the other repo', beta), { sent: 'Now the other repo', context: hintFor(beta) }, 'a different floor is injected once');
  assert.deepEqual(await next('Check its CI', beta), { sent: 'Check its CI', context: undefined });
  assert.deepEqual(await next('From Mission Control'), { sent: 'From Mission Control', context: undefined }, 'no floor, no hint');
  assert.deepEqual(await next('Back on the same floor', beta), { sent: 'Back on the same floor', context: undefined }, 'Mission Control did not change the last floor named');
  void (assert.deepEqual(await next('Back to the first', alpha), { sent: 'Back to the first', context: hintFor(alpha) }), assert.equal(r.launches().length, 1));
  const beforeQueued = r.typed(first).length;
  assert.equal(r.orchestrator.prompt('Work on alpha', [], false, alpha), undefined);
  const workingSent = await until(() => r.typed(first).length > beforeQueued && r.typed(first)[beforeQueued], 'working prompt');
  void (assert.equal(contextOf(r.hook(first, 'UserPromptSubmit', { prompt: workingSent })), undefined), assert.equal(r.orchestrator.info?.status, 'working'));
  assert.equal(r.orchestrator.prompt('Then check beta', [], true, beta), undefined);
  const queuedSent = await until(() => r.typed(first).length > beforeQueued + 1 && r.typed(first)[beforeQueued + 1], 'queued prompt');
  void (assert.equal(queuedSent, `Then check beta\n\n${hintFor(beta)}`, 'a Ctrl+Enter queued prompt carries a floor change inline'), r.hook(first, 'Stop'), r.hook(first, 'Stop'));
  void (r.orchestrator.workers.halt(ORCHESTRATOR_ID), assert.equal(r.orchestrator.prompt('Carry on', [], false, beta), undefined));
  const second = await r.launched(2);
  r.hook(second, 'SessionStart', { source: 'resume' });
  const resumed = await until(() => r.typed(second)[0], 'the resumed prompt');
  void (assert.equal(resumed, 'Carry on'), assert.equal(contextOf(r.hook(second, 'UserPromptSubmit', { prompt: resumed })), undefined), r.orchestrator.reset());
  assert.equal(r.orchestrator.prompt('Start over', [], false, alpha), undefined);
  const third = await r.launched(3);
  r.hook(third, 'SessionStart', { source: 'startup' });
  const fresh = await until(() => r.typed(third)[0], 'the new conversation’s prompt');
  void (assert.equal(fresh, 'Start over'), assert.equal(contextOf(r.hook(third, 'UserPromptSubmit', { prompt: fresh })), hintFor(alpha)));
  assert.equal(r.orchestrator.workers.hookReply(ORCHESTRATOR_ID, third.token, 'Stop', { session_id: 'session-1', hook_event_name: 'Stop' }, 0), '');
  void (assert.equal(r.orchestrator.workers.legacyHooks(ORCHESTRATOR_ID), true), assert.equal(r.orchestrator.prompt('Legacy turn', [], false, beta), undefined));
  const legacySent = await until(() => r.typed(third)[1], 'legacy inline floor hint');
  assert.equal(legacySent, `Legacy turn\n\n${hintFor(beta)}`);
});
test('a prompt from Mission Control, with no floor, starts the Orchestrator with no hint', async (t) => {
  const r = rig(t);
  assert.equal(r.orchestrator.prompt('What is everyone doing?'), undefined);
  const first = await r.launched(1);
  void (r.hook(first, 'SessionStart', { source: 'startup' }), assert.equal(await until(() => r.typed(first)[0], 'the prompt'), 'What is everyone doing?'));
});
test('an Orchestrator finishing check spans floors after reading reports, without holding the next Stop', async (t) => {
  const floors: OrchestratorFloor[] = [];
  const r = rig(t, undefined, () => floors);
  r.orchestrator.prompt('Check both floors');
  const session = await r.launched(1);
  r.hook(session, 'SessionStart');
  r.hook(session, 'UserPromptSubmit', { prompt: 'Check both floors' });
  for (const id of ['alpha', 'beta']) {
    const sub: WorkerInfo = { ...r.orchestrator.info!, id: `sub-${id}`, name: 'Byte', deskId: 'desk-1', lead: ORCHESTRATOR_ID, status: 'done' };
    const workers = { list: () => [sub], get: (key: string) => (key === sub.id ? sub : r.orchestrator.identity()) };
    const team = new Team(
      { ...workers, officeDefault: undefined, deskOccupied: () => false, hire: () => 'Not used', prompt: () => undefined, resume: () => undefined, kill: async () => ({}), tail: () => '', setTask() {} },
      { dataDir: path.join(r.dir, id), floorId: id, dir: r.dir, git: false, settings: () => SUBAGENT_DEFAULTS, toast() {} },
    );
    t.after(() => team.stop());
    floors.push({ id, def: { name: id }, workers, team });
    await team.handle(sub, { action: 'report', text: 'Read-only review complete' });
    await team.handle(r.orchestrator.info!, { action: 'status' });
    assert.equal(team.hasNews(ORCHESTRATOR_ID), false);
  }
  const held = JSON.parse(r.hook(session, 'Stop')!);
  assert.equal(held.decision, 'block');
  for (const f of floors) assert.match(held.reason, new RegExp(`floor ${f.id}: Byte \\(sub-${f.id}\\)`));
  assert.equal(r.hook(session, 'Stop', { stop_hook_active: true }), '');
  const context = JSON.parse(r.hook(session, 'UserPromptSubmit', { prompt: 'Accepted both' })!).hookSpecificOutput.additionalContext;
  assert.match(context, /sub-alpha[\s\S]*sub-beta/);
  assert.equal(r.hook(session, 'Stop'), '');
});
test('its team’s news is typed into an Orchestrator at rest, and handed over at the end of a turn in progress', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'orchestrator-'));
  const floors: OrchestratorFloor[] = [];
  let floor: WorkerManager | undefined;
  let team: Team | undefined;
  t.after(() => void (team?.stop(), floor?.shutdown()));
  const r = rig(t, dir, () => floors);
  const sub: WorkerInfo = { id: 'sub', name: 'Byte', kind: 'agent', deskId: 'desk-1', color: '#4f9dde', status: 'working', acked: true, createdBy: 'owner', createdAt: 1, cols: 100, rows: 30, open: false, lead: ORCHESTRATOR_ID };
  mkdirSync(path.join(dir, 'floor'));
  const building = {
    agents: { identity: (id: string) => (id === ORCHESTRATOR_ID ? r.orchestrator.identity() : undefined), known: (id: string) => id === ORCHESTRATOR_ID, tell: (_id: string, text: string) => r.orchestrator.tell(text) },
    floor: 'alpha',
  };
  floor = new WorkerManager(dir, path.join(dir, 'floor'), '/not-a-droid', [], { url: 'http://127.0.0.1:1', token: '' }, { update() {}, remove() {}, data() {}, screen() {}, toast() {} }, undefined, undefined, undefined, true, building);
  const workers = floor;
  team = new Team(
    {
      list: () => [sub],
      get: (id) => (id === sub.id ? sub : workers.buildingIdentity(id)),
      officeDefault: undefined,
      deskOccupied: () => false,
      hire: () => 'Not used',
      prompt: (id, text) => workers.tell(id, text),
      resume: () => undefined,
      kill: async () => ({}),
      tail: () => '',
      setTask() {},
    },
    { dataDir: path.join(dir, 'team'), dir, git: false, settings: () => ({ ...SUBAGENT_DEFAULTS, wakeLead: true }), toast() {}, nudgeDelayMs: 1, now: () => Date.now() + 60_000 },
  );
  void (floors.push({ id: 'alpha', def: { name: 'alpha' }, workers: { list: () => [sub] }, team }), assert.equal(r.orchestrator.prompt('Plan the release'), undefined));
  const session = await r.launched(1);
  void (r.hook(session, 'SessionStart'), await until(() => r.typed(session).length === 1, 'the prompt its session started for'));
  void (assert.equal((await team.handle(sub, { action: 'report', text: 'Tests passed' })).status, 200), assert.match(await until(() => r.typed(session)[1], 'the wake note typed in at rest'), /Byte reported back/));
  void (r.hook(session, 'UserPromptSubmit', { prompt: 'Read the report' }), assert.equal((await team.handle(sub, { action: 'report', text: 'Which branch?', question: true })).status, 200));
  const held = JSON.parse(r.hook(session, 'Stop') ?? '') as { decision: string; reason: string };
  void (assert.equal(held.decision, 'block'), assert.match(held.reason, /Byte asked you a question/));
  for (const status of ['idle', 'working', 'done'] as const) void ((sub.status = status), team.onWorker({ ...sub }));
  assert.equal(r.hook(session, 'Stop', { stop_hook_active: true }), '', 'a Stop the office already held is not held again');
  assert.match(await until(() => r.typed(session)[2], 'the wake note once its turn ended'), /Byte finished its turn without reporting/);
  assert.equal(r.typed(session).length, 3, 'nothing was typed into the turn in progress');
});
const contextOf = (reply: string | undefined): string | undefined => {
  if (!reply) return undefined;
  return (JSON.parse(reply) as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput?.additionalContext;
};

test('a call prompt is exact text, and only its matching submission carries the interruption', async (t) => {
  const { orchestrator: o, launched, typed, hook } = rig(t);
  const firstPrompt = 'Plan the release';
  const note = 'The owner interrupted. Heard up to "two checks".';
  assert.equal(o.prompt(firstPrompt, undefined, false, undefined, {}), undefined);
  const first = await launched(1);
  hook(first, 'SessionStart', { source: 'startup' });
  assert.equal(await until(() => typed(first)[0], 'first prompt'), firstPrompt);
  assert.equal(contextOf(hook(first, 'UserPromptSubmit', { prompt: firstPrompt })), undefined);
  assert.equal(o.prompt('Check one thing', undefined, false, undefined, { interruption: note }), undefined);
  assert.equal(await until(() => typed(first)[1], 'unmodified follow-up'), 'Check one thing');
  assert.equal(contextOf(hook(first, 'UserPromptSubmit', { prompt: 'Unrelated terminal prompt' })), undefined);
  assert.match(contextOf(hook(first, 'UserPromptSubmit', { prompt: 'Check one thing' })) ?? '', /Heard up to "two checks"/);
  assert.equal(contextOf(hook(first, 'UserPromptSubmit', { prompt: 'Check one thing' })), undefined);
});

test('calls do not change AskUser, but refuse text that would answer its open menu', async (t) => {
  const { orchestrator: o, launched, hook } = rig(t);
  assert.equal(o.prompt('What branch?', undefined, false, undefined, {}), undefined);
  const first = await launched(1);
  hook(first, 'SessionStart', { source: 'startup' });
  hook(first, 'UserPromptSubmit', { prompt: 'What branch?' });
  assert.equal(hook(first, 'PreToolUse', { tool_name: 'AskUser', tool_input: { questions: [{ question: 'Which branch?', options: ['main', 'dev'] }] } }), '');
  assert.equal(o.callTurn().waiting, true);
  assert.match(o.prompt('Use main', undefined, false, undefined, { interruption: 'Never sent' }) ?? '', /Nothing was sent/);
  hook(first, 'PostToolUse', { tool_name: 'AskUser' });
  assert.equal(contextOf(hook(first, 'UserPromptSubmit', { prompt: 'Use main' })), undefined);
});
test('clearing the Orchestrator’s queue lets go of the messages it held', async (t) => {
  const r = rig(t);
  const o = r.orchestrator;
  assert.equal(o.prompt('Plan the release'), undefined);
  const first = await r.launched(1);
  r.hook(first, 'SessionStart', { source: 'startup' });
  r.hook(first, 'UserPromptSubmit', { prompt: await until(() => r.typed(first)[0], 'first') });
  assert.equal(o.prompt('Deploy staging', undefined, false, undefined, { interruption: 'Only the accepted steer gets this.' }), undefined);
  await until(() => r.typed(first)[1], 'the steer');
  assert.equal((await o.workers.clearQueue(ORCHESTRATOR_ID)).error, undefined);
  assert.equal(contextOf(r.hook(first, 'UserPromptSubmit', { prompt: 'Deploy staging' })), undefined, 'the same words typed later don’t inherit an interruption');
});
