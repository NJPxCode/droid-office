import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { browserStatus, closeBrowser, launchBrowser } from '../src/server/whiteboard-browser.js';
import { CTRL_ENTER, SHIFT_ENTER, modifiedEnter, wantsCsiEnter } from '../src/client/term-keys.js';
test('only Droid agents get CSI u Enter', () => void (assert.equal(wantsCsiEnter('agent'), true), assert.equal(wantsCsiEnter('shell'), false), assert.equal(wantsCsiEnter(undefined), false)));
test('Ctrl+Enter and Shift+Enter encode as CSI u; other Enters keep the default', () => {
  void (assert.equal(modifiedEnter(true, { ctrl: true }), CTRL_ENTER), assert.equal(CTRL_ENTER, '\x1b[13;5u'), assert.equal(modifiedEnter(true, { shift: true }), SHIFT_ENTER), assert.equal(SHIFT_ENTER, '\x1b[13;2u'));
  void (assert.equal(modifiedEnter(true, {}), undefined), assert.equal(modifiedEnter(true, { alt: true }), undefined), assert.equal(modifiedEnter(true, { ctrl: true, alt: true }), undefined));
  void (assert.equal(modifiedEnter(true, { ctrl: true, meta: true }), undefined), assert.equal(modifiedEnter(true, { ctrl: true, shift: true }), undefined), assert.equal(modifiedEnter(false, { ctrl: true }), undefined));
  assert.equal(modifiedEnter(false, { shift: true }), undefined);
});

test('holding Select All preserves the scan and Escape only consumes a live selection', { skip: !browserStatus().installed }, async (t) => {
  t.after(closeBrowser);
  const page = await (await launchBrowser()).newPage();
  await page.addInitScript('globalThis.__name = (fn) => fn');
  await page.goto('about:blank');
  const wasm = readFileSync('src/client/public/terminal/ghostty-vt.wasm', 'base64');
  const { outputFiles } = buildSync({
    entryPoints: ['src/client/term-engine/web-terminal.ts'],
    bundle: true,
    globalName: 'web',
    define: { __OFFICE_GHOSTTY_WASM_URL__: JSON.stringify(`data:application/wasm;base64,${wasm}`) },
    write: false,
  });
  await page.addStyleTag({ path: 'vendor/wterm-dom/src/terminal.css' });
  await page.addScriptTag({ content: outputFiles[0].text });
  const result = await page.evaluate(async () => {
    const { web } = window as unknown as { web: typeof import('../src/client/term-engine/web-terminal.js') };
    const { term, features } = web.createWebTerminal({});
    term.attachCustomKeyEventHandler((e) => !features.keyException(e, true));
    const sent: string[] = [];
    term.onData((bytes) => sent.push(bytes));
    await term.open(document.body);
    term.focus();
    term.write('\x1b[>1uhello');
    const native = term.native!;
    const key = (key: string, init: KeyboardEventInit = {}) => term.textarea!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    const scan = native.selectAll();
    key('a', { metaKey: true, repeat: true });
    const completed = await scan;
    key('Escape');
    const pending = native.selectAll();
    key('Escape');
    const tab = key('Tab');
    const cancelled = !(await pending);
    const selectionBytes = sent.splice(0);
    key('Escape');
    term.dispose();
    return { completed, cancelled, tab, selectionBytes, sent };
  });
  assert.deepEqual(result, { completed: true, cancelled: true, tab: true, selectionBytes: [], sent: ['\x1b[27u'] });
});
