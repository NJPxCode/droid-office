import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveReplies, LiveTurns, REASONING_CAP_MS, VOICE_QUIET_KEY, VOICE_QUIET_NOTE, liveDelivery, planLiveFlush, wireResponses } from '../src/shared/live-delivery.js';
import { VOICE_UPDATE_PREFIX, type VoiceToolResponse } from '../src/shared/voice-relay.js';
const answer: VoiceToolResponse = { id: 'new', name: 'ask_orchestrator', response: { result: 'Hired Byte for both.' }, scheduling: 'INTERRUPT' };
const older: VoiceToolResponse = { id: 'old', name: 'ask_orchestrator', response: { result: 'The Orchestrator answered this together with the newer request.' }, scheduling: 'SILENT' };
test('the thinking level in the session setup picks the delivery', () => {
  assert.equal(liveDelivery({}), 'scheduled');
  assert.equal(liveDelivery(undefined), 'scheduled');
  assert.equal(liveDelivery({ generationConfig: { thinkingConfig: { thinkingLevel: 'MINIMAL' } } }), 'scheduled');
  for (const level of ['LOW', 'MEDIUM', 'HIGH', 'high']) assert.equal(liveDelivery({ generationConfig: { thinkingConfig: { thinkingLevel: level } } }), 'background', level);
});
test('a scheduled session sends scheduling beside the response, never inside it', () => {
  assert.deepEqual(wireResponses([answer, older], 'scheduled'), [
    { id: 'new', name: 'ask_orchestrator', response: { result: 'Hired Byte for both.' }, scheduling: 'INTERRUPT' },
    { id: 'old', name: 'ask_orchestrator', response: { result: 'The Orchestrator answered this together with the newer request.' }, scheduling: 'SILENT' },
  ]);
  assert.deepEqual(wireResponses([{ id: 'x', name: 'nope', response: { error: 'No tool named nope.' } }], 'scheduled'), [{ id: 'x', name: 'nope', response: { error: 'No tool named nope.' } }]);
});
test('a background session sends no scheduling, and an answered older request is marked quiet', () => {
  const wire = wireResponses([answer, older], 'background');
  assert.ok(
    wire.every((r) => !('scheduling' in r)),
    'gemini-live-1 closes the call (1007) on any scheduling at LOW and above',
  );
  assert.deepEqual(wire, [
    { id: 'new', name: 'ask_orchestrator', response: { result: 'Hired Byte for both.' } },
    { id: 'old', name: 'ask_orchestrator', response: { result: 'The Orchestrator answered this together with the newer request.', [VOICE_QUIET_KEY]: VOICE_QUIET_NOTE } },
  ]);
  assert.equal(answer.scheduling, 'INTERRUPT', 'the relay’s response is left as it was');
});

test('a background flush sends open tools first and defers direct and stale-call updates', () => {
  const stale = { ...answer, id: 'stale', response: { result: 'Old answer.' } };
  const openCalls = new Set(['new']);
  const update = (r: VoiceToolResponse) => (r.scheduling === 'SILENT' ? undefined : typeof r.response.result === 'string' ? `Update: ${r.response.result}` : undefined);
  const plan = planLiveFlush(
    [
      { kind: 'text', text: 'News.' },
      { kind: 'tool', responses: [answer, older, stale] },
    ],
    openCalls,
    'background',
    update,
  );
  assert.equal(plan.toolsFirst, true);
  assert.equal(plan.sentTool, true);
  assert.deepEqual(plan.deferred, ['News.', 'Update: Old answer.']);
  assert.deepEqual(plan.unspoken, ['Update: Hired Byte for both.']);
  assert.deepEqual(plan.answered, ['new']);
  assert.deepEqual(plan.actions, [{ kind: 'tool', responses: [answer], wire: [{ id: 'new', name: 'ask_orchestrator', response: { result: 'Hired Byte for both.' } }] }]);
  assert.deepEqual([...openCalls], ['new'], 'the transport owns closing its answered calls');
});

