import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { HireSessions, hireSessions, resolveHireSession } from '../src/server/hire-sessions.js';
import { markGuest } from '../src/server/lan.js';
import { createHttpHandler } from '../src/server/server-runtime/http.js';

const message = (role: string, content: unknown, extra = {}) => ({ type: 'message', id: randomUUID(), message: { role, content, ...extra } });
const text = (text: string) => ({ type: 'text', text });
const page = { q: '', offset: 0, limit: 30 };
const cwd = '/gone/project';
async function history(t: TestContext) {
  const home = await mkdtemp(path.join(tmpdir(), 'hire-history-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = path.join(home, 'sessions');
  const dir = path.join(root, '-gone-project');
  await mkdir(dir, { recursive: true });
  const sessions = new HireSessions(root);
  async function add(rows: unknown[], options: { id?: string; start?: object; at?: number; folder?: string } = {}) {
    const { id = randomUUID(), start, at = Date.now(), folder = dir } = options;
    const file = path.join(folder, `${id}.jsonl`);
    const lines = [{ type: 'session_start', id, cwd, title: 'Bolt', ...start }, ...rows];
    await writeFile(file, `${lines.map((row) => JSON.stringify(row)).join('\n')}\n`);
    await utimes(file, new Date(at), new Date(at));
    return { id, file };
  }
  return { home, dir, root, sessions, add };
}

test('retains the opening human request and latest visible answer, not hidden text, office messages or tools', async (t) => {
  const { sessions, add } = await history(t);
  const id = randomUUID();
  const at = 1700000000000;
  await add(
    [
      message('user', [text('hidden')], { visibility: 'llm_only' }),
      message('user', 'hidden', { hookEventName: 'SessionStart' }),
      message('user', 'hidden', { userMessageSource: 'hidden-bookkeeping' }),
      message('user', 'Skill "test" activated', { visibility: 'user_only' }),
      message('user', 'Droid Office notice:\nLeave the shared checkout untouched.'),
      message('user', 'Droid Office delivery: handoff from a worker'),
      message('user', 'Droid Office role: a subagent'),
      message('user', [text('<system-reminder>hidden</system-reminder>Fix\n the'), text('checkout'), { type: 'image', source: { data: 'hidden' } }], { userMessageSource: 'cli_tui' }),
      message('assistant', 'Checking it now'),
      message('user', 'yes'),
      message('user', [{ type: 'tool_result', content: 'hidden'.repeat(100000) }]),
      message('assistant', [{ type: 'thinking', thinking: 'hidden' }, text('Fixed it.<system-notification>hidden</system-notification>'), { type: 'text', visibility: 'llm_only', text: 'hidden' }]),
      message('assistant', [{ type: 'tool_use', input: 'hidden' }]),
      message('assistant', 'hidden', { visibility: 'llm_only' }),
      { ...message('assistant', 'hidden'), hookStatus: 'success' },
      { type: 'agent_turn_outcome', reason: 'stop' },
    ],
    { id, at, start: { title: id } },
  );
  const expected = { id, cwd, cwdExists: false, updatedAt: at, title: 'Fix the checkout', request: 'Fix the checkout', reply: 'Fixed it.', outcome: 'Finished', tail: [{ role: 'assistant', text: 'Fixed it.' }] };
  assert.deepEqual(await sessions.list({ ...page, cwd }), { sessions: [expected], more: false, total: 1, matching: 1 });
  assert.deepEqual(await sessions.resolve(id), expected);
  assert.deepEqual(await sessions.list({ ...page, q: 'hidden' }), { sessions: [], more: false, total: 1, matching: 0 });
});

test('matches tokens across visible messages, title, summary and path, and refreshes uncached facts', async (t) => {
  const { sessions, add, home } = await history(t);
  const folder = path.join(home, 'sample-folder');
  await mkdir(folder);
  const timestamp = '2026-01-02T03:04:05.000Z';
  const { id } = await add(
    [
      { ...message('user', 'First request'), timestamp },
      message('assistant', 'Intermediate note'),
      message('user', 'Follow up', { userMessageSource: 'desktop' }),
      message('user', 'Droid Office delivery: hidden'),
      message('user', [{ type: 'tool_result', content: 'hidden' }]),
      message('assistant', [text('Final answer'), { type: 'thinking', thinking: 'hidden' }]),
      { type: 'agent_turn_outcome', reason: 'completed' },
    ],
    { start: { cwd: folder, title: 'Explicit title' } },
  );
  await add([message('user', 'First request')]);
  const workers = new Map([[id, { task: { name: 'Project', summary: 'Helpful description<system-reminder>hidden</system-reminder>' } }]]);
  const result = await sessions.list({ ...page, workers, q: 'FINAL  helpful\nfirst explicit intermediate folder Follow' });
  assert.equal(result.total, 2);
  assert.equal(result.matching, 1);
  const [s] = result.sessions;
  assert.equal(s.id, id);
  assert.equal(s.summary, 'Helpful description');
  assert.equal(s.request, 'First request');
  assert.equal(s.lastRequest, 'Follow up');
  assert.equal(s.reply, 'Final answer');
  assert.equal(s.startedAt, Date.parse(timestamp));
  assert.equal(s.messages, 4);
  assert.equal(s.outcome, 'Finished');
  assert.equal(s.cwdExists, true);
  assert.equal((await sessions.list({ ...page, workers, q: 'hidden' })).matching, 0);
  await rm(folder, { recursive: true });
  workers.set(id, { task: { name: 'Project', summary: 'Revised description' } });
  const [updated] = (await sessions.list({ ...page, workers, q: 'revised' })).sessions;
  assert.equal(updated.cwdExists, false);
  assert.equal(updated.summary, 'Revised description');
  assert.equal((await sessions.list({ ...page, q: 'helpful' })).matching, 0);
});

test('orders pages by the last visible activity, keeping only the last four texts in transcript order', async (t) => {
  const { sessions, add } = await history(t);
  const at = 1700000000000;
  const old = await add([{ ...message('user', 'Resynced'), timestamp: new Date(at).toISOString() }], { at: at + 3000 });
  const latest = await add(
    [
      message('user', 'First'),
      message('assistant', 'One'),
      message('assistant', 'Two'),
      message('user', [{ type: 'tool_result', content: 'hidden' }]),
      message('assistant', 'Three'),
      { ...message('user', 'Four'), timestamp: new Date(at + 2000).toISOString() },
      { ...message('assistant', 'hidden', { visibility: 'llm_only' }), timestamp: new Date(at + 5000).toISOString() },
    ],
    { at: at + 1000 },
  );
  const [first] = (await sessions.list({ ...page, library: true, limit: 1 })).sessions;
  assert.equal(first.id, latest.id);
  assert.equal(first.updatedAt, at + 2000);
  assert.deepEqual(first.tail, [
    { role: 'assistant', text: 'One' },
    { role: 'assistant', text: 'Two' },
    { role: 'assistant', text: 'Three' },
    { role: 'user', text: 'Four' },
  ]);
  assert.equal((await sessions.list({ ...page, library: true, limit: 1, offset: 1 })).sessions[0].id, old.id);
});

test('crew toggles explicit Office assignments and review briefs but never internal sessions or ordinary short prompts', async (t) => {
  const { sessions, add } = await history(t);
  const role = 'Droid Office role: Bolt, subagent of Byte (a worker, not the owner).';
  const office = await add([message('user', 'Droid Office notice: start'), message('user', [text(role)]), message('assistant', 'Subagent answer')]);
  const task = await add([message('user', '# Task Tool Invocation\nRun tests'), message('assistant', 'Ready')]);
  const review = await add([message('user', 'Review only. Do not edit, commit, push, comment on PRs, or start subagents.')]);
  const titled = await add([message('user', 'Check it')], { start: { title: 'Review only: selected files' } });
  const live = await add([message('user', 'Delegated')]);
  const short = await add([message('user', 'Hi')], { start: { cwd: '/tmp/test' } });
  const quote = await add([message('user', 'Explain the following'), message('user', role), message('assistant', 'Review only.')]);
  const internal = await add([message('user', 'Internal')], { start: { callingSessionId: randomUUID() } });
  const workers = new Map([[live.id, { lead: 'parent' }]]);
  const options = { ...page, library: true, workers };
  const main = await sessions.list(options);
  assert.equal(main.allCount, 2);
  assert.deepEqual(new Set(main.sessions.map((s) => s.id)), new Set([short.id, quote.id]));
  const all = await sessions.list({ ...options, crew: true });
  assert.equal(all.allCount, 7);
  assert.deepEqual(new Set(all.sessions.filter((s) => s.crew).map((s) => s.id)), new Set([office.id, task.id, review.id, titled.id, live.id]));
  assert.deepEqual(all.sessions.find((s) => s.id === office.id)?.tail, [{ role: 'assistant', text: 'Subagent answer' }]);
  assert.equal(await sessions.resolve(internal.id), undefined);
  assert.equal((await sessions.resolve(office.id))?.crew, true);
  assert.equal((await sessions.list(options)).allCount, 2);
});

test('only reports an explicit outcome for the latest turn and counts intact transcripts', async (t) => {
  const { sessions, add } = await history(t);
  const { file } = await add([message('user', 'Start here'), { type: 'agent_turn_outcome', reason: 'cancelled' }]);
  const latest = async () => (await sessions.list(page)).sessions[0];
  assert.equal((await latest()).outcome, 'You stopped it');
  await appendFile(file, `${JSON.stringify(message('assistant', [{ type: 'tool_use', name: 'Read' }]))}\n`);
  assert.equal((await latest()).outcome, undefined);
  await appendFile(file, `${JSON.stringify({ type: 'agent_turn_outcome', reason: 'completed' })}\n`);
  await appendFile(file, `${JSON.stringify(message('user', 'Continue'))}\n`);
  const active = await latest();
  assert.equal(active.outcome, undefined);
  assert.equal(active.messages, 2);
  assert.equal(active.lastRequest, 'Continue');
  for (const [reason, expected] of [
    ['process_exit', 'Left mid-task'],
    ['unknown', undefined],
  ]) {
    await appendFile(file, `${JSON.stringify({ type: 'agent_turn_outcome', reason })}\n`);
    assert.equal((await latest()).outcome, expected);
  }
  await appendFile(file, '{"type":');
  assert.equal((await latest()).messages, undefined);
});

test('searches only complete records in the bounded head and tail without claiming an exact count', async (t) => {
  const { sessions, add } = await history(t);
  const gap = message('user', [{ type: 'tool_result', content: 'x'.repeat(150000) }]);
  await add([message('user', 'Opening'), { type: 'agent_turn_outcome', reason: 'completed' }, gap, message('user', 'Outside windows'), gap, message('user', 'Latest'), message('assistant', 'Answer')]);
  const [s] = (await sessions.list({ ...page, q: 'opening latest answer' })).sessions;
  assert.equal(s.request, 'Opening');
  assert.equal(s.lastRequest, 'Latest');
  assert.equal(s.messages, undefined);
  assert.equal(s.outcome, undefined);
  assert.equal((await sessions.list({ ...page, q: 'outside' })).matching, 0);
});

test('shows the task instead of a generated worker name or clipped title without replacing an explicit title', async (t) => {
  const { sessions, add } = await history(t);
  const rows = [message('user', '/full-stop Check the open pull requests'), message('assistant', 'Merged [the fix](https://example.org/pr/1).')];
  for (const title of ['Byte', 'Check the open', 'New Session']) {
    const { id } = await add(rows, { start: { title } });
    const session = await sessions.resolve(id);
    assert.equal(session?.title, 'Check the open pull requests');
    assert.equal(session.reply, 'Merged the fix.');
  }
  const manual = await add(rows, { start: { title: 'Byte', isSessionTitleManuallySet: true } });
  assert.equal((await sessions.resolve(manual.id))?.title, 'Byte');
});

test('matches exact header cwd, searches across older pages and refreshes after append or deletion', async (t) => {
  const { sessions, add } = await history(t);
  const at = 1700000000000;
  const old = await add([message('user', 'Find old records'), message('assistant', 'Unique result')], { at, start: { title: 'Long title '.repeat(500) } });
  const newest = await add([message('user', 'New question')], { at: at + 1000 });
  const elsewhere = await add([message('user', 'Other project')], { start: { cwd: '/gone-project', title: 'Earlier work' }, at: at + 2000 });
  const first = await sessions.list({ ...page, cwd, limit: 1 });
  assert.equal(first.more, true);
  assert.deepEqual(
    first.sessions.map((s) => s.id),
    [newest.id],
  );
  const second = await sessions.list({ ...page, cwd, limit: 1, offset: 1 });
  assert.equal(second.more, false);
  assert.deepEqual(
    second.sessions.map((s) => s.id),
    [old.id],
  );
  for (const q of ['UNIQUE  result', 'old records']) assert.equal((await sessions.list({ ...page, q, limit: 1 })).sessions[0].id, old.id);
  for (const q of ['gone-project', 'Earlier work']) assert.equal((await sessions.list({ ...page, q })).sessions[0].id, elsewhere.id);
  await appendFile(old.file, `broken line\n${JSON.stringify(message('assistant', 'Updated result'))}\n{"type":`);
  const changed = await sessions.list(page);
  assert.equal(changed.sessions[0].id, old.id);
  assert.equal(changed.sessions[0].reply, 'Updated result');
  await rm(old.file);
  assert.equal(await sessions.resolve(old.id), undefined);
  assert.equal((await sessions.list(page)).sessions.length, 2);
});

test('resolving a hire after opening the picker checks for newer copies of the same session', async (t) => {
  const { sessions, root, add } = await history(t);
  const first = await add([message('user', 'First request')], { at: 1000 });
  await sessions.list(page);
  const folder = path.join(root, 'second');
  await mkdir(folder);
  const next = await add([message('user', 'Second request')], { id: first.id, folder, at: 2000 });
  assert.equal((await sessions.resolve(first.id))?.request, 'Second request');
  await rm(next.file);
  assert.equal((await sessions.resolve(first.id))?.request, 'First request');
});

test('rejects malformed or internal history, traversal and symlinks, including after caching', async (t) => {
  const { sessions, home, dir, root, add } = await history(t);
  const rows = [message('user', 'Local task')];
  const valid = await add(rows);
  assert.ok(await sessions.resolve(valid.id));
  assert.equal((await sessions.list(page)).sessions.length, 1);
  await rm(valid.file);
  const outside = path.join(home, 'outside');
  await mkdir(outside);
  const external = await add(rows, { folder: outside, id: valid.id });
  await symlink(external.file, valid.file);
  await symlink(outside, path.join(root, 'linked'));
  await symlink(outside, path.join(home, 'linked-root'));
  assert.equal(await new HireSessions(path.join(home, 'linked-root')).resolve(valid.id), undefined);
  for (const id of ['../outside', '', `${valid.id}.jsonl`, 'worker-name', external.file]) assert.equal(await resolveHireSession(id), undefined);
  await add(rows, { id: 'arbitrary' });
  await add([]);
  for (const start of [{ id: randomUUID() }, { type: 'message' }, { cwd: '../other' }, { callingSessionId: randomUUID() }]) await add(rows, { start });
  await writeFile(path.join(dir, `${randomUUID()}.jsonl`), 'bad json\n');
  assert.equal(await sessions.resolve(valid.id), undefined);
  assert.deepEqual(await sessions.list(page), { sessions: [], more: false, total: 0, matching: 0 });
});

test('only authenticated owner requests can read hire history; floor and global filters page after matching', async (t) => {
  const { sessions, add, home, dir } = await history(t);
  const rows = [message('user', 'Where is it?')];
  const other = await add(rows, { start: { cwd: '/other' }, at: 1600000000000 });
  for (let i = 0; i < 31; i++) await add(rows, { at: 1700000000000 + i * 1000 });
  const listing = t.mock.method(hireSessions, 'list', sessions.list.bind(sessions));
  const workers = { list: () => [{ sessionId: other.id, task: { summary: 'Recorded summary' } }] };
  const floors = new Map([['f', { dir: cwd, workers }]]);
  const handler = createHttpHandler({
    cfg: {},
    companion: { on: true },
    floors,
    access: (req: IncomingMessage) => ({ ok: req.headers.authorization === 'owner' }),
    refuseHttp: (res: ServerResponse) => res.writeHead(401).end(),
  } as never);
  async function hit(query: string, method = 'GET', who = 'owner') {
    const req = { method, url: `/api/hire/sessions?${query}`, headers: { authorization: who === 'anonymous' ? '' : 'owner' } } as IncomingMessage;
    if (who === 'guest') markGuest(req);
    let status = 0;
    let body = '';
    await handler(req, {
      writeHead(code: number) {
        status = code;
        return this;
      },
      end(data: string) {
        body = data;
      },
    } as unknown as ServerResponse);
    return { status, body: body && JSON.parse(body) };
  }
  assert.equal((await hit('floor=f', 'GET', 'guest')).status, 404);
  assert.equal((await hit('floor=f&library=1&crew=1', 'GET', 'guest')).status, 404);
  assert.equal((await hit('floor=f', 'GET', 'anonymous')).status, 401);
  assert.equal((await hit('floor=f', 'POST')).status, 405);
  assert.equal((await hit('floor=missing&scope=all')).status, 404);
  for (const invalid of ['limit=0', 'limit=101', 'offset=-1', 'offset=0.5', 'scope=unknown']) assert.equal((await hit(`floor=f&${invalid}`)).status, 400);
  assert.equal(listing.mock.callCount(), 0);
  const recent = await hit('floor=f&limit=2');
  assert.equal(recent.body.sessions.length, 2);
  assert.equal(recent.body.more, true);
  assert.equal(recent.body.total, undefined);
  const first = await hit('floor=f');
  assert.equal(first.status, 200);
  assert.equal(first.body.sessions.length, 30);
  assert.equal(first.body.more, true);
  assert.equal(first.body.total, 31);
  assert.equal(first.body.matching, 31);
  const next = await hit('floor=f&scope=floor&offset=30&limit=1');
  assert.equal(next.body.sessions.length, 1);
  assert.equal(next.body.more, false);
  assert.equal(next.body.matching, 31);
  assert.equal((await hit('floor=f&scope=floor&cwd=/other&q=other')).body.sessions.length, 0);
  for (const [query, total, matching] of [
    ['cwd=/other', 1, 1],
    ['q=other', 32, 1],
    ['q=recorded+Where', 32, 1],
    ['offset=31', 32, 32],
  ]) {
    const result = await hit(`floor=f&scope=all&${query}`);
    assert.deepEqual(result.body, { sessions: [{ ...(await sessions.resolve(other.id)), summary: 'Recorded summary' }], more: false, total, matching });
  }
  const alias = path.join(home, 'checkout');
  await symlink(dir, alias);
  floors.set('linked', { dir: alias, workers });
  const physical = await realpath(dir);
  await add(rows, { start: { cwd: physical } });
  const worktree = await add(rows, { start: { cwd: path.join(physical, '.droid-office', 'worktrees', 'branch') } });
  const linked = await hit('floor=linked');
  assert.deepEqual(
    linked.body.sessions.map((s: { cwd: string }) => s.cwd),
    [physical],
  );
  assert.equal(linked.body.sessions[0].onFloor, true);
  assert.equal(linked.body.total, 1);
  const everywhere = await hit('floor=linked&scope=all&q=worktrees+branch');
  assert.equal(everywhere.body.total, 34);
  assert.equal(everywhere.body.matching, 1);
  assert.equal(everywhere.body.sessions[0].id, worktree.id);
  const crew = await add([message('user', 'Review only. Do not edit.')], { start: { cwd: physical } });
  await add(rows, { start: { cwd: alias } });
  const library = (await hit('floor=linked&library=1&limit=2')).body;
  assert.equal(library.total, 2);
  assert.equal(library.matching, 2);
  assert.equal(library.allCount, 35);
  const folders = library.folders as { cwd: string; count: number; onFloor?: boolean }[];
  assert.deepEqual(new Set(folders.filter((f) => f.onFloor).map((f) => f.cwd)), new Set([alias, physical]));
  assert.equal(
    folders.reduce((sum, f) => sum + f.count, 0),
    35,
  );
  assert.equal(folders.find((f) => f.cwd === cwd)?.count, 31);
  const fromAnotherFloor = (await hit(`floor=f&library=1&scope=all&cwd=${encodeURIComponent(alias)}`)).body;
  assert.equal(fromAnotherFloor.aliases[physical], alias);
  assert.equal(fromAnotherFloor.total, 2);
  assert.deepEqual(new Set(fromAnotherFloor.sessions.map((s: { cwd: string }) => s.cwd)), new Set([alias, physical]));
  const filtered = (await hit('floor=linked&library=1&scope=all&cwd=/other&q=missing&offset=5')).body;
  assert.equal(filtered.total, 1);
  assert.equal(filtered.matching, 0);
  assert.equal(filtered.allCount, 35);
  assert.deepEqual(filtered.folders, folders);
  const withCrew = (await hit('floor=linked&library=1&crew=1&q=review')).body;
  assert.equal(withCrew.total, 3);
  assert.equal(withCrew.matching, 1);
  assert.equal(withCrew.allCount, 36);
  assert.equal(withCrew.sessions[0].id, crew.id);
  assert.equal(withCrew.folders.find((f: { cwd: string }) => f.cwd === physical).count, 2);
  const plain = (await hit('floor=linked&limit=2')).body;
  assert.equal(plain.more, false);
  assert.equal(plain.folders, undefined);
  assert.equal(plain.allCount, undefined);
});
