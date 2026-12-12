import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { WebSocket } from 'ws';
import { autoLayout, emptyWorkspace, isBoardSlot, presentSlot, restoreWorkspace, serializeWorkspace, syncWorkspace, TURNED_AWAY_LIMIT, TurnedAwayCards, WHITEBOARD_PANE_ID } from '../src/client/dashboard-workspace.js';
import { PresentEngagementGate } from '../src/client/ui/whiteboard-surface/iframe-frame.js';
import { Answers } from '../src/server/answers.js';
import { createOfficeMcp, OFFICE_MCP_PATH, OFFICE_MCP_WORKER_HEADER, type OfficeMcpFloor } from '../src/server/office-mcp/index.js';
import { formatPresentLine } from '../src/server/office-mcp/whiteboard.js';
import type { Client as WsClient } from '../src/server/server-runtime/client.js';
import { createWhiteboardPresenter, PRESENT_CARD_COOLDOWN_MS, PRESENT_FLOOR_COOLDOWN_MS, PRESENT_RECEIPT_MS, type PresentResult } from '../src/server/server-runtime/whiteboard-present.js';
import { cleanSettings, Subagents } from '../src/server/subagents.js';
import { Team, type TeamWorkers } from '../src/server/team.js';
import { Visits } from '../src/server/visits.js';
import { WhiteboardStore } from '../src/server/whiteboard.js';
import { GUEST_INBOUND, GUEST_OUTBOUND, guestOutbound } from '../src/shared/guest-policy.js';
import { ORCHESTRATOR_ID } from '../src/shared/mission-control.js';
import { SUBAGENT_DEFAULTS, type PresentPlacement, type ServerMsg, type WorkerInfo } from '../src/shared/protocol.js';

function fakeClient(overrides: Partial<WsClient> & { id: string }): WsClient {
  return {
    ws: { readyState: WebSocket.OPEN, bufferedAmount: 0, send() {}, close() {}, ping() {}, terminate() {} },
    floor: 'f1',
    peer: { name: 'Owner', color: '#ee6018' },
    attached: new Set(),
    stale: new Set(),
    lastGongAt: 0,
    isAlive: true,
    dashboard: false,
    requests: new Set(),
    boards: new Map(),
    ...overrides,
  };
}

function worker(id: string, extra: Partial<WorkerInfo> = {}): WorkerInfo {
  return {
    id,
    name: id,
    kind: 'agent',
    deskId: `desk-${id}`,
    color: '#ff8800',
    status: 'working',
    acked: true,
    createdBy: 'test',
    createdAt: 1,
    cols: 100,
    rows: 30,
    ...extra,
  };
}