const text = { text: true, openCalls: 0 };
const reply = { text: false, openCalls: 1 };
test('a scheduled session holds everything while Gemini speaks or owes an acknowledgement', () => {
  const t = new LiveTurns('scheduled');
  assert.equal(t.hold(reply, 0), 0);
  t.seen({ toolCall: { functionCalls: [{ id: 'c1' }] } }, 0);
  assert.equal(t.hold(reply, 0), Infinity, 'Gemini says “Passing that on.” after the call');
  t.seen({ serverContent: { outputTranscription: { text: 'Sure, passing that on.' } } }, 1);
  t.seen({ serverContent: { turnComplete: true } }, 2);
  assert.equal(t.hold(reply, 2), 0);
  assert.equal(t.hold(text, 2), 0);
});
// Recorded on gemini-live-1 at HIGH: filler, call, filler, then the reply once the response arrives.
const filler = (status: string) => ({ serverContent: { turnComplete: true, interactionStatus: status } });
test('a background session hands a call its response mid-filler, but holds updates while Gemini talks or reasons', () => {
  const t = new LiveTurns('background');
  t.seen({ serverContent: { inputTranscription: { text: 'Ask the Orchestrator what the newest commit on main is.' } } }, 0);
  t.seen({ serverContent: { outputTranscription: { text: 'Let me check on that for you.' } } }, 1_000);
  assert.equal(t.hold(text, 1_000), Infinity, 'an update waits for the filler to end');
  t.seen(filler('IN_PROGRESS'), 1_900);
  assert.equal(t.hold(text, 1_900), REASONING_CAP_MS - 1_900, 'then for Gemini to finish reasoning about the owner’s words');
  t.seen({ toolCall: { functionCalls: [{ id: 'inv_d61c3e4abc37b1af_1_fc_0_0' }] } }, 4_500);
  t.seen({ serverContent: { outputTranscription: { text: 'hmm... hang on...' } } }, 5_000);
  assert.equal(t.hold(reply, 5_000), 0, 'the reasoner takes a response while the talker speaks');
  assert.equal(t.hold({ text: true, openCalls: 1 }, 5_000), Infinity);
  t.seen(filler('IN_PROGRESS'), 8_200);
  assert.equal(t.hold({ text: true, openCalls: 1 }, 8_200), 0, 'in progress only because it waits on our call');
  // The response went out at 60s: Gemini reasons about it, then speaks the answer; an update waits for both.
  t.handed(60_000);
  assert.equal(t.hold(text, 61_000), REASONING_CAP_MS - 1_000, 'the cap restarts with the response, however long the call took');
  t.seen({ serverContent: { outputTranscription: { text: 'The newest commit on main…' } } }, 65_000);
  assert.equal(t.hold(text, 65_000), Infinity);
  t.seen(filler('IDLE'), 72_000);
  assert.equal(t.hold(text, 72_000), 0);
});
test('an update held for background reasoning goes anyway after the cap', () => {
  const t = new LiveTurns('background');
  t.seen({ serverContent: { inputTranscription: { text: 'Think about the release plan' } } }, 1_000);
  assert.equal(t.hold(text, 1_000), REASONING_CAP_MS);
  t.seen(filler('IN_PROGRESS'), 4_000);
  assert.equal(t.hold(text, 4_000), REASONING_CAP_MS - 3_000, 'the cap counts from when reasoning began');
  assert.equal(t.hold(text, 1_000 + REASONING_CAP_MS), 0);
});

test('a background reply is spoken after half its distinct words, capped at eight', () => {
  const reply = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty';
  for (const heard of ['one two three four five six seven', 'one two three four five six seven eight']) {
    const replies = new LiveReplies();
    replies.handed([reply], 'background');
    replies.seen({ serverContent: { outputTranscription: { text: heard } } }, 'background');
    assert.deepEqual(replies.seen({ serverContent: { interrupted: true } }, 'background'), heard.split(' ').length === 8 ? [] : [reply]);
  }
});
test('background replies retain separate coverage and all clear at IDLE', () => {
  const replies = new LiveReplies();
  replies.handed(['alpha beta gamma delta'], 'background');
  replies.handed(['one two three four'], 'background');
  replies.seen({ serverContent: { outputTranscription: { text: 'alpha beta' } } }, 'background');
  assert.deepEqual(replies.seen({ serverContent: { interrupted: true } }, 'background'), ['one two three four']);
  replies.handed(['alpha beta gamma delta', 'one two three four'], 'background');
  assert.deepEqual(replies.seen({ serverContent: { interactionStatus: 'IDLE' } }, 'background'), []);
  assert.deepEqual(replies.seen({ serverContent: { interrupted: true } }, 'background'), []);
});

test('a barge-in ends the utterance in both deliveries', () => {
  for (const d of ['scheduled', 'background'] as const) {
    const t = new LiveTurns(d);
    t.seen({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AA==' } }] } } }, 0);
    assert.equal(t.hold(text, 0), Infinity);
    t.seen({ serverContent: { interrupted: true } }, 10);
    assert.equal(t.hold(text, 10), 0, d);
  }
});
test('a background reply counts words Gemini streams across transcription fragments', () => {
  const replies = new LiveReplies();
  replies.handed([`${VOICE_UPDATE_PREFIX} Byte merged PR 412 and drafted the release notes.`], 'background');
  // Gemini Live streams outputTranscription.text in subword chunks (concatenated verbatim by companions).
  for (const chunk of ['By', 'te mer', 'ged P', 'R 4', '12 and draf', 'ted the rel', 'ease no', 'tes.']) {
    assert.deepEqual(replies.seen({ serverContent: { outputTranscription: { text: chunk } } }, 'background'), []);
  }
  const replay = replies.seen({ serverContent: { interrupted: true } }, 'background');
  assert.deepEqual(replay, [], 'all words of the reply were spoken across fragments; a barge-in must not replay it');
});
test('a word still streaming does not count until a later fragment completes it', () => {
  const replies = new LiveReplies();
  replies.handed([`${VOICE_UPDATE_PREFIX} Merged the fix.`], 'background');
  for (const chunk of ['The fix', 'ing is']) assert.deepEqual(replies.seen({ serverContent: { outputTranscription: { text: chunk } } }, 'background'), []);
  assert.deepEqual(replies.seen({ serverContent: { interrupted: true } }, 'background'), [`${VOICE_UPDATE_PREFIX} Merged the fix.`], '"fix" was the start of "fixing", not the reply');
});
