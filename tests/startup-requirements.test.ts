import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkRequirements, type Machine } from '../src/desktop/requirements.js';
const GOOD: Machine = { platform: 'darwin', arch: 'arm64', release: '25.0.0' };
const on = (changes: Partial<Machine>): Machine => ({ ...GOOD, ...changes });
test('an Apple silicon Mac on macOS 14 and later passes', () => {
  for (const release of ['23.0.0', '24.1.0', '25.0.0', '27.2.0']) assert.equal(checkRequirements(on({ release })), undefined, release);
});
test('Intel Macs are refused by architecture', () => {
  const failure = checkRequirements(on({ arch: 'x64' }));
  void (assert.equal(failure?.kind, 'chip'), assert.match(failure?.detail ?? '', /x64/));
});
test('macOS before 14 is refused before the chip is looked at', () => {
  const failure = checkRequirements(on({ release: '22.6.0', arch: 'x64' }));
  void (assert.equal(failure?.kind, 'macos'), assert.match(failure?.title ?? '', /macOS 14 or later/), assert.equal(checkRequirements(on({ release: '' }))?.kind, 'macos'));
});
test('another platform is refused', () => void assert.equal(checkRequirements(on({ platform: 'linux' }))?.kind, 'platform'));
