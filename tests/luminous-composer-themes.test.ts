import assert from 'node:assert/strict';
import test from 'node:test';
import { COMPANION_THEMES, OG_THEME_ID, companionThemeVars, contrastRatio, parseHex } from '../src/shared/companion-themes.js';
const LUMEN_VARS = [
  '--th-lumen-surface',
  '--th-lumen-core',
  '--th-lumen-mid',
  '--th-lumen-hi',
  '--th-lumen-mix',
  '--th-lumen-accent2',
  '--th-lumen-incandescent',
  '--th-lumen-stop',
  '--th-lumen-stop-hi',
  '--th-lumen-send-ink',
  '--th-lumen-core-glow',
  '--th-lumen-mix-glow',
  '--th-lumen-accent2-glow',
  '--th-lumen-stop-glow',
] as const;
test('every artwork companion theme defines valid high-contrast luminous composer tokens while OG omits them', () => {
  for (const theme of COMPANION_THEMES) {
    const vars = companionThemeVars(theme);
    if (theme.id === OG_THEME_ID) {
      assert.equal(theme.luminous, undefined, 'OG must not define luminous overrides');
      for (const key of LUMEN_VARS) assert.equal(vars[key], undefined, `OG should not emit ${key}`);
      continue;
    }
    assert.ok(theme.luminous, `${theme.id} must define a luminous composer palette`);
    for (const [field, hex] of Object.entries(theme.luminous)) assert.doesNotThrow(() => parseHex(hex), `${theme.id}.luminous.${field} must be valid hex (${hex})`);
    for (const key of LUMEN_VARS) assert.ok(vars[key], `${theme.id} should emit ${key}`);
    const draftContrast = contrastRatio(theme.text, theme.luminous.surface);
    assert.ok(draftContrast >= 7, `${theme.id} draft text contrast on luminous surface must be >= 7:1 (got ${draftContrast.toFixed(2)})`);
    const mutedContrast = contrastRatio(theme.muted, theme.luminous.surface);
    assert.ok(mutedContrast >= 4.5, `${theme.id} secondary text contrast on luminous surface must be >= 4.5:1 (got ${mutedContrast.toFixed(2)})`);
    const sendContrast = contrastRatio(vars['--th-lumen-send-ink'], theme.luminous.core);
    assert.ok(sendContrast >= 4.5, `${theme.id} Send icon contrast on luminous core must be >= 4.5:1 (got ${sendContrast.toFixed(2)})`);
  }
});