test('createWhiteboardPresenter enforces status order, recipients, and cooldowns across callers', async () => {
  let clock = 1_000_000;
  const subagents = { settings: { ...SUBAGENT_DEFAULTS, presentCards: true } };
  const companion = { on: true };
  const sent: { client: string; msg: ServerMsg }[] = [];
  const clients = new Map<string, WsClient>([
    ['office-3d', fakeClient({ id: 'office-3d', dashboard: false, floor: 'f1' })],
    ['guest-dash', fakeClient({ id: 'guest-dash', dashboard: true, floor: 'f1', guest: { linkId: 'g1' } as WsClient['guest'] })],
    ['other-floor', fakeClient({ id: 'other-floor', dashboard: true, floor: 'f2' })],
    ['closing-dash', fakeClient({ id: 'closing-dash', dashboard: true, floor: 'f1', ws: { readyState: WebSocket.CLOSING, bufferedAmount: 0, send() {}, close() {}, ping() {}, terminate() {} } })],
    ['owner-a', fakeClient({ id: 'owner-a', dashboard: true, floor: 'f1' })],
    ['owner-b', fakeClient({ id: 'owner-b', dashboard: true, floor: 'f1' })],
  ]);
  const presenter = createWhiteboardPresenter({
    subagents,
    companion,
    clients,
    sendTo: (c, msg) => {
      sent.push({ client: c.id, msg });
      assert.ok(msg.t === 'whiteboard.present' && msg.receipt);
      presenter.receive(c, { t: 'whiteboard.receipt', receipt: msg.receipt, placement: c.id === 'owner-a' ? 'deferred' : 'opened' });
    },
    now: () => clock,
  });
  const floor = { id: 'f1', name: 'Main' };
  const alice = { id: 'w1', name: 'Alice', color: '#ff8800' };
  const bob = { id: 'w2', name: 'Bob', color: '#00aaff' };

  // 1. Setting off wins over everything (including companion off and no companion).
  subagents.settings.presentCards = false;
  companion.on = false;
  assert.deepEqual(await presenter.present(floor, 'c1', alice), { status: 'off', reason: 'setting' });

  // 2. Companion off wins when setting is on.
  subagents.settings.presentCards = true;
  assert.deepEqual(await presenter.present(floor, 'c1', alice), { status: 'off', reason: 'companion' });

  // 3. Sent only to owner web companion sockets on the card's floor.
  companion.on = true;
  assert.deepEqual(await presenter.present(floor, 'c1', alice), { status: 'sent', placement: 'opened' });
  assert.deepEqual(
    sent.map((e) => e.client),
    ['owner-a', 'owner-b'],
  );
  assert.ok(sent[0].msg.t === 'whiteboard.present');
  assert.deepEqual(sent[0].msg, { t: 'whiteboard.present', floor: 'f1', card: 'c1', by: alice, receipt: sent[0].msg.receipt });

  // 4. Cooldown applies across callers: same card within 30 s -> suppressed(card), different card within 10 s -> suppressed(floor).
  clock += 5_000;
  assert.deepEqual(await presenter.present(floor, 'c1', bob), { status: 'suppressed', scope: 'card' });
  assert.deepEqual(await presenter.present(floor, 'c2', bob), { status: 'suppressed', scope: 'floor' });

  // 5. Status order: suppressed beats no_companion.
  clients.delete('owner-a');
  clients.delete('owner-b');
  assert.deepEqual(await presenter.present(floor, 'c2', bob), { status: 'suppressed', scope: 'floor' });

  // 6. After floor cooldown (10 s), c2 reaches no_companion (and does not trigger cooldown), while c1 is still under 30 s card cooldown.
  clock += PRESENT_FLOOR_COOLDOWN_MS - 5_000;
  assert.deepEqual(await presenter.present(floor, 'c1', bob), { status: 'suppressed', scope: 'card' });
  assert.deepEqual(await presenter.present(floor, 'c2', bob), { status: 'no_companion' });

  // 7. Reconnect owner companion -> c2 sends immediately because no_companion did not start cooldown.
  clients.set('owner-c', fakeClient({ id: 'owner-c', dashboard: true, floor: 'f1' }));
  assert.deepEqual(await presenter.present(floor, 'c2', bob), { status: 'sent', placement: 'opened' });
  assert.equal(sent.length, 3);
  assert.equal(sent[2].client, 'owner-c');

  // 8. After full 30 s card cooldown (and 10 s floor cooldown since c2), c1 can present again.
  clock += PRESENT_CARD_COOLDOWN_MS;
  assert.deepEqual(await presenter.present(floor, 'c1', alice), { status: 'sent', placement: 'opened' });
  assert.equal(sent.length, 4);
});

test('receipts count only the original eligible tab once and select the strongest confirmed placement', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  const a = fakeClient({ id: 'a', dashboard: true });
  const b = fakeClient({ id: 'b', dashboard: true });
  const clients = new Map([a, b].map((c) => [c.id, c]));
  const floor = { id: 'f1', name: 'Main' };
  const caller = { id: 'worker', name: 'W', color: '#aaa' };
  let receipt = '';
  const presenter = createWhiteboardPresenter({
    subagents: { settings: SUBAGENT_DEFAULTS },
    companion: { on: true },
    clients,
    sendTo: (_, msg) => {
      assert.ok(msg.t === 'whiteboard.present' && msg.receipt);
      receipt = msg.receipt;
    },
  });
  const answer = (client: WsClient, placement: PresentPlacement, id = receipt) => presenter.receive(client, { t: 'whiteboard.receipt', receipt: id, placement });
  const first = presenter.present(floor, 'c1', caller);
  assert.deepEqual(await presenter.present(floor, 'c1', caller), { status: 'suppressed', scope: 'card' });
  const late = fakeClient({ id: 'late', dashboard: true });
  clients.set(late.id, late);
  answer(late, 'opened');
  clients.delete(late.id);
  answer({ ...b }, 'opened');
  answer(b, 'opened', 'wrong-id');
  answer(b, 'bogus' as PresentPlacement);
  b.floor = 'f2';
  answer(b, 'opened');
  b.floor = floor.id;
  b.guest = { linkId: 'g' } as WsClient['guest'];
  answer(b, 'opened');
  delete b.guest;
  answer(a, 'notice');
  answer(a, 'opened');
  answer(b, 'already_visible');
  assert.deepEqual(await first, { status: 'sent', placement: 'already_visible' });

  t.mock.timers.tick(PRESENT_CARD_COOLDOWN_MS);
  const old = receipt;
  const second = presenter.present(floor, 'c1', caller);
  assert.notEqual(receipt, old);
  answer(b, 'opened', old);
  answer(a, 'deferred');
  answer(b, 'notice');
  assert.deepEqual(await second, { status: 'sent', placement: 'notice' });

  t.mock.timers.tick(PRESENT_CARD_COOLDOWN_MS);
  const partial = presenter.present(floor, 'c1', caller);
  clients.delete(a.id);
  answer(a, 'opened');
  answer(b, 'deferred');
  t.mock.timers.tick(PRESENT_RECEIPT_MS);
  assert.deepEqual(await partial, { status: 'sent', placement: 'deferred' });

  t.mock.timers.tick(PRESENT_CARD_COOLDOWN_MS);
  const silent = presenter.present(floor, 'c1', caller);
  t.mock.timers.tick(PRESENT_RECEIPT_MS);
  answer(b, 'opened');
  assert.deepEqual(await silent, { status: 'sent', placement: 'unknown' });
});

