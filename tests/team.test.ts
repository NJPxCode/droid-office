import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DroidModelCatalogue } from '../src/server/droid-models.js';
import { emptySubscriptionsState, modelUsage, type ModelAvailability } from '../src/shared/subscriptions.js';
import { modelList, outsideModelList, outsideModelListMessage } from '../src/server/model-policy.js';
import { Team, settled, type TeamOptions, type TeamWorkers } from '../src/server/team.js';
import { LOG_MAX } from '../src/server/team-runtime/types.js';
import type { DeskDef } from '../src/shared/layout.js';
import { teamOf, teamSummary, workersByTeam } from '../src/shared/team.js';
import { SUBAGENT_DEFAULTS, type AgentChoice, type AgentEffort, type SubagentSettings, type WorkerInfo, type WorkerStatus, type WorkerTask } from '../src/shared/protocol.js';
const worker = (over: Partial<WorkerInfo> & { id: string; deskId: string }): WorkerInfo => ({
  kind: 'agent',
  name: over.id,
  color: '#fff',
  status: 'done',
  acked: true,
  createdBy: 'test',
  createdAt: Date.now(),
  cols: 100,
  rows: 30,
  open: false,
  ...over,
});
class Fake implements TeamWorkers {
  ws = new Map<string, WorkerInfo>();
  officeDefault: AgentChoice | undefined = undefined;
  hired: { deskId: string; by: string; prompt: string; worktree: boolean; choice: Partial<AgentChoice>; lead: string; from?: string }[] = [];
  prompts: [string, string][] = [];
  queued: string[] = [];
  notices: [string, string][] = [];
  hookDelivery = false;
  resumed: [string, string | undefined][] = [];
  killed: string[] = [];
  gone?: (id: string) => void;
  tails = new Map<string, string>();
  fetched = 0;
  background = new Set<string>();
  awaitingBackground(id: string) {
    return this.background.has(id);
  }
  starts: [string, string | undefined][] = [];
  refuse?: string;
  switchModel?: TeamWorkers['switchModel'];
  queueState?: TeamWorkers['queueState'];
  pickSeat?: (choose: (taken: (id: string) => boolean) => DeskDef | undefined) => DeskDef | undefined;
  private n = 0;
  add(w: WorkerInfo) {
    return this.ws.set(w.id, w), w;
  }
  list() {
    return [...this.ws.values()];
  }
  get(id: string) {
    return this.ws.get(id);
  }
  deskOccupied(deskId: string) {
    return this.list().some((w) => w.deskId === deskId);
  }
  hire(deskId: string, by: string, prompt: string, worktree: boolean, choice: Partial<AgentChoice>, lead: string, { from, task }: { from?: string; task?: WorkerTask }) {
    if (this.refuse) return this.refuse;
    this.hired.push({ deskId, by, prompt, worktree, choice, lead, ...(from ? { from } : {}) });
    const id = `sub${++this.n}`;
    return this.add(
      worker({
        id,
        deskId,
        name: ['Pixel', 'Byte', 'Dot', 'Echo', 'Fizz'][this.n - 1] ?? id,
        status: 'starting',
        lead,
        task,
        ...(choice.model ? { model: choice.model } : {}),
        ...(worktree ? { worktree: { path: `.droid-office/worktrees/${id}`, branch: `office/${id}`, base: 'abc' } } : {}),
      }),
    );
  }
  prompt(id: string, text: string, queue = false) {
    this.prompts.push([id, text]);
    if (queue) this.queued.push(id);
    return undefined;
  }
  notice(id: string, text: string) {
    return !this.hookDelivery ? false : (this.notices.push([id, text]), true);
  }
  resume(id: string, text?: string) {
    return this.resumed.push([id, text]), undefined;
  }
  async kill(id: string) {
    return this.ws.delete(id), this.killed.push(id), this.gone?.(id), { note: 'Kept its worktree' };
  }
  tail(id: string) {
    return this.tails.get(id);
  }
  fetchStart(lead: string, from?: string) {
    return this.fetched++, this.starts.push([lead, from]), Promise.resolve();
  }
}
type Rig = {
  fake: Fake;
  team: Team;
  toasts: string[];
  settings: SubagentSettings;
  dir: string;
  set(id: string, status: WorkerStatus, extra?: Partial<WorkerInfo>): void;
  call(caller: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, any> }>;
};
function rig(t: { after(fn: () => void): void }, over: Partial<TeamOptions> = {}, settings: Partial<SubagentSettings> = {}): Rig {
  const dir = mkdtempSync(path.join(tmpdir(), 'droid-office-team-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = new Fake();
  fake.add(worker({ id: 'lead', deskId: 'desk-1', name: 'Nibble' }));
  const toasts: string[] = [];
  const s: SubagentSettings = { ...SUBAGENT_DEFAULTS, ...settings };
  const team = new Team(fake, { dataDir: dir, dir: '/proj', git: true, settings: () => s, toast: (text) => toasts.push(text), nudgeDelayMs: 5, ...over });
  t.after(() => team.stop());
  return {
    fake,
    team,
    toasts,
    settings: s,
    dir,
    set(id, status, extra = {}) {
      const w = fake.get(id);
      if (!w) throw new Error(`no ${id}`);
      void (Object.assign(w, extra, { status }), team.onWorker({ ...w }));
    },
    async call(caller, body) {
      const w = fake.get(caller);
      if (!w) throw new Error(`no ${caller}`);
      return (await team.handle(w, body)) as { status: number; body: Record<string, any> };
    },
  };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
test('sibling board, notes and hire snapshots share concise live context without consuming lead news', async (t) => {
  const r = rig(t);
  void (await r.call('lead', { action: 'hire', title: 'Shared API', task: 'Change src/shared/api.ts' }), r.set('sub1', 'working', { activity: 'Updating shared API' }));
  await r.call('sub1', { action: 'report', text: 'Use the new API.', result: { status: 'ok', summary: `Use the new API. ${'detail '.repeat(200)}` } });
  void (await r.call('sub1', { action: 'note', text: 'API now takes an options object.', areas: ['src/shared/api.ts'] }), await r.call('lead', { action: 'hire', title: 'Client', task: 'Update callers' }));
  assert.equal(r.fake.hired[1].prompt, 'Update callers');
  const snapshot = r.team.siblingSnapshot('lead', 'sub2')!;
  void (assert.match(snapshot, /Siblings at hire time/), assert.match(snapshot, /Shared API/), assert.match(snapshot, /office\/sub1/), assert.match(snapshot, /src\/shared\/api.ts/));
  void (assert.match(snapshot, /API now takes an options object/), r.fake.add(worker({ id: 'outsider', deskId: 'desk-12', lead: 'another' })), r.set('sub2', 'working'), (r.fake.hookDelivery = true));
  void (await r.call('sub1', { action: 'note', text: 'Migration is ready.' }),
  assert.deepEqual(
    r.fake.notices.map(([id]) => id),
    ['sub2'],
  ));
  const board = (await r.call('sub2', { action: 'board' })).body.members;
  void (assert.deepEqual(
    board.map((w: { id: string }) => w.id),
    ['sub1', 'sub2'],
  ),
  assert.equal(board[0].task, 'Shared API'),
  assert.equal(board[0].status, 'working'));
  void (assert.deepEqual(board[0].areas, ['src/shared/api.ts']), assert.equal(board[0].note.text, 'Migration is ready.'), assert.equal(board[0].report.summary.length, 300));
  assert.equal(r.team.news('lead', { unread: true }).length, 1);
  const restored = new Team(r.fake, { dataDir: r.dir, dir: '/proj', git: true, settings: () => r.settings, toast() {} });
  void (t.after(() => restored.stop()), assert.deepEqual(restored.board('lead')[0].areas, ['src/shared/api.ts']), assert.equal(restored.board('lead')[0].note?.text, 'Migration is ready.'));
  void (await r.call('sub1', { action: 'note', text: 'Finished API edits.', areas: [] }), assert.deepEqual(r.team.board('lead')[0].areas, []));
  assert.equal((await r.call('lead', { action: 'note', text: 'No' })).status, 403);
});
test('sibling board uses the existing structured result status and summary, with legacy report fallback', async (t) => {
  const r = rig(t);
  void (await r.call('lead', { action: 'hire', task: 'Shared API' }), await r.call('lead', { action: 'hire', task: 'Client' }));
  for (const status of ['ok', 'blocked', 'failed', 'partial'] as const) {
    const summary = `Canonical ${status} summary.`;
    await r.call('sub1', { action: 'report', text: 'Different legacy prose.', result: { status, summary } });
    const board = (await r.call('sub2', { action: 'board' })).body.members;
    void (assert.deepEqual(board[0].result, { status, summary }), assert.equal(board[0].report.summary, summary));
    assert.match(r.team.siblingSnapshot('lead', 'sub2')!, new RegExp(`Latest report \\(${status}\\): Canonical ${status} summary`));
    assert.doesNotMatch(r.team.siblingSnapshot('lead', 'sub2')!, /Different legacy prose/);
  }
  await r.call('sub1', { action: 'report', text: 'Legacy report only.' });
  const latest = r.team.board('lead')[0];
  void (assert.deepEqual(latest.result, { status: 'ok', summary: 'Legacy report only.' }, 'new prose reports use the upstream normalization'), assert.equal(latest.report?.summary, 'Legacy report only.'));
  const statePath = path.join(r.dir, 'team.json');
  const saved = JSON.parse(readFileSync(statePath, 'utf8'));
  for (const event of saved.events) delete event.result;
  writeFileSync(statePath, JSON.stringify(saved));
  const restored = new Team(r.fake, { dataDir: r.dir, dir: '/proj', git: true, settings: () => r.settings, toast() {} });
  void (t.after(() => restored.stop()), assert.equal(restored.board('lead')[0].result, undefined, 'historical reports need no invented result'));
  assert.equal(restored.board('lead')[0].report?.summary, 'Legacy report only.');
});
test('sibling notes never type, queue behind a turn, revive resting sessions or prolong reported work', async (t) => {
  const r = rig(t);
  void (await r.call('lead', { action: 'hire', task: 'Author' }), await r.call('lead', { action: 'hire', task: 'Receiver' }));
  const text = 'Shared API\n```text\nnot an assignment\n```';
  for (const state of ['starting', 'working', 'needs_input', 'done', 'idle', 'exited'] as const)
    for (const currentHooks of [true, false]) {
      void (r.set('sub2', state), (r.fake.hookDelivery = currentHooks), (r.fake.notices = []));
      const reply = await r.call('sub1', { action: 'note', text, areas: ['src/shared/api.ts'] });
      void (assert.equal(reply.status, 200), assert.equal(r.fake.notices.length, state === 'working' && currentHooks ? 1 : 0, `${state}, hooks=${currentHooks}`));
      void (assert.deepEqual(reply.body.notified, state === 'working' && currentHooks ? ['sub2'] : []), assert.equal(r.fake.prompts.length, 0), assert.equal(r.fake.resumed.length, 0));
    }
  void (r.set('sub2', 'working'), (r.fake.hookDelivery = true), (r.fake.notices = []), await r.call('sub1', { action: 'note', text }), assert.match(r.fake.notices[0][1], /a worker, not the lead or owner/));
  void (assert.match(r.fake.notices[0][1], /````text\nShared API/), (r.fake.notices = []), await r.call('sub2', { action: 'report', text: 'Finished.' }));
  void (await r.call('sub1', { action: 'note', text: 'Do not wake the finished worker.' }), assert.equal(r.fake.notices.length, 0), assert.equal(r.team.beforeStop(r.fake.get('sub2')!), undefined));
});
test('steering covers startup, current and legacy working hooks, reported work, menus, rest and exit', async (t) => {
  const r = rig(t);
  await r.call('lead', { action: 'hire', task: 'Worker' });
  for (const [state, hooks, expected] of [
    ['starting', true, 'error'],
    ['working', true, 'next_step'],
    ['working', false, 'sent'],
    ['needs_input', true, 'error'],
    ['done', true, 'sent'],
    ['idle', true, 'sent'],
    ['exited', true, 'resumed'],
  ] as const) {
    void (r.set('sub1', state), (r.fake.hookDelivery = hooks));
    const result = await r.call('lead', { action: 'send', worker: 'Pixel', text: 'Course correction.' });
    void (assert.equal(result.body.delivery ?? 'error', expected, state), assert.equal(result.status, expected === 'error' ? 409 : 200));
  }
  void (r.set('sub1', 'working'), (r.fake.hookDelivery = false), assert.equal((await r.call('lead', { action: 'send', worker: 'Pixel', text: 'After turn.' })).body.delivery, 'sent'));
  void (await r.call('sub1', { action: 'report', text: 'Ready for follow-up.' }), (r.fake.hookDelivery = true));
  assert.equal((await r.call('lead', { action: 'send', worker: 'sub1', text: 'Revise this.' })).body.delivery, 'next_step');
});
test('broadcast deduplicates canonical ids and reports empty and entirely failed deliveries as errors', async (t) => {
  const r = rig(t);
  assert.match((await r.call('lead', { action: 'send', all: true, text: ' ' })).body.error, /Provide text/);
  void (assert.match((await r.call('lead', { action: 'send', all: true, text: 'Hello' })).body.error, /No subagents/), await r.call('lead', { action: 'hire', task: 'One' }), r.set('sub1', 'working'));
  r.fake.hookDelivery = true;
  const duplicate = await r.call('lead', { action: 'send', workers: ['Pixel', 'pixel', 'sub1', 'SUB1'], text: 'Once.' });
  void (assert.equal(duplicate.status, 200), assert.equal(duplicate.body.results.length, 1), assert.equal(duplicate.body.results[0].id, 'sub1'), assert.equal(duplicate.body.results[0].name, 'Pixel'));
  void (assert.equal(r.fake.notices.length, 1), r.set('sub1', 'starting'));
  for (const targets of [{ all: true }, { workers: ['Pixel', 'missing'] }]) {
    const failed = await r.call('lead', { action: 'send', ...targets, text: 'Cannot deliver.' });
    void (assert.equal(failed.status, 409), assert.match(failed.body.error, /every recipient failed/), assert.ok(failed.body.results.every((r: { error?: string }) => r.error)));
  }
});
test('note cleanup is persisted on lead dismissal and malformed notes never erase restored team news', async (t) => {
  const r = rig(t);
  void (await r.call('lead', { action: 'hire', task: 'One' }), await r.call('sub1', { action: 'note', text: 'Original.', areas: ['src/shared/api.ts'] }), (r.fake.gone = (id) => r.team.onWorkerGone(id)));
  await r.call('lead', { action: 'dismiss', worker: 'sub1' });
  const saved = JSON.parse(readFileSync(path.join(r.dir, 'team.json'), 'utf8'));
  void (assert.deepEqual(saved.notes, {}), r.fake.add(worker({ id: 'sub1', deskId: 'desk-3', lead: 'lead' })));
  for (const notes of [null, [], 'invalid', { bad: null, worse: 1, sub1: null }, { bad: null, sub1: { text: '  Preserved.  ', at: 10, areas: [null, '', '  ', 3, ' src/api.ts ', ...Array.from({ length: 30 }, (_, i) => ` file${i} `)] } }]) {
    writeFileSync(
      path.join(r.dir, 'team.json'),
      JSON.stringify({
        seq: 77,
        statusCursors: { lead: 70 },
        notes,
        events: [
          { seq: 20, lead: 'lead', worker: 'sub1', name: 'Pixel', kind: 'report', at: 10, text: 'Kept news.' },
          { seq: 72, lead: 'lead', worker: 'sub1', name: 'Pixel', kind: 'report', at: 11, text: 'Newer news.' },
        ],
      }),
    );
    const restored = new Team(r.fake, { dataDir: r.dir, dir: '/proj', git: true, settings: () => r.settings, toast() {} });
    void (t.after(() => restored.stop()), assert.equal(restored.latest(), 77), assert.equal(restored.news('lead')[0].text, 'Kept news.'));
    const status = await restored.handle({ ...r.fake.get('lead')!, remote: true }, { action: 'status' });
    assert.deepEqual(
      (status.body.events as { seq: number }[]).map((event) => event.seq),
      [72],
      'the saved remote cursor survives malformed notes too',
    );
    const note = restored.board('lead')[0].note;
    if (note) {
      assert.equal(note.text, 'Preserved.');
      const areas = restored.board('lead')[0].areas;
      void (assert.equal(areas.length, 20), assert.equal(areas[0], 'src/api.ts'), assert.equal(areas[1], 'file0'));
    }
  }
});
test('hire snapshots cap multiline notes and the full context without changing literal tasks', async (t) => {
  const r = rig(t);
  r.settings.maxPerLead = 8;
  for (let i = 0; i < 7; i++) {
    const task = `Literal task ${i}\nwith newlines`;
    void (await r.call('lead', { action: 'hire', title: `Task ${i}`, task }), assert.equal(r.fake.hired[i].prompt, task));
    await r.call(`sub${i + 1}`, { action: 'note', text: 'details\n'.repeat(120), areas: Array.from({ length: 20 }, (_, n) => `src/area-${n}`) });
  }
  const snapshot = r.team.siblingSnapshot('lead', 'not-hired-yet')!;
  void (assert.ok(snapshot.length < 2600), assert.doesNotMatch(snapshot, /details\ndetails/));
});
test('mid-turn steering uses existing hook notices with a direct send fallback; broadcasts report each outcome', async (t) => {
  const r = rig(t);
  void (await r.call('lead', { action: 'hire', task: 'one' }), await r.call('lead', { action: 'hire', task: 'two' }), r.set('sub1', 'working'), r.set('sub2', 'working'), (r.fake.hookDelivery = true));
  const message = await r.call('lead', { action: 'send', worker: 'sub1', text: 'Use the new API.' });
  void (assert.equal(message.body.delivery, 'next_step'), assert.equal(r.fake.prompts.length, 0), assert.match(r.fake.notices[0][1], /Use the new API/), (r.fake.hookDelivery = false));
  void (assert.equal((await r.call('lead', { action: 'send', worker: 'sub1', text: 'Steer immediately.' })).body.delivery, 'sent'), assert.deepEqual(r.fake.queued, []), r.set('sub2', 'needs_input'));
  const all = await r.call('lead', { action: 'send', all: true, text: 'Shared constraint.' });
  void (assert.equal(all.body.results[0].delivery, 'sent'), assert.match(all.body.results[1].error, /waiting on an answer/));
  assert.equal((await r.call('lead', { action: 'send', workers: ['Pixel'], text: 'One only.' })).body.results.length, 1);
  const mixed = await r.call('lead', { action: 'send', workers: ['sub1', 'outsider'], text: 'Partial delivery.' });
  void (assert.equal(mixed.body.results[0].delivery, 'sent'), assert.match(mixed.body.results[1].error, /No subagent called outsider/), r.set('sub2', 'exited'));
  void (assert.equal((await r.call('lead', { action: 'send', worker: 'sub2', text: 'Continue.' })).body.delivery, 'resumed'), r.set('sub1', 'done'));
  assert.equal((await r.call('lead', { action: 'send', worker: 'sub1', text: 'Next.' })).body.delivery, 'sent');
});
test('a lead picks the branch its subagent starts from, and only for a worktree', async (t) => {
  const r = rig(t);
  const res = await r.call('lead', { action: 'hire', task: 'a', from: ' origin/main ' });
  void (assert.equal(res.status, 200), assert.equal(r.fake.hired[0].from, 'origin/main'), assert.equal(r.fake.fetched, 1, 'fetched first, so origin/main is what the forge has now'));
  void (assert.deepEqual(r.fake.starts, [['lead', 'origin/main']]), await r.call('lead', { action: 'hire', task: 'b' }), assert.equal(r.fake.hired[1].from, undefined), assert.equal(r.fake.fetched, 2));
  assert.deepEqual(r.fake.starts[1], ['lead', undefined]);
  const no = async (body: Record<string, unknown>, why: RegExp) => {
    const out = await r.call('lead', { action: 'hire', task: 'x', ...body });
    void (assert.equal(out.status, 400, JSON.stringify(body)), assert.match(out.body.error, why));
  };
  void (await no({ from: 'main', worktree: false }, /from is where a subagent’s own worktree starts/), await no({ from: '--upload-pack=evil' }, /from takes a branch, tag or commit/));
  void (await no({ from: 'two words' }, /from takes a branch, tag or commit/), assert.equal(r.fake.hired.length, 2));
});
test('with no Subagents setting, what the lead leaves out comes from the office default', async (t) => {
  const r = rig(t);
  void ((r.fake.officeDefault = { model: 'glm-5.3', effort: 'max' }), await r.call('lead', { action: 'hire', task: 'a' }), await r.call('lead', { action: 'hire', task: 'b', effort: 'low' }));
  await r.call('lead', { action: 'hire', task: 'c', model: 'custom:droidproxy:gpt-6-sol' });
  assert.deepEqual(
    r.fake.hired.map((h) => h.choice),
    [{}, { model: 'glm-5.3', effort: 'low' }, { model: 'custom:droidproxy:gpt-6-sol', effort: 'max' }],
  );
});
const CATALOGUE: DroidModelCatalogue = {
  models: [
    { id: 'custom:mine', displayName: 'Mine', custom: true, provider: 'generic-chat-completion-api' },
    { id: 'claude-opus-5-5', displayName: 'Opus 5.5', provider: 'anthropic', tokenMultiplier: 1.6, defaultReasoningEffort: 'medium', supportedReasoningEfforts: ['low', 'medium', 'high'] },
    { id: 'glm-5.3-flash', displayName: 'GLM-5.3-Flash', provider: 'factory', tokenMultiplier: 0.06, noImages: true, promo: 'Half off' },
    { id: 'old', displayName: 'Old', legacy: true, tokenMultiplier: 2 },
  ],
  defaultModel: 'claude-opus-5-5',
};
test('models_list includes Droid-disabled, disabled subscription and disallowed models without changing team_models', async (t) => {
  const r = rig(t, {
    models: async () => ({ ...CATALOGUE, disabledModels: [{ id: 'off-model', displayName: 'Off', disabled: true, disabledReason: 'Disabled by admin' }] }),
    availability: (id) => (id === 'custom:mine' ? { state: 'disabled', provider: 'grok' } : undefined),
  });
  const allowed = (await r.call('lead', { action: 'models' })).body.models;
  void (assert.equal(
    allowed.find((m: { id: string }) => m.id === 'old'),
    undefined,
  ),
  assert.equal('enabled' in allowed[0], false),
  assert.equal(
    allowed.some((m: { id: string }) => m.id === 'off-model'),
    false,
  ));
  r.settings.models = [{ id: 'custom:mine' }];
  const all = (await r.call('lead', { action: 'models_list' })).body.models;
  void (assert.equal(all.find((m: { id: string }) => m.id === 'custom:mine').enabled, false), assert.match(all.find((m: { id: string }) => m.id === 'custom:mine').cannotRun, /off/i));
  assert.equal(all.find((m: { id: string }) => m.id === 'glm-5.3-flash').enabled, false);
  assert.equal(all.find((m: { id: string }) => m.id === 'claude-opus-5-5').enabled, false, 'a default model outside the allowlist is also disallowed');
  void (assert.equal(all.find((m: { id: string }) => m.id === 'off-model').enabled, false), assert.equal(all.find((m: { id: string }) => m.id === 'off-model').cannotRun, 'Disabled by admin'));
  r.settings.models = [{ id: 'custom:mine' }, { id: 'claude-opus-5-5' }];
  const withAllowedDefault = (await r.call('lead', { action: 'models_list' })).body.models;
  void (assert.equal(withAllowedDefault.find((m: { id: string }) => m.id === 'claude-opus-5-5').enabled, true), r.settings.models.push({ id: 'off-model' }), (r.fake.officeDefault = { model: 'off-model' }));
  const selectable = (await r.call('lead', { action: 'models' })).body;
  void (assert.equal(
    selectable.models.some((m: { id: string }) => m.id === 'off-model'),
    false,
  ),
  assert.equal(selectable.defaultModel, undefined));
  for (const model of ['off-model', undefined]) {
    const refused = await r.call('lead', { action: 'hire', task: 'Review', model });
    void (assert.equal(refused.status, 409), assert.match(refused.body.error, /Disabled by admin/), assert.match((await r.team.resolveSpawnModel(r.fake.get('lead')!, model)).error!, /Disabled by admin/));
  }
  assert.equal(r.fake.hired.length, 0);
});
test('team status measures idle time from state transitions and preserves it across restore', async (t) => {
  let now = 1000;
  const r = rig(t, { now: () => now });
  const hired = (await r.call('lead', { action: 'hire', task: 'ticket' })).body.worker.id;
  void (r.set(hired, 'done'), (now += 3_600_000));
  const status = (await r.call('lead', { action: 'status' })).body.team[0];
  void (assert.equal(status.idleSince, 1000), assert.equal(status.idleForMs, 3_600_000), (r.fake.get(hired)!.status = 'offline'));
  const restored = new Team(r.fake, { dataDir: r.dir, dir: '/proj', git: true, settings: () => r.settings, now: () => now, toast() {} });
  t.after(() => restored.stop());
  const offline = await restored.handle(r.fake.get('lead')!, { action: 'status' });
  void (assert.equal((offline.body.team as { idleForMs?: number }[])[0].idleForMs, undefined), (r.fake.get(hired)!.status = 'done'), restored.onWorker(r.fake.get(hired)!));
  const next = await restored.handle(r.fake.get('lead')!, { action: 'status' });
  void (assert.equal((next.body.team as { idleForMs: number }[])[0].idleForMs, 3_600_000), r.set(hired, 'working'), assert.equal((await r.call('lead', { action: 'status' })).body.team[0].idleForMs, undefined));
});
test('worker logs are bounded and safe dismissal is attributed to its lead across async checks', async (t) => {
  const r = rig(t);
  const hired = (await r.call('lead', { action: 'hire', task: 'ticket' })).body.worker.id;
  r.fake.tails.set(hired, 'x'.repeat(60_000));
  const log = await r.call('lead', { action: 'log', worker: hired, tail: 400 });
  void (assert.equal(log.body.terminal.length, 48_000), assert.equal(log.body.truncated, true), assert.equal((await r.call('lead', { action: 'dismiss', worker: hired, pruneWorktree: true })).status, 409));
  assert.equal((await r.call('lead', { action: 'dismiss', worker: hired, pruneWorktree: false })).status, 409);
  assert.equal((await r.call('lead', { action: 'dismiss', worker: hired, keepBranch: true })).status, 409);
  void (assert.deepEqual(r.fake.killed, [], 'explicit retention must not fall back to a legacy kill that could prune'), assert.ok(r.fake.get(hired), 'unavailable safe cleanup cannot fall through to legacy cleanup'));
  (r.fake as TeamWorkers).dismiss = async (id, prune, keep) => (assert.equal(prune, true), assert.equal(keep, true), await Promise.resolve(), r.fake.kill(id));
  void (assert.equal((await r.call('lead', { action: 'dismiss', worker: hired, pruneWorktree: true })).status, 200), assert.deepEqual((await r.call('lead', { action: 'status' })).body.events, []));
  assert.equal((await r.call('lead', { action: 'log', worker: 'missing' })).status, 404);
});
test('direct dismissal validates new cleanup flags without changing legacy dismissal', async (t) => {
  const r = rig(t);
  const hired = (await r.call('lead', { action: 'hire', task: 'ticket' })).body.worker.id;
  const calls: unknown[] = [];
  (r.fake as TeamWorkers).dismiss = async (...args) => (calls.push(args), {});
  for (const flags of [{ pruneWorktree: 'false' }, { pruneWorktree: 0 }, { keepBranch: 'true' }, { keepBranch: false }, { pruneWorktree: false, keepBranch: false }])
    assert.equal((await r.call('lead', { action: 'dismiss', worker: hired, ...flags })).status, 400, JSON.stringify(flags));
  void (assert.deepEqual(calls, []), assert.deepEqual(r.fake.killed, []), assert.equal((await r.call('lead', { action: 'dismiss', worker: hired, pruneWorktree: false })).status, 200));
  assert.equal((await r.call('lead', { action: 'dismiss', worker: hired, keepBranch: true })).status, 200);
  assert.equal((await r.call('lead', { action: 'dismiss', worker: hired, pruneWorktree: true, keepBranch: false })).status, 200);
  void (assert.deepEqual(calls, [
    [hired, false, true],
    [hired, false, true],
    [hired, true, false],
  ]),
  assert.equal((await r.call('lead', { action: 'dismiss', worker: hired })).status, 200));
  assert.deepEqual(r.fake.killed, [hired], 'omitting cleanup flags preserves legacy behavior');
});
test('direct diff inspection validates commit bounds and mutually exclusive revision selectors', async (t) => {
  const r = rig(t);
  const hired = (await r.call('lead', { action: 'hire', task: 'ticket' })).body.worker.id;
  for (const commits of [0, -1, 1.5, 1001, Number.NaN, Number.POSITIVE_INFINITY, '1', null]) {
    const result = await r.call('lead', { action: 'diff', worker: hired, commits });
    void (assert.equal(result.status, 400), assert.match(result.body.error, /1–1000/));
  }
  assert.match((await r.call('lead', { action: 'diff', worker: hired, base: 1 })).body.error, /base takes/);
  assert.match((await r.call('lead', { action: 'diff', worker: hired, base: 'HEAD', commits: 1 })).body.error, /not both/);
});
test('direct reports validate provenance before persisting news or acknowledging a report', async (t) => {
  const r = rig(t);
  const hired = (await r.call('lead', { action: 'hire', task: 'ticket' })).body.worker.id;
  for (const fields of [{ pushedSha: 'bad' }, { pushedSha: 42 }, { pushedSha: 'a'.repeat(65) }, { prUrl: 'not a URL' }, { prUrl: 42 }, { prUrl: `https://example.com/${'x'.repeat(2000)}` }])
    assert.equal((await r.call(hired, { action: 'report', text: 'Done', ...fields })).status, 400);
  assert.deepEqual((await r.call('lead', { action: 'status' })).body.events, []);
  const fields = { pushedSha: 'a'.repeat(40), prUrl: 'https://github.com/nikships/droid-office/pull/375' };
  const report = await r.call(hired, { action: 'report', text: 'Done', ...fields });
  void (assert.equal(report.status, 200), assert.equal(report.body.pushedSha, fields.pushedSha));
  const status = (await r.call('lead', { action: 'status' })).body;
  void (assert.equal(status.events[0].prUrl, fields.prUrl), assert.equal(status.team[0].report.pushedSha, fields.pushedSha));
});
test('models lists what a lead may pick, with credit multipliers and notes, and hire keeps to it', async (t) => {
  const r = rig(t, { models: () => Promise.resolve(CATALOGUE) });
  let res = (await r.call('lead', { action: 'models' })).body;
  void (assert.equal(res.restricted, false), assert.equal(res.defaultModel, 'claude-opus-5-5'));
  assert.deepEqual(res.models, [
    { id: 'custom:mine', name: 'Mine', provider: 'generic-chat-completion-api', custom: true },
    { id: 'claude-opus-5-5', name: 'Opus 5.5', provider: 'anthropic', multiplier: 1.6, defaultEffort: 'medium', efforts: ['low', 'medium', 'high'], default: true },
    { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', provider: 'factory', multiplier: 0.06, noImages: true, promo: 'Half off' },
  ]);
  assert.equal((await r.call('lead', { action: 'hire', task: 'a', model: 'old' })).status, 200, 'any model goes when Settings picks none');
  void ((r.settings.models = [{ id: 'glm-5.3-flash', note: 'tests and docs' }, { id: 'gone' }]), (res = (await r.call('lead', { action: 'models' })).body), assert.equal(res.restricted, true));
  assert.equal(res.defaultModel, undefined);
  assert.deepEqual(
    res.models.map((m: Record<string, unknown>) => [m.id, m.note, m.default, m.unlisted]),
    [
      ['glm-5.3-flash', 'tests and docs', undefined, undefined],
      ['gone', undefined, undefined, true],
    ],
  );
  void (assert.equal((await r.call('lead', { action: 'whoami' })).body.models, 2), assert.equal((await r.call('lead', { action: 'hire', task: 'b', model: 'glm-5.3-flash' })).status, 200));
  const unallowedDefault = await r.call('lead', { action: 'hire', task: 'c', model: 'claude-opus-5-5' });
  assert.equal(unallowedDefault.status, 400, "droid's default is rejected when not on the allowlist");
  assert.match(unallowedDefault.body.error, /claude-opus-5-5 isn't one of the models[\s\S]*\(glm-5\.3-flash, gone\)/);
  const refused = await r.call('lead', { action: 'hire', task: 'd', model: 'old' });
  void (assert.equal(refused.status, 400), assert.match(refused.body.error, /old isn't one of the models this office lets subagents use[\s\S]*team_models \(glm-5\.3-flash, gone\)/));
  const omittedOutside = await r.call('lead', { action: 'hire', task: 'e', effort: 'low' });
  assert.equal(omittedOutside.status, 400, 'leaving --model out is refused when the resolved default is outside the allowlist');
  void (assert.match(omittedOutside.body.error, /default model \(claude-opus-5-5\) isn't on this office's allowed list[\s\S]*allowed models \(glm-5\.3-flash, gone\)/), (r.settings.agent = { model: 'glm-5.3-flash' }));
  assert.equal((await r.call('lead', { action: 'hire', task: 'e2', effort: 'low' })).status, 200, 'leaving --model out succeeds when the configured default is on the allowlist');
  void (assert.deepEqual(
    r.fake.hired.map((h) => h.choice.model),
    ['old', 'glm-5.3-flash', 'glm-5.3-flash'],
  ),
  (r.fake.get('sub1')!.model = 'old'),
  r.set('sub1', 'idle'));
  assert.equal((await r.call('lead', { action: 'send', worker: 'sub1', text: 'carry on' })).status, 200);
  const sub = await r.call('sub1', { action: 'models' });
  void (assert.equal(sub.status, 403), assert.match(sub.body.error, /subagents can't hire their own/));
});
test('the Orchestrator, external bots and floor leads all keep to the models leads can pick', async (t) => {
  const r = rig(t, { models: () => Promise.resolve(CATALOGUE) });
  void (r.fake.add(worker({ id: 'orchestrator', deskId: '', name: 'Orchestrator' })), r.fake.add(worker({ id: 'remote-bot', deskId: '', name: 'Bot', remote: true })));
  const models = async (caller: string) => (await r.call(caller, { action: 'models' })).body;
  for (const caller of ['orchestrator', 'remote-bot', 'lead']) assert.equal((await models(caller)).restricted, false, caller);
  assert.equal((await r.call('orchestrator', { action: 'hire', task: 'a', model: 'old' })).status, 200, 'an empty list lets it hire any model');
  assert.equal((await r.call('remote-bot', { action: 'hire', task: 'a2', model: 'old' })).status, 200, 'an empty list lets an external bot hire any model');
  r.settings.models = [{ id: 'glm-5.3-flash', note: 'tests and docs' }];
  for (const caller of ['orchestrator', 'remote-bot', 'lead']) {
    const res = await models(caller);
    void (assert.equal(res.restricted, true, caller), assert.equal(res.defaultModel, undefined, caller));
    assert.deepEqual(
      res.models.map((m: Record<string, unknown>) => [m.id, m.note]),
      [['glm-5.3-flash', 'tests and docs']],
      `${caller} sees only the allowed picks with their notes`,
    );
    assert.equal((await r.call(caller, { action: 'whoami' })).body.models, 1, caller);
  }
  for (const caller of ['orchestrator', 'remote-bot']) {
    assert.equal((await r.call(caller, { action: 'hire', task: `b-${caller}`, model: 'glm-5.3-flash' })).status, 200, caller);
    const refusedDefault = await r.call(caller, { action: 'hire', task: `c-${caller}`, model: 'claude-opus-5-5' });
    void (assert.equal(refusedDefault.status, 400, caller), assert.match(refusedDefault.body.error, /claude-opus-5-5 isn't one of the models[\s\S]*\(glm-5\.3-flash\)/));
    const refused = await r.call(caller, { action: 'hire', task: `d-${caller}`, model: 'claude-sonnet-4-6' });
    void (assert.equal(refused.status, 400, caller), assert.match(refused.body.error, /claude-sonnet-4-6 isn't one of the models this office lets subagents use[\s\S]*team_models \(glm-5\.3-flash\)/));
    const omitted = await r.call(caller, { action: 'hire', task: `e-${caller}`, effort: 'low' });
    void (assert.equal(omitted.status, 400, caller), assert.match(omitted.body.error, /default model \(claude-opus-5-5\) isn't on this office's allowed list[\s\S]*\(glm-5\.3-flash\)/));
  }
  r.settings.agent = { model: 'glm-5.3-flash' };
  void (assert.equal((await r.call('remote-bot', { action: 'hire', task: 'f', effort: 'low' })).status, 200, 'omitting model works once the configured default is on the allowlist'), (r.settings.maxPerLead = 1));
  assert.equal((await r.call('orchestrator', { action: 'hire', task: 'h', model: 'glm-5.3-flash' })).status, 200);
  assert.equal((await r.call('remote-bot', { action: 'hire', task: 'i', model: 'glm-5.3-flash' })).status, 200);
});
test('a spawn through office_worker_spawn is held to the same list for leads, the Orchestrator and external bots', async (t) => {
  const OPUS = 'custom:droidproxy:opus-5-5';
  const availability: Record<string, ModelAvailability> = { [OPUS]: { state: 'signed-out', provider: 'claude' } };
  const r = rig(t, { models: () => Promise.resolve(CATALOGUE), availability: (m) => availability[m] });
  const orchestrator = r.fake.add(worker({ id: 'orchestrator', deskId: '', name: 'Orchestrator' }));
  const bot = r.fake.add(worker({ id: 'remote-bot', deskId: '', name: 'Bot', remote: true }));
  const spawn = async (caller: WorkerInfo, model?: string, cloud = false) => (await r.team.resolveSpawnModel(caller, model, cloud)).error;
  void (assert.equal(await spawn(orchestrator, 'old'), undefined, 'an empty list allows any model'), assert.equal(await spawn(bot, 'old'), undefined, 'an empty list allows any model for an external bot'));
  void (assert.equal(await spawn(bot), undefined, 'an empty list allows omitting model'), (r.settings.models = [{ id: 'glm-5.3-flash' }, { id: OPUS }]));
  for (const caller of [orchestrator, bot]) {
    assert.equal(await spawn(caller, 'glm-5.3-flash'), undefined, `a listed model (${caller.id})`);
    assert.match((await spawn(caller, 'claude-opus-5-5'))!, /claude-opus-5-5 isn't one of the models[\s\S]*\(glm-5\.3-flash, custom:droidproxy:opus-5-5\)/);
    assert.match((await spawn(caller, 'old'))!, /old isn't one of the models this office lets subagents use[\s\S]*team_models \(glm-5\.3-flash, custom:droidproxy:opus-5-5\)/);
    assert.match((await spawn(caller))!, /default model \(claude-opus-5-5\) isn't on this office's allowed list[\s\S]*\(glm-5\.3-flash, custom:droidproxy:opus-5-5\)/);
    assert.match((await spawn(caller, '   '))!, /default model \(claude-opus-5-5\) isn't on this office's allowed list/, 'blank model is treated as omitted');
    assert.match((await spawn(caller, undefined, true))!, /No default model is on this office's allowed list[\s\S]*\(glm-5\.3-flash, custom:droidproxy:opus-5-5\)/);
    assert.match((await spawn(caller, OPUS))!, /Can't hire on .*no Claude account is connected\. Pick one that can: glm-5\.3-flash\./, 'availability is checked, and it is pointed to the list');
  }
  void ((r.fake.officeDefault = { model: 'glm-5.3-flash' }), assert.equal(await spawn(bot), undefined, 'omitting model succeeds when officeDefault is on the allowlist'));
  void (assert.equal(await spawn(bot, undefined, true), undefined, 'cloud spawn omitting model succeeds when non-custom officeDefault is on the allowlist'), (r.fake.officeDefault = { model: OPUS }));
  assert.match((await spawn(bot, undefined, true))!, /No default model is on this office's allowed list/, 'cloud spawn ignores custom: officeDefault');
  assert.match((await spawn(bot))!, /no Claude account is connected/, 'local spawn checks availability of the resolved default');
  r.fake.officeDefault = undefined;
  r.settings.models = [{ id: 'claude-opus-5-5' }];
  assert.equal((await r.team.resolveSpawnModel(bot)).model, 'claude-opus-5-5');
});
test('concurrent hires in the shared checkout occupy only one slot each', async (t) => {
  const r = rig(t, {}, { maxPerLead: 2 });
  const hires = await Promise.all(['one', 'two', 'three'].map((task) => r.call('lead', { action: 'hire', task, worktree: false })));
  assert.deepEqual(
    hires.map((h) => h.status),
    [200, 200, 409],
  );
  assert.equal(r.fake.hired.length, 2);
});
test('restricted hires pass the checked catalogue default to launch even if it changes during checkout', async (t) => {
  const catalogue = { ...CATALOGUE };
  const r = rig(t, { models: async () => catalogue }, { models: [{ id: 'claude-opus-5-5' }] });
  r.fake.fetchStart = async () => {
    catalogue.defaultModel = 'glm-5.3-flash';
  };
  const hired = await r.call('lead', { action: 'hire', task: 'check', worktree: true, effort: 'low' });
  assert.equal(hired.status, 200);
  assert.deepEqual(r.fake.hired[0].choice, { model: 'claude-opus-5-5', effort: 'low' });
});
test("hire checks droid's own default against a fresh model list when model is omitted", async (t) => {
  const r = rig(t, { models: async () => CATALOGUE }, { models: [{ id: 'glm-5.3-flash' }] });
  assert.equal((await r.call('lead', { action: 'hire', task: 'a', model: 'glm-5.3-flash' })).status, 200);
  assert.equal((await r.call('lead', { action: 'hire', task: 'a2', model: 'claude-opus-5-5' })).status, 400);
  const omittedRejected = await r.call('lead', { action: 'hire', task: 'b' });
  void (assert.equal(omittedRejected.status, 400, "droid's default is checked and rejected when outside the allowlist"), (r.settings.models = [{ id: 'glm-5.3-flash' }, { id: 'claude-opus-5-5' }]));
  void (assert.equal((await r.call('lead', { action: 'hire', task: 'b2' })).status, 200, "droid's default is accepted when on the allowlist"), (r.fake.officeDefault = { model: 'glm-5.3' }));
  assert.equal((await r.call('lead', { action: 'hire', task: 'c' })).status, 400, 'the office default takes precedence');
});
test("models says which subscription models can't run and why, and hire refuses them before a desk is taken", async (t) => {
  const SOL = 'custom:droidproxy:gpt-6.1-sol';
  const GROK = 'custom:droidproxy:grok-4.7';
  const OPUS = 'custom:droidproxy:opus-5-5';
  const now = Date.parse('2026-10-25T21:31:54Z');
  const catalogue: DroidModelCatalogue = {
    models: [
      { id: SOL, displayName: 'DroidProxy: GPT 6.1 Sol', custom: true },
      { id: GROK, displayName: 'DroidProxy: Grok 4.7', custom: true },
      { id: OPUS, displayName: 'DroidProxy: Opus 5.5', custom: true },
      { id: 'glm-5.3-flash', displayName: 'GLM-5.3-Flash', tokenMultiplier: 0.06 },
    ],
    defaultModel: 'glm-5.3-flash',
  };
  const availability: Record<string, ModelAvailability> = { [SOL]: { state: 'exhausted', until: now + 41 * 60_000, window: '5-hour' }, [GROK]: { state: 'ok' }, [OPUS]: { state: 'signed-out', provider: 'claude' } };
  const r = rig(t, { models: () => Promise.resolve(catalogue), availability: (m) => availability[m], now: () => now });
  r.fake.officeDefault = { model: SOL };
  const res = (await r.call('lead', { action: 'models' })).body;
  assert.deepEqual(
    res.models.map((m: Record<string, unknown>) => [m.id, m.default, m.cannotRun]),
    [
      [SOL, true, 'Out of quota, back in 41 min (5-hour)'],
      [GROK, undefined, undefined],
      [OPUS, undefined, 'No Claude account is connected'],
      ['glm-5.3-flash', undefined, undefined],
    ],
  );
  const named = await r.call('lead', { action: 'hire', task: 'a', model: OPUS });
  void (assert.equal(named.status, 409), assert.equal(named.body.error, `Can't hire on Opus 5.5: no Claude account is connected. Pick one that can: ${GROK}, glm-5.3-flash.`));
  const byDefault = await r.call('lead', { action: 'hire', task: 'b' });
  assert.equal(byDefault.status, 409);
  assert.match(byDefault.body.error, /^Can't hire on GPT 6.1 Sol: out of quota, back in 41 min \(5-hour\)\. It is the default subagent model, so set model in team_hire\. Pick one that can:/);
  void (assert.equal(r.fake.hired.length, 0, 'no desk was taken'), assert.equal(r.fake.fetched, 0), assert.equal((await r.call('lead', { action: 'hire', task: 'c', model: GROK })).status, 200));
  r.fake.add(worker({ id: 'orchestrator', deskId: '', name: 'Orchestrator' }));
  void (assert.equal((await r.call('orchestrator', { action: 'hire', task: 'o', model: OPUS })).status, 409, 'a model that cannot run is refused with no list'), (r.settings.models = [{ id: OPUS }, { id: GROK }]));
  const listed = await r.call('orchestrator', { action: 'hire', task: 'p', model: OPUS });
  void (assert.equal(listed.status, 409), assert.equal(listed.body.error, `Can't hire on Opus 5.5: no Claude account is connected. Pick one that can: ${GROK}.`, 'it is pointed to the picks, not every model'));
  void (delete r.settings.models, (r.fake.hired.length = 0), (r.fake.officeDefault = undefined), (availability['glm-5.3-flash'] = { state: 'proxy-down', installed: false }));
  availability[GROK] = { state: 'disabled', provider: 'grok' };
  const none = await r.call('lead', { action: 'hire', task: 'd' });
  assert.equal(none.status, 409);
  assert.match(none.body.error, /^Can't hire on GLM-5.3-Flash: DroidProxy isn't installed\. It is the default subagent model, so set model in team_hire\. No other model a subagent may run can run now either/);
  void ((availability[GROK] = { state: 'proxy-down', installed: true }), assert.equal((await r.call('lead', { action: 'hire', task: 'e', model: GROK })).status, 200));
});
test('team models carries the usage of a subscription model next to its refusal, and none for other models', async (t) => {
  const SOL = 'custom:droidproxy:gpt-6.1-sol';
  const GROK = 'custom:droidproxy:grok-4.7';
  const now = Date.parse('2026-11-10T12:09:00Z');
  const subs = emptySubscriptionsState();
  subs.modelProviders = { [SOL]: 'codex', [GROK]: 'grok' };
  subs.providers = [
    {
      key: 'codex',
      name: 'Codex',
      enabled: true,
      connect: 'browser',
      accounts: [
        {
          id: 'a',
          label: 'a@example.com',
          expired: false,
          disabled: false,
          usageUpdatedAt: now - 60_000,
          windows: [
            { name: '5-hour', usedPercent: 0, resetsAt: now + 296 * 60_000 },
            { name: 'Weekly', usedPercent: 39, resetsAt: now + 57 * 3_600_000 },
          ],
        },
      ],
    },
    { key: 'grok', name: 'Grok', enabled: true, connect: 'app', accounts: [{ id: 'g', label: 'g', expired: false, disabled: false, windows: [{ name: 'Weekly', usedPercent: 100, resetsAt: now + 3_600_000 }] }] },
  ];
  const availability: Record<string, ModelAvailability> = { [SOL]: { state: 'ok' }, [GROK]: { state: 'exhausted', until: now + 3_600_000, window: 'Weekly' } };
  const catalogue: DroidModelCatalogue = {
    models: [
      { id: SOL, displayName: 'DroidProxy: GPT 6.1 Sol', custom: true },
      { id: GROK, displayName: 'DroidProxy: Grok 4.7', custom: true },
      { id: 'glm-5.3-flash', displayName: 'GLM-5.3-Flash', tokenMultiplier: 0.06 },
    ],
    defaultModel: 'glm-5.3-flash',
  };
  const r = rig(t, { models: () => Promise.resolve(catalogue), availability: (m) => availability[m], usage: (m, at) => modelUsage(subs, m, at), now: () => now });
  const res = (await r.call('lead', { action: 'models' })).body;
  const by = Object.fromEntries(res.models.map((m: { id: string }) => [m.id, m]));
  assert.deepEqual(by[SOL].usage, {
    provider: 'codex',
    accounts: 1,
    windows: [
      { name: '5-hour', leftPercent: 100, resetsAt: now + 296 * 60_000 },
      { name: 'Weekly', leftPercent: 61, resetsAt: now + 57 * 3_600_000 },
    ],
    updatedAt: now - 60_000,
    at: now,
  });
  void (assert.equal(by[SOL].cannotRun, undefined), assert.equal(by[GROK].cannotRun, 'Out of quota, back in 1 h (Weekly)', 'the refusal text is unchanged'));
  void (assert.equal(by[GROK].usage.windows[0].leftPercent, 0, 'and the plan shows how empty it is'), assert.equal('usage' in by['glm-5.3-flash'], false, 'a model that is not a subscription has no usage'));
  const all = (await r.call('lead', { action: 'models_list' })).body;
  assert.deepEqual(all.models.find((m: { id: string }) => m.id === SOL).usage, by[SOL].usage, 'models_list shares it');
});
test('models without a catalogue still names allowed picks and only marks an allowed default', async (t) => {
  const unallowedDefault = rig(t, { models: () => Promise.reject(new Error('no droid')) }, { agent: { model: 'glm-5.3' }, models: [{ id: 'glm-5.3-flash' }] });
  const res = (await unallowedDefault.call('lead', { action: 'models' })).body;
  void (assert.equal(res.unavailable, true), assert.equal(res.defaultModel, undefined), assert.deepEqual(res.models, [{ id: 'glm-5.3-flash', name: 'glm-5.3-flash' }]));
  const allowedDefault = rig(t, { models: () => Promise.reject(new Error('no droid')) }, { agent: { model: 'glm-5.3-flash' }, models: [{ id: 'glm-5.3-flash' }] });
  const resAllowed = (await allowedDefault.call('lead', { action: 'models' })).body;
  void (assert.equal(resAllowed.defaultModel, 'glm-5.3-flash'), assert.deepEqual(resAllowed.models, [{ id: 'glm-5.3-flash', name: 'glm-5.3-flash', default: true }]));
  const bare = rig(t);
  assert.deepEqual((await bare.call('lead', { action: 'models' })).body, { restricted: false, models: [], unavailable: true });
});
test("hiring is refused when it shouldn't happen, with a reason the agent can act on", async (t) => {
  const r = rig(t, { git: false }, { maxPerLead: 1 });
  r.fake.add(worker({ id: 'shell', deskId: 'desk-8', kind: 'shell', name: 'Shell 🐚' }));
  const no = async (caller: string, body: Record<string, unknown>, status: number, why: RegExp) => {
    const res = await r.call(caller, body);
    void (assert.equal(res.status, status, `${caller} ${JSON.stringify(body)}`), assert.match(res.body.error, why));
  };
  void (await no('lead', { action: 'hire' }, 400, /needs a task/), await no('lead', { action: 'hire', task: 'x', effort: 'ludicrous' }, 400, /Effort is one of low, medium, high, xhigh, max/));
  void (await no('lead', { action: 'hire', task: 'x', worktree: true }, 400, /isn't a git checkout/), await no('shell', { action: 'hire', task: 'x' }, 403, /Only agents/));
  void (await no('lead', { action: 'nope' }, 400, /Unknown action/), assert.equal((await r.call('lead', { action: 'hire', task: 'x' })).status, 200), assert.equal(r.fake.hired[0].worktree, false));
  void (assert.equal(r.fake.fetched, 0), await no('lead', { action: 'hire', task: 'y' }, 409, /You have 1 subagents, the most one lead has at once/));
  void (await no('sub1', { action: 'hire', task: 'y' }, 403, /You're a subagent of Nibble, and subagents can't hire their own/), (r.settings.maxPerLead = 4));
  void (r.fake.add(worker({ id: 'tl', deskId: 'desk-9', name: 'Independent worker' })), assert.equal((await r.call('tl', { action: 'hire', task: 'y' })).status, 200), (r.settings.on = false));
  void (await no('tl', { action: 'hire', task: 'z' }, 403, /turned off/), (r.fake.refuse = 'Every desk is taken'), (r.settings.on = true), await no('tl', { action: 'hire', task: 'z' }, 409, /Every desk is taken/));
});
test('whoami and list say who you are, what you may do, and how your team is doing', async (t) => {
  const r = rig(t);
  let who = (await r.call('lead', { action: 'whoami' })).body;
  void (assert.deepEqual(who.you, { id: 'lead', name: 'Nibble', desk: 'Desk 1', role: 'worker' }), assert.equal(who.canHire, true), assert.equal(who.max, 4), assert.equal(who.worktree, true));
  void (await r.call('lead', { action: 'hire', task: 'Fix it', title: 'Fix' }), (who = (await r.call('lead', { action: 'whoami' })).body), assert.equal(who.you.role, 'lead'), assert.equal(who.subagents, 1));
  const sub = (await r.call('sub1', { action: 'whoami' })).body;
  void (assert.equal(sub.you.role, 'subagent'), assert.deepEqual(sub.lead, { id: 'lead', name: 'Nibble' }), assert.equal(sub.canHire, false), r.set('sub1', 'working', { activity: 'Editing login.ts' }));
  await r.call('sub1', { action: 'report', text: 'Fixed it in #12' });
  const list = (await r.call('lead', { action: 'status' })).body;
  void (assert.equal(list.team.length, 1), assert.equal(list.team[0].activity, 'Editing login.ts'), assert.equal(list.team[0].settled, false), assert.equal(list.team[0].report.text, 'Fixed it in #12'));
  assert.equal(list.team[0].report.question, false);
});
test("a subagent's reports, questions and turns reach its lead once, and finishing after a report is no news", async (t) => {
  const r = rig(t, { nudgeDelayMs: 60_000 });
  void (await r.call('lead', { action: 'hire', task: 'a' }), await r.call('lead', { action: 'hire', task: 'b' }));
  const events = async (body: Record<string, unknown> = {}) => (await r.call('lead', { action: 'status', ...body })).body;
  void (r.set('sub1', 'working'), r.set('sub2', 'working'), assert.deepEqual((await events()).events, []), assert.equal((await r.call('sub1', { action: 'report', text: '  Done: PR #12  ' })).body.lead, 'Nibble'));
  void (r.set('sub1', 'done'), r.set('sub2', 'needs_input', { activity: 'Bash: rm -rf build' }));
  let got = await events();
  assert.deepEqual(
    got.events.map((e: any) => [e.kind, e.name, e.text]),
    [
      ['report', 'Pixel', 'Done: PR #12'],
      ['needs_input', 'Byte', 'Bash: rm -rf build'],
    ],
  );
  void (assert.deepEqual(
    got.team.map((m: any) => [m.name, m.settled]),
    [
      ['Pixel', true],
      ['Byte', true],
    ],
  ),
  assert.deepEqual((await events()).events, []),
  r.set('sub2', 'working'));
  void (r.set('sub2', 'done', { task: { name: 'B', summary: 'Tidying the tests' } }), await r.call('sub1', { action: 'report', text: 'Which branch?', question: true }), r.set('sub1', 'working'));
  void (r.set('sub1', 'exited', { exitCode: 1 }), (got = await events()));
  assert.deepEqual(
    got.events.map((e: any) => [e.kind, e.name, e.text]),
    [
      ['done', 'Byte', 'Tidying the tests'],
      ['question', 'Pixel', 'Which branch?'],
      ['stopped', 'Pixel', 'exit code 1'],
    ],
  );
  void (r.fake.ws.delete('sub2'),
  r.team.onWorkerGone('sub2'),
  (got = await events()),
  assert.deepEqual(
    got.events.map((e: any) => [e.kind, e.name, e.text]),
    [['left', 'Byte', undefined]],
  ));
  void (assert.match((await r.call('lead', { action: 'status', worker: 'Nova' })).body.error, /No subagent called Nova: yours are Pixel/), r.set('sub1', 'offline'), r.set('sub1', 'done'));
  assert.deepEqual((await events()).events, []);
});
test("a lead's news outlives a restart, and goes with the lead", async (t) => {
  const r = rig(t, { nudgeDelayMs: 60_000 });
  void (await r.call('lead', { action: 'hire', task: 'a' }), r.set('sub1', 'working'), await r.call('sub1', { action: 'report', text: 'All done' }), r.team.stop());
  const again = new Team(r.fake, { dataDir: r.dir, dir: '/proj', git: true, settings: () => r.settings, toast() {}, nudgeDelayMs: 60_000 });
  t.after(() => again.stop());
  const lead = r.fake.get('lead')!;
  assert.deepEqual(
    ((await again.handle(lead, { action: 'status' })).body.events as any[]).map((e) => e.text),
    ['All done'],
  );
  void (await again.handle(r.fake.get('sub1')!, { action: 'report', text: 'One more thing' }), r.fake.ws.delete('lead'), again.onWorkerGone('lead'));
  const third = new Team(r.fake, { dataDir: r.dir, dir: '/proj', git: true, settings: () => r.settings, toast() {} });
  void (t.after(() => third.stop()), r.fake.add(lead), assert.deepEqual((await third.handle(lead, { action: 'status' })).body.events, []));
});
test('a subagent leaving creates news for its lead', async (t) => {
  const r = rig(t);
  void (await r.call('lead', { action: 'hire', task: 'a' }), r.set('lead', 'done'), r.fake.ws.delete('sub1'), r.team.onWorkerGone('sub1'), await sleep(40), assert.equal(r.fake.prompts.length, 1));
  void (assert.match(r.fake.prompts[0][1], /Pixel left the floor/),
  assert.deepEqual(
    (await r.call('lead', { action: 'status' })).body.events.map((e: any) => [e.kind, e.name]),
    [['left', 'Pixel']],
  ));
});
test('a subagent its own lead sends home is no news to that lead', async (t) => {
  const r = rig(t);
  void ((r.fake.gone = (id) => r.team.onWorkerGone(id)), await r.call('lead', { action: 'hire', task: 'a' }), r.set('lead', 'done'));
  void (assert.equal((await r.call('lead', { action: 'dismiss', worker: 'Pixel' })).status, 200), await sleep(40), assert.equal(r.fake.prompts.length, 0));
  assert.deepEqual((await r.call('lead', { action: 'status' })).body.events, []);
});
test('a subagent the owner sends home is news to its lead, saying who sent it', async (t) => {
  const r = rig(t);
  void (await r.call('lead', { action: 'hire', task: 'a' }), r.set('lead', 'done'), r.team.sendingHome('sub1', 'owner', () => void (r.fake.ws.delete('sub1'), r.team.onWorkerGone('sub1'))), await sleep(40));
  void (assert.equal(r.fake.prompts.length, 1), assert.match(r.fake.prompts[0][1], /Pixel was sent home by the owner\./));
  assert.deepEqual(
    (await r.call('lead', { action: 'status' })).body.events.map((e: any) => [e.kind, e.name]),
    [['sent_home', 'Pixel']],
  );
});
test('a progress report wakes the lead with news that the subagent is not finished, and its turn ending is no news', async (t) => {
  const r = rig(t);
  void (await r.call('lead', { action: 'hire', task: 'a' }), r.set('sub1', 'working'), r.set('lead', 'done'));
  const sent = await r.call('sub1', { action: 'report', text: 'Rebuild running in the background', progress: true });
  void (assert.equal(sent.status, 200), assert.equal(sent.body.progress, true), r.set('sub1', 'done'), await sleep(40), assert.equal(r.fake.prompts.length, 1));
  assert.match(r.fake.prompts[0][1], /^Droid Office notice: team update\nPixel sent a progress report: it is not finished, and waits on its own background work to wake it\.\n/);
  const events = (await r.call('lead', { action: 'status' })).body.events;
  void (assert.deepEqual(
    events.map((e: any) => [e.kind, e.progress]),
    [['report', true]],
  ),
  assert.equal((await r.call('sub1', { action: 'report', text: 'x', progress: 'yes' })).status, 400),
  r.team.stop());
  const again = new Team(r.fake, { dataDir: r.dir, dir: '/proj', git: true, settings: () => r.settings, toast() {} });
  t.after(() => again.stop());
  const restored = (await again.handle(r.fake.get('lead')!, { action: 'status' })).body.team as any[];
  assert.equal(restored[0].report.progress, true, 'a restart keeps the report marked as progress');
});
test('telemetry traces nudges held while the lead works and the one delivered when it rests', async (t) => {
  const traces: [string, Record<string, unknown>][] = [];
  const r = rig(t, { trace: (lead, d) => void traces.push([lead, d]) });
  void (await r.call('lead', { action: 'hire', task: 'a' }), r.set('sub1', 'working'), r.set('lead', 'working'));
  void (await r.call('sub1', { action: 'report', text: 'Done' }), r.set('sub1', 'done'), await sleep(40));
  assert.equal(r.fake.prompts.length, 0);
  assert.ok(traces.length > 0);
  for (const [lead, d] of traces) assert.deepEqual([lead, d.event, d.outcome, d.reason, d.news], ['lead', 'nudge', 'held', 'lead working', 1]);
  void (traces.splice(0), r.set('lead', 'done'), await sleep(40));
  void (assert.equal(r.fake.prompts.length, 1), assert.deepEqual(traces, [['lead', { event: 'nudge', outcome: 'delivered', news: 1, check: false }]]));
});
test('a lead that ended its turn and only waits on background work still gets its team news', async (t) => {
  const traces: Record<string, unknown>[] = [];
  const r = rig(t, { trace: (_lead, d) => void traces.push(d) });
  void (await r.call('lead', { action: 'hire', task: 'a' }), r.set('sub1', 'working'), r.set('lead', 'working'));
  void (await r.call('sub1', { action: 'report', text: 'Done' }), r.set('sub1', 'done'), await sleep(40), assert.equal(r.fake.prompts.length, 0));
  void (r.fake.background.add('lead'), r.team.leadRested('lead'), await sleep(40));
  void (assert.equal(r.fake.prompts.length, 1), assert.match(r.fake.prompts[0][1], /Pixel reported back\./));
  assert.deepEqual(traces.at(-1), { event: 'nudge', outcome: 'delivered', news: 1, check: false, background: true });
});
test('a lead at rest is woken once per batch of news, and a busy one when it comes to rest', async (t) => {
  const r = rig(t);
  void (await r.call('lead', { action: 'hire', task: 'a' }), await r.call('lead', { action: 'hire', task: 'b' }), r.set('sub1', 'working'), r.set('sub2', 'working'), r.set('lead', 'done'));
  void (await r.call('sub1', { action: 'report', text: 'Done' }), r.set('sub1', 'done'), r.set('sub2', 'done'), await sleep(40), assert.equal(r.fake.prompts.length, 1));
  const [to, text] = r.fake.prompts[0];
  void (assert.equal(to, 'lead'), assert.match(text, /^Droid Office notice: team update\nPixel reported back\. Byte finished its turn without reporting\.\n/));
  void (await sleep(20), assert.equal(r.fake.prompts.length, 1, 'once for the same news'), r.set('lead', 'working'), r.set('sub1', 'working'), await r.call('sub1', { action: 'report', text: 'Also fixed the docs' }));
  void (await sleep(30), assert.equal(r.fake.prompts.length, 1), r.set('lead', 'done'), await sleep(30), assert.equal(r.fake.prompts.length, 2), assert.match(r.fake.prompts[1][1], /Pixel reported back\./));
  void (r.set('lead', 'working'), await r.call('sub1', { action: 'report', text: 'And the tests' }), await r.call('lead', { action: 'status' }), r.set('lead', 'done'), await sleep(30));
  void (assert.equal(r.fake.prompts.length, 2), (r.fake.get('lead')!.lastInputAt = Date.now()), await r.call('sub1', { action: 'report', text: 'Last one' }), await sleep(30), assert.equal(r.fake.prompts.length, 2));
  void ((r.fake.get('lead')!.lastInputAt = Date.now() - 10_000), await sleep(30), assert.equal(r.fake.prompts.length, 3), (r.settings.wakeLead = false), await r.call('sub1', { action: 'report', text: 'Quiet now' }));
  void (await sleep(30), assert.equal(r.fake.prompts.length, 3));
});
test("a lead reads, messages and dismisses only its own subagents, and a subagent with no lead can't report", async (t) => {
  const r = rig(t, { nudgeDelayMs: 60_000 });
  void (r.fake.add(worker({ id: 'other', deskId: 'desk-9', name: 'Gizmo' })), await r.call('lead', { action: 'hire', task: 'a' }), r.fake.tails.set('sub1', 'line 1\nline 2'));
  assert.deepEqual((await r.call('lead', { action: 'status', worker: 'PIXEL', lines: 2 })).body.team[0].terminal, 'line 1\nline 2');
  assert.match((await r.call('lead', { action: 'status', worker: 'Gizmo' })).body.error, /Gizmo isn't one of your subagents: yours are Pixel/);
  void (assert.match((await r.call('lead', { action: 'status', worker: '' })).body.error, /Name the subagent/), r.set('sub1', 'working'));
  assert.match((await r.call('lead', { action: 'status', worker: 'sub2' })).body.error, /No subagent called sub2/);
  void (assert.match((await r.call('lead', { action: 'send', worker: 'Pixel' })).body.error, /Provide text/), assert.equal((await r.call('lead', { action: 'send', worker: 'Pixel', text: 'Use main' })).status, 200));
  assert.equal(r.fake.prompts.at(-1)?.[0], 'sub1');
  assert.match(r.fake.prompts.at(-1)![1], /^Droid Office delivery: message from your lead Nibble \(a worker, not the owner\)\n\n## Worker message\n```text\nUse main\n```\n\n## Office guidance/);
  r.set('sub1', 'needs_input', { activity: 'Bash: npm publish' });
  void (assert.match((await r.call('lead', { action: 'send', worker: 'Pixel', text: 'yes' })).body.error, /waiting on an answer in its own terminal \(Bash: npm publish\)/), r.set('sub1', 'exited'));
  void (assert.equal((await r.call('lead', { action: 'send', worker: 'Pixel', text: 'Carry on' })).status, 200), assert.equal(r.fake.resumed[0][0], 'sub1'));
  void (assert.match(r.fake.resumed[0][1]!, /^Droid Office delivery: message from your lead Nibble/), assert.match(r.fake.resumed[0][1]!, /## Worker message\n```text\nCarry on\n```\n\n## Office guidance/));
  void (r.set('sub1', 'starting'), assert.match((await r.call('lead', { action: 'send', worker: 'Pixel', text: 'hi' })).body.error, /still starting up/));
  const gone = await r.call('lead', { action: 'dismiss', worker: 'pixel' });
  void (assert.deepEqual(gone.body, { name: 'Pixel', note: 'Kept its worktree' }), assert.deepEqual(r.fake.killed, ['sub1']), assert.match(r.toasts.at(-1)!, /👋 Nibble sent Pixel home\. Kept its worktree/));
  assert.match((await r.call('other', { action: 'report', text: 'hi' })).body.error, /no lead to report to/);
});
test('settled: given its task and not mid-turn', () => {
  const at = (status: WorkerStatus) => settled(worker({ id: 'x', deskId: 'desk-1', status }));
  assert.deepEqual((['starting', 'idle', 'working', 'needs_input', 'done', 'exited', 'offline'] as WorkerStatus[]).map(at), [false, false, false, true, true, true, true]);
});
test('a team reads as one block: each lead with its subagents under it, and a summary of how they are doing', () => {
  const at = (n: number) => 1_000 + n;
  const ws = [
    worker({ id: 'sub-b', deskId: 'desk-4', lead: 'lead', status: 'needs_input', createdAt: at(4) }),
    worker({ id: 'lone', deskId: 'desk-2', createdAt: at(2) }),
    worker({ id: 'lead', deskId: 'desk-1', status: 'working', createdAt: at(1) }),
    worker({ id: 'orphan', deskId: 'desk-5', lead: 'gone', createdAt: at(5) }),
    worker({ id: 'sub-a', deskId: 'desk-3', lead: 'lead', status: 'working', createdAt: at(3) }),
  ];
  assert.deepEqual(
    workersByTeam(ws).map((w) => w.id),
    ['lead', 'sub-a', 'sub-b', 'lone', 'orphan'],
  );
  const team = teamOf(ws, 'lead');
  void (assert.deepEqual(
    team.map((w) => w.id),
    ['sub-a', 'sub-b'],
  ),
  assert.equal(teamSummary(team), '🧭 2 subagents · 1 working · 1 needs you'),
  assert.equal(teamSummary([team[0]]), '🧭 1 subagent · 1 working'));
  assert.equal(teamSummary(teamOf(ws, 'lone')), undefined);
});
test('every ordinary root worker may hire, and its subagents cannot hire nested subagents', async (t) => {
  const r = rig(t);
  r.fake.add(worker({ id: 'pipes', deskId: 'desk-8', name: 'Ordinary worker' }));
  const who = (await r.call('pipes', { action: 'whoami' })).body;
  assert.equal(who.canHire, true);
  const res = await r.call('pipes', { action: 'hire', task: 'Fix the failing lint step', title: 'Fix CI on main', from: 'origin/main' });
  void (assert.equal(res.status, 200), assert.equal(r.fake.hired[0].lead, 'pipes'), assert.equal(r.fake.hired[0].from, 'origin/main'), assert.ok(r.fake.hired[0].worktree));
  const nested = await r.call('sub1', { action: 'hire', task: 'nested helper' });
  void (assert.equal(nested.status, 403), assert.match(nested.body.error, /subagents can't hire their own/), assert.equal(r.fake.hired.length, 1), (r.settings.on = false));
  const off = await r.call('pipes', { action: 'hire', task: 'again' });
  void (assert.equal(off.status, 403), assert.match(off.body.error, /Subagents are turned off/));
});
test('an SSH worker cannot hire an office subagent', async (t) => {
  const r = rig(t);
  void (r.fake.add(worker({ id: 'remote', name: 'Remote', ssh: { computerId: 'computer-1', computerName: 'orb' } })), assert.equal((await r.call('remote', { action: 'whoami' })).body.canHire, false));
  const res = await r.call('remote', { action: 'hire', task: 'nested helper' });
  void (assert.equal(res.status, 403), assert.match(res.body.error, /focused task itself/), assert.equal((await r.call('remote', { action: 'models' })).status, 403), assert.equal(r.fake.hired.length, 0));
});
test('Team merge and PR actions refuse SSH callers and remote targets before local Git access', async (t) => {
  const r = rig(t);
  r.fake.add(worker({ id: 'remote', name: 'Remote', lead: 'lead', ssh: { computerId: 'computer-1', computerName: 'orb' } }));
  for (const action of ['diff', 'merge', 'pr']) {
    const res = await r.call('lead', { action, worker: 'remote', title: 'Remote work' });
    void (assert.equal(res.status, 409, action), assert.match(res.body.error ?? res.body.summary, /remote checkout|remote diff|works on orb/, action));
  }
  r.fake.add(worker({ id: 'local', name: 'Local', lead: 'remote', worktree: { path: '.droid-office/worktrees/local', branch: 'office/local', base: 'abc' } }));
  for (const action of ['merge', 'pr']) {
    const res = await r.call('remote', { action, worker: 'local', title: 'Local work' });
    void (assert.equal(res.status, 409, action), assert.match(res.body.error, /SSH workers cannot/, action));
  }
});
test("a turn about to end hears what it's missing: a subagent that hasn't reported, a lead its team's news", async (t) => {
  const r = rig(t, { nudgeDelayMs: 60_000 });
  void (await r.call('lead', { action: 'hire', task: 'a' }), r.set('sub1', 'working'));
  const sub = () => r.fake.get('sub1')!;
  const lead = () => r.fake.get('lead')!;
  assert.match(r.team.beforeStop(sub()) ?? '', /^Droid Office notice: report to your lead\nYour turn is ending without a report to Nibble\. Call `team_report`/);
  void (assert.equal(r.team.beforeStop(lead()), undefined, 'no news yet'), await r.call('sub1', { action: 'report', text: 'Which branch?', question: true }));
  void (assert.equal(r.team.beforeStop(sub()), undefined, 'a question counts as speaking up'), r.set('lead', 'working'));
  void (assert.match(r.team.beforeStop(lead()) ?? '', /^Droid Office notice: team update\nPixel asked you a question\./), assert.equal(r.team.beforeStop(lead()), undefined, 'told once'), r.set('lead', 'done'));
  void (r.set('sub1', 'done'), r.set('sub1', 'working'), assert.ok(r.team.beforeStop(sub()), 'a new turn needs a new report'), await r.call('sub1', { action: 'report', text: 'First task done' }));
  void (assert.equal(r.team.beforeStop(sub()), undefined), r.team.nextTurn('sub1'), assert.ok(r.team.beforeStop(sub()), 'a queued turn needs its own report'), (r.settings.officeMcp = false));
  void (assert.equal(r.team.beforeStop(sub()), undefined, 'with the Office MCP off there is no tool to report with'), (r.settings.officeMcp = true), (r.settings.wakeLead = false));
  void (await r.call('sub1', { action: 'report', text: 'Done' }), assert.equal(r.team.beforeStop(lead()), undefined, 'with waking off, the lead checks for itself'));
});
test('reading reports does not clear the lead’s one finishing check for worktree and no-code hires', async (t) => {
  const r = rig(t, { nudgeDelayMs: 60_000 });
  const lead = r.fake.get('lead')!;
  r.set('lead', 'working');
  for (const [i, worktree] of [true, true, false].entries()) {
    const id = `sub${i + 1}`;
    await r.call('lead', { action: 'hire', task: worktree ? 'Implement' : 'Design', worktree });
    r.set(id, 'working');
    await r.call(id, { action: 'report', text: worktree ? 'Committed on my branch' : 'Mockup ready' });
    r.set(id, worktree ? 'done' : 'idle');
  }
  await r.call('lead', { action: 'status' });
  assert.equal(r.team.hasNews('lead'), false);
  const check = r.team.beforeStop(lead) ?? '';
  assert.match(check, /team_dismiss/);
  for (const id of ['sub1', 'sub2', 'sub3']) assert.ok(check.includes(id), check);
  assert.equal(r.team.beforeStop(lead), undefined, 'can defer review without another Stop block');
  assert.deepEqual(r.fake.killed, [], 'a final report is not proof that the work landed');
  await r.call('lead', { action: 'dismiss', worker: 'sub1' });
  const deferred = r.team.beforePrompt(lead) ?? '';
  assert.match(deferred, /sub2/);
  assert.doesNotMatch(deferred, /sub1/);
  r.set('sub2', 'working');
  assert.doesNotMatch(r.team.beforePrompt(lead) ?? '', /sub2/);
  await r.call('sub2', { action: 'report', text: 'Updated the branch' });
  r.set('sub2', 'done');
  const next = r.team.beforeStop(lead) ?? '';
  assert.match(next, /Byte reported back/);
  assert.equal(next.match(/team_dismiss/g)?.length, 1, 'combined news and finishing check give the instruction once');
  assert.match(next, /sub2/);
  assert.doesNotMatch(next, /sub1|sub3/);
  assert.equal(r.team.beforeStop(lead), undefined);
});
test('a lead can wait on questions, background jobs, active workers and PRs, but gets a fresh check when a PR lands', async (t) => {
  const r = rig(t, { nudgeDelayMs: 60_000 });
  const lead = r.fake.get('lead')!;
  r.set('lead', 'working');
  const pull = { number: 7, url: 'https://github.com/nikships/droid-office/pull/7' };
  const hired = async (task: string) => (await r.call('lead', { action: 'hire', task })).body.worker.id as string;
  const id = await hired('Open PR');
  r.set(id, 'working', { pr: pull });
  await r.call(id, { action: 'report', text: 'Review pending' });
  r.set(id, 'done');
  const asking = await hired('Ask');
  r.set(asking, 'working');
  await r.call(asking, { action: 'report', text: 'Which base?', question: true });
  r.set(asking, 'done');
  const waiting = await hired('Build');
  r.set(waiting, 'working');
  await r.call(waiting, { action: 'report', text: 'Running', progress: true });
  r.set(waiting, 'done');
  const starting = await hired('Next task');
  r.set(starting, 'idle');
  r.fake.add(worker({ id: 'peer', deskId: 'desk-12', status: 'working' }));
  await r.call('lead', { action: 'watch', worker: 'peer' });
  r.set('peer', 'done');
  await r.call('lead', { action: 'status' });
  assert.equal(r.team.beforeStop(lead), undefined);
  r.team.onPullState(r.fake.get(id)!, { ...pull, state: 'merged' });
  await r.call('lead', { action: 'status' });
  const check = r.team.beforeStop(lead) ?? '';
  assert.match(check, /team_dismiss/);
  assert.ok(check.includes(id));
  for (const other of [asking, waiting, starting, 'peer']) assert.ok(!check.includes(other), check);
  assert.equal(r.team.beforeStop(lead), undefined);
  assert.deepEqual(r.fake.killed, []);
});
test('when a lead reads the final report before the worker rests, it can stop and gets one later check', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig(t, { git: false });
  const lead = r.fake.get('lead')!;
  r.set('lead', 'working');
  await r.call('lead', { action: 'hire', task: 'Read the docs' });
  r.set('sub1', 'working');
  await r.call('sub1', { action: 'report', text: 'Done' });
  await r.call('lead', { action: 'status' });
  assert.equal(r.team.beforeStop(lead), undefined);
  r.set('lead', 'done');
  t.mock.timers.tick(10);
  assert.deepEqual(r.fake.prompts, []);
  r.set('sub1', 'done');
  t.mock.timers.tick(10);
  assert.match(r.fake.prompts[0][1], /team_dismiss/);
  assert.equal(r.team.beforeStop(lead), undefined);
  r.team.leadRested('lead');
  t.mock.timers.tick(10);
  assert.equal(r.fake.prompts.length, 1);
});
test('a second completion read during a blocked Stop gets its own check when the lead rests', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig(t, { git: false });
  const lead = r.fake.get('lead')!;
  r.set('lead', 'working');
  for (const task of ['First', 'Second']) await r.call('lead', { action: 'hire', task });
  r.set('sub1', 'working');
  r.set('sub2', 'working');
  await r.call('sub1', { action: 'report', text: 'First done' });
  r.set('sub1', 'done');
  assert.match(r.team.beforeStop(lead) ?? '', /sub1/);
  await r.call('sub2', { action: 'report', text: 'Second done' });
  await r.call('lead', { action: 'status' });
  r.set('sub2', 'done');
  t.mock.timers.tick(10);
  assert.deepEqual(r.fake.prompts, []);
  // stop_hook_active skips beforeStop while handling the first check.
  r.set('lead', 'done');
  t.mock.timers.tick(10);
  assert.equal(r.fake.prompts.length, 1);
  assert.match(r.fake.prompts[0][1], /sub2/);
  assert.doesNotMatch(r.fake.prompts[0][1], /sub1/);
  assert.equal(r.team.beforeStop(lead), undefined);
  r.team.leadRested('lead');
  t.mock.timers.tick(10);
  assert.equal(r.fake.prompts.length, 1);
});
test('a keystroke leaves the completion intact, but queued or submitted follow-up work takes precedence', async (t) => {
  const r = rig(t, { git: false, nudgeDelayMs: 60_000 });
  const lead = r.fake.get('lead')!;
  await r.call('lead', { action: 'hire', task: 'Draft' });
  r.set('sub1', 'working');
  await r.call('sub1', { action: 'report', text: 'Ready' });
  r.set('sub1', 'done');
  await r.call('lead', { action: 'status' });
  r.set('sub1', 'done', { lastInputAt: Date.now() + 1 });
  r.fake.queueState = () => ({ count: 1, items: [], moreSteering: 0, moreQueued: 1 });
  assert.equal(r.team.beforeStop(lead), undefined);
  r.fake.queueState = undefined;
  assert.match(r.team.beforeStop(lead) ?? '', /sub1/, 'a cancelled draft is not an assignment');
  assert.equal((await r.call('lead', { action: 'send', worker: 'sub1', text: 'Revise' })).status, 200);
  assert.equal(r.team.beforePrompt(lead), undefined, 'accepted before the worker changes status');
  assert.equal(r.team.beforeStop(lead), undefined);
  r.set('sub1', 'working');
  r.set('sub1', 'idle');
  assert.equal(r.team.beforeStop(lead), undefined, 'do not reuse an earlier turn’s report');
  r.set('sub1', 'working');
  await r.call('sub1', { action: 'report', text: 'Revised' });
  r.set('sub1', 'done');
  assert.match(r.team.beforeStop(lead) ?? '', /sub1/);
});
test('finishing checks survive an office restart without repeats, stale reports or a lost wake', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig(t, { git: false });
  const lead = r.fake.get('lead')!;
  r.set('lead', 'working');
  for (const task of ['Checked', 'Revised', 'Unchecked']) await r.call('lead', { action: 'hire', task });
  for (const id of ['sub1', 'sub2', 'sub3']) {
    r.set(id, 'working');
    await r.call(id, { action: 'report', text: 'Done' });
  }
  await r.call('lead', { action: 'status' });
  r.set('sub1', 'done');
  assert.match(r.team.beforeStop(lead) ?? '', /sub1/);
  await r.call('lead', { action: 'send', worker: 'sub2', text: 'Revise' });
  r.set('sub2', 'idle');
  r.set('lead', 'done');
  r.set('sub3', 'done');
  // The office stops before the scheduled wake fires.
  r.team.stop();
  for (const id of ['lead', 'sub1', 'sub2', 'sub3']) r.fake.get(id)!.status = 'offline';
  const again = new Team(r.fake, { dataDir: r.dir, dir: '/proj', git: false, settings: () => r.settings, toast() {}, nudgeDelayMs: 5 });
  t.after(() => again.stop());
  const back = (id: string, status: WorkerStatus) => again.onWorker({ ...Object.assign(r.fake.get(id)!, { status }) });
  const toLead = () => r.fake.prompts.filter(([to]) => to === 'lead').map(([, text]) => text);
  back('lead', 'done');
  t.mock.timers.tick(10);
  assert.deepEqual(toLead(), [], 'hires still reconnecting');
  back('sub1', 'done');
  back('sub2', 'idle');
  back('sub3', 'done');
  t.mock.timers.tick(10);
  assert.equal(toLead().length, 1);
  assert.match(toLead()[0], /sub3/);
  assert.doesNotMatch(toLead()[0], /sub1|sub2/);
});
test('a permission prompt between the final report and rest does not cancel the finishing check', async (t) => {
  const r = rig(t, { git: false, nudgeDelayMs: 60_000 });
  const lead = r.fake.get('lead')!;
  await r.call('lead', { action: 'hire', task: 'Draft' });
  r.set('sub1', 'working');
  await r.call('sub1', { action: 'report', text: 'Ready' });
  r.set('sub1', 'needs_input', { activity: 'Allow git push?' });
  r.set('sub1', 'working');
  r.set('sub1', 'done');
  await r.call('lead', { action: 'status' });
  assert.match(r.team.beforeStop(lead) ?? '', /Pixel \(sub1\)/);
});
test('a resting hire whose PR attempt finishes gets a check without changing status', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig(t, { git: false });
  r.set('lead', 'working');
  await r.call('lead', { action: 'hire', task: 'Ship' });
  r.set('sub1', 'working');
  await r.call('sub1', { action: 'report', text: 'Committed' });
  await r.call('lead', { action: 'status' });
  r.set('lead', 'done');
  r.set('sub1', 'done', { prOpening: true });
  t.mock.timers.tick(10);
  assert.deepEqual(r.fake.prompts, []);
  r.set('sub1', 'done', { prOpening: undefined });
  t.mock.timers.tick(10);
  assert.equal(r.fake.prompts.length, 1);
  assert.match(r.fake.prompts[0][1], /Pixel \(sub1\)/);
});
test('a read final report evicted from the bounded log still gets its finishing check', async (t) => {
  const r = rig(t, { git: false, nudgeDelayMs: 60_000 });
  const lead = r.fake.get('lead')!;
  r.set('lead', 'working');
  for (const task of ['Short', 'Long']) await r.call('lead', { action: 'hire', task });
  r.set('sub1', 'working');
  r.set('sub2', 'working');
  await r.call('sub1', { action: 'report', text: 'Done' });
  await r.call('lead', { action: 'status' });
  for (let i = 0; i < LOG_MAX; i++) await r.call('sub2', { action: 'report', text: `Step ${i}`, progress: true });
  await r.call('lead', { action: 'status' });
  r.set('sub1', 'done');
  assert.match(r.team.beforeStop(lead) ?? '', /\(sub1\)/);
});
test('a progress report still defers the finishing check when the hire settles after an office restart', async (t) => {
  const r = rig(t, { git: false, nudgeDelayMs: 60_000 });
  r.set('lead', 'working');
  await r.call('lead', { action: 'hire', task: 'Build' });
  r.set('sub1', 'working');
  await r.call('sub1', { action: 'report', text: 'Running', progress: true });
  await r.call('lead', { action: 'status' });
  r.team.stop();
  const again = new Team(r.fake, { dataDir: r.dir, dir: '/proj', git: false, settings: () => r.settings, toast() {}, nudgeDelayMs: 60_000 });
  t.after(() => again.stop());
  again.onWorker({ ...Object.assign(r.fake.get('sub1')!, { status: 'done' as const }) });
  assert.doesNotMatch(again.beforeStop(r.fake.get('lead')!) ?? '', /resting hires/);
});
test('the finishing check respects wake, MCP and gate boundaries', async (t) => {
  const r = rig(t, { git: false, nudgeDelayMs: 60_000, wakeFilter: { active: () => true, decide: async () => ({ traffic: 'hold_for_batch', source: 'model', reason: 'wait' }) } });
  const lead = r.fake.get('lead')!;
  for (const task of ['Design', 'Review']) await r.call('lead', { action: 'hire', task });
  r.set('sub1', 'working');
  r.set('sub2', 'working');
  await r.call('sub1', { action: 'report', text: 'Done' });
  r.set('sub1', 'done');
  assert.equal(r.team.beforeStop(lead), undefined, 'a held report stays held');
  r.team.flushHolds();
  await r.call('lead', { action: 'status' });
  r.settings.wakeLead = false;
  assert.equal(r.team.beforeStop(lead), undefined);
  assert.match(r.team.beforePrompt(lead) ?? '', /sub1/, 'passive when automatic wakes are off');
  r.settings.officeMcp = false;
  assert.equal(r.team.beforePrompt(lead), undefined);
  r.settings.wakeLead = true;
  assert.equal(r.team.beforeStop(lead), undefined);
});
test('the model list limits all Office MCP callers, including external bots, unless empty', () => {
  const list = [{ id: 'a' }, { id: 'b', note: 'cheap' }];
  void (assert.deepEqual(modelList({ models: list }), list), assert.equal(modelList({ models: [] }), undefined), assert.equal(modelList({}), undefined), assert.equal(outsideModelList(list, 'b'), false));
  assert.equal(outsideModelList(list, 'd'), true, 'an unlisted model is rejected even if it was a default');
  void (assert.equal(outsideModelList(list, undefined), true, 'an unresolved default is outside a non-empty allowlist'), assert.equal(outsideModelList(undefined, 'c'), false));
  void (assert.equal(outsideModelList(undefined, undefined), false), assert.match(outsideModelListMessage('claude-sonnet-4-6', list), /claude-sonnet-4-6 isn't one of the models[\s\S]*\(a, b\)/));
  assert.match(outsideModelListMessage('claude-opus-5-5', list, false), /The default model \(claude-opus-5-5\) isn't on this office's allowed list[\s\S]*\(a, b\)/);
  assert.match(outsideModelListMessage(undefined, list, false), /No default model is on this office's allowed list[\s\S]*\(a, b\)/);
});
test('structured WorkerResult inference, explicit fields and persistence round-trip cleanly', async (t) => {
  let now = 10_000;
  const r = rig(t, { now: () => now, nudgeDelayMs: 60_000 });
  const sub = (await r.call('lead', { action: 'hire', task: 'Implement feature' })).body.worker.id;
  r.set(sub, 'working');
  const asked = await r.call(sub, { action: 'report', text: 'Which schema?', question: true });
  assert.deepEqual(asked.body.result, { status: 'blocked', summary: 'Which schema?' });
  const prog = await r.call(sub, { action: 'report', text: 'Running CI suite', progress: true });
  void (assert.deepEqual(prog.body.result, { status: 'partial', summary: 'Running CI suite' }), r.set(sub, 'working', { pr: { number: 409, url: 'https://github.com/nikships/droid-office/pull/409' } }));
  const fromTopPrUrl = await r.call(sub, { action: 'report', text: 'Opened replacement PR', prUrl: 'https://github.com/nikships/droid-office/pull/410' });
  assert.deepEqual(fromTopPrUrl.body.result.artifacts, { prUrl: 'https://github.com/nikships/droid-office/pull/410', prNumber: 410 });
  assert.equal((await r.call('lead', { action: 'status' })).body.team[0].report.result.artifacts.prNumber, 410);
  const fromArtifactPrUrl = await r.call(sub, { action: 'report', text: 'Opened follow-up PR', result: { status: 'ok', summary: 'Follow-up ready', artifacts: { prUrl: 'https://github.com/nikships/droid-office/pull/411' } } });
  assert.deepEqual(fromArtifactPrUrl.body.result.artifacts, { prUrl: 'https://github.com/nikships/droid-office/pull/411', prNumber: 411 });
  const fromOpaqueUrl = await r.call(sub, { action: 'report', text: 'Custom review link', prUrl: 'https://reviews.example.com/change/abc' });
  void (assert.deepEqual(fromOpaqueUrl.body.result.artifacts, { prUrl: 'https://reviews.example.com/change/abc' }), r.set(sub, 'working', { pr: undefined }));
  const sha = 'b'.repeat(40);
  const prUrl = 'https://github.com/nikships/droid-office/pull/412';
  const inferred = await r.call(sub, { action: 'report', text: `Shipped ${prUrl}`, pushedSha: sha });
  assert.deepEqual(inferred.body.result, { status: 'ok', summary: `Shipped ${prUrl}`, artifacts: { prUrl, prNumber: 412, commits: [sha] } });
  for (const bad of [
    null,
    'ok',
    { status: 'great', summary: 'x' },
    { status: 'ok', summary: '   ' },
    { status: 'ok', summary: 'x', artifacts: { prNumber: 0 } },
    { status: 'ok', summary: 'x', artifacts: { mergeCommit: 'xyz' } },
    { status: 'ok', summary: 'x', remaining: [''] },
    { status: 'ok', summary: 'x', conflicts: [{}] },
  ])
    assert.equal((await r.call(sub, { action: 'report', text: 'bad', result: bad })).status, 400);
  const explicitResult = {
    status: 'partial' as const,
    summary: 'Implemented handlers; rebase conflict remains',
    artifacts: { prUrl, prNumber: 412, mergeCommit: 'abcdef1234567', commits: [sha], files: ['src/server/team.ts', 'tests/team.test.ts'] },
    remaining: ['Resolve conflict in prompts.ts'],
    conflicts: [{ path: 'src/shared/prompts.ts', hunks: [{ header: '@@ -600,4 +600,4 @@', ours: 'inspect diff', theirs: 'merge work' }] }],
  };
  now = 20_000;
  const reported = await r.call(sub, { action: 'report', text: 'Needs conflict resolution', result: explicitResult });
  void (assert.equal(reported.status, 200), assert.deepEqual(reported.body.result, explicitResult), r.set(sub, 'working'), (now = 40_000));
  await r.call(sub, { action: 'report', text: 'Resolved conflict and verified tests.', result: { status: 'ok', summary: 'Conflict resolved and tests green', artifacts: { prUrl, prNumber: 412, files: ['src/server/team.ts'] } } });
  void (r.set(sub, 'done'), r.team.stop());
  const restarted = new Team(r.fake, { dataDir: r.dir, dir: '/proj', git: true, settings: () => r.settings, toast() {}, now: () => now });
  t.after(() => restarted.stop());
  const restored = (await restarted.handle(r.fake.get('lead')!, { action: 'status' })).body.team[0];
  assert.equal(restored.report.result.summary, 'Conflict resolved and tests green');
});
const SWITCH_CATALOGUE: DroidModelCatalogue = {
  models: [
    { id: 'custom:droidproxy:gpt-6.1-sol', displayName: 'DroidProxy: GPT 6.1 Sol', custom: true, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'claude-opus-5-5', displayName: 'Opus 5.5', provider: 'anthropic', tokenMultiplier: 1.6, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', provider: 'openai', tokenMultiplier: 0.8, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'gpt-6-sol', displayName: 'GPT-6 Sol', provider: 'openai', tokenMultiplier: 0.8 },
    { id: 'mistral-large-4', displayName: 'Mistral Large 4', provider: 'factory', tokenMultiplier: 0.544, supportedReasoningEfforts: ['high'] },
  ],
  defaultModel: 'claude-sonnet-5-5',
};
function switchRig(t: { after(fn: () => void): void }, over: Partial<TeamOptions> = {}, settings: Partial<SubagentSettings> = {}) {
  const r = rig(t, { models: async () => SWITCH_CATALOGUE, ...over }, settings);
  const switched: { id: string; model: { id: string; name: string }; effort?: AgentEffort }[] = [];
  let answer: { applied: 'now' | 'next_launch' } | { error: string } = { applied: 'now' };
  return (r.fake.switchModel = async (id, model, effort) => (switched.push({ id, model, ...(effort ? { effort } : {}) }), answer)), { ...r, switched, answer: (a: typeof answer) => (answer = a) };
}
test('a lead switches its subagent’s model with the words it would type after /model', async (t) => {
  const r = switchRig(t);
  void (await r.call('lead', { action: 'hire', task: 'One' }), r.set('sub1', 'working'));
  const sol = await r.call('lead', { action: 'switch_model', worker: 'Pixel', model: 'Sol' });
  assert.equal(sol.status, 200, sol.body.error);
  assert.deepEqual(r.switched.at(-1), { id: 'sub1', model: { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' } }, 'GPT Sol on Factory credits, by the name Droid’s picker lists');
  void (assert.deepEqual(sol.body.model, { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }), assert.equal(sol.body.applied, 'now'));
  assert.deepEqual(
    sol.body.otherMatches.map((m: { id: string }) => m.id),
    ['gpt-6-sol', 'custom:droidproxy:gpt-6.1-sol'],
  );
  const proxy = await r.call('lead', { action: 'switch_model', worker: 'sub1', model: 'droidproxy sol', effort: 'high' });
  void (assert.equal(proxy.status, 200, proxy.body.error), assert.deepEqual(r.switched.at(-1), { id: 'sub1', model: { id: 'custom:droidproxy:gpt-6.1-sol', name: 'DroidProxy: GPT 6.1 Sol' }, effort: 'high' }));
  void (assert.equal(proxy.body.effort, 'high'), r.answer({ applied: 'next_launch' }), assert.equal((await r.call('lead', { action: 'switch_model', worker: 'Pixel', model: 'opus' })).body.applied, 'next_launch'));
  r.answer({ error: 'Droid has a dialog open. Close it in Raw TTY first.' });
  const refused = await r.call('lead', { action: 'switch_model', worker: 'Pixel', model: 'opus' });
  void (assert.equal(refused.status, 409), assert.equal(refused.body.error, 'Pixel: Droid has a dialog open. Close it in Raw TTY first.'));
});
test('switching a model checks the worker, the words, the effort and the office’s allowlist before touching the terminal', async (t) => {
  const r = switchRig(t, {}, { models: [{ id: 'gpt-6.1-sol' }, { id: 'mistral-large-4' }] });
  void (await r.call('lead', { action: 'hire', task: 'One', model: 'gpt-6.1-sol' }), r.set('sub1', 'done'), r.fake.add(worker({ id: 'indie', deskId: 'desk-9', name: 'Indie' })));
  r.fake.add(worker({ id: 'sh', deskId: 'desk-8', name: 'Shelly', kind: 'shell', lead: 'lead' }));
  const call = (body: Record<string, unknown>) => r.call('lead', { action: 'switch_model', ...body });
  void (assert.equal((await call({ worker: 'Nobody', model: 'sol' })).status, 404), assert.match((await call({ worker: 'Indie', model: 'sol' })).body.error, /isn't one of your subagents/));
  void (assert.match((await call({ worker: 'Shelly', model: 'sol' })).body.error, /shell and runs no model/), assert.match((await call({ worker: 'Pixel', model: ' ' })).body.error, /after \/model/));
  assert.match((await call({ worker: 'Pixel', model: 'sol', effort: 'turbo' })).body.error, /Effort is one of/);
  assert.match((await call({ worker: 'Pixel', model: 'mistral', effort: 'low' })).body.error, /Mistral Large 4 takes effort high/);
  const outside = await call({ worker: 'Pixel', model: 'droidproxy sol' });
  void (assert.equal(outside.status, 403), assert.match(outside.body.error, /isn't one of the models this office lets subagents use.*gpt-6.1-sol, mistral-large-4/));
  void (assert.equal((await call({ worker: 'Pixel', model: 'nothing like it' })).status, 404), assert.deepEqual(r.switched, [], 'no refusal reached the terminal'));
  const allowed = await call({ worker: 'Pixel', model: 'sol' });
  void (assert.equal(allowed.status, 200, allowed.body.error), assert.equal(allowed.body.otherMatches, undefined, 'the allowlist leaves nothing else to pick'));
  assert.equal((await r.call('sub1', { action: 'switch_model', worker: 'Pixel', model: 'sol' })).status, 404, 'a subagent has no team to switch');
});
test('a model that cannot run now is refused with runnable alternatives, as team_hire refuses it', async (t) => {
  const now = Date.now();
  const r = switchRig(t, { availability: (id) => (id === 'custom:droidproxy:gpt-6.1-sol' ? { state: 'exhausted', until: now + 41 * 60_000, window: '5-hour' } : undefined) });
  void (await r.call('lead', { action: 'hire', task: 'One' }), r.set('sub1', 'done'));
  const refused = await r.call('lead', { action: 'switch_model', worker: 'Pixel', model: 'droidproxy sol' });
  void (assert.equal(refused.status, 409), assert.match(refused.body.error, /Pick one that can: .*gpt-6.1-sol/), assert.deepEqual(r.switched, []));
});
