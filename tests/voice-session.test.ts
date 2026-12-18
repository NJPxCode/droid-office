import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { geminiLiveSetup } from '../src/server/gemini-live.js';
import { VoiceCallLedger, type VoiceUsageReport } from '../src/server/voice-calls.js';
import { voiceCost } from '../src/shared/voice-cost.js';
import { geminiSdk, orchestratorThread, readThreadSince, VoiceCalls, type VoiceOffice, type VoicePeer } from '../src/server/voice-session.js';
import { voiceWorkerPrompt, voiceWorkerStatus, workerThreadPage, type VoiceTeamWorker } from '../src/server/voice-session.js';
import { formatVoiceBlockingNote } from '../src/server/worker-queue.js';
import type { LiveSocketEvents, LiveTarget } from '../src/shared/live-call.js';
import { ORCHESTRATOR_ID, type MissionControlState } from '../src/shared/mission-control.js';
import type { WorkerInfo, WorkerStatus } from '../src/shared/protocol.js';
import { GEMINI_LIVE_MODEL, VOICE_TOOLS } from '../src/shared/voice-relay.js';
import type { VoiceCallDown } from '../src/shared/voice-wire.js';
import type { ThreadEntry } from '../src/shared/worker-thread.js';
const entry = (seq: number, role: ThreadEntry['role'], text: string): ThreadEntry => ({ id: `e${seq}`, seq, role, kind: 'text', text });
/** Gemini's side of the socket: tests play the server. */
class FakeGemini {
  sent: Record<string, any>[] = [];
  open = true;
  closed = false;
  constructor(
    readonly target: LiveTarget,
    readonly on: LiveSocketEvents,
  ) {
    queueMicrotask(() => on.opened());
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    void ((this.open = false), (this.closed = true));
  }
  serve(m: Record<string, unknown>) {
    this.on.text(JSON.stringify(m));
  }
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};
/** A loud 40 ms mic frame. */
const loud = () => {
  const b = Buffer.alloc(1280);
  for (let i = 0; i < 640; i++) b.writeInt16LE(i % 2 ? 8000 : -8000, i * 2);
  return b;
};
function rig(opts: { key?: string; on?: boolean; model?: string; setup?: typeof geminiLiveSetup; gemini?: (key: string) => NonNullable<VoiceOffice['gemini']> } = {}) {
  let status: WorkerStatus = 'idle';
  let worked = 0;
  let thread: ThreadEntry[] = [];
  const gemini: FakeGemini[] = [];
  const prompts: { text: string; typed: boolean; device?: string }[] = [];
  let interrupts = 0;
  const usage: VoiceUsageReport[] = [];
  const live: [string, boolean][] = [];
  const down: VoiceCallDown[] = [];
  const audio: Buffer[] = [];
  let closed = 0;
  const mission = (): MissionControlState => ({
    orchestrator: {
      settings: { on: opts.on ?? true },
      team: [],
      choice: {},
      agent: { worker: { id: ORCHESTRATOR_ID, name: 'Orchestrator', status, workedMs: worked, createdAt: 1, sessionId: 's1' } as WorkerInfo, team: [] },
    },
    bots: [],
  });
  const key = 'key' in opts ? opts.key : 'test-key';
  const office: VoiceOffice = {
    config: () => (key ? { key, model: opts.model ?? GEMINI_LIVE_MODEL, setup: opts.setup ?? geminiLiveSetup } : { error: 'Calls need a Gemini key.' }),
    mission,
    prompt: (text, typed, device) => void prompts.push({ text, typed, ...(device ? { device } : {}) }),
    interrupt: () => void interrupts++,
    readThread: async () => ({ sessionId: 's1', entries: thread, hasMore: false }),
    voiceCall: (id, on) => void live.push([id, on]),
    usage: (_id, via, r) => void (assert.equal(via, 'android'), usage.push(r)),
    gemini:
      opts.gemini?.(key ?? '') ??
      ((target, on) => {
        const g = new FakeGemini(target, on);
        gemini.push(g);
        return g;
      }),
  };
  const calls = new VoiceCalls(office);
  const peer: VoicePeer = { send: (m) => void down.push(m), audio: (pcm) => void audio.push(pcm), close: () => void closed++ };
  return {
    calls,
    gemini,
    prompts,
    interrupts: () => interrupts,
    usage,
    live,
    down,
    audio,
    closed: () => closed,
    open: (device?: string) => calls.open(peer, 'android', { device, dashboard: false }),
    set: async (s: WorkerStatus, next?: ThreadEntry[], w?: number) => {
      void ((status = s), next && (thread = next), w !== undefined && (worked = w));
      calls.missionChanged();
      await settle();
    },
    of: <T extends VoiceCallDown['t']>(t: T) => down.filter((m): m is Extract<VoiceCallDown, { t: T }> => m.t === t),
  };
}
test('the office hosts a call: it connects to Gemini with its key, relays the owner to the Orchestrator and records the cost', async () => {
  const r = rig();
  const call = r.open();
  await settle();
  const g = r.gemini[0];
  assert.ok(!JSON.stringify(g.target).includes('test-key'), 'the key stays with the opener');
  assert.equal(g.sent[0].setup.model, `models/${GEMINI_LIVE_MODEL}`);
  g.serve({ setupComplete: {} });
  assert.deepEqual(r.of('ready'), [{ t: 'ready', resumed: false }]);
  assert.deepEqual(r.live, [[call.id, true]]);
  // The phone's microphone goes to Gemini as it is; Gemini's speech comes back to the phone as PCM.
  const frame = loud();
  call.mic(frame);
  assert.deepEqual(g.sent.at(-1), { realtimeInput: { audio: { data: frame.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } });
  const speech = Buffer.from([1, 0, 2, 0, 3, 0]);
  g.serve({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: speech.toString('base64') } }] }, outputTranscription: { text: 'Passing that on.' } } });
  assert.deepEqual(r.audio, [speech]);
  assert.deepEqual(r.of('said'), [{ t: 'said', text: 'Passing that on.' }]);
  g.serve({ toolCall: { functionCalls: [{ id: 'c1', name: VOICE_TOOLS.think, args: { request: 'Merge it' } }] } });
  await settle();
  assert.deepEqual(r.prompts, [{ text: 'Merge it', typed: false }]);
  assert.deepEqual(r.of('note'), [{ t: 'note', text: 'Merge it', tone: 'sent' }]);
  g.serve({
    serverContent: { turnComplete: true },
    usageMetadata: {
      promptTokenCount: 120,
      responseTokenCount: 40,
      promptTokensDetails: [
        { modality: 'AUDIO', tokenCount: 100 },
        { modality: 'TEXT', tokenCount: 20 },
      ],
      responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 40 }],
    },
  });
  assert.equal(r.usage.at(-1)?.turns, 1);
  assert.equal(r.usage.at(-1)?.duration, undefined, 'a turn report keeps the call open');
  await r.set('working');
  assert.deepEqual(r.of('working'), [{ t: 'working' }]);
  assert.deepEqual(r.of('state').at(-1)?.work, { label: 'Working on your request', paused: false, timed: true, team: [], more: 0 });
  await r.set('idle', [entry(1, 'user', 'Merge it'), entry(2, 'assistant', 'Merged PR 412.')], 1000);
  assert.deepEqual(g.sent.at(-1), { toolResponse: { functionResponses: [{ id: 'c1', name: VOICE_TOOLS.think, response: { result: 'Merged PR 412.' }, scheduling: 'INTERRUPT' }] } });
  assert.deepEqual(r.of('reply'), [{ t: 'reply', text: 'Merged PR 412.', update: false }]);
  // Gemini reads the reply the dock shows: its words don't repeat it in the transcript.
  g.serve({ serverContent: { outputTranscription: { text: 'Merged PR four twelve.' } } });
  assert.equal(r.of('said').length, 1);
  assert.match(r.of('state').at(-1)?.cost ?? '', /^≈ \$/);
  call.command(JSON.stringify({ t: 'hangup' }));
  assert.equal(r.usage.at(-1)?.duration, r.usage.at(-1)?.elapsed, 'hanging up ends the call in the ledger');
  assert.deepEqual(r.live.at(-1), [call.id, false]);
  const ended = r.of('ended')[0];
  assert.match(ended.text, /^Call ended · 0:00 · ≈ \$[\d.]+\. The Orchestrator keeps working on anything you asked\.$/);
  assert.equal(ended.failed, false);
  assert.ok(g.closed);
  assert.equal(r.closed(), 1);
  assert.equal(r.calls.size, 0);
});
test('HIGH keeps filler and the real reply in the transcript across turn boundaries', async () => {
  const r = rig({ setup: (handle) => geminiLiveSetup(handle, { thinkingLevel: 'HIGH' }) });
  r.open();
  await settle();
  const g = r.gemini[0];
  g.serve({ setupComplete: {} });
  g.serve({ toolCall: { functionCalls: [{ id: 'c1', name: VOICE_TOOLS.think, args: { request: 'Is Pixel done?' } }] } });
  await r.set('working');
  await r.set('idle', [entry(1, 'user', 'Is Pixel done?'), entry(2, 'assistant', 'Yes, Pixel is done.')], 1000);
  g.serve({ serverContent: { turnComplete: true } });
  g.serve({ serverContent: { outputTranscription: { text: 'The latest commit is' } } });
  r.calls.missionChanged();
  g.serve({ serverContent: { turnComplete: true } });
  g.serve({ serverContent: { outputTranscription: { text: 'Yes, Pixel is done.' } } });
  g.serve({ serverContent: { turnComplete: true } });
  assert.deepEqual(r.of('said'), [
    { t: 'said', text: 'The latest commit is' },
    { t: 'said', text: 'Yes, Pixel is done.' },
  ]);
  assert.equal(r.of('state').filter((s) => s.reading).length, 0, 'HIGH has no single scheduled reply turn to mark as reading');
});
test('unpairing stops only that device’s sessions, including one still connecting', async () => {
  const r = rig();
  const first = r.open('one');
  const other = r.open('two');
  await settle();
  for (const g of r.gemini) g.serve({ setupComplete: {} });
  r.open('one');
  r.calls.closeWhere((c) => c.device === 'one', 'Unpaired.');
  await settle();
  assert.equal(r.calls.size, 1);
  assert.deepEqual(r.live, [
    [first.id, true],
    [other.id, true],
    [first.id, false],
  ]);
  assert.ok(r.gemini[0].closed);
  assert.ok(r.gemini[1].open);
  assert.equal(r.usage.length, 1);
  assert.equal(r.usage[0].call, first.id);
  r.calls.closeAll('Shutdown.');
  assert.equal(r.calls.size, 0);
});
test('a hosted call is recorded on the model its setup runs on, and priced at that model’s rates', async () => {
  const r = rig({ model: 'gemini-4-live', setup: (handle) => geminiLiveSetup(handle, { model: 'gemini-4-live' }) });
  const call = r.open();
  await settle();
  const g = r.gemini[0];
  assert.equal(g.sent[0].setup.model, 'models/gemini-4-live');
  g.serve({ setupComplete: {} });
  g.serve({
    serverContent: { turnComplete: true },
    usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 1000, promptTokensDetails: [{ modality: 'TEXT', tokenCount: 1000 }], cacheTokensDetails: [{ modality: 'TEXT', tokenCount: 1000 }] },
  });
  call.command(JSON.stringify({ t: 'hangup' }));
  await settle();
  const ledger = new VoiceCallLedger(undefined);
  for (const report of r.usage) ledger.report('office', 'android', report);
  const [recorded] = ledger.state().calls;
  assert.equal(recorded.model, 'gemini-4-live');
  // Gemini 4 Live has no caching rate, so its cached text costs full input: the default model's rates would bill less.
  assert.equal(recorded.cost, voiceCost('gemini-4-live', recorded.tokens));
  assert.ok((recorded.cost ?? 0) > (voiceCost(GEMINI_LIVE_MODEL, recorded.tokens) ?? 0));
});
test('a call without a Gemini key ends with the office’s reason and never reaches Gemini', async () => {
  const r = rig({ key: undefined });
  r.open();
  await settle();
  assert.equal(r.gemini.length, 0);
  assert.deepEqual(r.of('ended'), [{ t: 'ended', text: 'Calls need a Gemini key.', failed: true }]);
  assert.deepEqual(r.usage, [], 'a call that never connected costs nothing');
});
test('a call to an Orchestrator that is off ends before connecting', async () => {
  const r = rig({ on: false });
  r.open();
  await settle();
  assert.equal(r.gemini.length, 0);
  assert.match(r.of('ended')[0].text, /The Orchestrator is off/);
});
test('typed text goes to the Orchestrator as written once the call is live', async () => {
  const r = rig();
  const call = r.open();
  await settle();
  call.command(JSON.stringify({ t: 'type', text: 'early' }));
  r.gemini[0].serve({ setupComplete: {} });
  call.command('not json');
  call.command(JSON.stringify({ t: 'type', text: '  Ship the README fix  ' }));
  await settle();
  assert.deepEqual(r.prompts, [{ text: 'Ship the README fix', typed: true }]);
  call.stop();
});
test('prompts from a paired device’s call name that device, so the office can add the floor it is viewing', async () => {
  const r = rig();
  const call = r.open('phone-1');
  await settle();
  const g = r.gemini[0];
  g.serve({ setupComplete: {} });
  g.serve({ toolCall: { functionCalls: [{ id: 'c1', name: VOICE_TOOLS.think, args: { request: 'What is Kai doing?' } }] } });
  call.command(JSON.stringify({ t: 'type', text: 'Ship the README fix' }));
  await settle();
  assert.deepEqual(r.prompts, [
    { text: 'What is Kai doing?', typed: false, device: 'phone-1' },
    { text: 'Ship the README fix', typed: true, device: 'phone-1' },
  ]);
  call.stop();
});
test('a hosted call refuses a tool call that the session setup left off', async () => {
  const r = rig({ setup: (handle) => geminiLiveSetup(handle, { tools: [VOICE_TOOLS.think] }) });
  const call = r.open();
  await settle();
  await r.set('working');
  const g = r.gemini[0];
  g.serve({ setupComplete: {} });
  g.serve({
    toolCall: {
      functionCalls: [
        { id: 's1', name: VOICE_TOOLS.workers },
        { id: 'x1', name: VOICE_TOOLS.stopWork },
      ],
    },
  });
  g.serve({ serverContent: { turnComplete: true } });
  await settle();
  assert.equal(r.interrupts(), 0, 'disabled stop_work never interrupts the Orchestrator');
  assert.deepEqual(r.prompts, [], 'disabled stop_work never sends a prompt');
  const replies = g.sent.flatMap((m) => m.toolResponse?.functionResponses ?? []);
  assert.equal(replies.length, 2);
  for (const reply of replies) assert.match(String(reply.response?.error), /off|disabled/i);
  call.stop();
});
test('Gemini dropping the call for good ends it with the reason and its length', async () => {
  const r = rig();
  r.open();
  await settle();
  const g = r.gemini[0];
  g.serve({ setupComplete: {} });
  g.on.closed(1011, 'Internal error');
  const ended = r.of('ended')[0];
  assert.match(ended.text, /^The call dropped: Internal error · 0:00/);
  assert.equal(ended.failed, true);
  const final = r.usage.at(-1);
  assert.ok(final?.duration !== undefined, 'a dropped call is final in the ledger');
  assert.equal(final.duration, final.elapsed);
});
test('reading the Thread pages back to the watermark and notices a new session', async () => {
  const pages: Record<string, { sessionId?: string; entries: ThreadEntry[]; hasMore: boolean }> = {
    latest: { sessionId: 's', entries: [entry(5, 'user', 'e'), entry(6, 'assistant', 'f')], hasMore: true },
    5: { sessionId: 's', entries: [entry(3, 'user', 'c'), entry(4, 'assistant', 'd')], hasMore: true },
    3: { sessionId: 's', entries: [entry(1, 'user', 'a'), entry(2, 'assistant', 'b')], hasMore: false },
  };
  const read = async (before?: number) => pages[before ?? 'latest'];
  assert.deepEqual(
    (await readThreadSince(read)).map((e) => e.seq),
    [5, 6],
  );
  assert.deepEqual(
    (await readThreadSince(read, 2)).map((e) => e.seq),
    [3, 4, 5, 6],
  );
  pages[5] = { ...pages[5], sessionId: 'other' };
  await assert.rejects(readThreadSince(read, 0), /conversation changed/);
  await assert.rejects(
    readThreadSince(async () => ({ entries: [], hasMore: false, error: 'The Orchestrator has no conversation yet.' })),
    /no conversation yet/,
  );
});
test('a Thread page read while the Orchestrator restarts is refused, never handed over as the new session’s', async () => {
  let current: { sessionId: string; cwd: string } | undefined = { sessionId: 'old', cwd: '/office' };
  let busy = true;
  const reads: [string, number | undefined, boolean][] = [];
  let restartDuringRead = false;
  const read = orchestratorThread(
    () => current,
    async (source, before, wasBusy) => {
      reads.push([source.sessionId, before, wasBusy]);
      if (restartDuringRead) current = { sessionId: 'new', cwd: '/office' };
      return { sessionId: source.sessionId, entries: [entry(1, 'assistant', `from ${source.sessionId}`)], hasMore: false };
    },
    () => busy,
  );
  assert.deepEqual(await read(4), { sessionId: 'old', entries: [entry(1, 'assistant', 'from old')], hasMore: false });
  assert.deepEqual(reads, [['old', 4, true]], 'the page is read for the session and busy state from before the read');
  restartDuringRead = true;
  busy = false;
  assert.deepEqual(await read(), { entries: [], hasMore: false, error: 'The Orchestrator’s conversation changed. Read the thread again.' });
  current = undefined;
  assert.deepEqual(await read(), { entries: [], hasMore: false, error: 'The Orchestrator has no conversation yet.' });
});
/** A hosted team worker with recording fakes for its Thread, prompts and stops. */
export function teamWorker(over: Partial<VoiceTeamWorker> = {}): { worker: VoiceTeamWorker; prompts: [string, string][]; stops: string[]; reads: [string, number | undefined, boolean][] } {
  const prompts: [string, string][] = [];
  const stops: string[] = [];
  const reads: [string, number | undefined, boolean][] = [];
  const worker: VoiceTeamWorker = {
    id: 'kai-id',
    name: 'Kai',
    status: 'working',
    kind: 'agent',
    lead: 'orchestrator',
    session: () => ({ sessionId: 'kai-1', cwd: '/kai' }),
    busy: () => true,
    read: async (source, before, busy) => {
      reads.push([source.sessionId, before, busy]);
      return { sessionId: source.sessionId, entries: [entry(1, 'user', 'Build the thing'), entry(2, 'assistant', 'Building it now.')], hasMore: false };
    },
    prompt: (text) => void prompts.push(['Kai', text]),
    resume: (text) => void prompts.push(['Kai-resumed', text]),
    interrupt: () => (stops.push('Kai'), true),
    ...over,
  };
  return { worker, prompts, stops, reads };
}
test('a team worker’s Thread reads through the same page reader, refused across a restart', async () => {
  const { worker, reads } = teamWorker();
  assert.deepEqual(await workerThreadPage(worker), [entry(1, 'user', 'Build the thing'), entry(2, 'assistant', 'Building it now.')]);
  assert.deepEqual(reads, [['kai-1', undefined, true]]);
  let current: { sessionId: string; cwd: string } | undefined = { sessionId: 'kai-1', cwd: '/kai' };
  const restarted = teamWorker({
    session: () => current,
    read: async (source) => {
      current = { sessionId: 'kai-2', cwd: '/kai' };
      return { sessionId: source.sessionId, entries: [entry(1, 'assistant', 'from the old session')], hasMore: false };
    },
  }).worker;
  assert.match(String(await workerThreadPage(restarted)), /read the thread again/i);
  const silent = teamWorker({ session: () => undefined }).worker;
  assert.match(String(await workerThreadPage(silent)), /no conversation yet/i);
  const broken = teamWorker({
    read: async () => {
      throw new Error('disk gone');
    },
  }).worker;
  assert.match(String(await workerThreadPage(broken)), /disk gone/);
});
test('voiceWorkerStatus reports one worker, and an honest not-found for a name off the team', () => {
  const kai = teamWorker({ activity: 'Execute: ls', title: 'Build the thing' }).worker;
  const team = [kai, teamWorker({ name: 'Pixel', status: 'idle' }).worker];
  assert.deepEqual(voiceWorkerStatus(team, 'kai'), { name: 'Kai', status: 'working', task: 'Build the thing', doing: 'Running a command' });
  assert.deepEqual(voiceWorkerStatus(team, ' PIXEL '), { name: 'Pixel', status: 'idle' });
  assert.match(JSON.stringify(voiceWorkerStatus(team, 'Nobody')), /not on my team|no worker|not found/i);
  assert.match(JSON.stringify(voiceWorkerStatus(team, 'Nobody')), /Kai/);
  const dupes = [teamWorker().worker, teamWorker({ id: 'kai-2', floorName: 'Annex' }).worker];
  assert.match(String(voiceWorkerStatus(dupes, 'kai').error), /more than one worker named kai/i);
});
test('a team worker message is refused while it cannot take one, and sent as a lead message otherwise', async () => {
  const { voiceWorkerPrompt } = await import('../src/server/voice-session.js');
  const asleep = teamWorker({ status: 'exited' });
  assert.equal(voiceWorkerPrompt(asleep.worker, 'Pause and report'), undefined);
  assert.deepEqual(asleep.prompts, [['Kai-resumed', 'Pause and report']], 'an exited team worker is resumed with the message');
  const busy = teamWorker();
  assert.equal(voiceWorkerPrompt(busy.worker, 'Pause and report'), undefined);
  assert.deepEqual(busy.prompts, [['Kai', 'Pause and report']]);
  assert.match(String(voiceWorkerPrompt(teamWorker({ status: 'starting' }).worker, 'Pause')), /still starting up/);
  assert.match(String(voiceWorkerPrompt(teamWorker({ status: 'needs_input', activity: 'Approve this?' }).worker, 'Pause')), /waiting on an answer/);
  assert.match(String(voiceWorkerPrompt(teamWorker({ kind: 'shell' }).worker, 'Pause')), /shell/);
  assert.match(String(voiceWorkerPrompt(teamWorker({ prompt: () => 'No such worker' }).worker, 'Pause')), /No such worker/);
  assert.match(String(voiceWorkerPrompt(teamWorker({ status: 'exited', resume: () => 'Worker is not running' }).worker, 'Pause')), /Worker is not running/);
});
test('stopping a team worker interrupts its turn and refuses when there is nothing to stop', async () => {
  const { voiceWorkerStop } = await import('../src/server/voice-session.js');
  const w = teamWorker();
  assert.equal(await voiceWorkerStop(w.worker), undefined);
  assert.deepEqual(w.stops, ['Kai']);
  assert.match(String(await voiceWorkerStop(teamWorker({ status: 'idle' }).worker)), /not working/);
  assert.match(String(await voiceWorkerStop(teamWorker({ status: 'needs_input' }).worker)), /waiting on an answer|not working/);
  assert.match(String(await voiceWorkerStop(teamWorker({ interrupt: () => false }).worker)), /Nothing was stopped/);
  assert.match(String(await voiceWorkerStop(teamWorker({ kind: 'shell' }).worker)), /shell/);
});
test('a hosted call runs check_workers, read_worker_thread, message_worker and stop_work on its team', async () => {
  const { worker, prompts, stops, reads } = teamWorker();
  const gemini: FakeGemini[] = [];
  const down: VoiceCallDown[] = [];
  const office: VoiceOffice = {
    config: () => ({ key: 'test-key', model: GEMINI_LIVE_MODEL, setup: (handle) => geminiLiveSetup(handle, { thinkingLevel: 'MINIMAL' }) }),
    mission: () => ({
      orchestrator: {
        settings: { on: true },
        team: [{ id: 'kai-id', name: 'Kai', floor: 'f1', floorName: 'Office', status: 'working' }],
        choice: {},
        agent: { worker: { id: ORCHESTRATOR_ID, name: 'Orchestrator', status: 'idle', createdAt: 1, sessionId: 's1' } as WorkerInfo, team: [] },
      },
      bots: [],
    }),
    prompt: () => undefined,
    interrupt: () => undefined,
    readThread: async () => ({ sessionId: 's1', entries: [], hasMore: false }),
    teamWorkers: () => [worker],
    voiceCall: () => undefined,
    usage: () => undefined,
    gemini: (target, on) => {
      const g = new FakeGemini(target, on);
      gemini.push(g);
      return g;
    },
  };
  const calls = new VoiceCalls(office);
  const call = calls.open({ send: (m) => void down.push(m), audio: () => undefined, close: () => undefined }, 'android');
  await settle();
  const g = gemini[0];
  g.serve({ setupComplete: {} });
  await settle();
  // Scheduled delivery (MINIMAL): the reply goes out as soon as the tool turn ends.
  const completeTurn = () => g.serve({ serverContent: { turnComplete: true } });
  const replies = () => {
    const wire: Record<string, any>[] = [];
    const text: string[] = [];
    for (const m of g.sent) {
      wire.push(...(m.toolResponse?.functionResponses ?? []));
      if (typeof m.realtimeInput?.text === 'string') text.push(m.realtimeInput.text);
    }
    return { wire, text: text.join('\n') };
  };
  const answerFor = (id: string) => {
    const { wire, text } = replies();
    return JSON.stringify(wire.find((r) => r.id === id)?.response ?? '') + text;
  };
  // check_workers with no name answers from mission state; with a name it reports that worker.
  g.serve({ toolCall: { functionCalls: [{ id: 'c1', name: 'check_workers', args: {} }] } });
  completeTurn();
  await settle();
  assert.match(answerFor('c1'), /Kai/);
  g.serve({ toolCall: { functionCalls: [{ id: 'c2', name: 'check_workers', args: { name: 'kai' } }] } });
  completeTurn();
  await settle();
  assert.match(answerFor('c2'), /Kai/);
  assert.match(answerFor('c2'), /working/);
  g.serve({ toolCall: { functionCalls: [{ id: 'c3', name: 'check_workers', args: { name: 'Nobody' } }] } });
  completeTurn();
  await settle();
  assert.match(answerFor('c3'), /Nobody/);
  // read_worker_thread condenses through the relay: recent activity plus what the worker last said.
  g.serve({ toolCall: { functionCalls: [{ id: 'c4', name: 'read_worker_thread', args: { name: 'Kai' } }] } });
  completeTurn();
  await settle();
  assert.deepEqual(reads, [['kai-1', undefined, true]]);
  assert.match(answerFor('c4'), /Building it now\./);
  g.serve({ toolCall: { functionCalls: [{ id: 'c5', name: 'message_worker', args: { name: 'Kai', message: 'Pause and report status' } }] } });
  g.serve({ serverContent: { turnComplete: true } });
  await settle();
  // A mutating reply waits out the owner's hearing window before it is handed over.
  await new Promise((r) => setTimeout(r, 1300));
  assert.deepEqual(prompts, [['Kai', 'Pause and report status']]);
  assert.match(answerFor('c5'), /Kai/);
  g.serve({ serverContent: { inputTranscription: { text: 'Stop Kai now' } } });
  await settle();
  g.serve({ toolCall: { functionCalls: [{ id: 'c6', name: 'stop_work', args: { name: 'Kai' } }] } });
  g.serve({ serverContent: { turnComplete: true } });
  await settle();
  await new Promise((r) => setTimeout(r, 1300));
  assert.deepEqual(stops, ['Kai']);
  assert.match(answerFor('c6'), /Kai/);
  // An unknown worker is refused without touching any worker.
  g.serve({ serverContent: { inputTranscription: { text: 'Message Nobody' } } });
  await settle();
  g.serve({ toolCall: { functionCalls: [{ id: 'c7', name: 'message_worker', args: { name: 'Nobody', message: 'Hi' } }] } });
  g.serve({ serverContent: { turnComplete: true } });
  await settle();
  await new Promise((r) => setTimeout(r, 1300));
  assert.deepEqual(prompts, [['Kai', 'Pause and report status']]);
  assert.match(answerFor('c7'), /Nobody/);
  call.stop();
});
test('a hosted call whose setup declares no worker tools refuses message_worker without executing it', async () => {
  const { worker, prompts } = teamWorker();
  const gemini: FakeGemini[] = [];
  const office: VoiceOffice = {
    config: () => ({ key: 'test-key', model: GEMINI_LIVE_MODEL, setup: (handle) => geminiLiveSetup(handle, { tools: ['think_deeper'], thinkingLevel: 'MINIMAL' }) }),
    mission: () => ({
      orchestrator: {
        settings: { on: true },
        team: [{ id: 'kai-id', name: 'Kai', floor: 'f1', floorName: 'Office', status: 'working' }],
        choice: {},
        agent: { worker: { id: ORCHESTRATOR_ID, name: 'Orchestrator', status: 'idle', createdAt: 1, sessionId: 's1' } as WorkerInfo, team: [] },
      },
      bots: [],
    }),
    prompt: () => undefined,
    interrupt: () => undefined,
    readThread: async () => ({ sessionId: 's1', entries: [], hasMore: false }),
    teamWorkers: () => [worker],
    voiceCall: () => undefined,
    usage: () => undefined,
    gemini: (target, on) => {
      const g = new FakeGemini(target, on);
      gemini.push(g);
      return g;
    },
  };
  const calls = new VoiceCalls(office);
  const call = calls.open({ send: () => undefined, audio: () => undefined, close: () => undefined }, 'android');
  await settle();
  const g = gemini[0];
  g.serve({ setupComplete: {} });
  await settle();
  g.serve({ serverContent: { inputTranscription: { text: 'Tell Kai to pause' } } });
  await settle();
  g.serve({ toolCall: { functionCalls: [{ id: 'off1', name: 'message_worker', args: { name: 'Kai', message: 'Pause' } }] } });
  g.serve({ serverContent: { turnComplete: true } });
  await settle();
  await new Promise((r) => setTimeout(r, 1300));
  assert.deepEqual(prompts, [], 'a disabled message_worker never reaches the worker');
  const wire = g.sent.flatMap((m) => m.toolResponse?.functionResponses ?? []);
  const text = g.sent.flatMap((m) => (typeof m.realtimeInput?.text === 'string' ? [m.realtimeInput.text] : [])).join('\n');
  assert.match(JSON.stringify(wire.find((r) => r.id === 'off1')?.response ?? '') + text, /disabled/);
  call.stop();
});
test('a companion socket streams its microphone up and hears Gemini as binary frames; closing it hangs up', async (t) => {
  const r = rig();
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  t.after(() => wss.close());
  await once(wss, 'listening');
  const accepted = new Promise<ReturnType<VoiceCalls['accept']>>((resolve) => wss.on('connection', (ws) => resolve(r.calls.accept(ws, 'android'))));
  const phone = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
  const got: (string | Buffer)[] = [];
  phone.on('message', (data, binary) => got.push(binary ? (data as Buffer) : data.toString()));
  await once(phone, 'open');
  const call = await accepted;
  await settle();
  r.gemini[0].serve({ setupComplete: {} });
  phone.send(loud());
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(r.gemini[0].sent.at(-1)?.realtimeInput?.audio?.data, loud().toString('base64'));
  const speech = Buffer.from([9, 0, 8, 0]);
  r.gemini[0].serve({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: speech.toString('base64') } }] } } });
  await new Promise((res) => setTimeout(res, 50));
  assert.ok(got.some((m) => Buffer.isBuffer(m) && m.equals(speech)));
  assert.ok(got.some((m) => typeof m === 'string' && JSON.parse(m).t === 'ready'));
  phone.close();
  await once(phone, 'close');
  await new Promise((res) => setTimeout(res, 50));
  assert.deepEqual(r.live.at(-1), [call.id, false]);
  assert.ok(r.gemini[0].closed);
});
/** A local stand-in for Gemini's Live endpoint that the official SDK connects to. */
async function fakeGeminiServer(t: { after(fn: () => void): void }) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  t.after(() => void (wss.clients.forEach((c) => c.terminate()), wss.close()));
  await once(wss, 'listening');
  const got: { url: string; sent: Record<string, any>[]; socket: WebSocket; closed: Promise<unknown> }[] = [];
  const next = new Promise<(typeof got)[number]>((resolve) =>
    wss.on('connection', (socket, req) => {
      const conn = { url: req.url ?? '', sent: [] as Record<string, any>[], socket, closed: once(socket, 'close') };
      socket.on('message', (data) => conn.sent.push(JSON.parse(String(data))));
      got.push(conn);
      resolve(conn);
    }),
  );
  return { baseUrl: `http://127.0.0.1:${(wss.address() as AddressInfo).port}`, next };
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(ok());
};
test('the official SDK carries the hosted call to Gemini: the exact setup, the mic, tool replies and hanging up', async (t) => {
  const server = await fakeGeminiServer(t);
  const r = rig({ gemini: (key) => geminiSdk(key, { baseUrl: server.baseUrl }) });
  const call = r.open();
  const gemini = await server.next;
  assert.match(gemini.url, /\/ws\/google\.ai\.generativelanguage\.v1beta\.GenerativeService\.BidiGenerateContent\?/);
  await until(() => gemini.sent.length > 0);
  assert.deepEqual(gemini.sent[0], { setup: geminiLiveSetup() });
  gemini.socket.send(JSON.stringify({ setupComplete: {} }));
  await until(() => r.of('ready').length > 0);
  const frame = loud();
  call.mic(frame);
  await until(() => gemini.sent.length > 1);
  assert.deepEqual(gemini.sent[1], { realtimeInput: { audio: { data: frame.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } });
  gemini.socket.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 's1', name: VOICE_TOOLS.workers, args: {} }] } }));
  gemini.socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
  await until(() => gemini.sent.length > 2);
  const [reply] = gemini.sent[2].toolResponse.functionResponses;
  assert.deepEqual([reply.id, reply.name, reply.scheduling], ['s1', VOICE_TOOLS.workers, 'INTERRUPT']);
  call.command(JSON.stringify({ t: 'hangup' }));
  await gemini.closed;
});
test('closing the SDK transport before setupComplete closes Gemini’s socket', async (t) => {
  const server = await fakeGeminiServer(t);
  const socket = geminiSdk('test-key', { baseUrl: server.baseUrl })({ url: '', setup: geminiLiveSetup() }, { opened: () => undefined, text: () => undefined, closed: () => undefined, failed: () => undefined });
  const gemini = await server.next;
  await until(() => gemini.sent.length === 1);
  socket.close();
  const outcome = await Promise.race([gemini.closed.then(() => 'closed'), new Promise((resolve) => setTimeout(() => resolve('still open'), 250))]);
  assert.equal(outcome, 'closed', 'hanging up mid-setup must not leave a Gemini socket running');
});
test('the SDK connection passes Gemini’s messages through whole and holds those from setup until it can send', async (t) => {
  const server = await fakeGeminiServer(t);
  const heard: Record<string, any>[] = [];
  const opens: boolean[] = [];
  let socket!: ReturnType<ReturnType<typeof geminiSdk>>;
  const setup = geminiLiveSetup('h1', { thinkingLevel: 'HIGH' });
  socket = geminiSdk('test-key', { baseUrl: server.baseUrl })(
    { url: '', setup },
    {
      opened: () => assert.fail('the SDK sends the setup itself'),
      text: (raw) => void (heard.push(JSON.parse(raw)), opens.push(socket.open)),
      closed: () => undefined,
      failed: () => assert.fail('connected'),
    },
  );
  const gemini = await server.next;
  await until(() => gemini.sent.length > 0);
  assert.deepEqual(gemini.sent[0], { setup });
  gemini.socket.send(JSON.stringify({ setupComplete: {} }));
  gemini.socket.send(JSON.stringify({ sessionResumptionUpdate: { newHandle: 'h2', resumable: true } }));
  gemini.socket.send(JSON.stringify({ serverContent: { interactionStatus: 'IN_PROGRESS', turnComplete: true } }));
  await until(() => heard.length === 3);
  assert.deepEqual(opens, [true, true, true], 'a message from setup arrives once the session can send');
  assert.deepEqual(heard, [{ setupComplete: {} }, { sessionResumptionUpdate: { newHandle: 'h2', resumable: true } }, { serverContent: { interactionStatus: 'IN_PROGRESS', turnComplete: true } }]);
  const responses = [{ id: 'c1', name: VOICE_TOOLS.think, response: { result: 'Done.' }, scheduling: 'INTERRUPT' }];
  socket.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
  socket.send(JSON.stringify({ realtimeInput: { text: 'An update.' } }));
  await until(() => gemini.sent.length === 3);
  assert.deepEqual(gemini.sent.slice(1), [{ toolResponse: { functionResponses: responses } }, { realtimeInput: { text: 'An update.' } }]);
  socket.close();
  await gemini.closed;
  assert.equal(socket.open, false);
});
test('formatVoiceBlockingNote uses plain speech-friendly labels with no backticks or raw flags', () => {
  const watch = formatVoiceBlockingNote('Kai', { tool: 'Bash', command: 'gh run watch 123 --exit-status', runningForMs: 125_000, reason: 'watch_command' });
  assert.equal(watch, "Queued for Kai, who is running a watch command (2m 5s) and won't see it until that finishes unless you stop them first.");
  const cmd = formatVoiceBlockingNote('Kai', { tool: 'Execute', command: 'npm test -- --grep foo', runningForMs: 22_000, reason: 'long_running' });
  assert.match(cmd, /running a command \(22s\)/);
  assert.doesNotMatch(cmd, /[`-]|npm test/);
  assert.match(formatVoiceBlockingNote('Kai', { tool: 'Task', runningForMs: 18_000, reason: 'long_running' }), /running a subagent \(18s\)/);
  assert.match(formatVoiceBlockingNote('Kai', { tool: 'mcp__linear__list_issues', runningForMs: 30_000, reason: 'long_running' }), /in a long-running step \(30s\)/);
});
test('voiceWorkerPrompt forwards queued note outcomes from working team workers', async () => {
  const note = "Queued for Kai, who is running a command (22s) and won't see it until that finishes unless you stop them first.";
  const worker: VoiceTeamWorker = {
    id: 'kai-1',
    name: 'Kai',
    status: 'working',
    session: () => undefined,
    busy: () => false,
    read: async () => ({ entries: [], hasMore: false }),
    prompt: async () => ({ note }),
    resume: async () => undefined,
    interrupt: () => true,
  };
  assert.deepEqual(await voiceWorkerPrompt(worker, 'Pause after tests'), { note });
});
test('Gemini closing the SDK connection during setup ends the call with its reason', async (t) => {
  const server = await fakeGeminiServer(t);
  const r = rig({ gemini: (key) => geminiSdk(key, { baseUrl: server.baseUrl }) });
  r.open();
  const gemini = await server.next;
  await until(() => gemini.sent.length > 0);
  gemini.socket.close(1007, 'API key not valid.');
  await until(() => r.of('ended').length > 0);
  assert.equal(r.of('ended')[0].text, 'Gemini closed the call: API key not valid.');
});
