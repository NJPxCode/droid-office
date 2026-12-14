import assert from 'node:assert/strict';
import test from 'node:test';
import { EFFORT_LABEL } from '../src/client/ui/effort-label.js';
import { buildEffortOptions, nearestStopIndex, orderEfforts, pointerStepFraction, selectEffort, stopFraction } from '../src/shared/effort-picker.js';
test('orderEfforts deduplicates and sorts efforts along the canonical Low → Max ladder', () => {
  void (assert.deepEqual(orderEfforts(undefined), ['low', 'medium', 'high', 'xhigh', 'max']), assert.deepEqual(orderEfforts(['max', 'low', 'high', 'low']), ['low', 'high', 'max']));
  assert.deepEqual(orderEfforts([]), []);
});
test('selection uses a supported explicit effort or the supported default without guessing', () => {
  const { options } = buildEffortOptions(['low', 'medium', 'high'], EFFORT_LABEL);
  void (assert.equal(selectEffort(options, undefined, 'high'), 'high'), assert.equal(selectEffort(options, 'low', 'high'), 'low'), assert.equal(selectEffort(options, 'max', 'medium'), 'medium'));
  void (assert.equal(selectEffort(options, undefined, 'max'), undefined), assert.equal(selectEffort(options), undefined), assert.equal(selectEffort([], 'high', 'high'), undefined));
});
test('buildEffortOptions includes only supported effort levels and disables empty lists', () => {
  const full = buildEffortOptions(undefined, EFFORT_LABEL);
  assert.equal(full.disabled, false);
  assert.deepEqual(full.options, [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Extra high' },
    { value: 'max', label: 'Max' },
  ]);
  const subset = buildEffortOptions(['high', 'low'], EFFORT_LABEL);
  void (assert.equal(subset.disabled, false),
  assert.deepEqual(
    subset.options.map((o) => [o.value, o.label]),
    [
      ['low', 'Low'],
      ['high', 'High'],
    ],
  ));
  const xhighOnly = buildEffortOptions(['low', 'medium', 'high', 'xhigh'], EFFORT_LABEL);
  assert.equal(xhighOnly.disabled, false);
  assert.deepEqual(xhighOnly.options, [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Extra high' },
  ]);
  assert.equal(stopFraction(xhighOnly.options.length - 1, xhighOnly.options.length), 1);
  const none = buildEffortOptions([], EFFORT_LABEL);
  void (assert.equal(none.disabled, true), assert.deepEqual(none.options, []));
});
test('stopFraction, pointerStepFraction, and nearestStopIndex map stops symmetrically across the capsule track', () => {
  void (assert.equal(stopFraction(0, 1), 0), assert.equal(stopFraction(0, 6), 0), assert.equal(stopFraction(3, 6), 0.6), assert.equal(stopFraction(5, 6), 1), assert.equal(stopFraction(9, 6), 1));
  void (assert.equal(pointerStepFraction(90, 100, 236, 36), 0), assert.equal(pointerStepFraction(118, 100, 236, 36), 0), assert.equal(pointerStepFraction(218, 100, 236, 36), 0.5));
  void (assert.equal(pointerStepFraction(318, 100, 236, 36), 1), assert.equal(pointerStepFraction(400, 100, 236, 36), 1), assert.equal(pointerStepFraction(150, 100, 20, 36), 0), assert.equal(nearestStopIndex(0, 6), 0));
  void (assert.equal(nearestStopIndex(0.21, 6), 1), assert.equal(nearestStopIndex(0.58, 6), 3), assert.equal(nearestStopIndex(1, 6), 5), assert.equal(nearestStopIndex(0.7, 1), 0));
});
