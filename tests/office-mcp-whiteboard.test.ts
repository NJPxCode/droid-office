import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import Ajv from 'ajv';
import { Answers } from '../src/server/answers.js';
import type { Floor } from '../src/server/floor.js';
import { OfficePrompts } from '../src/server/prompts.js';
import { createWhiteboardRuntime } from '../src/server/server-runtime/whiteboard.js';
import { startAgentEvents } from '../src/server/server-runtime/agent-events.js';
import { browserStatus, closeBrowser, launchBrowser, newIsolatedContext } from '../src/server/whiteboard-browser.js';
import { AppPreviews } from '../src/server/whiteboard/preview.js';
import { closedUnionAt, createOfficeMcp, OFFICE_MCP_PATH, OFFICE_MCP_WORKER_HEADER, type OfficeMcpDeps, type OfficeMcpFloor } from '../src/server/office-mcp/index.js';
import { Team, type TeamWorkers } from '../src/server/team.js';
import { Visits } from '../src/server/visits.js';
import { WhiteboardStore, type CardRenders, type PinnedCard, type RenderImage, type RenderOutcome, type WhiteboardRenderer } from '../src/server/whiteboard.js';
import type { RemoteOffice } from '../src/server/remote-office.js';
import type { AppBuildOptions } from '../src/server/whiteboard-apps.js';
import { stubTemplate } from './helpers/app-stub.js';
import { SUBAGENT_DEFAULTS, type WorkerInfo } from '../src/shared/protocol.js';
import { OWNER, OWNER_AUTHOR, cardFormat, findCard, readPoint, type Op } from '../src/shared/whiteboard.js';
import { buttonAuthor } from '../src/shared/whiteboard-ping.js';
import type { ReadOut } from '../src/server/whiteboard-agent.js';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const TOOL_NAMES = ['whiteboard_apply', 'whiteboard_card', 'whiteboard_marks', 'whiteboard_read', 'whiteboard_state'];
class Renderer implements WhiteboardRenderer {
  available = true;
  failed = new Set<string>();
  throwing = false;
  images = new Map<string, RenderImage>();
  during?: () => void;
  gate?: Promise<void>;
  after?: () => void;
  status() {
    return this.available ? { available: true } : { available: false, reason: 'no browser' };
  }
  async render(pin: PinnedCard): Promise<RenderOutcome> {
    if (this.throwing) throw new Error('private renderer failure');
    void (this.during?.(), await this.gate);
    if (this.failed.has(pin.card.id)) return { ok: false, error: 'the page crashed' };
    const image: RenderImage = { key: pin.key, rev: pin.rev, at: Date.now() - 5, width: 1280, height: 40, tileHeight: 20, tiles: [PNG, PNG], capped: { capPx: 40 } };
    return this.images.set(pin.card.id, image), queueMicrotask(() => this.after?.()), { ok: true, image };
  }
  changed() {}
  latest(id: string): CardRenders {
    return { image: this.images.get(id) };
  }
  forget(id: string) {
    this.images.delete(id);
  }
  stop() {}
}
async function rig(t: { after(fn: () => void | Promise<void>): void }, building = false, opts: { apps?: AppBuildOptions; queuePresent?: OfficeMcpDeps['queuePresent'] } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-mcp-whiteboard-'));
  const cwd = path.join(dir, '.droid-office', 'worktrees', 'sub');
  mkdirSync(cwd, { recursive: true });
  const settings = { ...SUBAGENT_DEFAULTS };
  const worker = (id: string, extra: Partial<WorkerInfo> = {}): WorkerInfo => ({
    id,
    name: id,
    kind: 'agent',
    deskId: 'desk-1',
    color: '#ff8800',
    status: 'idle',
    acked: true,
    createdBy: 'test',
    createdAt: 1,
    cols: 100,
    rows: 30,
    open: false,
    ...extra,
  });
  const people = [worker('lead'), worker('sub', { lead: 'lead', worktree: { path: path.relative(dir, cwd), branch: 'office/sub', base: 'abc' } })];
  const workers: TeamWorkers & OfficeMcpFloor['workers'] = {
    list: () => people,
    get: (id) => people.find((person) => person.id === id),
    authenticate: (id, token) => (token === `token-${id}` ? people.find((person) => person.id === id) : undefined),
    officeDefault: undefined,
    deskOccupied: () => false,
    hire: () => 'not used',
    prompt: () => undefined,
    resume: () => undefined,
    kill: async () => ({}),
    tail: () => '',
    setTask() {},
  };
  const team = new Team(workers, { dataDir: dir, dir, git: true, settings: () => settings, toast() {} });
  const visits = new Visits({ ...workers, cancelTurn: () => false, turnScreen: () => undefined }, { on: () => settings.visits, emit() {} });
  const renderer = new Renderer();
  const store = new WhiteboardStore(dir, { renderer, readers: () => [OWNER, ...people.map((person) => person.id)], ...(opts.apps ? { apps: opts.apps } : {}) });
  store.start();
  const floor: OfficeMcpFloor = { id: 'floor', name: 'Main', dir, workers, team, visits, whiteboard: store };
  const otherDir = path.join(dir, 'other');
  mkdirSync(otherDir);
  const otherStore = new WhiteboardStore(otherDir, { renderer: new Renderer() });
  otherStore.start();
  const floors = [
    { ...floor, def: { name: 'Main' } },
    { ...floor, id: 'other', dir: otherDir, def: { name: 'Main' }, whiteboard: otherStore },
  ];
  const orchestrator = worker('orchestrator', { name: 'Orchestrator', deskId: '' });
  const remote = building ? ({ floors: () => floors, store: { isGrokBot: () => false } } as unknown as RemoteOffice) : undefined;
  const { hookServer: http, hookPort, setOfficeMcp } = await startAgentEvents({ dataDir: dir, workersOf: () => undefined, notifyWorker() {} });
  const hookUrl = `http://127.0.0.1:${hookPort}`;
  const mcp = createOfficeMcp({
    hookUrl,
    answers: new Answers(),
    settings: () => settings,
    floor: (id) => (workers.get(id) ? floor : undefined),
    remote,
    orchestrator: building ? { cwd, authenticate: (id, token) => (id === 'orchestrator' && token === 'token-orchestrator' ? orchestrator : undefined) } : undefined,
    queuePresent: opts.queuePresent,
  });
  setOfficeMcp(mcp);
  const clients: Client[] = [];
  t.after(async () => {
    void (await Promise.all(clients.map((client) => client.close())), http.closeAllConnections(), await new Promise<void>((resolve) => http.close(() => resolve())), team.stop(), visits.stop(), store.stop());
    void (otherStore.stop(), rmSync(dir, { recursive: true, force: true }));
  });
  const connect = async (id: string) => {
    const client = new Client({ name: 'whiteboard-test', version: '1.0.0' });
    clients.push(client);
    return await client.connect(new StreamableHTTPClientTransport(new URL(OFFICE_MCP_PATH, hookUrl), { requestInit: { headers: { [OFFICE_MCP_WORKER_HEADER]: id, Authorization: `Bearer token-${id}` } } })), client;
  };
  const client = await connect('sub');
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  const ok = async (name: string, args: Record<string, unknown>) => {
    const result = await call(name, args);
    return assert.notEqual(result.isError, true, JSON.stringify(result)), result.structuredContent!;
  };
  const cardFiles = path.join(cwd, '.droid-office', 'cards', 'sub');
  let fileSeq = 0;
  const card = (title = 'Plan', source: Record<string, unknown> = { markdown: '# Plan\n\nBody\n' }) => {
    if (typeof source.html === 'string' || typeof source.markdown === 'string') {
      mkdirSync(cardFiles, { recursive: true });
      const file = path.join(cardFiles, `card-${++fileSeq}.${typeof source.html === 'string' ? 'html' : 'md'}`);
      void (writeFileSync(file, String(source.html ?? source.markdown)), (source = { path: file }));
    }
    return ok('whiteboard_card', { action: 'create', title, source });
  };
  const owner = (...ops: Op[]) => {
    const result = store.apply({ epoch: store.issueEpoch(), seq: 1, ops }, OWNER_AUTHOR, 'window');
    assert.equal(result.kind, 'ack', JSON.stringify(result));
  };
  const url = new URL(OFFICE_MCP_PATH, hookUrl);
  return { dir, cwd, url, client, connect, call, ok, card, owner, store, otherStore, floors, renderer, people };
}
const textOf = (result: { content: unknown }) =>
  (result.content as { type: string; text?: string }[])
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n');
const readOf = (value: unknown) => value as ReadOut;

