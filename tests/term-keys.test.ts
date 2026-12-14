import test from 'node:test';
import assert from 'node:assert/strict';
import { CTRL_ENTER, SHIFT_ENTER, modifiedEnter, wantsCsiEnter } from '../src/client/term-keys.js';
test('only Droid agents get CSI u Enter', () => void (assert.equal(wantsCsiEnter('agent'), true), assert.equal(wantsCsiEnter('shell'), false), assert.equal(wantsCsiEnter(undefined), false)));
test('Ctrl+Enter and Shift+Enter encode as CSI u; other Enters keep the default', () => {
  void (assert.equal(modifiedEnter(true, { ctrl: true }), CTRL_ENTER), assert.equal(CTRL_ENTER, '\x1b[13;5u'), assert.equal(modifiedEnter(true, { shift: true }), SHIFT_ENTER), assert.equal(SHIFT_ENTER, '\x1b[13;2u'));
  void (assert.equal(modifiedEnter(true, {}), undefined), assert.equal(modifiedEnter(true, { alt: true }), undefined), assert.equal(modifiedEnter(true, { ctrl: true, alt: true }), undefined));
  void (assert.equal(modifiedEnter(true, { ctrl: true, meta: true }), undefined), assert.equal(modifiedEnter(true, { ctrl: true, shift: true }), undefined), assert.equal(modifiedEnter(false, { ctrl: true }), undefined));
  assert.equal(modifiedEnter(false, { shift: true }), undefined);
});
