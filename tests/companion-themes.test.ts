import assert from 'node:assert/strict';
import test from 'node:test';
import { stageSize } from '../src/client/ui/theme-stage.js';
import { COMPANION_THEMES } from '../src/shared/companion-themes.js';
test('the stage buffer keeps every device pixel', () => {
  assert.deepEqual(stageSize(412, 892, 3), { width: 1236, height: 2676 });
});
test('every artwork has a motion layer and the original companion has none', () => {
  for (const theme of COMPANION_THEMES) assert.equal(!!theme.backdrop.stage, theme.family === 'artwork', theme.id);
});
