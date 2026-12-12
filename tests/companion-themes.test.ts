import assert from 'node:assert/strict';
import test from 'node:test';
import { edgeWidth, stageSize } from '../src/client/ui/theme-stage.js';
import { COMPANION_THEMES } from '../src/shared/companion-themes.js';

test('the animated edges leave the middle 75% untouched, including fractional boundary pixels', () => {
  const phone = stageSize(412, 892, 3);
  assert.equal(edgeWidth(phone.width, phone.height), 154);
  assert.equal(edgeWidth(1440, 900), 180);
  assert.equal(edgeWidth(3440, 1000), 260);
  assert.equal(edgeWidth(7, 720), 0);
});

test('every artwork has a motion layer and the original companion has none', () => {
  for (const theme of COMPANION_THEMES) assert.equal(!!theme.backdrop.stage, theme.family === 'artwork', theme.id);
});
