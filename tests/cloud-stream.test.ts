import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CloudWorkers } from '../src/server/cloud-workers.js';
import { FactoryApi } from '../src/server/factory/api.js';
import { CloudFeature, type CloudOptions } from '../src/server/factory/cloud.js';
import { CloudStream, type CloudStreamClient, type CloudStreamSource } from '../src/server/factory/cloud-stream.js';
import { CloudStreamMessages } from '../src/server/factory/cloud-stream-messages.js';
import { askAnswer, askMenu, cloudAsk } from '../src/server/factory/cloud-ask.js';
import { canAnswer, workerMenu } from '../src/shared/asks.js';
import { CloudThreadReader } from '../src/server/factory/cloud-thread.js';
import { cloudEntries } from '../src/shared/cloud-thread.js';
import { messageOf, TEXT_MAX, type FactoryMessage } from '../src/shared/factory-sessions.js';
import { DESKS } from '../src/shared/layout.js';
import { presentThread } from '../src/shared/thread-presentation.js';
const KEY = 'fk-test-stream-1234';
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const jitter = () => new Promise<void>((resolve) => setTimeout(resolve, Math.random() * 4));
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((r) => void (resolve = r));
  return { promise, resolve };
}
const USER = { id: 'user-message', role: 'user', createdAt: 1793516009543, seq: 4, content: [{ type: 'text', text: 'Run `ls` once in the current directory, then reply with: ok. Do not read file contents or do anything else.' }] };
const TOOL = { type: 'tool_use', id: 'tool-use', input: { command: 'ls', summary: 'List files in current directory', riskLevel: 'low' }, name: 'Execute' };
const CALL = { id: 'tool-message', role: 'assistant', createdAt: 1793516010615, seq: 5, content: [TOOL] };
const RESULT = { type: 'tool_result', toolUseId: 'tool-use', content: '[Process exited with code 0]', isError: false, messageId: 'tool-result' };
const DELTA = { type: 'assistant_text_delta', messageId: 'assistant-message', blockIndex: 0, textDelta: 'ok' };
const ASSISTANT = { id: 'assistant-message', role: 'assistant', createdAt: 1793516011816, seq: 9, content: [{ type: 'text', text: 'ok' }] };
const COMPLETE = {
  type: 'agent_turn_completed',
  reason: 'completed',
  turnId: USER.id,
  durationMs: 2333,
  tokenUsage: { inputTokens: 657, outputTokens: 63, cacheCreationTokens: 0, cacheReadTokens: 26176, thinkingTokens: 0, factoryCredits: 549 },
};
const IDLE = { type: 'droid_working_state_changed', newState: 'idle' };
const BACKGROUND = { ...IDLE, activity: 'awaiting_background_work', backgroundWork: 1 };
const COMPUTER = {
  id: 'computer',
  providerType: 'byom',
  relayClientUrl: 'wss://relay.factory.ai/v0/computer/computer/client',
  computerIdentity: { publicKey: 'GtSzvU7iBsjXE/Hi8VyK52xPMo2Z3DJ0SLzNwIkvDUc=', keyId: 'test-key-id', algorithm: 'X25519' },
};
const parsed = (raw: readonly unknown[]) => raw.map(messageOf).filter((m): m is FactoryMessage => !!m);
test('interleaved text deltas keep earlier pages intact and canonical messages can reorder the stream', () => {
  const stream = new CloudStreamMessages(parsed([USER]));
  stream.event(DELTA);
  const before = stream.event({ ...DELTA, messageId: 'other', type: 'thinking_text_delta' });
  const after = stream.event({ ...DELTA, textDelta: '!' });
  assert.deepEqual(before[1].blocks, [{ type: 'text', text: 'ok' }]);
  assert.deepEqual(after[1].blocks, [{ type: 'text', text: 'ok!' }]);
  assert.deepEqual(after[2].blocks, [{ type: 'thinking', text: 'ok' }]);
  const final = stream.event({ type: 'create_message', message: ASSISTANT });
  assert.deepEqual(
    final.map((m) => m.id),
    [USER.id, 'other', ASSISTANT.id],
  );
  assert.deepEqual(final[2].blocks, ASSISTANT.content);
});
class Client implements CloudStreamClient {
  message: (message: unknown) => void = () => {};
  closed: () => void = () => {};
  error: (error: Error) => void = () => {};
  loads: string[] = [];
  urls: string[] = [];
  auth?: unknown;
  disconnected = 0;
  failure = false;
  gate?: Promise<void>;
  duringLoad?: () => void;
  snapshot: Record<string, unknown> = { session: { messages: [USER] }, workingState: 'idle', hasOlderMessages: false };
  async connect(url: string) {
    void (this.urls.push(url), await jitter());
    if (this.failure) throw new Error('Failed to send secure-channel hello');
  }
  async authenticate(params: unknown) {
    void ((this.auth = params), await jitter());
  }
  async loadSession(params: { sessionId: string }) {
    return this.loads.push(params.sessionId), this.duringLoad?.(), await this.gate, await jitter(), this.snapshot;
  }
  onTransportMessage(handler: (message: unknown) => void) {
    this.message = handler;
  }
  onConnectionClose(handler: () => void) {
    this.closed = handler;
  }
  onConnectionError(handler: (error: Error) => void) {
    this.error = handler;
  }
  disconnect() {
    this.disconnected++;
  }
  responses: { requestId: string; result: unknown }[] = [];
  sendAskUserResponse(requestId: string, result: unknown) {
    this.responses.push({ requestId, result });
  }
  notify(notification: unknown, sessionId = 'session') {
    this.message({ type: 'notification', method: 'daemon.session_notification', params: { sessionId, notification } });
  }
}
function rig(t: test.TestContext) {
  let key: string | undefined = KEY;
  let connected = true;
  let now = 1_000_000;
  let sources: CloudStreamSource[] = [{ computerId: 'computer', sessionId: 'session' }];
  let computer: unknown = COMPUTER;
  const clients: Client[] = [];
  const warnings: string[] = [];
  const discoveries: string[] = [];
  const snapshots: string[] = [];
  const notifications: string[] = [];
  let reset = 0;
  let prepare: (client: Client) => void = () => {};
  const api = new FactoryApi(KEY, (async (url: string) => (discoveries.push(String(url)), await jitter(), json(computer))) as typeof fetch);
  const reader = new CloudThreadReader(() => (connected ? api : undefined), { now: () => now, streaming: (id) => stream.healthy(id) });
  const stream = new CloudStream({
    api: () => (connected ? api : undefined),
    key: () => key,
    sources: () => sources,
    now: () => now,
    client: (c, k, refresh) => {
      void (assert.equal(c.id, 'computer'), assert.equal(k, key), assert.equal(c.computerIdentity?.keyId, COMPUTER.computerIdentity.keyId), assert.equal(typeof refresh, 'function'));
      const client = new Client();
      return prepare(client), clients.push(client), client;
    },
    reset: () => void (reset++, reader.clear()),
    warn: (m) => warnings.push(m),
    snapshot: (id, s) => void (snapshots.push(id), reader.streamSnapshot(id, (s.session as { messages: unknown[] }).messages)),
    notification: (id, n) => void (notifications.push(String(n.type)), reader.streamEvent(id, n)),
  });
  t.after(() => stream.stop());
  return {
    stream,
    reader,
    clients,
    warnings,
    discoveries,
    snapshots,
    notifications,
    key: (value?: string) => void (key = value),
    connected: (value: boolean) => void (connected = value),
    sources: (value: CloudStreamSource[]) => void (sources = value),
    clock: (ms: number) => void (now += ms),
    computer: (value: unknown) => void (computer = value),
    prepare: (fn: (client: Client) => void) => void (prepare = fn),
    resets: () => reset,
  };
}
test('live messages: text/thinking deltas, final upsert, seq adoption and late REST protection', () => {
  const messages = new CloudStreamMessages(parsed([USER]));
  messages.event({ ...DELTA, textDelta: 'o' });
  const provisional = cloudEntries(messages.values()).at(-1)!;
  void (assert.equal(provisional.text, 'o'), messages.event({ ...DELTA, textDelta: 'k' }), assert.equal(cloudEntries(messages.values()).at(-1)!.text, 'ok'));
  void (messages.event({ type: 'create_message', message: ASSISTANT }), messages.event({ type: 'create_message', message: ASSISTANT }), messages.event({ ...DELTA, textDelta: 'not duplicated' }));
  void (messages.snapshot([{ ...ASSISTANT, content: [{ type: 'text', text: 'o' }] }]),
  assert.deepEqual(
    cloudEntries(messages.values()).map((e) => e.text),
    [USER.content[0].text, 'ok'],
  ));
  void (assert.equal(cloudEntries(messages.values()).at(-1)!.id, provisional.id), assert.equal(cloudEntries(messages.values()).at(-1)!.seq, 9 * 256));
  void (messages.event({ ...DELTA, type: 'thinking_text_delta', messageId: 'thinking', textDelta: 'Considering' }), messages.event({ ...DELTA, type: 'thinking_text_delta', messageId: 'thinking', textDelta: ' a plan' }));
  void (assert.equal(cloudEntries(messages.values()).at(-1)!.kind, 'thinking'), assert.equal(cloudEntries(messages.values()).at(-1)!.text, 'Considering a plan'));
  void (messages.event({ type: 'assistant_message_retracted', messageId: 'thinking' }), messages.snapshot([{ ...ASSISTANT, id: 'thinking' }]), assert.equal(cloudEntries(messages.values()).length, 2));
  const pending = new CloudStreamMessages();
  void (pending.event({ ...DELTA, textDelta: 'o' }), pending.snapshot([ASSISTANT]), pending.event({ ...DELTA, textDelta: '!' }), assert.equal(cloudEntries(pending.values()).at(-1)!.text, 'ok!'));
});
test('cloud history joins ordered pages without reviving retractions or replacing longer text', () => {
  const stream = new CloudStreamMessages(parsed([ASSISTANT, CALL]));
  const earlier = { ...USER, id: 'earlier', seq: 2 };
  assert.deepEqual(stream.merge(parsed([USER, earlier]), true), parsed([earlier, USER, CALL, ASSISTANT]));
  stream.event({ type: 'assistant_message_retracted', messageId: ASSISTANT.id });
  stream.snapshot([ASSISTANT, { ...USER, content: [{ type: 'text', text: 'R' }] }]);
  assert.deepEqual(stream.values(), parsed([earlier, USER, CALL]));
});
test('thread cache: sessions the stream fills are never evicted by others', () => {
  const reader = new CloudThreadReader(() => undefined);
  for (let i = 0; i < 9; i++) reader.streamSnapshot(`live-${i}`, [{ ...USER, id: `user-${i}` }]);
  void (reader.streamEvent('live-0', { ...DELTA, textDelta: 'o' }), reader.streamEvent('live-0', { ...DELTA, textDelta: 'k' }));
  for (let i = 0; i < 9; i++) assert.equal(reader.messages(`live-${i}`).length, i === 0 ? 2 : 1, `live-${i} kept its held messages`);
  void (assert.equal(cloudEntries(reader.messages('live-0')).at(-1)?.text, 'ok', 'deltas build on the snapshot, not on an empty base'), reader.forget('live-3'), assert.equal(reader.messages('live-3').length, 0));
});
test('live messages: tool arguments grow, canonical calls dedupe, results correlate and REST enriches seq', () => {
  const messages = new CloudStreamMessages(parsed([USER]));
  void (messages.event({ type: 'tool_call', toolUse: { ...TOOL, input: {} } }), messages.event({ type: 'tool_call', toolUse: TOOL }));
  const provisional = cloudEntries(messages.values()).find((e) => e.kind === 'tool')!;
  void (assert.equal(JSON.parse(provisional.input!).command, 'ls'), messages.event({ type: 'create_message', message: CALL }), messages.event(RESULT), messages.event(RESULT));
  messages.snapshot([CALL, { id: RESULT.messageId, role: 'tool', createdAt: 1793516011000, seq: 8, content: [RESULT] }]);
  const tools = cloudEntries(messages.values()).filter((e) => e.kind === 'tool');
  void (assert.equal(tools.length, 1), assert.equal(tools[0].id, provisional.id), assert.equal(tools[0].seq, 5 * 256), assert.equal(tools[0].resultSeq, tools[0].seq + 1), assert.equal(tools[0].output, RESULT.content));
  void (assert.equal(tools[0].error, false), messages.event({ ...RESULT, isError: true }), assert.equal(cloudEntries(messages.values()).find((e) => e.kind === 'tool')!.error, true));
});
test('live messages: an interrupted streamed tool result presents as cancelled, not failed', () => {
  const messages = new CloudStreamMessages(parsed([USER]));
  void (messages.event({ type: 'create_message', message: CALL }), messages.event({ ...RESULT, content: 'Tool execution cancelled by user', isError: true }));
  const entries = cloudEntries(messages.values());
  const tool = entries.find((e) => e.kind === 'tool')!;
  assert.equal(tool.resultSeq, tool.seq + 1);
  const activity = presentThread(entries, false).find((row) => row.kind === 'activity');
  void (assert.ok(activity?.kind === 'activity'), assert.equal(activity.state, 'cancelled'));
});
test('live messages: snapshots without seq, hidden context, invalid deltas and bounded output', () => {
  const messages = new CloudStreamMessages();
  messages.snapshot([
    { ...USER, seq: undefined },
    { ...ASSISTANT, seq: undefined },
  ]);
  const seq = messages.values().at(-1)!.seq;
  void (messages.event({ ...DELTA, textDelta: ' again' }), assert.equal(cloudEntries(messages.values()).at(-1)!.text, 'ok again'), assert.equal(messages.values().at(-1)!.seq, seq));
  void (messages.event({ type: 'create_message', message: { ...ASSISTANT, visibility: 'llm_only' } }), assert.equal(messages.values().length, 1));
  for (const n of [null, { ...DELTA, blockIndex: -1 }, { ...DELTA, blockIndex: 256 }, { ...DELTA, textDelta: null }, { type: 'tool_call' }, { type: 'tool_result' }]) messages.event(n);
  void (messages.event({ ...DELTA, messageId: 'bounded', textDelta: 'x'.repeat(TEXT_MAX + 1000) }), assert.equal(messages.values().at(-1)!.blocks[0].type, 'text'));
  void (assert.equal((messages.values().at(-1)!.blocks[0] as { text: string }).text.length, TEXT_MAX), messages.merge(parsed(Array.from({ length: 1505 }, (_, i) => ({ ...ASSISTANT, id: `bounded-${i}`, seq: i + 20 })))));
  void (assert.equal(messages.values().length, 1500), assert.equal(messages.takeTrimmed(), true), assert.equal(messages.takeTrimmed(), false), messages.merge(parsed([USER]), true));
  void (assert.equal(messages.values().length, 1500), assert.equal(messages.values().at(-1)!.id, 'bounded-1504'), assert.equal(messages.takeTrimmed(), false));
});
test('relay: one pinned connection serves multiple sessions; no permission or AskUser responses', async (t) => {
  const r = rig(t);
  void (r.sources([
    { computerId: 'computer', sessionId: 'session' },
    { computerId: 'computer', sessionId: 'second' },
  ]),
  r.prepare((client) => void (client.duringLoad = () => client.notify(DELTA))));
  void (await r.stream.sync(), assert.equal(r.clients.length, 1), assert.deepEqual(r.clients[0].urls, [COMPUTER.relayClientUrl]), assert.deepEqual(r.clients[0].loads, ['session', 'second']));
  void (assert.equal(r.stream.healthy('session'), true), assert.equal(r.stream.healthy('second'), true), assert.equal(r.stream.healthy('other'), false), assert.deepEqual(r.snapshots, ['session', 'second']));
  assert.ok(r.notifications.includes('assistant_text_delta'));
  const before = r.notifications.length;
  r.clients[0].message({ type: 'request', method: 'daemon.request_permission', params: { sessionId: 'session' } });
  void (r.clients[0].message({ type: 'request', method: 'daemon.ask_user', params: { sessionId: 'session' } }), r.clients[0].notify(DELTA, 'unrelated'), assert.equal(r.notifications.length, before));
  void (assert.deepEqual(r.clients[0].responses, []), await r.stream.sync(), assert.equal(r.clients[0].loads.length, 2), r.clients[0].notify({ type: 'session_unsubscribed' }));
  void (assert.equal(r.stream.healthy('session'), false), await r.stream.sync(), assert.equal(r.stream.healthy('session'), true), assert.equal(r.clients[0].loads.length, 3));
  void (r.sources([{ computerId: 'computer', sessionId: 'second' }]), await r.stream.sync(), assert.equal(r.stream.healthy('session'), false), assert.equal(r.clients[0].disconnected, 0), r.sources([]));
  void (await r.stream.sync(), assert.equal(r.clients[0].disconnected, 1));
});
test('relay: failure keeps REST usable, logs once, backs off 30s to 5min and recovers', async (t) => {
  const r = rig(t);
  void (r.prepare((client) => void (client.failure = true)), await r.stream.sync(), assert.equal(r.stream.healthy('session'), false), assert.equal(r.warnings.length, 1), assert.ok(!r.warnings[0].includes(KEY)));
  void (await r.stream.sync(), assert.equal(r.clients.length, 1));
  for (const wait of [30_000, 60_000, 120_000, 240_000, 300_000]) {
    r.clock(wait - 1);
    const count = r.clients.length;
    void (await r.stream.sync(), assert.equal(r.clients.length, count), r.clock(1), await r.stream.sync(), assert.equal(r.clients.length, count + 1));
  }
  void (assert.equal(r.warnings.length, 1), r.prepare(() => {}), r.clock(300_000), await r.stream.sync(), assert.equal(r.stream.healthy('session'), true));
  void (r.clients.at(-1)!.error(new Error(`Untrusted error containing ${KEY}`)), assert.equal(r.stream.healthy('session'), false), assert.equal(r.warnings.length, 2));
  void (assert.ok(r.warnings.every((m) => !m.includes(KEY))), r.clock(30_000), await r.stream.sync(), r.clients.at(-1)!.closed(), assert.equal(r.stream.healthy('session'), false));
  const api = new FactoryApi(KEY, (async () => json({ messages: [ASSISTANT] })) as typeof fetch);
  const reader = new CloudThreadReader(() => api);
  assert.equal((await reader.read({ sessionId: 'session', busy: true, createdAt: 0 })).entries[0].text, 'ok');
});
test('relay: credential replacement/rejection and shutdown discard in-flight events and snapshots', async (t) => {
  const r = rig(t);
  const gate = deferred();
  const loading = deferred();
  r.prepare((client) => void ((client.gate = gate.promise), (client.duringLoad = loading.resolve)));
  const pending = r.stream.sync();
  void (await loading.promise, r.key(undefined), await r.stream.sync());
  const count = r.notifications.length;
  void (r.clients[0].notify(DELTA), gate.resolve(), await pending, assert.equal(r.snapshots.length, 0), assert.equal(r.notifications.length, count), assert.equal(r.clients[0].disconnected, 1), r.prepare(() => {}));
  void (r.key('fk-test-replacement'), await r.stream.sync(), assert.equal(r.stream.healthy('session'), true), r.connected(false), await r.stream.sync(), assert.equal(r.stream.healthy('session'), false));
  void (assert.ok(r.resets() >= 4), r.stream.stop(), r.connected(true), r.stream.start(), await r.stream.sync(), assert.equal(r.clients.length, 2));
});
test('relay: invalid discovery cannot downgrade a published pin or send credentials to another host', async (t) => {
  for (const computer of [{ ...COMPUTER, relayClientUrl: 'wss://untrusted.example/client' }, { ...COMPUTER, computerIdentity: { keyId: 'broken' } }, {}]) {
    const r = rig(t);
    void (r.computer(computer), await r.stream.sync(), assert.equal(r.clients.length, 0), assert.equal(r.stream.healthy('session'), false), assert.equal(r.warnings.length, 1));
  }
});
test('cloud pagination includes an exact byte boundary and moves one entry back for one extra byte', async () => {
  const source = { sessionId: 'session', busy: false, createdAt: 0 };
  const text = '漢\t"a'.repeat(3500);
  const raw = Array.from({ length: 31 }, (_, seq) => ({ ...ASSISTANT, seq, id: `m${seq}`, content: [{ type: 'text', text }] }));
  const size = () => Buffer.byteLength(JSON.stringify(cloudEntries(parsed(raw))));
  raw[0].content[0].text += 'x'.repeat(900_000 - size());
  assert.equal(size(), 900_000);
  for (const extra of ['', 'y']) {
    const reader = new CloudThreadReader(() => new FactoryApi(KEY), { now: () => 1000 });
    raw[0].content[0].text += extra;
    reader.streamSnapshot(source.sessionId, raw);
    const page = await reader.read(source);
    assert.equal(page.hasMore, !!extra);
    assert.deepEqual(page.entries, cloudEntries(parsed(raw)).slice(extra.length));
    if (extra) assert.deepEqual((await reader.read(source, page.entries[0].seq)).entries, cloudEntries(parsed(raw)).slice(0, 1));
  }
});
test('cloud pages retain UTF-8 limits and refresh after busy transitions and retractions', async () => {
  const reader = new CloudThreadReader(() => new FactoryApi(KEY), { now: () => 1000 });
  const source = { sessionId: 'session', busy: true, createdAt: 0 };
  const text = '漢'.repeat(4000);
  reader.streamSnapshot(
    'session',
    Array.from({ length: 100 }, (_, seq) => ({ ...ASSISTANT, seq, id: `m${seq}`, content: [{ type: 'text', text }] })),
  );
  const first = await reader.read(source);
  assert.ok(first.hasMore && first.entries.length < 100);
  assert.ok(Buffer.byteLength(JSON.stringify(first.entries)) <= 900_000);
  assert.ok(Buffer.byteLength(JSON.stringify(first.entries)) + Buffer.byteLength(text) > 900_000);
  reader.streamEvent('session', IDLE);
  assert.deepEqual(await reader.read(source), first);
  reader.streamEvent('session', { type: 'assistant_message_retracted', messageId: 'm99' });
  assert.equal((await reader.read(source)).entries.at(-1)?.seq, first.entries.at(-2)?.seq);
  reader.streamSnapshot('session', [{ ...CALL, seq: 101 }]);
  for (const busy of [true, false, true]) {
    const row = (await reader.read({ ...source, busy })).presentation?.rows.at(-1);
    assert.ok(row?.kind === 'activity' && row.live === busy);
  }
});
test('reader: healthy streams slow REST reads and stale pages never clobber deltas or canonical results', async () => {
  let now = 1000;
  let reads = 0;
  let healthy = true;
  const api = new FactoryApi(KEY, (async () => (reads++, await jitter(), json({ messages: [USER, { ...ASSISTANT, content: [{ type: 'text', text: 'o' }] }] }))) as typeof fetch);
  const reader = new CloudThreadReader(() => api, { now: () => now, streaming: () => healthy, busyEveryMs: 0 });
  const source = { sessionId: 'session', busy: true, createdAt: 0 };
  void (reader.streamSnapshot('session', [USER]), reader.streamEvent('session', DELTA), assert.equal((await reader.read(source)).entries.at(-1)!.text, 'ok'), assert.equal(reads, 0));
  void (reader.absorb('session', [USER, { ...ASSISTANT, content: [{ type: 'text', text: 'o' }] }]), assert.equal((await reader.read(source)).entries.at(-1)!.text, 'ok'), (now += 60_001));
  void (assert.equal((await reader.read(source)).entries.at(-1)!.text, 'ok'), assert.equal(reads, 1), (healthy = false), await reader.read(source));
  void (assert.equal(reads, 1, 'fallback shares the background reconciliation already in flight'), await reader.read(source), assert.equal(reads, 2));
});
test('cloud feature: stream events drive busy/tool/completion, stale REST cannot rewind them, and removal disconnects', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cloud-stream-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cloud = new CloudWorkers(dir, { deskTaken: () => false, names: () => [], pool: { names: ['Ada'], colors: ['#fff'] } }, { update: () => {}, remove: () => {} });
  const worker = cloud.add({ deskId: DESKS.find((d) => !d.beanbag)!.id, by: 'owner', sessionId: 'session', cloud: { computerId: 'computer', computerName: 'mac-mini', providerType: 'byom' } });
  let connected = true;
  const pollStarted = deferred();
  const pollAnswer = deferred();
  const client = new Client();
  const api = new FactoryApi(KEY, (async (url: string) =>
    String(url).includes('/computers/') ? json(COMPUTER) : (pollStarted.resolve(), await pollAnswer.promise, json({ sessionId: 'session', status: 'running', messageCount: 0, updatedAt: 1 }))) as typeof fetch);
  const feature = new CloudFeature(
    { api: () => (connected ? api : undefined), changed: () => {}, pollSoon: () => {}, toast: () => {} },
    { floors: () => [{ id: 'floor', name: 'project', cloud, unstage: () => {} }], computers: () => undefined, agentArgs: [], toast: () => {}, key: () => (connected ? KEY : undefined), streamClient: () => client },
  );
  void (t.after(() => feature.stop()), await feature.stream!.sync(), client.notify({ type: 'droid_working_state_changed', newState: 'thinking' }), assert.equal(cloud.get(worker.id)!.status, 'working'));
  void (client.notify({ type: 'droid_working_state_changed', newState: 'waiting_for_tool_confirmation' }), assert.equal(cloud.get(worker.id)!.status, 'needs_input'));
  void (client.notify({ type: 'droid_working_state_changed', newState: 'executing_tool' }), client.notify({ type: 'tool_call', toolUse: TOOL }), assert.match(cloud.get(worker.id)!.activity!, /ls|List files/));
  const poll = feature.poll(api);
  void (await pollStarted.promise, client.notify({ type: 'create_message', message: CALL }), client.notify(RESULT), client.notify(DELTA), client.notify({ type: 'create_message', message: ASSISTANT }));
  void (client.notify(COMPLETE), client.notify(IDLE), assert.equal(cloud.get(worker.id)!.status, 'done'), assert.deepEqual(cloud.turn(worker.id), {}), assert.equal(cloud.get(worker.id)!.activity, 'ok'), pollAnswer.resolve(), await poll);
  assert.equal(cloud.get(worker.id)!.status, 'done');
  const page = await feature.thread(worker.id);
  void (assert.ok(page!.entries.some((e) => e.kind === 'tool' && e.output === RESULT.content)), client.notify({ ...COMPLETE, reason: 'error' }), assert.equal(cloud.get(worker.id)!.status, 'done'));
  void (assert.equal(cloud.get(worker.id)!.activity, 'Factory session ended: error'), (connected = false), feature.connectionChanged(), assert.equal(feature.stream!.healthy('session'), false));
  void (assert.equal(feature.threads.messages('session').length, 0), assert.equal(client.disconnected, 1), feature.reset());
});
function featureRig(t: test.TestContext, answer: (url: string, init: RequestInit) => Promise<Response>, credential = true, options: Partial<CloudOptions> = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cloud-stream-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cloud = new CloudWorkers(dir, { deskTaken: () => false, names: () => [], pool: { names: ['Ada'], colors: ['#fff'] } }, { update: () => {}, remove: () => {} });
  const worker = cloud.add({ deskId: DESKS.find((d) => !d.beanbag)!.id, by: 'owner', sessionId: 'session', cloud: { computerId: 'computer', computerName: 'mac-mini', providerType: 'byom' } });
  let now = 1_000_000;
  let connected = credential;
  const toasts: { floor: string; text: string; level?: string }[] = [];
  const client = new Client();
  const api = new FactoryApi(KEY, (async (url: string, init: RequestInit) => (await jitter(), String(url).includes('/computers/') ? json(COMPUTER) : answer(String(url), init))) as typeof fetch);
  const feature = new CloudFeature(
    { api: () => api, changed: () => {}, pollSoon: () => {}, toast: () => {} },
    {
      floors: () => [{ id: 'floor', name: 'project', cloud, unstage: () => {} }],
      computers: () => undefined,
      agentArgs: [],
      toast: (floor, text, level) => toasts.push({ floor, text, level }),
      key: () => (connected ? KEY : undefined),
      streamClient: () => client,
      now: () => now,
      ...options,
    },
  );
  return t.after(() => feature.stop()), { cloud, dir, toasts, worker, feature, client, api, clock: (ms = 1) => void (now += ms), connect: () => void (connected = true) };
}
test('only a watched cloud turn reads context through the loaded client and retry changes wake its thread', async (t) => {
  const changes: string[] = [];
  const r = featureRig(t, async () => json({}), true, { onThreadChange: (id) => changes.push(id) });
  const reads: string[] = [];
  const gate = deferred();
  Object.assign(r.client, {
    getContextStats: async ({ sessionId }: { sessionId: string }) => {
      reads.push(sessionId);
      await gate.promise;
      return { used: 20125, limit: 872000 };
    },
  });
  await r.feature.stream!.sync();
  assert.equal(r.feature.threadLive(r.worker.id)?.status, 'idle');
  r.client.notify({ type: 'droid_working_state_changed', newState: 'thinking' });
  await r.feature.stream!.sync();
  assert.deepEqual(reads, []);
  changes.length = 0;
  r.client.notify({ type: 'llm_retry', reason: 'rate_limited', attempt: 2 });
  assert.deepEqual(changes, [r.worker.id]);
  assert.equal(r.feature.threadLive(r.worker.id)?.retry, 'Retry 2 · Rate limited');
  assert.equal(r.feature.threadLive(r.worker.id)?.context, undefined);
  assert.deepEqual(reads, ['session']);
  gate.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(changes, [r.worker.id, r.worker.id]);
  assert.deepEqual(r.feature.threadLive(r.worker.id)?.context, { used: 20125, limit: 872000 });
  assert.equal(r.worker.contextPercent, 2);
  r.client.notify(DELTA);
  assert.equal(r.feature.threadLive(r.worker.id)?.retry, undefined);
  assert.deepEqual(r.client.loads, ['session']);
  r.client.closed();
  assert.equal(r.feature.threadLive(r.worker.id)?.status, 'idle');
  assert.equal(r.feature.threadLive(r.worker.id)?.context, undefined);
});
test('cloud feature: a stream starting during a delayed REST tail cannot rewind live state', async (t) => {
  const started = deferred();
  const answer = deferred();
  const r = featureRig(t, async (url) => (!url.endsWith('/messages?limit=20') ? json({ status: 'idle', messageCount: 2, updatedAt: 1 }) : (started.resolve(), await answer.promise, json({ messages: [USER, ASSISTANT] }))), false);
  void (r.cloud.setStatus(r.worker.id, 'working'), r.cloud.update(r.worker.id, (_, w) => void (w.turn = { seenBusy: true })));
  const polling = r.feature.poll(r.api);
  void (await started.promise, r.connect(), await r.feature.stream!.sync(), r.client.notify({ type: 'droid_working_state_changed', newState: 'executing_tool' }), r.client.notify({ type: 'tool_call', toolUse: TOOL }));
  void (answer.resolve(), await polling, assert.equal(r.cloud.get(r.worker.id)!.status, 'working'), assert.match(r.cloud.get(r.worker.id)!.activity!, /ls|List files/));
});
test('cloud feature: prior completion cannot finish a newer prompt awaiting acceptance', async (t) => {
  const r = featureRig(t, async () => json({ status: 'running' }));
  void (await r.feature.stream!.sync(), r.client.notify({ type: 'create_message', message: USER }), r.clock(), await r.feature.send(r.worker.id, 'Another harmless prompt', []), r.client.notify(COMPLETE));
  void (r.client.notify({ type: 'droid_working_state_changed', newState: 'idle' }), assert.equal(r.cloud.get(r.worker.id)!.status, 'working'), r.clock());
  void (r.client.notify({ type: 'create_message', message: { ...USER, id: 'next-user' } }), r.client.notify({ type: 'droid_working_state_changed', newState: 'thinking' }));
  void (r.client.notify({ ...COMPLETE, turnId: 'next-user' }), r.client.notify(IDLE), assert.equal(r.cloud.get(r.worker.id)!.status, 'done'));
});
test('cloud feature: after a reconnect, a prompt queued behind the running turn outlasts that turn’s completion', async (t) => {
  const r = featureRig(t, async () => json({ status: 'running' }));
  void ((r.client.snapshot = { session: { messages: [{ ...USER, createdAt: 1 }] }, workingState: 'thinking', hasOlderMessages: false }), await r.feature.stream!.sync());
  void (assert.equal(r.cloud.get(r.worker.id)!.status, 'working'), r.clock(), await r.feature.send(r.worker.id, 'Another harmless prompt', []), r.client.notify(COMPLETE));
  void (r.client.notify({ type: 'droid_working_state_changed', newState: 'idle' }), assert.equal(r.cloud.get(r.worker.id)!.status, 'working'), r.clock());
  void (r.client.notify({ type: 'create_message', message: { ...USER, id: 'next-user' } }), r.client.notify({ type: 'droid_working_state_changed', newState: 'thinking' }));
  void (r.client.notify({ ...COMPLETE, turnId: 'next-user' }), r.client.notify(IDLE), assert.equal(r.cloud.get(r.worker.id)!.status, 'done'));
  const late = featureRig(t, async () => json({ status: 'running' }), false);
  void (await late.feature.send(late.worker.id, 'A harmless prompt', []), (late.client.snapshot = { session: { messages: [USER] }, workingState: 'thinking', hasOlderMessages: false }), late.connect());
  void (await late.feature.stream!.sync(), late.client.notify(COMPLETE), late.client.notify(IDLE), assert.equal(late.cloud.get(late.worker.id)!.status, 'done'));
  const lost = featureRig(t, async (url) => (url.includes('/messages') ? json({ messages: [ASSISTANT, USER] }) : json({ status: 'idle', messageCount: 2, updatedAt: 2 })));
  void ((lost.client.snapshot = { session: { messages: [{ ...USER, createdAt: 1 }] }, workingState: 'thinking', hasOlderMessages: false }), await lost.feature.stream!.sync(), lost.clock());
  void (await lost.feature.send(lost.worker.id, 'A harmless prompt', []), lost.client.notify({ type: 'droid_working_state_changed', newState: 'executing_tool' }), lost.client.notify(COMPLETE));
  void (await lost.feature.poll(lost.api), assert.equal(lost.cloud.get(lost.worker.id)!.status, 'working'), lost.clock(30_000), await lost.feature.poll(lost.api));
  assert.equal(lost.cloud.get(lost.worker.id)!.status, 'done');
});
test('cloud feature: idle snapshots finish restored turns but cannot rewind notifications during load', async (t) => {
  const restored = featureRig(t, async () => json({}));
  void (restored.cloud.setStatus(restored.worker.id, 'working'), restored.cloud.update(restored.worker.id, (_, w) => void (w.turn = { seenBusy: true })), await restored.feature.stream!.sync());
  assert.equal(restored.cloud.get(restored.worker.id)!.status, 'done');
  const active = featureRig(t, async () => json({}));
  void ((active.client.duringLoad = () => active.client.notify({ type: 'droid_working_state_changed', newState: 'thinking' })), await active.feature.stream!.sync());
  assert.equal(active.cloud.get(active.worker.id)!.status, 'working');
});
test('cloud feature: a turn that ended before the stream subscribed is finished through REST', async (t) => {
  const r = featureRig(t, async (url) => (url.includes('/messages') ? json({ messages: [ASSISTANT, USER] }) : json({ status: 'idle', messageCount: 2, updatedAt: 1 })), false);
  void (await r.feature.send(r.worker.id, 'A harmless prompt', []), r.connect(), await r.feature.stream!.sync(), assert.equal(r.feature.stream!.healthy('session'), true));
  void (assert.equal(r.cloud.get(r.worker.id)!.status, 'working', 'an idle snapshot alone cannot say the turn ran'), await r.feature.poll(r.api), assert.equal(r.cloud.get(r.worker.id)!.status, 'done'));
  assert.equal(r.cloud.get(r.worker.id)!.activity, 'ok');
});
test('cloud feature: content during a load keeps the snapshot model; a settings update during it wins', async (t) => {
  const content = featureRig(t, async () => json({}));
  void ((content.client.snapshot = { ...content.client.snapshot, settings: { modelId: 'gpt-6-sol' } }), (content.client.duringLoad = () => content.client.notify(DELTA)), await content.feature.stream!.sync());
  assert.equal(content.cloud.get(content.worker.id)!.activeModel, 'gpt-6-sol');
  const settings = featureRig(t, async () => json({}));
  settings.client.snapshot = { ...settings.client.snapshot, settings: { modelId: 'gpt-6-sol' } };
  void ((settings.client.duringLoad = () => settings.client.notify({ type: 'settings_updated', settings: { modelId: 'glm-5.3-flash' } })), await settings.feature.stream!.sync());
  assert.equal(settings.cloud.get(settings.worker.id)!.activeModel, 'glm-5.3-flash');
  const title = featureRig(t, async () => json({}));
  title.client.snapshot = { ...title.client.snapshot, session: { messages: [USER], title: 'Old title' }, settings: { modelId: 'gpt-6-sol', reasoningEffort: 'high' } };
  void ((title.client.duringLoad = () => title.client.notify({ type: 'session_title_updated', title: 'New title' })), await title.feature.stream!.sync(), assert.equal(title.cloud.get(title.worker.id)!.title, 'New title'));
  void (assert.equal(title.cloud.get(title.worker.id)!.activeModel, 'gpt-6-sol'), assert.equal(title.cloud.get(title.worker.id)!.activeEffort, 'high'));
});
test('cloud feature: model substitutions warn once with catalogue names and keep the reported model', async (t) => {
  const names: Record<string, string> = { 'gpt-6-sol': 'GPT 6 Sol', 'deepseek-v4.1-flash-1017': 'DeepSeek V4.1 Flash 1017' };
  const r = featureRig(t, async () => json({}), true, { modelName: (id) => names[id] });
  void (r.cloud.update(r.worker.id, (i) => void (i.model = 'deepseek-v4.1-flash-1017')), (r.client.snapshot = { ...r.client.snapshot, settings: { modelId: 'gpt-6-sol', reasoningEffort: 'high' } }));
  void (await r.feature.stream!.sync(), assert.equal(r.cloud.get(r.worker.id)!.model, 'deepseek-v4.1-flash-1017'), assert.equal(r.cloud.get(r.worker.id)!.activeModel, 'gpt-6-sol'));
  void (assert.equal(r.cloud.get(r.worker.id)!.activeEffort, 'high'), assert.deepEqual(r.toasts, [{ floor: 'floor', text: '☁ Factory runs Ada on GPT 6 Sol, not DeepSeek V4.1 Flash 1017', level: 'warn' }]));
  void (r.client.notify({ type: 'settings_updated', settings: { modelId: 'gpt-6-sol' } }), r.client.notify({ type: 'settings_updated', settings: { modelId: 'glm-5.3-flash' } }));
  void (assert.equal(r.cloud.get(r.worker.id)!.activeModel, 'glm-5.3-flash'), r.feature.stream!.reset(), await r.feature.stream!.sync(), assert.equal(r.toasts.length, 1, 'reconnecting does not repeat the warning'));
  const restored = new CloudWorkers(r.dir, { deskTaken: () => false, names: () => [], pool: { names: ['Ada'], colors: ['#fff'] } }, { update: () => {}, remove: () => {} });
  assert.equal(restored.get(r.worker.id)!.cloud?.modelMismatchWarned, true, 'the warning survives an office restart');
});
test('cloud feature: matching or missing models do not warn; REST substitutions warn with ids', async (t) => {
  const r = featureRig(t, async () => json({ status: 'idle', messageCount: 0, sessionSettings: { model: 'gpt-6-sol', reasoningEffort: 'high' } }), false);
  void (r.cloud.update(r.worker.id, (i) => void (i.model = 'gpt-6-sol')), await r.feature.poll(r.api), assert.equal(r.toasts.length, 0), r.cloud.update(r.worker.id, (i) => void (i.model = 'deepseek-v4.1-flash-1017')));
  void (r.feature.recheck(r.worker.id), await r.feature.poll(r.api), assert.equal(r.toasts[0].text, '☁ Factory runs Ada on gpt-6-sol, not deepseek-v4.1-flash-1017'));
  void (assert.equal(r.cloud.get(r.worker.id)!.activeModel, 'gpt-6-sol'), r.connect(), await r.feature.stream!.sync(), r.client.notify({ type: 'settings_updated', settings: {} }));
  void (r.client.notify({ type: 'settings_updated', settings: { modelId: ' ' } }), assert.equal(r.cloud.get(r.worker.id)!.activeModel, 'gpt-6-sol'), assert.equal(r.toasts.length, 1));
});
test('reader: healthy text keeps growing while the minute REST reconciliation is delayed', async (t) => {
  let now = 1000;
  const started = deferred();
  const answer = deferred();
  t.after(answer.resolve);
  const api = new FactoryApi(KEY, (async () => (await jitter(), started.resolve(), await answer.promise, json({ messages: [USER, ASSISTANT] }))) as typeof fetch);
  const reader = new CloudThreadReader(() => api, { now: () => now, streaming: () => true });
  const source = { sessionId: 'session', createdAt: 0, busy: true };
  void (reader.streamSnapshot('session', [USER]), reader.streamEvent('session', { ...DELTA, blockIndex: 1 }), (now += 60_001));
  let answered = false;
  const first = reader.read(source).then((page) => ((answered = true), page));
  void (await started.promise, assert.equal(answered, true, 'a healthy stream must not wait for REST while live text arrives'), assert.equal((await first).entries.at(-1)!.text, 'ok'));
  void (reader.streamEvent('session', { ...DELTA, blockIndex: 1, textDelta: ' growing' }), assert.equal((await reader.read(source)).entries.at(-1)!.text, 'ok growing'));
});
test('reader: a long block-1 reply grows with every delta and has no completion jump', async () => {
  const api = new FactoryApi(KEY, (async () => void assert.fail('a healthy hydrated stream does not need REST before its reconciliation deadline')) as typeof fetch);
  const reader = new CloudThreadReader(() => api, { now: () => 1000, streaming: () => true });
  const source = { sessionId: 'session', createdAt: 0, busy: true };
  reader.streamSnapshot('session', [USER]);
  let text = '';
  for (let i = 0; i < 2442; i++) void ((text += DELTA.textDelta), reader.streamEvent('session', { ...DELTA, blockIndex: 1 }), assert.equal((await reader.read(source)).entries.at(-1)!.text, text));
  void (reader.streamEvent('session', {
    type: 'create_message',
    message: {
      ...ASSISTANT,
      content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text },
      ],
    },
  }),
  reader.streamEvent('session', COMPLETE));
  void (assert.equal((await reader.read({ ...source, busy: false })).entries.at(-1)!.text, text), reader.absorb('session', [USER, ASSISTANT]));
  assert.equal((await reader.read(source)).entries.at(-1)!.text, text, 'a delayed short REST page cannot shrink the completed reply');
});
test('reader: a streamed snapshot with older history obtains a REST cursor and pages back', async () => {
  const requests: string[] = [];
  const api = new FactoryApi(KEY, (async (url: string) => {
    void (await jitter(), requests.push(String(url)));
    return json(String(url).includes('cursor=older') ? { messages: [{ ...USER, id: 'older-user', seq: 1 }], pagination: { hasMore: false } } : { messages: [USER, ASSISTANT], pagination: { hasMore: true, nextCursor: 'older' } });
  }) as typeof fetch);
  const reader = new CloudThreadReader(() => api, { streaming: () => true });
  reader.streamSnapshot('session', [USER, ASSISTANT], true);
  const page = await reader.read({ sessionId: 'session', createdAt: 0, busy: true }, 4 * 256);
  void (assert.equal(page.entries[0].id, 'older-user:0'), assert.equal(page.hasMore, false), assert.equal(requests.length, 2), assert.ok(requests[1].includes('cursor=older')));
});
const ASK_REQUEST = {
  type: 'request',
  id: 'f84fdf41-17a4-4f4c-adb3-4fa3a7e1a457',
  method: 'daemon.ask_user',
  params: {
    sessionId: 'session',
    toolCallId: 'call_fd66a876f0330f3c_2',
    questions: [
      {
        index: 1,
        topic: 'Series flow',
        question: 'How should a multi-question series flow inside the single overlay?',
        options: ['Guided stepper (Recommended)', 'Fill all, then send'],
        optionDescriptions: ['One overlay for the whole AskUser call.', 'Answer every question in the overlay first.'],
      },
      { index: 2, topic: 'Single pick', question: 'For single-choice questions, should picking an option send it right away?', options: ['Keep explicit submit', 'Pick sends immediately'] },
    ],
  },
};
const PENDING = { requestId: ASK_REQUEST.id, toolCallId: ASK_REQUEST.params.toolCallId, questions: ASK_REQUEST.params.questions.map(({ optionDescriptions: _, ...q }) => q) };
test('cloud: a completed foreground turn owes an automatic wake, not an attention alert', async (t) => {
  const r = featureRig(t, async () => json({ status: 'idle', messageCount: 0 }));
  await r.feature.stream!.sync();
  r.client.notify({ ...IDLE, newState: 'thinking' });
  r.client.notify(COMPLETE);
  assert.equal(r.worker.status, 'working');
  r.client.notify(BACKGROUND);
  r.client.notify(COMPLETE);
  assert.equal(r.feature.threadLive(r.worker.id)?.background, true);
  assert.equal(r.worker.waitingSince, undefined);
  assert.equal(r.worker.acked, true);
  assert.equal(r.feature.busy(), true);
  r.clock(120_000);
  await r.feature.poll(r.api);
  assert.equal(r.worker.status, 'working');
  r.client.notify({ ...IDLE, newState: 'streaming_assistant_message' });
  assert.equal(r.feature.threadLive(r.worker.id)?.background, false);
  r.client.notify({ type: 'create_message', message: ASSISTANT });
  r.client.notify(COMPLETE);
  assert.equal(r.worker.waitingSince, undefined);
  r.client.notify(IDLE);
  assert.equal(r.worker.status, 'done');
  assert.equal(r.worker.acked, false);
  assert.equal(r.worker.activity, 'ok');
  assert.deepEqual(r.cloud.turn(r.worker.id), {});
});
test('cloud: a background snapshot survives a relay outage and a stale REST tail, but not a newer idle report', async (t) => {
  const r = featureRig(t, async (url) => (url.includes('/messages') ? json({ messages: [{ ...ASSISTANT, createdAt: 999_999 }] }) : json({ status: 'idle', messageCount: 2, updatedAt: 1 })));
  r.client.snapshot = { ...r.client.snapshot, activity: BACKGROUND.activity, backgroundWork: 1 };
  r.client.duringLoad = () => r.client.notify(COMPLETE);
  await r.feature.stream!.sync();
  assert.equal(r.feature.threadLive(r.worker.id)?.background, true);
  r.client.closed();
  await r.feature.poll(r.api);
  assert.equal(r.feature.threadLive(r.worker.id)?.background, true);
  assert.equal(r.worker.status, 'working');
  assert.equal(r.worker.waitingSince, undefined);
  r.clock(30_000);
  r.client.duringLoad = () => r.client.notify(IDLE);
  await r.feature.stream!.sync();
  assert.equal(r.feature.threadLive(r.worker.id)?.background, false);
  assert.equal(r.worker.status, 'done');
});
test('cloud: a reconnect that no longer has the question changes to background, not done or stuck on input', async (t) => {
  const r = featureRig(t, async () => json({}));
  await r.feature.stream!.sync();
  r.client.message(ASK_REQUEST);
  assert.equal(r.worker.status, 'needs_input');
  r.client.closed();
  r.clock(30_000);
  r.client.snapshot = { ...r.client.snapshot, activity: BACKGROUND.activity };
  await r.feature.stream!.sync();
  assert.equal(r.feature.threadLive(r.worker.id)?.background, true);
  assert.equal(r.worker.cloud?.menu, undefined);
  r.client.notify(IDLE);
  assert.equal(r.worker.status, 'done');
});
test('cloud: newer background activity wins a plain idle snapshot; input, stop, and exit take precedence', async (t) => {
  const r = featureRig(t, async () => json({}));
  r.client.duringLoad = () => r.client.notify(BACKGROUND);
  await r.feature.stream!.sync();
  assert.equal(r.feature.threadLive(r.worker.id)?.background, true);
  r.client.message(ASK_REQUEST);
  r.client.notify(BACKGROUND);
  assert.equal(r.worker.status, 'needs_input');
  assert.ok(r.worker.cloud?.menu);
  r.client.notify({ type: 'ask_user_resolved', requestIds: [ASK_REQUEST.id] });
  assert.equal(r.feature.threadLive(r.worker.id)?.background, true);
  r.client.notify({ ...COMPLETE, reason: 'cancelled', unstarted: true });
  assert.equal(r.worker.status, 'working');
  r.client.notify({ ...COMPLETE, reason: 'cancelled' });
  assert.equal(r.worker.status, 'done');
  assert.equal(r.feature.threadLive(r.worker.id)?.background, false);
  r.client.notify(BACKGROUND);
  r.client.notify({ type: 'session_process_exited' });
  assert.equal(r.worker.status, 'done');
  assert.equal(r.feature.threadLive(r.worker.id)?.background, false);
});
test('cloud: reconcile a lost idle report after interrupt without letting a delayed sample overwrite a wake', async (t) => {
  const r = featureRig(t, async () => json({ status: 'idle', messageCount: 0 }));
  await r.feature.stream!.sync();
  const sample = deferred();
  const started = deferred();
  Object.assign(r.client, {
    listOpenedSessions: async () => {
      started.resolve();
      await sample.promise;
      return { sessions: [{ sessionId: 'session', workingState: 'idle' }] };
    },
  });
  r.client.notify(BACKGROUND);
  await r.feature.interrupt(r.api, r.worker.id);
  const poll = r.feature.poll(r.api);
  await started.promise;
  r.client.notify({ ...IDLE, newState: 'thinking' });
  sample.resolve();
  await poll;
  assert.equal(r.worker.status, 'working');
  r.client.notify(COMPLETE);
  r.clock(4001);
  await r.feature.poll(r.api);
  assert.equal(r.worker.status, 'done');
});
test('cloud feature: an AskUser held from the relay is answered one question at a time and sent together', async (t) => {
  const r = featureRig(t, async () => json({}));
  void ((r.client.snapshot = { session: { messages: [USER] }, workingState: 'waiting_for_tool_confirmation', pendingAskUserRequests: [PENDING] }), (r.client.duringLoad = () => r.client.message(ASK_REQUEST)));
  await r.feature.stream!.sync();
  const asked = () => r.cloud.get(r.worker.id)!;
  assert.equal(asked().status, 'needs_input');
  const ask = asked().ask;
  void (assert.equal(ask?.kind, 'question'),
  assert.deepEqual(
    ask?.kind === 'question' ? ask.questions.map((q) => q.question) : [],
    PENDING.questions.map((q) => q.question),
  ));
  const first = asked().cloud!.menu!;
  assert.deepEqual(first, {
    question: PENDING.questions[0].question,
    choices: [
      { number: 1, label: 'Guided stepper (Recommended)', description: 'One overlay for the whole AskUser call.' },
      { number: 2, label: 'Fill all, then send', description: 'Answer every question in the overlay first.' },
    ],
    freeText: true,
  });
  void (assert.equal(workerMenu(asked(), undefined), first), assert.equal(canAnswer(asked(), undefined), true), r.client.message(ASK_REQUEST));
  void (assert.equal(asked().cloud!.menu!.choices[0].description, 'One overlay for the whole AskUser call.'), assert.deepEqual(r.client.responses, []));
  assert.match((await r.feature.answer(r.worker.id, { ...first, question: 'Another question' }, { choice: 1 }))!, /changed or was already answered/);
  assert.match((await r.feature.answer(r.worker.id, asked().cloud!.menu!, { choice: 3 }))!, /no longer available/);
  void (assert.equal(await r.feature.answer(r.worker.id, asked().cloud!.menu!, { choice: 1 }), undefined), assert.equal(asked().status, 'needs_input'));
  void (assert.equal(asked().cloud!.menu!.question, PENDING.questions[1].question), assert.deepEqual(r.client.responses, [], 'the session sees only the finished questionnaire'));
  void (r.client.notify({ type: 'session_process_exited' }), r.client.notify({ type: 'droid_working_state_changed', newState: 'idle' }), assert.equal(asked().cloud!.menu!.question, PENDING.questions[1].question));
  void ((r.client.snapshot.workingState = 'idle'), (r.client.duringLoad = () => r.client.notify({ type: 'session_process_exited' })), await r.feature.stream!.sync());
  void (assert.equal(r.feature.stream!.healthy('session'), false, 'an interrupted load does not certify the relay'), (r.client.duringLoad = undefined));
  void ((r.client.snapshot.pendingAskUserRequests = [{ ...PENDING, requestId: 'reissued' }]), await r.feature.stream!.sync(), assert.equal(r.feature.stream!.healthy('session'), true));
  void (assert.equal(asked().cloud!.menu!.question, PENDING.questions[1].question), assert.equal(await r.feature.answer(r.worker.id, asked().cloud!.menu!, { text: '  Keep it, but show a summary  ' }), undefined));
  assert.deepEqual(r.client.responses, [
    {
      requestId: 'reissued',
      result: {
        sessionId: 'session',
        answers: [
          { index: 1, question: PENDING.questions[0].question, answer: 'Guided stepper (Recommended)' },
          { index: 2, question: PENDING.questions[1].question, answer: 'Keep it, but show a summary' },
        ],
      },
    },
  ]);
  void (assert.equal(asked().status, 'working'), assert.equal(asked().ask, undefined), assert.equal(asked().cloud!.menu, undefined));
  assert.match((await r.feature.answer(r.worker.id, first, { choice: 1 }))!, /changed or was already answered/);
});
test('cloud feature: queued questions never displace a blocker and only its own resolution dismisses it', async (t) => {
  const r = featureRig(t, async () => json({}));
  const queued = { ...PENDING, requestId: 'queued', blocking: false, questions: [{ ...PENDING.questions[0], question: 'Later?' }] };
  void ((r.client.snapshot = { session: { messages: [USER] }, workingState: 'waiting_for_tool_confirmation', pendingAskUserRequests: [PENDING, queued] }), await r.feature.stream!.sync());
  const asked = () => r.cloud.get(r.worker.id)!;
  void (assert.equal(asked().cloud!.menu!.question, PENDING.questions[0].question), r.client.message({ ...ASK_REQUEST, id: queued.requestId, params: { ...queued, sessionId: 'session' } }));
  void (r.client.notify({ type: 'ask_user_resolved', requestIds: [queued.requestId] }), r.client.notify({ type: 'ask_user_resolved', requestIds: [ASK_REQUEST.id] }, 'other-session'));
  void (assert.equal(asked().cloud!.menu!.question, PENDING.questions[0].question), r.client.notify({ type: 'ask_user_resolved', requestIds: ['another', ASK_REQUEST.id] }), assert.equal(asked().cloud!.menu, undefined));
  void (assert.equal(asked().status, 'working'), assert.deepEqual(r.client.responses, []), r.client.message(ASK_REQUEST), r.client.notify({ type: 'droid_working_state_changed', newState: 'executing_tool' }));
  void (assert.equal(asked().status, 'working'), assert.equal(asked().ask, undefined), assert.equal(asked().cloud!.menu, undefined), r.client.message(ASK_REQUEST), r.client.closed());
  void ((r.client.snapshot = { session: { messages: [USER] }, workingState: 'idle' }), r.clock(300_000), await r.feature.stream!.sync(), assert.equal(asked().ask, undefined), assert.equal(asked().cloud!.menu, undefined));
  assert.equal(asked().status, 'done');
});
test('cloud feature: resolving a question during load wins over its pending snapshot', async (t) => {
  const r = featureRig(t, async () => json({}));
  r.client.snapshot = { session: { messages: [USER] }, workingState: 'waiting_for_tool_confirmation', pendingAskUserRequests: [PENDING] };
  r.client.duringLoad = () => void (r.client.message({ ...ASK_REQUEST, id: 'reissued' }), r.client.notify({ type: 'ask_user_resolved', requestIds: ['reissued'] }), r.client.message({ ...ASK_REQUEST, id: 'reissued' }));
  void (await r.feature.stream!.sync(), assert.equal(r.cloud.get(r.worker.id)!.cloud!.menu, undefined), assert.notEqual(r.cloud.get(r.worker.id)!.status, 'needs_input'), r.client.closed());
  void ((r.client.snapshot.pendingPermissions = [{ requestId: 'permission', toolUses: [TOOL] }]), r.clock(300_000), await r.feature.stream!.sync(), assert.equal(r.cloud.get(r.worker.id)!.cloud!.menu, undefined));
  void (assert.equal(r.cloud.get(r.worker.id)!.status, 'needs_input'), r.client.message(ASK_REQUEST), r.client.notify({ type: 'ask_user_resolved', requestIds: [PENDING.requestId] }));
  void (assert.equal(r.cloud.get(r.worker.id)!.cloud!.menu, undefined), assert.equal(r.cloud.get(r.worker.id)!.status, 'needs_input', 'answering the question does not resolve the permission'));
  void (r.client.notify({ type: 'permission_resolved', requestId: 'permission' }), assert.equal(r.cloud.get(r.worker.id)!.status, 'working'), assert.deepEqual(r.client.responses, []));
});
test('cloud feature: a resolved replacement permission supersedes the snapshot for its tool', async (t) => {
  const r = featureRig(t, async () => json({}));
  const toolUses = [{ toolUse: TOOL }];
  r.client.snapshot = { session: { messages: [USER] }, workingState: 'waiting_for_tool_confirmation', pendingPermissions: [{ requestId: 'old', toolUses }] };
  r.client.duringLoad = () => void (r.client.message({ type: 'request', method: 'daemon.request_permission', id: 'new', params: { sessionId: 'session', toolUses } }), r.client.notify({ type: 'permission_resolved', requestId: 'new' }));
  void (await r.feature.stream!.sync(), assert.notEqual(r.cloud.get(r.worker.id)!.status, 'needs_input'), assert.deepEqual(r.client.responses, []), r.client.closed(), r.clock(300_000));
  r.client.snapshot.pendingPermissions = [{ requestId: 'old', workerSessionId: 'child-1', toolUses }];
  r.client.duringLoad = () => {
    r.client.message({ type: 'request', method: 'daemon.request_permission', id: 'new', params: { sessionId: 'session', workerSessionId: 'child-2', toolUses } });
    r.client.notify({ type: 'permission_resolved', requestId: 'new' });
  };
  void (await r.feature.stream!.sync(), assert.equal(r.cloud.get(r.worker.id)!.status, 'needs_input'), r.client.notify({ type: 'permission_resolved', requestId: 'old' }));
  assert.equal(r.cloud.get(r.worker.id)!.status, 'working');
});
test('cloud feature: a disconnected relay sends the complete owner answer once by REST, even during reconnect', async (t) => {
  const started = deferred();
  const release = deferred();
  const writes: unknown[] = [];
  const r = featureRig(t, async (url, init) => (writes.push([new URL(url).pathname, init.method, JSON.parse(String(init.body))]), started.resolve(), await release.promise, json({ requestId: PENDING.requestId })));
  void ((r.client.snapshot = { session: { messages: [USER] }, workingState: 'waiting_for_tool_confirmation', pendingAskUserRequests: [PENDING] }), await r.feature.stream!.sync());
  const asked = () => r.cloud.get(r.worker.id)!;
  const submit = (choice: number) => r.feature.answer(r.worker.id, asked().cloud!.menu!, { choice });
  void (assert.equal(await submit(2), undefined), r.client.closed());
  const sending = submit(1);
  void (await started.promise, assert.match((await submit(1))!, /already sending/));
  const loading = deferred();
  const snapshot = deferred();
  void ((r.client.gate = snapshot.promise), (r.client.duringLoad = loading.resolve), r.clock(300_000));
  const reconnect = r.feature.stream!.sync();
  void (await loading.promise, release.resolve(), assert.equal(await sending, undefined), r.client.message(ASK_REQUEST), snapshot.resolve(), await reconnect, assert.equal(asked().cloud!.menu, undefined));
  assert.equal(asked().status, 'working');
  assert.deepEqual(writes, [
    [
      `/api/v0/sessions/session/elicitations/${PENDING.requestId}`,
      'POST',
      {
        answers: [
          { index: 1, question: PENDING.questions[0].question, answer: 'Fill all, then send' },
          { index: 2, question: PENDING.questions[1].question, answer: 'Keep explicit submit' },
        ],
      },
    ],
  ]);
  assert.deepEqual(r.client.responses, []);
});
test('cloud feature: a relay that reported process exit during load cannot take a live answer', async (t) => {
  const loading = deferred();
  const snapshot = deferred();
  let posts = 0;
  const r = featureRig(t, async () => (posts++, new Response(null, { status: 503 })));
  void ((r.client.gate = snapshot.promise), (r.client.duringLoad = () => void (r.client.message(ASK_REQUEST), r.client.notify({ type: 'session_process_exited' }), loading.resolve())));
  const sync = r.feature.stream!.sync();
  await loading.promise;
  const menu = () => r.cloud.get(r.worker.id)!.cloud!.menu!;
  try {
    void (await r.feature.answer(r.worker.id, menu(), { choice: 1 }), assert.match((await r.feature.answer(r.worker.id, menu(), { choice: 2 }))!, /Answer in Factory/));
    void (assert.equal(menu().question, PENDING.questions[1].question), assert.equal(posts, 1), assert.deepEqual(r.client.responses, []));
  } finally {
    void (snapshot.resolve(), await sync);
  }
});
test('cloud feature: unconfirmed answers keep the last question; Factory conflict dismisses it', async (t) => {
  let response = new Response(null, { status: 503 });
  const r = featureRig(t, async () => response);
  void (await r.feature.stream!.sync(), r.client.message(ASK_REQUEST));
  const menu = () => r.cloud.get(r.worker.id)!.cloud!.menu;
  void (await r.feature.answer(r.worker.id, menu()!, { choice: 1 }), r.client.closed());
  const last = menu()!;
  const send = () => r.feature.answer(r.worker.id, last, { choice: 2 });
  void (assert.match((await send())!, /Answer in Factory/), assert.deepEqual(menu(), last), (response = json({ requestId: 'not-this-question' })), assert.match((await send())!, /did not confirm/));
  void (assert.deepEqual(menu(), last), (response = new Response(null, { status: 409 })), assert.match((await send())!, /no longer pending/), assert.equal(menu(), undefined), assert.deepEqual(r.client.responses, []));
});
test('cloud ask: checkbox answers join their labels and a typed one; malformed requests are not shown', () => {
  const ask = cloudAsk('request', { toolCallId: 'call', questions: [{ index: 1, header: 'Areas', question: 'Which flows?', options: ['Single', 'Multiple'], multiSelect: true }] })!;
  assert.equal(ask.questions[0].topic, 'Areas');
  const menu = askMenu(ask.questions[0]);
  void (assert.equal(menu.multiSelect, true), assert.deepEqual(askAnswer(menu, menu, { choices: [2, 1], text: 'Review' }), { answer: 'Single, Multiple, Review' }));
  assert.deepEqual(askAnswer(menu, menu, { choices: [] }), { error: 'Select at least one answer.' });
  assert.deepEqual(askAnswer(menu, menu, { choice: 1 }), { error: 'Select the answers, then submit them together.' });
  assert.deepEqual(askAnswer(menu, menu, { choices: [1, 1] }), { error: 'Those choices are no longer available.' });
  const single = askMenu({ ...ask.questions[0], multiSelect: false });
  void (assert.deepEqual(askAnswer(single, single, { choices: [1] }), { error: 'Pick one answer.' }), assert.deepEqual(askAnswer(single, single, { text: '   ' }), { error: 'Write an answer, or pick one.' }));
  void (assert.equal(cloudAsk('request', { questions: [] }), undefined), assert.equal(cloudAsk('request', { questions: [{ question: 'No options?', options: [''] }] }), undefined));
  assert.equal(cloudAsk(undefined, ASK_REQUEST.params), undefined);
});
test('cloud feature: a REST poll that only says running keeps a held AskUser waiting on the owner', async (t) => {
  const r = featureRig(t, async (url) => (url.includes('/messages') ? json({ messages: [USER] }) : json({ status: 'running', messageCount: 40, updatedAt: 2 })));
  r.cloud.update(r.worker.id, (_, w) => void (w.turn = { sentAt: 1_000_000 - 120_000, countAtSend: 0, seenBusy: true }));
  void ((r.client.snapshot = { session: { messages: [] }, workingState: 'waiting_for_tool_confirmation', pendingAskUserRequests: [PENDING] }), await r.feature.stream!.sync());
  void (assert.equal(r.cloud.get(r.worker.id)!.status, 'needs_input'), await r.feature.poll(r.api), assert.equal(r.cloud.get(r.worker.id)!.status, 'needs_input'), assert.ok(r.cloud.get(r.worker.id)!.cloud!.menu));
});