test('createWhiteboardPresenter pending presents flush, drop, clear, and respect floor removal and deleted cards', () => {
  const subagents = { settings: { ...SUBAGENT_DEFAULTS, presentCards: true } };
  const companion = { on: true };
  const sent: ServerMsg[] = [];
  const existing = new Set(['f1:c1', 'f1:c2', 'f2:c3']);
  const clients = new Map<string, WsClient>([['owner', fakeClient({ id: 'owner', dashboard: true, floor: 'f1' })]]);
  const presenter = createWhiteboardPresenter({
    subagents,
    companion,
    clients,
    sendTo: (_c, msg) => sent.push(msg),
    hasCard: (floorId, card) => existing.has(`${floorId}:${card}`),
    now: () => 50_000,
  });
  const caller = { id: 'w1', name: 'Nibble', color: '#44cc88' };

  // Queuing and flushing runs full status order at flush time.
  presenter.queuePending({ id: 'f1', name: 'Main' }, 'c1', caller);
  assert.deepEqual(presenter.flushPending('f1', 'c1'), { status: 'sent' });
  assert.equal(sent.length, 1);
  // Flushing again is a no-op.
  assert.equal(presenter.flushPending('f1', 'c1'), undefined);

  // Deleted card drops on flush without sending.
  presenter.queuePending({ id: 'f1', name: 'Main' }, 'c2', caller);
  existing.delete('f1:c2');
  assert.equal(presenter.flushPending('f1', 'c2'), undefined);
  assert.equal(sent.length, 1);

  // dropPending reports whether one was pending.
  presenter.queuePending({ id: 'f1', name: 'Main' }, 'c1', caller);
  assert.equal(presenter.dropPending('f1', 'c1'), true);
  assert.equal(presenter.dropPending('f1', 'c1'), false);

  // dropFloor clears only that floor.
  presenter.queuePending({ id: 'f1', name: 'Main' }, 'c1', caller);
  presenter.queuePending({ id: 'f2', name: 'Other' }, 'c3', caller);
  presenter.dropFloor('f2');
  assert.equal(presenter.flushPending('f2', 'c3'), undefined);
  assert.equal(presenter.dropPending('f1', 'c1'), true);

  // clearPending drops everything (e.g. when presentCards is turned off).
  presenter.queuePending({ id: 'f1', name: 'Main' }, 'c1', caller);
  presenter.clearPending();
  assert.equal(presenter.dropPending('f1', 'c1'), false);
});

