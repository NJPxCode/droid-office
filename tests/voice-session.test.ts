import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { VoiceCalls, type VoiceOffice } from '../src/server/voice-session.js';
import type { VoiceServerMessage } from '../src/shared/voice-wire.js';
import type { NarrationMessage } from '../src/server/voice-transcript.js';

function rig(t: { after(fn: () => void): void }, modify?: (options: VoiceOffice) => void) {
  const frames: VoiceServerMessage[] = [];
  let notify = new EventTarget();
  let push!: (m: NarrationMessage) => void;
  let rewound!: (ids: ReadonlySet<string>) => void;
  let closed = false;
  let stopped = 0;
  const submissions: { text: string; note?: string }[] = [];
  const turn = { id: 'old', working: true, waiting: false };
  const options: VoiceOffice = {
    config: async () => ({
      rewrite: async ({ text }) => text.split('|'),
      synth: async (text) => ({
        audio: Buffer.from(text),
        format: 'mp3',
        sampleRate: 44100,
        ...(text === 'Two of three tests passed.'
          ? {
              words: [
                { text: 'Two', startMs: 0, endMs: 120 },
                { text: 'of', startMs: 120, endMs: 200 },
                { text: 'three', startMs: 200, endMs: 360 },
              ],
            }
          : {}),
      }),
    }),
    mission: () => ({ bots: [], orchestrator: { settings: { on: true }, choice: {}, team: [] } }),
    turn: () => turn,
    interrupt: () => (++stopped, true),
    prompt: (text, _device, note) => void submissions.push({ text, note }),
    watch: (_since, message, drop) => {
      push = message;
      rewound = drop;
      return {
        start: async () => {},
        wake() {},
        close: () => {
          closed = true;
        },
      };
    },
    now: () => 1_000,
  };
  modify?.(options);
  const calls = new VoiceCalls(options);
  const session = calls.open({ send: (frame) => void (frames.push(frame), notify.dispatchEvent(new Event('frame'))), close() {} });
  const send = (value: object) => session.command(JSON.stringify(value));
  const since = <K extends VoiceServerMessage['t']>(type: K, from = 0) => frames.slice(from).filter((m): m is Extract<VoiceServerMessage, { t: K }> => m.t === type);
  const wait = async <K extends VoiceServerMessage['t']>(type: K, from = 0) => {
    const read = () => since(type, from).at(0);
    const prior = read();
    if (prior) return prior;
    return new Promise<NonNullable<ReturnType<typeof read>>>((resolve, reject) => {
      const check = () => {
        const frame = read();
        if (frame) {
          clearTimeout(timer);
          notify.removeEventListener('frame', check);
          resolve(frame);
        }
      };
      const timer = setTimeout(() => {
        notify.removeEventListener('frame', check);
        reject(new Error(`Missing frame: ${type}`));
      }, 2000);
      notify.addEventListener('frame', check);
    });
  };
  t.after(() => {
    session.stop();
    notify = new EventTarget();
  });
  send({ t: 'start' });
  return {
    frames,
    send,
    wait,
    since,
    push: (m: NarrationMessage) => push(m),
    rewound: (ids: string[]) => rewound(new Set(ids)),
    turn,
    changed: () => calls.missionChanged(),
    wake: () => calls.wake(),
    submissions,
    stops: () => stopped,
    closed: () => closed,
  };
}

test('sentences and cache replay in order; progress is word exact and only the next send gets the interruption note', async (t) => {
  const r = rig(t);
  const { generationId } = await r.wait('started');
  r.push({ id: 'one', text: 'Two of three tests passed.|I have not merged it.' });
  r.push({ id: 'two', text: 'Five other tests passed.' });
  const begin = r.frames.length;
  await r.wait('audio', begin);
  const progress = { generationId, messageId: 'one', sentenceIndex: 0, completed: false, wordsHeard: 2 };
  r.send({ t: 'interrupt', generationId, turnId: 'old', progress });
  assert.equal(r.stops(), 1);
  assert.deepEqual(r.submissions, []);
  assert.equal(r.since('playback-reset').length, 1);
  r.send({ t: 'type', text: 'Run the third test again' });
  r.changed();
  assert.equal(r.since('state').at(-1)?.phase, 'working');
  assert.deepEqual(r.submissions, [], 'do not paste while Escape is still settling');
  r.turn.working = false;
  r.changed();
  r.send({ t: 'type', text: 'Then check the logs' });
  assert.equal(r.stops(), 1);
  const [first, second] = r.submissions;
  assert.equal(first.text, 'Run the third test again');
  assert.match(first.note ?? '', /Heard up to "Two of"/);
  assert.match(first.note ?? '', /Did not hear sentence 2 in full: "I have not merged it."/);
  assert.equal(second.note, undefined);
  const beforeReplay = r.frames.length;
  r.send({ t: 'replay', messageId: 'one' });
  const reset = r.since('playback-reset').at(-1);
  assert.notEqual(reset?.generationId, generationId);
  assert.equal(r.since('message').at(-1)?.replay, true);
  assert.equal(Buffer.from((await r.wait('audio', beforeReplay)).data, 'base64').toString(), 'Two of three tests passed.');
  assert.equal(r.since('history', beforeReplay).length, 0);
  r.send({ t: 'end' });
  assert.equal(r.closed(), true);
});

