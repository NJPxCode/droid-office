import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { VOICE_UPDATE_PREFIX } from '../src/shared/voice-relay.js';
import { LiveCall, type LiveEvents } from '../src/client/voice/live.js';
/** A stand-in for Gemini's socket: tests play the server's side. */
class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
    queueMicrotask(() => void ((this.readyState = 1), this.onopen?.()));
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  serve(m: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  /** The browser's failure: an error event, then a close event. */
  fail() {
    void ((this.readyState = 3), this.onerror?.(), this.onclose?.({ code: 1006, reason: '' }));
  }
}
const real = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch };
let mints = 0;
beforeEach(() => {
  void ((FakeSocket.all = []), (mints = 0));
  (globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
  globalThis.fetch = (async () => (mints++, new Response(JSON.stringify({ token: `t${mints}`, model: 'gemini-live-1', setup: {}, expiresAt: 0 })))) as typeof fetch;
});
afterEach(() => void (((globalThis as { WebSocket: unknown }).WebSocket = real.WebSocket), (globalThis.fetch = real.fetch)));
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};
function events() {
  const log: string[] = [];
  const on: LiveEvents = {
    ready: (resumed) => log.push(`ready:${resumed}`),
    audio: () => undefined,
    heard: () => undefined,
    said: () => undefined,
    turnEnded: () => undefined,
    interrupted: () => log.push('interrupted'),
    toolCall: () => undefined,
    toolCancelled: (ids) => log.push(`cancelled:${ids}`),
    ended: (error) => log.push(`ended:${error}`),
    reconnecting: () => log.push('reconnecting'),
  };
  return { on, log };
}
async function connected(on: LiveEvents) {
  const call = new LiveCall(on);
  const started = call.start();
  await settle();
  const ws = FakeSocket.all.at(-1)!;
  ws.serve({ setupComplete: {} });
  await started;
  return { call, ws };
}
test('a reply held while Gemini speaks, for a call the owner barged over, is spoken as an update', async () => {
  const { on } = events();
  const { call, ws } = await connected(on);
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'ask_orchestrator', args: { request: 'Merge it' } }] } });
  ws.serve({ serverContent: { outputTranscription: { text: 'Passing that on.' } } });
  call.respond([{ id: 'c1', name: 'ask_orchestrator', response: { result: 'Merged PR 412.', scheduling: 'INTERRUPT' } }]);
  assert.equal(ws.sent.length, 1, 'only the setup went out while Gemini speaks');
  ws.serve({ toolCallCancellation: { ids: ['c1'] } });
  ws.serve({ serverContent: { interrupted: true } });
  assert.deepEqual(ws.sent.slice(1), [{ realtimeInput: { text: `${VOICE_UPDATE_PREFIX} Merged PR 412.` } }]);
  call.close();
});
test('a resume attempt that fails retries once, leaving one session open', async () => {
  const { on, log } = events();
  const { call, ws } = await connected(on);
  ws.serve({ sessionResumptionUpdate: { resumable: true, newHandle: 'h1' } });
  ws.serve({ goAway: {} });
  await settle();
  FakeSocket.all.at(-1)!.fail();
  // The retry waits a second before minting again.
  await new Promise((r) => setTimeout(r, 1100));
  await settle();
  FakeSocket.all.at(-1)!.serve({ setupComplete: {} });
  await settle();
  assert.deepEqual(log, ['ready:false', 'reconnecting', 'ready:true']);
  assert.equal(mints, 3);
  assert.equal(FakeSocket.all.filter((s) => s.readyState === 1).length, 1);
  call.close();
});
test('hanging up while the call sets up ends it at once', async () => {
  const call = new LiveCall(events().on);
  const started = call.start();
  await settle();
  const t = Date.now();
  call.close();
  await assert.rejects(started);
  assert.ok(Date.now() - t < 1000, 'the setup timer does not hold the call open');
  assert.equal(FakeSocket.all[0].readyState, 3);
});
test('a reply arriving while the owner talks waits until they pause', async () => {
  const { call, ws } = await connected(events().on);
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'ask_orchestrator', args: { request: 'Which license?' } }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  ws.serve({ serverContent: { inputTranscription: { text: 'Also, what branch' } } });
  call.respond([{ id: 'c1', name: 'ask_orchestrator', response: { result: 'MIT.', scheduling: 'INTERRUPT' } }]);
  assert.equal(ws.sent.length, 1, 'held while the owner is mid-sentence');
  ws.serve({ serverContent: { outputTranscription: { text: 'On it.' } } });
  ws.serve({ serverContent: { turnComplete: true } });
  await new Promise((r) => setTimeout(r, 1300));
  assert.deepEqual(ws.sent.at(-1), { toolResponse: { functionResponses: [{ id: 'c1', name: 'ask_orchestrator', response: { result: 'MIT.', scheduling: 'INTERRUPT' } }] } });
  call.close();
});
test('a reply Gemini was cut off from before saying a word goes again as an update', async () => {
  const { call, ws } = await connected(events().on);
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'ask_orchestrator', args: { request: 'Which license?' } }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  call.respond([{ id: 'c1', name: 'ask_orchestrator', response: { result: 'MIT.', scheduling: 'INTERRUPT' } }]);
  assert.equal(ws.sent.length, 2);
  // The owner barges in before any of the answer is spoken.
  ws.serve({ serverContent: { inputTranscription: { text: 'Wait' } } });
  ws.serve({ serverContent: { interrupted: true } });
  ws.serve({ serverContent: { outputTranscription: { text: 'Sure.' } } });
  ws.serve({ serverContent: { turnComplete: true } });
  await new Promise((r) => setTimeout(r, 1300));
  assert.deepEqual(ws.sent.at(-1), { realtimeInput: { text: `${VOICE_UPDATE_PREFIX} MIT.` } });
  call.close();
});
test('a reply waits for Gemini to answer what the owner just said, for at most a few seconds', async () => {
  const { call, ws } = await connected(events().on);
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'ask_orchestrator', args: { request: 'Which license?' } }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  ws.serve({ serverContent: { inputTranscription: { text: 'And stop the tests' } } });
  call.respond([{ id: 'c1', name: 'ask_orchestrator', response: { result: 'MIT.', scheduling: 'INTERRUPT' } }]);
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(ws.sent.length, 1, 'the owner paused, but Gemini has not acted on their words yet');
  await new Promise((r) => setTimeout(r, 3300));
  assert.deepEqual(ws.sent.at(-1), { toolResponse: { functionResponses: [{ id: 'c1', name: 'ask_orchestrator', response: { result: 'MIT.', scheduling: 'INTERRUPT' } }] } });
  call.close();
});
test('an error for a call Gemini already dropped is not spoken as an update', async () => {
  const { call, ws } = await connected(events().on);
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'stop_orchestrator', args: {} }] } });
  ws.serve({ toolCallCancellation: { ids: ['c1'] } });
  ws.serve({ serverContent: { turnComplete: true } });
  const before = ws.sent.length;
  call.respond([{ id: 'c1', name: 'stop_orchestrator', response: { error: 'Nothing was stopped.', scheduling: 'INTERRUPT' } }]);
  await settle();
  assert.equal(ws.sent.length, before);
  assert.equal(call.handedAt, 0);
  call.close();
});
test('a refused ask or stop leaves a second instruction from the same utterance prompted', async () => {
  const { call, ws } = await connected(events().on);
  for (const name of ['ask_orchestrator', 'stop_orchestrator']) {
    ws.serve({ toolCall: { functionCalls: [{ id: name, name }] } });
    const refusal = { id: name, name, response: { error: 'Nothing was done.', scheduling: 'INTERRUPT' } };
    call.respond([refusal]);
    ws.serve({ serverContent: { turnComplete: true } });
    assert.deepEqual(ws.sent.at(-1), { toolResponse: { functionResponses: [refusal] } });
    assert.equal(call.handedAt, 0);
  }
  ws.serve({ toolCall: { functionCalls: [{ id: 'a', name: 'ask_orchestrator' }] } });
  call.respond([{ id: 'a', name: 'ask_orchestrator', response: { result: 'Done.', scheduling: 'INTERRUPT' } }]);
  assert.equal(call.handedAt, 0, 'still queued');
  ws.serve({ serverContent: { turnComplete: true } });
  assert.ok(call.handedAt > 0);
  call.close();
});
test('a reply waits while the microphone hears the owner, before Gemini has transcribed a word', async () => {
  let talking = true;
  const { call, ws } = await connected({ ...events().on, talking: () => talking });
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'ask_orchestrator', args: { request: 'How many files?' } }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  call.respond([{ id: 'c1', name: 'ask_orchestrator', response: { result: '19 files.', scheduling: 'INTERRUPT' } }]);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(ws.sent.length, 1, 'held mid-utterance');
  talking = false;
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(ws.sent.at(-1), { toolResponse: { functionResponses: [{ id: 'c1', name: 'ask_orchestrator', response: { result: '19 files.', scheduling: 'INTERRUPT' } }] } });
  call.close();
});
test('handing Gemini a status result does not count as handing it others’ words', async () => {
  const { call, ws } = await connected(events().on);
  ws.serve({ toolCall: { functionCalls: [{ id: 's', name: 'orchestrator_status', args: {} }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  call.respond([{ id: 's', name: 'orchestrator_status', response: { result: { orchestrator: 'resting' }, scheduling: 'INTERRUPT' } }]);
  assert.equal(ws.sent.length, 2);
  assert.equal(call.handedAt, 0);
  call.sendText('[Update from the Orchestrator. Tell the owner.] Done.');
  assert.ok(call.handedAt > 0);
  call.close();
});
test('the talking cap counts from when the hold began, not from when the reply was queued', async () => {
  let talking = false;
  const { call, ws } = await connected({ ...events().on, talking: () => talking });
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'ask_orchestrator', args: { request: 'Count' } }] } });
  ws.serve({ serverContent: { outputTranscription: { text: 'On it.' } } });
  call.sendText('[Update from the Orchestrator. Tell the owner.] Done.');
  const sent = ws.sent.length;
  // Gemini stays busy past the cap, then the owner starts talking.
  await new Promise((r) => setTimeout(r, 300));
  const realNow = Date.now;
  Date.now = () => realNow() + 11_000;
  try {
    talking = true;
    ws.serve({ serverContent: { turnComplete: true } });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(ws.sent.length, sent, 'held while the owner talks');
  } finally {
    Date.now = realNow;
    call.close();
  }
});