test('Office MCP whiteboard_card supports present on create, action: "present", and refuses present on other actions', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-mcp-present-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, '.droid-office', 'worktrees', 'sub');
  mkdirSync(cwd, { recursive: true });

  const settings = { ...SUBAGENT_DEFAULTS };
  const store = new WhiteboardStore(dir, { readers: () => ['sub'] });
  store.start();
  t.after(() => store.stop());

  const sub = worker('sub', { name: 'Sprocket', color: '#e07a32', worktree: { path: path.relative(dir, cwd), branch: 'office/sub', base: 'abc' } });
  const people = [sub];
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
  const floor: OfficeMcpFloor = { id: 'f1', name: 'droid-office', dir, workers, team, visits, whiteboard: store };

  let nextResult: PresentResult = { status: 'sent', placement: 'opened' };
  const calls: { floor: { id: string; name: string }; card: string; callerId: string }[] = [];
  const mcp = createOfficeMcp({
    answers: new Answers(),
    settings: () => settings,
    floor: (id) => (workers.get(id) ? floor : undefined),
    present: async (f, card, caller) => {
      calls.push({ floor: f, card, callerId: caller.id });
      return nextResult;
    },
  });
  const srv = createServer((req, res) => {
    void mcp.handle(req, res);
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  const port = (srv.address() as AddressInfo).port;
  const client = new McpClient({ name: 'test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${OFFICE_MCP_PATH}`), {
    requestInit: { headers: { authorization: `Bearer token-${sub.id}`, [OFFICE_MCP_WORKER_HEADER]: sub.id } },
  });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
  });

  // 1. create with present: true does not set wall selection (no show op) and reports sent.
  const folder = path.join(cwd, '.droid-office', 'cards', 'sub');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'plan.md'), '# Plan\n\nReady\n');
  const created = await client.callTool({
    name: 'whiteboard_card',
    arguments: { action: 'create', card: 'c-plan', title: 'Plan', source: { path: path.join(folder, 'plan.md') }, present: true },
  });
  assert.equal(created.isError, undefined);
  assert.equal(store.board.selection.kind, 'grid');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { floor: { id: 'f1', name: 'droid-office' }, card: 'c-plan', callerId: 'sub' });
  const createdText = (created.content as { type: string; text?: string }[])[0]?.text ?? '';
  assert.match(createdText, /Done at revision \d+\. Card: c-plan\./);
  assert.match(createdText, /Present: sent.*placement: opened/);
  assert.equal((created.structuredContent as Record<string, unknown>).present, 'sent');
  assert.equal(created.structuredContent?.placement, 'opened');

  // A Markdown init with present: true presents at once, like create; an app init waits for its build.
  nextResult = { status: 'sent', placement: 'notice' };
  const notes = await client.callTool({ name: 'whiteboard_card', arguments: { action: 'init', template: 'markdown', card: 'c-notes', title: 'Notes', present: true } });
  assert.equal(notes.isError, undefined);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { floor: { id: 'f1', name: 'droid-office' }, card: 'c-notes', callerId: 'sub' });
  assert.match((notes.content as { type: string; text?: string }[]).map((c) => c.text ?? '').join('\n'), /Present: sent.*placement: notice/);
  assert.equal((notes.structuredContent as Record<string, unknown>).present, 'sent');
  assert.equal(notes.structuredContent?.placement, 'notice');

  // 2. present on update / show / remove / checkout / present is rejected with an error pointing to action: "present".
  for (const action of ['update', 'show', 'remove', 'checkout', 'present'] as const) {
    const bad = await client.callTool({
      name: 'whiteboard_card',
      arguments: { action, card: 'c-plan', title: 'X', present: true },
    });
    assert.equal(bad.isError, true);
    const msg = (bad.content as { type: string; text?: string }[])[0]?.text ?? '';
    assert.match(msg, /action: "present"/);
  }

  // 3. action: "present" on missing card returns an error.
  const missing = await client.callTool({
    name: 'whiteboard_card',
    arguments: { action: 'present', card: 'c-nope' },
  });
  assert.equal(missing.isError, true);

  // 4. action: "present" on existing card formats each status accurately.
  for (const placement of ['opened', 'already_visible', 'notice', 'deferred', 'unknown'] as const) {
    nextResult = { status: 'sent', placement };
    const sent = await client.callTool({ name: 'whiteboard_card', arguments: { action: 'present', card: 'c-plan' } });
    assert.equal(sent.structuredContent?.present, 'sent');
    assert.equal(sent.structuredContent?.placement, placement);
    assert.match((sent.content as { text: string }[])[0].text, new RegExp(`Present: sent.*placement: ${placement}.*does not confirm app readiness`));
  }
  nextResult = { status: 'no_companion' };
  const noComp = await client.callTool({
    name: 'whiteboard_card',
    arguments: { action: 'present', card: 'c-plan' },
  });
  assert.equal(noComp.isError, undefined);
  const noCompText = (noComp.content as { type: string; text?: string }[])[0]?.text ?? '';
  assert.match(noCompText, /no_companion/);
  assert.match(noCompText, /droid-office/);
  assert.equal((noComp.structuredContent as Record<string, unknown>).present, 'no_companion');
  assert.equal(noComp.structuredContent?.placement, undefined);

  nextResult = { status: 'off', reason: 'setting' };
  const offSet = await client.callTool({ name: 'whiteboard_card', arguments: { action: 'present', card: 'c-plan' } });
  assert.match((offSet.content as { type: string; text?: string }[])[0]?.text ?? '', /Workers can open cards beside you/);

  nextResult = { status: 'off', reason: 'companion' };
  const offComp = await client.callTool({ name: 'whiteboard_card', arguments: { action: 'present', card: 'c-plan' } });
  assert.match((offComp.content as { type: string; text?: string }[])[0]?.text ?? '', /Phone & web/);

  nextResult = { status: 'suppressed', scope: 'card' };
  const supCard = await client.callTool({ name: 'whiteboard_card', arguments: { action: 'present', card: 'c-plan' } });
  assert.match((supCard.content as { type: string; text?: string }[])[0]?.text ?? '', /30 s/);

  nextResult = { status: 'suppressed', scope: 'floor' };
  const supFloor = await client.callTool({ name: 'whiteboard_card', arguments: { action: 'present', card: 'c-plan' } });
  assert.match((supFloor.content as { type: string; text?: string }[])[0]?.text ?? '', /10 s/);

  assert.match(formatPresentLine({ status: 'pending' }, 'droid-office'), /Present: pending/);
});

