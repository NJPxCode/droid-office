import test from 'node:test';
import assert from 'node:assert/strict';
import type { DecisionAnswer } from '../src/server/gemini-decisions.js';
import { asksForAction, BLOCK_CHATTER_MIN, BLOCK_TRAFFIC_MIN, pullRequestsOf, resolveWakeAnswers, substanceSignals, WakeFilter, wakeGuard, type WakePacket } from '../src/server/wake-filter.js';
import { emptyGeminiState, emptyWakeFilterTelemetry, isWakeTraffic, WAKE_TRAFFIC } from '../src/shared/gemini-decisions.js';
const KEY = 'AIzaSyWakeFilterTestKey000000000000000';
function packet(over: Omit<Partial<WakePacket>, 'message'> & { message?: Partial<WakePacket['message']> } = {}): WakePacket {
  const { message, ...rest } = over;
  return {
    channel: 'team_report',
    lead: { id: 'lead', name: 'Orchestrator', building: true, status: 'done', task: 'Ship Pick 02', steps: [{ content: 'Merge every branch together', status: 'in_progress' }], tail: 'Waiting on Byte.' },
    sender: { id: 'sub1', name: 'Pixel', task: 'Wake filter' },
    teammates: [{ id: 'sub2', name: 'Byte', status: 'working', task: 'Settings UI', areas: ['src/client/ui/gemini-settings.ts'] }],
    ...rest,
    message: { text: 'Done.', ...message },
  };
}
const choice = (c: string, probabilities: Record<string, number>): DecisionAnswer => ({ type: 'choice', choice: c, confidence: probabilities[c] ?? 0, probabilities });
const noul = (v: number): DecisionAnswer => ({ type: 'noul', noul: v, confidence: Math.max(v, 1 - v) });
const probs = (wake: number, hold: number, silent: number, block: number) => ({ wake_immediately: wake, hold_for_batch: hold, record_silently: silent, block_and_coach: block });
test('guardrails force wakes for questions, failures, asks and the last teammate, and rule out blocking anything concrete', () => {
  void (assert.equal(wakeGuard(packet({ message: { question: true } })).forced, 'wake_immediately'), assert.equal(wakeGuard(packet({ message: { resultStatus: 'failed' } })).reason, 'result failed'));
  void (assert.equal(wakeGuard(packet({ message: { conflicts: 2 } })).reason, 'merge conflicts'), assert.equal(wakeGuard(packet({ channel: 'lead_notify', message: { kind: 'blocker' } })).reason, 'kind blocker'));
  assert.equal(wakeGuard(packet({ message: { text: 'Ready for your merge whenever.' } })).reason, 'asks for action');
  const pr = 'https://github.com/nikships/droid-office/pull/432';
  assert.equal(wakeGuard(packet({ channel: 'lead_notify', message: { kind: 'update', text: `Opened promote-fix PR #432 (${pr})` } })).reason, 'new pull request');
  assert.equal(wakeGuard(packet({ message: { progress: true, text: 'CI running', prUrl: pr } })).reason, 'new pull request');
  void (assert.equal(wakeGuard(packet({ message: { progress: true, text: `Still on ${pr}`, previousPrs: [pr] } })).forced, undefined), assert.deepEqual(pullRequestsOf({ text: `${pr} and ${pr}`, prUrl: pr }), [pr]));
  assert.equal(wakeGuard(packet({ teammates: [{ id: 'sub2', name: 'Byte', status: 'done' }] })).reason, 'last active teammate finished');
  assert.equal(wakeGuard(packet({ teammates: [], message: { progress: true } })).forced, undefined);
  assert.equal(wakeGuard(packet({ channel: 'visit_tell', teammates: [], message: { kind: 'tell', text: 'can you look?' } })).forced, undefined);
  const chatter = wakeGuard(packet({ channel: 'team_note', message: { text: 'Still chugging along, feeling great!' } }));
  void (assert.equal(chatter.blockable, true), assert.deepEqual(chatter.noBlock, []));
  for (const text of ['Renamed buildWakeRequest in src/server/wake-filter.ts', '12 tests passed', 'Conflict with Byte', 'see #440', 'commit 7e3eb74f', 'Is this ok?', 'See https://x.dev', '`npm test`'])
    assert.equal(wakeGuard(packet({ channel: 'team_note', message: { text } })).blockable, false, text);
  assert.equal(wakeGuard(packet({ channel: 'team_note', message: { text: 'ok', areasChanged: true } })).blockable, false);
  assert.equal(wakeGuard(packet({ channel: 'team_note', message: { text: 'ok', pushedSha: 'abc1234', previousSha: 'abc1234' } })).blockable, true);
  assert.equal(wakeGuard(packet({ channel: 'team_note', message: { text: 'ok', pushedSha: 'abc1235', previousSha: 'abc1234' } })).blockable, false);
  assert.equal(wakeGuard(packet({ channel: 'team_note', message: { text: 'x'.repeat(601) } })).blockable, false);
  assert.ok(wakeGuard(packet({ message: { text: 'ok' } })).noBlock.includes('team_report always records'));
  assert.ok(wakeGuard(packet({ channel: 'lead_notify', message: { text: 'ok', kind: 'question' } })).noBlock.includes('lead_notify beyond update'));
  void (assert.ok(wakeGuard(packet({ channel: 'visit_tell', message: { text: 'ok', kind: 'ask' } })).noBlock.includes('visit beyond tell')), assert.equal(asksForAction('Need your decision on the schema'), true));
  void (assert.equal(asksForAction('Should I keep going?'), true), assert.equal(asksForAction('Phase one done, starting phase two'), false), assert.deepEqual(substanceSignals('All good here'), []));
});
test('only two agreeing high-confidence chatter answers on a blockable message block it; unsure quiet routes wake', () => {
  const note = packet({ channel: 'team_note', siblings: [], message: { text: 'Still chugging along, feeling great!' } });
  const g = wakeGuard(note);
  const block = (traffic: number, chatter: number) => resolveWakeAnswers(note, g, { traffic: choice('block_and_coach', probs(0.02, 0, 1 - traffic - 0.02, traffic)), pure_chatter: noul(chatter) });
  const locked = block(BLOCK_TRAFFIC_MIN, BLOCK_CHATTER_MIN);
  void (assert.equal(locked.traffic, 'block_and_coach'), assert.match(locked.coach!, /Noise gate: .*your siblings/), assert.deepEqual(locked.notify, []));
  void (assert.equal(block(BLOCK_TRAFFIC_MIN - 0.01, 0.99).traffic, 'record_silently'), assert.equal(block(0.97, BLOCK_CHATTER_MIN - 0.01).traffic, 'record_silently'));
  const concrete = packet({ channel: 'team_note', siblings: [], message: { text: '3 tests passed' } });
  assert.equal(resolveWakeAnswers(concrete, wakeGuard(concrete), { traffic: choice('block_and_coach', probs(0, 0, 0.01, 0.99)), pure_chatter: noul(0.99) }).traffic, 'record_silently');
  assert.equal(resolveWakeAnswers(note, g, { traffic: choice('record_silently', probs(0.45, 0.1, 0.45, 0)) }).traffic, 'wake_immediately');
  void (assert.equal(resolveWakeAnswers(note, g, {}).traffic, 'wake_immediately'), assert.equal(resolveWakeAnswers(note, g, { traffic: choice('nonsense', { nonsense: 1 }) }).reason, 'no traffic answer'));
  void (assert.equal(WAKE_TRAFFIC.every(isWakeTraffic), true), assert.equal(isWakeTraffic('nonsense'), false), assert.equal(isWakeTraffic(undefined), false));
  const report = packet();
  const rg = wakeGuard(report);
  assert.equal(resolveWakeAnswers(report, rg, { traffic: choice('hold_for_batch', probs(0.2, 0.8, 0, 0)) }).traffic, 'hold_for_batch');
  assert.equal(resolveWakeAnswers(report, rg, { traffic: choice('record_silently', probs(0.1, 0.1, 0.8, 0)) }).traffic, 'hold_for_batch');
  const done = packet({ channel: 'done' });
  assert.equal(resolveWakeAnswers(done, wakeGuard(done), { traffic: choice('block_and_coach', probs(0, 0, 0.1, 0.9)), pure_chatter: noul(0.99) }).traffic, 'hold_for_batch');
  const progress = packet({ message: { progress: true } });
  assert.equal(resolveWakeAnswers(progress, wakeGuard(progress), { traffic: choice('record_silently', probs(0.1, 0, 0.9, 0)) }).traffic, 'record_silently');
  assert.equal(resolveWakeAnswers(progress, wakeGuard(progress), { traffic: choice('hold_for_batch', probs(0.1, 0.9, 0, 0)) }).traffic, 'hold_for_batch');
  const notify = packet({ channel: 'lead_notify', message: { kind: 'update' } });
  assert.equal(resolveWakeAnswers(notify, wakeGuard(notify), { traffic: choice('hold_for_batch', probs(0.1, 0.9, 0, 0)) }).traffic, 'record_silently');
  assert.equal(resolveWakeAnswers(note, g, { traffic: choice('hold_for_batch', probs(0.1, 0.9, 0, 0)) }).traffic, 'wake_immediately');
  const forced = packet({ message: { question: true } });
  const fv = resolveWakeAnswers(forced, wakeGuard(forced), { traffic: choice('record_silently', probs(0, 0, 1, 0)) });
  void (assert.equal(fv.traffic, 'wake_immediately'), assert.equal(fv.source, 'guard'));
});
const capture = (answers: Record<string, DecisionAnswer>, tokens = 915) =>
  new Response(JSON.stringify({ answers, usage: { total_input_tokens: tokens, total_output_tokens: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } });
function filterRig(over: { on?: boolean; connected?: boolean; rejected?: string } = {}, respond: (body: { input: string; questions: Record<string, unknown> }, init: RequestInit) => Promise<Response> | Response = () => capture({})) {
  const state = { on: over.on ?? true, connected: over.connected ?? true, rejected: over.rejected, calls: 0, bodies: [] as { input: string; questions: Record<string, unknown> }[], urls: [] as string[], changes: 0, decisions: 0 };
  let clock = 1_000_000;
  const filter = new WakeFilter({
    store: { apiKey: () => (state.connected ? KEY : undefined), connected: () => state.connected, wakeFilterOn: () => state.on, rejected: () => state.rejected },
    now: () => (clock += 25),
    timeoutMs: 40,
    fetchImpl: async (url, init) => {
      void (state.calls++, state.urls.push(String(url)));
      const body = JSON.parse(String(init?.body)) as { input: string; questions: Record<string, unknown> };
      return state.bodies.push(body), respond(body, init!);
    },
    onChange: () => state.changes++,
    onDecision: () => state.decisions++,
  });
  return { filter, state };
}
test('WakeFilter is off when disabled, disconnected or rejected, and delivers as before', async () => {
  for (const over of [{ on: false }, { connected: false }, { rejected: 'bad key' }]) {
    const { filter, state } = filterRig(over);
    assert.equal(filter.active(), false);
    const v = await filter.decide(packet());
    void (assert.equal(v.traffic, 'wake_immediately'), assert.equal(v.source, 'bypass'), assert.equal(state.calls, 0));
  }
  void (assert.deepEqual(emptyGeminiState().wakeFilter, emptyWakeFilterTelemetry()), assert.equal(emptyGeminiState().wakeFilterOn, true));
});
test('WakeFilter routes in one call, counts telemetry, tracks chatter and pushed heads, and never sends the key in the body', async () => {
  const { filter, state } = filterRig({}, (body) =>
    body.questions.sib_0
      ? capture({ traffic: choice('block_and_coach', probs(0.01, 0, 0.04, 0.95)), pure_chatter: noul(0.97), sib_0: noul(0.05) }, 1200)
      : capture({ pure_chatter: { type: 'noul', noul: 0.01, confidence: 0.99 }, traffic: choice('record_silently', probs(0.12, 0.01, 0.87, 0)) }),
  );
  assert.equal(filter.active(), true);
  const first = await filter.decide(packet({ message: { text: 'Phase one green, starting phase two', progress: true, pushedSha: 'aaaaaaa1111' } }));
  void (assert.equal(first.traffic, 'record_silently'), assert.equal(first.source, 'model'), assert.equal(first.inputTokens, 915), assert.equal(first.latencyMs, 25), assert.equal(filter.telemetry().inputTokens, 915));
  void (assert.equal(JSON.stringify(state.bodies[0]).includes(KEY), false), assert.doesNotMatch(JSON.stringify(state.bodies), /AIza[\w-]{20,}/));
  assert.ok(state.urls.length > 0 && state.urls.every((u) => /\/v1beta\/decisions/.test(u)), state.urls.join());
  const second = await filter.decide(packet({ message: { text: 'Phase two going', progress: true, pushedSha: 'aaaaaaa1111' } }));
  void (assert.equal(second.traffic, 'record_silently'), assert.match(state.bodies[1]!.input, /unchanged since its last message/));
  void (assert.match(state.bodies[1]!.input, /0 routine updates in the last 5 minutes .*\(1 messages total\)/), assert.equal(filter.previousSha('sub1'), 'aaaaaaa1111'));
  assert.deepEqual({ ...filter.chatterOf('sub1'), sinceLastMs: undefined }, { routine: 1, total: 2, sinceLastMs: undefined });
  const sibling = { id: 'sub2', name: 'Byte', status: 'working' };
  const blocked = await filter.decide(packet({ channel: 'team_note', siblings: [sibling], teammates: [sibling], message: { text: 'Still chugging along, feeling great!' } }));
  void (assert.equal(blocked.traffic, 'block_and_coach'), assert.deepEqual(blocked.notify, []));
  const forced = await filter.decide(packet({ message: { question: true } }));
  void (assert.equal(forced.source, 'guard'), assert.equal(state.calls, 3));
  const pr = 'https://github.com/nikships/droid-office/pull/440';
  void (assert.equal((await filter.decide(packet({ channel: 'lead_notify', message: { kind: 'update', text: `Opened ${pr}` } }))).reason, 'guard: new pull request'), assert.equal(state.calls, 3));
  void (await filter.decide(packet({ channel: 'lead_notify', message: { kind: 'update', text: `CI still running on ${pr}` } })), assert.equal(state.calls, 4, 'an announced PR goes to the model'));
  const t = filter.telemetry();
  void (assert.deepEqual([t.evaluated, t.woken, t.held, t.silent, t.blocked, t.siblingFiltered, t.failedOpen, t.lastLatencyMs], [6, 2, 0, 3, 1, 1, 0, 25]), assert.equal(t.inputTokens, 915 * 3 + 1200));
  void (assert.equal(state.decisions, 6), assert.ok(state.changes >= 4));
});
test('WakeFilter fails open on HTTP errors, network failures, timeouts and safety blocks', async () => {
  const cases: [string, (body: unknown, init: RequestInit) => Promise<Response> | Response][] = [
    ['http', () => new Response(JSON.stringify({ error: { message: `quota for ${KEY}` } }), { status: 503 })],
    ['network', () => Promise.reject(new Error(`connect ECONNREFUSED ${KEY}`))],
    [
      'timeout',
      (_b, init) =>
        new Promise<Response>((_r, reject) => {
          const hold = setTimeout(() => reject(new Error('test safety ceiling')), 5_000);
          init.signal?.addEventListener('abort', () => void (clearTimeout(hold), reject(new Error('aborted'))));
        }),
    ],
    ['blocked', () => new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), { status: 200 })],
  ];
  for (const [name, respond] of cases) {
    const { filter, state } = filterRig({}, respond);
    const v = await filter.decide(packet({ message: { progress: true } }));
    void (assert.equal(v.traffic, 'wake_immediately', name), assert.equal(v.source, 'fail_open', name), assert.equal(v.reason.includes(KEY), false, name), assert.equal(filter.telemetry().failedOpen, 1, name));
    void (assert.equal(filter.telemetry().evaluated, 0, name), assert.equal(state.decisions, 1, name));
  }
});
