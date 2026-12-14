import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Answers } from '../src/server/answers.js';
import { createOfficeMcp, OFFICE_MCP_PATH, OFFICE_MCP_WORKER_HEADER, type OfficeMcpFloor } from '../src/server/office-mcp/index.js';
import { parseCursor } from '../src/server/office-mcp/team-events.js';
import { Team, type TeamEvent, type TeamMember, type TeamWorkers } from '../src/server/team.js';
import { Visits } from '../src/server/visits.js';
import { WhiteboardStore } from '../src/server/whiteboard.js';
import { readMenu } from '../src/shared/asks.js';
import { SUBAGENT_DEFAULTS, type SubagentSettings, type WorkerInfo } from '../src/shared/protocol.js';
const DIGITS = ['│ Which file should I create? │', '│ 1. hello.txt │', '│    A greeting │', '│ 2. bye.txt │', '│ 3. Other (type your answer) │', '│ Press a number to answer, Esc to skip │'];
const LONG_REPORT = ['Done: fixed the redirect.', ...Array.from({ length: 60 }, (_, i) => `| bench ${i} | ${i * 3} ms | ok |`)].join('\n');
const worker = (id: string, extra: Partial<WorkerInfo> = {}): WorkerInfo => ({
  id,
  name: id,
  kind: 'agent',
  deskId: 'desk-1',
  color: '#fff',
  status: 'done',
  acked: true,
  createdBy: 'test',
  createdAt: 1,
  cols: 100,
  rows: 30,
  open: false,
  ...extra,
});
async function rig(t: { after(fn: () => void | Promise<void>): void }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-mcp-events-'));
  const settings: SubagentSettings = { ...SUBAGENT_DEFAULTS, wakeLead: false };
  const people = new Map([['lead', worker('lead', { name: 'Nibble' })]]);
  const screens = new Map<string, string[]>();
  const writes: [string, string][] = [];
  const prompts: [string, string][] = [];
  let hired = 0;
  let now = Date.parse('2026-11-03T12:00:00Z');
  const workers: TeamWorkers & OfficeMcpFloor['workers'] = {
    list: () => [...people.values()],
    get: (id) => people.get(id),
    authenticate: (id, token) => (token === `token-${id}` ? people.get(id) : undefined),
    officeDefault: undefined,
    deskOccupied: (desk) => [...people.values()].some((w) => w.deskId === desk),
    hire: (deskId, _by, _prompt, worktree, _choice, lead) => {
      const id = `sub${++hired}`;
      const sub = worker(id, {
        name: ['Pixel', 'Byte'][hired - 1] ?? id,
        deskId,
        lead,
        status: 'working',
        createdAt: hired + 1,
        ...(worktree ? { worktree: { path: `.droid-office/worktrees/${id}`, branch: `office/${id}`, base: 'abc' } } : {}),
      });
      return people.set(id, sub), sub;
    },
    prompt: (id, message) => (prompts.push([id, message]), undefined),
    resume: () => undefined,
    kill: async (id) => (people.delete(id), team.onWorkerGone(id), {}),
    tail: () => '',
    setTask: (id, task) => {
      const w = people.get(id);
      if (w) w.task = task;
    },
    screenLines: (id) => screens.get(id),
    screenMenu: (id) => (screens.has(id) ? readMenu(screens.get(id)!) : undefined),
    write: (id, data) => void writes.push([id, data]),
  };
  const team = new Team(workers, { dataDir: dir, dir, git: true, settings: () => settings, toast() {}, now: () => now });
  const visits = new Visits({ ...workers, cancelTurn: () => false, turnScreen: () => undefined }, { on: () => settings.visits, emit() {} });
  const whiteboard = new WhiteboardStore(dir);
  const floor: OfficeMcpFloor = { id: 'floor', name: 'Floor', dir, workers, team, visits, whiteboard };
  const office = createOfficeMcp({ answers: new Answers(), settings: () => settings, floor: (id) => (people.has(id) ? floor : undefined) });
  const http = createServer((req, res) => {
    if (req.url === OFFICE_MCP_PATH) void office.handle(req, res);
    else res.writeHead(404).end();
  });
  void (http.listen(0, '127.0.0.1'), await once(http, 'listening'));
  const url = new URL(`http://127.0.0.1:${(http.address() as AddressInfo).port}${OFFICE_MCP_PATH}`);
  const clients: Client[] = [];
  t.after(async () => {
    void (await Promise.all(clients.map((c) => c.close())), http.closeAllConnections(), await new Promise<void>((resolve) => http.close(() => resolve())), team.stop(), visits.stop(), whiteboard.stop());
    rmSync(dir, { recursive: true, force: true });
  });
  async function connect(id: string) {
    const client = new Client({ name: 'events-test', version: '1.0.0' });
    return clients.push(client), await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { [OFFICE_MCP_WORKER_HEADER]: id, Authorization: `Bearer token-${id}` } } })), client;
  }
  const lead = await connect('lead');
  async function call(client: Client, name: string, args: Record<string, unknown> = {}, options?: Parameters<Client['callTool']>[1]) {
    const result = await client.callTool({ name, arguments: args }, options);
    const text = (result.content as { type: string; text?: string }[]).map((c) => c.text ?? '').join('\n');
    return { ...result, text, body: result.structuredContent as Record<string, any> };
  }
  const hire = (title = 'Fix login') => call(lead, 'team_hire', { title, brief: 'Fix the redirect, test, commit and report.' });
  const status = (args: Record<string, unknown> = {}) => call(lead, 'team', { action: 'status', ...args });
  function set(id: string, status: WorkerInfo['status'], extra: Partial<WorkerInfo> = {}) {
    const w = people.get(id)!;
    void (Object.assign(w, extra, { status }), team.onWorker({ ...w }));
  }
  async function held(n: number) {
    for (let i = 0; i < 500 && team.watchers() !== n; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(team.watchers(), n);
  }
  return { dir, url, settings, people, screens, writes, prompts, team, connect, call, lead, hire, status, set, held, tick: (ms: number) => (now += ms) };
}
test('status defaults to compact canonical structuredContent and supports detail: full, verbose alias, and include groups', async (t) => {
  const r = await rig(t);
  await r.hire();
  const sub = await r.connect('sub1');
  void (r.set('sub1', 'working', { activity: 'Running tests' }), await r.call(sub, 'team_report', { text: LONG_REPORT }));
  const fullStatus = await r.status({ detail: 'full' });
  assert.match(fullStatus.text, /Last report:\nDone: fixed the redirect\.\n\| bench 0/, 'detail: full keeps rich prose');
  assert.match(fullStatus.text, /News since your last status call:\n(\[[^\]]+\] )?Worker report from Pixel/);
  assert.equal(fullStatus.body.team, undefined, 'duplicate team collection is removed even in full mode');
  void (assert.equal(fullStatus.body.events, undefined, 'duplicate events collection is removed even in full mode'), assert.equal(fullStatus.body.latest, undefined, 'duplicate latest field is removed'));
  const [pixel] = fullStatus.body.workers;
  void (assert.equal(pixel.id, 'sub1'), assert.equal(pixel.state, 'working'), assert.equal(pixel.doing, 'Running tests'), assert.equal(pixel.task, 'Fix login'), assert.equal(pixel.branch, 'office/sub1'));
  void (assert.equal(pixel.worktree, path.join(r.dir, '.droid-office/worktrees/sub1')), assert.equal(pixel.lastReportId, 'team:floor:1'), assert.equal(pixel.lastReportAt, '2026-11-03T12:00:00.000Z'));
  void (assert.equal(pixel.lastReportText, LONG_REPORT), assert.ok(pixel.lastReportSummary.length <= 240 && pixel.lastReportSummary.startsWith('Done: fixed the redirect.')));
  assert.deepEqual(fullStatus.body.news[0], {
    id: 'team:floor:1',
    kind: 'report',
    worker: 'sub1',
    name: 'Pixel',
    floor: 'floor',
    at: '2026-11-03T12:00:00.000Z',
    summary: pixel.lastReportSummary,
    text: LONG_REPORT,
    result: { status: 'ok', summary: pixel.lastReportSummary },
  });
  void (assert.equal(fullStatus.body.cursor, 'team:floor:1'), r.tick(1000), await r.call(sub, 'team_report', { text: LONG_REPORT }));
  const compact = await r.status();
  void (assert.ok(compact.text.length < 600, `default compact status stays short (${compact.text.length} chars)`), assert.doesNotMatch(compact.text, /bench 59/));
  void (assert.match(compact.text, /^Pixel \(sub1\) working \| Fix login \| office\/sub1/), assert.match(compact.text, /\[team:floor:2\] report Pixel: Done/), assert.match(compact.text, /Cursor: team:floor:2$/));
  void (assert.equal(compact.body.team, undefined, 'compact structured content drops duplicate team'), assert.equal(compact.body.workers[0].desk, undefined, 'desk is cut in compact mode'));
  void (assert.equal(compact.body.workers[0].status, undefined, 'status is cut in compact mode'), assert.equal(compact.body.workers[0].doing, undefined, 'doing is gated behind include: ["tools"]'));
  void (assert.equal(compact.body.workers[0].worktree, undefined, 'worktree is gated behind include: ["paths"]'), assert.equal(compact.body.workers[0].deepLink, undefined, 'deepLink is gated behind include: ["links"]'));
  void (assert.equal(compact.body.news[0].text, undefined), assert.equal(compact.body.news[0].result, undefined));
  assert.equal((await r.status({ name: 'pixel', verbose: false })).body.workers.length, 1, 'name filters the structured workers too');
  const full = await r.call(r.lead, 'team_report_get', { worker: 'Pixel' });
  void (assert.equal(full.isError, undefined), assert.equal(full.body.report.text, LONG_REPORT), assert.equal(full.body.report.id, 'team:floor:2'));
  assert.deepEqual(
    full.body.history.map((e: { id: string }) => e.id),
    ['team:floor:1', 'team:floor:2'],
  );
  void (assert.equal((await r.call(r.lead, 'team_report_get', { id: 'team:floor:1' })).body.report.id, 'team:floor:1'), assert.equal((await r.call(r.lead, 'team_report_get', { id: 'team:floor:99' })).isError, true));
  void (assert.equal((await r.call(r.lead, 'team_report_get', { id: 'team:floor:1,team:floor:2' })).isError, true, 'a cursor is not one id'), assert.equal((await r.call(r.lead, 'team_report_get', {})).isError, true));
  void (await r.call(r.lead, 'team', { action: 'dismiss', name: 'Pixel' }), assert.equal((await r.call(r.lead, 'team_report_get', { worker: 'Pixel' })).body.report.text, LONG_REPORT, 'reports outlive the subagent'));
  for (const args of [
    { action: 'message', name: 'Pixel', text: 'hi', verbose: false },
    { action: 'dismiss', name: 'Pixel', since: '1' },
    { action: 'status', since: 'yesterday' },
  ])
    assert.equal((await r.call(r.lead, 'team', args)).isError, true, JSON.stringify(args));
});
test('team_report_get by a name reused after a dismissal reads the subagent on the team now', async (t) => {
  const r = await rig(t);
  void (await r.hire(), await r.call(await r.connect('sub1'), 'team_report', { text: 'First Pixel: 235 lines.' }), assert.equal((await r.call(r.lead, 'team', { action: 'dismiss', name: 'sub1' })).isError, undefined));
  void (await r.hire(), (r.people.get('sub2')!.name = 'Pixel'), await r.call(await r.connect('sub2'), 'team_report', { text: 'Second Pixel: 234 lines.' }));
  const now = await r.call(r.lead, 'team_report_get', { worker: 'Pixel' });
  void (assert.equal(now.isError, undefined, now.text), assert.equal(now.body.report.text, 'Second Pixel: 234 lines.'), assert.equal(now.body.report.worker, 'sub2'));
  assert.equal((await r.call(r.lead, 'team_report_get', { worker: 'sub1' })).body.report.text, 'First Pixel: 235 lines.', 'the id still reads the former one');
  assert.equal((await r.call(r.lead, 'team', { action: 'dismiss', name: 'sub2' })).isError, undefined);
  const gone = await r.call(r.lead, 'team_report_get', { worker: 'Pixel' });
  void (assert.equal(gone.isError, true, 'two former subagents by one name stay ambiguous'), assert.match(gone.text, /Pixel names more than one subagent: use the worker id/));
  assert.doesNotMatch(gone.text, /several floors/, 'they are on one floor');
});
test('team_status returns canonical workers, news and cursor, with detail, include, sections, verbose alias, since and kinds', async (t) => {
  const r = await rig(t);
  await r.hire();
  const pixel = await r.connect('sub1');
  await r.call(pixel, 'team_report', { text: LONG_REPORT });
  const full = await r.call(r.lead, 'team_status', { verbose: true });
  void (assert.match(full.text, /Last report:\nDone: fixed the redirect\./), assert.equal(full.body.team, undefined), assert.equal(full.body.workers[0].lastReportId, 'team:floor:1'));
  void (assert.equal(full.body.news[0].id, 'team:floor:1'), assert.equal(full.body.cursor, 'team:floor:1'), await r.call(pixel, 'team_report', { text: 'Which branch?', question: true }));
  const compact = await r.call(r.lead, 'team_status', { worker: 'Pixel', verbose: false, kinds: ['question'] });
  void (assert.match(compact.text, /^Pixel \(sub1\) blocked_on_question/),
  assert.equal(compact.body.team, undefined),
  assert.deepEqual(
    compact.body.news.map((e: { id: string }) => e.id),
    ['team:floor:2'],
  ));
  const workersOnly = await r.call(r.lead, 'team_status', { sections: ['workers'], include: ['paths', 'links'] });
  void (assert.equal(workersOnly.body.workers.length, 1), assert.equal(workersOnly.body.news, undefined), assert.ok(workersOnly.body.workers[0].worktree), assert.ok(workersOnly.body.workers[0].deepLink));
  assert.ok(workersOnly.body.workers[0].questionDeepLink);
  const newsOnly = await r.call(r.lead, 'team_status', { since: 'team:floor:0', sections: ['news'] });
  void (assert.equal(newsOnly.body.workers, undefined),
  assert.deepEqual(
    newsOnly.body.news.map((e: { id: string }) => e.id),
    ['team:floor:1', 'team:floor:2'],
  ));
  void (assert.equal((await r.call(r.lead, 'team_status', { since: 'yesterday' })).isError, true), assert.equal((await r.call(r.lead, 'team_status', { kinds: ['soon'] })).isError, true));
});
test('since reads news after a cursor without draining what else is unread, and kinds filter by type', async (t) => {
  const r = await rig(t);
  void (await r.hire(), await r.hire());
  const pixel = await r.connect('sub1');
  await r.call(pixel, 'team_report', { text: 'First' });
  const cursor = (await r.status({ verbose: false })).body.cursor;
  void (r.set('sub2', 'needs_input', { activity: 'Allow rm?' }), await r.call(pixel, 'team_report', { text: 'Which branch?', question: true }));
  const blocked = await r.status({ kinds: ['blocked'], verbose: false });
  assert.deepEqual(
    blocked.body.news.map((e: { kind: string }) => e.kind),
    ['needs_input'],
  );
  const after = await r.status({ since: cursor, verbose: false });
  assert.deepEqual(
    after.body.news.map((e: { kind: string; id: string }) => `${e.kind} ${e.id}`),
    ['needs_input team:floor:2', 'question team:floor:3'],
    'since includes news already heard',
  );
  void (assert.deepEqual((await r.status({ verbose: false })).body.news, [], 'the since read drained what it showed'), assert.deepEqual((await r.status({ since: after.body.cursor })).body.news, []));
  assert.equal((await r.status({ since: '2' })).body.news.length, 1, 'a bare seq is on the caller’s floor');
  void (assert.deepEqual(
    [...parseCursor('team:a:3,team:b-2:7,team:a:1', 'own')!],
    [
      ['a', 3],
      ['b-2', 7],
    ],
  ),
  assert.equal(parseCursor('team:a:x', 'own'), undefined));
});
test('a question makes the subagent blocked_on_question until its lead answers through question_answer', async (t) => {
  const r = await rig(t);
  await r.hire();
  const pixel = await r.connect('sub1');
  assert.match((await r.call(pixel, 'team_report', { text: 'Pick one', options: ['A', 'B'] })).text, /only for a question/, 'a report never drops options silently');
  void (await r.call(pixel, 'team_report', { text: 'Which database?', question: true, options: ['Postgres', 'SQLite'] }), r.set('sub1', 'done'));
  const listed = await r.call(r.lead, 'questions_list');
  assert.equal(listed.body.questions.length, 1);
  const [asked] = listed.body.questions;
  void (assert.equal(asked.id, 'team:floor:1'), assert.equal((await r.call(r.lead, 'question_answer', { questionId: 'team:floor:0,team:floor:1', optionId: '1' })).isError, true, 'a cursor is not one question id'));
  void (assert.equal(asked.kind, 'team'),
  assert.deepEqual(asked.options, [
    { id: '1', label: 'Postgres' },
    { id: '2', label: 'SQLite' },
  ]));
  void (assert.equal((await r.status()).body.workers[0].state, 'blocked_on_question'), assert.equal((await r.status()).body.workers[0].openQuestionId, 'team:floor:1'));
  void (assert.equal((await r.call(r.lead, 'question_answer', { questionId: asked.id, optionId: '3' })).isError, true), assert.equal((await r.call(r.lead, 'question_answer', { questionId: asked.id })).isError, true));
  const answered = await r.call(r.lead, 'question_answer', { questionId: asked.id, optionId: '2', text: 'Keep it local.' });
  void (assert.equal(answered.isError, undefined), assert.deepEqual(answered.body, { answered: true, questionId: 'team:floor:1', worker: 'sub1' }), assert.match(r.prompts.at(-1)![1], /SQLite\n\nKeep it local\./));
  void (assert.deepEqual((await r.call(r.lead, 'questions_list')).body.questions, []), assert.equal((await r.status()).body.workers[0].state, 'done'));
  void (assert.equal((await r.call(r.lead, 'question_answer', { questionId: asked.id, text: 'again' })).isError, true, 'answered once'), await r.call(pixel, 'team_report', { text: 'Another?', question: true }));
  void (r.set('sub1', 'working'), assert.deepEqual((await r.call(r.lead, 'questions_list')).body.questions, [], 'a new turn moves on from an unanswered question'));
  const restarted = new Team(
    {
      list: () => [...r.people.values()],
      get: (id) => r.people.get(id),
      deskOccupied: () => false,
      officeDefault: undefined,
      hire: () => 'no',
      prompt: () => undefined,
      resume: () => undefined,
      kill: async () => ({}),
      tail: () => '',
      setTask() {},
    },
    { dataDir: r.dir, dir: r.dir, git: true, settings: () => r.settings, toast() {} },
  );
  void (t.after(() => restarted.stop()), assert.deepEqual(restarted.questions('lead'), [], 'answered questions stay answered after a restart'));
});
test('terminal questions are listed like the Asks inbox and answered only while the same menu shows; permission prompts are refused', async (t) => {
  const r = await rig(t);
  void (await r.hire(), r.screens.set('sub1', DIGITS));
  r.set('sub1', 'needs_input', {
    ask: { kind: 'question', questions: [{ question: 'Which file should I create?', options: ['hello.txt', 'bye.txt', 'Other (type your answer)'], multiSelect: false }] },
    waitingSince: Date.parse('2026-11-03T12:00:00Z'),
  });
  const [menu] = (await r.call(r.lead, 'questions_list')).body.questions;
  void (assert.equal(menu.kind, 'terminal'), assert.match(menu.id, /^ask:floor:sub1:[0-9a-f]{12}$/), assert.equal(menu.question, 'Which file should I create?'));
  void (assert.deepEqual(
    menu.options.map((o: { id: string; label: string }) => `${o.id} ${o.label}`),
    ['1 hello.txt', '2 bye.txt', '3 Other (type your answer)'],
  ),
  assert.equal(menu.takesText, true));
  void (assert.equal(menu.answerable, true),
  assert.equal((await r.status()).body.workers[0].state, 'blocked_on_question'),
  r.screens.set(
    'sub1',
    DIGITS.map((line) => line.replace('bye.txt', 'farewell.txt')),
  ));
  void (assert.match((await r.call(r.lead, 'question_answer', { questionId: menu.id, optionId: '1' })).text, /question changed/), assert.deepEqual(r.writes, []), r.screens.set('sub1', DIGITS));
  assert.match((await r.call(r.lead, 'question_answer', { questionId: menu.id, optionId: '3', text: 'notes.txt' })).text, /not both/, 'a terminal question never drops the typed half of an answer');
  void (assert.deepEqual(r.writes, []), assert.equal((await r.call(r.lead, 'question_answer', { questionId: menu.id, optionId: '9' })).isError, true));
  assert.match((await r.call(r.lead, 'question_answer', { questionId: menu.id, optionIds: ['x'] })).text, /x is not one of this question's options/);
  void (assert.equal((await r.call(r.lead, 'question_answer', { questionId: menu.id, optionId: '1' })).isError, undefined), assert.deepEqual(r.writes, [['sub1', '1']]));
  assert.match((await r.call(r.lead, 'question_answer', { questionId: menu.id, optionId: '1' })).text, /already being answered/, 'the shared answer queue stops a second answer');
  r.set('sub1', 'needs_input', { ask: { kind: 'permission', tool: 'Execute', command: 'rm -rf build', risk: 'high' } });
  const [permission] = (await r.call(r.lead, 'questions_list')).body.questions;
  void (assert.equal(permission.kind, 'permission'), assert.equal(permission.answerable, false), assert.match(permission.question, /Approve high-risk command: rm -rf build/));
  const refused = await r.call(r.lead, 'question_answer', { questionId: permission.id, optionId: '1' });
  void (assert.equal(refused.isError, true), assert.match(refused.text, /desk/), assert.equal(r.writes.length, 1));
  assert.equal((await r.call(r.lead, 'question_answer', { questionId: 'ask:floor:lead:permission', optionId: '1' })).isError, true, 'only the caller’s own subagents');
});
test('MCP lists captured AskUser review answers and submits only the unchanged review', async (t) => {
  const r = await rig(t);
  await r.hire();
  const lines = readFileSync(new URL('../android/core/src/androidHostTest/resources/askuser-1.7.1-review.txt', import.meta.url), 'utf8').split('\n');
  void (r.screens.set('sub1', lines), r.set('sub1', 'needs_input', { ask: { kind: 'question', questions: [] } }));
  const [review] = (await r.call(r.lead, 'questions_list')).body.questions;
  void (assert.equal(review.answerable, true), assert.match(review.question, /Review your answers\nWhich hypervisor should we use\?\n→ UTM/), assert.deepEqual(review.options, [{ id: '1', label: 'Submit answers' }]));
  void (r.screens.set(
    'sub1',
    lines.map((line) => line.replace('→ SSH', '→ RDP')),
  ),
  assert.equal((await r.call(r.lead, 'question_answer', { questionId: review.id, optionId: '1' })).isError, true));
  assert.deepEqual(r.writes, []);
  const [updated] = (await r.call(r.lead, 'questions_list')).body.questions;
  void (assert.notEqual(updated.id, review.id), assert.equal((await r.call(r.lead, 'question_answer', { questionId: updated.id, optionId: '1' })).isError, undefined), assert.deepEqual(r.writes, [['sub1', '\r']]));
});
test('team_wait returns every event that landed before it answered, and counts a terminal question that appears during it', async (t) => {
  const r = await rig(t);
  void (await r.hire(), await r.hire());
  const blocked = r.call(r.lead, 'team_wait', { until: ['blocked'], timeoutSec: 20 });
  void (await r.held(1), r.set('sub1', 'needs_input', { activity: 'Allow rm?' }), r.set('sub2', 'needs_input', { activity: 'Allow push?' }));
  const got = await blocked;
  void (assert.deepEqual(
    got.body.events.map((e: { id: string }) => e.id),
    ['team:floor:1', 'team:floor:2'],
  ),
  assert.equal(got.body.cursor, 'team:floor:2'),
  r.set('sub1', 'working'),
  r.set('sub2', 'working'));
  const question = r.call(r.lead, 'team_wait', { until: ['question'], timeoutSec: 20 });
  await r.held(1);
  r.set('sub1', 'needs_input', { ask: { kind: 'question', questions: [{ question: 'Which file should I create?', options: ['hello.txt', 'bye.txt', 'Other (type your answer)'], multiSelect: false }] } });
  const asked = await question;
  void (assert.equal(asked.body.reason, 'question'), assert.deepEqual(asked.body.events, [], 'its needs_input news is not what this wait asked for'), assert.equal(asked.body.questions[0].kind, 'terminal'));
  void (assert.equal(asked.body.questions[0].answerable, false), assert.match(asked.body.questions[0].why, /not on screen yet/), r.screens.set('sub1', DIGITS));
  const [drawn] = (await r.call(r.lead, 'questions_list')).body.questions;
  assert.equal(drawn.answerable, true, 'answerable once its menu shows');
  const again = await r.call(r.lead, 'team_wait', { until: ['question'], timeoutSec: 1 });
  void (assert.equal(again.body.matched, false, 'the same terminal question does not end the next wait'), assert.equal(again.body.questions[0].id, drawn.id));
});
test('the team event seq never goes back, so cursors stay valid after a lead leaves and the office restarts', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'team-seq-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const people = new Map([
    ['a', worker('a')],
    ['b', worker('b')],
    ['s', worker('s', { lead: 'b' })],
  ]);
  const workers: TeamWorkers = {
    list: () => [...people.values()],
    get: (id) => people.get(id),
    deskOccupied: () => false,
    officeDefault: undefined,
    hire: () => 'no',
    prompt: () => undefined,
    resume: () => undefined,
    kill: async () => ({}),
    tail: () => '',
    setTask() {},
  };
  const options = { dataDir: dir, dir, git: true, settings: () => ({ ...SUBAGENT_DEFAULTS, wakeLead: false }), toast() {} };
  const team = new Team(workers, options);
  void (await team.handle(people.get('s')!, { action: 'report', text: 'to b' }), assert.equal(team.latest(), 1), people.delete('b'), people.delete('s'), team.onWorkerGone('b'), team.stop());
  const restarted = new Team(workers, options);
  void (t.after(() => restarted.stop()), assert.equal(restarted.latest(), 1));
});
test('team_status and team_wait default payloads stay slim on a 10-worker fleet (<8 KB combined)', async (t) => {
  const { compactWorker, compactWorkerText, compactEvent, compactEventText } = await import('../src/server/office-mcp/team-events.js');
  const members = Array.from({ length: 10 }, (_, idx) => {
    const id = `sub-${idx + 1}`;
    const name = `Worker${idx + 1}`;
    const base = {
      id,
      name,
      desk: `Desk ${idx + 2}`,
      status: (idx < 4 ? 'working' : idx < 6 ? 'done' : idx === 6 ? 'needs_input' : idx === 7 ? 'working' : idx === 8 ? 'idle' : 'working') as TeamMember['status'],
      state: (idx === 6 ? 'blocked_on_question' : idx < 4 ? 'working' : idx < 6 ? 'done' : idx === 7 ? 'working' : idx === 8 ? 'idle' : 'working') as TeamMember['state'],
      ...(idx === 9 ? { watched: true as const } : {}),
      model: 'claude-sonnet-4-6',
      effort: 'high',
      task: `Implement feature slice ${idx + 1} with thorough tests and documentation updates`,
      taskLabel: { source: 'generated' as const, generated: true, updatedAt: '2026-11-03T12:00:00.000Z', stale: false },
      cwd: `/Users/owner/repos/droid-office/.droid-office/worktrees/${id}`,
      worktree: { path: `/Users/owner/repos/droid-office/.droid-office/worktrees/${id}`, branch: `feat/slice-${idx + 1}`, from: 'main' },
      branch: `feat/slice-${idx + 1}`,
      areas: [`src/server/feature-${idx + 1}.ts`, `tests/feature-${idx + 1}.test.ts`],
      note: { text: `Completed initial scaffold and verified helper exports for slice ${idx + 1}.`, at: 1_793_707_200_000 },
      plan: idx < 4 ? { done: 2, total: 5, current: `Write integration tests for slice ${idx + 1}` } : undefined,
      activity: idx < 4 ? `Running test suite for slice ${idx + 1}` : undefined,
      currentTool: idx < 4 ? { name: 'Execute', summary: `npm test -- feature-${idx + 1}`, startedAt: '2026-11-03T12:00:00.000Z', runningForMs: 22_000 } : undefined,
      lastTool: { name: 'Edit', summary: `Edited src/server/feature-${idx + 1}.ts`, at: '2026-11-03T11:59:30.000Z', agoMs: 30_000 },
      lastActivityAt: '2026-11-03T12:00:00.000Z',
      silentForMs: 18_000,
      pr: idx < 6 ? { number: 590 + idx, url: `https://github.com/nikships/droid-office/pull/${590 + idx}` } : undefined,
      prStatus:
        idx < 6
          ? { number: 590 + idx, url: `https://github.com/nikships/droid-office/pull/${590 + idx}`, state: 'open' as const, checks: 'pass' as const, title: `feat: slice ${idx + 1}`, headSha: 'a'.repeat(40), baseBranch: 'main' }
          : undefined,
      ci:
        idx < 6
          ? {
              id: 100 + idx,
              number: 40 + idx,
              workflow: 'CI',
              state: 'success' as const,
              status: 'completed',
              event: 'pull_request',
              branch: `feat/slice-${idx + 1}`,
              sha: 'a'.repeat(40),
              url: `https://github.com/nikships/droid-office/actions/runs/${100 + idx}`,
            }
          : undefined,
      ...(idx === 7
        ? {
            modelStatus: { state: 'cooldown' as const, model: 'claude-sonnet-4-6', summary: '5-hour quota exhausted, resets in 42m', windows: [{ name: '5-hour', leftPercent: 0, resetsAt: '2026-11-03T12:42:00.000Z', resetsIn: '42m' }] },
            blockingTool: { tool: 'Execute', command: 'gh run watch 12345', runningForMs: 65_000, reason: 'watch_command' as const },
            queuedMessages: { count: 2, items: [{ index: 1, source: 'next_step' as const, preview: 'Check CI after build' }] },
          }
        : {}),
      ...(idx === 6 ? { openQuestion: 12 } : {}),
      ...(idx === 4 || idx === 5
        ? {
            report: {
              seq: 10 + idx,
              at: 1_793_707_200_000,
              text: `Finished slice ${idx + 1}. `.repeat(20),
              result: { status: 'ok' as const, summary: `Completed slice ${idx + 1} with all tests green.`, artifacts: { prNumber: 590 + idx, files: [`src/server/feature-${idx + 1}.ts`, `tests/feature-${idx + 1}.test.ts`] } },
              review: { verdict: 'approve' as const, by: 'Lead', notes: 'Clean diff and tests pass.', at: 1_793_707_260_000 },
              images: [{ id: `img-${idx + 1}`, mime: 'image/png', bytes: 12345, createdAt: 1_793_707_200_000, label: 'proof.png' }],
            },
          }
        : {}),
      settled: idx === 4 || idx === 5 || idx === 8,
    };
    return base as unknown as TeamMember;
  });
  const events = Array.from({ length: 4 }, (_, idx) => ({
    seq: 20 + idx,
    kind: (idx === 0 ? 'report' : idx === 1 ? 'question' : idx === 2 ? 'pr' : 'done') as TeamEvent['kind'],
    worker: `sub-${idx + 1}`,
    name: `Worker${idx + 1}`,
    at: 1_793_707_200_000 + idx * 1000,
    text: `Update ${idx + 1} from worker ${idx + 1} with verification summary and next steps.`,
    result: idx === 0 ? { status: 'ok' as const, summary: 'All checks passed.', artifacts: { files: ['a.ts', 'b.ts'] } } : undefined,
    review: idx === 0 ? { verdict: 'approve' as const, by: 'Lead', notes: 'LGTM', at: 1_793_707_260_000 } : undefined,
    images: idx === 0 ? [{ id: 'img-1', mime: 'image/png', bytes: 12345, createdAt: 1_793_707_200_000, label: 'proof.png' }] : undefined,
  }));
  const compactWorkers = members.map((m) => compactWorker(m, 'floor', { detail: 'compact', imageOrigin: 'https://office.tail.ts.net:4600', linkBase: 'https://office.tail.ts.net:4600' }));
  const compactNews = events.map((e) => compactEvent(e, 'floor', { detail: 'compact', imageOrigin: 'https://office.tail.ts.net:4600' }));
  const prose = [...compactWorkers.map(compactWorkerText), ...compactNews.map(compactEventText), 'Cursor: team:floor:23'].join('\n');
  const structured = JSON.stringify({ workers: compactWorkers, news: compactNews, cursor: 'team:floor:23' });
  const combined = Buffer.byteLength(prose) + Buffer.byteLength(structured);
  assert.ok(combined < 8000, `10-worker default compact team_status must stay under 8 KB combined (got ${combined} B: ${Buffer.byteLength(prose)} B prose + ${Buffer.byteLength(structured)} B structured)`);
  void (assert.equal(compactWorkers[0].currentTool, undefined), assert.equal(compactWorkers[0].note, undefined), assert.equal(compactWorkers[0].areas, undefined), assert.equal(compactWorkers[0].cwd, undefined));
  void (assert.equal(compactWorkers[0].worktree, undefined), assert.equal(compactWorkers[0].deepLink, undefined), assert.equal(compactWorkers[7].queuedCount, 2));
  void (assert.equal(compactWorkers[7].queuedMessages, undefined), assert.equal((compactWorkers[7].modelStatus as { windows?: unknown })?.windows, undefined), assert.equal(compactWorkers[4].reviewVerdict, 'approve'));
  void (assert.equal(compactWorkers[4].review, undefined), assert.equal(compactWorkers[4].images, undefined), assert.equal(compactNews[0].imageCount, 1), assert.equal(compactNews[0].images, undefined));
  const r = await rig(t);
  await r.hire();
  const waitDefault = await r.call(r.lead, 'team_wait', { until: ['report'], timeoutSec: 1 });
  void (assert.equal(waitDefault.body.workers, undefined, 'team_wait omits workers by default'), assert.deepEqual(waitDefault.body.events, []), assert.deepEqual(waitDefault.body.questions, []));
  const waitWithWorkers = await r.call(r.lead, 'team_wait', { until: ['report'], timeoutSec: 1, sections: ['events', 'questions', 'workers'] });
  assert.equal(waitWithWorkers.body.workers.length, 1, 'team_wait includes workers when requested in sections');
});
