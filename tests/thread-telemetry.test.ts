import assert from 'node:assert/strict';
import test from 'node:test';
import { liveFrom } from '../src/client/ui/thread-live-view.js';
import { CloudThreadLive } from '../src/server/factory/cloud-thread-live.js';
import { ThreadLiveTracker } from '../src/server/thread-live.js';
import { ThreadWatchHub, type ThreadLivePushMsg } from '../src/server/thread-watch.js';
import { WorkerThreadReader } from '../src/server/worker-thread.js';
import { contextLabel, threadLivePhase } from '../src/shared/thread-live.js';

const stats = { used: 20125, limit: 872000 };
const next = () => new Promise<void>((resolve) => setImmediate(resolve));
const busy = { status: 'working' as const, sessionId: 'session', activeTool: new Map() };

test('relay retry reasons never relay provider text, survive unrelated events and clear on progress or expiry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  let changes = 0;
  const relay = new CloudThreadLive(Date.now, () => changes++);
  t.after(() => relay.close());
  const tracker = new ThreadLiveTracker();
  relay.state('thinking');
  for (const [reason, expected] of [
    ['overloaded', 'Model overloaded'],
    ['network', 'Network error'],
    ['timeout', 'Request timed out'],
    ['empty_response', 'Empty response'],
    ['private provider detail', 'Model request'],
  ]) {
    relay.notify({ type: 'llm_retry', attempt: 2, reason });
    relay.notify({ type: 'create_message', message: { sessionRename: {} } });
    const { live } = await tracker.compute('w', { ...busy, ...relay.read() }, []);
    assert.equal(threadLivePhase(live)?.label, `Retry 2 · ${expected}`);
    assert.equal(JSON.stringify(live).includes('private'), false);
  }
  relay.notify({ type: 'tool_progress_update' });
  assert.equal(relay.read().retry, undefined);
  relay.notify({ type: 'llm_retry', attempt: 'private', reason: {} });
  assert.equal(relay.read().retry, 'Retrying · Model request');
  const before = changes;
  t.mock.timers.tick(120_000);
  assert.equal(changes, before + 1);
  assert.equal(relay.read().retry, undefined);
  relay.notify({ type: 'agent_turn_completed', turnId: 'old' });
  relay.notify({ type: 'llm_retry', turnId: 'old', attempt: 2 });
  assert.equal(relay.read().retry, undefined);
});

test('context is single-flight, event driven, bounded and invalidated before late results can cross turns or connections', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  let changes = 0;
  const relay = new CloudThreadLive(Date.now, () => changes++);
  let calls = 0;
  const sample = async () => {
    calls++;
    return stats;
  };
  for (let i = 0; i < 50; i++) relay.read(sample);
  await next();
  assert.deepEqual(relay.read(sample).context, stats);
  relay.notify({ type: 'tool_result' });
  for (let i = 0; i < 50; i++) relay.read(sample);
  assert.equal(calls, 1);
  t.mock.timers.tick(15_000);
  assert.equal(changes, 2);
  relay.read(sample);
  await next();
  t.mock.timers.tick(60_000);
  assert.equal(relay.read(sample).context, undefined);
  assert.equal(calls, 2);
  relay.notify({ type: 'tool_result' });
  relay.read(sample);
  relay.notify({ type: 'settings_updated' });
  await next();
  assert.equal(relay.read().context, undefined);
  t.mock.timers.tick(15_000);
  relay.read(sample);
  relay.notify({ type: 'agent_turn_completed' });
  await next();
  assert.equal(relay.read().context, undefined);
  t.mock.timers.tick(15_000);
  relay.read(sample);
  const before = changes;
  relay.close();
  await next();
  assert.equal(changes, before);
  assert.equal(relay.read().context, undefined);
});

