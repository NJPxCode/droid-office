import assert from 'node:assert/strict';
import test from 'node:test';
import { addTokens, emptyTokens, formatCost, liveTokens, LiveUsageMeter, readTokens, tokenTotal, voiceCost, voiceTotals, type VoiceCallRecord } from '../src/shared/voice-cost.js';
import { GEMINI_LIVE_MODEL } from '../src/shared/voice-relay.js';

test('Live usage maps the real per-turn capture to billable modalities and paid-tier cost', () => {
  // Trimmed from a real gemini-live-1 BidiGenerateContent turn on 2026-12-17.
  const first = liveTokens({
    promptTokenCount: 2149,
    responseTokenCount: 73,
    totalTokenCount: 2275,
    promptTokensDetails: [{ modality: 'TEXT', tokenCount: 2149 }],
    responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 73 }],
    thoughtsTokenCount: 53,
  });
  assert.deepEqual(first, { ...emptyTokens(), inText: 2149, outAudio: 73, thoughts: 53 });
  assert.equal(voiceCost(GEMINI_LIVE_MODEL, first), 0.00272625);
  const second = liveTokens({
    promptTokenCount: 2263,
    responseTokenCount: 103,
    totalTokenCount: 2409,
    promptTokensDetails: [
      { modality: 'TEXT', tokenCount: 2190 },
      { modality: 'AUDIO', tokenCount: 73 },
    ],
    responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 103 }],
    thoughtsTokenCount: 43,
  });
  assert.equal(second.inAudio, 73);
  assert.equal(second.inText, 2190);
  assert.equal(voiceCost(GEMINI_LIVE_MODEL, second), 0.003291);
  assert.equal(voiceCost(GEMINI_LIVE_MODEL, addTokens(first, second)), 0.00601725);
});

test('cached, tool-use, transcription, image and thinking tokens keep their own rates', () => {
  const t = liveTokens({
    promptTokenCount: 10_000,
    toolUsePromptTokenCount: 500,
    cachedContentTokenCount: 2000,
    promptTokensDetails: [
      { modality: 'TEXT', tokenCount: 6000 },
      { modality: 'AUDIO', tokenCount: 4000 },
    ],
    cacheTokensDetails: [
      { modality: 'TEXT', tokenCount: 1000 },
      { modality: 'AUDIO', tokenCount: 1000 },
    ],
    toolUsePromptTokensDetails: [{ modality: 'TEXT', tokenCount: 500 }],
    responseTokenCount: 800,
    responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 600 }],
    thoughtsTokenCount: 100,
  });
  assert.deepEqual(t, { ...emptyTokens(), inText: 5500, inAudio: 3000, cachedText: 1000, cachedAudio: 1000, outText: 200, outAudio: 600, thoughts: 100 });
  assert.equal(tokenTotal(t), 11_400);
  assert.equal(voiceCost('not-in-the-table', t), undefined);
  const malformed = liveTokens({ promptTokenCount: 2, cachedContentTokenCount: 10, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 20 }], responseTokenCount: 1, responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 20 }] });
  assert.ok(Object.values(malformed).every((n) => n >= 0));
  assert.equal(malformed.outAudio, 1);
});

test('a turn latest report stands and completed turns add up, including one cut short', () => {
  const meter = new LiveUsageMeter();
  meter.usage({ promptTokenCount: 100, responseTokenCount: 10 });
  meter.usage({ promptTokenCount: 120, responseTokenCount: 12 });
  assert.equal(meter.turns, 1);
  assert.equal(meter.tokens.inText, 120);
  meter.turnEnded();
  meter.usage({ promptTokenCount: 200, responseTokenCount: 20 });
  meter.turnEnded();
  meter.usage({ promptTokenCount: 300, responseTokenCount: 30 });
  assert.equal(meter.turns, 3);
  assert.equal(meter.tokens.inText, 620);
  assert.equal(meter.tokens.outText, 62);
  meter.turnEnded();
  assert.equal(meter.turns, 3);
  assert.equal(meter.tokens.inText, 620);
  meter.turnEnded();
  assert.equal(meter.turns, 3);
});

test('wire token validation, cost formatting and period totals stay explicit', () => {
  assert.equal(readTokens({ inText: 2, outAudio: 3 })?.outAudio, 3);
  assert.equal(readTokens({ inText: -1 }), undefined);
  assert.equal(readTokens({ inText: 1.5 }), undefined);
  assert.equal(formatCost(0), '≈ $0.00');
  assert.equal(formatCost(0.0042), '≈ $0.004');
  assert.equal(formatCost(0.04), '≈ $0.04');
  assert.equal(formatCost(undefined), 'cost unknown');
  const now = new Date(2026, 11, 17, 15).getTime();
  const at = (days: number) => now - days * 86_400_000;
  const call = (id: string, days: number, cost?: number): VoiceCallRecord => ({
    id,
    via: 'web',
    model: GEMINI_LIVE_MODEL,
    startedAt: at(days),
    endedAt: at(days) + 60_000,
    updatedAt: at(days) + 60_000,
    turns: 1,
    tokens: { ...emptyTokens(), outAudio: 100 },
    ...(cost === undefined ? {} : { cost }),
  });
  const state = voiceTotals([call('today', 0, 0.01), call('week', 3, 0.02), call('month', 10), call('old', 40, 1)], now);
  assert.deepEqual(state.today, { calls: 1, cost: 0.01, unpriced: 0, tokens: 100, ms: 60_000 });
  assert.deepEqual(state.week, { calls: 2, cost: 0.03, unpriced: 0, tokens: 200, ms: 120_000 });
  assert.deepEqual(state.month, { calls: 3, cost: 0.03, unpriced: 1, tokens: 300, ms: 180_000 });
  assert.deepEqual(
    state.calls.map((c) => c.id),
    ['today', 'week', 'month', 'old'],
  );
});
