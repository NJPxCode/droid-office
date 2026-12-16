import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeUsage } from '../src/server/droid-usage.js';

test('Droid usage keeps the full local total and fills the last seven calendar days through today', () => {
  const first = { date: '2026-03-11', totalCost: 0.75, totalTokens: 4000000 };
  const last = { date: '2026-12-10', totalCost: 60.125, totalTokens: 110000000 };
  const totals = { totalCost: first.totalCost + last.totalCost, totalTokens: first.totalTokens + last.totalTokens };
  const input = { daily: [{ ...last, modelsUsed: ['local'] }, first], totals: { ...totals, unpricedModels: ['local'] } };
  const usage = summarizeUsage(input, new Date(2026, 11, 16, 0, 1));
  assert.deepEqual(usage.all, totals);
  assert.equal(usage.unpriced, true);
  assert.deepEqual(usage.days[0], last);
  assert.deepEqual(
    usage.days.slice(1),
    [11, 12, 13, 14, 15, 16].map((day) => ({ date: `2026-12-${day}`, totalCost: 0, totalTokens: 0 })),
  );
  assert.equal(
    summarizeUsage(input, new Date(2026, 11, 17)).days.every((day) => day.totalTokens === 0),
    true,
  );
});

test('Droid usage distinguishes an empty history from a broken report', () => {
  const now = new Date(2026, 0, 1);
  const usage = summarizeUsage({ daily: [], totals: { totalCost: 0, totalTokens: 0 } }, now);
  assert.equal(usage.unpriced, false);
  assert.equal(usage.days[0].date, '2025-12-26');
  assert.equal(usage.days[6].date, '2026-01-01');
  assert.throws(() => summarizeUsage({ daily: [], totals: { totalTokens: 0 } }, now));
});
