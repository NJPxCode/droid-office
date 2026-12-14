import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitGrid, MAX_STEPS, RowAccumulator, SGR, swipeInput, URXVT, UTF8 } from '../android/app/src/main/assets/terminal/input.js';
test('fitGrid counts whole cells within the PTY limits', () => {
  void (assert.deepEqual(fitGrid(344, 500, 7.5, 13.75), { cols: 45, rows: 36 }), assert.deepEqual(fitGrid(100, 40, 7.5, 13.75), { cols: 20, rows: 5 }));
  void (assert.deepEqual(fitGrid(9000, 9000, 7.5, 13.75), { cols: 400, rows: 200 }), assert.equal(fitGrid(0, 500, 7.5, 13.75), null), assert.equal(fitGrid(344, 500, 0, 13.75), null));
});
const normal = { alternate: false, mouse: 'none', appCursor: false, encoding: 0 };
test('swipeInput sends arrow keys to a full-screen program that does not read the mouse', () => {
  const alt = { ...normal, alternate: true };
  void (assert.equal(swipeInput(-2, alt, 1, 1), '\x1b[A\x1b[A'), assert.equal(swipeInput(1, alt, 1, 1), '\x1b[B'), assert.equal(swipeInput(-1, { ...alt, appCursor: true }, 1, 1), '\x1bOA'));
  void (assert.equal(swipeInput(1, { ...alt, appCursor: true }, 1, 1), '\x1bOB'), assert.equal(swipeInput(0, alt, 1, 1), ''), assert.equal(swipeInput(-100, alt, 1, 1), '\x1b[A'.repeat(MAX_STEPS)));
});
test('swipeInput sends wheel events in the encoding the program asked for', () => {
  const mouse = { ...normal, alternate: true, mouse: 'vt200' };
  void (assert.equal(swipeInput(-1, { ...mouse, encoding: SGR }, 5, 7), '\x1b[<64;5;7M'), assert.equal(swipeInput(2, { ...mouse, encoding: SGR }, 5, 7), '\x1b[<65;5;7M\x1b[<65;5;7M'));
  void (assert.equal(swipeInput(-1, { ...mouse, encoding: URXVT }, 5, 7), '\x1b[96;5;7M'), assert.equal(swipeInput(-1, mouse, 5, 7), `\x1b[M${String.fromCharCode(96, 37, 39)}`));
  void (assert.equal(swipeInput(1, mouse, 300, 7), `\x1b[M${String.fromCharCode(97, 255, 39)}`), assert.equal(swipeInput(1, { ...mouse, encoding: UTF8 }, 300, 7), `\x1b[M${String.fromCharCode(97, 332, 39)}`));
  assert.equal(swipeInput(1, { ...mouse, encoding: SGR }, 0, 0), '\x1b[<65;1;1M');
});
test('RowAccumulator turns dragged pixels into whole rows and keeps the rest', () => {
  const r = new RowAccumulator();
  void (assert.equal(r.add(10, 14), 0), assert.equal(r.add(10, 14), 1), assert.equal(r.add(-30, 14), -1), assert.equal(r.add(-4, 14), -1), r.reset(), assert.equal(r.add(13, 14), 0), assert.equal(r.add(5, 0), 0));
});
