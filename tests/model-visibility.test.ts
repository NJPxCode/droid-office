import assert from 'node:assert/strict';
import test from 'node:test';
import { isModelHidden, offeredModels, visibleModels, withModelEnabled } from '../src/shared/model-visibility.js';
const models = [{ id: 'opus' }, { id: 'sol' }, { id: 'custom:zen:bunny', custom: true }];
const ids = (list: { id: string }[]) => list.map((m) => m.id);
test('pickers list only enabled models, and null enables every model', () => {
  assert.deepEqual(visibleModels(models, null), models);
  assert.deepEqual(visibleModels(models, []), []);
  assert.deepEqual(ids(visibleModels(models, ['sol'])), ['sol']);
  assert.deepEqual(ids(visibleModels(models, null, true)), ['custom:zen:bunny']);
  assert.deepEqual(visibleModels(models, ['sol'], true), []);
  assert.deepEqual(ids(offeredModels(models, ['sol'], new Set(['opus']))), ['opus', 'sol']);
});
test('switching one model starts from the full catalogue only when every model was enabled', () => {
  assert.deepEqual(withModelEnabled(models, null, 'sol', false), ['opus', 'custom:zen:bunny']);
  assert.deepEqual(withModelEnabled(models, [], 'sol', true), ['sol']);
  assert.deepEqual(withModelEnabled(models, ['gone', 'sol'], 'sol', false), ['gone']);
});
test('a model added later stays off, while a typed id outside the catalogue is not ruled out', () => {
  assert.equal(isModelHidden({ id: 'new-model' }, ['sol']), true);
  assert.equal(isModelHidden({ id: 'new-model' }, null), false);
  assert.equal(isModelHidden({ id: 'typed', unlisted: true }, ['sol']), false);
  assert.equal(isModelHidden({ id: 'typed', unlisted: true }, null, true), true);
});