test('a silent prompt is held when Escape cannot cancel, then delivered after the turn settles on a wake', async (t) => {
  const r = rig(t, (opts) => {
    opts.interrupt = () => false;
  });
  await r.wait('started');
  r.send({ t: 'type', text: 'Check the logs' });
  assert.deepEqual(r.submissions, []);
  assert.equal(r.since('playback-reset').length, 0);
  r.turn.working = false;
  r.wake();
  assert.deepEqual(r.submissions, [{ text: 'Check the logs', note: undefined }]);
});

test('stop speaking keeps waiting messages and history deltas do not repeat the call history', async (t) => {
  let started!: () => void;
  const blocked = new Promise<void>((resolve) => {
    started = resolve;
  });
  const r = rig(t, (opts) => {
    opts.config = async () => ({
      rewrite: async ({ text }) => [text],
      synth: async (text, signal) => {
        if (text === 'Cut this playback.')
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            started();
          });
        return { audio: Buffer.from(text), format: 'mp3', sampleRate: 44100 };
      },
    });
  });
  const { generationId } = await r.wait('started');
  r.push({ id: 'first', text: 'Cut this playback.' });
  await blocked;
  r.push({ id: 'second', text: 'This later message still plays.' });
  r.send({ t: 'stop-speaking', generationId });
  assert.equal((await r.wait('audio')).messageId, 'second');
  const delta = await r.wait('history');
  assert.equal(delta.append, true);
  assert.deepEqual(
    delta.messages.map((item) => item.messageId),
    ['second'],
  );
});

test('stale interrupts are silent and stop speaking drops a late synthesis without cancelling the turn', async (t) => {
  let resolveAudio!: (value: { audio: Buffer; format: 'mp3'; sampleRate: number }) => void;
  const delayed = new Promise<{ audio: Buffer; format: 'mp3'; sampleRate: number }>((resolve) => {
    resolveAudio = resolve;
  });
  const r = rig(t, (opts) => {
    opts.config = async () => ({ rewrite: async ({ text }) => [text], synth: () => delayed });
  });
  const { generationId } = await r.wait('started');
  r.turn.id = 'new';
  const before = r.frames.length;
  r.send({ t: 'interrupt', generationId, turnId: 'old' });
  assert.equal(r.frames.length, before);
  assert.equal(r.stops(), 0);
  r.push({ id: 'late', text: 'This should be dropped.' });
  await Promise.resolve();
  r.send({ t: 'stop-speaking', generationId });
  resolveAudio({ audio: Buffer.from('late'), format: 'mp3', sampleRate: 44100 });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(r.since('audio').length, 0);
  assert.equal(r.since('sentence').length, 0);
  r.send({ t: 'type', text: 'Cancel and answer this instead' });
  assert.equal(r.stops(), 1);
  assert.deepEqual(r.submissions, []);
  r.turn.working = false;
  r.changed();
  assert.match(r.submissions[0].note ?? '', /No narration playback was reported/);
});

test('stop speaking skips the playing message but keeps later buffered audio in order', async (t) => {
  const r = rig(t);
  const { generationId } = await r.wait('started');
  const push = (id: string, body: string) => {
    const from = r.frames.length;
    r.push({ id, text: body });
    return r.wait('history', from);
  };
  await push('first', 'Stop this message.');
  await push('second', 'Play this next.');
  await push('third', 'Then play this.');
  r.send({ t: 'playback-progress', generationId, messageId: 'first', sentenceIndex: 0, completed: false });
  const from = r.frames.length;
  r.send({ t: 'stop-speaking', generationId });
  const second = await r.wait('audio', from);
  const third = await r.wait('audio', r.frames.indexOf(second) + 1);
  assert.deepEqual([second.messageId, third.messageId], ['second', 'third']);
  assert.equal(r.since('history', from).length, 0);
  assert.equal(r.stops(), 0);
});

test('a temporary audio cache failure does not block the next sentence', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'office-voice-cache-test-'));
  const cacheParent = path.join(dir, 'not-yet-available');
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = cacheParent;
  t.after(async () => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const r = rig(t, (opts) => {
    opts.config = async () => ({
      rewrite: async () => ['Cache temporarily unavailable.', 'Cache recovered.'],
      synth: async (text) => {
        if (text === 'Cache recovered.') await mkdir(cacheParent);
        return { audio: Buffer.from(text), format: 'mp3', sampleRate: 44100 };
      },
    });
  });
  await r.wait('started');
  r.push({ id: 'recovered', text: 'Read two sentences.' });
  await r.wait('error');
  const played = await r.wait('audio');
  assert.equal(played.sentenceIndex, 1);
  assert.equal(Buffer.from(played.data, 'base64').toString(), 'Cache recovered.');
  r.send({ t: 'end' });
});
