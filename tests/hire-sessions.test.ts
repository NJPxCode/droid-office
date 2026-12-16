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
  const expected = { id, cwd, updatedAt: at, title: 'Fix the checkout', request: 'Fix the checkout', reply: 'Fixed it.' };
  assert.deepEqual(await sessions.list({ ...page, cwd }), { sessions: [expected], more: false });
  assert.deepEqual(await sessions.resolve(id), expected);
  assert.deepEqual(await sessions.list({ ...page, q: 'hidden' }), { sessions: [], more: false });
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
  assert.deepEqual(await sessions.list(page), { sessions: [], more: false });
});

test('only authenticated owner requests can read hire history; floor and global filters page after matching', async (t) => {
  const { sessions, add, home, dir } = await history(t);
  const rows = [message('user', 'Where is it?')];
  const other = await add(rows, { start: { cwd: '/other' }, at: 1600000000000 });
  for (let i = 0; i < 31; i++) await add(rows, { at: 1700000000000 + i * 1000 });
  const listing = t.mock.method(hireSessions, 'list', sessions.list.bind(sessions));
  const floors = new Map([['f', { dir: cwd }]]);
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
  assert.equal((await hit('floor=f', 'GET', 'anonymous')).status, 401);
  assert.equal((await hit('floor=f', 'POST')).status, 405);
  assert.equal((await hit('floor=missing&scope=all')).status, 404);
  for (const invalid of ['limit=0', 'limit=101', 'offset=-1', 'offset=0.5', 'scope=unknown']) assert.equal((await hit(`floor=f&${invalid}`)).status, 400);
  assert.equal(listing.mock.callCount(), 0);
  const first = await hit('floor=f');
  assert.equal(first.status, 200);
  assert.equal(first.body.sessions.length, 30);
  assert.equal(first.body.more, true);
  const next = await hit('floor=f&scope=floor&offset=30&limit=1');
  assert.equal(next.body.sessions.length, 1);
  assert.equal(next.body.more, false);
  assert.equal((await hit('floor=f&scope=floor&cwd=/other&q=other')).body.sessions.length, 0);
  for (const query of ['cwd=/other', 'q=other', 'offset=31']) {
    const result = await hit(`floor=f&scope=all&${query}`);
    assert.deepEqual(result.body, { sessions: [await sessions.resolve(other.id)], more: false });
  }
  const alias = path.join(home, 'checkout');
  await symlink(dir, alias);
  floors.set('linked', { dir: alias });
  const physical = await realpath(dir);
  await add(rows, { start: { cwd: physical } });
  await add(rows, { start: { cwd: path.join(physical, 'worktree') } });
  const linked = await hit('floor=linked');
  assert.deepEqual(
    linked.body.sessions.map((s: { cwd: string }) => s.cwd),
    [physical],
  );
  assert.equal(linked.body.sessions[0].onFloor, true);
});
