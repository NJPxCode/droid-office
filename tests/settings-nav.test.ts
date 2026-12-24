import assert from 'node:assert/strict';
import test from 'node:test';
import { searchSettings, SETTINGS_CARDS, settingsPaneFromHash } from '../src/shared/settings-nav.js';
import { settingsSections } from '../src/client/ui/settings/sections.js';

test('search prioritizes actual settings over categories and tolerates punctuation', () => {
  for (const { title } of SETTINGS_CARDS) assert.equal(searchSettings(title)[0]?.title, title);
  assert.equal(searchSettings('  auto   continue  ')[0]?.title, 'Auto-continue on usage limits');
  assert.equal(searchSettings('worker limit')[0]?.title, 'Worker limit');
  assert.equal(searchSettings('FPS')[0]?.title, 'Frame rate limit');
  assert.equal(searchSettings('model rewrite key')[0]?.title, 'Rewrite model key');
  assert.deepEqual(searchSettings('  '), []);
  assert.deepEqual(searchSettings('?!'), []);
});

test('each destination has one page per id and exposes the local appearance controls first', () => {
  for (const office of [true, false]) {
    const sections = settingsSections(office);
    const ids = sections.flatMap((section) => section.pages.map((p) => p.id));
    assert.equal(new Set(ids).size, ids.length);
    for (const { pane } of SETTINGS_CARDS) assert.ok(ids.includes(pane));
    assert.equal(sections[0].pages[0].id, 'quick');
    assert.equal(sections.find((s) => s.pages.some((p) => p.id === 'appearance'))?.pages[0].id, office ? 'graphics' : 'appearance');
    assert.equal(settingsPaneFromHash('#settings=notify'), 'sound');
  }
});
