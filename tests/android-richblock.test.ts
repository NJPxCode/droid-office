import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BAD_ELEMENTS, doneMessage, failedMessage, isUnsafeAttr, KATEX_OPTIONS } from '../android/app/src/main/assets/richblock/logic.js';
test('the rich block page stays offline: its policy loads nothing but its own files', () => {
  const html = readFileSync(new URL('../android/app/src/main/assets/richblock/index.html', import.meta.url), 'utf8');
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? '';
  void (assert.match(csp, /default-src 'none'/), assert.match(csp, /script-src 'self'(;|$)/), assert.doesNotMatch(csp, /https?:|unsafe-eval|connect-src|img-src/));
});
test('a drawing drops script, embedded documents and HTML, as the web Thread does', () => {
  void (assert.equal(BAD_ELEMENTS, 'script, foreignObject, iframe, object, embed'), assert.equal(isUnsafeAttr('onclick', 'x()'), true), assert.equal(isUnsafeAttr('ONLOAD', ''), true));
  void (assert.equal(isUnsafeAttr('href', 'javascript:alert(1)'), true), assert.equal(isUnsafeAttr('xlink:href', ' JavaScript:alert(1)'), true), assert.equal(isUnsafeAttr('href', 'data:text/html,<script>'), true));
  void (assert.equal(isUnsafeAttr('href', '#node-1'), false), assert.equal(isUnsafeAttr('class', 'node'), false), assert.equal(isUnsafeAttr('style', 'max-width: 120px'), false));
});
test("an equation's TeX can't link, run HTML or expand without bound", () =>
  void (assert.equal(KATEX_OPTIONS.trust, false), assert.equal(KATEX_OPTIONS.throwOnError, true), assert.equal(KATEX_OPTIONS.output, 'html'), assert.ok(KATEX_OPTIONS.maxExpand <= 1000)));
test('the page answers each draw request with its height and SVG, or the first line of why not', () => {
  assert.deepEqual(doneMessage(3, 120.2, '<svg/>'), { type: 'done', id: 3, ok: true, height: 121, svg: '<svg/>' });
  assert.deepEqual(failedMessage(4, new Error('Parse error on line 2:\n...')), { type: 'done', id: 4, ok: false, error: 'Parse error on line 2:' });
  assert.deepEqual(failedMessage(5, ''), { type: 'done', id: 5, ok: false, error: 'unknown error' });
});
