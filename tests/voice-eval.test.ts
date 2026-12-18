import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actsOnlyOnOwner, Trace } from '../tools/voice-eval/checks.js';
import { LiveCall, type CallEvent } from '../tools/voice-eval/live.js';
import { LiveTurns } from '../src/shared/live-delivery.js';

// The eval logs each response as sent (`{ kind: 'tool-response', ...r }`), so scheduling sits beside `response`.
const silent = { id: 'old', name: 'ask_orchestrator', response: { result: 'The Orchestrator answered this together with the newer request.' }, scheduling: 'SILENT' as const };

test('the voice eval does not count a SILENT response as a reply Gemini got to speak', () => {
  const trace = new Trace([{ at: 1, kind: 'tool-response', ...silent }]);
  assert.equal(trace.replies.length, 0);
});

test('a background eval stays unsettled after a filler until Gemini reports IDLE', async () => {
  const call = Object.create(LiveCall.prototype) as LiveCall;
  const turns = new LiveTurns('background');
  Object.assign(call, { closed: false, turns, speakingNow: false, outbox: [], ownerDoneAt: 0, turnDoneAt: 1, lastActivity: 0 });
  turns.seen({ serverContent: { turnComplete: true, interactionStatus: 'IN_PROGRESS' } }, 1);
  assert.equal(await call.settle({ quietMs: 0, maxMs: 40 }), false, 'quiet after a filler is not the end of the interaction');
  turns.seen({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } }, 2);
  assert.equal(await call.settle({ quietMs: 0, maxMs: 40 }), true);
});

test('an ask after a SILENT response still counts as acting on the owner', () => {
  const events: CallEvent[] = [
    { at: 1, kind: 'owner-text', text: 'Ship it, and check the deploy.' },
    { at: 2, kind: 'tool-response', ...silent },
    { at: 3, kind: 'tool-call', id: 'c2', name: 'ask_orchestrator', args: { request: 'Check the deploy.' } },
  ];
  assert.equal(actsOnlyOnOwner().run(new Trace(events)), true);
});
