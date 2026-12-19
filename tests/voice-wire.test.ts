import assert from 'node:assert/strict';
import test from 'node:test';
import { parseVoiceClientMessage, stillWorkingLabel } from '../src/shared/voice-wire.js';

test('the work strip names up to three working teammates and counts the rest', () => {
  assert.equal(stillWorkingLabel(['Pixel']), 'Pixel is still working');
  assert.equal(stillWorkingLabel(['Pixel', 'Bolt']), 'Pixel and Bolt are still working');
  assert.equal(stillWorkingLabel(['Pixel', 'Bolt', 'Gizmo', 'Widget', 'Dot']), 'Pixel, Bolt and Gizmo and 2 more are still working');
});

test('only valid typed narration and playback controls reach the call', () => {
  const heard = { generationId: 'g1', messageId: 'm1', sentenceIndex: 0, completed: false, wordsHeard: 2 };
  for (const m of [{ t: 'start' }, { t: 'end' }, { t: 'type', text: 'Ship it' }, { t: 'replay', messageId: 'm1' }, { t: 'interrupt', generationId: 'g1', turnId: 't1', progress: heard }, { t: 'playback-progress', ...heard }])
    assert.deepEqual(parseVoiceClientMessage(JSON.stringify(m)), m);
  for (const raw of [
    'invalid',
    'null',
    '[]',
    '{"t":"hangup"}',
    '{"t":"type","text":5}',
    '{"t":"type","text":"  "}',
    JSON.stringify({ t: 'playback-progress', ...heard, sentenceIndex: -1 }),
    JSON.stringify({ t: 'interrupt', generationId: 'stale', progress: heard }),
  ])
    assert.equal(parseVoiceClientMessage(raw), undefined, raw);
});
