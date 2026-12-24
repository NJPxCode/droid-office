import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EnabledModels } from '../src/server/enabled-models.js';
import { isModelHidden, offeredModels, visibleModels } from '../src/shared/model-visibility.js';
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
test('switching one model off needs the full catalogue only while every model is implicitly enabled', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'enabled-models-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = new EnabledModels(dir);
  assert.equal(saved.needsCatalogue('sol', false), true);
  assert.match(saved.set('sol', false) ?? '', /full model list is unavailable/);
  assert.equal(saved.state(), null);
  assert.equal(saved.set('sol', false, ids(models)), undefined);
  assert.deepEqual(new EnabledModels(dir).state(), ['opus', 'custom:zen:bunny']);
  assert.equal(saved.needsCatalogue('opus', false), false);
  assert.equal(saved.set('opus', false), undefined);
  assert.deepEqual(saved.state(), ['custom:zen:bunny']);
});
test('a model added later stays off, while a typed id outside the catalogue is not ruled out', () => {
  assert.equal(isModelHidden({ id: 'new-model' }, ['sol']), true);
  assert.equal(isModelHidden({ id: 'new-model' }, null), false);
  assert.equal(isModelHidden({ id: 'typed', unlisted: true }, ['sol']), false);
  assert.deepEqual(ids(visibleModels([...models, { id: 'anthropic-latest-fast', unlisted: true }], ['sol'])), ['sol', 'anthropic-latest-fast']);
  assert.equal(isModelHidden({ id: 'typed', unlisted: true }, null, true), true);
});
