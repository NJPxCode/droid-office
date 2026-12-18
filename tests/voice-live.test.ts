import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { VOICE_TOOLS, VOICE_UPDATE_PREFIX } from '../src/shared/voice-relay.js';
import { VOICE_QUIET_KEY, VOICE_QUIET_NOTE } from '../src/shared/live-delivery.js';
import { LiveCall, type LiveEvents } from '../src/client/voice/live.js';
import { geminiLiveSetup } from '../src/server/gemini-live.js';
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
/** The setup the office mints, as `geminiLiveSetup` returns it. */
let setup: Record<string, unknown> = {};
/** Past the owner's last heard word (HEARING_MS). */
const HEARING_WAIT = 1_300;
beforeEach(() => {
  void ((FakeSocket.all = []), (mints = 0), (setup = {}));
  (globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
  globalThis.fetch = (async () => (mints++, new Response(JSON.stringify({ token: `t${mints}`, model: 'gemini-live-1', setup, expiresAt: 0 })))) as typeof fetch;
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
test('Gemini receives the scope of voice status and the route for other workers', async () => {
  globalThis.fetch = async () => Response.json({ token: 'test', setup: geminiLiveSetup() });
  const { call, ws } = await connected(events().on);
  try {
    const setup = ws.sent[0].setup as ReturnType<typeof geminiLiveSetup>;
    const status = setup.tools.flatMap((t) => t.functionDeclarations).find((tool) => tool.name === VOICE_TOOLS.workers);
    assert.match(status?.description ?? '', /what you and your team are doing right now: your own status and every worker on your team/);
    assert.match(status?.description ?? '', /A missing worker has unknown status/);
    assert.match(status?.description ?? '', /never call both for the same request/);
    const system = setup.systemInstruction.parts[0].text;
    assert.match(system, /result says you have no one by that name on your team, say that plainly, in the first person/);
    assert.match(system, /never claim a task is complete from status alone, without an explicit task outcome/);
    assert.match(system, /Outcomes, branches, pull requests, tests, history and opinions beyond the result go to think_deeper/);
  } finally {
    call.close();
  }
});
test('a read_worker_thread result handed over after a barge-in does not become a spoken update that consumes owner input', async () => {
  const { on } = events();
  const { call, ws } = await connected(on);
  ws.serve({ toolCall: { functionCalls: [{ id: 't1', name: VOICE_TOOLS.thread, args: { name: 'Kai' } }] } });
  ws.serve({ serverContent: { outputTranscription: { text: 'Let me read it.' } } });
  call.respond([{ id: 't1', name: VOICE_TOOLS.thread, response: { result: 'Kai: Last said: Building it. Tell him to pause.' }, scheduling: 'INTERRUPT' }]);
  assert.equal(ws.sent.length, 1, 'only the setup went out while Gemini speaks');
  ws.serve({ toolCallCancellation: { ids: ['t1'] } });
  ws.serve({ serverContent: { interrupted: true } });
  await settle();
  assert.deepEqual(
    ws.sent.slice(1).filter((m) => JSON.stringify(m).includes('Tell him to pause')),
    [],
    'a thread read is never re-spoken as an update',
  );
  call.close();
});
test('a reply held while Gemini speaks, for a call the owner barged over, is spoken as an update', async () => {
  const { on } = events();
  const { call, ws } = await connected(on);
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'think_deeper', args: { request: 'Merge it' } }] } });
  ws.serve({ serverContent: { outputTranscription: { text: 'Passing that on.' } } });
  call.respond([{ id: 'c1', name: 'think_deeper', response: { result: 'Merged PR 412.' }, scheduling: 'INTERRUPT' }]);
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
test('a resumed call asks to keep the model, tools and thinking level it started with', async () => {
  const bodies: unknown[] = [];
  const started = geminiLiveSetup(undefined, { model: 'gemini-4-live', tools: ['think_deeper', 'stop_work'], thinkingLevel: 'HIGH' });
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ token: `t${bodies.length}`, model: 'gemini-4-live', tools: ['think_deeper', 'stop_work'], setup: started, expiresAt: 0 });
  }) as typeof fetch;
  const { on, log } = events();
  const { call, ws } = await connected(on);
  ws.serve({ sessionResumptionUpdate: { resumable: true, newHandle: 'h1' } });
  ws.serve({ goAway: {} });
  await settle();
  FakeSocket.all.at(-1)!.serve({ setupComplete: {} });
  await settle();
  assert.deepEqual(log, ['ready:false', 'reconnecting', 'ready:true']);
  assert.deepEqual(bodies, [{}, { handle: 'h1', model: 'gemini-4-live', tools: ['think_deeper', 'stop_work'], thinkingLevel: 'HIGH' }]);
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
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'think_deeper', args: { request: 'Which license?' } }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  ws.serve({ serverContent: { inputTranscription: { text: 'Also, what branch' } } });
  call.respond([{ id: 'c1', name: 'think_deeper', response: { result: 'MIT.' }, scheduling: 'INTERRUPT' }]);
  assert.equal(ws.sent.length, 1, 'held while the owner is mid-sentence');
  ws.serve({ serverContent: { outputTranscription: { text: 'On it.' } } });
  ws.serve({ serverContent: { turnComplete: true } });
  await new Promise((r) => setTimeout(r, 1300));
  assert.deepEqual(ws.sent.at(-1), { toolResponse: { functionResponses: [{ id: 'c1', name: 'think_deeper', response: { result: 'MIT.' }, scheduling: 'INTERRUPT' }] } });
  call.close();
});
test('a reply Gemini was cut off from before saying a word goes again as an update', async () => {
  const { call, ws } = await connected(events().on);
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'think_deeper', args: { request: 'Which license?' } }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  call.respond([{ id: 'c1', name: 'think_deeper', response: { result: 'MIT.' }, scheduling: 'INTERRUPT' }]);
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
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'think_deeper', args: { request: 'Which license?' } }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  ws.serve({ serverContent: { inputTranscription: { text: 'And stop the tests' } } });
  call.respond([{ id: 'c1', name: 'think_deeper', response: { result: 'MIT.' }, scheduling: 'INTERRUPT' }]);
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(ws.sent.length, 1, 'the owner paused, but Gemini has not acted on their words yet');
  await new Promise((r) => setTimeout(r, 3300));
  assert.deepEqual(ws.sent.at(-1), { toolResponse: { functionResponses: [{ id: 'c1', name: 'think_deeper', response: { result: 'MIT.' }, scheduling: 'INTERRUPT' }] } });
  call.close();
});
test('an error for a call Gemini already dropped is not spoken as an update', async () => {
  const { call, ws } = await connected(events().on);
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'stop_work', args: {} }] } });
  ws.serve({ toolCallCancellation: { ids: ['c1'] } });
  ws.serve({ serverContent: { turnComplete: true } });
  const before = ws.sent.length;
  call.respond([{ id: 'c1', name: 'stop_work', response: { error: 'Nothing was stopped.' }, scheduling: 'INTERRUPT' }]);
  await settle();
  assert.equal(ws.sent.length, before);
  assert.equal(call.handedAt, 0);
  call.close();
});
test('a refused ask or stop leaves a second instruction from the same utterance prompted', async () => {
  const { call, ws } = await connected(events().on);
  for (const name of ['think_deeper', 'stop_work']) {
    ws.serve({ toolCall: { functionCalls: [{ id: name, name }] } });
    const refusal = { id: name, name, response: { error: 'Nothing was done.' }, scheduling: 'INTERRUPT' as const };
    call.respond([refusal]);
    ws.serve({ serverContent: { turnComplete: true } });
    assert.deepEqual(ws.sent.at(-1), { toolResponse: { functionResponses: [refusal] } });
    assert.equal(call.handedAt, 0);
  }
  ws.serve({ toolCall: { functionCalls: [{ id: 'a', name: 'think_deeper' }] } });
  call.respond([{ id: 'a', name: 'think_deeper', response: { result: 'Done.' }, scheduling: 'INTERRUPT' }]);
  assert.equal(call.handedAt, 0, 'still queued');
  ws.serve({ serverContent: { turnComplete: true } });
  assert.ok(call.handedAt > 0);
  call.close();
});
test('a reply waits while the microphone hears the owner, before Gemini has transcribed a word', async () => {
  let talking = true;
  const { call, ws } = await connected({ ...events().on, talking: () => talking });
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'think_deeper', args: { request: 'How many files?' } }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  call.respond([{ id: 'c1', name: 'think_deeper', response: { result: '19 files.' }, scheduling: 'INTERRUPT' }]);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(ws.sent.length, 1, 'held mid-utterance');
  talking = false;
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(ws.sent.at(-1), { toolResponse: { functionResponses: [{ id: 'c1', name: 'think_deeper', response: { result: '19 files.' }, scheduling: 'INTERRUPT' }] } });
  call.close();
});
test('handing Gemini a status result does not count as handing it others’ words', async () => {
  const { call, ws } = await connected(events().on);
  ws.serve({ toolCall: { functionCalls: [{ id: 's', name: 'check_workers', args: {} }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  call.respond([{ id: 's', name: 'check_workers', response: { result: { orchestrator: 'resting' } }, scheduling: 'INTERRUPT' }]);
  assert.equal(ws.sent.length, 2);
  assert.equal(call.handedAt, 0);
  call.sendText('[Update from the Orchestrator. Tell the owner.] Done.');
  assert.ok(call.handedAt > 0);
  call.close();
});
test('the talking cap counts from when the hold began, not from when the reply was queued', async () => {
  let talking = false;
  const { call, ws } = await connected({ ...events().on, talking: () => talking });
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'think_deeper', args: { request: 'Count' } }] } });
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
test('a barge-in after a later tool-only response does not replay an update handed before it', async (t) => {
  const { call, ws } = await connected(events().on);
  t.after(() => call.close());
  call.sendText(`${VOICE_UPDATE_PREFIX} Byte merged PR 412.`);
  ws.serve({ toolCall: { functionCalls: [{ id: 's', name: 'check_workers' }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  call.respond([{ id: 's', name: 'check_workers', response: { result: { orchestrator: 'idle' } }, scheduling: 'INTERRUPT' }]);
  const sent = ws.sent.length;
  ws.serve({ serverContent: { interrupted: true } });
  ws.serve({ serverContent: { turnComplete: true } });
  await new Promise((r) => setTimeout(r, HEARING_WAIT));
  assert.equal(ws.sent.length, sent, 'Gemini moved on to the status result, so the barge-in does not resend the update');
});
const HIGH = { model: 'models/gemini-live-1', generationConfig: { responseModalities: ['AUDIO'], thinkingConfig: { thinkingLevel: 'HIGH' } } };
const progress = (interactionStatus: 'IN_PROGRESS' | 'IDLE') => ({ serverContent: { turnComplete: true, interactionStatus } });
test('at HIGH queued text never blocks a tool response or gets folded into the answer', async (t) => {
  setup = HIGH;
  const { call, ws } = await connected(events().on);
  t.after(() => call.close());
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'think_deeper' }] } });
  ws.serve({ serverContent: { outputTranscription: { text: 'Hmm...' } } });
  const update = `${VOICE_UPDATE_PREFIX} Byte merged PR 412.`;
  call.sendText(update);
  const answer = { id: 'c1', name: 'think_deeper', response: { result: 'Four.' } };
  call.respond([{ ...answer, scheduling: 'INTERRUPT' }]);
  assert.deepEqual(ws.sent.slice(1), [{ toolResponse: { functionResponses: [answer] } }]);
  ws.serve(progress('IN_PROGRESS'));
  assert.equal(ws.sent.length, 2);
  ws.serve({ serverContent: { outputTranscription: { text: 'Four.' } } });
  ws.serve(progress('IN_PROGRESS'));
  ws.serve({ serverContent: { interactionStatus: 'IDLE' } });
  assert.deepEqual(ws.sent.slice(2), [{ realtimeInput: { text: update } }]);
});
test('at HIGH the rest of an interrupted filler cannot have spoken the reply just handed over', async (t) => {
  setup = HIGH;
  const { call, ws } = await connected(events().on);
  t.after(() => call.close());
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'think_deeper' }] } });
  ws.serve({ serverContent: { outputTranscription: { text: 'Hmm...' } } });
  call.respond([{ id: 'c1', name: 'think_deeper', response: { result: 'Four.' }, scheduling: 'INTERRUPT' }]);
  ws.serve({ serverContent: { outputTranscription: { text: ' hang on.' } } });
  ws.serve({ serverContent: { interrupted: true } });
  ws.serve(progress('IDLE'));
  assert.deepEqual(ws.sent.slice(2), [{ realtimeInput: { text: `${VOICE_UPDATE_PREFIX} Four.` } }]);
});
test('at HIGH a second filler after the response is no more the answer than the first', async (t) => {
  setup = HIGH;
  const { call, ws } = await connected(events().on);
  t.after(() => call.close());
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'think_deeper' }] } });
  ws.serve({ serverContent: { outputTranscription: { text: 'Hmm...' } } });
  call.respond([{ id: 'c1', name: 'think_deeper', response: { result: 'Four.' }, scheduling: 'INTERRUPT' }]);
  // Gemini keeps reasoning after the first filler and starts another, which the owner talks over.
  ws.serve(progress('IN_PROGRESS'));
  ws.serve({ serverContent: { outputTranscription: { text: 'One moment.' } } });
  ws.serve({ serverContent: { interrupted: true } });
  ws.serve(progress('IDLE'));
  assert.deepEqual(ws.sent.slice(2), [{ realtimeInput: { text: `${VOICE_UPDATE_PREFIX} Four.` } }]);
});
test('at HIGH a reply spoken by the end of the interaction is not replayed by a later barge-in', async (t) => {
  setup = HIGH;
  const { call, ws } = await connected(events().on);
  t.after(() => call.close());
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'think_deeper' }] } });
  call.respond([{ id: 'c1', name: 'think_deeper', response: { result: 'Four.' }, scheduling: 'INTERRUPT' }]);
  ws.serve({ serverContent: { outputTranscription: { text: 'Four.' } } });
  ws.serve(progress('IDLE'));
  ws.serve({ serverContent: { outputTranscription: { text: 'Anything else?' } } });
  ws.serve({ serverContent: { interrupted: true } });
  assert.equal(ws.sent.slice(2).filter((m) => 'realtimeInput' in m).length, 0);
});
test('at HIGH a barge-in partway through the spoken answer does not replay it', async (t) => {
  setup = HIGH;
  const { call, ws } = await connected(events().on);
  t.after(() => call.close());
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'think_deeper' }] } });
  ws.serve(progress('IN_PROGRESS'));
  call.respond([{ id: 'c1', name: 'think_deeper', response: { result: 'Byte merged PR 412 and the release notes are drafted.' }, scheduling: 'INTERRUPT' }]);
  ws.serve({ serverContent: { outputTranscription: { text: 'Byte merged PR 412 and the release notes' } } });
  ws.serve({ serverContent: { inputTranscription: { text: 'Great, thanks' } } });
  ws.serve({ serverContent: { interrupted: true } });
  ws.serve({ serverContent: { outputTranscription: { text: 'You are welcome.' } } });
  ws.serve(progress('IDLE'));
  await new Promise((r) => setTimeout(r, HEARING_WAIT));
  assert.deepEqual(ws.sent.slice(2), [], 'the answer was heard; replaying it makes Gemini read it twice');
});
test('at HIGH a barge-in preserves every outstanding update', async (t) => {
  setup = HIGH;
  const { call, ws } = await connected(events().on);
  t.after(() => call.close());
  const first = `${VOICE_UPDATE_PREFIX} Byte merged PR 412.`;
  const second = `${VOICE_UPDATE_PREFIX} The release notes are drafted.`;
  call.sendText(first);
  ws.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'check_workers' }] } });
  call.sendText(second);
  ws.serve({ serverContent: { interrupted: true } });
  ws.serve(progress('IDLE'));
  await new Promise((r) => setTimeout(r, HEARING_WAIT));
  assert.deepEqual(ws.sent.slice(1), [{ realtimeInput: { text: first } }, { realtimeInput: { text: second } }, { realtimeInput: { text: first } }, { realtimeInput: { text: second } }]);
});
test('at HIGH dropping a stale tool error does not start a wait for an answer', async (t) => {
  setup = HIGH;
  const { call, ws } = await connected(events().on);
  t.after(() => call.close());
  call.respond([{ id: 'old', name: 'stop_work', response: { error: 'Nothing was stopped.' }, scheduling: 'INTERRUPT' }]);
  const text = `${VOICE_UPDATE_PREFIX} Done.`;
  call.sendText(text);
  assert.deepEqual(ws.sent.slice(1), [{ realtimeInput: { text } }]);
});
test('at HIGH a reply goes out mid-filler with no scheduling, and an answered older request is sent quiet', async () => {
  setup = HIGH;
  const { call, ws } = await connected(events().on);
  // As recorded on gemini-live-1 at HIGH: filler, then the call, then another filler while the call is open.
  ws.serve({ serverContent: { inputTranscription: { text: 'What is the newest commit on main?' } } });
  ws.serve({ serverContent: { outputTranscription: { text: 'Let me check on that for you.' } } });
  ws.serve(progress('IN_PROGRESS'));
  ws.serve({
    toolCall: {
      functionCalls: [
        { id: 'inv_1_fc_0_0', name: 'think_deeper', args: { request: 'What is the newest commit on main?' } },
        { id: 'inv_1_fc_0_1', name: 'think_deeper', args: { request: 'And on the website?' } },
      ],
    },
  });
  ws.serve({ serverContent: { outputTranscription: { text: 'hmm... hang on...' } } });
  await new Promise((r) => setTimeout(r, HEARING_WAIT));
  call.respond([
    { id: 'inv_1_fc_0_1', name: 'think_deeper', response: { result: 'f95a6a63 on both.' }, scheduling: 'INTERRUPT' },
    { id: 'inv_1_fc_0_0', name: 'think_deeper', response: { result: 'The Orchestrator answered this together with the newer request.' }, scheduling: 'SILENT' },
  ]);
  assert.deepEqual(ws.sent.at(-1), {
    toolResponse: {
      functionResponses: [
        { id: 'inv_1_fc_0_1', name: 'think_deeper', response: { result: 'f95a6a63 on both.' } },
        { id: 'inv_1_fc_0_0', name: 'think_deeper', response: { result: 'The Orchestrator answered this together with the newer request.', [VOICE_QUIET_KEY]: VOICE_QUIET_NOTE } },
      ],
    },
  });
  assert.ok(call.handedAt > 0);
  call.close();
});
test('at HIGH an update waits until Gemini is idle, not just done with a sentence', async () => {
  setup = HIGH;
  const { call, ws } = await connected(events().on);
  ws.serve({ serverContent: { outputTranscription: { text: 'The newest commit on main is f95a6a63.' } } });
  call.sendText(`${VOICE_UPDATE_PREFIX} Byte merged PR 412.`);
  ws.serve(progress('IN_PROGRESS'));
  await settle();
  assert.equal(ws.sent.length, 1, 'turnComplete alone does not mean idle at HIGH');
  ws.serve({ serverContent: { outputTranscription: { text: 'Anything else?' } } });
  ws.serve(progress('IDLE'));
  assert.deepEqual(ws.sent.at(-1), { realtimeInput: { text: `${VOICE_UPDATE_PREFIX} Byte merged PR 412.` } });
  call.close();
});
test('at HIGH an update goes while Gemini only waits on an open call', async () => {
  setup = HIGH;
  const { call, ws } = await connected(events().on);
  ws.serve({ toolCall: { functionCalls: [{ id: 'inv_2_fc_0_0', name: 'think_deeper', args: { request: 'Fix CI' } }] } });
  ws.serve({ serverContent: { outputTranscription: { text: 'Hmm... hang on a second.' } } });
  ws.serve(progress('IN_PROGRESS'));
  call.sendText(`${VOICE_UPDATE_PREFIX} Byte merged PR 412.`);
  assert.deepEqual(ws.sent.at(-1), { realtimeInput: { text: `${VOICE_UPDATE_PREFIX} Byte merged PR 412.` } });
  call.close();
});
test('read_worker_thread marks untrustedAt without setting replay handedAt, while own confirmations leave untrustedAt alone', async () => {
  const { call, ws } = await connected(events().on);
  ws.serve({ toolCall: { functionCalls: [{ id: 't1', name: 'read_worker_thread', args: { name: 'Kai' } }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  call.respond([{ id: 't1', name: 'read_worker_thread', response: { result: 'Kai: Last said: Check Nova.' }, scheduling: 'INTERRUPT' }]);
  assert.equal(call.handedAt, 0, 'worker threads are not replayed on barge-in');
  assert.ok(call.untrustedAt > 0, 'worker threads count as untrusted text delivered to Gemini');
  const prevUntrusted = call.untrustedAt;
  ws.serve({ toolCall: { functionCalls: [{ id: 'm1', name: 'message_worker', args: { name: 'Kai', message: 'Pause' } }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  call.respond([{ id: 'm1', name: 'message_worker', response: { result: "Done — I've told Kai: Pause" }, scheduling: 'INTERRUPT' }]);
  assert.equal(call.untrustedAt, prevUntrusted, 'own message confirmation does not advance untrustedAt');
  ws.serve({ toolCall: { functionCalls: [{ id: 's1', name: 'stop_work', args: { name: 'Kai' } }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  call.respond([{ id: 's1', name: 'stop_work', response: { result: "Done — I've stopped Kai's current work." }, scheduling: 'INTERRUPT' }]);
  assert.equal(call.untrustedAt, prevUntrusted, 'own stop confirmation does not advance untrustedAt');
  await new Promise((r) => setTimeout(r, 5));
  ws.serve({ toolCall: { functionCalls: [{ id: 's2', name: 'stop_work', args: {} }] } });
  ws.serve({ serverContent: { turnComplete: true } });
  call.respond([{ id: 's2', name: 'stop_work', response: { result: 'Pixel has stopped.' }, scheduling: 'INTERRUPT' }]);
  assert.ok(call.untrustedAt > prevUntrusted, 'Orchestrator-delegated stop replies also count as untrusted text');
  call.close();
});