test('both lead and subagent discover all six Whiteboard tools', async (t) => {
  const r = await rig(t);
  const lead = await r.connect('lead');
  for (const client of [lead, r.client])
    assert.deepEqual(
      (await client.listTools()).tools
        .map((tool) => tool.name)
        .filter((name) => name.startsWith('whiteboard_'))
        .sort(),
      TOOL_NAMES,
    );
});
test('the Orchestrator writes to the selected floor through every Whiteboard tool', async (t) => {
  const r = await rig(t, true);
  const client = await r.connect('orchestrator');
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  const ok = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await call(name, args);
    return assert.notEqual(result.isError, true, JSON.stringify(result)), result.structuredContent!;
  };
  assert.deepEqual(
    (await client.listTools()).tools
      .map((tool) => tool.name)
      .filter((name) => name.startsWith('whiteboard_'))
      .sort(),
    TOOL_NAMES,
  );
  for (const floor of [undefined, 'Main', 'missing']) {
    const result = await call('whiteboard_card', { floor, action: 'create', card: 'bad', title: 'Bad', source: { canvas: true } });
    assert.equal(result.isError, true, String(floor));
  }
  for (const [name, args] of [
    ['whiteboard_state', { card: 'bad', op: 'set', value: {} }],
    ['whiteboard_marks', { card: 'bad', kind: 'sticky', op: 'add', text: 'Bad' }],
    ['whiteboard_apply', { ops: [{ op: 'card.create', card: 'bad', kind: 'canvas', title: 'Bad' }] }],
  ] as const) {
    assert.equal((await call(name, args)).isError, true, `${name} needs an unambiguous floor`);
    assert.equal((await r.call(name, { ...args, floor: 'other' })).isError, true, `${name} cannot reach another floor from a desk`);
  }
  void (assert.equal(r.store.board.cards.length, 0), assert.equal(r.otherStore.board.cards.length, 0), writeFileSync(path.join(r.cwd, 'plan.md'), '# From scratch folder\n'));
  void (await ok('whiteboard_card', { floor: 'other', action: 'create', card: 'plan', source: { path: 'plan.md' }, show: true }), assert.equal(r.otherStore.board.cards[0].title, 'From scratch folder'));
  void (assert.equal(r.store.board.cards.length, 0), await ok('whiteboard_card', { floor: r.floors[1].dir, action: 'update', card: 'plan', title: 'Revised' }));
  await ok('whiteboard_state', { floor: 'other', card: 'plan', op: 'set', path: 'fields.answer', value: 'yes' });
  assert.equal((readOf(await ok('whiteboard_read', { floor: 'other', cards: ['plan'], peek: true })).cards[0].state as { fields?: { answer?: string } }).fields?.answer, 'yes');
  await ok('whiteboard_marks', { floor: 'other', card: 'plan', kind: 'sticky', op: 'add', text: 'Feedback', anchor: { at: { x: 10, y: 20 } } });
  void (await ok('whiteboard_apply', { floor: 'other', ops: [{ op: 'card.title', card: 'plan', title: 'Batch' }] }), assert.equal(r.otherStore.board.cards[0].title, 'Batch'));
  assert.equal(readOf(await ok('whiteboard_read', { floor: 'other' })).cards[0].id, 'plan');
  const refused = await r.call('whiteboard_card', { floor: 'other', action: 'create', title: 'No', source: { canvas: true } });
  void (assert.equal(refused.isError, true, 'floor workers cannot write to a different floor'), await ok('whiteboard_card', { floor: 'other', action: 'remove', card: 'plan' }));
  void (assert.equal(r.otherStore.board.cards.length, 0), r.floors.splice(1), await ok('whiteboard_card', { action: 'create', card: 'single', title: 'Single floor', source: { canvas: true } }));
  void (assert.equal(r.store.board.cards[0].id, 'single'), r.floors.splice(0), assert.equal((await call('whiteboard_apply', { ops: [] })).isError, true));
});
test('reads move only returned read points, preserve full feedback, and sanitize text but not exact JSON', async (t) => {
  const r = await rig(t);
  const a = (await r.card()).card as string;
  const b = (await r.card()).card as string;
  r.owner(
    { op: 'card.title', card: a, title: 'Pi\x1b]0;owned\x07xel' },
    { op: 'state.set', card: a, path: ['fields', 'email'], value: 'owner@example.com' },
    { op: 'sticky.add', card: a, id: 'note', anchor: { kind: 'point', point: { x: 10, y: 20 } }, text: 'feedback\nsecond\x1b\x07 line' },
    { op: 'card.title', card: b, title: 'Other card' },
  );
  const before = r.store.board.rev;
  const result = await r.call('whiteboard_read', { cards: [a, a, 'unknown'] });
  assert.equal(result.isError, undefined);
  const out = readOf(result.structuredContent);
  void (assert.equal(out.rev, before), assert.deepEqual(out.returned, [a]), assert.deepEqual(out.unknown, ['unknown']), assert.equal(out.cards[0].changed, true));
  void (assert.equal(out.cards[0].title, 'Pi\x1b]0;owned\x07xel'), assert.match(textOf(result), /CHANGED/), assert.match(textOf(result), /Pi\\u001b]0;owned\\u0007xel/), assert.ok(!textOf(result).includes('\x1b')));
  void (assert.match(textOf(result), /owner@example.com/), assert.match(textOf(result), /feedback\nsecond line/), assert.match(textOf(result), /# Plan/));
  void (assert.equal(readPoint(r.store.board, 'sub', a), before), assert.equal(readPoint(r.store.board, 'sub', b), 0), assert.equal(readPoint(r.store.board, 'lead', a), 0));
  const again = readOf(await r.ok('whiteboard_read', { json: true }));
  void (assert.equal(again.cards.find((card) => card.id === a)?.changed, false), assert.equal(again.cards.find((card) => card.id === b)?.changed, true));
  const json = await r.call('whiteboard_read', { cards: [a], json: true });
  void (assert.equal(JSON.parse(textOf(json)).cards[0].title, 'Pi\x1b]0;owned\x07xel'), r.owner({ op: 'sticky.rm', card: a, id: 'note' }, { op: 'card.rm', card: b }));
  const removed = readOf(await r.ok('whiteboard_read', {}));
  void (assert.equal(removed.cards[0].removed[0].id, 'note'), assert.deepEqual(removed.returned, [a, b]), assert.equal(readPoint(r.store.board, 'sub', b), removed.rev));
});
test('a card ping previews the latest unread comment and never broadens a stale target to the grid', async (t) => {
  const r = await rig(t);
  const card = (await r.card('Draft')).card as string;
  const anchor = { kind: 'point', point: { x: 10, y: 20 } } as const;
  r.owner({ op: 'comment.add', card, thread: 't1', message: 'm1', anchor, text: 'First' });
  const text = `${'New ```\x1b[31m'.padEnd(399, 'x')}\u{1f4ac}tail`;
  r.owner({ op: 'comment.add', card, thread: 't2', message: 'm2', anchor, text });
  const sent: string[] = [];
  const floor = { ...r.floors[0], everyone: () => r.people, workers: { prompt: (_: string, text: string) => void sent.push(text) } } as unknown as Floor;
  const runtime = createWhiteboardRuntime({ floors: new Map([[floor.id, floor]]), prompts: new OfficePrompts(r.dir, () => {}), sendTo() {}, warn() {}, sees: () => true });
  const ping = (target?: { floor: string; id: string }) => runtime.pingWorker({} as never, { t: 'whiteboard.ping', worker: 'sub', card: target });
  const target = { floor: floor.id, id: card };
  void (ping(target), r.owner({ op: 'comment.resolve', card, thread: 't2' }), ping(target), assert.match(sent[1], /t2\/m2.*resolved/));
  void (assert.match(sent[0], /````text\nTitle: Draft\nLatest unread comment \(t2\/m2\): New ```.*\u{1f4ac}…\n````/u), assert.doesNotMatch(sent[0], /First|\x1b|tail/));
  void (assert.ok(sent[0].includes(JSON.stringify({ cards: [card], feedbackOnly: true }))), assert.equal(readPoint(r.store.board, 'sub', card), 0), await r.ok('whiteboard_read', { cards: [card], feedbackOnly: true }));
  void (ping(target), assert.doesNotMatch(sent[2], /Latest unread comment/), ping({ ...target, floor: 'other' }), r.owner({ op: 'card.rm', card }), ping(target), assert.equal(sent.length, 3), ping());
  assert.match(sent[3], /from the Whiteboard\.\nCall `whiteboard_read`/);
});
test('a card ping can read just new feedback without loading the page or clearing other cards', async (t) => {
  const r = await rig(t);
  const card = (await r.card()).card as string;
  const other = (await r.card()).card as string;
  const anchor = { kind: 'point', point: { x: 10, y: 20 } } as const;
  r.owner(
    { op: 'comment.add', card, thread: 't1', message: 'm1', anchor, text: 'Old comment' },
    { op: 'sticky.add', card, id: 'note', anchor, text: 'Old note' },
    { op: 'state.set', card, path: ['fields', 'old'], value: 'old field' },
    { op: 'card.title', card: other, title: 'Unrelated' },
  );
  await r.ok('whiteboard_read', { cards: [card] });
  r.owner({ op: 'comment.reply', card, thread: 't1', message: 'm2', text: 'What changed?' }, { op: 'state.set', card, path: ['fields', 'decision'], value: false });
  const rev = r.store.board.rev;
  const args = { cards: [card], feedbackOnly: true };
  const result = await r.call('whiteboard_read', args);
  void (assert.match(textOf(result), /What changed\?/), assert.doesNotMatch(textOf(result), /Old comment|Old note|old field|Unrelated|HTML:|Page:|Files:/));
  const [feedback] = readOf(result.structuredContent).cards;
  void (assert.equal(feedback.content, undefined),
  assert.deepEqual(feedback.state, { fields: { decision: false } }),
  assert.deepEqual(
    feedback.threads[0].messages.map((m) => m.id),
    ['m2'],
  ));
  void (assert.equal(readPoint(r.store.board, 'sub', card), rev), assert.equal(readPoint(r.store.board, 'sub', other), 0));
  assert.doesNotMatch(textOf(await r.call('whiteboard_read', { ...args, peek: true })), /What changed\?/);
  r.owner({ op: 'comment.edit', card, thread: 't1', message: 'm1', text: 'Edited' }, { op: 'sticky.edit', card, id: 'note', text: 'New note' });
  void (assert.match(textOf(await r.call('whiteboard_read', { ...args, peek: true })), /Edited[\s\S]*New note/), assert.equal(readPoint(r.store.board, 'sub', card), rev));
});
test('PNG reads return labeled MCP images for snapshot tiles, no duplicated base64, and snapshot freshness', async (t) => {
  const r = await rig(t);
  const card = (await r.card()).card as string;
  r.owner({ op: 'state.set', card, path: ['choice'], value: 'a' });
  const snapshot = r.store.board.rev;
  r.renderer.during = () => r.owner({ op: 'state.set', card, path: ['choice'], value: 'b' });
  const result = await r.call('whiteboard_read', { cards: [card], png: true });
  const items = result.content as { type: string; data?: string; text?: string; mimeType?: string }[];
  const images = items.filter((item) => item.type === 'image');
  void (assert.equal(images.length, 2),
  assert.deepEqual(
    images.map((image) => image.mimeType),
    ['image/png', 'image/png'],
  ),
  assert.ok(images.every((image) => Buffer.from(image.data!, 'base64').equals(PNG))));
  void (assert.match(textOf(result), /PNG tile 1\/2/), assert.match(textOf(result), /card changed since snapshot/));
  const out = result.structuredContent as { rev: number; cards: { state: { choice: string }; png: { current: boolean; tileCount: number; tiles?: unknown; capped: { capPx: number } } }[] };
  void (assert.equal(out.rev, snapshot), assert.equal(out.cards[0].state.choice, 'a'), assert.equal(out.cards[0].png.current, false), assert.equal(out.cards[0].png.tileCount, 2));
  void (assert.equal(out.cards[0].png.tiles, undefined), assert.equal(out.cards[0].png.capped.capPx, 40), assert.equal(readPoint(r.store.board, 'sub', card), snapshot));
  assert.equal(readOf(await r.ok('whiteboard_read', { cards: [card] })).cards[0].changed, true);
});
test('card sources load from the calling worktree as live links, preserve assets and marks, and support canvas/image/show', async (t) => {
  const r = await rig(t, false, { apps: { enabled: () => false } });
  void (writeFileSync(path.join(r.cwd, 'plan.html'), '<link rel="stylesheet" href="style.css"><h1>Worktree</h1><img src="../outside.png">'), writeFileSync(path.join(r.dir, 'plan.html'), '<h1>Wrong working folder</h1>'));
  void (writeFileSync(path.join(r.cwd, 'style.css'), 'h1 { color: teal }'), writeFileSync(path.join(r.cwd, 'shot.png'), PNG));
  const created = await r.call('whiteboard_card', { action: 'create', title: 'Plan', source: { path: 'plan.html' } });
  const card = created.structuredContent!.card as string;
  void (assert.equal(created.structuredContent!.path, path.join(r.cwd, 'plan.html')), assert.match(textOf(created), new RegExp(`File: ${path.join(r.cwd, 'plan.html').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)));
  const stored = findCard(r.store.board, card)!;
  void (assert.equal(stored.link?.path, path.join(r.cwd, 'plan.html')), assert.match(r.store.readBlob(stored.content!.files['plan.html'].hash)!.toString(), /Worktree/), assert.ok(stored.content!.files['style.css']));
  assert.match(textOf(created), /Not collected: \.\.\/outside.png/);
  const sticky = await r.ok('whiteboard_marks', { card, kind: 'sticky', op: 'add', text: 'Keep this' });
  const withSource = await r.call('whiteboard_card', { action: 'update', card, title: 'Renamed', source: { path: 'plan.html' } });
  void (assert.equal(withSource.isError, true), assert.match(textOf(withSource), /title only\. Edit .*plan\.html/), await r.ok('whiteboard_card', { action: 'update', card, title: 'Renamed' }));
  void (assert.equal(findCard(r.store.board, card)!.stickies[0].id, sticky.id), assert.equal(findCard(r.store.board, card)!.title, 'Renamed'));
  const canvas = await r.card('Canvas', { canvas: true });
  assert.equal(findCard(r.store.board, canvas.card as string)!.kind, 'canvas');
  const image = await r.card('Screenshot', { path: 'shot.png', caption: 'Hero', theme: 'light' });
  const imageCard = findCard(r.store.board, image.card as string)!;
  void (assert.ok(Object.values(imageCard.content!.files).some((file) => file.mime === 'image/png')), assert.deepEqual(imageCard.link?.render, { caption: 'Hero', theme: 'light' }));
  void (await r.ok('whiteboard_card', { action: 'show', card }), assert.deepEqual(r.store.board.selection, { kind: 'card', id: card }), await r.ok('whiteboard_card', { action: 'show', grid: true }));
  void (assert.deepEqual(r.store.board.selection, { kind: 'grid' }), assert.equal((await r.call('whiteboard_card', { action: 'show', card, grid: true })).isError, true));
  for (const action of ['link', 'unlink']) assert.equal((await r.call('whiteboard_card', { action, card })).isError, true, `${action} is gone`);
  void (await r.ok('whiteboard_card', { action: 'remove', card }), assert.equal(findCard(r.store.board, card), undefined), assert.ok(existsSync(path.join(r.cwd, 'plan.html')), 'removing a card leaves its file'));
});
test('every file kind makes its card, titles come from the H1 or the file name, and the card folder is printed and ignored', async (t) => {
  const r = await rig(t, false, { apps: { enabled: () => false } });
  const who = await r.call('office_whoami');
  const folder = path.join(r.cwd, '.droid-office', 'cards', 'sub');
  void (assert.match(textOf(who), new RegExp(`Card folder: ${folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)), assert.equal((who.structuredContent as { cardFolder?: string }).cardFolder, folder));
  void (assert.equal(readFileSync(path.join(r.cwd, '.droid-office', 'cards', '.gitignore'), 'utf8'), '*\n'), writeFileSync(path.join(folder, 'plan.md'), '# The plan\n\nBody'));
  void (writeFileSync(path.join(folder, 'notes.markdown'), 'No heading here'), writeFileSync(path.join(folder, 'page.htm'), '<p>Page</p>'));
  void (writeFileSync(path.join(folder, 'shot.jpeg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0])), writeFileSync(path.join(folder, 'clip.m4v'), Buffer.from('00000018667479706d703432', 'hex')));
  void (writeFileSync(path.join(folder, 'poster.png'), PNG), mkdirSync(path.join(folder, 'site')), writeFileSync(path.join(folder, 'site', 'home.html'), '<p>Home</p>'));
  const make = async (source: Record<string, unknown>) => {
    const { card } = await r.ok('whiteboard_card', { action: 'create', source });
    return findCard(r.store.board, card as string)!;
  };
  const md = await make({ path: `${folder}/plan.md` });
  void (assert.deepEqual([md.title, md.content?.format, md.link?.path], ['The plan', 'markdown', path.join(folder, 'plan.md')]), assert.equal((await make({ path: `${folder}/notes.markdown` })).title, 'notes'));
  const page = await make({ path: `${folder}/page.htm` });
  void (assert.deepEqual([page.title, page.content?.entry], ['page', 'page.htm']), assert.equal((await make({ path: `${folder}/shot.jpeg`, theme: 'light' })).content?.format, 'image'));
  const video = await make({ path: `${folder}/clip.m4v`, poster: `${folder}/poster.png`, caption: 'Demo' });
  void (assert.equal(video.content?.format, 'video'), assert.deepEqual(video.link?.render, { caption: 'Demo', poster: path.join(folder, 'poster.png') }));
  assert.ok(Object.keys(video.content!.files).includes('poster.png'));
  const site = await make({ path: `${folder}/site`, entry: 'home.html' });
  assert.deepEqual([site.title, site.link?.dir, site.content?.entry], ['site', true, 'home.html']);
});
test('Droid validation with Ajv removeAdditional keeps every source and anchor shape intact', async (t) => {
  const r = await rig(t);
  const listed = new Map((await r.client.listTools()).tools.map((tool) => [tool.name, tool.inputSchema]));
  const ajv = new Ajv({ removeAdditional: true, allErrors: true, useDefaults: true });
  const compile = (name: string) => ajv.compile({ ...listed.get(name)!, $schema: undefined });
  const card = compile('whiteboard_card');
  const marks = compile('whiteboard_marks');
  const calls: [typeof card, Record<string, unknown>][] = [
    [card, { action: 'update', card: 'atlas-mcp-setup', title: 'Setup' }],
    [card, { action: 'checkout', card: 'atlas-mcp-setup', takeover: true }],
    ...[{ path: 'plan.md' }, { path: 'shot.png', caption: 'x', theme: 'light' }, { canvas: true }, { path: 'site', entry: 'page.html' }, { path: 'demo.mp4', poster: 'p.png' }, { markdown: '# SSH' }].map(
      (source): [typeof card, Record<string, unknown>] => [card, { action: 'create', title: 'T', source }],
    ),
    ...[{ on: 'title', offset: { x: 1, y: 2 } }, { selector: 'h1', quote: 'Plan', at: { x: 1, y: 2 } }, { at: { x: 3, y: 4 } }].map((anchor): [typeof card, Record<string, unknown>] => [
      marks,
      { card: 'c', kind: 'comment', op: 'add', text: 'Hi', anchor },
    ]),
  ];
  for (const [validate, args] of calls) {
    const sent = structuredClone(args);
    void (assert.ok(validate(sent), `${JSON.stringify(args)}: ${ajv.errorsText(validate.errors)}`), assert.deepEqual(sent, args, 'validation must not strip any key'));
  }
  for (const [name, schema] of listed) assert.equal(closedUnionAt(schema), undefined, name);
  assert.equal(closedUnionAt({ properties: { source: { anyOf: [{ type: 'object', additionalProperties: false }] } } }), '/properties/source/anyOf');
});
test('source and anchor mistakes get errors that say how to fix them and change nothing', async (t) => {
  const r = await rig(t, false, { apps: { enabled: () => false } });
  const card = (await r.card()).card as string;
  void (writeFileSync(path.join(r.cwd, 'a.html'), '<p>a</p>'), writeFileSync(path.join(r.cwd, 'plan.md'), '# Plan'), writeFileSync(path.join(r.cwd, 'shot.png'), PNG));
  writeFileSync(path.join(r.cwd, 'notes.txt'), 'notes');
  const before = r.store.board.rev;
  const refusal = async (name: string, args: Record<string, unknown>, expected: RegExp) => {
    const result = await r.call(name, args);
    void (assert.equal(result.isError, true, JSON.stringify(args)), assert.match(textOf(result), expected));
  };
  const folder = path.join(r.cwd, '.droid-office', 'cards', 'sub').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await refusal('whiteboard_card', { action: 'create', title: 'X', source: { html: '<p>x</p>' } }, new RegExp(`Write the content to a file in your card folder \\(${folder}; git ignores it\\) and pass source: \\{path\\}`));
  await refusal('whiteboard_card', { action: 'create', title: 'X', source: { markdown: '# x' } }, /card folder/);
  await refusal('whiteboard_card', { action: 'create', title: 'X' }, /Create needs source: \{path\}/);
  await refusal('whiteboard_card', { action: 'create', source: { path: 'notes.txt' } }, /notes\.txt isn't a kind of file a card can show/);
  await refusal('whiteboard_card', { action: 'create', source: { path: 'plan.md', caption: 'x' } }, /caption goes with an image or video, not a Markdown file/);
  await refusal('whiteboard_card', { action: 'create', source: { path: 'plan.md', theme: 'light' } }, /frontmatter/);
  await refusal('whiteboard_card', { action: 'create', source: { path: 'shot.png', poster: 'shot.png' } }, /poster goes with a video, not an image/);
  await refusal('whiteboard_card', { action: 'create', source: { path: 'a.html', entry: 'index.html' } }, /entry goes with a folder, not an HTML page/);
  await refusal('whiteboard_card', { action: 'create', title: 'X', source: { canvas: true, path: 'a.html' } }, /canvas takes no path/);
  void (await refusal('whiteboard_card', { action: 'update', card }, /Update needs a title/), await refusal('whiteboard_card', { action: 'update', card, source: { dirr: 'site' } }, /Unrecognized key/));
  const mark = { card, kind: 'comment', op: 'add', text: 'Hi' };
  void (await refusal('whiteboard_marks', { ...mark, anchor: { on: 'title', selector: 'h1' } }, /on or selector, not both/), await refusal('whiteboard_marks', { ...mark, anchor: {} }, /anchor needs on/));
  await refusal('whiteboard_marks', { ...mark, anchor: { at: { x: 1, y: 2 }, offset: { x: 1, y: 1 } } }, /offset goes with on or selector/);
  void (await refusal('whiteboard_marks', { ...mark, anchor: { on: 'title', quote: 'Plan' } }, /quote goes with selector/), assert.equal(r.store.board.rev, before));
});
test('folder sources keep CLI containment, and whiteboard_apply allows only file links', async (t) => {
  const r = await rig(t, false, { apps: { enabled: () => false } });
  const site = path.join(r.cwd, 'site');
  void (mkdirSync(site), writeFileSync(path.join(site, 'index.html'), '<p>Index</p>'), writeFileSync(path.join(site, 'page.html'), '<p>Page</p>'), writeFileSync(path.join(site, 'data.json'), '{"answer":42}'));
  writeFileSync(path.join(site, '.secret'), 'not collected');
  const bundled = await r.card('Site', { path: 'site', entry: 'page.html' });
  const content = findCard(r.store.board, bundled.card as string)!.content!;
  void (assert.equal(content.entry, 'page.html'), assert.deepEqual(Object.keys(content.files).sort(), ['data.json', 'index.html', 'page.html']));
  const before = r.store.board.rev;
  const escapedEntry = await r.call('whiteboard_card', { action: 'create', title: 'No', source: { path: 'site', entry: '../plan.html' } });
  void (assert.equal(escapedEntry.isError, true), assert.match(textOf(escapedEntry), /inside the folder/), assert.equal(r.store.board.rev, before), writeFileSync(path.join(r.cwd, 'outside.png'), PNG));
  symlinkSync(path.join(r.cwd, 'outside.png'), path.join(site, 'escaped.png'));
  const symlink = await r.call('whiteboard_card', { action: 'create', title: 'No symlinks', source: { path: 'site' } });
  void (assert.equal(symlink.isError, true), assert.match(textOf(symlink), /outside the folder/), writeFileSync(path.join(site, 'page.html'), '<img src="escaped.png">'));
  const page = (await r.card('One page', { path: 'site/page.html' })).card as string;
  assert.match(findCard(r.store.board, page)!.content!.missing![0].reason, /outside the folder/);
  const refusedOps: [Record<string, unknown>, RegExp][] = [
    [{ op: 'card.create', card: 'x', kind: 'html', title: 'X', content: { load: { file: 'site/index.html' } } }, /takes path/],
    [{ op: 'card.create', card: 'x', kind: 'html', title: 'X', content: { load: { link: 'site/index.html' } } }, /takes path/],
    [{ op: 'card.create', card: 'x', kind: 'html', title: 'X', content: { load: { markdown: '# x' } } }, /takes path/],
    [{ op: 'card.create', card: 'x', kind: 'html', title: 'X', content: { entry: 'index.html', files: {} } }, /card folder/],
    [{ op: 'card.create', card: 'x', kind: 'html', title: 'X', content: { load: { path: 'site/index.html', caption: 'x' } } }, /caption goes with an image or video/],
    [{ op: 'card.create', card: 'x', kind: 'canvas', title: 'X', content: { load: { path: 'site/index.html' } } }, /canvas has no content/],
    [{ op: 'card.content', card: page, content: { load: { path: 'site/index.html' } } }, /Edit the file it follows/],
    [{ op: 'card.unlink', card: page }, /card\.linkTo instead/],
    [{ op: 'card.linkTo', card: page, path: 'site/notes.txt' }, /isn't a kind of file/],
  ];
  for (const [op, expected] of refusedOps) {
    const out = await r.call('whiteboard_apply', { ops: [{ op: 'card.title', card: page, title: 'Should roll back' }, op] });
    void (assert.equal(out.isError, true, JSON.stringify(op)), assert.match(textOf(out), expected), assert.match(textOf(out), /Operation 1/));
  }
  void (assert.equal(findCard(r.store.board, page)!.title, 'One page'), rmSync(path.join(site, 'escaped.png')));
  await r.ok('whiteboard_apply', {
    ops: [
      { op: 'card.create', card: 'batch', kind: 'html', title: 'Batch', content: { load: { path: 'site', entry: 'index.html' } } },
      { op: 'picture.add', card: 'batch', id: 'pic', anchor: { kind: 'point', point: { x: 0, y: 0 } }, file: { load: 'outside.png' } },
      { op: 'card.create', card: 'sketch', kind: 'canvas', title: 'Sketch' },
    ],
  });
  void (assert.equal(findCard(r.store.board, 'batch')!.link?.dir, true), assert.equal(findCard(r.store.board, 'batch')!.pictures[0].file.mime, 'image/png'));
  void (await r.ok('whiteboard_apply', { ops: [{ op: 'card.linkTo', card: 'batch', path: 'site/index.html' }] }), assert.equal(findCard(r.store.board, 'batch')!.link?.path, path.join(site, 'index.html')));
  const parent = path.join(r.cwd, '..', 'parent.html');
  void (writeFileSync(parent, '<p>Parent</p>'), await r.card('Parent path', { path: '../parent.html' }), await r.card('Absolute path', { path: parent }), assert.equal(readFileSync(parent, 'utf8'), '<p>Parent</p>'));
});
test("card.linkTo and checkout refuse another active worker's healthy link without takeover, and a takeover moves the buttons", async (t) => {
  const r = await rig(t);
  const lead = await r.connect('lead');
  const leadOk = async (name: string, args: Record<string, unknown>) => {
    const out = await lead.callTool({ name, arguments: args });
    return assert.notEqual(out.isError, true, JSON.stringify(out)), out;
  };
  const leadFolder = path.join(r.dir, '.droid-office', 'cards', 'lead');
  void (mkdirSync(leadFolder, { recursive: true }), writeFileSync(path.join(leadFolder, 'plan.md'), '# Lead plan\n'));
  const card = (await leadOk('whiteboard_card', { action: 'create', source: { path: path.join(leadFolder, 'plan.md') } })).structuredContent!.card as string;
  writeFileSync(path.join(r.cwd, 'mine.md'), '# Mine\n');
  const linkTo = await r.call('whiteboard_apply', { ops: [{ op: 'card.linkTo', card, path: 'mine.md' }] });
  void (assert.equal(linkTo.isError, true), assert.match(textOf(linkTo), /lead linked and still edits\. Pass takeover: true/));
  const checkout = await r.call('whiteboard_card', { action: 'checkout', card });
  void (assert.equal(checkout.isError, true), assert.match(textOf(checkout), /lead linked/));
  const out = await r.ok('whiteboard_card', { action: 'checkout', card, takeover: true });
  const exported = path.join(r.cwd, '.droid-office', 'cards', 'sub', card, 'document.md');
  void (assert.equal(out.path, exported), assert.equal(readFileSync(exported, 'utf8'), '# Lead plan\n'));
  const now = findCard(r.store.board, card)!;
  assert.equal(now.link?.author.kind === 'worker' && now.link.author.id, 'sub');
  assert.equal(now.stamps.content?.author.kind === 'worker' && now.stamps.content.author.id, 'lead', 'identical bytes leave the content stamp');
  assert.equal(buttonAuthor(now)?.kind === 'worker' && (buttonAuthor(now) as { id: string }).id, 'sub');
  const again = await r.ok('whiteboard_card', { action: 'checkout', card });
  void (assert.equal(again.noop, true), await leadOk('whiteboard_apply', { ops: [{ op: 'card.linkTo', card, path: path.join(leadFolder, 'plan.md'), takeover: true }] }));
  assert.equal(findCard(r.store.board, card)!.link?.path, path.join(leadFolder, 'plan.md'));
});
test('whiteboard_state supports set, merge and del with dotted paths, rejects get and invalid roots, and peek reads do not advance read points', async (t) => {
  const r = await rig(t);
  const card = (await r.card()).card as string;
  r.owner({ op: 'state.set', card, path: ['fields', 'email'], value: 'owner@example.com' });
  const peeked = readOf(await r.ok('whiteboard_read', { cards: [card], peek: true }));
  void (assert.deepEqual(peeked.cards[0].state, { fields: { email: 'owner@example.com' } }), assert.equal(readPoint(r.store.board, 'sub', card), 0));
  await r.ok('whiteboard_state', { card, op: 'set', value: { fields: { name: 'Ada' }, list: [1, 2] } });
  void (await r.ok('whiteboard_state', { card, op: 'merge', value: { fields: { email: 'new@example.com' }, list: [3] } }), await r.ok('whiteboard_state', { card, op: 'set', path: 'fields.choice', value: null }));
  assert.deepEqual(readOf(await r.ok('whiteboard_read', { cards: [card], peek: true })).cards[0].state, { fields: { name: 'Ada', email: 'new@example.com', choice: null }, list: [3] });
  void (await r.ok('whiteboard_state', { card, op: 'merge', path: 'fields', value: { name: 'Grace' } }), await r.ok('whiteboard_state', { card, op: 'del', path: 'fields.choice' }));
  assert.deepEqual(readOf(await r.ok('whiteboard_read', { cards: [card], peek: true })).cards[0].state, { fields: { name: 'Grace', email: 'new@example.com' }, list: [3] });
  for (const args of [{ op: 'set', value: 1 }, { op: 'merge', value: [] }, { op: 'set' }, { op: 'get', path: 'fields.email' }]) assert.equal((await r.call('whiteboard_state', { card, ...args })).isError, true);
});
test('marks cover comment, sticky and picture edits, replies, reattachment, movement and removal', async (t) => {
  const r = await rig(t);
  const card = (await r.card()).card as string;
  writeFileSync(path.join(r.cwd, 'shot.png'), PNG);
  const mark = (kind: string, op: string, args: Record<string, unknown> = {}) => r.ok('whiteboard_marks', { card, kind, op, ...args });
  const comment = await mark('comment', 'add', { text: 'Why?', anchor: { on: 'title', offset: { x: 1, y: 2 } } });
  const thread = comment.id as string;
  void (assert.match(comment.message as string, /^m-/), await mark('comment', 'reply', { id: thread, text: 'Because.' }), await mark('comment', 'edit', { id: thread, message: comment.message, text: 'Why this?' }));
  void (await mark('comment', 'resolve', { id: thread }), assert.equal(findCard(r.store.board, card)!.threads[0].resolved, true), await mark('comment', 'reopen', { id: thread }));
  void (await mark('comment', 'reattach', { id: thread, anchor: { selector: 'h1', quote: 'Plan', at: { x: 10, y: 15 } } }), assert.equal(findCard(r.store.board, card)!.threads[0].anchor.kind, 'element'));
  void (await mark('comment', 'remove', { id: thread, message: comment.message }), assert.equal(findCard(r.store.board, card)!.threads[0].messages.length, 1));
  const sticky = (await mark('sticky', 'add', { text: 'Note', color: 'pink', anchor: { at: { x: 4, y: 5 } }, box: { w: 200, h: 160 } })).id;
  void (await mark('sticky', 'edit', { id: sticky, text: 'Edited', color: 'blue' }), await mark('sticky', 'move', { id: sticky, box: { x: 20, y: 30, w: 220 } }));
  void (await mark('sticky', 'reattach', { id: sticky, anchor: { on: 'title' } }), assert.equal(findCard(r.store.board, card)!.stickies[0].text, 'Edited'));
  assert.equal(findCard(r.store.board, card)!.stickies[0].box.w, 220);
  const picture = (await mark('picture', 'add', { file: 'shot.png', anchor: { at: { x: 0, y: 0 } }, box: { w: 40, h: 40 } })).id;
  void (await mark('picture', 'file', { id: picture, file: 'shot.png' }), await mark('picture', 'move', { id: picture, anchor: { at: { x: 80, y: 90 } }, box: { h: 50 } }));
  void (await mark('picture', 'reattach', { id: picture, anchor: { selector: 'h1' } }), assert.equal(findCard(r.store.board, card)!.pictures[0].box.y, 90));
  assert.equal(findCard(r.store.board, card)!.pictures[0].box.h, 50);
  const out = readOf(await r.ok('whiteboard_read', { cards: [card] }));
  void (assert.ok(readFileSync(out.cards[0].pictures[0].file.file).equals(PNG)), await mark('comment', 'remove', { id: thread }), await mark('sticky', 'remove', { id: sticky }));
  await mark('picture', 'remove', { id: picture });
  assert.deepEqual([findCard(r.store.board, card)!.threads.length, findCard(r.store.board, card)!.stickies.length, findCard(r.store.board, card)!.pictures.length], [0, 0, 0]);
  for (const args of [
    { kind: 'picture', op: 'add' },
    { kind: 'sticky', op: 'resolve', id: 'x' },
    { kind: 'comment', op: 'edit', id: thread, text: 'x' },
    { kind: 'comment', op: 'add', text: '' },
    { kind: 'sticky', op: 'move', id: 'x' },
    { kind: 'picture', op: 'reattach', id: 'x' },
    { kind: 'sticky', op: 'remove' },
  ])
    assert.equal((await r.call('whiteboard_marks', { card, ...args })).isError, true);
});
test('invalid atomic batches and uncertain commit failures report what to do without hiding changes', async (t) => {
  const r = await rig(t);
  const card = (await r.card()).card as string;
  const before = r.store.board.rev;
  const invalid = await r.call('whiteboard_apply', {
    ops: [
      { op: 'card.title', card, title: 'Not committed' },
      { op: 'sticky.rm', card, id: 'missing' },
    ],
  });
  void (assert.equal(invalid.isError, true), assert.match(textOf(invalid), /Operation 1 \(sticky.rm\).*Nothing was changed/), assert.equal(r.store.board.rev, before));
  assert.equal(findCard(r.store.board, card)!.title, 'Plan');
  const apply = r.store.apply.bind(r.store);
  r.store.apply = (...args) => {
    apply(...args);
    throw new Error('private failure after commit');
  };
  const uncertain = await r.call('whiteboard_card', { action: 'update', card, title: 'Committed' });
  void (assert.equal(uncertain.isError, true), assert.match(textOf(uncertain), /Read the current state before retrying/), assert.doesNotMatch(textOf(uncertain), /Nothing was changed|private failure/));
  assert.equal(findCard(r.store.board, card)!.title, 'Committed');
});
test('init app: copies the template into the card folder, returns at once with the folder and files, builds, and a present waits for the first build', async (t) => {
  const presents: [{ id: string; name: string }, string, { id: string }][] = [];
  const root = mkdtempSync(path.join(tmpdir(), 'office-mcp-init-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stub = stubTemplate(root);
  const r = await rig(t, false, { apps: { templateDir: () => stub.dir, toolchain: stub.toolchain, debounceMs: 20 }, queuePresent: (floor, card, caller) => void presents.push([floor, card, caller]) });
  const out = await r.ok('whiteboard_card', { action: 'init', template: 'app', title: 'Little planner', present: true });
  const card = out.card as string;
  const dir = path.join(r.cwd, '.droid-office', 'cards', 'sub', 'little-planner');
  void (assert.equal(out.dir, dir), assert.equal(out.build, 'installing'), assert.equal(out.present, 'pending'), assert.ok((out.files as string[]).includes(path.join(dir, 'src', 'App.tsx'))));
  void (assert.ok(existsSync(path.join(dir, 'package.json'))),
  assert.deepEqual(
    presents.map(([floor, id, caller]) => [floor.id, id, caller.id]),
    [['floor', card, 'sub']],
  ));
  const app = () => findCard(r.store.board, card)!.link!.app!;
  for (let i = 0; app().build?.state !== 'ok'; i++) void (assert.ok(i < 500, 'the first build'), await new Promise((done) => setTimeout(done, 20)));
  void (assert.equal(findCard(r.store.board, card)!.content?.format, 'app'), writeFileSync(path.join(dir, 'build.sh'), 'echo "error TS1005: oops" >&2\nexit 2\n'));
  for (let i = 0; app().build?.state !== 'failed'; i++) void (assert.ok(i < 500, 'the failing build'), await new Promise((done) => setTimeout(done, 20)));
  const read = textOf(await r.call('whiteboard_read', { cards: [card], peek: true }));
  void (assert.match(read, /App build: failed .*keeps its last good build/), assert.match(read, /\| .*error TS1005: oops/));
  assert.match(textOf(await r.call('whiteboard_card', { action: 'preview', card })), /successful build/);
  const again = await r.ok('whiteboard_card', { action: 'init', title: 'Little planner' });
  void (assert.equal(again.dir, `${dir}-2`, 'omitting template defaults to app and never overwrites'), assert.equal(again.present, undefined), await r.store.apps.idle());
});
test('local workers cannot link standalone HTML files while app builds are on, and can when app builds are off', async (t) => {
  let on = true;
  const r = await rig(t, false, { apps: { enabled: () => on } });
  const page = path.join(r.cwd, 'draft.html');
  const htm = path.join(r.cwd, 'alt.htm');
  const md = path.join(r.cwd, 'notes.md');
  void (writeFileSync(page, '<p>draft</p>'), writeFileSync(htm, '<p>alt</p>'), writeFileSync(md, '# Notes\n'));
  const existing = (await r.ok('whiteboard_card', { action: 'create', source: { path: md } })).card as string;
  for (const args of [
    ['whiteboard_card', { action: 'create', title: 'Draft', source: { path: page } }],
    ['whiteboard_card', { action: 'create', title: 'Alt', source: { path: htm } }],
    ['whiteboard_apply', { ops: [{ op: 'card.create', card: 'h1', kind: 'html', title: 'Draft', content: { load: { path: page } } }] }],
    ['whiteboard_apply', { ops: [{ op: 'card.linkTo', card: existing, path: page }] }],
  ] as const) {
    const out = await r.call(args[0], args[1]);
    void (assert.equal(out.isError, true, JSON.stringify(args)), assert.match(textOf(out), /Standalone HTML files.*action "init"/));
  }
  on = false;
  const fallback = await r.ok('whiteboard_card', { action: 'create', title: 'Draft', source: { path: page } });
  assert.equal(cardFormat(findCard(r.store.board, fallback.card as string)!), 'html');
});
test('init refuses SSH workers and app cards while builds are off or npm is missing, but a Markdown init still works; a folder with package.json made by create stays a plain card', async (t) => {
  let on = false;
  const r = await rig(t, false, { apps: { enabled: () => on, toolchain: async () => ({ ok: false, reason: "The office can't find `npm`. Install Node.js." }) } });
  const off = await r.call('whiteboard_card', { action: 'init', template: 'app', title: 'Nope' });
  void (assert.equal(off.isError, true), assert.match(textOf(off), /App cards are off/), (on = true));
  const noNpm = await r.call('whiteboard_card', { action: 'init', template: 'app', title: 'Nope' });
  void (assert.equal(noNpm.isError, true), assert.match(textOf(noNpm), /can't find `npm`/), (on = false));
  const md = await r.ok('whiteboard_card', { action: 'init', template: 'markdown', title: 'Field notes' });
  const file = path.join(r.cwd, '.droid-office', 'cards', 'sub', 'field-notes.md');
  void (assert.equal(md.path, file), assert.match(readFileSync(file, 'utf8'), /^---\ntheme: dark\n---\n\n# Field notes\n/));
  const mdCard = findCard(r.store.board, md.card as string)!;
  void (assert.equal(mdCard.link?.path, file), assert.equal(mdCard.content?.format, 'markdown'), assert.equal(mdCard.title, 'Field notes'));
  const defaultedOff = await r.call('whiteboard_card', { action: 'init', title: 'Default app' });
  void (assert.equal(defaultedOff.isError, true), assert.match(textOf(defaultedOff), /App cards are off/, 'omitting template defaults to app'));
  const site = path.join(r.cwd, '.droid-office', 'cards', 'sub', 'site');
  void (mkdirSync(site, { recursive: true }), writeFileSync(path.join(site, 'package.json'), JSON.stringify({ scripts: { build: 'echo built > built.txt' } })));
  void (writeFileSync(path.join(site, 'index.html'), '<p>Site</p>'), (on = true));
  const plain = await r.ok('whiteboard_card', { action: 'create', source: { path: site } });
  const linked = findCard(r.store.board, plain.card as string)!;
  void (assert.equal(linked.link?.dir, true), assert.equal(linked.link?.app, undefined, 'create never makes an app card'), await new Promise((done) => setTimeout(done, 400)), await r.store.apps.idle());
  assert.ok(!existsSync(path.join(site, 'built.txt')), 'its build never runs');
  r.people.push({ ...r.people[1], id: 'remote', name: 'Remote', ssh: { computerId: 'computer-1', computerName: 'orb', cwd: '/remote/checkout' } });
  const remote = await r.connect('remote');
  assert.match(textOf(await remote.callTool({ name: 'whiteboard_card', arguments: { action: 'preview', card: plain.card } })), /local worker/);
  for (const template of ['app', 'markdown']) {
    const out = await remote.callTool({ name: 'whiteboard_card', arguments: { action: 'init', template, title: 'Remote' } });
    void (assert.equal(out.isError, true), assert.match(textOf(out), /SSH workers can’t start template cards/));
  }
});
async function previewRig(t: test.TestContext, html?: string) {
  const root = mkdtempSync(path.join(tmpdir(), 'office-mcp-preview-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stub = stubTemplate(root);
  if (html) writeFileSync(path.join(stub.dir, 'index.html'), html);
  const r = await rig(t, false, { apps: { templateDir: () => stub.dir, toolchain: stub.toolchain, debounceMs: 20 } });
  const { card, dir } = (await r.ok('whiteboard_card', { action: 'init', template: 'app', title: 'Planner' })) as { card: string; dir: string };
  await r.store.apps.idle();
  const preview = () => r.ok('whiteboard_card', { action: 'preview', card });
  const read = async () => readOf(await r.ok('whiteboard_read', { cards: [card], peek: true })).cards[0];
  return { ...r, card, dir, preview, read };
}
test('app previews pin one successful build per worker, reject stale sources and expire without board writes', async (t) => {
  const r = await previewRig(t);
  const card = r.card;
  const before = r.store.board.rev;
  const opened = await r.preview();
  const url = new URL(String(opened.previewUrl));
  void (assert.equal(url.origin, r.url.origin), assert.equal(opened.contentRev, findCard(r.store.board, card)?.revs.content));
  const res = await fetch(url);
  void (assert.equal(res.status, 200), assert.equal(res.headers.get('cache-control'), 'no-store'));
  const host = await res.text();
  void (assert.ok(!host.includes(r.store.cardCap(card)) && !host.includes('token-sub')), assert.equal((await fetch(`${url}/index.html`)).status, 404));
  void (assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 403), assert.equal((await r.read()).preview?.connected, false), assert.equal(r.store.board.rev, before));
  let now = Date.now();
  const previews = new AppPreviews(() => now);
  const lease = previews.open(r.store, 'sub', card, r.url.origin, () => true);
  void (assert.ok(typeof lease !== 'string'), (now = lease.expiresAt), assert.equal(previews.report(r.store, 'sub', card), undefined), writeFileSync(path.join(r.dir, 'index.html'), '<p>v2</p>'));
  void (assert.equal((await r.call('whiteboard_card', { action: 'preview', card })).isError, true), r.store.apps.changed(card, true, 0), await r.store.apps.idle(), assert.equal((await r.read()).preview?.stale, true));
  const next = await r.preview();
  void (assert.notEqual(next.contentRev, opened.contentRev), assert.equal((await fetch(url)).status, 404), await r.ok('whiteboard_card', { action: 'remove', card }));
  assert.equal((await fetch(String(next.previewUrl))).status, 404);
});
test('preview runs the sandboxed SDK at pane widths and reports only its worker’s runtime errors', { skip: !browserStatus().installed }, async (t) => {
  const r = await previewRig(
    t,
    `<!doctype html><meta name="color-scheme" content="dark">
    <input name="draft"><button data-wb-action="notify" data-wb-ping="hello">Tell</button>
    <button id="test" onclick="whiteboard.action('test'); console.error('logged'); Promise.reject('rejected'); throw Error('thrown')">Test</button>
    <img src="missing.png"><div style="width:450px">Wide content</div>`,
  );
  r.owner({ op: 'state.set', card: r.card, path: ['fields', 'draft'], value: '</script>owner' });
  const before = r.store.board.rev;
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser());
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  const url = new URL(String((await r.preview()).previewUrl));
  void (await page.goto(url.href), await page.getByText('Bridge connected').waitFor());
  const frame = page.frameLocator('iframe');
  const input = frame.getByRole('textbox');
  void (assert.equal(await input.inputValue(), '</script>owner'), assert.equal(await input.evaluate(() => window.origin), 'null'));
  const asset = new URL(await input.evaluate(() => location.href));
  void (assert.ok(!asset.href.includes(url.pathname)), assert.equal((await fetch(asset, { method: 'POST' })).status, 405), assert.equal((await fetch(new URL('missing.js', asset))).status, 404));
  void (assert.equal(await frame.getByText('Tell').isDisabled(), true), await input.fill('private'));
  for (const width of [1280, 640, 360]) void (await page.getByRole('button', { name: String(width) }).click(), await page.getByText(new RegExp(`^${width} px`)).waitFor(), assert.equal(await input.evaluate(() => innerWidth), width));
  void (await page.getByText(/horizontal overflow/).waitFor(), await frame.getByText('Test', { exact: true }).click(), await page.getByText('Runtime errors (4)').waitFor());
  const errors = await page.locator('li').allTextContents();
  for (const message of ['logged', 'rejected', 'thrown', 'missing.png'])
    assert.ok(
      errors.some((line) => line.includes(message)),
      errors.join(', '),
    );
  await page.waitForFunction(() => performance.getEntriesByType('resource').filter((e) => e.name === location.href).length >= 5);
  const read = await r.read();
  void (assert.equal(read.preview?.connected, true), assert.deepEqual(read.preview?.errors.sort(), errors.sort()), assert.deepEqual(read.state, { fields: { draft: '</script>owner' } }));
  const other = await r.connect('lead');
  const result = await other.callTool({ name: 'whiteboard_read', arguments: { cards: [r.card], peek: true } });
  void (assert.equal(readOf(result.structuredContent).cards[0].preview, undefined), await page.reload(), await page.getByText('Bridge connected').waitFor(), assert.equal(await input.inputValue(), '</script>owner'));
  void (assert.equal(r.store.board.rev, before), writeFileSync(path.join(r.dir, 'index.html'), '<p>replacement</p>'), r.store.apps.changed(r.card, true, 0), await r.store.apps.idle(), await page.clock.install());
  void (await page.reload(), await page.getByText(/Stale build/).waitFor(), await input.waitFor(), await ctx.setOffline(true), await page.clock.fastForward(601_000));
  void (assert.equal(await page.locator('iframe').count(), 0), await page.getByText(/Expired/).waitFor(), await r.preview(), assert.equal((await fetch(asset)).status, 404));
});
