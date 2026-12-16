import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { browserStatus, closeBrowser, launchBrowser, newIsolatedContext } from '../src/server/whiteboard-browser.js';

const browser = browserStatus();
test('desk Thread zoom and window size stay independent of Raw TTY', { skip: !browser.installed && `Chromium is not installed in ${browser.path}` }, async (t) => {
  t.after(closeBrowser);
  const ctx = await newIsolatedContext(await launchBrowser(), { viewport: { width: 1600, height: 1000 } });
  const page = await ctx.newPage();
  await ctx.route('**/*', (route) => route.abort());
  await ctx.route('http://office.test/', (route) => route.fulfill({ contentType: 'text/html', body: '<div id="modal-root"></div><div id="toasts"></div>' }));
  await ctx.route('http://office.test/terminal/ghostty-vt.wasm', (route) => route.fulfill({ path: 'src/client/public/terminal/ghostty-vt.wasm' }));
  await page.goto('http://office.test/');
  for (const style of ['tokens', 'modals-and-ui-kit', 'office-windows', 'thread-shell', 'thread-transcript']) await page.addStyleTag({ path: `src/client/styles/${style}.css` });
  const bundle = buildSync({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import { openTerminal } from './src/client/ui/terminal';
        import { store } from './src/client/state';
        import { Net } from './src/client/net';
        const worker = { id: 'pixel', name: 'Pixel', kind: 'agent', deskId: 'desk-1', status: 'exited', color: '#ff8a5b' };
        store.workers.set(worker.id, worker);
        openTerminal(new Net(), worker.id);`,
    },
    bundle: true,
    minify: true,
    write: false,
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const box = () => page.getByRole('dialog').evaluate((el) => [el.offsetWidth, el.offsetHeight]);
  const column = () => page.locator('.wt-list').evaluate((el) => el.clientWidth);
  const zoom = () => page.locator('.wt-search-input').evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
  await button('Thread').click();
  const original = await column();
  const fontSize = await zoom();
  await button('Bigger thread text').click();
  assert.equal(await button('Thread').getAttribute('aria-pressed'), 'true');
  assert.ok((await zoom()) > fontSize);
  await button('Smaller thread text').click();
  assert.equal(await zoom(), fontSize);
  assert.equal(await page.evaluate(() => localStorage.getItem('droid-office.term-font')), null);
  const grip = await page.locator('.thread-resize.se').boundingBox();
  assert.ok(grip);
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y + 40);
  await page.mouse.up();
  assert.deepEqual(await box(), [1340, 900]);
  assert.equal(await column(), original + 140);
  await button('Maximize thread').click();
  assert.deepEqual(await box(), [1600, 1000]);
  await button('Restore thread size').click();
  assert.deepEqual(await box(), [1340, 900]);
  await button('Raw TTY').click();
  assert.deepEqual(await box(), [1200, 820]);
  await button('Bigger terminal text').click();
  assert.equal(await page.evaluate(() => localStorage.getItem('droid-office.term-font')), '16');
  await button('Thread').click();
  assert.equal(await zoom(), fontSize);
  assert.deepEqual(await box(), [1340, 900]);
  await page.setViewportSize({ width: 1024, height: 700 });
  assert.deepEqual(await box(), [992, 668]);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.locator('.thread-resize.se').dblclick();
  assert.deepEqual(await box(), [1200, 820]);
});