test('SubagentSettings.presentCards defaults true, persists, and guest-policy drops whiteboard.present', (t) => {
  assert.equal(SUBAGENT_DEFAULTS.presentCards, true);
  assert.equal(cleanSettings({ presentCards: false }).presentCards, false);
  assert.equal(cleanSettings({ presentCards: 'nope' }).presentCards, true);

  const dir = mkdtempSync(path.join(tmpdir(), 'subagents-present-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Subagents(dir, () => {});
  assert.equal(store.settings.presentCards, true);
  store.set({ ...store.settings, presentCards: false });
  const reloaded = new Subagents(dir, () => {});
  assert.equal(reloaded.settings.presentCards, false);

  // Guest outbound policy drops whiteboard.present completely.
  assert.equal(GUEST_OUTBOUND['whiteboard.present'].pass, 'drop');
  assert.equal(GUEST_INBOUND['whiteboard.receipt'].access, 'never');
  assert.equal(
    guestOutbound(
      { preset: 'office_edit' },
      { t: 'whiteboard.present', floor: 'f1', card: 'c1', by: { id: 'w1', name: 'A', color: '#fff' } },
      { floor: 'f1' },
      { isOpen: () => true, floorOf: () => 'f1', reposOf: () => undefined, kindOf: () => 'agent' },
    ),
    undefined,
  );
});

test('presentSlot covers all 8 rows cleanly without mutating input or changing focused, maximized, or auto', () => {
  assert.equal(isBoardSlot(WHITEBOARD_PANE_ID), true);
  assert.equal(isBoardSlot('w1'), false);
  assert.equal(isBoardSlot(null), false);

  // Row 1: Board already shows this card -> noop (even if blocked).
  const r1 = emptyWorkspace('split');
  r1.slots = ['w1', WHITEBOARD_PANE_ID, null, null, null, null, null, null];
  const r1Before = serializeWorkspace(r1);
  const out1 = presentSlot(r1, WHITEBOARD_PANE_ID, { blocked: true, boardBusy: true, alreadyShowing: true });
  assert.equal(out1.kind, 'noop');
  assert.equal(serializeWorkspace(r1), r1Before);

  // Row 2: blocked -> notice.
  const r2 = emptyWorkspace('single');
  r2.slots[0] = 'w1';
  assert.equal(presentSlot(r2, WHITEBOARD_PANE_ID, { blocked: true, boardBusy: false }).kind, 'notice');

  // Row 3: Another pane is maximized -> notice.
  const r3 = emptyWorkspace('split');
  r3.slots = ['w1', WHITEBOARD_PANE_ID, null, null, null, null, null, null];
  r3.focused = 0;
  r3.maximized = 0;
  assert.equal(presentSlot(r3, WHITEBOARD_PANE_ID, { blocked: false, boardBusy: false }).kind, 'notice');

  // Row 4: Board pane is visible and boardBusy (focused or maximized on another card) -> notice.
  const r4 = emptyWorkspace('split');
  r4.slots = ['w1', WHITEBOARD_PANE_ID, null, null, null, null, null, null];
  r4.focused = 1;
  r4.maximized = 1;
  assert.equal(presentSlot(r4, WHITEBOARD_PANE_ID, { blocked: false, boardBusy: true }).kind, 'notice');

  // Row 5: Board pane is visible, on the grid (even when maximized) or unfocused -> switch.
  const out5MaxGrid = presentSlot(r4, WHITEBOARD_PANE_ID, { blocked: false, boardBusy: false });
  assert.equal(out5MaxGrid.kind, 'switch');
  assert.equal(out5MaxGrid.slot, 1);

  const r5Unfocused = emptyWorkspace('split');
  r5Unfocused.slots = ['w1', WHITEBOARD_PANE_ID, null, null, null, null, null, null];
  r5Unfocused.focused = 0;
  const out5Unfocused = presentSlot(r5Unfocused, WHITEBOARD_PANE_ID, { blocked: false, boardBusy: false });
  assert.equal(out5Unfocused.kind, 'switch');

  // Row 6: A visible pane is empty and not focused -> place (preserves focused, maximized, auto; clears parked copy).
  const r6 = emptyWorkspace('split');
  r6.slots = ['w1', null, WHITEBOARD_PANE_ID, null, null, null, null, null];
  r6.focused = 0;
  r6.auto = true;
  const r6Snap = serializeWorkspace(r6);
  const out6 = presentSlot(r6, WHITEBOARD_PANE_ID, { blocked: false, boardBusy: false });
  assert.equal(out6.kind, 'place');
  assert.equal(out6.slot, 1);
  assert.deepEqual(out6.ws.slots.slice(0, 3), ['w1', WHITEBOARD_PANE_ID, null]);
  assert.equal(out6.ws.focused, 0);
  assert.equal(out6.ws.maximized, null);
  assert.equal(out6.ws.auto, true);
  assert.equal(serializeWorkspace(r6), r6Snap);

  // Row 6 -> Row 7 edge case: focused pane is the only empty visible pane -> grows instead!
  const r6FocusedEmpty = emptyWorkspace('split');
  r6FocusedEmpty.slots = ['w1', null, 'parked', null, null, null, null, null];
  r6FocusedEmpty.focused = 1;
  r6FocusedEmpty.auto = false;
  const out6Grow = presentSlot(r6FocusedEmpty, WHITEBOARD_PANE_ID, { blocked: false, boardBusy: false });
  assert.equal(out6Grow.kind, 'grow');
  assert.equal(out6Grow.slot, 2);
  assert.equal(out6Grow.ws.layout, 'triple');
  assert.deepEqual(out6Grow.ws.slots.slice(0, 4), ['w1', null, WHITEBOARD_PANE_ID, 'parked']);
  assert.equal(out6Grow.ws.focused, 1);
  assert.equal(out6Grow.ws.auto, false);

  // Row 7: Fewer than 8 panes and last of 8 slots free -> grow, shifting parked hidden workers right.
  const r7 = emptyWorkspace('single');
  r7.slots = ['w1', 'parked-a', 'parked-b', null, null, null, null, null];
  r7.focused = 0;
  r7.auto = true;
  const out7 = presentSlot(r7, WHITEBOARD_PANE_ID, { blocked: false, boardBusy: false });
  assert.equal(out7.kind, 'grow');
  assert.equal(out7.slot, 1);
  assert.equal(out7.ws.layout, 'split');
  assert.deepEqual(out7.ws.slots.slice(0, 4), ['w1', WHITEBOARD_PANE_ID, 'parked-a', 'parked-b']);
  assert.equal(out7.ws.focused, 0);
  assert.equal(out7.ws.maximized, null);
  assert.equal(out7.ws.auto, true);

  // Row 8a: All 8 panes full -> notice.
  const r8Full = emptyWorkspace('eight');
  r8Full.slots = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8'];
  assert.equal(presentSlot(r8Full, WHITEBOARD_PANE_ID, { blocked: false, boardBusy: false }).kind, 'notice');

  // Row 8b: Fewer than 8 visible panes, but slot 7 is occupied by a parked worker -> notice (no eviction).
  const r8Parked = emptyWorkspace('split');
  r8Parked.slots = ['w1', 'w2', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
  assert.equal(presentSlot(r8Parked, WHITEBOARD_PANE_ID, { blocked: false, boardBusy: false }).kind, 'notice');
});

test('autoLayout, syncWorkspace, and restoreWorkspace keep a visible Board pane unless workers need all 8 panes', () => {
  const keep = (id: string) => id === WHITEBOARD_PANE_ID;

  // 1. Empty floor reloaded with Board pane keeps it.
  const savedEmpty = emptyWorkspace('single');
  savedEmpty.slots[0] = WHITEBOARD_PANE_ID;
  const prev = new Map<string, number>();
  const restored = restoreWorkspace(serializeWorkspace(savedEmpty), [], prev, keep);
  assert.equal(restored.layout, 'single');
  assert.equal(restored.slots[0], WHITEBOARD_PANE_ID);

  // 2. Worker arrives while in Auto with Board pane -> expands to split and keeps Board pane.
  const w1 = worker('w1');
  syncWorkspace(restored, [w1], prev, keep);
  assert.equal(restored.layout, 'split');
  assert.ok(restored.slots.slice(0, 2).includes(WHITEBOARD_PANE_ID));
  assert.ok(restored.slots.slice(0, 2).includes('w1'));

  // 3. Choosing Auto again keeps the Board pane.
  autoLayout(restored, [w1], keep);
  assert.equal(restored.layout, 'split');
  assert.ok(restored.slots.slice(0, 2).includes(WHITEBOARD_PANE_ID));

  // 4. 7 workers + Board -> 8 panes, Board kept.
  const seven = Array.from({ length: 7 }, (_, i) => worker(`w${i + 1}`, { createdAt: i + 1 }));
  autoLayout(restored, seven, keep);
  assert.equal(restored.layout, 'eight');
  assert.ok(restored.slots.includes(WHITEBOARD_PANE_ID));

  // 5. 8 workers need all 8 panes -> Board dropped first.
  const eight = Array.from({ length: 8 }, (_, i) => worker(`w${i + 1}`, { createdAt: i + 1 }));
  autoLayout(restored, eight, keep);
  assert.equal(restored.layout, 'eight');
  assert.equal(restored.slots.includes(WHITEBOARD_PANE_ID), false);

  // 6. When keep returns false (e.g. guest), autoLayout drops the Board pane.
  const guestWs = emptyWorkspace('split');
  guestWs.slots = ['w1', WHITEBOARD_PANE_ID, null, null, null, null, null, null];
  autoLayout(guestWs, [w1], () => false);
  assert.equal(guestWs.layout, 'single');
  assert.equal(guestWs.slots[0], 'w1');
});

test('TurnedAwayCards caps at 20 LRU entries and clears when manually opened', () => {
  const turned = new TurnedAwayCards();
  assert.equal(TURNED_AWAY_LIMIT, 20);
  for (let i = 1; i <= 25; i++) turned.add(`c-${i}`);
  assert.equal(turned.size(), 20);
  assert.equal(turned.has('c-5'), false);
  assert.equal(turned.has('c-6'), true);
  assert.equal(turned.has('c-25'), true);

  // Re-adding refreshes recency so c-6 is not evicted next.
  turned.add('c-6');
  turned.add('c-26');
  assert.equal(turned.has('c-6'), true);
  assert.equal(turned.has('c-7'), false);

  // Opening the card manually clears it from the list.
  turned.clear('c-6');
  assert.equal(turned.has('c-6'), false);
});

test('PresentEngagementGate drops write, saveTyped and action until focused iframe has active user activation', () => {
  const iframe = { tag: 'iframe' };
  const otherInput = { tag: 'textarea' };

  // Presented mount starts unengaged.
  const gate = new PresentEngagementGate(true);
  assert.equal(gate.engaged, false);
  assert.equal(gate.canSaveTyped(), false);

  // Self-click / script action on load (unfocused, no activation) -> dropped.
  assert.equal(gate.check(iframe, null, false), 'drop');
  assert.equal(gate.engaged, false);

  // Owner typing elsewhere (userActivation active, but focus is in another pane) -> dropped.
  assert.equal(gate.check(iframe, otherInput, true), 'drop');
  assert.equal(gate.engaged, false);

  // Programmatic focus without user gesture -> dropped.
  assert.equal(gate.check(iframe, iframe, false), 'drop');
  assert.equal(gate.engaged, false);
  assert.equal(gate.canSaveTyped(), false);

  // Real click or Tab+Enter into the iframe (focused + active user activation) -> engages and applies first message.
  assert.equal(gate.check(iframe, iframe, true), 'engaged');
  assert.equal(gate.engaged, true);
  assert.equal(gate.canSaveTyped(), true);

  // Subsequent messages are allowed even after activation expires or focus moves.
  assert.equal(gate.check(iframe, otherInput, false), 'allow');

  // Non-presented mount (owner opened the card themselves) is engaged immediately.
  const normal = new PresentEngagementGate(false);
  assert.equal(normal.engaged, true);
  assert.equal(normal.canSaveTyped(), true);
  assert.equal(normal.check(iframe, null, false), 'allow');
});

test('presentSlot handles parked board slot without eviction and focused empty pane in full layout', () => {
  // Board already parked in slot 7 grows without evicting parked workers.
  const parked = emptyWorkspace('split');
  parked.slots = ['w1', 'w2', 'p1', 'p2', 'p3', 'p4', 'p5', WHITEBOARD_PANE_ID];
  parked.focused = 0;
  const outParked = presentSlot(parked, WHITEBOARD_PANE_ID, { blocked: false, boardBusy: false });
  assert.equal(outParked.kind, 'grow');
  assert.equal(outParked.slot, 2);
  assert.equal(outParked.ws.layout, 'triple');
  assert.deepEqual(outParked.ws.slots, ['w1', 'w2', WHITEBOARD_PANE_ID, 'p1', 'p2', 'p3', 'p4', 'p5']);

  // Focused pane is the only empty one in an 8-pane layout -> cannot grow -> notice.
  const eightEmpty = emptyWorkspace('eight');
  eightEmpty.slots = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', null];
  eightEmpty.focused = 7;
  assert.equal(presentSlot(eightEmpty, WHITEBOARD_PANE_ID, { blocked: false, boardBusy: false }).kind, 'notice');
});

test('Orchestrator can present on a resolved floor; external bots remain read-only; guests drop across presets', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-mcp-present-orc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new WhiteboardStore(dir, { readers: () => [ORCHESTRATOR_ID] });
  store.start();
  t.after(() => store.stop());
  const addRes = store.apply(
    { epoch: store.issueEpoch(), seq: 1, ops: [{ op: 'card.create', card: 'c-orc', title: 'Architecture', kind: 'canvas' }] },
    { kind: 'worker', id: ORCHESTRATOR_ID, name: 'Orchestrator', color: '#ee6018' },
    'agent',
  );
  assert.equal(addRes.kind, 'ack');

  const settings = { ...SUBAGENT_DEFAULTS };
  const orc = worker(ORCHESTRATOR_ID, { name: 'Orchestrator', color: '#ee6018' });
  const fakeFloor = { id: 'f-api', def: { name: 'api-server' }, dir, whiteboard: store };
  const mcp = createOfficeMcp({
    answers: new Answers(),
    settings: () => settings,
    floor: () => undefined,
    orchestrator: { authenticate: (id, tok) => (id === ORCHESTRATOR_ID && tok === 'orc-tok' ? orc : undefined), cwd: dir },
    remote: { floors: () => [fakeFloor], store: { isGrokBot: () => false } } as unknown as Parameters<typeof createOfficeMcp>[0]['remote'],
    present: async () => ({ status: 'no_companion' }),
  });
  const srv = createServer((req, res) => void mcp.handle(req, res));
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  const port = (srv.address() as AddressInfo).port;
  const client = new McpClient({ name: 'orc-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${OFFICE_MCP_PATH}`), {
    requestInit: { headers: { authorization: 'Bearer orc-tok', [OFFICE_MCP_WORKER_HEADER]: ORCHESTRATOR_ID } },
  });
  await client.connect(transport);
  t.after(() => client.close());

  const res = await client.callTool({ name: 'whiteboard_card', arguments: { action: 'present', floor: 'api-server', card: 'c-orc' } });
  assert.equal(res.isError, undefined);
  const txt = (res.content as { type: string; text?: string }[])[0]?.text ?? '';
  assert.match(txt, /no_companion/);
  assert.match(txt, /api-server/);
  assert.equal((res.structuredContent as Record<string, unknown>).present, 'no_companion');

  // External bots cannot access whiteboard_card (read-only on Whiteboards).
  const bot = worker('bot-1', { name: 'ExtBot', remote: true });
  const remoteMcp = createOfficeMcp({
    answers: new Answers(),
    settings: () => settings,
    floor: () => undefined,
    remoteTransport: { hostname: () => '127.0.0.1', owner: () => 'owner@example.com' },
    remote: {
      floors: () => [fakeFloor],
      store: {
        resolve: (tok: string) => (tok === 'bot-tok' ? { id: 'bot-1', key: 'k1' } : undefined),
        identity: (id: string) => (id === 'bot-1' ? bot : undefined),
        touch() {},
        isGrokBot: () => false,
      },
    } as unknown as Parameters<typeof createOfficeMcp>[0]['remote'],
  });
  const remoteSrv = createServer((req, res) => void remoteMcp.handle(req, res));
  remoteSrv.listen(0, '127.0.0.1');
  await once(remoteSrv, 'listening');
  t.after(() => {
    remoteSrv.closeAllConnections();
    remoteSrv.close();
  });
  const remotePort = (remoteSrv.address() as AddressInfo).port;
  const botRes = await fetch(`http://127.0.0.1:${remotePort}${OFFICE_MCP_PATH}`, {
    method: 'POST',
    headers: {
      host: 'office.tail.ts.net',
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: 'Bearer bot-tok',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whiteboard_card', arguments: { action: 'present', floor: 'api-server', card: 'c-orc' } } }),
  });
  assert.equal(botRes.status, 200);
  const botJson = (await botRes.json()) as { result?: { isError?: boolean; structuredContent?: { code?: string } } };
  assert.equal(botJson.result?.isError, true);
  assert.equal(botJson.result?.structuredContent?.code, 'permission_denied');

  // Guest outbound policy drops whiteboard.present across every preset.
  for (const preset of ['office_view', 'office_edit', 'floor_view', 'floor_edit'] as const) {
    assert.equal(
      guestOutbound(
        { preset },
        { t: 'whiteboard.present', floor: 'f1', card: 'c1', by: { id: 'w1', name: 'A', color: '#fff' } },
        { floor: 'f1' },
        { isOpen: () => true, floorOf: () => 'f1', reposOf: () => undefined, kindOf: () => 'agent' },
      ),
      undefined,
    );
  }
});
