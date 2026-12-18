import assert from 'node:assert/strict';
import test from 'node:test';
import { parseVoiceCallUp, stillWorkingLabel } from '../src/shared/voice-wire.js';

test('the work strip names up to three working teammates and counts the rest', () => {
  assert.equal(stillWorkingLabel(['Pixel']), 'Pixel is still working');
  assert.equal(stillWorkingLabel(['Pixel', 'Bolt']), 'Pixel and Bolt are still working');
  assert.equal(stillWorkingLabel(['Pixel', 'Bolt', 'Gizmo']), 'Pixel, Bolt and Gizmo are still working');
  assert.equal(stillWorkingLabel(['Pixel', 'Bolt', 'Gizmo', 'Widget', 'Dot']), 'Pixel, Bolt and Gizmo and 2 more are still working');
});

test('a companion message parses only as a hang-up or typed text', () => {
  assert.deepEqual(parseVoiceCallUp('{"t":"hangup","extra":1}'), { t: 'hangup' });
  assert.deepEqual(parseVoiceCallUp('{"t":"type","text":"Ship it"}'), { t: 'type', text: 'Ship it' });
  for (const raw of ['not json', 'null', '"hangup"', '{"t":"type"}', '{"t":"type","text":5}', '{"t":"mute"}']) assert.equal(parseVoiceCallUp(raw), undefined, raw);
});
