import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { browserStatus, closeBrowser, launchBrowser, newIsolatedContext } from '../src/server/whiteboard-browser.js';

const browser = browserStatus();
test('dashboard dialogs own input and restore only live targets in the uncovered layer', { skip: !browser.installed && `Chromium is not installed in ${browser.path}` }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser());
  const page = await ctx.newPage();
  await page.setContent(`
    <main id="dashboard">
      <section class="dash-pane focused"><div class="office-wterm"><textarea id="term"></textarea></div></section>
      <div class="dash-tools"><button id="toolbar">Open</button></div>
    </main>
    <div id="modal-root"></div><input id="outside">`);
  const bundle = buildSync({
    bundle: true,
    write: false,
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { bindDialogFocus } from './src/client/dashboard/dialogs';
        import { $, h, openModal } from './src/client/ui/dom';
        bindDialogFocus($('dashboard'));
        $('toolbar').onclick = () => {
          const child = h('button', { id: 'child', onclick: () => openModal(h('div', { id: 'nested' })) }, 'More');
          const search = h('input', { id: 'search' });
          const workspace = h('button', { id: 'workspace', onclick: () => openModal(h('div'), { onClose: () => search.focus() }) }, 'Workspace');
          openModal(h('div', { id: 'dialog' }, child, search, workspace));
        };`,
    },
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const focused = () => page.evaluate(() => document.activeElement?.id);
  await page.focus('#term');
  await page.click('#toolbar');
  await page.focus('#term');
  assert.equal(await focused(), 'dialog');
  await page.keyboard.type('echo hidden');
  assert.equal(await page.inputValue('#term'), '');
  await page.click('#child');
  await page.focus('#child');
  assert.equal(await focused(), 'nested');
  await page.keyboard.press('Escape');
  assert.equal(await focused(), 'child');
  await page.click('#workspace');
  await page.keyboard.press('Escape');
  assert.equal(await focused(), 'search');
  await page.click('#dialog > .close');
  assert.equal(await focused(), 'term');
  await page.click('#toolbar');
  await page.focus('#outside');
  await page.keyboard.press('Escape');
  assert.equal(await focused(), 'outside');
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('#toolbar')!.click());
  assert.equal(await focused(), 'dialog');
  await page.keyboard.press('Escape');
  assert.equal(await focused(), 'outside');
  await page.focus('#term');
  await page.click('#toolbar');
  await page.evaluate(() => document.querySelector('.dash-pane')!.classList.remove('focused'));
  await page.keyboard.press('Escape');
  assert.notEqual(await focused(), 'term');
});