test('unsupported context and malformed counts are omitted without stopping the live stream', async () => {
  const relay = new CloudThreadLive(Date.now, () => {});
  relay.state('thinking');
  relay.read(async () => {
    throw new Error('unsupported');
  });
  await next();
  assert.equal(relay.read().working, 'thinking');
  assert.equal(relay.read().context, undefined);
  for (const context of [
    { used: -1, limit: 12 },
    { used: 12, limit: 0 },
    { used: '2', limit: 5 },
    { used: 0.2, limit: 4 },
  ]) {
    const live = liveFrom({ t: 'thread.live', workerId: 'w', live: { at: 10, rev: 3, status: 'pondering', context } }, 'w', undefined, undefined);
    assert.equal(live?.context, undefined);
  }
  assert.equal(contextLabel(undefined, 101), undefined);
});

test('PTY context comes from the footer and retry labels omit raw detail, even over a prior thought', async () => {
  const tracker = new ThreadLiveTracker();
  const screen = ['   Thinking:', '   earlier', ' ⠰ Retrying the model request (attempt 3/5)... private  (Press ESC to stop)', '', '╭────╮', '│ > │', '╰────╯', '[⏱ 11s, context: 5%] ? for help'];
  const { live } = await tracker.compute('w', { ...busy, screen }, []);
  assert.equal(threadLivePhase(live)?.label, 'Retry 3/5 · Model request');
  assert.equal(live.stream, undefined);
  assert.equal(JSON.stringify(live).includes('private'), false);
  assert.equal(contextLabel(live.context, live.contextPercent), 'Context: 5%');
  const resumed = await tracker.compute('w', { ...busy, screen: [...screen.slice(0, 3), ' ⠰ Streaming...  (Press ESC to stop)', ...screen.slice(3)] }, []);
  assert.equal(resumed.live.label, 'Streaming...');
  const idle = await tracker.compute('w', { ...busy, screen, status: 'done' }, []);
  assert.equal(idle.live.contextPercent, undefined);
  assert.equal(idle.live.label, undefined);
  const transcript = await tracker.compute('w', { ...busy, screen: [screen.at(-1)!, ...screen.slice(4, 7)] }, []);
  assert.equal(transcript.live.contextPercent, undefined);
});

test('cloud watches fence stale reads by session and publish overlay changes without page changes', async (t) => {
  const tracker = new ThreadLiveTracker();
  const sent: ThreadLivePushMsg[] = [];
  const removed: string[] = [];
  let sessionId = 'old';
  let retry: string | undefined;
  let seen = Promise.withResolvers<void>();
  const hub = new ThreadWatchHub({
    workerThreads: new WorkerThreadReader(),
    resolveWorker: () => ({ kind: 'cloud', floorId: 'f', busy: true, cloudSessionId: sessionId }),
    readCloud: async () => {
      const page = { sessionId, entries: [], hasMore: false };
      sessionId = 'current';
      return page;
    },
    cloudCoalesceMs: 1,
    live: async (id, entries) => (await tracker.compute(id, { ...busy, sessionId, retry, context: stats }, entries)).live,
    unwatch: (id) => removed.push(id),
    send: (_, msg) => {
      if (msg.t === 'thread.live') {
        sent.push(msg);
        seen.resolve();
      }
    },
  });
  t.after(() => hub.close());
  hub.watch('web', 'w', true);
  await seen.promise;
  const first = liveFrom(sent[0], 'w', 'current', undefined);
  assert.ok(first);
  assert.equal(contextLabel(first.context), 'Context: ~20125 / 872000 tokens');
  seen = Promise.withResolvers<void>();
  retry = 'Retry 2 · Rate limited';
  hub.notifyWorker('w');
  await seen.promise;
  assert.equal(sent.length, 2);
  assert.equal(liveFrom(sent[1], 'w', 'current', first)?.label, retry);
  assert.equal(liveFrom(sent[1], 'w', 'old', undefined), undefined);
  assert.equal(liveFrom(sent[0], 'w', 'current', first), undefined);
  hub.watch('phone', 'w', true);
  hub.unwatchClient('web');
  assert.deepEqual(removed, []);
  hub.unwatchClient('phone');
  assert.deepEqual(removed, ['w']);
});
