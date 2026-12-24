import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { browserStatus, closeBrowser, launchBrowser, newIsolatedContext } from '../src/server/whiteboard-browser.js';

const browser = browserStatus();
test('a loading terminal honors a later focus request only while the pane owns it', { skip: !browser.installed && `Chromium is not installed in ${browser.path}` }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser());
  const page = await ctx.newPage();
  await page.setContent('<input id="other">');
  const bundle = buildSync({
    bundle: true,
    format: 'iife',
    write: false,
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { createPane } from './src/client/dashboard-pane';
        window.check = async (scenario) => {
          const lazy = Promise.withResolvers();
          const worker = { id: 'shell', kind: 'shell', name: 'Shell', status: 'ready' };
          const pane = createPane({
            live: () => true, usable: () => true, busy: () => false, mission: () => undefined,
            worker: () => worker, floor: () => 'office', read: () => '', terminal: () => lazy.promise, focus: () => paint(true),
          }, 1);
          document.body.append(pane.el);
          const paint = (focused, takeFocus = focused) => pane.update({ worker, view: 'terminal', focused, takeFocus });
          paint(false);
          if (scenario === 'clicked') {
            const stage = pane.el.querySelector('.dash-stage');
            stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            stage.click();
          } else {
            paint(true);
            if (scenario !== 'passive') pane.focusContent();
          }
          if (scenario === 'switched') paint(false);
          if (scenario === 'board-presented') paint(true, false);
          if (scenario === 'elsewhere') document.querySelector('input').focus();
          if (scenario === 'disposed') pane.dispose();
          let focus;
          lazy.resolve({ openTerminal: (_net, _id, _changes, _find, opts) => { focus = opts.focus; } });
          await lazy.promise;
          pane.dispose();
          return focus;
        };`,
    },
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const check = (scenario: string) => page.evaluate((name) => (window as typeof window & { check(name: string): Promise<boolean | undefined> }).check(name), scenario);
  assert.equal(await check('selected'), true);
  assert.equal(await check('clicked'), true);
  assert.equal(await check('passive'), false);
  assert.equal(await check('switched'), false);
  assert.equal(await check('board-presented'), true);
  assert.equal(await check('elsewhere'), false);
  assert.equal(await check('disposed'), undefined);
});
